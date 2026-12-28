import { randomUUID, createHash } from 'node:crypto'
import { ensure, now } from './db.js'
import { notice } from './flows.js'
import { pageBounds, term } from './access.js'
import { captureAccess } from './accessAudit.js'

export function attributeRequestSchema(db, exec) {
  if (!db.all('PRAGMA table_info(attr_definitions)').some((c) => c.name === 'selfPropose'))
    exec('ALTER TABLE attr_definitions ADD COLUMN selfPropose INTEGER NOT NULL DEFAULT 0')
  exec(`CREATE TABLE IF NOT EXISTS attr_proposals(
 id TEXT PRIMARY KEY,employeeId TEXT NOT NULL REFERENCES employees(id),fieldId TEXT NOT NULL REFERENCES attr_definitions(id),
 status TEXT NOT NULL,definitionVersion INTEGER NOT NULL,valueVersion INTEGER NOT NULL,
 proposed TEXT,createdAt TEXT NOT NULL,decidedAt TEXT,decision TEXT,reviewer TEXT);
 CREATE INDEX IF NOT EXISTS attr_proposals_field ON attr_proposals(employeeId,fieldId);
 CREATE INDEX IF NOT EXISTS attr_proposals_owner ON attr_proposals(employeeId,status,createdAt);
 CREATE INDEX IF NOT EXISTS attr_proposals_queue ON attr_proposals(status,createdAt);
 CREATE UNIQUE INDEX IF NOT EXISTS attr_one_proposal ON attr_proposals(employeeId,fieldId) WHERE status='待核对';`)
  // A change of field definition invalidates consent and scope, even if an option returns later.
  for (const [name, action, when] of [
    ['def', 'UPDATE ON attr_definitions', 'fieldId=NEW.id'],
    ['write', 'UPDATE ON attr_values', 'fieldId=NEW.fieldId AND employeeId=NEW.employeeId'],
    ['fill', 'INSERT ON attr_values', 'fieldId=NEW.fieldId AND employeeId=NEW.employeeId'],
    ['exit', "UPDATE OF status ON employees WHEN NEW.status='离职'", 'employeeId=NEW.id'],
    ['disable', 'UPDATE OF disabled ON accounts WHEN NEW.disabled=1', 'employeeId=NEW.employeeId'],
  ]) {
    exec(`CREATE TRIGGER IF NOT EXISTS attr_expire_${name} AFTER ${action} BEGIN
    UPDATE attr_proposals SET status='已失效',proposed=NULL,decidedAt=datetime('now','+8 hours'),decision='相关档案、字段设置或账号已变化，请按当前情况重新核对。'
    WHERE status='待核对' AND ${when}; END;`)
  }
}
const hash = (arr) => createHash('sha256').update(JSON.stringify(arr)).digest('hex')
const exact = (b, keys) =>
  ensure(
    Object.keys(b).every((k) => keys.includes(k)),
    '申请参数无效',
  )
const reviewers = (db, id) =>
  db.all(
    "SELECT e.id FROM employees e JOIN accounts a ON e.id=a.employeeId WHERE a.disabled=0 AND e.id<>? AND e.status<>'离职' AND e.hireDate<=? AND a.role='admin'",
    id,
    now().slice(0, 10),
  )
