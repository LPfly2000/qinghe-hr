import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
const path = 'attributes/proposals',
  mine = path + '?scope=mine',
  review = path + '?scope=review'
const item = (id) => path + '/item?id=' + id
const config = (label, opts = {}) => ({
  label,
  kind: 'text',
  section: '工作安排',
  required: false,
  visibility: 'self',
  selfPropose: true,
  ...opts,
})
async function setup(t) {
  const f = await fixture(t)
  const { a, m, s } = await f.roles()
  const add = async (...options) => (await a('attributes/configure', config(...options))).id
  const send = async (id, value, user = s, status = 200) => {
    const field = (await user(mine)).fields.find((x) => x.id === id)
    return user(path + '/submit', { fieldId: id, token: field?.token || '', value }, status)
  }
  const act = async (id, action, u = a, code = 200, comment = '核对工位和个人需求') =>
    u(path + '/decide', { id, action, decision: comment, token: (await u(item(id))).token }, code)
  const current = async (id) => (await a('attributes?employeeId=e12')).fields.find((f) => f.id === id).value
  return { ...f, a, m, s, add, send, act, current }
}
test('扩展资料更正仅本人发起，默认关闭，人事私有不能开放，部门主管也看不到待审内容', async (t) => {
  const { a, m, s, add, send, act, current, db } = await setup(t)
  const denied = await add('档案内分类', { selfPropose: false })
  await a('attributes/configure', config('内部评语', { visibility: 'hr' }), 400)
  await send(denied, '内档', s, 403)
  const fieldId = await add('常用工具', { visibility: 'department' })
  const first = (await s(mine)).fields
  assert.deepEqual(
    first.map((f) => f.id),
    [fieldId],
  )
  const value = '不应传到通知或日志的更正值'
  await s(path + '/submit', { fieldId, value, token: first[0].token, employeeId: 'e11' }, 400)
  const { id } = await send(fieldId, value)
  assert.equal(await current(fieldId), null)
  await send(fieldId, value, s, 409)
  await m(review, undefined, 403)
  await m(item(id), undefined, 404)
  assert.equal((await a(review)).total, 1)
  assert.ok(!JSON.stringify(await a(review)).includes(value))
  assert.ok(!JSON.stringify(await m('attributes?employeeId=e12')).includes(value))
  assert.equal((await a(item(id))).proposed, value)
  await act(id, '通过', s, 403)
  await act(id, '撤回', a, 403)
  await act(id, '退回', a, 400, '')
  await act(id, '通过')
  assert.equal(await current(fieldId), value)
  assert.equal(db.byId('attr_proposals', id).proposed, null)
  assert.equal((await s(item(id))).status, '已通过')
  assert.equal((await s(item(id))).proposed, undefined)
  const raw = ['attr_history', 'notices', 'logs', 'access_reads'].map((name) =>
    db.all('SELECT * FROM ' + name),
  )
  assert.ok(!JSON.stringify(raw).includes(value))
})
test('选项、日期、开关与数字按正式档案规则校验，支持零、否、清空选填，不能清空必填', async (t) => {
  const { s, add, send, act, current } = await setup(t)
  for (const [kind, bad, good] of [
    ['choice', '外区', '南'],
    ['date', '2026-02-30', '2028-02-29'],
    ['boolean', 0, false],
    ['number', '0', 0],
  ]) {
    const required = kind === 'choice'
    const f = await add('字段' + kind, { kind, required, options: required ? ['南', '北'] : [] })
    await send(f, bad, s, 400)
    const { id } = await send(f, good)
    await act(id, '通过')
    assert.equal(await current(f), good)
    await send(f, good, s, 400)
    if (required) await send(f, null, s, 400)
    else {
      const next = await send(f, null)
      await act(next.id, '通过')
      assert.equal(await current(f), null)
    }
  }
})
test('退回、撤回不入档。待核对时关闭字段或管理员先改值会清除申请值，归档再恢复默认禁用', async (t) => {
  const { a, s, add, send, act, current, db } = await setup(t)
  const fieldId = await add('更正条件')
  for (const [action, user] of [
    ['退回', a],
    ['撤回', s],
  ]) {
    const { id } = await send(fieldId, '文本')
    await act(id, action, user)
    assert.equal((await s(item(id))).status, '已' + action)
    assert.equal(db.byId('attr_proposals', id).proposed, null)
    assert.equal(await current(fieldId), null)
  }
  const { id } = await send(fieldId, '新提议')
  const { token } = await a(item(id))
  const entry = await a('attributes?employeeId=e12')
  await a('attributes/update', {
    employeeId: 'e12',
    version: entry.version,
    values: { [fieldId]: '人事已核准' },
  })
  await a(path + '/decide', { id, token, action: '通过', decision: '不应覆盖新值' }, 409)
  assert.equal((await s(item(id))).status, '已失效')
  assert.equal(db.byId('attr_proposals', id).proposed, null)
  const fresh = await send(fieldId, '新内容')
  await a('attributes/archive', { id: fieldId, version: 1, archived: true })
  await a('attributes/archive', { id: fieldId, version: 2, archived: false })
  assert.equal((await s(item(fresh.id))).status, '已失效')
  assert.equal((await s(mine)).fields.length, 0)
  assert.equal(await current(fieldId), '人事已核准')
})
test('离职与账号停用清除未决内容，审批同时操作时仅一次生效', async (t) => {
  const { a, s, db, add, send, current } = await setup(t)
  const f = await add('防并发')
  const { id } = await send(f, '核准值')
  const { token } = await a(item(id))
  const results = await Promise.all(
    ['通过', '退回'].map((action) => a(path + '/decide', { id, token, action, decision: '检查' }, null)),
  )
  assert.deepEqual(results.map((x) => x.status).sort(), [200, 409])
  assert.equal(await current(f), results[0].status === 200 ? '核准值' : null)
  const fresh = await send(f, '等待核对')
  db.run("UPDATE accounts SET disabled=1 WHERE employeeId='e12'")
  assert.equal(db.byId('attr_proposals', fresh.id).proposed, null)
  assert.equal(db.byId('attr_proposals', fresh.id).status, '已失效')
  db.run("UPDATE accounts SET disabled=0 WHERE employeeId='e12'")
  const again = await send(f, '离职前')
  db.run("UPDATE employees SET status='离职' WHERE id='e12'")
  assert.equal(db.byId('attr_proposals', again.id).proposed, null)
  assert.equal(db.byId('attr_proposals', again.id).status, '已失效')
})
