// QH_STAGE=1 npm run build && QH_STAGE=1 node qa/mobile-link.mjs
// No LAN exposure, real user profile, screenshots on disk or durable data.
import { chromium, expect } from '@playwright/test'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import jsQR from 'jsqr'
import { createApp } from '../server/index.js'
import { connect, now, day } from '../server/db.js'
process.env.QH_STAGE = '1'
const local = '127.0.0.1'
const db = connect(':memory:', true)
const app = createApp(db, {
  pairing: { available: () => [{ name: 'test', address: local }], testLoopback: true, lifetime: 120000 },
})
const server = app.listen(0, local)
await once(server, 'listening')
const root = 'http://' + local + ':' + server.address().port
const btn = (scope, name) => scope.getByRole('button', { name, exact: true }).first()
const click = (scope, name) => btn(scope, name).click()
const errors = []
let browser, desk, mobile
try {
  browser = await chromium.launch({ channel: 'chrome' })
  desk = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  mobile = await browser.newPage({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
    serviceWorkers: 'block',
  })
  const streams = new Set()
  for (const p of [desk, mobile]) {
    p.setDefaultTimeout(6000)
    await p.addInitScript(() => {
      window.liveFrames = []
      const Native = window.EventSource
      window.EventSource = class extends Native {
        constructor(url, options) {
          super(url, options)
          this.addEventListener('message', (event) => window.liveFrames.push(event.data))
        }
      }
    })
    p.on('dialog', (d) => d.accept())
    p.on('pageerror', (e) => errors.push(e.message))
    p.on('response', (r) => {
      if (r.status() >= 500) errors.push(r.status() + ' ' + new URL(r.url()).pathname)
      if (r.url().endsWith('/api/live') && r.status() === 200) streams.add(p)
    })
  }
  await mobile.addInitScript(() => {
    Object.defineProperty(window.crypto, 'randomUUID', { value: undefined })
  })
  await desk.goto(root)
  await click(desk, '管理员')
  await click(desk, '连接手机端')
  const dlg = desk.locator('dialog:visible').last()
  await click(dlg, '开启同网演示')
  // Decode the pixels the employee would actually scan, not the input value or SVG markup.
  const png = await dlg.locator('.md-link-code svg').first().screenshot()
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const qr = jsQR(new Uint8ClampedArray(data), info.width, info.height)
  assert.ok(qr, '二维码读取失败')
  assert.ok(qr.data === (await dlg.getByLabel('手机入口地址').inputValue()), '二维码和文字链接不一致')
  const link = new URL(qr.data)
  assert.equal(link.hostname, local)
  assert.equal(link.pathname, '/mobile/')
  assert.ok(link.hash.startsWith('#pair='))
  assert.ok(link.origin !== root)
  await mobile.goto(link.href)
  await expect(mobile.getByRole('heading', { name: '选择体验身份' })).toBeVisible()
  assert.equal(new URL(mobile.url()).hash, '')
  assert.equal(await mobile.evaluate(() => typeof crypto.randomUUID), 'undefined')
  await expect(mobile.getByRole('button', { name: /管理员/ })).toHaveCount(0)
  await expect(mobile.getByRole('button', { name: /部门主管/ })).toHaveCount(1)
  await mobile.getByRole('button', { name: /^员工/ }).first().click()
  await expect(dlg).toContainText('手机已配对', { timeout: 6500 })
  await expect(dlg.getByLabel('手机入口地址')).toHaveCount(0)
  await click(dlg, '完成')
  await desk.locator('nav').first().getByText('审批中心', { exact: true }).first().click()
  await expect(desk.locator('.work h1')).toHaveText('审批中心')
  const reason = '员工手机联动验收'
  const empty = desk.waitForResponse(
    (res) => res.url().includes('/api/list/requests?') && new URL(res.url()).searchParams.get('q') === reason,
  )
  await desk.getByPlaceholder('搜索当前列表').fill(reason)
  assert.equal((await (await empty).json()).items.length, 0)
  await expect(desk.locator('tbody tr').filter({ hasText: reason })).toHaveCount(0)
  await click(mobile, '办事')
  await mobile
    .getByRole('button', { name: /加班申请/ })
    .first()
    .click()
  await mobile.getByLabel('加班日期').fill(day(now().slice(0, 10), 17))
  await mobile.getByLabel('加班时长').fill('1.5')
  await mobile.getByLabel('申请事由').fill(reason)
  await click(mobile, '核对申请')
  await expect.poll(() => streams.size).toBe(2)
  const action = mobile.waitForResponse((res) => res.url().endsWith('/api/mobile/action'))
  const changes = (page) => page.evaluate(() => window.liveFrames.filter((x) => x === 'changed').length)
  const beforeDesk = await changes(desk)
  const start = Date.now()
  await click(mobile, '确认提交')
  const saved = await action
  assert.equal(saved.status(), 200)
  const { id } = await saved.json()
  const query = () => db.byId('requests', id)
  assert.equal(query().employeeId, 'e12')
  assert.equal(query().status, '待审批')
  const row = desk.locator('tbody tr').filter({ hasText: reason })
  await expect(row).toBeVisible({ timeout: 7000 })
  const up = Date.now() - start
  assert.ok(up < 8500)
  assert.ok((await changes(desk)) > beforeDesk)
  await click(row, '查看')
  await dlg.getByLabel('审批意见').fill('联动核对完毕')
  const beforeMobile = await changes(mobile)
  const before = Date.now()
  await click(dlg, '通过')
  await expect(dlg).toHaveCount(0)
  await expect(mobile.locator('#mobile-content')).toContainText('已通过', { timeout: 7000 })
  const down = Date.now() - before
  assert.ok((await changes(mobile)) > beforeMobile)
  for (const device of [desk, mobile]) {
    assert.ok(
      await device.evaluate(() =>
        window.liveFrames.every((x) => ['ready', 'changed', 'recheck'].includes(x)),
      ),
    )
  }
  assert.equal(query().status, '已通过')
  assert.equal(query().comment, '联动核对完毕')
  assert.equal(db.one('SELECT count(*) n FROM requests WHERE reason=?', reason).n, 1)
  await click(desk, '连接手机端')
  await mobile.evaluate(() => {
    window.trialStopped = false
    window.addEventListener(
      'qh-trial-ended',
      () => {
        window.trialStopped = true
      },
      { once: true },
    )
  })
  const stopping = Date.now()
  await click(dlg, '关闭同网演示')
  await expect(mobile.locator('body')).toContainText('同网演示已结束', { timeout: 2500 })
  const cleared = Date.now() - stopping
  assert.ok(cleared < 2500)
  assert.equal(await mobile.evaluate(() => window.trialStopped), true)
  await expect(mobile.locator('#mobile-content')).toHaveCount(0)
  await expect(mobile.locator('body')).not.toContainText(reason)
  await expect(mobile.locator('body')).not.toContainText('联动核对完毕')
  await expect(desk.locator('body')).not.toContainText('同网演示已结束')
  await expect(btn(dlg, '开启同网演示')).toBeVisible()
  assert.equal(db.one("SELECT count(*) n FROM sessions WHERE username='staff'").n, 0)
  assert.equal(db.one("SELECT count(*) n FROM sessions WHERE username='admin'").n, 1)
  assert.equal(query().status, '已通过')
  // A separate origin allows two roles in one actual browser profile. Merely
  // changing the port would share cookies and silently swap the desktop login.
  const opened = desk.context().waitForEvent('page', { timeout: 6000 })
  await dlg.getByRole('link', { name: /单独登录员工/ }).click()
  const preview = await opened
  preview.setDefaultTimeout(6500)
  await preview.getByRole('button', { name: /^员工/ }).first().click()
  await expect(preview.locator('.qda-mini')).toBeVisible()
  assert.equal(new URL(preview.url()).hostname, 'localhost')
  const who = (p) => p.evaluate(async () => (await (await fetch('/api/mobile/home')).json()).user.role)
  assert.equal(await who(preview), 'staff')
  assert.equal(await who(desk), 'admin')
  await expect(dlg).toBeVisible()
  await preview.close()
  assert.deepEqual(errors, [])
  console.log(
    'PASS 二维码实读、独立设备、无 randomUUID、员工加班 → 管理员审批 → 手机回显、SQLite 单笔与关闭清理、同一浏览器双身份',
    { up, down, cleared },
  )
} catch (e) {
  for (const p of [desk, mobile])
    if (p && !p.isClosed())
      console.error((await p.locator('body').innerText()).replace(/#pair=\S+/g, '').slice(-700))
  throw e
} finally {
  await browser?.close()
  app.locals.stopPairing()
  app.locals.endLive()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
