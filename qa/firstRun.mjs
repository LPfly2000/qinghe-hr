// Isolated first-day journey. Each server is loopback-only, with a new in-memory SQLite database.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, expect } from '@playwright/test'
import Papa from 'papaparse'
import { PDFDocument } from 'pdf-lib'

const root = resolve(import.meta.dirname, '..')
const stage = join(root, '.sandbox/stage/index.html')
assert(process.env.QH_STAGE === '1' && existsSync(stage), '请先运行 QH_STAGE=1 npm run build')
const temp = mkdtempSync(join(root, '.sandbox/first-day-'))
process.on('exit', () => rmSync(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 90 }))
for (const folder of ['server', 'shared', '.sandbox/stage']) {
  cpSync(join(root, folder), join(temp, folder), { recursive: true })
}
const load = (path) => import(pathToFileURL(join(temp, path)).href)
const { createApp } = await load('server/index.js')
const { connect, now, day } = await load('server/db.js')
const today = now().slice(0, 10)
const mock = 'FirstRun-Test-2026!'
const screen = process.argv.includes('--capture') || process.argv.includes('--preview')
const withAxe = process.argv.includes('--axe')
const out = join(root, '.sandbox/design/first-day')
if (screen) mkdirSync(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome' })
const servers = [],
  errors = []
let scans = 0,
  layouts = 0
async function start(demo = false) {
  const db = connect(':memory:', demo, demo ? undefined : mock)
  const server = createApp(db).listen(0, '127.0.0.1')
  servers.push({ db, server })
  await once(server, 'listening')
  return { db, url: 'http://127.0.0.1:' + server.address().port }
}
const button = (root, name) => root.getByRole('button', { name, exact: true })
const click = (root, name) => button(root, name).click()
const dialog = (p) => p.locator('dialog:visible')
const heading = (p) => p.locator('main h1').first()
const guide = (p) => p.locator('.qh-startup')
const next = (p) => p.locator('.qh-startup-next button')
const ready = (p) => p.locator('.loading-line').waitFor({ state: 'detached' })
async function settle(p) {
  await p.evaluate(async () => {
    await document.fonts.ready
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })
}
async function snapshot(p, name, fullPage = false) {
  if (!screen) return
  await p.locator('.notice').waitFor({ state: 'detached' })
  await ready(p)
  await settle(p)
  await p.screenshot({ path: join(out, name + '.png'), fullPage, animations: 'disabled', caret: 'hide' })
}
async function inspect(p, name) {
  await settle(p)
  const traps = await p.evaluate(() => {
    const wrong = []
    const list =
      'html, .qh-startup, .qh-startup .qh-heading, .qh-startup-links button, .qh-startup-next, .qh-setup-guide, .qh-setup-guide .fields, .qh-setup-guide li, .qh-intro, .qh-intro > div, .qh-top, .qh-foot, .qh-nav, .qh-destination, .qh-pop, .qh-account-scope, .qh-account-editor, .qh-account-editor .fields, .qh-account-editor footer'
    for (const el of document.querySelectorAll(list)) {
      if (!el.clientWidth || el.getBoundingClientRect().right < 0) continue
      if (el.scrollWidth > el.clientWidth + 2)
        wrong.push([el.className || el.tagName, el.scrollWidth, el.clientWidth])
    }
    for (const el of document.querySelectorAll(
      '.qh-startup button,.qh-setup-guide button,.qh-destination button,.qh-query-person button',
    )) {
      if (el.clientWidth && (el.offsetWidth < 24 || el.offsetHeight < 24))
        wrong.push(['点击区域过小', el.textContent])
    }
    return wrong
  })
  assert.deepEqual(traps, [], name + ' · ' + JSON.stringify(traps))
  layouts++
  if (!withAxe) return
  const alerts = await p.evaluate(async () => {
    const result = await window.axe.run({
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'],
      },
    })
    return result.violations.map((v) => [v.id, v.nodes.map((n) => [n.target.join(','), n.failureSummary])])
  })
  if (alerts.length) errors.push([name, alerts])
  scans++
}
async function newPage(url, phone = false) {
  const p = await browser.newPage({
    viewport: phone ? { width: 360, height: 800 } : { width: 1440, height: 960 },
    hasTouch: phone,
    isMobile: phone,
  })
  p.setDefaultTimeout(5300)
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('response', (r) => {
    if (r.status() >= 500) errors.push([r.status(), new URL(r.url()).pathname])
  })
  if (withAxe)
    await p.addInitScript({ path: process.env.QH_AXE_PATH || join(root, 'node_modules/axe-core/axe.min.js') })
  await p.goto(url)
  await p.locator('.qh-sign-note').waitFor()
  return p
}
async function adminLogin(p) {
  await p.getByLabel('账号', { exact: true }).fill('admin')
  await p.getByLabel('密码', { exact: true }).fill(mock)
  await click(p, '登录')
  await guide(p).waitFor()
}
async function backHome(p) {
  await click(p, '青禾人事工作台')
  await expect(p.locator('.qh-home')).toBeVisible()
  await ready(p)
}
async function menuGuide(p) {
  await click(p, '个人菜单')
  await click(p.locator('.qh-pop'), '企业开通清单')
  await expect(guide(p)).toBeVisible()
  await expect(guide(p).locator('h2')).toBeFocused()
}
async function jump(p, query) {
  await p.keyboard.press('Control+k')
  const input = p.getByLabel('搜索内容')
  await input.fill(query)
  await input.press('Enter')
  await expect(input).toHaveCount(0)
}
async function closeDialog(p) {
  await p.keyboard.press('Escape')
  await expect(dialog(p)).toHaveCount(0)
}

