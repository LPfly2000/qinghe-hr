import { chromium, expect } from '@playwright/test'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { connect } from '../server/db.js'
import { createApp } from '../server/index.js'
assert(
  process.env.QH_STAGE === '1' && existsSync(new URL('../.sandbox/stage/index.html', import.meta.url)),
  '请先执行 QH_STAGE=1 npm run build',
)
const db = connect(':memory:', true),
  server = createApp(db).listen(0, '127.0.0.1')
await once(server, 'listening')
const browser = await chromium.launch({ channel: 'chrome' })
const url = 'http://127.0.0.1:' + server.address().port
const errors = []
const click = (root, name) => root.getByRole('button', { name, exact: true }).first().click()
const dialog = (p) => p.locator('dialog:visible')
const field = (p, label) => dialog(p).getByLabel(label).first()
const row = (p, title) => p.locator('tbody tr').filter({ hasText: title }).first()
async function nav(p, title) {
  if (!(await p.locator('nav').isVisible())) await click(p, '打开导航')
  await p.locator('nav').getByText(title, { exact: true }).first().click()
  await expect(p.locator('.work h1')).toHaveText(title)
}
async function login(role, width) {
  const p = await browser.newPage({ viewport: { width, height: 850 } })
  p.setDefaultTimeout(4500)
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('dialog', (d) => d.accept())
  await p.goto(url)
  await p.getByText(role, { exact: true }).click()
  await p.locator('nav').waitFor({ state: 'attached' })
  await nav(p, '人才发展')
  await expect(p.locator('.tl-tabs')).toBeVisible()
  return p
}
async function submit(p, action) {
  const wait = p.waitForResponse((r) => r.url().includes('/api/workspace'))
  await click(dialog(p), action)
  await expect(dialog(p)).toHaveCount(0)
  assert.equal((await wait).status(), 200)
}
async function refresh(p) {
  const wait = p.waitForResponse((r) => r.url().endsWith('/api/talent'))
  await click(p, '刷新人才发展')
  await wait
}
async function checkWidth(p) {
  const { w, actual } = await p.evaluate(() => ({
    w: innerWidth,
    actual: document.documentElement.scrollWidth,
  }))
  assert.ok(w >= actual, '页面溢出 ' + actual + ' > ' + w)
}
let current
try {
  const admin = (current = await login('管理员', 1440))
  await click(admin, '课程库')
  await click(admin, '新增课程')
  const title = '质量回顾演练'
  await field(admin, '课程名称').fill(title)
  await field(admin, '学习内容').fill('阅读工作记录，选择一个可以改进的环节。')
  await field(admin, '验收标准').fill('提交一份记录和改进建议。')
  await submit(admin, '保存')
  await expect(admin.locator('.tl-card').filter({ hasText: title })).toHaveCount(1)
  await click(admin, '岗位资格')
  await click(admin, '岗位要求')
  await field(admin, '适用岗位').selectOption({ label: db.byId('employees', 'e12').position })
  await field(admin, '选择课程').selectOption({ label: title })
  await submit(admin, '新增要求')
  const license = '装配授权测试'
  await click(admin, '岗位要求')
  await field(admin, '适用岗位').selectOption({ label: db.byId('employees', 'e12').position })
  await field(admin, '要求类型').selectOption({ label: '证照' })
  await field(admin, '证照名称').fill(license)
  await submit(admin, '新增要求')
  await admin.getByLabel('搜索人才发展').fill(db.byId('employees', 'e12').code)
  await click(row(admin, license), '登记证照')
  await expect(field(admin, '资质或工种')).toHaveValue(license)
  await field(admin, '状态').selectOption({ label: '有效' })
  await submit(admin, '保存')
  await expect(row(admin, license)).toContainText('待复审')
  await click(admin, '证照提醒')
  await click(row(admin, license), '提醒复审')
  await expect(row(admin, license)).toContainText('今日已提醒')
  const manager = (current = await login('部门主管', 1280))
  await click(manager, '分派课程')
  await field(manager, '选择课程').selectOption({ label: title })
  const employee = db.byId('employees', 'e12')
  await field(manager, '筛选部门').selectOption({ label: employee.department })
  await field(manager, '筛选岗位').selectOption({ label: employee.position })
  await field(manager, '搜索分派人员').fill(employee.code)
  await dialog(manager).getByText('全选筛选结果', { exact: false }).click()
  await click(dialog(manager), '预览分派')
  await expect(dialog(manager)).toContainText('可分派 1 人')
  await submit(manager, '确认分派')
  const staff = (current = await login('员工', 360))
  await checkWidth(staff)
  await expect(row(staff, title)).toContainText('待学习')
  await nav(staff, '消息中心')
  await click(staff, '证照复审提醒')
  await expect(row(staff, license)).toContainText('待复审')
  await nav(staff, '消息中心')
  await click(staff, '新的学习任务')
  await expect(dialog(staff)).toContainText(title)
  await submit(staff, '开始学习')
  await click(row(staff, title), '提交成果')
  await field(staff, '成果与学习回执').fill('第一版改进建议')
  await submit(staff, '提交成果')
  current = manager
  await refresh(manager)
  await click(row(manager, title), '验收')
  await expect(dialog(manager)).toContainText('第一版改进建议')
  await click(dialog(manager), '要求补训')
  await field(manager, '补训要求').fill('补充现场验证记录')
  await submit(manager, '退回补训')
  current = staff
  await refresh(staff)
  await click(row(staff, title), '提交成果')
  await expect(dialog(staff)).toContainText('补充现场验证记录')
  await field(staff, '成果与学习回执').fill('复核现场工单并补充验证记录')
  await submit(staff, '提交成果')
  current = manager
  await refresh(manager)
  await click(row(manager, title), '验收')
  await click(dialog(manager), '通过验收')
  await field(manager, '验收意见').fill('符合验收标准')
  await submit(manager, '验收通过')
  current = staff
  await refresh(staff)
  await click(staff, '岗位资格')
  await expect(row(staff, title)).toContainText('已结业')
  await checkWidth(staff)
  await click(staff, '证照提醒')
  await expect(row(staff, license)).toContainText('待复审')
  await click(row(staff, license), '查看台账')
  await expect(field(staff, '资质或工种')).toBeDisabled()
  await staff.keyboard.press('Escape')
  await click(staff, '新建成长计划')
  await field(staff, '成长目标').fill('独立质量回顾')
  await field(staff, '行动计划').fill('主持月度回顾')
  await field(staff, '验收标准').fill('会议纪要一份')
  await submit(staff, '保存')
  await expect(row(staff, '独立质量回顾')).toContainText('进行中')
  for (const tab of ['学习任务', '证照提醒', '学习台账', '课程库']) {
    await click(staff, tab)
    await checkWidth(staff)
  }
  assert.deepEqual(errors, [])
  console.log(
    '人才发展通过：建课、岗位要求、筛选分派、消息、移动端回执、退回补训、验收、岗位达标、个人计划',
  )
} catch (error) {
  console.error(
    await current
      ?.locator('.work')
      .innerText({ timeout: 500 })
      .catch(() => ''),
    await current
      ?.locator('dialog:visible')
      .innerText({ timeout: 500 })
      .catch(() => ''),
  )
  throw error
} finally {
  await browser.close()
  server.close()
  db.close()
}
