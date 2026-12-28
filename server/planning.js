import { randomUUID } from 'node:crypto'
import { ensure, day, now } from './db.js'
import { catalog } from '../shared/catalog.js'
import { appEvent, eventHistory, recordEvent } from './appQuery.js'
const def = catalog.find((x) => x.id === 'plan')
const admin = (u) => ensure(u.role === 'admin', '仅管理员可操作编制需求', 403)
const check = (x, msg) => ensure(x, msg, 409)
const today = () => now().slice(0, 10)
export function planningSchema(db, exec) {
  exec(`CREATE TABLE IF NOT EXISTS hiring_plans(
 id TEXT PRIMARY KEY REFERENCES extensions(id),departmentId TEXT NOT NULL REFERENCES departments(id),
 position TEXT NOT NULL,openingId TEXT UNIQUE REFERENCES recruitment_jobs(id),kind TEXT NOT NULL,
 evaluatedBy TEXT NOT NULL DEFAULT '',evaluatedAt TEXT NOT NULL DEFAULT '',reason TEXT NOT NULL DEFAULT '');
 CREATE INDEX IF NOT EXISTS hiring_dept ON hiring_plans(departmentId);
 CREATE TABLE IF NOT EXISTS hiring_arrivals(
 id TEXT PRIMARY KEY REFERENCES recruitment_hires(id),planId TEXT NOT NULL REFERENCES hiring_plans(id),
 employeeId TEXT NOT NULL UNIQUE REFERENCES employees(id),arrived TEXT NOT NULL DEFAULT '');
 CREATE INDEX IF NOT EXISTS hiring_by_plan ON hiring_arrivals(planId,arrived);`)
}
function field(v, label, n = 80, optional = false) {
  ensure(
    typeof v === 'string' && v.length <= n && !v.includes('\0') && (optional || v.trim()),
    '请填写' + label + '（最多 ' + n + ' 字）',
  )
  return v.trim()
}
function dueDate(d) {
  ensure(
    typeof d === 'string' &&
      /^20\d\d-\d\d-\d\d$/.test(d) &&
      Number.isFinite(Date.parse(d)) &&
      day(d, 0) === d,
    '请填写有效目标日期',
  )
  return d
}
function value(v, slots, max) {
  const n = Number(v)
  ensure(
    ['number', 'string'].includes(typeof v) &&
      String(v).trim() &&
      n >= 0 &&
      n <= max &&
      (slots ? Number.isInteger(n) && n > 0 : Math.round(n * 100) / 100 === n),
    slots ? '请检查计划人数' : '请检查月预算金额',
  )
  return n
}
function prior(db, b) {
  const old = db.byId('extensions', field(b.id, '需求编号'))
  ensure(old?.app === 'plan', '需求不存在', 404)
  check(old.version === b.version, '需求已更新，请刷新后重试')
  return old
}
export function legacyPlan(db, user, b) {
  admin(user)
  const old = b.id ? prior(db, b) : null
  if (old) check(!db.byId('hiring_plans', old.id), '已接管的需求请在编制与用人需求中办理')
  const e = db.byId('employees', field(b.employeeId, '关联员工'))
  ensure(e && (!old || e.id === old.employeeId), '无权变更关联员工', 403)
  ensure(def.stages.includes(b.status), '无效状态')
  const row = {
    id: old?.id || randomUUID(),
    app: 'plan',
    employeeId: e.id,
    title: field(b.title, '部门与岗位', 120),
    status: b.status,
    due: dueDate(b.due),
    payload: JSON.stringify({
      detail: field(b.detail || '', '需求理由', 2000, true),
      slots: value(b.slots, true, 1e8),
      budget: value(b.budget, false, 1e8),
    }),
    version: (old?.version || 0) + 1,
    updated: now(),
  }
  db.put('extensions', row)
  recordEvent(db, user, def, row, old)
  db.log(user.username, '编制与用人需求 · 旧版登记', e.code + ' · ' + row.status + ' · ' + row.id)
  return { ok: true, id: row.id }
}
export function applyPlanning(db) {
  const due = db.all(
    "SELECT a.employeeId FROM hiring_arrivals a JOIN employees e ON a.employeeId=e.id WHERE a.arrived='' AND e.hireDate<=?",
    today(),
  )
  if (due.length)
    db.transaction(() => {
      for (const e of due) syncPlanDate(db, { name: '系统', username: 'system' }, e.employeeId)
    })
}
export function mountPlanning(app, db, auth) {
  // Departments can also be renamed through the compatibility endpoint.
  db.run(`CREATE TRIGGER IF NOT EXISTS hiring_rename AFTER UPDATE OF name ON departments
   WHEN OLD.name<>NEW.name BEGIN
    UPDATE extensions SET title=substr(NEW.name||' · '||(SELECT position FROM hiring_plans WHERE id=extensions.id),1,120),
    version=version+1,updated=datetime('now','+8 hours')
    WHERE app='plan' AND id IN (SELECT id FROM hiring_plans WHERE departmentId=NEW.id);
   END`)
  app.get('/api/planning', auth, (req, res) => {
    admin(req.user)
    res.json({
      units: planCapacity(db),
      rows: db.all(projection + ' ORDER BY x.updated DESC,x.rowid DESC').map(project),
    })
  })
  app.get('/api/planning/detail', auth, (req, res) => {
    admin(req.user)
    res.json(detailPlan(db, req.query.id))
  })
  for (const [path, action] of Object.entries({
    save: savePlan,
    start: startPlan,
    change: changePlan,
    cancel: cancelPlan,
  })) {
    app.post('/api/planning/' + path, auth, (req, res) => {
      admin(req.user)
      res.json(db.transaction(() => ({ ok: true, ...action(db, req.user, req.body) })))
    })
  }
}
export function syncPlanDate(db, user, id) {
  const a = db.one(
    'SELECT a.*,e.hireDate,e.code FROM hiring_arrivals a JOIN employees e ON e.id=a.employeeId WHERE a.employeeId=?',
    id,
  )
  if (!a) return
  const arrived = a.hireDate <= today() ? a.hireDate : ''
  if (arrived === a.arrived) return
  db.run('UPDATE hiring_arrivals SET arrived=? WHERE id=?', arrived, a.id)
  refreshStage(db, user, a.planId, arrived ? '按入职日确认到岗' : '入职日改为未来', [a.code, a.hireDate])
}
const canonical = (x) => x.normalize('NFKC').replace(/\s+/g, '').toUpperCase()
const jobPlan = (db, id) =>
  id &&
  db.one('SELECT h.*,x.status FROM hiring_plans h JOIN extensions x ON h.id=x.id WHERE h.openingId=?', id)
