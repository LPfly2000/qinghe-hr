import { packet, verifyNomination } from './performancePromotion.js'
// Private pre-publication material never enters reviews, review_events, notifications or generic state.
import { randomUUID, createHash } from 'node:crypto'
import { ensure, now, day } from './db.js'
import { notice } from './flows.js'
import { visibleEmployee } from './access.js'
import { canReview } from '../shared/workflow.js'
import { cycle, saveReview } from './performance.js'

export function performanceCycleSchema(db, exec) {
  exec(`
 CREATE TABLE IF NOT EXISTS performance_templates(
 id TEXT PRIMARY KEY,ownerId TEXT NOT NULL REFERENCES employees(id),name TEXT COLLATE NOCASE NOT NULL,
 company INTEGER NOT NULL,goals TEXT NOT NULL,createdAt TEXT NOT NULL,UNIQUE(ownerId,name));
 CREATE TABLE IF NOT EXISTS performance_assignments(
 employeeId TEXT NOT NULL REFERENCES employees(id),period TEXT NOT NULL,
 authorId TEXT NOT NULL REFERENCES employees(id),createdAt TEXT NOT NULL,
 strict INTEGER NOT NULL CHECK(strict IN (0,1)),batchId TEXT NOT NULL,
 PRIMARY KEY(employeeId,period));
 CREATE TABLE IF NOT EXISTS review_drafts(
 reviewId TEXT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
 authorId TEXT NOT NULL REFERENCES employees(id),baseVersion INTEGER NOT NULL,
 score REAL,feedback TEXT NOT NULL,nonce TEXT NOT NULL,updated TEXT NOT NULL,expires TEXT NOT NULL,
 PRIMARY KEY(reviewId,authorId));
 CREATE INDEX IF NOT EXISTS draft_writer ON review_drafts(authorId,expires);
 CREATE TRIGGER IF NOT EXISTS discard_changed_score AFTER UPDATE ON reviews
 BEGIN DELETE FROM review_drafts WHERE reviewId=NEW.id; END;
 CREATE TRIGGER IF NOT EXISTS discard_changed_manager AFTER UPDATE OF role,disabled,employeeId ON accounts
 WHEN NEW.role<>OLD.role OR NEW.disabled<>OLD.disabled OR NEW.employeeId<>OLD.employeeId
 BEGIN DELETE FROM review_drafts WHERE authorId=OLD.employeeId; END;
 CREATE TRIGGER IF NOT EXISTS discard_changed_team AFTER UPDATE OF department,status ON employees
 WHEN NEW.department<>OLD.department OR NEW.status='离职' AND OLD.status<>'离职'
 BEGIN DELETE FROM review_drafts WHERE authorId=OLD.id OR reviewId IN(SELECT id FROM reviews WHERE employeeId=OLD.id); END;
 CREATE TABLE IF NOT EXISTS promotion_records(
 id TEXT PRIMARY KEY,requestId TEXT NOT NULL REFERENCES requests(id),
 employeeId TEXT NOT NULL REFERENCES employees(id),actorId TEXT NOT NULL REFERENCES employees(id),
 actor TEXT NOT NULL,stage TEXT NOT NULL,approved INTEGER NOT NULL,
 comment TEXT NOT NULL,evidence TEXT NOT NULL,createdAt TEXT NOT NULL,UNIQUE(requestId,stage));
 CREATE TRIGGER IF NOT EXISTS protect_promotion_update BEFORE UPDATE ON promotion_records
 BEGIN SELECT RAISE(ABORT,'晋升评审材料不可更改'); END;
 CREATE TRIGGER IF NOT EXISTS protect_promotion_delete BEFORE DELETE ON promotion_records
 BEGIN SELECT RAISE(ABORT,'晋升评审材料不可删除'); END;
 CREATE TRIGGER IF NOT EXISTS protect_promotion_replace BEFORE INSERT ON promotion_records
 WHEN EXISTS(SELECT 1 FROM promotion_records WHERE id=NEW.id OR (requestId=NEW.requestId AND stage=NEW.stage))
 BEGIN SELECT RAISE(ABORT,'晋升评审材料不可替换'); END;
 `)
}
const allow = (ok) => ensure(ok, '无权查看或处理该记录', 403)
const check = (ok, message) => ensure(ok, message, 409)
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
function text(v, name, max = 80, optional = false) {
  ensure(
    typeof v === 'string' && (optional || v.trim()) && v.length <= max && !v.includes('\0'),
    '请填写' + name + '（最多 ' + max + ' 字）',
  )
  return v.trim()
}
function keys(b, allowed) {
  ensure(
    b && typeof b === 'object' && !Array.isArray(b) && Object.keys(b).every((k) => allowed.includes(k)),
    '包含无效字段，请重新提交',
  )
}
function number(v, min, label) {
  ensure(
    typeof v === 'number' || (typeof v === 'string' && /^\d+(\.\d{1,2})?$/.test(v.trim())),
    '请填写' + label,
  )
  const n = Number(v)
  ensure(
    n >= min && n <= 100 && Math.round(n * 100) / 100 === n,
    label + '需为 ' + min + ' 至 100，最多两位小数',
  )
  return n
}
export function proof(db, employeeId, period) {
  const c = cycle(db, { employeeId, period })
  check(c.locked && c.count && c.total != null, '该周期已解冻或内容已变化，请重新核对')
  const rows = c.rows.map(({ id, goal, weight, selfScore, selfNote, score, feedback, response }) => ({
    id,
    goal,
    weight,
    selfScore,
    selfNote,
    score,
    feedback,
    response,
  }))
  const tasks = db.all(
    "SELECT plan,due,evidence,comment FROM review_tasks WHERE employeeId=? AND period=? AND status='已完成' ORDER BY rowid",
    employeeId,
    period,
  )
  const published = db.one(
    "SELECT createdAt FROM review_events WHERE employeeId=? AND period=? AND action='冻结结果' ORDER BY rowid DESC LIMIT 1",
    employeeId,
    period,
  )
  const token = digest([c.token, tasks])
  return { period, token, total: c.total, rows, tasks, revision: c.revision, frozenAt: published?.createdAt }
}
function materials(db, user, q) {
  const e = visibleEmployee(db, user, q.employeeId)
  let histories = [],
    nomination = null
  if (q.requestId != null) {
    const r = db.byId('requests', text(q.requestId, '申请编号'))
    allow(r && r.type === '晋升' && r.employeeId === e.id)
    nomination = packet(db, user, e, r)
    if (nomination.restricted) return { periods: [], histories: [], recent: [], nomination }
    histories = db
      .all(
        'SELECT p.id,p.actor,p.stage,p.approved,p.comment,p.evidence,p.createdAt,t.changed FROM promotion_records p LEFT JOIN promotion_rechecks t ON p.id=t.id WHERE p.requestId=? AND p.employeeId=? ORDER BY p.rowid',
        r.id,
        e.id,
      )
      .map((h) => ({ ...h, evidence: JSON.parse(h.evidence), changed: JSON.parse(h.changed || '[]') }))
  }
  const keys = db.all(
    'SELECT period FROM review_locks WHERE employeeId=? AND locked=1 ORDER BY rowid DESC',
    e.id,
  )
  const periods = keys
    .map((x) => proof(db, e.id, x.period))
    .sort((a, b) => (b.frozenAt || '').localeCompare(a.frozenAt || ''))
  const recent = db
    .all(
      'SELECT period,MAX(rowid) latest FROM reviews WHERE employeeId=? GROUP BY period ORDER BY latest DESC LIMIT 3',
      e.id,
    )
    .map(({ period }) => ({ period, total: cycle(db, { employeeId: e.id, period }).total }))
  return { periods, histories, recent, nomination }
}
// Called by the existing approval transaction after checking the request, stage and reviewer.
export function recordPromotion(db, user, r, { approve, comment, evidence = [], nominationAck }) {
  allow(r.type === '晋升' && canReview(user, r))
  const baseline = verifyNomination(db, user, r, approve, nominationAck, evidence)
  ensure(Array.isArray(evidence) && evidence.length <= 5, '评审材料最多选择 5 个周期')
  if (!evidence.length && !baseline?.evidence?.length) return
  const e = visibleEmployee(db, user, r.employeeId)
  const note = text(comment, '评审意见与依据', 2000)
  const items = evidence.map((x) => {
    keys(x, ['period', 'token'])
    const current = proof(db, e.id, text(x.period, '考核周期'))
    check(x.token === current.token, '评审依据已变化，请重新打开并核实')
    return current
  })
  ensure(new Set(items.map((x) => x.period)).size === items.length, '评审材料不能重复')
  const id = randomUUID()
  db.put('promotion_records', {
    id,
    requestId: r.id,
    employeeId: e.id,
    actorId: user.employeeId,
    actor: user.name,
    stage: r.stage || 'hr',
    approved: +approve,
    comment: note,
    evidence: JSON.stringify(items),
    createdAt: now(),
  })
  if (approve && baseline?.changed?.length)
    db.put('promotion_rechecks', { id, changed: JSON.stringify(baseline.changed) })
  db.log(user.username, '留存晋升评审依据', r.id + ' · ' + items.length + ' 个周期')
}
export function mountPerformanceCycles(app, db, auth) {
  db.run('DELETE FROM review_drafts WHERE expires<=?', now())
  app.get('/api/performance/templates', auth, (req, res) => res.json(templates(db, req.user)))
  app.get('/api/performance/sheet', auth, (req, res) => res.json(sheet(db, req.user, req.query.id)))
  for (const key of ['launch', 'draft', 'publish']) {
    app.post('/api/performance/' + key, auth, (req, res) => {
      res.json(
        db.transaction(() =>
          key === 'launch'
            ? launch(db, req.user, req.body)
            : writeSheet(db, req.user, req.body, key === 'publish'),
        ),
      )
    })
  }
  app.get('/api/performance/promotion', auth, (req, res) => res.json(materials(db, req.user, req.query)))
}

