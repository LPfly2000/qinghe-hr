// Browser acceptance for login, navigation, dashboard and shortcuts. No persistent databases.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, cpSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, expect } from '@playwright/test'
// Lazy-loaded assets must survive other developers rebuilding .sandbox/stage during the sweep.
const project = resolve(import.meta.dirname, '..')
function stagedCopy() {
  const temporary = mkdtempSync(join(project, '.sandbox', 'design-run-'))
  process.once('exit', () =>
    rmSync(temporary, { recursive: true, force: true, maxRetries: 4, retryDelay: 90 }),
  )
  for (const folder of ['server', 'shared', '.sandbox/stage']) {
    cpSync(join(project, folder), join(temporary, folder), { recursive: true })
  }
  return temporary
}
const root = process.env.QH_STAGE === '1' ? stagedCopy() : project
const load = (file) => import(pathToFileURL(join(root, file)).href)
const { connect, day } = await load('server/db.js')
const { createApp } = await load('server/index.js')
const { permits } = await load('shared/pages.js')
const output = resolve(import.meta.dirname, '../.sandbox/design/verified')
const preview = process.argv.includes('--preview')
const capture = preview || process.argv.includes('--capture')
const withAxe = process.argv.includes('--axe')
const allPages = process.argv.includes('--pages')
const axePath = process.env.QH_AXE_PATH || resolve(import.meta.dirname, '../node_modules/axe-core/axe.min.js')
const scans = []
if (capture) mkdirSync(output, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome' })
const errors = [],
  contexts = [],
  servers = []
async function start(demo) {
  const db = connect(':memory:', demo, demo ? undefined : 'MockPassword-2026!')
  const server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  servers.push({ server, db })
  return { db, url: 'http://127.0.0.1:' + server.address().port }
}
const click = async (root, name) => root.getByRole('button', { name, exact: true }).click()
async function pageAt(url, mobile = false) {
  const viewport = mobile ? { width: 360, height: 740 } : { width: 1440, height: 960 }
  const ctx = await browser.newContext({ viewport, isMobile: mobile, hasTouch: mobile })
  contexts.push(ctx)
  const p = await ctx.newPage()
  if (withAxe) await p.addInitScript({ path: axePath })
  p.on('pageerror', (e) => {
    console.error('页面异常', e.message)
    errors.push(e.message)
  })
  p.on('response', (r) => {
    if (r.status() >= 500) errors.push(r.url() + ' ' + r.status())
  })
  p.setDefaultTimeout(4500)
  await p.goto(url)
  await p.locator('.qh-sign-note').waitFor()
  return p
}
async function scan(p, label) {
  if (!withAxe) return
  const result = await p.evaluate(async () => {
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    const r = await window.axe.run({
      runOnly: {
        type: 'tag',
        values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'],
      },
    })
    return r.violations.map(({ id, nodes }) => [
      id,
      nodes.map(({ target, failureSummary }) => [target.join(','), failureSummary]),
    ])
  })
  if (result.length) errors.push({ label, result })
  scans.push(label)
}
function homeStats(p) {
  return p
    .waitForResponse((r) => {
      const u = new URL(r.url())
      return r.ok() && u.pathname === '/api/workspace' && u.searchParams.get('page') === '工作台'
    })
    .then((r) => r.json())
    .then(({ stats }) => stats)
}
function verifyQueue(stats, role) {
  if (role === '员工') {
    assert.ok(!Object.hasOwn(stats, 'queueByType'))
    return
  }
  let count = 0
  for (const [type, group] of Object.entries(stats.queueByType)) {
    assert.equal(group.items.length, Math.min(group.count, 4))
    count += group.count
    for (const item of group.items) {
      assert.equal(item.type, type)
      assert.deepEqual(Object.keys(item).sort(), [
        'createdAt',
        'employeeId',
        'id',
        'route',
        'stage',
        'startDate',
        'type',
      ])
    }
  }
  assert.equal(count, stats.reviewCount)
}
async function signIn(p, role) {
  const stats = homeStats(p)
  await click(p, role)
  await expect(p.locator('.qh-home')).toBeVisible()
  const result = await stats
  verifyQueue(result, role)
  return result
}
async function shot(page, key, viewportOnly = false) {
  if (capture) {
    await page.mouse.move(1, 1)
    await page.evaluate(async () => {
      await document.fonts.ready
      await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    })
    await page.screenshot({
      path: join(output, key + '.png'),
      fullPage: !viewportOnly && !(await page.locator('dialog[open]').count()),
      animations: 'disabled',
    })
  }
}
async function openNav(p) {
  const n = p.locator('nav[aria-label="主导航"]')
  if (!(await n.isVisible())) await click(p, '打开导航')
  await n.waitFor()
  return n
}
async function navTo(p, target) {
  const nav = await openNav(p)
  await click(nav, target)
  if (target === '工作台') await expect(p.locator('.qh-home')).toBeVisible()
  else await expect(p.locator('.work h1').first()).toHaveText(target)
  const [active, highlights] = await nav.evaluate((el) => [
    [...el.querySelectorAll('[aria-current=page]')].map((b) => b.getAttribute('aria-label')),
    [...el.querySelectorAll('button[aria-label]')]
      .filter((b) => getComputedStyle(b).backgroundColor === 'rgb(238, 236, 255)')
      .map((b) => b.getAttribute('aria-label')),
  ])
  assert.deepEqual(active, [target])
  assert.deepEqual(highlights, [target])
}
async function layout(p, label) {
  const wrong = await p.evaluate(() => {
    const bad = []
    if (document.documentElement.scrollWidth > innerWidth + 1) bad.push('页面溢出')
    const selectors = [
      '.qh-top>.qh-anchor',
      '.qh-crumb',
      '.qh-crumb>strong',
      '.qh-intro p',
      '.qh-demo-tag',
      '.qh-sign-demo button',
      '.qh-sign-field',
      '.qh-task',
      '.qh-stat',
      '.qh-stat strong',
      '.qh-shortcuts button',
      '.qh-heading',
      '.qh-picker .fields',
      '.qh-nav',
    ]
    for (const node of document.querySelectorAll(selectors.join(','))) {
      const { x, width, right } = node.getBoundingClientRect()
      if (!width) continue
      if (x < -1 || right > innerWidth + 1 || node.scrollWidth > node.clientWidth + 2)
        bad.push([node.className || node.tagName, x, right, node.clientWidth, node.scrollWidth])
    }
    for (const group of document.querySelectorAll('.work :is(.tools,.buttons,.metricrow,.pager,.tabs)')) {
      if (
        group.clientWidth &&
        group.scrollWidth > group.clientWidth + 2 &&
        !['auto', 'scroll'].includes(getComputedStyle(group).overflowX)
      ) {
        bad.push([group.className, group.clientWidth, group.scrollWidth])
      }
    }
    if (innerWidth <= 760) {
      for (const cell of document.querySelectorAll('.qh-row-list tbody tr td')) {
        if (!cell.clientWidth || getComputedStyle(cell).display !== 'grid') continue
        if (cell.clientWidth < 145) bad.push(['手机列表字段过窄', cell.dataset.label, cell.clientWidth])
      }
    }
    const nodes = [...document.querySelectorAll('.qh-top>*')]
      .map((n) => n.getBoundingClientRect())
      .filter((r) => r.width)
    for (let i = 1; i < nodes.length; i++)
      if (nodes[i - 1].right > nodes[i].left + 2) bad.push('顶栏重叠 ' + i)
    const searchText = document.querySelector('.qh-search>span')?.getBoundingClientRect()
    const keyHint = document.querySelector('.qh-search+kbd')?.getBoundingClientRect()
    if (searchText?.width && keyHint?.width && searchText.right > keyHint.left - 1) bad.push('快捷键提示重叠')
    for (const node of document.querySelectorAll('.qh-stat-icon')) {
      const label = [...node.parentElement.childNodes].find((el) => el.nodeType === Node.TEXT_NODE)
      if (!label) continue
      const range = document.createRange()
      range.selectNodeContents(label)
      const rect = range.getBoundingClientRect(),
        icon = node.getBoundingClientRect()
      if (rect.width && icon.width && rect.right > icon.left) bad.push('指标标题重叠 ' + label.textContent)
    }
    return bad
  })
  assert.deepEqual(wrong, [], label + ' ' + JSON.stringify(wrong))
}
// Generate optional, unedited product previews in the ignored QA folder, never in the shipped docs.
async function fullDesktop(p, name) {
  await p.setViewportSize({ width: 1440, height: 960 })
  await p.waitForLoadState('networkidle')
  await expect(p.locator('main')).not.toContainText(/正在读取|正在加载|加载中…|正在汇总/)
  await p.evaluate(() => document.fonts.ready)
  const height = await p.evaluate(() => Math.max(document.documentElement.scrollHeight, 1110))
  await p.setViewportSize({ width: 1440, height })
  await p.evaluate(() => window.scrollTo(0, 0))
  await layout(p, '桌面预览 · ' + name)
  await shot(p, name)
  await p.setViewportSize({ width: 1440, height: 960 })
}
async function previewPages(url) {
  const p = await pageAt(url)
  await signIn(p, '管理员')
  for (const name of [
    '工作台',
    '员工档案',
    '智能助手',
    '制度中心',
    '员工调研',
    '人事材料',
    '业务应用',
    '排班管理',
    '绩效考核',
    '开放接口',
    '人力报表',
    '人才发展',
    '月结管理',
    '组织架构',
    '审批中心',
    '企业设置',
  ]) {
    if (name !== '工作台') await navTo(p, name)
    await p.locator('.loading-line').waitFor({ state: 'detached' })
    await fullDesktop(p, name)
  }
  const staff = await pageAt(url)
  await signIn(staff, '员工')
  await navTo(staff, '员工服务')
  await fullDesktop(staff, '员工服务')
  await staff.close()
  const m = await pageAt(url, true)
  await m.setViewportSize({ width: 390, height: 844 })
  await signIn(m, '管理员')
  await layout(m, '手机预览 · 管理员')
  await shot(m, '移动工作台')
  await p.close()
  await m.close()
  console.log('通过 · 桌面和移动端预览已写入 ' + output)
}
// Read the role-specific catalog from the picker and open every operation through the command search.
// No forms are submitted. Business write flows have separate coverage in tests/browser.mjs and qa/journeys.mjs.
async function checkActions(url) {
  const targets = {
    我的绩效: '绩效考核',
    我的工资: '薪酬管理',
    业务应用: '业务应用',
    智能助手: '智能助手',
    待我审批: '审批中心',
    我发起的: '审批中心',
    试用提醒: '员工档案',
    合同提醒: '员工档案',
    待入职: '员工档案',
    考勤异常: '考勤管理',
    月度考勤: '考勤管理',
  }
  const inDialog = {
    批量导入: '批量导入员工',
    档案检查: '员工档案体检',
    考核目标: '新增考核目标',
    晋升申请: '提名晋升',
    报销申请: '申请报销',
  }
  let total = 0
  for (const mobile of [false, true])
    for (const role of ['管理员', '部门主管', '员工']) {
      const p = await pageAt(url, mobile)
      await signIn(p, role)
      await click(p, '自定义快捷入口')
      if (mobile) await click(p, '添加入口')
      const actions = await p.locator('.qh-options span').allTextContents()
      assert.ok(actions.includes('请假申请') && actions.includes('个人档案'))
      assert.equal(actions.includes('待我审批'), role !== '员工')
      assert.equal(actions.includes('批量导入'), role === '管理员')
      assert.equal(new Set(actions).size, actions.length)
      await p.keyboard.press('Escape')
      for (const item of actions) {
        const label = (mobile ? '手机' : '桌面') + role + ' · ' + item
        await p.keyboard.press('Control+k')
        const search = p.getByLabel('搜索内容')
        await search.fill(item)
        await expect(p.locator('[role=option]').first()).toContainText(item)
        await search.press('Enter')
        if (targets[item]) {
          await expect(p.locator('.work h1').first()).toHaveText(targets[item])
          if (['待我审批', '我发起的'].includes(item))
            await expect(p.locator('.fl-tabs [aria-pressed=true]')).toContainText(item)
          if (['试用提醒', '合同提醒', '待入职'].includes(item))
            await expect(p.getByLabel('状态筛选')).toHaveValue(item)
          await navTo(p, '工作台')
        } else {
          const dialog = p.locator('dialog[open]')
          const application = /^(请假|加班|补卡|晋升|调岗|离职|转正)申请$/.test(item)
          const title =
            item === '个人档案'
              ? role === '管理员'
                ? '编辑员工'
                : '查看员工'
              : inDialog[item] || (application ? '发起申请' : item)
          await expect(dialog.locator('h2').first()).toHaveText(title)
          if (application) await expect(dialog.getByLabel('申请类型')).toHaveValue(item.slice(0, -2))
          await scan(p, label)
          assert.equal(
            await p.evaluate(
              () =>
                document.documentElement.scrollWidth > innerWidth + 1 ||
                [...document.querySelectorAll('dialog[open],dialog .fields')].some(
                  (n) => n.scrollWidth > n.clientWidth + 2,
                ),
            ),
            false,
            label + ' 横向溢出',
          )
          await p.keyboard.press('Escape')
          await expect(dialog).toHaveCount(0)
        }
        total++
      }
      await p.close()
    }
  console.log('通过 · ' + total + ' 个快捷操作与身份、设备组合，含申请类型和目标页核对')
}
async function checkPages(url) {
  let reference,
    visited = 0
  for (const [role, title, width, height, others] of [
    ['admin', '管理员', 1280, 840, [901, 1024]],
    ['admin', '管理员', 360, 740, [320]],
    ['manager', '部门主管', 1024, 768, [940]],
    ['staff', '员工', 360, 740, [320]],
  ]) {
    const page = await pageAt(url, width < 600)
    await page.setViewportSize({ width, height })
    await signIn(page, title)
    const names = await page
      .locator('nav button[aria-label]')
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-label')))
    if (!reference) reference = names
    assert.deepEqual(
      names,
      reference.filter((x) => permits(role, x)),
    )
    for (const name of names) {
      const key = title + '-' + width + '-' + name
      if (name !== '工作台') await navTo(page, name)
      await page.locator('.loading-line').waitFor({ state: 'detached' })
      await layout(page, key)
      await scan(page, key)
      await shot(page, key, true)
      for (const w of others) {
        await page.setViewportSize({ width: w, height })
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))),
        )
        await layout(page, title + '-' + w + '-' + name)
      }
      await page.setViewportSize({ width, height })
      visited++
    }
    await page.close()
  }
  console.log('通过 · ' + visited + ' 个角色、页面和设备组合，含跨断点布局')
}
async function sizeSweep(p, label) {
  const widths = [
    320, 360, 390, 500, 546, 560, 680, 715, 716, 730, 731, 768, 900, 901, 940, 950, 1024, 1160, 1280, 1440,
    1680,
  ]
  for (const width of widths) {
    await p.setViewportSize({ width, height: width < 716 ? 740 : 820 })
    await p.evaluate(() => new Promise((ok) => requestAnimationFrame(() => requestAnimationFrame(ok))))
    await layout(p, label + ' ' + width)
  }
}
try {
  const demo = await start(true)
  const p = await pageAt(demo.url)
  await scan(p, '登录')
  await p.route('**/api/info', (route) => route.abort('failed'), { times: 1 })
  await p.reload()
  await expect(p.locator('.qh-net')).toContainText('连接服务失败')
  await click(p, '重试')
  await expect(p.locator('.qh-sign-note')).toContainText('演示环境')
  await shot(p, '登录页')
  await sizeSweep(p, '登录页')
  await p.setViewportSize({ width: 1440, height: 960 })
  await p.getByLabel('账号', { exact: true }).fill('admin')
  const pass = p.getByLabel('密码', { exact: true })
  await pass.fill('failed-try-1234')
  await click(p, '显示密码')
  await expect(pass).toHaveAttribute('type', 'text')
  await click(p, '隐藏密码')
  await click(p, '登录')
  await expect(p.getByRole('alert')).toBeVisible()
  await expect(pass).toHaveValue('')
  await expect(pass).toHaveAttribute('type', 'password')
  const managerQueue = await signIn(p, '管理员')
  await scan(p, '管理员工作台')
  await shot(p, '工作台')
  const initialUrl = p.url()
  await p.keyboard.press('Tab')
  await expect(p.getByRole('link', { name: '跳到主内容' })).toBeFocused()
  await p.keyboard.press('Enter')
  await expect(p.locator('main')).toBeFocused()
  assert.equal(p.url(), initialUrl)
  await p.keyboard.press('Tab')
  await expect(p.getByRole('button', { name: '工作台指标口径' })).toBeFocused()
  await sizeSweep(p, '管理员工作台')
  await p.setViewportSize({ width: 1240, height: 700 })
  await expect(p.locator('.qh-stat').first().locator('strong')).toContainText('126')
  console.log('通过 · 登录重试与角色入口，登录页、管理端 21 档视口')
  const beyond = Object.keys(managerQueue.queueByType).find(
    (type) => !managerQueue.queue.some((r) => r.type === type),
  )
  assert.ok(beyond, '应能筛出初始前四条以外的申请类型')
  await p.getByLabel('待办申请类型').selectOption(beyond)
  const queue = p.locator('.qh-queue')
  await expect(queue.locator('.qh-task')).toHaveCount(Math.min(managerQueue.queueByType[beyond].count, 4))
  for (const row of await queue.locator('.qh-task').all()) await expect(row).toContainText(beyond + '申请')
  await scan(p, '待办分类')
  await click(queue, '查看全部')
  await expect(p.locator('.work h1')).toHaveText('审批中心')
  await expect(p.getByLabel('分类筛选')).toHaveValue(beyond)
  await expect(p.locator('.fl-tabs [aria-pressed=true]')).toContainText('待我审批')
  await expect(p.locator('tbody td[data-label=类型]').first()).toHaveText(beyond)
  await navTo(p, '工作台')
  console.log('通过 · 待办按审批权限和类型归组，按类别筛选并带入审批中心')
  const nav = await openNav(p)
  await click(p, '向下滚动导航')
  await expect.poll(() => nav.evaluate((n) => n.scrollTop)).toBeGreaterThan(0)
  await click(p, '向上滚动导航')
  await expect.poll(() => nav.evaluate((n) => n.scrollTop)).toBe(0)
  const first = nav.getByRole('button', { name: '工作台' })
  await first.focus()
  await p.keyboard.press('End')
  await expect(nav.locator('button').last()).toBeFocused()
  await p.keyboard.press('Home')
  await expect(first).toBeFocused()
  await p.keyboard.press('ArrowDown')
  await expect(nav.getByRole('button', { name: '消息中心' })).toBeFocused()
  await click(nav, '系统设置')
  await expect(nav.getByRole('button', { name: '企业设置' })).toHaveCount(0)
  await click(nav, '系统设置')
  await expect(nav.getByRole('button', { name: '企业设置' })).toBeVisible()
  for (const target of [
    '考勤管理',
    '员工档案',
    '员工服务',
    '绩效考核',
    '企业设置',
    '月结管理',
    '人才发展',
    '消息中心',
    '工作台',
  ])
    await navTo(p, target)
  const gate = Promise.withResolvers()
  const lag = async (route) => {
    await gate.promise
    await route.continue()
  }
  await p.route('**/api/workspace?*', lag, { times: 1 })
  try {
    await click(nav, '考勤管理')
    await expect(p.locator('.qh-body')).toHaveAttribute('aria-busy', 'true')
    await expect(nav.locator('[aria-current=page]')).toHaveAttribute('aria-label', '考勤管理')
    await expect(p.locator('.qh-home')).toHaveCount(0)
    await expect(p.locator('.qh-body')).toContainText('正在打开考勤管理')
  } finally {
    gate.resolve()
  }
  await expect(p.locator('.work h1')).toHaveText('考勤管理')
  await navTo(p, '工作台')
  await p.route('**/api/workspace?*', (r) => r.fulfill({ status: 409, json: { error: '测试切换失败' } }), {
    times: 1,
  })
  await click(nav, '员工档案')
  await expect(p.locator('.notice')).toContainText('测试切换失败')
  await expect(nav.locator('[aria-current=page]')).toHaveAttribute('aria-label', '工作台')
  await expect(p.locator('.qh-home')).toBeVisible()
  await first.hover()
  await navTo(p, '审批中心')
  await first.hover()
  const fill = await first.evaluate((e) => getComputedStyle(e).backgroundColor)
  assert.notEqual(fill, 'rgb(238, 236, 255)')
  await navTo(p, '工作台')
  await click(p, '收起导航')
  await p.reload()
  await expect(p.getByRole('button', { name: '展开导航' })).toBeVisible()
  await scan(p, '收纳导航')
  await click(p, '展开导航')
  console.log('通过 · 导航滚动、收纳、键盘移动与即时选中态')
  await p.keyboard.press('Control+k')
  const search = p.getByLabel('搜索内容')
  await expect(search).toBeFocused()
  await search.fill('生产部 qh0012')
  await scan(p, '搜索员工')
  await expect(p.locator('[role=option]')).toHaveCount(1)
  await expect(p.locator('[role=option]')).toContainText('林晓雨')
  await search.press('Enter')
  await expect(p.locator('dialog[open]')).toBeVisible()
  await p.keyboard.press('Escape')
  await click(p, '搜索员工或功能')
  await search.fill('考勤管理')
  await search.press('Escape')
  await expect(p.getByRole('button', { name: '搜索员工或功能' })).toBeFocused()
  await p.keyboard.press('Control+k')
  await search.fill('批量导入')
  await expect(p.locator('[role=option]').first()).toContainText('批量导入')
  await search.fill('试用提醒')
  await search.press('Enter')
  await expect(p.locator('.work h1')).toHaveText('员工档案')
  await expect(p.getByLabel('状态筛选')).toHaveValue('试用提醒')
  await navTo(p, '工作台')
  await p.keyboard.press('Control+k')
  await search.fill('调岗申请')
  await search.press('Enter')
  await expect(p.locator('dialog').getByLabel('申请类型')).toHaveValue('调岗')
  await p.keyboard.press('Escape')
  await expect(p.locator('dialog[open]')).toHaveCount(0)
  await p.keyboard.press('Control+k')
  await search.press('Escape')
  await click(p, '工作提醒')
  await scan(p, '工作提醒')
  const firstMetric = await p.locator('.qh-stat').first().boundingBox()
  await p.mouse.click(firstMetric.x + 20, firstMetric.y + 20)
  await expect(p.locator('.qh-pop')).toHaveCount(0)
  await expect(p.locator('.qh-home')).toBeVisible()
  await click(p, '工作提醒')
  await p.locator('.qh-top .qh-pop button').filter({ hasText: '消息中心' }).click()
  await expect(p.locator('.work h1')).toHaveText('消息中心')
  await navTo(p, '工作台')
  console.log('通过 · 多关键词搜索、键盘打开档案、焦点恢复与消息跳转')
  const date = await p.locator('.qh-intro time').getAttribute('datetime')
  await click(p, '工作台指标口径')
  await scan(p, '管理员指标口径')
  await expect(p.locator('dialog.qh-metric-guide')).toContainText('全公司')
  await expect(p.locator('dialog.qh-metric-guide')).toContainText('异常总数只计一次')
  await p.keyboard.press('Escape')
  await expect(p.getByRole('button', { name: '工作台指标口径' })).toBeFocused()
  await p.getByLabel('趋势时间范围').selectOption('30')
  const chart = p.locator('.qh-plot')
  await chart.focus()
  await chart.press('Home')
  await expect(p.locator('.qh-tooltip')).toContainText(day(date, -29))
  await chart.press('End')
  await expect(p.locator('.qh-tooltip')).toContainText(date)
  await chart.press('ArrowLeft')
  await scan(p, '出勤率趋势键盘交互')
  await expect(p.locator('.qh-tooltip')).toContainText(day(date, -1))
  await chart.press('Enter')
  await expect(p.locator('.datepick input').first()).toHaveValue(day(date, -1))
  await navTo(p, '工作台')
  await chart.click({ position: { x: 45, y: 110 } })
  await expect(p.locator('.datepick input').first()).toHaveValue(day(date, -6))
  await navTo(p, '工作台')
  await click(p, '切换至每日明细')
  await scan(p, '出勤率明细')
  await expect(p.locator('.qh-day-table tbody tr')).toHaveCount(7)
  await p.getByLabel('趋势时间范围').selectOption('14')
  await expect(p.locator('.qh-day-table tbody tr')).toHaveCount(14)
  await click(p, '查看 ' + day(date, -2) + ' 考勤')
  await expect(p.locator('.datepick input').first()).toHaveValue(day(date, -2))
  await navTo(p, '工作台')
  console.log('通过 · 趋势明细切换、7/14/30 天、键盘和日期跳转')
  await click(p, '自定义快捷入口')
  const picker = p.locator('dialog.qh-picker')
  await click(picker, '上移请假申请')
  await expect(picker.locator('.qh-chosen li').first()).toContainText('请假申请')
  await click(picker, '页面')
  await click(picker, '消息中心')
  await expect(picker.getByRole('status')).toContainText('最多选择')
  await click(picker, '移除晋升申请')
  await click(picker, '应用')
  await click(picker, '入职任务')
  await shot(p, '自定义快捷入口')
  await scan(p, '自定义快捷入口')
  await click(picker, '保存')
  await p.reload()
  const shortcuts = p.locator('.qh-shortcuts')
  await expect(shortcuts.locator('button').first()).toHaveText('请假申请')
  await expect(shortcuts.locator('button').last()).toHaveText('入职任务')
  await click(shortcuts, '入职任务')
  await expect(p.locator('.work h1')).toHaveText('入职任务')
  await navTo(p, '工作台')
  await click(p, '置顶快捷入口')
  await expect(p.locator('.qh-grid > section').first()).toHaveClass(/qh-quick-panel/)
  await expect(p.getByRole('button', { name: '取消置顶快捷入口' })).toBeFocused()
  await expect
    .poll(() => p.locator('.qh-quick-panel').evaluate((el) => el.getBoundingClientRect().top))
    .toBeGreaterThan(62)
  await p.reload()
  await expect(p.locator('.qh-pinned')).toBeVisible()
  await expect(p.locator('.qh-shortcuts button').first()).toHaveText('请假申请')
  await scan(p, '桌面置顶')
  if (preview) await fullDesktop(p, '置顶快捷入口')
  else await shot(p, '置顶快捷入口', true)
  await sizeSweep(p, '置顶状态')
  await p.setViewportSize({ width: 1240, height: 700 })
  await click(p, '取消置顶快捷入口')
  await expect(p.locator('.qh-grid > section').first()).toHaveClass(/qh-trend/)
  await click(p, '个人菜单')
  await scan(p, '个人菜单')
  await expect(p.locator('.qh-grid')).toHaveAttribute('inert', '')
  await p.getByRole('button', { name: '退出登录' }).press('Tab')
  await expect(p.locator('.qh-pop')).toHaveCount(0)
  await expect(p.getByRole('button', { name: '工作台指标口径' })).toBeFocused()
  await expect(p.locator('.qh-grid')).not.toHaveAttribute('inert', '')
  await click(p, '个人菜单')
  await click(p, '退出登录')
  await signIn(p, '员工')
  await expect(shortcuts.getByRole('button', { name: '入职任务' })).toHaveCount(0)
  await expect(p.locator('nav').getByText('企业设置')).toHaveCount(0)
  await expect(p.locator('nav').getByText('月结管理')).toHaveCount(0)
  await expect(p.locator('nav').getByText('员工服务')).toHaveCount(1)
  await click(p, '自定义快捷入口')
  await picker.getByRole('searchbox').fill('企业设置')
  await expect(picker.locator('.qh-options button')).toHaveCount(0)
  await picker.getByRole('searchbox').fill('待我审批')
  await expect(picker.locator('.qh-options button')).toHaveCount(0)
  await click(picker, '取消')
  console.log('通过 · 快捷入口上限、排序、跨页恢复、应用跳转与角色隔离')
  const m = await pageAt(demo.url, true)
  await scan(m, '手机登录')
  await shot(m, '手机登录')
  await signIn(m, '员工')
  await expect(m.locator('.qh-pin')).toBeHidden()
  await scan(m, '员工工作台')
  await shot(m, '手机员工工作台')
  await layout(m, '员工手机')
  await click(m, '工作台指标口径')
  await scan(m, '员工指标口径')
  await expect(m.locator('dialog.qh-metric-guide')).toContainText('本人')
  await expect(m.locator('dialog.qh-metric-guide')).toContainText('本月工时')
  await m.keyboard.press('Escape')
  const shortcutsBottom = await m.locator('.qh-shortcuts').evaluate((el) => el.getBoundingClientRect().bottom)
  assert.ok(shortcutsBottom <= 740, '手机工作台第一屏要能看到全部默认快捷入口')
  await click(m, '自定义快捷入口')
  await layout(m, '手机自定义')
  await shot(m, '手机自定义')
  await scan(m, '手机自定义')
  const mobilePicker = m.locator('dialog.qh-picker')
  await click(mobilePicker, '移除请假申请')
  await expect(mobilePicker.getByRole('button', { name: '移除补卡申请' })).toBeFocused()
  await click(mobilePicker, '添加入口')
  await expect(mobilePicker.locator('.qh-options')).toBeVisible()
  await click(mobilePicker, '页面')
  await layout(m, '手机添加入口')
  await shot(m, '手机添加入口')
  await scan(m, '手机添加入口')
  await click(mobilePicker, '消息中心')
  await expect(mobilePicker.getByRole('status')).toContainText('已添加消息中心')
  await click(mobilePicker, '调整顺序')
  await expect(mobilePicker.locator('.qh-chosen li').last()).toContainText('消息中心')
  await click(mobilePicker, '上移消息中心')
  await expect(mobilePicker.getByRole('button', { name: '上移消息中心' })).toBeFocused()
  await click(mobilePicker, '取消')
  await expect(m.locator('.qh-shortcuts button').first()).toHaveText('请假申请')
  await m.locator('.qh-stat').filter({ hasText: '本月工时' }).click()
  await expect(m.locator('.datepick input[type=month]')).toBeVisible()
  const rail = await openNav(m)
  await expect(rail.getByRole('button', { name: '考勤管理' })).toBeFocused()
  await m.keyboard.press('Escape')
  await expect(m.getByRole('button', { name: '打开导航' })).toBeFocused()
  await navTo(m, '工作台')
  await openNav(m)
  await scan(m, '导航抽屉')
  await m.keyboard.press('Escape')
  await click(m, '搜索员工或功能')
  await m.getByLabel('搜索内容').fill('QH0001')
  await expect(m.locator('[role=option]')).toHaveCount(0)
  await m.keyboard.press('Escape')
  console.log('通过 · 手机快捷入口、月度汇总、抽屉焦点与搜索权限')
  const enterprise = await start(false)
  const fresh = await pageAt(enterprise.url)
  await scan(fresh, '正式登录界面')
  await expect(fresh.locator('.qh-sign-demo')).toHaveCount(0)
  await expect(fresh.getByLabel('账号', { exact: true })).toHaveValue('')
  await fresh.getByLabel('账号', { exact: true }).fill('admin')
  await fresh.getByLabel('密码', { exact: true }).fill('MockPassword-2026!')
  await click(fresh, '登录')
  await expect(fresh.locator('.qh-home')).toBeVisible()
  await expect(fresh.locator('.qh-demo-tag')).toHaveCount(0)
  await expect(fresh.locator('.qh-zero-trend')).toContainText('没有出勤率记录')
  await expect(fresh.locator('.qh-stat').nth(1).locator('strong')).toHaveText('—')
  await expect(fresh.locator('.qh-queue')).toContainText('暂无待处理审批')
  if (preview) await fullDesktop(fresh, '企业空白工作台')
  else await shot(fresh, '企业空白工作台')
  await scan(fresh, '企业空白工作台')
  console.log('通过 · 企业模式不预填账户、不显示模拟入口、空值不伪造为 0%')
  await expect(fresh.locator('.qh-startup')).toBeVisible()
  await expect(fresh.locator('.qh-startup-links button')).toHaveCount(5)
  await click(fresh, '收起清单')
  await fresh.reload()
  await expect(fresh.locator('.qh-home')).toBeVisible()
  await expect(fresh.locator('.qh-startup')).toHaveCount(0)
  await click(fresh, '个人菜单')
  await click(fresh, '企业开通清单')
  await expect(fresh.locator('.qh-startup')).toBeVisible()
  await fresh.locator('.qh-startup-links button').first().click()
  await expect(fresh.locator('.work h1')).toHaveText('企业设置')
  await navTo(fresh, '工作台')
  await click(fresh, '收起清单')
  console.log('通过 · 企业开通清单、隐藏状态持久化、重新打开与首步导引')
  // Exercise an entire 500-person employee picker using just the HR and current-day tables.
  const db = enterprise.db
  db.transaction(() => {
    const hire = day(date, -120)
    db.run("UPDATE employees SET name=? WHERE id='e1'", '青禾人事管理工作台体验测试长姓名')
    db.put('business_settings', {
      id: 'company',
      actor: 'admin',
      value: JSON.stringify({ company: '中小企业数字化人力资源管理与技术研发有限公司上海分公司' }),
      updatedAt: date,
    })
    for (let i = 2; i <= 500; i++) {
      const id = 'e' + i
      db.put('employees', {
        id,
        code: 'S' + i,
        name: '团队成员' + i,
        department: '管理部',
        position: '工程师',
        level: 'P3',
        status: '试用',
        hireDate: hire,
        contractEnd: day(date, 20),
        phone: '',
        salary: 6500,
        shiftId: 'day',
      })
      db.put('attendance', {
        id: 'mark' + i,
        employeeId: id,
        date,
        shiftId: 'day',
        inTime: '09:30',
        outTime: '17:30',
        status: '',
      })
      db.put('requests', {
        id: 'request' + i,
        employeeId: id,
        type: '加班',
        reason: '清点库存',
        hours: 1,
        startDate: date,
        endDate: date,
        status: '待审批',
        createdAt: day(date, -5) + ' 08:00:00',
      })
      db.put('notices', {
        id: 'note' + i,
        employeeId: 'e1',
        kind: 'requests',
        target: 'request' + i,
        title: '加班申请',
        body: id,
        createdAt: date + ' 09:00:00',
      })
    }
  })
  const stress = homeStats(fresh)
  await fresh.reload()
  const stats = await stress
  verifyQueue(stats, '管理员')
  assert.equal(stats.queueByType['加班'].count, 499)
  assert.equal(stats.queueByType['加班'].items.length, 4)
  await expect(fresh.locator('.qh-stat').first().locator('strong')).toContainText('500')
  await expect(fresh.locator('.qh-stat').nth(2).locator('strong')).toContainText('499')
  await expect(fresh.locator('.qh-stat').nth(2)).toContainText('迟到 499')
  await expect(fresh.locator('.qh-stat').nth(2)).toContainText('早退 499')
  await expect(fresh.locator('.qh-unread')).toHaveText('99+')
  await expect(fresh.locator('.qh-queue .qh-age').first()).toContainText('5 天')
  await sizeSweep(fresh, '500 人长名称')
  await fresh.setViewportSize({ width: 320, height: 700 })
  await shot(fresh, '狭屏边界', true)
  await scan(fresh, '500 人边界')
  await fresh.locator('.qh-queue').evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await shot(fresh, '狭屏待审', true)
  await fresh.evaluate(() => window.scrollTo(0, 0))
  await click(fresh, '搜索员工或功能')
  await fresh.getByLabel('搜索内容').fill('团队成员')
  await expect(fresh.locator('[role=option]')).toHaveCount(20)
  await expect(fresh.locator('.qh-results')).toContainText('499 位员工')
  await fresh.getByLabel('搜索内容').fill('S2')
  await expect(fresh.locator('[role=option]').first()).toHaveText(/团队成员2管理部 · S2$/)
  await fresh.getByLabel('搜索内容').fill('团队成员 S500')
  await expect(fresh.locator('[role=option]')).toHaveCount(1)
  await fresh.getByLabel('搜索内容').press('Escape')
  await fresh.setViewportSize({ width: 1280, height: 800 })
  await navTo(fresh, '消息中心')
  await layout(fresh, '长名称下的消息中心')
  console.log('通过 · 500 人、499 个异常人次、待审及未读 99+、长名称、21 档视口和精确检索')
  const privatePage = await pageAt(demo.url, true)
  await privatePage.addInitScript(() =>
    Object.defineProperty(window, 'localStorage', {
      get() {
        throw new DOMException('Denied', 'SecurityError')
      },
    }),
  )
  await privatePage.reload()
  await signIn(privatePage, '部门主管')
  await scan(privatePage, '主管工作台')
  await click(privatePage, '自定义快捷入口')
  const choose = privatePage.locator('dialog.qh-picker')
  await click(choose, '移除补卡申请')
  await click(choose, '保存')
  await expect(privatePage.locator('.qh-device-note')).toBeVisible()
  await scan(privatePage, '浏览器本地存储提醒')
  await expect(privatePage.locator('.qh-shortcuts button')).toHaveCount(7)
  await navTo(privatePage, '员工档案')
  await navTo(privatePage, '工作台')
  await expect(privatePage.locator('.qh-shortcuts button')).toHaveCount(7)
  await privatePage.reload()
  await expect(privatePage.locator('.qh-shortcuts button')).toHaveCount(8)
  console.log('通过 · 本地存储被禁用时的会话内偏好和恢复')
  if (process.argv.includes('--actions')) await checkActions(demo.url)
  if (allPages) await checkPages(demo.url)
  if (preview) await previewPages(demo.url)

  assert.deepEqual(errors, [])
  if (withAxe) console.log('通过 · axe-core ' + scans.length + ' 个界面状态无触发项')
} finally {
  await Promise.all(contexts.map((c) => c.close()))
  await browser.close()
  for (const { server, db } of servers) {
    await new Promise((done) => server.close(done))
    db.close()
  }
}
