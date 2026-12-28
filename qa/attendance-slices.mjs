import { chromium, expect } from '@playwright/test'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import assert from 'node:assert/strict'
import Papa from 'papaparse'
import { connect, day, now } from '../server/db.js'
import { createApp } from '../server/index.js'
assert(process.env.QH_STAGE === '1' && existsSync('.sandbox/stage/index.html'))
const db = connect(':memory:', true),
  server = createApp(db).listen(0, '127.0.0.1')
await once(server, 'listening')
const browser = await chromium.launch({ channel: 'chrome' })
try {
  const p = await browser.newPage(),
    today = now().slice(0, 10),
    future = day(today, 80)
  p.setDefaultTimeout(6500)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  await p.goto('http://127.0.0.1:' + server.address().port)
  await p.getByText('管理员', { exact: true }).click()
  const nav = (name) => p.locator('nav').getByText(name, { exact: true }).first().click()
  const button = (name) => p.locator('.attendance').getByRole('button', { name, exact: true }).first()
  async function csv() {
    const wait = p.waitForEvent('download')
    await button('导出').click()
    const file = await wait
    const data = Papa.parse(readFileSync(await file.path(), 'utf8')).data
    await file.delete()
    return data
  }
  await nav('考勤管理')
  await expect(button('导出')).toBeEnabled()
  const daily = await csv()
  assert.ok(daily.length > 13 && daily.slice(1).every((r) => r[3] === today))
  const input = p.getByLabel('考勤日期', { exact: true })
  let release
  const hold = new Promise((resolve) => (release = resolve))
  const request = p.waitForRequest(
    (req) => new URL(req.url()).searchParams.get('range') === 'day:' + future,
  )
  await p.route('**/api/workspace?*', async (route) => {
    if (new URL(route.request().url()).searchParams.get('range') === 'day:' + future) await hold
    await route.continue()
  })
  await input.fill(future)
  await request
  await expect(button('导出')).toBeDisabled()
  const late = p.waitForResponse((r) => new URL(r.url()).searchParams.get('range') === 'day:' + future)
  await input.fill(today)
  await expect(button('导出')).toBeEnabled()
  release()
  await late
  await expect(input).toHaveValue(today)
  assert.deepEqual(await csv(), daily)
  await button('月度汇总').click()
  await expect(button('导出')).toBeEnabled()
  const monthly = await csv()
  assert.ok(monthly.length > 13 && monthly.slice(1).every((r) => r[3] === today.slice(0, 7)))
  await button('逐日核对').click()
  await expect(button('导出')).toBeEnabled()
  const detail = await csv()
  assert.equal(new Set(detail.slice(1).map((r) => r[0])).size, 1)
  assert.equal(detail[1][0], monthly[1][0])
  await nav('排班管理')
  await expect(button('导出')).toBeEnabled()
  const week = await csv()
  assert.ok(week.length > 13 && week.every((r) => r.length === 10))
  assert.deepEqual(errors, [])
  console.log('跨页导出与乱序响应验证通过', {
    daily: daily.length - 1,
    monthly: monthly.length - 1,
    detail: detail.length - 1,
    week: week.length - 1,
  })
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
