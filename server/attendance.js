import {mountQualification,qualification} from './qualification.js'
import {fitsPreviousShift} from './clockWindow.js'
import {splitShift,inConflict,defaultBreak,describeHalf} from '../shared/halfDay.js'
import {checkWithinEmployment,scheduledExit} from './employment.js'
import { assertMonthOpen } from './migrations.js'
import { randomUUID, createHash } from 'node:crypto'
import { mountRotation, pendingDays } from './rotation.js'
import { mountImport } from './attendanceImport.js'
import { ensure, now, day, minutes, shiftLength } from './db.js'

const getEntry = (db, id, date) =>
  db.one('SELECT * FROM attendance WHERE employeeId=? AND date=?', id, date)
const getShift = (db, id) => db.byId('shifts', id)
function init(db) {
  for (const field of ['inDay', 'outDay', 'actualBreakMinutes']) {
    if (!db.all('PRAGMA table_info(attendance)').some((c) => c.name === field)) {
      db.run(`ALTER TABLE attendance ADD COLUMN ${field} INTEGER`)
    }
  }
  db.run(`CREATE TABLE IF NOT EXISTS attendance_request_baselines(
    requestId TEXT PRIMARY KEY, attendanceId TEXT, version INTEGER
  )`)
  db.run(`CREATE TRIGGER IF NOT EXISTS record_correction_baseline AFTER INSERT ON requests
    WHEN NEW.type='补卡' BEGIN
      INSERT INTO attendance_request_baselines(requestId,attendanceId,version)
      SELECT NEW.id,a.id,a.version FROM (SELECT 1) LEFT JOIN attendance a
      ON a.employeeId=NEW.employeeId AND a.date=NEW.startDate;
    END`)
  db.run(`CREATE TABLE IF NOT EXISTS attendance_history(
    id TEXT PRIMARY KEY,employeeId TEXT NOT NULL,date TEXT NOT NULL,
    actor TEXT NOT NULL, action TEXT NOT NULL,createdAt TEXT NOT NULL,
    reason TEXT NOT NULL,requestId TEXT, before TEXT,after TEXT
  )`)
  db.run('CREATE INDEX IF NOT EXISTS attendance_history_lookup ON attendance_history(employeeId,date)')
  for (const operation of ['UPDATE', 'DELETE']) {
    db.run(`CREATE TRIGGER IF NOT EXISTS attendance_history_no_${operation} BEFORE ${operation} ON attendance_history
      BEGIN SELECT RAISE(ABORT,'不可更改考勤历史'); END`)
  }
  db.run(`CREATE TRIGGER IF NOT EXISTS attendance_history_no_replace BEFORE INSERT ON attendance_history
    WHEN EXISTS(SELECT id FROM attendance_history WHERE id=NEW.id)
    BEGIN SELECT RAISE(ABORT,'不可替换考勤历史'); END`)
}
export function mountAttendance(app, db, auth) {
  db.transaction(() => init(db))
  mountRotation(app, db, auth)
  mountQualification(app, db, auth)
  mountImport(app, db, auth, saveEntry, validateNeighbors)
  app.get('/api/attendance/history', auth, (req, res) => res.json(history(db, req.user, req.query)))
  app.get('/api/attendance/current', auth, (req, res) => res.json(current(db, req.user)))
  app.post('/api/schedule/preview', auth, (req, res) =>
    res.json(db.transaction(() => preview(db, req.user, req.body))),
  )
}
export function approveAttendance(db, user, e, r) {
  const count = (Date.parse(r.endDate) - Date.parse(r.startDate)) / 86400000 + 1
  ensure(count > 0 && count <= 366, '申请日期无效')
  ensure(r.startDate >= e.hireDate, '不能为入职前日期写入考勤')
  for (let i = 0; i < count; i++) {
    const date = day(r.startDate, i)
    if (r.type === '请假' && r.skipDates?.has(date)) continue
    const old = getEntry(db, e.id, date)
    const row = old
      ? { ...old }
      : {
          id: randomUUID(),
          date,
          employeeId: e.id,
          shiftId: e.shiftId,
          inTime: '',
          outTime: '',
          status: '',
        }
    if (r.type === '请假' && r.leavePart) {
      ensure(!off(row)&&!row.leavePart, date + ' 已休息或请假，无法重复审批', 409)
      row.leavePart = r.leavePart
      row.leaveRequest = r.id
    } else if (r.type === '请假') {
      ensure(!row.inTime && !row.outTime, date + ' 已有打卡记录，无法批准整日请假，请先核对考勤', 409)
      ensure(row.status !== '休息', date + ' 为休息日，不能覆盖为请假，请核对假期日期', 409)
      ensure(row.status !== '请假', date + ' 已经请假，无需重复审批', 409)
      row.status = '请假'
      row.actualBreakMinutes = null
    } else {
      const baseline = db.one('SELECT * FROM attendance_request_baselines WHERE requestId=?', r.id)
      if (baseline)
        ensure(
          baseline.attendanceId === (old?.id ?? null) && baseline.version === (old?.version ?? null),
          '补卡申请提交后考勤已变化，请核对后驳回重提',
          409,
        )
      ensure(!['休息', '请假'].includes(row.status), '休息或请假日不可补卡')
      if (r.inTime && r.inTime !== row.inTime) {
        row.inTime = r.inTime
        row.inDay = null
      }
      if (r.outTime && r.outTime !== row.outTime) {
        row.outTime = r.outTime
        row.outDay = null
      }
    }
    // A default shift inferred during approval is still a new roster entry.
    if (!old && !off(row)) validateNeighbors(db,row)
    saveEntry(db, user, old, row, r.type + '审批', '', r.id)
  }
}
function inferredDays(row, shift) {
  const start = minutes(shift.start),
    end = start + shiftLength(shift),
    night = end >= 1440
  const from = minutes(row.inTime || ''),
    until = minutes(row.outTime || '')
  const inDay = night && from < start && from <= Math.max(end - 1440, start - 720) ? 1 : 0
  const outDay =
    night && until < start && (until < from || until <= Math.max(end - 1440, start - 720)) ? 1 : 0
  return { inDay, outDay }
}
export function offsets(row, shift) {
  const inferred = inferredDays(row, shift)
  const inDay = row.inTime ? (row.inDay ?? inferred.inDay) : 0
  const outDay = row.outTime ? (row.outDay ?? inferred.outDay) : 0
  return {
    inDay,
    outDay,
    inAt: minutes(row.inTime || '') + 1440 * inDay,
    outAt: minutes(row.outTime || '') + 1440 * outDay,
  }
}
export function attendanceStatus(record, shift, stamp) {
  const { inDay, outDay, inAt, outAt } = offsets(record, shift)
  const result = {
    ...record,
    inDay,
    outDay,
    hours: 0,
    workMinutes: 0,
    flags: [],
    lateMinutes: 0,
    earlyMinutes: 0,
  }
  if (['休息', '请假'].includes(record.status)) return result
  const { start, end } = splitShift(shift, record.leavePart)
  if (record.leavePart) {
    result.halfLabel = describeHalf(shift, record.leavePart)
    result.plannedBreak = record.inTime && record.outTime ? defaultBreak(shift,record.leavePart,inAt,outAt) : 0
  }
  const elapsed =
    (Date.parse(stamp.slice(0, 10)) - Date.parse(record.date)) / 60000 + minutes(stamp.slice(11, 16))
  if (record.inTime && inAt > start) {
    result.lateMinutes = inAt - start
    result.flags.push('迟到')
  }
  if (record.outTime && outAt < end) {
    result.earlyMinutes = end - outAt
    result.flags.push('早退')
  }
  if (record.inTime && record.outTime && outAt >= inAt && outAt - inAt < 1440) {
    result.workMinutes = Math.max(0, outAt - inAt - (record.actualBreakMinutes ?? result.plannedBreak ?? shift.breakMinutes))
    result.hours = Math.round((result.workMinutes / 60) * 100) / 100
    result.status = result.flags[0] || '正常'
  } else if (record.outTime || elapsed > end) {
    result.status = '缺卡'
    result.flags.push('缺卡')
  } else if (record.inTime) result.status = result.flags[0] || '出勤中'
  else result.status = '待打卡'
  return result
}

