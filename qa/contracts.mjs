// Run only against the stage build. Each invocation owns an isolated, in-memory company.
import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { createApp } from '../server/index.js'
import { connect, now, day } from '../server/db.js'
assert(
  process.env.QH_STAGE === '1' && existsSync(new URL('../.sandbox/stage/index.html', import.meta.url)),
  '请先运行 QH_STAGE=1 npm run build，再用 QH_STAGE=1 node qa/contracts.mjs',
)
const db = connect(':memory:', true),
  server = createApp(db).listen(0, '127.0.0.1')
await once(server, 'listening')
const browser = await chromium.launch({ channel: 'chrome' })
const url = 'http://127.0.0.1:' + server.address().port
const errors = []
const button = (root, name) => root.getByRole('button', { name, exact: true }).first()
const click = (root, name) => button(root, name).click()
const dialog = (p) => p.locator('dialog:visible')
const field = (p, name) => dialog(p).getByLabel(name).first()
const on = now().slice(0, 10)
const row = (p, s = 'QA-HT-01') => p.locator('tbody tr').filter({ hasText: s }).first()
const tabs = (p, text) => p.locator('.ct-tabs button').filter({ hasText: text })
const fit = async (p) => {
  const bounds = await p.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    window: window.innerWidth,
    panels: [...document.querySelectorAll('dialog[open] .fields,.ct-ledger')].map((el) => [
      el.scrollWidth,
      el.clientWidth,
    ]),
  }))
  assert(bounds.document <= bounds.window + 2, JSON.stringify(bounds))
  for (const [w, size] of bounds.panels) assert(w <= size + 2, JSON.stringify(bounds))
}
async function nav(p) {
  if (await button(p, '打开导航').isVisible()) await click(p, '打开导航')
  await p.locator('nav').getByText('业务应用', { exact: true }).first().click()
  await p.locator('.tile').filter({ hasText: '合同台账' }).click()
  await expect(p.locator('.work h1')).toHaveText('合同台账')
  await expect(p.locator('.ct-tabs')).not.toContainText('—')
  await fit(p)
}
async function user(role, mobile) {
  const p = await browser.newPage(
    mobile
      ? { isMobile: true, hasTouch: true, viewport: { width: 360, height: 740 } }
      : { viewport: { width: 1440, height: 900 } },
  )
  p.setDefaultTimeout(7000)
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('response', (r) => {
    if (r.status() >= 500) errors.push(r.status() + ' ' + r.url())
  })
  await p.goto(url)
  await click(p, role)
  await p.locator('nav').waitFor({ state: 'attached' })
  await nav(p)
  return p
}
async function save(p, label = '保存') {
  await fit(p)
  const response = p.waitForResponse((r) => r.url().endsWith('/api/contracts'))
  await click(dialog(p), label)
  await expect(dialog(p)).toHaveCount(0)
  assert.equal((await response).status(), 200)
}
async function verify(p, id) {
  await click(row(p, id), '核验')
  await dialog(p).getByRole('checkbox').check()
  await save(p, '确认核验')
}
async function reload(p) {
  await p.reload()
  await p.locator('nav').waitFor({ state: 'attached' })
  await nav(p)
}
try {
  const a = await user('管理员', false)
  await expect(tabs(a, '档案待核实')).toHaveAttribute('aria-pressed', 'true')
  await a.locator('.ct-ledger input[type=search]').fill('QH0012')
  await expect(row(a, 'QH0012')).toContainText('林晓雨')
  await click(a, '登记合同')
  await field(a, '查找员工').fill('QH0012')
  await field(a, '选择员工').selectOption('e12')
  await field(a, '合同编号').fill('QA-HT-01')
  await field(a, '归档索引').fill('第一柜-内部')
  await field(a, '起始日').fill(day(on, -10))
  await field(a, '到期日').fill(day(on, 12))
  await field(a, '合同摘要').fill('本次合同摘要')
  await save(a)
  await verify(a)
  await expect(row(a)).toContainText('履行中')
  assert.equal(db.byId('employees', 'e12').contractEnd, day(on, 12))
  await tabs(a, '30 天内到期').click()
  await click(a, '批量提醒（1）')
  await expect(dialog(a)).toContainText('QA-HT-01')
  await save(a, '发送提醒')
  await expect(row(a)).toContainText('今天已提醒')
  await expect(button(a, '批量提醒（0）')).toBeDisabled()
  const s = await user('员工', true),
    m = await user('部门主管', true)
  await expect(m.locator('.ct-ledger')).not.toContainText('QA-HT-01')
  await expect(s.locator('.ct-ledger')).not.toContainText('登记合同')
  await click(row(s), '详情')
  await expect(dialog(s)).toContainText('本次合同摘要')
  await expect(dialog(s)).not.toContainText('第一柜-内部')
  await fit(s)
  await click(dialog(s), '确认阅读')
  await save(s, '我已阅读')
  await expect(row(s)).toContainText('已读')
  await click(row(a), '详情')
  await expect(dialog(a)).toContainText('第一柜-内部')
  await click(dialog(a), '更正合同')
  await field(a, '到期日').fill(day(on, 11))
  await field(a, '处理原因').fill('核对原件')
  await dialog(a).getByRole('checkbox').check()
  await save(a)
  assert.equal(db.byId('employees', 'e12').contractEnd, day(on, 11))
  await expect(row(a)).toContainText('未读')
  await click(row(a), '续签')
  await expect(field(a, '起始日')).toHaveValue(day(on, 12))
  await field(a, '合同编号').fill('QA-HT-02')
  await save(a)
  await tabs(a, '全部合同').click()
  await verify(a, 'QA-HT-02')
  assert.equal(db.byId('employees', 'e12').contractEnd, day(on, 11))
  await expect(row(a, 'QA-HT-02')).toContainText('待生效')
  await reload(s)
  await click(row(s), '详情')
  await dialog(s)
    .getByText(/下一份 · QA-HT-02/)
    .click()
  await expect(dialog(s)).toContainText('待生效')
  await fit(s)
  await click(dialog(s), '关闭详情')
  await click(row(a, 'QA-HT-02'), '详情')
  await click(dialog(a), '作废登记')
  await field(a, '处理原因').fill('撤销预登记')
  await save(a, '确认作废')
  await click(row(a), '详情')
  await click(dialog(a), '补充说明')
  await field(a, '补充说明').fill('经办双方已会面')
  await save(a)
  await click(row(a), '详情')
  await dialog(a).locator('summary').click()
  await expect(dialog(a)).toContainText('确认阅读')
  await expect(dialog(a)).toContainText('核对原件')
  await click(dialog(a), '终止合同')
  await field(a, '处理原因').fill('核验终止手续已办理')
  await save(a, '确认终止')
  assert.equal(db.byId('employees', 'e12').contractEnd, '')
  await expect(row(a)).toContainText('已终止')
  await a.setViewportSize({ width: 360, height: 740 })
  await fit(a)
  await click(a, '登记合同')
  await fit(a)
  await click(dialog(a), '取消')
  assert.deepEqual(errors, [])
  console.log(
    '合同台账浏览器通过 · 工号检索、核验、提醒、手机本人阅读与主管隔离、纠错、续签链、归档、作废、补充、终止、员工档案同步',
  )
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
