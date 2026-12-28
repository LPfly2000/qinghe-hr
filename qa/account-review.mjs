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
await journey('逐人核对授权、访问范围、到期与其他窗口冲突', async ({ view, roles, today }) => {
  const { a } = await roles()
  await a('keys', {
    name: '班组终端',
    username: 'manager',
    scopes: ['employees:read'],
    expires: day(today, 7),
  })
  const p = await pageOf(view, '管理员', 1366)
  await nav(p, '账号管理')
  await click(p, '权限核对')
  await expect(p.locator('.az-review tbody tr')).toHaveCount(3)
  await verify(p, '账号权限核对')
  await click(p.locator('.az-review tbody tr').filter({ hasText: 'manager' }), '核对')
  await modal(p)
    .getByText(/基础档案范围 · /)
    .click()
  await field(p, '查权限覆盖人员').fill('QH0012')
  await expect(modal(p).locator('tbody tr')).toHaveCount(1)
  await verify(p, '查看授权名单')
  await modal(p)
    .getByText(/基础档案范围 · /)
    .click()
  const enter = async (p) => {
    await field(p, '核对结果').selectOption('已核对')
    await field(p, '核对说明').fill('检查部门名册与授权设备')
    await expect(button(modal(p), '登记结果')).toBeDisabled()
    await field(p, '已核实岗位需要').check()
  }
  await enter(p)
  const c = await pageOf(view, '管理员', 360)
  await nav(c, '账号管理')
  await click(c, '权限核对')
  await c.getByLabel('核对角色').selectOption('manager')
  await expect(c.locator('.az-review tbody tr')).toHaveCount(1)
  await verify(c, '手机核对权限')
  await click(c.locator('.az-review tbody tr'), '核对')
  await enter(c)
  await verify(c, '手机登记权限意见')
  await click(modal(c), '登记结果')
  await expect(modal(c)).toHaveCount(0)
  await expect(c.locator('.az-review tbody')).toContainText('已核对')
  await click(modal(p), '登记结果')
  await expect(modal(p)).toContainText('已变化')
  await click(modal(p), '重新读取并核对')
  await expect(modal(p)).toContainText('上次由')
  await modal(p)
    .getByText(/未到期且未撤销的密钥/)
    .click()
  await click(modal(p), '核查此账号密钥')
  await expect(p.locator('.work h1')).toHaveText('开放接口')
  await expect(p.locator('.int-keys tbody')).toContainText('班组终端')
  const download = c.waitForEvent('download')
  await click(c, '导出清单')
  const file = await download
  assert.match(file.suggestedFilename(), /账号权限核对/)
  await file.delete()
})
