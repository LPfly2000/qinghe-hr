// Independent API journeys on a disposable empty tenant. Nothing writes to a configured database.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from '../tests/fixture.mjs'
import { day } from '../server/db.js'

const requests = 'attributes/proposals'
const mine = requests + '?scope=mine'
const profile = (id) => 'attributes?employeeId=' + id
const item = (u, id) => u(requests + '/item?id=' + id)
const submit = async (u, fieldId, value) => {
  const field = (await u(mine)).fields.find((f) => f.id === fieldId)
  assert.ok(field && !field.pending)
  return (await u(requests + '/submit', { fieldId, value, token: field.token })).id
}
const approve = (u, { id, token }, status) =>
  u(requests + '/decide', { id, token, action: '通过', decision: '已与部门登记核实' }, status)
const base = {
  section: '办公安排',
  label: '工位编号',
  kind: 'text',
  visibility: 'department',
  required: false,
  selfPropose: true,
}
async function tenant(t) {
  const f = await fixture(t, { demo: false, password: randomUUID() })
  const a = await f.login()
  for (const name of ['一楼', '二楼']) await a.save('departments', { name, head: '值班人员' })
  async function add(code, role = 'staff', department = '一楼') {
    const { id } = await a.save('employees', {
      name: '职员' + code,
      code,
      department,
      position: '跟单员',
      hireDate: day(f.today, -50),
      salary: 4500,
      shiftId: 'day',
    })
    const password = randomUUID()
    await a('account', { username: code, employeeId: id, password, role })
    const login = () => f.login(code, password)
    return { id, u: await login(), login }
  }
  const set = async (patch = {}) => (await a('attributes/configure', { ...base, ...patch })).id
  const write = async (employeeId, values) =>
    a('attributes/update', { employeeId, values, version: (await a(profile(employeeId))).version })
  async function connector(username, employeeId) {
    const { token } = await a('keys', {
      name: '工位映射',
      username,
      expires: day(f.today, 5),
      scopes: ['attributes:read'],
    })
    return async () => {
      const result = await fetch(f.root + '/api/v1/attributes?employeeId=' + employeeId, {
        headers: { Authorization: 'Bearer ' + token },
      })
      assert.ok(result.ok)
      const page = await result.json()
      return page.data.map((x) => x.value)
    }
  }
  return { a, add, set, write, connector }
}

test('档案更正 · 部门调动使旧核对失效，预填值不进入主管接口或导出，新主管只获取已确认的档案', async (t) => {
  const { a, add, set, write, connector } = await tenant(t)
  const { id, u } = await add('line01')
  await add('lead01', 'manager')
  await add('lead02', 'manager', '二楼')
  const before = await connector('lead01', id),
    after = await connector('lead02', id)
  const field = await set({ external: true })
  await write(id, { [field]: '旧位置' })
  const proposal = await submit(u, field, '新位置')
  const stale = await item(a, proposal)
  const exported = async () =>
    (await a('attributes/export', {})).entries.find((e) => e.id === id).values[field]
  assert.deepEqual(await before(), ['旧位置'])
  assert.deepEqual(await after(), [])
  assert.equal(await exported(), '旧位置')
  await a.save('employees', { ...(await a('profile?id=' + id)).employee, department: '二楼' })
  await approve(a, stale, 409)
  assert.deepEqual(await before(), [])
  assert.deepEqual(await after(), ['旧位置'])
  const next = await item(a, proposal)
  assert.equal(next.department, '二楼')
  assert.equal(next.proposed, '新位置')
  await approve(a, next)
  assert.deepEqual(await before(), [])
  assert.deepEqual(await after(), ['新位置'])
  assert.equal(await exported(), '新位置')
})

test('档案更正 · 人事直接编辑与独立核对并行，只产生一次变更，另一字段的在途申请仍可处理', async (t) => {
  const { a, add, set } = await tenant(t)
  const { id, u } = await add('line01')
  const { u: other } = await add('backup', 'admin')
  const first = await set(),
    second = await set({ label: '储物柜编号' })
  const p = await submit(u, first, '员工核对位置')
  const q = await submit(u, second, '柜号甲')
  const { version } = await a(profile(id))
  const review = await item(other, p)
  const [changed, confirmed] = await Promise.all([
    a('attributes/update', { employeeId: id, version, values: { [first]: '人事复查位置' } }, null),
    approve(other, review, null),
  ])
  assert.deepEqual([changed.status, confirmed.status].sort(), [200, 409])
  const accepted = confirmed.status === 200
  const result = await item(u, p)
  assert.equal(result.status, accepted ? '已通过' : '已失效')
  assert.ok(!('proposed' in result))
  const current = await a(profile(id))
  assert.equal(current.history.length, 1)
  assert.equal(current.fields.find((f) => f.id === first).value, accepted ? '员工核对位置' : '人事复查位置')
  const next = await item(other, q)
  assert.equal(next.status, '待核对')
  await approve(other, next)
  const all = await a(profile(id))
  assert.equal(all.history.length, 2)
  assert.equal(all.fields.find((f) => f.id === second).value, '柜号甲')
  assert.doesNotMatch(JSON.stringify(all.history), /员工核对位置|人事复查位置|柜号甲/)
})

