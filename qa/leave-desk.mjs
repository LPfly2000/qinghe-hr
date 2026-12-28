import { expect, chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { connect, now, day } from '../server/db.js'
import { createApp } from '../server/index.js'
assert(process.env.QH_STAGE === '1' && existsSync('.sandbox/stage/index.html'))
const db = connect(':memory:', true),
  server = createApp(db).listen(0, '127.0.0.1')
await once(server, 'listening')
const browser = await chromium.launch({ channel: 'chrome' })
const errors = []
const btn = (p, name) => p.getByRole('button', { name, exact: true })
const click = (p, name) => btn(p, name).first().click()
const label = (p, name) => p.getByLabel(name, { exact: true })
const dialog = (p) => p.locator('dialog')
const row = (p, code) => p.locator('tbody tr').filter({ hasText: code }).first()
async function nav(p, name) {
  if (p.viewportSize().width < 800) await click(p, '打开导航')
  await p.locator('nav').getByText(name, { exact: true }).first().click()
  await expect(p.locator('h1')).toHaveText(name)
}
async function login(role, width = 1360) {
  const p = await browser.newPage({ viewport: { width, height: 820 } })
  if (process.argv.includes('--axe'))
    await p.addInitScript({
      path: process.env.QH_AXE_PATH || '.sandbox/design-tools/node_modules/axe-core/axe.min.js',
    })
  p.on('dialog', (d) => d.accept())
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/api/leave-desk')) errors.push(r.status() + ' ' + r.url())
  })
  p.setDefaultTimeout(5500)
  await p.goto('http://127.0.0.1:' + server.address().port)
  await click(p, role)
  await nav(p, '业务应用')
  await p.locator('[data-qh-app="leave"]').click()
  await expect(p.locator('h1')).toHaveText('假期余额')
  return p
}
async function width(p) {
  const result = await p.evaluate(() =>
    [
      document.documentElement,
      ...document.querySelectorAll(
        '.ld,.ld-top,.ld-tabs,.ld-figures,.ld-context,.ld-pick,.ld-block,.ld-import,.ld-fields,.ld-filter,.ld-ready',
      ),
    ]
      .filter((x) => x.scrollWidth > x.clientWidth + 1)
      .map((x) => [x.className, x.scrollWidth, x.clientWidth]),
  )
  assert.deepEqual(result, [])
  if (process.argv.includes('--axe')) {
    const issues = await p.evaluate(async () => {
      const where = document.querySelector('dialog[open]') || document.querySelector('.ld')
      const { violations } = await window.axe.run(where, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
      })
      return violations.map((x) => [x.id, x.nodes[0]?.failureSummary, x.nodes[0]?.target])
    })
    assert.deepEqual(issues, [])
  }
}
const close = async (p) => expect(dialog(p)).toHaveCount(0)
const today = now().slice(0, 10),
  due = day(today, 120),
  later = day(today, 210),
  future = day(today, 320)
