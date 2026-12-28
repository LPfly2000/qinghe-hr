// Standalone stage acceptance against a fresh in-memory company.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium, expect } from '@playwright/test'
import { fixture } from '../tests/fixture.mjs'
assert(
  process.env.QH_STAGE === '1' && existsSync(new URL('../.sandbox/stage/index.html', import.meta.url)),
  '请用 QH_STAGE=1 npm run build 生成隔离页面',
)
const { db, root, login, close } = await fixture()
const browser = await chromium.launch({ channel: 'chrome' })
const errors = []
const btn = (p, name) => p.getByRole('button', { name, exact: true }).first()
const click = (p, name) => btn(p, name).click()
const modal = (p) => p.locator('dialog[open]')
async function user(label, mobile) {
  const p = await browser.newPage({
    viewport: mobile ? { width: 360, height: 756 } : { width: 1420, height: 946 },
    hasTouch: mobile,
    isMobile: mobile,
  })
  if (process.env.QH_AXE_PATH) await p.addInitScript({ path: process.env.QH_AXE_PATH })
  p.setDefaultTimeout(5600)
  p.on('dialog', (d) => d.accept())
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('response', (r) => {
    if (r.status() >= 500) errors.push(r.url())
  })
  await p.goto(root)
  await click(p, label)
  await expect(p.locator('.qh-home')).toBeVisible()
  return p
}
async function check(p) {
  await p.evaluate(() => document.fonts.ready)
  if (process.env.QH_AXE_PATH) {
    const violations = await p.evaluate(async () => {
      const el = document.querySelector('dialog[open].sv-modal') || document.querySelector('.sv-page')
      if (!el) return []
      const result = await window.axe.run(document, {
        runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'],
      })
      return result.violations.map((v) => [v.id, v.nodes.slice(0, 3).map((n) => n.target)])
    })
    if (violations.length) errors.push(violations)
  }
  const over = await p.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('dialog[open] .fields, .sv-page')].map((node) => [
      node.scrollWidth,
      node.clientWidth,
    ]),
  )
  for (const [w, c] of over) assert.ok(w <= c + 2, JSON.stringify(over))
}
async function nav(p, label = '员工调研') {
  const n = p.locator('nav[aria-label="主导航"]')
  if (!(await n.isVisible())) await click(p, '打开导航')
  await click(n, label)
  await expect(p.locator('main .work h1').first()).toHaveText(label)
  if (label === '员工调研') await expect(p.locator('.sv-page table')).toBeVisible()
  await check(p)
}
async function save(p, label) {
  await check(p)
  const reply = p.waitForResponse((r) => r.url().includes('/api/surveys/') && r.request().method() === 'POST')
  await click(modal(p), label)
  const res = await reply
  assert.equal(res.status(), 200, await res.text())
  await expect(modal(p)).toHaveCount(0)
}
try {
  const a = await user('管理员', false)
  await nav(a)
  await click(a, '发起调研')
  await expect(modal(a)).toContainText('当前可邀请 3 人')
  await expect(btn(modal(a), '确认发布')).toBeDisabled()
  await click(modal(a), '批量邀请')
  await expect(a.locator('main .work h1').first()).toHaveText('账号管理')
  await expect(modal(a)).toContainText('邀请')
  await click(modal(a), '关闭')
  for (let i = 13; i <= 15; i++)
    db.run(
      "INSERT INTO accounts(username,employeeId,role,hash) SELECT ?,?,'staff',hash FROM accounts WHERE username='staff'",
      'peer' + i,
      'e' + i,
    )
  await nav(a)
  await click(a, '发起调研')
  await modal(a).getByLabel('调研主题').fill('一线交接体验')
  await modal(a).getByLabel('发布范围').selectOption('d2')
  await expect(modal(a)).toContainText('当前可邀请 5 人')
  await click(modal(a), '排班与交接')
  await save(a, '确认发布')
  const id = db.one('SELECT id FROM surveys').id
  const s = await user('员工', true)
  await nav(s, '消息中心')
  await click(s, '收到员工调研')
  await expect(modal(s)).toContainText('一线交接体验')
  await expect(btn(s, '提交回答')).toBeDisabled()
  await check(s)
  for (let i = 0; i < 5; i++)
    await s
      .locator('.sv-question')
      .nth(i)
      .getByRole('radio', { name: i ? '同意' : '不便回答', exact: true })
      .check()
  await save(s, '提交回答')
  await expect(s.locator('.sv-page')).toContainText('已提交')
  await expect(btn(s, '去填写')).toHaveCount(0)
  for (const u of ['manager', 'peer13', 'peer14', 'peer15']) {
    const api = await login(u)
    await api('surveys/answer', { id, values: [2, 4, 3, 3, 2] })
  }
  await click(a.locator('.sv-page'), '管理')
  await expect(modal(a)).toContainText('收集中不显示')
  await save(a, '提前结束')
  await click(a, '查看汇总')
  await expect(modal(a)).toContainText('样本不足')
  await expect(modal(a)).toContainText('参与率至少')
  await click(modal(a), '公布改进安排')
  await modal(a).getByRole('textbox', { name: '改进安排' }).fill('生产班组实施双人交接')
  await save(a, '确认公布')
  await click(a, '查看汇总')
  await click(modal(a), '补充进展')
  await modal(a).getByRole('textbox', { name: '当前进展' }).fill('已完成两组试点')
  await save(a, '发布进展')
  await click(a, '查看汇总')
  await click(modal(a), '登记落实')
  await modal(a).getByRole('textbox', { name: '落实结果' }).fill('所有班次完成交接')
  await save(a, '确认已落实')
  await click(a, '查看汇总')
  await save(a, '归档')
  await nav(s, '消息中心')
  await click(s, '调研改进已落实')
  await expect(modal(s)).toContainText('所有班次完成交接')
  await expect(modal(s)).toContainText('已完成两组试点')
  await expect(modal(s).locator('.sv-results')).toHaveCount(0)
  await check(s)
  const m = await user('部门主管', true)
  await nav(m)
  await click(m, '查看汇总')
  await expect(modal(m)).toContainText('样本不足')
  await check(m)
  assert.deepEqual(errors, [])
  console.log('员工调研浏览器通过 · 账号不足、批量邀请、部门发布、手机填写、汇总保护、改进进展与归档')
} finally {
  await browser.close()
  await close()
}
