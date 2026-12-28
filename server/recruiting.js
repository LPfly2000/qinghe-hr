import {checkPlanOpening, checkPlanOffer, trackPlannedHire} from './planning.js'
import {attachHire} from './lifecycle.js'
// The employee and the recruitment link must be written in the same BEGIN IMMEDIATE transaction.
import { randomUUID } from 'node:crypto'
import { ensure, now, day } from './db.js'

const stages = ['初筛', '面试', '录用', '淘汰']
const outcomes = ['已预约', '通过', '未通过', '待定', '取消', '未到场']
const admin = (user) => ensure(user.role === 'admin', '仅管理员可管理招聘', 403)

function text(value, label, max = 80, required = false) {
  const s = value ?? ''
  ensure(typeof s === 'string' && s.trim().length <= max && !s.includes('\0'), label + '格式或长度有误')
  ensure(!required || s.trim(), '请填写' + label)
  return s.trim()
}
const required = (v, l, n) => text(v, l, n, true)
function date(s, label) {
  if (s == null || s === '') return ''
  ensure(
    typeof s === 'string' &&
      /^20\d\d-\d\d-\d\d$/.test(s) &&
      Number.isFinite(Date.parse(s)) &&
      day(s, 0) === s,
    label + '无效，请填写 2000 至 2099 年的日期',
  )
  return s
}
function current(db, table, id, version) {
  const row = db.byId(table, required(id, '记录编号'))
  ensure(row, '记录不存在', 404)
  ensure(row.version === version, '记录已更新，请刷新后重新打开', 409)
  return row
}
// Job templates can evolve, but a scheduled interview always keeps its original prompts.
function validateGuide(items) {
  ensure(Array.isArray(items) && items.length <= 6, '每个岗位最多设置 6 个面试维度')
  const slots = items.map((item) => ({
    label: required(item?.label, '评价维度', 30),
    question: required(item?.question, '面试问题', 240),
  }))
  ensure(new Set(slots.map((x) => x.label)).size === slots.length, '面试维度不可重复')
  return slots
}
function scorecard(items, answers) {
  if (!items.length) return []
  ensure(Array.isArray(answers) && answers.length === items.length, '请逐项填写面试评价')
  return items.map((item, index) => {
    const { rating, evidence } = answers[index] || {}
    ensure(['未观察', '需提升', '符合', '突出'].includes(rating), '请选择「' + item.label + '」评价')
    return { rating, evidence: required(evidence, '「' + item.label + '」的事实依据或未观察原因', 500) }
  })
}
export function getOpenings(db, user) {
  if (user.role !== 'admin') return []
  return db
    .all(
      `SELECT j.*,g.guide,COUNT(p.id) AS total,COUNT(h.id) AS filled,pl.id planId,COUNT(NULLIF(a.arrived,'')) arrived,
 COUNT(CASE WHEN c.stage='录用' AND h.id IS NULL THEN 1 END) offers FROM recruitment_jobs j
 LEFT JOIN hiring_plans pl ON pl.openingId=j.id LEFT JOIN recruitment_guides g ON g.id=j.id
 LEFT JOIN recruitment_profiles p ON p.openingId=j.id
 LEFT JOIN recruitment_hires h ON h.id=p.id LEFT JOIN candidates c ON p.id=c.id
 LEFT JOIN hiring_arrivals a ON a.id=h.id GROUP BY j.id ORDER BY j.rowid DESC`,
    )
    .map((j) => ({ ...j, guide: JSON.parse(j.guide || '[]') }))
}
export function extendRecruiting(db, data) {
  data.openings = getOpenings(db, data.user)
  data.interviews = []
  if (data.user.role !== 'admin') {
    data.candidates = []
    return data
  }
  data.interviews = db
    .all(
      'SELECT i.*,s.guide,s.answers FROM recruitment_interviews i LEFT JOIN recruitment_scores s ON i.id=s.id ORDER BY i.starts DESC,i.rowid DESC',
    )
    .map((i) => ({ ...i, guide: JSON.parse(i.guide || '[]'), answers: JSON.parse(i.answers || '[]') }))
  const info = new Map(
    db
      .all(
        `SELECT c.id,p.openingId,p.source,p.owner,p.followDate,p.expectedDate,h.employeeId,h.hiredAt
 FROM candidates c LEFT JOIN recruitment_profiles p ON p.id=c.id LEFT JOIN recruitment_hires h ON h.id=c.id`,
      )
      .map((x) => [x.id, x]),
  )
  data.candidates = (data.candidates || []).map((c) => ({ ...c, ...info.get(c.id) }))
  return data
}
export function assertCandidateCanEdit(db, candidateId, legacy = false) {
  ensure(
    !db.byId('recruitment_hires', required(candidateId, '候选人编号')),
    '候选人已入职，请到员工档案维护信息',
    409,
  )
  if (legacy)
    ensure(
      !db.byId('recruitment_profiles', candidateId) && !pending(db, candidateId),
      '该候选人已有招聘流程，请在招聘管理中编辑',
      409,
    )
}

