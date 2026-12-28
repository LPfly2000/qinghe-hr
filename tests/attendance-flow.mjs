import { chromium, expect } from '@playwright/test'
import { connect, day, now } from '../server/db.js'
import { createApp } from '../server/index.js'
import { once } from 'node:events'

const db = connect(':memory:', true),
  server = createApp(db).listen(0, '127.0.0.1')
await once(server, 'listening')
const browser = await chromium.launch({ channel: 'chrome' })
const today = now().slice(0, 10),
  date = day(today, 42),
  errors = []
const url = 'http://127.0.0.1:' + server.address().port
const shot = async (page, name) => {
  if (process.env.QH_ATTENDANCE_SCREENSHOTS === '1')
    await page.screenshot({ path: '.sandbox/at-' + name + '.png' })
}
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 960 } })
  page.setDefaultTimeout(6500)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('dialog', (dlg) => dlg.accept())
  await page.goto(url)
  await page.getByText('管理员', { exact: true }).click()
  const nav = (label) => page.locator('nav').getByText(label, { exact: true }).first().click()
  const button = (label, parent = page) => parent.getByRole('button', { name: label, exact: true }).first()
  const click = (label, parent) => button(label, parent).click()
  const dialog = page.locator('dialog')
  const save = async (label = '保存') => {
    await click(label, dialog)
    await expect(dialog).toHaveCount(0)
  }
  const field = (name) => dialog.getByLabel(name, { exact: true })
  const view = page.locator('.attendance'),
    search = view.getByPlaceholder('搜索当前列表')
  await nav('排班管理')
  await expect(view.locator('table')).toBeVisible()
  await shot(page, 'week')
  await search.fill('QH0012')
  await click('批量排班')
  await field('开始日期').fill(date)
  await field('结束日期').fill(date)
  await field('班次').selectOption('night')
  await field('跳过周末').uncheck()
  await field('搜索员工').fill('QH0012')
  await click('选中筛选结果')
  await click('预检排班')
  await expect(dialog).toContainText('新增 1')
  await shot(page, 'preview')
  await save()
  await view.getByLabel('排班所在日期').fill(date)
  await expect(view.locator('tbody')).toContainText('夜班')
  await click('批量排班')
  await field('开始日期').fill(date)
  await field('结束日期').fill(date)
  await field('跳过周末').uncheck()
  await field('搜索员工').fill('QH0012')
  await click('选中筛选结果')
  await click('预检排班')
  await expect(dialog).toContainText('覆盖 1')
  await click('取消', dialog)
  await nav('考勤管理')
  await expect(view.locator('table')).toBeVisible()
  await shot(page, 'day')
  await click('导入考勤')
  await field('选择考勤 CSV').setInputFiles({
    name: 'test.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      '员工编号,打卡时间,方向\nQH0012,' + date + ' 20:05:00,IN\nQH0012,' + day(date, 1) + ' 04:55:00,OUT',
    ),
  })
  await click('预检文件')
  await expect(dialog).toContainText('可写入 1 人日')
  await shot(page, 'file-import')
  await save('确认导入')
  await search.fill('QH0012')
  await view.getByLabel('考勤日期').fill(date)
  await expect(view.locator('tbody')).toContainText('夜班')
  await click('编辑', view)
  await field('上班时间').fill('20:05')
  await field('下班时间').fill('04:55')
  await expect(field('下班在次日')).toBeChecked()
  await field('实际休息（分钟）').fill('30')
  await field('更正原因').fill('换班后核对原始台账')
  await shot(page, 'edit')
  await save()
  await expect(view.locator('tbody')).toContainText('8:20')
  await expect(view.locator('tbody')).toContainText('迟到')
  await expect(view.locator('tbody')).toContainText('早退')
  await click('编辑', view)
  await dialog.locator('summary').filter({ hasText: '人工更正' }).first().click()
  await expect(dialog).toContainText('换班后核对原始台账')
  await click('取消', dialog)
  await click('月度汇总')
  await expect(view.locator('tbody')).toContainText('8:20')
  await click('逐日核对')
  await expect(view.locator('table')).toBeVisible()
  await click('返回月度汇总')
  await view.getByLabel('考勤月份').fill(today.slice(0, 7))
  await search.clear()
  await expect(view.locator('tbody tr')).toHaveCount(12)
  await shot(page, 'month')
  await click('打卡')
  await expect(button('上班打卡', dialog)).toBeVisible()
  await shot(page, 'punch')
  await save('上班打卡')
  await click('打卡')
  await save('下班打卡')
  db.run(
    'INSERT INTO month_closures(month,actor,changedAt,reason,snapshot) VALUES(?,?,?,?,?)',
    date.slice(0, 7),
    'admin',
    now(),
    '浏览器锁定测试',
    '{}',
  )
  await nav('排班管理')
  await expect(view.locator('table')).toBeVisible()
  await view.getByLabel('排班所在日期').fill(date)
  await expect(view.locator('.at-lock')).toContainText('已月结')
  await search.fill('QH0012')
  await view.locator('table button').filter({ hasText: '夜班' }).first().click()
  await expect(dialog).toContainText('本月已月结')
  await expect(field('上班时间')).toBeDisabled()
  await expect(button('保存', dialog)).toHaveCount(0)
  await page.keyboard.press('Escape')
  await click('批量排班')
  await expect(dialog).toContainText('锁定日期将跳过')
  await click('取消', dialog)
  await click('重置', view)
  await expect(view.locator('table')).toBeVisible()
  await page.setViewportSize({ width: 360, height: 740 })
  await shot(page, 'week-mobile')
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(360)
  await click('打开导航')
  await nav('考勤管理')
  await expect(view.locator('table')).toBeVisible()
  await shot(page, 'day-mobile')
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(360)
  await click('月度汇总')
  await shot(page, 'month-mobile')
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(360)
  expect(errors).toEqual([])
  console.log('考勤体验回归通过，包括周排班预检、月度核对、异常标记、修正追溯、上下班及移动布局')
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
