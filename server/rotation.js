import { randomUUID, createHash } from 'node:crypto'
import { day, ensure, now, shiftLength, minutes } from './db.js'
import { assertMonthOpen } from './migrations.js'
import { notice } from './flows.js'
import { plannedExits, scheduledExit } from './employment.js'
import { monthBounds, term, visibleEmployee } from './access.js'
import {qualification} from './qualification.js'
import { plan, saveEntry, validateNeighbors } from './attendance.js'

const today = () => now().slice(0, 10)
const permit = (ok) => ensure(ok, '没有排班操作权限', 403)
const manage = (u) => permit(['admin', 'manager'].includes(u.role))
function date(v) {
  ensure(
    typeof v === 'string' &&
      /^(19|20|21)\d\d-\d\d-\d\d$/.test(v) &&
      Number.isFinite(Date.parse(v)) &&
      day(v, 0) === v,
    '请选择有效日期',
  )
  return v
}
function init(db) {
  db.run(
    `CREATE TABLE IF NOT EXISTS rotation_calendar(date TEXT PRIMARY KEY,kind TEXT NOT NULL,label TEXT NOT NULL,version INTEGER NOT NULL,actor TEXT NOT NULL,updatedAt TEXT NOT NULL)`,
  )
  db.run(
    `CREATE TABLE IF NOT EXISTS rotation_presets(id TEXT PRIMARY KEY,owner TEXT NOT NULL,kind TEXT NOT NULL,title TEXT NOT NULL,value TEXT NOT NULL,version INTEGER NOT NULL,UNIQUE(owner,kind,title))`,
  )
  db.run(`CREATE TABLE IF NOT EXISTS rotation_swaps(id TEXT PRIMARY KEY,date TEXT NOT NULL,deptId TEXT NOT NULL,
 a TEXT NOT NULL,b TEXT NOT NULL,aid TEXT NOT NULL,bid TEXT NOT NULL,av INTEGER NOT NULL,bv INTEGER NOT NULL,
 leftShift TEXT NOT NULL,rightShift TEXT NOT NULL,reason TEXT NOT NULL,status TEXT NOT NULL,version INTEGER NOT NULL,createdAt TEXT NOT NULL,
 timeline TEXT NOT NULL)`)
  db.run('CREATE INDEX IF NOT EXISTS rotation_by_date ON rotation_swaps(status,date)')
  // Never resurrect a pending invitation when an employee transfers out and later returns.
  db.run(`CREATE TRIGGER IF NOT EXISTS rotation_transfer AFTER UPDATE OF department,status ON employees
 WHEN OLD.department IS NOT NEW.department OR NEW.status='离职'
 BEGIN UPDATE rotation_swaps SET status='已失效',version=version+1 WHERE NEW.id IN (a,b) AND status IN ('待同事确认','待主管审批')
 AND (NEW.status='离职' OR deptId IS NOT (SELECT id FROM departments WHERE name=NEW.department)); END`)
  db.run(`CREATE TRIGGER IF NOT EXISTS rotation_disabled AFTER UPDATE OF disabled,employeeId ON accounts
 WHEN NEW.disabled=1 OR NEW.employeeId IS NOT OLD.employeeId
 BEGIN UPDATE rotation_swaps SET status='已失效',version=version+1 WHERE OLD.employeeId IN (a,b) AND status IN ('待同事确认','待主管审批'); END`)
  db.run(`CREATE VIEW IF NOT EXISTS rotation_pending AS
 SELECT s.* FROM rotation_swaps s JOIN departments d ON d.id=s.deptId
 JOIN employees a ON a.id=s.a AND a.department=d.name AND a.status<>'离职' AND a.hireDate<=s.date
 JOIN employees b ON b.id=s.b AND b.department=d.name AND b.status<>'离职' AND b.hireDate<=s.date
 JOIN accounts x ON x.employeeId=a.id AND x.disabled=0 JOIN accounts y ON y.employeeId=b.id AND y.disabled=0
 JOIN attendance p ON p.id=s.aid AND p.version=s.av AND p.employeeId=s.a AND p.date=s.date
 JOIN attendance q ON q.id=s.bid AND q.version=s.bv AND q.employeeId=s.b AND q.date=s.date
 WHERE s.status IN ('待同事确认','待主管审批') AND s.date>date('now','+8 hours')`)
  // An upgraded database may already have a live invitation beyond an approved
  // departure. Retire it once, instead of hiding a row that could later revive.
  for (const [employeeId, end] of plannedExits(db)) expireSwapsAfter(db, employeeId, end)
}
// Runs in the same transaction as the final HR decision or startup reconciliation.
// Neither the colleague nor the approving supervisor needs the HR reason or date.
export function expireSwapsAfter(db, employeeId, end) {
  const active = db.all(
    'SELECT id,a,b,date,timeline FROM rotation_pending WHERE date>? AND ? IN (a,b)',
    end,
    employeeId,
  )
  for (const s of active) {
    const timeline = JSON.parse(s.timeline)
    const comment = '调班条件已变化，双方班次未交换。请重新核对班表。'
    timeline.push({ action: '调班已失效', actor: '系统', createdAt: now(), comment })
    db.run(
      "UPDATE rotation_swaps SET status='已失效',version=version+1,timeline=? WHERE id=?",
      JSON.stringify(timeline),
      s.id,
    )
    db.log('system', '调班已失效', s.id + ' · ' + s.date)
    for (const id of [s.a, s.b]) notice(db, id, 'swap', s.id, '调班已失效', s.date + ' ' + comment)
  }
}
export function assertNoSwap(db, employeeId, startDate, endDate = startDate) {
  if (!db.one("SELECT 1 FROM sqlite_master WHERE name='rotation_pending'")) return
  const hit = db.one(
    'SELECT date FROM rotation_pending WHERE date BETWEEN ? AND ? AND (a=? OR b=?) LIMIT 1',
    startDate,
    endDate,
    employeeId,
    employeeId,
  )
  ensure(!hit, hit?.date + ' 有进行中的调班申请，请先撤回或处理调班', 409)
}
export function pendingDays(db, start, end) {
  const result = new Map()
  const mark = (employeeId, date, reason) => {
    if (!result.has(employeeId)) result.set(employeeId, new Map())
    result.get(employeeId).set(date, reason)
  }
  const rows = db.all(
    `SELECT employeeId,type,status,startDate,COALESCE(endDate,startDate) AS until FROM requests
 WHERE startDate<=? AND COALESCE(endDate,startDate)>=? AND type IN ('补卡','请假','加班')
 AND (status='待审批' OR type='请假' AND status='已通过')`,
    end,
    start,
  )
  for (const row of rows) {
    for (let d = row.startDate > start ? row.startDate : start; d <= end && d <= row.until; d = day(d, 1))
      mark(row.employeeId, d, row.status === '待审批' ? '待审' + row.type : '已批假期范围')
  }
  if (db.one("SELECT 1 FROM sqlite_master WHERE name='rotation_pending'"))
    for (const s of db.all(
      'SELECT a,b,date FROM rotation_pending WHERE date BETWEEN ? AND ?',
      start,
      end,
    )) {
      mark(s.a, s.date, '调班处理中')
      mark(s.b, s.date, '调班处理中')
    }
  return result
}
export function mountRotation(app, db, auth) {
  db.transaction(() => init(db))
  const route = (path, fn) =>
    app.post('/api/rotation/' + path, auth, (req, res) =>
      res.json(db.transaction(() => fn(db, req.user, req.body))),
    )
  app.get('/api/rotation', auth, (req, res) =>
    res.json(snapshot(db, req.user, req.query.month, term(req.query.focus, 80))),
  )
  route('calendar', calendar)
  route('preset', preset)
  route('preview', (db, u, b) => rotate(db, u, b, false))
  route('commit', (db, u, b) => rotate(db, u, b, true))
  route('swap', swap)
  route('respond', respond)
}

