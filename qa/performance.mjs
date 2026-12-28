// Run only against the stage build. Each invocation owns an isolated, in-memory company.
import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { createApp } from '../server/index.js'
import { connect } from '../server/db.js'
assert(
  process.env.QH_STAGE === '1' && existsSync(new URL('../.sandbox/stage/index.html', import.meta.url)),
  '请先运行 QH_STAGE=1 npm run build，再用 QH_STAGE=1 node qa/performance.mjs',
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
async function save(p) {
  const response = p.waitForResponse((r) => r.url().includes('/api/workspace'))
  await click(dialog(p), '保存')
  await expect(dialog(p)).toHaveCount(0)
  assert.equal((await response).status(), 200)
  await p.locator('tbody tr').first().waitFor()
}
async function nav(p) {
  if (await button(p, '打开导航').isVisible()) await click(p, '打开导航')
  await p.locator('nav').getByText('绩效考核', { exact: true }).first().click()
  await expect(p.locator('.work h1')).toHaveText('绩效考核')
  await p.locator('tbody tr').first().waitFor()
}
async function user(role, mobile) {
  const p = await browser.newPage(
    mobile
      ? { isMobile: true, hasTouch: true, viewport: { width: 360, height: 740 } }
      : { viewport: { width: 1440, height: 900 } },
  )
  p.setDefaultTimeout(6000)
  p.on('pageerror', (e) => errors.push(e.message))
  await p.goto(url)
  await click(p, role)
  await p.locator('nav').waitFor({ state: 'attached' })
  await nav(p)
  return p
}
const period = 'QA-质控季度',
  goal = '首检质量改进验收'
async function target(p) {
  await p.reload()
  await p.locator('nav').first().waitFor({ state: 'attached' })
  if (!(await p.locator('.perf').count())) await nav(p)
  await p.getByPlaceholder('搜索当前列表').fill('QH0012')
  const row = p.locator('tbody tr').filter({ hasText: goal }).first()
  await row.waitFor()
  const rect = await row.locator('.rowActions button').first().boundingBox()
  assert(rect.x + rect.width <= p.viewportSize().width)
  return row
}
async function detail(p) {
  await click(await target(p), '详情')
  await expect(dialog(p)).toContainText('成长跟进')
}
try {
  const a = await user('管理员', false),
    s = await user('员工', true),
    m = await user('部门主管', true)
  await click(a, '新增考核目标')
  await field(a, '员工').selectOption('e12')
  await field(a, '考核周期').fill(period)
  await field(a, '考核目标').fill(goal)
  await save(a)
  await click(await target(s), '自评')
  await field(s, '自评分').fill('88')
  await field(s, '完成情况与依据').fill('完成首检')
  await save(s)
  await click(await target(m), '编辑')
  await expect(dialog(m)).toContainText('完成首检')
  await field(m, '得分').fill('81')
  await field(m, '评价与改进建议').fill('复核异常件')
  await save(m)
  await click(await target(s), '回应')
  await field(s, '我的回应').selectOption('申请复核')
  await field(s, '回应说明').fill('退货记录已冲销')
  await save(s)
  await click(await target(m), '编辑')
  await expect(dialog(m)).toContainText('退货记录已冲销')
  await field(m, '得分').fill('92')
  await field(m, '复核结论').fill('已核对冲销记录')
  await save(m)
  await click(await target(s), '回应')
  await expect(dialog(s)).toContainText('已核对冲销记录')
  await field(s, '我的回应').selectOption('已确认')
  await field(s, '回应说明').fill('收到结论')
  await save(s)
  await detail(a)
  await click(dialog(a), '冻结结果')
  await field(a, '处理原因').fill('本期已完成沟通')
  await save(a)
  await detail(m)
  await expect(dialog(m)).toContainText('已冻结')
  await click(dialog(m), '安排跟进')
  await field(m, '行动计划').fill('整理常见问题')
  await save(m)
  await detail(s)
  await click(dialog(s), '提交反馈')
  await field(s, '完成情况与证明').fill('已整理 12 项')
  await save(s)
  await detail(m)
  await expect(dialog(m)).toContainText('已整理 12 项')
  await click(dialog(m), '验收通过')
  await field(m, '验收意见').fill('材料完整')
  await save(m)
  await detail(s)
  await expect(dialog(s)).toContainText('材料完整')
  await dialog(s).locator('summary').click()
  await expect(dialog(s)).toContainText('退货记录已冲销')
  await expect(dialog(s)).toContainText('92.0 分')
  await expect(dialog(s)).toContainText('81')
  await click(dialog(s), '关闭详情')
  assert.equal(await (await target(s)).getByText('回应', { exact: true }).count(), 0)
  await detail(a)
  await click(dialog(a), '解冻结果')
  await field(a, '处理原因').fill('验证历史归档')
  await save(a)
  await expect(await target(m)).toContainText('编辑')
  // The default projection contains two periods. Keep old appeals reachable after two new cycles.
  await click(await target(s), '回应')
  await field(s, '我的回应').selectOption('申请复核')
  await field(s, '回应说明').fill('历史周期待复核')
  await save(s)
  for (const label of ['QA-后续1', 'QA-后续2']) {
    await click(a, '新增考核目标')
    await field(a, '员工').selectOption('e12')
    await field(a, '考核周期').fill(label)
    await field(a, '考核目标').fill(label + '目标')
    await save(a)
  }
  await m.reload()
  await m.getByLabel('历史未结事项').selectOption(period)
  await expect(m.getByLabel('分类筛选')).toHaveValue(period)
  await expect(m.locator('tbody')).toContainText(goal)
  await expect(m.locator('tbody')).toContainText('申请复核')
  await expect(m.locator('tbody')).not.toContainText('QA-后续1')
  assert.deepEqual(errors, [])
  console.log(
    '通过：目标创建、手机自评、评分、异议、改分、确认、冻结、跟进反馈、验收、历史、解冻和跨周期复核',
  )
} finally {
  await browser.close()
  server.close()
  db.close()
}