export function saveEntry(db, user, old, input, action, reason = '', requestId = null) {
  assertMonthOpen(db, input?.date || old.date)
  if(input&&action!=='销假恢复')checkWithinEmployment(db,input.employeeId,input.date)
  const restoring = action==='销假恢复' && requestId
  if (old?.leavePart) {
    if (restoring) ensure(requestId===old.leaveRequest, '半班假期关联的申请不一致', 409)
    else ensure(input && !off(input) && input.shiftId===old.shiftId, '已有半班假期，不能改班或改为休息，请先销假', 409)
  }
  if (!input) {
    ensure(
      old && db.run('DELETE FROM attendance WHERE id=? AND version=?', old.id, old.version).changes === 1,
      '原考勤已更新，请刷新',
      409,
    )
    audit(db, user, old, null, action, reason, requestId)
    return
  }
  const { id, date, employeeId, shiftId, inTime, outTime, inDay, outDay } = input
  const row = {
    id,
    date,
    employeeId,
    shiftId,
    inTime,
    outTime,
    inDay,
    outDay,
    actualBreakMinutes: off(input) ? null : (input.actualBreakMinutes ?? null),
    status: off(input) ? input.status : '',
    leavePart: restoring ? null : action==='请假审批' ? input.leavePart || null : old?.leavePart || null,
    leaveRequest: restoring ? null : action==='请假审批' ? input.leaveRequest || null : old?.leaveRequest || null,
  }
  ensure(!off(row) || (!inTime && !outTime), '休息和请假日不可有打卡时间')
  if (old) ensure(old.id === id && old.employeeId === employeeId && old.date === date, '不可更改原考勤归属')
  const existing = getEntry(db, employeeId, date)
  ensure(old?.id === existing?.id && old?.version === existing?.version, '原考勤已变化，请刷新', 409)
  const shift = getShift(db, row.shiftId)
  ensure(shift, '班次不存在')
  const guessed = inferredDays(row, shift)
  for (const key of ['in', 'out']) {
    const field = key + 'Day'
    if (!row[key + 'Time']) row[field] = null
    else if (row[field] == null) row[field] = guessed[field]
    else ensure(row[field] === 0 || row[field] === 1, '跨日标记无效')
  }
  const { inAt, outAt } = offsets(row, shift)
  if (row.inTime && row.outTime)
    ensure(outAt >= inAt && outAt - inAt < 1440, '请核对上下班时间与跨日归属，间隔须小于 24 小时')
  if(row.leavePart) ensure(!inConflict(shift,row.leavePart,inTime?inAt:null,outTime?outAt:null),
    '打卡时间与已请假时段冲突。'+describeHalf(shift,row.leavePart),409)
  const actual = row.actualBreakMinutes
  if (actual !== null)
    ensure(
      Number.isInteger(actual) &&
        actual >= 0 &&
        actual < 1440 &&
        (!inTime || !outTime || actual <= outAt - inAt),
      '实际休息分钟数须为非负整数且不超过打卡间隔',
    )
  if (inTime && row.inDay) ensure(shift.end < shift.start, '仅跨夜班的上班卡可归属次日')
  if (inTime) {
    const prev = getEntry(db, employeeId, day(date, -1))
    if (prev?.outTime && !off(prev))
      ensure(
        offsets(prev, getShift(db, prev.shiftId)).outAt <= inAt + 1440,
        '与上一日实际出勤时间重叠',
        409,
      )
  }
  if (outTime && row.outDay) {
    const next = getEntry(db, employeeId, day(date, 1))
    if (next?.inTime && !off(next))
      ensure(
        outAt <= offsets(next, getShift(db, next.shiftId)).inAt + 1440,
        '与下一日实际出勤时间重叠',
        409,
      )
  }
  db.put('attendance', row)
  const saved=db.byId('attendance', row.id)
  audit(db, user, old, saved, action, reason, requestId)
  return {...saved,...offsets(saved,shift)}
}

