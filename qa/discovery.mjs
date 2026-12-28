// Isolated Chrome tests. Only throwaway SQLite data and a snapshot of the staged build are used.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, mkdtempSync, cpSync, rmSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { chromium, expect } from '@playwright/test'

const root = resolve(import.meta.dirname, '..')
const temp = mkdtempSync(join(root, '.sandbox', 'discovery-run-'))
process.on('exit', () => rmSync(temp, { recursive: true, force: true, maxRetries: 4, retryDelay: 90 }))
process.env.QH_STAGE = '1'
for (const folder of ['server', 'shared', '.sandbox/stage'])
  cpSync(join(root, folder), join(temp, folder), { recursive: true })
const load = (file) => import(pathToFileURL(join(temp, file)).href)
const { connect, now, day } = await load('server/db.js')
const { createApp } = await load('server/index.js')
const db = connect(':memory:', true)
const server = createApp(db).listen(0, '127.0.0.1')
await once(server, 'listening')
const url = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch({ channel: 'chrome' })
const withAxe = process.argv.includes('--axe')
const capture = process.argv.includes('--capture')
const axePath = process.env.QH_AXE_PATH || join(root, 'node_modules/axe-core/axe.min.js')
const output = join(root, '.sandbox/discovery')
if (capture) mkdirSync(output, { recursive: true })
const errors = []
let screens = 0
const btn = (p, name) => p.getByRole('button', { name, exact: true })
const click = (p, name) => btn(p, name).click()
const modal = (p) => p.locator('dialog[open]')
const title = async (p, value) => expect(modal(p).locator('header h2')).toHaveText(value)
async function login(role, mobile = false) {
  const context = await browser.newContext({
    viewport: mobile ? { width: 360, height: 740 } : { width: 1440, height: 960 },
    isMobile: mobile,
    hasTouch: mobile,
  })
  const p = await context.newPage()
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
  const loaded = p.waitForResponse(
    (r) =>
      r.ok() && r.url().includes('/api/workspace?') && new URL(r.url()).searchParams.get('page') === name,
  )
  await click(n, name)
  await loaded
  await p.locator('.loading-line').waitFor({ state: 'detached' })
  if (name === '工作台') await expect(p.locator('.qh-home')).toBeVisible()
  else await expect(p.locator('main .work h1').first()).toHaveText(name)
}
async function layout(p, label) {
  const result = await p.evaluate(async () => {
    await document.fonts.ready
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))
    const wrong = []
    if (document.documentElement.scrollWidth > innerWidth + 1) wrong.push('页面横向溢出')
    for (const el of document.querySelectorAll(
      '.qh-top,.qh-results,.qh-results label,.qh-picker,.qh-picker .fields,dialog.editor,dialog.editor .fields,dialog.editor footer,.fl-body,.fl-owner,.fl-history',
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
      fullPage: false,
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

const commands = (p) => p.getByLabel('搜索内容')
const options = (p) => p.locator('.qh-results [role="option"]')
async function search(p, value) {
  if (!(await commands(p).isVisible())) await p.keyboard.press('Control+k')
  await expect(commands(p)).toBeFocused()
  await commands(p).fill(value)
  await p.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))))
}

const panel = (p) => p.locator('.qh-results')
const scopes = (p) => p.locator('.qh-query-tabs')
async function launch(p, q, page, assertion) {
  await search(p, q)
  await expect(options(p).first()).toBeVisible()
  const next = page
    ? p.waitForResponse(
        (r) =>
          r.ok() && r.url().includes('/api/workspace?') && new URL(r.url()).searchParams.get('page') === page,
      )
    : null
  await commands(p).press('Enter')
  await expect(commands(p)).toHaveCount(0)
  if (next) await next
  if (page) {
    await p.locator('.loading-line').waitFor({ state: 'detached' })
    await expect(p.locator('main')).toHaveAttribute('aria-label', page)
  } else await modal(p).waitFor()
  await assertion?.()
}
async function closeDialog(p) {
  await p.keyboard.press('Escape')
  await expect(modal(p)).toHaveCount(0)
}

