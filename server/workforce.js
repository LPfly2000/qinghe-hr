import { createHash, randomUUID } from 'node:crypto'
import { now, ensure, day } from './db.js'
import { monthBounds, term } from './access.js'
import { monthlyReport } from './closing.js'

// Store preferences only. Identity, role and the manager's current unit are determined by the server.
export function workforceSchema(db, exec) {
  exec(`CREATE TABLE IF NOT EXISTS workforce_views(
 id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES employees(id),role TEXT NOT NULL,
 scope TEXT NOT NULL,name TEXT NOT NULL COLLATE NOCASE,options TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,
 updatedAt TEXT NOT NULL, UNIQUE(owner,role,scope,name));`)
}

const base = [
  'head',
  'trial',
  'new',
  'exits',
  'recorded',
  'present',
  'scheduled',
  'minutes',
  'early',
  'late',
  'missing',
  'anomalies',
  'leave',
  'rest',
  'overtime100',
  'promo',
]
const payroll = ['paid', 'netFen']
const graphs = ['head', 'moves', 'rate', 'anomalies', 'overtime100', 'minutes']
function permission(db, user) {
  ensure(['admin', 'manager'].includes(user.role), '仅管理员和部门主管可以查看报表', 403)
  if (user.role === 'admin') return ''
  const id = db.one('SELECT id FROM departments WHERE name=?', user.department)?.id
  ensure(id, '当前部门不可用，请刷新后重试', 403)
  return id
}
function fields(data, valid) {
  ensure(
    data &&
      typeof data === 'object' &&
      !Array.isArray(data) &&
      Object.keys(data).every((key) => valid.includes(key)),
    '报表参数不正确',
  )
}

// A batch is bound to a process, a database revision, a user, and a day in Shanghai.
// Closed snapshots still require a fresh access check after a transfer or role change.
const databases = new WeakMap()
function databaseState(db) {
  if (!databases.has(db)) databases.set(db, { epoch: randomUUID(), recent: new Map() })
  return databases.get(db)
}
function context(db, user) {
  const scope = permission(db, user)
  const today = now().slice(0, 10)
  const state = databaseState(db)
  const generation = db.pageRevision() + '/' + today
  if (state.generation !== generation) {
    state.recent.clear()
    state.generation = generation
  }
  const revision = createHash('sha256')
    .update(JSON.stringify([state.epoch, generation, user.employeeId, user.role, scope]))
    .digest('hex')
  return { today, revision, scope }
}
function verify(stamp, expected) {
  if (expected !== undefined) {
    ensure(typeof expected === 'string' && /^[a-f0-9]{64}$/.test(expected), '报表版本无效')
    ensure(stamp.revision === expected, '数据或权限已更新，请重新加载趋势后再导出', 409)
  }
}

// Return one aggregate month at a time. Never include names, IDs, notes or salary slips of individuals.
function readMonth(db, user, query) {
  const stamp = context(db, user)
  fields(query, ['month', 'revision'])
  const { month, revision } = query
  monthBounds(month)
  ensure(month <= stamp.today.slice(0, 7), '请选择本月或更早的月份')
  verify(stamp, revision)
  const { recent } = databaseState(db)
  // A shift may finish the next day. On the 1st, last month's overnight shifts can still change.
  const key = stamp.revision + '/' + month
  if (recent.has(key)) return recent.get(key)
  const report = monthlyReport(db, user, month, { byUnit: true })
  verify(context(db, user), stamp.revision)
  const admin = user.role === 'admin'
  const metrics = admin ? [...base, ...payroll] : base
  const rows = report.rows
    .filter((r) => admin || r.departmentId === stamp.scope)
    .map((r) => ({
      departmentId: r.departmentId || null,
      name: r.id,
      ...Object.fromEntries(metrics.map((k) => [k, r[k] ?? 0])),
      ...(admin ? { estimated: r.estimated ?? null } : {}),
    }))
  const response = {
    month,
    live: !report.lockedAt && month >= day(stamp.today, -1).slice(0, 7),
    revision: stamp.revision,
    today: stamp.today,
    observedTo: report.observedTo || null,
    lockedAt: report.lockedAt || null,
    rows,
  }
  if (admin) response.estimated = report.estimated ?? null
  if (!response.live) {
    if (recent.size >= 48) recent.delete(recent.keys().next().value)
    recent.set(key, response)
  }
  return response
}

