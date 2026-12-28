import { mountMobilePersonal, submitMobileRecord } from './mobilePersonal.js'
import { createHash } from 'node:crypto'
import { day, ensure, now } from './db.js'
import { monthBounds, pageBounds, scope } from './access.js'
import { captureAccess } from './accessAudit.js'
import { current, attendanceStatus } from './attendance.js'
import { scheduledExit } from './employment.js'
import { getSettings, leaveOptions, withdraw, details } from './flows.js'
import { noticeList, requestList } from './lists.js'
import { actions } from './service.js'
import { sendProjection } from './workspace.js'
import { canReview, canWithdraw, workTypes, personnelTypes } from '../shared/workflow.js'

// Only a receipt fingerprint and the accepted reference survive a dropped connection.
export function mobileSchema(db, exec) {
  exec(`CREATE TABLE IF NOT EXISTS mobile_receipts(
    employeeId TEXT NOT NULL, receiptKey TEXT NOT NULL, digest TEXT NOT NULL,
    reference TEXT NOT NULL, acceptedAt INTEGER NOT NULL,
    PRIMARY KEY(employeeId,receiptKey)) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS mobile_receipt_age ON mobile_receipts(acceptedAt);`)
}

const pick = (row, keys) => Object.fromEntries(keys.split(' ').map((k) => [k, row[k]]))
const isWork = (row) => workTypes.includes(row.type)
const profileOf = (db, user) =>
  db.one(
    'SELECT id,name,code,department,position,level,status,hireDate,shiftId,phone,version FROM employees WHERE id=?',
    user.employeeId,
  )
