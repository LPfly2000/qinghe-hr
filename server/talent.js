import { randomUUID, createHash } from 'node:crypto'
import { ensure, now, day } from './db.js'
import { scope, visibleEmployee } from './access.js'
import { notice } from './flows.js'
export function talentSchema(db, exec) {
  exec(`
 CREATE TABLE IF NOT EXISTS talent_courses(
  id TEXT PRIMARY KEY,title TEXT NOT NULL,content TEXT NOT NULL,criteria TEXT NOT NULL,duration REAL NOT NULL,
  archived INTEGER NOT NULL DEFAULT 0,version INTEGER NOT NULL DEFAULT 1,updatedAt TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS talent_tasks(
  id TEXT PRIMARY KEY,employeeId TEXT NOT NULL REFERENCES employees(id),courseId TEXT REFERENCES talent_courses(id),
  title TEXT NOT NULL,content TEXT NOT NULL,criteria TEXT NOT NULL,duration REAL NOT NULL,
  due TEXT NOT NULL,status TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,updatedAt TEXT NOT NULL);
 CREATE UNIQUE INDEX IF NOT EXISTS talent_active ON talent_tasks(employeeId,courseId) WHERE status NOT IN ('已结业','已取消');
 CREATE INDEX IF NOT EXISTS talent_owner ON talent_tasks(employeeId,status,due);
 CREATE TABLE IF NOT EXISTS talent_events(
  id TEXT PRIMARY KEY,taskId TEXT NOT NULL REFERENCES talent_tasks(id),actorId TEXT NOT NULL,actor TEXT NOT NULL,
  action TEXT NOT NULL,note TEXT NOT NULL,createdAt TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS talent_history ON talent_events(taskId);
 CREATE TABLE IF NOT EXISTS talent_requirements(
  id TEXT PRIMARY KEY,position TEXT NOT NULL,kind TEXT NOT NULL,title TEXT NOT NULL,
  courseId TEXT REFERENCES talent_courses(id),version INTEGER NOT NULL DEFAULT 1,
  UNIQUE(position,kind,title));
 CREATE TRIGGER IF NOT EXISTS talent_history_immutable BEFORE UPDATE ON talent_events BEGIN SELECT RAISE(ABORT,'培训历史不可修改'); END;
 CREATE TRIGGER IF NOT EXISTS talent_history_no_delete BEFORE DELETE ON talent_events BEGIN SELECT RAISE(ABORT,'培训历史不可删除'); END;
 CREATE TRIGGER IF NOT EXISTS talent_history_no_replace BEFORE INSERT ON talent_events WHEN EXISTS(SELECT 1 FROM talent_events WHERE id=NEW.id) BEGIN SELECT RAISE(ABORT,'培训历史不可覆盖'); END;
 `)
  if (db.demo && db.byId('employees', 'e12') && !db.one('SELECT 1 FROM talent_courses')) seedCourses(db)
}

