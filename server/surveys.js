import { createHash, randomUUID } from 'node:crypto'
import { ensure, day, now } from './db.js'
import { notice } from './flows.js'
import { prompts, thresholds, scales } from '../shared/surveys.js'

export function surveySchema(db, exec) {
  exec(`
 CREATE TABLE IF NOT EXISTS surveys(
  id TEXT PRIMARY KEY,title TEXT NOT NULL,unit TEXT REFERENCES departments(id),scope TEXT NOT NULL,
  items TEXT NOT NULL CHECK(json_valid(items)),threshold INTEGER NOT NULL CHECK(threshold>=5),
  createdAt TEXT NOT NULL,deadline TEXT NOT NULL,total INTEGER NOT NULL CHECK(total>=threshold),
  received INTEGER NOT NULL DEFAULT 0 CHECK(received BETWEEN 0 AND total),
  tally TEXT NOT NULL CHECK(json_valid(tally)),closed TEXT,archived TEXT,version INTEGER NOT NULL DEFAULT 1,
  action TEXT, due TEXT,done TEXT
 );
 CREATE TABLE IF NOT EXISTS survey_updates(
  surveyId TEXT NOT NULL REFERENCES surveys(id),version INTEGER NOT NULL,kind TEXT NOT NULL,note TEXT NOT NULL,stamp TEXT NOT NULL,
  PRIMARY KEY(surveyId,version)
 ) WITHOUT ROWID;
 CREATE TRIGGER IF NOT EXISTS survey_updates_u BEFORE UPDATE ON survey_updates BEGIN SELECT RAISE(ABORT,'改进记录不可改写'); END;
 CREATE TRIGGER IF NOT EXISTS survey_updates_d BEFORE DELETE ON survey_updates BEGIN SELECT RAISE(ABORT,'改进记录不可删除'); END;
 CREATE TRIGGER IF NOT EXISTS survey_updates_i BEFORE INSERT ON survey_updates
 WHEN EXISTS(SELECT 1 FROM survey_updates WHERE surveyId=NEW.surveyId AND version=NEW.version)
 OR NOT EXISTS(SELECT 1 FROM surveys WHERE id=NEW.surveyId AND version=NEW.version AND archived IS NULL)
 BEGIN SELECT RAISE(ABORT,'改进记录不可替换'); END;
 CREATE TABLE IF NOT EXISTS survey_invites(
  surveyId TEXT NOT NULL REFERENCES surveys(id),employeeId TEXT NOT NULL REFERENCES employees(id),
  answered INTEGER NOT NULL DEFAULT 0 CHECK(answered IN (0,1)), PRIMARY KEY(surveyId,employeeId)
 ) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS survey_by_employee ON survey_invites(employeeId,surveyId);
 CREATE INDEX IF NOT EXISTS survey_recent ON surveys(unit,deadline);
 CREATE TRIGGER IF NOT EXISTS survey_immutable BEFORE UPDATE OF id,title,unit,scope,items,threshold,createdAt,deadline,total ON surveys
 BEGIN SELECT RAISE(ABORT,'已发布调研不可改写'); END;
 CREATE TRIGGER IF NOT EXISTS survey_final BEFORE UPDATE ON surveys WHEN OLD.archived IS NOT NULL
 OR (OLD.closed IS NOT NULL AND OLD.closed IS NOT NEW.closed)
 OR (OLD.action IS NOT NULL AND (NEW.action IS NOT OLD.action OR NEW.due IS NOT OLD.due))
 OR (OLD.done IS NOT NULL AND OLD.done IS NOT NEW.done)
 BEGIN SELECT RAISE(ABORT,'已留存的调研记录不可改写'); END;
 CREATE TRIGGER IF NOT EXISTS survey_count BEFORE UPDATE OF received,tally ON surveys
 WHEN OLD.closed IS NOT NULL OR OLD.deadline < date('now','+8 hours') OR NEW.received<>OLD.received+1
 BEGIN SELECT RAISE(ABORT,'调研答卷已锁定'); END;
 CREATE TRIGGER IF NOT EXISTS survey_once BEFORE UPDATE ON survey_invites WHEN
  OLD.answered<>0 OR NEW.answered<>1 OR OLD.surveyId<>NEW.surveyId OR OLD.employeeId<>NEW.employeeId
 BEGIN SELECT RAISE(ABORT,'不可重复作答'); END;
 CREATE TRIGGER IF NOT EXISTS survey_limit BEFORE INSERT ON survey_invites
 WHEN NEW.answered<>0 OR (SELECT count(*) FROM survey_invites WHERE surveyId=NEW.surveyId)>=(SELECT total FROM surveys WHERE id=NEW.surveyId)
 BEGIN SELECT RAISE(ABORT,'发布对象已锁定'); END;
 CREATE TRIGGER IF NOT EXISTS survey_keep BEFORE DELETE ON surveys BEGIN SELECT RAISE(ABORT,'调研不可删除'); END;
 CREATE TRIGGER IF NOT EXISTS survey_keep_invite BEFORE DELETE ON survey_invites BEGIN SELECT RAISE(ABORT,'调研邀请不可删除'); END;
 CREATE TRIGGER IF NOT EXISTS survey_replace BEFORE INSERT ON surveys WHEN EXISTS(SELECT 1 FROM surveys WHERE id=NEW.id)
 BEGIN SELECT RAISE(ABORT,'调研不可替换'); END;
 `)
}

