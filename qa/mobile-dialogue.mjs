// Two browser identities on a disposable server, with a real SQLite write path.
import { expect, chromium, webkit, firefox } from '@playwright/test'
import { readFileSync, mkdirSync } from 'node:fs'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { createApp } from '../server/index.js'
import { connect, day, now } from '../server/db.js'
process.env.QH_STAGE = '1'
const db = connect(':memory:', true)
const app = createApp(db)
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
const yesterday = day(now().slice(0, 10), -1)
const root = '.sandbox/mobile-run'
const screenshots = process.env.QH_SHOTS === '1'
const axe = process.argv.includes('--axe'),
  problems = []
const button = (p, name) => p.getByRole('button', { name, exact: true }).first()
const click = (p, name) => button(p, name).click()
const panel = (p) => p.getByRole('main', { name: '问青禾 · 办事助手' })
const last = (p) => panel(p).locator('.qda-turn').last()
const ask = async (p, q) => {
  const field = panel(p).getByLabel('输入办事需求')
  await field.fill(q)
  await field.press('Enter')
  await expect(last(p).locator('.qda-user')).toHaveText(q)
  await expect(panel(p).locator('.qda-wait')).toHaveCount(0)
}
let b, desk, phone
async function check(p, label, runAxe = true) {
  await expect(p.locator('.qda-wait')).toHaveCount(0)
  await p.evaluate(() => document.fonts.ready)
  const sizes = await p.evaluate(() => {
    const nodes = [
      document.documentElement,
      document.querySelector('.qda-log'),
      document.querySelector('.qda-message:last-child'),
      document.querySelector('#mobile-content'),
    ].filter(Boolean)
    return nodes.map((n) => [n.className || n.tagName, n.scrollWidth - n.clientWidth])
  })
  assert.ok(
    sizes.every(([, d]) => d <= 2),
    label + ' overflow ' + JSON.stringify(sizes),
  )
  if (screenshots) {
    mkdirSync(root, { recursive: true })
    await p.screenshot({ path: root + '/' + label + '.png' })
  }
  if (axe && runAxe) {
    assert.ok(await p.evaluate(() => !!window.axe))
    const issues = await p.evaluate(async () => {
      const r = await window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
      })
      return r.violations.map((v) => [
        v.id,
        v.nodes.map((n) => [n.target.join(' '), n.failureSummary?.slice(0, 220)]).slice(0, 3),
      ])
    })
    if (issues.length) problems.push([label, issues])
  }
}
const reminderCount = () =>
  db.one("SELECT COUNT(*) n FROM notices WHERE kind='attendanceAlert' AND employeeId='e12'").n
