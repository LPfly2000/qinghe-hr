import {planCapacity} from './planning.js'
import { randomUUID } from 'node:crypto'
import { day, ensure, now } from './db.js'
import { getOpenings } from './recruiting.js'

export function organizationSchema(db, exec) {
  exec(`CREATE TABLE IF NOT EXISTS organization_units(
 id TEXT PRIMARY KEY REFERENCES departments(id),parentId TEXT REFERENCES departments(id),
 headId TEXT REFERENCES employees(id),capacity INTEGER CHECK(capacity IS NULL OR capacity>=0), CHECK(id<>parentId));
 CREATE INDEX IF NOT EXISTS org_head ON organization_units(headId);
 CREATE INDEX IF NOT EXISTS org_parent ON organization_units(parentId);
 CREATE TABLE IF NOT EXISTS organization_plan_links(id TEXT PRIMARY KEY,departmentId TEXT NOT NULL REFERENCES departments(id));
 CREATE TABLE IF NOT EXISTS organization_baseline(
 employeeId TEXT PRIMARY KEY REFERENCES employees(id), recorded TEXT NOT NULL, snapshot TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS organization_events(
 id INTEGER PRIMARY KEY, departmentId TEXT NOT NULL,recorded TEXT NOT NULL, name TEXT NOT NULL,
 parentId TEXT,headId TEXT,capacity INTEGER);
 CREATE TABLE IF NOT EXISTS organization_assignments(changeId TEXT PRIMARY KEY REFERENCES employee_changes(id) ON DELETE CASCADE,departmentId TEXT NOT NULL);
 CREATE TRIGGER IF NOT EXISTS org_assign AFTER INSERT ON employee_changes
 BEGIN
 INSERT INTO organization_assignments(changeId,departmentId)
 SELECT NEW.id,id FROM departments WHERE name=json_extract(NEW.after,'$.department');
 END;
 CREATE TABLE IF NOT EXISTS organization_renames(id INTEGER PRIMARY KEY,departmentId TEXT NOT NULL,recorded TEXT NOT NULL,oldName TEXT NOT NULL,newName TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS organization_day ON organization_events(departmentId,recorded);
 CREATE TRIGGER IF NOT EXISTS org_employee_head AFTER UPDATE OF name,status,department ON employees
 WHEN EXISTS (SELECT 1 FROM organization_units WHERE headId=NEW.id)
 BEGIN
 UPDATE departments SET head=CASE WHEN NEW.status='离职' OR name<>NEW.department THEN '' ELSE NEW.name END
 WHERE id IN (SELECT id FROM organization_units WHERE headId=NEW.id)
 AND (NEW.status='离职' OR name<>NEW.department OR head<>NEW.name);
 UPDATE organization_units SET headId=NULL WHERE headId=NEW.id AND (NEW.status='离职' OR id NOT IN(SELECT id FROM departments WHERE name=NEW.department));
 END;
 CREATE TRIGGER IF NOT EXISTS org_department_insert AFTER INSERT ON departments
 BEGIN INSERT INTO organization_units(id) VALUES(NEW.id); END;
 CREATE TRIGGER IF NOT EXISTS org_department_rename AFTER UPDATE OF name ON departments
 WHEN OLD.name<>NEW.name
 BEGIN INSERT INTO organization_renames(departmentId,recorded,oldName,newName) VALUES(NEW.id,date('now','+8 hours'),OLD.name,NEW.name);
 INSERT INTO organization_events(departmentId,recorded,name,parentId,headId,capacity)
 SELECT id,date('now','+8 hours'),NEW.name,parentId,headId,capacity FROM organization_units WHERE id=NEW.id;
 END;`)
  for (const op of ['INSERT', 'UPDATE'])
    exec(`CREATE TRIGGER IF NOT EXISTS org_unit_${op} AFTER ${op} ON organization_units
 BEGIN INSERT INTO organization_events(departmentId,recorded,name,parentId,headId,capacity)
 SELECT NEW.id,date('now','+8 hours'),name,NEW.parentId,NEW.headId,NEW.capacity FROM departments WHERE id=NEW.id;
 END;`)
  exec(`INSERT OR IGNORE INTO organization_units(id) SELECT id FROM departments;
 INSERT OR IGNORE INTO organization_baseline(employeeId,recorded,snapshot)
 SELECT id,date('now','+8 hours'),json_object('departmentId',(SELECT d.id FROM departments d WHERE d.name=employees.department),'department',department,'position',position,'level',level,'status',status,'code',code,'hireDate',hireDate) FROM employees;`)
}