export function registerHire(db, user, employeeId, candidateId, candidateVersion) {
  admin(user)
  assertCandidateCanEdit(db, candidateId)
  const c = current(db, 'candidates', candidateId, candidateVersion)
  const e = db.byId('employees', required(employeeId, '员工编号'))
  ensure(e && e.status !== '离职', '请为有效的在职员工建档')
  ensure(c.stage === '录用', '需要先确认录用，再办理入职', 409)
  ensure(!pending(db, c.id), '还有未结束的面试，请先核实结果', 409)
  ensure(!db.one('SELECT 1 FROM recruitment_hires WHERE employeeId=?', e.id), '该员工已完成招聘入职', 409)
  ensure(
    e.name === c.name && e.department === c.department && e.position === c.position,
    '姓名、部门、岗位须与录用信息一致，请先核对候选人',
  )
  if (c.phone)
    ensure(
      !db.one(
        "SELECT 1 FROM employees WHERE id<>? AND name=? AND phone=? AND status<>'离职'",
        e.id,
        c.name,
        c.phone,
      ),
      '已有同名同电话的在职员工，请核对原档案',
      409,
    )
  const profile = db.byId('recruitment_profiles', c.id)
  if (profile?.openingId) checkOpening(db, profile.openingId, c, true)
  date(e.hireDate, '入职日期')
  const stamp = now()
  db.put('recruitment_hires', { id: c.id, employeeId: e.id, hiredAt: stamp })
  trackPlannedHire(db,user,profile?.openingId,c,e)
  db.run('UPDATE candidates SET version=version+1 WHERE id=?', c.id)
  const created=[]
  for (const [title, detail, offset] of [
    ['入职材料与合同核对', '人事确认必备材料、签署情况和归档位置。请勿在任务中填写证件号码。', 0],
    ['工位、工具与账号交付', '部门主管确认工作设备、工位、系统账号和必要权限已按岗位分配。', 0],
    ['岗位培训与适应跟进', '主管安排入职培训，明确带教人、首周任务与后续沟通时间。', 6],
  ]) {
    const due = date(day(e.hireDate, offset), '任务日期')
    const onboarding={
      id: randomUUID(),
      app: 'onboard',
      employeeId: e.id,
      title,
      due,
      status: '待办理',
      payload: JSON.stringify({ detail }),
      version: 1,
      updated: stamp,
    }
    db.put('extensions',onboarding)
    created.push(onboarding)
  }
  attachHire(db,user,e,c.id,created)
  db.log(user.username, '录用建档', c.name + ' · ' + e.code + ' · 已生成 3 项入职任务')
}

