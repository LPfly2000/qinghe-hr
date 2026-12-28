import { randomUUID, createHash } from 'node:crypto'
import { mountPerformanceCycles } from './performanceCycle.js'
export { performanceCycleSchema, recordPromotion } from './performanceCycle.js'
import { ensure, now, day } from './db.js'
import { notice } from './flows.js'
import { visibleEmployee, scope } from './access.js'

export function performanceSchema(db, exec) {
  exec(`
 CREATE TABLE IF NOT EXISTS review_locks(
 employeeId TEXT NOT NULL REFERENCES employees(id), period TEXT NOT NULL,
 locked INTEGER NOT NULL CHECK(locked IN (0,1)), revision INTEGER NOT NULL,
 PRIMARY KEY(employeeId,period));
 CREATE TABLE IF NOT EXISTS review_events(
 id TEXT PRIMARY KEY, employeeId TEXT NOT NULL REFERENCES employees(id), period TEXT NOT NULL, reviewId TEXT REFERENCES reviews(id),
 action TEXT NOT NULL, actor TEXT NOT NULL, actorId TEXT NOT NULL, createdAt TEXT NOT NULL,
 note TEXT NOT NULL, before TEXT, after TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS review_history ON review_events(employeeId,period,reviewId);
 CREATE TABLE IF NOT EXISTS review_tasks(
 id TEXT PRIMARY KEY, reviewId TEXT NOT NULL REFERENCES reviews(id), employeeId TEXT NOT NULL REFERENCES employees(id),
 period TEXT NOT NULL, plan TEXT NOT NULL, due TEXT NOT NULL, status TEXT NOT NULL, evidence TEXT NOT NULL, comment TEXT NOT NULL,
 createdAt TEXT NOT NULL, version INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS review_tasks_owner ON review_tasks(employeeId,period,status);
 CREATE INDEX IF NOT EXISTS review_tasks_target ON review_tasks(reviewId);
 CREATE TRIGGER IF NOT EXISTS review_no_event_update BEFORE UPDATE ON review_events
 BEGIN SELECT RAISE(ABORT,'考核历史不可更改');END;
 CREATE TRIGGER IF NOT EXISTS review_no_event_delete BEFORE DELETE ON review_events
 BEGIN SELECT RAISE(ABORT,'考核历史不可删除');END;
 CREATE TRIGGER IF NOT EXISTS review_no_event_replace BEFORE INSERT ON review_events
 WHEN EXISTS(SELECT 1 FROM review_events WHERE id=NEW.id)
 BEGIN SELECT RAISE(ABORT,'考核历史不可覆盖');END;
 `)
  for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
    const refs = op === 'UPDATE' ? ['OLD', 'NEW'] : [op === 'INSERT' ? 'NEW' : 'OLD']
    const predicate = refs
      .map((r) => '(' + r + '.employeeId=employeeId AND ' + r + '.period=period)')
      .join(' OR ')
    exec(`CREATE TRIGGER IF NOT EXISTS review_locked_${op} BEFORE ${op} ON reviews
 WHEN EXISTS(SELECT 1 FROM review_locks WHERE locked=1 AND (${predicate}))
 BEGIN SELECT RAISE(ABORT,'考核结果已冻结');END;`)
  }
}
const allow = (v) => ensure(v, '无权处理该考核', 403)
function required(value, label, max = 2000) {
  ensure(
    typeof value === 'string' && value.trim() && value.trim().length <= max && !value.includes('\0'),
    '请填写' + label + '（最多 ' + max + ' 字）',
  )
  return value.trim()
}
function target(db, user, id) {
  const row = db.byId('reviews', required(id, '考核编号', 80))
  ensure(row, '考核不存在', 404)
  const e = visibleEmployee(db, user, row.employeeId)
  return { row, e }
}
function record(db, user, row, action, note, before, after, all = false) {
  db.run(
    'INSERT INTO review_events(id,employeeId,period,reviewId,action,actor,actorId,createdAt,note,before,after) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    randomUUID(),
    row.employeeId,
    row.period,
    all ? null : row.id,
    action,
    user.name,
    user.employeeId,
    now(),
    note,
    before ? JSON.stringify(before) : null,
    JSON.stringify(after),
  )
}
const lockInfo = (db, id, period) =>
  db.one('SELECT locked,revision FROM review_locks WHERE employeeId=? AND period=?', id, period) || {
    locked: 0,
    revision: 0,
  }
