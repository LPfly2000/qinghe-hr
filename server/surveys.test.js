import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from '../tests/fixture.mjs'
import { day } from './db.js'
const options = async (a) => (await a('surveys/options')).groups
const detail = (u, id, status) => u('surveys/detail?id=' + id, undefined, status)
const command = (a, id, operation, version = 1, extra = {}, status) =>
  a('surveys/' + operation, { id, version, ...extra }, status)
const answer = (u, id, values = [3, 4], status) => u('surveys/answer', { id, values }, status)
async function prepare(t, n = 3) {
  const { db, today, login, roles } = await fixture(t)
  const { s, m, a } = await roles()
  const add = (i) =>
    db.run(
      "INSERT INTO accounts(username,employeeId,role,hash) SELECT ?,?,'staff',hash FROM accounts WHERE username='staff'",
      'peer' + i,
      'e' + i,
    )
  for (let i = 13; i < 13 + n; i++) add(i)
  const peers = async () => [
    m,
    s,
    ...(await Promise.all(Array.from({ length: 3 }, (_, i) => login('peer' + (13 + i))))),
  ]
  const draft = async (unit = 'd2') => ({
    unit,
    threshold: 5,
    deadline: day(today, 3),
    title: '协作反馈',
    items: ['roles', 'support'],
    token: (await options(a)).find((g) => g.id === unit).token,
  })
  const publish = async (unit, extra = {}) =>
    (await a('surveys/publish', { ...(await draft(unit)), ...extra })).id
  return { db, a, m, s, peers, draft, add, publish, today, login }
}
test('独立企业单账号与演示账号不足五人均不可绕过门槛', async (t) => {
  const { login, today } = await fixture(t, { demo: false })
  const one = await login()
  const [group] = await options(one)
  assert.equal(group.total, 1)
  const message = await one(
    'surveys/publish',
    { unit: '', threshold: 5, deadline: today, title: '体验', items: ['support'], token: group.token },
    409,
  )
  assert.match(message.error, /只有 1 个可参与账号/)
  const { a, draft } = await prepare(t, 0)
  const body = await draft('')
  await a('surveys/publish', body, 409)
  await a('surveys/publish', { ...body, threshold: 3 }, 400)
})
test('严格白名单、权限、日期和发布名单变化校验，不能自行点选员工', async (t) => {
  const { a, m, s, draft, db, today, add } = await prepare(t)
  const body = await draft()
  await m('surveys/options', undefined, 403)
  await s('surveys/publish', body, 403)
  for (const bad of [
    { title: '  ' },
    { employeeIds: ['e12'] },
    { threshold: 4 },
    { items: [] },
    { items: ['roles', 'roles'] },
    { items: ['__proto__'] },
    { items: ['名字'] },
    { deadline: day(today, 91) },
    { deadline: day(today, -1) },
    { deadline: '2026-02-30' },
  ])
    await a('surveys/publish', { ...body, ...bad }, 400)
  db.run("UPDATE accounts SET disabled=1 WHERE username='peer13'")
  add(16)
  await a('surveys/publish', body, 409)
  assert.equal(db.one('SELECT count(*) n FROM surveys').n, 0)
})
test('范围和重题检查，重复并发只有一份入账，不保存逐人答卷和时间', async (t) => {
  const { a, m, s, publish, draft, db } = await prepare(t)
  const id = await publish()
  assert.equal(db.one("SELECT count(*) n FROM notices WHERE kind='survey'").n, 5)
  await a('surveys/publish', await draft(''), 409)
  await a('surveys/publish', { ...(await draft('')), items: ['workload'] })
  await answer(a, id, [1, 2], 403)
  for (const values of [[], ['1', 3], [-1, 2], [6, 2], [1.5, 1], [true, 0], [1, null], [1, 2, 3]])
    await answer(s, id, values, 400)
  await s('surveys/answer', { id, values: [1, 2], employeeId: 'e13' }, 400)
  const before = db.one('SELECT COUNT(*) n FROM logs').n
  const races = await Promise.all([1, 2].map(() => answer(s, id, [4, 0], null)))
  assert.deepEqual(races.map((x) => x.status).sort(), [200, 409])
  assert.deepEqual(JSON.parse(db.byId('surveys', id).tally), [
    [4, 1],
    [0, 0],
  ])
  assert.deepEqual(Object.keys(db.one('SELECT * FROM survey_invites')), [
    'surveyId',
    'employeeId',
    'answered',
  ])
  assert.equal(db.one('SELECT COUNT(*) n FROM logs').n, before)
  assert.equal((await detail(s, id)).answered, true)
  for (const u of [m, s, a]) {
    const row = await detail(u, id)
    for (const k of ['received', 'tally', 'means', 'rate', 'minimumRate', 'enough'])
      assert.equal(k in row, false)
  }
  await m('surveys?department=d2', undefined, 400)
  await m('surveys/detail?id=' + id + '&group=staff', undefined, 400)
})
test('手动结束后样本不足不显数、分数或参与率，归档只读', async (t) => {
  const { a, m, s, publish, db } = await prepare(t)
  const id = await publish()
  await answer(s, id)
  await command(m, id, 'close', 1, {}, 403)
  await command(a, id, 'archive', 1, {}, 409)
  await command(a, id, 'close')
  await command(a, id, 'archive', 1, {}, 409)
  await answer(m, id, [3, 3], 409)
  for (const u of [m, a]) {
    const result = await detail(u, id)
    assert.deepEqual(result.means, [null, null])
    assert.equal(result.enough, false)
    assert.equal(result.received, undefined)
    assert.equal(result.minimumRate, undefined)
  }
  await command(a, id, 'action', 2, { action: '改善', due: '2029-01-01' }, 409)
  await command(a, id, 'archive', 2)
  assert.equal((await detail(m, id)).status, '已归档')
  await command(a, id, 'archive', 3, {}, 409)
  assert.throws(() => db.run('UPDATE surveys SET threshold=3'), /不可改写/)
  assert.throws(() => db.run('DELETE FROM survey_invites'), /不可删除/)
  assert.throws(() => db.run('DELETE FROM surveys'), /不可删除/)
})
test('按题计算门槛，参与率小组保护，公布改进、确认落实、归档', async (t) => {
  const { a, m, s, peers, publish, db, today } = await prepare(t)
  const id = await publish()
  for (const [i, u] of (await peers()).entries()) await answer(u, id, [i + 1, i ? 1 : 0])
  assert.equal((await detail(a, id)).means, undefined)
  await command(a, id, 'close')
  const result = await detail(m, id)
  assert.deepEqual(result.means, [3, null])
  assert.equal(result.minimumRate, 80)
  assert.equal(result.received, undefined)
  assert.equal((await detail(s, id)).means, undefined)
  await command(a, id, 'action', 2, { action: '', due: today }, 400)
  await command(a, id, 'action', 2, { action: '明确每日交接责任', due: today })
  await command(a, id, 'archive', 3, {}, 409)
  assert.equal((await detail(s, id)).action, '明确每日交接责任')
  assert.equal(
    db.one("SELECT COUNT(*) n FROM notices WHERE target=? AND title='调研改进安排已公布'", id).n,
    5,
  )
  await command(a, id, 'progress', 3, { note: '试用交接清单' })
  await command(a, id, 'progress', 3, { note: '旧表单' }, 409)
  await command(a, id, 'done', 4, { note: ' ' }, 400)
  await command(a, id, 'done', 4, { note: '已完成两班交接培训' })
  await command(a, id, 'progress', 5, { note: '不能补记' }, 409)
  await command(a, id, 'archive', 5)
  assert.deepEqual(
    (await detail(s, id)).updates.map((x) => x.note),
    ['明确每日交接责任', '试用交接清单', '已完成两班交接培训'],
  )
  assert.throws(() => db.run('DELETE FROM survey_updates'), /不可删除/)
  assert.equal((await detail(s, id)).followup, '已落实')
})
test('全员结果仅管理员，双侧样本都达标才显示精确参与率，极端分数分段显示', async (t) => {
  const { a, m, s, publish, peers } = await prepare(t, 9)
  const id = await publish('')
  for (const u of await peers()) await answer(u, id, [5, 1])
  await command(a, id, 'close')
  const result = await detail(a, id)
  assert.equal(result.total, 12)
  assert.equal(result.received, 5)
  assert.equal(result.rate, 41.7)
  assert.deepEqual(result.means, [4.5, 1.5])
  for (const u of [m, s]) assert.equal((await detail(u, id)).means, undefined)
})
test('部门改名后不失权，调离主管仍可完成本人邀请但不能阅报表，新员工没有旧邀请', async (t) => {
  const { a, m, s, publish, add, login, db, peers } = await prepare(t)
  const id = await publish()
  add(16)
  const other = await login('peer16')
  await detail(other, id, 403)
  await answer(other, id, [1, 2], 403)
  db.run("UPDATE departments SET name='工艺部' WHERE id='d2'")
  for (const u of await peers()) await answer(u, id)
  await command(a, id, 'close')
  assert.deepEqual((await detail(m, id)).means, [3, 4])
  db.run("UPDATE employees SET department='财务部' WHERE id='e11'")
  assert.equal((await detail(m, id)).means, undefined)
  db.run("UPDATE accounts SET role='manager' WHERE username='peer16'")
  assert.deepEqual((await detail(other, id)).means, [3, 4])
  assert.equal((await detail(s, id)).scope, '生产部')
})
test('截止日过后无需定时任务即停止收集，可直接归档；默认工作集不带题目和累计值', async (t) => {
  const { db, a, s, today } = await prepare(t)
  const expired = day(today, -1)
  db.run(
    "INSERT INTO surveys(id,title,scope,items,threshold,createdAt,deadline,total,tally) VALUES('old','截止测试','全员',?,5,?,?,5,?)",
    JSON.stringify(['roles']),
    expired + ' 09:00:00',
    expired,
    JSON.stringify([[0, 0]]),
  )
  db.run("INSERT INTO survey_invites(surveyId,employeeId) VALUES('old','e12')")
  assert.equal((await detail(s, 'old')).status, '已结束')
  await answer(s, 'old', [1], 409)
  await command(a, 'old', 'archive')
  for (const projection of [await a('state'), await a.page('员工调研'), await s.page('工作台')]) {
    assert.doesNotMatch(JSON.stringify(projection), /截止测试|survey_invites|tally/)
  }
})
test('提前结束与提交并发时，要么整份入账要么无变更；重复结束拒绝', async (t) => {
  const { a, s, publish, db } = await prepare(t)
  const id = await publish()
  const [closed, submitted] = await Promise.all([command(a, id, 'close'), answer(s, id, [3, 4], null)])
  assert.ok(closed.ok)
  assert.ok([200, 409].includes(submitted.status))
  const expected = Number(submitted.status === 200)
  assert.equal(db.byId('surveys', id).received, expected)
  assert.equal(
    db.one("SELECT answered FROM survey_invites WHERE surveyId=? AND employeeId='e12'", id).answered,
    expected,
  )
  await command(a, id, 'close', 2, {}, 409)
})
test('发布后离职账号失效，样本与邀请分母保持，补入人员不补发', async (t) => {
  const { db, a, s, publish, peers, add, login, today } = await prepare(t, 4)
  const id = await publish()
  for (const u of await peers()) await answer(u, id)
  db.run("UPDATE employees SET status='离职' WHERE id IN ('e12','e16')")
  await detail(s, id, 401)
  add(17)
  await answer(await login('peer17'), id, [1, 1], 403)
  await command(a, id, 'close')
  const row = await detail(a, id)
  assert.equal(row.total, 6)
  assert.deepEqual(row.means, [3, 4])
  await command(a, id, 'action', 2, { action: '周度复盘', due: today })
  assert.equal(
    db.one("SELECT count(*) n FROM notices WHERE target=? AND title='调研改进安排已公布'", id).n,
    4,
  )
})
test('500 人发布仅发 500 份邀请，无名单导出，门槛 15 不能回退', async (t) => {
  const { db, a, draft } = await prepare(t, 0)
  const example = db.byId('employees', 'e12')
  db.transaction(() => {
    for (let n = db.one('SELECT count(*) n FROM employees').n + 1; n <= 500; n++)
      db.put('employees', { ...example, id: 'survey-' + n, code: 'S-' + n })
    db.run(
      "INSERT INTO accounts(username,employeeId,role,hash) SELECT 'sv-'||e.id,e.id,'staff',a.hash FROM employees e CROSS JOIN accounts a WHERE a.username='staff' AND e.id NOT IN (SELECT employeeId FROM accounts)",
    )
  })
  const b = await draft('')
  const [g] = await options(a)
  assert.equal(g.total, 500)
  assert.equal(g.ids, undefined)
  const start = performance.now()
  const { id } = await a('surveys/publish', { ...b, threshold: 15 })
  t.diagnostic('500 人发布及通知 ' + Math.round(performance.now() - start) + ' ms（内存库与本机 HTTP）')
  assert.equal(db.one('SELECT count(*) n FROM survey_invites WHERE surveyId=?', id).n, 500)
  assert.equal(db.one('SELECT count(*) n FROM notices WHERE target=?', id).n, 500)
  await command(a, id, 'close', 1, { threshold: 5 }, 400)
  assert.equal((await detail(a, id)).threshold, 15)
})
test('门槛提高到 10 后，9 份提交仍隐藏结果，拒绝按工号或文案拆组', async (t) => {
  const { db, a, m, s, login, publish } = await prepare(t, 8)
  const id = await publish('d2', { threshold: 10 })
  for (const u of [
    s,
    m,
    ...(await Promise.all(Array.from({ length: 7 }, (_, i) => login('peer' + (13 + i))))),
  ])
    await answer(u, id, [4, 4])
  await command(a, id, 'close')
  assert.equal(db.byId('surveys', id).received, 9)
  const x = await detail(m, id)
  assert.deepEqual(x.means, [null, null])
  assert.equal(x.rate, undefined)
  await m('surveys/detail?id=' + id + '&employeeId=e12', undefined, 400)
  await m('surveys/detail?id=' + id + '&q=交接', undefined, 400)
})