const probes = [
  '请假',
  '工资疑问',
  '调班',
  '换班',
  '报销',
  '证照',
  '交接',
  '自建表单',
  '问青禾',
  '林晓雨 考勤',
  'QH0012 审批',
  '林晓雨工资',
  '学习计划',
  '查制度',
  '工资条',
  '登录设备',
  '经营趋势',
  '调岗',
  '在职证明',
  '下周排班',
  '年假余额',
]
async function roleTest(role, phone) {
  const p = await login(role, phone)
  const admin = role === '管理员',
    manager = role === '部门主管',
    staff = role === '员工'
  const forbidden = ['QH09999 考勤']
  if (!admin)
    forbidden.push(
      '自建表单',
      '邀请员工',
      '企业开通清单',
      '处理工资疑问',
      '录用入职',
      '开放接口',
      '人事受理',
      '员工关系',
      '工资反馈',
      '账号权限',
      '登录策略',
      '设备上限',
      '空闲退出',
      '工资变动核对',
      '批量发放假期额度',
    )
  if (manager) forbidden.push('林晓雨工资', 'QH0012 合同', 'QH0012 假期余额', 'QH0012 报销', 'QH0012 工资条')
  if (staff)
    forbidden.push(
      '待我审批',
      '经营趋势',
      '批量排班',
      'QH0001 考勤',
      'QH0001 绩效',
      '组织架构',
      '班次资格',
      '资格核对',
      '证照缺口',
    )
  const results = {}
  for (const q of new Set([...probes, ...forbidden])) {
    await search(p, q)
    results[q] = await options(p).count()
    if (forbidden.includes(q)) assert.equal(results[q], 0, role + ' 意外入口 ' + q)
    else assert.ok(results[q] > 0, role + ' 未命中 ' + q)
  }
  const expected = admin ? 21 : 19
  assert.equal(probes.filter((key) => results[key]).length, expected)
  console.log(
    '通过 · ' + role + ' 常用查找 ' + expected + '/21，受限或不存在的查找 ' + forbidden.length + ' 项无结果',
  )
  await inspect(p, role + '-无匹配')
  await search(p, '')
  await inspect(p, role + '-快捷查找')
  for (const name of ['页面', '应用', '助手', '办事', '人员', '全部']) {
    await click(scopes(p), name)
    await expect(btn(scopes(p), name)).toHaveAttribute('aria-pressed', 'true')
    await expect(options(p).first()).toBeVisible()
    if (name === '页面') {
      assert.equal(await options(p).count(), admin ? 26 : manager ? 19 : 17)
      await expect(panel(p)).toContainText('员工调研')
      await expect(panel(p)).toContainText('人事材料')
    }
    if (name === '应用') {
      assert.equal(await options(p).count(), admin ? 16 : 13)
      await inspect(p, role + '-应用检索')
    }
    if (name === '助手' && !admin) await expect(panel(p)).not.toContainText('薪酬核对')
    if (name === '办事') await expect(panel(p)).toContainText('调班申请')
  }
  await search(p, '换班')
  await commands(p).dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(panel(p)).toBeVisible()
  await launch(p, '换班', '排班管理', async () =>
    expect(btn(p.locator('main'), '调班申请')).toHaveAttribute('aria-pressed', 'true'),
  )
  await launch(p, '下周排班', '排班管理', async () =>
    expect(p.locator('.datepick input').first()).toHaveValue(day(now().slice(0, 10), 7)),
  )
  if (!staff)
    await launch(p, '排班资格', '排班管理', async () =>
      expect(btn(p.locator('main'), '资格核对')).toHaveAttribute('aria-pressed', 'true'),
    )
  await launch(p, 'ＱＨ００１２ 考勤', '考勤管理', async () =>
    expect(p.locator('main')).toContainText('仅 林晓雨'),
  )
  await expect(p.locator('.datepick input[type=month]')).toBeVisible()
  await launch(p, '审批 QH0012', '审批中心', async () =>
    expect(p.locator('main')).toContainText('仅 林晓雨 QH0012'),
  )
  await launch(p, '林晓雨请假', '审批中心', async () => expect(p.getByLabel('分类筛选')).toHaveValue('请假'))
  await expect(p.locator('main')).toContainText('仅 林晓雨 QH0012')
  await p.waitForLoadState('networkidle')
  for (const name of await p.locator('main tbody .person').allTextContents())
    assert.ok(name.includes('QH0012'))
  await inspect(p, role + '-指定人员审批')
  await launch(p, '林晓雨的绩效', '绩效考核', async () =>
    expect(p.getByLabel('搜索当前列表')).toHaveValue('QH0012'),
  )
  if (!manager) {
    await launch(p, '林晓雨工资', '薪酬管理', async () =>
      expect(p.getByLabel('搜索当前列表')).toHaveValue('QH0012'),
    )
    for (const name of await p.locator('main tbody .person').allTextContents())
      assert.ok(name.includes('QH0012'))
    await launch(p, '林晓雨 合同', '业务应用', async () =>
      expect(p.locator('main .query input').first()).toHaveValue('QH0012'),
    )
  }
  await launch(p, '林晓雨 证书', '业务应用', async () => expect(p.locator('main')).toContainText('仅 林晓雨'))
  await launch(p, '林晓雨 交接', '业务应用', async () => expect(p.locator('main')).toContainText('仅 林晓雨'))
  await launch(p, '业务应用', '业务应用')
  await expect(p.locator('.tiles')).toBeVisible()
  if (!admin)
    await expect(p.locator('[data-qh-app=piece]')).toContainText(manager ? '项目报工 · 部门复核' : '个人报工')
  await p.getByLabel('搜索应用').fill('证书')
  await expect(p.locator('[data-qh-app=license]')).toBeVisible()
  await inspect(p, role + '-业务应用')
  for (const name of ['工资疑问', '在职证明', '合同咨询']) {
    await launch(p, name, '员工服务', async () => expect(modal(p).getByLabel('服务事项')).toHaveValue(name))
    if (name === '工资疑问') await inspect(p, role + '-工资疑问')
    await closeDialog(p)
  }
  await launch(p, '我的工单', '员工服务', async () =>
    expect(btn(p.locator('.ess-tabs'), '我的工单')).toHaveAttribute('aria-pressed', 'true'),
  )
  await expect(btn(p.locator('.ess-tabs'), '我的工单')).toBeInViewport()
  await launch(p, '查制度', '制度中心', async () => expect(p.locator('.policy-ask')).toBeVisible())
  await launch(p, '学习计划', '人才发展', async () =>
    expect(btn(p.locator('.tl-tabs'), '学习任务')).toHaveAttribute('aria-pressed', 'true'),
  )
  await launch(p, '问青禾', '智能助手', async () =>
    expect(p.locator('input[aria-label="问青禾"]')).toBeFocused(),
  )
  let asked = 0
  p.on('request', (r) => {
    if (r.url().endsWith('/api/assistants/ask')) asked++
  })
  await search(p, '我的假期还剩几天')
  await click(p, '带到问青禾，确认后查询')
  await expect(p.locator('input[aria-label="问青禾"]')).toHaveValue('我的假期还剩几天')
  assert.equal(asked, 0, '不得自动发送问青禾')
  await click(p.locator('.qh-ask'), '查询')
  await click(p, '我要请假')
  const kind = modal(p).getByLabel('假种和可用额度')
  await expect(kind).toHaveValue('')
  await expect(btn(modal(p), '提交申请')).toBeDisabled()
  await kind.selectOption('kind:事假')
  await expect(btn(modal(p), '提交申请')).toBeEnabled()
  await kind.selectOption('')
  await expect(btn(modal(p), '提交申请')).toBeDisabled()
  assert.equal(asked, 1)
  await closeDialog(p)
  await launch(p, '登录设备', null, async () => title(p, '登录设备'))
  await closeDialog(p)
  await expect(btn(p, '搜索员工或功能')).toBeFocused()
  await search(p, '')
  await click(panel(p), '上次查找')
  await expect(commands(p)).toHaveValue('登录设备')
  await p.keyboard.press('Escape')
  if (admin) {
    await launch(p, '空闲退出', '企业设置', async () => title(p, '登录策略'))
    await expect(modal(p).getByLabel('同时登录上限')).toBeVisible()
    await closeDialog(p)
    await launch(p, '邀请员工', '账号管理', async () => title(p, '员工账号邀请'))
    await closeDialog(p)
    await launch(p, '自建表单', null, async () => title(p, '创建应用'))
    await closeDialog(p)
    await launch(p, '批量发放假期额度', null, async () => title(p, '批量发放假期额度'))
    await closeDialog(p)
    await launch(p, '处理工资疑问', '薪酬管理', async () =>
      expect(p.getByLabel('状态筛选')).toHaveValue('有疑问'),
    )
  }
  if (!staff)
    await launch(p, '经营趋势', '人力报表', async () => expect(p.locator('main')).toContainText('经营趋势'))
  await nav(p, '工作台')
  await p.locator('.qh-task').first().click()
  await modal(p).waitFor()
  await inspect(p, role + '-审批详情')
  const reject = btn(modal(p), '驳回')
  if (await reject.isVisible()) {
    await reject.click()
    await expect(modal(p).getByRole('alert')).toContainText('请填写驳回意见')
    await expect(modal(p).getByLabel('审批意见')).toBeFocused()
  }
  await closeDialog(p)
  await p.close()
  console.log('通过 · ' + role + ' 跨页查找、审批、排班、工单、问青禾空假种校验与焦点')
}

