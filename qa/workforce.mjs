// Isolated Chrome tests. Only throwaway SQLite data and a snapshot of the staged build are used.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, cpSync, rmSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import Papa from 'papaparse'
import { chromium, expect } from '@playwright/test'

const root = resolve(import.meta.dirname, '..')
const temp = mkdtempSync(join(root, '.sandbox', 'workforce-run-'))
process.on('exit', () => rmSync(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 90 }))
process.env.QH_STAGE = '1'
for (const folder of ['server', 'shared', '.sandbox/stage'])
  cpSync(join(root, folder), join(temp, folder), { recursive: true })
const load = (file) => import(pathToFileURL(join(temp, file)).href)
const { connect, now, day } = await load('server/db.js')
const { monthlyReport } = await load('server/closing.js')
const { createApp } = await load('server/index.js')
const db = connect(':memory:', true)
const server = createApp(db).listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch({ channel: 'chrome' })
const withAxe = process.argv.includes('--axe')
const capture = process.argv.includes('--capture')
const axePath =
  process.env.QH_AXE_PATH || join(root, 'node_modules/axe-core/axe.min.js')
const output = join(root, '.sandbox/workforce')
if (capture) mkdirSync(output, { recursive: true })
const errors = []
let screens = 0
const btn = (p, name) => p.getByRole('button', { name, exact: true })
const click = (p, name) => btn(p, name).click()
const modal = (p) => p.locator('dialog[open]')
const title = async (p, value) => expect(modal(p).locator('header h2')).toHaveText(value)
const ready = async (p, count = 6) => {
  await expect(p.locator('.wf-table tbody tr')).toHaveCount(count)
  await expect(p.locator('.wf-status')).toContainText(/个月已锁定|尚无锁月快照/)
  await expect(btn(p, '导出趋势')).toBeEnabled()
}
async function login(role, mobile = false) {
  const context = await browser.newContext({
    viewport: mobile ? { width: 360, height: 740 } : { width: 1440, height: 960 },
    isMobile: mobile,
    hasTouch: mobile,
  })
  const p = await context.newPage()
  p.on('pageerror', (e) => errors.push(e.stack || e.message))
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
  const loaded = p.waitForResponse(
    (r) =>
      r.ok() && r.url().includes('/api/workspace?') && new URL(r.url()).searchParams.get('page') === name,
  )
  await click(n, name)
  await loaded
  await p.locator('.loading-line').waitFor({ state: 'detached' })
  await expect(p.locator('main .work h1').first()).toHaveText(name)
}
async function layout(p, label) {
  const result = await p.evaluate(async () => {
    await document.fonts.ready
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    const wrong = []
    if (document.documentElement.scrollWidth > innerWidth + 1) wrong.push('页面横向溢出')
    for (const el of document.querySelectorAll(
      '.wf-cards,.wf-cards summary,.wf-method,.wf-toolbar,.wf-filters,.wf-status,.wf-kpis,.wf-kpis button,.wf-kpis strong,.wf-head,.wf-observation,.wf-detail,.wf-chart,.wf-chart-empty,.wf-error,.wf-dialog,.wf-dialog .fields,.wf-dialog footer,.wf-options,.wf-method,.wf-view-list,.wf-fields',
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

const month = now().slice(0, 7)
const previous = day(month + '-01', -1).slice(0, 7)
const before = (m, n) =>
  new Date(Date.UTC(Number(m.slice(0, 4)), Number(m.slice(5)) - 1 - n, 1)).toISOString().slice(0, 7)
const months = (n, end = month) => Array.from({ length: n }, (_, i) => before(end, n - 1 - i))
const totals = (list, key) => list.reduce((n, r) => n + r[key], 0)
const source = (m, dept = '') =>
  monthlyReport(db, { role: 'admin' }, m, { byUnit: true }).rows.filter(
    (r) => !dept || r.departmentId === dept,
  )
const monthFilter = (p) => p.locator('.wf-filters input[type="month"]')
const unitFilter = (p) => p.locator('.wf-filters select')
const graphFilter = (p) => p.getByLabel('趋势指标')
const plot = (p) => p.locator('.wf-track [aria-pressed="true"]')
const active = (p) => p.locator('.wf-month-step strong')
async function csv(p, button) {
  const pending = p.waitForEvent('download')
  await click(p, button)
  const item = await pending
  const result = Papa.parse(readFileSync(await item.path(), 'utf8').replace(/^\ufeff/, ''), {
    skipEmptyLines: true,
  })
  assert.deepEqual(result.errors, [])
  return { rows: result.data, name: item.suggestedFilename() }
}
async function selectedVisible(p) {
  await expect
    .poll(async () =>
      plot(p).evaluate((el) => {
        const rect = el.getBoundingClientRect(),
          container = el.closest('.wf-scroll').getBoundingClientRect()
        return rect.left >= container.left - 1 && rect.right <= container.right + 1
      }),
    )
    .toBe(true)
}

try {
  const a = await login('管理员')
  await nav(a, '人力报表')
  await expect(a.locator('.plots')).toContainText('生产部')
  await inspect(a, '01-月度汇总')
  const monthly = await csv(a, '导出报表')
  assert.equal(monthly.name, '人力报表' + month + '.csv')
  assert.deepEqual(monthly.rows[0], [
    '部门',
    '期内在职',
    '在职试用',
    '入职',
    '离职',
    '到岗率',
    '晋升',
    '工时',
    '批准加班（时）',
    '迟到',
    '早退',
    '缺卡',
    '请假（天）',
    '已发工资单',
    '已发布金额',
  ])
  await a.getByLabel('报表月份').fill(previous)
  await expect(a.locator('.workhead p')).toContainText('月末任职')
  const review = await a.request.get(url + '/api/closing?month=' + previous)
  const preview = await review.json()
  const locked = await a.request.post(url + '/api/closing', {
    headers: { Origin: url, 'X-QH-Context': review.headers()['x-qh-context'] },
    data: {
      month: previous,
      lock: true,
      acknowledge: true,
      reason: '核验趋势中的月结快照',
      token: preview.token,
    },
  })
  assert.equal(locked.status(), 200)
  const staleDownloads = []
  const remember = (item) => staleDownloads.push(item.suggestedFilename())
  a.on('download', remember)
  await click(a, '导出报表')
  await expect(a.locator('.notice')).toContainText('月报或查看范围已更新')
  await expect(a.locator('.workhead p')).toContainText('已锁月')
  assert.deepEqual(staleDownloads, [])
  a.off('download', remember)
  await a.getByLabel('报表月份').fill(month)
  await expect(a.locator('.workhead p')).toContainText('当前部门')
  const requests = []
  a.on('request', (r) => {
    const url = new URL(r.url())
    if (url.pathname === '/api/workforce/month') requests.push(url.searchParams.get('month'))
  })
  await click(a, '经营趋势')
  await ready(a)
  assert.deepEqual(requests, [...months(6)].reverse())
  await expect(a.locator('.wf-table tr').filter({ hasText: previous })).toContainText('锁月快照')
  await click(a, '上一个趋势月')
  await click(a, '计算依据')
  await expect(modal(a)).toContainText('锁月快照')
  await modal(a).locator('.wf-breakdown summary').click()
  await expect(modal(a).locator('.wf-breakdown>div')).toHaveCount(6)
  await inspect(a, '02a-锁定部门拆分')
  await click(modal(a), '查看趋势 · 生产部')
  await expect(unitFilter(a)).toHaveValue('d2')
  await expect(active(a)).toHaveText(previous)
  assert.equal(requests.length, 6, '切换部门无需重发月份查询')
  await unitFilter(a).selectOption('')
  const six = months(6).flatMap((m) => source(m))
  const expected =
    (Math.round((1000 * totals(six, 'present')) / totals(six, 'scheduled')) / 10).toFixed(1) + '%'
  await expect(a.locator('.wf-kpis button').nth(2).locator('strong')).toHaveText(expected)
  await expect(a.locator('.wf-kpis button').first().locator('strong')).toHaveText(
    String(totals(source(month), 'head')),
  )
  await inspect(a, '02-经营趋势')
  await click(a, '12 个月')
  await ready(a, 12)
  assert.equal(requests.length, 13, '扩展时间段时只补齐缺失历史月，并重查当前月')
  await graphFilter(a).selectOption('moves')
  await inspect(a, '03-全公司入离职')
  await a.setViewportSize({ width: 360, height: 740 })
  await selectedVisible(a)
  await inspect(a, '04-手机入离职')
  await a.setViewportSize({ width: 320, height: 680 })
  await selectedVisible(a)
  await inspect(a, '05-窄屏入离职')
  await click(a, '选择列')
  await inspect(a, '06-窄屏列')
  await click(modal(a), '取消')
  await click(a, '我的视图')
  await inspect(a, '07-窄屏视图')
  await click(modal(a), '保存为新视图')
  await inspect(a, '08-窄屏新建视图')
  await click(modal(a), '取消')
  await a.keyboard.press('Escape')
  await click(a, '计算依据')
  await inspect(a, '09-窄屏计算依据')

  await modal(a).locator('.wf-method').focus()
  await a.keyboard.press('End')
  await expect
    .poll(() =>
      modal(a)
        .locator('.fields')
        .evaluate((el) => el.scrollTop),
    )
    .toBeGreaterThan(0)
  await a.keyboard.press('Escape')
  await a.setViewportSize({ width: 1366, height: 840 })
  await click(a, '3 个月')
  await ready(a, 3)
  await unitFilter(a).selectOption('d2')
  await graphFilter(a).selectOption('rate')
  await expect(active(a)).toHaveText(month)
  await plot(a).focus()
  await a.keyboard.press('ArrowLeft')
  await expect(active(a)).toHaveText(previous)
  await expect(plot(a)).toBeFocused()
  await inspect(a, '10-部门到岗率')
  await click(a, '计算依据')
  await title(a, previous + ' 计算依据')
  await expect(modal(a)).toContainText('签到总人日除以应到总人日')
  await expect(modal(a)).toContainText('已发布工资')
  await inspect(a, '11-部门计算依据')
  await a.keyboard.press('Escape')
  await plot(a).focus()
  await a.keyboard.press('Home')
  await expect(active(a)).toHaveText(before(month, 2))
  await a.keyboard.press('End')
  await expect(active(a)).toHaveText(month)
  await graphFilter(a).selectOption('netFen')
  await inspect(a, '12-部门已发布工资')
  await a.route(
    '**/api/workforce/month?*',
    async (route) => {
      const response = await route.fetch()
      const json = await response.json()
      const row = json.rows.find((x) => x.departmentId === 'd2')
      row.missing++
      row.anomalies++
      await route.fulfill({ response, json })
    },
    { times: 1 },
  )
  await click(a, '导出趋势')
  await expect(a.locator('.wf-error')).toContainText('班次状态已变化')
  await expect(a.locator('.notice')).toContainText('未导出文件')
  await expect(btn(a, '导出趋势')).toBeDisabled()
  await click(a, '重新加载')
  await ready(a, 3)
  await click(a, '选择列')
  await click(modal(a), '清空')
  await expect(btn(modal(a), '应用 0 列')).toBeDisabled()
  for (const name of ['已发布工资', '到岗率', '工时', '入职'])
    await modal(a).getByRole('checkbox', { name, exact: true }).check()
  await inspect(a, '13-明细列顺序')
  await click(modal(a), '应用 4 列')
  const chosen = await csv(a, '导出趋势')
  assert.ok(chosen.name.startsWith('人力经营趋势_'))
  assert.equal(chosen.rows.length, 4)
  assert.deepEqual(chosen.rows[0].slice(0, 8), [
    '月份',
    '当前范围',
    '归集部门名',
    '已发布工资（元）',
    '到岗率（%）',
    '工时（小时）',
    '入职（人）',
    '到岗依据（签到 / 应到人日）',
  ])
  for (const row of chosen.rows.slice(1)) {
    const [m, unit, name, pay, rate, hours, onboard, basis] = row
    assert.equal(unit, '生产部')
    assert.equal(name, '生产部')
    const [raw] = source(m, 'd2')
    assert.equal(pay, raw.paid ? (raw.netFen / 100).toFixed(2) : '')
    assert.equal(
      rate,
      raw.scheduled ? (Math.round((1000 * raw.present) / raw.scheduled) / 10).toFixed(1) : '',
    )
    assert.equal(hours, raw.recorded ? (raw.minutes / 60).toFixed(2) : '')
    assert.equal(onboard, String(raw.new))
    assert.equal(basis, raw.scheduled ? '签到 ' + raw.present + ' / 应到 ' + raw.scheduled : '')
  }
  console.log('通过 · 原始月报导出、逐月复用、键盘图表、加权到岗率、工资分转元和自选列')
  await click(a, '我的视图')
  await click(modal(a), '保存为新视图')
  await modal(a).getByLabel('视图名称').fill('生产月会')
  await click(modal(a), '保存')
  await expect(modal(a)).toHaveCount(0)
  await ready(a, 3)
  const stored = db.one("SELECT * FROM workforce_views WHERE name='生产月会'")
  assert.deepEqual(JSON.parse(stored.options), {
    span: 3,
    departmentId: 'd2',
    metric: 'netFen',
    columns: ['netFen', 'rate', 'minutes', 'new'],
  })
  const browserStore = await a.evaluate(() => JSON.stringify([localStorage, sessionStorage]))
  assert.doesNotMatch(browserStore, /生产月会|netFen|overtime100|workforce/)
  await unitFilter(a).selectOption('')
  await graphFilter(a).selectOption('head')
  await monthFilter(a).fill(previous)
  await click(a, '6 个月')
  await ready(a)
  await click(a, '我的视图')
  await expect(modal(a)).toContainText('生产月会')
  await inspect(a, '14-视图管理')
  await click(modal(a), '套用')
  await ready(a, 3)
  await expect(unitFilter(a)).toHaveValue('d2')
  await expect(monthFilter(a)).toHaveValue(previous)
  await expect(graphFilter(a)).toHaveValue('netFen')
  await graphFilter(a).selectOption('head')
  await click(a, '我的视图')
  await click(modal(a), '更新')
  db.run('UPDATE workforce_views SET version=version+1 WHERE id=?', stored.id)
  await click(modal(a), '确认更新')
  await expect(modal(a).getByRole('alert')).toContainText('视图已更新')
  await click(modal(a), '取消')
  await click(modal(a), '更新')
  await modal(a).getByLabel('视图名称').fill('生产主管月会')
  await click(modal(a), '确认更新')
  await expect(modal(a)).toHaveCount(0)
  await ready(a, 3)
  const updated = db.byId('workforce_views', stored.id)
  assert.equal(updated.name, '生产主管月会')
  assert.equal(updated.version, 3)
  assert.equal(JSON.parse(updated.options).metric, 'head')
  await click(a, '我的视图')
  await click(modal(a), '删除')
  await click(modal(a), '确认删除')
  await expect(modal(a)).toHaveCount(0)
  assert.equal(db.one('SELECT count(*) AS n FROM workforce_views').n, 0)
  await ready(a, 3)
  await click(a, '查看月报')
  await expect(a.getByLabel('报表月份')).toHaveValue(previous)
  await expect(a.locator('.plots')).toContainText('生产部')
  await click(a, '经营趋势')
  await ready(a, 3)
  await expect(unitFilter(a)).toHaveValue('d2')
  await expect(monthFilter(a)).toHaveValue(previous)
  console.log('通过 · 个人视图保存、套用、并发保护、更新、删除、月报钻取与浏览器存储检查')

  // Simulate a slow background request during deliberate version conflicts.
  // Otherwise live refresh can finish before we exercise the manual reload path.
  await a.evaluate(() => {
    const send = window.fetch
    const held = new Promise((resolve) => {
      window.releaseCheck = () => {
        window.fetch = send
        delete window.releaseCheck
        resolve()
      }
    })
    window.fetch = async (...args) => {
      const response = await send(...args)
      if (new URL(response.url).pathname === '/api/check') await held
      return response
    }
  })
  await Promise.all([
    a.waitForResponse((r) => new URL(r.url()).pathname === '/api/check' && r.ok()),
    a.evaluate(() => window.dispatchEvent(new Event('focus'))),
  ])
  const downloads = []
  a.on('download', (d) => downloads.push(d.suggestedFilename()))
  db.log('自动核对', '测试版本', '日志本身不改变报表数据')
  const available=await csv(a,'导出趋势')
  assert.ok(available.rows.length>1)
  assert.equal(downloads.length,1)
  downloads.length=0
  assert.equal(db.run("UPDATE employees SET position='临时生产核算员' WHERE id='e12'").changes,1)
  await click(a, '导出趋势')
  await expect(a.locator('.wf-error')).toContainText('数据或权限已更新')
  await expect(btn(a, '导出趋势')).toBeDisabled()
  assert.deepEqual(downloads, [])
  await inspect(a, '15-导出冲突')
  await click(a, '重新加载')
  await ready(a, 3)
  const abortOnce = (route) => route.abort('internetdisconnected')
  await a.route('**/api/workforce/month?*', abortOnce, { times: 1 })
  await monthFilter(a).fill(month)
  await expect(a.locator('.wf-error')).toContainText('连接失败')
  await expect(btn(a, '导出趋势')).toBeDisabled()
  await click(a, '重新加载')
  await ready(a, 3)
  let started, release
  const suspended = new Promise((resolve) => {
    started = resolve
  })
  const waiting = new Promise((resolve) => {
    release = resolve
  })
  const trap = async (route) => {
    if (new URL(route.request().url()).searchParams.get('month') === '2016-12') {
      started()
      await waiting
    }
    await route.continue().catch(() => {})
  }
  await a.route('**/api/workforce/month?*', trap)
  await monthFilter(a).fill('2016-12')
  try {
    await Promise.race([
      suspended,
      a.waitForTimeout(3200).then(() => {
        throw Error('没有触发月份请求')
      }),
    ])
    await expect(btn(a, '导出趋势')).toBeDisabled()
    await monthFilter(a).fill(month)
  } finally {
    release()
  }
  await ready(a, 3)
  await a.unroute('**/api/workforce/month?*', trap)
  assert.deepEqual(
    requests.filter((key) => key.startsWith('2016-')),
    ['2016-12'],
  )
  await expect(active(a)).toHaveText(month)
  let firstLoaded
  const firstMonth = new Promise((resolve) => {
    firstLoaded = resolve
  })
  let discard
  const resume = new Promise((resolve) => {
    discard = resolve
  })
  const versionChange = async (route) => {
    if (new URL(route.request().url()).searchParams.get('month') === '2015-11') {
      firstLoaded()
      await resume
      assert.equal(db.run("UPDATE employees SET position='生产检验员' WHERE id='e12'").changes,1)
    }
    await route.continue()
  }
  await a.route('**/api/workforce/month?*', versionChange)
  await monthFilter(a).fill('2015-12')
  try {
    await Promise.race([
      firstMonth,
      a.waitForTimeout(3200).then(() => {
        throw Error('没有按月读取')
      }),
    ])
    await expect(a.locator('.wf-status')).toContainText('1 / 3')
    await expect(btn(a, '导出趋势')).toBeDisabled()
    await inspect(a, '16-逐月加载')
  } finally {
    discard()
  }
  await expect(a.locator('.wf-error')).toContainText('数据或权限已更新')
  await expect(a.locator('.wf-status')).toContainText('0 / 3')
  await expect(btn(a, '导出趋势')).toBeDisabled()
  await a.unroute('**/api/workforce/month?*', versionChange)
  await click(a, '重新加载')
  await expect(a.locator('.wf-note')).toContainText('没有匹配的记录')
  await expect(a.locator('.wf-chart-empty')).toBeVisible()
  await expect(btn(a, '导出趋势')).toBeDisabled()
  await inspect(a, '17-无记录')
  await monthFilter(a).fill(month)
  await ready(a, 3)
  db.run("UPDATE departments SET name='=1+1' WHERE id='d3'")
  await click(a, '刷新数据')
  await expect(unitFilter(a).locator('option[value="d3"]')).toContainText('=1+1')
  await ready(a, 3)
  await unitFilter(a).selectOption('d3')
  const escaped = await csv(a, '导出趋势')
  assert.equal(escaped.rows[1][1], "'=1+1", 'CSV 中的部门名作为普通文本导出')
  await graphFilter(a).selectOption('netFen')
  await expect(a.locator('.wf-kpis')).toContainText('¥')
  // Exercise both update orders. Keep the background check pending on this tab
  // so export and the manual retry finish before the live refresh can unmount them.
  const liveTab = await a.context().newPage()
  await liveTab.goto(url)
  await expect(liveTab.locator('.qh-home')).toBeVisible()
  await nav(liveTab, '人力报表')
  await click(liveTab, '经营趋势')
  await ready(liveTab)
  await graphFilter(liveTab).selectOption('netFen')
  await expect(liveTab.locator('.wf-kpis')).toContainText('¥')
  try {
    await a.bringToFront()
    db.run("UPDATE accounts SET role='manager' WHERE username='admin'")
    await click(a, '导出趋势')
    await expect(a.locator('.wf-error')).toContainText('数据或权限已更新')
    await expect(a.locator('.wf-kpis')).not.toContainText('¥')
    await expect(a.locator('.wf-table tbody')).not.toContainText('¥')
    await expect(btn(a, '计算依据')).toBeDisabled()
    await click(a, '重新加载')
    await expect(a.locator('.qh-home')).toBeVisible()
  } finally {
    await a.evaluate(() => window.releaseCheck())
  }
  // A second tab must also recover without a click when it regains focus.
  await liveTab.bringToFront()
  await liveTab.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(liveTab.locator('.qh-home')).toBeVisible()
  await expect(liveTab.locator('.wf-report')).toHaveCount(0)
  await expect(btn(liveTab.locator('nav'), '月结管理')).toHaveCount(0)
  await liveTab.close()
  await a.bringToFront()
  // Identity changes invalidate navigation, open editors, and previous filters.
  await expect(a.locator('header').getByText('工作台',{exact:true}).first()).toBeVisible()
  await expect(btn(a.locator('nav'),'月结管理')).toHaveCount(0)
  await expect(a.locator('.wf-report')).toHaveCount(0)
  await nav(a, '人力报表')
  await expect(a.locator('.plots')).toContainText('人事行政部')
  await click(a, '经营趋势')
  await ready(a)
  await expect(a.locator('.wf-report')).not.toContainText(/工资|已发工资单|已发布金额|生产部/)
  await expect(a.locator('.wf-filters')).toContainText('人事行政部')
  await inspect(a, '17a-管理员降权后')
  console.log('通过 · 导出版本冲突、中途断网重试、取消旧区间、混合版本阻止导出、空状态和 CSV 公式保护')
  await a.context().close()
  const m = await login('部门主管', true)
  await nav(m, '人力报表')
  await click(m, '经营趋势')
  await ready(m)
  await expect(unitFilter(m)).toHaveCount(0)
  await expect(m.locator('.wf-filters')).toContainText('生产部')
  await expect(m.locator('.wf-report')).not.toContainText(/工资|已发工资单|已发布金额|人事行政部/)
  await click(m, '12 个月')
  await ready(m, 12)
  await graphFilter(m).selectOption('anomalies')
  await selectedVisible(m)
  if (source(previous, 'd2')[0]?.recorded)
    await expect(m.locator('.wf-observation')).toContainText('本月未结束，暂不与整月比较')
  await inspect(m, '18-主管手机异常趋势')
  await click(m, '上一个趋势月')
  await expect(active(m)).toHaveText(previous)
  await expect(m.locator('.wf-cards details[open]')).toHaveCount(1)
  const card = m.locator('.wf-cards details').nth(1)
  await card.locator('summary').click()
  await click(card, '核对口径')
  await title(m, previous + ' 计算依据')
  await expect(modal(m)).not.toContainText(/工资|人事行政部/)
  await expect(modal(m)).toContainText('人员调动')
  await expect(modal(m)).toContainText('锁月快照')
  await expect(modal(m).locator('.wf-breakdown')).toHaveCount(0)
  await inspect(m, '19-主管计算依据')
  await m.keyboard.press('Escape')
  await click(m, '选择列')
  await expect(modal(m)).not.toContainText(/工资|已发工资单|薪酬/)
  await click(modal(m), '全选')
  await click(modal(m), '应用 17 列')
  await click(m, '我的视图')
  await click(modal(m), '保存为新视图')
  await modal(m).getByLabel('视图名称').fill('部门季度分析')
  await click(modal(m), '保存')
  await expect(modal(m)).toHaveCount(0)
  await ready(m, 12)
  const personal = db.one("SELECT * FROM workforce_views WHERE name='部门季度分析'")
  assert.equal(personal.owner, 'e11')
  assert.equal(personal.scope, 'd2')
  const restricted = await csv(m, '导出趋势')
  assert.equal(restricted.rows.length, 13)
  assert.doesNotMatch(JSON.stringify(restricted.rows), /工资|netFen|已发布金额|人事行政部|林晓雨/)
  assert.ok(restricted.rows.slice(1).every((r) => r[1] === '生产部'))
  await m.setViewportSize({ width: 768, height: 950 })
  await inspect(m, '20-主管平板全列')
  const employee = await login('员工', true)
  await click(employee, '打开导航')
  await expect(btn(employee.locator('nav'), '人力报表')).toHaveCount(0)
  console.log('通过 · 主管移动端、平板、列选择、视图、工资隔离与员工隐藏报表入口')
  if (errors.length) console.error(JSON.stringify(errors, null, 2))
  assert.deepEqual(errors, [])
  console.log('通过 · ' + screens + ' 个状态布局' + (withAxe ? '与 axe-core 检查' : ''))
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
