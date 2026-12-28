import { randomUUID } from 'node:crypto'
import { ensure, now, day } from './db.js'
import { getSettings, notice, leaveOptions } from './flows.js'
import { pageBounds, term } from './access.js'
import { catalog } from '../shared/catalog.js'

export function employeeServiceSchema(db, exec) {
  exec(`CREATE TABLE IF NOT EXISTS phone_changes(
 id TEXT PRIMARY KEY,employeeId TEXT NOT NULL REFERENCES employees(id), employeeVersion INTEGER NOT NULL,
 proposed TEXT NOT NULL, status TEXT NOT NULL, updated TEXT NOT NULL, version INTEGER NOT NULL);
 CREATE UNIQUE INDEX IF NOT EXISTS one_pending_phone ON phone_changes(employeeId) WHERE status='待核对';
 CREATE INDEX IF NOT EXISTS my_phone ON phone_changes(employeeId,updated);
 CREATE TABLE IF NOT EXISTS service_events(
 id TEXT PRIMARY KEY,target TEXT NOT NULL,actor TEXT NOT NULL, action TEXT NOT NULL, message TEXT NOT NULL, created TEXT NOT NULL, draft TEXT);
 CREATE INDEX IF NOT EXISTS service_target ON service_events(target);
 CREATE TRIGGER IF NOT EXISTS expire_phone AFTER UPDATE ON employees
 WHEN NEW.status='离职' OR NEW.phone IS NOT OLD.phone
 BEGIN
 UPDATE phone_changes SET status='已失效',proposed='',version=version+1,updated=strftime('%Y-%m-%d %H:%M:%S','now','+8 hours') WHERE status='待核对' AND employeeId=NEW.id;
 END;`)
}

const allow = (x) => ensure(x, '无权办理该事项', 403)
const text = (v, max = 800) => {
  ensure(
    typeof v === 'string' && v.trim() && v.length <= max && !v.includes('\0'),
    '请填写有效内容，最多 ' + max + ' 字',
  )
  return v.trim()
}
const staff = (db, id) =>
  db.one(
    'SELECT id,code,name,position,department,level,status,hireDate,probationEnd,contractEnd,phone,version FROM employees WHERE id=?',
    id,
  )
const agents = (db, id) =>
  db.all(
    "SELECT e.id FROM employees e JOIN accounts a ON a.employeeId=e.id WHERE a.disabled=0 AND e.status<>'离职' AND a.role='admin' AND e.id<>? AND e.hireDate<=?",
    id,
    now().slice(0, 10),
  )
const cases = `WITH items AS (
 SELECT id,employeeId,'手机更正' AS title,status,updated,version,'phone' AS kind,'' AS due FROM phone_changes
 UNION ALL SELECT id,employeeId,title,status,updated,version,'request',due FROM extensions WHERE app='request'
 ) SELECT i.*,e.name,e.code,e.department FROM items i JOIN employees e ON i.employeeId=e.id`
