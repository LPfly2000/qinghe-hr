import { chromium } from '@playwright/test'
import { mkdirSync } from 'node:fs'
const dir = 'docs/预览'
mkdirSync(dir, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.on('pageerror', (e) => console.error(e))
  await page.goto('http://127.0.0.1:4173/')
  await page.getByText('管理员', { exact: true }).click()
  await page.locator('nav').waitFor()
  for (const name of [
    '工作台',
    '员工档案',
    '智能助手',
    '业务应用',
    '排班管理',
    '绩效考核',
    '开放接口',
    '人力报表',
  ]) {
    await page.locator('nav').getByText(name, { exact: false }).first().click()
    await page.waitForTimeout(260)
    await page.screenshot({ path: dir + '/' + name + '.png', fullPage: true })
  }
  await page.locator('nav').getByText('工作台').click()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.waitForTimeout(260)
  await page.screenshot({ path: dir + '/移动工作台.png', fullPage: true })
} finally {
  await browser.close()
}