const scopeFilter = 'owner=? AND role=? AND scope=?'
const owner = (db, user) => [user.employeeId, user.role, permission(db, user)]
function options(db, scope, input) {
  fields(input, ['span', 'departmentId', 'metric', 'columns'])
  const { span, departmentId, metric, columns } = input
  ensure([3, 6, 12].includes(span), '请选择 3、6 或 12 个月')
  ensure(typeof departmentId === 'string' && departmentId.length <= 100, '部门无效')
  if (scope) ensure(departmentId === scope, '只能保存本部门视图', 403)
  else
    ensure(
      departmentId === '' || db.one('SELECT 1 FROM departments WHERE id=?', departmentId),
      '指定部门不可用',
    )
  const valid = [...base, 'rate', ...(!scope ? payroll : [])]
  ensure(graphs.includes(metric) || (!scope && metric === 'netFen'), '图表指标不可用')
  ensure(
    Array.isArray(columns) &&
      columns.length > 0 &&
      columns.length <= valid.length &&
      new Set(columns).size === columns.length &&
      columns.every((k) => valid.includes(k)),
    '请选择可用的明细列且不要重复',
  )
  return { span, departmentId, metric, columns }
}
function list(db, user) {
  const args = owner(db, user)
  const rows = db.all(
    'SELECT id,name,options,updatedAt,version FROM workforce_views WHERE ' +
      scopeFilter +
      ' ORDER BY updatedAt DESC,rowid DESC',
    ...args,
  )
  return { items: rows.map((r) => ({ ...r, options: JSON.parse(r.options) })) }
}
function write(db, user, body, remove = false) {
  const args = owner(db, user)
  fields(body, remove ? ['id', 'version'] : ['id', 'version', 'name', 'options'])
  const updating = remove || body.id !== undefined || body.version !== undefined
  const id = updating ? term(body.id, 80) : randomUUID()
  if (updating) {
    ensure(id && Number.isSafeInteger(body.version) && body.version > 0, '请指定视图和版本')
    const row = db.one('SELECT version FROM workforce_views WHERE id=? AND ' + scopeFilter, id, ...args)
    ensure(row, '报表视图不存在', 404)
    ensure(row.version === body.version, '视图已更新，请刷新后重新操作', 409)
  }
  if (remove) {
    db.run('DELETE FROM workforce_views WHERE id=? AND ' + scopeFilter, id, ...args)
  } else {
    const name = term(body.name, 48)
    ensure(name && !/[\x00-\x1f\x7f]/.test(name), '请填写 1 至 48 个字符的视图名称')
    const config = options(db, args[2], body.options)
    const same = db.one(
      'SELECT 1 FROM workforce_views WHERE ' + scopeFilter + ' AND name=? AND id<>?',
      ...args,
      name,
      id,
    )
    ensure(!same, '已保存同名视图，请修改名称', 409)
    if (updating) {
      db.run(
        'UPDATE workforce_views SET name=?,options=?,version=version+1,updatedAt=? WHERE id=? AND ' +
          scopeFilter,
        name,
        JSON.stringify(config),
        now(),
        id,
        ...args,
      )
    } else {
      ensure(
        db.one('SELECT count(*) AS n FROM workforce_views WHERE ' + scopeFilter, ...args).n < 20,
        '最多可保存 20 个视图，请先删除不再使用的视图',
        409,
      )
      db.put('workforce_views', {
        id,
        owner: args[0],
        role: args[1],
        scope: args[2],
        name,
        options: JSON.stringify(config),
        version: 1,
        updatedAt: now(),
      })
    }
  }
  db.log(user.username, (remove ? '删除' : updating ? '更新' : '保存') + '个人报表视图', id)
  return { ok: true, id, ...list(db, user) }
}
export function mountWorkforce(app, db, auth) {
  app.get('/api/workforce/month', auth, (req, res) => res.json(readMonth(db, req.user, req.query)))
  app.get('/api/workforce/check', auth, (req, res) => {
    const stamp = context(db, req.user)
    fields(req.query, ['revision'])
    verify(stamp, req.query.revision)
    res.json(stamp)
  })
  app.get('/api/workforce/views', auth, (req, res) => res.json(list(db, req.user)))
  app.post('/api/workforce/views', auth, (req, res) =>
    res.json(db.transaction(() => write(db, req.user, req.body))),
  )
  app.post('/api/workforce/views/delete', auth, (req, res) =>
    res.json(db.transaction(() => write(db, req.user, req.body, true))),
  )
}
