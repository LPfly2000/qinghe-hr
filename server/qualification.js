import { createHash, randomUUID } from 'node:crypto'
import { ensure, day, now } from './db.js'
import { scope, term } from './access.js'
export function qualificationSchema(db, exec) {
  exec(`CREATE TABLE IF NOT EXISTS qualification_notes(
 id TEXT PRIMARY KEY,employeeId TEXT NOT NULL REFERENCES employees(id),
 evidence TEXT NOT NULL UNIQUE,ownerId TEXT NOT NULL REFERENCES employees(id),owner TEXT NOT NULL,
 begin TEXT NOT NULL,finish TEXT NOT NULL,title TEXT NOT NULL,reason TEXT NOT NULL,
 note TEXT NOT NULL,createdAt TEXT NOT NULL,unitId TEXT,kind TEXT
 );
 CREATE INDEX IF NOT EXISTS qualification_owner ON qualification_notes(employeeId,begin,finish);`)
  for (const field of ['unitId', 'kind']) {
    if (!db.all('PRAGMA table_info(qualification_notes)').some((x) => x.name === field))
      exec('ALTER TABLE qualification_notes ADD COLUMN ' + field + ' TEXT')
  }
}
const hash = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const today = () => now().slice(0, 10)
const validDate = (d) =>
  typeof d === 'string' && /^20\d\d-\d\d-\d\d$/.test(d) && Number.isFinite(Date.parse(d)) && day(d, 0) === d
