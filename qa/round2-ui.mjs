import test from 'node:test'
import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { connect, now, day } from '../server/db.js'
import { createApp } from '../server/index.js'
import { once } from 'node:events'
process.env.QH_STAGE = '1'
const month = now().slice(0, 7)
const prior = day(month + '-01', -1).slice(0, 7)
const button = (p, name) => p.getByRole('button', { name, exact: true }).first()
const click = (p, name) => button(p, name).click()
const modal = (p) => p.locator('dialog:visible')
const field = (p, name) => modal(p).getByLabel(name).first()
async function nav(p, name) {
  // A page reload may resolve before React has mounted the responsive navigation.
  await p.locator('nav').first().waitFor({ state: 'attached' })
  if (await button(p, '打开导航').isVisible()) await click(p, '打开导航')
  await p.locator('nav').getByText(name, { exact: true }).click()
  await expect(p.locator('.work h1')).toHaveText(name)
}
async function setup(t) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  const db = connect(':memory:', true)
  const server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await browser.close()
    await new Promise((r) => server.close(r))
    db.close()
  })
  const base = 'http://127.0.0.1:' + server.address().port
  const login = async (role, mobile = false) => {
    const p = await browser.newPage({
      viewport: mobile ? { width: 360, height: 740 } : { width: 1440, height: 900 },
      hasTouch: mobile,
      isMobile: mobile,
    })
    p.setDefaultTimeout(4000)
    p.on('dialog', (d) => d.accept())
    await p.goto(base)
    await click(p, role)
    await p.locator('nav').waitFor({ state: 'attached' })
    return p
  }
  const a = await login('管理员')
  const read = async (path = 'state') => (await a.request.get(base + '/api/' + path)).json()
  const post = async (path, data) => {
    const ctx = (await a.request.get(base + '/api/state')).headers()['x-qh-context']
    const r = await a.request.post(base + '/api/' + path, { headers: { 'X-QH-Context': ctx }, data })
    assert.ok(r.ok(), JSON.stringify(await r.json()))
  }
  return { a, login, read, post }
}
async function setDual(p, enabled) {
  await nav(p, '企业设置')
  await p.getByLabel('启用双人核薪').setChecked(enabled)
  await click(p, '保存设置')
  await expect(button(p, '放弃修改')).toHaveCount(0)
}
test('B01 双人核薪弹窗必须保证提案没有变成直接重发', async (t) => {
  const { a, post, login, read } = await setup(t)
  await post('manageAccount', { username: 'manager', role: 'admin' })
  await setDual(a, true)
  const b = await login('部门主管')
  await nav(a, '薪酬管理')
  await a.getByPlaceholder('搜索当前列表').fill('QH0012')
  const target = a.locator('tbody tr').filter({ hasText: prior })
  await click(target, '查看')
  await click(modal(a), '更正重发')
  const base = await field(a, '基本工资').inputValue()
  await field(a, '基本工资').fill(String(+base + 888))
  await field(a, '更正原因').fill('准备交由第二位管理员核对')
  await setDual(b, false)
  await expect(button(modal(a), '提交更正')).toBeVisible()
  const statusBefore = (await read()).payroll.find((r) => r.employeeId === 'e12' && r.month === prior)
  await click(modal(a), '提交更正')
  await a.waitForLoadState('networkidle')
  await expect(modal(a).getByRole('alert')).toContainText(/变化|更改/)
  const after = await read('payroll/item?id=' + statusBefore.id)
  assert.equal(after.published.total, statusBefore.total, 'A 点击“提交更正”被立即重发')
})
test('B02 人员选错后改选他人不能把前一人的增发扣款带给新人', async (t) => {
  const { a } = await setup(t)
  await nav(a, '薪酬管理')
  await click(a, '新增工资单')
  await field(a, '员工').selectOption('e22')
  await field(a, '增发').fill('6688')
  await field(a, '扣减').fill('101')
  await field(a, '状态').selectOption('已发布')
  await click(modal(a), '＋ 添加项目')
  await field(a, '项目名称 1').fill('生产津贴')
  await field(a, '项目金额 1').fill('666')
  await field(a, '员工').selectOption('e24')
  await expect(field(a, '状态')).toHaveValue('草稿')
  await expect(field(a, '项目金额 1')).toHaveCount(0)
  assert.notEqual(await field(a, '增发').inputValue(), '6688', '换人后增发仍为前一人金额')
  assert.notEqual(await field(a, '扣减').inputValue(), '101', '换人后扣减仍为前一人金额')
})
test('B03 从月结回看工资只显示结算月份，重新开放会保留上次结算轨迹', async (t) => {
  const { a } = await setup(t)
  await nav(a, '月结管理')
  await expect(a.getByLabel('结算月份')).toHaveValue(prior)
  await click(a, '核对工资')
  await expect(a.getByLabel('分类筛选')).toHaveValue(prior)
  await click(a, '月结管理')
  await a.getByLabel('核对说明').fill('测试月结核对')
  const ack = a.getByLabel('已核对所有提醒')
  if (await ack.isVisible()) await ack.check()
  await click(a, '锁定本月')
  await expect(a.getByLabel('开放原因')).toBeVisible()
  await a.getByLabel('开放原因').fill('补充资料')
  await click(a, '重新开放')
  await expect(a.getByLabel('核对说明')).toBeVisible()
  await expect(a.locator('.pay-close')).toContainText('测试月结核对')
})
test('B04 手机端工资疑问、管理员回复、本人确认收悉', async (t) => {
  const { a, login } = await setup(t)
  const s = await login('员工', true)
  await nav(s, '薪酬管理')
  const row = s.locator('tbody tr').filter({ hasText: prior }).first()
  await click(row, '查看')
  await field(s, '反馈说明').fill('核对岗位津贴')
  await click(modal(s), '反馈疑问')
  await expect(row).toContainText('有疑问')
  await nav(a, '薪酬管理')
  await a.getByPlaceholder('搜索当前列表').fill('QH0012')
  await click(a.locator('tbody'), '回复')
  await field(a, '处理意见').fill('岗位津贴已核实')
  await click(modal(a), '回复员工')
  await modal(a).waitFor({ state: 'hidden' })
  await s.reload()
  await click(row, '查看')
  await expect(modal(s)).toContainText('岗位津贴已核实')
  await click(modal(s), '确认收悉')
  await expect(row).toContainText('已确认')
  assert.ok((await s.evaluate(() => document.documentElement.scrollWidth)) <= 360)
})
test('B05 两个账号管理窗口，先降为员工，再保存旧窗口维护信息，不得恢复原主管权限', async (t) => {
  const { a, login, read } = await setup(t)
  const b = await login('管理员')
  for (const page of [a, b]) {
    await nav(page, '账号管理')
    await click(page.locator('tbody tr').filter({ hasText: 'manager' }), '管理')
  }
  await field(a, '权限角色').selectOption('staff')
  await click(modal(a), '保存账号变更')
  await modal(a).waitFor({ state: 'hidden' })
  const role = async () =>
    (await read('workspace?page=' + encodeURIComponent('账号管理'))).accounts.find(
      (x) => x.username === 'manager',
    ).role
  assert.equal(await role(), 'staff')
  await field(b, '重置密码').fill('Only-QA-471289!')
  await click(modal(b), '保存账号变更')
  await b.waitForLoadState('networkidle')
  await expect(modal(b).getByRole('alert')).toContainText(/修改|变化|刷新/)
  assert.equal(await role(), 'staff', 'B 的过期账号窗口恢复了主管权限')
})
test('B06 员工年假表单未提交时额度被改名为调休，提交不得静默扣错账户', async (t) => {
  const { post, login, read } = await setup(t)
  const date = day(now().slice(0, 10), 45)
  const row = {
    app: 'leave',
    employeeId: 'e12',
    title: '年假',
    due: day(date, 30),
    status: '有效',
    detail: '授予年度假期',
    balance: 3,
  }
  await post('record', row)
  const s = await login('员工', true)
  const id = (await read('balances?employeeId=e12')).balances.find((x) => x.title === row.title).id
  await nav(s, '员工服务')
  await click(s, '请假')
  await field(s, '开始日期').fill(date)
  await field(s, '假种和可用额度').selectOption('id:' + id)
  await field(s, '申请事由').fill('本人年假核对')
  await expect(modal(s)).toContainText('计假 1 天')
  const { record } = await read('record?id=' + id)
  await post('record', { ...record, title: '调休', detail: '修正授予假种' })
  await click(modal(s), '提交申请')
  await s.waitForLoadState('networkidle')
  const r = (await read('workspace?page=' + encodeURIComponent('审批中心'))).requests.find(
    (x) => x.reason === '本人年假核对',
  )
  await expect(modal(s).getByRole('alert')).toContainText(/账户|假种|额度/)
  assert.ok(!r || r.leaveKind === '年假', '本人选了年假，系统却扣了' + r?.leaveKind)
})
test('B07 管理员录入人员与其他窗口重命名操作竞争，发布前应更新身份', async (t) => {
  const { a, read, post } = await setup(t)
  await nav(a, '薪酬管理')
  await click(a, '新增工资单')
  await field(a, '员工').selectOption('e24')
  await field(a, '基本工资').fill('6500')
  await field(a, '状态').selectOption('已发布')
  const old = (await read('profile?id=e24')).employee
  await post('save', { key: 'employees', row: { ...old, name: '工资单姓名校对', code: 'QA-CHANGED' } })
  await click(modal(a), '保存')
  await a.waitForLoadState('networkidle')
  const after = (await read()).payroll.find((x) => x.employeeId === 'e24' && x.month === month)
  await expect(modal(a).getByRole('alert')).toContainText(/员工|档案|资料/)
  assert.ok(!after || after.status !== '已发布', '姓名及工号变化，旧界面仍发布成功')
})
test('B08 工资草稿作废后从有效列表消失，原员工当月可以重建，保留作废轨迹', async (t) => {
  const { a } = await setup(t)
  await nav(a, '薪酬管理')
  await a.getByPlaceholder('搜索当前列表').fill('QH0012')
  const row = a.locator('tbody tr').filter({ hasText: month })
  await click(row, '编辑')
  await modal(a).getByText('作废单据', { exact: true }).click()
  await click(modal(a), '作废这张工资单')
  await field(a, '作废原因').fill('薪资期录错')
  await click(modal(a), '确认作废')
  await modal(a).waitFor({ state: 'hidden' })
  await expect(row).toHaveCount(0)
  await a.getByLabel('状态筛选').selectOption('已作废')
  await expect(row).toHaveCount(1)
  await a.getByLabel('状态筛选').selectOption('')
  await click(a, '新增工资单')
  await field(a, '员工').selectOption('e12')
  await field(a, '基本工资').fill('7550')
  await click(modal(a), '保存')
  await modal(a).waitFor({ state: 'hidden' })
  await click(row, '编辑')
  await expect(field(a, '基本工资')).toHaveValue('7550')
  await modal(a).locator('summary').filter({ hasText: '发布与反馈记录' }).click()
  await expect(modal(a)).toContainText('薪资期录错')
})
