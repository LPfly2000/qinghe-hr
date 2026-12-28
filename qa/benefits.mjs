import { expect, chromium } from '@playwright/test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { connect, now } from '../server/db.js'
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
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('response', (r) => {
    if (r.status() >= 400 && r.url().includes('/api/benefits')) errors.push(r.status() + ' ' + r.url())
  })
  p.setDefaultTimeout(5500)
  await p.goto('http://127.0.0.1:' + server.address().port)
  await click(p, role)
  await nav(p, '业务应用')
  await p.locator('[data-qh-app="benefit"]').click()
  await expect(p.locator('h1')).toHaveText('社保与福利')
  return p
}
async function width(p) {
  const result = await p.evaluate(() =>
    [
      document.documentElement,
      ...document.querySelectorAll(
        '.bf,.bf-nav,.bf-pad,.bf-editor,.bf-summary,.bf-pair,.bf-select,.bf-check-row,.bf-form,.bf-target',
      ),
    ]
      .filter((x) => x.scrollWidth > x.clientWidth + 1)
      .map((x) => [x.className, x.scrollWidth, x.clientWidth]),
  )
  assert.deepEqual(result, [])
  if (process.argv.includes('--axe')) {
    const issues = await p.evaluate(async () => {
      const where = document.querySelector('dialog[open]') || document.querySelector('.bf')
      const { violations } = await window.axe.run(where, {
        runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'] },
      })
      return violations.map((x) => [x.id, x.nodes[0]?.failureSummary, x.nodes[0]?.target])
    })
    assert.deepEqual(issues, [])
  }
}
const close = async (p) => expect(dialog(p)).toHaveCount(0)
const month = now().slice(0, 7)
async function create(p) {
  await click(p, '新增方案')
  const f = dialog(p)
  await label(f, '方案名称').fill('装配组方案')
  await label(f, '适用地区或团队').fill('A 车间')
  await label(f, '项目名称 1').fill('险种甲')
  await label(f, '个人比例（%） 1').fill('1.56')
  await label(f, '单位比例（%） 1').fill('2')
  await click(f, '添加项目')
  await label(f, '项目名称 2').fill('公积金')
  await label(f, '项目类别 2').selectOption('公积金')
  await label(f, '个人固定（元） 2').fill('55.69')
  await label(f, '单位固定（元） 2').fill('101.99')
  await label(f, '方案说明').fill('按本季度核定信息登记')
  await width(p)
  await click(f, '新增方案')
  await close(p)
  await expect(btn(p, '新增方案')).toHaveCount(0)
}
async function start(p, action) {
  await label(p, '批量办理').selectOption(action)
  await label(p, '搜索参保员工').fill('QH0012')
  await label(p, '选择 QH0012').check()
  await width(p)
  await click(p, '办理 1 人')
  await expect(btn(p, '开始预检')).toBeVisible()
}
async function confirm(p, action) {
  const area = p.locator('.bf-confirm')
  await label(area, '核实说明').fill('对照核定表完成内部校验')
  for (const c of await area.getByRole('checkbox').all()) await c.check()
  await width(p)
  await click(area, '确认' + action + ' 1 人')
  await expect(p.locator('.bf-ready')).toContainText('已完成' + action)
}
async function download(p, text) {
  const [file] = await Promise.all([p.waitForEvent('download'), click(p, text)])
  return readFileSync(await file.path(), 'utf8')
}
async function capture(p, name) {
  if (process.argv.includes('--capture')) await p.screenshot({ path: '.sandbox/benefit-' + name + '.png' })
}
let p
try {
  p = await login('管理员')
  await create(p)
  await p.keyboard.press('Control+k')
  const query = p.getByLabel('搜索内容')
  await query.fill('QH0012 福利')
  await p.locator('.qh-results [role="option"]').filter({ hasText: '社保与福利' }).first().click()
  await expect(p.locator('.bf-target')).toContainText('QH0012')
  await expect(p.locator('.bf tbody tr')).toHaveCount(1)
  await expect(row(p, 'QH0012')).toBeVisible()
  await click(p, '清除人员筛选')
  await expect(row(p, 'QH0001')).toBeVisible()
  await start(p, '增员')
  await label(p, '参保方案').selectOption(db.one('SELECT id FROM benefit_plans').id)
  await label(p, '统一公积金基数（元）').fill('1000')
  await label(p, '统一社保基数（元）').fill('1000')
  await click(p, '开始预检')
  await confirm(p, '增员')
  await click(p, '月度账单')
  await expect(row(p, 'QH0012')).toBeVisible()
  await capture(p, 'roster')
  await start(p, '登记')
  await click(p, '开始预检')
  await p.locator('.bf-csv summary').click()
  const template = await download(p, '下载模板')
  assert.match(template, /险种甲/)
  const upload = (text) =>
    label(p, '上传福利模板').setInputFiles({
      name: '核定.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(text),
    })
  await upload(template.split(/\r?\n/)[0] + '\nQH0012,' + month + ',险种甲,25.001,')
  await expect(p.locator('.bf-alert')).toBeVisible()
  await upload(template.split(/\r?\n/)[0] + '\nQH0012,' + month + ',险种甲,25.01,')
  await expect(btn(p, '清除 1 人的个别值')).toBeVisible()
  await click(p, '重新预检')
  await p.locator('.bf-check-row summary').click()
  await expect(label(p, 'QH0012 险种甲 个人核定')).toHaveValue('25.01')
  await label(p, 'QH0012 险种甲 单位核定').fill('66.213')
  await expect(btn(p, '确认登记 1 人')).toBeDisabled()
  await click(p, '重新预检')
  await expect(p.locator('.bf-check-row')).toContainText('需修正')
  await p.locator('.bf-check-row summary').click()
  await label(p, 'QH0012 险种甲 单位核定').fill('66.21')
  await expect(btn(p, '确认登记 1 人')).toHaveCount(0)
  await click(p, '重新预检')
  await expect(p.locator('.bf-check-row')).toContainText('168.2')
  await confirm(p, '登记')
  await expect(row(p, 'QH0012')).toContainText('待公开')
  await p.setViewportSize({ width: 360, height: 780 })
  await width(p)
  await capture(p, 'mobile')
  await click(row(p, 'QH0012'), '明细')
  await expect(dialog(p)).toContainText('险种甲')
  await width(p)
  await p.keyboard.press('Escape')
  await close(p)
  await start(p, '对账')
  await label(p, '人工结论').selectOption('已核实')
  await click(p, '开始预检')
  await confirm(p, '对账')
  await expect(row(p, 'QH0012')).toContainText('已核实')
  assert.match(await download(p, '导出月差异'), /上月无账单/)
  assert.match(await download(p, '导出明细'), /66\.21/)
  assert.match(await download(p, '导出对账表'), /已核实/)
  await start(p, '公开')
  await click(p, '开始预检')
  await confirm(p, '公开')
  await start(p, '更正')
  await click(p, '开始预检')
  await p.locator('.bf-check-row summary').click()
  await width(p)
  await label(p, 'QH0012 险种甲 个人核定').fill('28.71')
  await capture(p, 'correction')
  await click(p, '重新预检')
  await confirm(p, '更正')
  await expect(row(p, 'QH0012')).toContainText('需复核')
  await click(p, '年度汇总')
  assert.match(await download(p, '导出年度汇总'), /84\.4/)
  await width(p)
  await click(p, '旧台账')
  await click(p, '补录旧台账')
  await label(dialog(p), '员工').selectOption('e12')
  await label(dialog(p), '福利项目或参保月份').fill('旧记录核实')
  await label(dialog(p), '金额（元）').fill('195.15')
  await click(dialog(p), '保存旧台账')
  await close(p)
  await label(p, '搜索福利记录').fill('旧记录核实')
  await expect(row(p, 'QH0012')).toContainText('195.15')
  await width(p)
  const s = await login('员工', 360)
  await expect(btn(s, '参保档案')).toHaveCount(0)
  await click(row(s, '月度明细'), '查看')
  await expect(dialog(s)).toContainText('28.71')
  await expect(dialog(s)).not.toContainText('基数')
  await width(s)
  await s.keyboard.press('Escape')
  await close(s)
  await click(row(s, '旧记录核实'), '查看')
  await expect(label(dialog(s), '金额（元）')).toBeDisabled()
  await width(s)
  const m = await login('部门主管', 360)
  await expect(btn(m, '参保档案')).toHaveCount(0)
  await expect(m.locator('.bf')).not.toContainText('旧记录核实')
  await expect(m.locator('.bf')).not.toContainText('84.4')
  await width(m)
  await click(p, '月度账单')
  await start(p, '撤销公开')
  await click(p, '开始预检')
  await confirm(p, '撤销公开')
  await expect(row(p, 'QH0012')).toContainText('已取消')
  await s.keyboard.press('Escape')
  await close(s)
  await click(s, '返回')
  await s.locator('[data-qh-app="benefit"]').click()
  await expect(row(s, '旧记录核实')).toBeVisible()
  await expect(row(s, '月度明细')).toHaveCount(0)
  assert.deepEqual(errors, [])
  console.log('社保与福利桌面、360px 手机端和三角色流程通过')
} catch (e) {
  if (p) console.error((await p.locator('body').innerText()).slice(-800), errors)
  throw e
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
