import {mountAttributeRequests} from './attributeRequests.js'
import {captureAccess} from './accessAudit.js'
import { randomUUID, createHash } from 'node:crypto'
import { ensure, now, day } from './db.js'
import { scope, term, pageBounds, visibleEmployee } from './access.js'

export function attributeSchema(db, exec) {
  exec(`CREATE TABLE IF NOT EXISTS attr_definitions(
 id TEXT PRIMARY KEY,section TEXT NOT NULL,label TEXT NOT NULL,kind TEXT NOT NULL,options TEXT NOT NULL,
 required INTEGER NOT NULL,visibility TEXT NOT NULL,external INTEGER NOT NULL,archived INTEGER NOT NULL,
 version INTEGER NOT NULL,UNIQUE(section,label));
 CREATE TABLE IF NOT EXISTS attr_values(
 employeeId TEXT NOT NULL REFERENCES employees(id),fieldId TEXT NOT NULL REFERENCES attr_definitions(id),
 value TEXT,version INTEGER NOT NULL,PRIMARY KEY(employeeId,fieldId)) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS attr_by_field ON attr_values(fieldId,employeeId);
 CREATE TABLE IF NOT EXISTS attr_history(
 id TEXT PRIMARY KEY,employeeId TEXT NOT NULL REFERENCES employees(id),actor TEXT NOT NULL,names TEXT NOT NULL,createdAt TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS attr_history_owner ON attr_history(employeeId);
 CREATE TRIGGER IF NOT EXISTS attr_history_locked BEFORE UPDATE ON attr_history BEGIN SELECT RAISE(ABORT,'字段变更历史不可修改'); END;
 CREATE TRIGGER IF NOT EXISTS attr_history_no_delete BEFORE DELETE ON attr_history BEGIN SELECT RAISE(ABORT,'字段变更历史不可删除'); END;
 CREATE TRIGGER IF NOT EXISTS attr_history_no_replace BEFORE INSERT ON attr_history WHEN EXISTS(SELECT id FROM attr_history WHERE id=NEW.id)
 BEGIN SELECT RAISE(ABORT,'字段变更历史不可覆盖'); END;`)
}

const kinds = ['text', 'number', 'date', 'choice', 'boolean']
const visibility = ['hr', 'self', 'department']
const admin = (u) => ensure(u.role === 'admin', '仅管理员可维护档案字段', 403)
const norm = (s) => s.normalize('NFKC').toLowerCase()
const clean = (v, n) => {
  const value = term(v, n)
  ensure(value && !/[\x00-\x1f\x7f]/.test(value), '必填项为空或含无效字符')
  return value
}
const only = (body, keys) =>
  ensure(
    body &&
      typeof body === 'object' &&
      !Array.isArray(body) &&
      Object.keys(body).every((k) => keys.includes(k)),
    '请核对输入字段',
  )
