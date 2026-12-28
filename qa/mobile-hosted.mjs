// QH_STAGE=1 npm run build && node qa/mobile-hosted.mjs
// A disposable .test virtual host. Both sockets bind exclusively to IPv4 loopback.
// Requires the OpenSSL command line and Chrome. No OS trust-store or hosts changes.
import { chromium, expect } from '@playwright/test'
import { execFileSync } from 'node:child_process'
import { createHash, randomUUID, X509Certificate } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, get as secureGet } from 'node:https'
import { request } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import jsQR from 'jsqr'
import { connect, day, now } from '../server/db.js'
import { createApp } from '../server/index.js'

process.env.QH_STAGE = '1'
const dir = mkdtempSync(join(tmpdir(), 'qh-hosted-')),
  file = join(dir, 'synthetic.sqlite')
const ip = '127.0.0.1',
  domain = 'qh-mobile.test'
const person = '验收云帆',
  reason = '企业手机测试工序验收',
  password = randomUUID(),
  staffPassword = randomUUID()
let proxy,
  app,
  server,
  db,
  browser,
  site,
  disconnected = false
const errors = []
const click = (page, name) => page.getByRole('button', { name, exact: true }).first().click()

function credentials() {
  writeFileSync(
    join(dir, 'identity.conf'),
    [
      '[req]',
      'prompt=no',
      'distinguished_name=subject',
      'x509_extensions=server',
      '[subject]',
      'CN=' + domain,
      '[server]',
      'subjectAltName=DNS:' + domain,
      'extendedKeyUsage=serverAuth',
    ].join('\n'),
  )
  execFileSync(
    'openssl',
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-sha256',
      '-days',
      '1',
      '-config',
      'identity.conf',
      '-keyout',
      'key.pem',
      '-out',
      'test.pem',
    ],
    { cwd: dir, stdio: 'pipe', timeout: 15000 },
  )
  return { cert: readFileSync(join(dir, 'test.pem')), key: readFileSync(join(dir, 'key.pem')) }
}

async function start() {
  db = connect(file, false, password)
  process.env.QH_SECURE_COOKIE = '0'
  assert.throws(() => createApp(db), /HTTPS/)
  process.env.QH_SECURE_COOKIE = '1'
  app = createApp(db)
  server = app.listen(0, ip)
  await once(server, 'listening')
}
async function stop() {
  if (server?.listening) {
    app.locals.endLive()
    const done = once(server, 'close')
    server.close()
    server.closeAllConnections()
    await done
  }
  server = null
  db?.close()
  db = null
}
function forward(req, res) {
  if (disconnected) {
    req.socket.destroy()
    return
  }
  if (!server?.listening) {
    res.writeHead(503).end()
    return
  }
  const headers = { ...req.headers, 'x-forwarded-proto': 'https' }
  delete headers.connection
  const upstream = request(
    { host: ip, port: server.address().port, method: req.method, path: req.url, headers, agent: false },
    (r) => {
      if (
        req.url.startsWith('/api/') &&
        r.statusCode === 200 &&
        !r.headers['cache-control']?.includes('no-store')
      )
        errors.push('未设置 no-store ' + req.url.split('?')[0])
      res.writeHead(r.statusCode, r.headers)
      r.pipe(res)
    },
  )
  upstream.on('error', () => res.destroy())
  res.on('close', () => upstream.destroy())
  req.pipe(upstream)
}
// Exercise upstream misconfiguration independently of the correct reverse proxy.
async function rejected(headers, method = 'GET') {
  const response = await new Promise((resolve, reject) => {
    request(
      {
        host: ip,
        port: server.address().port,
        path: method === 'GET' ? '/api/info' : '/api/login',
        method,
        headers,
        agent: false,
      },
      resolve,
    )
      .on('error', reject)
      .end()
  })
  response.resume()
  assert.equal(response.statusCode, 403)
}

