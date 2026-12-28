import { expect, chromium } from '@playwright/test'
import { once } from 'node:events'
import { readFileSync, existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { connect } from '../server/db.js'
import { createApp } from '../server/index.js'
assert(process.env.QH_STAGE === '1' && existsSync('.sandbox/stage/index.html'))
const db = connect(':memory:', true),
  s = createApp(db).listen(0, '127.0.0.1')
await once(s, 'listening')
const browser = await chromium.launch({ channel: 'chrome' })
const errors = []
const btn = (p, name) => p.getByRole('button', { name, exact: true }).first()
const label = (p, name) => p.getByLabel(name, { exact: true })
const click = (p, name) => btn(p, name).click()
async function nav(p, name) {
  if (p.viewportSize().width < 800) await click(p, '打开导航')
  await p.locator('nav').getByText(name, { exact: true }).first().click()
  await expect(p.locator('.work h1')).toHaveText(name)
}
async function login(role, width = 1320) {
  const p = await browser.newPage({ viewport: { width, height: 810 } })
  p.setDefaultTimeout(5500)
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('response', (r) => {
    if (r.url().includes('/api/attributes') && r.status() >= 400) errors.push(r.url() + ' ' + r.status())
  })
  p.on('dialog', (x) => x.accept())
  await p.goto('http://127.0.0.1:' + s.address().port)
  await p.getByText(role, { exact: true }).click()
  await nav(p, '档案字段')
  return p
}
async function width(p) {
  const result = await p.evaluate(() =>
    [
      document.documentElement,
      ...document.querySelectorAll('.af,.af-filters,.af-grid,.af-body,.af-definition,.af-rule'),
    ]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((x) => [x.className, x.clientWidth, x.scrollWidth]),
  )
  assert.deepEqual(result, [])
}
async function add(p, name, type, visibility, required = false, options) {
  await click(p, '新增字段')
  await p.getByLabel('分组名称').fill('工作安排')
  await p.getByLabel('字段名称').fill(name)
  await p.getByLabel('字段类型').selectOption(type)
  await p.getByLabel('可见范围').selectOption(visibility)
  if (required) await p.getByLabel('设为必填').check()
  if (options) await p.getByLabel('选项，每行').fill(options)
  await width(p)
  await click(p, '保存设置')
  await expect(p.locator('article').filter({ hasText: name })).toHaveCount(1)
}
async function csv(p) {
  const wait = p.waitForEvent('download')
  await click(p, '导出结果')
  const file = await wait
  const text = readFileSync(await file.path(), 'utf8')
  await file.delete()
  return text
}
try {
  const a = await login('管理员')
  await click(a, '前往字段设置')
  await add(a, '园区', 'choice', 'department', true, '东区\n西区')
  await add(a, '营业楼层', 'number', 'department', true)
  await add(a, '人事备注', 'text', 'hr')
  await add(a, '资料复核日', 'date', 'self')
  await a.setViewportSize({ width: 360, height: 810 })
  await add(a, '是否外派', 'boolean', 'self')
  await width(a)
  await click(a, '档案查询')
  await label(a, '姓名或工号').fill('QH0012')
  await a.getByLabel('筛选条件').selectOption('required')
  await click(a, '查询')
  await expect(a.locator('tbody')).toContainText('2 项待补')
  await width(a)
  await click(a, '维护字段')
  await label(a, '工作安排 / 园区').selectOption('东区')
  await label(a, '工作安排 / 营业楼层').fill('0')
  await label(a, '工作安排 / 人事备注').fill('=私有标记')
  await label(a, '工作安排 / 资料复核日').fill('2032-02-29')
  await label(a, '工作安排 / 是否外派').selectOption('false')
  await width(a)
  await click(a, '保存员工字段')
  await expect(a.locator('.af-history')).toContainText('园区')
  await expect(a.locator('.af-history')).not.toContainText('私有标记')
  await click(a, '返回档案查询')
  await a.getByLabel('查询字段').selectOption({ label: '工作安排 / 营业楼层' })
  await a.getByLabel('筛选条件').selectOption('exact')
  await label(a, '精确匹配值').fill('0')
  await click(a, '查询')
  await expect(a.locator('tbody tr')).toHaveCount(1)
  assert.ok((await csv(a)).includes("'=私有标记"))
  const staff = await login('员工', 360)
  await expect(staff.locator('tbody tr')).toHaveCount(1)
  await click(staff, '查看字段')
  await expect(staff.locator('.af-body')).toContainText('2032-02-29')
  await expect(staff.locator('.af-body')).not.toContainText('人事备注')
  await expect(btn(staff, '保存员工字段')).toHaveCount(0)
  await width(staff)
  await nav(staff, '员工档案')
  await click(staff, '查看')
  await staff.locator('.af-summary summary').click()
  await expect(staff.locator('.af-summary')).toContainText('东区')
  await click(staff, '查看档案字段')
  await expect(staff.locator('.af-body')).toContainText('东区')
  const m = await login('部门主管', 360)
  await label(m, '姓名或工号').fill('QH0012')
  await click(m, '查询')
  await expect(m.locator('tbody tr')).toHaveCount(1)
  const text = await csv(m)
  assert.ok(text.includes('东区') && !text.includes('私有标记') && !text.includes('2032-02-29'))
  await click(m, '查看字段')
  await expect(m.locator('.af-body')).not.toContainText('资料复核日')
  await a.setViewportSize({ width: 1320, height: 820 })
  await click(a, '字段设置')
  const rule = a.locator('article').filter({ hasText: '园区' })
  await click(rule, '编辑')
  await a.getByLabel('选项，每行').fill('西区')
  await click(a, '保存设置')
  await click(rule, '归档')
  await click(a, '已归档 1')
  await click(rule, '恢复')
  await click(a, '启用中 5')
  await click(a, '档案查询')
  await a.getByLabel('筛选条件').selectOption('retired')
  await click(a, '查询')
  await expect(a.locator('tbody tr')).toHaveCount(1)
  await click(a, '维护字段')
  await expect(a.locator('.af-body')).toContainText('东区（历史）')
  assert.deepEqual(errors, [])
  console.log(
    '档案字段通过：五种类型、历史选项、归档恢复、权限、筛选、CSV 防公式与隐藏值、员工详情跳转及 360px 手机布局',
  )
} catch (e) {
  for (const c of browser.contexts())
    for (const p of c.pages()) console.log((await p.locator('body').innerText()).slice(-430))
  console.log(errors)
  throw e
} finally {
  await browser.close()
  await new Promise((resolve) => s.close(resolve))
  db.close()
}
