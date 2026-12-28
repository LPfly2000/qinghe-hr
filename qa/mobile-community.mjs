// Isolated mobile journey using transient employees, invitations and activity.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from '../tests/fixture.mjs'
import { existsSync, mkdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { chromium, expect } from '@playwright/test'

assert(
  process.env.QH_STAGE === '1' && existsSync('.sandbox/stage/mobile/index.html'),
  '必须使用 QH_STAGE=1 的隔离构建',
)
const axe = process.argv.includes('--axe')
const f = await fixture()
const browser = await chromium.launch({ channel: 'chrome' })
const button = (p, name) => p.getByRole('button', { name, exact: true }).first()
const touch = (p, name) => button(p, name).click()
const shotDir = '.sandbox/mobile-community'
const errors = [],
  writes = []
let checks = 0
mkdirSync(shotDir, { recursive: true })
async function check(p, label) {
  await p.evaluate(() => document.fonts.ready)
  const overflow = await p.evaluate(() =>
    [
      document.documentElement,
      ...document.querySelectorAll(
        '.cm-page,.cm-page article,.cm-card,.cm-questionnaire,.cm-answers,.cm-item',
      ),
    ]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((el) => [el.nodeName, el.className, el.scrollWidth - el.clientWidth]),
  )
  if (overflow.length) errors.push([label, overflow])
  if (process.env.QH_SHOTS) await p.screenshot({ path: shotDir + '/' + label + '.png' })
  if (axe) {
    const problems = await p.evaluate(async () =>
      (
        await window.axe.run(document, {
          runOnly: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice'],
        })
      ).violations.map((v) => [v.id, v.nodes.slice(0, 2).map((n) => [n.target, n.failureSummary])]),
    )
    if (problems.length) errors.push([label, problems])
  }
  checks++
}
async function open(role, width = 390) {
  const p = await browser.newPage({ viewport: { width, height: 814 }, isMobile: true, hasTouch: true })
  p.setDefaultTimeout(5400)
  if (axe)
    await p.addInitScript({ path: process.env.QH_AXE_PATH || resolve('node_modules/axe-core/axe.min.js') })
  p.on('pageerror', (e) => errors.push(['error', e.message]))
  p.on('request', (r) => {
    const path = new URL(r.url()).pathname
    if (
      r.method() === 'POST' &&
      ['/api/service', '/api/surveys/answer', '/api/policies/acknowledge'].includes(path)
    )
      writes.push(path)
    if (r.method() === 'GET' && path === '/api/service') errors.push(['不应请求包含薪资的综合接口'])
  })
  await p.goto(f.root + '/mobile/')
  await touch(p, role)
  await touch(p, '办事')
  return p
}
const list = (p, title) => p.locator('.cm-list-entry').filter({ hasText: title }).first()
const leave = async (p) => {
  await touch(p, '返回')
  await p.locator('.mv-search').waitFor()
}
const toList = async (p) => {
  await touch(p, '返回')
  await p.locator('.cm-tabs').waitFor()
}
async function double(p, name) {
  // Exercise the reentrancy guard before React can fully render the success view.
  await button(p, name).evaluate((b) => {
    b.click()
    b.click()
  })
}
const vote = async (p, key, v) => p.locator('input[name="' + key + '"][value="' + v + '"]').check()
async function enterprise() {
  const company = await fixture(null, { demo: false, password: randomUUID() })
  const p = await browser.newPage({ viewport: { width: 320, height: 694 }, isMobile: true, hasTouch: true })
  p.setDefaultTimeout(6700)
  try {
    const a = await company.login()
    const { id } = await a.save('employees', {
      code: 'M0061',
      name: '陈小林',
      department: '管理部',
      hireDate: company.today,
      position: '协调员',
      salary: 4300,
      shiftId: 'day',
    })
    const payload = { employeeIds: [id], validHours: 24 }
    const { token } = await a('accounts/invitations/preview', payload)
    const {
      invitations: [{ username, activationCode }],
    } = await a('accounts/invitations/issue', { ...payload, token })
    const password = randomUUID()
    let activated = 0,
      logins = 0
    p.on('pageerror', (e) => errors.push(['error', e.message]))
    p.on('request', (r) => {
      if (r.method() !== 'POST') return
      if (r.url().endsWith('/api/activate')) activated++
      if (r.url().endsWith('/api/login')) logins++
    })
    if (axe)
      await p.addInitScript({ path: process.env.QH_AXE_PATH || resolve('node_modules/axe-core/axe.min.js') })
    await p.goto(company.root + '/mobile/')
    await expect(button(p, '登录')).toBeVisible()
    await expect(button(p, '员工')).toHaveCount(0)
    await check(p, '企业登录')
    await touch(p, '激活员工账号')
    await expect(p.getByLabel('账号', { exact: true })).toBeFocused()
    await check(p, '企业邀请')
    await p.getByLabel('账号', { exact: true }).fill(username)
    await p.getByLabel('一次性激活码').fill(activationCode)
    await p.getByLabel('设置密码').fill(password)
    await p.getByLabel('确认密码').fill(randomUUID())
    await touch(p, '激活账号')
    await expect(p.getByLabel('确认密码')).toBeFocused()
    await expect(p.getByRole('alert')).toContainText('不一致')
    assert.equal(activated, 0)
    await p.getByLabel('确认密码').fill(password)
    await touch(p, '激活账号')
    await expect(p.locator('.mv-login-ok')).toContainText('已激活')
    await expect(p.getByLabel('密码', { exact: true })).toHaveValue('')
    await expect(p.getByLabel('密码', { exact: true })).toBeFocused()
    assert.equal(activated, 1)
    assert.equal(logins, 0)
    await p.getByLabel('密码', { exact: true }).fill(randomUUID())
    await touch(p, '登录')
    await expect(p.getByRole('alert')).toBeVisible()
    await expect(p.getByLabel('密码', { exact: true })).toHaveValue('')
    await expect(p.getByLabel('密码', { exact: true })).toBeFocused()
    await p.getByLabel('密码', { exact: true }).fill(password)
    await touch(p, '登录')
    await expect(p.locator('.mv-greeting')).toContainText('陈小林')
    await check(p, '首次打开今日')
    assert.equal(logins, 2)
    // A skip-link must never add a broken navigation entry.
    const before = await p.evaluate(() => history.length)
    await p.locator('.mv-skip').focus()
    await p.keyboard.press('Enter')
    await expect(p.locator('main')).toBeFocused()
    assert.equal(await p.evaluate(() => history.length), before)
    await touch(p, '办事')
    await p.getByLabel('搜索服务').fill('设备')
    await expect(button(p, '登录设备')).toBeVisible()
    await p.getByLabel('搜索服务').fill('改密')
    await expect(button(p, '修改密码')).toBeVisible()
    await p.getByLabel('搜索服务').fill('部门审批')
    await expect(button(p, '待我审批')).toHaveCount(0)
    assert(
      await p.evaluate(
        (secrets) => {
          const saved = JSON.stringify([localStorage, sessionStorage, location.href, history.state])
          return !secrets.some((s) => saved.includes(s))
        },
        [password, activationCode],
      ),
    )
    console.log('通过 · 独立企业、一次性激活、未自动登录、改密和设备检索、跳转焦点与无应用凭据留存')
  } finally {
    await p.close()
    await company.close()
  }
}
try {
  await enterprise()
  const { db, today } = f
  const { a, s } = await f.roles()
  for (let i = 13; i <= 15; i++)
    db.run(
      "INSERT INTO accounts(username,employeeId,role,hash) SELECT ?,?,'staff',hash FROM accounts WHERE username='staff'",
      'mobile' + i,
      'e' + i,
    )
  const scope = (await a('surveys/options')).groups.find((g) => g.id === 'd2')
  const survey = (
    await a('surveys/publish', {
      title: '协作与排班体验调查',
      items: ['workload', 'handoff', 'safety'],
      unit: 'd2',
      threshold: 5,
      deadline: today,
      token: scope.token,
    })
  ).id
  const doc = await a('policies/draft', {
    title: '员工交接与物品归还安排',
    effectiveOn: today,
    summary: '核对班组之间的交接安排',
    category: '日常协作',
    audience: 'company',
    content:
      '适用于所有同事。\n' +
      '每次交接前请核对库存与使用记录。\n经办双方确认数量，留存移交清单。\n\n'.repeat(12) +
      '如有疑问，请向人事咨询。',
  })
  await a('policies/publish', { ...doc, confirmed: true })
  const p = await open('员工', 360)
  await touch(p, '制度签阅')
  await list(p, '员工交接').waitFor()
  await check(p, '制度列表')
  await touch(p, '待签阅')
  await p.getByLabel('搜索制度').fill('交接与物品')
  await expect(p.locator('.cm-list-entry')).toHaveCount(1)
  await list(p, '员工交接').click()
  await p.locator('.cm-policy-text').waitFor()
  await expect(button(p, '确认签阅')).toBeDisabled()
  await touch(p, '大字阅读')
  await touch(p, '查找正文')
  await p.getByLabel('查找正文关键词').fill('库存')
  await expect(p.locator('.cm-policy-text mark')).toHaveCount(12)
  await touch(p, '下一处')
  await expect(p.locator('.cm-find')).toContainText('2/12')
  await check(p, '大字阅读与查找')
  await p.locator('.cm-consent input').check()
  await check(p, '确认阅读')
  await double(p, '确认签阅')
  await expect(p.locator('.cm-success')).toContainText('确认阅读')
  assert.ok((await s('policies/detail?id=' + doc.id)).item.acknowledgedAt)
  assert.equal(writes.filter((path) => path === '/api/policies/acknowledge').length, 1)
  await toList(p)
  await expect(p.locator('.cm-list-entry')).toHaveCount(0)
  await touch(p, '全部')
  await expect(list(p, '员工交接')).toContainText('已签阅')
  await leave(p)
  console.log('通过 · 制度本人可见、目录与全文搜索、签阅二次核对、避免重复回执')
  await touch(p, '员工调研')
  await list(p, '协作与排班').click()
  await p.locator('.cm-privacy').waitFor()
  await check(p, '调研问卷')
  await expect(button(p, '提交调研')).toBeDisabled()
  await vote(p, 'workload', 4)
  const cancel = p.waitForEvent('dialog').then((d) => d.dismiss())
  await touch(p, '返回')
  await cancel
  await expect(p.locator('input[name=workload][value="4"]')).toBeChecked()
  await vote(p, 'handoff', 0)
  await vote(p, 'safety', 3)
  await p.setViewportSize({ width: 320, height: 698 })
  await check(p, '调研手机最窄')
  await double(p, '提交调研')
  await expect(p.locator('.cm-success')).toContainText('已提交')
  await expect(p.locator('input[type=radio]')).toHaveCount(0)
  assert.equal(writes.filter((path) => path === '/api/surveys/answer').length, 1)
  assert.equal((await s('surveys/detail?id=' + survey)).answered, true)
  await check(p, '调研收悉')
  await toList(p)
  await expect(list(p, '协作与排班')).toContainText('已提交')
  await leave(p)
  console.log('通过 · 调研邀请、单题不便回答、离开保护、完成状态和不展示个人选项')
  await touch(p, '人事服务')
  await expect(button(p, '新建工单')).toBeEnabled()
  await check(p, '我的工单')
  await touch(p, '新建工单')
  await p.getByLabel('服务类别').selectOption('在职证明')
  const request = '请提供用于核对的在职证明样稿，使用模拟资料。'
  await p.getByLabel('问题描述').fill(request)
  await check(p, '工单填写')
  await double(p, '提交工单')
  await expect(p.locator('.cm-summary')).toHaveText(request)
  const row = (await s('service/inbox?kind=request&search=在职证明')).rows[0]
  let current = await a('service/item?id=' + row.id)
  await a('service', {
    action: 'draft',
    id: current.id,
    version: current.version,
    message: '请核对样稿。',
    preview: current.preview,
  })
  await p.getByLabel('补充说明').fill('请注明用途。')
  await touch(p, '提交补充')
  await expect(p.locator('.cm-error')).toContainText('已变化')
  await expect(button(p, '提交补充')).toBeDisabled()
  await touch(p, '核对状态')
  await p.locator('.cm-preview summary').click()
  await expect(p.locator('.cm-preview')).toContainText('未经签章')
  await expect(p.getByLabel('补充说明')).toHaveValue('请注明用途。')
  await check(p, '历史答复与样稿')
  // A dropped read must preserve the draft for this account but block a stale write.
  await p.route('**/api/service/item**', (r) => r.abort('failed'), { times: 1 })
  await touch(p, '刷新')
  await expect(p.locator('.cm-item .cm-error')).toBeVisible()
  await expect(p.getByLabel('补充说明')).toHaveValue('请注明用途。')
  await expect(button(p, '提交补充')).toBeDisabled()
  await check(p, '读取失败时保留草稿')
  await touch(p, '重新加载')
  await expect(button(p, '提交补充')).toBeEnabled()
  await double(p, '提交补充')
  await expect(p.locator('.cm-history')).toContainText('请注明用途。')
  // The server accepted this write, but the connection broke before the client saw it.
  const note = '已补充，请核对用途。'
  await p.getByLabel('补充说明').fill(note)
  await p.route(
    '**/api/service',
    async (r) => {
      await r.fetch()
      await r.abort('failed')
    },
    { times: 1 },
  )
  await double(p, '提交补充')
  await expect(button(p, '核对状态')).toBeVisible()
  await expect(button(p, '提交补充')).toBeDisabled()
  await expect(p.getByLabel('补充说明')).toHaveValue(note)
  await check(p, '核实补充结果')
  await touch(p, '核对状态')
  await expect(p.locator('.cm-history')).toContainText(note)
  await expect(p.getByLabel('补充说明')).toHaveValue('')
  await expect(button(p, '提交补充')).toBeDisabled()
  await touch(p, '关闭工单')
  await check(p, '关闭确认')
  await touch(p, '继续办理')
  await touch(p, '关闭工单')
  await double(p, '确认关闭')
  await expect(p.locator('.cm-success')).toContainText('已关闭')
  const item = await s('service/item?id=' + row.id)
  assert.equal(item.status, '已关闭')
  assert.equal(item.events.filter((e) => e.action === '补充工单说明').length, 2)
  assert.equal(item.events.filter((e) => e.message === note).length, 1)
  assert.equal(writes.filter((path) => path === '/api/service').length, 5)
  await check(p, '关闭历史')
  await toList(p)
  await expect(list(p, '在职证明')).toContainText('已关闭')
  const state = await p.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage, location.href, history.state]),
  )
  assert(!state.includes(request))
  await p.close()
  console.log('通过 · 工单本人提交、跨端答复、样稿、版本冲突保留输入、断网核实补充结果与关闭')
  const admin = await open('管理员', 390)
  await touch(admin, '员工调研')
  await expect(list(admin, '协作与排班')).toHaveCount(0)
  await expect(admin.locator('.cm-waiting')).toContainText('暂未收到')
  await leave(admin)
  await touch(admin, '人事服务')
  await expect(button(admin, '新建工单')).toBeDisabled()
  await expect(admin.locator('.cm-note')).toContainText('需要其他')
  await expect(list(admin, '在职证明')).toHaveCount(0)
  await check(admin, '管理员本人范围')
  await admin.close()
  console.log('通过 · 管理员只看本人的邀请和工单，不允许自己受理')
  console.log('界面核验', checks, axe ? '含 axe-core' : '')
  assert.deepEqual(errors, [])
} catch (e) {
  const pages = browser.contexts().flatMap((c) => c.pages())
  for (const p of pages) {
    console.error((await p.locator('body').innerText()).slice(-530))
    await p.screenshot({ path: shotDir + '/失败.png' })
  }
  console.error(JSON.stringify(errors).slice(0, 1600))
  throw e
} finally {
  await browser.close()
  await f.close()
}
