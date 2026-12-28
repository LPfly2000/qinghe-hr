import { createHmac } from 'node:crypto'
import { ensure, now, day } from './db.js'
import { term, scope, pageBounds } from './access.js'
import { captureAccess } from './accessAudit.js'
import { attendanceStatus } from './attendance.js'
import { notice } from './flows.js'
import { canReview } from '../shared/workflow.js'
import { splitShift } from '../shared/halfDay.js'
import { dispatchFilters } from './dispatchIntent.js'
import { sendProjection } from './workspace.js'

export function dispatchSchema(db, exec) {
  exec(`CREATE TABLE IF NOT EXISTS attendance_alerts(
   employeeId TEXT NOT NULL,date TEXT NOT NULL,attendanceId TEXT NOT NULL,version INTEGER NOT NULL,
   senderId TEXT NOT NULL,sentAt TEXT NOT NULL,PRIMARY KEY(employeeId,date)
 ) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS attendance_alert_date ON attendance_alerts(date);`)
}
// Queries, item views and both reminder passes all read the same authorized
// live records. Never infer absence from a date without a roster/clock row.
const only = (value, keys) => {
  ensure(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).every((k) => keys.includes(k)),
    '请求参数无效',
  )
}
function rowsFor(db, user, { startDate, endDate, q, ids }) {
  const [where, args] = scope(user, 'a.employeeId')
  const conditions = [where]
  if (ids) {
    conditions.push('a.id IN (SELECT value FROM json_each(?))')
    args.push(JSON.stringify(ids))
  } else {
    conditions.push('a.date BETWEEN ? AND ?')
    args.push(startDate, endDate)
    if (q) {
      conditions.push('(e.code=? COLLATE NOCASE OR e.name=?)')
      args.push(q, q)
    }
  }
  return db.all(
    `SELECT a.*,e.name,e.code,e.department,e.status AS jobStatus,e.hireDate,
   c.disabled,
   m.locked,n.sentAt
   FROM attendance a JOIN employees e ON e.id=a.employeeId
   LEFT JOIN accounts c ON c.employeeId=a.employeeId
   LEFT JOIN month_closures m ON m.month=substr(a.date,1,7)
   LEFT JOIN attendance_alerts n ON n.employeeId=a.employeeId AND n.date=a.date
   WHERE ${conditions.join(' AND ')}
   ORDER BY a.date DESC,e.code,a.id`,
    ...args,
  )
}
function linked(db, user, rows) {
  const people = JSON.stringify([...new Set(rows.map((r) => r.employeeId))])
  const end = rows[0].date,
    start = rows.at(-1).date
  const result = new Map()
  const requests = db.all(
    `SELECT r.id,r.employeeId,r.type,r.status,r.startDate,r.endDate,
    f.version,f.stage,f.submitterId,f.firstReviewerId,
    CASE WHEN r.type='请假' THEN f.calendar END calendar
   FROM requests r LEFT JOIN request_flow f ON f.id=r.id
   WHERE r.employeeId IN (SELECT value FROM json_each(?))
   AND r.type IN ('补卡','请假') AND r.status IN ('待审批','已通过')
   AND r.startDate<=? AND r.endDate>=? ORDER BY r.rowid DESC`,
    people,
    end,
    start,
  )
  for (const r of requests) {
    const exclusions = r.calendar ? new Set(JSON.parse(r.calendar).off) : null
    const last = r.endDate < end ? r.endDate : end
    for (let date = r.startDate > start ? r.startDate : start; date <= last; date = day(date, 1)) {
      if (exclusions?.has(date)) continue
      const key = r.employeeId + ':' + date
      if (!result.has(key)) result.set(key, { leave: false, pending: [], corrected: false })
      const bucket = result.get(key)
      if (r.type === '请假') bucket.leave = true
      else if (r.status === '待审批')
        bucket.pending.push({ id: r.id, version: r.version, stage: r.stage, canDecide: canReview(user, r) })
      else bucket.corrected = true
    }
  }
  return result
}
function inspect(db, viewer, scoped, filters, stamp) {
  const rows = rowsFor(db, scoped, filters)
  if (!rows.length) return []
  const shifts = new Map(
    db.all('SELECT id,name,start,end,breakMinutes,firstMinutes FROM shifts').map((s) => [s.id, s]),
  )
  const links = linked(db, viewer, rows)
  const today = stamp.slice(0, 10),
    clock = Number(stamp.slice(11, 13)) * 60 + Number(stamp.slice(14, 16))
  const items = []
  for (const row of rows) {
    const {
      id,
      date,
      employeeId,
      version,
      name,
      code,
      department,
      jobStatus,
      disabled,
      hireDate,
      locked,
      sentAt,
    } = row
    const shift = shifts.get(row.shiftId)
    const r = attendanceStatus(row, shift, stamp)
    const { flags, status, inTime, outTime, inDay, outDay, lateMinutes, earlyMinutes } = r
    if (!filters.ids && (!flags.length || (filters.flag !== '异常' && !flags.includes(filters.flag))))
      continue
    const { leave, pending = [], corrected } = links.get(employeeId + ':' + date) || {}
    const mine = employeeId === viewer.employeeId
    const elapsed = (Date.parse(today) - Date.parse(date)) / 60000 + clock
    const ended = elapsed > splitShift(shift, r.leavePart).end
    let unavailable = ''
    if (jobStatus === '离职' || date < hireDate || hireDate > today || disabled !== 0)
      unavailable = '当前无可用在职账号'
    else if (status === '休息' || status === '请假') unavailable = '当天休息或已请假'
    else if (!flags.length) unavailable = '当前无考勤异常'
    else if (locked) unavailable = '考勤月份已锁定'
    else if (pending.length) unavailable = '已有待审批补卡'
    else if (leave || r.leavePart) unavailable = '当天有请假记录，请先核对'
    else if (!ended) unavailable = '班次尚未结束，请先核对打卡'
    const missingIn = flags.includes('缺卡') && !inTime
    const missingOut = flags.includes('缺卡') && !outTime
    if (filters.side && !(filters.side === 'in' ? missingIn : missingOut)) continue
    const canApply = mine && !unavailable && (missingIn || missingOut)
    const blockedReason =
      unavailable ||
      (mine ? '本人记录无需提醒' : sentAt ? '该开班日已提醒' : corrected ? '已有通过的补卡，请人工核对' : '')
    items.push({
      id,
      version,
      date,
      employeeId,
      name,
      code,
      department,
      status,
      flags,
      inTime,
      outTime,
      inDay,
      outDay,
      lateMinutes,
      earlyMinutes,
      shift: { id: shift.id, name: shift.name, start: shift.start, end: shift.end },
      leavePart: r.leavePart || null,
      halfLabel: r.halfLabel || '',
      pending,
      corrected: !!corrected,
      missingIn,
      missingOut,
      canApply,
      resolved: flags.length === 0,
      canNotify: !blockedReason && viewer.role !== 'staff',
      blockedReason,
      sentAt: sentAt || null,
    })
  }
  return items
}
function audit(db, u, items, topic) {
  const ids = items.filter((x) => x.employeeId !== u.employeeId).map((x) => x.employeeId)
  if (ids.length) captureAccess(db, u, topic, ids)
}
function query(db, user, input) {
  only(input, [
    'question',
    'scope',
    'date',
    'startDate',
    'endDate',
    'flag',
    'side',
    'q',
    'page',
    'pageSize',
    'handling',
  ])
  const stamp = now()
  const parsed = dispatchFilters(db, user, input, stamp.slice(0, 10))
  if (!parsed.filters) return parsed
  const { filters, scoped } = parsed
  const { page, limit, offset } = pageBounds(
    {
      page: input.page == null ? undefined : String(input.page),
      pageSize: input.pageSize == null ? undefined : String(input.pageSize),
    },
    50,
  )
  const handling = input.handling ?? 'all'
  const categories = {
    all: '',
    eligible: '可提醒',
    pending: '待审批补卡',
    sent: '已提醒',
    apply: '可申请补卡',
  }
  ensure(typeof handling === 'string' && Object.hasOwn(categories, handling), '请选择有效的办理状态')
  if (handling !== 'all') filters.handling = handling
  const rows = inspect(db, user, scoped, filters, stamp).filter((row) => {
    if (handling === 'eligible') return row.canNotify
    if (handling === 'pending') return row.pending.length > 0
    if (handling === 'sent') return !!row.sentAt
    if (handling === 'apply') return row.canApply
    return true
  })
  const count = (flag) => rows.filter((x) => x.flags.includes(flag)).length
  const stats = {
    total: rows.length,
    people: new Set(rows.map((x) => x.employeeId)).size,
    late: count('迟到'),
    early: count('早退'),
    missing: count('缺卡'),
    eligible: rows.filter((x) => x.canNotify).length,
    pending: rows.filter((x) => x.pending.length).length,
  }
  const items = rows.slice(offset, offset + limit)
  const dates =
    filters.startDate === filters.endDate ? filters.startDate : filters.startDate + ' 至 ' + filters.endDate
  const label = { mine: '本人', team: user.department, company: '全公司' }[filters.scope]
  const answer =
    dates +
    ' · ' +
    label +
    (filters.q ? ' · ' + filters.q : '') +
    (categories[handling] ? ' · ' + categories[handling] : '') +
    (filters.side ? (filters.side === 'in' ? ' · 缺上班卡' : ' · 缺下班卡') : '') +
    '，' +
    (stats.total
      ? '共 ' + stats.people + ' 人、' + stats.total + ' 条' + filters.flag + '记录。'
      : '已有排班与打卡中没有匹配的异常记录。') +
    '按开班日统计，未排班不判缺卡。'
  audit(db, user, items, '考勤异常查询')
  return { answer, filters, stats, items, total: rows.length, page, pageSize: limit, at: stamp }
}
function item(db, user, id) {
  const list = inspect(db, user, user, { ids: [term(id, 80)] }, now())
  ensure(list.length, '该记录不可用', 404)
  return { item: list[0] }
}
function selection(input) {
  ensure(Array.isArray(input) && input.length > 0 && input.length <= 50, '请明确选择 1 至 50 条待核对记录')
  const ids = new Set()
  for (const r of input) {
    only(r, ['id', 'date', 'employeeId', 'version'])
    ensure(
      term(r.id, 80) &&
        term(r.employeeId, 80) &&
        term(r.date, 10) &&
        Number.isSafeInteger(r.version) &&
        r.version > 0,
      '请重新选择完整的考勤记录',
    )
    ensure(!ids.has(r.id), '不能重复选择同一记录')
    ids.add(r.id)
  }
  return [...ids]
}
function reminders(db, req, commit) {
  const { body: b, user } = req
  ensure(['admin', 'manager'].includes(user.role), '仅主管和管理员可发出核对提醒', 403)
  only(b, commit ? ['items', 'token', 'issuedAt', 'confirmed'] : ['items'])
  const ids = selection(b.items)
  const stamp = now()
  const time = Date.now()
  const issuedAt = commit ? b.issuedAt : time
  if (commit) {
    ensure(b.confirmed === true, '请先确认提醒对象和内容')
    ensure(
      Number.isSafeInteger(issuedAt) && issuedAt <= time && time - issuedAt < 300000,
      '预览已超时，请重新核对',
      409,
    )
  }
  const fresh = new Map(inspect(db, user, user, { ids }, stamp).map((x) => [x.id, x]))
  ensure(fresh.size === ids.length, '选择中存在已移除或无权查看的记录', 403)
  const items = b.items.map((r) => {
    const row = fresh.get(r.id)
    ensure(
      row.employeeId === r.employeeId && row.date === r.date && row.version === r.version,
      '考勤已更新，请从结果重新选择',
      409,
    )
    const noticeTitle = '考勤核对提醒'
    const noticeBody =
      row.date +
      ' · ' +
      row.shift.name +
      ' · ' +
      row.flags.join('、') +
      '。请核对实际出勤情况。' +
      (row.missingIn || row.missingOut ? '如需补卡，请本人填写实际时间。' : '如有疑问请联系主管。')
    return { ...row, noticeTitle, noticeBody }
  })
  const eligible = items.filter((x) => x.canNotify)
  const skipped = items.length - eligible.length
  // Session-bound and ephemeral; the client can't supply message text or recipients.
  const token = createHmac('sha256', req.token)
    .update(
      JSON.stringify([issuedAt, stamp.slice(0, 10), user.employeeId, user.role, user.department, items]),
    )
    .digest('hex')
  if (!commit) {
    audit(db, user, items, '考勤提醒预览')
    return { items, eligible: eligible.length, skipped, issuedAt, token }
  }
  ensure(token === b.token && eligible.length, '名单或办理情况已变化，请重新预览', 409)
  for (const row of eligible) {
    db.run(
      'INSERT INTO attendance_alerts(employeeId,date,attendanceId,version,senderId,sentAt) VALUES(?,?,?,?,?,?)',
      row.employeeId,
      row.date,
      row.id,
      row.version,
      user.employeeId,
      stamp,
    )
    notice(db, row.employeeId, 'attendanceAlert', row.id, row.noticeTitle, row.noticeBody)
    db.log(
      user.username,
      '发送考勤核对提醒',
      row.code + ' · ' + row.date + ' · ' + row.id + ' · v' + row.version,
    )
  }
  return { ok: true, count: eligible.length, skipped }
}
export function mountDispatch(app, db, auth) {
  app.post('/api/dispatch/query', auth, (req, res) => sendProjection(req, res, query(db, req.user, req.body)))
  app.get('/api/dispatch/item', auth, (req, res) => {
    const result = item(db, req.user, req.query.id)
    if (req.method !== 'HEAD') audit(db, req.user, [result.item], '考勤异常详情')
    res.json(result)
  })
  app.post('/api/dispatch/preview', auth, (req, res) => sendProjection(req, res, reminders(db, req, false)))
  app.post('/api/dispatch/notify', auth, (req, res) =>
    res.json(db.transaction(() => reminders(db, req, true))),
  )
}
