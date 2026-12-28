// Run only against the stage build. Each invocation owns an isolated, in-memory company.
import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { createApp } from '../server/index.js'
import { connect, now } from '../server/db.js'
assert(
  process.env.QH_STAGE === '1' && existsSync(new URL('../.sandbox/stage/index.html', import.meta.url)),
  '请先运行 QH_STAGE=1 npm run build，再用 QH_STAGE=1 node qa/planning.mjs',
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
const row = (p, s = 'QA设备工程师') => p.locator('tbody tr').filter({ hasText: s }).first()
const tabs = (p, text) => p.locator('.hp-overview button').filter({ hasText: text })
const fit = async (p) => {
  const bounds = await p.evaluate(() => ({
    document: document.documentElement.scrollWidth,
    window: window.innerWidth,
    panels: [...document.querySelectorAll('dialog[open] .fields,.hp-page')].map((el) => [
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
  await p.locator('.tile').filter({ hasText: '编制与用人需求' }).click()
  await expect(p.locator('.work h1')).toHaveText('编制与用人需求')
  await expect(p.locator('.hp-overview')).not.toContainText('—')
  await expect(button(p, '新建需求')).toBeInViewport()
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
async function save(p, label, path) {
  await fit(p)
  const response = p.waitForResponse(
    (r) => r.url().endsWith('/api/' + path) && r.request().method() === 'POST',
  )
  await click(dialog(p), label)
  const res = await response
  assert.equal(res.status(), 200, await res.text())
  await expect(dialog(p)).toHaveCount(0)
}
async function create(p, title, slots) {
  await click(p, '新建需求')
  await field(p, '用人部门').selectOption('d2')
  await field(p, '计划岗位').fill(title)
  await field(p, '计划人数').fill(slots)
  await field(p, '月总预算').fill('10880.50')
  await field(p, '需求负责人').selectOption('e11')
  await field(p, '需求理由').fill('项目设备交付')
  await save(p, '保存需求', 'planning/save')
  await expect(row(p, title)).toContainText('待评估')
}
try {
  const count = db.one("SELECT count(*) n FROM employees WHERE department='生产部' AND status<>'离职'").n
  db.run("UPDATE organization_units SET capacity=? WHERE id='d2'", count + 1)
  const p = await user('管理员', true)
  await create(p, 'QA设备工程师', '2')
  await click(row(p), '发起招聘')
  await expect(dialog(p)).toContainText('编制不足')
  await expect(button(dialog(p), '创建招聘岗位')).toBeDisabled()
  await click(dialog(p), '返回')
  await click(dialog(p), '编辑需求')
  await field(p, '计划人数').fill('1')
  await save(p, '保存需求', 'planning/save')
  await expect(row(p)).toContainText('1 人')
  await click(row(p), '发起招聘')
  await field(p, '评估意见').fill('已核对编制')
  await dialog(p).getByRole('checkbox').check()
  await save(p, '创建招聘岗位', 'planning/start')
  await expect(row(p)).toContainText('招募中')
  await click(row(p), '详情')
  await click(dialog(p), '调整计划')
  await field(p, '月总预算').fill('11250.52')
  await field(p, '变更原因').fill('复核用工成本')
  await save(p, '确认调整', 'planning/change')
  await expect(p.locator('.hp-note').first()).toContainText('11,250.52')
  await p.getByLabel('部门范围').selectOption('d2')
  await expect(p.locator('.hp-cap')).toContainText('可用编制0')
  await fit(p)
  await click(row(p), '候选人')
  await expect(p.locator('.recruiting')).toContainText('QA设备工程师')
  await click(p, '新增候选人')
  await field(p, '候选人姓名').fill('田测试')
  await expect(field(p, '应聘岗位')).toHaveValue('QA设备工程师')
  await field(p, '招聘阶段').selectOption('录用')
  await save(p, '保存', 'recruiting/candidate')
  await expect(p.locator('.recruiting')).toContainText('待建档 1 人')
  await click(p, '建档')
  await field(p, '工号').fill('QA001')
  await save(p, '保存', 'save')
  await expect(p.locator('.recruiting')).toContainText('已到岗 1 人')
  await click(p, '查看关联需求')
  await expect(dialog(p)).toContainText('QA001')
  await fit(p)
  await click(dialog(p), '关闭')
  db.put('extensions', {
    id: 'old-qa',
    employeeId: 'e11',
    app: 'plan',
    title: '旧版未关联',
    due: now().slice(0, 10),
    payload: JSON.stringify({ detail: '原台账备注', slots: 1, budget: 7999 }),
    version: 1,
    status: '待评估',
    updated: now(),
  })
  const a = await user('管理员', false)
  await click(row(a, '旧版未关联'), '详情')
  await click(dialog(a), '维护旧版台账')
  await field(a, '月预算').fill('6999')
  await save(a, '保存旧版台账', 'record')
  await expect(row(a, '旧版未关联')).toContainText('6,999.00')
  await click(row(a, '旧版未关联'), '接管')
  await field(a, '用人部门').selectOption('d2')
  await field(a, '计划岗位').fill('接管验证')
  await save(a, '接管并待评估', 'planning/save')
  await expect(row(a, '接管验证')).toContainText('待评估')
  await expect(row(a)).toContainText('已到岗')
  await create(a, '第二批用人计划', '1')
  await click(row(a, '第二批用人计划'), '详情')
  await click(dialog(a), '取消需求')
  await field(a, '取消原因').fill('暂缓第二批')
  await save(a, '确认取消需求', 'planning/cancel')
  await tabs(a, '已取消').click()
  await expect(row(a, '第二批用人计划')).toContainText('已取消')
  assert.equal(
    db.one(
      "SELECT count(*) n FROM extensions WHERE employeeId=(SELECT id FROM employees WHERE code='QA001') AND app='onboard'",
    ).n,
    3,
  )
  assert.deepEqual(errors, [])
  console.log(
    '编制与用人需求浏览器通过 · 手机超编提示、修订、创建岗位、录用、建档与到岗回查，预算调整、桌面旧版台账维护与接管、取消筛选、三项入职任务',
  )
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
