// Standalone stage acceptance against a fresh in-memory company.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { chromium, expect } from '@playwright/test'
import { fixture } from '../tests/fixture.mjs'
assert(
  process.env.QH_STAGE === '1' && existsSync(new URL('../.sandbox/stage/index.html', import.meta.url)),
  '请用 QH_STAGE=1 npm run build 生成隔离页面',
)
const { db, root, close } = await fixture()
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
      const el = document.querySelector('dialog[open].mt-dialog') || document.querySelector('.mt-page')
      if (!el) return []
      const result = await window.axe.run(document, {
        runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'],
      })
      return result.violations.map((v) => [v.id, v.nodes.slice(0, 3).map((n) => n.target)])
    })
    if (violations.length) errors.push(violations)
  }
  const over = await p.evaluate(() =>
    [document.documentElement, ...document.querySelectorAll('dialog[open] .fields, .mt-page')].map((node) => [
      node.scrollWidth,
      node.clientWidth,
    ]),
  )
  for (const [w, c] of over) assert.ok(w <= c + 2, JSON.stringify(over))
}
async function nav(p, label = '人事材料') {
  const n = p.locator('nav[aria-label="主导航"]')
  if (!(await n.isVisible())) await click(p, '打开导航')
  await click(n, label)
  if (label === '工作台') return expect(p.locator('.qh-home')).toBeVisible()
  await expect(p.locator('main .work h1').first()).toHaveText(label)
  if (label === '人事材料') await expect(p.locator('.mt-page table')).toBeAttached()
  await check(p)
}
async function save(p, label) {
  await check(p)
  const reply = p.waitForResponse(
    (r) => r.url().includes('/api/materials/') && r.request().method() === 'POST',
  )
  await click(modal(p), label)
  const res = await reply
  assert.equal(res.status(), 200, await res.text())
  await expect(modal(p)).toHaveCount(0)
}
import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { PDFDocument } from 'pdf-lib'
const picture = sharp({ create: { width: 500, height: 300, channels: 3, background: '#779988' } })
const png = await picture.png().toBuffer(),
  jpg = await picture.jpeg().toBuffer()
const doc = await PDFDocument.create()
doc.addPage().drawText('FICTIONAL TEST ONLY')
const pdf = Buffer.from(await doc.save())
const file = (p, buffer, mime, name) =>
  modal(p).locator('input[type=file]').setInputFiles({ name, mimeType: mime, buffer })
const read = async (p, v, bytes) => {
  const reply = p.waitForEvent('download')
  await click(modal(p), '下载 V' + v)
  const result = await reply
  assert.match(result.suggestedFilename(), new RegExp('^qh-[a-f0-9-]+-v' + v + '\\.(png|jpg|pdf)$'))
  assert.deepEqual(readFileSync(await result.path()), bytes)
  await result.delete()
}
const open = (p, title, label) => click(p.locator('.mt-page tbody tr').filter({ hasText: title }), label)
const act = async (p, label, reason) => {
  await click(modal(p), label)
  if (reason) await modal(p).getByLabel('处理说明').fill(reason)
  await save(p, label)
}
try {
  const s = await user('员工', true)
  await nav(s, '员工档案')
  await click(s.locator('tbody tr').first(), '查看')
  await click(modal(s), '查看人事材料')
  await expect(s.locator('.mt-page h1')).toHaveText('人事材料')
  await click(s, '提交材料')
  await modal(s).getByLabel('材料标题').fill('入职准备表样件')
  await file(s, png, 'image/png', '伪装.pdf.png')
  await expect(modal(s)).toContainText('单一扩展名')
  await file(s, png, 'image/png', '样件.png')
  await save(s, '提交材料')
  await expect(s.locator('.mt-page')).toContainText('待核对')
  const m = await user('部门主管', true)
  await nav(m)
  await expect(m.locator('.mt-page')).toContainText('暂无符合条件的材料')
  await expect(m.locator('.mt-page')).not.toContainText('入职准备表样件')
  const a = await user('管理员', false)
  await nav(a, '消息中心')
  await click(a, '有人事材料待核对')
  await expect(btn(a, '核对归档')).toBeDisabled()
  await read(a, 1, png)
  await act(a, '退回补充', '请补齐第二页样件')
  await nav(s, '消息中心')
  await click(s, '人事材料已更新')
  await expect(modal(s)).toContainText('请补齐第二页样件')
  await click(modal(s), '补交新版本')
  await file(s, jpg, 'image/jpeg', '入职样件.jpg')
  await save(s, '补交新版本')
  await nav(a, '工作台')
  await nav(a)
  await open(a, '入职准备表样件', '核对')
  await read(a, 1, png)
  await expect(btn(a, '核对归档')).toBeDisabled()
  await read(a, 2, jpg)
  await act(a, '核对归档', '已核对版本与页码')
  await nav(s, '工作台')
  await nav(s)
  await open(s, '入职准备表样件', '查看')
  await read(s, 2, jpg)
  await act(s, '确认收悉')
  await expect(s.locator('.mt-page')).toContainText('已收悉')
  await click(a, '新增材料')
  await modal(a).getByLabel('所属员工').selectOption('e11')
  await modal(a).getByLabel('材料标题').fill('切换前的标题')
  await file(a, png, 'image/png', '换人前样件.png')
  await modal(a).getByLabel('搜索员工').fill('QH0012')
  await expect(modal(a).locator('input[type=file]')).toHaveValue('')
  await expect(modal(a).getByLabel('材料标题')).toHaveValue('')
  await modal(a).getByLabel('所属员工').selectOption('e12')
  await modal(a).getByLabel('材料类别').selectOption('合同扫描件')
  await modal(a).getByLabel('材料标题').fill('演示合同样件')
  await file(a, pdf, 'application/pdf', '样件.pdf')
  await save(a, '人事归档')
  await nav(s, '消息中心')
  await click(s, '人事材料已归档')
  await read(s, 1, pdf)
  await check(s)
  await click(modal(s), '关闭')
  await open(a, '演示合同样件', '查看')
  await modal(a).locator('summary').click()
  await act(a, '作废材料', '演练结束后清理')
  await open(a, '演示合同样件', '查看')
  await modal(a).locator('summary').click()
  await click(modal(a), '清理文件')
  await expect(btn(a, '清理文件')).toBeDisabled()
  await modal(a).getByLabel('处理说明').fill('测试文件无保留需要')
  await modal(a).getByRole('checkbox').check()
  const key = db.one("SELECT id FROM person_materials WHERE title='演示合同样件'").id
  await modal(a).getByLabel('材料编号末八位').fill(key.slice(-8))
  await save(a, '清理文件')
  await expect(a.locator('.mt-page')).toContainText('文件已清理')
  assert.equal(db.one('SELECT count(*) n FROM material_files').n, 2)
  assert.deepEqual(errors, [])
  console.log('人事材料浏览器通过 · 档案入口、手机提交、退回补交、历史版本及核对、下载比对、直接归档及清理')
} finally {
  await browser.close()
  await close()
}
