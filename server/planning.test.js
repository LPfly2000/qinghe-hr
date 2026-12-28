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
import { applyPlanning } from './planning.js'
const body = {
  departmentId: 'd2',
  employeeId: 'e11',
  position: '计划岗位 QA',
  due: day(today, 30),
  slots: 1,
  budget: '7854.37',
  kind: '新增',
  detail: '测试用人需求',
}
const token = (r) => ({ id: r.id, version: r.version })
const detail = async (a, x) => a('planning/detail?id=' + x.id)
const start = (a, x, b = {}, status) =>
  a('planning/start', { ...token(x), confirmed: true, reason: '人力经营会议通过', ...b }, status)
async function setup(t, capacity = 1) {
  const { db, a, client } = await fixture(t)
  const unit = async () => (await a('organization')).units.find((x) => x.id === 'd2')
  async function limit(n, extra = {}) {
    const d = await unit()
    await a('organization', { ...d, capacity: n == null ? null : d.count + n, ...extra })
  }
  await limit(capacity)
  const save = (b = {}, status) => a('planning/save', { ...body, ...b }, status)
  const x = await save()
  const launch = async () => (await start(a, x)).openingId
  const apply = async (id, name = '未来员工', stage = '录用', status = 200) => {
    const r = await a.candidate(
      { openingId: id, name, stage, department: '生产部', position: body.position },
      status,
    )
    return r.id ? db.byId('candidates', r.id) : r
  }
  const change = (r, b = {}, status) =>
    a(
      'planning/change',
      {
        ...token(r),
        slots: r.slots,
        employeeId: r.employeeId,
        budget: r.budget,
        due: r.due,
        reason: '管理会变更',
        ...b,
      },
      status,
    )
  return { db, a, client, unit, limit, save, x, launch, apply, change }
}
test('需求、预算、到岗名单只属于管理员，旧通道不能覆盖接管需求，每次办理验证版本', async (t) => {
  const { a, client, db, x, launch, save } = await setup(t)
  for (const u of [await client('manager'), await client('staff')]) {
    await u('planning', undefined, 403)
    await detailDenied(u, x)
    await u('planning/save', body, 403)
    await start(u, x, {}, 403)
    await u('record', { ...body, app: 'plan' }, 403)
    const s = await u.state()
    assert.doesNotMatch(JSON.stringify(s), /计划岗位 QA|测试用人需求|7854\.37/)
  }
  for (const params of [
    { slots: 0 },
    { slots: 501 },
    { budget: 0.004 },
    { kind: '其他' },
    { due: '2025-02-29' },
    { status: '已到岗' },
  ])
    await save(params, 400)
  await a('record', { app: 'plan', ...body, ...token(x), status: '已到岗' }, 409)
  await start(a, x, { confirmed: false }, 400)
  const id = await launch()
  await start(a, x, {}, 409)
  await a.opening({ ...db.byId('recruitment_jobs', id), slots: 2 }, 409)
  await a.opening({ ...db.byId('recruitment_jobs', id), position: '新岗位' }, 409)
  await a.opening({ ...db.byId('recruitment_jobs', id), state: '已关闭' }, 409)
  assert.equal((await detail(a, x)).row.budget, 7854.37)
})
const detailDenied = (u, x) => u('planning/detail?id=' + x.id, undefined, 403)
test('部门改名保留稳定关联，进行中的计划预留与其他申请不重复使用编制', async (t) => {
  const { db, a, limit, x, save, launch, unit } = await setup(t)
  const y = await save({ position: '第二个计划岗位' })
  const id = await launch()
  assert.equal((await unit()).available, 0)
  await start(a, y, {}, 409)
  await limit(2, { name: '新生产部', plans: [] })
  assert.equal((await detail(a, x)).row.department, '新生产部')
  assert.equal(db.byId('recruitment_jobs', id).department, '新生产部')
  assert.equal(db.byId('organization_plan_links', x.id).departmentId, 'd2')
  await start(a, y, {}, 409)
  assert.equal(db.byId('extensions', x.id).title, '新生产部 · ' + body.position)
  await start(a, (await detail(a, y)).row)
  assert.equal((await unit()).held, 2)
  assert.equal((await unit()).available, 0)
})
test('并发抢末位录用、取消录用后释放、过编拒绝建档与事务回滚，到岗后完成且不因离职复开', async (t) => {
  const { db, a, x, launch, apply, limit, unit } = await setup(t)
  const id = await launch()
  const x1 = await apply(id, '第一', '初筛'),
    x2 = await apply(id, '第二', '初筛')
  const results = await Promise.all(
    [x1, x2].map((c) => a.candidate({ ...c, stage: '录用', openingId: id }, null)),
  )
  assert.deepEqual(results.sort(), [200, 409])
  const win = db.one(
    "SELECT c.* FROM candidates c JOIN recruitment_profiles p ON c.id=p.id WHERE p.openingId=? AND c.stage='录用'",
    id,
  )
  await a.candidate({ ...win, openingId: '' }, 409)
  await a.candidate({ ...win, stage: '淘汰', openingId: id })
  const c = await apply(id, '第三')
  await limit(0)
  await a.hire(c, 'PLAN001', 409)
  assert.equal(db.one("SELECT id FROM employees WHERE code='PLAN001'"), undefined)
  assert.equal(db.one('SELECT count(*) n FROM hiring_arrivals').n, 0)
  await limit(1)
  await a.hire(c, 'PLAN001')
  const info = await detail(a, x)
  assert.equal(info.row.status, '已到岗')
  assert.equal(info.row.arrived, 1)
  assert.equal(info.row.offers, 0)
  assert.equal(db.byId('recruitment_jobs', id).state, '已关闭')
  assert.equal((await unit()).available, 0)
  const e = db.one("SELECT * FROM employees WHERE code='PLAN001'")
  assert.equal(db.one("SELECT count(*) n FROM extensions WHERE employeeId=? AND app='onboard'", e.id).n, 3)
  db.run("UPDATE employees SET status='离职' WHERE id=?", e.id)
  assert.equal((await detail(a, x)).row.status, '已到岗')
  assert.equal((await unit()).available, 1)
})
test('预入职先按档案占位、到日才确认、跨天任务可重入', async (t) => {
  const { db, a, x, launch, apply, unit } = await setup(t)
  const id = await launch()
  const c = await apply(id)
  await a.hire(c, 'PRE001', 200, { hireDate: day(today, 2) })
  let info = await detail(a, x)
  assert.equal(info.row.status, '招募中')
  assert.equal(info.row.hired, 1)
  assert.equal(info.row.arrived, 0)
  assert.equal(info.row.remaining, 0)
  assert.equal((await unit()).future, 1)
  assert.equal((await unit()).held, 0)
  assert.equal((await unit()).available, 0)
  await a('planning/cancel', { ...token(info.row), reason: '提前结束' }, 409)
  db.run("UPDATE employees SET hireDate=? WHERE code='PRE001'", today)
  applyPlanning(db)
  applyPlanning(db)
  info = await detail(a, x)
  assert.equal(info.row.status, '已到岗')
  assert.equal(info.events.filter((x) => x.action === '按入职日确认到岗').length, 1)
})
test('调整、取消、暂停、历史未绑定岗位和旧记录处理', async (t) => {
  const { db, a, x, launch, apply, limit, unit, change } = await setup(t, 0)
  await start(a, x, {}, 409)
  await limit(null)
  const id = await launch()
  await a.opening({ ...db.byId('recruitment_jobs', id), state: '已暂停' })
  await apply(id, '不应加入', '录用', 409)
  await a.opening({ ...db.byId('recruitment_jobs', id), state: '招聘中' })
  await change((await detail(a, x)).row, { slots: 2 })
  await apply(id, '录用一')
  await apply(id, '录用二')
  const r = (await detail(a, x)).row
  await change(r, { slots: 1 }, 409)
  await a('planning/cancel', { ...token(r), reason: '取消' }, 409)
  const legacy = await a('record', { ...body, title: '原采购需求', app: 'plan', status: '招募中' })
  const before = (await detail(a, legacy)).row
  assert.equal(before.managed, false)
  await a('planning/save', { ...body, ...token(before), position: '采购QA' })
  assert.equal((await detail(a, legacy)).row.status, '待评估')
  const n = await a.opening({
    department: '生产部',
    position: '采购QA',
    owner: '原经办人',
    deadline: body.due,
    slots: 1,
  })
  const latest = (await detail(a, legacy)).row
  await start(a, latest, {}, 409)
  await start(a, latest, { openingId: n.id, openingVersion: 1 })
  const adopted = (await detail(a, legacy)).row
  await a('planning/cancel', { ...token(adopted), reason: '项目关闭' })
  assert.equal(db.byId('recruitment_jobs', n.id).state, '已关闭')
  assert.equal((await unit()).held, 2)
})
test('真实手工建档占用编制，岗位保留原客户入口但不得绕开关联招聘的录用与最终建档', async (t) => {
  const { db, a, x, launch, apply, limit, unit } = await setup(t)
  const unbound = { name: '未绑定', department: '生产部', position: body.position, stage: '录用' }
  const original = await a.candidate(unbound)
  const id = await launch()
  await a.candidate({ ...unbound, name: '第二人' }, 409)
  await a.hire(db.byId('candidates', original.id), 'HC001', 409)
  await a('save', {
    key: 'employees',
    row: { code: 'HC002', name: '直接入职', status: '试用', department: '生产部', position: body.position },
  })
  assert.equal((await unit()).available, -1)
  await apply(id, '新候选人', '录用', 409)
  await limit(1)
  const c = await apply(id, '新候选人')
  await a.hire(c, 'HC003')
  assert.equal((await detail(a, x)).row.status, '已到岗')
})
test('管理员更正实际入职日期会暂停已完成的需求并在日期恢复后再次关闭', async (t) => {
  const { db, a, x, launch, apply, unit } = await setup(t)
  const id = await launch()
  const c = await apply(id)
  await a.hire(c, 'CH001')
  const change = async (hireDate) => {
    const e = db.one("SELECT * FROM employees WHERE code='CH001'")
    return a('save', { key: 'employees', row: { ...e, hireDate } })
  }
  await change(day(today, 5))
  assert.equal((await detail(a, x)).row.status, '招募中')
  assert.equal((await unit()).future, 1)
  assert.equal(db.byId('recruitment_jobs', id).state, '已暂停')
  await change(today)
  assert.equal((await detail(a, x)).row.status, '已到岗')
  assert.equal((await unit()).future, 0)
  assert.equal(db.byId('recruitment_jobs', id).state, '已关闭')
})
test('预约未结束不可取消，已取消岗位不能重开、转为独立岗位或继续面试', async (t) => {
  const { db, a, x, launch, apply } = await setup(t)
  const id = await launch()
  const c = await apply(id, '面试中', '初筛')
  const invite = {
    candidateId: c.id,
    version: c.version,
    starts: day(today, 1) + 'T09:30',
    duration: 30,
    interviewer: '编制面试官',
    location: '办公室',
  }
  const meeting = await a.interview(invite)
  const cancel = () => ({ ...token(db.byId('extensions', x.id)), reason: '工作调整' })
  await a('planning/cancel', cancel(), 409)
  await a.interview({
    ...invite,
    id: meeting.id,
    result: '取消',
    version: db.byId('candidates', c.id).version,
  })
  await a('planning/cancel', cancel())
  await a.interview({ ...invite, version: db.byId('candidates', c.id).version }, 409)
  await a.opening({ ...db.byId('recruitment_jobs', id), state: '招聘中' }, 409)
  assert.equal(db.byId('recruitment_jobs', id).state, '已关闭')
  assert.equal((await detail(a, x)).row.status, '已取消')
})