const today = () => now().slice(0, 10)
const allow = (ok) => ensure(ok, '无权查看或处理这份调研', 403)
const check = (ok, msg) => ensure(ok, msg, 409)
function exact(b, keys) {
  ensure(
    Object.keys(b).every((k) => keys.includes(k)),
    '请检查调研参数',
  )
}
function text(v, limit, label) {
  ensure(
    typeof v === 'string' && v.trim() && v.length <= limit && !v.includes('\0'),
    '请填写' + label + '（最多 ' + limit + ' 字）',
  )
  return v.trim()
}
function validDate(value, max) {
  const start = today()
  ensure(
    typeof value === 'string' &&
      /^20\d\d-\d\d-\d\d$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      day(value, 0) === value &&
      value >= start &&
      value <= day(start, max),
    '日期须在今天至 ' + day(start, max) + ' 之间',
  )
  return value
}
function audiences(db, user) {
  allow(user.role === 'admin')
  const units = db.all('SELECT id,name FROM departments ORDER BY rowid')
  const all = db.all(
    `SELECT e.id,d.id unit FROM accounts a JOIN employees e ON e.id=a.employeeId JOIN departments d ON d.name=e.department
 WHERE a.disabled=0 AND e.status<>'离职' AND e.hireDate<=? ORDER BY e.id`,
    today(),
  )
  return [{ id: '', name: '全员' }, ...units].map(({ id, name }) => {
    const ids = all.filter((x) => !id || x.unit === id).map((x) => x.id)
    return {
      id,
      name,
      total: ids.length,
      token: createHash('sha256')
        .update(JSON.stringify([id, name, ids]))
        .digest('hex'),
      ids,
    }
  })
}
function publish(db, user, b) {
  allow(user.role === 'admin')
  exact(b, ['title', 'unit', 'items', 'threshold', 'deadline', 'token'])
  const title = text(b.title, 50, '调研标题')
  const { items, threshold } = b
  ensure(
    Array.isArray(items) &&
      items.length >= 1 &&
      items.length <= 8 &&
      new Set(items).size === items.length &&
      items.every((k) => typeof k === 'string' && Object.hasOwn(prompts, k)),
    '请选择 1 至 8 个不同题目',
  )
  ensure(thresholds.includes(threshold), '请选择有效的展示门槛')
  const deadline = validDate(b.deadline, 90)
  const scope = audiences(db, user).find((g) => g.id === b.unit)
  check(scope && scope.token === b.token, '发布范围已变化，请刷新并核对人数')
  check(
    scope.total >= threshold,
    '当前只有 ' + scope.total + ' 个可参与账号，至少需要 ' + threshold + ' 个。请先开通账号或扩大范围',
  )
  const overlap = db.one(
    `SELECT 1 FROM surveys s WHERE s.closed IS NULL AND s.deadline>=?
 AND EXISTS(SELECT 1 FROM json_each(s.items) q JOIN json_each(?) p ON p.value=q.value)
 AND EXISTS(SELECT 1 FROM json_each(?) ids JOIN survey_invites i ON i.surveyId=s.id AND i.employeeId=ids.value) LIMIT 1`,
    today(),
    JSON.stringify(items),
    JSON.stringify(scope.ids),
  )
  check(!overlap, '这批员工已有相同题目正在收集，请等原调研结束或调整题目')
  const id = randomUUID()
  db.run(
    'INSERT INTO surveys(id,title,unit,scope,items,threshold,createdAt,deadline,total,tally) VALUES(?,?,?,?,?,?,?,?,?,?)',
    id,
    title,
    scope.id || null,
    scope.name,
    JSON.stringify(items),
    threshold,
    now(),
    deadline,
    scope.total,
    JSON.stringify(items.map(() => [0, 0])),
  )
  for (const employee of scope.ids) {
    db.run('INSERT INTO survey_invites(surveyId,employeeId) VALUES(?,?)', id, employee)
    notice(
      db,
      employee,
      'survey',
      id,
      '收到员工调研',
      '请在 ' + deadline + ' 当天结束前自愿参与，填写一次即可。',
    )
  }
  db.log(user.username, '发布员工调研', id + ' · ' + scope.total + ' 个账号 · 门槛 ' + threshold)
  return { id }
}
const active = (x, date = today()) => !x.closed && x.deadline >= date
const ownDepartment = (db, user) =>
  user.role === 'manager'
    ? db.one('SELECT id FROM departments WHERE name=?', user.department)?.id || null
    : null