function manager(user) {
  allow(user.role === 'manager' || user.role === 'admin')
}
function reviewee(db, user, id) {
  manager(user)
  const e = visibleEmployee(db, user, id)
  allow(e.id !== user.employeeId)
  check(e.status !== '离职' && e.hireDate <= now().slice(0, 10), e.code + ' 尚未入职或已经离职')
  return e
}
function templates(db, user) {
  manager(user)
  const items = db
    .all(
      `SELECT id,name,company,goals FROM performance_templates
 WHERE company=1 OR ownerId=? ORDER BY rowid DESC`,
      user.employeeId,
    )
    .map((x) => ({ ...x, goals: JSON.parse(x.goals) }))
  const [where, args] = user.role === 'admin' ? ['1', []] : ['e.department=?', [user.department]]
  const active = db.all(
    `SELECT a.employeeId FROM accounts a JOIN employees e ON e.id=a.employeeId
 WHERE a.disabled=0 AND e.hireDate<=? AND e.status<>'离职' AND ${where}`,
    now().slice(0, 10),
    ...args,
  )
  return { items, active: active.map((x) => x.employeeId) }
}
function launch(db, user, b) {
  manager(user)
  keys(b, ['period', 'goals', 'employees', 'templateName', 'strict'])
  const period = text(b.period, '考核周期')
  ensure(typeof b.strict === 'boolean', '请选择自评与确认规则')
  ensure(Array.isArray(b.goals) && b.goals.length >= 2 && b.goals.length <= 12, '每组设置 2 至 12 项目标')
  const goals = b.goals.map((item) => {
    keys(item, ['goal', 'weight'])
    return { goal: text(item.goal, '考核目标', 1000), weight: number(item.weight, 1, '目标权重') }
  })
  ensure(new Set(goals.map((x) => x.goal)).size === goals.length, '同一组目标名称不能重复')
  ensure(goals.reduce((n, x) => n + Math.round(x.weight * 100), 0) === 10000, '目标权重合计须为 100%')
  ensure(
    Array.isArray(b.employees) && b.employees.length > 0 && b.employees.length <= 500,
    '请选择 1 至 500 位员工',
  )
  const seen = new Set()
  const people = b.employees.map((x) => {
    keys(x, ['id', 'version'])
    const e = reviewee(db, user, x.id)
    ensure(!seen.has(e.id), '人员不能重复')
    seen.add(e.id)
    check(x.version === e.version, e.code + ' 档案已有变化，请重新核对')
    check(
      !db.one('SELECT 1 FROM reviews WHERE employeeId=? AND period=?', e.id, period),
      e.code + ' 已有本期目标，本批未发起。请移出该员工或更改周期',
    )
    if (b.strict)
      check(
        db.one('SELECT 1 FROM accounts WHERE employeeId=? AND disabled=0', e.id),
        e.code + ' 没有可用账号，请先开通或关闭自评要求',
      )
    return e
  })
  const batchId = randomUUID(),
    stamp = now()
  if (b.templateName) {
    const name = text(b.templateName, '模板名称', 60)
    check(
      !db.one(
        'SELECT 1 FROM performance_templates WHERE name=? AND (company=1 OR ownerId=?)',
        name,
        user.employeeId,
      ),
      '模板已存在，请改名或取消另存',
    )
    db.put('performance_templates', {
      id: randomUUID(),
      ownerId: user.employeeId,
      name,
      company: +(user.role === 'admin'),
      goals: JSON.stringify(goals),
      createdAt: stamp,
    })
  }
  for (const e of people) {
    db.run(
      'INSERT INTO performance_assignments(employeeId,period,authorId,createdAt,strict,batchId) VALUES(?,?,?,?,?,?)',
      e.id,
      period,
      user.employeeId,
      stamp,
      +b.strict,
      batchId,
    )
    let first
    for (const goal of goals) {
      const id = randomUUID()
      first ||= id
      saveReview(
        db,
        user,
        { id, row: {}, employeeId: e.id, period, ...goal, score: null, feedback: '' },
        { quiet: true },
      )
    }
    notice(
      db,
      e.id,
      'reviews',
      first,
      period + ' 考核已发起',
      '本期共 ' + goals.length + ' 项目标，请查看并逐项自评。',
    )
  }
  db.log(
    user.username,
    '发起绩效周期',
    period + ' · ' + people.length + ' 人 · ' + goals.length + ' 项目标 · ' + batchId,
  )
  return { period, count: people.length, goals: goals.length }
}
function sheet(db, user, id) {
  manager(user)
  const row = db.byId('reviews', text(id, '目标编号'))
  ensure(row, '目标不存在', 404)
  const e = reviewee(db, user, row.employeeId)
  const c = cycle(db, row)
  check(!c.locked, '该周期已冻结')
  const drafts = db.all(
    `SELECT d.reviewId,d.score,d.feedback,d.updated,d.expires,d.nonce FROM review_drafts d
 JOIN reviews r ON r.id=d.reviewId WHERE d.authorId=? AND r.employeeId=? AND r.period=? AND r.version=d.baseVersion
 AND d.expires>? AND r.score IS NULL ORDER BY d.reviewId`,
    user.employeeId,
    e.id,
    row.period,
    now(),
  )
  const token = digest([user.employeeId, c.token, e.version, drafts.map((d) => d.nonce)])
  const owns = new Map(drafts.map((x) => [x.reviewId, x]))
  const rows = c.rows.map((x) => {
    const own = owns.get(x.id)
    return {
      ...x,
      draft: own
        ? { score: own.score, feedback: own.feedback, updated: own.updated, expires: own.expires }
        : null,
    }
  })
  return { token, rows, weight: c.weight, strict: c.strict, period: row.period, name: e.name, code: e.code }
}
function writeSheet(db, user, b, publish) {
  keys(b, ['id', 'token', 'items'])
  const info = sheet(db, user, b.id)
  check(info.token === b.token, '考核、员工或暂存已变化，请关闭后重新打开')
  const open = info.rows.filter((x) => x.score == null)
  check(open.length > 0, '该周期已完成发布')
  ensure(Array.isArray(b.items) && b.items.length === open.length, '请提交所有待评项目')
  const seen = new Set(),
    items = new Map(open.map((x) => [x.id, x]))
  const changes = b.items.map((x) => {
    keys(x, ['id', 'score', 'feedback'])
    const r = items.get(x.id)
    ensure(r && !seen.has(x.id), '请检查目标归属和重复项')
    seen.add(x.id)
    const score = x.score == null || x.score === '' ? null : number(x.score, 0, '得分')
    const feedback = text(x.feedback ?? '', '评价', 2000, true)
    if (publish) ensure(score !== null, '请先填写所有待评目标的得分')
    return { r, score, feedback }
  })
  const first = open[0]
  if (publish) {
    check(info.weight === 100, '发布本期前，请将目标权重补齐至 100%')
    for (const { r, score, feedback } of changes) {
      const { employeeId, period, id, goal, weight } = r
      const { draft, ...old } = r
      saveReview(
        db,
        user,
        { old, row: { version: r.version }, id, employeeId, period, goal, weight, score, feedback },
        { quiet: true },
      )
    }
    notice(
      db,
      first.employeeId,
      'reviews',
      first.id,
      first.period + ' 绩效已发布',
      '已发布 ' + open.length + ' 项评分，请逐项查看并确认。',
    )
    db.log(
      user.username,
      '发布周期评分',
      first.employeeId + ' · ' + first.period + ' · ' + open.length + ' 项',
    )
    return { published: open.length }
  }
  const stamp = now(),
    expires = day(stamp.slice(0, 10), 30) + stamp.slice(10)
  db.run('DELETE FROM review_drafts WHERE expires<=?', stamp)
  let count = 0
  for (const { r, score, feedback } of changes) {
    db.run('DELETE FROM review_drafts WHERE authorId=? AND reviewId=?', user.employeeId, r.id)
    if (score == null && !feedback) continue
    db.run(
      'INSERT INTO review_drafts(reviewId,authorId,baseVersion,score,feedback,updated,expires,nonce) VALUES(?,?,?,?,?,?,?,?)',
      r.id,
      user.employeeId,
      r.version,
      score,
      feedback,
      stamp,
      expires,
      randomUUID(),
    )
    count++
  }
  return { count, expires }
}