async function enterprise() {
  const { db, url } = await start()
  const p = await newPage(url)
  const m = await newPage(url, true)
  await snapshot(m, '手机企业登录', true)
  await click(m, '登录帮助')
  await expect(dialog(m)).toContainText('忘记账号或密码')
  await inspect(m, '手机登录帮助')
  await click(dialog(m), '前往激活')
  await expect(m.getByLabel('账号', { exact: true })).toBeFocused()
  await m.getByLabel('账号', { exact: true }).fill('first-time')
  await m.getByLabel('一次性激活码').fill('example-code')
  await m.getByLabel('设置密码', { exact: true }).fill('sample-passphrase')
  const confirm = m.getByLabel('确认密码', { exact: true })
  await confirm.fill('not-matching')
  await click(m, '激活账号')
  await expect(m.getByRole('alert')).toHaveText('两次输入的密码不一致')
  await expect(confirm).toBeFocused()
  await click(m, '返回登录')
  await expect(m.getByLabel('密码', { exact: true })).toHaveValue('')
  await expect(m.getByLabel('密码', { exact: true })).toBeFocused()
  await adminLogin(m)
  await snapshot(m, '手机企业开通', true)
  await inspect(m, '空白企业 · 手机')
  await click(m, '启用指南')
  await snapshot(m, '手机启用指南')
  await inspect(m, '启用指南 · 手机')
  await closeDialog(m)
  await expect(button(m, '启用指南')).toBeFocused()
  await click(m, '收起清单')
  await expect(guide(m)).toHaveCount(0)
  await expect(m.locator('.qh-stat').first()).toBeFocused()
  await menuGuide(m)
  await jump(m, '账号管理')
  await expect(heading(m)).toHaveText('账号管理')
  await click(m, '新增账号')
  await expect(dialog(m)).toContainText('当前没有可新增账号的员工')
  await expect(dialog(m).getByLabel('权限角色')).toHaveCount(0)
  await expect(button(dialog(m), '保存')).toHaveCount(0)
  await inspect(m, '仅管理员时无建档对象')
  await snapshot(m, '手机新增账号前建档')
  await click(dialog(m), '添加同事')
  await expect(dialog(m)).toHaveAccessibleName('新增员工')
  await closeDialog(m)
  await expect(button(m, '新增账号')).toBeFocused()
  await click(m, '邀请员工')
  await expect(dialog(m)).toContainText('暂时没有可邀请的员工')
  await inspect(m, '首次开通邀请名单为空')
  await snapshot(m, '手机空白邀请')
  const searchInvite = dialog(m).getByLabel('搜索邀请名单')
  await searchInvite.fill('未建档')
  await click(dialog(m), '清除邀请筛选')
  await expect(searchInvite).toHaveValue('')
  await expect(searchInvite).toBeFocused()
  await click(dialog(m), '导入花名册')
  await expect(dialog(m).locator('h2').first()).toHaveText('批量导入员工')
  await closeDialog(m)
  await expect(button(m, '邀请员工')).toBeFocused()
  await m.close()

  await snapshot(p, '企业登录')
  await click(p, '登录帮助')
  await inspect(p, '企业登录帮助')
  await snapshot(p, '登录帮助')
  await closeDialog(p)
  await expect(button(p, '登录帮助')).toBeFocused()
  await adminLogin(p)
  await expect(next(p)).toHaveText('核对设置')
  await expect(guide(p)).toContainText('1 / 1 人已启用')
  await expect(guide(p)).toContainText('0 / 1 人有排班记录')
  await expect(button(p, '发起申请')).toHaveCount(0)
  await expect(guide(p).locator('button')).toHaveCount(8)
  await click(p, '启用指南')
  await expect(dialog(p).locator('li')).toHaveCount(5)
  await snapshot(p, '企业启用指南')
  await inspect(p, '启用指南 · 桌面')
  const sizes = [
    [320, 660],
    [360, 780],
    [390, 844],
    [568, 320],
    [730, 580],
    [731, 640],
    [900, 740],
    [901, 690],
    [1024, 730],
    [1151, 765],
    [1280, 800],
    [1440, 960],
  ]
  for (const [width, height] of sizes) {
    await p.setViewportSize({ width, height })
    await inspect(p, '开通指南与工作台 · ' + width + '×' + height)
  }
  await closeDialog(p)
  await expect(button(p, '启用指南')).toBeFocused()
  await click(p, '添加同事')
  await expect(dialog(p).locator('h2').first()).toContainText('新增员工')
  await closeDialog(p)
  await expect(button(p, '添加同事')).toBeFocused()
  await click(p, '收起清单')
  await jump(p, '首次使用')
  await expect(guide(p).locator('h2')).toBeFocused()
  await click(p, '核对设置')
  await expect(heading(p)).toHaveText('企业设置')
  const company = '禾川数据科技与人力资源服务有限公司华东业务管理分公司'
  await p.getByLabel('企业名称', { exact: true }).fill(company)
  await click(p, '保存设置')
  await expect(p.locator('.notice')).toContainText('已保存设置')
  await click(p, '个人菜单')
  await expect(p.locator('.qh-identity-company')).toHaveText(company)
  await inspect(p, '长企业名称 · 个人菜单')
  await p.keyboard.press('Escape')
  await backHome(p)
  await expect(guide(p)).toContainText('第 1 版')
  await expect(next(p)).toHaveText('维护部门')
  console.log('通过 · 空白企业两端登录、首步设置、移动指南、12 档尺寸、隐藏和重开焦点')

  const modal = dialog(p)
  await click(p, '导入花名册')
  await expect(modal.locator('h2').first()).toHaveText('批量导入员工')
  await modal.locator('input[type=file]').setInputFiles({
    name: '首批员工.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      [
        '工号,姓名,部门,岗位,入职日期',
        'A101,楚云舒,运营部,运营专员,' + today,
        'A102,吕文达,运营部,客户经理,' + day(today, 3),
      ].join('\r\n'),
    ),
  })
  await modal.getByLabel('允许按文件').check()
  await click(modal, '开始预检')
  await expect(modal).toContainText('将新建 1 个部门')
  await expect(button(modal, '确认导入')).toBeDisabled()
  assert.equal(db.one('SELECT COUNT(*) n FROM employees').n, 1)
  await modal.getByLabel('已核对').check()
  await click(modal, '确认导入')
  await expect(modal).toHaveCount(0)
  await expect(guide(p)).toContainText('2 个部门')
  await expect(guide(p)).toContainText('在职 2 人 · 待入职 1')
  await expect(guide(p)).toContainText('1 / 2 人已启用')
  await expect(button(p, '发起申请')).toBeVisible()
  await expect(next(p)).toHaveText('安排班次')
  await inspect(p, '首次导入后')
  await snapshot(p, '员工建档后')
  await click(p, '安排班次')
  await expect(modal.locator('h2').first()).toHaveText('批量排班')
  await modal.getByLabel('跳过周末').uncheck()
  await click(modal, '选中筛选结果')
  await click(modal, '预检排班')
  await expect(modal.locator('.at-preview')).toContainText('新增 2 · 覆盖 0 · 跳过 1 人次')
  p.once('dialog', (d) => d.accept())
  await click(modal, '保存')
  await expect(modal).toHaveCount(0)
  await expect(guide(p)).toContainText('2 / 2 人有排班记录')
  await expect(guide(p)).toContainText('1 名在职员工未启用账号')
  console.log('通过 · 真实导入与缺失部门预检、待入职排除、排班预检发布、下一步自动更新')

  await expect(next(p)).toHaveText('邀请员工')
  await next(p).click()
  await expect(modal.locator('h2').first()).toHaveText('员工账号邀请')
  await closeDialog(p)
  const search = p.getByLabel('搜索当前列表')
  await search.fill('A101')
  await p.getByLabel('部门筛选').selectOption('运营部')
  await expect(p.locator('.qh-empty-directory')).toContainText('建档后仍需开通登录权限')
  await inspect(p, '建档未开通账号')
  await click(p, '清除筛选')
  await expect(search).toHaveValue('')
  await expect(search).toBeFocused()
  await expect(p.getByLabel('部门筛选')).toHaveValue('')
  await search.fill('A101')
  await p.getByLabel('部门筛选').selectOption('运营部')
  await click(p, '核对邀请名单')
  await expect(modal.getByLabel('搜索邀请名单')).toHaveValue('A101')
  await expect(modal.getByLabel('邀请部门')).toHaveValue('运营部')
  const box = modal.locator('.enroll-person input')
  await expect(box).toHaveCount(1)
  await expect(box).not.toBeChecked()
  await snapshot(p, '核对邀请名单')
  await box.check()
  await click(modal, '核对名单（1）')
  p.once('dialog', (d) => d.accept())
  await click(modal, '确认生成')
  await expect(modal.locator('.enroll-result')).toHaveCount(1)
  // Keep the invitation secret transient, never capture this dialog or log its contents.
  const download = p.waitForEvent('download')
  p.once('dialog', (d) => d.accept())
  await click(modal, '下载邀请清单')
  const file = await download
  const [invitation] = Papa.parse(readFileSync(await file.path(), 'utf8'), {
    header: true,
    skipEmptyLines: true,
  }).data
  await file.delete()
  assert.equal(invitation['工号'], 'A101')
  assert.equal(invitation['登录账号'], 'A101')
  assert.ok(/^QH-[a-zA-Z_0-9-]{24}$/.test(invitation['一次性激活码']), '下载清单中激活码的格式不匹配')
  await click(modal, '我已保存')
  await expect(modal).toHaveCount(0)
  await backHome(p)
  await expect(next(p)).toHaveText('核对邀请')
  await expect(guide(p)).toContainText('1 人待激活')
  await next(p).click()
  await expect(button(modal, '管理邀请（1）')).toHaveAttribute('aria-pressed', 'true')
  await click(modal, '新建邀请')
  await click(modal, '查看全部待激活（1）')
  await expect(button(modal, '管理邀请（1）')).toHaveAttribute('aria-pressed', 'true')
  await expect(modal).toContainText('A101')
  await closeDialog(p)
  await backHome(p)

  const s = await newPage(url, true)
  await click(s, '激活员工账号')
  await expect(s.getByLabel('账号', { exact: true })).toBeFocused()
  await snapshot(s, '手机账号激活')
  await s.getByLabel('账号', { exact: true }).fill(invitation['登录账号'])
  await s.getByLabel('一次性激活码').fill(invitation['一次性激活码'])
  const pass = 'First-Employee-2026!'
  await s.getByLabel('设置密码', { exact: true }).fill(pass)
  await s.getByLabel('确认密码', { exact: true }).fill(pass)
  const fieldsValid = await s.locator('.qh-sign form').evaluate((form) => form.checkValidity())
  assert.ok(fieldsValid, '激活表单输入未通过校验')
  const [activation] = await Promise.all([
    s.waitForResponse(
      (r) => new URL(r.url()).pathname === '/api/activate' && r.request().method() === 'POST',
    ),
    click(s, '激活账号'),
  ])
  assert.equal(activation.status(), 200, '激活接口应接受下载清单中的首次申请')
  await expect(s.getByText(/账号已激活/)).toBeVisible()
  await expect(s.getByLabel('密码', { exact: true })).toBeFocused()
  await s.getByLabel('密码', { exact: true }).fill(pass)
  await click(s, '登录')
  await expect(s.locator('.qh-home')).toBeVisible()
  await expect(guide(s)).toHaveCount(0)
  await expect(s.locator('.qh-queue')).toContainText('暂时没有申请记录')
  await inspect(s, '新激活员工工作台')
  await passwordNotice(s, false)
  await click(s, '发起请假')
  await expect(dialog(s).getByLabel('申请类型')).toHaveValue('请假')
  await closeDialog(s)
  await click(s, '个人菜单')
  await expect(button(s, '企业开通清单')).toHaveCount(0)
  await expect(s.locator('.qh-identity-company')).toHaveText(company)
  await inspect(s, '长企业名称 · 手机个人菜单')
  await s.keyboard.press('Escape')
  await s.keyboard.press('Control+k')
  await s.getByLabel('搜索内容').fill('启用指南')
  await expect(s.locator('[role=option]')).toHaveCount(0)
  await s.close()
  await backHome(p)
  await expect(guide(p)).toContainText('2 / 2 人已启用')
  await expect(next(p)).toHaveText('核对审批规则')
  await inspect(p, '正式账号激活后的管理员')
  const returning = await newPage(url)
  await returning.getByLabel('账号', { exact: true }).fill('admin')
  await returning.getByLabel('密码', { exact: true }).fill(mock)
  await click(returning, '登录')
  await returning.locator('.qh-home').waitFor()
  await expect(guide(returning)).toHaveCount(0)
  await menuGuide(returning)
  await expect(next(returning)).toHaveText('核对审批规则')
  await returning.close()
  console.log('通过 · 未邀请、待激活、员工手机激活和自助、审批人提醒、普通员工无开通入口')

  const staff = db.one("SELECT id FROM employees WHERE code='A101'").id
  const later = db.one("SELECT id FROM employees WHERE code='A102'").id
  db.run('UPDATE accounts SET disabled=1 WHERE employeeId=?', staff)
  db.run(
    "INSERT INTO accounts(username, employeeId, role, hash) SELECT 'future', ?, 'manager', hash FROM accounts WHERE username='admin'",
    later,
  )
  db.run('UPDATE attendance SET date=? WHERE employeeId=?', day(today, 8), staff)
  db.put('attendance', {
    id: 'upcoming',
    employeeId: later,
    date: day(today, 5),
    shiftId: 'day',
    inTime: '',
    outTime: '',
    status: '',
  })
  await backHome(p)
  await expect(guide(p)).toContainText('1 / 2 人已启用')
  await expect(guide(p)).toContainText('1 / 2 人有排班记录')
  await expect(next(p)).toHaveText('核对账号')
  await click(guide(p), '启用指南')
  await expect(modal).toContainText('管理员 1 人 · 部门主管 0 人')
  await click(modal, '档案检查')
  await expect(modal.locator('h2').first()).toHaveText('员工档案体检')
  await closeDialog(p)
  await expect(button(p, '启用指南')).toBeFocused()
  db.run("UPDATE accounts SET disabled=0,role='admin' WHERE employeeId=?", staff)
  await backHome(p)
  await expect(next(p)).toHaveText('核对班表')
  db.run('UPDATE attendance SET date=? WHERE employeeId=?', day(today, 7), staff)
  await backHome(p)
  await expect(guide(p)).toContainText('2 / 2 人有排班记录')
  await expect(next(p)).toHaveText('检查档案')
  await click(p.locator('nav'), '员工档案')
  await expect(heading(p)).toHaveText('员工档案')
  await p.getByLabel('状态筛选').selectOption('合同提醒')
  await expect(p.locator('.qh-empty-directory')).toContainText('没有已到期或 30 天内到期的合同')
  await expect(button(p, '核对邀请名单')).toHaveCount(0)
  await click(p, '清除筛选')
  await expect(search).toBeFocused()
  await expect(p.getByLabel('状态筛选')).toHaveValue('')
  await backHome(p)
  await click(p, '收起清单')
  await p.reload()
  await p.locator('.qh-home').waitFor()
  await expect(guide(p)).toHaveCount(0)
  await menuGuide(p)
  await expect(next(p)).toHaveText('检查档案')
  db.transaction(() => {
    db.run('UPDATE employees SET hireDate=? WHERE id=?', today, later)
    for (let i = 4; i <= 500; i++) {
      db.put('employees', {
        id: 'scale' + i,
        code: 'E' + i,
        name: '体验同事' + i,
        department: '运营部',
        position: '客服',
        level: '',
        status: '试用',
        hireDate: today,
        contractEnd: '',
        salary: 0,
        phone: '',
        shiftId: 'day',
      })
    }
  })
  await backHome(p)
  await expect(guide(p)).toContainText('3 / 500 人已启用')
  await expect(guide(p)).toContainText('3 / 500 人有排班记录')
  await expect(guide(p)).toContainText('497 人可邀请')
  await p.setViewportSize({ width: 320, height: 690 })
  await inspect(p, '500 人 · 手机工作台')
  await click(p, '启用指南')
  await expect(modal).toContainText('管理员 2 人 · 部门主管 1 人')
  await inspect(p, '500 人 · 手机启用指南')
  await closeDialog(p)
  await p.setViewportSize({ width: 1260, height: 720 })
  db.run("UPDATE employees SET status='离职' WHERE id=?", later)
  await backHome(p)
  await expect(guide(p)).toContainText('2 / 499 人已启用')
  await expect(guide(p)).toContainText('2 / 499 人有排班记录')
  const preferences = await p.evaluate(() => JSON.stringify(localStorage))
  for (const text of ['A101', 'A102', '楚云舒', '吕文达', company, mock])
    assert(!preferences.includes(text), '偏好中不应留存业务字段')
  await p.close()
  console.log('通过 · 停用、未来成员、今天至第 7 天含端点、第 8 天排除、两位管理员、权限与本地偏好')
}

