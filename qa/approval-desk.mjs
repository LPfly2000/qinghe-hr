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
await journey('催办、批量预检与跨端处理冲突', async ({ view, today, roles }) => {
  const { s } = await roles()
  const rows = []
  for (const i of [1, 2, 3]) {
    const r = await s.submit({
      employeeId: 'e12',
      type: '加班',
      startDate: day(today, -60 + i),
      hours: i,
      reason: '批次核验工单 ' + i,
    })
    rows.push((await s.details(r.id)).request)
  }
  const m = await pageOf(view, '部门主管', 360)
  await nav(m, '审批中心')
  await click(m, '批量审批')
  const choose = async (p, count) => {
    await field(p, '搜索待审批申请').fill('批次核验工单')
    const checks = modal(p).locator('label.ad-check')
    await expect(checks).toHaveCount(count)
    for (const row of await checks.all()) await row.click()
  }
  await choose(m, 3)
  await verify(m, '主管批量勾选')
  await click(modal(m), '预检 3 单')
  await expect(modal(m)).toContainText('共同审批意见')
  await expect(button(modal(m), '通过 3 单')).toBeDisabled()
  await field(m, '共同审批意见').fill('依据加班记录核对通过')
  await field(m, '我已逐笔核对').check()
  await verify(m, '手机批量复核')
  const f = await pageOf(view, '员工', 360)
  await nav(f, '审批中心')
  await expect(button(f, '批量审批')).toHaveCount(0)
  await click(f.locator('tbody tr').filter({ hasText: '批次核验工单 1' }), '查看')
  await click(modal(f), '提醒审批人')
  await expect(modal(f)).toContainText('已发送站内提醒')
  await expect(button(modal(f), '提醒审批人')).toHaveCount(0)
  await verify(f, '申请人手机催办')
  await click(modal(m), '通过 3 单')
  await expect(modal(m)).toContainText('整批未提交')
  await expect(button(modal(m), '通过 3 单')).toHaveCount(0)
  await click(modal(m), '刷新重选')
  for (const r of rows) assert.equal((await s.details(r.id)).request.status, '待审批')
  await choose(m, 3)
  await click(modal(m), '预检 3 单')
  await expect(field(m, '共同审批意见')).toHaveValue('依据加班记录核对通过')
  await expect(field(m, '我已逐笔核对')).not.toBeChecked()
  await click(modal(m), '返回选择')
  await expect(modal(m)).toContainText('已选 3 单')
  await click(modal(m), '取消')
  const a = await pageOf(view, '管理员', 1370)
  await nav(a, '审批中心')
  await click(a, '批量审批')
  await choose(a, 3)
  await verify(a, '管理员批量审批')
  await click(modal(a), '预检 3 单')
  await field(a, '共同审批意见').fill('现场工单已核对')
  await field(a, '我已逐笔核对').check()
  await verify(a, '管理员审批预检')
  await click(modal(a), '通过 3 单')
  await expect(modal(a)).toHaveCount(0)
  for (const r of rows) {
    const info = await s.details(r.id)
    assert.equal(info.request.status, '已通过')
    assert.equal(info.events.at(-1).comment, '现场工单已核对')
  }
})
