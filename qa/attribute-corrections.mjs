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
import { visitApp } from './browser-fixture.mjs'
await journey('员工扩展资料提请更正、独立复核与消息回查', async ({ view, db }) => {
  const a = await pageOf(view, '管理员', 1366)
  await nav(a, '档案字段')
  await click(a, '字段设置')
  await click(a, '新增字段')
  await a.getByLabel('分组名称').fill('工作安排')
  await a.getByLabel('字段名称').fill('常用工位')
  await expect(a.getByLabel('允许本人申请更正')).toBeDisabled()
  await a.getByLabel('可见范围').selectOption('self')
  await a.getByLabel('允许本人申请更正').check()
  await verify(a, '开放档案更正')
  await click(a, '保存设置')
  await expect(a.locator('.af-rule')).toContainText('可申请更正')
  const s = await pageOf(view, '员工', 360)
  await nav(s, '员工服务')
  await click(s, '申请更正扩展档案')
  await expect(s.locator('.work h1')).toHaveText('档案字段')
  await expect(button(s, '更正核对')).toHaveCount(0)
  await click(s, '申请更正')
  await expect(button(modal(s), '提交更正')).toBeDisabled()
  await modal(s).getByRole('textbox', { name: '工作安排 / 常用工位' }).fill('西园二楼 D-13')
  await verify(s, '手机档案更正')
  await click(modal(s), '提交更正')
  await expect(modal(s)).toHaveCount(0)
  await expect(s.locator('tbody')).toContainText('待核对')
  assert.equal(db.one("select count(*) as n from attr_values where employeeId='e12'").n, 0)
  await nav(a, '消息中心')
  await click(a, '扩展档案待核对')
  await expect(modal(a)).toContainText('西园二楼 D-13')
  await field(a, '核对意见').fill('已与办公区安排核对')
  await expect(button(modal(a), '通过并更新')).toBeDisabled()
  await field(a, '已核对申请人').check()
  await verify(a, '档案更正核对')
  await click(modal(a), '通过并更新')
  await expect(modal(a)).toHaveCount(0)
  assert.equal(
    JSON.parse(db.one("select value from attr_values where employeeId='e12'").value),
    '西园二楼 D-13',
  )
  await nav(s, '消息中心')
  await click(s, '扩展档案更正已通过')
  await expect(modal(s)).toContainText('已与办公区安排核对')
  await expect(modal(s)).not.toContainText('西园二楼 D-13')
  await verify(s, '手机更正结果')
  await s.keyboard.press('Escape')
  await click(s, '申请更正')
  await modal(s).getByRole('textbox', { name: '工作安排 / 常用工位' }).fill('')
  await expect(button(modal(s), '提交更正')).toBeDisabled()
  await field(s, '确认申请清空').check()
  await click(modal(s), '提交更正')
  await expect(modal(s)).toHaveCount(0)
  await click(s.locator('tbody tr').filter({ hasText: '待核对' }), '查看')
  await click(modal(s), '撤回申请')
  await expect(s.locator('tbody')).toContainText('已撤回')
  assert.equal(
    JSON.parse(db.one("select value from attr_values where employeeId='e12'").value),
    '西园二楼 D-13',
  )
})
await journey('归档与恢复前筛查关联密钥', async ({ view, login, today }) => {
  const client = await login()
  const { id } = await client('designer', {
    name: '工装授权',
    title: '工装规格',
    access: 'personal',
    stages: '待处理/已完成',
    extra: [],
  })
  for (const [name, appIds] of [
    ['本应用', ['learning', id]],
    ['其他应用', ['learning']],
    ['范围未限定', undefined],
  ]) {
    await client('keys', { name, appIds, username: 'admin', expires: day(today, 9), scopes: ['apps:read'] })
  }
  const a = await pageOf(view, '管理员', 1366)
  await visitApp(a, '工装授权')
  await click(a, '归档应用')
  await expect(modal(a)).toContainText('归档不会撤销接口密钥')
  await click(modal(a), '检查关联密钥')
  await expect(a.locator('.work h1')).toHaveText('开放接口')
  await expect(a.locator('tbody tr')).toHaveCount(2)
  await expect(a.locator('tbody')).toContainText('本应用')
  await expect(a.locator('tbody')).toContainText('范围未限定')
  await expect(a.locator('tbody')).not.toContainText('其他应用')
  await verify(a, '归档前核对密钥')
  await click(a, '取消应用筛选')
  await expect(a.locator('tbody tr')).toHaveCount(3)
})
