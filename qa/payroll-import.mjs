import { expect, chromium } from '@playwright/test'
import { once } from 'node:events'
import { readFileSync, existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import Papa from 'papaparse'
import { connect, day, now } from '../server/db.js'
import { createApp } from '../server/index.js'

assert(
  process.env.QH_STAGE === '1' && existsSync('.sandbox/stage/index.html'),
  '请先用 QH_STAGE=1 构建隔离版本',
)
const db = connect(':memory:', true)
const sample = db.byId('employees', 'e12')
db.transaction(() => {
  for (let i = db.one('SELECT COUNT(*) AS n FROM employees').n + 1; i <= 500; i++)
    db.put('employees', { ...sample, id: 'test-' + i, code: 'ZZ' + i, name: '演示' + i })
})
const server = createApp(db).listen(0, '127.0.0.1')
await once(server, 'listening')
const browser = await chromium.launch({ channel: 'chrome' })
const errors = []
const month = day(now().slice(0, 10), 75).slice(0, 7)
const button = (p, name) => p.getByRole('button', { name, exact: true })
const click = (p, name) => button(p, name).first().click()
const label = (p, name) => p.getByLabel(name, { exact: true })
const text = (p, part) => p.getByText(part, { exact: false }).first()
const payroll = (id = 'e12') => db.one('SELECT * FROM payroll WHERE employeeId=? AND month=?', id, month)
async function login(role, width = 1360) {
  const p = await browser.newPage({ viewport: { width, height: 800 } })
  p.on('pageerror', (e) => errors.push(String(e)))
  p.setDefaultTimeout(5500)
  await p.goto('http://127.0.0.1:' + server.address().port)
  await click(p, role)
  if (width < 800) await click(p, '打开导航')
  await p.locator('nav').getByText('薪酬管理', { exact: true }).first().click()
  await expect(p.locator('h1')).toHaveText('薪酬管理')
  return p
}
async function width(p) {
  const result = await p.evaluate(() =>
    [
      document.documentElement,
      ...document.querySelectorAll(
        '.pi,.pi-panel,.pi-detail,.pi-stats,.pi-tray,.pi-impact,.pi-fields,.pi-toolbar,.pay-page .workhead',
      ),
    ]
      .filter((el) => el.scrollWidth > el.clientWidth + 1)
      .map((x) => [x.className, x.clientWidth, x.scrollWidth]),
  )
  assert.deepEqual(result, [])
}
async function download(p, name) {
  const wait = p.waitForEvent('download')
  await click(p, name)
  const file = await wait
  const data = readFileSync(await file.path())
  await file.delete()
  assert.equal(data.subarray(0, 3).toString('hex'), 'efbbbf')
  return data.toString()
}
async function upload(p, text) {
  await label(p, '工资变量文件').setInputFiles({
    name: '青禾工资.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(text),
  })
  await click(p, '开始预检')
}
async function open(p) {
  await click(p, '导入变量')
  await expect(p.locator('h1')).toHaveText('导入工资变量')
  await label(p, '工资月份').fill(month)
}
async function check(p, count, explanation = '复核工号和实扣费用') {
  const name = '提交 ' + count + ' 份草稿'
  await expect(button(p, name)).toBeDisabled()
  await label(p, '核对说明').fill(explanation)
  await p.getByLabel('已核对全部').check()
  return name
}
try {
  const p = await login('管理员')
  await click(p, '新增工资单')
  await p.getByRole('button', { name: /添加项目/ }).click()
  await label(p, '项目名称 1').fill('个人所得税')
  await expect(label(p, '增减方向 1')).toHaveValue('minus')
  await expect(text(p, '切换为扣减')).toBeVisible()
  await label(p, '项目名称 1').fill('奖金')
  await expect(label(p, '增减方向 1')).toHaveValue('plus')
  await expect(text(p, '切换为增发')).toBeVisible()
  await p.keyboard.press('Escape')
  await click(p, '隐藏金额')
  await expect(button(p, '导入变量')).toBeDisabled()
  await click(p, '显示金额')
  await open(p)
  await width(p)
  if (process.env.QH_IMPORT_CAPTURE) await p.screenshot({ path: '.sandbox/payroll-import-desktop.png' })
  const template = await download(p, '下载逐人模板')
  const rows = Papa.parse(template, { delimiter: ',' }).data
  assert.equal(rows.length, 501)
  assert.ok(rows[0].includes('实扣个税'))
  await upload(
    p,
    '\uFEFF工号,月份,奖金,手工扣款\r\nQH0012,' + month + ',4.005,-2\r\n=SUM(1),' + month + ',2,0',
  )
  await expect(text(p, '有 2 行错误')).toBeVisible()
  const issues = await download(p, '下载错误表')
  assert.ok(issues.includes('奖金须为') && issues.includes('手工扣款须为') && issues.includes("'=SUM(1)"))
  await expect(button(p, '提交 1 份草稿')).toHaveCount(0)
  await width(p)
  rows[0].push('增发:夜班津贴')
  rows.slice(1).forEach((row) => {
    row[4] = '20.31'
    row[11] = '0.10'
    row.push('19.79')
  })
  await upload(p, '\uFEFF' + Papa.unparse(rows) + '\r\n')
  await expect(text(p, '预计写入 500 份草稿')).toBeVisible()
  await click(p, '下一页')
  await expect(text(p, '2 / 25')).toBeVisible()
  await label(p, '搜索工资变量').fill('QH0012')
  await expect(p.locator('.pi-detail')).toHaveCount(1)
  await p.locator('.pi-detail summary').click()
  await expect(p.locator('.pi-impact')).toContainText('夜班津贴')
  await expect(p.locator('.pi-impact')).toContainText('个人所得税')
  await width(p)
  const submit = await check(p, 500)
  await click(p, submit)
  await expect(text(p, '草稿已保存')).toBeVisible()
  assert.equal(payroll().total, sample.salary + 40)
  assert.equal(db.one("SELECT COUNT(*) n FROM payroll WHERE month=? AND status='草稿'", month).n, 500)
  await click(p, '查看本月草稿')
  await expect(p.locator('h1')).toHaveText('薪酬管理')
  await expect(label(p, '分类筛选')).toHaveValue(month)
  await expect(label(p, '状态筛选')).toHaveValue('草稿')
  await width(p)
  await p.close()

  const mobile = await login('管理员', 360)
  await width(mobile)
  await open(mobile)
  await expect(text(mobile, '新增 500')).toBeVisible()
  await width(mobile)
  const gb = Buffer.concat([
    Buffer.from('b9a4bac52cd4c2b7dd2cbd b1bdf0'.replace(' ', ''), 'hex'),
    Buffer.from('\r\nQH0012,' + month + ',0'),
  ])
  await upload(mobile, gb)
  await expect(text(mobile, '文件编码不符')).toBeVisible()
  await label(mobile, '文件编码').selectOption('gb18030')
  await click(mobile, '开始预检')
  await expect(text(mobile, '预计写入 1 份草稿')).toBeVisible()
  await label(mobile, '预检结果筛选').selectOption('替换金额')
  await mobile.locator('.pi-detail summary').click()
  await expect(mobile.locator('.pi-impact')).toContainText('20.31')
  await mobile.locator('.pi-items summary').first().click()
  await width(mobile)
  if (process.env.QH_IMPORT_CAPTURE)
    await mobile.screenshot({ path: '.sandbox/payroll-import-mobile.png', fullPage: true })
  const one = await check(mobile, 1)
  await expect(button(mobile, one)).toBeDisabled()
  await mobile.getByLabel('同意替换').check()
  await click(mobile, one)
  await expect(text(mobile, '草稿已保存')).toBeVisible()
  assert.equal(payroll().bonus, 19.79)
  assert.equal(payroll().deduction, 0.1)
  await width(mobile)
  await upload(mobile, gb)
  await expect(text(mobile, '没有需要写入')).toBeVisible()
  await width(mobile)
  await label(mobile, '文件编码').selectOption('utf-8')
  await upload(mobile, '工号\t月份\t奖金\r\nQH0013\t' + month + '\t75')
  await expect(text(mobile, '预计写入 1 份草稿')).toBeVisible()
  await check(mobile, 1)
  await mobile.getByLabel('同意替换').check()
  db.run("UPDATE employees SET salary=salary+1 WHERE id='e13'")
  await click(mobile, one)
  await expect(text(mobile, '未写入任何草稿')).toBeVisible()
  assert.equal(payroll('e13').bonus, 40.1)
  await width(mobile)
  await mobile.close()
  for (const role of ['部门主管', '员工']) {
    const page = await login(role, 360)
    await expect(button(page, '导入变量')).toHaveCount(0)
    await width(page)
    await page.close()
  }
  // The second signatory is a different account, with dual verification enabled.
  db.run("UPDATE accounts SET role='admin' WHERE username='manager'")
  db.put('business_settings', {
    id: 'company',
    actor: 'admin',
    value: JSON.stringify({ dualPay: true }),
    version: 1,
    updatedAt: now(),
  })
  const reviewer = await login('部门主管', 360)
  await open(reviewer)
  const current = reviewer.locator('.pi-history').first()
  await current.locator('> summary').click()
  await click(reviewer, '查看批次并复核')
  await expect(current.locator('.pi-detail')).toHaveCount(1)
  await current.locator('.pi-detail summary').click()
  await expect(current.locator('.pi-impact')).toContainText('夜班津贴')
  await width(reviewer)
  await click(reviewer, '核对发布 1 份')
  await expect(reviewer.locator('dialog')).toContainText('导入批次')
  await reviewer.locator('dialog textarea').fill('独立核对工资变量')
  reviewer.once('dialog', (dialog) => dialog.accept())
  await click(reviewer, '确认发布')
  await expect(reviewer.locator('dialog')).toHaveCount(0)
  assert.equal(payroll().status, '已发布')
  assert.equal(payroll('e13').status, '草稿')
  await reviewer.close()
  assert.deepEqual(errors, [])
  console.log(
    '薪酬变量导入通过 · 500 人模板 → 错误表 → 项目核对 → 草稿筛选；360px GB18030 清零、幂等、过期保护、权限和独立复核发布',
  )
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
