import { chromium, expect } from '@playwright/test'
import { readFileSync, existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chapters } from '../shared/handbook.js'
import assert from 'node:assert/strict'
const root = resolve(import.meta.dirname, '..')
const b = await chromium.launch({ channel: 'chrome' })
const errors = []
try {
  const page = await b.newPage({ viewport: { width: 1330, height: 920 } })
  page.setDefaultTimeout(5500)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('request', (req) => {
    if (/^https?:/i.test(req.url())) errors.push('不应联网')
  })
  await page.goto(pathToFileURL(resolve(root, 'docs/企业试点验收.html')).href)
  const rows = page.locator('article:visible'),
    all = page.locator('article')
  await expect(rows).toHaveCount(30)
  await expect(page.locator('#counter')).toContainText('0 / 30')
  const links = await page
    .locator('.case a')
    .evaluateAll((xs) => xs.map((a) => decodeURIComponent(a.hash.slice(1))))
  for (const name of links)
    assert.ok(
      chapters.some((c) => c[1] === name),
      '手册章节不存在 ' + name,
    )
  if (process.env.QH_SHOTS) await page.screenshot({ path: resolve(root, '.sandbox/pilot-wide.png') })
  await page.addScriptTag({
    content: readFileSync(resolve(root, 'node_modules/axe-core/axe.min.js'), 'utf8'),
  })
  for (const width of [1330, 810, 640, 390, 320]) {
    await page.setViewportSize({ width, height: 830 })
    const loss = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)
    assert.ok(loss <= 1, '页面溢出 ' + width + ' ' + loss)
    if ([1330, 390].includes(width)) {
      if (width === 390 && process.env.QH_SHOTS)
        await page.screenshot({ path: resolve(root, '.sandbox/pilot-phone.png') })
      const issues = await page.evaluate(async () =>
        (
          await window.axe.run(document, { runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'] })
        ).violations.map((v) => [v.id, v.nodes[0].target, v.nodes[0].failureSummary]),
      )
      assert.deepEqual(issues, [])
    }
  }
  const gate = page.locator('#gate')
  await page.locator('#state').selectOption('key')
  const required = await rows.count()
  assert.ok(required > 5 && required < 30)
  await page.locator('#clear').click()
  const select = all.first().getByRole('combobox')
  assert.equal(await select.locator('option').count(), 3)
  await select.selectOption('1')
  await all.first().getByRole('textbox').fill('A-01，入职导入现场重跑')
  await page.locator('#section').selectOption('F')
  await expect(rows).toHaveCount(5)
  await rows.first().getByRole('combobox').selectOption('3')
  await expect(page.locator('#counter')).toContainText('1 / 29')
  await page.locator('#clear').click()
  await page.locator('#search').fill('入职导入现场重跑')
  await expect(rows).toHaveCount(1)
  await page.evaluate(() => window.dispatchEvent(new Event('beforeprint')))
  await expect(rows).toHaveCount(30)
  await page.evaluate(() => window.dispatchEvent(new Event('afterprint')))
  await expect(rows).toHaveCount(1)
  const receive = page.waitForEvent('download')
  await page.locator('#save').click()
  const saved = await receive,
    file = await saved.path(),
    state = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(state.cases.length, 30)
  await page.reload()
  await page.locator('#picker').setInputFiles(file)
  await expect(page.locator('#notice')).toContainText('已载入全部')
  await expect(page.locator('#counter')).toContainText('1 / 29')
  await expect(all.first().getByRole('textbox')).toHaveValue('A-01，入职导入现场重跑')
  const upload = async (o) =>
    page
      .locator('#picker')
      .setInputFiles({
        name: '验收.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(o)),
      })
  state.cases[0].status = 3
  await upload(state)
  await expect(page.locator('#notice')).toContainText('未导入')
  await expect(select).toHaveValue('1')
  for (const row of state.cases) row.status = 1
  state.cases[0].note = '<img onerror=alert(1)>'
  await upload(state)
  await expect(gate).toContainText('选定项目已核对')
  assert.equal(await page.locator('img').count(), 0)
  await select.selectOption('2')
  await expect(gate).toContainText('1 个关键项未通过')
  assert.deepEqual(errors, [])
  console.log(
    '通过 · 30 组现场验收项目，' +
      required +
      ' 个关键项，5 种宽度、2 组 axe 检查，筛选与打印还原、导入导出和异常文件保护',
  )
} finally {
  await b.close()
}