function readable(db, id, fieldId) {
  const data = db.all(
    `SELECT f.id,f.section,f.label,f.kind,f.options,f.visibility,f.external,f.required,f.version AS definitionVersion,coalesce(v.version,0) AS valueVersion,v.value,
 (SELECT p.id||p.status FROM attr_proposals p WHERE p.employeeId=? AND p.fieldId=f.id ORDER BY p.rowid DESC LIMIT 1) AS lastRequest
 FROM attr_definitions f LEFT JOIN attr_values v ON v.fieldId=f.id AND v.employeeId=?
 WHERE f.selfPropose=1 AND f.archived=0 AND f.visibility IN ('self','department')
 AND (?='' OR f.id=?) ORDER BY f.section,f.rowid`,
    id,
    id,
    fieldId,
    fieldId,
  )
  return data.map(({ lastRequest, ...r }) => {
    const options = JSON.parse(r.options),
      value = JSON.parse(r.value ?? 'null')
    return {
      ...r,
      options,
      value,
      required: !!r.required,
      external: !!r.external,
      retired: r.kind === 'choice' && value != null && !options.includes(value),
      token: hash([id, r.id, r.definitionVersion, r.valueVersion, lastRequest]),
    }
  })
}
function submit(db, u, b, { checked }) {
  exact(b, ['fieldId', 'value', 'token'])
  const id = u.employeeId
  const fieldId = term(b.fieldId, 80)
  ensure(fieldId, '请选择要更正的字段')
  const f = readable(db, id, fieldId)[0]
  ensure(f, '该字段未开放本人更正，请向人事核实', 403)
  ensure(f.token === b.token, '字段已更新，请刷新后重新申请', 409)
  const value = checked(f, b.value)
  ensure(value !== f.value, '新值与当前档案相同')
  ensure(
    !db.one(
      "SELECT id FROM attr_proposals WHERE employeeId=? AND fieldId=? AND status='待核对'",
      id,
      fieldId,
    ),
    '已有待核对申请，请勿重复提交',
    409,
  )
  const people = reviewers(db, id)
  ensure(people.length, '当前没有可独立核对的管理员，请先联系人事', 409)
  const request = randomUUID()
  db.put('attr_proposals', {
    id: request,
    employeeId: id,
    fieldId,
    status: '待核对',
    definitionVersion: f.definitionVersion,
    valueVersion: f.valueVersion,
    proposed: JSON.stringify(value),
    createdAt: now(),
  })
  db.log(u.username, '申请更正扩展档案', request)
  for (const p of people)
    notice(db, p.id, 'attributeReview', request, '扩展档案待核对', '请核对员工提交的更正申请。')
  return { id: request, status: '待核对' }
}
function list(db, u, q, track) {
  exact(q, ['scope', 'status', 'q', 'page', 'pageSize', 'id'])
  const { page, limit, offset } = pageBounds(q, 50)
  const mine = q.scope === 'mine'
  ensure(mine || (q.scope === 'review' && u.role === 'admin'), '仅管理员可处理其他员工的申请', 403)
  const status = term(q.status, 10),
    search = term(q.q, 80),
    requestId = term(q.id, 80)
  const where = [mine ? 'p.employeeId=?' : 'p.employeeId<>?'],
    args = [u.employeeId]
  if (status) {
    ensure(['待核对', '已通过', '已退回', '已撤回', '已失效'].includes(status), '更正状态错误')
    where.push('p.status=?')
    args.push(status)
  }
  if (search) {
    where.push("instr(lower(e.name||' '||e.code),lower(?))>0")
    args.push(search)
  }
  if (requestId) {
    where.push('p.id=?')
    args.push(requestId)
  }
  const from =
    ' FROM attr_proposals p JOIN employees e ON e.id=p.employeeId JOIN attr_definitions f ON f.id=p.fieldId WHERE ' +
    where.join(' AND ')
  const total = db.one('SELECT COUNT(*) AS n' + from, ...args).n
  const items = db.all(
    `SELECT p.id,p.employeeId,e.name,e.code,e.department,p.status,p.createdAt,p.decidedAt,
 CASE WHEN p.definitionVersion=f.version THEN f.section||' / '||f.label ELSE '原字段已变更' END AS field` +
      from +
      " ORDER BY (p.status='待核对') DESC,p.rowid DESC LIMIT ? OFFSET ?",
    ...args,
    limit,
    offset,
  )
  const pending = db
    .all("SELECT fieldId FROM attr_proposals WHERE employeeId=? AND status='待核对'", u.employeeId)
    .map((r) => r.fieldId)
  if (!mine && track)
    captureAccess(
      db,
      u,
      '资料更正列表',
      items.map((r) => r.employeeId),
    )
  return {
    items,
    total,
    page,
    pageSize: limit,
    canSubmit: mine && !!reviewers(db, u.employeeId).length,
    fields: mine
      ? readable(db, u.employeeId, '').map((f) => ({ ...f, pending: pending.includes(f.id) }))
      : [],
  }
}
function detail(db, u, id) {
  const r = db.one(
    `SELECT p.*,e.code,e.name,e.department,e.version AS employeeVersion,f.label,f.section,f.version AS fieldVersion FROM attr_proposals p
 JOIN employees e ON e.id=p.employeeId JOIN attr_definitions f ON f.id=p.fieldId WHERE p.id=?`,
    term(id, 80),
  )
  ensure(r && (u.role === 'admin' || r.employeeId === u.employeeId), '申请不存在或无权查看', 404)
  const { employeeId, code, name, department, status, createdAt, decidedAt, decision, reviewer } = r
  const same = r.definitionVersion === r.fieldVersion
  const result = {
    id,
    employeeId,
    code,
    name,
    department,
    status,
    createdAt,
    decidedAt,
    decision,
    reviewer,
    field: same ? r.section + ' / ' + r.label : '原字段已变更',
    mine: employeeId === u.employeeId,
  }
  if (status === '待核对') {
    const f = readable(db, employeeId, r.fieldId)[0]
    ensure(f && same && f.valueVersion === r.valueVersion, '该申请已过期，请重新打开', 409)
    Object.assign(result, {
      fieldId: f.id,
      current: f.value,
      proposed: JSON.parse(r.proposed),
      external: f.external,
      visibility: f.visibility,
      token: hash([r.id, r.employeeVersion, u.employeeId, f.token, r.proposed]),
    })
  }
  return result
}
function decide(db, u, b, { checked, profile, update }) {
  exact(b, ['id', 'action', 'decision', 'token'])
  const r = detail(db, u, b.id)
  ensure(r.status === '待核对' && r.token === b.token, '申请或员工档案已变化，请重新核对', 409)
  const withdraw = b.action === '撤回'
  ensure(['通过', '退回', '撤回'].includes(b.action), '未知更正操作')
  ensure(withdraw ? r.mine : !r.mine && u.role === 'admin', '仅申请人能撤回，核对人须为另一名管理员', 403)
  const decision = withdraw ? '' : term(b.decision, 240)
  ensure(withdraw || decision, '请填写核对意见，不要重复填写个人信息')
  const status = '已' + b.action
  db.run(
    'UPDATE attr_proposals SET status=?,proposed=NULL,reviewer=?,decision=?,decidedAt=? WHERE id=?',
    status,
    withdraw ? null : u.name,
    decision,
    now(),
    r.id,
  )
  if (status === '已通过') {
    const entry = profile(db, u, r.employeeId)
    const f = entry.fields.find((x) => x.id === r.fieldId && x.selfPropose && x.visibility !== 'hr')
    ensure(f && entry.employee.status !== '离职', '员工或字段已不可用', 409)
    update(db, u, {
      employeeId: r.employeeId,
      version: entry.version,
      values: { [f.id]: checked(f, r.proposed) },
    })
  }
  db.log(u.username, '扩展档案更正' + status, r.id)
  if (!withdraw)
    notice(db, r.employeeId, 'attributeRequest', r.id, '扩展档案更正' + status, '请到档案字段查看办理结果。')
  return { id: r.id, status }
}
export function mountAttributeRequests(app, db, auth, hooks) {
  const path = '/api/attributes/proposals'
  app.get(path, auth, (req, res) => res.json(list(db, req.user, req.query, req.method !== 'HEAD')))
  app.get(path + '/item', auth, (req, res) => {
    const r = detail(db, req.user, req.query.id)
    if (!r.mine && req.method !== 'HEAD') captureAccess(db, req.user, '资料更正详情', [r.employeeId])
    res.json(r)
  })
  for (const [action, fn] of Object.entries({ submit, decide })) {
    app.post(path + '/' + action, auth, (req, res) =>
      res.json(db.transaction(() => fn(db, req.user, req.body, hooks))),
    )
  }
}
