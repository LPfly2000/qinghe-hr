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
import { randomUUID } from 'node:crypto'
const create = (post, code = 'QA7400') =>
  post('save', {
    key: 'employees',
    row: {
      name: '模拟开通员工',
      code,
      position: '检验员',
      hireDate: today,
      department: '生产部',
      salary: 5600,
    },
  })
test('V01 桌面管理员邀请新员工，员工手机激活后可登录本人的工作台', async (t) => {
  const { a, login, post, base } = await setup(t)
  const { id } = await create(post)
  await nav(a, '账号管理')
  await click(a, '邀请员工')
  await field(a, '搜索邀请名单').fill('QA7400')
  await modal(a).locator('.enroll-person input').check()
  await click(a, '核对名单（1）')
  // 邀请只在内存中传递。敏感页面失败时只报告所在步骤，避免输出 DOM 和一次性凭证。
  let step = '签发'
  try {
    await click(a, '确认生成')
    const codes = modal(a).locator('.enroll-result code')
    const username = await codes.first().innerText(),
      code = await codes.nth(1).innerText()
    await click(modal(a), '关闭')
    step = '激活'
    const password = randomUUID() + 'Aa2!'
    const s = await login('', true)
    await click(s, '激活员工账号')
    await s.getByLabel('账号', { exact: true }).fill(username)
    await s.getByLabel('一次性激活码').fill(code)
    await s.getByLabel('设置密码').fill(password)
    await s.getByLabel('确认密码').fill(password)
    await fits(s)
    await click(s, '激活账号')
    await s.locator('.qh-enrolled').waitFor()
    step = '激活后登录'
    await s.getByLabel('密码', { exact: true }).fill(password)
    await click(s, '登录')
    await s.locator('nav').waitFor({ state: 'attached' })
    const d = await (await s.request.get(base + '/api/state')).json()
    assert.equal(d.user.employeeId, id)
    assert.equal(d.user.role, 'staff')
  } catch {
    throw Error('邀请流程失败位置 ' + step)
  }
})
test('V02 手机退出其他登录设备后原桌面会话失效，当前设备保持可用', async (t) => {
  const { login, base } = await setup(t)
  const desktop = await login('员工'),
    phone = await login('员工', true)
  await click(phone, '个人菜单')
  await click(phone, '登录设备')
  await expect(modal(phone).locator('.enroll-rows>div')).toHaveCount(2)
  await fits(phone)
  await click(modal(phone), '退出其他设备')
  await expect(modal(phone).locator('.enroll-rows>div')).toHaveCount(1)
  assert.equal((await desktop.request.get(base + '/api/state')).status(), 401)
  assert.equal((await phone.request.get(base + '/api/state')).status(), 200)
  await desktop.reload()
  await expect(button(desktop, '登录')).toBeVisible()
})
const app = async (p, name) => {
  await nav(p, '业务应用')
  await p.locator('.tile-title').filter({ hasText: name }).first().click()
  await expect(p.locator('.work h1')).toHaveText(name)
}
test('V03 手机员工填写管理员由模板创建的工装申请，单选尺寸和件数准确保存', async (t) => {
  const { a, login } = await setup(t)
  await nav(a, '业务应用')
  await click(a, '创建应用')
  await field(a, '选择起始模板').selectOption({ label: '工装申领' })
  await submit(a)
  const s = await login('员工', true)
  await app(s, '工装申领')
  await click(s, '新增记录')
  await field(s, '品类').fill('车间秋季工作服')
  await field(s, '尺寸').selectOption('L')
  await field(s, '件数').fill('2')
  await fits(s)
  await submit(s)
  await click(row(s, '车间秋季工作服'), '查看')
  await expect(field(s, '尺寸')).toHaveValue('L')
  await expect(field(s, '件数')).toHaveValue('2')
  await expect(field(s, '尺寸')).toBeDisabled()
})
test('V04 双窗口发布新版自建配置，不得以旧表单静默覆盖原字段', async (t) => {
  const { a, login, post, read } = await setup(t)
  const name = '护具领用'
  const spec = { name, access: 'service', title: '护具类型', stages: '已提交/已发放', extra: [] }
  const { id, version } = await post('designer', spec)
  const s = await login('员工', true)
  await app(s, name)
  await click(s, '新增记录')
  await field(s, '护具类型').fill('照明头盔')
  await post('designer', {
    ...spec,
    id,
    version,
    mode: 'configure',
    extra: [{ type: 'count', label: '数量' }],
  })
  await click(modal(s), '保存')
  await expect(modal(s)).toContainText('应用配置已变化')
  await expect(field(s, '护具类型')).toHaveValue('照明头盔')
  assert.equal((await read('list/apps?app=' + id)).total, 0)
})
const payMonth = day(today, 64).slice(0, 7)
const importPreview = async (p) => {
  await nav(p, '薪酬管理')
  await click(p, '导入变量')
  await p.getByLabel('工资月份', { exact: true }).fill(payMonth)
  await p.getByLabel('工资变量文件').setInputFiles({
    name: '临时核算.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from('工号,月份,奖金\r\nQH0012,' + payMonth + ',815.27\r\nQH0013,' + payMonth + ',17.92'),
  })
  await click(p, '开始预检')
  await p.getByLabel('核对说明').fill('两人奖金均已确认')
  await p.getByLabel('已核对全部').check()
}
test('V05 手机确认工资导入前另一个窗口改变档案，整批不得写入', async (t) => {
  const { login, post, read } = await setup(t)
  const p = await login('管理员', true)
  await importPreview(p)
  await fits(p)
  const e = (await read('profile?id=e13')).employee
  await post('save', { key: 'employees', row: { ...e, position: '新调配技术员' } })
  await click(p, '提交 2 份草稿')
  await expect(p.locator('.work')).toContainText('未写入任何草稿')
  assert.ok(!(await read()).payroll.some((x) => x.month === payMonth))
})
test('V06 员工手机重提被驳回的夜班后半班申请，不丢失开班日和时段', async (t) => {
  const { login, post, read } = await setup(t)
  const date = day(today, 73),
    reason = '夜班调休交接核对'
  await post('save', { key: 'attendance', row: { employeeId: 'e12', date, shiftId: 'night' } })
  const s = await login('员工', true)
  await nav(s, '审批中心')
  await click(s, '发起申请')
  await field(s, '开始日期').fill(date)
  await field(s, '请假时段').selectOption('last')
  await field(s, '申请事由').fill(reason)
  await fits(s)
  await submit(s, '提交申请')
  const request = (await read()).requests.find((x) => x.reason === reason)
  assert.equal(request.leavePart, 'last')
  await post('decide', { id: request.id, approve: false, comment: '请补充' })
  await s.reload()
  await nav(s, '审批中心')
  await s.getByPlaceholder('搜索当前列表').fill(reason)
  await click(row(s, reason), '查看')
  await click(modal(s), '重新申请')
  await expect(field(s, '开始日期')).toHaveValue(date)
  await expect(field(s, '请假时段')).toHaveValue('last')
  await field(s, '申请事由').fill(reason + '已补充')
  await submit(s, '提交申请')
  const again = (await read()).requests.find((x) => x.reason === reason + '已补充')
  assert.equal(again.leavePart, 'last')
  assert.equal(again.startDate, date)
  assert.equal(again.endDate, date)
})
async function openPolicy(t) {
  const { login, post, read } = await setup(t)
  const title = '临时签收验收'
  const draft = await post('policies/draft', {
    title,
    category: '日常协作',
    summary: '交接核对',
    content: '交接时请核对领用清单及当班移交记录。',
    audience: 'company',
    effectiveOn: today,
  })
  const release = await post('policies/publish', { ...draft, confirmed: true })
  const s = await login('员工', true)
  await nav(s, '制度中心')
  await s.locator('.policy-row-body').filter({ hasText: title }).first().click()
  await modal(s).getByLabel('我已阅读第 1 版全文').check()
  await fits(s)
  const withdraw = () => post('policies/withdraw', { ...release, reason: '修订中' })
  return {s,read,release,withdraw}
}
test('V07 员工签收途中管理员撤回，服务端拒绝过期签收', async (t) => {
  const {s,read,release,withdraw}=await openPolicy(t)
  // Hold the old submission until withdrawal commits. Otherwise the live feed
  // can remove the button first, so the stale request never reaches the server.
  await s.route('**/api/policies/acknowledge',async route=>{
    await withdraw()
    await route.continue()
  },{times:1})
  const result = s.waitForResponse((r) => r.url().includes('/api/policies/acknowledge'))
  await click(modal(s), '确认已读')
  assert.ok([409, 404].includes((await result).status()))
  assert.equal((await read('policies/readers?id=' + release.id)).confirmed, 0)
})
test('V07b 员工停留在已打开的制度上，撤回后原文和签收按钮自动失效',async t=>{
  const {s,read,release,withdraw}=await openPolicy(t)
  await withdraw()
  await expect(modal(s)).toContainText('当前不可查阅',{timeout:7000})
  await expect(button(modal(s),'确认已读')).toHaveCount(0)
  await expect(modal(s)).not.toContainText('交接时请核对领用清单')
  assert.equal((await read('policies/readers?id=' + release.id)).confirmed, 0)
})
test('V08 手机报销，桌面待支付单被撤销复核，旧窗口不能继续付款', async (t) => {
  const { a, login, post, read } = await setup(t)
  const s = await login('员工', true),
    reason = '四轮报销核对'
  await app(s, '费用报销')
  await click(s, '申请报销')
  await field(s, '费用事由').fill(reason)
  await field(s, '第 1 项金额').fill('54.30')
  await field(s, '第 1 项凭证号').fill('QHV8-1234')
  await fits(s)
  await submit(s, '提交报销')
  await app(a, '费用报销')
  await click(row(a, reason), '复核报销')
  await modal(a).getByRole('checkbox').check()
  await submit(a, '确认通过')
  await click(row(a, reason), '登记支付')
  await field(a, '实付金额').fill('54.30')
  await field(a, '支付流水号').fill('QA-V08-PAY-CHECK')
  await modal(a).getByRole('checkbox').check()
  const { id, version } = (await read('list/expenses?q=' + encodeURIComponent(reason))).items[0]
  await post('expenses/reopen', { id, version, note: '补验凭证' })
  const result = a.waitForResponse((r) => r.url().includes('/api/expenses/pay'))
  await click(modal(a), '确认登记')
  assert.equal((await result).status(), 409)
  assert.equal((await read('expenses/detail?id=' + id)).payments.length, 0)
})
import { readFileSync } from 'node:fs'
import Papa from 'papaparse'
const reportCsv = async (p) => {
  const event = p.waitForEvent('download')
  await click(p, '导出报表')
  const file = await event
  const csv = Papa.parse(readFileSync(await file.path(), 'utf8').replace(/^\ufeff/, ''), {
    header: true,
    skipEmptyLines: true,
  })
  await file.delete()
  assert.equal(csv.errors.length, 0)
  return csv.data
}
test('V09 主管手机导出月报前新增员工，须重核后才能导出且只有本部门无薪资', async (t) => {
  const { login, post, read } = await setup(t)
  const m = await login('部门主管', true)
  await nav(m, '人力报表')
  await expect(button(m, '导出报表')).toBeEnabled()
  await fits(m)
  let count = 0
  m.on('download', () => count++)
  await create(post)
  await click(m, '导出报表')
  await expect(m.getByText('月报或查看范围已更新，请核对后重新导出').first()).toBeVisible()
  assert.equal(count, 0)
  const data = await reportCsv(m)
  assert.equal(data.length, 1)
  assert.equal(data[0].部门, '生产部')
  assert.ok(!Object.keys(data[0]).some((k) => /工资|金额|薪资/.test(k)))
  const current = (await read('workforce/month?month=' + month)).rows.find((x) => x.name === '生产部')
  assert.equal(Number(data[0].期内在职), current.head)
})
test('V10 管理员月度 CSV 与上月核算各部门已发布工资逐分相符', async (t) => {
  const { a, read } = await setup(t)
  await nav(a, '人力报表')
  await a.getByLabel('报表月份').fill(prior)
  await expect(button(a, '导出报表')).toBeEnabled()
  const rows = await reportCsv(a)
  const ledger = (await read('closing?month=' + prior)).people
  const total = ledger.reduce((n, r) => n + r.netFen, 0)
  assert.ok(total > 0)
  for (const r of rows) {
    const expected = ledger.filter((x) => x.department === r.部门).reduce((n, x) => n + x.netFen, 0)
    assert.equal(Math.round(Number(r.已发布金额.replace(/[￥¥,]/g, '')) * 100), expected)
  }
  assert.equal(
    rows.reduce((n, x) => n + Math.round(Number(x.已发布金额.replace(/[￥¥,]/g, '')) * 100), 0),
    total,
  )
})
test('V11 管理员导入，独立复核人手机发布两份工资单，收件人仅能核对并签收本人一份', async (t) => {
  const { a, login, post, read } = await setup(t)
  await post('manageAccount', { username: 'manager', role: 'admin' })
  await setDual(a, true)
  await importPreview(a)
  await click(a, '提交 2 份草稿')
  await expect(button(a, '查看本月草稿')).toBeVisible()
  const b = await login('部门主管', true)
  await nav(b, '薪酬管理')
  await click(b, '导入变量')
  await b.getByLabel('工资月份', { exact: true }).fill(payMonth)
  const head = b.locator('.pi-history').first()
  await head.locator('> summary').click()
  await click(b, '查看批次并复核')
  await expect(head.locator('.pi-detail')).toHaveCount(2)
  await fits(b)
  await click(b, '核对发布 2 份')
  await field(b, '核对说明').fill('逐笔确认核算明细')
  await submit(b, '确认发布')
  const s = await login('员工', true)
  await nav(s, '薪酬管理')
  await s.getByLabel('分类筛选').selectOption(payMonth)
  await expect(row(s, payMonth)).toHaveCount(1)
  await expect(row(s, payMonth)).toContainText('815.27')
  await click(row(s, payMonth), '查看')
  await fits(s)
  await submit(s, '确认收悉')
  const slips = (await read()).payroll.filter((x) => x.month === payMonth)
  assert.equal(slips.length, 2)
  const receipt = async (id) =>
    (await read('payroll/item?id=' + slips.find((x) => x.employeeId === id).id)).receipt
  assert.equal(await receipt('e12'), '已确认')
  assert.equal(await receipt('e13'), '待确认')
})
test('V12 手机端已隐藏金额时，从列表点查看不能直接显示工资明文', async (t) => {
  const { login } = await setup(t)
  const s = await login('员工', true)
  await nav(s, '薪酬管理')
  const target = row(s, prior)
  await expect(target).toHaveCount(1)
  await click(s, '隐藏金额')
  await expect(target).toContainText('••••••')
  const detail = button(target, '查看')
  await expect(detail).toBeDisabled()
  await expect(button(s, '导出')).toBeDisabled()
  await click(s, '显示金额')
  await expect(detail).toBeEnabled()
  await detail.click()
  await expect(modal(s)).toContainText('基本工资')
  assert.ok(/[¥￥]\s*[0-9]/.test(await modal(s).innerText()))
})
test('V13 手机切换申请类型后再改早开班日，半班假只读结束日应同步更新', async (t) => {
  const { login } = await setup(t)
  const s = await login('员工', true),
    date = day(today, 66)
  await nav(s, '审批中心')
  await click(s, '发起申请')
  await field(s, '开始日期').fill(day(date, 2))
  await field(s, '请假时段').selectOption('first')
  await field(s, '申请类型').selectOption('加班')
  await field(s, '申请事项日期').fill(date)
  await field(s, '申请类型').selectOption('请假')
  if ((await field(s, '请假时段').inputValue()) === 'full') await field(s, '请假时段').selectOption('first')
  await expect(field(s, '开始日期')).toHaveValue(date)
  assert.equal(
    await field(s, '结束日期').inputValue(),
    date,
    '半班假结束日仍是切换前的更晚日期，同时为只读，无法提交',
  )
  await field(s, '申请事由').fill('核对同日请假')
  await submit(s, '提交申请')
})
test('V14 填表时企业改为双签，员工收到冲突后可保留事由重新试算并提交', async (t) => {
  const { login, read, post } = await setup(t)
  const s = await login('员工', true),
    date = day(today, 70),
    reason = '变更前准备的交班事由'
  await nav(s, '审批中心')
  await click(s, '发起申请')
  await field(s, '开始日期').fill(date)
  await field(s, '请假时段').selectOption('first')
  await field(s, '申请事由').fill(reason)
  await expect(modal(s).locator('.fl-route')).toContainText('默认路径')
  const { settings } = await read('workspace?page=' + encodeURIComponent('企业设置'))
  await post('settings', {
    ...settings,
    rules: [{ type: '请假', minimum: 0.5, departmentId: '', route: 'double' }],
  })
  const status = s.waitForResponse((r) => r.url().endsWith('/api/save'))
  await click(modal(s), '提交申请')
  assert.equal((await status).status(), 409)
  await expect(field(s, '申请事由')).toHaveValue(reason)
  await expect(modal(s)).toContainText('审批条件或部门已变动')
  const retry = modal(s)
    .getByRole('button', { name: /重试|更新|刷新|重算|重新核对|重新试算/ })
    .first()
  if (await retry.count()) await retry.click()
  await expect(modal(s).locator('.fl-route')).toContainText('条件 1')
  await expect(field(s, '申请事由')).toHaveValue(reason)
  await submit(s, '提交申请')
  const request = (await read()).requests.find((x) => x.reason === reason)
  assert.equal((await read('request?id=' + request.id)).request.route, 'double')
})