const recordOf = (row) => ({
  ...pick(
    row,
    'date shiftId status inTime outTime inDay outDay hours workMinutes lateMinutes earlyMinutes flags leavePart halfLabel',
  ),
  version: row.version ?? 0,
})
function shiftLookup(db) {
  const cache = new Map()
  return (id) => {
    if (!cache.has(id))
      cache.set(id, db.one('SELECT id,name,start,end,breakMinutes,firstMinutes FROM shifts WHERE id=?', id))
    return cache.get(id)
  }
}
// A missing roster is a default-shift preview only. Never manufacture a clock history.
function attendance(db, profile, stamp, shiftFor, start, end, preview = false) {
  const rows = db.all(
    'SELECT * FROM attendance WHERE employeeId=? AND date>=? AND date<? ORDER BY date',
    profile.id,
    start,
    end,
  )
  const format = (row) => {
    const shift = shiftFor(row.shiftId)
    return { ...recordOf(attendanceStatus(row, shift, stamp)), shift, defaultShift: !row.id }
  }
  if (!preview) return rows.map(format)
  const index = new Map(rows.map((r) => [r.date, r]))
  const exit = scheduledExit(db, profile.id)
  const items = []
  for (let date = start; date < end && (!exit || date <= exit); date = day(date, 1)) {
    items.push(format(index.get(date) ?? { date, shiftId: profile.shiftId, inTime: '', outTime: '' }))
  }
  return items
}
function requestDetails(db, user, id) {
  const data = details(db, user, id)
  const r = data.request
  const { shiftId, ...person } = db.one(
    'SELECT id,name,code,department,shiftId FROM employees WHERE id=?',
    r.employeeId,
  )
  let correction = null
  if (r.type === '补卡') {
    const record = db.one('SELECT * FROM attendance WHERE employeeId=? AND date=?', r.employeeId, r.startDate)
    const baseline = db.one(
      'SELECT attendanceId,version FROM attendance_request_baselines WHERE requestId=?',
      r.id,
    )
    const shift = shiftLookup(db)(record?.shiftId || shiftId)
    correction = {
      ...(record
        ? recordOf(attendanceStatus(record, shift, now()))
        : {
            date: r.startDate,
            shiftId,
            inTime: '',
            outTime: '',
            inDay: 0,
            outDay: 0,
            status: '未排班',
            flags: [],
            version: 0,
          }),
      shift,
      defaultShift: !record,
      changed:
        r.status === '待审批' &&
        !!baseline &&
        (baseline.attendanceId !== (record?.id ?? null) || baseline.version !== (record?.version ?? null)),
    }
  }
  return { ...data, person, correction }
}
function summary(user, r) {
  return {
    ...pick(
      r,
      'id employeeId name department type status startDate endDate hours inTime outTime leaveKind leavePart days route stage effect version createdAt',
    ),
    canWithdraw: isWork(r) && r.employeeId === user.employeeId && canWithdraw(user, r),
    canDecide: isWork(r) && canReview(user, r),
  }
}
function personal(db, user, page, limit, { status, type } = {}) {
  const result = requestList(db, user, {
    queue: '我发起的',
    status,
    type,
    page: String(page),
    pageSize: String(limit),
  })
  const ids = JSON.stringify([...new Set(result.items.map((r) => r.employeeId))])
  const people = new Map(
    db
      .all('SELECT id,name,department FROM employees WHERE id IN (SELECT value FROM json_each(?))', ids)
      .map((e) => [e.id, e]),
  )
  result.items = result.items.map((r) => {
    const { name, department } = people.get(r.employeeId)
    return summary(user, { ...r, name, department })
  })
  return result
}
function queue(db, user, page, limit, type = '') {
  const [where, args] = scope(user, 'r.employeeId')
  // Apply the shared two-stage and submitter/first-reviewer recusal rules
  // before slicing. Never send HR personnel cases through the clock queue.
  const candidates =
    user.role === 'staff'
      ? []
      : db
          .all(
            `SELECT r.id,r.employeeId,r.type,r.status,f.submitterId,f.firstReviewerId,f.stage
     FROM requests r LEFT JOIN request_flow f ON f.id=r.id
     WHERE r.status='待审批' AND ${where} ORDER BY r.createdAt,r.rowid`,
            ...args,
          )
          .filter((r) => canReview(user, r))
  const eligible = candidates.filter(isWork)
  const work = type ? eligible.filter((row) => row.type === type) : eligible
  const ids = work.slice((page - 1) * limit, page * limit).map((x) => x.id)
  const items = ids.length
    ? db
        .all(
          `SELECT r.id,r.employeeId,e.name,e.department,r.type,r.status,r.startDate,r.endDate,r.hours,
       r.inTime,r.outTime,r.createdAt,f.leaveKind,f.leavePart,f.days,f.route,f.stage,f.effect,f.version,
       f.submitterId,f.firstReviewerId
     FROM requests r JOIN employees e ON e.id=r.employeeId LEFT JOIN request_flow f ON f.id=r.id
     WHERE r.id IN (SELECT value FROM json_each(?)) AND ${where} ORDER BY r.createdAt,r.rowid`,
          JSON.stringify(ids),
          ...args,
        )
        .filter((r) => canReview(user, r))
        .map((r) => summary(user, r))
    : []
  return {
    items,
    total: work.length,
    page,
    pageSize: limit,
    otherApprovals: candidates.length - eligible.length,
  }
}
function audit(db, req, items) {
  if (req.method === 'HEAD') return
  const ids = items.map((r) => r.employeeId).filter((id) => id !== req.user.employeeId)
  if (ids.length) captureAccess(db, req.user, '手机审批列表', ids)
}
function home(db, req) {
  const u = req.user,
    id = u.employeeId
  const serverNow = Date.now(),
    serverTime = now(),
    today = serverTime.slice(0, 10)
  const profile = profileOf(db, u)
  const { company, quotaKinds } = getSettings(db, u)
  const shiftFor = shiftLookup(db)
  const clock = current(db, u, serverTime)
  const punch = { ...clock, record: recordOf(clock.record), shift: shiftFor(clock.record.shiftId) }
  const schedule = attendance(db, profile, serverTime, shiftFor, today, day(today, 7), true)
  const requests = personal(db, u, 1, 5).items
  const approvals = queue(db, u, 1, 5)
  const notices = noticeList(db, u, { pageSize: '5' }).items.map((n) =>
    pick(n, 'id kind target title body createdAt seenAt'),
  )
  const [where, args] = scope(u, 'r.employeeId')
  const pending = db.one(
    `SELECT COUNT(*) n FROM requests r LEFT JOIN request_flow f ON f.id=r.id
    WHERE r.status='待审批' AND COALESCE(f.submitterId,r.employeeId)=? AND ${where}`,
    id,
    ...args,
  ).n
  const unread = db.one('SELECT COUNT(*) n FROM notices WHERE employeeId=? AND seenAt IS NULL', id).n
  audit(db, req, [...requests, ...approvals.items])
  return {
    user: pick(u, 'username role employeeId name department'),
    profile,
    company,
    today,
    serverTime,
    serverNow,
    revision: db.pageRevision('手机工作台', u.employeeId),
    quotaKinds,
    balances: leaveOptions(db, u, id),
    punch,
    schedule,
    requests,
    approvals: approvals.items,
    notices,
    counts: { unread, pending, approvals: approvals.total, otherApprovals: approvals.otherApprovals },
  }
}
const only = (value, keys) => {
  ensure(
    value &&
      typeof value === 'object' &&
      !Array.isArray(value) &&
      Object.keys(value).every((k) => keys.includes(k)),
    '手机请求参数无效',
  )
}
const fields = {
  record: [
    'app',
    'appVersion',
    'title',
    'due',
    'detail',
    ...Array.from({ length: 12 }, (_, i) => 'field' + i),
  ],
  punch: ['kind', 'date', 'version'],
  withdraw: ['id', 'version', 'reason'],
  decide: ['id', 'version', 'approve', 'comment'],
  submit: ['type', 'startDate', 'reason', 'routeToken'],
}
const extra = {
  请假: ['endDate', 'leaveKind', 'leaveId', 'leaveVersion', 'leavePart', 'calendarToken'],
  加班: ['hours'],
  补卡: ['inTime', 'outTime', 'attendanceVersion'],
}
const retention = 48 * 3600 * 1000
function execute(db, user, action, payload) {
  if (action === 'record') return submitMobileRecord(db, user, payload)
  if (action === 'submit') {
    if (payload.type === '补卡') {
      const { startDate, attendanceVersion } = payload
      ensure(typeof startDate === 'string', '请核对补卡日期')
      if (attendanceVersion !== undefined) {
        const actual = db.one(
          'SELECT version FROM attendance WHERE employeeId=? AND date=?',
          user.employeeId,
          startDate,
        )
        ensure(
          Number.isSafeInteger(attendanceVersion) && attendanceVersion === (actual?.version ?? 0),
          '考勤已更新，请刷新后重新核对补卡信息',
          409,
        )
      }
      ensure(
        !db.one(
          "SELECT 1 FROM requests WHERE employeeId=? AND startDate=? AND type='补卡' AND status='待审批'",
          user.employeeId,
          startDate,
        ),
        '当日已有待审批补卡，请先核对原申请',
        409,
      )
    }
    if (payload.type === '请假') {
      ensure(
        typeof payload.calendarToken === 'string' && payload.calendarToken,
        '请先核对请假日期与时段',
        409,
      )
    }
    return actions.save(db, user, { key: 'requests', row: { ...payload, employeeId: user.employeeId } }).id
  }
  ensure(Number.isSafeInteger(payload.version) && payload.version >= 0, '请刷新后再操作', 409)
  if (action === 'punch') {
    ensure(typeof payload.date === 'string' && payload.date, '请先核对班次日期')
    actions.punch(db, user, payload)
    return payload.date
  }
  ensure(typeof payload.id === 'string' && payload.id && payload.id.length <= 80, '请选择申请')
  const [where, args] = scope(user)
  const row = db.one('SELECT type,employeeId FROM requests WHERE id=? AND ' + where, payload.id, ...args)
  ensure(row && isWork(row), '仅可办理权限范围内的假勤申请', 403)
  if (action === 'withdraw') {
    ensure(row.employeeId === user.employeeId, '手机仅可撤回本人假勤申请', 403)
    withdraw(db, user, payload)
  } else actions.decide(db, user, payload)
  return payload.id
}
// Mobile actions are flat, strictly scoped envelopes. Hash their canonical
// representation so JSON key order does not matter after reconnecting.
function actionReceipt(db, user, body) {
  only(body, ['employeeId', 'action', 'payload', 'key', 'issuedAt'])
  const { employeeId, action, payload, key, issuedAt } = body
  ensure(employeeId === user.employeeId, '当前账号已变化，请刷新后再操作', 409)
  ensure(typeof key === 'string' && /^[a-zA-Z0-9_-]{16,96}$/.test(key), '请提供有效的操作编号')
  ensure(Number.isSafeInteger(issuedAt), '请核对提交时间')
  ensure(typeof action === 'string' && Object.hasOwn(fields, action), '不支持的手机操作')
  if (action === 'submit') ensure(workTypes.includes(payload?.type), '手机仅支持请假、加班、补卡')
  only(payload, action === 'submit' ? [...fields.submit, ...extra[payload.type]] : fields[action])
  const entries = Object.keys(payload)
    .sort()
    .map((k) => [k, payload[k]])
  ensure(
    entries.every(
      ([, v]) =>
        v === null ||
        typeof v === 'boolean' ||
        Number.isFinite(v) ||
        (typeof v === 'string' && v.length <= 2000),
    ),
    '请检查操作参数',
  )
  const digest = createHash('sha256')
    .update(JSON.stringify([user.username, employeeId, action, issuedAt, entries]))
    .digest('hex')
  const time = Date.now()
  const receipt = db.one(
    'SELECT digest,reference FROM mobile_receipts WHERE employeeId=? AND receiptKey=? AND acceptedAt>?',
    employeeId,
    key,
    time - retention,
  )
  if (receipt) {
    ensure(receipt.digest === digest, '该操作编号已用于其他内容，请刷新核对', 409)
    return { ok: true, id: receipt.reference, replayed: true }
  }
  ensure(
    issuedAt <= time + 15000 && time - issuedAt <= (action === 'punch' ? 90000 : 1800000),
    '操作已超时，请先刷新核对办理结果',
    409,
  )
  const id = execute(db, user, action, payload)
  db.run('DELETE FROM mobile_receipts WHERE acceptedAt<=?', time - retention)
  db.run(
    'INSERT INTO mobile_receipts(employeeId,receiptKey,digest,reference,acceptedAt) VALUES(?,?,?,?,?)',
    employeeId,
    key,
    digest,
    id,
    time,
  )
  return { ok: true, id, replayed: false }
}
export function mountMobile(app, db, auth) {
  mountMobilePersonal(app, db, auth)
  app.get('/api/mobile/home', auth, (req, res) => {
    only(req.query, [])
    return sendProjection(req, res, home(db, req))
  })
  app.get('/api/mobile/request', auth, (req, res) => {
    only(req.query, ['id'])
    const data = requestDetails(db, req.user, req.query.id)
    if (req.method !== 'HEAD') captureAccess(db, req.user, '手机审批详情', [data.person.id])
    return sendProjection(req, res, data)
  })
  app.get('/api/mobile/requests', auth, (req, res) => {
    only(req.query, ['scope', 'page', 'pageSize', 'status', 'type'])
    const mode = req.query.scope ?? 'mine'
    ensure(mode === 'mine' || mode === 'review', '请选择申请范围')
    const { status = '', type = '' } = req.query
    const mine = mode === 'mine'
    // Filter before pagination. The review queue must never include personnel requests.
    ensure(
      status === '' ||
        status === '待审批' ||
        (mine && ['已通过', '已驳回', '已撤回', '已撤销'].includes(status)),
      '请选择有效的审批状态',
    )
    ensure(
      type === '' || workTypes.includes(type) || (mine && personnelTypes.includes(type)),
      '请选择有效的申请类型',
    )
    const { page, limit } = pageBounds(req.query, 50)
    const result = mine
      ? personal(db, req.user, page, limit, { status, type })
      : queue(db, req.user, page, limit, type)
    audit(db, req, result.items)
    return sendProjection(req, res, result)
  })
  app.get('/api/mobile/attendance', auth, (req, res) => {
    only(req.query, ['month'])
    const stamp = now(),
      month = req.query.month ?? stamp.slice(0, 7)
    const [start, end] = monthBounds(month)
    const items = attendance(db, profileOf(db, req.user), stamp, shiftLookup(db), start, end)
    return sendProjection(req, res, { month, items })
  })
  app.post('/api/mobile/action', auth, (req, res) => {
    ensure(req.get('x-qh-context'), '登录信息已变化，请重新登录', 401)
    const result = db.transaction(() => actionReceipt(db, req.user, req.body))
    res.json(result)
  })
}
