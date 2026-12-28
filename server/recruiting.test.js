import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from './index.js'
import { connect, day, now } from './db.js'

async function fixture(t, demo = true) {
  const db = connect(':memory:', demo, 'qa-local-demo-pass')
  const server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  })
  const base = 'http://127.0.0.1:' + server.address().port + '/api/'
  async function client(role) {
    let cookie = '',
      identity = ''
    async function request(path, body, status = 200) {
      const response = await fetch(base + path, {
        method: body ? 'POST' : 'GET',
        headers: { cookie, 'X-QH-Context': identity, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const result = await response.json()
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
      identity = response.headers.get('X-QH-Context') || identity
      if (status === null) return response.status
      assert.equal(response.status, status, path + ' ' + (result.error || ''))
      return result
    }
    if (role)
      await request('login', { username: role, password: demo ? 'Qinghe2026!' : 'qa-local-demo-pass' })
    return Object.assign(request, {
      state: () => request('state'),
      candidate: (c, status) => request('recruiting/candidate', c, status),
      interview: (i, status) => request('recruiting/interview', i, status),
      opening: (j, status) => request('recruiting/opening', j, status),
      hire: (c, code, status, extra = {}) =>
        request(
          'save',
          {
            key: 'employees',
            row: {
              candidateId: c.id,
              candidateVersion: c.version,
              name: c.name,
              department: c.department,
              position: c.position,
              code,
              status: '试用',
              ...extra,
            },
          },
          status,
        ),
    })
  }
  const a = await client('admin')
  return { db, client, a }
}
const today = now().slice(0, 10)
const job = {
  position: '技术质检员',
  department: '生产部',
  owner: '许清禾',
  slots: 1,
  deadline: day(today, 30),
}
const base = {
  position: job.position,
  department: job.department,
  owner: job.owner,
  stage: '初筛',
  name: '实操候选人',
  source: '员工推荐',
  followDate: day(today, 1),
}
async function one(a, id) {
  return (await a.state()).candidates.find((c) => c.id === id)
}
test('招聘信息仅限管理员，空白企业不带样例', async (t) => {
  const { client, a } = await fixture(t)
  const snapshot = await a.state()
  assert.ok(snapshot.openings.length > 0 && snapshot.interviews.length > 0)
  for (const role of ['manager', 'staff']) {
    const c = await client(role)
    const d = await c.state()
    for (const key of ['candidates', 'openings', 'interviews']) assert.equal(d[key]?.length || 0, 0)
    await c.candidate(base, 403)
    await c.opening(job, 403)
    await c.interview({ candidateId: 'c1' }, 403)
  }
  const anonymous = await client()
  await anonymous.opening(job, 401)
  const blank = await fixture(t, false)
  const state = await blank.a.state()
  assert.deepEqual(state.candidates, [])
  assert.deepEqual(state.openings, [])
  assert.deepEqual(state.interviews, [])
})
test('招聘全流程：岗位、简历、预约与改期、面试反馈、录用、入职清单', async (t) => {
  const { a } = await fixture(t)
  const { id: openingId } = await a.opening(job)
  const { id } = await a.candidate({ ...base, openingId, phone: '001-002-003' })
  let c = await one(a, id)
  assert.equal(c.openingId, openingId)
  await a.hire(c, 'RC-001', 409)
  const interview = {
    candidateId: id,
    starts: day(today, -1) + 'T11:00',
    duration: 45,
    interviewer: '部门负责人',
    location: '视频',
  }
  const { id: round } = await a.interview({ ...interview, version: c.version })
  c = await one(a, id)
  assert.equal(c.stage, '面试')
  await a.candidate({ ...c, stage: '录用' }, 409)
  await a.interview({ ...interview, version: c.version, id: round, starts: day(today, -1) + 'T14:00' })
  c = await one(a, id)
  await a.interview({ candidateId: id, id: round, version: c.version, result: '通过', feedback: '   ' }, 400)
  await a.interview({ candidateId: id, id: round, version: c.version, result: '通过', feedback: '技能匹配' })
  c = await one(a, id)
  await a.candidate({ ...c, stage: '录用', expectedDate: today })
  c = await one(a, id)
  await a.hire(c, 'RC-001')
  const d = await a.state()
  const emp = d.employees.find((e) => e.code === 'RC-001')
  assert.equal(d.candidates.find((x) => x.id === id).employeeId, emp.id)
  const tasks = d.records.filter((r) => r.employeeId === emp.id && r.app === 'onboard')
  assert.equal(tasks.length, 3)
  assert.deepEqual(tasks.map((x) => x.due).sort(), [today, today, day(today, 6)])
  assert.ok(tasks.every((x) => x.status === '待办理' && !x.detail.includes('技能匹配')))
  assert.equal(d.interviews.find((x) => x.id === round).feedback, '技能匹配')
  assert.equal(d.openings.find((x) => x.id === openingId).filled, 1)
  assert.ok(d.logs.some((x) => x.action === '录用建档'))
  await a.candidate({ ...base, openingId, name: '第二名申请人' }, 409)
  await a.candidate({ ...d.candidates.find((x) => x.id === id), stage: '淘汰' }, 409)
  await a('save', { key: 'candidates', row: { id, stage: '淘汰' } }, 409)
})
test('同一人由两位 HR 同时建档，仅一份档案及一套任务落库', async (t) => {
  const { a, client } = await fixture(t)
  const second = await client('admin')
  const { id } = await a.candidate({ ...base, stage: '录用' })
  const c = await one(a, id)
  const states = await Promise.all([a.hire(c, 'RC-A', null), second.hire(c, 'RC-B', null)])
  assert.deepEqual(states.sort(), [200, 409])
  const d = await a.state()
  const hired = d.employees.filter((x) => ['RC-A', 'RC-B'].includes(x.code))
  assert.equal(hired.length, 1)
  assert.equal(d.records.filter((x) => x.employeeId === hired[0].id && x.app === 'onboard').length, 3)
})
test('两个录用人争最后名额，暂停、满员、旧版本及信息不一致均不残留档案', async (t) => {
  const { a } = await fixture(t)
  const { id: openingId } = await a.opening(job)
  const c1 = await one(a, (await a.candidate({ ...base, stage: '录用', openingId })).id)
  const c2 = await one(a, (await a.candidate({ ...base, name: '第二位候选人', stage: '录用', openingId })).id)
  const opening = (await a.state()).openings.find((x) => x.id === openingId)
  await a.opening({ ...opening, state: '已暂停' })
  await a.hire(c1, 'RC-FULL-01', 409)
  await a.opening({ ...opening, state: '招聘中' }, 409)
  await a.opening({ ...opening, version: opening.version + 1, state: '招聘中' })
  await a.hire(c1, 'RC-FULL-01', 400, { name: '错配姓名' })
  await a.hire(c1, 'RC-FULL-01', 200)
  await a.hire(c2, 'RC-FULL-02', 409)
  const d = await a.state()
  assert.equal(d.employees.filter((x) => x.code.startsWith('RC-FULL')).length, 1)
  assert.ok(!d.candidates.find((x) => x.id === c2.id).employeeId)
})
test('面试跨日冲突与回退：时间、考官、结果及反馈检查', async (t) => {
  const { a } = await fixture(t)
  const a1 = await one(a, (await a.candidate(base)).id)
  const a2 = await one(a, (await a.candidate({ ...base, name: '另一名候选人' })).id)
  const i = {
    candidateId: a1.id,
    version: a1.version,
    interviewer: '许老师',
    location: '远程',
    duration: 45,
    starts: day(today, 1) + 'T23:30',
  }
  await a.interview({ ...i, starts: '2027-02-29T12:00' }, 400)
  const { id } = await a.interview(i)
  const overlap = { ...i, candidateId: a2.id, version: a2.version, starts: day(today, 2) + 'T00:10' }
  await a.interview(overlap, 409)
  await a.interview({ ...overlap, interviewer: '其他考官' })
  const v = (await one(a, a1.id)).version
  await a.interview({ id, version: v, candidateId: a1.id, result: '通过', feedback: '未面试' }, 400)
  await a.interview({ id, version: v, candidateId: a1.id, result: '取消' })
  await a.candidate({ ...a1, name: '旧表覆盖' }, 409)
  assert.equal((await one(a, a1.id)).name, a1.name)
})
test('入职任务日期无效时整笔入职回滚，工号可再次使用', async (t) => {
  const { a } = await fixture(t)
  const c = await one(a, (await a.candidate({ ...base, stage: '录用' })).id)
  const before = await a.state()
  await a.hire(c, 'RC-ROLLBACK', 400, { hireDate: '2099-12-31' })
  const after = await a.state()
  assert.equal(after.records.length, before.records.length)
  assert.equal(after.employees.length, before.employees.length)
  assert.equal(
    after.logs.filter((x) => x.action === '录用建档').length,
    before.logs.filter((x) => x.action === '录用建档').length,
  )
  assert.deepEqual(
    after.candidates.find((x) => x.id === c.id),
    c,
  )
  await a.hire(c, 'RC-ROLLBACK', 200)
})

test('一位候选人可多轮面试，上一轮记录保留，未通过则终止预约', async (t) => {
  const { a } = await fixture(t)
  const { id } = await a.candidate(base)
  for (const [clock, result] of [
    ['10:00', '通过'],
    ['11:00', '未通过'],
  ]) {
    const setup = await one(a, id)
    const round = await a.interview({
      candidateId: id,
      version: setup.version,
      starts: day(today, -1) + 'T' + clock,
      duration: 30,
      interviewer: '彭先生',
      location: '视频面试',
    })
    const candidate = await one(a, id)
    await a.interview({
      id: round.id,
      candidateId: id,
      version: candidate.version,
      result,
      feedback: '反馈 ' + clock,
    })
  }
  const d = await a.state()
  const rounds = d.interviews.filter((x) => x.candidateId === id)
  assert.deepEqual(
    rounds.map((x) => x.result),
    ['未通过', '通过'],
  )
  const end = d.candidates.find((x) => x.id === id)
  assert.equal(end.stage, '淘汰')
  await a.interview({ candidateId: id, version: end.version }, 409)
  await a.hire(end, 'RC-OFF', 409)
})
test('重复简历、已在职同名同电话、非法日期和已有关联的岗位保护', async (t) => {
  const { a } = await fixture(t)
  await a.opening({ ...job, slots: 1.25 }, 400)
  await a.opening({ ...job, deadline: '2027-02-29' }, 400)
  const { id: openingId } = await a.opening(job)
  await a.opening(job, 409)
  const row = { ...base, phone: '010-00000000', stage: '录用', openingId }
  const { id } = await a.candidate(row)
  await a.candidate(row, 409)
  const d = await a.state()
  await a.opening({ ...d.openings.find((j) => j.id === openingId), position: '别的岗位' }, 409)
  await a('save', {
    key: 'employees',
    row: {
      code: 'RC-EXIST',
      department: base.department,
      position: base.position,
      name: base.name,
      phone: row.phone,
    },
  })
  await a.hire(await one(a, id), 'RC-REPEAT', 409)
  assert.ok(!(await a.state()).employees.find((e) => e.code === 'RC-REPEAT'))
})
test('招聘分页入口与工作台权限隔离，不把候选人联系方式加载到工作台', async (t) => {
  const { a, client } = await fixture(t)
  const recruiting = 'workspace?page=' + encodeURIComponent('招聘管理')
  const home = 'workspace?page=' + encodeURIComponent('工作台')
  const d = await a(recruiting)
  assert.ok(d.candidates.length > 0 && d.openings.length > 0 && d.interviews.length > 0)
  const summary = await a(home)
  assert.equal(summary.candidates?.length || 0, 0)
  assert.equal(summary.interviews?.length || 0, 0)
  for (const role of ['manager', 'staff']) {
    const person = await client(role)
    await person(recruiting, undefined, 403)
    const page = await person(home)
    for (const key of ['candidates', 'interviews', 'openings']) assert.equal(page[key]?.length || 0, 0)
  }
})
test('岗位面试表在预约时冻结，逐项验证证据，改动不影响既有面试', async (t) => {
  const { a, client } = await fixture(t)
  const guide = [{ label: '岗位能力', question: '请展示一个交接的例子' }]
  const next = [{ label: '后续维度', question: '更新后的问题' }]
  await a.opening({ ...job, guide: [...guide, ...guide] }, 400)
  await a.opening({ ...job, guide: [{ label: '', question: '问题' }] }, 400)
  const { id: openingId } = await a.opening({ ...job, guide })
  const { id } = await a.candidate({ ...base, openingId })
  const row = await one(a, id)
  const slot = {
    candidateId: id,
    version: row.version,
    interviewer: '人事专员',
    starts: day(today, -1) + 'T10:00',
    duration: 45,
    location: '一号会议室',
  }
  const { id: round } = await a.interview(slot)
  const d = await a.state()
  await a.opening({ ...d.openings.find((j) => j.id === openingId), guide: next })
  await a.interview({
    ...slot,
    id: round,
    version: (await one(a, id)).version,
    starts: day(today, -1) + 'T12:00',
  })
  const payload = {
    candidateId: id,
    id: round,
    version: (await one(a, id)).version,
    result: '通过',
    feedback: '匹配',
  }
  await a.interview(payload, 400)
  await a.interview({ ...payload, answers: [{ rating: '未观察', evidence: ' ' }] }, 400)
  await a.interview({ ...payload, answers: [{ rating: '无效评级', evidence: '例子' }] }, 400)
  const answers = [{ rating: '符合', evidence: '说明交接清单与双方确认过程' }]
  await a.interview({ ...payload, guide: next, answers })
  const first = (await a.state()).interviews.find((i) => i.id === round)
  assert.deepEqual(first.guide, guide)
  assert.deepEqual(first.answers, answers)
  const future = await a.interview({ ...slot, version: (await one(a, id)).version, starts: today + 'T14:30' })
  const stored = await a.state()
  assert.deepEqual(stored.interviews.find((i) => i.id === future.id).guide, next)
  assert.ok(!stored.logs.some((x) => x.detail?.includes(answers[0].evidence)))
  const manager = await client('manager')
  assert.ok(!JSON.stringify(await manager.state()).includes(answers[0].evidence))
})
