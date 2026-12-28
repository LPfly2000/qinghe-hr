import { chromium, expect } from '@playwright/test'
import { createApp } from '../server/index.js'
import { connect } from '../server/db.js'
import { once } from 'node:events'
const db = connect(':memory:', true),
  server = createApp(db).listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch({ channel: 'chrome' })
let page
const errors = []
try {
  async function login(role) {
    const p = await browser.newPage()
    p.setDefaultTimeout(4500)
    p.on('pageerror', (e) => errors.push(e.message))
    p.on('dialog', (dlg) => dlg.accept())
    await p.goto(url)
    await p.getByText(role, { exact: true }).click()
    await p.locator('nav').waitFor()
    return p
  }
  const nav = (name) => page.locator('nav').getByText(name).first().click()
  const btn = (name, root = page) => root.getByRole('button', { name, exact: true }).first().click()
  const field = (name) => page.locator('dialog').getByLabel(name).first()
  async function save(name = '保存') {
    const dialog = page.locator('dialog')
    const done = page.waitForResponse((r) => r.url().includes('/api/workspace'))
    await btn(name, dialog)
    await done
    await expect(dialog).toHaveCount(0)
  }
  const admin = (page = await login('管理员'))
  for (const x of [
    '员工档案',
    '组织架构',
    '招聘管理',
    '考勤管理',
    '排班管理',
    '审批中心',
    '绩效考核',
    '晋升管理',
    '薪酬管理',
    '账号管理',
    '操作日志',
    '智能助手',
    '业务应用',
  ]) {
    await nav(x)
    await expect(page.locator('.work h1')).toHaveText(x)
  }
  await btn('创建应用')
  await field('应用名称').fill('工装定制')
  await field('数据权限').selectOption('service')
  await btn('＋ 添加字段')
  await page.getByPlaceholder('字段名称', { exact: true }).fill('尺寸')
  await save()
  await page.locator('.tile').filter({ hasText: '工装定制' }).click()
  await expect(page.locator('.work h1')).toHaveText('工装定制')
  const staff = (page = await login('员工'))
  await nav('业务应用')
  await page.locator('.tile').filter({ hasText: '工装定制' }).click()
  await btn('新增记录')
  await field('事项名称').fill('防护衣')
  await field('尺寸').fill('XL')
  await save()
  await expect(page.locator('table')).toContainText('XL')
  console.log('通过：管理员创建自定义应用，员工提交记录')
  await nav('晋升管理')
  await btn('提名晋升')
  await field('目标职级').fill('P8')
  await field('申请事由').fill('集成验收提名')
  await save('提交申请')
  page = admin
  await page.reload()
  await nav('晋升管理')
  await page.locator('tr').filter({ hasText: '集成验收提名' }).getByText('查看').click()
  await field('审批意见').fill('确认业绩')
  await save('通过')
  await nav('员工档案')
  await page.getByPlaceholder('搜索当前列表').fill('林晓雨')
  await expect(page.locator('tbody')).toContainText('P8')
  console.log('通过：员工提名晋升、管理员审批并更新档案')
  await btn('新增员工')
  await field('姓名').fill('集成测试员工')
  await field('工号').fill('TEST-123')
  await field('岗位').fill('测试')
  await save()
  await page.getByPlaceholder('搜索当前列表').fill('TEST-123')
  await expect(page.locator('tbody')).toContainText('集成测试员工')
  await nav('绩效考核')
  await btn('新增考核目标')
  const code = await field('员工').locator('option').filter({ hasText: 'TEST-123' }).getAttribute('value')
  await field('员工').selectOption(code)
  await field('考核目标').fill('质量达成')
  await field('得分').fill('92')
  await save()
  await expect(page.locator('tbody')).toContainText('92.0 分')
  console.log('通过：建档、创建考核与评分汇总')
  await nav('排班管理')
  await btn('批量排班')
  await page.getByPlaceholder('姓名或工号').fill('TEST-123')
  await btn('选中筛选结果')
  await page.getByLabel('跳过周末').uncheck()
  await save()
  await nav('考勤管理')
  await page.getByPlaceholder('搜索当前列表').fill('TEST-123')
  await expect(page.locator('tbody')).toContainText('集成测试员工')
  await btn('月度汇总')
  const download = page.waitForEvent('download')
  await btn('导出')
  await download
  console.log('通过：批量排班、当日考勤、月度报表导出')
  await nav('人力报表')
  await expect(page.locator('.plots')).toContainText('生产部')
  await nav('开放接口')
  await btn('创建密钥')
  await field('应用名称').fill('接口验收')
  await field('绑定账号').selectOption('staff')
  await field('读取员工基础信息').check()
  await btn('生成密钥')
  const token = await page.locator('dialog code').innerText()
  const check = () =>
    page.request.get(url + '/api/v1/employees', { headers: { Authorization: 'Bearer ' + token } })
  expect((await (await check()).json()).total).toBe(1)
  await btn('完成')
  await btn('撤销')
  await expect(page.locator('tbody')).toContainText('已撤销')
  expect((await check()).status()).toBe(401)
  for (const path of ['openapi.json', 'qinghe-sdk.tgz']) {
    const response = await page.request.get(url + '/' + path)
    expect(response.ok()).toBeTruthy()
    expect((await response.body()).length).toBeGreaterThan(1024)
  }
  console.log('通过：人力报表、密钥授权与撤销、文档和 SDK 下载')
  page = await login('部门主管')
  await page.setViewportSize({ width: 390, height: 844 })
  await btn('打开导航')
  await nav('考勤管理')
  await expect(page.locator('table')).toBeVisible()
  expect(await page.evaluate(() => document.body.scrollWidth)).toBeLessThanOrEqual(390)
  expect(errors).toEqual([])
  console.log('通过：移动端主管导航与考勤')
} catch (e) {
  console.log(
    errors,
    await page
      ?.locator('dialog')
      .innerText({ timeout: 250 })
      .catch(() => ''),
  )
  throw e
} finally {
  await browser.close()
  server.close()
  db.close()
}