async function passwordNotice(p, admin) {
  await click(p, '个人菜单')
  await click(p.locator('.qh-pop'), '修改密码')
  const form = dialog(p)
  await expect(form).toHaveAccessibleName('修改密码')
  await expect(form.getByLabel('当前密码')).toHaveAttribute('autocomplete', 'current-password')
  await expect(form.getByLabel('新密码')).toHaveAttribute('autocomplete', 'new-password')
  await expect(form.getByLabel('新密码')).toHaveAccessibleDescription(/其他登录会话将退出.*已有接口密钥/)
  if (admin) await expect(form).toContainText('所有待激活邀请都将失效')
  else await expect(form).not.toContainText('待激活邀请')
  await inspect(p, admin ? '管理员自行改密影响' : '员工自行改密影响')
  if (admin) await snapshot(p, '自行改密提示')
  await closeDialog(p)
}
async function accountRoles() {
  const { url, db } = await start(true)
  const p = await newPage(url)
  await click(p, '管理员')
  await p.locator('.qh-home').waitFor()
  await passwordNotice(p, true)
  await jump(p, '账号管理')
  await expect(heading(p)).toHaveText('账号管理')
  const modal = dialog(p)
  const scope = modal.locator('.qh-account-scope')
  const role = modal.getByLabel('权限角色')
  const roles = {
    admin: ['全员薪资', '全部人事材料', '数据备份', '签发与撤销接口密钥'],
    manager: ['同部门', '不限于直属下属', '无权查看他人薪资和人事材料'],
    staff: ['本人档案', '已发布的工资单', '无权管理其他员工'],
  }
  const row = (login) => p.locator('tbody tr').filter({ hasText: login })
  const confirm = async (name, accepted = false) => {
    let message = ''
    p.once('dialog', async (event) => {
      message = event.message()
      if (accepted) await event.accept()
      else await event.dismiss()
    })
    await click(modal, name)
    await expect.poll(() => message).not.toBe('')
    return message
  }
  const containsRole = (text, name) => {
    for (const token of roles[name]) assert.ok(text.includes(token), name + ' 提示应包含 ' + token)
  }
  async function scopeFor(value) {
    await role.selectOption(value)
    await expect(scope).toBeVisible()
    const id = await scope.getAttribute('id')
    assert.ok(id)
    await expect(role).toHaveAttribute('aria-describedby', id)
    containsRole(await scope.innerText(), value)
  }
  await expect(row('manager')).toContainText('同部门 · 薪资和材料限本人')
  await click(p, '权限说明')
  await expect(scope).toHaveCount(3)
  for (const current of Object.keys(roles)) containsRole(await modal.innerText(), current)
  await inspect(p, '角色权限对照')
  await snapshot(p, '账号权限说明')
  await closeDialog(p)
  await expect(button(p, '权限说明')).toBeFocused()
  await click(row('admin'), '查看')
  await expect(role).toBeDisabled()
  await expect(modal).toContainText('本人账号仅可查看')
  await expect(button(modal, '保存账号变更')).toHaveCount(0)
  await closeDialog(p)

  await click(p, '新增账号')
  await expect(role).toHaveValue('staff')
  containsRole(await scope.innerText(), 'staff')
  await modal.getByPlaceholder('按姓名、工号或部门缩小下方选项').fill('QH0002')
  await modal.locator('select').first().selectOption('e2')
  await modal.getByLabel('登录账号').fill('role-review')
  await scopeFor('manager')
  await inspect(p, '新建同部门主管')
  await scopeFor('admin')
  await inspect(p, '管理员说明与提权')
  await snapshot(p, '新增管理员')
  await modal.getByLabel('初始密码').fill(mock)
  for (const level of ['admin', 'manager']) {
    await scopeFor(level)
    const message = await confirm('保存')
    containsRole(message, level)
    assert.ok(message.includes('role-review') && message.includes('QH0002') && !message.includes(mock))
    await expect(modal).toBeVisible()
    assert.equal(db.one("SELECT count(*) n FROM accounts WHERE employeeId='e2'").n, 0)
  }
  await confirm('保存', true)
  await expect(row('role-review')).toContainText('部门主管')
  await ready(p)
  await click(row('role-review'), '管理')
  await expect(modal).toHaveAccessibleName('管理账号')
  await expect(button(modal, '保存账号变更')).toBeDisabled()
  await scopeFor('admin')
  await expect(scope).toContainText('部门主管 → 管理员')
  await expect(button(modal, '停用账号')).toBeDisabled()
  await p.setViewportSize({ width: 360, height: 800 })
  await inspect(p, '360 像素提权说明')
  await snapshot(p, '手机权限变更')
  await p.setViewportSize({ width: 320, height: 620 })
  await inspect(p, '320 像素提权说明')
  const message = await confirm('保存账号变更')
  containsRole(message, 'admin')
  assert.ok(message.includes('部门主管 → 管理员') && message.includes('登录会话和接口密钥'))
  assert.equal(db.one("SELECT role FROM accounts WHERE username='role-review'").role, 'manager')
  await confirm('保存账号变更', true)
  await expect(row('role-review')).toContainText('管理员')
  await click(row('role-review'), '管理')
  const disabling = await confirm('停用账号', true)
  assert.ok(disabling.includes('永久撤销该账号的所有接口密钥') && disabling.includes('管理员重新签发'))
  await expect(row('role-review')).toContainText('停用')
  await click(row('role-review'), '管理')
  await scopeFor('staff')
  await expect(button(modal, '启用账号')).toBeDisabled()
  await expect(scope).toContainText('保存后仍需另行启用')
  await scopeFor('admin')
  await expect(button(modal, '启用账号')).toBeEnabled()
  const enabling = await confirm('启用账号')
  containsRole(enabling, 'admin')
  assert.ok(enabling.includes('已撤销的接口密钥不会恢复'))
  assert.equal(db.one("SELECT disabled FROM accounts WHERE username='role-review'").disabled, 1)
  await closeDialog(p)
  await p.close()
  console.log('通过 · 三角色权限说明、新建与变更二次确认、取消不落库、重新启用确认和本人只读')
}