function matchJob(db, department, position, except = '') {
  return db
    .all(
      "SELECT j.* FROM recruitment_jobs j LEFT JOIN hiring_plans p ON p.openingId=j.id WHERE j.state<>'已关闭' AND j.department=? AND j.id<>? ORDER BY p.id IS NULL,j.rowid DESC",
      department,
      except,
    )
    .find((j) => canonical(j.position) === canonical(position))
}
function counters(db, jobId) {
  if (!jobId) return { hired: 0, offers: 0, arrived: 0, candidates: 0, interviews: 0 }
  return db.one(
    `SELECT COUNT(*) candidates,COUNT(h.id) hired,COUNT(NULLIF(a.arrived,'')) arrived,
 COUNT(CASE WHEN c.stage='录用' AND h.id IS NULL THEN 1 END) offers,
 COUNT(CASE WHEN EXISTS(SELECT 1 FROM recruitment_interviews i WHERE i.candidateId=p.id AND i.result='已预约') THEN 1 END) interviews
 FROM recruitment_profiles p JOIN candidates c ON c.id=p.id
 LEFT JOIN recruitment_hires h ON h.id=p.id LEFT JOIN hiring_arrivals a ON a.id=p.id WHERE p.openingId=?`,
    jobId,
  )
}
// A reserved slot becomes a real employee on file, including a future-dated one. Never count both.
export function planCapacity(db) {
  const units = db.all(
    `SELECT d.id,d.name,o.capacity,
 COUNT(CASE WHEN e.hireDate<=? THEN 1 END) active,COUNT(CASE WHEN e.hireDate>? THEN 1 END) future
 FROM departments d LEFT JOIN organization_units o ON o.id=d.id
 LEFT JOIN employees e ON e.department=d.name AND e.status<>'离职' GROUP BY d.id ORDER BY d.rowid`,
    today(),
    today(),
  )
  const held = new Map(
    db
      .all(
        `SELECT h.departmentId,SUM(j.slots-(SELECT count(*) FROM hiring_arrivals a WHERE a.planId=h.id)) n
 FROM hiring_plans h JOIN extensions x ON x.id=h.id JOIN recruitment_jobs j ON j.id=h.openingId
 WHERE x.status='招募中' GROUP BY h.departmentId`,
      )
      .map((x) => [x.departmentId, x.n]),
  )
  return units.map((u) => {
    const reserved = held.get(u.id) || 0
    return {
      ...u,
      reserved,
      available: u.capacity == null ? null : u.capacity - u.active - u.future - reserved,
    }
  })
}
function capacity(db, id, additional = 0) {
  const unit = planCapacity(db).find((u) => u.id === id)
  ensure(unit, '请选择有效部门')
  check(
    unit.available == null || unit.available >= additional,
    '部门编制不足，请核对在职、预入职和其他需求的招聘预留名额',
  )
  return unit
}
function touch(db, user, id, status, action, changed = []) {
  const prev = db.byId('extensions', id)
  const next = { ...prev, version: prev.version + 1, updated: now(), status }
  db.put('extensions', next)
  appEvent(
    db,
    user,
    'plan',
    id,
    next.version,
    action,
    prev.status === status ? changed : [prev.status + ' → ' + status, ...changed],
  )
  db.log(user.username, action, prev.title + ' · ' + id + ' · v' + next.version)
  return next
}
function refreshStage(db, user, id, action, changed) {
  const plan = db.byId('hiring_plans', id)
  const x = db.byId('extensions', id)
  const j = db.byId('recruitment_jobs', plan.openingId)
  const status =
    x.status === '已取消' ? '已取消' : counters(db, j.id).arrived === j.slots ? '已到岗' : '招募中'
  if (status !== x.status)
    db.run(
      'UPDATE recruitment_jobs SET state=?,version=version+1 WHERE id=?',
      status === '已到岗' ? '已关闭' : '已暂停',
      j.id,
    )
  touch(db, user, id, status, action, changed)
}
export function checkPlanOpening(db, old, r) {
  if (
    r.state !== '已关闭' &&
    (!old || old.department !== r.department || old.position !== r.position || old.state === '已关闭')
  ) {
    const active = matchJob(db, r.department, r.position, old?.id)
    check(!jobPlan(db, active?.id), '同部门已有同名用人需求')
  }
  if (!old) {
    check(!r.planId, '请在编制与用人需求中发起关联招聘')
    return
  }
  const p = jobPlan(db, old.id)
  check(!r.planId || r.planId === p?.id, '不可通过招聘岗位更改用人需求绑定')
  if (!p) return
  check(
    old.department === r.department &&
      old.position === r.position &&
      old.slots === r.slots &&
      old.owner === r.owner &&
      old.deadline === r.deadline,
    '关联岗位的部门、岗位、人数、负责人和日期须由需求维护',
  )
  check(
    p.status === '招募中' ? r.state !== '已关闭' : r.state === '已关闭',
    '请在用人需求中办理终止，已结束的需求不可恢复招聘',
  )
  if (old.state === '已暂停' && r.state === '招聘中') capacity(db, p.departmentId)
}
export function checkPlanOffer(db, user, c, old, openingId, before) {
  const prev = jobPlan(db, before?.openingId)
  if (prev && openingId !== before.openingId)
    check(old?.stage === '淘汰' && c.stage !== '录用', '关联需求的候选人请先登记淘汰，再调整应聘岗位')
  const plan = jobPlan(db, openingId)
  if (!plan) {
    if (!openingId && c.stage === '录用' && old?.stage !== '录用') {
      const active = matchJob(db, c.department, c.position)
      check(!jobPlan(db, active?.id), '请先选择该岗位关联的招聘计划')
    }
    return
  }
  const offered = c.stage === '录用'
  const wasOffered = old?.stage === '录用' && before?.openingId === openingId
  if (offered && !wasOffered) {
    const stats = counters(db, openingId)
    const job = db.byId('recruitment_jobs', openingId)
    check(
      plan.status === '招募中' && job.state === '招聘中' && stats.hired + stats.offers < job.slots,
      '该需求已无可录用名额，请先核实已有录用',
    )
    capacity(db, plan.departmentId)
  }
  if (offered !== wasOffered)
    touch(db, user, plan.id, plan.status, offered ? '确认需求录用' : '释放录用名额', [c.name])
}
export function trackPlannedHire(db, user, jobId, c, e) {
  const p = jobPlan(db, jobId)
  if (!p) {
    if (!jobId) {
      const other = matchJob(db, c.department, c.position)
      check(!jobPlan(db, other?.id), '该岗位已关联用人需求，请先将候选人关联到相应招聘岗位')
    }
    return
  }
  const j = db.byId('recruitment_jobs', jobId)
  const stats = counters(db, jobId)
  check(
    p.status === '招募中' && j.state === '招聘中' && stats.hired + stats.offers <= j.slots,
    '该需求已招满或已结束',
  )
  const arrived = e.hireDate <= today() ? e.hireDate : ''
  db.put('hiring_arrivals', { id: c.id, planId: p.id, employeeId: e.id, arrived })
  capacity(db, p.departmentId)
  refreshStage(db, user, p.id, arrived ? '招聘到岗' : '预入职建档', [e.code, e.hireDate])
}
function owner(db, id) {
  const e = db.byId('employees', field(id, '需求负责人'))
  ensure(e && e.status !== '离职' && e.hireDate <= today(), '请选择已到岗的在职负责人')
  return e
}
function keys(b, names) {
  ensure(
    b &&
      typeof b === 'object' &&
      !Array.isArray(b) &&
      Object.keys(b).every((k) => ['id', 'version', ...names].includes(k)),
    '请求字段不正确，请重新打开',
  )
}
function savePlan(db, user, b) {
  keys(b, ['employeeId', 'departmentId', 'position', 'kind', 'slots', 'budget', 'due', 'detail'])
  const old = b.id ? prior(db, b) : null
  if (!old) ensure(b.version == null, '请核对需求版本')
  const id = old?.id || randomUUID()
  const plan = db.byId('hiring_plans', id)
  if (old)
    check(old.status === '待评估' || (!plan && old.status === '招募中'), '仅待评估或未接管的在招需求可修改')
  const employee = owner(db, b.employeeId)
  const departmentId = field(b.departmentId, '用人部门')
  const department = db.byId('departments', departmentId)
  ensure(department, '请选择有效部门')
  const link = db.byId('organization_plan_links', id)
  check(!link || link.departmentId === departmentId, '已关联的部门不可更换，请先核实原需求')
  const position = field(b.position, '计划岗位')
  const slots = value(b.slots, true, 500)
  const budget = value(b.budget, false, 1e8)
  const detail = field(b.detail, '需求理由', 2000)
  ensure(['新增', '替补'].includes(b.kind), '请选择需求类型')
  const row = {
    id,
    app: 'plan',
    employeeId: employee.id,
    status: '待评估',
    title: (department.name + ' · ' + position).slice(0, 120),
    due: dueDate(b.due),
    payload: JSON.stringify({ slots, budget, detail }),
    version: (old?.version || 0) + 1,
    updated: now(),
  }
  db.put('extensions', row)
  db.put('organization_plan_links', { id, departmentId })
  db.put('hiring_plans', { id, departmentId, position, kind: b.kind, openingId: null })
  const changes = [
    department.name,
    position,
    employee.code,
    b.kind,
    slots + ' 人',
    '月预算 ' + budget + ' 元',
    row.due,
  ]
  if (old)
    changes.push(
      '原需求 ' +
        old.title +
        ' · ' +
        old.status +
        ' · ' +
        JSON.parse(old.payload).slots +
        ' 人 · ' +
        JSON.parse(old.payload).budget +
        ' 元',
    )
  const action = old ? (plan ? '修订计划' : '接管旧版需求') : '新建用人需求'
  appEvent(db, user, 'plan', id, row.version, action, changes)
  db.log(user.username, action, row.title + ' · ' + id)
  return { id, version: row.version }
}
function startPlan(db, user, b) {
  keys(b, ['confirmed', 'reason', 'openingId', 'openingVersion'])
  ensure(b.confirmed === true, '请核对预算和编制')
  const x = prior(db, b),
    p = db.byId('hiring_plans', x.id)
  check(p && !p.openingId && x.status === '待评估', '仅已补齐的待评估计划可启动')
  const { slots, detail } = JSON.parse(x.payload)
  const e = owner(db, x.employeeId)
  const unit = capacity(db, p.departmentId, slots)
  const reason = field(b.reason, '评估意见', 500)
  const existing = matchJob(db, unit.name, p.position)
  let j
  if (existing) {
    check(
      existing.id === b.openingId && existing.version === b.openingVersion,
      '已有同名招聘岗位，请刷新后核对是否可关联',
    )
    const stats = counters(db, existing.id)
    check(
      !jobPlan(db, existing.id) &&
        existing.position === p.position &&
        existing.state === '招聘中' &&
        existing.slots === slots &&
        !stats.hired &&
        stats.offers <= slots,
      '原岗位须为未关联、招聘中、名称与人数一致、无人建档且录用未超额',
    )
    j = { ...existing, version: existing.version + 1, owner: e.name, deadline: x.due }
  } else {
    check(!b.openingId, '待关联岗位已变化，请刷新')
    j = {
      id: randomUUID(),
      department: unit.name,
      position: p.position,
      slots,
      description: detail,
      owner: e.name,
      deadline: x.due,
      state: '招聘中',
      version: 1,
    }
  }
  db.put('recruitment_jobs', j)
  db.put('hiring_plans', { ...p, openingId: j.id, evaluatedBy: user.name, evaluatedAt: now(), reason })
  touch(db, user, p.id, '招募中', existing ? '关联现有招聘岗位' : '启动招聘', [
    reason,
    j.position,
    slots + ' 人',
    unit.available == null ? '编制未核定' : '启动前可用 ' + unit.available + ' 人',
  ])
  return { id: p.id, openingId: j.id }
}
function changePlan(db, user, b) {
  keys(b, ['slots', 'budget', 'due', 'employeeId', 'reason'])
  const x = prior(db, b),
    p = db.byId('hiring_plans', x.id)
  check(p?.openingId && x.status === '招募中', '仅在招计划可调整')
  const job = db.byId('recruitment_jobs', p.openingId)
  const stats = counters(db, job.id)
  const slots = value(b.slots, true, 500),
    budget = value(b.budget, false, 1e8),
    due = dueDate(b.due)
  const reason = field(b.reason, '变更原因', 500)
  const e = owner(db, b.employeeId)
  check(slots >= stats.hired + stats.offers, '计划人数不能少于已录用和已建档人数')
  if (slots > job.slots) capacity(db, p.departmentId, slots - job.slots)
  const payload = JSON.parse(x.payload)
  check(
    slots !== job.slots || due !== x.due || budget !== payload.budget || x.employeeId !== e.id,
    '计划未变化',
  )
  db.put('recruitment_jobs', { ...job, version: job.version + 1, owner: e.name, deadline: due, slots })
  db.run(
    'UPDATE extensions SET employeeId=?,due=?,payload=? WHERE id=?',
    e.id,
    due,
    JSON.stringify({ ...payload, slots, budget }),
    x.id,
  )
  refreshStage(db, user, x.id, '调整用人计划', [
    reason,
    job.slots + ' → ' + slots + ' 人',
    '月预算 ' + payload.budget + ' → ' + budget + ' 元',
    job.deadline + ' → ' + due,
    job.owner + ' → ' + e.name,
  ])
  return { id: p.id }
}
function cancelPlan(db, user, b) {
  keys(b, ['reason'])
  const x = prior(db, b),
    p = db.byId('hiring_plans', x.id)
  check(['待评估', '招募中'].includes(x.status), '已结束的需求不可取消')
  const reason = field(b.reason, '取消原因', 500)
  if (p?.openingId) {
    const stats = counters(db, p.openingId)
    check(
      !stats.offers && !stats.interviews && stats.hired === stats.arrived,
      '仍有待建档录用、未结束面试或预入职，请先处理',
    )
    db.run("UPDATE recruitment_jobs SET state='已关闭',version=version+1 WHERE id=?", p.openingId)
  }
  touch(db, user, x.id, '已取消', '取消剩余需求', [reason])
  return { id: x.id }
}
const projection = `SELECT x.id,x.employeeId,x.title,x.status,x.due,x.version,x.updated,
 json_extract(x.payload,'$.slots') slots,json_extract(x.payload,'$.budget') budget,
 e.name owner,e.code,e.status ownerStatus,p.kind,p.position,p.openingId,l.departmentId,d.name department,
 j.state jobState,COALESCE(r.candidates,0) candidates,COALESCE(r.offers,0) offers,COALESCE(r.hired,0) hired,COALESCE(r.arrived,0) arrived
 FROM extensions x JOIN employees e ON x.employeeId=e.id
 LEFT JOIN organization_plan_links l ON l.id=x.id LEFT JOIN departments d ON l.departmentId=d.id
 LEFT JOIN hiring_plans p ON p.id=x.id LEFT JOIN recruitment_jobs j ON j.id=p.openingId
 LEFT JOIN (SELECT f.openingId,COUNT(*) candidates,COUNT(h.id) hired,COUNT(NULLIF(a.arrived,'')) arrived,
 COUNT(CASE WHEN c.stage='录用' AND h.id IS NULL THEN 1 END) offers FROM recruitment_profiles f
 JOIN candidates c ON f.id=c.id LEFT JOIN recruitment_hires h ON h.id=f.id LEFT JOIN hiring_arrivals a ON a.id=h.id GROUP BY f.openingId) r ON r.openingId=p.openingId
 WHERE x.app='plan'`
