// Run only against the stage build. Each invocation owns an isolated, in-memory company.
import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { createApp } from '../server/index.js'
import { connect } from '../server/db.js'
assert(
  process.env.QH_STAGE === '1' && existsSync(new URL('../.sandbox/stage/index.html', import.meta.url)),
  '请先运行 QH_STAGE=1 npm run build，再用 QH_STAGE=1 node qa/performanceCycle.mjs',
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
const period = 'QA-周期发布',
  reason = '季度晋升查验'
const row = (p, title = '关键任务按期交付') => p.locator('tbody tr').filter({ hasText: title }).first()
const fit = async (p) => {
  const b = await p.evaluate(() => ({
    doc: document.documentElement.scrollWidth,
    window: innerWidth,
    panels: [...document.querySelectorAll('dialog[open] .fields,.work')].map((x) => [
      x.scrollWidth,
      x.clientWidth,
    ]),
  }))
  assert(b.doc <= b.window + 2, JSON.stringify(b))
  for (const [w, size] of b.panels) assert(w <= size + 2, JSON.stringify(b))
}
async function nav(p, page = '绩效考核') {
  if (await button(p, '打开导航').isVisible()) await click(p, '打开导航')
  await p.locator('nav').getByText(page, { exact: true }).first().click()
  await expect(p.locator('.work h1')).toHaveText(page)
  await fit(p)
}
async function user(role, mobile) {
  const p = await browser.newPage(
    mobile
      ? { isMobile: true, hasTouch: true, viewport: { width: 360, height: 740 } }
      : { viewport: { width: 1440, height: 900 } },
  )
  p.setDefaultTimeout(6000)
  p.on('dialog', (d) => d.accept())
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
  const response = p.waitForResponse((r) => r.url().includes('/api/workspace'))
  await click(dialog(p), label)
  await expect(dialog(p)).toHaveCount(0)
  assert.equal((await response).status(), 200)
}
async function reload(p) {
  await p.reload()
  await p.locator('nav').waitFor({ state: 'attached' })
  if (!(await p.locator('.perf').count())) await nav(p)
  await p.locator('.perf tbody tr').first().waitFor()
  await p.getByLabel('分类筛选').selectOption(period)
  await row(p).waitFor()
}
try {
  const a = await user('管理员', false),
    m = await user('部门主管', true),
    s = await user('员工', true)
  await click(m, '发起绩效周期')
  await field(m, '考核周期').fill(period)
  await field(m, '另存模板名称').fill('组内目标样板')
  await field(m, '查找参与员工').fill('QH0012')
  await field(m, '要求先自评').check()
  await field(m, '林晓雨').check()
  await save(m, '发起考核（1 人）')
  await row(m).waitFor()
  await click(row(m), '周期评分')
  await field(m, '主管评分 1').fill('87')
  await field(m, '评价与建议 1').fill('暂存专属标记')
  await expect(button(dialog(m), '发布评分')).toBeDisabled()
  await save(m, '暂存草稿')
  await expect(row(m)).toContainText('继续暂存')
  await reload(a)
  await click(row(a), '周期评分')
  await expect(field(a, '评价与建议 1')).toHaveValue('')
  await click(dialog(a), '取消')
  await reload(s)
  await click(row(s), '详情')
  await expect(dialog(s)).not.toContainText('暂存专属标记')
  await expect(dialog(s)).toContainText('未评分')
  await click(dialog(s), '关闭详情')
  for (const title of ['关键任务按期交付', '工作质量与问题改进', '协作反馈与知识共享']) {
    await click(row(s, title), '自评')
    await field(s, '自评分').fill('92')
    await field(s, '完成情况与依据').fill('完成工作说明 ' + title)
    await save(s)
  }
  await reload(m)
  await click(row(m), '周期评分')
  await expect(field(m, '主管评分 1')).toHaveValue('')
  for (const i of [1, 2, 3]) {
    await field(m, '主管评分 ' + i).fill(String(90 - i))
    await field(m, '评价与建议 ' + i).fill('审核记录 ' + i)
  }
  await save(m, '暂存草稿')
  await click(row(m), '继续暂存')
  await expect(field(m, '主管评分 1')).toHaveValue('89')
  await save(m, '发布评分')
  await reload(s)
  for (const title of ['关键任务按期交付', '工作质量与问题改进', '协作反馈与知识共享']) {
    await click(row(s, title), '回应')
    await field(s, '我的回应').selectOption('已确认')
    await save(s)
  }
  await reload(a)
  await click(row(a), '详情')
  await click(dialog(a), '冻结结果')
  await field(a, '处理原因').fill('已完成逐项沟通')
  await save(a)
  await reload(s)
  await click(row(s), '提名')
  await expect(dialog(s)).toContainText('1 个已冻结周期')
  await dialog(s).locator('.pc-proof summary').first().click()
  await expect(dialog(s)).toContainText('审核记录 1')
  await field(s, '目标职级').fill('P8')
  await field(s, '申请事由').fill(reason)
  await save(s, '提交申请')
  await nav(a, '晋升管理')
  await click(row(a, reason), '查看')
  await field(a, '引用 ' + period).check()
  await click(dialog(a), '通过')
  await expect(dialog(a).getByRole('alert')).toContainText('评审意见')
  await field(a, '审批意见').fill('已核本期交付、质量、协作的实际证据')
  await save(a, '通过')
  await nav(s, '晋升管理')
  await click(row(s, reason), '查看')
  await expect(dialog(s)).toContainText('评审时留存')
  await dialog(s).locator('.pc-prior summary').first().click()
  await expect(dialog(s).locator('.pc-prior')).toContainText('审核记录 1')
  await fit(s)
  assert.equal(db.byId('employees', 'e12').level, 'P8')
  assert.deepEqual(errors, [])
  console.log(
    '绩效与晋升浏览器通过 · 移动端发起、暂存隔离、自评清理、发布、逐项确认、冻结、引用与审批、本人查阅评审依据',
  )
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