function overview(db, u) {
  const id = u.employeeId
  const defs = catalog.filter((d) =>
    ['cost', 'onboard', 'learning', 'contract', 'handover', 'trial', 'benefit', 'piece', 'asset'].includes(
      d.id,
    ),
  )
  const records = db
    .all(
      `SELECT x.id,x.title,x.app,x.status,x.due,
       CASE WHEN x.app='asset' AND x.status='领用中' AND a.code IS NOT NULL AND a.confirmedAt IS NULL THEN '待签收'
       WHEN x.app='piece' AND x.status='已退回' AND NOT EXISTS(SELECT 1 FROM month_closures WHERE month=substr(x.due,1,7) AND locked=1) THEN '待重提'
       WHEN x.app='cost' AND x.status='已退回' THEN '待重提'
       ELSE '' END AS myAction FROM extensions x LEFT JOIN asset_assignments a ON a.id=x.id
       WHERE x.employeeId=? AND x.app IN (SELECT value FROM json_each(?)) ORDER BY x.due`,
      id,
      JSON.stringify(defs.map((d) => d.id)),
    )
    .map((r) => {
      const def = defs.find((d) => d.id === r.app)
      return { ...r, name: def.name }
    })
  return {
    employee: staff(db, id),
    canSubmit: !!agents(db, id).length,
    leave: leaveOptions(db, u, id),
    payroll: db.all(
      "SELECT month,base,bonus,deduction,total FROM payroll WHERE employeeId=? AND status='已发布' ORDER BY month DESC LIMIT 12",
      id,
    ),
    requests: db.all(
      "SELECT id,type,status,startDate,endDate FROM requests WHERE employeeId=? ORDER BY (status='待审批') DESC,rowid DESC LIMIT 20",
      id,
    ),
    reviews: db.all(
      `SELECT r.* FROM reviews r WHERE r.employeeId=? AND NOT EXISTS(SELECT 1 FROM review_locks l WHERE l.employeeId=r.employeeId AND l.period=r.period AND l.locked=1) AND ((r.score IS NULL AND r.selfScore IS NULL) OR (r.score IS NOT NULL AND COALESCE(r.response,'') NOT IN ('已确认','申请复核'))) ORDER BY r.period DESC`,
      id,
    ),
    records,
    pending: db.one("SELECT id FROM phone_changes WHERE employeeId=? AND status='待核对'", id)?.id || null,
  }
}
// A kind-specific request is the employee's own mobile view, even for an administrator.
function personalKind(value) {
  ensure(value === undefined || value === 'phone' || value === 'request', '员工服务类别无效')
  return value
}
function inbox(db, u, q) {
  const admin = q.scope === 'hr'
  if (admin) allow(u.role === 'admin')
  const kind = personalKind(q.kind)
  ensure(!admin || !kind, '请在本人工单中筛选类别')
  const { page, limit, offset } = pageBounds(q)
  const query = term(q.search)
  const args = [u.employeeId, query, query, query]
  if (kind) args.push(kind)
  const where =
    (admin ? ' WHERE i.employeeId<>?' : ' WHERE i.employeeId=?') +
    ' AND (instr(i.title,?) OR instr(e.name,?) OR instr(upper(e.code),upper(?)))' +
    (kind ? ' AND i.kind=?' : '') +
    (q.pending === '1' ? " AND i.status IN ('待核对','待受理','处理中')" : '')
  const rows = db.all(
    cases + where + ' ORDER BY i.updated DESC,i.id LIMIT ? OFFSET ?',
    ...args,
    limit,
    offset,
  )
  const result = { rows, page, count: db.one('SELECT count(*) AS n FROM (' + cases + where + ')', ...args).n }
  if (kind) result.canSubmit = !!agents(db, u.employeeId).length
  return result
}
function read(db, u, id, kind) {
  const r = db.one(cases + ' WHERE i.id=?', text(id, 80))
  allow(r && (r.employeeId === u.employeeId || u.role === 'admin'))
  if (kind) allow(r.kind === kind && r.employeeId === u.employeeId)
  const e = staff(db, r.employeeId)
  const events = db.all(
    'SELECT actor,action,message,created,draft FROM service_events WHERE target=? ORDER BY rowid',
    id,
  )
  const own = r.employeeId === u.employeeId
  if (r.kind === 'phone') {
    const change = db.byId('phone_changes', id)
    if (r.status === '待核对')
      Object.assign(r, {
        current: e.phone,
        proposed: change.proposed,
        stale: change.employeeVersion !== e.version,
      })
  } else {
    const { detail, reply } = JSON.parse(db.byId('extensions', id).payload)
    Object.assign(r, { detail, reply })
    if (
      !own &&
      e.status !== '离职' &&
      e.hireDate <= now().slice(0, 10) &&
      r.title.includes('在职证明') &&
      r.status !== '已关闭'
    ) {
      r.preview = JSON.stringify({
        company: getSettings(db).company,
        name: e.name,
        department: e.department,
        position: e.position,
        hireDate: e.hireDate,
        date: now().slice(0, 10),
      })
    }
  }
  return { ...r, own, events, active: e.status !== '离职' }
}
function record(db, u, r, action, message = '', draft = null) {
  db.put('service_events', {
    id: randomUUID(),
    target: r.id,
    action,
    actor: u.name,
    message,
    created: now(),
    draft,
  })
  db.log(u.username, '员工服务 · ' + action, r.id + ' · ' + r.employeeId)
  const recipients =
    r.employeeId === u.employeeId ? agents(db, r.employeeId).map((a) => a.id) : [r.employeeId]
  for (const id of recipients) notice(db, id, 'service', r.id, action, '请到员工服务查看办理详情')
  return { id: r.id }
}
function create(db, u, b) {
  const e = staff(db, u.employeeId)
  ensure(agents(db, e.id).length, '需要其他在职管理员受理，请联系企业管理员配置账号', 409)
  const row = { id: randomUUID(), employeeId: e.id, updated: now(), version: 1 }
  if (b.action === 'phone') {
    ensure(e.version === b.version, '资料已有更新，请刷新后重新核对', 409)
    const proposed = text(b.phone, 11)
    ensure(/^1[3-9]\d{9}$/.test(proposed) && proposed !== e.phone, '请填写与原号码不同的 11 位大陆手机号')
    ensure(
      !db.one("SELECT id FROM phone_changes WHERE employeeId=? AND status='待核对'", e.id),
      '已有更正申请，请勿重复提交',
      409,
    )
    db.put('phone_changes', { ...row, proposed, employeeVersion: e.version, status: '待核对' })
    return record(db, u, row, '申请手机更正')
  }
  const title = text(b.title, 60),
    detail = text(b.message)
  ensure(
    !db.one(
      "SELECT 1 FROM extensions WHERE app='request' AND employeeId=? AND title=? AND status IN ('待受理','处理中') AND json_extract(payload,'$.detail')=?",
      e.id,
      title,
      detail,
    ),
    '相同工单仍在办理中',
    409,
  )
  db.put('extensions', {
    ...row,
    title,
    app: 'request',
    due: day(row.updated.slice(0, 10), 3),
    payload: JSON.stringify({ detail, reply: '' }),
    status: '待受理',
  })
  return record(db, u, row, '提交服务工单')
}
function handle(db, u, b) {
  const r = read(db, u, b.id)
  ensure(r.version === b.version, '记录已变化，请刷新后重新核对', 409)
  const a = b.action
  if (r.kind === 'phone') {
    ensure(r.status === '待核对', '申请已办结', 409)
    allow(r.own ? a === 'withdraw' : ['approve', 'reject'].includes(a))
    const status = { approve: '已通过', reject: '已驳回', withdraw: '已撤回' }[a]
    const message = a === 'withdraw' ? '' : text(b.message)
    ensure(!message.includes(r.proposed), '意见中请勿填写申请人的手机号')
    if (a === 'approve') ensure(r.active && !r.stale, '档案已更新，请驳回并请本人重新核对', 409)
    db.run(
      "UPDATE phone_changes SET status=?,proposed='',updated=?,version=version+1 WHERE id=?",
      status,
      now(),
      r.id,
    )
    if (a === 'approve') db.run('UPDATE employees SET phone=? WHERE id=?', r.proposed, r.employeeId)
    return record(db, u, r, '手机更正' + status, message)
  }
  const statuses = { accept: '处理中', answer: '已答复', ask: '待受理', close: '已关闭', draft: '已答复' }
  allow(r.own ? ['ask', 'close'].includes(a) : ['accept', 'answer', 'draft'].includes(a))
  ensure(r.status !== '已关闭' && (a !== 'accept' || r.status === '待受理'), '当前状态不能执行该操作', 409)
  const msg = a === 'close' ? '' : text(b.message)
  const payload = JSON.parse(db.byId('extensions', r.id).payload)
  if (!r.own) payload.reply = msg
  let draft = null
  if (a === 'draft') {
    const e = staff(db, r.employeeId)
    ensure(
      r.active && e.hireDate <= now().slice(0, 10) && r.title.includes('在职证明'),
      '只能为当前在职员工的在职证明申请生成样稿',
      409,
    )
    ensure(b.preview === r.preview, '证明内容已有变化，请重新打开核对', 409)
    draft = r.preview
  }
  db.run(
    'UPDATE extensions SET status=?,payload=?,updated=?,version=version+1 WHERE id=?',
    statuses[a],
    JSON.stringify(payload),
    now(),
    r.id,
  )
  return record(
    db,
    u,
    r,
    {
      accept: '受理服务工单',
      answer: '答复服务工单',
      ask: '补充工单说明',
      close: '关闭服务工单',
      draft: '生成在职证明样稿',
    }[a],
    msg,
    draft,
  )
}
export function mountEmployeeService(app, db, auth) {
  app.get('/api/service', auth, (req, res) => res.json(overview(db, req.user)))
  app.get('/api/service/inbox', auth, (req, res) => res.json(inbox(db, req.user, req.query)))
  app.get('/api/service/item', auth, (req, res) =>
    res.json(read(db, req.user, req.query.id, personalKind(req.query.kind))),
  )
  app.post('/api/service', auth, (req, res) => {
    const b = req.body
    ensure(b && typeof b.action === 'string' && !('employeeId' in b), '请使用当前账号本人办理')
    res.json(
      db.transaction(() =>
        ['phone', 'ticket'].includes(b.action) ? create(db, req.user, b) : handle(db, req.user, b),
      ),
    )
  })
}
