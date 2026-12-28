import { chromium, expect } from '@playwright/test'
import { createApp } from '../server/index.js'
import { connect, now, day } from '../server/db.js'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

process.env.QH_STAGE = '1'
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const desktop = { width: 1440, height: 950 },
  mobile = { width: 360, height: 740 }
const nav = async (p, name) => {
  const opener = p.getByRole('button', { name: '打开导航', exact: true })
  if (await opener.isVisible()) await opener.click()
  await p.locator('nav').getByText(name, { exact: true }).click()
  await expect(p.locator('.work h1')).toHaveText(name)
}
const click = (root, name) => root.getByRole('button', { name, exact: true }).first().click()
async function run(viewport) {
  const db = connect(':memory:', true)
  const server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const errors = []
  const p = await browser.newPage({ viewport, isMobile: viewport === mobile, hasTouch: viewport === mobile })
  const title = viewport === mobile ? '手机端' : '桌面端'
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('dialog', (d) => d.accept())
  p.setDefaultTimeout(4800)
  const dialog = p.locator('dialog:visible')
  const field = (name) => dialog.getByLabel(name).first()
  const save = async () => {
    await click(dialog, '保存部门')
    await dialog.waitFor({ state: 'hidden' })
  }
  const row = (name) => p.locator('tbody tr').filter({ has: p.getByRole('button', { name, exact: true }) })
  const width = async () =>
    assert.ok((await p.evaluate(() => document.documentElement.scrollWidth)) <= viewport.width)
  try {
    await p.goto(url)
    await click(p, '管理员')
    await p.locator('nav').waitFor({ state: 'attached' })
    await nav(p, '组织架构')
    await expect(row('生产部')).toBeVisible()
    await width()
    await click(p, '新增部门')
    await field('部门名称').fill('工厂管理中心')
    await field('核定编制').fill('0')
    await save()
    await expect(row('工厂管理中心')).toBeVisible()
    await click(row('生产部'), '生产部')
    await expect(p.locator('.org-tools h2')).toHaveText('生产部')
    await click(p, '编辑部门')
    await field('上级部门').selectOption({ label: '工厂管理中心' })
    await field('核定编制').fill('60')
    await field('部门负责人').selectOption('e11')
    await save()
    await expect(p.locator('.org-tools small')).toHaveText('工厂管理中心 / 生产部')
    await expect(row('生产部')).not.toContainText('未绑定')
    await expect(row('生产部')).toContainText('陈远')
    await expect(row('生产部').locator('td').nth(3)).toHaveText('60')
    await width()
    if (process.env.ORG_PREVIEW)
      await p.screenshot({ path: process.env.ORG_PREVIEW + viewport.width + '.png', fullPage: true })
    await click(p, '展开或收起工厂管理中心')
    await expect(row('生产部')).toHaveCount(0)
    await p.getByLabel('筛选部门').fill('装配技师')
    await expect(row('生产部')).toHaveCount(1)
    const file = p.waitForEvent('download')
    await click(p, '导出')
    const csv = readFileSync(await (await file).path(), 'utf8')
    assert.ok(csv.includes('生产部,工厂管理中心,陈远'))
    assert.ok(!csv.includes('财务部'))
    await p.getByLabel('任职日期').fill(day(now().slice(0, 10), -1))
    await expect(p.locator('.org-reminder')).toContainText('缺少任职依据')
    await expect(p.getByRole('button', { name: '新增部门' })).toHaveCount(0)
    await click(p, '回到今天')
    await expect(row('生产部')).toHaveCount(1)
    await click(row('生产部'), '生产部')
    await p.getByLabel('查找人员').fill('QH0012')
    await p.locator('.org-members button').first().click()
    await expect(field('工号')).toHaveValue('QH0012')
    await p.keyboard.press('Escape')
    await width()
    assert.deepEqual(errors, [])
    console.log(title + '组织层级、编制、人员、筛选、历史查询与导出通过')
  } finally {
    await p.close()
    await new Promise((r) => server.close(r))
    db.close()
  }
}
try {
  for (const v of [mobile, desktop]) await run(v)
} finally {
  await browser.close()
}
