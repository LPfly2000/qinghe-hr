import { expect, chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { connect, now } from '../server/db.js'
import { createApp } from '../server/index.js'
assert(process.env.QH_STAGE === '1' && existsSync('.sandbox/stage/index.html'))
const db = connect(':memory:', true),
  server = createApp(db).listen(0, '127.0.0.1')
await once(server, 'listening')
const browser = await chromium.launch({ channel: 'chrome' })
const errors = []
const btn = (p, name) => p.getByRole('button', { name, exact: true })
const click = (p, name) => btn(p, name).first().click()
const label = (p, name) => p.getByLabel(name, { exact: true })
const dialog = (p) => p.locator('dialog')
const row = (p, code) => p.locator('tbody tr').filter({ hasText: code }).first()
async function nav(p, name) {
  if (p.viewportSize().width < 800) await click(p, '打开导航')
  await p.locator('nav').getByText(name, { exact: true }).first().click()
  await expect(p.locator('h1')).toHaveText(name)
}
async function login(role, width = 1360) {
  const p = await browser.newPage({ viewport: { width, height: 820 } })
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/api/piecework')) errors.push(r.status() + ' ' + r.url())
  })
  p.setDefaultTimeout(5500)
  await p.goto('http://127.0.0.1:' + server.address().port)
  await click(p, role)
  await nav(p, '业务应用')
  await p.locator('[data-qh-app="piece"]').click()
  await expect(p.locator('h1')).toHaveText('计件记录')
  return p
}
async function width(p) {
  const result = await p.evaluate(() =>
    [
      document.documentElement,
      ...document.querySelectorAll(
        '.pw,.pw-panel,.pw-nav,.pw-rates,.pw-totals,.pw-preview,.pw-check,.pw-calc,.pw-editor,.pw-editor .fields,.pw-editor footer',
      ),
    ]
      .filter((x) => x.scrollWidth > x.clientWidth + 1)
      .map((x) => [x.className, x.scrollWidth, x.clientWidth]),
  )
  assert.deepEqual(result, [])
}
const close = async (p) => expect(dialog(p)).toHaveCount(0)
async function capture(p, name) {
  if (process.env.QH_CAPTURE_PIECE) await p.screenshot({ path: '.sandbox/piece-' + name + '.png' })
}
async function create(a, unit = '件', processName = '装配', price = '3.25') {
  await click(a, '新增工序')
  const f = dialog(a)
  await label(f, '项目名称').fill('A32 外壳')
  await label(f, '工序名称').fill(processName)
  await label(f, '计价单位').selectOption(unit)
  await label(f, '单价（元）').fill(price)
  await label(f, '操作说明').fill('按本期报价核对')
  await width(a)
  await click(f, '新增工序')
  await close(a)
  await expect(a.locator('.pw-rates')).toContainText(processName)
}
async function submit(p, ref, employee) {
  await click(p, '新增报工')
  const f = dialog(p)
  if (employee) await label(f, '报工员工').selectOption(employee)
  const id = db.one(
    "SELECT id FROM piece_operations WHERE project='A32 外壳' AND unit=?",
    employee ? '小时' : '件',
  ).id
  await label(f, '项目与工序').selectOption(id)
  await f.getByLabel(/^工单编号/).fill(ref)
  if (employee) {
    await label(f, '工时（小时）').fill('1.50')
    await expect(f.locator('.pw-calc')).toContainText('5.00')
  } else {
    await label(f, '完成总数').fill('20')
    await label(f, '不合格数').fill('5')
    await label(f, '不合格原因').fill('表面划痕')
    await expect(f.locator('.pw-calc')).toContainText('48.75')
    await capture(p, 'submit')
  }
  await width(p)
  await click(f, '提交报工')
  await close(p)
  await expect(row(p, ref)).toContainText('待核对')
  await width(p)
}
async function review(m, ref, back = false) {
  await label(m, '搜索报工').fill(ref)
  await click(row(m, ref), '复核')
  const f = dialog(m)
  if (back) await label(f, '复核结果').selectOption('return')
  await label(f, back ? '退回原因' : '核对说明').fill(back ? '核对返工数量' : '确认产出')
  await width(m)
  await click(f, back ? '退回重提' : '通过核对')
  await close(m)
  await expect(row(m, ref)).toContainText(back ? '已退回' : '已核对')
}
try {
  const a = await login('管理员')
  await click(a, '工序单价')
  await create(a)
  await a.setViewportSize({ width: 360, height: 800 })
  await create(a, '小时', '工装试机', '3.33')
  await width(a)
  await a.setViewportSize({ width: 1360, height: 820 })
  await capture(a, 'rates')
  await click(a, '报工明细')
  await submit(a, 'TIME-01', 'e21')
  const s = await login('员工', 360)
  await expect(btn(s, '工资核对')).toHaveCount(0)
  await expect(row(s, '旧台账')).toBeVisible()
  await click(row(s, '旧台账'), '查看')
  await expect(dialog(s)).toContainText('256.00')
  await width(s)
  await dialog(s).getByRole('button', { name: '关闭' }).first().click()
  await submit(s, 'LINE-01')
  const m = await login('部门主管', 360)
  await expect(btn(m, '工资核对')).toHaveCount(0)
  await expect(btn(m, '工序单价')).toHaveCount(0)
  await review(m, 'LINE-01', true)
  await label(s, '搜索报工').fill('LINE-01')
  await click(row(s, 'LINE-01'), '重提')
  await expect(dialog(s)).toContainText('核对返工数量')
  await click(dialog(s), '修改并重提')
  await label(dialog(s), '不合格数').fill('2')
  await expect(dialog(s).locator('.pw-calc')).toContainText('58.50')
  await click(dialog(s), '重新提交')
  await close(s)
  await label(m, '搜索报工').fill('')
  await label(m, '报工范围').selectOption('review')
  await label(m, '选择工单 TIME-01').check()
  await expect(row(m, 'LINE-01')).toContainText('单独核对')
  await width(m)
  await click(m, '批量核对 1 单')
  await expect(dialog(m)).toContainText('TIME-01')
  await label(dialog(m), '核对说明').fill('工时已核查')
  await expect(btn(m, '确认通过 1 单')).toBeDisabled()
  await dialog(m).getByLabel('已逐单核实').check()
  await width(m)
  await click(dialog(m), '确认通过 1 单')
  await close(m)
  await expect(row(m, 'TIME-01')).toHaveCount(0)
  await label(m, '报工范围').selectOption('')
  await review(m, 'LINE-01')
  const wait = s.waitForEvent('download')
  await click(s, '导出对账表')
  const download = await wait
  const csv = readFileSync(await download.path(), 'utf8')
  assert.ok(
    csv.startsWith('\ufeff') && csv.includes('LINE-01') && !csv.includes('TIME-01') && csv.includes('58.5'),
  )
  await download.delete()
  await click(a, '工资核对')
  await expect(row(a, 'QH0012')).toContainText('人工草稿')
  await label(a, '选择 QH0021').check()
  await click(a, '预检工资')
  await expect(a.locator('.pw-preview')).toContainText('5.00')
  await click(a, '核对 1 单')
  await expect(dialog(a)).toContainText('TIME-01')
  await dialog(a).getByRole('button', { name: '关闭' }).first().click()
  await a.locator('.pw-check summary').click()
  await expect(a.locator('.pw-check')).toContainText('TIME-01')
  await capture(a, 'preview')
  await a.setViewportSize({ width: 360, height: 820 })
  await width(a)
  await label(a, '核对说明').fill('确认整月工单无遗漏')
  await expect(btn(a, '确认写入 1 份草稿')).toBeDisabled()
  await a.getByLabel('已核对工单与计价').check()
  await click(a, '确认写入 1 份草稿')
  await expect(a.locator('.pw-ready')).toContainText('已写入 1 份工资草稿')
  await expect(label(a, '选择 QH0021')).toBeDisabled()
  await width(a)
  await click(a, '前往批次复核')
  await expect(a.locator('h1')).toHaveText('导入工资变量')
  await a.locator('.pi-history>summary').first().click()
  await click(a, '查看批次并复核')
  await expect(a.locator('.pi-detail')).toContainText('QH0021')
  await click(a, '返回薪酬管理')
  await label(a, '搜索当前列表').fill('QH0021')
  await click(row(a, 'QH0021'), '编辑')
  await expect(dialog(a)).toContainText('已导入计件工资')
  await dialog(a).getByText('查看计价依据', { exact: false }).click()
  await expect(dialog(a)).toContainText('TIME-01')
  const month = now().slice(0, 7)
  assert.equal(db.one("SELECT bonus FROM payroll WHERE employeeId='e21' AND month=?", month).bonus, 5)
  assert.deepEqual(errors, [])
  console.log('计件报工通过 · 360px 员工退回重提、主管复核、管理员核薪、批次核对与工资单来源追踪')
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