export function mountRecruiting(app, db, auth) {
  db.transaction(() => {
    const first = !db.one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='recruitment_jobs'")
    for (const statement of [
      `CREATE TABLE IF NOT EXISTS recruitment_jobs(id TEXT PRIMARY KEY,department TEXT NOT NULL REFERENCES departments(name) ON UPDATE CASCADE,position TEXT NOT NULL,slots INTEGER NOT NULL,owner TEXT NOT NULL,deadline TEXT NOT NULL,state TEXT NOT NULL,description TEXT NOT NULL,version INTEGER NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS recruitment_profiles(id TEXT PRIMARY KEY REFERENCES candidates(id),openingId TEXT REFERENCES recruitment_jobs(id),source TEXT,owner TEXT,followDate TEXT,expectedDate TEXT)`,
      `CREATE TABLE IF NOT EXISTS recruitment_hires(id TEXT PRIMARY KEY REFERENCES candidates(id),employeeId TEXT NOT NULL UNIQUE REFERENCES employees(id),hiredAt TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS recruitment_interviews(id TEXT PRIMARY KEY,candidateId TEXT NOT NULL REFERENCES candidates(id),starts TEXT NOT NULL,duration INTEGER NOT NULL,interviewer TEXT NOT NULL,location TEXT NOT NULL,result TEXT NOT NULL,feedback TEXT NOT NULL,updated TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS recruitment_guides(id TEXT PRIMARY KEY REFERENCES recruitment_jobs(id),guide TEXT NOT NULL)`,
      `CREATE TABLE IF NOT EXISTS recruitment_scores(id TEXT PRIMARY KEY REFERENCES recruitment_interviews(id),guide TEXT NOT NULL,answers TEXT NOT NULL)`,
      `CREATE INDEX IF NOT EXISTS recruitment_opening ON recruitment_profiles(openingId)`,
      `CREATE UNIQUE INDEX IF NOT EXISTS recruitment_pending ON recruitment_interviews(candidateId) WHERE result='已预约'`,
      `CREATE INDEX IF NOT EXISTS recruitment_timing ON recruitment_interviews(interviewer,starts)`,
    ])
      db.run(statement)
    if (first && db.demo) seedRecruitment(db)
  })
  for (const [route, action] of Object.entries({
    opening: saveOpening,
    candidate: saveCandidate,
    interview: saveInterview,
  })) {
    app.post('/api/recruiting/' + route, auth, (req, res) => {
      admin(req.user)
      const id = db.transaction(() => action(db, req.user, req.body))
      res.json({ ok: true, id })
    })
  }
}