function definitions(db, u, all = false) {
  return db
    .all(
      `SELECT * FROM attr_definitions WHERE (? OR archived=0) AND (? OR visibility<>'hr') ORDER BY section,rowid`,
      Number(all && u.role === 'admin'),
      Number(u.role === 'admin'),
    )
    .map((f) => ({
      ...f,
      required: !!f.required,
      archived: !!f.archived,
      external: !!f.external,
      selfPropose:!!f.selfPropose,
      options: JSON.parse(f.options),
    }))
}
function configure(db, u, b) {
  admin(u)
  only(b, ['id', 'section', 'label', 'kind', 'options', 'required', 'visibility', 'external', 'version','selfPropose'])
  const { kind, required, external = false, selfPropose=false } = b
  const section = clean(b.section, 24),
    label = clean(b.label, 32)
  ensure(
    kinds.includes(kind) &&
      visibility.includes(b.visibility) &&
      typeof required === 'boolean' &&
      typeof external === 'boolean',
    '请核对类型、必填与可见范围',
  )
  ensure(typeof selfPropose==='boolean'&&(!selfPropose||b.visibility!=='hr'),'人事私有字段不能由员工提请更正')
  ensure(!external || b.visibility !== 'hr', '人事私有字段不能供外部读取')
  const options = b.options ?? []
  ensure(
    Array.isArray(options) &&
      options.length <= 50 &&
      (kind === 'choice' ? options.length > 0 : options.length === 0),
    '单选字段需 1 至 50 个选项，其他类型不接受选项',
  )
  const choices = options.map((x) => clean(x, 40))
  ensure(new Set(choices.map(norm)).size === choices.length, '单选项重复，请检查大小写与全半角')
  const all = definitions(db, u, true)
  const old = b.id ? all.find((x) => x.id === b.id) : null
  if (b.id) {
    ensure(old && !old.archived && b.version === old.version, '定义已变化，请刷新后重试', 409)
    ensure(old.kind === kind, '字段类型固定，请归档后新建')
  } else
    ensure(
      all.length < 200 && all.filter((f) => !f.archived).length < 60,
      '最多启用 60 个字段，含归档总计 200 个',
    )
  ensure(
    all.every(
      (x) => x.id === old?.id || norm(x.section) !== norm(section) || norm(x.label) !== norm(label),
    ),
    '同一分组内已存在该字段，请检查归档记录',
  )
  const id = old?.id || randomUUID()
  const version = (old?.version || 0) + 1
  db.put('attr_definitions', {
    id,
    section,
    label,
    kind,
    options: JSON.stringify(choices),
    required: Number(required),
    visibility: b.visibility,
    external: Number(external),
    selfPropose:Number(selfPropose),
    archived: 0,
    version,
  })
  db.log(
    u.username,
    old ? '修改档案字段' : '新增档案字段',
    section + ' / ' + label + ' · ' + b.visibility + (external ? ' · 允许外部读取' : '') +(selfPropose?' · 本人可申请更正':'')+ ' · v' + version,
  )
  return { ok: true, id, version }
}
function archive(db, u, b) {
  admin(u)
  only(b, ['id', 'version', 'archived'])
  const f = db.byId('attr_definitions', clean(b.id, 80))
  ensure(
    typeof b.archived === 'boolean' && f && f.version === b.version && b.archived !== !!f.archived,
    '状态已变化，请刷新后重试',
    409,
  )
  ensure(b.archived || definitions(db, u).length < 60, '最多启用 60 个字段')
  db.run(
    'UPDATE attr_definitions SET archived=?,external=0,selfPropose=0,version=version+1 WHERE id=?',
    Number(b.archived),
    f.id,
  )
  db.log(u.username, b.archived ? '归档档案字段' : '恢复档案字段', f.section + ' / ' + f.label)
  return { ok: true }
}
const retired = (f, value) => f.kind === 'choice' && value !== null && !f.options.includes(value)
function checked(f, v, allowOld = false) {
  if (v === null) {
    ensure(!f.required, '请填写必填字段「' + f.label + '」')
    return null
  }
  const invalid = '请核对「' + f.label + '」的值'
  switch (f.kind) {
    case 'text':
      return clean(v, 300)
    case 'number':
      ensure(typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 10 ** 12, invalid)
      break
    case 'date':
      ensure(
        typeof v === 'string' &&
          /^(19|20|21)\d\d-\d\d-\d\d$/.test(v) &&
          Number.isFinite(Date.parse(v)) &&
          day(v, 0) === v,
        invalid,
      )
      break
    case 'choice':
      ensure(
        typeof v === 'string' && clean(v, 40) === v && (allowOld || f.options.includes(v)),
        '该选项已停用或不存在',
      )
      break
    case 'boolean':
      ensure(typeof v === 'boolean', invalid)
      break
    default:
      ensure(false, invalid)
  }
  return v
}
export const canSeeAttribute = (user,id,field) => canSee(user,id,field)
const canSee = (user, id, field) =>
  user.role === 'admin' ||
  (field.visibility !== 'hr' &&
    (id === user.employeeId || (user.role === 'manager' && field.visibility === 'department')))
