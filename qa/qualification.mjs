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
import { day } from '../server/db.js'
await journey('班表资格跟进及换区间复查', async ({ view, today, login }) => {
  const a = await login()
  const start = day(today, 4),
    end = day(start, 4)
  const request = { employeeIds: ['e12'], startDate: start, endDate: end, shiftId: 'night' }
  const check = await a('schedule/preview', request)
  assert.equal(check.eligibility.affected, 5)
  await a('schedule', { ...request, previewToken: check.previewToken })
  const p = await pageOf(view, '部门主管', 360)
  await nav(p, '排班管理')
  await click(p, '资格核对')
  await p.getByLabel('开班日期从').fill(start)
  const rows = p.locator('.eq-board tbody tr').filter({ hasText: 'QH0012' })
  await expect(rows).toHaveCount(2)
  await verify(p, '手机班表资格缺口')
  const course = rows.filter({ hasText: '班组交接' })
  await click(course, '核对跟进')
  await expect(modal(p)).toContainText('5 天')
  await field(p, '跟进意见').fill('安排完成课程，班前再复核')
  await verify(p, '手机资格跟进')
  await click(modal(p), '登记跟进')
  await expect(course).toContainText('已跟进')
  await expect(p.locator('.eq-dashboard')).toContainText('5 人次')
  await click(course, '查看意见')
  await expect(modal(p)).toContainText('班前再复核')
  await click(modal(p), '关闭')
  const b = await pageOf(view, '管理员', 1370)
  await nav(b, '排班管理')
  await click(b, '资格核对')
  await b.getByLabel('开班日期从').fill(day(start, 1))
  const item = b.locator('.eq-board tbody tr').filter({ hasText: '班组交接' }).filter({ hasText: 'QH0012' })
  await expect(item).toContainText('待跟进')
  await verify(b, '开班日岗位资格核对')
  await click(item, '核对跟进')
  await modal(b)
    .getByText(/其他班表的跟进意见/)
    .click()
  await expect(modal(b)).toContainText('班前再复核')
  await click(modal(b), '取消')
  await click(item, '岗位资格')
  await expect(b.locator('.work h1')).toHaveText('人才发展')
  await expect(b.locator('.tl-page tbody tr')).toHaveCount(2)
  await expect(b.locator('.tl-page tbody tr').first()).toContainText('QH0012')
  const s = await pageOf(view, '员工', 360)
  await nav(s, '排班管理')
  await expect(button(s, '资格核对')).toHaveCount(0)
})