const today = () => now().slice(0, 10)
const manager = (u) => u.role === 'manager' || u.role === 'admin'
const permit = (ok) => ensure(ok, '当前账号无权执行此操作', 403)
function text(s, max = 2000) {
  ensure(
    typeof s === 'string' && s.trim() && s.length <= max && !s.includes('\0'),
    '请填写完整信息并核对字数',
  )
  return s.trim()
}
function dueDate(s) {
  ensure(
    typeof s === 'string' &&
      /^20\d\d-\d\d-\d\d$/.test(s) &&
      Number.isFinite(Date.parse(s)) &&
      day(s, 0) === s &&
      s >= today(),
    '截止日期不能早于今天',
  )
  return s
}
function current(db, table, row) {
  const result = db.byId(table, text(row.id, 80))
  ensure(result, '记录不存在', 404)
  ensure(result.version === row.version, '记录已变更，请刷新后再操作', 409)
  return result
}
function seedCourses(db) {
  const stamp = now()
  const definitions = [
    [
      '班组交接与异常报告',
      1.5,
      '在本班结束前核对在制工单、未解决异常和下一班优先事项。逐项说明责任人和处理时限。接班人复述关键风险，交班人确认后留档。',
      '提交一份模拟交接记录，含异常现象、责任人、处理期限与接班确认。',
    ],
    [
      '质量问题复盘',
      2,
      '选择一次返工或客户反馈，区分事实和猜测。绘制时间线，写出根因假设和可以验证该假设的证据。',
      '复盘至少一处问题，给出改进措施与复测方式。',
    ],
    [
      '跨团队沟通',
      1,
      '用一页纸向协作部门说明项目进展。先写清楚请求，再说明原因、影响和期望完成时间。',
      '提供一份不含客户敏感信息的沟通提纲及协作结果。',
    ],
  ]
  definitions.forEach(([title, duration, content, criteria], i) =>
    db.put('talent_courses', {
      id: 'demo-course-' + i,
      title,
      duration,
      content,
      criteria,
      updatedAt: stamp,
    }),
  )
  const e = db.byId('employees', 'e12')
  for (const [j, kind] of ['课程', '证照'].entries())
    db.put('talent_requirements', {
      id: randomUUID(),
      position: e.position,
      title: j ? '特种作业资格复审' : definitions[0][0],
      kind,
      courseId: j ? null : 'demo-course-0',
    })
  const lead = db.byId('employees', 'e11')
  if (!lead) return
  const sample = [
    [0, '待学习', 6],
    [1, '待验收', 2],
    [2, '已结业', -3],
    [null, '学习中', 12],
  ]
  const admin = db.byId('employees', 'e1')
  if (admin) {
    const [title, duration, content, criteria] = definitions[2]
    const id = randomUUID()
    db.put('talent_tasks', {
      id,
      employeeId: lead.id,
      courseId: 'demo-course-2',
      title,
      duration,
      content,
      criteria,
      status: '需补训',
      updatedAt: stamp,
      due: day(today(), 3),
    })
    for (const [actor, action, note] of [
      [admin, '分派课程', '模拟跨团队协作'],
      [lead, '开始学习', '已阅读任务要求'],
      [lead, '提交成果', '已与生产组说明情况，等待回复。'],
      [admin, '退回补训', '请补充期望交付日期和接收方的反馈。'],
    ])
      db.put('talent_events', {
        id: randomUUID(),
        actorId: actor.id,
        actor: actor.name,
        taskId: id,
        action,
        note,
        createdAt: stamp,
      })
  }
  for (const [index, status, offset] of sample) {
    const [title, duration, content, criteria] = definitions[index] || [
      '独立完成班前沟通',
      0,
      '连续两周整理交接信息并主持班前会。',
      '提交至少两次会议的行动项与跟进结果。',
    ]
    const id = randomUUID()
    db.put('talent_tasks', {
      id,
      employeeId: e.id,
      courseId: index === null ? null : 'demo-course-' + index,
      title,
      duration,
      content,
      criteria,
      status,
      updatedAt: stamp,
      due: day(today(), offset),
    })
    const add = (actor, action, note) =>
      db.put('talent_events', {
        id: randomUUID(),
        actorId: actor.id,
        actor: actor.name,
        taskId: id,
        action,
        note,
        createdAt: stamp,
      })
    add(lead, index === null ? '设定目标' : '分派课程', '演示任务')
    if (status !== '待学习') add(e, '开始学习', '已阅读任务要求')
    if (index === 1)
      add(
        e,
        '提交成果',
        '模拟复盘：工单切换后漏查首件。增设切换前确认清单，由当班组长复核，并在下班前抽查三张工单。',
      )
    if (index === 2) {
      add(e, '提交成果', '已与品质组明确验收范围及交付日期，当日下午完成确认。')
      add(lead, '验收通过', '已确认沟通结果。')
    }
  }
}
function resources(db, user) {
  const [where, args] = scope(user, 'e.id')
  const members = db.all(
    `SELECT e.id,e.code,e.name,e.position,e.department,e.status,e.hireDate,e.version,
  CASE WHEN a.username IS NOT NULL AND a.disabled=0 AND e.status<>'离职' AND e.hireDate<=? THEN 1 ELSE 0 END AS enabled
  FROM employees e LEFT JOIN accounts a ON e.id=a.employeeId WHERE ${where} ORDER BY e.code`,
    today(),...args,
  )
  const reviewers = db.all(
    "SELECT e.id,e.department,a.role FROM accounts a JOIN employees e ON e.id=a.employeeId WHERE a.disabled=0 AND e.status<>'离职' AND e.hireDate<=? AND a.role IN ('manager','admin')",today(),
  )
  const eligible = (e) =>
    reviewers.filter((r) => r.id !== e.id && (r.role === 'admin' || r.department === e.department))
  return { members, eligible }
}
const visibleTasks = (db, user) => {
  const [where, args] = scope(user)
  return db.all(
    'SELECT id,employeeId,courseId,title,duration,due,status,updatedAt,version FROM talent_tasks WHERE ' +
      where +
      ' ORDER BY rowid DESC',
    ...args,
  )
}
function overview(db, user) {
  const { members, eligible } = resources(db, user)
  const active = members.filter((e) => e.status !== '离职' && e.hireDate<=today())
  const positions = new Set(active.map((e) => e.position))
  const tasks = visibleTasks(db, user)
  const courses = db.all(
    'SELECT * FROM talent_courses' +
      (user.role === 'admin' ? '' : ' WHERE archived=0') +
      ' ORDER BY rowid DESC',
  )
  const rules = db
    .all('SELECT * FROM talent_requirements ORDER BY position,kind,title')
    .filter((r) => user.role === 'admin' || positions.has(r.position))
  const [where, args] = scope(user)
  const records = db.all(
    "SELECT id,app,employeeId,title,status,due,version,updated,json_extract(payload,'$.duration') AS duration FROM extensions WHERE app IN ('learning','license') AND " +
      where +
      ' ORDER BY updated DESC,rowid DESC',
    ...args,
  )
  const licenses = records.filter((x) => x.app === 'license')
  const sent = new Set(
    db
      .all(
        "SELECT target FROM notices WHERE kind='training' AND target LIKE 'license:%' AND createdAt>=? AND " +
          where,
        today(),
        ...args,
      )
      .map((r) => r.target),
  )
  const enabled = new Set(active.filter((e) => e.enabled).map((e) => e.id))
  for (const item of licenses) {
    item.reminded = sent.has('license:' + item.id)
    item.canRemind = manager(user) && item.employeeId !== user.employeeId && enabled.has(item.employeeId)
  }
  const legacy = records.filter((x) => x.app === 'learning')
  const cutoff = day(today(), 30)
  const state = (x) =>
    !x
      ? '缺证'
      : x.status === '有效'
        ? x.due < today()
          ? '复审逾期'
          : x.due <= cutoff
            ? '待复审'
            : '有效'
        : x.status
  const key = (employeeId, resource) => JSON.stringify([employeeId, resource])
  const certificates = new Map()
  for (const item of licenses) {
    const k = key(item.employeeId, item.title)
    if (!certificates.has(k)) certificates.set(k, item)
    item.review = state(item)
  }
  const courseState = new Map()
  for (const task of tasks)
    if (task.courseId && task.status !== '已取消') {
      const k = key(task.employeeId, task.courseId)
      if (!courseState.has(k)) courseState.set(k, task)
    }
  const byPosition = new Map()
  for (const r of rules) {
    if (!byPosition.has(r.position)) byPosition.set(r.position, [])
    byPosition.get(r.position).push(r)
  }
  const matrix = []
  for (const e of active) {
    for (const rule of byPosition.get(e.position) || []) {
      const course = !!rule.courseId
      const row = course
        ? courseState.get(key(e.id, rule.courseId))
        : certificates.get(key(e.id, rule.title))
      const status = course ? row?.status || '未分派' : state(row)
      matrix.push({
        employeeId: e.id,
        requirementId: rule.id,
        status,
        met: ['已结业', '有效', '待复审'].includes(status),
        recordId: row?.id || null,
        due: row?.due || null,
      })
    }
  }
  return {
    today: today(),
    courses,
    rules,
    matrix,
    tasks,
    legacy,
    licenses,
    eligibility: active.map((e) => ({
      employeeId: e.id,
      reason: !e.enabled ? '账号未启用' : !eligible(e).length ? '无可用验收人' : '',
    })),
  }
}
function manageCourse(db, user, row) {
  permit(user.role === 'admin')
  const old = row.id ? current(db, 'talent_courses', row) : null
  if (old && typeof row.archived === 'boolean') {
    ensure(
      !row.archived || !db.one('SELECT 1 FROM talent_requirements WHERE courseId=?', old.id),
      '岗位要求正在引用这门课程，请先解除关联',
      409,
    )
    db.run(
      'UPDATE talent_courses SET archived=?,version=version+1,updatedAt=? WHERE id=?',
      +row.archived,
      now(),
      old.id,
    )
    db.log(user.username, row.archived ? '归档课程' : '恢复课程', old.title)
    return { id: old.id }
  }
  const title = text(row.title, 80),
    duration = row.duration
  ensure(!old || !old.archived, '请先恢复课程', 409)
  ensure(
    !db.one('SELECT 1 FROM talent_courses WHERE title=? AND id<>?', title, old?.id || ''),
    '课程名称已存在，请从课程库中选择',
    409,
  )
  ensure(
    typeof duration === 'number' && duration >= 0.25 && duration <= 200 && Number.isInteger(duration * 4),
    '学时应为 0.25 至 200 的四分之一小时倍数',
  )
  const id = old?.id || randomUUID()
  db.put('talent_courses', {
    id,
    title,
    content: text(row.content, 8000),
    criteria: text(row.criteria),
    duration,
    version: (old?.version || 0) + 1,
    updatedAt: now(),
  })
  if (old) db.run('UPDATE talent_requirements SET title=?,version=version+1 WHERE courseId=?', title, id)
  db.log(user.username, old ? '编辑课程' : '新增课程', title)
  return { id }
}
function manageRule(db, user, row) {
  permit(user.role === 'admin')
  if (row.id) {
    const old = current(db, 'talent_requirements', row)
    ensure(row.remove === true, '请确认移除岗位要求')
    db.run('DELETE FROM talent_requirements WHERE id=?', old.id)
    db.log(user.username, '移除岗位要求', old.position + ' · ' + old.title)
    return { id: old.id }
  }
  const position = text(row.position, 100),
    kind = row.kind
  ensure(db.one("SELECT 1 FROM employees WHERE position=? AND status<>'离职' AND hireDate<=?", position,today()), '请选择在岗岗位')
  ensure(['课程', '证照'].includes(kind), '请选择要求类型')
  const course = kind === '课程' ? db.byId('talent_courses', text(row.courseId, 80)) : null
  ensure(kind !== '课程' || (course && !course.archived), '请使用可用课程')
  const title = course ? course.title : text(row.title, 80)
  ensure(
    !db.one(
      'SELECT 1 FROM talent_requirements WHERE kind=? AND position=? AND title=?',
      kind,
      position,
      title,
    ),
    '岗位要求已存在',
    409,
  )
  const id = randomUUID()
  db.put('talent_requirements', { id, position, kind, title, courseId: course?.id || null })
  db.log(user.username, '新增岗位要求', position + ' · ' + title)
  return { id }
}
function taskEvent(db, user, task, action, note) {
  db.put('talent_events', {
    id: randomUUID(),
    taskId: task.id,
    action,
    note,
    actorId: user.employeeId,
    actor: user.name,
    createdAt: now(),
  })
  db.log(user.username, '人才发展 · ' + action, task.id + ' · ' + task.employeeId)
}
function createTask(db, user, owner, course, due, goal = false) {
  const id = randomUUID()
  const task = {
    id,
    employeeId: owner.id,
    title: course.title,
    content: course.content,
    criteria: course.criteria,
    courseId: goal ? null : course.id,
    duration: goal ? 0 : course.duration,
    due,
    status: goal ? '学习中' : '待学习',
    updatedAt: now(),
  }
  db.put('talent_tasks', task)
  const action = goal ? '设定目标' : '分派课程'
  taskEvent(db, user, task, action, '截止 ' + due)
  if (owner.id !== user.employeeId)
    notice(
      db,
      owner.id,
      'training',
      id,
      goal ? '新的成长计划' : '新的学习任务',
      task.title + ' · 截止 ' + due,
    )
  return id
}
function assign(db, user, row, commit) {
  permit(manager(user))
  const course = db.byId('talent_courses', text(row.courseId, 80)),
    due = dueDate(row.due)
  ensure(course && !course.archived, '课程不存在或已归档', 409)
  ensure(row.repeat === undefined || typeof row.repeat === 'boolean', '请检查复训选项')
  const list = row.employeeIds
  ensure(
    Array.isArray(list) &&
      list.length >= 1 &&
      list.length <= 500 &&
      list.every((x) => typeof x === 'string' && x && x.length <= 80) &&
      new Set(list).size === list.length,
    '请选择 1 至 500 名不重复的员工',
  )
  const { members, eligible } = resources(db, user)
  const ids = new Set(list),
    people = members.filter((e) => ids.has(e.id))
  permit(people.length === list.length)
  const sessions = db.all(
    'SELECT id,employeeId,status,version FROM talent_tasks WHERE courseId=? AND employeeId IN (SELECT value FROM json_each(?)) ORDER BY rowid DESC',
    course.id,
    JSON.stringify(list),
  )
  const pending = new Set(
    sessions.filter((r) => !['已结业', '已取消'].includes(r.status)).map((x) => x.employeeId),
  )
  const completed = new Set(sessions.filter((r) => r.status === '已结业').map((x) => x.employeeId))
  const selected = [],
    skipped = []
  for (const e of people) {
    const reason =
      e.status === '离职'
        ? '已离职'
        : pending.has(e.id)
          ? '已有未结束任务'
          : row.repeat !== true && completed.has(e.id)
            ? '已结业'
            : !e.enabled
              ? '账号未启用'
              : !eligible(e).length
                ? '无可用验收人'
                : ''
    if (reason) skipped.push({ employeeId: e.id, reason })
    else selected.push(e)
  }
  const token = createHash('sha256')
    .update(
      JSON.stringify([
        user.employeeId,
        course.id,
        course.version,
        due,
        row.repeat === true,
        people,
        sessions,
        skipped,
      ]),
    )
    .digest('hex')
  if (!commit) return { employeeIds: selected.map((x) => x.id), skipped, token }
  ensure(row.token === token, '人员、课程信息或任务状态已变化，请重新预览', 409)
  ensure(selected.length, '无可分派人员，请检查预览', 409)
  const tasks = selected.map((e) => createTask(db, user, e, course, due))
  return { count: tasks.length, skipped, tasks }
}
function goal(db, user, row) {
  const e = visibleEmployee(db, user, text(row.employeeId, 80))
  const { members, eligible } = resources(db, user)
  ensure(e.status !== '离职' && members.find((x) => x.id === e.id)?.enabled, '请选择已启用账号的在职员工')
  ensure(eligible(e).length, '未找到其他可验收的主管或管理员，请先配置账号', 409)
  const title = text(row.title, 80)
  ensure(
    !db.one(
      "SELECT 1 FROM talent_tasks WHERE employeeId=? AND courseId IS NULL AND title=? AND status NOT IN ('已结业','已取消')",
      e.id,
      title,
    ),
    '已有同名计划进行中',
    409,
  )
  const id = createTask(
    db,
    user,
    e,
    { title, content: text(row.content, 2000), criteria: text(row.criteria) },
    dueDate(row.due),
    true,
  )
  return { id }
}
function readTask(db, user, id) {
  const task = db.byId('talent_tasks', text(id, 80))
  ensure(task, '任务不存在', 404)
  const e = visibleEmployee(db, user, task.employeeId)
  return { task, e }
}
function transition(db, user, row) {
  const { task: t, e } = readTask(db, user, row.id)
  ensure(t.version === row.version, '任务已更新，请刷新后再操作', 409)
  const mine = user.employeeId === e.id,
    canReview = manager(user) && !mine
  const state = t.status
  ensure(!['已结业', '已取消'].includes(state), '此任务已结束', 409)
  const target = row.action
  let status,
    due = t.due,
    note = ''
  if (target === '取消任务') {
    permit(canReview)
    note = text(row.note)
    status = '已取消'
  } else {
    ensure(e.status !== '离职', '离职员工的任务只能取消', 409)
    if (target === '开始学习') {
      permit(mine)
      ensure(state === '待学习', '任务已开始', 409)
      status = '学习中'
      note = '已阅读学习内容及验收标准'
    } else if (target === '提交成果') {
      permit(mine)
      ensure(['学习中', '需补训'].includes(state), '请先开始学习或核对当前状态', 409)
      note = text(row.note, 4000)
      const reviewers = resources(db, user).eligible(e)
      ensure(reviewers.length, '无可用验收人，请联系管理员', 409)
      status = '待验收'
      for (const reviewer of reviewers)
        notice(db, reviewer.id, 'training', t.id, '学习成果待验收', e.name + ' · ' + t.title)
    } else {
      permit(canReview)
      ensure(state === '待验收' && ['验收通过', '退回补训'].includes(target), '请核对任务状态或操作', 409)
      note = text(row.note)
      status = target === '验收通过' ? '已结业' : '需补训'
      if (status === '需补训') due = dueDate(row.due)
    }
  }
  db.run(
    'UPDATE talent_tasks SET version=version+1,status=?,due=?,updatedAt=? WHERE id=?',
    status,
    due,
    now(),
    t.id,
  )
  taskEvent(db, user, t, target, note + (status === '需补训' ? '\n新截止日期 ' + due : ''))
  if (!mine)
    notice(db, e.id, 'training', t.id, target, t.title + (status === '需补训' ? ' · 截止 ' + due : ''))
  return { status, id: t.id }
}
function remind(db, user, row) {
  permit(manager(user))
  const license = db.byId('extensions', text(row.id, 80))
  ensure(license?.app === 'license', '证照不存在', 404)
  const e = visibleEmployee(db, user, license.employeeId)
  permit(e.id !== user.employeeId)
  ensure(license.version === row.version, '证照已更新，请刷新后核对', 409)
  ensure(
    e.status !== '离职' && e.hireDate<=today() && db.one('SELECT 1 FROM accounts WHERE employeeId=? AND disabled=0', e.id),
    '员工账号未启用',
    409,
  )
  ensure(license.status === '有效' && license.due <= day(today(), 30), '只提醒已进入复审期的有效证照', 409)
  const target = 'license:' + license.id
  const existing = db.one(
    "SELECT 1 FROM notices WHERE employeeId=? AND kind='training' AND target=? AND createdAt>=?",
    e.id,
    target,
    today(),
  )
  if (existing) return { sent: false }
  notice(
    db,
    e.id,
    'training',
    target,
    '证照复审提醒',
    license.title + ' · 复审截止 ' + license.due + '，请联系主管核对办理进度。',
  )
  db.log(user.username, '提醒证照复审', e.id + ' · ' + license.id)
  return { sent: true }
}
export function mountTalent(app, db, auth) {
  app.get('/api/talent', auth, (req, res) => res.json(overview(db, req.user)))
  app.get('/api/talent/task', auth, (req, res) => {
    const { task } = readTask(db, req.user, req.query.id)
    const events = db.all(
      'SELECT action,note,actor,createdAt FROM talent_events WHERE taskId=? ORDER BY rowid',
      task.id,
    )
    res.json({ task, events })
  })
  const routes = {
    course: manageCourse,
    requirement: manageRule,
    goal,
    preview: (db, user, row) => assign(db, user, row, false),
    assign: (db, user, row) => assign(db, user, row, true),
    action: transition,
    remind,
  }
  for (const [path, fn] of Object.entries(routes))
    app.post('/api/talent/' + path, auth, (req, res) =>
      res.json(db.transaction(() => fn(db, req.user, req.body))),
    )
}
