// Run only against the stage build. Each invocation owns an isolated, in-memory company.
import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { createApp } from '../server/index.js'
import { connect } from '../server/db.js'
assert(
  process.env.QH_STAGE === '1' && existsSync(new URL('../.sandbox/stage/index.html', import.meta.url)),
  '请先运行 QH_STAGE=1 npm run build，再用 QH_STAGE=1 node qa/expenses.mjs',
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
const row = (p, s = '差旅测试') => p.locator('tbody tr').filter({ hasText: s }).first()
const tabs = (p, text) => p.locator('.bx-metrics button').filter({ hasText: text })
const fit = async (p) => {
  const bounds = await p.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    window: window.innerWidth,
    panels: [...document.querySelectorAll('dialog[open] .fields,.bx-page')].map((el) => [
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
  await p.locator('.tile').filter({ hasText: '费用报销' }).click()
  await expect(p.locator('.work h1')).toHaveText('费用报销')
  await expect(p.locator('.bx-metrics')).not.toContainText('—')
  await expect(button(p, '申请报销')).toBeInViewport()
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
  p.on('dialog', (d) => d.accept())
  await p.goto(url)
  await click(p, role)
  await p.locator('nav').waitFor({ state: 'attached' })
  await nav(p)
  return p
}
async function save(p, label, status) {
  await fit(p)
  const response = p.waitForResponse(
    (r) => r.url().includes('/api/expenses/') && r.request().method() === 'POST',
  )
  await click(dialog(p), label)
  const res = await response
  assert.equal(res.status(), 200, await res.text())
  await expect(dialog(p)).toHaveCount(0)
  await expect(row(p)).toContainText(status)
  await fit(p)
}
async function detail(p, action) {
  await click(row(p), '详情')
  await expect(dialog(p)).toContainText('差旅测试')
  await fit(p)
  if (action) await click(dialog(p), action)
}
async function reload(p) {
  await p.reload()
  await p.locator('nav').waitFor({ state: 'attached' })
  await nav(p)
}
async function approve(p) {
  await click(row(p), '复核报销')
  await dialog(p).getByRole('checkbox').check()
  await save(p, '确认通过', '待支付')
}
try {
  const s = await user('员工', true)
  await click(s, '申请报销')
  await field(s, '费用事由').fill('差旅测试')
  await field(s, '第 1 项金额').fill('0.10')
  await field(s, '第 1 项凭证号').fill('TRA-0111')
  await field(s, '第 1 项费用说明').fill('=FORMULA()')
  await click(dialog(s), '添加明细')
  await field(s, '第 2 项金额').fill('0.20')
  await field(s, '第 2 项费用类别').selectOption('住宿')
  await field(s, '第 2 项凭证号').fill('ＴＲＡ0111')
  await expect(dialog(s)).toContainText('与本单其他凭证号重复')
  await field(s, '第 2 项凭证号').fill('HOT-0112')
  await expect(dialog(s)).toContainText('¥0.30')
  await save(s, '提交报销', '待核实')
  await detail(s, '撤回申请')
  await save(s, '确认撤回', '已撤回')
  await click(row(s), '修改重提')
  await save(s, '确认重提', '待核实')
  const m = await user('部门主管', true)
  await expect(m.locator('.bx-page')).not.toContainText('差旅测试')
  await expect(button(m, '导出明细')).toHaveCount(0)
  const a = await user('管理员', false)
  await detail(a, '退回修改')
  await field(a, '退回原因').fill('请补充住宿地点')
  await save(a, '确认退回', '已退回')
  await click(row(s), '详情')
  await expect(dialog(s)).toContainText(/已有新进展|请补充住宿地点/)
  await reload(s)
  await click(row(s), '修改重提')
  await expect(dialog(s)).toContainText('请补充住宿地点')
  await field(s, '第 2 项费用说明').fill('杭州西湖')
  await save(s, '确认重提', '待核实')
  await reload(a)
  await approve(a)
  await detail(a, '撤销复核')
  await field(a, '撤销复核原因').fill('复核凭证原件')
  await save(a, '确认撤销复核', '待核实')
  await approve(a)
  await a.setViewportSize({ width: 360, height: 740 })
  await click(row(a), '登记支付')
  await field(a, '实付金额').fill('0.30')
  await field(a, '支付流水号').fill('BANK-9999')
  await dialog(a).getByRole('checkbox').check()
  await save(a, '确认登记', '已支付')
  await detail(a, '更正流水')
  await field(a, '原流水号').fill('BANK-9999')
  await field(a, '新流水号').fill('BANK-9998')
  await field(a, '更正原因').fill('查对回执，更正末位')
  await dialog(a).getByRole('checkbox').check()
  await save(a, '确认更正', '已支付')
  await a.locator('.bx-lookup summary').click()
  await a.getByLabel('查单类型').selectOption('支付流水号')
  await a.getByLabel('核对编号').fill('bank9999')
  await click(a, '查原单')
  await expect(dialog(a)).toContainText('命中更正前的流水号')
  await expect(dialog(a)).toContainText('BANK-9998')
  await fit(a)
  await click(dialog(a), '关闭')
  await tabs(a, '已支付').click()
  await click(a, '筛选')
  await a.getByLabel('全部类别').selectOption('住宿')
  await expect(row(a)).toContainText('已支付')
  const downloaded = a.waitForEvent('download')
  await click(a, '导出明细')
  const csv = readFileSync(await (await downloaded).path(), 'utf8')
  for (const k of ['差旅测试', 'TRA-0111', 'HOT-0112', "'=FORMULA()", 'BANK-9998', '杭州西湖'])
    assert.ok(csv.includes(k), k)
  assert.ok(!csv.includes('BANK-9999'))
  assert.equal(db.one('SELECT count(*) n FROM expense_exports').n, 1)
  await reload(s)
  await detail(s)
  await dialog(s).locator('summary').click()
  await expect(dialog(s)).toContainText('杭州西湖')
  await expect(dialog(s)).not.toContainText(/BANK-|更正末位/)
  await expect(button(dialog(s), '更正流水')).toHaveCount(0)
  await fit(s)
  assert.deepEqual(errors, [])
  console.log(
    '费用报销浏览器通过 · 手机分项、撤回、退回、重提、撤销复核、支付登记、流水更正、分类导出、历史与跨账号隔离',
  )
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