async function navigation() {
  const { url, db } = await start(true)
  const p = await newPage(url)
  await click(p, '管理员')
  const nav = p.locator('nav[aria-label="主导航"]')
  const pick = p.getByLabel('定位导航分组')
  await expect(guide(p)).toHaveCount(0)
  await expect(nav.locator('.qh-destination')).toHaveCount(26)
  await expect(nav.locator('.qh-destination').filter({ hasText: '人事材料' })).toHaveCount(1)
  await p.setViewportSize({ width: 1280, height: 760 })
  await expect(pick).toBeVisible()
  await expect(pick.locator('option')).toHaveCount(6)
  await click(nav, '系统设置')
  await expect(button(nav, '企业设置')).toHaveCount(0)
  await pick.selectOption({ label: '系统设置' })
  await expect(button(nav, '企业设置')).toBeFocused()
  await expect(button(nav, '企业设置')).toBeInViewport({ ratio: 1 })
  await p.keyboard.press('PageUp')
  await expect(button(nav, '绩效考核')).toBeFocused()
  await p.keyboard.press('PageDown')
  await expect(button(nav, '企业设置')).toBeFocused()
  await p.keyboard.press('Home')
  await expect(button(nav, '工作台')).toBeFocused()
  await expect(button(nav, '工作台')).toBeInViewport({ ratio: 1 })
  await inspect(p, '展开导航定位')
  await click(p, '收起导航')
  await expect(nav.locator('.qh-destination span').first()).toBeVisible()
  for (const width of [901, 1024, 1280, 1440]) {
    await p.setViewportSize({ width, height: 760 })
    await inspect(p, '收起导航 · ' + width)
    const labels = await nav
      .locator('.qh-destination span')
      .evaluateAll((elements) =>
        elements
          .filter(
            (el) => !el.offsetWidth || el.offsetWidth > el.parentElement.clientWidth || el.offsetHeight > 20,
          )
          .map((el) => el.textContent),
      )
    assert.deepEqual(labels, [], width + ' 收起导航文字截断')
  }
  await snapshot(p, '紧凑导航')
  await p.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' })
  await pick.selectOption({ label: '考勤与审批' })
  await expect(button(nav, '考勤管理')).toBeFocused()
  await expect(button(nav, '考勤管理')).toBeInViewport({ ratio: 1 })
  await p.keyboard.press('ArrowDown')
  await expect(button(nav, '排班管理')).toBeFocused()
  await inspect(p, '高对比度导航与聚焦分组')
  await snapshot(p, '高对比导航')
  await p.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' })
  await p.setViewportSize({ width: 360, height: 740 })
  await click(p, '打开导航')
  await pick.selectOption({ label: '系统设置' })
  await expect(button(nav, '企业设置')).toBeFocused()
  await expect(button(nav, '企业设置')).toBeInViewport({ ratio: 1 })
  await inspect(p, '手机抽屉定位')
  await snapshot(p, '手机导航定位')
  await p.keyboard.press('Escape')
  await expect(button(p, '打开导航')).toBeFocused()
  await click(p, '打开导航')
  await p.setViewportSize({ width: 1280, height: 800 })
  await expect(p.locator('.qh-open')).toHaveCount(0)
  await expect(button(p, '展开导航')).toBeVisible()
  await click(p, '展开导航')
  for (let i = 13; i <= 15; i++)
    db.run(
      "INSERT INTO accounts(username,employeeId,role,hash) SELECT ?,?,'staff',hash FROM accounts WHERE username='staff'",
      'pilot' + i,
      'e' + i,
    )
  await jump(p, '满意度')
  await expect(heading(p)).toHaveText('员工调研')
  await expect(button(nav, '员工调研')).toHaveAttribute('aria-current', 'page')
  await click(p, '发起调研')
  await expect(dialog(p).locator('h2').first()).toHaveText('发起调研')
  await dialog(p).getByLabel('调研主题').fill('一线班组交接体验')
  await dialog(p).getByLabel('发布范围').selectOption('d2')
  await click(dialog(p), '排班与交接')
  await expect(dialog(p)).toContainText('当前可邀请 5 人')
  await inspect(p, '调研模板')
  await snapshot(p, '发起调研')
  p.once('dialog', (d) => d.accept())
  await click(dialog(p), '确认发布')
  await expect(dialog(p)).toHaveCount(0)
  await expect(button(p, '发起调研')).toBeFocused()
  await expect(p.locator('.sv-page')).toContainText('一线班组交接体验')
  await snapshot(p, '员工调研')
  await click(p, '个人菜单')
  await expect(p.locator('.qh-identity-company')).toContainText('青禾')
  await p.keyboard.press('Escape')
  await jump(p, '新手指南')
  await expect(guide(p).locator('h2')).toBeFocused()
  await click(p, '收起清单')
  await p.setViewportSize({ width: 1440, height: 960 })
  await jump(p, '经营趋势')
  await expect(p.locator('.wf-table tbody tr')).toHaveCount(6)
  await expect(p.locator('.wf-status')).toContainText(/个月已锁定|尚无锁月快照/)
  await expect(button(p, '导出趋势')).toBeEnabled()
  await heading(p).click()
  await p.setViewportSize({
    width: 1440,
    height: await p.evaluate(() => document.documentElement.scrollHeight),
  })
  await snapshot(p, '经营趋势', true)
  console.log('通过 · 26 页导航、折叠分组、PageUp 与 PageDown、窄栏中文、高对比度、手机定位和跨断点')

  const m = await newPage(url)
  await click(m, '部门主管')
  await expect(m.locator('.qh-home')).toBeVisible()
  await expect(m.locator('nav .qh-destination')).toHaveCount(19)
  await expect(m.getByLabel('定位导航分组').locator('option').filter({ hasText: '系统设置' })).toHaveCount(0)
  await inspect(m, '主管首页')
  await m.setViewportSize({
    width: 1440,
    height: await m.evaluate(() => document.documentElement.scrollHeight),
  })
  await snapshot(m, '主管工作台', true)
  await m.keyboard.press('Control+k')
  await m.getByLabel('搜索内容').fill('QH0012')
  const byPerson = (page) => page.getByRole('group', { name: '按此员工查找' })
  await expect(byPerson(m).getByRole('button')).toHaveCount(4)
  await expect(byPerson(m)).not.toContainText('材料')
  await expect(byPerson(m)).not.toContainText('工资')
  await inspect(m, '主管按人查找权限')
  await m.getByLabel('搜索内容').fill('林晓雨 材料')
  await expect(m.locator('[role=option]')).toHaveCount(0)
  await m.close()
  const s = await newPage(url, true)
  await click(s, '员工')
  await expect(s.locator('.qh-home')).toBeVisible()
  await click(s, '打开导航')
  await expect(s.locator('nav .qh-destination')).toHaveCount(17)
  const selector = s.getByLabel('定位导航分组')
  await expect(selector.locator('option')).toHaveCount(5)
  await selector.selectOption({ label: '组织人事' })
  await expect(button(s.locator('nav'), '员工档案')).toBeFocused()
  await expect(button(s.locator('nav'), '组织架构')).toHaveCount(0)
  await expect(button(s.locator('nav'), '账号管理')).toHaveCount(0)
  await inspect(s, '员工抽屉无系统设置')
  await s.keyboard.press('Escape')
  await jump(s, '问青禾')
  const input = s.getByRole('textbox', { name: '问青禾', exact: true })
  await input.fill('我的假期还剩几天')
  await click(s.locator('.qh-ask'), '查询')
  await expect(button(s, '我要请假')).toBeVisible()
  await inspect(s, '员工手机问青禾')
  await snapshot(s, '手机问青禾')
  await jump(s, '查制度')
  await expect(s.getByLabel('制度问题')).toBeFocused()
  await s.getByLabel('制度问题').fill('我忘了打卡怎么办？')
  await click(s, '查找原文')
  await expect(s.locator('.policy-answers q').first()).toContainText('补卡申请')
  await inspect(s, '手机制度检索')
  await snapshot(s, '手机制度检索')
  await jump(s, '问卷')
  await expect(heading(s)).toHaveText('员工调研')
  await click(s, '去填写')
  await expect(dialog(s)).toContainText('交接体验')
  await inspect(s, '员工调研 · 手机填写')
  await snapshot(s, '手机调研填写')
  await closeDialog(s)
  await s.keyboard.press('Control+k')
  await s.getByLabel('搜索内容').fill('QH0012')
  await expect(byPerson(s).getByRole('button')).toHaveCount(6)
  await inspect(s, '手机员工按人查找')
  await snapshot(s, '手机按人查找')
  await s.setViewportSize({ width: 320, height: 372 })
  await expect(button(byPerson(s), '材料')).toBeVisible()
  await inspect(s, '手机 320×372 个人快捷入口')
  await s.setViewportSize({ width: 360, height: 800 })
  await click(byPerson(s), '材料')
  await expect(heading(s)).toHaveText('人事材料')
  await click(s, '提交材料')
  await dialog(s).getByLabel('材料标题').fill('入职说明回执样件')
  const fileDoc = await PDFDocument.create()
  fileDoc.addPage().drawText('SAMPLE ONLY')
  const pdf = Buffer.from(await fileDoc.save())
  await dialog(s)
    .locator('input[type=file]')
    .setInputFiles({ name: '回执样件.pdf', mimeType: 'application/pdf', buffer: pdf })
  await inspect(s, '人事材料 · 手机提交')
  await snapshot(s, '手机材料提交')
  s.once('dialog', (d) => d.accept())
  await click(dialog(s), '提交材料')
  await expect(dialog(s)).toHaveCount(0)
  await expect(s.locator('.mt-page')).toContainText('待核对')
  await snapshot(s, '手机人事材料', true)

  await p.setViewportSize({ width: 1440, height: 960 })
  await p.keyboard.press('Control+k')
  await p.getByLabel('搜索内容').fill('林晓雨')
  await expect(byPerson(p).getByRole('button')).toHaveCount(6)
  await inspect(p, '人事按员工查找')
  await snapshot(p, '按人查找')
  await p.getByLabel('搜索内容').fill('林晓雨 材料')
  await expect(p.locator('[role=option]').first()).toContainText('人事材料')
  await snapshot(p, '按人查材料')
  const request = p.waitForRequest((r) => r.url().includes('/api/materials?'))
  await p.getByLabel('搜索内容').press('Enter')
  assert.equal(new URL((await request).url()).searchParams.get('employeeId'), 'e12')
  await expect(heading(p)).toHaveText('人事材料')
  await expect(p.locator('.mt-page')).toContainText('入职说明回执样件')
  await heading(p).click()
  await snapshot(p, '人事材料')
  await click(p.locator('.mt-page tbody'), '核对')
  await expect(button(dialog(p), '核对归档')).toBeDisabled()
  await inspect(p, '材料待核对 · 管理员')
  await snapshot(p, '材料核对')
  await closeDialog(p)
  await p.close()
  console.log('通过 · 调研模板与员工填写页、材料提交与按员工 ID 精确检索、文件未核对前禁止归档')
  await s.close()
  console.log('通过 · 主管 19 页、员工 17 页、无权分组隐藏、员工问青禾')
}