try {
  const engine = process.env.QH_ENGINE || 'chrome'
  b = await { chrome: chromium, webkit, firefox }[engine].launch(
    engine === 'chrome' ? { channel: 'chrome' } : {},
  )
  desk = await b.newPage({ viewport: { width: 1440, height: 950 } })
  phone = await b.newPage({
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: engine !== 'firefox',
  })
  for (const p of [desk, phone]) {
    if (axe) await p.addInitScript({ path: process.env.QH_AXE_PATH || 'node_modules/axe-core/axe.min.js' })
    p.setDefaultTimeout(6500)
    p.on('dialog', (d) => d.accept())
    p.on('pageerror', (e) => problems.push([p === desk ? 'desk' : 'phone', e.stack]))
    p.on('response', (r) => {
      if (r.status() >= 500) problems.push([r.status(), new URL(r.url()).pathname])
    })
  }
  await Promise.all([desk.goto(url), phone.goto(url + '/mobile/')])
  await expect(phone.locator('.mv-try')).toBeVisible()
  await check(phone, '01-login')
  await Promise.all([click(desk, '管理员'), phone.getByRole('button', { name: /^员工/ }).first().click()])
  await expect(desk.locator('.qda-bar')).toBeVisible()
  await expect(phone.locator('.qda-mini')).toBeVisible()
  await check(desk, '02-desktop')
  await check(phone, '03-today')
  await click(desk, '处理考勤异常')
  await expect(last(desk)).toContainText('开班日期')
  await check(desk, '04-clarify')
  await ask(desk, '昨天')
  await expect(last(desk)).toContainText('林晓雨')
  await ask(desk, '只看缺卡')
  const row = last(desk).locator('.qda-case').filter({ hasText: 'QH0012' })
  await expect(row).toContainText('林晓雨')
  await check(desk, '05-issues')
  await row.getByRole('checkbox').check()
  await last(desk)
    .getByRole('button', { name: /预览提醒/ })
    .click()
  await expect(last(desk)).toContainText('可发送 1 条')
  assert.equal(reminderCount(), 0)
  await ask(desk, '确认发送')
  await expect(button(last(desk), '确认发送 1 条提醒')).toBeEnabled()
  assert.equal(reminderCount(), 0)
  await check(desk, '06-preview')
  await click(last(desk), '确认发送 1 条提醒')
  await expect(last(desk)).toContainText('已发送 1 条')
  assert.equal(reminderCount(), 1)
  await expect(phone.locator('#mv-unread')).toContainText('1 条未读消息')
  await click(phone, '消息中心')
  await expect(phone.locator('#mobile-content')).toContainText('考勤核对提醒')
  await check(phone, '07-notice')
  await phone.locator('#mobile-content button').filter({ hasText: '考勤核对提醒' }).first().click()
  await expect(phone.getByLabel('补卡日期')).toHaveValue(yesterday)
  await expect(phone.getByLabel('补上班卡')).toHaveValue('')
  await expect(phone.getByLabel('补下班卡')).toHaveValue('')
  await phone.getByLabel('补上班卡').fill('07:57')
  const reason = '班前清点物料时忘记签到，可核对领料记录'
  await phone.getByLabel('申请事由').fill(reason)
  await check(phone, '08-correction')
  await click(phone, '核对申请')
  await expect(phone.locator('#mobile-content')).toContainText('07:57')
  await check(phone, '09-review')
  assert.equal(db.one('SELECT COUNT(*) n FROM requests WHERE reason=?', reason).n, 0)
  await click(phone, '确认提交')
  await expect(phone.locator('#mobile-content')).toContainText('待审批')
  await check(phone, '10-progress')
  const saved = db.one('SELECT * FROM requests WHERE reason=?', reason)
  assert.equal(saved.status, '待审批')
  assert.equal(saved.startDate, yesterday)
  // The conversation is still open on the desktop. No page reloads or database edits.
  await click(last(desk), '查看最新考勤')
  const pending = last(desk).locator('.qda-case').filter({ hasText: 'QH0012' })
  await click(pending, '审核补卡申请')
  await expect(panel(desk)).toContainText(reason)
  await expect(panel(desk)).toContainText('07:57')
  await check(desk, '11-approval')
  await panel(desk).getByLabel('审批意见').fill('已与负责人确认交接记录')
  await click(panel(desk), '通过')
  assert.equal(db.byId('requests', saved.id).status, '待审批')
  await click(panel(desk), '确认通过')
  await expect(phone.locator('#mobile-content')).toContainText('已通过')
  await expect(phone.locator('#mobile-content')).toContainText('已与负责人确认交接记录')
  await check(phone, '12-done')
  assert.equal(
    db.one('SELECT inTime FROM attendance WHERE employeeId=? AND date=?', 'e12', yesterday).inTime,
    '07:57',
  )
  assert.equal(db.one('SELECT COUNT(*) n FROM requests WHERE reason=?', reason).n, 1)
  await click(desk, '返回工作台')
  await desk.getByLabel('和青禾对话').fill('昨天谁漏打卡了')
  await desk.getByLabel('和青禾对话').press('Enter')
  await expect(last(desk)).toContainText('按开班日统计')
  await expect(last(desk)).not.toContainText('QH0012')
  await click(desk, '返回工作台')
  await click(phone, '返回')
  await expect(phone.locator('.mv-header h1')).toBeVisible()
  await phone.goto(url + '/mobile/')
  await phone.locator('.qda-mini').click()
  await expect(panel(phone)).toBeVisible()
  await check(phone, '13-chat')
  await ask(phone, '那上周呢')
  await expect(last(phone)).toContainText('你想核对哪项业务')
  await click(panel(phone).locator('.qda-suggest'), '上周我的考勤')
  await expect(last(phone)).toContainText('我的考勤')
  await expect(panel(phone).locator('.qda-suggest')).toContainText('只看缺卡')
  await ask(phone, '我昨天的考勤怎么样')
  await expect(last(phone)).toContainText(yesterday + ' · 我的考勤')
  await expect(last(phone)).toContainText('上班卡07:57')
  const today = day(yesterday, 1)
  const monday = day(today, -7 - ((new Date(today).getUTCDay() + 6) % 7))
  const weekTitle = monday + ' 至 ' + day(monday, 6) + ' · 我的考勤'
  await ask(phone, '那上周呢')
  await expect(last(phone)).toContainText(weekTitle)
  await ask(phone, '昨天全公司有哪些人缺卡')
  await expect(last(phone)).toContainText('权限范围')
  await ask(phone, '我的假期还剩几天')
  await expect(last(phone)).toContainText('我的假期余额')
  await check(phone, '14-reply')
  await ask(phone, '回到考勤')
  await expect(last(phone)).toContainText(weekTitle)
  await ask(phone, '我明天上什么班')
  await expect(last(phone)).toContainText(day(today, 1))
  await ask(phone, '那今天呢')
  await expect(last(phone)).toContainText(today)
  await ask(phone, '那后天呢')
  await expect(last(phone)).toContainText(day(today, 2))
  await ask(phone, '明天请一天事假')
  await click(last(phone), '打开请假表单')
  await expect(panel(phone).getByLabel('开始日期')).toHaveValue(day(yesterday, 2))
  await panel(phone).getByLabel('申请事由').fill('个人行程请假')
  await click(panel(phone), '核对申请')
  await check(phone, '15-leave-confirm')
  await click(panel(phone), '确认提交')
  await expect(panel(phone)).toContainText('个人行程请假')
  await expect(panel(phone)).toContainText('待审批')
  await check(phone, '16-leave-saved')
  assert.equal(db.one('SELECT count(*) n FROM requests WHERE reason=?', '个人行程请假').n, 1)
  await click(phone, '返回对话')
  await click(phone, '返回工作台')
  await phone.locator('.qda-mini').click()
  await expect(panel(phone)).not.toContainText('个人行程请假')
  await ask(phone, '帮我自动通过所有人的请假')
  await expect(last(phone)).toContainText('不能代打卡')
  assert.equal(db.one('SELECT status FROM requests WHERE reason=?', '个人行程请假').status, '待审批')
  await click(phone, '返回工作台')
  assert.deepEqual(problems, [])
  console.log(
    '通过 · 首页多轮对话 → 选人预览 → 手机消息补卡 → 工作台对话审批 → 手机回显及考勤同步，越权拦截、移动端对话请假、无自动审批' +
      (axe ? '，16 个页面状态 axe' : ''),
  )
} catch (e) {
  console.error('未通过', JSON.stringify(problems).slice(0, 2500))
  for (const p of [desk, phone])
    if (p && !p.isClosed()) {
      console.error((await p.locator('body').innerText()).slice(-820))
      if (screenshots)
        await p
          .screenshot({ path: root + (p === desk ? '/fail-desk.png' : '/fail-phone.png') })
          .catch(() => {})
    }
  throw e
} finally {
  await b?.close()
  app.locals.endLive()
  await new Promise((done) => server.close(done))
  db.close()
}