// Mirror the native preflight without sending cookies or using external DNS.
// The TLS certificate is trusted for this one test connection only.
async function preflight(cert, origin) {
  const response = await new Promise((resolve, reject) => {
    secureGet(
      {
        hostname: ip,
        port: proxy.address().port,
        servername: domain,
        ca: cert,
        agent: false,
        signal: AbortSignal.timeout(8000),
        path: '/api/info',
        headers: {
          host: new URL(site).host,
          'user-agent': 'QingheHR-Android/3.0.1',
          ...(origin ? { origin } : {}),
        },
      },
      resolve,
    ).on('error', reject)
  })
  assert.equal(response.statusCode, 200)
  assert.match(response.headers['cache-control'], /no-store/)
  const chunks = []
  for await (const chunk of response) chunks.push(chunk)
  return JSON.parse(Buffer.concat(chunks))
}

async function login(page, name, pw) {
  await page.getByPlaceholder('登录账号').fill(name)
  await page.getByPlaceholder('登录密码').fill(pw)
  const auth = page.waitForResponse((r) => r.url() === site + '/api/login')
  await click(page, '登录')
  const r = await auth
  assert.equal(r.status(), 200)
  const cookies = await page.context().cookies(site)
  assert.deepEqual(
    cookies.map((c) => c.name),
    ['qh_company_session'],
  )
  const [session] = cookies
  assert.ok(
    session.secure &&
      session.httpOnly &&
      session.sameSite === 'Strict' &&
      session.path === '/' &&
      session.domain === domain,
  )
  assert.equal((await page.context().cookies(site.replace('https:', 'http:'))).length, 0)
  assert.equal(await page.evaluate(() => document.cookie), '')
  return r.headers()['x-qh-context']
}
async function call(page, path, body, identity, status = 200) {
  const result = await page.evaluate(
    async ([path, body, identity]) => {
      const res = await fetch(
        '/api/' + path,
        body
          ? {
              method: 'POST',
              headers: {
                'content-type': 'application/json',
                ...(identity ? { 'x-qh-context': identity } : {}),
              },
              body: JSON.stringify(body),
            }
          : {},
      )
      return { code: res.status, value: await res.json() }
    },
    [path, body, identity],
  )
  assert.equal(result.code, status, path + ' ' + (result.value.error || ''))
  return result.value
}
async function manifest(page) {
  assert.equal(await page.evaluate(() => isSecureContext), true)
  const href = await page.locator('link[rel=manifest]').evaluate((el) => el.href)
  assert.equal(href, site + '/mobile/manifest.webmanifest')
  const info = await page.evaluate(async (href) => {
    const res = await fetch(href)
    const m = await res.json()
    const images = await Promise.all(
      m.icons.map(async (icon) => {
        const url = new URL(icon.src, href)
        if (url.origin !== location.origin) throw Error('图标不在本站')
        const img = new Image()
        img.src = url.href
        await img.decode()
        return img.naturalWidth + 'x' + img.naturalHeight
      }),
    )
    return { m, images }
  }, href)
  const { m, images } = info
  for (const key of ['id', 'start_url', 'scope']) assert.equal(m[key], '/mobile/')
  assert.equal(m.display, 'standalone')
  assert.deepEqual(
    images,
    m.icons.map((x) => x.sizes),
  )
  assert.ok(
    images.includes('192x192') && images.includes('512x512') && m.icons.some((x) => x.purpose === 'maskable'),
  )
  for (const shortcut of m.shortcuts) assert.ok(shortcut.url.startsWith('/mobile/#'))
  await page.waitForFunction(() => !!navigator.serviceWorker.controller)
  assert.equal(
    await page.evaluate(() => navigator.serviceWorker.controller.scriptURL),
    site + '/mobile/worker.js',
  )
}
// Exercise the webpage's Android handoff over a real HTTPS proxy. CDP observes
// the custom-scheme navigation, and the same logged-in client emulates the POST
// after confirmation. The native document picker itself requires a device test.
async function androidSave(id) {
  const android = await browser.newPage({
    userAgent:
      'Mozilla/5.0 (Linux; Android 14; Mobile) AppleWebKit/537.36 Chrome/130 Mobile Safari/537.36 QingheHR-Android/3.0.1',
    isMobile: true,
    hasTouch: true,
    viewport: { width: 360, height: 780 },
  })
  const cdp = await android.context().newCDPSession(android)
  await cdp.send('Page.enable')
  android.setDefaultTimeout(9000)
  android.on('pageerror', (e) => errors.push(e.message))
  const paths = []
  android.on('request', (r) => {
    const url = new URL(r.url())
    if (url.origin === site) paths.push(url.pathname)
  })
  const noExtra = async () => {
    await expect(android.getByRole('button', { name: /打开完整版|添加到桌面/ })).toHaveCount(0)
  }
  await android.goto(site + '/mobile/#install')
  await expect(android.locator('body')).toContainText('登录你的企业工作台')
  await noExtra()
  const staff = await login(android, 'hosted', staffPassword)
  await expect(android.locator('#mobile-content')).toContainText(person)
  assert.equal(new URL(android.url()).hash, '')
  await click(android, '办事')
  await expect(android.getByLabel('搜索服务')).toBeVisible()
  await noExtra()
  await android.getByLabel('搜索服务').fill('完整版')
  await expect(android.locator('body')).toContainText('没有找到相关服务')
  await click(android, '我的')
  await expect(android.getByRole('button', { name: '登录设备' })).toBeVisible()
  await noExtra()
  await android.goto(site + '/mobile/#materials')
  await click(android, '提交材料')
  await android.getByLabel('材料标题').fill('回执样件')
  const original = await sharp({ create: { width: 64, height: 48, channels: 3, background: '#584678' } })
    .png()
    .toBuffer()
  await android
    .getByLabel('材料文件')
    .setInputFiles({ name: 'check.png', mimeType: 'image/png', buffer: original })
  await expect(android.getByAltText('待提交图片预览')).toBeVisible()
  await click(android, '确认提交材料')
  let scheme
  cdp.on('Page.frameRequestedNavigation', (e) => {
    if (e.url.startsWith('qinghe-save:')) scheme = e.url
  })
  const response = android.waitForResponse((r) => r.url() === site + '/api/mobile/material-ticket')
  await click(android, '下载第 1 版')
  const pass = await (await response).json()
  await expect.poll(() => Boolean(scheme)).toBeTruthy()
  assert.ok(scheme === 'qinghe-save://material/' + pass.ticket + '?name=' + pass.name)
  assert.equal(db.one("SELECT count(*) n FROM material_events WHERE action='下载文件'").n, 0)
  const saved = await android.evaluate(async (ticket) => {
    const file = await fetch('/api/mobile/material-file', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket }),
    })
    if (!file.ok) throw Error('Failed to save ' + file.status)
    return [...new Uint8Array(await file.arrayBuffer())]
  }, pass.ticket)
  assert.deepEqual(Buffer.from(saved), original)
  assert.equal(db.one("SELECT count(*) n FROM material_events WHERE action='下载文件'").n, 1)
  await call(
    android,
    'save',
    {
      key: 'requests',
      row: { employeeId: id, type: '离职', startDate: day(now().slice(0, 10), 60), reason: '工作台入口验收' },
    },
    staff,
  )
  await call(android, 'logout', {}, staff)
  await android.goto(site + '/mobile/')
  await android.reload()
  await login(android, 'admin', password)
  await expect(android.locator('.mv-desktop-note')).toContainText('审批中心')
  await expect(android.locator('.mv-approval button').filter({ hasText: '人事审批' })).toHaveCount(0)
  await android.goto(site + '/mobile/#chat')
  const input = android.getByLabel('输入办事需求')
  await input.fill('待我审批的离职申请')
  await input.press('Enter')
  await click(android, '查看待我审批申请')
  await expect(android.locator('.qda-notice')).toContainText('此事项请在电脑工作台打开')
  assert.equal(new URL(android.url()).pathname, '/mobile/')
  assert.ok(!paths.some((p) => ['/', '/mobile/worker.js', '/api/materials/download'].includes(p)))
  assert.equal(
    await android.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length),
    0,
  )
  await android.close()
}
async function cacheCheck(page) {
  const clean = await page.evaluate(
    async (markers) => {
      const text = JSON.stringify([localStorage, sessionStorage])
      return !markers.some((v) => text.includes(v)) && !(await indexedDB.databases()).length
    },
    [person, reason, staffPassword, 'QA037'],
  )
  assert.ok(clean, '手机上下文不应持久化个人资料或创建离线业务数据库')
  const state = await page.evaluate(async () => {
    const all = []
    for (const name of await caches.keys()) {
      const cache = await caches.open(name)
      for (const req of await cache.keys())
        all.push({ url: req.url, body: await (await cache.match(req)).text() })
    }
    return all
  })
  assert.deepEqual(
    state.map((x) => x.url),
    [site + '/mobile/offline.html'],
  )
  assert.ok(
    state[0].body.includes('暂时连不上工作台') &&
      !state[0].body.includes(person) &&
      !state[0].body.includes(reason),
  )
}

