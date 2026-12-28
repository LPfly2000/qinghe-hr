// Loopback only. Each case owns a transient server and its own in-memory demo company.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { setTimeout as sleep } from 'node:timers/promises'
import { connect, day } from '../server/db.js'
import { createApp } from '../server/index.js'
import { siteOrigin } from '../server/pairing.js'
const local = '127.0.0.1'
const pass = 'Qinghe2026!'
const link = 'mobile/link'
const open = { action: 'open', address: local }
const stop = { action: 'stop' }
function browser(origin) {
  const jar = new Map()
  let context = ''
  function headers() {
    return { origin, cookie: [...jar].map(([k, v]) => k + '=' + v).join('; '), 'X-QH-Context': context }
  }
  async function call(path, body, status = 200) {
    const res = await fetch(origin + '/api/' + path, {
      headers: { ...headers(), 'Content-Type': 'application/json' },
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(5000),
    })
    const data = await res.json()
    if (status !== null) assert.equal(res.status, status, path + ' ' + (data.error || ''))
    for (const raw of res.headers.getSetCookie()) {
      const [k, v] = raw.split(';')[0].split('=')
      if (v) jar.set(k, v)
      else jar.delete(k)
      if (k === 'qh_pair') {
        assert.match(raw, /HttpOnly/i)
        assert.match(raw, /SameSite=Strict/i)
      }
    }
    context = res.headers.get('x-qh-context') || context
    return status === null ? res.status : data
  }
  call.login = (username, status = 200) => call('login', { username, password: pass }, status)
  call.stream = (signal) =>
    fetch(origin + '/api/live', { signal, headers: { ...headers(), accept: 'text/event-stream' } })
  return call
}
async function appFor(t, { lifetime = 30000, demo = true } = {}) {
  const password = demo ? pass : randomUUID()
  const db = connect(':memory:', demo, demo ? undefined : password)
  const app = createApp(db, {
    pairing: { available: () => [{ address: local, name: 'test' }], testLoopback: true, lifetime },
  })
  const main = app.listen(0, local)
  await once(main, 'listening')
  const origin = 'http://' + local + ':' + main.address().port
  t.after(async () => {
    app.locals.stopPairing()
    app.locals.endLive()
    main.closeAllConnections()
    await new Promise((resolve) => main.close(resolve))
    db.close()
  })
  const a = browser(origin)
  await a('login', { username: 'admin', password })
  return { a, db, origin }
}
function invite({ trial }) {
  const u = new URL(trial.url)
  assert.equal(u.hostname, local)
  assert.equal(u.pathname, '/mobile/')
  assert.equal(u.search, '')
  assert.ok(u.hash.startsWith('#pair='))
  return { origin: u.origin, code: u.hash.slice(6) }
}
test('演示连接须本机管理员主动开启，单次扫码，只开放演示员工和主管', async (t) => {
  const { a, origin } = await appFor(t)
  const staff = browser(origin)
  await staff.login('staff')
  assert.equal((await staff(link)).mode, 'restricted')
  await staff(link, open, 403)
  assert.deepEqual(await a(link), { mode: 'demo', addresses: [{ address: local, name: 'test' }] })
  const init = await a(link, open)
  assert.equal(init.trial.paired, false)
  await a(link, open, 409)
  const phone = invite(init)
  const users = [browser(phone.origin), browser(phone.origin)]
  await users[0]('info', undefined, 403)
  const pair = await Promise.all(users.map((call) => call('mobile/pair', { code: phone.code }, null)))
  assert.deepEqual([...pair].sort(), [200, 403])
  const use = users[pair.indexOf(200)]
  await use('mobile/pair', { code: phone.code }, 403)
  assert.equal((await use('info')).trial, true)
  const state = await a(link)
  assert.equal(state.trial.paired, true)
  assert.equal(state.trial.url, undefined)
  await use.login('admin', 403)
  await use.login('staff')
  assert.equal((await use('mobile/home')).user.role, 'staff')
  await use('logout', {})
  await use.login('manager')
  assert.equal((await use('mobile/home')).user.role, 'manager')
  assert.equal((await a('mobile/home')).user.role, 'admin')
})
test('关闭同网演示回收配对会话，保留同一员工的独立本机登录与已提交记录，重开需重新扫码', async (t) => {
  const { a, db, origin } = await appFor(t)
  const pc = browser(origin)
  await pc.login('staff')
  const count = () => db.one("SELECT count(*) n FROM sessions WHERE username='staff'").n
  const invite1 = invite(await a(link, open))
  const phone = browser(invite1.origin)
  await phone('mobile/pair', { code: invite1.code })
  await phone.login('staff')
  assert.equal(count(), 2)
  const home = await phone('mobile/home')
  const ticket = {
    employeeId: home.user.employeeId,
    key: randomUUID(),
    issuedAt: home.serverNow,
    action: 'submit',
    payload: { type: '加班', hours: 1.5, startDate: day(home.today, 18), reason: '配对回放验证' },
  }
  const first = await phone('mobile/action', ticket)
  assert.equal(first.replayed, false)
  const replay = await phone('mobile/action', ticket)
  assert.equal(replay.replayed, true)
  assert.equal(replay.id, first.id)
  await phone('mobile/action', { ...ticket, payload: { ...ticket.payload, hours: 2 } }, 409)
  assert.equal((await a(link, stop)).trial, undefined)
  assert.equal(count(), 1)
  assert.equal((await pc('mobile/home')).user.employeeId, home.user.employeeId)
  assert.equal(db.one("SELECT count(*) n FROM requests WHERE reason='配对回放验证'").n, 1)
  assert.equal(db.byId('requests', first.id).hours, 1.5)
  await assert.rejects(phone('info'), /fetch failed/)
  const invite2 = invite(await a(link, open))
  assert.ok(invite2.code !== invite1.code)
  const next = browser(invite2.origin)
  await next('mobile/pair', { code: invite1.code }, 403)
  await next('mobile/pair', { code: invite2.code })
  await next.login('staff')
  assert.equal(
    (await next('mobile/requests?scope=mine')).items.some((x) => x.id === first.id),
    true,
  )
})
test('连接到期自动关停，试点会话有效期受开启时限约束', async (t) => {
  const { a, db } = await appFor(t, { lifetime: 1900 })
  const initial = await a(link, open)
  const { origin, code } = invite(initial)
  const phone = browser(origin)
  await phone('mobile/pair', { code })
  await phone.login('staff')
  assert.ok(db.one("SELECT expires FROM sessions WHERE username='staff'").expires <= initial.trial.expiresAt)
  await sleep(Math.max(0, initial.trial.expiresAt - Date.now() + 120))
  assert.equal((await a(link)).trial, undefined)
  assert.equal(db.one("SELECT COUNT(*) n FROM sessions WHERE username='staff'").n, 0)
  await assert.rejects(phone('info'), /fetch failed/)
})
test('企业库不提供临时连接，企业手机入口需明确指定 HTTPS 根地址', async (t) => {
  const { a } = await appFor(t, { demo: false })
  assert.equal((await a(link)).mode, 'local')
  await a(link, open, 403)
  assert.equal(siteOrigin('https://example.org/', false, true), 'https://example.org')
  for (const args of [
    ['http://example.org', false, true],
    ['https://example.org', true, true],
    ['https://example.org', false, false],
    ['https://example.org/path', false, true],
  ]) {
    assert.throws(() => siteOrigin(...args), /HTTPS/)
  }
})
test('事件流只发送更新信号，重复标签页保留请求余量，更新信号不延长空闲时间', async (t) => {
  const { a, db, origin } = await appFor(t)
  const s = browser(origin)
  await s.login('staff')
  const ctrl = new AbortController()
  try {
    const stream = await a.stream(ctrl.signal)
    assert.match(stream.headers.get('content-type'), /^text\/event-stream/)
    assert.match(stream.headers.get('cache-control'), /no-store/)
    const read = stream.body.pipeThrough(new TextDecoderStream()).getReader()
    let pending = ''
    const receive = async () => {
      while (!pending.includes('\n\n')) {
        const { done, value } = await read.read()
        assert.ok(!done, '事件流过早结束')
        pending += value
      }
      const cut = pending.indexOf('\n\n') + 2
      const frame = pending.slice(0, cut)
      pending = pending.slice(cut)
      assert.match(frame, /^(?:retry: 5000\n)?data: (?:ready|changed)\n\n$/)
      return frame
    }
    assert.match(await receive(), /ready/)
    for (const code of [200, 200, 204]) assert.equal((await a.stream(ctrl.signal)).status, code)
    const before = db.one("SELECT lastActivity FROM sessions WHERE username='admin'").lastActivity
    const now = await s('mobile/home')
    await s('mobile/action', {
      employeeId: now.user.employeeId,
      key: randomUUID(),
      issuedAt: now.serverNow,
      action: 'submit',
      payload: { type: '加班', hours: 2, startDate: day(now.today, 29), reason: '不能出现在消息里的样本' },
    })
    const timer = setTimeout(() => ctrl.abort(), 4500)
    try {
      assert.match(await receive(), /changed/)
    } finally {
      clearTimeout(timer)
    }
    assert.equal(db.one("SELECT lastActivity FROM sessions WHERE username='admin'").lastActivity, before)
  } finally {
    ctrl.abort()
  }
})

test('同网关停向在线手机发送结束事件，桌面会话继续工作', async (t) => {
  const { a } = await appFor(t)
  const { origin, code } = invite(await a(link, open))
  const phone = browser(origin)
  await phone('mobile/pair', { code })
  await phone.login('manager')
  const stream = await phone.stream(AbortSignal.timeout(4500))
  assert.equal(stream.status, 200)
  await a(link, stop)
  const frames = await stream.text()
  assert.match(frames, /data: ready\n\n/)
  assert.match(frames, /event: trial-ended\ndata: closed\n\n$/)
  assert.equal((await a('mobile/home')).user.role, 'admin')
})