function profile(db, u, id) {
  const e = visibleEmployee(db, u, id)
  const fields = definitions(db, u).filter((f) => canSee(u, e.id, f))
  const values = new Map(
    db.all('SELECT * FROM attr_values WHERE employeeId=?', id).map((r) => [r.fieldId, r]),
  )
  const version = createHash('sha256')
    .update(
      JSON.stringify([id, e.version, fields.map((f) => [f.id, f.version, values.get(f.id)?.version || 0])]),
    )
    .digest('hex')
  const data = fields.map((f) => {
    const value = JSON.parse(values.get(f.id)?.value ?? 'null')
    return { ...f, value, retired: retired(f, value) }
  })
  return {
    employee: { id: e.id, name: e.name, code: e.code, department: e.department, status: e.status },
    fields: data,
    ...(u.role === 'admin'
      ? {
          version,
          history: db
            .all(
              'SELECT actor,names,createdAt FROM attr_history WHERE employeeId=? ORDER BY rowid DESC LIMIT 50',
              id,
            )
            .map((x) => ({ ...x, names: JSON.parse(x.names) })),
        }
      : {}),
  }
}
function update(db, u, b) {
  admin(u)
  only(b, ['employeeId', 'version', 'values'])
  const { employeeId, values } = b
  const entry = profile(db, u, employeeId)
  ensure(entry.version === b.version, '字段、人员或已填内容已变更，请刷新并重新核对', 409)
  const defs = new Map(entry.fields.map((f) => [f.id, f]))
  only(values, [...defs.keys()])
  const names = []
  for (const [id, x] of Object.entries(values)) {
    const f = defs.get(id)
    if (f.value === x) continue
    const next = checked(f, x)
    if (next === f.value) continue
    db.run(
      `INSERT INTO attr_values(employeeId,fieldId,value,version) VALUES(?,?,?,1)
   ON CONFLICT(employeeId,fieldId) DO UPDATE SET value=excluded.value,version=version+1`,
      employeeId,
      id,
      next === null ? null : JSON.stringify(next),
    )
    names.push(f.section + ' / ' + f.label)
  }
  ensure(names.length, '没有需要保存的更改')
  db.put('attr_history', {
    id: randomUUID(),
    employeeId,
    actor: u.username,
    names: JSON.stringify(names),
    createdAt: now(),
  })
  db.log(u.username, '更新档案字段', employeeId + ' · ' + names.join('、'))
  return { ok: true, count: names.length }
}

// Apply the row and field scopes before computing counts, search results or export columns.
function query(db, u, b, exporting = false) {
  only(b, ['q', 'department', 'status', 'fieldId', 'condition', 'value', 'page'])
  const { condition = 'all', status = 'active' } = b
  ensure(
    ['all', 'missing', 'required', 'retired', 'exact'].includes(condition) &&
      ['active', 'all', 'left'].includes(status),
    '筛选条件无效',
  )
  const q = norm(term(b.q, 64)),
    dept = term(b.department, 80)
  const fields = definitions(db, u)
  const f = b.fieldId ? fields.find((f) => f.id === b.fieldId) : null
  if (b.fieldId || ['missing', 'exact'].includes(condition)) ensure(f, '该字段已归档或不可见', 403)
  let exact
  if (condition === 'exact') {
    ensure(b.value != null, '请填写精确值')
    exact = checked(f, b.value, true)
  }
  const [clause, args] = scope(u, 'id')
  const employees = db.all(
    'SELECT id,code,name,department,status FROM employees WHERE ' + clause + ' ORDER BY code',
    ...args,
  )
  const departments = [...new Set(employees.map((e) => e.department))]
  const allowed = new Map(fields.map((f) => [f.id, f]))
  const values = new Map()
  const [where, params] = scope(u)
  for (const r of db.all(
    'SELECT employeeId,fieldId,value FROM attr_values WHERE value IS NOT NULL AND ' + where,
    ...params,
  )) {
    const def = allowed.get(r.fieldId)
    if (!def || !canSee(u, r.employeeId, def)) continue
    if (!values.has(r.employeeId)) values.set(r.employeeId, {})
    values.get(r.employeeId)[r.fieldId] = JSON.parse(r.value)
  }
  const entries = []
  let missing = 0,
    legacy = 0
  for (const e of employees) {
    if (
      (status === 'active' && e.status === '离职') ||
      (status === 'left' && e.status !== '离职') ||
      (dept && e.department !== dept) ||
      (q && !norm(e.code + ' ' + e.name).includes(q))
    )
      continue
    const row = values.get(e.id) || {}
    const visible = fields.filter((x) => canSee(u, e.id, x))
    if ((!visible.length && u.role !== 'admin') || (f && !canSee(u, e.id, f))) continue
    const gaps = visible.filter((x) => x.required && !Object.hasOwn(row, x.id))
    const stale = visible.filter((x) => retired(x, row[x.id] ?? null))
    const v = f ? (row[f.id] ?? null) : null
    if (
      (condition === 'missing' && v !== null) ||
      (condition === 'exact' && v !== exact) ||
      (condition === 'required' && !gaps.some((x) => !f || f.id === x.id)) ||
      (condition === 'retired' && !stale.some((x) => !f || f.id === x.id))
    )
      continue
    if (gaps.length) missing++
    if (stale.length) legacy++
    entries.push({
      ...e,
      missing: gaps.length,
      retired: stale.length,
      filled: Object.keys(row).length,
      count: visible.length,
      ...(f ? { value: v } : {}),
      ...(exporting ? { values: row } : {}),
    })
  }
  if (exporting) {
    ensure(entries.length <= 1000, '单次导出不超过 1000 人，请按部门筛选')
    captureAccess(db,u,'扩展档案',entries.map(e=>e.id),{channel:'导出'})
    db.log(u.username, '导出档案字段', entries.length + ' 人 · ' + fields.length + ' 项')
    return { entries, fields }
  }
  const paging = pageBounds({ page: b.page === undefined ? undefined : String(b.page) })
  const limit = paging.limit,
    page = Math.min(paging.page, Math.max(1, Math.ceil(entries.length / limit))),
    offset = (page - 1) * limit
  captureAccess(db,u,'扩展档案列表',entries.slice(offset,offset+limit).map(e=>e.id))
  return {
    entries: entries.slice(offset, offset + limit),
    fields,
    departments,
    total: entries.length,
    missing,
    legacy,
    page,
    limit,
  }
}