function pending(db, id) {
  return db.one("SELECT * FROM recruitment_interviews WHERE candidateId=? AND result='已预约'", id)
}
function checkOpening(db, id, c, active) {
  const job = db.byId('recruitment_jobs', id)
  ensure(job, '招聘岗位不存在')
  ensure(job.department === c.department && job.position === c.position, '请核对招聘岗位与应聘部门')
  if (active) {
    ensure(job.state === '招聘中', '该岗位已暂停或关闭，请先核对招聘计划', 409)
    ensure(filledCount(db, id) < job.slots, '该岗位已招满，请先调整招聘计划', 409)
  }
  return job
}
function filledCount(db, id) {
  return db.one(
    'SELECT COUNT(*) AS n FROM recruitment_hires h JOIN recruitment_profiles p ON h.id=p.id WHERE p.openingId=?',
    id,
  ).n
}
function saveOpening(db, user, r) {
  const old = r.id ? current(db, 'recruitment_jobs', r.id, r.version) : null
  const id = old?.id || randomUUID()
  const department = required(r.department, '用人部门'),
    position = required(r.position, '招聘岗位')
  ensure(db.one('SELECT 1 FROM departments WHERE name=?', department), '请选择已建立的部门')
  const owner = required(r.owner, '招聘负责人'),
    deadline = date(r.deadline, '到岗目标日')
  ensure(deadline, '请填写到岗目标日')
  const slots = Number(r.slots)
  ensure(
    ['number', 'string'].includes(typeof r.slots) && Number.isInteger(slots) && slots >= 1 && slots <= 500,
    '招聘人数应为 1 至 500 的整数',
  )
  const state = r.state ?? '招聘中'
  ensure(['招聘中', '已暂停', '已关闭'].includes(state), '招聘状态无效')
  if (old) {
    if (old.department !== department || old.position !== position)
      ensure(
        !db.one('SELECT 1 FROM recruitment_profiles WHERE openingId=?', id),
        '岗位已有候选人，不能改部门或岗位名称',
        409,
      )
    ensure(slots >= filledCount(db, id), '招聘人数不能低于已入职人数', 409)
  }
  ensure(
    state === '已关闭' ||
      !db.one(
        "SELECT 1 FROM recruitment_jobs WHERE id<>? AND department=? AND position=? AND state<>'已关闭'",
        id,
        department,
        position,
      ),
    '同一部门和岗位已有招聘计划，请修改原计划',
    409,
  )
  checkPlanOpening(db,old,{department,position,slots,owner,deadline,state,planId:r.planId})
  db.put('recruitment_jobs', {
    id,
    department,
    position,
    slots,
    owner,
    deadline,
    state,
    description: text(r.description, '岗位要求', 2000),
    version: (old?.version || 0) + 1,
  })
  if (r.guide !== undefined)
    db.put('recruitment_guides', { id, guide: JSON.stringify(validateGuide(r.guide)) })
  db.log(
    user.username,
    (old ? '更新' : '新增') + '招聘岗位',
    department + ' · ' + position + ' · ' + slots + ' 人 · ' + state,
  )
  return id
}
function saveCandidate(db, user, r) {
  const old = r.id ? current(db, 'candidates', r.id, r.version) : null
  const id = old?.id || randomUUID()
  assertCandidateCanEdit(db, id)
  const department = required(r.department, '应聘部门')
  ensure(db.one('SELECT 1 FROM departments WHERE name=?', department), '请选择已建立的部门')
  const c = {
    id,
    department,
    name: required(r.name, '候选人姓名'),
    position: required(r.position, '应聘岗位'),
    phone: text(r.phone, '手机', 32),
    note: text(r.note, '跟进记录', 2000),
    stage: r.stage ?? '初筛',
  }
  ensure(stages.includes(c.stage), '请选择正确的招聘阶段')
  if (c.phone)
    ensure(
      !db.one(
        "SELECT 1 FROM candidates WHERE id<>? AND name=? AND phone=? AND department=? AND position=? AND stage<>'淘汰'",
        id,
        c.name,
        c.phone,
        department,
        c.position,
      ),
      '已有同名同电话的岗位申请，请查找原记录',
      409,
    )
  const before = db.byId('recruitment_profiles', id)
  const openingId = text(r.openingId, '岗位编号') || null
  const appointment = pending(db, id)
  if (appointment)
    ensure(
      c.stage === '面试' &&
        department === old.department &&
        c.position === old.position &&
        openingId === (before?.openingId ?? null),
      '该候选人已有面试预约，请先登记结果或取消预约',
      409,
    )
  if (openingId)
    checkOpening(
      db,
      openingId,
      c,
      openingId !== before?.openingId || (c.stage === '录用' && old?.stage !== c.stage),
    )
  const source = text(r.source, '简历来源'),
    owner = text(r.owner, '跟进人')
  const followDate = ['初筛', '面试'].includes(c.stage) ? date(r.followDate, '下次跟进日') : ''
  const expectedDate = c.stage === '录用' ? date(r.expectedDate, '预计入职日') : ''
  checkPlanOffer(db,user,c,old,openingId,before)
  db.put('candidates', c)
  db.put('recruitment_profiles', { id, openingId, source, owner, followDate, expectedDate })
  db.log(user.username, (old ? '更新' : '新增') + '候选人', c.name + ' · ' + c.position + ' · ' + c.stage)
  return id
}
function saveInterview(db, user, r) {
  const c = current(db, 'candidates', r.candidateId, r.version)
  assertCandidateCanEdit(db, c.id)
  ensure(c.stage === '初筛' || c.stage === '面试', '该候选人已离开面试流程', 409)
  const prev = pending(db, c.id)
  ensure((prev?.id || '') === (r.id || ''), '面试预约已变更，请刷新后重试', 409)
  const id = prev?.id || randomUUID()
  const result = r.result ?? '已预约'
  ensure(outcomes.includes(result), '请选择正确的面试结果')
  ensure(prev || result === '已预约', '请先安排面试', 409)
  const appointment = result === '已预约'
  const record = appointment ? r : prev
  const starts = record.starts
  ensure(
    typeof starts === 'string' &&
      /^20\d\d-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d$/.test(starts) &&
      date(starts.slice(0, 10), '面试日期'),
    '请填写有效的面试日期和时间',
  )
  const duration = Number(record.duration)
  ensure(
    ['number', 'string'].includes(typeof record.duration) &&
      Number.isInteger(duration) &&
      duration >= 5 &&
      duration <= 480,
    '面试时长为 5 至 480 分钟',
  )
  const interviewer = required(record.interviewer, '面试官')
  const location = required(record.location, '面试地点或方式', 200)
  const feedback = appointment ? '' : text(r.feedback, '面试反馈', 2000, !['取消', '未到场'].includes(result))
  const stamp = now()
  const profile = db.byId('recruitment_profiles', c.id)
  const guide = prev
    ? db.byId('recruitment_scores', prev.id)?.guide
    : profile?.openingId
      ? db.byId('recruitment_guides', profile.openingId)?.guide
      : null
  const answers = ['通过', '未通过', '待定'].includes(result)
    ? scorecard(JSON.parse(guide || '[]'), r.answers)
    : []
  if (appointment) {
    if (profile?.openingId) checkOpening(db, profile.openingId, c, true)
    const toMinutes = (s) => Date.parse(s + ':00+08:00') / 60000
    const start = toMinutes(starts)
    const conflicts = db.all(
      "SELECT starts,duration FROM recruitment_interviews WHERE interviewer=? AND result='已预约' AND id<>?",
      interviewer,
      id,
    )
    ensure(
      !conflicts.some(
        (i) => start < toMinutes(i.starts) + i.duration && start + duration > toMinutes(i.starts),
      ),
      '该面试官时段冲突，请更换时间或人员',
      409,
    )
  } else if (result !== '取消') {
    ensure(starts <= stamp.slice(0, 16).replace(' ', 'T'), '预约时间未到，可选择改期或取消')
  }
  const stage = result === '未通过' ? '淘汰' : '面试'
  db.put('recruitment_interviews', {
    id,
    candidateId: c.id,
    starts,
    duration,
    interviewer,
    location,
    result,
    feedback,
    updated: stamp,
  })
  if (guide) db.put('recruitment_scores', { id, guide, answers: JSON.stringify(answers) })
  db.run('UPDATE candidates SET stage=? WHERE id=?', stage, c.id)
  const next = appointment ? starts.slice(0, 10) : stage === '淘汰' ? '' : date(r.followDate, '下次跟进日')
  const prior = db.byId('recruitment_profiles', c.id)
  db.put('recruitment_profiles', {
    id: c.id,
    openingId: null,
    owner: '',
    source: '',
    expectedDate: '',
    ...prior,
    followDate: next,
  })
  db.log(
    user.username,
    appointment ? (prev ? '面试改期' : '安排面试') : '面试结果',
    c.name + ' · ' + interviewer + ' · ' + starts.replace('T', ' ') + ' · ' + result,
  )
  return id
}

