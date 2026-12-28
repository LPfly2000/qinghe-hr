import { createHash } from 'node:crypto'
import { day, ensure, now } from './db.js'
import { term, pageBounds } from './access.js'
const digest = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex')
export function accessAuditSchema(db, exec) {
  exec(`CREATE TABLE IF NOT EXISTS access_people(
  roster TEXT NOT NULL,employeeId TEXT NOT NULL,PRIMARY KEY(roster,employeeId)) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS access_subject ON access_people(employeeId,roster);
 CREATE TABLE IF NOT EXISTS access_reads(
  id TEXT PRIMARY KEY,roster TEXT NOT NULL,people INTEGER NOT NULL,actor TEXT NOT NULL,
  role TEXT NOT NULL,actorId TEXT NOT NULL,channel TEXT NOT NULL,origin TEXT NOT NULL,topic TEXT NOT NULL,
  period TEXT NOT NULL,stamp TEXT NOT NULL,firstAt TEXT NOT NULL,lastAt TEXT NOT NULL,hits INTEGER NOT NULL,
  records INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS access_last ON access_reads(stamp DESC,lastAt DESC);
 CREATE INDEX IF NOT EXISTS access_which ON access_reads(roster,stamp DESC);
 CREATE INDEX IF NOT EXISTS access_topic ON access_reads(topic,stamp DESC);`)
}
// A successful data request, not proof someone saw every row. Reuse one indexed
// roster across days and users, including complete 500-person payroll reads.
export function captureAccess(
  db,
  u,
  topic,
  ids,
  { channel = '页面', origin = '', period = '', records = ids.length } = {},
) {
  const users = [...new Set(ids.filter((x) => typeof x === 'string' && x))].sort()
  if (!users.length || (channel === '页面' && u.role === 'staff')) return
  const stamp = now(),
    date = stamp.slice(0, 10)
  const roster = digest(users),
    key = digest([date, roster, u.username, u.employeeId, u.role, channel, origin, topic, period])
  if (!db.one('SELECT 1 FROM access_people WHERE roster=? LIMIT 1', roster))
    db.run(
      'INSERT OR IGNORE INTO access_people(roster,employeeId) SELECT ?,value FROM json_each(?)',
      roster,
      JSON.stringify(users),
    )
  db.run(
    `INSERT INTO access_reads(id,roster,people,actor,role,actorId,channel,origin,topic,period,stamp,firstAt,lastAt,hits,records)
   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,1,?) ON CONFLICT(id) DO UPDATE SET lastAt=excluded.lastAt,hits=hits+1,records=records+excluded.records`,
    key,
    roster,
    users.length,
    u.username,
    u.role,
    u.employeeId,
    channel,
    origin,
    topic,
    period,
    date,
    stamp,
    stamp,
    records,
  )
}
const resourceNames = {
  employees: '档案名册',
  attributes: '扩展档案',
  payroll: '工资单列表',
  reviews: '绩效列表',
  attendance: '考勤列表',
  attendanceDetails: '考勤详情',
  leaveAccounts: '假期余额',
  requests: '审批申请',
  workflows: '审批进度',
  records: '业务应用记录',
  leaveCalendar: '请假日历',
}
export function captureInterface(db, req, resource, rows, sync = false) {
  const name = resourceNames[resource]
  if (!name || req.method === 'HEAD' || !rows.length) return
  captureAccess(
    db,
    req.user,
    (sync ? '同步 · ' : '') + name,
    rows.map((x) => (resource === 'employees' ? x.id : x.employeeId)),
    {
      channel: '接口',
      origin: req.integration.name + ' · ' + req.integration.prefix,
      period: req.query.month || '',
    },
  )
}
export function captureWorkspace(db, d) {
  if (d.user.role === 'staff') return
  const track = (label, rows, owner = 'employeeId', period = '') =>
    captureAccess(
      db,
      d.user,
      label,
      rows.map((x) => x[owner]),
      { period },
    )
  if (d.page === '账号管理') track('账号名单', d.accounts)
  if (d.page === '员工档案') track('档案名册', d.employees, 'id')
  if (d.page === '薪酬管理') {
    if (d.user.role === 'admin') track('基本工资名册', d.employees, 'id')
    track(
      '工资单列表',
      d.payroll,
      'employeeId',
      [...new Set(d.payroll.map((r) => r.month))].sort().join('、'),
    )
  }
  if (d.page === '绩效考核') track('绩效列表', d.reviews)
}
const permit = (u) => ensure(u.role === 'admin', '仅管理员可核查资料访问', 403)
const date = (s) =>
  typeof s === 'string' && /^20\d\d-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && day(s, 0) === s