async function preferences() {
  const p = await login('管理员')
  const other = await p.context().newPage()
  other.setDefaultTimeout(5500)
  if (withAxe) await other.addInitScript({ path: axePath })
  await other.goto(url)
  await expect(other.locator('.qh-home')).toBeVisible()
  await click(other, '自定义快捷入口')
  await click(p, '自定义快捷入口')
  await modal(p).getByLabel('查找可用入口').fill('换班')
  await click(modal(p), '调班申请')
  await expect(modal(p).getByLabel('选择要替换的入口')).toBeFocused()
  await inspect(p, '桌面替换常用入口')
  await modal(p).getByLabel('选择要替换的入口').selectOption('task:晋升申请')
  await click(modal(p), '保存')
  await expect(p.locator('.qh-shortcuts button').last()).toHaveText('调班申请')
  await expect(modal(other).getByRole('alert')).toContainText('其他页面已修改')
  await expect(btn(modal(other), '保存')).toBeDisabled()
  await inspect(other, '多标签冲突')
  await click(modal(other), '加载最新')
  await expect(modal(other).locator('.qh-chosen li').last()).toContainText('调班申请')
  await click(modal(other), '上移调班申请')
  await click(modal(other), '保存')
  await expect(p.locator('.qh-shortcuts button').nth(6)).toHaveText('调班申请')
  await click(p, '置顶快捷入口')
  await expect(other.locator('.qh-pinned')).toBeVisible()
  await click(other, '收起导航')
  await expect(btn(p, '展开导航')).toBeVisible()
  await click(p, '展开导航')
  await p.setViewportSize({ width: 320, height: 650 })
  await click(p, '自定义快捷入口')
  await click(modal(p), '添加入口')
  await click(modal(p), '办事')
  await click(modal(p), '工资疑问')
  await inspect(p, '手机替换常用入口')
  await modal(p).getByLabel('选择要替换的入口').selectOption('task:新增员工')
  await click(modal(p), '保存')
  await expect(other.locator('.qh-shortcuts button').first()).toHaveText('工资疑问')
  await click(p.locator('.qh-shortcuts'), '工资疑问')
  await expect(modal(p).getByLabel('服务事项')).toHaveValue('工资疑问')
  await closeDialog(p)
  await nav(p, '工作台')
  await click(p, '打开导航')
  await p.setViewportSize({ width: 1392, height: 900 })
  await expect(p.locator('.qh-main')).not.toHaveAttribute('inert', '')
  await expect(p.locator('.qh-curtain')).toHaveCount(0)
  await click(p.locator('.qh-shortcuts'), '调班申请')
  await expect(btn(p.locator('main'), '调班申请')).toHaveAttribute('aria-pressed', 'true')
  await search(p, '林晓雨 考勤')
  const stored = await p.evaluate(() => JSON.stringify([localStorage, sessionStorage, history.state]))
  assert.ok(!stored.includes('林晓雨') && !stored.includes('QH0012') && !stored.includes('我的假期还剩几天'))
  await p.keyboard.press('Escape')
  await p.close()
  await other.close()
  console.log('通过 · 两个标签页同步、冲突保护、排序、置顶、窄屏替换与动态尺寸')
}

