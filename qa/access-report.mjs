import { expect } from '@playwright/test'
import { journey, nav, screen, click, field, modal, button } from './browser-fixture.mjs'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
const axe = process.argv.includes('--axe')
const pageOf = async (view, role, width) => {
  const p = await view(role, width)
  if (axe) {
    await p.addInitScript({ path: process.env.QH_AXE_PATH || resolve('node_modules/axe-core/axe.min.js') })
    await p.reload()
    await p.locator('nav').first().waitFor({ state: 'attached' })
  }
  return p
}
async function verify(p, name) {
  await screen(p, name)
  if (axe) {
    const issues = await p.evaluate(async () => {
      const r = await window.axe.run(document, {
        runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'],
      })
      return r.violations.map((v) => [v.id, v.nodes.map((x) => x.target), v.nodes[0].failureSummary])
    })
    assert.deepEqual(issues, [], name + ' ' + JSON.stringify(issues).slice(0, 1700))
  }
}
await journey('资料访问核查、按员工反查与汇总下载', async ({ view, roles }) => {
  const { a, m } = await roles()
  const d = await a.page('员工档案')
  await a.page('薪酬管理')
  await m('profile?id=e12')
  const e = d.employees.find((e) => e.id === 'e12')
  await a('exports/directory', {
    rows: [{ id: e.id, version: e.version }],
    fields: ['code', 'name', 'salary'],
  })
  const p = await pageOf(view, '管理员', 1366)
  await nav(p, '操作日志')
  await click(p, '访问核查')
  await expect(p.locator('tbody').getByText('档案含基本工资', { exact: true })).toBeVisible()
  await verify(p, '资料访问核查')
  await p.getByLabel('涉及员工').selectOption('e12')
  await p.getByLabel('读取方', { exact: true }).fill('manager')
  await expect(p.locator('.ar-work tbody tr')).toHaveCount(1)
  await expect(p.locator('.ar-work tbody tr')).toContainText('个人档案详情')
  await click(p, '查名单')
  await expect(modal(p)).toContainText(e.name)
  await verify(p, '读取名单')
  await p.keyboard.press('Escape')
  await click(p, '重置')
  await p.getByLabel('访问来源').selectOption('导出')
  await expect(p.locator('.ar-work tbody tr')).toHaveCount(1)
  const ready = p.waitForEvent('download')
  await click(p, '导出汇总')
  const file = await ready
  assert.ok(file.suggestedFilename().includes('访问核查_'))
  await file.delete()
  const cell = await pageOf(view, '管理员', 320)
  await nav(cell, '操作日志')
  await click(cell, '访问核查')
  await expect(cell.locator('tbody').getByText('档案含基本工资', { exact: true })).toBeVisible()
  await verify(cell, '手机访问核查')
  await click(cell.locator('tbody tr').filter({ hasText: '档案名册' }), '查名单')
  await expect(modal(cell).getByRole('button', { name: '下一页' })).toBeEnabled()
  await click(modal(cell), '下一页')
  await expect(modal(cell).getByRole('button', { name: '上一页' })).toBeEnabled()
  await verify(cell, '手机读取名单')
  await cell.keyboard.press('Escape')
  await click(cell.locator('.workhead'), '操作日志')
  await expect(cell.locator('.work h1')).toHaveText('操作日志')
})
