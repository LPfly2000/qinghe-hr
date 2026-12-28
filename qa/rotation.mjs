import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { chromium, expect } from '@playwright/test'
import { connect, day, now } from '../server/db.js'
import { createApp } from '../server/index.js'
assert(process.env.QH_STAGE === '1' && existsSync('.sandbox/stage/index.html'))
const db = connect(':memory:', true),
  server = createApp(db).listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch({ channel: 'chrome' })
const today = now().slice(0, 10),
  date = day(today, 70),
  holiday = day(date, 1),
  end = day(date, 6)
const errors = []
const click = (p, name) => p.getByRole('button', { name, exact: true }).first().click()
async function page(role, width) {
  const p = await browser.newPage({ viewport: { width, height: 820 } })
  p.setDefaultTimeout(6000)
  p.on('pageerror', (e) => errors.push(e.message))
  await p.goto(url)
  await p.getByText(role, { exact: true }).click()
  await p.locator('.qh-mobile[aria-label=打开导航],nav').first().waitFor({ state: 'attached' })
  p.on('response', (r) => {
    if (r.status() >= 400) errors.push(r.status() + ' ' + r.url())
  })
  if (width < 800) await click(p, '打开导航')
  await p.locator('nav').getByText('排班管理', { exact: true }).first().click()
  await expect(p.getByRole('heading', { name: '排班管理', exact: true })).toBeVisible()
  return p
}
async function width(p) {
  const dims = await p.evaluate(() => [
    document.documentElement.scrollWidth,
    innerWidth,
    ...[...document.querySelectorAll('.rotation,.rt-card,.rt-grid')].flatMap((x) =>
      x.scrollWidth > x.clientWidth + 1 ? [x.className, x.scrollWidth, x.clientWidth] : [],
    ),
  ])
  assert.equal(dims[0], dims[1], JSON.stringify(dims))
  assert.equal(dims.length, 2, JSON.stringify(dims))
}
try {
  const a = await page('管理员', 1350)
  await click(a, '工作日历')
  await a.getByLabel('工作日历月份').fill(holiday.slice(0, 7))
  await a.getByRole('button', { name: new RegExp('^' + holiday) }).click()
  await a.getByLabel('日历说明').fill('集中休假')
  await click(a, '保存日历')
  await expect(a.locator('.rt-mini')).toContainText('集中休假')
  await a.setViewportSize({ width: 360, height: 820 })
  await width(a)
  await click(a, '周期排班')
  await a.getByLabel('开始日期').fill(date)
  await a.getByLabel('结束日期').fill(end)
  await click(a, '隔日上班')
  await a.getByLabel('搜索排班成员').fill('QH0012')
  await a.locator('.rt-members').getByRole('checkbox').check()
  await a.getByText('我的班组', { exact: false }).click()
  await a.getByLabel('班组名称').fill('一车间')
  await click(a, '保存班组')
  await expect(a.getByText('我的班组 · 1 份')).toBeVisible()
  await width(a)
  await click(a, '预览周期排班')
  await expect(a.locator('.rt-details')).toContainText('集中休假')
  const promise = a.waitForEvent('download')
  await click(a, '下载预检表')
  const file = await promise
  assert.ok(readFileSync(await file.path(), 'utf8').includes('QH0012'))
  await file.delete()
  await width(a)
  await expect(a.locator('.eq-preview')).toContainText('4 人次需核对')
  await expect(a.getByRole('button',{name:'发布 7 人次'})).toBeDisabled()
  await a.getByLabel(/已核对覆盖/).check()
  await click(a, '发布 7 人次')
  await expect(a.getByText('发布前核对')).toHaveCount(0)
  const entry = (id) => db.one('SELECT * FROM attendance WHERE employeeId=? AND date=?', id, date)
  assert.equal(entry('e12').shiftId, 'day')
  db.put('attendance', {
    id: 'rotation-night',
    date,
    employeeId: 'e11',
    shiftId: 'night',
    inTime: '',
    outTime: '',
    status: '',
  })
  const s = await page('员工', 360)
  for (const x of ['工作日历', '周期排班', '班次设置', '批量排班'])
    await expect(s.getByRole('button', { name: x, exact: true })).toHaveCount(0)
  await click(s, '调班申请')
  await s.getByLabel('调班日期').fill(date)
  await s.getByLabel('调班同事').selectOption('e11')
  await s.getByLabel('希望换入的班次').selectOption('night')
  await s.getByLabel('调班原因').fill('已与同事商量')
  await width(s)
  await click(s, '发送调班邀请')
  await expect(s.locator('.rt-open')).toContainText('待同事确认')
  const m = await page('部门主管', 360)
  await click(m, '调班申请')
  await m.locator('.rt-open').click()
  await click(m, '同意')
  await expect(m.locator('.rt-open')).toContainText('待主管审批')
  await width(m)
  await a.setViewportSize({ width: 1300, height: 850 })
  await click(a, '调班申请')
  await a.locator('.rt-open').click()
  await click(a, '批准并互换')
  await expect(a.locator('.rt-warning')).toContainText('班组交接与异常报告')
  assert.equal(entry('e12').shiftId,'day')
  await click(a,'确认预警并批准')
  await expect(a.locator('.rt-open')).toContainText('已调班')
  assert.equal(entry('e12').shiftId, 'night')
  assert.equal(entry('e11').shiftId, 'day')
  assert.ok(
    db.one("SELECT * FROM notices WHERE employeeId='e12' AND kind='swap' AND title LIKE '%已调班%'"),
  )
  assert.deepEqual(errors, [])
  console.log(
    '排班通过：日历、班组、隔日轮班、预检 CSV、发布、员工权限、同事确认、非当事人批准、调班提醒、360px 三角色',
  )
} catch (e) {
  for (const ctx of browser.contexts())
    for (const p of ctx.pages()) console.log((await p.locator('body').innerText()).slice(-430))
  console.log(errors)
  throw e
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
