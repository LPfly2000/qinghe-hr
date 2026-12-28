import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
const conf = (version = 1, idleMinutes = 10, maxDevices = 2) => ({ version, idleMinutes, maxDevices })
const preview = (a, patch, status) => a('session-policy/preview', patch, status)
const commit = (a, patch, p, status) => a('session-policy', { ...patch, ...p, confirmed: true }, status)
const minutes = 60000
test('浏览器后台检查、未操作的读请求和时间上限，超时后不能通过活跃声明恢复', async (t) => {
  const f = await fixture(t),
    a = await f.login(),
    s = await f.login('staff')
  const current = () => f.db.one("SELECT lastActivity,expires FROM sessions WHERE username='staff'")
  const before = Date.now() - 6 * minutes
  f.db.run("UPDATE sessions SET lastActivity=? WHERE username='staff'", before)
  const ttl = current().expires
  const identity = (await s('check')).identity
  assert.equal(identity.lastActivity, undefined)
  assert.equal(identity.idleMinutes, undefined)
  await s.page('工作台')
  assert.equal(current().lastActivity, before)
  await s('sessions/continue', {})
  assert.ok(current().lastActivity > before)
  assert.equal(current().expires, ttl)
  f.db.run("UPDATE sessions SET lastActivity=? WHERE username='staff'", Date.now() - 31 * minutes)
  await s('check', undefined, 401, { 'X-QH-Activity': '1' })
  assert.equal(current(), undefined)
  await a('session-policy')
  const fresh = await f.login('staff')
  f.db.run("UPDATE sessions SET expires=? WHERE username='staff'", Date.now() - 1)
  await fresh('sessions/continue', {}, 401)
})
test('策略预检只显示统计，改变影响范围和其他人更改后禁止原提交，空闲退出与设备数即时执行', async (t) => {
  const { db, login, roles } = await fixture(t),
    { a, m, s } = await roles(),
    b = await login()
  const m2 = await login('manager'),
    m3 = await login('manager')
  const p = conf(1, 10, 1)
  assert.equal((await a('session-policy')).idleMinutes, 30)
  for (const c of [m, s]) {
    await c('session-policy', undefined, 403)
    await preview(c, p, 403)
    await commit(c, p, {}, 403)
  }
  await preview(a, conf(1, 2), 400)
  await preview(a, conf(1, 60, 30), 400)
  const check = await preview(a, p)
  assert.equal(check.removed, 3)
  assert.equal(check.accounts, 2)
  assert.deepEqual(
    Object.keys(check).sort(),
    ['issuedAt', 'proof', 'active', 'removed', 'idle', 'accounts'].sort(),
  )
  db.run("UPDATE sessions SET lastActivity=? WHERE username='staff'", Date.now() - 20 * minutes)
  await commit(a, p, check, 409)
  await s.page('工作台')
  const revised = await preview(a, p)
  assert.equal(revised.idle, 1)
  assert.equal(revised.removed, 4)
  await commit(a, p, { ...revised, issuedAt: Date.now() - 301000 }, 409)
  await commit(b, p, revised, 409)
  await commit(a, p, revised)
  await b('check', undefined, 401)
  await s.page('工作台', {}, 401)
  await m('check', undefined, 401)
  await m2('check', undefined, 401)
  await m3('check')
  assert.equal((await a('session-policy')).version, 2)
  await commit(a, p, revised, 409)
  const latest = await login('manager')
  await m3('check', undefined, 401)
  assert.equal((await latest('sessions')).maxDevices, 1)
  assert.ok(db.one("SELECT id FROM logs WHERE action='更新登录策略'"))
})
test('延长空闲时长不会让旧会话复活，缩短后继续操作不延长八小时绝对时限', async (t) => {
  const f = await fixture(t),
    { a, m, s } = await f.roles()
  f.db.run("UPDATE sessions SET lastActivity=? WHERE username='staff'", Date.now() - 35 * minutes)
  const p = conf(1, 120, 0)
  const r = await preview(a, p)
  assert.equal(r.active, 2)
  await commit(a, p, r)
  await s('check', undefined, 401)
  const now = Date.now()
  const expires = f.db.one("SELECT expires FROM sessions WHERE username='manager'").expires
  f.db.run("UPDATE sessions SET lastActivity=? WHERE username='manager'", now - 55 * minutes)
  await m('check', undefined, 200, { 'X-QH-Activity': '1' })
  assert.ok(f.db.one("SELECT lastActivity FROM sessions WHERE username='manager'").lastActivity >= now)
  assert.equal(f.db.one("SELECT expires FROM sessions WHERE username='manager'").expires, expires)
})
