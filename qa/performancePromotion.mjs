// Run only against the stage build. Each invocation owns an isolated, in-memory company.
import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { createApp } from '../server/index.js'
import { connect } from '../server/db.js'
assert(
  process.env.QH_STAGE === '1' && existsSync(new URL('../.sandbox/stage/index.html', import.meta.url)),
  '请先运行 QH_STAGE=1 npm run build，再用 QH_STAGE=1 node qa/performancePromotion.mjs',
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
async function cycle(a, action) {
  await a.getByLabel('分类筛选').selectOption(period)
  await click(row(a), '详情')
  await click(dialog(a), action)
  await field(a, '处理原因').fill('录入反馈后复查')
  await save(a)
}
try {
  db.put('reviews', {
    id: 'pm-review',
    employeeId: 'e12',
    period,
    goal: '关键任务按期交付',
    weight: 100,
    score: 87.5,
    feedback: '质量现场带教',
    response: '已确认',
  })
  const a = await user('管理员', false)
  await cycle(a, '冻结结果')
  const s = await user('员工', true)
  await s.getByLabel('分类筛选').selectOption(period)
  await click(row(s), '提名')
  await click(dialog(s), '请主管推荐')
  await field(s, '目标职级').fill('P8')
  await field(s, '目标岗位').fill('质量培训师')
  await field(s, '申请事由').fill('提升新人交付水平')
  await click(dialog(s), '引用发起周期 · ' + period)
  await expect(field(s, '引用 ' + period)).toBeChecked()
  await save(s, '提交推荐申请')
  await nav(s, '晋升管理')
  await expect(s.locator('.pm-queue')).toContainText('我的申请待推荐')
  await click(s, '提名晋升')
  await expect(dialog(s)).toContainText('已有待推荐申请')
  await expect(button(dialog(s), '提交申请')).toBeDisabled()
  await click(dialog(s), '关闭')
  const m = await user('部门主管', true)
  await nav(m, '消息中心')
  await click(m, '收到晋升推荐申请')
  await expect(dialog(m)).toContainText('提升新人交付水平')
  await click(dialog(m), '退回补充')
  await field(m, '退回意见').fill('请给出覆盖人数')
  await save(m, '确认退回')
  await nav(s, '消息中心')
  await click(s, '晋升推荐已退回')
  await expect(dialog(s)).toContainText('请给出覆盖人数')
  await click(dialog(s), '重新填写')
  await expect(field(s, '申请事由')).toHaveValue('提升新人交付水平')
  await field(s, '申请事由').fill('为 30 人完成带教')
  await click(dialog(s), '请主管推荐')
  await field(s, '引用 ' + period).check()
  await save(s, '提交推荐申请')
  await nav(m, '绩效考核')
  await nav(m, '晋升管理')
  await m.locator('.pm-toggle').click()
  await click(m, '办理推荐')
  await expect(dialog(m)).toContainText('为 30 人完成带教')
  await click(dialog(m), '转为晋升提名')
  await expect(field(m, '引用 ' + period)).toBeDisabled()
  await expect(field(m, '引用 ' + period)).toBeChecked()
  await field(m, '申请事由').fill(reason)
  await save(m, '提交申请')
  await click(row(m, reason), '查看')
  await expect(dialog(m)).toContainText('提名时留存')
  await expect(button(dialog(m), '通过')).toHaveCount(0)
  await fit(m)
  await cycle(a, '解冻结果')
  await nav(a, '晋升管理')
  await click(row(a, reason), '查看')
  await expect(dialog(a)).toContainText('已解冻')
  await click(dialog(a), '通过')
  await expect(dialog(a).getByRole('alert')).toContainText('请填写评审意见与依据')
  await field(a, '审批意见').fill('已独立核对带教名单和授课记录')
  await click(dialog(a), '通过')
  await expect(dialog(a).getByRole('alert')).toContainText('提名材料已变化')
  await field(a, '已重新核对').check()
  await save(a, '通过')
  await nav(s, '绩效考核')
  await nav(s, '晋升管理')
  await click(row(s, reason), '查看')
  await expect(dialog(s)).toContainText('晋升已生效')
  await expect(dialog(s)).toContainText('已复查提名材料变化')
  await dialog(s).locator('.pm-original .pc-proof summary').first().click()
  await expect(dialog(s)).toContainText('质量现场带教')
  await fit(s)
  assert.equal(db.byId('employees', 'e12').level, 'P8')
  assert.deepEqual(errors, [])
  console.log(
    '晋升推荐浏览器通过 · 手机申请与补交、消息直达、主管转提、自批回避、绩效解冻复核、审批生效与历史凭据',
  )
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