export function validateDepartmentEdit(db, old, name, head) {
  if (old && head !== old.head)
    ensure(!db.byId('organization_units', old.id)?.headId, '该部门已绑定人员，请在组织架构中更换负责人', 409)
}
export function mountOrganization(app, db, auth) {
  app.get('/api/organization', auth, (req, res) => res.json(organization(db, req.user, req.query.date)))
  app.post('/api/organization', auth, (req, res) => {
    ensure(req.user.role === 'admin', '仅管理员可调整组织', 403)
    res.json(db.transaction(() => saveUnit(db, req.user, req.body)))
  })
}
const today = () => now().slice(0, 10)
const token = (id) => {
  ensure(typeof id === 'string' && id.length > 0 && id.length <= 80 && !id.includes('\0'), '无效记录编号')
  return id
}
function saveUnit(db, u, r) {
  ensure(
    r && typeof r.name === 'string' && r.name.trim() && r.name.length <= 80 && !r.name.includes('\0'),
    '请填写部门名称，最多 80 字',
  )
  const name = r.name.trim()
  const id = r.id ? token(r.id) : randomUUID()
  const old = db.byId('departments', id)
  ensure(!r.id || (old && old.version === r.version), '部门已更新，请刷新后重新操作', 409)
  ensure(!db.one('SELECT id FROM departments WHERE name=? AND id<>?', name, id), '部门名称已存在', 409)
  const before = db.byId('organization_units', id)
  const parentId = r.parentId ? token(r.parentId) : null
  const seen = new Set([id])
  let current = parentId
  while (current) {
    ensure(!seen.has(current), '部门不能隶属于自身或下级部门', 409)
    seen.add(current)
    const unit = db.byId('organization_units', current)
    ensure(unit, '上级部门不存在')
    current = unit.parentId
  }
  const headId = r.headId ? token(r.headId) : null
  const head = headId ? db.byId('employees', headId) : null
  if (headId)
    ensure(
      head && head.status !== '离职' && head.hireDate <= today() && head.department === old?.name,
      '负责人须为本部门已入职的在职员工',
      409,
    )
  const capacity = r.capacity ?? null
  ensure(
    capacity === null || (Number.isInteger(capacity) && capacity >= 0 && capacity <= 100000),
    '编制须为 0 至 100000 的整数，未核定请留空',
  )
  const plans = r.plans ?? []
  ensure(
    Array.isArray(plans) && new Set(plans).size === plans.length && plans.length <= 500,
    '请检查关联需求',
  )
  const managed=db.all('SELECT id FROM hiring_plans WHERE departmentId=?',id).map(p=>p.id)
  for(const linked of managed)if(!plans.includes(linked))plans.push(linked)
  const prior = db.all('SELECT id FROM organization_plan_links WHERE departmentId=?', id).map((p) => p.id)
  for (const p of plans) {
    const plan = db.byId('extensions', token(p))
    ensure(plan?.app === 'plan', '请选择有效编制需求')
    ensure(
      !db.one('SELECT id FROM organization_plan_links WHERE id=? AND departmentId<>?', p, id),
      '编制需求已关联其他部门，请刷新后核对',
      409,
    )
  }
  const label = head?.name || (!before?.headId && r.keepLegacy === true ? old?.head : '') || ''
  db.put('departments', { id, name, head: label })
  db.put('organization_units', { id, parentId, headId, capacity })
  db.run('DELETE FROM organization_plan_links WHERE departmentId=?', id)
  for (const p of plans) db.put('organization_plan_links', { id: p, departmentId: id })
  db.log(
    u.username,
    old ? '调整组织与编制' : '新增部门',
    JSON.stringify({
      id,
      from: old && { name: old.name, ...before, plans: prior },
      to: { name, parentId, headId, capacity, plans },
    }),
  )
  return { id }
}
function historic(db, date) {
  const units = db.all(
    `SELECT departmentId AS id,name,parentId,capacity,headId FROM organization_events WHERE id IN (SELECT max(id) FROM organization_events WHERE recorded<=? GROUP BY departmentId) ORDER BY name`,
    date,
  )
  const linked = db.one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='organization_assignments'")
  const changes = linked
    ? "SELECT e.employeeId,e.effectiveDate,json_set(e.after,'$.departmentId',a.departmentId),e.action,e.rowid FROM employee_changes e LEFT JOIN organization_assignments a ON a.changeId=e.id WHERE e.effectiveDate<=?"
    : 'SELECT employeeId,effectiveDate,after,action,rowid FROM employee_changes WHERE effectiveDate<=?'
  const history = db.all(
    `WITH records AS (
 SELECT employeeId,recorded AS effectiveDate,snapshot AS data,'组织启用日快照' AS source,0 AS seq FROM organization_baseline WHERE recorded<=?
 UNION ALL ${changes})
 SELECT e.id,e.name,t.data,t.source,t.effectiveDate FROM employees e LEFT JOIN (
 SELECT *,ROW_NUMBER() OVER(PARTITION BY employeeId ORDER BY seq DESC,effectiveDate DESC) AS n FROM records
 ) t ON e.id=t.employeeId AND t.n=1`,
    date,
    date,
  )
  const renames = db.all('SELECT * FROM organization_renames WHERE recorded<=? ORDER BY id', date)
  const people = []
  let unknown = 0
  for (const item of history) {
    if (!item.data) {
      unknown++
      continue
    }
    const s = JSON.parse(item.data)
    if (!s.department || !s.status || !s.hireDate) {
      unknown++
      continue
    }
    if (s.status === '离职' || s.hireDate > date) continue
    // Stable identifiers distinguish a renamed department from a later reuse of its old name.
    const mapped = units.find((x) => x.id === s.departmentId)
    let department = mapped?.name || s.department
    if (!mapped)
      for (const rename of renames)
        if (rename.recorded >= item.effectiveDate && rename.oldName === department)
          department = rename.newName
    people.push({
      id: item.id,
      name: item.name,
      code: s.code,
      position: s.position,
      level: s.level,
      status: s.status,
      department,
      departmentId: s.departmentId||mapped?.id,
      source: item.source,
      effectiveDate: item.effectiveDate,
    })
  }
  return { units, people, unknown }
}
function organization(db, u, date = today()) {
  const admin = u.role === 'admin'
  ensure(admin || u.role === 'manager', '无权查看组织', 403)
  ensure(
    typeof date === 'string' &&
      /^(19|20|21)\d\d-\d\d-\d\d$/.test(date) &&
      Number.isFinite(Date.parse(date)) &&
      day(date, 0) === date &&
      date <= today(),
    '请选择今天或更早的有效日期',
  )
  const history = date !== today()
  ensure(admin || !history, '仅管理员可查询历史任职', 403)
  let units,
    people,
    unknown = 0
  if (history) ({ units, people, unknown } = historic(db, date))
  else {
    const args = admin ? [] : [u.department]
    units = db.all(
      `SELECT d.id,d.name,d.head,d.version,o.parentId,o.headId,o.capacity FROM departments d LEFT JOIN organization_units o ON d.id=o.id` +
        (admin ? '' : ' WHERE d.name=?') +
        ' ORDER BY d.rowid',
      ...args,
    )
    people = db.all(
      "SELECT id,name,code,department,position,status,level,supervisorId FROM employees WHERE status<>'离职' AND hireDate<=?" +
        (admin ? '' : ' AND department=?') +
        ' ORDER BY code',
      date,
      ...args,
    )
  }
  const byName = new Map(units.map((x) => [x.name, x]))
  const byId = new Map(people.map((p) => [p.id, p]))
  if (!admin) for (const e of people) if (!byId.has(e.supervisorId)) e.supervisorId = null
  for (const e of people)
    if (!byName.has(e.department) && history) {
      const unit = {
        id: 'legacy:' + e.department,
        name: e.department,
        missing: true,
        parentId: null,
        capacity: null,
      }
      units.push(unit)
      byName.set(unit.name, unit)
    }
  const openings =
    admin && !history
      ? getOpenings(db, u)
          .filter((j) => j.state === '招聘中')
          .map(({ id, department, position, slots, filled }) => ({
            id,
            department,
            position,
            slots,
            filled,
            remaining: Math.max(0, slots - filled),
          }))
      : []
  const plans =
    admin && !history
      ? db.all(
          `SELECT e.id,e.title,e.status,e.due,json_extract(e.payload,'$.slots') AS slots,l.departmentId,EXISTS(SELECT 1 FROM hiring_plans h WHERE h.id=e.id) managed FROM extensions e LEFT JOIN organization_plan_links l ON l.id=e.id WHERE e.app='plan' ORDER BY e.due`,
        )
      : []
  const reserved=new Map(admin&&!history?planCapacity(db).map(p=>[p.id,p]):[])
  const valid = new Set(units.map((u) => u.id))
  for (const x of units) {
    if (!valid.has(x.parentId)) x.parentId = null
    if (!admin) x.capacity = null
    const head = byId.get(x.headId)
    if (head && head.department === x.name) x.head = head.name
    else if (x.headId) {
      x.head = ''
      x.headId = null
    }
    const roster = people.filter((p) => p.department === x.name)
    x.count = roster.length
    if(reserved.has(x.id)){
      const {future,reserved:held,available}=reserved.get(x.id)
      Object.assign(x,{future,held,available})
    }
    x.gap = x.capacity == null ? null : x.capacity - x.count
    x.trial = roster.filter((p) => p.status === '试用').length
    const positions = new Map()
    for (const p of roster) positions.set(p.position, (positions.get(p.position) || 0) + 1)
    x.positions = Array.from(positions, ([name, count]) => ({ name, count })).sort(
      (a, b) => b.count - a.count,
    )
    x.recruiting = openings.filter((o) => o.department === x.name).reduce((t, j) => t + j.remaining, 0)
  }
  return { date, history, unknown, units, people, openings, plans }
}
// Current day uses the live roster. Only explicit employment evidence is returned for a past date.
export function activeRosterOn(db, date) {
  const current = today()
  ensure(
    typeof date === 'string' &&
      /^(19|20|21)\d\d-\d\d-\d\d$/.test(date) &&
      Number.isFinite(Date.parse(date)) &&
      day(date, 0) === date &&
      date <= current,
    '请选择今天或更早的有效日期',
  )
  if (date < current) {
    const { people, unknown } = historic(db, date)
    return { people, unknown }
  }
  return {
    people: db.all(
      "SELECT id,name,code,department,position,status,level FROM employees WHERE status<>'离职' AND hireDate<=?",
      date,
    ),
    unknown: 0,
  }
}
