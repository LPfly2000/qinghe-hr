import { chromium, expect } from '@playwright/test'
import { createApp } from '../server/index.js'
import { connect } from '../server/db.js'
import { once } from 'node:events'
import assert from 'node:assert/strict'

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
  const a = await browser.newPage()
  a.on('pageerror', (e) => errors.push(e.message))
  a.setDefaultTimeout(4300)
  async function login(page, role) {
    await page.goto(url)
    await click(page, role)
    await page.locator('nav').waitFor({ state: 'attached' })
    await nav(page, '员工服务')
    await expect(page.locator('.ess-name')).toBeVisible()
  }
  async function width() {
    assert.ok((await p.evaluate(() => document.documentElement.scrollWidth)) <= viewport.width)
  }
  try {
    await login(p, '员工')
    await width()
    if (process.env.ESS_PREVIEW)
      await p.screenshot({ path: process.env.ESS_PREVIEW + viewport.width + '.png', fullPage: true })
    await click(p, '更正手机号')
    await dialog.getByLabel('新手机号').fill('19900000001')
    await click(dialog, '提交更正')
    await expect(p.locator('.ess-row').filter({ hasText: '手机更正' })).toContainText('待核对')
    await login(a, '管理员')
    await click(a, '人事受理')
    await a.locator('.ess-row').filter({ hasText: '手机更正' }).first().click()
    const review = a.locator('dialog:visible')
    await review.getByLabel('办理意见').fill('已核对本人')
    await click(review, '核实通过')
    await review.waitFor({ state: 'hidden' })
    await p.reload()
    await expect(p.locator('.ess-panel').first()).toContainText('19900000001')
    await click(p, '在职证明')
    await dialog.getByLabel('事项说明').fill('用于核对样稿')
    await click(dialog, '提交工单')
    await dialog.waitFor({ state: 'hidden' })
    await a.reload()
    await click(a, '人事受理')
    await a.getByLabel('查找工单').fill('在职证明')
    await a.locator('.ess-row b').getByText('在职证明', { exact: true }).first().click()
    await expect(review).toContainText('用于核对样稿')
    await review.getByLabel('办理意见').fill('请先核对内容')
    await click(review, '生成样稿并答复')
    await review.waitFor({ state: 'hidden' })
    await nav(p, '消息中心')
    await click(p, '生成在职证明样稿')
    await expect(p.locator('.work h1')).toHaveText('员工服务')
    await expect(dialog).toContainText('未经签章')
    await width()
    await click(dialog, '关闭工单')
    await dialog.waitFor({ state: 'hidden' })
    await click(p, '我的工单')
    await expect(p.locator('.ess-row').filter({ hasText: '已关闭' }).first()).toBeVisible()
    await click(p, '工资单')
    await click(p, '显示金额')
    await expect(p.locator('.ess-row').first()).toContainText('¥')
    await click(p, '假期余额')
    for (const [name, field] of [
      ['请假', '开始日期'],
      ['报销', '费用事由'],
      ['补卡', '申请事项日期'],
    ]) {
      await click(p, name)
      await expect(dialog.getByLabel(field).first()).toBeVisible()
      await p.keyboard.press('Escape')
      await dialog.waitFor({ state: 'hidden' })
    }
    await p.getByRole('button', { name: /我的待办/ }).click()
    await p.locator('.ess-row').filter({ hasText: '自评' }).first().click()
    await expect(dialog.getByLabel('自评分').first()).toBeVisible()
    await p.keyboard.press('Escape')
    await dialog.waitFor({ state: 'hidden' })
    await click(p, '业务记录')
    await p.locator('.ess-row').filter({ hasText: '培训与学习' }).first().click()
    await expect(dialog).toContainText('课程名称')
    await p.keyboard.press('Escape')
    assert.deepEqual(errors, [])
    console.log(title + ' 资料更正、受理、证明、工资及自助入口验证通过')
  } finally {
    await p.close()
    await a.close()
    await new Promise((r) => server.close(r))
    db.close()
  }
}
try {
  for (const v of [mobile, desktop]) await run(v)
} finally {
  await browser.close()
}
