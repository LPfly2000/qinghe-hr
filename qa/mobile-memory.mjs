// Account-bound cross-device conversations. Run after QH_STAGE=1 npm run build.
// Optional: QH_ENGINE=webkit or firefox with its Playwright browser installed.
import { expect, chromium, firefox, webkit } from '@playwright/test'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { createApp } from '../server/index.js'
import { connect, day, now } from '../server/db.js'
process.env.QH_STAGE = '1'
const db = connect(':memory:', true)
const app = createApp(db)
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const yesterday = day(now().slice(0, 10), -1)
const axe = process.argv.includes('--axe')
const shots = process.env.QH_SHOTS === '1'
const engine = process.env.QH_ENGINE || 'chrome'
const browser = await { chrome: chromium, webkit, firefox }[engine].launch(
  engine === 'chrome' ? { channel: 'chrome' } : {},
)
const problems = [],
  pages = []
let states = 0
const click = (p, name) => p.getByRole('button', { name, exact: true }).click()
const room = (p) => p.getByRole('main', { name: '问青禾 · 办事助手' })
const last = (p) => room(p).locator('.qda-turn').last()
const input = (p) => room(p).getByLabel('输入办事需求')
const header = (p) => room(p).locator('.qda-thread-title')
const tableCount = (table = 'chat_turns') => db.one('SELECT count(*) n FROM ' + table).n
async function idle(p) {
  await expect(input(p)).toBeEnabled()
  await expect(room(p).locator('.qda-wait')).toHaveCount(0)
}
async function ask(p, q) {
  await idle(p)
  await input(p).fill(q)
  await expect(p.getByRole('button', { name: '发送消息' })).toBeEnabled()
  await input(p).press('Enter')
  await expect(last(p).locator('.qda-user')).toHaveText(q)
  await idle(p)
}
async function scan(p, name) {
  const nodes = await p.evaluate(() =>
    Array.from(
      document.querySelectorAll(
        'html,.qda-panel,.qda-room,.qda-log,.qda-user,.qda-area,.qda-hlist,.qda-edit[open],.qda-message,.qda-hello',
      ),
    )
      .filter((el) => el.clientWidth > 0 && el.scrollWidth - el.clientWidth > 2)
      .map((el) => [el.className, el.clientWidth, el.scrollWidth]),
  )
  assert.deepEqual(nodes, [], name + ' 不能出现横向溢出 ' + JSON.stringify(nodes))
  if (shots) {
    mkdirSync('.sandbox/mobile-run', { recursive: true })
    await p.screenshot({ path: '.sandbox/mobile-run/' + name + '.png' })
  }
  if (axe) {
    const issues = await p.evaluate(async () => {
      const { violations } = await window.axe.run(document, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
      })
      return violations.map((v) => [
        v.id,
        v.nodes.map((n) => [n.target, n.failureSummary?.slice(0, 140)]).slice(0, 3),
      ])
    })
    if (issues.length) problems.push({ name, issues })
  }
  states++
}
async function login(role, mobile = false, width = 1360) {
  const page = await browser.newPage({
    ...(mobile && engine !== 'firefox' ? { isMobile: true, hasTouch: true } : {}),
    viewport: mobile ? { width, height: width < 360 ? 670 : 844 } : { width, height: 890 },
  })
  pages.push(page)
  page.setDefaultTimeout(6500)
  if (axe) await page.addInitScript({ path: process.env.QH_AXE_PATH || 'node_modules/axe-core/axe.min.js' })
  page.on('pageerror', (e) => problems.push({ page: 'error', error: e.message }))
  page.on('response', (r) => {
    if (r.status() >= 500) problems.push({ error: r.status(), url: r.url() })
  })
  await page.goto(origin + (mobile ? '/mobile/' : '/'))
  await page
    .getByRole('button', { name: new RegExp('^' + role) })
    .first()
    .click()
  await expect(page.locator(mobile ? '.qda-mini' : '.qda-bar')).toBeVisible()
  return page
}
try {
  const desktop = await login('管理员')
  await click(desktop, '问青禾')
  await idle(desktop)
  assert.equal(new URL(desktop.url()).hash, '#chat')
  await scan(desktop, '17-session')
  await ask(desktop, '处理考勤异常')
  await expect(last(desktop)).toContainText('开班日期')
  await desktop.reload()
  await idle(desktop)
  await expect(header(desktop)).toContainText('处理考勤异常')
  await expect(last(desktop)).toContainText('开班日期')
  await ask(desktop, '就昨天的吧')
  await expect(last(desktop)).toContainText(yesterday)
  await ask(desktop, '只看可提醒的')
  await expect(last(desktop)).toContainText('林晓雨')
  await scan(desktop, '18-narrowed')
  await ask(desktop, '提醒林晓雨')
  await expect(last(desktop)).toContainText('确认发送 1 条提醒')
  await scan(desktop, '19-preview')
  const total = tableCount()
  const current = db.one('SELECT * FROM chat_threads')
  assert.equal(current.count, 4)
  assert.doesNotMatch(current.context, /token|issuedAt|selection|noticeBody|items|employeeId|version/)
  assert.equal(tableCount('attendance_alerts'), 0)
  const phone = await login('管理员', true, 390)
  await phone.locator('.qda-mini').click()
  await idle(phone)
  await expect(header(phone)).toContainText('处理考勤异常')
  await expect(room(phone)).toContainText('已按当前权限重新核对')
  await expect(last(phone)).toContainText('林晓雨')
  await expect(phone.getByRole('button', { name: /确认发送.*提醒/ })).toHaveCount(0)
  await scan(phone, '20-continued')
  await phone.reload()
  await idle(phone)
  assert.equal(tableCount(), total, '刷新只重新读取，不写入历史或发送提醒')
  await ask(phone, '只看缺上班卡')
  await expect(last(phone)).toContainText('缺上班卡')
  await expect(last(phone)).toContainText('林晓雨')
  assert.equal(tableCount('attendance_alerts'), 0)
  await click(phone, '对话历史')
  await expect(phone.locator('.qda-history')).toBeVisible()
  await scan(phone, '21-rail')
  await click(phone, '重命名对话 处理考勤异常')
  await phone.getByLabel('对话名称', { exact: true }).fill('生产班组 · 缺卡跟进')
  await scan(phone, '22-rename')
  await click(phone, '保存名称')
  await expect(header(phone)).toContainText('生产班组 · 缺卡跟进')
  await click(phone, '关闭对话列表')
  await click(desktop, '刷新对话列表')
  await expect(desktop.getByRole('alert')).toContainText('其他设备更新')
  await expect(desktop.getByRole('button', { name: '确认发送 1 条提醒' })).toBeDisabled()
  await scan(desktop, '23-conflict')
  await click(desktop, '加载最新')
  await idle(desktop)
  await expect(header(desktop)).toContainText('生产班组 · 缺卡跟进')
  await expect(last(desktop)).toContainText('缺上班卡')
  await expect(last(desktop)).toContainText('林晓雨')
  assert.equal(tableCount('attendance_alerts'), 0)
  await click(desktop, '新建对话')
  await ask(desktop, '待我审批的补卡')
  await expect(last(desktop)).toContainText('待你审批的补卡申请')
  await ask(desktop, '只看请假')
  await expect(last(desktop)).toContainText('待你审批的请假申请')
  // Reading and leaving an original request should preserve actionable results
  // without creating fictitious messages. Text navigation keeps a return link.
  const card = last(desktop).locator('.qda-approval').first()
  const readCount = tableCount()
  const label = await card.innerText()
  await card.click()
  await expect(desktop.locator('.qda-task')).toBeVisible()
  await click(desktop, '返回对话')
  await expect(card).toBeVisible()
  assert.equal(await card.innerText(), label)
  assert.equal(tableCount(), readCount)
  await scan(desktop, '24-threads')
  await ask(desktop, '打开第一笔')
  await expect(desktop.locator('.qda-task')).toBeVisible()
  await click(desktop, '返回对话')
  await click(desktop, '查看最新申请')
  await idle(desktop)
  await expect(card).toBeVisible()
  await expect(last(desktop)).toContainText('待你审批的请假申请')
  assert.equal(tableCount('chat_threads'), 2)
  await desktop.getByLabel('搜索对话名称').fill('缺卡跟进')
  await expect(room(desktop).locator('.qda-history-row')).toHaveCount(1)
  await desktop.locator('.qda-hopen').click()
  await idle(desktop)
  await expect(last(desktop)).toContainText('缺上班卡')
  await desktop.getByLabel('搜索对话名称').fill('')
  await ask(desktop, '那前天呢')
  await expect(last(desktop)).toContainText(day(yesterday, -1))
  await desktop.reload()
  await idle(desktop)
  await expect(header(desktop)).toContainText('缺卡跟进')
  await expect(last(desktop)).toContainText(day(yesterday, -1))
  await ask(desktop, '待我审批的加班')
  await expect(last(desktop)).toContainText('待你审批的加班申请')
  await desktop.reload()
  await idle(desktop)
  await expect(desktop.getByRole('button', { name: '回到考勤', exact: true })).toBeVisible()
  await ask(desktop, '回到刚才的考勤')
  await expect(last(desktop)).toContainText(day(yesterday, -1))
  await expect(last(desktop)).toContainText('缺上班卡')
  await expect(last(desktop)).toContainText('可提醒')
  await scan(desktop, '29-topics')
  const memory = (p) => p.getByRole('dialog', { name: '对话记忆' })
  await click(desktop, '对话记忆')
  await expect(memory(desktop)).toContainText(day(yesterday, -1))
  await expect(memory(desktop)).toContainText('缺上班卡')
  await expect(memory(desktop)).toContainText('加班')
  await scan(desktop, '30-memory')
  await memory(desktop).getByRole('button', { name: /^待审/ }).click()
  await idle(desktop)
  await expect(last(desktop)).toContainText('待你审批的加班申请')
  await click(desktop, '对话记忆')
  await memory(desktop).getByRole('button', { name: /^考勤/ }).click()
  await idle(desktop)
  await expect(last(desktop)).toContainText('缺上班卡')
  const saved = tableCount()
  await click(desktop, '临时对话')
  await ask(desktop, '我的申请进度')
  await expect(last(desktop)).toContainText('我发起的')
  await scan(desktop, '25-private')
  await click(desktop, '对话记忆')
  await click(desktop, '清除本次记忆')
  await click(desktop, '确认清除')
  await expect(room(desktop)).toContainText('本次记忆已清除')
  await ask(desktop, '继续')
  await expect(last(desktop)).toContainText('还没有可接续的查询')
  assert.equal(tableCount(), saved)
  await desktop.reload()
  await idle(desktop)
  await expect(header(desktop)).toContainText('缺卡跟进')
  assert.equal(tableCount(), saved)
  await input(desktop).fill('验证码为654123')
  await input(desktop).press('Enter')
  await expect(desktop.locator('.qda-notice')).toContainText('已移除')
  assert.equal(tableCount(), saved)
  // Drop the acknowledgement of a successful append. Retrying must not duplicate
  // the turn or replay the business query.
  let reads = 0
  desktop.on('request', (request) => {
    if (request.url().endsWith('/api/dispatch/query')) reads++
  })
  await desktop.route(
    '**/api/chat/thread',
    async (route) => {
      const response = await route.fetch()
      assert.equal(response.status(), 200)
      await route.abort('connectionfailed')
    },
    { times: 1 },
  )
  await ask(desktop, '近七天')
  await expect(desktop.getByRole('alert')).toContainText('未同步')
  await click(desktop, '重试同步')
  await expect(desktop.getByRole('alert')).toHaveCount(0)
  assert.equal(tableCount(), saved + 1)
  assert.equal(reads, 1)
  const separate = await login('员工', true, 320)
  await separate.locator('.qda-mini').click()
  await idle(separate)
  await expect(room(separate)).not.toContainText('缺卡跟进')
  await ask(separate, '我的申请进度')
  await expect(last(separate)).toContainText('我发起的')
  await ask(separate, '只看补卡')
  await expect(last(separate)).toContainText('补卡申请')
  await scan(separate, '26-small')
  await click(separate, '对话历史')
  await scan(separate, '27-small-rail')
  await click(separate, '关闭对话列表')
  await separate.goBack()
  await expect(separate.locator('.qda-mini')).toBeVisible()
  await separate.goForward()
  await idle(separate)
  await expect(last(separate)).toContainText('补卡申请')
  const stored = await separate.evaluate(() =>
    JSON.stringify([localStorage, sessionStorage, history.state, location.href]),
  )
  assert.doesNotMatch(stored, /我的申请进度|只看补卡|缺卡跟进|chat_threads|issuedAt|林晓雨/)
  const countBeforeClear = tableCount()
  await click(separate, '对话记忆')
  await expect(memory(separate)).toContainText('补卡')
  await scan(separate, '31-mobile-memory')
  await click(separate, '清除本次记忆')
  await scan(separate, '32-memory-check')
  await click(separate, '取消')
  await expect(memory(separate)).toContainText('补卡')
  await click(separate, '清除本次记忆')
  await click(separate, '确认清除')
  await expect(room(separate)).toContainText('本次记忆已清除')
  assert.equal(tableCount(), countBeforeClear)
  await separate.reload()
  await idle(separate)
  await expect(room(separate)).toContainText('只看补卡')
  await expect(room(separate).locator('.qda-restored')).toHaveCount(0)
  await ask(separate, '回到我的申请')
  await expect(last(separate)).toContainText('没有可恢复')
  await click(desktop, '删除对话 生产班组 · 缺卡跟进')
  await scan(desktop, '28-remove')
  await click(desktop, '取消')
  assert.equal(tableCount('chat_threads'), 3)
  await click(desktop, '删除对话 生产班组 · 缺卡跟进')
  await click(desktop, '确认删除')
  await expect(desktop.locator('.qda-hopen')).toHaveCount(1)
  await click(phone, '对话历史')
  await click(phone, '刷新对话列表')
  await expect(phone.locator('.qda-hopen')).toHaveCount(1)
  await expect(room(phone)).not.toContainText('生产班组 · 缺卡跟进')
  await click(desktop, '清空记录')
  await click(desktop, '确认清空')
  await expect(desktop.locator('.qda-hopen')).toHaveCount(0)
  assert.equal(tableCount('chat_threads'), 1)
  assert.equal(db.one('SELECT count(*) n FROM chat_threads WHERE username=?', 'staff').n, 1)
  assert.equal(tableCount('attendance_alerts'), 0)
  await desktop.goBack()
  await expect(desktop.locator('.qda-bar')).toBeVisible()
  await desktop.goForward()
  await idle(desktop)
  await expect(room(desktop)).not.toContainText('林晓雨')
  assert.deepEqual(problems, [])
  console.log(
    '通过 · ' +
      engine +
      ' 整页对话跨设备恢复、追问、历史管理、临时会话、权限隔离、预览失效、丢回包重试与前进后退 · ' +
      states +
      ' 个界面状态' +
      (axe ? '及 axe' : ''),
  )
} catch (e) {
  console.error('错误', JSON.stringify(problems).slice(0, 1500))
  for (const [i, page] of pages.entries()) {
    console.error(i, (await page.locator('body').innerText()).slice(-280))
    if (shots) await page.screenshot({ path: '.sandbox/mobile-run/memory-error' + i + '.png' })
  }
  throw e
} finally {
  await browser.close()
  app.locals.endLive()
  server.closeAllConnections()
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