// Existing UI journeys cover commit, conflict handling, exports and rollback. Here we verify that
// search reaches the exact view, including when launched from a different role or a narrow viewport.
async function featureHandoffs() {
  const { url, db } = await start(true)
  const admin = await newPage(url)
  const another = await newPage(url, true)
  const manager = await newPage(url, true)
  const staff = await newPage(url, true)
  for (const [page, role] of [
    [admin, '管理员'],
    [another, '管理员'],
    [manager, '部门主管'],
    [staff, '员工'],
  ]) {
    await click(page, role)
    await page.locator('.qh-home').waitFor()
  }
  const modal = dialog(admin)
  const context = (await admin.request.get(url + '/api/state')).headers()['x-qh-context']
  const post = async (path, data) => {
    const res = await admin.request.post(url + '/api/' + path, { headers: { 'X-QH-Context': context }, data })
    assert.equal(res.status(), 200, path + ' 仅限内存库的场景准备')
    return res.json()
  }
  const shift = { employeeIds: ['e12'], startDate: day(today, 4), endDate: day(today, 8), shiftId: 'night' }
  const sim = await post('schedule/preview', shift)
  assert.equal(sim.eligibility.affected, 5)
  await post('schedule', { ...shift, previewToken: sim.previewToken })
  for (const [page, role] of [
    [manager, '主管'],
    [staff, '员工'],
  ]) {
    await jump(page, 'QH0012 排班')
    await expect(button(page.locator('main'), '周排班')).toHaveAttribute('aria-pressed', 'true')
    const row = page.locator('.at-week tbody tr')
    await expect(row).toHaveCount(1)
    await expect(row).toContainText('QH0012')
    await expect(row.locator('td[data-day] button')).toHaveCount(7)
    await heading(page).click()
    for (const width of [320, 360, 375, 390]) {
      await page.setViewportSize({ width, height: 800 })
      await settle(page)
      const report = await row.evaluate((node) => {
        const days = [...node.querySelectorAll('td[data-day]')]
        const bounds = days.map((c) => c.getBoundingClientRect())
        return {
          twoColumns: bounds[0].top === bounds[1].top && bounds[2].top > bounds[0].top,
          narrow: bounds.filter((x) => x.width < 110 || x.right > window.innerWidth + 1).length,
          clipped: days.some((c) => c.scrollWidth > c.clientWidth + 1),
          slots: [...node.querySelectorAll('button.at-slot')].every(
            (b) => b.offsetHeight >= 40 && b.scrollWidth <= b.clientWidth + 2,
          ),
          tabs:
            document.querySelector('.attendance .tabs').scrollWidth <=
            document.querySelector('.attendance .tabs').clientWidth + 1,
        }
      })
      assert.deepEqual(
        report,
        { twoColumns: true, narrow: 0, clipped: false, slots: true, tabs: true },
        role + width + ' 宽周排班完整七天与时段',
      )
      await inspect(page, role + ' · 周排班 ' + width)
      if (width === 360) await snapshot(page, '手机' + role + '周排班', true)
    }
    await page.setViewportSize({ width: 360, height: 800 })
  }
  console.log('通过 · 主管与员工的 320/360/375/390 宽周排班，完整七日、时段与标签')
  await jump(admin, '班次资格')
  await expect(heading(admin)).toHaveText('排班管理')
  await expect(button(admin.locator('main'), '资格核对')).toHaveAttribute('aria-pressed', 'true')
  await admin.getByLabel('开班日期从').fill(shift.startDate)
  await admin.getByLabel('搜索班次资格').fill('QH0012')
  const issues = (p) => p.locator('.eq-board tbody tr').filter({ hasText: 'QH0012' })
  await expect(issues(admin)).toHaveCount(2)
  await expect(issues(admin).first().locator('td').nth(4)).toHaveText('5')
  await heading(admin).click()
  await inspect(admin, '资格核对 · 管理员')
  await snapshot(admin, '排班资格核对')
  await jump(manager, '上岗核对')
  await manager.getByLabel('开班日期从').fill(shift.startDate)
  await expect(issues(manager)).toHaveCount(2)
  await heading(manager).click()
  for (const width of [320, 360, 390, 545, 546, 700, 760]) {
    await manager.setViewportSize({ width, height: 800 })
    const issue = issues(manager).first()
    const tinyCells = await issue
      .locator('td')
      .evaluateAll((cells) => cells.filter((c) => c.clientWidth < 180).map((c) => c.textContent.slice(0, 6)))
    assert.deepEqual(tinyCells, [], width + ' 宽的资格核对明细不应被挤成单字列')
    await expect(button(manager.locator('main'), '资格核对')).toBeInViewport({ ratio: 1 })
  }
  await manager.setViewportSize({ width: 360, height: 800 })
  await inspect(manager, '资格核对 · 同部门')
  await snapshot(manager, '手机排班资格', true)
  const course = issues(manager).filter({ hasText: '班组交接' })
  await click(course, '核对跟进')
  const mobile = dialog(manager)
  await expect(mobile).toContainText('5 天')
  await mobile.getByLabel('跟进意见').fill('安排本周补课，开班前复核。')
  await inspect(manager, '登记资格跟进 · 手机')
  await snapshot(manager, '手机资格跟进')
  await click(mobile, '登记跟进')
  await expect(course).toContainText('已跟进')
  await click(course, '岗位资格')
  await expect(heading(manager)).toHaveText('人才发展')
  await expect(manager.locator('.tl-page tbody tr')).toHaveCount(2)
  await expect(manager.locator('.tl-page tbody tr').first()).toContainText('QH0012')
  await inspect(manager, '资格改进关联指定员工')
  console.log('通过 · 主管与管理员查班次资格、五个跨日班次、跟进并回查指定员工的岗位要求')

  await jump(admin, '工资核对')
  await expect(admin.locator('.pv-summary')).toBeVisible()
  await expect(admin.getByLabel('核对月份')).toHaveValue(today.slice(0, 7))
  await heading(admin).click()
  await admin.setViewportSize({ width: 1440, height: 1280 })
  await inspect(admin, '全公司工资变动核对')
  await snapshot(admin, '工资变动核对')
  await admin.setViewportSize({ width: 1440, height: 960 })
  const wageRow = (p) => p.locator('.pv-page tbody tr').filter({ hasText: 'QH0012' })
  await admin.getByLabel('搜索工资变动').fill('QH0012')
  await expect(wageRow(admin)).toHaveCount(1)
  await click(wageRow(admin), '核对')
  await modal.getByLabel('核对说明').fill('请核对考勤和本月津贴变动。')
  await inspect(admin, '单人工资变动明细')
  await snapshot(admin, '工资核对明细')
  await click(modal, '标为待跟进')
  await expect(wageRow(admin)).toContainText('待跟进')
  await jump(another, '变动核对')
  await another.getByLabel('搜索工资变动').fill('QH0012')
  await expect(wageRow(another)).toContainText('待跟进')
  await heading(another).click()
  await inspect(another, '手机待跟进工资单')
  await snapshot(another, '手机工资核对', true)
  await click(wageRow(another), '核对')
  await dialog(another)
    .getByText(/核对记录 ·/)
    .click()
  await expect(dialog(another)).toContainText('请核对考勤')
  await closeDialog(another)
  console.log('通过 · 全局搜索工资变动、筛选、跨设备跟进记录')

  await jump(admin, '登录策略')
  await expect(modal).toHaveAccessibleName('登录策略')
  await modal.getByLabel('空闲退出时间').selectOption('5')
  await modal.getByLabel('同时登录上限').selectOption('1')
  await click(modal, '预检影响')
  await expect(modal).toContainText('退出 1 个旧会话')
  await expect(button(modal, '应用登录策略')).toBeDisabled()
  await inspect(admin, '登录策略变更预检')
  await snapshot(admin, '登录策略预检')
  await admin.setViewportSize({ width: 360, height: 800 })
  await inspect(admin, '登录策略变更预检 · 手机宽度')
  await snapshot(admin, '手机登录策略')
  await modal.getByLabel('已核对影响').check()
  await click(modal, '应用登录策略')
  await expect(modal).toHaveCount(0)
  await expect((await another.request.get(url + '/api/state')).status()).toBe(401)
  await expect((await admin.request.get(url + '/api/state')).status()).toBe(200)
  await jump(staff, '请假申请')
  const waiting = dialog(staff).locator('textarea').first()
  const reason = '班次已交接，申请休假一天。'
  await waiting.fill(reason)
  const check = async () =>
    Promise.all([
      staff.waitForResponse((r) => new URL(r.url()).pathname === '/api/check'),
      staff.evaluate(() => window.dispatchEvent(new Event('focus'))),
    ])
  await check()
  db.run("UPDATE sessions SET lastActivity=? WHERE username='staff'", Date.now() - (300 - 47) * 1000)
  await check()
  const warning = staff.getByRole('dialog', { name: '登录即将到期' })
  await expect(warning).toContainText('自动退出')
  await expect(button(warning, '继续使用')).toBeFocused()
  await inspect(staff, '员工提交前的登录时限提醒')
  await snapshot(staff, '手机空闲提醒')
  await staff.keyboard.press('Enter')
  await expect(warning).toHaveCount(0)
  await expect(waiting).toHaveValue(reason)
  await expect(waiting).toBeFocused()
  await staff.setViewportSize({ width: 320, height: 640 })
  db.run("UPDATE sessions SET expires=? WHERE username='staff'", Date.now() + 45000)
  await check()
  await expect(warning).toContainText('登录即将满 8 小时')
  await expect(button(warning, '继续使用')).toHaveCount(0)
  await expect(button(warning, '返回保存')).toBeFocused()
  await inspect(staff, '320 像素 8 小时上限提醒')
  await snapshot(staff, '手机到期保存')
  await staff.keyboard.press('Enter')
  await expect(warning).toHaveCount(0)
  await expect(waiting).toBeFocused()
  await expect(waiting).toHaveValue(reason)
  await manager.setViewportSize({ width: 1280, height: 800 })
  await jump(manager, '加班申请')
  const managerDraft = dialog(manager).locator('textarea').first()
  await managerDraft.fill('完成交接登记后再提交。')
  const refreshManager = async () =>
    Promise.all([
      manager.waitForResponse((r) => new URL(r.url()).pathname === '/api/check'),
      manager.evaluate(() => window.dispatchEvent(new Event('focus'))),
    ])
  await refreshManager()
  db.run("UPDATE sessions SET lastActivity=? WHERE username='manager'", Date.now() - 260000)
  await refreshManager()
  const managerWarning = manager.getByRole('dialog', { name: '登录即将到期' })
  await expect(button(managerWarning, '继续使用')).toBeFocused()
  await inspect(manager, '桌面空闲提醒')
  await manager.keyboard.press('Enter')
  await expect(managerWarning).toHaveCount(0)
  await expect(managerDraft).toBeFocused()
  await expect(managerDraft).toHaveValue('完成交接登记后再提交。')
  assert.equal((await manager.request.get(url + '/api/state')).status(), 200)
  await manager.setViewportSize({ width: 360, height: 640 })
  await refreshManager()
  db.run("UPDATE sessions SET expires=? WHERE username='manager'", Date.now() + 45000)
  await refreshManager()
  await expect(button(managerWarning, '返回保存')).toBeFocused()
  await expect(manager.locator('dialog[open]')).toHaveCount(2)
  assert.equal(await manager.evaluate(() => getComputedStyle(document.body).overflow), 'hidden')
  // Keep the real sign-out request in flight long enough to test both actions.
  const signingOut = Promise.withResolvers()
  await manager.route('**/api/logout', async (route) => {
    await signingOut.promise
    await route.continue()
  }, { times: 1 })
  try {
    await click(managerWarning, '立即退出')
    await expect(button(managerWarning, '立即退出')).toBeDisabled()
    await expect(button(managerWarning, '返回保存')).toBeDisabled()
  } finally {
    signingOut.resolve()
  }
  await expect(button(manager, '员工')).toBeVisible()
  await expect(manager.locator('dialog[open]')).toHaveCount(0)
  assert.notEqual(
    await manager.evaluate(() => getComputedStyle(document.body).overflow),
    'hidden',
    '关闭叠加弹窗后登录页不能残留滚动锁',
  )
  await inspect(manager, '手机同时关闭两个弹窗并退出登录')
  await click(manager, '员工')
  await manager.locator('.qh-home').waitFor()
  await manager.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight))
  await expect.poll(() => manager.evaluate(() => window.scrollY)).toBeGreaterThan(0)
  console.log('通过 · 登录策略直接定位、旧会话预检与退出、桌面与手机回车保留草稿和当前输入焦点')
  for (const page of [admin, another, manager, staff]) await page.close()
}

