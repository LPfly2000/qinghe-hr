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
    const ctx = await browser.newContext({
      viewport: mobile ? { width: 360, height: 740 } : { width: 1440, height: 900 },
      hasTouch: mobile,
      isMobile: mobile,
    })
    const p = await ctx.newPage()
    p.setDefaultTimeout(7500)
    p.on('dialog', (d) => d.accept())
    await p.goto(base)
    if (!role) return p
    await click(p, role)
    await p.locator('nav').waitFor({ state: 'attached' })
    return p
  }
  const a = await login('管理员')
  const read = async (path = 'state') => (await a.request.get(base + '/api/' + path)).json()
  const post = async (path, data) => {
    const ctx = (await a.request.get(base + '/api/state')).headers()['x-qh-context']
    const r = await a.request.post(base + '/api/' + path, { headers: { 'X-QH-Context': ctx }, data })
    assert.ok(r.ok(), path + ' HTTP ' + r.status())
    return r.json()
  }
  return { a, login, read, post, base }
}
const today = now().slice(0, 10)
const submit = async (p, action = '保存') => {
  await click(modal(p), action)
  await expect(modal(p)).toHaveCount(0)
}
const row = (p, text) => p.locator('tbody tr').filter({ hasText: text })
const fits = async (p) =>
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1))
const app = async (p, name) => {
  await nav(p, '业务应用')
  await p.locator('.tile-title').filter({ hasText: name }).first().click()
  await expect(p.locator('.work h1')).toHaveText(name)
}

