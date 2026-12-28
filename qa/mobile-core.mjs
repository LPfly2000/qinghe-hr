// QH_STAGE=1 npm run build && QH_STAGE=1 node qa/mobile-core.mjs --axe
// No shared company, browser profile, test endpoint, external server or time-dependent seed.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import { chromium, expect } from '@playwright/test'
import { fixture } from '../tests/fixture.mjs'
import { day } from '../server/db.js'

assert(process.env.QH_STAGE === '1' && existsSync('.sandbox/stage/mobile/index.html'), '请使用隔离构建')
const axe = process.argv.includes('--axe'),
  shots = process.env.QH_SHOTS === '1'
const directory = '.sandbox/mobile-core'
if (shots) mkdirSync(directory, { recursive: true })
const password = randomUUID()
const f = await fixture(null, { demo: false, password })
const { db, today } = f
const date = (days) => day(today, days)
const url = f.root + '/mobile/'
const errors = [],
  requests = []
let checked = 0,
  browser
const button = (p, name) => p.getByRole('button', { name, exact: true }).first()
const tap = (p, name) => button(p, name).click()
const field = (p, name) => p.getByLabel(name, { exact: true })
const card = (p, text) => p.locator('.md-record').filter({ hasText: text }).first()
const status = (p, name) => expect(p.locator('.md-card .md-tag').first()).toHaveText(name)
const heading = (p, text) => expect(p.locator('.mv-header h1')).toContainText(text)
async function check(p, label) {
  await p.evaluate(() => document.fonts.ready)
  const overflow = await p.evaluate(() =>
    Array.from(
      document.querySelectorAll(
        'html,.md-stack,.md-label,.md-card,.md-facts,.md-summary,.md-note,.md-clock-grid,.md-filters,.md-profile,.qda-log,.qda-task-body,.qda-form',
      ),
    )
      .filter((n) => n.clientWidth && n.scrollWidth - n.clientWidth > 2)
      .map((n) => [n.className || n.nodeName, n.scrollWidth - n.clientWidth]),
  )
  if (overflow.length) errors.push([label, '横向溢出', overflow])
  if (shots) await p.screenshot({ path: directory + '/' + label + '.png' })
  if (axe) {
    const violations = await p.evaluate(async () => {
      const r = await window.axe.run(document, {
        runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'],
      })
      return r.violations.map((v) => [
        v.id,
        v.nodes.slice(0, 3).map((n) => [n.target, n.failureSummary?.slice(0, 140)]),
      ])
    })
    if (violations.length) errors.push([label, violations])
  }
  checked++
}
async function open(username, width = 320, secret = password) {
  const p = await browser.newPage({
    viewport: { width, height: width === 320 ? 568 : 844 },
    hasTouch: true,
    isMobile: true,
    serviceWorkers: 'block',
  })
  p.setDefaultTimeout(7500)
  p.on('pageerror', (e) => errors.push(['浏览器', e.message]))
  p.on('request', (r) => {
    if (r.method() === 'POST' && r.url().endsWith('/api/mobile/action')) {
      const { action, key } = r.postDataJSON()
      requests.push({ username, action, key })
    }
  })
  p.on('response', (r) => {
    if (r.status() >= 500) errors.push([r.status(), new URL(r.url()).pathname])
  })
  if (axe) await p.addInitScript({ path: process.env.QH_AXE_PATH || 'node_modules/axe-core/axe.min.js' })
  await p.goto(url)
  await expect(button(p, '登录')).toBeVisible()
  await expect(button(p, '管理员')).toHaveCount(0)
  await field(p, '账号').fill(username)
  await field(p, '密码').fill(secret)
  await tap(p, '登录')
  await p.locator('.mv-greeting').waitFor()
  return p
}
async function consent(p, name, accept, expected) {
  const reply = p.waitForEvent('dialog').then(async (d) => {
    const text = d.message()
    await (accept ? d.accept() : d.dismiss())
    if (expected) assert.match(text, expected)
  })
  await tap(p, name)
  await reply
}
async function rapid(p, name) {
  await expect(button(p, name)).toBeEnabled()
  await button(p, name).evaluate((b) => {
    b.click()
    b.click()
  })
}
async function home(p) {
  await p.goto(url)
  await p.locator('.mv-greeting').waitFor()
}
async function loseResponse(p, action) {
  await p.route(
    '**/api/mobile/action',
    async (r) => {
      const result = await r.fetch()
      if (result.status() !== 200 || r.request().postDataJSON().action !== action)
        errors.push(['预期写入', action, result.status()])
      await r.abort('failed')
    },
    { times: 1 },
  )
}
async function verifyRetry(p, action, label, inChat = false) {
  const retry = button(p, '核对并重试原操作')
  await expect(retry).toBeEnabled()
  const message = p.locator('.md-note[role="alert"]').filter({ has: retry })
  await expect(message).toBeFocused()
  await expect(retry).toBeInViewport()
  const first = requests.at(-1)
  assert.equal(first.action, action)
  await p.context().setOffline(true)
  if (inChat) await expect(message).toContainText('连接中断')
  else await expect(p.locator('.mv-banner')).toContainText('连接已断开')
  await expect(retry).toBeDisabled()
  await check(p, label + '断网')
  await p.context().setOffline(false)
  if (!inChat) await p.evaluate(() => document.querySelector('.mv-banner button')?.click())
  await expect(retry).toBeEnabled({ timeout: 6500 })
  await check(p, label + '重连')
  await rapid(p, '核对并重试原操作')
  await expect(retry).toHaveCount(0)
  assert.equal(requests.filter((x) => x.key === first.key).length, 2, '只允许同一回执编号重试一次')
  assert.equal(db.one('SELECT COUNT(*) AS n FROM mobile_receipts WHERE receiptKey=?', first.key).n, 1)
}
async function verifyFocus(scope, title, inChat = false) {
  const h = scope.getByRole('heading', { name: title, exact: true })
  await expect(h).toBeFocused()
  const visible = await h.evaluate((n, inAssistant) => {
    const rect = n.getBoundingClientRect(),
      panel = n.closest('.qda-panel [role="region"]')
    const top = (inAssistant ? panel : document.querySelector('.mv-header')).getBoundingClientRect()
    return (
      rect.top >= (inAssistant ? top.top : top.bottom) - 1 &&
      rect.bottom <= innerHeight &&
      (inAssistant ? panel.scrollTop : scrollY) < 1
    )
  }, inChat)
  assert(visible, '核对标题应在当前视口顶部可见')
}
async function add(a, username, role, name) {
  const { id } = await a.save('employees', {
    code: username,
    name,
    department: '管理部',
    position: '业务协调员',
    hireDate: date(-120),
    salary: 4600,
    shiftId: 'day',
  })
  await a('account', { employeeId: id, username, password, role })
  return id
}