function audit(db, user, old, row, action, reason = '', requestId = null) {
  const ref = old || row
  const stamp = now()
  function snapshot(r) {
    if (!r) return null
    const shift = getShift(db, r.shiftId)
    return JSON.stringify({
      ...attendanceStatus(r, shift, stamp),
      shiftName: shift.name,
      start: shift.start,
      end: shift.end,
      breakMinutes: shift.breakMinutes,
    })
  }
  db.run(
    'INSERT INTO attendance_history(id,employeeId,date,actor,action,createdAt,reason,requestId,before,after) VALUES(?,?,?,?,?,?,?,?,?,?)',
    randomUUID(),
    ref.employeeId,
    ref.date,
    user.username,
    action,
    stamp,
    reason,
    requestId,
    snapshot(old),
    snapshot(row),
  )
}

function scope(db, user, id) {
  ensure(typeof id === 'string' && id.length <= 80 && id.trim(), '请填写员工编号')
  const employee = db.byId('employees', id)
  ensure(employee, '未找到员工', 404)
  ensure(
    user.role === 'admin' ||
      user.employeeId === id ||
      (user.role === 'manager' && employee.department === user.department),
    '没有操作权限',
    403,
  )
  return employee
}
function validDate(date) {
  ensure(
    typeof date === 'string' &&
      /^(19|20|21)\d\d-\d\d-\d\d$/.test(date) &&
      Number.isFinite(Date.parse(date)) &&
      day(date, 0) === date,
    '考勤日期无效',
  )
}
function history(db, user, { employeeId, date }) {
  scope(db, user, employeeId)
  validDate(date)
  const rows = db.all(
    'SELECT * FROM attendance_history WHERE employeeId=? AND date=? ORDER BY rowid DESC',
    employeeId,
    date,
  )
  const record = getEntry(db, employeeId, date)
  return {
    locked: !!db.one('SELECT 1 FROM month_closures WHERE month=? AND locked=1', date.slice(0, 7)),
    record: record ? attendanceStatus(record, getShift(db, record.shiftId), now()) : null,
    history: rows.map((r) => ({ ...r, before: JSON.parse(r.before), after: JSON.parse(r.after) })),
  }
}

