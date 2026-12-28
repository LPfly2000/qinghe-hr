// QH_STAGE=1 node bench/mobile.mjs [--browser] [--sessions=32]
// 500 synthetic employees. Loopback only. Timings include Node HTTP, JSON, SQLite
// and client scheduling in this same process. No browser timings are inferred from HTTP.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { setTimeout as pause } from 'node:timers/promises'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { createApp } from '../server/index.js'
import { connect } from '../server/db.js'
import { populate } from './fixture.mjs'

const useChrome = process.argv.includes('--browser')
const concurrency = Number(process.argv.find((x) => x.startsWith('--sessions='))?.split('=')[1] || 32)
assert.ok(Number.isInteger(concurrency) && concurrency >= 5 && concurrency <= 64, '请选择 5 到 64 个测试会话')
assert(!process.env.QH_SITE_ORIGIN && process.env.QH_SECURE_COOKIE !== '1', '请在独立测试环境运行')
process.env.QH_STAGE = '1'
if (useChrome)
  assert(
    existsSync(new URL('../.sandbox/stage/mobile/index.html', import.meta.url)),
    '请先在独立副本运行 QH_STAGE=1 npm run build',
  )
const password = randomUUID()
const d = connect(':memory:', false, password)
const app = createApp(d)
const { today } = populate(d)
const ids = d.all(
  "SELECT employeeId,username,role FROM accounts ORDER BY CASE username WHEN 'staff' THEN 0 WHEN 'manager' THEN 1 WHEN 'admin' THEN 2 ELSE 3 END,username LIMIT ?",
  concurrency,
)
d.transaction(() => {
  d.run(`INSERT INTO request_flow(id,submitterId,submitterName,route,stage,effect,updatedAt)
 SELECT r.id,r.employeeId,e.name,'either',CASE WHEN r.status='待审批' THEN 'either' ELSE 'done' END,
 CASE WHEN r.status='已通过' THEN '历史已批' ELSE '' END,r.createdAt
 FROM requests r JOIN employees e ON e.id=r.employeeId`)
  d.run(
    `WITH RECURSIVE seq(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM seq WHERE i<119)
 INSERT INTO notices(id,employeeId,kind,target,title,body,createdAt,seenAt)
 SELECT lower(hex(randomblob(16))),e.id,'service','test','模拟提醒 '||i,
 '仅本人样本·'||e.id,datetime(?1,'-'||i||' days'),
 CASE WHEN i<5 THEN NULL ELSE datetime(?1,'-'||i||' days') END FROM employees e CROSS JOIN seq`,
    { '?1': today },
  )
})
const srv = app.listen(0, '127.0.0.1')
await once(srv, 'listening')
const origin = 'http://127.0.0.1:' + srv.address().port
const out = (label, stat) => console.log(JSON.stringify({ label, ...stat }))
const clock = () => performance.now()
const round = (x) => Math.round(x * 100) / 100
function summary(all) {
  const times = [...all].sort((a, b) => a - b)
  return {
    n: all.length,
    p50ms: round(times[Math.ceil(times.length * 0.5) - 1]),
    p95ms: round(times[Math.ceil(times.length * 0.95) - 1]),
    maxMs: round(times.at(-1)),
  }
}
async function session(identity) {
  const login = await fetch(origin + '/api/login', {
    method: 'POST',
    headers: { origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: identity.username, password }),
  })
  assert.equal(login.status, 200)
  const headers = {
    origin,
    cookie: login.headers.get('set-cookie').split(';')[0],
    'X-QH-Context': login.headers.get('x-qh-context'),
    'Content-Type': 'application/json',
  }
  await login.json()
  async function read(path, body) {
    const start = clock()
    const res = await fetch(origin + '/api/' + path, {
      headers,
      method: body ? 'POST' : 'GET',
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(12000),
    })
    const raw = await res.text()
    assert.equal(res.status, 200, path + ' ' + (res.ok ? '' : raw.slice(0, 100)))
    const value = JSON.parse(raw),
      ms = clock() - start
    if (path === 'mobile/home') {
      assert.equal(value.user.employeeId, identity.employeeId)
      assert.equal(value.profile.id, identity.employeeId)
      assert.equal(value.profile.salary, undefined)
      assert.ok(value.notices.every((n) => n.body === '仅本人样本·' + identity.employeeId))
      if (identity.role === 'staff') assert.equal(value.approvals.length, 0)
    }
    if (
      path.startsWith('list/notices') ||
      path.startsWith('mobile/pay') ||
      path.startsWith('mobile/performance')
    ) {
      assert.ok(value.items.every((r) => r.employeeId === identity.employeeId))
    }
    return {
      value,
      ms,
      bytes: Buffer.byteLength(raw),
      encoding: res.headers.get('content-encoding') || 'identity',
    }
  }
  return { ...identity, headers, read }
}
async function sample(client, path, n = 12) {
  const { bytes, encoding } = await client.read(path)
  const times = []
  for (let j = 0; j < n; j++) times.push((await client.read(path)).ms)
  out(path, { role: client.role, bytes, encoding, ...summary(times) })
}
async function peak(clients, path) {
  const start = clock()
  const group = await Promise.all(clients.map((client) => client.read(path)))
  out('同时读取 ' + path, {
    elapsedMs: round(clock() - start),
    ...summary(group.map((x) => x.ms)),
    decodedKiB: round(group.reduce((a, x) => a + x.bytes, 0) / 1024),
  })
}
async function profile(client) {
  const calls = new Map(),
    original = { one: d.one, all: d.all }
  for (const key of Object.keys(original))
    d[key] = (sql, ...args) => {
      const start = clock()
      const value = original[key](sql, ...args)
      const cost = clock() - start
      const old = calls.get(sql)
      calls.set(sql, { ms: cost + (old?.ms || 0), args })
      return value
    }
  try {
    for (let i = 0; i < 6; i++) await client.read('mobile/home')
  } finally {
    Object.assign(d, original)
  }
  const top = [...calls]
    .filter(([sql]) => /^\s*SELECT/i.test(sql))
    .sort((a, b) => b[1].ms - a[1].ms)
    .slice(0, 3)
  out('首页耗时较高的 SQL · 单次均值', {
    role: client.role,
    queries: top.map(([sql, { ms, args }]) => ({
      statement: sql.replace(/\s+/g, ' ').slice(0, 85),
      ms: round(ms / 6),
      plan: d
        .all('EXPLAIN QUERY PLAN ' + sql, ...args)
        .map((x) => x.detail)
        .slice(0, 6),
    })),
  })
}
const check = 'check?page=' + encodeURIComponent('手机工作台')
async function notifications(clients) {
  const controller = new AbortController()
  const revisions = await Promise.all(clients.map((c) => c.read('mobile/home').then((r) => r.value.revision)))
  const streams = []
  const frames = []
  const open = async (c, i) => {
    const res = await fetch(origin + '/api/live', {
      headers: { ...c.headers, accept: 'text/event-stream' },
      signal: controller.signal,
    })
    assert.equal(res.status, 200)
    const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
    let queue = ''
    async function frame() {
      while (!queue.includes('\n\n')) {
        const { done, value } = await reader.read()
        if (done) return ''
        queue += value
      }
      const i = queue.indexOf('\n\n')
      const event = queue.slice(0, i)
      queue = queue.slice(i + 2)
      return event
    }
    assert.match(await frame(), /data: ready/)
    streams.push(
      (async () => {
        try {
          while (!controller.signal.aborted) {
            const msg = await frame()
            if (!msg) return
            if (msg.startsWith(':')) continue
            assert.equal(msg, 'data: changed')
            frames.push({ at: clock(), i })
          }
        } catch (e) {
          if (!controller.signal.aborted) throw e
        }
      })(),
    )
  }
  const timeout = setTimeout(() => controller.abort(), 10000)
  try {
    await Promise.all(clients.map(open))
    const start = clock()
    await clients[0].read('read', { all: true })
    const after = clock()
    for (let wait = 0; wait < 55 && !frames.length; wait++) await pause(25)
    // The mobile client coalesces events for 120 ms before /check.
    await pause(120)
    const peers = [...new Set(frames.map((f) => f.i))]
    const changed = await Promise.all(
      peers.map(async (i) => {
        const r = await clients[i].read(check)
        if (r.value.revision === revisions[i]) return false
        const home = await clients[i].read('mobile/home')
        assert.equal(home.value.counts.unread, i === 0 ? 0 : 5)
        return true
      }),
    )
    out('仅一人标记已读 · 活跃会话重读模拟', {
      sessions: clients.length,
      signals: peers.length,
      reloads: changed.filter(Boolean).length,
      mutationMs: round(after - start),
      firstSignalMs: frames.length ? round(frames[0].at - start) : null,
      elapsedMs: round(clock() - start),
    })
  } finally {
    clearTimeout(timeout)
    controller.abort()
    await Promise.all(streams)
  }
}
async function browserRun(clients) {
  const { chromium, expect } = await import('@playwright/test')
  const browser = await chromium.launch({ channel: 'chrome' })
  const errors = []
  try {
    const pages = await Promise.all(
      clients.map(async (c, i) => {
        const context = await browser.newContext({
          viewport: { width: 375, height: 820 },
          isMobile: true,
          hasTouch: true,
          serviceWorkers: 'block',
        })
        const p = await context.newPage()
        p.setDefaultTimeout(8000)
        const [name, value] = c.headers.cookie.split('=')
        await p.context().addCookies([{ name, value, url: origin, httpOnly: true, sameSite: 'Strict' }])
        p.on('pageerror', (error) => errors.push(error.message))
        const hits = { check: 0, home: 0, records: 0, live: 0 }
        p.on('response', (r) => {
          const path = new URL(r.url()).pathname
          if (!r.ok() || !path.startsWith('/api/')) return
          if (path === '/api/check') hits.check++
          else if (path === '/api/mobile/home') hits.home++
          else if (path === '/api/live') hits.live++
          else if (
            path.startsWith('/api/list/') ||
            path === '/api/mobile/pay' ||
            path === '/api/mobile/performance'
          )
            hits.records++
        })
        const tab = ['notices', 'performance', 'pay', 'notices'][i]
        const start = clock()
        await p.goto(origin + '/mobile/#' + tab)
        await p
          .locator(tab === 'notices' ? '.md-record' : '.mp-row')
          .first()
          .waitFor({ timeout: 10000 })
        const initialMs = round(clock() - start)
        if (tab === 'notices')
          await expect(p.locator('.md-record').first()).toContainText('仅本人样本·' + c.employeeId)
        await expect.poll(() => hits.live).toBeGreaterThan(0)
        return { p, hits, tab, initialMs }
      }),
    )
    await pause(550)
    for (const { hits } of pages) for (const key in hits) hits[key] = 0
    const active = pages[0].p,
      other = pages[3].p
    await active.getByRole('button', { name: '全部已读' }).click()
    await expect(active.locator('#mobile-content')).toContainText('0 条未读')
    await pause(1450)
    out('四个 Chrome 上下文 · 一人标记已读', {
      clients: pages.map(({ tab, hits, initialMs }) => ({ tab, hits: { ...hits }, initialMs })),
    })
    await other.context().setOffline(true)
    await expect(other.locator('.mv-banner')).toContainText('连接已断开')
    await clients[3].read('read', { all: true })
    const resume = clock()
    await other.context().setOffline(false)
    await expect(other.locator('#mobile-content')).toContainText('0 条未读', { timeout: 8000 })
    out('断线恢复 · 已读同步', { elapsedMs: round(clock() - resume) })
    // A second device marks mail read during a slow manual refresh on this phone.
    // Delay delivery of one already-authorized response without changing its body.
    const { p: slow, hits } = pages[1]
    await slow.goto(origin + '/mobile/#today')
    await expect(slow.locator('#mv-unread')).toContainText('5 条')
    await pause(700)
    const snapshot = Promise.withResolvers()
    const release = Promise.withResolvers()
    await slow.route(
      '**/api/mobile/home',
      async (route) => {
        const response = await route.fetch()
        snapshot.resolve()
        await release.promise
        await route.fulfill({ response })
      },
      { times: 1 },
    )
    const prior = hits.home
    try {
      await slow.getByRole('button', { name: '刷新数据' }).click()
      await Promise.race([
        snapshot.promise,
        pause(2000).then(() => {
          throw new Error('未收到刷新请求')
        }),
      ])
      await clients[1].read('read', { all: true })
      await pause(1150)
    } finally {
      release.resolve()
    }
    await pause(1500)
    const stale = (await slow.locator('#mv-unread').count()) > 0
    const actual = (await clients[1].read('mobile/home')).value.counts.unread
    assert.equal(actual, 0)
    out('手动刷新等待期间，另一设备标记已读', { stale, dbUnread: actual, homeCalls: hits.home - prior })
    // Shared-handset switch: logout revokes the active window too. The next
    // employee can only see their own notification records on the same phone.
    const tab = await active.context().newPage()
    tab.setDefaultTimeout(8000)
    tab.on('dialog', (dialog) => dialog.accept())
    tab.on('pageerror', (error) => errors.push(error.message))
    await tab.goto(origin + '/mobile/#me')
    await expect(active.locator('.md-record').first()).toContainText('仅本人样本·' + clients[0].employeeId)
    await tab.getByRole('button', { name: '退出登录' }).click()
    await expect(active.getByPlaceholder('登录账号')).toBeVisible()
    await expect(active.locator('.md-record')).toHaveCount(0)
    await tab.getByPlaceholder('登录账号').fill(clients[3].username)
    await tab.getByPlaceholder('登录密码').fill(password)
    await tab.getByRole('button', { name: '登录', exact: true }).click()
    await tab.locator('.mv-head-tools').getByRole('button', { name: '消息中心' }).click()
    await expect(tab.locator('.md-record p').first()).toHaveText('仅本人样本·' + clients[3].employeeId)
    await expect(tab.locator('.md-record p').first()).not.toHaveText('仅本人样本·' + clients[0].employeeId)
    out('同一浏览器双窗口退出换人', { oldWindowCleared: true, newMailboxIsolated: true })
    // Recheck an already-rendered manager inbox after a worker changes teams.
    const request = d.one("SELECT id FROM requests WHERE employeeId='e52' LIMIT 1")
    const subject = d.byId('employees', 'e52')
    d.put('notices', {
      id: randomUUID(),
      employeeId: clients[1].employeeId,
      kind: 'requests',
      target: request.id,
      title: subject.name + '的加班待审批',
      body: subject.code + ' · ' + today,
      createdAt: today + ' 16:00:00',
    })
    await slow.goto(origin + '/mobile/#notices')
    await expect(slow.locator('.md-record').first()).toContainText(subject.code)
    const transferredAt = clock()
    d.run("UPDATE employees SET department='部门3' WHERE id='e52'")
    const moved = slow.locator('.md-transferred').first()
    await expect(moved).toContainText('原事项已移交', { timeout: 5000 })
    const transferMs = round(clock() - transferredAt)
    await expect(slow.locator('#mobile-content')).not.toContainText(subject.code)
    await expect(slow.locator('#mobile-content')).not.toContainText(subject.name)
    await moved.getByRole('button', { name: '标为已读' }).click()
    await expect(moved.getByRole('button')).toHaveCount(0)
    out('调部门后实时更新原主管的历史提醒', { transferMs, masked: true })
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}
try {
  out('模拟企业', {
    node: process.version,
    sqlite: process.versions.sqlite,
    db: 'memory',
    ...Object.fromEntries(
      ['employees', 'attendance', 'requests', 'request_flow', 'notices', 'payroll', 'reviews'].map((name) => [
        name,
        d.one('SELECT count(*) n FROM ' + name).n,
      ]),
    ),
  })
  const clients = []
  for (let i = 0; i < ids.length; i += 4)
    clients.push(...(await Promise.all(ids.slice(i, i + 4).map(session))))
  for (const client of clients.slice(0, 3)) {
    await sample(client, 'mobile/home')
    await sample(client, 'mobile/requests?scope=mine&pageSize=12')
    await sample(client, 'mobile/requests?scope=review&pageSize=12')
    await profile(client)
  }
  for (const path of [
    check,
    'list/notices?pageSize=12',
    'mobile/attendance?month=' + today.slice(0, 7),
    'mobile/pay?pageSize=10',
    'mobile/performance?pageSize=10',
  ])
    await sample(clients[0], path)
  const lag = monitorEventLoopDelay({ resolution: 10 })
  lag.enable()
  await pause(30)
  for (const path of [
    check,
    'mobile/home',
    'list/notices?pageSize=12',
    'mobile/requests?scope=mine&pageSize=12',
  ])
    await peak(clients, path)
  await notifications(clients)
  lag.disable()
  out('并发期主线程观察', { p95ms: round(lag.percentile(95) / 1e6), maxMs: round(lag.max / 1e6) })
  if (useChrome) await browserRun([clients[3], clients[1], clients[2], clients[4]])
} finally {
  app.locals.endLive()
  srv.closeAllConnections()
  await new Promise((resolve) => srv.close(resolve))
  d.close()
}
