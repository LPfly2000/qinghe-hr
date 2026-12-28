import { randomUUID, createHash } from 'node:crypto'
import { ensure, now, day } from './db.js'
import { getSettings, notice } from './flows.js'
import { routing } from './approvalRules.js'
import { canReview } from '../shared/workflow.js'
import { visibleEmployee } from './access.js'
import { proof } from './performanceCycle.js'
export function promotionSchema(db, exec) {
  exec(`CREATE TABLE IF NOT EXISTS promotion_intents(
 id TEXT PRIMARY KEY,employeeId TEXT NOT NULL REFERENCES employees(id),departmentId TEXT NOT NULL REFERENCES departments(id),
 status TEXT NOT NULL,profile TEXT NOT NULL,reason TEXT NOT NULL,targetLevel TEXT NOT NULL,
 targetPosition TEXT NOT NULL,startDate TEXT NOT NULL,evidence TEXT NOT NULL,createdAt TEXT NOT NULL);
 CREATE UNIQUE INDEX IF NOT EXISTS promotion_pending_by_owner ON promotion_intents(employeeId) WHERE status='待推荐';
 CREATE TABLE IF NOT EXISTS promotion_resolutions(
 id TEXT PRIMARY KEY REFERENCES promotion_intents(id),outcome TEXT NOT NULL,actorId TEXT NOT NULL REFERENCES employees(id),
 actor TEXT NOT NULL,note TEXT NOT NULL,requestId TEXT UNIQUE REFERENCES requests(id),createdAt TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS promotion_nominations(
 id TEXT PRIMARY KEY REFERENCES requests(id),employeeId TEXT NOT NULL REFERENCES employees(id),
 departmentId TEXT NOT NULL REFERENCES departments(id),actorId TEXT NOT NULL REFERENCES employees(id),
 actor TEXT NOT NULL,profile TEXT NOT NULL,sourceId TEXT UNIQUE REFERENCES promotion_intents(id),
 evidence TEXT NOT NULL,createdAt TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS promotion_owner ON promotion_intents(employeeId,createdAt);
 CREATE INDEX IF NOT EXISTS promotion_unit ON promotion_intents(departmentId,status);
 CREATE TABLE IF NOT EXISTS promotion_rechecks(
 id TEXT PRIMARY KEY REFERENCES promotion_records(id),changed TEXT NOT NULL);
 CREATE TRIGGER IF NOT EXISTS promotion_intent_immutable BEFORE UPDATE OF id,employeeId,departmentId,profile,reason,targetLevel,targetPosition,startDate,evidence,createdAt ON promotion_intents
 BEGIN SELECT RAISE(ABORT,'推荐原件不可修改'); END;
 CREATE TRIGGER IF NOT EXISTS promotion_intent_delete BEFORE DELETE ON promotion_intents
 BEGIN SELECT RAISE(ABORT,'推荐原件不可删除'); END;
 CREATE TRIGGER IF NOT EXISTS promotion_intent_replace BEFORE INSERT ON promotion_intents WHEN EXISTS(
 SELECT 1 FROM promotion_intents WHERE id=NEW.id OR (status='待推荐' AND NEW.status='待推荐' AND employeeId=NEW.employeeId))
 BEGIN SELECT RAISE(ABORT,'推荐原件不可替换'); END;
 CREATE TRIGGER IF NOT EXISTS promotion_resolution_final BEFORE UPDATE OF status ON promotion_intents
 WHEN OLD.status<>'待推荐' OR NEW.status NOT IN ('已提名','已退回','已撤回','需重提')
 BEGIN SELECT RAISE(ABORT,'推荐事项已结束'); END;
 CREATE TRIGGER IF NOT EXISTS promotion_alert AFTER UPDATE OF status ON promotion_intents
 WHEN NEW.status='需重提' BEGIN
 INSERT INTO notices(id,employeeId,kind,target,title,body,createdAt)
 VALUES(lower(hex(randomblob(16))),NEW.employeeId,'promotion',NEW.id,'晋升推荐需重提','任职部门或在职状态已变动，请核对后重新提交。',datetime('now','+8 hours'));
 END;
 CREATE TRIGGER IF NOT EXISTS promotion_moved AFTER UPDATE OF department ON employees
 WHEN OLD.department<>NEW.department AND EXISTS(SELECT 1 FROM departments WHERE name=OLD.department)
 BEGIN
 INSERT INTO notices(id,employeeId,kind,target,title,body,createdAt)
 SELECT lower(hex(randomblob(16))),a.employeeId,'requests',r.id,'晋升申请需核实','申请人已调整部门，请核对审批与生效安排。',datetime('now','+8 hours')
 FROM requests r JOIN request_flow f ON r.id=f.id JOIN accounts a ON a.disabled=0 AND (a.role='admin' OR a.employeeId=NEW.id)
 JOIN employees u ON u.id=a.employeeId AND u.status<>'离职' AND u.hireDate<=date('now','+8 hours')
 WHERE r.employeeId=NEW.id AND r.type='晋升' AND (r.status='待审批' OR f.effect IN ('待生效','需复核'));
 END;
 CREATE TRIGGER IF NOT EXISTS promotion_transfer AFTER UPDATE OF department,status ON employees
 WHEN NEW.status='离职' OR OLD.department<>NEW.department
 BEGIN
 UPDATE promotion_intents SET status='需重提' WHERE employeeId=NEW.id AND status='待推荐'
 AND (NEW.status='离职' OR departmentId<>(SELECT id FROM departments WHERE name=NEW.department));
 END;`)
  // Live department permissions determine the queue. A new manager gets one link
  // to the oldest item, never a copy of the former manager's data or permissions.
  for (const [name, when, person] of [
    ['new', "INSERT ON accounts WHEN NEW.role='manager' AND NEW.disabled=0", 'NEW.employeeId'],
    [
      'enabled',
      "UPDATE OF role,disabled ON accounts WHEN NEW.role='manager' AND NEW.disabled=0 AND (OLD.role<>'manager' OR OLD.disabled<>0)",
      'NEW.employeeId',
    ],
    [
      'arrived',
      'UPDATE OF department ON employees WHEN NEW.department<>OLD.department AND EXISTS(SELECT 1 FROM departments WHERE name=OLD.department)',
      'NEW.id',
    ],
  ]) {
    exec(`CREATE TRIGGER IF NOT EXISTS promotion_manager_${name} AFTER ${when}
      BEGIN
      INSERT INTO notices(id,employeeId,kind,target,title,body,createdAt)
      SELECT lower(hex(randomblob(16))),m.id,'promotion',x.id,'有待接手的晋升推荐','请在晋升管理中查看本部门待推荐事项。',datetime('now','+8 hours')
      FROM accounts a JOIN employees m ON m.id=a.employeeId JOIN departments d ON d.name=m.department
      JOIN promotion_intents x ON x.departmentId=d.id AND x.status='待推荐' AND x.employeeId<>m.id
      JOIN employees u ON u.id=x.employeeId AND u.department=m.department
      WHERE a.role='manager' AND a.disabled=0 AND m.id=${person} AND m.status<>'离职' AND m.hireDate<=date('now','+8 hours')
      ORDER BY x.rowid LIMIT 1;
      END;`)
  }
  // Alert the owner only when the last other manager in that department leaves.
  for (const [name, when, unit] of [
    [
      'lost',
      "UPDATE OF role,disabled ON accounts WHEN OLD.role='manager' AND OLD.disabled=0 AND (NEW.role<>'manager' OR NEW.disabled<>0)",
      '(SELECT department FROM employees WHERE id=OLD.employeeId)',
    ],
    [
      'left',
      "UPDATE OF department ON employees WHEN NEW.department<>OLD.department AND EXISTS(SELECT 1 FROM accounts WHERE employeeId=OLD.id AND disabled=0 AND role='manager')",
      'OLD.department',
    ],
  ]) {
    exec(`CREATE TRIGGER IF NOT EXISTS promotion_manager_${name} AFTER ${when}
      BEGIN
      INSERT INTO notices(id,employeeId,kind,target,title,body,createdAt)
      SELECT lower(hex(randomblob(16))),u.id,'promotion',x.id,'晋升推荐暂缺主管','可等待新主管接手、联系管理员，或撤回后直接提交。',datetime('now','+8 hours')
      FROM departments d JOIN promotion_intents x ON x.departmentId=d.id AND x.status='待推荐'
      JOIN employees u ON u.id=x.employeeId AND u.department=d.name
      WHERE d.name=${unit} AND NOT EXISTS (
        SELECT 1 FROM accounts a JOIN employees m ON m.id=a.employeeId WHERE a.role='manager' AND a.disabled=0
        AND m.department=d.name AND m.id<>u.id AND m.status<>'离职' AND m.hireDate<=date('now','+8 hours'));
      END;`)
  }
  for (const table of ['promotion_resolutions', 'promotion_nominations', 'promotion_rechecks']) {
    const extra =
      table === 'promotion_rechecks'
        ? '0'
        : table === 'promotion_resolutions'
          ? 'requestId=NEW.requestId'
          : 'sourceId=NEW.sourceId'
    exec(`CREATE TRIGGER IF NOT EXISTS keep_${table}_u BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT,'晋升依据不可修改'); END;
   CREATE TRIGGER IF NOT EXISTS keep_${table}_d BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT,'晋升依据不可删除'); END;
   CREATE TRIGGER IF NOT EXISTS keep_${table}_i BEFORE INSERT ON ${table} WHEN EXISTS(SELECT 1 FROM ${table} WHERE id=NEW.id OR ${extra}) BEGIN SELECT RAISE(ABORT,'晋升依据不可替换'); END;`)
  }
}
export function mountPromotions(app, db, auth) {
  app.get('/api/promotions/options', auth, (req, res) => {
    const e = db.byId('employees', req.user.employeeId)
    const pending = db.one("SELECT id FROM promotion_intents WHERE employeeId=? AND status='待推荐'", e.id)
    res.json({ managerReady: pathFor(db, e).managerReady, own: pending?.id })
  })
  app.get('/api/promotions/inbox', auth, (req, res) => res.json(inbox(db, req.user)))
  app.get('/api/promotions/intent', auth, (req, res) => res.json(readIntent(db, req.user, req.query.id)))
  for (const op of ['seek', 'return', 'withdraw']) {
    app.post('/api/promotions/' + op, auth, (req, res) =>
      res.json(
        db.transaction(() =>
          op === 'seek' ? seek(db, req.user, req.body) : resolveIntent(db, req.user, op, req.body),
        ),
      ),
    )
  }
}
const today = () => now().slice(0, 10)
const allow = (x) => ensure(x, '无权查看或处理本次推荐', 403)
const check = (x, message) => ensure(x, message, 409)
function fields(b, allowed) {
  ensure(
    b && typeof b === 'object' && !Array.isArray(b) && Object.keys(b).every((k) => allowed.includes(k)),
    '推荐信息字段不正确',
  )
}
function text(x, name, n = 80, optional = false) {
  ensure(
    typeof x === 'string' && x.length <= n && (optional || x.trim()) && !x.includes('\0'),
    '请填写' + name + '（最多 ' + n + ' 字）',
  )
  return x.trim()
}
function assignment(e) {
  return {
    department: e.department,
    position: e.position,
    level: e.level,
    status: e.status,
    hireDate: e.hireDate,
  }
}
const departmentId = (db, e) => db.one('SELECT id FROM departments WHERE name=?', e.department)?.id
function samePost(db, e, x) {
  const old = JSON.parse(x.profile)
  return (
    x.departmentId === departmentId(db, e) &&
    ['position', 'level', 'status', 'hireDate'].every((k) => old[k] === e[k])
  )
}
function recipients(db, e) {
  return db.all(
    `SELECT a.employeeId,a.role FROM accounts a JOIN employees u ON u.id=a.employeeId
 WHERE a.disabled=0 AND u.status<>'离职' AND u.hireDate<=? AND u.id<>?
 AND (a.role='admin' OR (a.role='manager' AND u.department=?))`,
    today(),
    e.id,
    e.department,
  )
}
function evidenceFor(db, id, refs = []) {
  ensure(Array.isArray(refs) && refs.length <= 5, '绩效依据最多引用 5 个周期')
  const out = refs.map((ref) => {
    fields(ref, ['period', 'token'])
    const item = proof(db, id, text(ref.period, '绩效周期'))
    check(item.token === ref.token, '绩效依据已更新，请重新核对')
    return item
  })
  ensure(new Set(out.map((x) => x.period)).size === out.length, '绩效依据不可重复')
  return out
}
function differences(db, id, items) {
  const changed = []
  for (const before of items) {
    let current = null
    try {
      current = proof(db, id, before.period)
    } catch (error) {
      if (error.status !== 409) throw error
    }
    if (current?.token !== before.token)
      changed.push({ period: before.period, token: current?.token || null, total: current?.total ?? null })
  }
  return changed
}
function unfinished(db, employeeId, except = '') {
  return db.one(
    `SELECT 1 FROM requests r LEFT JOIN request_flow f ON f.id=r.id
 WHERE r.type='晋升' AND r.employeeId=? AND r.id<>? AND (r.status='待审批' OR f.effect IN ('待生效','需复核'))`,
    employeeId,
    except,
  )
}
function pathFor(db, e) {
  const users = recipients(db, e)
  const { route } = routing(db, getSettings(db), e, '晋升', 0)
  const stages = route === 'double' ? ['manager', 'hr'] : [route]
  const canSubmit = (actor) =>
    stages.every((stage) =>
      users.some((u) => canReview(u, { employeeId: e.id, submitterId: actor, stage, status: '待审批' })),
    )
  return {
    users,
    canSubmit,
    managerReady: users.some((u) => u.role === 'manager' && canSubmit(u.employeeId)),
  }
}
function seek(db, user, b) {
  fields(b, ['targetLevel', 'targetPosition', 'startDate', 'reason', 'evidence'])
  const e = db.byId('employees', user.employeeId)
  allow(e && e.status !== '离职' && e.hireDate <= today())
  check(
    !db.one("SELECT 1 FROM promotion_intents WHERE employeeId=? AND status='待推荐'", e.id),
    '已有待推荐事项，请先查看或撤回',
  )
  check(!unfinished(db, e.id), '已有晋升申请待处理或待生效，请先处理原申请')
  const { users: receivers, managerReady } = pathFor(db, e)
  check(managerReady, '主管代提后缺少独立审批人或部门暂无主管，请直接提交正式申请，或联系管理员核对审批账号')
  const startDate = b.startDate
  ensure(
    typeof startDate === 'string' &&
      /^20\d\d-\d\d-\d\d$/.test(startDate) &&
      Number.isFinite(Date.parse(startDate)) &&
      day(startDate, 0) === startDate &&
      startDate >= e.hireDate,
    '请填写有效的拟生效日期',
  )
  const id = randomUUID()
  db.put('promotion_intents', {
    id,
    employeeId: e.id,
    departmentId: departmentId(db, e),
    status: '待推荐',
    profile: JSON.stringify(assignment(e)),
    reason: text(b.reason, '业绩与推荐理由', 2000),
    targetLevel: text(b.targetLevel, '目标职级'),
    targetPosition: text(b.targetPosition ?? '', '目标岗位', 80, true),
    startDate,
    evidence: JSON.stringify(evidenceFor(db, e.id, b.evidence)),
    createdAt: now(),
  })
  for (const u of receivers)
    notice(db, u.employeeId, 'promotion', id, '收到晋升推荐申请', '请在晋升管理中查看当前有权限处理的推荐。')
  db.log(user.username, '申请晋升推荐', id)
  return { ok: true, id }
}
function accessible(db, user, id) {
  const x = db.byId('promotion_intents', text(id, '推荐编号'))
  allow(x && x.id === id)
  const e = visibleEmployee(db, user, x.employeeId)
  allow(
    user.role === 'admin' ||
      user.employeeId === e.id ||
      (user.role === 'manager' && x.departmentId === departmentId(db, e) && x.status !== '需重提'),
  )
  return { x, e }
}
function readIntent(db, user, id) {
  const { x, e } = accessible(db, user, id)
  const evidence = JSON.parse(x.evidence)
  const pending = x.status === '待推荐'
  const changed = pending ? differences(db, e.id, evidence) : []
  const handler = pending && user.employeeId !== e.id
  const path = pathFor(db, e)
  const routeBlocked = handler && !path.canSubmit(user.employeeId)
  return {
    row: { ...x, profile: JSON.parse(x.profile), name: e.name, code: e.code, evidence },
    resolution: db.byId('promotion_resolutions', id),
    postChanged: !samePost(db, e, x),
    changed,
    canReturn: handler,
    routeBlocked,
    managerReady: path.managerReady,
    canWithdraw: pending && user.employeeId === e.id,
    canNominate:
      handler &&
      !routeBlocked &&
      samePost(db, e, x) &&
      !changed.length &&
      e.status !== '离职' &&
      !unfinished(db, e.id),
  }
}
function inbox(db, user) {
  const args = []
  let scope = ''
  if (!['manager', 'admin'].includes(user.role)) {
    scope = 'WHERE x.employeeId=?'
    args.push(user.employeeId)
  }
  if (user.role === 'manager') {
    scope = "WHERE x.employeeId=? OR (e.department=? AND x.departmentId=? AND x.status<>'需重提')"
    args.push(user.employeeId, user.department, departmentId(db, user))
  }
  const rows = db.all(
    `SELECT x.id,x.employeeId,e.name,e.code,x.createdAt,x.status,x.targetLevel,x.targetPosition,x.startDate,r.requestId
 FROM promotion_intents x JOIN employees e ON x.employeeId=e.id LEFT JOIN promotion_resolutions r ON r.id=x.id
 ${scope} ORDER BY x.status='待推荐' DESC,x.rowid DESC`,
    ...args,
  )
  const active = rows.filter((x) => x.status === '待推荐')
  const self = db.byId('employees', user.employeeId)
  return {
    rows,
    pending: active.length,
    waiting: active.filter((x) => x.employeeId !== self.id).length,
    own: active.find((x) => x.employeeId === self.id)?.id,
    managerReady: pathFor(db, self).managerReady,
  }
}
function closeIntent(db, user, x, outcome, note, requestId = null) {
  const result = db.run("UPDATE promotion_intents SET status=? WHERE id=? AND status='待推荐'", outcome, x.id)
  check(result.changes === 1, '该推荐已处理，请刷新')
  db.put('promotion_resolutions', {
    id: x.id,
    outcome,
    actorId: user.employeeId,
    actor: user.name,
    note,
    requestId,
    createdAt: now(),
  })
  db.log(user.username, '晋升推荐 · ' + outcome, x.id)
  if (user.employeeId !== x.employeeId)
    notice(
      db,
      x.employeeId,
      'promotion',
      x.id,
      '晋升推荐' + outcome,
      requestId ? '已发起正式申请，请查看审批进度。' : '请在晋升管理中查看处理意见。',
    )
  return { ok: true }
}
function resolveIntent(db, user, op, b) {
  fields(b, ['id', 'note'])
  const { x } = accessible(db, user, b.id)
  const own = user.employeeId === x.employeeId
  allow(op === 'withdraw' ? own : !own)
  return closeIntent(db, user, x, own ? '已撤回' : '已退回', text(b.note ?? '', '处理意见', 1000, own))
}
// Called in the request's write transaction. The client sends references, never scores or identity.
export function captureNomination(db, user, row, e, id) {
  const r = db.byId('requests', id)
  if (r.type !== '晋升') return
  const source = row.promotionIntentId
  ensure(
    source == null || (typeof source === 'string' && source.trim() === source && source.length),
    '推荐编号无效',
  )
  const existing = db.one("SELECT id FROM promotion_intents WHERE employeeId=? AND status='待推荐'", e.id)
  if (!source) check(!existing, '已有待推荐事项，请先从推荐列表提名、退回或撤回')
  const evidence = evidenceFor(db, e.id, row.promotionEvidence)
  if (source) {
    const { x } = accessible(db, user, source)
    allow(e.id === x.employeeId && user.employeeId !== e.id)
    check(x.status === '待推荐' && samePost(db, e, x), '任职信息已变化或推荐已关闭，请刷新核对')
    check(!unfinished(db, e.id, id), '已有晋升待办，请核实处理进度')
    const original = JSON.parse(x.evidence)
    check(
      original.every((before) =>
        evidence.some((p) => p.period === before.period && p.token === before.token),
      ),
      '员工引用材料未保留或已变化，请退回本人重新核对',
    )
    closeIntent(db, user, x, '已提名', r.reason, id)
  }
  const profile = {
    ...assignment(e),
    code: e.code,
    name: e.name,
    reason: r.reason,
    targetLevel: r.targetLevel,
    targetPosition: r.targetPosition,
    startDate: r.startDate,
  }
  db.put('promotion_nominations', {
    id,
    employeeId: e.id,
    departmentId: departmentId(db, e),
    actorId: user.employeeId,
    actor: user.name,
    profile: JSON.stringify(profile),
    sourceId: source || null,
    evidence: JSON.stringify(evidence),
    createdAt: now(),
  })
  db.log(user.username, '留存晋升提名', id + ' · ' + evidence.length + ' 个冻结周期')
}
function compare(db, x) {
  const evidence = JSON.parse(x.evidence)
  const changed = differences(db, x.employeeId, evidence)
  const ack = changed.length
    ? createHash('sha256')
        .update(JSON.stringify([x.id, changed]))
        .digest('hex')
    : null
  return { changed, evidence, ack }
}
export function verifyNomination(db, user, r, approve, ack, evidence) {
  const x = db.byId('promotion_nominations', r.id)
  if (!x) return null
  allow(x.employeeId === r.employeeId && user.employeeId !== x.employeeId && user.employeeId !== x.actorId)
  if (user.role === 'manager' && x.departmentId !== departmentId(db, user)) {
    check(!approve, '提名后部门发生变化，请驳回后重新发起')
    allow(Array.isArray(evidence) && !evidence.length)
    return null
  }
  const diff = compare(db, x)
  if (approve && diff.ack) check(diff.ack === ack, '提名材料已变化或解冻，请重新打开并确认核对结果')
  if (approve && ack && !diff.ack) check(false, '提名材料版本已变化，请重新打开')
  return diff
}
export function packet(db, user, e, r) {
  const x = db.byId('promotion_nominations', r.id)
  const flow = db.byId('request_flow', r.id)
  const original = x?.departmentId || JSON.parse(flow?.profile || 'null')?.departmentId
  if (user.role === 'manager' && e.id !== user.employeeId && original && original !== departmentId(db, e))
    return { restricted: true }
  const log = db.one(
    "SELECT before,after,effectiveDate,createdAt FROM employee_changes WHERE employeeId=? AND requestId=? AND action='晋升' ORDER BY rowid DESC LIMIT 1",
    e.id,
    r.id,
  )
  const actual = log && {
    before: assignment(JSON.parse(log.before || '{}')),
    after: assignment(JSON.parse(log.after)),
    date: log.effectiveDate,
    time: log.createdAt,
  }
  if (!x) return { actual }
  allow(x.employeeId === e.id)
  const source = x.sourceId
    ? db.one(
        'SELECT reason,targetLevel,targetPosition,startDate,createdAt FROM promotion_intents WHERE id=?',
        x.sourceId,
      )
    : null
  return {
    ...compare(db, x),
    actual,
    source,
    actor: x.actor,
    self: x.actorId === x.employeeId,
    profile: JSON.parse(x.profile),
    createdAt: x.createdAt,
  }
}