test('档案更正 · 管理员本人申请后独立核对人紧急停用，补充新管理员后接手，旧核对凭据无法复用', async (t) => {
  const { a, add, set } = await tenant(t)
  const { u: second } = await add('backup', 'admin')
  const replacement = await add('relief')
  const field = await set()
  const p = await submit(a, field, '新任工位')
  const old = await item(second, p)
  await a('disable', { username: 'backup', disabled: true })
  await approve(second, old, 401)
  const gap = await a(mine)
  assert.equal(gap.canSubmit, false)
  assert.equal(gap.items.find((r) => r.id === p).status, '待核对')
  await a('manageAccount', { username: 'relief', role: 'admin' })
  const newHR = await replacement.login()
  const queue = await newHR(requests + '?scope=review&status=待核对')
  assert.deepEqual(
    queue.items.map((x) => x.id),
    [p],
  )
  await approve(newHR, old, 409)
  await approve(newHR, await item(newHR, p))
  assert.equal((await a(mine)).fields.find((x) => x.id === field).value, '新任工位')
})

test('档案更正 · 归档后恢复并重新开放单选，老选项留档，改名或重新加回选项均不复活旧申请', async (t) => {
  const { a, add, set, write } = await tenant(t)
  const { id, u } = await add('line01')
  const initial = { kind: 'choice', label: '班车站点', options: ['中心站', '西站'] }
  const field = await set(initial)
  await write(id, { [field]: '中心站' })
  const p = await submit(u, field, '西站')
  const stale = await item(a, p)
  await a('attributes/archive', { id: field, version: 1, archived: true })
  await a('attributes/archive', { id: field, version: 2, archived: false })
  assert.equal((await u(mine)).fields.length, 0)
  await set({ ...initial, id: field, version: 3, label: '通勤站点', options: ['北站'] })
  await set({ ...initial, id: field, version: 4, label: '通勤站点', options: ['北站', '西站'] })
  const old = await item(u, p)
  assert.equal(old.status, '已失效')
  assert.equal(old.field, '原字段已变更')
  assert.ok(!('proposed' in old))
  const current = (await u(mine)).fields.find((x) => x.id === field)
  assert.equal(current.retired, true)
  assert.equal(current.value, '中心站')
  const retry = await submit(u, field, '西站')
  await approve(a, stale, 409)
  await approve(a, await item(a, retry))
  const next = (await u(profile(id))).fields.find((x) => x.id === field)
  assert.equal(next.retired, false)
  assert.equal(next.value, '西站')
})

test('档案更正 · 两个窗口保留的旧稿不能在撤回或退回后重建待核对项，重新打开后可以再申请', async (t) => {
  const { a, add, set } = await tenant(t)
  const { u, login } = await add('line01')
  const other = await login()
  const fieldId = await set()
  const draft = async (account) => ({
    fieldId,
    value: '新位置',
    token: (await account(mine)).fields.find((x) => x.id === fieldId).token,
  })
  for (const action of ['撤回', '退回']) {
    const old = await draft(other)
    const { id } = await u(requests + '/submit', await draft(u))
    const reviewer = action === '撤回' ? u : a
    const { token } = await item(reviewer, id)
    await reviewer(requests + '/decide', {
      id,
      token,
      action,
      decision: action === '退回' ? '请补充部门确认' : '',
    })
    await other(requests + '/submit', old, 409)
    const history = await other(mine)
    assert.equal(history.items.filter((x) => x.status === '待核对').length, 0)
    assert.equal(history.fields.find((x) => x.id === fieldId).value, null)
  }
  const fresh = await other(requests + '/submit', await draft(other))
  await approve(a, await item(a, fresh.id))
  const history = await u(mine)
  assert.deepEqual(
    history.items.map((x) => x.status),
    ['已通过', '已退回', '已撤回'],
  )
  assert.equal(history.fields.find((x) => x.id === fieldId).value, '新位置')
})