try {
  browser = await chromium.launch({ channel: 'chrome' })
  const a = await f.login()
  const id = await add(a, 'mobile01', 'staff', '陆海宁')
  const lead = await add(a, 'mobile02', 'manager', '叶小满')
  const other = await f.login('mobile01')
  const grant = { employeeIds: [id], title: '年假', amount: 3, due: date(150), detail: '当年个人额度' }
  const { token } = await a('leave/preview', grant)
  await a('leave/grant', { ...grant, token })
  await a.save('attendance', {
    employeeId: id,
    date: date(-1),
    shiftId: 'day',
    inTime: '09:13',
    outTime: '17:22',
  })
  await a.save('attendance', { employeeId: id, date: date(2), shiftId: 'day', status: '休息' })
  const p = await open('mobile01')
  const attendance = () => db.one('SELECT * FROM attendance WHERE employeeId=? AND date=?', id, today)
  assert.equal(attendance(), undefined)
  await expect(p.locator('.mv-greeting')).toContainText('陆海宁')
  await expect(p.locator('.mv-punch')).toContainText('默认班次')
  await check(p, '01员工首页')
  await tap(p, '上班打卡')
  await heading(p, '上下班打卡')
  await expect(button(p, '确认上班打卡')).toBeEnabled()
  assert.equal(attendance(), undefined)
  await check(p, '02上班确认')
  await loseResponse(p, 'punch')
  await rapid(p, '确认上班打卡')
  await verifyRetry(p, 'punch', '03上班')
  await expect(p.locator('.md-done')).toContainText('上班打卡成功')
  assert.match(attendance().inTime, /^\d{2}:\d{2}$/)
  await expect(p.locator('.md-result-time')).toContainText(attendance().inTime)
  await expect(p.getByRole('heading', { name: '上班打卡成功' })).toBeFocused()
  await check(p, '04上班结果')
  await tap(p, '查看考勤记录')
  await expect(p.locator('.md-focus')).toContainText(attendance().inTime)
  await tap(p, '返回')
  await tap(p, '下班打卡')
  await rapid(p, '确认下班打卡')
  await expect(p.locator('.md-done')).toContainText('下班打卡成功')
  const current = attendance()
  assert.match(current.outTime, /^\d{2}:\d{2}$/)
  assert.equal(
    db.one(
      "SELECT COUNT(*) n FROM attendance_history WHERE action IN ('上班打卡','下班打卡') AND employeeId=?",
      id,
    ).n,
    2,
  )
  await tap(p, '查看考勤记录')
  await expect(p.locator('.md-focus')).toContainText(current.outTime)
  await check(p, '05考勤明细')
  await field(p, '月份').fill(date(-1).slice(0, 7))
  await tap(p, '只看异常')
  const prior = p.locator('.md-shift').filter({ hasText: '09:13' }).filter({ hasText: '17:22' }).first()
  await expect(prior).toContainText('迟到 13 分钟')
  await expect(prior).toContainText('早退 38 分钟')
  await check(p, '06异常记录')
  await tap(p, '全部记录')
  await tap(p, '上个月')
  await expect(field(p, '月份')).toHaveValue(day(date(-1).slice(0, 7) + '-01', -1).slice(0, 7))
  await expect(p.locator('.md-empty')).toBeVisible()
  await check(p, '07空考勤')
  await tap(p, '返回')
  await tap(p, '我的排班')
  await expect(p.locator('.md-shift')).toHaveCount(7)
  await expect(p.locator('.md-shift').nth(2)).toContainText('休息')
  await expect(button(p.locator('.md-shift').first(), '申请请假')).toHaveCount(0)
  await expect(button(p.locator('.md-shift').nth(2), '申请请假')).toHaveCount(0)
  await check(p, '08未来七天')
  await tap(p, '月度排班')
  await expect(p.locator('.md-shift').first()).toBeVisible()
  await check(p, '09月度排班')
  await tap(p, '返回')
  console.log('通过 · 首次登录、上下班、单次回执、离线重连、考勤明细、跨月、班表')
  // Rest-day exclusion, half-day preview, a dropped response, and withdrawal.
  const balance = async () => (await other('mobile/home')).balances[0]
  await tap(p, '我的')
  await tap(p, '假期余额')
  await expect(p.locator('main')).toContainText('年假 · 3 天')
  await check(p, '10余额')
  await tap(p, '使用此额度')
  await expect(p.getByRole('combobox', { name: '请假类型' })).toHaveValue(/^id:/)
  const reason = '家庭安排调整，已交接当天业务。'
  await field(p, '开始日期').fill(date(1))
  await field(p, '结束日期').fill(date(3))
  await field(p, '申请事由').fill(reason)
  await expect(p.locator('.md-note')).toContainText('已排除 1 个排休日')
  await expect(p.locator('.md-note')).toContainText('2 天')
  await check(p, '11休息日扣除')
  await tap(p, '前半班')
  await expect(field(p, '结束日期')).toHaveCount(0)
  await expect(p.locator('.md-note')).toContainText('0.5 天')
  await check(p, '12半班')
  await tap(p, '核对申请')
  await verifyFocus(p, '确认请假申请')
  await expect(p.locator('.md-facts')).toContainText('前半班')
  await expect(p.locator('.md-facts')).toContainText('0.5 天')
  assert.equal((await balance()).pending, 0)
  await tap(p, '返回修改')
  await expect(field(p, '申请事由')).toHaveValue(reason)
  await expect(p.getByRole('form', { name: '填写请假申请' })).toBeFocused()
  // Another operator changes the roster while the approval screen is open.
  await field(p, '开始日期').fill(date(6))
  await tap(p, '核对申请')
  await verifyFocus(p, '确认请假申请')
  await a.save('attendance', { employeeId: id, date: date(6), shiftId: 'day', status: '休息' })
  await expect(p.getByRole('alert')).toContainText('重新核对', { timeout: 9000 })
  await expect(button(p, '确认提交')).toBeDisabled()
  await check(p, '12b排班变更')
  await tap(p, '返回修改')
  await expect(field(p, '申请事由')).toHaveValue(reason)
  await field(p, '开始日期').fill(date(4))
  await tap(p, '核对申请')
  await verifyFocus(p, '确认请假申请')
  await expect(p.locator('.md-facts').getByText(date(4), { exact: true })).toHaveCount(2)
  await check(p, '13确认申请')
  await loseResponse(p, 'submit')
  await rapid(p, '确认提交')
  await verifyRetry(p, 'submit', '14请假')
  await heading(p, '申请详情')
  await status(p, '待审批')
  const ticket = db.one('SELECT * FROM requests WHERE reason=?', reason)
  assert.equal(db.one('SELECT COUNT(*) n FROM requests WHERE reason=?', reason).n, 1)
  assert.equal((await balance()).pending, 0.5)
  await expect(p.getByRole('status')).toContainText('已核对原申请')
  await check(p, '15待批详情')
  await field(p, '撤回说明').fill('请假日期需要重新安排')
  await tap(p, '撤回申请')
  await expect(button(p, '确认撤回')).toBeVisible()
  await expect(p.getByRole('region', { name: '确认撤回' })).toBeFocused()
  assert.equal(db.byId('requests', ticket.id).status, '待审批')
  await check(p, '16核对撤回')
  await tap(p, '取消')
  await expect(field(p, '撤回说明')).toHaveValue('请假日期需要重新安排')
  await tap(p, '撤回申请')
  await rapid(p, '确认撤回')
  await status(p, '已撤回')
  assert.equal((await balance()).available, 3)
  assert.equal((await other.details(ticket.id)).events.length, 2)
  await check(p, '17撤回后')
  await home(p)
  await tap(p, '进度')
  await field(p, '审批状态').selectOption('已撤回')
  await field(p, '申请类型').selectOption('补卡')
  await expect(p.locator('.md-empty')).toContainText('没有符合筛选条件')
  await check(p, '18进度空筛选')
  await field(p, '申请类型').selectOption('请假')
  await expect(card(p, date(4))).toContainText('已撤回')
  await check(p, '19进度组合筛选')
  await card(p, date(4)).click()
  await status(p, '已撤回')
  await tap(p, '返回')
  await expect(field(p, '审批状态')).toHaveValue('已撤回')
  await expect(field(p, '申请类型')).toHaveValue('请假')
  await tap(p, '清除筛选')
  await expect(field(p, '审批状态')).toHaveValue('')
  await expect(field(p, '申请类型')).toHaveValue('')
  console.log('通过 · 额度、排休、半班、核对返回、重连不重复、撤回释放、筛选与返回')
  // The assistant reuses the very same form inside a separate scroller.
  await tap(p, '今日')
  await p.locator('.qda-mini').click()
  const panel = p.locator('main.qda-panel')
  await expect(panel).toHaveAccessibleName('问青禾 · 办事助手')
  const ask = async (q) => {
    await field(panel, '输入办事需求').fill(q)
    await field(panel, '输入办事需求').press('Enter')
  }
  await ask('明天请一天事假')
  await tap(panel, '打开请假表单')
  await expect(field(panel, '开始日期')).toHaveValue(date(1))
  const family = '工作已交接，需协助家人办理手续。'.repeat(9)
  await field(panel, '申请事由').fill(family)
  await tap(panel, '核对申请')
  await verifyFocus(panel, '确认请假申请', true)
  await check(p, '20助手核对')
  await p.setViewportSize({ width: 568, height: 320 })
  await verifyFocus(panel, '确认请假申请', true)
  await check(p, '20b横屏核对')
  await tap(panel, '返回修改')
  await p.setViewportSize({ width: 320, height: 568 })
  await expect(field(panel, '申请事由')).toHaveValue(family)
  await expect(panel.getByRole('form', { name: '填写请假申请' })).toBeFocused()
  assert.equal(await panel.getByRole('region', { name: '核对办理信息' }).evaluate((n) => n.scrollTop), 0)
  await consent(p, '返回对话', false, /未提交/)
  await expect(field(panel, '申请事由')).toHaveValue(family)
  await check(p, '21助手返回')
  await tap(panel, '核对申请')
  await verifyFocus(panel, '确认请假申请', true)
  await loseResponse(p, 'submit')
  await rapid(panel, '确认提交')
  await verifyRetry(p, 'submit', '21b助手', true)
  assert.equal(db.one('SELECT COUNT(*) AS n FROM requests WHERE reason=?', family).n, 1)
  await expect(panel.locator('.md-facts')).toContainText(family)
  await expect(panel.locator('.md-tag')).toContainText('待审批')
  await check(p, '22助手详情')
  await tap(panel, '返回对话')
  await expect(field(panel, '输入办事需求')).toBeVisible()
  await expect(panel.locator('.qda-log')).not.toContainText('工作已交接')
  await check(p, '22b助手对话')
  await tap(panel, '返回工作台')
  const approved = db.one('SELECT * FROM requests WHERE reason=?', family)
  console.log('通过 · 助手横竖屏核对、返回修改与放弃提示、断网回执核对和正文隐私')
  // Manager reviews from another phone. An empty rejection cannot be submitted.
  await tap(p, '进度')
  await field(p, '审批状态').selectOption('待审批')
  await expect(card(p, date(1))).toContainText('待审批')
  const m = await open('mobile02', 390)
  await tap(m, '办事')
  await tap(m, '待我审批')
  await heading(m, '待我审批')
  await expect(card(m, date(1))).toContainText('陆海宁')
  await check(m, '23主管队列')
  await tap(m, '补卡')
  await expect(m.locator('.md-empty')).toBeVisible()
  await tap(m, '请假')
  await expect(card(m, date(1))).toHaveCount(1)
  await card(m, date(1)).click()
  await status(m, '待审批')
  await expect(button(m, '驳回')).toBeDisabled()
  await field(m, '审批意见').fill('已确认交接，可以休假。')
  await tap(m, '通过')
  await expect(button(m, '确认通过')).toBeVisible()
  await expect(m.getByRole('region', { name: '确认通过' })).toBeFocused()
  assert.equal(db.byId('requests', approved.id).status, '待审批')
  await check(m, '24主管通过核对')
  await rapid(m, '确认通过')
  await status(m, '已通过')
  assert.equal(db.byId('requests', approved.id).status, '已通过')
  assert.equal(
    db.one('SELECT status FROM attendance WHERE date=? AND employeeId=?', date(1), id).status,
    '请假',
  )
  await expect(p.locator('.md-empty')).toContainText('没有符合筛选条件', { timeout: 9000 })
  await field(p, '审批状态').selectOption('已通过')
  await card(p, date(1)).click()
  await status(p, '已通过')
  await expect(p.locator('.md-timeline')).toContainText('已确认交接，可以休假。')
  await tap(p, '查看当日考勤')
  await expect(p.locator('.md-focus')).toContainText('请假')
  await check(p, '25批准同步')
  await tap(m, '返回')
  await expect(button(m, '请假')).toHaveAttribute('aria-pressed', 'true')
  await tap(m, '全部')
  await home(p)
  await tap(p, '加班申请')
  await field(p, '加班日期').fill(date(5))
  await field(p, '加班时长（小时）').fill('2.5')
  const reasonOT = '设备交接和复核'
  await field(p, '申请事由').fill(reasonOT)
  await tap(p, '核对申请')
  await verifyFocus(p, '确认加班申请')
  await rapid(p, '确认提交')
  await status(p, '待审批')
  await expect(card(m, date(5))).toContainText('加班', { timeout: 9000 })
  await card(m, date(5)).click()
  await expect(button(m, '驳回')).toBeDisabled()
  await field(m, '审批意见').fill('   ')
  await expect(button(m, '驳回')).toBeDisabled()
  const comment = '请先确认交接窗口，再重新提交。'
  await field(m, '审批意见').fill(comment)
  await tap(m, '驳回')
  await expect(button(m, '确认驳回')).toBeVisible()
  await check(m, '26主管驳回核对')
  await loseResponse(m, 'decide')
  await rapid(m, '确认驳回')
  await verifyRetry(m, 'decide', '27驳回')
  await status(m, '已驳回')
  await expect(p.locator('.md-card .md-tag').first()).toHaveText('已驳回', { timeout: 9000 })
  await expect(p.locator('.md-facts')).toContainText(comment)
  const rejected = db.one('SELECT id FROM requests WHERE reason=?', reasonOT)
  assert.equal((await other.details(rejected.id)).events.length, 2)
  await check(p, '28驳回同步')
  // A correction approved against a stale attendance row must not overwrite a newer punch.
  await home(p)
  await tap(p, '补卡申请')
  await field(p, '补卡日期').fill(date(-2))
  await field(p, '补下班卡').fill('18:04')
  await field(p, '申请事由').fill('门禁记录核对后补卡')
  await tap(p, '核对申请')
  await verifyFocus(p, '确认补卡申请')
  await tap(p, '确认提交')
  await status(p, '待审批')
  await tap(m, '返回')
  await tap(m, '补卡')
  await card(m, date(-2)).click()
  await tap(m, '通过')
  await expect(button(m, '确认通过')).toBeEnabled()
  await a.save('attendance', { employeeId: id, date: date(-2), shiftId: 'day', inTime: '09:07' })
  await expect(m.getByRole('alert')).toContainText('考勤已变化', { timeout: 9000 })
  await expect(button(m, '确认通过')).toBeDisabled()
  await check(m, '28b补卡冲突')
  await tap(m, '取消')
  await expect(button(m, '通过')).toBeDisabled()
  await field(m, '审批意见').fill('考勤已调整，请核对最新打卡后再提。')
  await tap(m, '驳回')
  await tap(m, '确认驳回')
  await status(m, '已驳回')
  const corrected = db.one(
    'SELECT inTime,outTime FROM attendance WHERE employeeId=? AND date=?',
    id,
    date(-2),
  )
  assert.equal(corrected.inTime, '09:07')
  assert(!corrected.outTime)
  console.log('通过 · 主管按类型筛选、明确确认通过、驳回必填、重连不重审、两台手机联动')
  // A real department transfer revokes the former manager's access, even to old notices.
  const delivered = db.all(
    "SELECT id FROM notices WHERE employeeId=? AND kind='requests' AND seenAt IS NULL",
    lead,
  )
  assert(delivered.length >= 2)
  await a.save('departments', { name: '二组', head: '新主管' })
  await a.save('employees', { ...(await a('profile?id=' + id)).employee, department: '二组' })
  await home(m)
  let attempted = 0
  m.on('request', (r) => {
    if (/\/api\/(mobile\/request\?|dispatch\/item\?)/.test(r.url())) attempted++
  })
  await tap(m, '消息中心')
  await tap(m, '未读消息')
  const stubs = m.locator('.md-transferred')
  await expect(stubs).toHaveCount(delivered.length)
  await expect(m.locator('main')).not.toContainText('陆海宁')
  await expect(stubs.first()).toContainText('已移交')
  await expect(stubs.first().getByRole('button')).toHaveCount(1)
  await check(m, '29移交通知')
  await tap(stubs.first(), '标为已读')
  await expect(stubs).toHaveCount(delivered.length - 1)
  await tap(m, '全部消息')
  await expect(stubs.getByText('已读', { exact: true })).toHaveCount(1)
  await expect(stubs.getByRole('button')).toHaveCount(delivered.length - 1)
  await expect(m.locator('body')).not.toContainText('电脑工作台查看')
  assert.equal(attempted, 0)
  assert.equal(delivered.filter(({ id }) => db.byId('notices', id)?.seenAt).length, 1)
  await m.close()
  await home(p)
  await tap(p, '消息中心')
  await tap(p, '全部已读')
  await expect(p.locator('.md-section h2')).toContainText('0 条未读')
  await tap(p, '返回')
  await tap(p, '我的')
  await check(p, '30个人中心')
  await tap(p, '个人档案')
  await expect(p.locator('main')).toContainText('陆海宁')
  const phone = field(p, '申请更正手机号')
  await phone.fill('1234')
  await expect(button(p, '提交更正')).toBeDisabled()
  await phone.fill('13800000000')
  await consent(p, '返回', false, /未提交/)
  await expect(phone).toHaveValue('13800000000')
  await check(p, '31核对手机')
  await consent(p, '提交更正', false, /更正为/)
  assert.equal(db.one('SELECT COUNT(*) n FROM phone_changes').n, 0)
  await consent(p, '提交更正', true, /人事复核/)
  await expect(p.locator('main')).toContainText('等待人事核对')
  const change = db.one('SELECT id,version FROM phone_changes WHERE employeeId=?', id)
  assert.notEqual(db.byId('employees', id).phone, '13800000000')
  await a('service', { action: 'approve', ...change, message: '本人确认无误' })
  await expect(p.locator('.md-facts')).toContainText('13800000000', { timeout: 9000 })
  await expect(p.locator('main')).toContainText('已通过')
  await check(p, '32更正完成')
  await tap(p, '返回')
  await tap(p, '登录设备')
  await expect(p.locator('.md-tag')).toHaveText('当前设备')
  await expect(button(p, '退出此设备')).toBeVisible()
  await check(p, '33登录设备')
  await consent(p, '退出此设备', false, /登录退出/)
  assert.equal((await other('sessions')).rows.length, 2)
  await consent(p, '退出此设备', true, /登录退出/)
  await expect(button(p, '退出此设备')).toHaveCount(0)
  await other('mobile/home', undefined, 401)
  const desktop1 = await f.login('mobile01'),
    desktop2 = await f.login('mobile01')
  await tap(p, '刷新设备列表')
  await expect(p.getByRole('button', { name: '退出此设备' })).toHaveCount(2)
  await consent(p, '退出其他所有设备', true, /所有设备/)
  await expect(button(p, '退出其他所有设备')).toHaveCount(0)
  for (const session of [desktop1, desktop2]) await session('mobile/home', undefined, 401)
  await check(p, '34只留本机')
  await tap(p, '返回')
  const old = await f.login('mobile01')
  await tap(p, '修改密码')
  await expect(p.locator('main')).toContainText('保留本次登录')
  await expect(p.locator('main')).not.toContainText('待激活邀请')
  const next = randomUUID()
  await field(p, '原密码').fill(password)
  await field(p, '新密码').fill(next)
  await field(p, '确认新密码').fill(randomUUID())
  await tap(p, '保存新密码')
  await expect(p.getByRole('alert')).toContainText('两次新密码不一致')
  await check(p, '35密码校验')
  await field(p, '确认新密码').fill(next)
  await consent(p, '保存新密码', false, /其他设备/)
  assert.equal((await old('sessions')).rows.length, 2)
  await consent(p, '保存新密码', true, /其他设备/)
  await expect(button(p, '退出登录')).toBeVisible()
  await old('mobile/home', undefined, 401)
  await tap(p, '登录设备')
  await expect(button(p, '退出此设备')).toHaveCount(0)
  await expect(p.locator('.md-tag')).toHaveText('当前设备')
  await tap(p, '返回')
  assert(
    await p.evaluate(
      (secrets) => {
        const stored = JSON.stringify([sessionStorage, localStorage, history.state, location.href])
        return !secrets.some((x) => stored.includes(x))
      },
      [reason, family, password, next, '13800000000', comment],
    ),
  )
  await consent(p, '退出登录', true, /此设备/)
  await expect(button(p, '登录')).toBeVisible()
  await expect(field(p, '密码')).toHaveValue('')
  await expect(p.locator('.mv-tabs')).toHaveCount(0)
  await p.close()
  const recent = await open('mobile01', 390, next)
  const replacement = randomUUID()
  await tap(recent, '我的')
  await tap(recent, '修改密码')
  await field(recent, '原密码').fill(next)
  await field(recent, '新密码').fill(replacement)
  await field(recent, '确认新密码').fill(replacement)
  await recent.route(
    '**/api/password',
    async (route) => {
      await route.fetch()
      await route.abort('failed')
    },
    { times: 1 },
  )
  await consent(recent, '保存新密码', true, /其他设备/)
  await expect(recent.getByRole('alert')).toContainText('改密结果尚未确认')
  for (const name of ['原密码', '新密码', '确认新密码']) await expect(field(recent, name)).toHaveValue('')
  await check(recent, '35b改密回包中断')
  await f.login('mobile01', replacement)
  await recent.close()
  const candidate = await a.save('employees', {
    code: 'mobnew03',
    name: '向晓',
    department: '管理部',
    position: '执行专员',
    hireDate: today,
    salary: 3800,
    shiftId: 'day',
  })
  const batch = { employeeIds: [candidate.id], validHours: 24 }
  const plan = await a('accounts/invitations/preview', batch)
  const invite = (await a('accounts/invitations/issue', { ...batch, token: plan.token })).invitations[0]
  assert.ok(db.byId('account_invites', invite.id).digest)
  const admin = await open('admin', 390)
  await tap(admin, '我的')
  await tap(admin, '修改密码')
  await expect(admin.locator('.md-note')).toContainText('签发的待激活邀请')
  await check(admin, '36管理员改密提醒')
  const adminPassword = randomUUID()
  await field(admin, '原密码').fill(password)
  await field(admin, '新密码').fill(adminPassword)
  await field(admin, '确认新密码').fill(adminPassword)
  await consent(admin, '保存新密码', true, /待激活邀请/)
  await expect(button(admin, '退出登录')).toBeVisible()
  assert.equal(db.byId('account_invites', invite.id).digest, null)
  await admin.close()
  console.log('通过 · 已移交通知脱敏占位、资料更正、跨设备退出、密码提醒与修改、退出后无凭据留存')
  assert.deepEqual(errors, [])
  console.log('通过 · 手机核心', checked, '个界面状态，320 / 390 像素及横屏' + (axe ? '，含 axe-core' : ''))
} catch (e) {
  console.error('异常', JSON.stringify(errors).slice(0, 2200))
  if (shots)
    for (const [i, c] of (browser?.contexts() || []).entries())
      for (const p of c.pages())
        await p.screenshot({ path: directory + '/失败' + i + '.png' }).catch(() => {})
  throw e
} finally {
  await browser?.close()
  await f.close()
}