function report(db, u, params, exporting = false) {
  permit(u)
  const { page, limit, offset } = pageBounds(params, 100)
  const { start, end } = params
  ensure(date(start) && date(end) && start <= end && end <= day(start, 92), '请选择 1 至 93 天的核查范围')
  const actor = term(params.actor, 80),
    employeeId = term(params.employeeId, 80),
    channel = term(params.channel, 10),
    topic = term(params.topic, 30)
  const filters = ['r.stamp BETWEEN ? AND ?'],
    args = [start, end]
  if (actor) {
    filters.push("instr(lower(r.actor||' '||COALESCE(a.name,'')||' '||r.origin),lower(?))>0")
    args.push(actor)
  }
  if (employeeId) {
    filters.push('r.roster IN(SELECT roster FROM access_people WHERE employeeId=?)')
    args.push(employeeId)
  }
  if (channel) {
    filters.push('r.channel=?')
    args.push(channel)
  }
  if (topic) {
    filters.push('r.topic=?')
    args.push(topic)
  }
  const sql = ' FROM access_reads r LEFT JOIN employees a ON a.id=r.actorId WHERE ' + filters.join(' AND ')
  const summary = db.one(
    `SELECT COUNT(*) AS total,COUNT(DISTINCT r.actor) AS readers,COALESCE(SUM(r.hits),0) AS hits,
  COALESCE(SUM(CASE WHEN r.channel='导出' THEN r.hits ELSE 0 END),0) AS downloads,MAX(r.rowid) AS last` + sql,
    ...args,
  )
  const token = digest([u.employeeId, sql, args, summary, db.pageRevision()])
  if (exporting) {
    ensure(summary.total > 0 && summary.total <= 5000, '汇总表每次最多导出 5000 条，请缩小核查范围')
    ensure(token === params.token, '核查结果已变化，请刷新后再导出', 409)
  }
  const items = db.all(
    `SELECT r.id,r.actor,a.name AS actorName,r.role,r.channel,r.origin,r.topic,r.period,r.firstAt,r.lastAt,r.hits,r.records,r.people` +
      sql +
      ' ORDER BY r.lastAt DESC,r.rowid DESC LIMIT ? OFFSET ?',
    ...args,
    exporting ? 5000 : limit,
    exporting ? 0 : offset,
  )
  if (exporting) {
    db.log(u.username, '导出访问核查汇总', start + ' 至 ' + end + ' · ' + items.length + ' 条')
    return { items }
  }
  const topics = db.all('SELECT DISTINCT topic FROM access_reads ORDER BY topic').map((x) => x.topic)
  delete summary.last
  return { items, summary, page, pageSize: limit, token, topics }
}
export function mountAccessAudit(app, db, auth) {
  app.get('/api/access-report', auth, (req, res) => res.json(report(db, req.user, req.query)))
  app.post('/api/access-report/export', auth, (req, res) =>
    res.json(db.transaction(() => report(db, req.user, req.body, true))),
  )
  app.get('/api/access-report/people', auth, (req, res) => {
    permit(req.user)
    const row = db.byId('access_reads', term(req.query.id, 80))
    ensure(row, '未找到读取记录', 404)
    const { page, limit, offset } = pageBounds(req.query, 100)
    const items = db.all(
      `SELECT s.employeeId AS id,e.name,e.code,e.department FROM access_people s LEFT JOIN employees e ON e.id=s.employeeId
   WHERE s.roster=? ORDER BY e.code,s.employeeId LIMIT ? OFFSET ?`,
      row.roster,
      limit,
      offset,
    )
    res.json({ items, total: row.people, page, pageSize: limit, hits: row.hits, lastAt: row.lastAt })
  })
}