function blank(employee, date) {
  return { employeeId: employee.id, date, shiftId: employee.shiftId, inTime: '', outTime: '', status: '' }
}
const off = (r) => ['休息', '请假'].includes(r?.status)
function punchContext(db, user, stamp) {
  const today = stamp.slice(0, 10),
    yesterday = day(today, -1),
    clock = minutes(stamp.slice(11, 16))
  const e = scope(db, user, user.employeeId)
  const planned = getEntry(db, e.id, today)
  const prior = getEntry(db, e.id, yesterday)
  let row = planned || blank(e, today)
  if (!row.inTime && !row.outTime && yesterday >= e.hireDate && !off(prior)) {
    // A recorded overnight shift owns its after-midnight punches. An unfinished
    // day shift also accepts a late clock-out before the next workday begins.
    const previous = prior || (!planned && blank(e, yesterday))
    if (previous) {
      const shift = getShift(db, previous.shiftId)
      const {end} = splitShift(shift,previous.leavePart)
      const {start:startToday} = splitShift(getShift(db, row.shiftId),row.leavePart)
      const priorWindow = end >= 1440 && clock <= end - 1440
      const pending = previous.inTime && !previous.outTime
      const afterEnd = pending && fitsPreviousShift(clock,startToday,end,offsets(previous,shift).inAt)
      if (priorWindow || afterEnd) row = previous
    }
  }
  const shift = getShift(db, row.shiftId)
  let reason = ''
  if (e.status === '离职') reason = '离职员工不可打卡'
  else if (row.date < e.hireDate) reason = '入职前不可打卡'
  else if (off(row)) reason = '休息或请假日不可打卡'
  else if (db.one('SELECT 1 FROM month_closures WHERE month=? AND locked=1', row.date.slice(0, 7)))
    reason = '班次归属月份已锁定，请联系管理员'
  else if (row.outTime) reason = row.inTime ? '该班次已完成打卡' : '已有下班卡，请申请补上班卡'
  else if(row.leavePart && inConflict(shift,row.leavePart,clock+(row.date===today?0:1440),null))
    reason='当前时段已请假。'+describeHalf(shift,row.leavePart)
  return {
    row,
    employee: e,
    view: {
      date: row.date,
      serverTime: stamp,
      record: attendanceStatus(row, shift, stamp),
      defaultShift: !row.id,
      kind: reason ? null : row.inTime ? 'out' : 'in',
      reason,
    },
  }
}
export function current(db, user, stamp = now()) {
  return punchContext(db, user, stamp).view
}
export function punchAt(db, user, { kind, date, version }, stamp) {
  ensure(['in', 'out'].includes(kind), '打卡方式无效')
  const { row, employee, view } = punchContext(db, user, stamp)
  assertMonthOpen(db, row.date)
  if (date !== undefined || version !== undefined) {
    ensure(
      (date === undefined || date === row.date) &&
        (version === undefined || version === (row.version || 0)),
      '打卡归属或考勤已变化，请刷新确认',
      409,
    )
  }
  ensure(!view.reason, view.reason, row.outTime ? 409 : 400)
  ensure(view.kind === kind, kind === 'in' ? '已打上班卡' : '请先打上班卡', kind === 'in' ? 409 : 400)
  const time = stamp.slice(11, 16)
  const next = {
    ...row,
    id: row.id || randomUUID(),
    [kind + 'Time']: time,
    [kind + 'Day']: row.date === stamp.slice(0, 10) ? 0 : 1,
  }
  if (!row.id) validateNeighbors(db,next)
  const action = kind === 'in' ? '上班打卡' : '下班打卡'
  saveEntry(db, user, row.id ? row : null, next, action, view.defaultShift ? '采用员工默认班次' : '')
  db.log(user.username, action, employee.name + ' · ' + row.date + ' ' + time)
}