try {
  const tls = credentials()
  const pin = createHash('sha256')
    .update(new X509Certificate(tls.cert).publicKey.export({ type: 'spki', format: 'der' }))
    .digest('base64')
  proxy = createServer(tls, forward).listen(0, ip)
  await once(proxy, 'listening')
  const host = domain + ':' + proxy.address().port
  site = 'https://' + host
  process.env.QH_SITE_ORIGIN = site + '/'
  await start()
  assert.deepEqual(await preflight(tls.cert, site), { demo: false, androidReady: true })
  for (const origin of [undefined, 'https://' + domain, site + '/', 'http://' + host, 'https://other.test']) {
    assert.deepEqual(await preflight(tls.cert, origin), { demo: false })
  }
  await rejected({})
  await rejected({ host })
  await rejected({ host, 'x-forwarded-proto': 'http' })
  await rejected({ host: 'other.test', 'x-forwarded-proto': 'https' })
  await rejected({ host, 'x-forwarded-proto': 'https', origin: 'http://' + host }, 'POST')

  browser = await chromium.launch({
    channel: 'chrome',
    args: [
      '--host-resolver-rules=MAP ' + domain + ' ' + ip + ', MAP * ~NOTFOUND',
      '--no-proxy-server',
      '--ignore-certificate-errors-spki-list=' + pin,
    ],
  })
  const desk = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const phone = await browser.newPage({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 375, height: 812 },
  })
  for (const page of [desk, phone]) {
    page.setDefaultTimeout(8000)
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('response', (res) => {
      if (res.status() >= 500) errors.push(res.status() + ' ' + new URL(res.url()).pathname)
    })
  }
  await desk.goto(site)
  const admin = await login(desk, 'admin', password)
  assert.ok(admin)
  assert.deepEqual(await call(desk, 'mobile/link'), { mode: 'hosted', url: site + '/mobile/' })
  await call(desk, 'mobile/link', { action: 'open', address: ip }, admin, 403)
  const { id } = await call(
    desk,
    'save',
    {
      key: 'employees',
      row: {
        code: 'QA037',
        name: person,
        department: '管理部',
        position: '仓管员',
        hireDate: now().slice(0, 10),
        shiftId: 'day',
        salary: 4300,
      },
    },
    admin,
  )
  await call(
    desk,
    'account',
    { username: 'hosted', employeeId: id, password: staffPassword, role: 'staff' },
    admin,
  )
  await click(desk, '连接手机端')
  const dialog = desk.locator('dialog:visible').last()
  await expect(dialog).toContainText('扫码登录企业手机端')
  await expect(dialog).not.toContainText('开启同网演示')
  const png = await dialog.getByRole('img', { name: '青禾人事手机入口二维码' }).screenshot()
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const qr = jsQR(new Uint8ClampedArray(data), info.width, info.height)
  assert.equal(qr?.data, site + '/mobile/')
  await expect(dialog.getByLabel('手机入口地址')).toHaveValue(qr.data)
  await click(dialog, '完成')

  await phone.goto(qr.data)
  await expect(phone.locator('body')).toContainText('登录你的企业工作台')
  await expect(phone.locator('body')).not.toContainText('选择体验身份')
  assert.deepEqual(await call(phone, 'info'), { demo: false })
  await call(phone, 'login', { username: 'staff', password: 'Qinghe2026!' }, null, 401)
  await call(phone, 'mobile/home', undefined, null, 401)
  await expect(phone.getByRole('button', { name: '添加到桌面' })).toBeVisible()
  await manifest(phone)
  await login(phone, 'hosted', staffPassword)
  await expect(phone.locator('#mobile-content')).toContainText(person)
  await click(phone, '上班打卡')
  const punch = phone.waitForResponse((r) => r.url().endsWith('/api/mobile/action'))
  await click(phone, '确认上班打卡')
  assert.equal((await punch).status(), 200)
  await expect(phone.locator('#mobile-content')).toContainText('上班打卡成功')
  const home = await call(phone, 'mobile/home')
  const timestamp = home.punch.record.inTime
  assert.match(timestamp, /^\d\d:\d\d$/)
  const nav = async (name) => {
    await desk.locator('nav').first().getByText(name, { exact: true }).first().click()
    await expect(desk.locator('.work h1')).toHaveText(name)
  }
  await nav('考勤管理')
  await expect(desk.locator('tbody tr').filter({ hasText: person })).toContainText(timestamp)
  await nav('审批中心')
  await click(phone, '返回')
  await click(phone, '办事')
  await expect(phone.getByRole('button', { name: '添加到桌面' })).toBeVisible()
  await expect(phone.getByRole('button', { name: '打开完整版' })).toBeVisible()
  await phone
    .getByRole('button', { name: /加班申请/ })
    .first()
    .click()
  await phone.getByLabel('加班日期').fill(day(home.today, 3))
  await phone.getByLabel('加班时长').fill('1.5')
  await phone.getByLabel('申请事由').fill(reason)
  await click(phone, '核对申请')
  const save = phone.waitForResponse((r) => r.url().endsWith('/api/mobile/action'))
  await click(phone, '确认提交')
  const r = await save
  assert.equal(r.status(), 200)
  const { id: requestId } = await r.json()
  const row = desk.locator('tbody tr').filter({ hasText: reason })
  await expect(row).toContainText(person, { timeout: 9000 })
  await click(row, '查看')
  await dialog.getByLabel('审批意见').fill('已核对工序安排')
  let confirmation
  desk.once('dialog', async (d) => {
    confirmation = d.message()
    await d.accept()
  })
  await click(dialog, '通过')
  await expect(dialog).toHaveCount(0)
  assert.ok(confirmation?.includes(person) && confirmation.includes('加班'))
  await expect(phone.locator('#mobile-content')).toContainText('已通过', { timeout: 9000 })
  await cacheCheck(phone)

  // Drop the test proxy's sockets for new requests, including service worker traffic.
  disconnected = true
  const fallback = await phone.goto(qr.data)
  assert.ok(fallback.fromServiceWorker())
  await expect(phone.getByRole('heading')).toHaveText('暂时连不上工作台')
  await expect(phone.locator('body')).not.toContainText(person)
  assert.ok(
    await phone.evaluate(async () =>
      fetch('/api/mobile/home').then(
        () => false,
        () => true,
      ),
    ),
  )
  await cacheCheck(phone)
  await desk.close()
  await stop()
  await start()
  disconnected = false
  await phone.getByRole('link', { name: '重新连接' }).click()
  await expect(phone.locator('#mobile-content')).toContainText(person)
  const history = await call(phone, 'mobile/request?id=' + encodeURIComponent(requestId))
  assert.equal(history.person.id, id)
  assert.equal(history.request.status, '已通过')
  assert.equal(history.request.reason, reason)
  const records = await call(phone, 'mobile/attendance?month=' + home.today.slice(0, 7))
  assert.equal(records.items.find((x) => x.date === home.today)?.inTime, timestamp)
  await cacheCheck(phone)

  await androidSave(id)
  assert.deepEqual(errors, [])
  console.log(
    '通过 企业 HTTPS · 安卓核验与版本升级、正式二维码、Secure Cookie、打卡与审批双端联动、PWA 清单、仅离线页缓存、独立企业库重启、安卓保存交接',
  )
} finally {
  await browser?.close()
  if (proxy?.listening) {
    const done = once(proxy, 'close')
    proxy.close()
    proxy.closeAllConnections()
    await done
  }
  await stop()
  rmSync(dir, { force: true, recursive: true, maxRetries: 3 })
}