function project(x) {
  return {
    ...x,
    managed: !!x.kind,
    remaining:
      x.kind && ['待评估', '招募中'].includes(x.status) ? Math.max(0, x.slots - x.hired - x.offers) : 0,
  }
}
function detailPlan(db, id) {
  const units = planCapacity(db)
  if (!id) return { units }
  const r = db.one(projection + ' AND x.id=?', field(id, '需求编号'))
  ensure(r, '找不到该需求', 404)
  const p = db.byId('hiring_plans', id)
  const existing = p && !p.openingId ? matchJob(db, r.department, r.position) : null
  const pipeline = r.openingId
    ? db.all(
        `SELECT c.name,c.stage,e.code,e.hireDate,e.status,a.arrived
 FROM recruitment_profiles f JOIN candidates c ON c.id=f.id
 LEFT JOIN hiring_arrivals a ON a.id=c.id LEFT JOIN employees e ON e.id=a.employeeId
 WHERE f.openingId=? AND c.stage='录用' ORDER BY c.rowid DESC`,
        r.openingId,
      )
    : []
  return {
    units,
    row: { ...project(r), detail: JSON.parse(db.byId('extensions', id).payload).detail },
    evaluation: p && { actor: p.evaluatedBy, when: p.evaluatedAt, reason: p.reason },
    existing: existing && { ...existing, ...counters(db, existing.id), linked: !!jobPlan(db, existing.id) },
    events: eventHistory(db, 'plan', id),
    pipeline,
  }
}