function populate() {
  const today = now().slice(0, 10)
  const count = db.one('SELECT COUNT(*) n FROM employees').n
  const longName = '华东研发与制造服务中心员工工装及作业配饰申领申请'
  db.transaction(() => {
    db.put('business_settings', {
      id: 'company',
      actor: 'admin',
      value: JSON.stringify({
        company: '中小企业数字化人力资源管理与技术研发有限公司上海分公司第二研究院国际协作中心',
      }),
      updatedAt: today,
    })
    for (let i = 1; i <= 500 - count; i++) {
      const id = 'extra-' + i
      db.put('employees', {
        id,
        code: 'S' + i,
        name: i === 2 || i === 20 ? '同名员工' : i === 3 ? '长中文姓名测试'.repeat(4) : '工程团队成员' + i,
        department: '生产部',
        position: '工程师',
        level: 'P2',
        status: '正式',
        hireDate: day(today, -210),
        contractEnd: day(today, 365),
        phone: '',
        salary: 6300,
        shiftId: 'day',
      })
      db.put('requests', {
        id: 'qa-request-' + i,
        employeeId: id,
        type: '加班',
        reason: i === 3 ? '项目交付复核 '.repeat(128) : '申请事项复核',
        hours: 2,
        startDate: today,
        endDate: today,
        status: '待审批',
        createdAt: day(today, -2) + ' 08:30:00',
      })
    }
    for (const [id, name, access, archived] of [
      ['custom-uniform', longName, 'team', 0],
      ['custom-hidden', '归档工单请勿展示', 'service', 1],
      ['custom-hr', '行政特批档案', 'private', 0],
    ]) {
      const spec = {
        id,
        name,
        access,
        group: '自建应用',
        detail: '工装配置',
        title: '领用项目',
        stages: ['待处理', '已完成'],
        extra: [['size', access === 'private' ? '核发尺寸' : '个人衣物尺寸', 'text']],
        version: 1,
        lead: 7,
      }
      db.put('app_definitions', { id, spec: JSON.stringify(spec), archived })
    }
  })
  assert.equal(db.one('SELECT COUNT(*) n FROM employees').n, 500)
  return longName
}