function seedRecruitment(db) {
  const today = now().slice(0, 10)
  const candidates = db.all(
    "SELECT * FROM candidates WHERE id IN ('c0','c1','c2','c3','c4','c5','c6','c7') ORDER BY id",
  )
  const owners = ['许清禾', '王佳怡']
  const seen = new Map()
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]
    const key = JSON.stringify([c.department, c.position])
    if (!seen.has(key)) {
      const id = randomUUID()
      seen.set(key, id)
      db.put('recruitment_jobs', {
        id,
        department: c.department,
        position: c.position,
        slots: (i % 3) + 2,
        owner: owners[i % 2],
        state: '招聘中',
        deadline: day(today, i + 12),
        description: '',
        version: 1,
      })
    }
    const followDate =
      c.stage === '面试' ? day(today, i === 1 ? 0 : 1) : c.stage === '初筛' ? day(today, i - 1) : ''
    db.put('recruitment_profiles', {
      id: c.id,
      openingId: seen.get(key),
      owner: owners[i % 2],
      source: ['员工推荐', '招聘网站', '校园招聘'][i % 3],
      followDate,
      expectedDate: c.stage === '录用' ? day(today, i + 1) : '',
    })
    if (c.stage === '面试')
      db.put('recruitment_interviews', {
        id: randomUUID(),
        candidateId: c.id,
        starts: followDate + (i === 1 ? 'T10:30' : 'T14:00'),
        duration: 45,
        interviewer: i === 1 ? '陈远' : '杨卓',
        location: i === 1 ? '一号会议室' : '视频面试',
        result: '已预约',
        feedback: '',
        updated: now(),
      })
  }
}

// Called by the shared exit workflow before the employee status is changed.
// Keep completed tasks intact. A stale task dialog must not revive a canceled item.
export function cancelOnboarding(db, user, employeeId) {
  const count = db.run(
    `UPDATE extensions SET status='已取消',version=version+1,updated=?
 WHERE employeeId=? AND app='onboard' AND status IN ('待办理','办理中')`,
    now(),
    employeeId,
  ).changes
  if (count) db.log(user.username, '离职取消入职任务', employeeId + ' · ' + count + ' 项')
  return count
}