function snapshot(db, u, month, focus) {
  const base = {
    swaps: swapList(db, u, focus),
    peers: db.all(
      `SELECT e.id,e.name,e.code FROM employees e JOIN accounts a ON e.id=a.employeeId
 WHERE a.disabled=0 AND e.status<>'离职' AND e.hireDate<=? AND e.department=? AND e.id<>? ORDER BY e.code`,
      today(),
      u.department,
      u.employeeId,
    ),
  }
  if (u.role === 'staff') return base
  manage(u)
  const [start, end] = monthBounds(month)
  const calendar = db.all(
    'SELECT date,kind,label,version FROM rotation_calendar WHERE date>=? AND date<? ORDER BY date',
    start,
    end,
  )
  const presets = db.all(
    'SELECT id,title,kind,value,version FROM rotation_presets WHERE owner=? ORDER BY title',
    u.employeeId,
  )
  const available = new Set(
    db
      .all(
        "SELECT id FROM employees WHERE status<>'离职' AND (? OR department=?)",
        Number(u.role === 'admin'),
        u.department,
      )
      .map((e) => e.id),
  )
  for (const p of presets) {
    p.value = JSON.parse(p.value)
    if (p.kind === 'team') {
      const ids = p.value.filter(
        (id) => available.has(id) && !(u.role === 'manager' && u.employeeId === id),
      )
      p.removed = p.value.length - ids.length
      p.value = ids
    }
  }
  return { ...base, calendar, presets }
}
function calendar(db, u, { dates, kind, label }) {
  permit(u.role === 'admin')
  ensure(['work', 'rest', 'default'].includes(kind), '请指定工作日或休息日')
  const title = kind === 'default' ? '' : term(label, 32)
  ensure(kind === 'default' || title, '请填写日历说明')
  ensure(Array.isArray(dates) && dates.length > 0 && dates.length <= 31, '请选择 1 至 31 天')
  for (const item of dates) {
    const key = date(item?.date)
    assertMonthOpen(db, key)
    ensure(key >= today(), '不能调整已过去的日历')
    const old = db.one('SELECT * FROM rotation_calendar WHERE date=?', key)
    ensure((old?.version || 0) === item.version, '工作日历已变化，请刷新', 409)
    db.run(
      `INSERT INTO rotation_calendar VALUES(?,?,?,1,?,?) ON CONFLICT(date) DO UPDATE SET kind=excluded.kind,label=excluded.label,version=version+1,actor=excluded.actor,updatedAt=excluded.updatedAt`,
      key,
      kind,
      title,
      u.username,
      now(),
    )
  }
  db.log(
    u.username,
    '调整工作日历',
    { work: '调休上班', rest: '休息', default: '恢复周期' }[kind] +
      ' ' +
      title +
      ' · ' +
      dates.map((r) => r.date).join('、'),
  )
  return { ok: true }
}
function validatePattern(db, value) {
  ensure(value && typeof value === 'object', '请选择有效的周期规则')
  const shifts = new Set(db.all('SELECT id FROM shifts').map((s) => s.id))
  ensure(
    Array.isArray(value.pattern) &&
      value.pattern.length >= 1 &&
      value.pattern.length <= 42 &&
      value.pattern.every((id) => id === null || shifts.has(id)),
    '请设置 1 至 42 天的班次或休息',
  )
  ensure(
    typeof value.calendar === 'boolean' && (value.workShift === null || shifts.has(value.workShift)),
    '请检查日历和调休班次',
  )
  return {
    pattern: value.pattern,
    anchor: date(value.anchor),
    calendar: value.calendar,
    workShift: value.workShift,
  }
}
function preset(db, u, { id, version, title, kind, value, remove }) {
  manage(u)
  const old = id && db.byId('rotation_presets', term(id, 80))
  if (id)
    ensure(
      old && old.owner === u.employeeId && old.kind === kind && old.version === version,
      '方案已更新，请刷新',
      409,
    )
  if (remove) {
    ensure(old, '未找到保存的方案')
    db.run('DELETE FROM rotation_presets WHERE id=?', id)
    db.log(u.username, '移除排班方案', old.title)
    return { ok: true }
  }
  const name = term(title, 32)
  ensure(name && ['team', 'pattern'].includes(kind), '请填写班组或模板名称')
  ensure(
    !db.one(
      'SELECT id FROM rotation_presets WHERE owner=? AND kind=? AND title=? AND id<>?',
      u.employeeId,
      kind,
      name,
      id || '',
    ),
    '已存在同名方案，请更换名称',
  )
  ensure(
    old || db.one('SELECT COUNT(*) n FROM rotation_presets WHERE owner=?', u.employeeId).n < 100,
    '每人最多保存 100 个班组和模板',
  )
  if (kind === 'team') {
    ensure(
      Array.isArray(value) && value.length && value.length <= 500 && new Set(value).size === value.length,
      '请选择不重复的成员',
    )
    for (const employeeId of value) {
      const e = visibleEmployee(db, u, employeeId)
      ensure(
        e.status !== '离职' && !(u.role === 'manager' && e.id === u.employeeId),
        '不可选择离职人员或主管本人',
      )
    }
  } else value = validatePattern(db, value)
  const key = old?.id || randomUUID()
  db.put('rotation_presets', {
    id: key,
    owner: u.employeeId,
    title: name,
    kind,
    value: JSON.stringify(value),
    version: (old?.version || 0) + 1,
  })
  db.log(u.username, kind === 'team' ? '保存排班班组' : '保存轮班模板', name)
  return { ok: true, id: key }
}
const dayIndex = (s) => Math.floor(Date.parse(s) / 86400000)
const asShift = (r) => (!r ? '未排班' : r.status === '休息' || r.status === '请假' ? r.status : r.shiftId)
function warnings(employeeId, first, last, existing, changes, shifts, limits) {
  const result = []
  const mark = (date, message) => result.push({ employeeId, date, message })
  let streak = 0,
    previous = null,
    week = 0,
    changed = false
  const begin = day(first, -7),
    end = day(last, 7)
  for (let date = begin; date <= end; date = day(date, 1)) {
    const row = changes.get(date) || existing.get(date)
    const working = row && !['休息', '请假'].includes(row.status)
    const affected = changes.has(date)
    if (working) {
      const s = shifts.get(row.shiftId),
        start = minutes(s.start),
        length = shiftLength(s) - s.breakMinutes
      streak++
      week += length
      if (affected) {
        changed = true
        if (length > limits.daily * 60) mark(date, '单班 ' + (length / 60).toFixed(1) + ' 小时')
      }
      if (previous && (affected || previous.changed)) {
        const gap = 1440 + start - previous.end
        if (gap < limits.gap * 60) mark(date, '班间休息 ' + (gap / 60).toFixed(1) + ' 小时')
      }
      previous = { end: start + shiftLength(s), changed: affected }
      if (streak > limits.streak && date >= first && date <= day(last, limits.streak)) {
        if (affected || [...changes.keys()].some((d) => d >= day(date, -limits.streak) && d < date))
          mark(date, '连续排班至少 ' + streak + ' 天')
      }
    } else {
      previous = null
      streak = 0
    }
    if (new Date(date).getUTCDay() === 0) {
      if (changed && week > limits.weekly * 60) mark(date, '本周排班 ' + (week / 60).toFixed(1) + ' 小时')
      week = 0
      changed = false
    }
  }
  return result
}
const standard = { daily: 10, weekly: 48, streak: 6, gap: 10 }
function rotate(db, u, body, commit) {
  manage(u)
  const { startDate, endDate, employeeIds, overwrite = false, limits = standard } = body
  date(startDate)
  date(endDate)
  ensure(startDate >= today(), '周期排班不能修改过去日期')
  ensure(
    typeof overwrite === 'boolean' &&
      limits &&
      Object.entries({ daily: 24, weekly: 168, streak: 7, gap: 24 }).every(
        ([k, max]) => Number.isInteger(limits[k]) && limits[k] >= 1 && limits[k] <= max,
      ),
    '请检查工时提醒阈值',
  )
  const value = validatePattern(db, body)
  const calendar = value.calendar
    ? db.all(
        "SELECT date,kind,label,version FROM rotation_calendar WHERE date BETWEEN ? AND ? AND kind<>'default' ORDER BY date",
        startDate,
        endDate,
      )
    : []
  const days = new Map(calendar.map((d) => [d.date, d]))
  const length = value.pattern.length
  const at = (e, d) => {
    const exception = days.get(d)
    if (exception) return exception.kind === 'work' ? value.workShift || e.shiftId : null
    return value.pattern[(((dayIndex(d) - dayIndex(value.anchor)) % length) + length) % length]
  }
  const details = [],
    alerts = [],
    people = []
  const options = {
    overwrite,
    at,
    signature: [value, calendar, overwrite, limits.daily, limits.weekly, limits.streak, limits.gap],
    collect(e, dates, existing, changes, ignored, shifts) {
      const issues = warnings(e.id, startDate, endDate, existing, changes, shifts, limits)
      alerts.push(...issues)
      let work = 0,
        rest = 0,
        minutes = 0
      const cells = dates.map((d) => {
        const old = existing.get(d)
        const next = changes.get(d) || old
        if (next?.status === '休息') rest++
        else if (next && next.status !== '请假') {
          work++
          const s = shifts.get(next.shiftId)
          minutes += shiftLength(s) - s.breakMinutes
        }
        return [asShift(old), asShift(next), ignored.get(d) || '']
      })
      people.push({ employeeId: e.id, work, rest, minutes, count: changes.size, warnings: issues.length })
      details.push(cells)
    },
  }
  const { changes, summary } = plan(db, u, { startDate, endDate, employeeIds }, options)
  if (!commit) return { ...summary, alerts, people, details, calendar }
  ensure(summary.previewToken === body.previewToken, '排班、日历、资格、人员或申请发生变化，请重新预览', 409)
  ensure(summary.count, '没有可发布的变更', 409)
  ensure(
    (!alerts.length && !summary.eligibility.affected && !summary.replaced && !summary.reasons['已月结']) || body.confirmed === true,
    '请确认覆盖、锁月、工时和资格提醒',
  )
  const batch = randomUUID()
  for (const { old, row } of changes)
    saveEntry(
      db,
      u,
      old,
      { ...row, id: old?.id || randomUUID() },
      '周期排班',
      days.get(row.date)?.label || '周期 ' + length + ' 天',
      batch,
    )
  const title = startDate + ' 至 ' + endDate
  for (const p of people.filter((p) => p.count))
    notice(
      db,
      p.employeeId,
      'schedule',
      startDate,
      '排班更新',
      title + ' · ' + p.count + ' 天已调整，请核对周排班。',
    )
  db.log(
    u.username,
    '发布周期排班',
    title +
      ' · 更新 ' +
      summary.count +
      ' · 跳过 ' +
      summary.skipped +
      ' · 提醒 ' +
      alerts.length +
      ' · ' +
      batch,
  )
  return { ok: true, count: summary.count, skipped: summary.skipped }
}
const waiting = (status) => ['待同事确认', '待主管审批'].includes(status)
function reviewers(db, s) {
  return db.all(
    `SELECT e.id FROM employees e JOIN accounts a ON e.id=a.employeeId
 WHERE a.disabled=0 AND e.id NOT IN (?,?) AND e.status<>'离职' AND e.hireDate<=? AND
 (a.role='admin' OR (a.role='manager' AND e.department=(SELECT name FROM departments WHERE id=?)))`,
    s.a,
    s.b,
    today(),
    s.deptId,
  )
}
function swapList(db, u, focus) {
  const rows = db.all(
    `SELECT s.*,a.name AS owner,b.name AS peer,p.id AS valid,d.name as department
 FROM rotation_swaps s JOIN employees a ON s.a=a.id JOIN employees b ON s.b=b.id
 LEFT JOIN departments d ON d.id=s.deptId LEFT JOIN rotation_pending p ON p.id=s.id
 WHERE ? IN (s.a,s.b) OR ?='admin' OR (?='manager' AND d.name=? AND a.department=d.name AND b.department=d.name)
 ORDER BY s.id=? DESC,p.id IS NOT NULL DESC,
 (CASE WHEN s.b=? AND s.status='待同事确认' THEN 2 WHEN s.status='待主管审批' THEN 1 ELSE 0 END) DESC,s.rowid DESC LIMIT 500`,
    u.employeeId,
    u.role,
    u.role,
    u.department,
    focus,
    u.employeeId,
  )
  return rows.map((s) => {
    const mine = s.a === u.employeeId,
      other = s.b === u.employeeId
    const status = waiting(s.status) && !s.valid ? '已失效' : s.status
    const actions = !waiting(status)
      ? []
      : mine
        ? ['撤回']
        : other
          ? status === '待同事确认'
            ? ['同意', '拒绝']
            : ['撤回']
          : status === '待主管审批'
            ? ['批准', '驳回']
            : []
    return {
      id: s.id,
      date: s.date,
      status,
      version: s.version,
      owner: s.owner,
      peer: s.peer,
      leftShift: s.leftShift,
      rightShift: s.rightShift,
      reason: s.reason,
      createdAt: s.createdAt,
      timeline: JSON.parse(s.timeline),
      actions,
    }
  })
}
function pair(db, s) {
  assertMonthOpen(db, s.date)
  ensure(s.date > today(), '只能调换明天及以后的班次', 409)
  const rows = [s.a, s.b].map((id) =>
    db.one(
      `SELECT r.* FROM attendance r JOIN employees e ON r.employeeId=e.id
 JOIN accounts a ON a.employeeId=e.id JOIN departments d ON d.name=e.department
 WHERE a.disabled=0 AND e.status<>'离职' AND e.hireDate<=? AND r.employeeId=? AND r.date=? AND d.id=?`,
      today(),
      id,
      s.date,
      s.deptId,
    ),
  )
  ensure(
    rows.every((r) => r && !r.inTime && !r.outTime && !r.leavePart && r.status !== '请假') &&
      asShift(rows[0]) !== asShift(rows[1]) &&
      asShift(rows[1]) === s.rightShift,
    '双方需已排不同班次，请与同事核对日期和班次后重试',
    409,
  )
  const pending = db.one(
    `SELECT 1 FROM requests WHERE employeeId IN (?,?) AND startDate<=? AND COALESCE(endDate,startDate)>=?
 AND type IN ('请假','加班','补卡') AND (status='待审批' OR (type='请假' AND status='已通过'))`,
    s.a,
    s.b,
    s.date,
    s.date,
  )
  ensure(!pending, '所选日期存在冲突，不能调班', 409)
  for (const id of [s.a, s.b]) {
    const end = scheduledExit(db, id)
    ensure(!end || s.date <= end, '所选日期存在冲突，不能调班', 409)
  }
  const shifts = new Map(db.all('SELECT * FROM shifts').map((x) => [x.id, x]))
  const alerts = []
  const changes = rows.map((old, i) => {
    const target = rows[1 - i]
    const row = {
      ...old,
      status: target.status === '休息' ? '休息' : '',
      shiftId: target.status === '休息' ? old.shiftId : target.shiftId,
      actualBreakMinutes: null,
    }
    validateNeighbors(db, row)
    const existing = new Map(
      db
        .all(
          'SELECT * FROM attendance WHERE employeeId=? AND date BETWEEN ? AND ?',
          row.employeeId,
          day(row.date, -7),
          day(row.date, 7),
        )
        .map((r) => [r.date, r]),
    )
    alerts.push(
      ...warnings(
        row.employeeId,
        row.date,
        row.date,
        existing,
        new Map([[row.date, row]]),
        shifts,
        standard,
      ),
    )
    return { old, row }
  })
  return { changes, alerts }
}
function swap(db, u, b) {
  const { peerId, rightShift } = b
  const dept = db.one('SELECT id FROM departments WHERE name=?', u.department)
  permit(dept && typeof peerId === 'string' && peerId !== u.employeeId)
  const s = {
    id: randomUUID(),
    a: u.employeeId,
    b: peerId,
    deptId: dept.id,
    date: date(b.date),
    reason: term(b.reason, 200),
    rightShift,
    status: '待同事确认',
    version: 1,
    createdAt: now(),
    timeline: '[]',
  }
  ensure(s.reason && typeof rightShift === 'string', '请填写调班原因和希望换入的班次')
  ensure(s.date <= day(today(), 366), '请选择未来 366 天内的日期')
  const self = db.one(
    'SELECT id,version FROM attendance WHERE employeeId=? AND date=?',
    u.employeeId,
    s.date,
  )
  ensure(self && self.id === b.attendanceId && self.version === b.version, '本人班次已变化，请刷新', 409)
  const { changes } = pair(db, s)
  const [a, bx] = changes.map((r) => r.old)

  for (const id of [s.a, s.b]) assertNoSwap(db, id, s.date)
  ensure(reviewers(db, s).length, '当前没有可审批的非当事人主管或管理员', 409)
  db.put('rotation_swaps', {
    ...s,
    aid: a.id,
    bid: bx.id,
    av: a.version,
    bv: bx.version,
    leftShift: asShift(a),
  })
  db.log(u.username, '发起调班', s.id + ' · ' + s.date)
  notice(db, s.b, 'swap', s.id, '调班邀请', u.name + ' 想与你调换 ' + s.date + ' 的班次，请核对。')
  return { ok: true, id: s.id }
}
function respond(db, u, b) {
  const { action } = b
  const s = db.one('SELECT * FROM rotation_pending WHERE id=?', term(b.id, 80))
  ensure(s && s.version === b.version, '申请已处理或班次、人员、日期发生变化，请刷新', 409)
  const mine = s.a === u.employeeId,
    other = s.b === u.employeeId
  const review = reviewers(db, s)
  if (action === '撤回') permit(mine || (other && s.status === '待主管审批'))
  else if (['同意', '拒绝'].includes(action)) permit(other && s.status === '待同事确认')
  else
    permit(
      ['批准', '驳回'].includes(action) &&
        s.status === '待主管审批' &&
        review.some((e) => e.id === u.employeeId),
    )
  const comment = term(b.comment, 200)
  if (['拒绝', '驳回'].includes(action)) ensure(comment, '请填写拒绝或驳回原因')
  const next = { 撤回: '已撤回', 同意: '待主管审批', 拒绝: '已拒绝', 批准: '已调班', 驳回: '已驳回' }[
    action
  ]
  if (action === '同意' || action === '批准') {
    ensure(review.length, '当前没有可审批的非当事人主管或管理员', 409)
    const { changes, alerts } = pair(db, s)
    if (action === '批准') {
      const eligibility=qualification(db,changes.map(x=>x.row))
      for(const item of eligibility.items)alerts.push({date:s.date,employeeId:item.employeeId,message:item.name+' · '+item.title+' · '+item.reason})
      const warningKey = createHash('sha256')
        .update(JSON.stringify([s.id, s.version, alerts,eligibility.proof]))
        .digest('hex')
      if ((alerts.length || b.warningKey) && b.warningKey !== warningKey) return { ok: false, warningKey, alerts }
      for (const { old, row } of changes) saveEntry(db, u, old, row, '调班审批', s.reason, s.id)
    }
  }
  const timeline = JSON.parse(s.timeline)
  timeline.push({ action, actor: u.name, createdAt: now(), comment })
  ensure(
    db.run(
      'UPDATE rotation_swaps SET status=?,version=version+1,timeline=? WHERE id=? AND version=?',
      next,
      JSON.stringify(timeline),
      s.id,
      s.version,
    ).changes === 1,
    '申请已变化',
    409,
  )
  db.log(u.username, '调班' + action, s.id + ' · ' + s.date)
  const recipients = action === '同意' ? [s.a, ...review.map((x) => x.id)] : [s.a, s.b]
  for (const id of recipients.filter((x) => x !== u.employeeId))
    notice(db, id, 'swap', s.id, '调班' + next, s.date + ' 调班申请' + next + '，请核对班表。')
  return { ok: true }
}