export function externalAttributes(db, u, { employeeId, page, pageSize, offset }) {
  const [where, args] = scope(u, 'v.employeeId')
  const filter = employeeId ? ' AND v.employeeId=?' : ''
  const sql = ` FROM attr_values v JOIN attr_definitions d ON d.id=v.fieldId WHERE d.archived=0 AND d.external=1 AND v.value IS NOT NULL
 AND d.visibility IN ('self','department') AND (?='admin' OR v.employeeId=? OR (?='manager' AND d.visibility='department')) AND ${where}${filter}`
  const parameters = [u.role, u.employeeId, u.role, ...args, ...(employeeId ? [employeeId] : [])]
  const total = db.one('SELECT COUNT(*) n' + sql, ...parameters).n
  const data = db
    .all(
      'SELECT v.employeeId,v.fieldId,d.section,d.label,d.kind,d.options,d.version AS fieldVersion,v.version,v.value' +
        sql +
        ' ORDER BY v.employeeId,v.fieldId LIMIT ? OFFSET ?',
      ...parameters,
      pageSize,
      offset,
    )
    .map(({ options, value, ...x }) => {
      const parsed = JSON.parse(value)
      return { ...x, value: parsed, retired: retired({ ...x, options: JSON.parse(options) }, parsed) }
    })
  return { data, total, page, pageSize }
}
export function mountAttributes(app, db, auth) {
  mountAttributeRequests(app,db,auth,{profile,update,checked})
  app.get('/api/attributes', auth, (req, res) => {
    if (req.query.employeeId !== undefined) {
      const r=profile(db,req.user,req.query.employeeId)
      if(req.method!=='HEAD'&&r.fields.length)captureAccess(db,req.user,'扩展档案',[req.query.employeeId])
      return res.json(r)
    }
    admin(req.user)
    res.json({ fields: definitions(db, req.user, true) })
  })
  for (const [name, handler] of Object.entries({
    query,
    export: (db, u, b) => query(db, u, b, true),
    configure,
    archive,
    update,
  })) {
    app.post('/api/attributes/' + name, auth, (req, res) =>
      res.json(db.transaction(() => handler(db, req.user, req.body))),
    )
  }
}
