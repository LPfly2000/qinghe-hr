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
await journey('登录策略预检、共享设备退出和继续使用保留未保存表单', async ({ view, db, login }) => {
  const a = await pageOf(view, '管理员', 1400)
  const s = await pageOf(view, '员工', 360)
  const m = await login('manager')
  const old = await login('manager')
  await nav(a, '企业设置')
  await click(a, '登录策略')
  await field(a, '空闲退出时间').selectOption('5')
  await field(a, '同时登录上限').selectOption('1')
  await click(modal(a), '预检影响')
  await expect(modal(a)).toContainText('退出 1 个旧会话')
  await verify(a, '企业登录策略')
  await field(a, '已核对影响').check()
  await click(modal(a), '应用登录策略')
  await expect(modal(a)).toHaveCount(0)
  await m('check', undefined, 401)
  await old('check')
  await nav(s, '审批中心')
  await click(s, '发起申请')
  const draft = modal(s).locator('textarea').first()
  await draft.fill('超时提醒前填写的表单')
  // Consume the gesture flag before moving server activity close to the deadline.
  await Promise.all([
    s.waitForResponse((r) => r.url().includes('/api/check')),
    s.evaluate(() => window.dispatchEvent(new Event('focus'))),
  ])
  async function near(seconds, mode = 'lastActivity') {
    const when = Date.now() + (mode === 'expires' ? seconds : seconds - 300) * 1000
    db.run('UPDATE sessions SET ' + mode + "=? WHERE username='staff'", when)
    const response = s.waitForResponse((r) => r.url().includes('/api/check'))
    await s.evaluate(() => window.dispatchEvent(new Event('focus')))
    await response
  }
  await near(46)
  await expect(modal(s)).toContainText('登录即将到期')
  await verify(s, '共享电脑空闲提醒')
  await click(modal(s), '继续使用')
  await expect(s.locator('dialog[open]')).toHaveCount(1)
  await expect(draft).toHaveValue('超时提醒前填写的表单')
  await near(40, 'expires')
  await expect(modal(s)).toContainText('登录即将满 8 小时')
  await expect(button(modal(s), '继续使用')).toHaveCount(0)
  await click(modal(s), '返回保存')
  await expect(draft).toHaveValue('超时提醒前填写的表单')
  await near(1, 'expires')
  await expect(button(s, '员工')).toBeVisible({ timeout: 5500 })
  await expect(s.locator('nav')).toHaveCount(0)
  await expect(s.locator('body')).not.toContainText('超时提醒前填写的表单')
  await s.reload()
  await expect(button(s, '员工')).toBeVisible()
})