const signOut = async (p) => {
  await click(p, '个人菜单')
  await click(p, '退出登录')
  await expect(button(p, '登录')).toBeVisible()
}
async function another(p, url) {
  const q = await p.context().newPage()
  q.setDefaultTimeout(7500)
  await q.goto(url)
  await q.locator('nav').waitFor({ state: 'attached' })
  return q
}
test('W01 共用电脑双窗口，管理员打开未保存表单时另一窗口退出并以员工登录，不得残留旧身份表单或权限', async (t) => {
  const { a, base } = await setup(t)
  const b = await another(a, base)
  await nav(a, '账号管理')
  await click(a, '邀请员工')
  await expect(modal(a)).toBeVisible()
  await signOut(b)
  await expect(button(a, '登录')).toBeVisible()
  await expect(modal(a)).toHaveCount(0)
  await click(b, '员工')
  await b.locator('nav').waitFor({ state: 'attached' })
  await a.reload()
  await a.locator('nav').waitFor({ state: 'attached' })
  await expect(a.locator('nav').getByText('账号管理', { exact: true })).toHaveCount(0)
  await expect(button(a, '邀请员工')).toHaveCount(0)
  await nav(a, '员工服务')
  await expect(button(a, '更正手机号')).toBeVisible()
  await fits(a)
})
test('W02 手机员工正在更正资料，管理员调整账号角色后返回页面，旧表单必须关闭并要求重新登录', async (t) => {
  const { login, base, post } = await setup(t)
  const p = await login('员工', true)
  await nav(p, '员工服务')
  await click(p, '更正手机号')
  await expect(modal(p)).toBeVisible()
  await fits(p)
  const other = await another(p, base)
  await other.bringToFront()
  await post('manageAccount', { username: 'staff', role: 'manager' })
  await p.bringToFront()
  await expect(button(p, '登录')).toBeVisible({ timeout: 34500 })
  await expect(modal(p)).toHaveCount(0)
  await other.bringToFront()
  await expect(button(other, '登录')).toBeVisible({ timeout: 34500 })
})
async function ask(p, q) {
  const region = p.locator('.qh-ask')
  await region.getByRole('textbox', { name: '问青禾' }).fill(q)
  await click(region, '查询')
  return region.locator('.qh-answer')
}
async function review(p, reason, note) {
  await nav(p, '审批中心')
  await p.getByPlaceholder('搜索当前列表').fill(reason)
  await click(row(p, reason), '查看')
  await expect(modal(p)).toContainText('条件 1')
  await field(p, '审批意见').fill(note)
  await fits(p)
  await submit(p, '通过')
}
test('W03 手机助手按 1.25 小时起草加班，实际部门组合条件命中双审，主管手机初审与人事终审各生效一次', async (t) => {
  const { a, login, read, post } = await setup(t)
  const s = await login('员工', true)
  const date = day(today, 67)
  const reason = '临时备料盘点五轮'
  const { settings } = await read('workspace?page=' + encodeURIComponent('企业设置'))
  const initial = await read()
  const dept = initial.departments.find((x) => x.name === '生产部')
  await post('settings', {
    ...settings,
    rules: [
      { type: '加班', departmentId: dept.id, minimum: 1.25, route: 'double' },
      { type: '加班', departmentId: '', minimum: 1, route: 'hr' },
    ],
  })
  await nav(s, '智能助手')
  const draft = await ask(s, date + '申请加班1.25小时')
  await expect(draft).toContainText('1.25 小时')
  await fits(s)
  await click(draft, '打开加班表单')
  await expect(field(s, '申请事项日期')).toHaveValue(date)
  await expect(field(s, '加班小时')).toHaveValue('1.25')
  await expect(modal(s).locator('.fl-route')).toContainText('条件 1')
  assert.equal((await read()).requests.length, initial.requests.length)
  await field(s, '申请事由').fill(reason)
  await submit(s, '提交申请')
  const matches = (await read()).requests.filter((x) => x.reason === reason)
  assert.equal(matches.length, 1)
  const info = async () => (await read('request?id=' + matches[0].id)).request
  assert.equal((await info()).stage, 'manager')
  const m = await login('部门主管', true)
  await review(m, reason, '主管核实数量')
  assert.equal((await info()).stage, 'hr')
  await review(a, reason, '管理员核对')
  const result = await info()
  assert.equal(result.status, '已通过')
  assert.equal(result.hours, 1.25)
  assert.equal(result.firstReviewerId, 'e11')
  await fits(a)
})
async function asUser(p, base, path, data) {
  const ctx = (await p.request.get(base + '/api/state')).headers()['x-qh-context']
  const result = await p.request.post(base + '/api/' + path, { headers: { 'X-QH-Context': ctx }, data })
  assert.ok(result.ok(), path + ' HTTP ' + result.status())
  return result.json()
}
const pending = (p, name) => p.locator('.ess-row').filter({ hasText: name })
test('W04 员工手机我的待办应包含已退回待本人修改的计件工单，重提交后待本人修改任务消失', async (t) => {
  const { login, base, post } = await setup(t)
  const s = await login('员工', true)
  const m = await login('部门主管')
  const op = await post('piecework/operation', {
    action: 'create',
    project: '测试复核工序',
    process: '质检',
    unit: '件',
    price: '3.25',
    effective: today,
    reason: '模拟计件合同',
  })
  const work = await asUser(s, base, 'piecework/submit', {
    employeeId: 'e12',
    due: today,
    operationId: op.id,
    rateId: op.rateId,
    quantity: 12,
    rejected: 0,
    reference: 'R5-MOBILE-1',
    detail: '上报数量',
  })
  await asUser(m, base, 'piecework/decide', {
    id: work.id,
    version: work.version,
    action: 'return',
    comment: '修改报工总数',
  })
  await nav(s, '员工服务')
  await expect(button(s, '业务记录')).toBeVisible()
  const r = pending(s, '测试复核工序')
  await expect(r).toHaveCount(1)
  await r.first().click()
  await expect(modal(s)).toContainText('修改报工总数')
  await click(modal(s), '修改并重提')
  await fits(s)
  await submit(s, '重新提交')
  await expect(r).toHaveCount(0)
})
test('W05 新发放资产应在员工待办中可确认，确认后转入业务记录', async (t) => {
  const { login, post } = await setup(t)
  const assetNo = 'R5-MOBILE-2'
  await post('assets/issue', {
    employeeId: 'e12',
    assetNo,
    title: '五轮手机领用',
    due: day(today, 2),
    location: '设备柜',
    category: '办公设备',
  })
  const s = await login('员工', true)
  await nav(s, '员工服务')
  await expect(button(s, '业务记录')).toBeVisible()
  const r = pending(s, '五轮手机领用')
  await expect(r).toHaveCount(1)
  await r.first().click()
  await expect(modal(s)).toContainText(assetNo)
  await click(modal(s), '确认接收')
  await modal(s).getByRole('checkbox').first().check()
  await fits(s)
  await submit(s, '确认接收')
  await expect(r).toHaveCount(0)
  await click(s, '业务记录')
  await expect(r).toHaveCount(1)
})
test('W06 工资更正表单保持开启时，新核准的计件必须在真正重发之前重新展示给经办人', async (t) => {
  const { a, login, read, base, post } = await setup(t)
  const s = await login('员工', true)
  const m = await login('部门主管')
  const date = prior + '-15'
  const op = await post('piecework/operation', {
    action: 'create',
    project: '测试复核工序',
    process: '后补工序',
    unit: '件',
    price: '3.25',
    effective: date,
    reason: '补充上月工序',
  })
  const work = await asUser(s, base, 'piecework/submit', {
    employeeId: 'e12',
    due: date,
    operationId: op.id,
    rateId: op.rateId,
    quantity: 12,
    rejected: 0,
    reference: 'R5-AFTER-PAY',
    detail: '补报数量',
  })
  const slip = (await read()).payroll.find((x) => x.employeeId === 'e12' && x.month === prior)
  await nav(a, '薪酬管理')
  await a.getByPlaceholder('搜索当前列表').fill('QH0012')
  await click(row(a, prior), '查看')
  await click(modal(a), '更正重发')
  await expect(modal(a)).toContainText('核对参考')
  const amount = String(Number(await field(a, '基本工资').inputValue()) + 200)
  await field(a, '基本工资').fill(amount)
  const reason = '复核有关月度增发项'
  await field(a, '更正原因').fill(reason)
  await asUser(m, base, 'piecework/decide', {
    id: work.id,
    version: work.version,
    action: 'approve',
    comment: '确认后补金额',
  })
  const response = a.waitForResponse((r) => r.url().endsWith('/api/payroll/correct'))
  await click(modal(a), '确认重发')
  assert.equal((await response).status(), 409, '工单核准后仍直接重发未更新参考的工资更正')
  assert.equal((await read('payroll/item?id=' + slip.id)).published.total, slip.total)
  await expect(modal(a)).toContainText(/变化|核对/)
  await expect(modal(a)).toContainText('39.00')
  await expect(field(a, '基本工资')).toHaveValue(amount)
  await expect(field(a, '更正原因')).toHaveValue(reason)
  await fits(a)
  await field(a, '已核实最新依据与更正明细').check()
  await submit(a, '确认重发')
  const updated = await read('payroll/item?id=' + slip.id)
  assert.equal(updated.published.base, Number(amount))
  assert.equal(updated.published.total, slip.total + 200)
})
test('W07 手机管理员走按日 CSV 补录未曾预排班的离职前工时，确认前明确展示离职补录', async (t) => {
  const { read, post, login } = await setup(t)
  const code = 'QH-PREV-5'
  const date = day(today, -1)
  const { id } = await post('save', {
    key: 'employees',
    row: {
      code,
      name: '测试历史人员',
      department: '生产部',
      position: '设备员',
      salary: 6200,
      hireDate: day(today, -31),
      shiftId: 'day',
    },
  })
  const { employee } = await read('profile?id=' + id)
  await post('save', { key: 'employees', row: { ...employee, status: '离职' } })
  const a = await login('管理员', true)
  await nav(a, '考勤管理')
  await click(a, '导入考勤')
  const csv = '工号,归属日期,上班时间,下班时间,班次\n' + code + ',' + date + ',09:00,18:00,\n'
  await field(a, '选择考勤 CSV').setInputFiles({
    name: 'historic.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(csv),
  })
  await click(modal(a), '预检文件')
  await expect(modal(a)).toContainText('含离职前补录 1 人日')
  await expect(modal(a)).toContainText(code)
  await fits(a)
  await submit(a, '确认导入')
  const entries = (await read()).attendance.filter((r) => r.employeeId === id)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].date, date)
  assert.equal(entries[0].workMinutes, 480)
})
test('W08 紧急停用唯一初审主管后，手机管理员通过审批人核查找到申请并撤销，员工可查看处理结果', async (t) => {
  const { login, base, read, post } = await setup(t)
  const s = await login('员工')
  const { settings } = await read('workspace?page=' + encodeURIComponent('企业设置'))
  await post('settings', {
    ...settings,
    rules: [{ type: '加班', departmentId: '', minimum: 2, route: 'double' }],
  })
  const date = day(today, 64)
  const reason = '停用审批人流程复验'
  const { id } = await asUser(s, base, 'save', {
    key: 'requests',
    row: { type: '加班', employeeId: 'e12', startDate: date, hours: 2, reason },
  })
  await post('disable', { username: 'manager', disabled: true })
  const a = await login('管理员', true)
  await nav(a, '智能助手')
  const agent = '审批人核查'
  await a
    .locator('button.tile')
    .filter({ has: a.getByText(agent, { exact: true }) })
    .click()
  await expect(a.locator('.work h1')).toHaveText(agent)
  await click(row(a, date), '去核实')
  await expect(modal(a)).toContainText(reason)
  await expect(button(modal(a), '通过')).toHaveCount(0)
  await field(a, '撤销申请原因').fill('由原主管停用后改派，先撤销旧单')
  await fits(a)
  await submit(a, '撤销申请')
  await expect(row(a, date)).toHaveCount(0)
  const current = await s.request.get(base + '/api/request?id=' + id)
  assert.equal((await current.json()).request.status, '已撤销')
})
test('W09 按工资导入模板常用列名手填个人社保、个税时，手机工资单应自动选择扣减方向',async t=>{
 const {login}=await setup(t)
 const p=await login('管理员',true)
 await nav(p,'薪酬管理')
 await click(p,'新增工资单')
 await click(modal(p),'＋ 添加项目')
 for(const label of ['个人社保','个税','实扣公积金']){
  await field(p,'项目名称 1').fill(label)
  await field(p,'项目金额 1').fill('100')
  assert.equal(await field(p,'增减方向 1').inputValue(),'minus',label+' 默认成为了增发')
 }
 await fits(p)
})
