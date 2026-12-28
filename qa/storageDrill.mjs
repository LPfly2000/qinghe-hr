// Isolated disposable files and ports only.
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync, readdirSync, existsSync } from 'node:fs'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, expect } from '@playwright/test'
import { connect } from '../server/db.js'
import { createApp } from '../server/index.js'
import { rehearse } from '../server/storage.js'
assert(process.env.QH_STAGE === '1' && existsSync(new URL('../.sandbox/stage/index.html', import.meta.url)))
const dir = mkdtempSync(join(tmpdir(), 'qh-browser-drill-'))
const archive = join(dir, 'archive')
process.env.QH_BACKUP_DIR = archive
const servers = [],
  errors = []
let browser
const button = (p, name) => p.getByRole('button', { name, exact: true }).first()
async function serve(file) {
  const db = connect(file, true),
    server = createApp(db).listen(0, '127.0.0.1')
  servers.push({ db, server })
  await once(server, 'listening')
  return 'http://127.0.0.1:' + server.address().port
}
async function login(ctx, url, drill) {
  const page = await ctx.newPage()
  page.setDefaultTimeout(6500)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(url)
  if (drill) await expect(page.getByText(/恢复演练 · 独立副本/).first()).toBeVisible()
  await button(page, '管理员').click()
  await page.locator('nav').waitFor({ state: 'attached' })
  if (await button(page, '打开导航').isVisible()) await button(page, '打开导航').click()
  await page.locator('nav').getByText('数据管理', { exact: true }).click()
  await expect(page.locator('.work h1')).toHaveText('数据管理')
  return page
}
try {
  browser = await chromium.launch({ channel: 'chrome' })
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const base = await serve(join(dir, 'test.sqlite'))
  const original = await login(context, base, false)
  await expect(original.locator('.ds-health')).toContainText('尚无可信副本')
  await button(original, '创建备份').click()
  await expect(original.locator('.ds-health')).toContainText('1 / 30 份')
  await button(original, '校验备份').click()
  await expect(original.locator('.ds-row')).toContainText('复核于')
  const event = original.waitForEvent('download')
  await button(original, '导出核验清单').click()
  const download = await event
  const manifest = JSON.parse(readFileSync(await download.path(), 'utf8'))
  assert.equal(manifest.copies.length, 1)
  assert.doesNotMatch(JSON.stringify(manifest), /admin|actor|username|staff/)
  const item = manifest.copies[0]
  await original.setViewportSize({ width: 360, height: 740 })
  assert(await original.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
  const target = await rehearse(join(archive, readdirSync(archive)[0], item.name), item.sha256)
  const drill = await login(context, await serve(target), true)
  await expect(drill.locator('.qh-drill-banner')).toBeVisible()
  await expect(drill).toHaveTitle(/恢复演练/)
  await expect(drill.locator('.ds')).toContainText('隔离演练库')
  await expect(button(drill, '创建备份')).toBeDisabled()
  await expect(button(drill, '导出核验清单')).toHaveCount(0)
  const cookies = (await context.cookies()).map((x) => x.name)
  assert(cookies.includes('qh_demo_session') && cookies.some((x) => x.startsWith('qh_drill_')))
  await original.reload()
  await expect(original.locator('.ds-health')).toContainText('1 / 30 份')
  assert.deepEqual(errors, [])
  console.log('通过：同浏览器独立登录、原备份核验与清单、360px 页面、演练提示与备份限制')
} finally {
  await browser?.close()
  for (const { db, server } of servers) {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  }
  rmSync(dir, { recursive: true, force: true })
}
