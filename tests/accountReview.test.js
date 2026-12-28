import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { day } from '../server/db.js'
const path = 'account-review',
  detail = (name = 'manager') => path + '/item?username=' + name
const input = (x, result = '已核对') => ({
  username: x.username,
  token: x.token,
  reason: '已核对岗位职责与授权范围',
  days: 90,
  confirmed: true,
  result,
})
async function setup(t) {
  const f = await fixture(t)
  return { ...f, ...(await f.roles()) }
}
test('账号核对按实际员工可见范围展开，不含密钥正文、工资及会话。非管理员不能读写和导出', async (t) => {
  const { a, m, s, today, db } = await setup(t)
  const { token } = await a('keys', {
    name: '外接测试',
    username: 'manager',
    scopes: ['records:read'],
    expires: day(today, 3),
  })
  const before = db.pageRevision('账号管理')
  const r = await a(detail())
  assert.ok(!JSON.stringify(r).includes(token))
  assert.ok(r.keys.length === 1 && r.risks.includes('密钥未限定应用'))
  assert.deepEqual(
    r.roster.map((p) => p.id).sort(),
    (await m.page('员工档案')).employees.map((p) => p.id).sort(),
  )
  assert.equal((await a(detail('staff'))).people, 1)
  assert.ok(!r.roster.some((p) => 'salary' in p || 'phone' in p))
  const all = await a(path)
  assert.equal(db.pageRevision('账号管理'), before)
  for (const who of [s, m]) {
    await who(path, undefined, 403)
    await who(detail(), undefined, 403)
    await who(path, input(r), 403)
    await who(path + '/export', { stamp: all.stamp, names: ['manager'] }, 403)
  }
  const self = await a(detail('admin'))
  await a(path, input(self), 403)
  await a(path, { ...input(r), confirmed: false }, 400)
  await a(path, { ...input(r), days: 999 }, 400)
  await a(path, { ...input(r), reason: '' }, 400)
})
test('同一份权限只能核一次，核对不改变账号，会话、角色保持，范围、密钥变化均须重新核对', async (t) => {
  const { a, m, db, today } = await setup(t)
  const r = await a(detail()),
    old = await a(path)
  const both = await Promise.all(['已核对', '待整改'].map((result) => a(path, input(r, result), null)))
  assert.deepEqual(both.map((x) => x.status).sort(), [200, 409])
  assert.equal(db.one('SELECT count(*) n FROM account_reviews').n, 1)
  assert.equal((await m.page('员工档案')).user.role, 'manager')
  const after = await a(detail())
  assert.equal(after.expires, day(today, 90))
  await a(path + '/export', { stamp: old.stamp, names: ['manager'] }, 409)
  if (after.status !== '已核对') await a(path, input(after))
  const current = await a(detail())
  await a('keys', {
    name: '接口检查',
    username: 'manager',
    scopes: ['employees:read'],
    expires: day(today, 20),
  })
  assert.equal((await a(detail())).status, '范围变化')
  await a(path, input(current), 409)
  await a(path, input(await a(detail())))
  const reviewed = await a(detail())
  const other = db.one('select id from employees where department<>? limit 1', reviewed.department)
  db.run('UPDATE employees SET department=? WHERE id=?', reviewed.department, other.id)
  assert.equal((await a(detail())).status, '范围变化')
  await a(path, input(reviewed), 409)
  assert.throws(() => db.run("UPDATE account_reviews SET reason='复写'"), /不可改写/)
  assert.throws(() => db.run('DELETE FROM account_reviews'), /不可删除/)
})
test('待整改不自动禁用、授权收窄后仍待复验，清单导出只含本次选定账号', async (t) => {
  const { a, m, db } = await setup(t)
  await a(path, input(await a(detail()), '待整改'))
  assert.equal((await m.page('员工档案')).user.role, 'manager')
  await a('manageAccount', { username: 'manager', role: 'staff' })
  const updated = await a(detail())
  assert.equal(updated.status, '待整改')
  assert.ok(updated.changed)
  assert.equal(updated.people, 1)
  await a(path, input(updated))
  const { stamp } = await a(path)
  const result = await a(path + '/export', { stamp, names: ['manager'] })
  assert.equal(result.items.length, 1)
  assert.equal(result.items[0].status, '已核对')
  assert.ok(!JSON.stringify(result).includes('已核对岗位职责'))
  await a(path + '/export', { stamp, names: ['manager', 'manager'] }, 400)
  await a(path + '/export', { stamp, names: ['missing'] }, 409)
  db.run("UPDATE accounts SET disabled=1 WHERE username='manager'")
  const blocked = await a(detail())
  assert.equal(blocked.status, '不可登录')
  assert.deepEqual(blocked.roster, [])
  await a(path, input(blocked), 409)
})
test('普通账号表导出前重新核验员工和账号版本，跨日和越权失效，留痕成功下载', async (t) => {
  const { a, m, today, db } = await setup(t)
  const d = await a.page('账号管理')
  const rows = d.accounts.map((r) => ({
    id: r.employeeId,
    version: r.version,
    employeeVersion: d.employees.find((x) => x.id === r.employeeId).version,
  }))
  const send = (user, stamp, status) => user('exports/accounts', { today: stamp, rows }, status)
  await send(m, today, 403)
  await send(a, day(today, -1), 409)
  assert.equal((await send(a, today, 200)).count, 3)
  await a('manageAccount', { username: 'manager', role: 'staff' })
  await send(a, today, 409)
  assert.equal(db.one("SELECT SUM(hits) n FROM access_reads WHERE channel='导出' AND topic='账号名单'").n, 1)
})