export function removeFutureSchedules(db, user, employeeId, exitDate = now().slice(0, 10)) {
  const rows = db.all(
    "SELECT * FROM attendance WHERE employeeId=? AND date>? AND inTime='' AND outTime='' AND status<>'请假' AND leavePart IS NULL",
    employeeId,
    exitDate,
  )
  for (const row of rows) saveEntry(db, user, row, null, '离职清除排班')
}
function collides(left, right, shifts) {
  if (!left || !right || off(left) || off(right)) return false
  const a = shifts.get(left.shiftId),
    b = shifts.get(right.shiftId)
  // A real late finish or early arrival can extend the planned interval.
  const finish = Math.max(minutes(a.start) + shiftLength(a), left.outTime ? offsets(left, a).outAt : 0)
  const start = Math.min(minutes(b.start), right.inTime ? offsets(right, b).inAt : 1440)
  return finish > 1440 + start
}
export function validateNeighbors(db, row) {
  const shifts = new Map(db.all('SELECT * FROM shifts').map((s) => [s.id, s]))
  const previous = getEntry(db, row.employeeId, day(row.date, -1))
  const next = getEntry(db, row.employeeId, day(row.date, 1))
  ensure(
    !collides(previous, row, shifts) && !collides(row, next, shifts),
    '与相邻日期跨夜班次冲突，请先调整排班',
    409,
  )
}
export function plan(
  db,
  user,
  { employeeIds, startDate, endDate, shiftId, rest = false, skipWeekend = false },
  rotation,
) {
  ensure(user.role === 'manager' || user.role === 'admin', '没有排班权限', 403)
  ensure(
    Array.isArray(employeeIds) &&
      employeeIds.length > 0 &&
      employeeIds.length <= 500 &&
      employeeIds.every((id) => typeof id === 'string' && id.length <= 80 && id.trim()),
    '请选择 1 至 500 名员工',
  )
  ensure(typeof rest === 'boolean' && typeof skipWeekend === 'boolean', '请检查排班参数')
  validDate(startDate)
  validDate(endDate)
  const length = (Date.parse(endDate) - Date.parse(startDate)) / 86400000 + 1
  ensure(length > 0 && length <= 62, '日期范围需为 1 至 62 天')
  const dates = Array.from({ length }, (_, i) => day(startDate, i))
  const ids = Array.from(new Set(employeeIds)).sort()
  const shifts = new Map(db.all('SELECT * FROM shifts').map((s) => [s.id, s]))
  if (!rest && !rotation) ensure(shifts.has(shiftId), '未找到班次', 404)
  const hasLocks = db.one("SELECT name FROM sqlite_master WHERE type='table' AND name='month_closures'")
  const locked = new Set(
    hasLocks ? db.all('SELECT month FROM month_closures WHERE locked=1').map((r) => r.month) : [],
  )
  const hash = createHash('sha256')
  const include = (v) => hash.update(JSON.stringify(v) + '\n')
  include([
    user.username,
    user.role,
    startDate,
    endDate,
    rest ? null : shiftId,
    rest,
    skipWeekend,
    rotation?.signature,
    ...shifts.values(),
  ])
  const changes = [],
    reasons = {},
    samples = []
  let replaced = 0
  const pending = pendingDays(db, startDate, endDate)
  for (const employeeId of ids) {
    const employee = scope(db, user, employeeId)
    const departure=scheduledExit(db,employeeId)
    include(departure)
    ensure(employee.status !== '离职', '离职员工不可排班')
    const rows = db.all(
      'SELECT * FROM attendance WHERE employeeId=? AND date BETWEEN ? AND ? ORDER BY date',
      employeeId,
      day(startDate, rotation ? -7 : -1),
      day(endDate, rotation ? 7 : 1),
    )
    include([
      employee.id,
      employee.version,
      employee.department,
      employee.hireDate,
      employee.shiftId,
      rows.map((r) => [r.id, r.version, r.date]),
    ])
    const existing = new Map(rows.map((r) => [r.date, r]))
    const proposed = new Map()
    const ignored = new Map()
    for (const date of dates) {
      const old = existing.get(date)
      const target = rotation ? rotation.at(employee, date) : rest ? null : shiftId
      const restDay = target === null
      let reason
      if (user.role === 'manager' && user.employeeId === employeeId) reason = '主管本人'
      else if (locked.has(date.slice(0, 7))) reason = '已月结'
      else if (skipWeekend && [0, 6].includes(new Date(date).getUTCDay())) reason = '周末'
      else if (date < employee.hireDate) reason = '入职前'
      else if (departure&&date>departure) reason = '计划离职后'
      else if (old?.inTime || old?.outTime) reason = '已有打卡'
      else if (old?.status === '请假'||old?.leavePart) reason = '已请假'
      else if (pending.get(employeeId)?.has(date)) reason = pending.get(employeeId).get(date)
      else if (old && (restDay ? old.status === '休息' : old.status !== '休息' && old.shiftId === target))
        reason = '班次未变化'
      else if (old && rotation && !rotation.overwrite) reason = '保留原班'
      if (reason) ignored.set(date, reason)
      else
        proposed.set(date, {
          employeeId,
          date,
          shiftId: restDay ? employee.shiftId : target,
          inTime: '',
          outTime: '',
          status: restDay ? '休息' : '',
        })
    }
    // If removing an invalid proposal restores a neighbouring overnight shift,
    // repeat the boundary check until no other proposal needs to be dropped.
    let removed
    do {
      removed = false
      for (const [date, row] of proposed) {
        const earlier = day(date, -1),
          later = day(date, 1)
        if (
          collides(proposed.get(earlier) || existing.get(earlier), row, shifts) ||
          collides(row, proposed.get(later) || existing.get(later), shifts)
        ) {
          proposed.delete(date)
          ignored.set(date, '相邻班次重叠')
          removed = true
        }
      }
    } while (removed)
    include([...ignored])
    rotation?.collect(employee, dates, existing, proposed, ignored, shifts)
    for (const [date, reason] of ignored) {
      reasons[reason] = (reasons[reason] || 0) + 1
      if (samples.length < 20) samples.push({ employeeId, date, reason })
    }
    for (const [date, row] of proposed) {
      const old = existing.get(date)
      if (old) replaced++
      changes.push({ old, row })
    }
  }
  const count = changes.length,
    skipped = ids.length * length - count
  const eligibility=qualification(db,changes.map(x=>x.row))
  include(eligibility.proof)
  return {
    changes,
    summary: {
      ok: true,
      previewToken: hash.digest('hex'),
      eligibility,
      count,
      skipped,
      created: count - replaced,
      replaced,
      reasons,
      samples,
    },
  }
}
function preview(db, user, body) {
  return plan(db, user, body).summary
}
export function commitSchedule(db, user, body) {
  const { changes, summary } = plan(db, user, body)
  const { count, skipped, previewToken, replaced } = summary
  const closed = summary.reasons['已月结'] || 0
  if (closed) {
    ensure(count > 0, '排班日期已月结，无法修改。请先核对并解锁归属月份。', 409)
    ensure(
      body.previewToken === previewToken,
      '排班日期包含已月结月份，请重新预检并确认跳过锁定日期。',
      409,
    )
  }
  if (body.previewToken !== undefined || replaced > 0) {
    ensure(previewToken === body.previewToken, '排班数据已变化或将覆盖已有班次，请重新预览并确认', 409)
  }
  for (const { old, row } of changes) {
    saveEntry(db, user, old, { ...row, id: old?.id || randomUUID() }, '批量排班')
  }
  const name = body.rest ? '休息' : getShift(db, body.shiftId).name
  db.log(
    user.username,
    '批量排班',
    body.startDate + ' 至 ' + body.endDate + ' · ' + name + ' · 更新 ' + count + '，跳过 ' + skipped,
  )
  return closed ? { count, skipped, reasons: summary.reasons } : { count, skipped }
}
