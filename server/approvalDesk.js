import { createHmac, randomUUID } from 'node:crypto'
import { ensure, day, now } from './db.js'
import { canReview, stageNames, workTypes } from '../shared/workflow.js'

export function approvalDeskSchema(db, exec) {
  exec(`CREATE TABLE IF NOT EXISTS request_reminders(
  id TEXT PRIMARY KEY,requestId TEXT NOT NULL REFERENCES requests(id),stage TEXT NOT NULL,
  actorId TEXT NOT NULL REFERENCES employees(id),createdAt TEXT NOT NULL,instant INTEGER NOT NULL,
  recipientCount INTEGER NOT NULL CHECK(recipientCount>0)
 );
 CREATE INDEX IF NOT EXISTS request_reminder_last ON request_reminders(requestId,stage,instant DESC);
 CREATE TABLE IF NOT EXISTS approval_batch_items(
  batchId TEXT NOT NULL,requestId TEXT NOT NULL REFERENCES requests(id),stage TEXT NOT NULL,
  actorId TEXT NOT NULL REFERENCES employees(id),createdAt TEXT NOT NULL,
  PRIMARY KEY(batchId,requestId), UNIQUE(requestId,stage)
 );`)
}
const applicant = (user, r) => r.employeeId === user.employeeId || r.submitterId === user.employeeId
export function reminderInfo(db, user, r) {
  if (r.status !== '待审批' || !applicant(user, r)) return null
  const last = db.one(
    'SELECT createdAt,instant FROM request_reminders WHERE requestId=? AND stage=? ORDER BY instant DESC LIMIT 1',
    r.id,
    r.stage,
  )
  const next = last ? last.instant + 86400000 : 0
  return {
    last: last?.createdAt || '',
    available: next <= Date.now(),
    next: next ? new Date(next + 28800000).toISOString().slice(0, 16).replace('T', ' ') : '',
  }
}
function remind(db, user, body, { scopedRequest, reviewers, notice, event }) {
  const { e, r } = scopedRequest(db, user, body.id)
  ensure(applicant(user, r), '仅本人或代发人可以催办', 403)
  ensure(
    r.status === '待审批' && r.stage === body.stage && r.version === body.version,
    '申请进度已变化，请重新打开',
    409,
  )
  const info = reminderInfo(db, user, r)
  ensure(info.available, '本节点已提醒，可在 ' + info.next + ' 后再试', 409)
  const recipients = reviewers(db, e, r)
  ensure(recipients.length, '该节点暂无可用审批人，请联系管理员', 409)
  db.put('request_reminders', {
    id: randomUUID(),
    requestId: r.id,
    stage: r.stage,
    actorId: user.employeeId,
    createdAt: now(),
    instant: Date.now(),
    recipientCount: recipients.length,
  })
  for (const a of recipients)
    notice(
      db,
      a.employeeId,
      'requests',
      r.id,
      '催办 · ' + e.name + '的' + r.type,
      [e.code, r.startDate, stageNames[r.stage]].join(' · '),
    )
  event(db, r, user, '催办', '已发送站内提醒 · ' + stageNames[r.stage])
  return {
    ok: true,
    reminder: reminderInfo(db, user, r),
    events: db.all(
      'SELECT action,actor,role,comment,createdAt FROM request_events WHERE requestId=? ORDER BY rowid',
      r.id,
    ),
  }
}
const lifetime = 10 * 60000
function collect(db, req, commit, { scopedRequest }) {
  const { user, body } = req
  ensure(['admin', 'manager'].includes(user.role), '当前角色不能批量审批', 403)
  const { items } = body
  ensure(Array.isArray(items) && items.length > 0 && items.length <= 25, '请选择 1 至 25 条申请')
  ensure(
    items.every(
      (it) => it && typeof it.id === 'string' && it.id && Number.isSafeInteger(it.version) && it.version > 0,
    ),
    '申请和版本不能为空',
  )
  ensure(new Set(items.map((it) => it.id)).size === items.length, '请勿重复选择同一申请')
  const issuedAt = commit ? body.issuedAt : Date.now()
  ensure(
    Number.isSafeInteger(issuedAt) && issuedAt <= Date.now() && Date.now() - issuedAt < lifetime,
    '审批预览已过期，请重新核对',
    409,
  )
  const evidence = [],
    rows = []
  for (const item of items) {
    const { e, r } = scopedRequest(db, user, item.id)
    ensure(workTypes.includes(r.type), '仅请假、补卡、加班可以批量处理')
    ensure(r.status === '待审批' && r.version === item.version, '申请已变更或已处理，请重新选择', 409)
    ensure(canReview(user, r), '含无权审批或需回避的申请', 403)
    ensure(
      !rows.length || (rows[0].type === r.type && rows[0].stage === r.stage),
      '同一批只允许相同类型和审批节点的申请',
    )
    const history = db.all(
      'SELECT action,actor,role,comment,createdAt FROM request_events WHERE requestId=? ORDER BY rowid',
      r.id,
    )
    const calendar = db.byId('request_flow', r.id).calendar
    const dates = db.all(
      'SELECT * FROM attendance WHERE employeeId=? AND date BETWEEN ? AND ? ORDER BY date',
      e.id,
      day(r.startDate, -1),
      day(r.endDate, 1),
    )
    const shifts = [...new Set([e.shiftId, ...dates.map((d) => d.shiftId)])].map((id) =>
      db.byId('shifts', id),
    )
    const others = db.all(
      `SELECT id,type,status,startDate,endDate,hours FROM requests WHERE employeeId=? AND type IN ('请假','补卡','加班') AND status IN ('待审批','已通过') AND endDate>=? AND startDate<=? AND id<>? ORDER BY id`,
      r.employeeId,
      r.startDate,
      r.endDate,
      r.id,
    )
    const current = dates.find((x) => x.date === r.startDate)
    const first = history.find((h) => h.action === '初审通过')
    const leave = calendar ? JSON.parse(calendar) : null
    evidence.push([
      r,
      e.version,
      e.code,
      e.name,
      e.department,
      e.status,
      e.hireDate,
      history,
      calendar,
      dates,
      shifts,
      others,
    ])
    rows.push({
      ...r,
      name: e.name,
      code: e.code,
      department: e.department,
      earlier: first ? { actor: first.actor, comment: first.comment } : null,
      segment: leave?.segment?.label || '',
      off: leave?.off || [],
      original: r.type === '补卡' && current ? { inTime: current.inTime, outTime: current.outTime } : null,
      otherHours:
        r.type === '加班'
          ? Math.round(others.filter((x) => x.type === '加班').reduce((sum, x) => sum + x.hours, 0) * 100) /
            100
          : 0,
    })
  }
  const token = createHmac('sha256', req.token)
    .update(JSON.stringify([user, issuedAt, now().slice(0, 10), evidence]))
    .digest('hex')
  if (commit) ensure(token === body.token, '申请、排班或人员信息已变化，请重新预览', 409)
  return { issuedAt, rows, token }
}
function processBatch(db, req, commit, handlers) {
  const { user, body } = req
  const state = collect(db, req, commit, handlers)
  const comment = commit && typeof body.comment === 'string' ? body.comment.trim() : ''
  if (commit) {
    ensure(body.confirmed === true, '请逐笔核对并确认本批申请')
    ensure(comment && comment.length <= 500 && !comment.includes('\0'), '请填写 1 至 500 字的共同审批意见')
  }
  const batchId = randomUUID(),
    createdAt = now()
  function run() {
    for (const r of state.rows) {
      try {
        handlers.decide(db, user, { id: r.id, version: r.version, approve: true, comment })
        db.run(
          'INSERT INTO approval_batch_items(batchId,requestId,stage,actorId,createdAt) VALUES(?,?,?,?,?)',
          batchId,
          r.id,
          r.stage,
          user.employeeId,
          createdAt,
        )
      } catch (err) {
        if (err.status) ensure(false, [r.name, r.code, r.startDate, err.message].join(' · '), err.status)
        throw err
      }
    }
  }
  if (!commit) {
    // Run the exact decisions (including their interactions), then roll back every write.
    db.probe(run)
    return state
  }
  run()
  const { stage, type } = state.rows[0],
    count = state.rows.length
  db.log(user.username, '批量审批 · ' + type, [batchId, stageNames[stage], count + ' 单'].join(' · '))
  return { ok: true, batchId, count, next: stage === 'manager' ? 'hr' : 'done' }
}
export function mountApprovalDesk(app, db, auth, handlers) {
  for (const [name, fn] of Object.entries({
    remind: (req) => remind(db, req.user, req.body, handlers),
    'batch-preview': (req) => processBatch(db, req, false, handlers),
    batch: (req) => processBatch(db, req, true, handlers),
  }))
    app.post('/api/approval/' + name, auth, (req, res) => res.json(db.transaction(() => fn(req))))
}
