import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'

test('手机本人服务按类别分页，历史入口、权限及重复提交规则兼容', async (t) => {
  const { db, roles } = await fixture(t)
  const { a, m, s } = await roles()
  const request = { action: 'ticket', title: '福利核对测试', message: '演示工单的正文' }
  const x = await s('service', request)
  await s('service', request, 409)
  const y = await s('service', { ...request, title: '福利核对测试二' })
  const phone = await s('service', {
    action: 'phone',
    phone: '13500001111',
    version: db.byId('employees', 'e12').version,
  })
  const original = await s('service/inbox')
  assert.equal(original.canSubmit, undefined)
  assert.ok(original.rows.some((r) => r.id === phone.id))
  const first = await s('service/inbox?kind=request&search=福利核对测试&pageSize=1')
  const second = await s('service/inbox?kind=request&search=福利核对测试&pageSize=1&page=2')
  assert.equal(first.canSubmit, true)
  assert.equal(first.count, 2)
  assert.deepEqual([first.rows[0].id, second.rows[0].id].sort(), [x.id, y.id].sort())
  const changes = await s('service/inbox?kind=phone')
  assert.equal(changes.canSubmit, true)
  assert.deepEqual(
    changes.rows.map((r) => r.id),
    [phone.id],
  )
  assert.equal((await s('service/item?kind=request&id=' + x.id)).detail, request.message)
  assert.equal((await s('service/item?kind=phone&id=' + phone.id)).own, true)
  assert.equal((await a('service/inbox?kind=request')).canSubmit, false)
  for (const who of [a, m]) {
    await who('service/item?kind=request&id=' + x.id, undefined, 403)
    await who('service/item?kind=phone&id=' + phone.id, undefined, 403)
  }
  await a('service/inbox?scope=hr&kind=request', undefined, 400)
  await s('service/inbox?kind=request&kind=phone', undefined, 400)
  await s('service/inbox?kind=bad', undefined, 400)
  await s('service/item?kind=phone&id=' + x.id, undefined, 403)
  await s('service/item?kind=request&id=' + phone.id, undefined, 403)
  const regular = await a('service/item?id=' + x.id)
  assert.equal(regular.own, false)
  await a('service', { action: 'answer', id: x.id, version: regular.version, message: '已核实，详见公告' })
  const replied = await s('service/item?kind=request&id=' + x.id)
  assert.equal(replied.reply, '已核实，详见公告')
  const follow = { action: 'ask', id: x.id, version: replied.version, message: '请补充日期' }
  await s('service', follow)
  await s('service', follow, 409)
  const updated = await s('service/item?kind=request&id=' + x.id)
  assert.equal(updated.events.at(-1).message, follow.message)
  await s('service', { action: 'close', id: x.id, version: updated.version })
  assert.equal((await s('service/inbox?kind=request&pending=1&search=福利核对测试')).count, 1)
})

test('手机制度只查本人生效版本，管理员也看不到草稿、撤回版本和管理轨迹', async (t) => {
  const { login, today } = await fixture(t, { demo: false })
  const a = await login()
  const draft = await a('policies/draft', {
    title: '协作安排',
    category: '日常协作',
    summary: '移交清单',
    content: '交班前核对交接清单。',
    audience: 'company',
    effectiveOn: today,
  })
  const path = 'policies/detail?mine=1&id=' + draft.id
  await a(path, undefined, 404)
  await a('policies?mine=1&view=manage', undefined, 403)
  assert.equal((await a('policies?view=manage')).total, 1)
  await a('policies?mine=0', undefined, 400)
  const published = await a('policies/publish', { ...draft, confirmed: true })
  const data = await a(path)
  assert.equal(data.item.mine, true)
  assert.equal(data.events, undefined)
  assert.equal(data.history, undefined)
  assert.equal((await a('policies?mine=1&view=pending')).total, 1)
  const payload = { id: draft.id, version: published.version, confirmed: true }
  assert.equal((await a('policies/acknowledge', payload)).duplicate, false)
  assert.equal((await a('policies/acknowledge', payload)).duplicate, true)
  assert.equal((await a('policies?mine=1&view=pending')).total, 0)
  assert.ok((await a(path)).item.acknowledgedAt)
  await a('policies/withdraw', { ...published, reason: '修订安排' })
  await a(path, undefined, 404)
})

test('手机调研只显示本人邀请，不发送管理报表，拒绝重复作答', async (t) => {
  const { db, roles, today } = await fixture(t)
  const { a, m, s } = await roles()
  for (let n = 13; n <= 15; n++)
    db.run(
      "INSERT INTO accounts(username,employeeId,role,hash) SELECT ?,?,'staff',hash FROM accounts WHERE username='staff'",
      'test' + n,
      'e' + n,
    )
  async function publish(unit, items) {
    const { token } = (await a('surveys/options')).groups.find((r) => r.id === unit)
    return (
      await a('surveys/publish', { title: '工作体验', unit, items, threshold: 5, deadline: today, token })
    ).id
  }
  const team = await publish('d2', ['roles', 'support'])
  const all = await publish('', ['recognition'])
  assert.deepEqual(
    (await a('surveys?mine=1')).rows.map((r) => r.id),
    [all],
  )
  assert.equal((await a('surveys')).rows.length, 2)
  const path = 'surveys/detail?mine=1&id='
  await a(path + team, undefined, 403)
  await s('surveys?mine=0', undefined, 400)
  await m('surveys?mine=1&mine=1', undefined, 400)
  for (const [who, id] of [
    [a, all],
    [m, team],
    [s, team],
  ]) {
    const response = await who(path + id)
    assert.equal(response.mine, true)
    assert.equal(response.report, false)
    assert.equal(response.total, undefined)
    assert.equal(response.canAnswer, true)
  }
  const body = { id: team, values: [0, 4] }
  await s('surveys/answer', body)
  await s('surveys/answer', body, 409)
  const answered = await s(path + team)
  assert.equal(answered.answered, true)
  assert.equal(answered.values, undefined)
  assert.equal(!!answered.canAnswer, false)
  await a('surveys/close', { id: team, version: 1 })
  assert.equal((await m(path + team)).means, undefined)
  assert.equal((await m('surveys/detail?id=' + team)).report, true)
})