export function editableReview(db, id, period) {
  ensure(!lockInfo(db, id, period).locked, '该员工的本期结果已冻结，请由管理员解冻后处理', 409)
}
export function saveReview(
  db,
  user,
  { row, old, id, employeeId, period, goal, weight, score, feedback },
  { quiet = false } = {},
) {
  allow(user.employeeId !== employeeId)
  ensure(old || db.byId('employees', employeeId).status !== '离职', '离职后不可新增考核')
  editableReview(db, employeeId, period)
  if (score != null && old?.selfScore == null && old?.score == null) {
    ensure(
      !db.one(
        'SELECT 1 FROM performance_assignments WHERE employeeId=? AND period=? AND strict=1',
        employeeId,
        period,
      ),
      '该周期要求员工先自评，请等待自评后再发布',
      409,
    )
  }
  if (old) {
    ensure(old.period === period, '原目标不可跨周期移动，请在目标周期新增')
    ensure(old.version === row.version, '考核已更新，请刷新后重新编辑', 409)
    if (old.selfScore != null || old.score != null)
      ensure(goal === old.goal, '目标已有自评或评分，不可改写目标')
    if (old.score != null) ensure(score != null, '已有评分不可清除')
  }
  const appeal = old?.response === '申请复核'
  const changed =
    old && (old.score !== score || old.weight !== weight || old.feedback !== feedback || old.goal !== goal)
  const resolution = row.resolution ? required(row.resolution, '复核结论') : ''
  ensure(!resolution || appeal, '该目标没有待处理的复核申请', 409)
  if (appeal && !resolution) ensure(score !== old.score, '若维持原评分，请填写复核结论')
  if (old && !changed && !appeal) return
  const answer = appeal
    ? resolution || '复核后评分由 ' + old.score + ' 调整为 ' + score + ' 分。' + (feedback || '')
    : ''
  db.put('reviews', {
    id,
    employeeId,
    period,
    goal,
    weight,
    score,
    feedback,
    response: old?.response ? '待重新确认' : '',
    reply: old?.reply || '',
  })
  const next = db.byId('reviews', id)
  const action = appeal
    ? '复核处理'
    : !old
      ? '新增目标'
      : old.score === null && score != null
        ? '首次评分'
        : old.score !== score
          ? '调整评分'
          : '更新考核'
  record(db, user, next, action, answer, old, next)
  if (!quiet)
    notice(
      db,
      employeeId,
      'reviews',
      id,
      period + (appeal ? ' 复核已有结论' : score == null ? ' 考核目标已安排' : ' 考核评分已更新'),
      score == null ? '查看目标并完成自评' : '请确认评分，有疑问可申请复核',
    )
}
export function reviewResponse(db, user, r, action) {
  const next = db.byId('reviews', r.id)
  record(db, user, r, action, next.reply || '', r, next)
  if (action === '申请复核') {
    alertReviewers(db, r, '收到复核申请')
  }
}
function alertReviewers(db, r, label) {
  const e = db.byId('employees', r.employeeId)
  const recipients = db.all(
    `SELECT a.employeeId FROM accounts a JOIN employees e ON a.employeeId=e.id
 WHERE a.disabled=0 AND e.status<>'离职' AND e.hireDate<=? AND a.employeeId<>? AND (a.role='admin' OR (a.role='manager' AND e.department=?))`,
    now().slice(0, 10),
    r.employeeId,
    e.department,
  )
  for (const u of recipients)
    notice(db, u.employeeId, 'reviews', r.id, r.period + ' ' + label, '请到绩效考核查看详情')
}
export function cycle(db, r) {
  const rows = db.all(
    'SELECT * FROM reviews WHERE employeeId=? AND period=? ORDER BY rowid',
    r.employeeId,
    r.period,
  )
  const lock = lockInfo(db, r.employeeId, r.period)
  const token = createHash('sha256')
    .update(JSON.stringify([lock.revision, rows.map((x) => [x.id, x.version])]))
    .digest('hex')
  const weight = rows.reduce((a, x) => a + Math.round(x.weight * 100), 0) / 100
  const missing = rows.filter((x) => x.score == null).length
  const open = rows.filter((x) => ['申请复核', '待重新确认'].includes(x.response)).length
  const strict = !!db.one(
    'SELECT 1 FROM performance_assignments WHERE employeeId=? AND period=? AND strict=1',
    r.employeeId,
    r.period,
  )
  const unsigned = rows.filter((x) => x.response !== '已确认').length
  const blocker =
    weight !== 100
      ? '目标权重合计须为 100%'
      : missing
        ? '还有 ' + missing + ' 项未评分'
        : open
          ? '还有 ' + open + ' 项复核或重新确认未完成'
          : strict && unsigned
            ? '还有 ' + unsigned + ' 项未确认'
            : ''
  const total =
    missing || weight !== 100 ? null : rows.reduce((a, x) => a + (x.weight * x.score) / 100, 0).toFixed(1)
  return {
    token,
    locked: !!lock.locked,
    revision: lock.revision,
    weight,
    total,
    blocker,
    strict,
    count: rows.length,
    rows,
  }
}
function freeze(db, user, b) {
  allow(user.role === 'admin')
  const { row: r } = target(db, user, b.id)
  allow(user.employeeId !== r.employeeId)
  const c = cycle(db, r)
  ensure(
    b.token === c.token && typeof b.locked === 'boolean' && b.locked !== c.locked,
    '周期内容或状态已更新，请重新打开详情',
    409,
  )
  if (b.locked) ensure(!c.blocker, c.blocker, 409)
  const note = required(b.reason, '处理原因', 500)
  db.run(
    `INSERT INTO review_locks(employeeId,period,locked,revision) VALUES(?,?,?,?)
 ON CONFLICT(employeeId,period) DO UPDATE SET locked=excluded.locked,revision=excluded.revision`,
    r.employeeId,
    r.period,
    +b.locked,
    c.revision + 1,
  )
  if (!b.locked)
    db.run('UPDATE reviews SET version=version+1 WHERE employeeId=? AND period=?', r.employeeId, r.period)
  const action = b.locked ? '冻结结果' : '解冻结果'
  record(db, user, r, action, note, null, { total: c.total, revision: c.revision + 1, rows: c.rows }, true)
  db.log(user.username, action, r.employeeId + ' · ' + r.period)
  notice(db, r.employeeId, 'reviews', r.id, r.period + ' ' + action, '请查看本期考核记录')
}
function task(db, user, b) {
  const { row: r, e } = target(db, user, b.id)
  const manager = user.role !== 'staff' && user.employeeId !== r.employeeId
  const today = now().slice(0, 10)
  const prior = b.taskId ? db.byId('review_tasks', required(b.taskId, '跟进编号', 80)) : null
  const action = b.action
  let next
  if (action === '安排跟进') {
    allow(manager)
    ensure(!b.taskId && r.score != null && e.status !== '离职', '需要为在职员工已评分的目标安排跟进')
    ensure(r.version === b.version, '考核已更新，请刷新后操作', 409)
    ensure(
      typeof b.due === 'string' &&
        /^20\d\d-\d\d-\d\d$/.test(b.due) &&
        Number.isFinite(Date.parse(b.due)) &&
        day(b.due, 0) === b.due &&
        b.due >= today,
      '跟进日期须为今天或之后的有效日期',
    )
    ensure(
      !db.one("SELECT 1 FROM review_tasks WHERE reviewId=? AND status<>'已完成'", r.id),
      '请先完成此目标的待办跟进',
      409,
    )
    next = {
      id: randomUUID(),
      employeeId: e.id,
      reviewId: r.id,
      period: r.period,
      plan: required(b.plan, '行动计划', 1000),
      due: b.due,
      status: '待反馈',
      evidence: '',
      comment: '',
      createdAt: now(),
      version: 1,
    }
  } else {
    ensure(
      prior && prior.reviewId === r.id && prior.version === b.version,
      '跟进事项已改变，请刷新后操作',
      409,
    )
    next = { ...prior, version: prior.version + 1 }
    if (action === '提交反馈') {
      allow(user.employeeId === r.employeeId)
      ensure(prior.status === '待反馈', '当前无需反馈', 409)
      next.status = '待验收'
      next.evidence = required(b.evidence, '完成情况')
    } else {
      allow(manager)
      ensure(prior.status === '待验收' && ['验收通过', '退回补充'].includes(action), '当前不可验收', 409)
      next.status = action === '验收通过' ? '已完成' : '待反馈'
      next.comment = required(b.comment, '验收意见')
    }
  }
  db.put('review_tasks', next)
  record(db, user, r, action, '', prior, next)
  db.log(user.username, action, r.id)
  if (manager) notice(db, e.id, 'reviews', r.id, r.period + ' ' + action, '请查看成长跟进')
  else alertReviewers(db, r, '成长反馈待验收')
}
function detail(db, user, id) {
  const { row } = target(db, user, id)
  const events = db
    .all(
      `SELECT actor,action,note,createdAt,before,after FROM review_events WHERE employeeId=? AND period=? AND (reviewId=? OR reviewId IS NULL) ORDER BY rowid DESC`,
      row.employeeId,
      row.period,
      row.id,
    )
    .map((x) => ({ ...x, before: JSON.parse(x.before), after: JSON.parse(x.after) }))
  const tasks = db.all('SELECT * FROM review_tasks WHERE reviewId=? ORDER BY rowid DESC', row.id)
  return { row, cycle: cycle(db, row), events, tasks }
}
function overview(db, user, query) {
  const periods = [...new Set([query.a, query.b].filter(Boolean).map((x) => required(x, '周期', 80)))]
  const [where, args] = scope(user)
  const read = (fields, table, extra) =>
    db.all(
      'SELECT ' +
        fields +
        ' FROM ' +
        table +
        ' WHERE ' +
        where +
        ' AND period IN (SELECT value FROM json_each(?)) AND ' +
        extra,
      ...args,
      JSON.stringify(periods),
    )
  const owned =
    user.role === 'staff'
      ? []
      : db.all(
          `SELECT id,period FROM reviews WHERE ${where} AND id IN
    (SELECT reviewId FROM review_drafts WHERE authorId=? AND expires>?)`,
          ...args,
          user.employeeId,
          now(),
        )
  const pending = new Map()
  for (const { period } of owned) pending.set(period, (pending.get(period) || 0) + 1)
  return {
    attention: db.all(
      `SELECT period, SUM(appeals) appeals,SUM(tasks) tasks FROM (
      SELECT period,COUNT(*) appeals,0 tasks FROM reviews WHERE ${where} AND response='申请复核' GROUP BY period
      UNION ALL SELECT period,0 appeals,COUNT(*) tasks FROM review_tasks WHERE ${where} AND status<>'已完成' GROUP BY period
    ) GROUP BY period ORDER BY period DESC`,
      ...args,
      ...args,
    ),
    drafts: owned.filter((x) => periods.includes(x.period)).map((x) => x.id),
    draftPeriods: Array.from(pending, ([period, count]) => ({ period, count })),
    locks: read('employeeId,period', 'review_locks', 'locked=1'),
    tasks: read('reviewId,due,status', 'review_tasks', "status<>'已完成'"),
  }
}
export function mountPerformance(app, db, auth) {
  mountPerformanceCycles(app, db, auth)
  app.get('/api/performance/detail', auth, (req, res) => res.json(detail(db, req.user, req.query.id)))
  app.get('/api/performance/overview', auth, (req, res) => res.json(overview(db, req.user, req.query)))
  for (const [key, handler] of Object.entries({ freeze, task })) {
    app.post('/api/performance/' + key, auth, (req, res) => {
      db.transaction(() => handler(db, req.user, req.body))
      res.json({ ok: true })
    })
  }
}