const title = '车间轮休额度'
async function capture(p, name) {
  if (process.argv.includes('--capture')) await p.screenshot({ path: '.sandbox/leave-desk-' + name + '.png' })
}
async function file(p, name) {
  const [f] = await Promise.all([p.waitForEvent('download'), click(p, name)])
  return readFileSync(await f.path(), 'utf8')
}
async function grant(p, codes) {
  await click(p, '按人发放')
  await label(p, '搜索发放员工').fill('QH001')
  for (const code of codes) await label(p, '选择 ' + code).check()
  await click(p, '发放 ' + codes.length + ' 人')
  await label(p, '额度名称').fill(title)
  await label(p, '到期日（含）').fill(due)
  await label(p, '统一天数').fill('3')
}
async function commit(p, op) {
  const target = p.locator('.ld-confirm')
  await label(target, '办理依据（本人可见）').fill('根据本期使用情况统一核定')
  for (const c of await target.getByRole('checkbox').all()) await c.check()
  await width(p)
  await click(target, '确认' + op + ' 1 条')
  await expect(p.locator('.ld-ready')).toContainText('已完成' + op)
}
async function move(p, action, id, date) {
  await label(p, '批量办理').selectOption(action)
  const owner = db.byId('extensions', id)
  const employee = db.byId('employees', owner.employeeId)
  await label(p, '选择 ' + employee.code + ' ' + owner.title + ' ' + owner.due).check()
  await click(p, action + ' 1 条')
  if (date) await label(p, '新到期日（含）').fill(date)
  await click(p, '开始预检')
  await commit(p, action)
}
async function seek(p, word) {
  await p.keyboard.press('Control+k')
  await p.getByLabel('搜索内容').fill(word)
  await p.locator('.qh-results [role="option"]').filter({ hasText: '假期余额' }).first().click()
  await expect(p.locator('.ld-alert')).toContainText('QH0012')
}
async function decision(p, action) {
  await nav(p, '审批中心')
  await p.getByPlaceholder('搜索当前列表').fill('车间半班计划')
  await click(row(p, '车间半班计划'), '查看')
  const f = dialog(p)
  await f.getByLabel(action === '通过' ? /审批意见/ : /销假原因/).fill('已核实实际安排')
  await click(f, action)
  await close(p)
}
let current
try {
  const a = (current = await login('管理员'))
  await click(a, '批量发放')
  await expect(dialog(a)).toContainText('批量发放假期额度')
  await a.keyboard.press('Escape')
  await close(a)
  await grant(a, ['QH0012'])
  await a.locator('.ld-import summary').click()
  const csv = await file(a, '下载模板')
  assert.match(csv, /QH0012,林晓雨,/)
  const upload = (text) =>
    label(a, '上传额度模板').setInputFiles({
      name: '核定.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(text),
    })
  await upload(csv.trimEnd() + '5.25')
  await expect(a.locator('.ld-error')).toContainText('按半天递增')
  await upload(csv.trimEnd() + '5.5')
  await expect(label(a, 'QH0012 个别天数')).toHaveValue('5.5')
  await click(a, '开始预检')
  await expect(a.locator('.ld-figures')).toContainText('5.5 天')
  await label(a, 'QH0012 个别天数').fill('5')
  await expect(a.locator('.ld-confirm')).toHaveCount(0)
  await click(a, '重新预检')
  await commit(a, '发放')
  await grant(a, ['QH0012', 'QH0013'])
  await click(a, '开始预检')
  await expect(row(a, 'QH0012')).toContainText('已有同名')
  await width(a)
  await capture(a, 'conflict')
  await click(a, '移出 1 条冲突记录')
  await click(a, '开始预检')
  await commit(a, '发放')
  await expect(row(a, 'QH0013')).toContainText('3 天')
  await click(a, '办理批次')
  await click(a, '查看批次')
  await expect(a.locator('.ld')).toContainText('QH0013')
  await width(a)
  await click(a, '返回')
  await click(a, '返回')
  await seek(a, 'QH0012 假期余额')
  await expect(a.locator('.ld tbody tr')).toHaveCount(1)
  await click(a, '清除人员筛选')
  const id = db.one("SELECT id FROM extensions WHERE employeeId='e12' AND app='leave'").id
  const other = db.one("SELECT id FROM extensions WHERE employeeId='e13' AND app='leave'").id
  await move(a, '续期', id, later)
  await expect(row(a, 'QH0012')).toContainText(later)
  await capture(a, 'list')
  const s = (current = await login('员工', 360))
  await expect(btn(s, '按人发放')).toHaveCount(0)
  await expect(s.locator('.ld tbody tr')).toHaveCount(1)
  await click(s, '明细')
  await click(s, '额度变更')
  await expect(s.locator('.ld')).toContainText('续期')
  await width(s)
  await click(s, '批次记录')
  await expect(s.locator('.ld')).toContainText('原剩余')
  await click(s, '用此额度请假')
  const f = dialog(s)
  await expect(f.getByLabel(/假种和可用额度/)).toHaveValue('id:' + id)
  await f.getByLabel(/开始日期/).fill(day(today, 65))
  await f.getByLabel(/请假时段/).selectOption('first')
  await f.getByLabel(/申请事由/).fill('车间半班计划')
  await click(f, '提交申请')
  await close(s)
  await click(s, '请假明细')
  await expect(row(s, '前半班')).toContainText('待批 0.5 天')
  await capture(s, 'my')
  await width(s)
  const m = (current = await login('部门主管', 360))
  await expect(m.locator('.ld')).toContainText('没有匹配的假期账户')
  await expect(m.locator('.ld')).not.toContainText('林晓雨')
  await decision(m, '通过')
  current = a
  await a.setViewportSize({ width: 360, height: 800 })
  await move(a, '结转', id, future)
  await expect(row(a, 'QH0012')).toContainText('已转出 4.5 天')
  await width(a)
  await move(a, '结转', other, future)
  await move(a, '撤销结转', other)
  await width(a)
  await decision(a, '销假')
  await nav(a, '业务应用')
  await a.locator('[data-qh-app="leave"]').click()
  await expect(row(a, 'QH0012')).toContainText('销假待补转 0.5 天')
  await capture(a, 'pending')
  await move(a, '补转', id)
  await expect(row(a, 'QH0012')).toContainText('已转出 5 天')
  assert.match(await file(a, '导出名单'), /车间轮休额度/)
  assert.match(await file(a, '导出请假明细'), /已撤销/)
  await click(row(a, 'QH0012'), '明细')
  await expect(row(a, '前半班')).toContainText('不占用')
  await click(a, '转入账户 · ' + title + ' · ' + future)
  await expect(a.locator('.ld-figures')).toContainText('5 天')
  await width(a)
  current = s
  await nav(s, '消息中心')
  await click(s, '假期额度 · 补转')
  await expect(s.locator('.ld h1')).toHaveText('林晓雨 · ' + title)
  await expect(s.locator('.ld-detail-heading')).toContainText(future)
  await expect(s.locator('.ld-figures')).toContainText('5 天')
  await expect(s.locator('.ld-context')).toContainText('来源账户')
  await width(s)
  assert.deepEqual(errors, [])
  console.log('假期余额桌面与手机三角色，批量发放、续期、申请审批、结转、误转恢复、销假补转、导出通过')
} catch (error) {
  if (current) console.error((await current.locator('body').innerText()).slice(-1000), errors)
  throw error
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