// Optional timing regression. Keep each invitation in memory and type immediately after switching modes.
// This exercises the real activation endpoint without interacting with an existing company or session.
async function activationTiming() {
  const { db, url } = await start(true)
  const admin = await newPage(url)
  await click(admin, '管理员')
  await admin.locator('.qh-home').waitFor()
  const state = await admin.request.get(url + '/api/state')
  assert.equal(state.status(), 200)
  const employeeIds = db
    .all(
      "SELECT id FROM employees WHERE status<>'离职' AND hireDate<=? AND id NOT IN (SELECT employeeId FROM accounts) LIMIT 40",
      today,
    )
    .map((e) => e.id)
  const post = async (step, token) => {
    const response = await admin.request.post(url + '/api/accounts/invitations/' + step, {
      headers: { 'X-QH-Context': state.headers()['x-qh-context'] },
      data: { employeeIds, validHours: 24, token },
    })
    assert.equal(response.status(), 200)
    return response.json()
  }
  const { token } = await post('preview')
  const { invitations } = await post('issue', token)
  assert.equal(invitations.length, 40)
  await admin.close()
  let successes = 0
  for (const invitation of invitations) {
    const mobile = await newPage(url, true)
    try {
      await click(mobile, '激活员工账号')
      // Deliberately no screenshots, timers, or focus waits between the switch and the first input.
      await mobile.getByLabel('账号', { exact: true }).fill(invitation.username)
      await mobile.getByLabel('一次性激活码').fill(invitation.activationCode)
      for (const name of ['设置密码', '确认密码']) await mobile.getByLabel(name, { exact: true }).fill(mock)
      assert.ok(
        await mobile.locator('.qh-sign form').evaluate((form) => form.checkValidity()),
        '输入完成后应符合表单约束',
      )
      const [outcome] = await Promise.all([
        mobile.waitForResponse((r) => r.url() === url + '/api/activate' && r.request().method() === 'POST'),
        click(mobile, '激活账号'),
      ])
      assert.equal(outcome.status(), 200)
      await expect(mobile.getByText(/账号已激活/)).toBeVisible()
      await expect(mobile.getByLabel('密码', { exact: true })).toBeFocused()
      successes++
    } finally {
      await mobile.close()
    }
  }
  assert.equal(db.one("SELECT count(*) n FROM account_invites WHERE result='已激活'").n, successes)
  console.log('通过 · ' + successes + ' 次手机快速切换，首次输入未丢失、激活成功、焦点回到密码')
}

try {
  if (process.argv.includes('--features-only')) await featureHandoffs()
  else if (process.argv.includes('--activation-only')) await activationTiming()
  else {
    if (!process.argv.includes('--roles-only')) {
      await enterprise()
      await navigation()
    }
    await accountRoles()
  }
  if (errors.length) console.error(JSON.stringify(errors, null, 2))
  assert.deepEqual(errors, [])
  if (layouts) console.log('通过 · ' + layouts + ' 组布局核验，' + scans + ' 组 axe 检查')
} finally {
  await browser.close()
  for (const { server, db } of servers) {
    await new Promise((done) => server.close(done))
    db.close()
  }
}