async function stress() {
  const appName = populate()
  const p = await login('管理员')
  const requests = []
  p.on('request', (r) => {
    if (r.url().includes('/api/')) requests.push(r.url())
  })
  await search(p, '')
  const samples = await p.evaluate(async () => {
    const field = document.querySelector('[aria-label=搜索内容]')
    const samples = []
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
    for (let i = 0; i < 90; i++) {
      const value = [
        '工程团队',
        'S2',
        '同名员工 绩效',
        '个人衣物尺寸',
        'S20 审批',
        '考勤',
        '审批流程',
        '问青禾',
        '生产部',
        'QH0012工资',
      ][i % 10]
      const start = performance.now()
      setter.call(field, value)
      field.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }))
      await new Promise((done) => requestAnimationFrame(done))
      samples.push(performance.now() - start)
    }
    return samples.sort((a, b) => a - b)
  })
  assert.ok(!requests.some((url) => !url.includes('/api/check')), '检索不应发起人员/记录读取')
  assert.ok(samples[85] < 200, '500 人检索到下一帧耗时异常')
  console.log(
    '通过 · 500 人 90 次检索，输入事件到下一帧 P50 ' +
      samples[44].toFixed(1) +
      ' ms，P95 ' +
      samples[85].toFixed(1) +
      ' ms',
  )
  await search(p, '同名员工 审批')
  await expect(options(p)).toHaveCount(2)
  await expect(panel(p)).toContainText('S2')
  await expect(panel(p)).toContainText('S20')
  await search(p, 'S2 审批')
  await expect(options(p)).toHaveCount(1)
  await inspect(p, '500人精确工号')
  await search(p, '工程团队')
  await expect(options(p)).toHaveCount(20)
  await commands(p).press('ArrowUp')
  await expect(options(p).last()).toHaveAttribute('aria-selected', 'true')
  await expect(options(p).last()).toBeInViewport()
  await commands(p).press('ArrowDown')
  await expect(options(p).first()).toHaveAttribute('aria-selected', 'true')
  for (const width of [320, 375, 520, 731, 900, 901, 1024, 1392, 340]) {
    await p.setViewportSize({ width, height: width <= 520 ? 640 : 730 })
    await layout(p, '切换尺寸 ' + width)
    await expect(commands(p)).toBeFocused()
  }
  await p.emulateMedia({ forcedColors: 'active' })
  const outline = await options(p)
    .first()
    .evaluate((el) => getComputedStyle(el).outlineStyle)
  assert.notEqual(outline, 'none')
  await inspect(p, '系统高对比模式')
  await p.emulateMedia({ forcedColors: 'none' })
  await search(p, '个人衣物尺寸')
  await expect(options(p)).toHaveCount(1)
  await expect(options(p).first()).toContainText(appName)
  await inspect(p, '超长自建应用')
  await search(p, '归档工单请勿展示')
  await expect(options(p)).toHaveCount(0)
  await launch(p, 'S3 审批', '审批中心', async () => expect(p.locator('main')).toContainText('S3'))
  await expect(p.locator('main tbody tr')).toHaveCount(1)
  await click(p.locator('main tbody tr'), '查看')
  await inspect(p, '长姓名长事由审批')
  await modal(p).locator('.fl-reason summary').click()
  await expect(modal(p).locator('.fl-reason div')).toBeVisible()
  await click(modal(p), '驳回')
  await expect(modal(p).getByLabel('审批意见')).toBeInViewport()
  await closeDialog(p)
  await p.setViewportSize({ width: 1170, height: 780 })
  await nav(p, '员工档案')
  const jump = p.locator('.qh-pager select').first()
  await jump.selectOption('41')
  await expect(p.locator('main tbody tr')).toHaveCount(8)
  await expect(btn(p, '下一页')).toBeDisabled()
  await inspect(p, '500人分页')
  await p.close()
  const staff = await login('员工', true)
  await search(staff, '归档工单请勿展示')
  await expect(options(staff)).toHaveCount(0)
  await search(staff, '行政特批档案')
  await expect(options(staff)).toHaveCount(0)
  await search(staff, '个人衣物尺寸')
  await expect(options(staff)).toHaveCount(1)
  await commands(staff).press('Enter')
  await expect(staff.locator('main h1')).toHaveText(appName)
  await inspect(staff, '手机长应用名')
  await staff.close()
  console.log('通过 · 同名消歧、精确前缀、跨断点、强制颜色、长文本、应用权限和分页')
}
try {
  if (!process.argv.includes('--edge')) {
    await roleTest('管理员', false)
    await roleTest('部门主管', true)
    await roleTest('员工', true)
  }
  await preferences()
  await stress()
  if (errors.length) console.error(JSON.stringify(errors, null, 2))
  assert.deepEqual(errors, [])
  console.log('通过 · ' + screens + ' 个状态布局' + (withAxe ? '与 axe-core 检查' : ''))
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
