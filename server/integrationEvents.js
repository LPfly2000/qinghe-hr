import { randomUUID } from 'node:crypto'
import { ensure } from './db.js'

export const eventResources = [
  'departments',
  'employees',
  'attendance',
  'workflows',
  'reviews',
  'training',
  'payroll',
]
export const eventScopes = eventResources.map((r) => 'events:' + r)
const period = "datetime('now','+8 hours','-30 days')"
const today = "date('now','+8 hours')"
// A topic's sequence survives pruning. The private row number only bounds total disk usage.
const purge = `DELETE FROM integration_events WHERE n<=(SELECT COALESCE(MAX(n),0)-100000 FROM integration_events);
 DELETE FROM integration_events WHERE createdAt<${period};`
export function pruneIntegrationEvents(db) {
  if (!db.one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='integration_events'")) return
  for (const sql of purge.split(';').filter(Boolean)) db.run(sql)
  db.run(`DELETE FROM integration_subscriptions WHERE expires<${today}`)
}

export function setupEvents(db) {
  db.run(`CREATE TABLE IF NOT EXISTS integration_topics(
 resource TEXT PRIMARY KEY, tail INTEGER NOT NULL DEFAULT 0, floor INTEGER NOT NULL DEFAULT 0)`)
  for (const r of eventResources) db.run('INSERT OR IGNORE INTO integration_topics(resource) VALUES(?)', r)
  db.run(`CREATE TABLE IF NOT EXISTS integration_events(
 n INTEGER PRIMARY KEY AUTOINCREMENT,resource TEXT NOT NULL,seq INTEGER NOT NULL,createdAt TEXT NOT NULL,
 action TEXT NOT NULL,resourceId TEXT NOT NULL,version INTEGER NOT NULL,employeeId TEXT,deptId TEXT,
 UNIQUE(resource,seq))`)
  db.run('CREATE INDEX IF NOT EXISTS integration_event_age ON integration_events(createdAt)')
  db.run(`CREATE TABLE IF NOT EXISTS integration_subscriptions(
 keyId TEXT NOT NULL REFERENCES integration_keys(id) ON DELETE CASCADE,resource TEXT NOT NULL REFERENCES integration_topics(resource),
 expires TEXT NOT NULL,role TEXT NOT NULL,employeeId TEXT NOT NULL,deptId TEXT NOT NULL,
 start INTEGER NOT NULL,checkpoint INTEGER NOT NULL,pending INTEGER,receipt TEXT,lastReceipt TEXT,
 PRIMARY KEY(keyId,resource)) WITHOUT ROWID`)
  db.run(
    'CREATE INDEX IF NOT EXISTS integration_subscription_active ON integration_subscriptions(resource,expires)',
  )
  db.run(`CREATE TRIGGER IF NOT EXISTS integration_revoked AFTER UPDATE OF revoked ON integration_keys
 WHEN NEW.revoked=1 BEGIN DELETE FROM integration_subscriptions WHERE keyId=NEW.id; END`)
  // Reassignment cannot reactivate stale subscriptions if an account later moves back.
  db.run(`CREATE TRIGGER IF NOT EXISTS integration_account_change AFTER UPDATE OF employeeId,role,disabled ON accounts
 WHEN OLD.role IS NOT NEW.role OR OLD.employeeId IS NOT NEW.employeeId OR NEW.disabled=1
 BEGIN DELETE FROM integration_subscriptions WHERE keyId IN (SELECT id FROM integration_keys WHERE username=NEW.username); END`)
  db.run(`CREATE TRIGGER IF NOT EXISTS integration_transfer AFTER UPDATE OF department,status ON employees
 WHEN OLD.department IS NOT NEW.department OR NEW.status='离职'
 BEGIN DELETE FROM integration_subscriptions WHERE employeeId=NEW.id AND (NEW.status='离职' OR deptId IS NOT (SELECT id FROM departments WHERE name=NEW.department)); END`)
  db.run(`CREATE TRIGGER IF NOT EXISTS integration_floor AFTER DELETE ON integration_events
 BEGIN UPDATE integration_topics SET floor=max(floor,OLD.seq) WHERE resource=OLD.resource; END`)
  db.run(`CREATE TRIGGER IF NOT EXISTS integration_bound AFTER INSERT ON integration_events WHEN NEW.n%256=0
 BEGIN ${purge} END`)
  // Only fixed source names and expressions. Never serialize a row or a free-form event label.
  function capture(resource, table, op, action, owner, when = '1', id = 'NEW.id', version = 'NEW.version') {
    const department =
      owner === 'NULL'
        ? 'NULL'
        : `(SELECT d.id FROM departments d JOIN employees e ON e.department=d.name WHERE e.id=${owner})`
    db.run(`CREATE TRIGGER IF NOT EXISTS qhe_${table}_${op} AFTER ${op} ON ${table}
    WHEN EXISTS(SELECT 1 FROM integration_subscriptions WHERE resource='${resource}' AND expires>=${today}) AND (${when})
    BEGIN
     UPDATE integration_topics SET tail=tail+1 WHERE resource='${resource}';
     INSERT INTO integration_events(resource,seq,createdAt,action,resourceId,version,employeeId,deptId)
     SELECT resource,tail,datetime('now','+8 hours'),${action},${id},${version},${owner},${department}
     FROM integration_topics WHERE resource='${resource}';
    END`)
  }
  // Ignore the nested version-only update made by each table's revision trigger.
  for (const [resource, table, fields, employee] of [
    ['departments', 'departments', 'name head', 'NULL'],
    [
      'employees',
      'employees',
      'code name department position level status hireDate contractEnd shiftId',
      'NEW.id',
    ],
    [
      'attendance',
      'attendance',
      'employeeId date shiftId inTime outTime status inDay outDay actualBreakMinutes',
      'NEW.employeeId',
    ],
    [
      'workflows',
      'request_flow',
      'stage effect route',
      '(SELECT employeeId FROM requests WHERE id=NEW.id)',
    ],
    [
      'reviews',
      'reviews',
      'employeeId period goal weight score feedback selfScore selfNote response reply',
      'NEW.employeeId',
    ],
    ['training', 'talent_tasks', 'status due', 'NEW.employeeId'],
  ]) {
    capture(resource, table, 'INSERT', "'created'", employee)
    const diff = fields
      .split(' ')
      .map((f) => 'OLD.' + f + ' IS NOT NEW.' + f)
      .join(' OR ')
    capture(
      resource,
      table,
      'UPDATE',
      "'updated'",
      employee,
      diff,
      'NEW.id',
      'CASE WHEN NEW.version=OLD.version THEN OLD.version+1 ELSE NEW.version END',
    )
    capture(
      resource,
      table,
      'DELETE',
      "'deleted'",
      employee.replaceAll('NEW.', 'OLD.'),
      '1',
      'OLD.id',
      'OLD.version',
    )
  }
  capture(
    'payroll',
    'pay_events',
    'INSERT',
    `CASE NEW.action WHEN '更正重发工资单' THEN 'corrected' WHEN '作废已发布工资单' THEN 'voided' ELSE 'published' END`,
    'NEW.employeeId',
    "NEW.internal=0 AND NEW.action IN ('发布工资单','批量发布工资单','更正重发工资单','作废已发布工资单')",
    'NEW.slipId',
    '(SELECT version FROM payroll WHERE id=NEW.slipId)',
  )
  pruneIntegrationEvents(db)
}

export function subscribe(db, keyId, scopes) {
  for (const scope of eventScopes.filter((s) => scopes.includes(s))) {
    const row = db.run(
      `INSERT INTO integration_subscriptions(keyId,resource,expires,role,employeeId,deptId,start,checkpoint)
    SELECT k.id,t.resource,k.expires,a.role,e.id,d.id,t.tail,t.tail FROM integration_keys k
    JOIN accounts a ON a.username=k.username JOIN employees e ON e.id=a.employeeId
    JOIN departments d ON d.name=e.department JOIN integration_topics t ON t.resource=? WHERE k.id=?`,
      scope.slice(7),
      keyId,
    )
    ensure(row.changes === 1, '绑定账号缺少有效部门，无法订阅', 409)
  }
}
const live = ` FROM integration_subscriptions s JOIN integration_topics t ON s.resource=t.resource
 JOIN integration_keys k ON k.id=s.keyId JOIN accounts a ON a.username=k.username JOIN employees e ON e.id=a.employeeId
 JOIN departments d ON d.name=e.department`
const active = `a.role=s.role AND a.employeeId=s.employeeId AND d.id=s.deptId AND a.disabled=0 AND e.status<>'离职'
 AND e.hireDate<=${today} AND k.revoked=0 AND s.expires>=${today} AND k.expires>=${today}`
export function subscriptionInfo(db) {
  const result = new Map()
  for (const row of db.all(
    `SELECT keyId,s.resource, checkpoint, pending, checkpoint<floor AS gap,(${active}) AS active${live}`,
  )) {
    if (!result.has(row.keyId)) result.set(row.keyId, [])
    result.get(row.keyId).push({
      resource: row.resource,
      checkpoint: row.checkpoint,
      pending: row.pending,
      gap: !!row.gap,
      active: !!row.active,
    })
  }
  return result
}
function subscription(db, req, resource) {
  ensure(eventResources.includes(resource), '请选择有效的事件主题')
  ensure(req.integration.scopes.includes('events:' + resource), '密钥未订阅此事件主题', 403)
  const row = db.one(
    `SELECT s.*,t.floor,t.tail${live} WHERE ${active} AND s.keyId=? AND s.resource=?`,
    req.integration.id,
    resource,
  )
  ensure(row, '订阅账号、角色或部门已变更，请管理员重新签发密钥', 403)
  return row
}
function log(db, req, action, resource, n) {
  db.log(req.user.username + ' · ' + req.integration.prefix, action, resource + ' · ' + n)
}
function pull(db, req, idleReads) {
  const { resource, after, pageSize = '50', recover = 'false' } = req.query
  ensure(
    Object.keys(req.query).every((k) => ['resource', 'pageSize', 'after', 'recover'].includes(k)),
    '事件查询参数无效',
  )
  ensure(
    typeof pageSize === 'string' && /^[1-9]\d{0,2}$/.test(pageSize) && Number(pageSize) <= 200,
    '每页允许 1 至 200 条',
  )
  const replay = after !== undefined
  ensure(
    !replay ||
      (typeof after === 'string' &&
        /^(0|[1-9]\d{0,15})$/.test(after) &&
        Number.isSafeInteger(Number(after))),
    '请提供有效的重放序号',
  )
  ensure(['true', 'false'].includes(recover) && !(replay && recover === 'true'), '恢复与重放不可同时使用')
  const s = subscription(db, req, resource)
  const floor = Math.max(s.floor, s.start)
  const gap = s.checkpoint < floor
  const from = replay
    ? after === '0'
      ? floor
      : Number(after)
    : gap && recover === 'true'
      ? floor
      : s.checkpoint
  ensure(from >= floor && from <= s.tail, '事件位置已过期或超出订阅范围，请先核对全量数据再恢复', 409)
  const retry = !replay && !gap && s.receipt
  const end = retry ? s.pending : Math.min(s.tail, from + Number(pageSize))
  // Keep the range stable for retries, but recompute the authorized subset every time.
  let filter = '',
    args = []
  if (resource !== 'departments' && s.role !== 'admin') {
    if (s.role === 'manager') {
      filter =
        ' AND deptId=? AND EXISTS (SELECT 1 FROM employees e WHERE e.id=x.employeeId AND e.department=?)'
      args = [s.deptId, req.user.department]
    } else {
      filter = ' AND employeeId=?'
      args = [s.employeeId]
    }
  }
  const data = db.all(
    `SELECT seq,createdAt,resource||'.'||action AS type,resourceId,version FROM integration_events x
 WHERE resource=? AND seq>? AND seq<=?${filter} ORDER BY seq`,
    resource,
    from,
    end,
    ...args,
  )
  let receipt = null
  if (!replay && (end > from || gap)) {
    receipt = retry || randomUUID()
    if (!retry)
      db.run(
        'UPDATE integration_subscriptions SET checkpoint=?,pending=?,receipt=?,lastReceipt=? WHERE keyId=? AND resource=?',
        from,
        end,
        receipt,
        gap ? null : s.lastReceipt,
        s.keyId,
        resource,
      )
  }
  // A quiet polling integration must not create an audit entry every few seconds.
  const idleKey = s.keyId + ':' + resource
  const time = Date.now()
  if (replay || receipt) {
    log(
      db,
      req,
      replay ? '事件重放' : gap ? '事件缺口恢复' : '事件拉取',
      resource,
      from + ' → ' + end + ' · ' + data.length + ' 条',
    )
  } else if ((idleReads.get(idleKey) || 0) <= time) {
    if (idleReads.size >= 2048) idleReads.clear()
    idleReads.set(idleKey, time + 3600000)
    log(db, req, '事件空轮询', resource, end)
  }
  return { data, nextAfter: end, hasMore: end < s.tail, receipt }
}
function ack(db, req) {
  const { resource, receipt } = req.body || {}
  ensure(
    !Object.keys(req.query).length &&
      Object.keys(req.body || {}).length === 2 &&
      typeof receipt === 'string' &&
      /^[a-f0-9-]{36}$/.test(receipt),
    '请提供主题和有效的事件回执',
  )
  const s = subscription(db, req, resource)
  if (receipt !== s.lastReceipt) {
    ensure(receipt === s.receipt && s.checkpoint >= s.floor, '回执过期或与待确认页不匹配，请重新拉取', 409)
    db.run(
      'UPDATE integration_subscriptions SET checkpoint=pending,pending=NULL,lastReceipt=receipt,receipt=NULL WHERE keyId=? AND resource=?',
      s.keyId,
      resource,
    )
    log(db, req, '确认事件', resource, s.pending)
  }
  return { data: { checkpoint: receipt === s.lastReceipt ? s.checkpoint : s.pending } }
}
export function mountEventRoutes(app, db) {
  const idleReads = new Map()
  app.head('/api/v1/events', (_req, res) => res.sendStatus(405))
  for (const [method, path, fn] of [
    ['get', '/events', pull],
    ['post', '/events/ack', ack],
  ]) {
    app[method]('/api/v1' + path, (req, res) => {
      // Expiry must survive a 409 returned by the following transaction.
      if (db.one(`SELECT 1 FROM integration_events WHERE createdAt<${period} LIMIT 1`))
        db.transaction(() => pruneIntegrationEvents(db))
      res.json(db.transaction(() => fn(db, req, idleReads)))
    })
  }
}