const key = (owner, what) => JSON.stringify([owner, what])
function firstPer(rows, field) {
  const map = new Map()
  for (const item of rows) {
    const k = key(item.employeeId, item[field])
    if (!map.has(k)) map.set(k, item)
  }
  return map
}
// Always called with rows already permission-scoped by the current schedule,
// change plan or the non-party swap reviewer. Never load coursework or certificate numbers.
export function qualification(db, rows) {
  const date = today()
  const work = rows.filter((x) => x.date >= date && !['休息', '请假'].includes(x.status))
  const ids = JSON.stringify([...new Set(work.map((x) => x.employeeId))])
  const shifts = new Map(db.all('SELECT id,start,end FROM shifts').map((x) => [x.id, x]))
  const owners = new Map(
    db
      .all(
        'SELECT id,code,name,department,position FROM employees WHERE id IN (SELECT value FROM json_each(?))',
        ids,
      )
      .map((x) => [x.id, x]),
  )
  const rules = new Map()
  for (const r of db.all('SELECT * FROM talent_requirements ORDER BY position,kind,id')) {
    if (!rules.has(r.position)) rules.set(r.position, [])
    rules.get(r.position).push(r)
  }
  const tasks = firstPer(
    db.all(
      "SELECT id,employeeId,courseId,status,version FROM talent_tasks WHERE courseId IS NOT NULL AND status<>'已取消' AND employeeId IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC",
      ids,
    ),
    'courseId',
  )
  const licenses = firstPer(
    db.all(
      "SELECT id,employeeId,title,status,due,version FROM extensions WHERE app='license' AND employeeId IN (SELECT value FROM json_each(?)) ORDER BY updated DESC,rowid DESC",
      ids,
    ),
    'title',
  )
  // Do not infer the new job or expose a planned transfer to another department.
  // A proposed change simply calls for a fresh check after it takes effect.
  const pending = new Map()
  for (const x of db.all(
    `SELECT r.employeeId,r.id,r.startDate,f.version FROM requests r JOIN request_flow f ON f.id=r.id
  WHERE f.effect IN ('待生效','需复核') AND r.type IN ('调岗','晋升') AND r.employeeId IN (SELECT value FROM json_each(?))
  ORDER BY r.startDate,r.id`,
    ids,
  ))
    if (!pending.has(x.employeeId)) pending.set(x.employeeId, x)
  const groups = new Map(),
    sources = new Map(),
    staff = new Set()
  let unconfigured = 0,
    affected = 0
  for (const shift of work) {
    const e = owners.get(shift.employeeId),
      s = shifts.get(shift.shiftId)
    if (!e || !s) continue
    const checks = rules.get(e.position) || []
    if (!checks.length) unconfigured++
    let flagged = false
    const end = s.end < s.start ? day(shift.date, 1) : shift.date
    const add = (rule, reason, record) => {
      flagged = true
      const k = key(e.id, rule.id)
      if (!groups.has(k))
        groups.set(k, {
          employeeId: e.id,
          name: e.name,
          code: e.code,
          department: e.department,
          position: e.position,
          kind: rule.kind,
          title: rule.title,
          reason,
          due: record?.due || null,
          dates: [],
          basis: [rule, record],
        })
      groups.get(k).dates.push([shift.date, shift.shiftId, end, shift.id, shift.version])
    }
    if (!sources.has(e.id))
      sources.set(e.id, [
        e,
        ...checks.map((rule) => [
          rule,
          rule.courseId ? tasks.get(key(e.id, rule.courseId)) : licenses.get(key(e.id, rule.title)),
        ]),
        pending.get(e.id),
      ])
    for (const rule of checks) {
      if (rule.courseId) {
        const task = tasks.get(key(e.id, rule.courseId))
        if (task?.status !== '已结业') add(rule, task?.status || '未分派', task)
      } else {
        const license = licenses.get(key(e.id, rule.title))
        if (!license || license.status !== '有效' || !license.due || license.due < end) {
          const reason = !license
            ? '缺证'
            : license.status !== '有效'
              ? license.status
              : !license.due
                ? '未登记复审日'
                : '班次结束前超过复审日'
          add(rule, reason, license)
        }
      }
    }
    const next = pending.get(e.id)
    if (next && next.startDate <= end)
      add({ id: 'future-post', kind: '任职', title: '岗位变动待核实' }, '生效后重新核对岗位要求', next)
    if (flagged) {
      affected++
      staff.add(e.id)
    }
  }
  const items = [...groups.values()]
    .map(({ basis, dates, ...item }) => {
      dates.sort((a, b) => a[0].localeCompare(b[0]))
      const evidence = hash([item, basis, dates])
      return { ...item, days: dates.map((x) => x[0]), begin: dates[0][0], finish: dates.at(-1)[0], evidence }
    })
    .sort((a, b) => a.begin.localeCompare(b.begin) || a.code.localeCompare(b.code))
  return {
    total: work.length,
    unconfigured,
    affected,
    people: staff.size,
    items,
    proof: hash([date, [...sources], items.map((x) => x.evidence)]),
  }
}
function board(db, user, { start, end }) {
  ensure(user.role !== 'staff', '仅主管与管理员可核对排班资格', 403)
  ensure(
    validDate(start) && validDate(end) && start >= today() && end >= start && end <= day(start, 61),
    '请从今天起选择不超过 62 天的日期范围',
  )
  const [clause, params] = scope(user, 'employeeId')
  const rows = db.all(
    'SELECT id,employeeId,shiftId,date,status,version FROM attendance WHERE date BETWEEN ? AND ? AND ' +
      clause +
      ' ORDER BY date,employeeId',
    start,
    end,
    ...params,
  )
  const summary = qualification(db, rows)
  const notes = new Map(
    db
      .all(
        'SELECT evidence,note,owner,createdAt FROM qualification_notes WHERE evidence IN (SELECT value FROM json_each(?))',
        JSON.stringify(summary.items.map((x) => x.evidence)),
      )
      .map((x) => [x.evidence, x]),
  )
  for (const item of summary.items) item.note = notes.get(item.evidence) || null
  const relevant = db.all(
    `SELECT q.employeeId,q.kind,q.title,q.note,q.owner,q.createdAt,q.begin,q.finish,q.evidence
   FROM qualification_notes q JOIN employees e ON e.id=q.employeeId JOIN departments d ON d.name=e.department
   WHERE q.employeeId IN (SELECT value FROM json_each(?)) AND q.finish>=? AND q.begin<=? AND q.unitId=d.id
   ORDER BY q.rowid DESC`,
    JSON.stringify([...new Set(summary.items.map((x) => x.employeeId))]),
    start,
    end,
  )
  const history = new Map()
  for (const x of relevant) {
    const k = key(x.employeeId, [x.kind, x.title])
    if (!history.has(k)) history.set(k, [])
    if (history.get(k).length < 4) history.get(k).push(x)
  }
  for (const x of summary.items)
    x.history = (history.get(key(x.employeeId, [x.kind, x.title])) || [])
      .filter((h) => h.evidence !== x.evidence)
      .slice(0, 3)
  return summary
}
export function mountQualification(app, db, auth) {
  app.get('/api/schedule/qualification', auth, (req, res) => res.json(board(db, req.user, req.query)))
  app.post('/api/schedule/qualification', auth, (req, res) => {
    const result = db.transaction(() => {
      const { user, body } = req
      const note = term(body.note, 500)
      ensure(note, '请说明实际安排、补训或换岗计划')
      const found = board(db, user, body).items.find((x) => x.evidence === body.evidence)
      ensure(found && !found.note, '排班、岗位要求、证照或跟进状态已变化，请重新核对', 409)
      ensure(found.employeeId !== user.employeeId, '本人不能复核自己的岗位资格记录', 403)
      const { employeeId, evidence, begin, finish, title, reason } = found
      const row = {
        id: randomUUID(),
        employeeId,
        evidence,
        unitId: db.one('SELECT id FROM departments WHERE name=?', found.department)?.id || null,
        kind: found.kind,
        ownerId: user.employeeId,
        owner: user.name,
        begin,
        finish,
        title,
        reason,
        note,
        createdAt: now(),
      }
      db.put('qualification_notes', row)
      db.log(user.username, '排班资格跟进', [row.id, employeeId, begin, finish].join(' · '))
      return { ok: true }
    })
    res.json(result)
  })
}
