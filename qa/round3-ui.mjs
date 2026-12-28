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
const today = now().slice(0, 10)
const submit = async (p, action = '保存') => {
  await click(modal(p), action)
  await expect(modal(p)).toHaveCount(0)
}
const row = (p, text) => p.locator('tbody tr').filter({ hasText: text })
const fits = async (p) =>
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
const title = '新工位报修'
const service = '工位登记'
async function createService(post) {
  await post('designer', {
    name: service,
    title: '报修主题',
    access: 'service',
    stages: '待核实/已处理',
    extra: [],
  })
}
test('U01 手机员工提名晋升后桌面管理员审核，档案同步生效', async (t) => {
  const { a, login, read } = await setup(t)
  const s = await login('员工', true)
  await nav(s, '审批中心')
  await click(s, '发起申请')
  await field(s, '申请类型').selectOption('晋升')
  await field(s, '目标职级').fill('QA-P8')
  await field(s, '申请事由').fill('第三轮晋升验收')
  await fits(s)
  await submit(s, '提交申请')
  await nav(a, '审批中心')
  await a.getByPlaceholder('搜索当前列表').fill('第三轮晋升验收')
  await click(row(a, '第三轮晋升验收'), '查看')
  await field(a, '审批意见').fill('已完成评审')
  await submit(a, '通过')
  assert.equal((await read('profile?id=e12')).employee.level, 'QA-P8')
})
test('U02 员工手机提交自建表单，管理员通过智能助手打开原单只读核对', async (t) => {
  const { a, login, post } = await setup(t)
  await createService(post)
  const s = await login('员工', true)
  await nav(s, '业务应用')
  await s.getByText(service, { exact: true }).click()
  await click(s, '新增记录')
  await field(s, '报修主题').fill(title)
  await field(s, '跟进日期').fill(today)
  await submit(s)
  await expect(row(s, title)).toBeVisible()
  await fits(s)
  await nav(a, '智能助手')
  await a.getByText(service + ' · 跟进', { exact: true }).click()
  await click(row(a, title), '去核实')
  await expect(field(a, '报修主题')).toHaveValue(title)
})
test('U03 360px 管理员浏览助手考勤依据并打开原始记录，未修改数据', async (t) => {
  const { login } = await setup(t)
  const a = await login('管理员', true)
  await nav(a, '智能助手')
  await a.getByText('考勤核查', { exact: true }).click()
  await click(a, '去核实')
  await expect(modal(a)).toBeVisible()
  await expect(modal(a)).toContainText('考勤')
  await fits(a)
})
test('U04 管理员通过自建应用答复，员工在手机查看处理回复', async (t) => {
  const { a, login, post, read } = await setup(t)
  await createService(post)
  const app = (await read()).customApps.find((x) => x.name === service)
  await post('record', { app: app.id, employeeId: 'e12', title, due: today, status: '待核实' })
  await nav(a, '业务应用')
  await a.getByText(service, { exact: true }).click()
  await click(row(a, title), '查看与编辑')
  await field(a, '状态').selectOption('已处理')
  await field(a, '处理回复').fill('已安排更换')
  await submit(a)
  const s = await login('员工', true)
  await nav(s, '业务应用')
  await s.getByText(service, { exact: true }).click()
  await click(row(s, title), '查看')
  await expect(modal(s)).toContainText('已安排更换')
  await expect(field(s, '状态')).toBeDisabled()
  await expect(modal(s).locator('textarea:enabled')).toHaveCount(0)
  await fits(s)
})
test('U05 两位管理员分别制单与批量发布，员工手机核对个人工资', async (t) => {
  const { a, login, read, post } = await setup(t)
  await post('manageAccount', { username: 'manager', role: 'admin' })
  await setDual(a, true)
  const d = await read()
  for (const e of ['e12', 'e13']) {
    const x = d.payroll.find((r) => r.month === month && r.employeeId === e)
    await post('save', { key: 'payroll', row: { ...x, base: e === 'e12' ? 7766.55 : 8210 } })
  }
  const b = await login('部门主管')
  await nav(b, '薪酬管理')
  await b.getByLabel('状态筛选').selectOption('草稿')
  for (const code of ['QH0012', 'QH0013']) await b.getByLabel('选择 ' + code + ' ' + month).check()
  await click(b, '批量发布（2）')
  await field(b, '核对说明').fill('已核实考勤与补贴')
  await submit(b, '确认发布')
  const s = await login('员工', true)
  await nav(s, '薪酬管理')
  await expect(row(s, month)).toContainText('7,766.55')
  await expect(row(s, month)).toHaveCount(1)
  await fits(s)
})
test('U06 离职交接打开领用清单时，只能筛出本人资产，其他人的标题含该工号也不应混入', async (t) => {
  const { a, read, post } = await setup(t)
  const base = { app: 'asset', due: today, status: '领用中' }
  await post('record', { ...base, employeeId: 'e12', title: '本人计算机' })
  await post('record', { ...base, employeeId: 'e13', title: '前使用人 QH0012 的键盘' })
  const employeeVersion = (await read('profile?id=e12')).employee.version
  const draft = await read('lifecycle/template?app=handover')
  await post('lifecycle/launch', {
    ...draft,
    app: 'handover',
    employeeId: 'e12',
    employeeVersion,
    anchor: today,
  })
  await nav(a, '业务应用')
  await a.getByText('离职交接', { exact: true }).click()
  await click(a, '归还资产与工器具')
  await click(modal(a), '核对领用台账')
  await expect(a.locator('.work h1')).toHaveText('资产领用')
  await expect(row(a, '本人计算机')).toBeVisible()
  await expect(row(a, '前使用人')).toHaveCount(0)
})
test('U07 手机端工资异议，可从管理员工资反馈助手只读追溯到正确工资单', async (t) => {
  const { a, login } = await setup(t)
  const s = await login('员工', true)
  await nav(s, '薪酬管理')
  await click(row(s, prior), '查看')
  await field(s, '反馈说明').fill('工资反馈定位核验')
  await submit(s, '反馈疑问')
  await nav(a, '智能助手')
  await a.getByText('工资反馈', { exact: true }).click()
  await click(row(a, 'QH0012'), '去核实')
  await expect(modal(a)).toContainText('工资反馈定位核验')
  await expect(button(modal(a), '回复员工')).toBeVisible()
})
test('U08 核薪预览后他人修改金额，管理员原窗口应在保留说明的同时拒绝旧金额发布', async (t) => {
  const { a, read, post } = await setup(t)
  await nav(a, '薪酬管理')
  await a.getByLabel('状态筛选').selectOption('草稿')
  await a.getByLabel('选择 QH0012 ' + month).check()
  await click(a, '批量发布（1）')
  await field(a, '核对说明').fill('模拟临时补发奖金')
  const row = (await read()).payroll.find((x) => x.month === month && x.employeeId === 'e12')
  await post('save', { key: 'payroll', row: { ...row, bonus: 250 } })
  await click(modal(a), '确认发布')
  await expect(modal(a)).toContainText('未发布任何一份')
  const detail = await read('payroll/item?id=' + row.id)
  assert.equal(detail.slip.status, '草稿')
  assert.equal(detail.slip.bonus, 250)
  await click(modal(a), '重新预览')
  await expect(field(a, '核对说明')).toHaveValue('模拟临时补发奖金')
  await expect(modal(a)).toContainText('250.00')
})
test('U09 档案进入员工入职清单，其他人任务名含相同工号也不得混入', async (t) => {
  const { a, read, post } = await setup(t)
  const template = await read('lifecycle/template?app=onboard')
  for (const employeeId of ['e12', 'e13']) {
    const e = (await read('profile?id=' + employeeId)).employee
    await post('lifecycle/launch', {
      ...template,
      app: 'onboard',
      employeeId,
      employeeVersion: e.version,
      anchor: today,
      tasks: [[employeeId === 'e12' ? '档案清单验收' : '指定 QH0012 带教', '核对指引', 1, '部门']],
    })
  }
  await nav(a, '员工档案')
  await a.getByPlaceholder('搜索当前列表').fill('QH0012')
  await click(row(a, 'QH0012'), '编辑')
  await modal(a)
    .getByText(/协作任务 · 待办/)
    .click()
  await click(modal(a), '查看入职任务')
  await expect(row(a, '档案清单验收')).toBeVisible()
  await expect(row(a, '指定 QH0012 带教')).toHaveCount(0)
  await click(a, '重置')
  await expect(row(a, '指定 QH0012 带教')).toBeVisible()
})
test('U10 月结进入考勤，工号相同前缀时仍按员工定位', async (t) => {
  const { a, read, post } = await setup(t)
  const e = (await read('profile?id=e13')).employee
  await post('save', { key: 'employees', row: { ...e, code: 'QH0012-B' } })
  await nav(a, '月结管理')
  await a.getByLabel('搜索月结记录').fill('QH0012')
  await expect(row(a, 'QH0012')).toHaveCount(2)
  await click(row(a, 'QH0012').filter({ hasNotText: 'QH0012-B' }), '考勤')
  await expect(a.locator('.work h1')).toHaveText('考勤管理')
  await expect(row(a, 'QH0012')).toHaveCount(1)
  await expect(row(a, 'QH0012-B')).toHaveCount(0)
})