function visible(db, user, id) {
  const admin = user.role === 'admin',
    unit = ownDepartment(db, user)
  const date = today()
  const projection = id
    ? 's.*'
    : 's.id,s.unit,s.scope,s.title,s.createdAt,s.deadline,s.closed,s.archived,s.items,s.threshold,s.due,s.done'
  const rows = db.all(
    `SELECT ${projection},i.answered FROM surveys s LEFT JOIN survey_invites i ON i.surveyId=s.id AND i.employeeId=?
 WHERE (?=1 OR i.employeeId IS NOT NULL OR (s.unit=? AND (s.closed IS NOT NULL OR s.deadline<?)))
 ${id ? 'AND s.id=?' : ''} ORDER BY s.rowid DESC`,
    user.employeeId,
    +admin,
    unit,
    date,
    ...(id ? [id] : []),
  )
  return rows.map((x) => {
    const report = !!(admin || (unit && unit === x.unit))
    const open = active(x, date)
    const items = JSON.parse(x.items)
    const row = {
      id: x.id,
      title: x.title,
      scope: x.scope,
      status: x.archived ? '已归档' : open ? '收集中' : '已结束',
      deadline: x.deadline,
      createdAt: x.createdAt,
      threshold: x.threshold,
      size: items.length,
      mine: x.answered != null,
      answered: x.answered === 1,
      canAnswer: x.answered === 0 && open,
      report,
      followup: x.due ? (x.done ? '已落实' : x.due < date ? '改进逾期' : '改进中') : null,
    }
    if (id) {
      Object.assign(row, {
        items,
        all: !x.unit,
        version: x.version,
        closed: x.closed,
        archived: x.archived,
        action: x.action,
        due: x.due,
        done: x.done,
        updates: x.action
          ? db.all('SELECT kind,note,stamp FROM survey_updates WHERE surveyId=? ORDER BY version', x.id)
          : [],
      })
      if (report) {
        row.total = x.total
        if (!open) {
          const enough = x.received >= x.threshold
          // Suppress exact participation for small groups on either side of the split.
          row.enough = enough
          if (enough && x.total - x.received >= x.threshold) {
            row.received = x.received
            row.rate = Math.round((1000 * x.received) / x.total) / 10
          } else if (enough) {
            row.minimumRate = Math.min(
              80,
              Math.floor((Math.max(x.threshold, x.total - x.threshold + 1) * 5) / x.total) * 20,
            )
          }
          row.means = JSON.parse(x.tally).map(([sum, n]) =>
            enough && n >= x.threshold ? Math.max(1.5, Math.min(4.5, Math.round((10 * sum) / n) / 10)) : null,
          )
        }
      }
    }
    return row
  })
}
function answer(db, user, b) {
  exact(b, ['id', 'values'])
  const id = text(b.id, 80, '调研编号')
  const x = db.one(
    'SELECT s.*,i.answered FROM surveys s JOIN survey_invites i ON i.surveyId=s.id WHERE s.id=? AND i.employeeId=?',
    id,
    user.employeeId,
  )
  allow(x)
  check(active(x), '调研已结束，无法提交')
  check(!x.answered, '已提交，无需重复作答')
  const tally = JSON.parse(x.tally)
  ensure(
    Array.isArray(b.values) &&
      b.values.length === tally.length &&
      b.values.every((v) => Number.isInteger(v) && v >= 0 && v < scales.length),
    '请逐题选择，或勾选不便回答',
  )
  for (const [i, v] of b.values.entries()) {
    if (v) {
      tally[i][0] += v
      tally[i][1]++
    }
  }
  check(
    db.run(
      'UPDATE survey_invites SET answered=1 WHERE surveyId=? AND employeeId=? AND answered=0',
      id,
      user.employeeId,
    ).changes === 1,
    '已提交',
  )
  // Never store a response vector, a submission timestamp or user-specific answer log.
  check(
    db.run(
      "UPDATE surveys SET received=received+1,tally=? WHERE id=? AND closed IS NULL AND deadline>=date('now','+8 hours')",
      JSON.stringify(tally),
      id,
    ).changes === 1,
    '调研已结束，无法提交',
  )
  return { ok: true }
}
function manage(db, user, op, b) {
  allow(user.role === 'admin')
  exact(b, [
    'id',
    'version',
    ...(op === 'action' ? ['action', 'due'] : ['progress', 'done'].includes(op) ? ['note'] : []),
  ])
  const id = text(b.id, 80, '调研编号')
  const x = db.byId('surveys', id)
  check(x && !x.archived && x.version === b.version, '调研状态已变化，请刷新后查看')
  let change, label
  const stamp = now()
  if (op === 'close') {
    check(active(x), '调研已截止')
    change = { closed: stamp }
    label = '提前结束调研'
  } else {
    check(!active(x), '请先结束调研')
    if (op === 'action') {
      check(
        !x.action && JSON.parse(x.tally).some(([, n]) => n >= x.threshold),
        '已有改进安排或结果未达展示门槛',
      )
      change = { action: text(b.action, 180, '改进安排'), due: validDate(b.due, 365) }
      label = '公布改进安排'
    } else if (op === 'progress') {
      check(x.action && !x.done, '仅改进中的安排可补充进展')
      change = {}
      label = '补充调研进展'
    } else if (op === 'done') {
      check(x.action && !x.done, '请先公布改进安排，已完成事项无需重复登记')
      change = { done: stamp }
      label = '确认改进落实'
    } else {
      check(!x.action || x.done, '请先完成改进安排')
      change = { archived: stamp }
      label = '归档调研'
    }
  }
  const fields = Object.keys(change)
    .map((k) => k + '=?')
    .join(',')
  db.run(
    'UPDATE surveys SET version=version+1' + (fields ? ',' + fields : '') + ' WHERE id=?',
    ...Object.values(change),
    id,
  )
  if (['action', 'progress', 'done'].includes(op)) {
    const kind = { action: '公布安排', progress: '进展', done: '落实结果' }[op]
    const note = op === 'action' ? change.action : text(b.note, 180, kind)
    db.run(
      'INSERT INTO survey_updates(surveyId,version,kind,note,stamp) VALUES(?,?,?,?,?)',
      id,
      x.version + 1,
      kind,
      note,
      stamp,
    )
  }
  if (op === 'action' || op === 'done') {
    for (const { employeeId } of db.all(
      `SELECT i.employeeId FROM survey_invites i JOIN employees e ON e.id=i.employeeId JOIN accounts a ON a.employeeId=e.id
   WHERE i.surveyId=? AND a.disabled=0 AND e.status<>'离职' AND e.hireDate<=?`,
      id,
      today(),
    ))
      notice(
        db,
        employeeId,
        'survey',
        id,
        op === 'action' ? '调研改进安排已公布' : '调研改进已落实',
        '可查看本期调研的改进进展。',
      )
  }
  db.log(user.username, label, id)
  return { ok: true }
}
function reader(req) {
  const { mine } = req.query
  ensure(mine === undefined || mine === '1', '调研查看范围无效')
  // On mobile only include the recipient's own invitations, without management statistics.
  return mine ? { ...req.user, role: 'staff' } : req.user
}
export function mountSurveys(app, db, auth) {
  app.get('/api/surveys', auth, (req, res) => {
    exact(req.query, ['mine'])
    res.json({ rows: visible(db, reader(req)) })
  })
  app.get('/api/surveys/options', auth, (req, res) => {
    exact(req.query, [])
    res.json({ groups: audiences(db, req.user).map(({ ids, ...g }) => g) })
  })
  app.get('/api/surveys/detail', auth, (req, res) => {
    exact(req.query, ['id', 'mine'])
    const [row] = visible(db, reader(req), text(req.query.id, 80, '调研编号'))
    allow(row)
    res.json(row)
  })
  for (const op of ['publish', 'answer', 'close', 'action', 'progress', 'done', 'archive']) {
    app.post('/api/surveys/' + op, auth, (req, res) =>
      res.json(
        db.transaction(() =>
          op === 'publish'
            ? publish(db, req.user, req.body)
            : op === 'answer'
              ? answer(db, req.user, req.body)
              : manage(db, req.user, op, req.body),
        ),
      ),
    )
  }
}
