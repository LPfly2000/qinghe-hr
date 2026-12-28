// Isolated Chrome tests. Only throwaway SQLite data and a snapshot of the staged build are used.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, cpSync, rmSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import Papa from 'papaparse'
import { chromium, expect } from '@playwright/test'

const root = resolve(import.meta.dirname, '..')
const temp = mkdtempSync(join(root, '.sandbox', 'policies-run-'))
process.on('exit', () => rmSync(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 90 }))
process.env.QH_STAGE = '1'
for (const folder of ['server', 'shared', '.sandbox/stage'])
  cpSync(join(root, folder), join(temp, folder), { recursive: true })
const load = (file) => import(pathToFileURL(join(temp, file)).href)
const { connect } = await load('server/db.js')
const { createApp } = await load('server/index.js')
const db = connect(':memory:', true)
const server = createApp(db).listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch({ channel: 'chrome' })
const withAxe = process.argv.includes('--axe')
const capture = process.argv.includes('--capture')
const axePath =
  process.env.QH_AXE_PATH || join(root, '.sandbox/design-tools/node_modules/axe-core/axe.min.js')
const output = join(root, '.sandbox/policies')
if (capture) mkdirSync(output, { recursive: true })
const errors = []
let screens = 0
const btn = (p, name) => p.getByRole('button', { name, exact: true })
const click = (p, name) => btn(p, name).click()
const modal = (p) => p.locator('dialog[open]')
const title = async (p, value) => expect(modal(p).locator('header h2')).toHaveText(value)
const ready = async (p) => expect(p.locator('.policy-library .policy-row').first()).toBeVisible()
async function login(role, mobile = false) {
  const p = await browser.newPage({
    viewport: mobile ? { width: 360, height: 740 } : { width: 1440, height: 960 },
    isMobile: mobile,
    hasTouch: mobile,
  })
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('response', (r) => {
    if (r.status() >= 500) errors.push(r.status() + ' ' + r.url())
  })
  if (withAxe) await p.addInitScript({ path: axePath })
  p.setDefaultTimeout(5500)
  await p.goto(url)
  await click(p, role)
  await expect(p.locator('.qh-home')).toBeVisible()
  return p
}
async function nav(p, name) {
  const n = p.locator('nav[aria-label="主导航"]')
  if (!(await n.isVisible())) await click(p, '打开导航')
  const loaded = p.waitForResponse((r) => {
    const url = new URL(r.url())
    return (
      r.ok() &&
      (name === '制度中心'
        ? url.pathname === '/api/policies'
        : url.pathname === '/api/workspace' && url.searchParams.get('page') === name)
    )
  })
  await click(n, name)
  await loaded
  await p.locator('.loading-line').waitFor({ state: 'detached' })
  await expect(p.locator('main .work h1').first()).toHaveText(name)
  if (name === '制度中心') await ready(p)
}
async function layout(p, label) {
  const result = await p.evaluate(async () => {
    await document.fonts.ready
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    const wrong = []
    if (document.documentElement.scrollWidth > innerWidth + 1) wrong.push('页面横向溢出')
    for (const el of document.querySelectorAll(
      '.policy-ask,.policy-views,.policy-row,.policy-row-body,.policy-admin,.policy-tools,.policy-dialog,.policy-dialog .fields,.policy-dialog footer,.policy-dialog .policy-person',
    )) {
      if (!el.getClientRects().length) continue
      const rect = el.getBoundingClientRect()
      if (rect.left < -2 || rect.right > innerWidth + 2 || el.clientWidth + 2 < el.scrollWidth)
        wrong.push([el.className, rect.left, rect.right, el.clientWidth, el.scrollWidth])
    }
    return wrong
  })
  assert.deepEqual(result, [], label + ' ' + JSON.stringify(result))
}
async function inspect(p, label) {
  await p.mouse.move(1, 1)
  await layout(p, label)
  if (capture)
    await p.screenshot({
      path: join(output, label + '.png'),
      fullPage: !(await modal(p).count()),
      animations: 'disabled',
    })
  if (withAxe) {
    const result = await p.evaluate(async () => {
      const report = await window.axe.run({
        runOnly: {
          type: 'tag',
          values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'],
        },
      })
      return report.violations.map(({ id, nodes }) => [
        id,
        nodes.map(({ target, failureSummary }) => [target.join(' '), failureSummary]),
      ])
    })
    if (result.length) errors.push({ label, result })
  }
  screens++
}
async function enterQuestion(p, value) {
  await p.getByLabel('制度问题').fill(value)
  await click(p, '查找原文')
  await expect(p.locator('.policy-answers')).toBeVisible()
}
async function read(p, name) {
  await p.locator('.policy-row-body').filter({ hasText: name }).first().click()
  await title(p, '制度原文')
  await expect(modal(p).locator('.policy-content')).toBeVisible()
}
async function close(p) {
  await p.keyboard.press('Escape')
  await expect(modal(p)).toHaveCount(0)
}
async function publish(p) {
  await click(modal(p), '发布制度')
  await title(p, '核对发布范围')
  await expect(modal(p).locator('.policy-totals')).toBeVisible()
  await modal(p).getByLabel('我已核对正文、时间和发布范围').check()
  await click(modal(p), '确认发布')
  await expect(modal(p)).toHaveCount(0)
  await ready(p)
}
const name = '设备借用与保管'
const longTitle = '设备借用与保管 · 拓展部门管理规则及人员交接安排'.repeat(3)
try {
  const a = await login('管理员')
  const s = await login('员工', true)
  await nav(a, '制度中心')
  await inspect(a, '01-管理员页')
  for (const width of [320, 360, 390, 560, 700, 701, 768, 900, 901, 1024, 1250, 1440]) {
    await a.setViewportSize({ width, height: width < 600 ? 740 : 960 })
    await layout(a, '管理员页 ' + width)
  }
  await nav(s, '智能助手')
  await click(s, '查制度')
  await expect(s.getByLabel('制度问题')).toBeFocused()
  await ready(s)
  await inspect(s, '02-员工手机页')
  await enterQuestion(s, '如何在火星开设仓库？')
  await expect(s.locator('.policy-answers')).toContainText('服务台')
  await inspect(s, '03-检索无结果')
  await click(s, '联系员工服务台')
  await expect(s.locator('.work h1')).toHaveText('员工服务')
  await nav(s, '制度中心')
  await enterQuestion(s, '我忘了打卡怎么办？')
  await expect(s.locator('.policy-answers q').first()).toContainText('补卡申请')
  await inspect(s, '04-制度出处')
  await s.locator('.policy-answers>button').first().click()
  await title(s, '制度原文')
  await expect(modal(s).locator('mark')).toContainText('补卡申请')
  await expect(btn(modal(s), '确认已读')).toBeDisabled()
  await inspect(s, '05-原文高亮')
  await close(s)
  console.log('通过 · 智能助手入口、自然问题查证、原文定位、未命中联系服务台')
  await click(a, '新建制度')
  await title(a, '新建制度')
  await expect(btn(modal(a), '保存草稿')).toBeDisabled()
  await modal(a).getByLabel('制度标题').fill(longTitle)
  await modal(a).getByLabel('制度分类').fill('资产管理')
  await modal(a).getByLabel('发布范围').selectOption('departments')
  await modal(a).getByLabel('生产部', { exact: true }).check()
  await modal(a).getByLabel('摘要或修订说明', { exact: false }).fill('领用设备前先登记编号')
  await modal(a)
    .getByLabel('制度正文')
    .fill('借用电动工具前，请核对设备编号和领用人。\n将设备归还记录交由班组负责人保存。')
  await inspect(a, '06-草稿编辑')
  await click(modal(a), '预览排版')
  await expect(modal(a).locator('article')).toContainText('电动工具')
  await click(modal(a), '继续撰写')
  await a.setViewportSize({ width: 320, height: 720 })
  await inspect(a, '07-手机编辑')
  await a.keyboard.press('Escape')
  await expect(btn(modal(a), '放弃修改')).toBeVisible()
  await click(modal(a), '继续编辑')
  await click(modal(a), '保存草稿')
  await title(a, '制度原文')
  await expect(modal(a).locator('.policy-content')).toContainText('归还记录')
  await inspect(a, '08-长标题')
  await close(a)
  await a.setViewportSize({ width: 1440, height: 960 })
  await click(a, '编辑草稿 ' + longTitle)
  await title(a, '编辑草稿')
  await modal(a).getByLabel('制度标题').fill(name)
  await click(modal(a), '保存草稿')
  await expect(modal(a).locator('.policy-title h3')).toHaveText(name)
  await click(modal(a), '发布制度')
  await title(a, '核对发布范围')
  await expect(btn(modal(a), '确认发布')).toBeDisabled()
  await expect(modal(a).locator('.policy-totals')).toContainText('可收消息2')
  await inspect(a, '09-发布核对')
  await modal(a).getByLabel('我已核对正文、时间和发布范围').check()
  await click(modal(a), '确认发布')
  await expect(modal(a)).toHaveCount(0)
  await click(a, '查看回执 ' + name)
  await title(a, '阅读回执')
  const lookup = modal(a).getByLabel('搜索回执')
  await lookup.fill('QH0012')
  await modal(a).getByLabel('选择 林晓雨 QH0012').check()
  await click(modal(a), '提醒已选 1 人')
  await inspect(a, '10-批量提醒')
  await a.setViewportSize({ width: 360, height: 740 })
  await inspect(a, '10a-手机提醒')
  await a.setViewportSize({ width: 1440, height: 960 })
  await click(modal(a), '确认发送')
  await expect(modal(a).locator('.policy-person').filter({ hasText: '林晓雨' })).toContainText('今日已提醒')
  await close(a)
  console.log('通过 · 定向草稿、放弃提示、窄屏长标题、发布核对、筛选和按人提醒')
  await nav(s, '消息中心')
  await click(s, '制度阅读提醒')
  await title(s, '制度原文')
  await expect(modal(s).locator('.policy-title')).toContainText(name)
  await expect(btn(modal(s), '查看回执')).toHaveCount(0)
  await modal(s).getByLabel('我已阅读第 1 版全文').check()
  await click(modal(s), '确认已读')
  await expect(modal(s)).toHaveCount(0)
  await ready(s)
  await expect(s.locator('.policy-row').filter({ hasText: name })).toContainText('已确认')
  await nav(a, '制度中心')
  await click(a, '查看回执 ' + name)
  await modal(a).getByLabel('回执状态').selectOption('confirmed')
  await expect(modal(a).locator('.policy-person')).toHaveCount(1)
  const download = a.waitForEvent('download')
  await click(modal(a), '导出筛选名单')
  const rows = Papa.parse(readFileSync(await (await download).path(), 'utf8'), { header: true }).data
  assert.equal(rows.length, 1)
  assert.equal(rows[0].工号, 'QH0012')
  assert.equal(rows[0].确认状态, '已确认')
  await inspect(a, '11-已确认名单')
  await close(a)
  console.log('通过 · 消息定位、阅读确认、回执筛选与导出文件逐列核对')
  const m = await login('部门主管')
  await nav(m, '制度中心')
  await expect(btn(m, '新建制度')).toHaveCount(0)
  await read(m, name)
  await expect(btn(modal(m), '修订新版')).toHaveCount(0)
  await close(m)
  await read(a, name)
  await click(modal(a), '修订新版')
  await title(a, '修订新版')
  await modal(a).getByLabel('制度正文').fill('设备借用新规\n借用电动工具前，请通过设备台账登记编号。')
  await click(modal(a), '保存草稿')
  await expect(modal(a).locator('.policy-meta')).toContainText('第 2 版')
  await publish(a)
  await nav(s, '制度中心')
  await expect(s.locator('.policy-row').filter({ hasText: name })).toContainText('待确认')
  await enterQuestion(s, '电动工具')
  await expect(s.locator('.policy-answers')).toContainText('设备台账')
  await expect(s.locator('.policy-answers')).not.toContainText('归还记录')
  await read(a, name)
  await click(modal(a), '版本记录')
  await expect(modal(a).locator('.policy-history')).toContainText('已替代')
  await click(modal(a), '与第 1 版对比')
  await expect(modal(a).locator('.policy-diff-text')).toContainText('归还记录')
  await expect(modal(a).locator('.policy-diff-text')).toContainText('设备台账')
  await inspect(a, '12-历史版本')
  await a.setViewportSize({ width: 320, height: 720 })
  await inspect(a, '12a-手机版本对比')
  await a.setViewportSize({ width: 1440, height: 960 })
  await click(modal(a), '返回原文')
  await click(modal(a), '撤回制度')
  await modal(a).getByLabel('撤回原因').fill('等待正式核对')
  await click(modal(a), '确认撤回')
  await expect(modal(a)).toHaveCount(0)
  await expect(a.locator('.policy-row').filter({ hasText: name })).toHaveCount(2)
  await nav(s, '制度中心')
  await enterQuestion(s, '电动工具')
  await expect(s.locator('.policy-answers')).toContainText('未找到')
  await expect(s.locator('.policy-row').filter({ hasText: name })).toHaveCount(0)
  console.log('通过 · 主管只读、版次替代、重签要求、历史版本、撤回后不可检索')
  if (errors.length) console.error(JSON.stringify(errors, null, 2))
  assert.deepEqual(errors, [])
  console.log('通过 · ' + screens + ' 个状态布局' + (withAxe ? '与 axe-core 检查' : ''))
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
