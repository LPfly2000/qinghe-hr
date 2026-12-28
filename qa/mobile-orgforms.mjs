// Exercise the mobile SPA against a fresh company. No configured database or host is used.
import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from '../tests/fixture.mjs'

process.env.QH_STAGE = '1'
const password = randomUUID()
const f = await fixture(null, { demo: false, password })
let browser, page
try {
  const a = await f.login()
  const { id } = await a.save('employees', {
    code: 'QFC01',
    name: '经办小陈',
    department: '管理部',
    hireDate: f.today,
    position: '班组协调员',
    salary: 4300,
    shiftId: 'day',
  })
  await a('account', { employeeId: id, username: 'sample', password, role: 'staff' })
  const person = await f.login('sample')
  const errors = []
  browser = await chromium.launch({ channel: 'chrome' })
  page = await browser.newPage({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 320, height: 740 },
    serviceWorkers: 'block',
  })
  page.setDefaultTimeout(7000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (r) => {
    if (r.status() >= 500) errors.push(r.url())
  })
  const root = page.locator('.of-screen')
  const btn = (name) => root.getByRole('button', { name, exact: true })
  const click = (name) => btn(name).click()
  const field = (name) => root.getByLabel(name, { exact: true })
  const check = async (name) => {
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
      ),
      name + ' 溢出',
    )
    if (process.env.QH_SHOTS) {
      await page.evaluate(() => window.scrollTo(0, 0))
      await expect(page.locator('.md-toast')).toHaveCount(0)
      await page.screenshot({ path: '.sandbox/qa-form-' + name + '.png', fullPage: true })
    }
  }
  const auth = await page.request.post(f.root + '/api/login', {
    headers: { origin: f.root },
    data: { username: 'sample', password },
  })
  assert.equal(auth.status(), 200)
  await page.goto(f.root + '/mobile/#apps')
  await expect(root).toContainText('暂时没有开放的企业表单')
  const base = {
    name: '工装领用',
    access: 'service',
    stages: '待确认/待领取/已完成',
    title: '领用事由',
    detail: '补充说明',
    tip: '领用前请核对尺码和数量。',
    extra: [
      { type: 'choice', label: '发放地点', options: ['北区仓库', '南区仓库'] },
      { type: 'count', label: '件数' },
      { type: 'money', label: '预算（元）' },
      { type: 'date', label: '预计领取日' },
      { type: 'number', label: '用料米数' },
      { type: 'text', label: '内部标记', required: false },
    ],
  }
  const { id: app } = await a('designer', base)
  const alt = {
    name: '会议室预订',
    access: 'service',
    stages: '已登记/已完成',
    title: '会议主题',
    detail: '设备需求',
    extra: [],
  }
  await a('designer', alt)
  await a('designer', { ...alt, name: '人事内部笔记', access: 'private' })
  await page.reload()
  await expect(btn('填写工装领用')).toBeVisible()
  await expect(root).not.toContainText('人事内部笔记')
  await check('catalog')
  await field('搜索企业表单').fill('发放地点')
  await expect(btn('填写会议室预订')).toHaveCount(0)
  await click('填写工装领用')
  await field('领用事由').fill('北区质检工装申领')
  let interrupted = false
  page.once('dialog', async (d) => {
    interrupted = true
    await d.dismiss()
  })
  await page.getByRole('button', { name: '返回', exact: true }).click()
  await expect(field('领用事由')).toHaveValue('北区质检工装申领')
  assert.ok(interrupted)
  await field('跟进日期').fill(f.today)
  await field('发放地点').selectOption('北区仓库')
  await field('件数').fill('1.5')
  await click('核对表单')
  await expect(root).toContainText('必须是正整数')
  await field('件数').fill('2')
  await field('预算（元）').fill('110.275')
  await click('核对表单')
  await expect(root.getByRole('alert')).toContainText('最多两位小数')
  await field('预算（元）').fill('110.20')
  await field('预计领取日').fill(f.today)
  await field('用料米数').fill('0')
  await field('补充说明').fill('先核实库存，再安排领用')
  await check('draft')
  await click('核对表单')
  await expect(root).toContainText('110.20 元')
  await click('返回修改')
  await expect(field('件数')).toHaveValue('2')
  await click('核对表单')
  await a('designer', {
    ...base,
    id: app,
    version: 1,
    mode: 'configure',
    extra: [...base.extra, { type: 'text', label: '经办组别' }],
  })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(btn('按新版继续填写')).toBeVisible()
  await expect(btn('确认提交')).toBeDisabled()
  await click('按新版继续填写')
  await expect(field('领用事由')).toHaveValue('北区质检工装申领')
  await expect(field('发放地点')).toHaveValue('北区仓库')
  await click('核对表单')
  await expect(root.getByRole('alert')).toContainText('经办组别')
  await field('经办组别').fill('第一组')
  await click('核对表单')
  await expect(btn('确认提交')).toBeEnabled()
  await check('review')
  let accepted
  await page.route(
    '**/api/mobile/action',
    async (route) => {
      const r = await route.fetch()
      assert.equal(r.status(), 200)
      accepted = await r.json()
      await route.abort('connectionfailed')
    },
    { times: 1 },
  )
  await click('确认提交')
  await expect(root).toContainText('连接中断')
  await click('核对并重试原操作')
  await expect(root).toContainText('北区质检工装申领')
  await expect(root).toContainText('第一组')
  const result = await person('mobile/records?app=' + app)
  assert.equal(result.total, 1)
  const [row] = result.items
  assert.equal(row.id, accepted.id)
  assert.equal(row.employeeId, id)
  assert.equal(row.field1, 2)
  assert.equal(row.field2, 110.2)
  assert.equal(row.field4, 0)
  assert.ok(!Object.hasOwn(row, 'field5'))
  await a('record', { ...row, appVersion: 2, status: '待领取', reply: '已核实库存，请到北区二号窗口领取。' })
  await click('刷新列表')
  await expect(root).toContainText('已核实库存，请到北区二号窗口领取。')
  await check('reply')
  await page.getByRole('button', { name: '返回', exact: true }).click()
  await expect(root).not.toContainText('处理回复')
  for (let i = 0; i < 10; i++)
    await a('record', {
      app,
      appVersion: 2,
      employeeId: id,
      title: i === 9 ? 'QA' + 'A'.repeat(115) : '追加记录' + i,
      due: f.today,
      status: '待确认',
      field0: '北区仓库',
      field1: 1,
      field2: 0,
      field3: f.today,
      field4: 1,
      field6: '第一组',
    })
  await click('刷新列表')
  await expect(root).toContainText('我的记录 · 11')
  await expect(root.locator('.of-record')).toHaveCount(10)
  await check('long')
  await click('下一页')
  await expect(root.locator('.of-record')).toHaveCount(1)
  await expect(root).toContainText('北区质检工装申领')
  await click('上一页')
  await expect(root.locator('.of-record')).toHaveCount(10)
  await click('填写新表单')
  await field('领用事由').fill('关闭前未完成的临时申请')
  await a('designer', { id: app, version: 2, archived: true })
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(root).toContainText('该表单已停用')
  await expect(btn('核对表单')).toBeDisabled()
  await expect(field('领用事由')).toHaveValue('关闭前未完成的临时申请')
  page.once('dialog', (d) => d.accept())
  await page.getByRole('button', { name: '返回', exact: true }).click()
  await expect(root).toContainText('表单已停用或不可查看')
  assert.deepEqual(errors, [])
  console.log(
    '通过 企业表单手机端 320 px · 搜索、字段验证、改版核对、弱网重试、本人记录翻页、管理员回复、归档保护',
  )
} finally {
  await browser?.close()
  await f.close()
}
