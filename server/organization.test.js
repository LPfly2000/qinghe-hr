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
      org: (body, status) => request('organization', body, status),
      date: (d, status) => request('organization?date=' + d, undefined, status),
    })
  }
  const a = await client('admin'),
    m = demo && (await client('manager')),
    s = demo && (await client('staff'))
  return { a, m, s, db, client }
}
import { activeRosterOn } from './organization.js'
const get = async (a, id) => (await a.org()).units.find((x) => x.id === id)
const today = now().slice(0, 10),
  yesterday = day(today, -1)
test('组织树与主管范围隔离，不显示其他部门、编制或招聘详情', async (t) => {
  const { a, m, s, db, client } = await fixture(t)
  await (await client(null)).org(undefined, 401)
  await s.org(undefined, 403)
  const production = await get(a, 'd2')
  await a.org({ ...production, parentId: 'd1', capacity: 48, headId: 'e11' })
  const data = await m.org()
  assert.equal(data.units.length, 1)
  const dep = data.units[0]
  assert.equal(dep.parentId, null)
  assert.equal(dep.capacity, null)
  assert.equal(dep.headId, 'e11')
  assert.equal(
    dep.count,
    db.one("SELECT count(*) AS n FROM employees WHERE department='生产部' AND status<>'离职'").n,
  )
  assert.ok(data.people.every((p) => p.department === '生产部' && !('phone' in p) && !('salary' in p)))
  assert.equal(data.openings.length + data.plans.length, 0)
  await m.date(yesterday, 403)
  await m.org({ name: '新部门' }, 403)
  const workspace = await m('workspace?page=' + encodeURIComponent('组织架构'))
  assert.deepEqual(
    workspace.departments.map((x) => x.name),
    ['生产部'],
  )
})
test('多层部门、移动与回路保护，旧版本不可覆盖', async (t) => {
  const { a } = await fixture(t)
  const first = await get(a, 'd1')
  const { id } = await a.org({ name: '直营', parentId: first.id, capacity: 0 })
  const { id: sub } = await a.org({ name: '子组', parentId: id })
  await a.org({ ...first, parentId: sub }, 409)
  await a.org({ ...first, parentId: first.id }, 409)
  await a.org({ ...first, parentId: 'missing' }, 400)
  await a.org({ ...first, capacity: 1.5 }, 400)
  await a.org({ ...first, capacity: 3 })
  await a.org({ ...first, capacity: 4 }, 409)
  await a.org({ ...(await get(a, sub)), parentId: null })
  await a.org({ ...(await get(a, first.id)), parentId: sub })
  assert.equal((await get(a, id)).gap, 0)
  assert.equal((await get(a, sub)).gap, null)
  assert.equal((await get(a, first.id)).gap, 3 - first.count)
})
test('负责人绑定、改名联动、旧入口防覆盖、调任和离职自动解绑', async (t) => {
  const { a, db } = await fixture(t)
  const old = await get(a, 'd2')
  await a.org({ ...old, headId: 'e1' }, 409)
  await a.org({ ...old, headId: 'e11' })
  const bound = await get(a, 'd2')
  await a('save', { key: 'departments', row: { ...bound, head: '另有他人' } }, 409)
  await a.org({ ...bound, name: '制造部' })
  assert.equal((await get(a, 'd2')).headId, 'e11')
  assert.equal(db.byId('employees', 'e11').department, '制造部')
  db.run("UPDATE employees SET name='部门负责人测试' WHERE id='e11'")
  assert.equal(db.byId('departments', 'd2').head, '部门负责人测试')
  db.run("UPDATE employees SET department='财务部' WHERE id='e11'")
  assert.equal((await get(a, 'd2')).headId, null)
  assert.equal(db.byId('departments', 'd2').head, '')
  await a.org({ ...(await get(a, 'd2')), headId: 'e12' })
  db.run("UPDATE employees SET status='离职' WHERE id='e12'")
  assert.equal((await get(a, 'd2')).headId, null)
})
test('历史日按最后生效记录查询，早期缺数据不倒推，空日期、未来和假日期拒绝', async (t) => {
  const { a, db } = await fixture(t)
  const before = await a.date(yesterday)
  assert.equal(before.unknown, db.one('SELECT COUNT(*) AS n FROM employees').n)
  assert.equal(before.people.length, 0)
  const add = (id, department, status = '正式') =>
    db.put('employee_changes', {
      id,
      employeeId: 'e11',
      requestId: null,
      actor: '测试',
      action: '调岗',
      before: null,
      after: JSON.stringify({
        department,
        status,
        position: '工程岗',
        hireDate: day(today, -60),
        code: 'QA',
      }),
      effectiveDate: yesterday,
      createdAt: now(),
    })
  add('t1', '采购组')
  add('t2', '质检组')
  const data = await a.date(yesterday)
  assert.equal(data.units[0].name, '质检组')
  assert.equal(data.people.length, 1)
  assert.equal(activeRosterOn(db, yesterday).people[0].department, '质检组')
  add('t3', '质检组', '离职')
  assert.equal((await a.date(yesterday)).people.length, 0)
  for (const d of ['2023-02-29', 'abc', '', day(today, 1)]) await a.date(d, 400)
})
test('编制需求显式关联不重复记编，岗位分布与招聘名额独立', async (t) => {
  const { a, db } = await fixture(t)
  await a('record', {
    app: 'plan',
    employeeId: 'e11',
    title: '装配增员',
    status: '待评估',
    due: day(today, 10),
    slots: 5,
    budget: 10000,
  })
  const plan = (await a.org()).plans.find((p) => p.title === '装配增员')
  const d = await get(a, 'd2')
  await a.org({ ...d, plans: [plan.id], capacity: d.count + 2 })
  const after = await get(a, 'd2')
  assert.equal(after.gap, 2)
  assert.equal(
    after.count,
    after.positions.reduce((n, p) => n + p.count, 0),
  )
  assert.equal(
    after.recruiting,
    (await a.org()).openings.filter((x) => x.department === d.name).reduce((n, x) => n + x.remaining, 0),
  )
  await a.org({ ...(await get(a, 'd1')), plans: [plan.id] }, 409)
  assert.equal(db.byId('organization_plan_links', plan.id).departmentId, 'd2')
  await a.org({ ...after, plans: [] })
  assert.equal(db.byId('organization_plan_links', plan.id), undefined)
})
test('新企业与旧部门入口保持兼容，历史组织单列，改名不影响有效绑定', async (t) => {
  const { a, db } = await fixture(t, false)
  assert.equal((await a.org()).people.length, 1)
  await a('save', { key: 'departments', row: { name: '新部门', head: '文字负责人' } })
  assert.equal((await a.org()).units.length, 2)
  const first = await get(a, 'd1')
  await a.org({ ...first, headId: (await a.org()).people[0].id })
  await a('save', { key: 'departments', row: { id: 'd1', name: '行政中心' } })
  assert.ok((await get(a, 'd1')).headId)
  db.run('UPDATE organization_baseline SET recorded=?', yesterday)
  db.run('UPDATE organization_events SET recorded=? WHERE id=1', yesterday)
  assert.equal((await a.date(yesterday)).units[0].name, '管理部')
  assert.equal((await a.date(yesterday)).units[0].count, 0)
  db.run("UPDATE organization_baseline SET snapshot=json_set(snapshot,'$.hireDate',?)", yesterday)
  assert.equal((await a.date(yesterday)).units[0].count, 1)
})
test('部门同日改名后新部门复用原名，历史归属以稳定部门编号为准', async (t) => {
  const { a, db } = await fixture(t)
  const d = await get(a, 'd2')
  await a.org({ ...d, name: '制造组' })
  const { id } = await a.org({ name: '生产部' })
  db.put('employee_changes', {
    id: 'reenact',
    employeeId: 'e12',
    requestId: null,
    actor: '测试',
    action: '调岗',
    before: null,
    after: JSON.stringify({
      department: '生产部',
      status: '正式',
      position: '技术员',
      hireDate: day(today, -60),
      code: 'QA',
    }),
    effectiveDate: yesterday,
    createdAt: now(),
  })
  db.run('UPDATE organization_events SET recorded=?', yesterday)
  db.run('UPDATE organization_renames SET recorded=?', yesterday)
  db.run('UPDATE organization_baseline SET recorded=?', yesterday)
  const h = await a.date(yesterday)
  assert.equal(h.units.find((x) => x.id === id).count, 1)
  assert.equal(h.people.find((x) => x.id === 'e12').department, '生产部')
  assert.equal(h.people.find((x) => x.id === 'e11').department, '制造组')
})
