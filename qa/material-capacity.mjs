// Standalone, temporary company. Simulated revision metadata lets us test the last free slot without a large blob.
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect } from '@playwright/test'
import { journey, button, nav, screen } from './browser-fixture.mjs'

assert(
  process.env.QH_STAGE === '1' && existsSync('.sandbox/stage/index.html'),
  '请先进行 QH_STAGE=1 隔离构建',
)
const axe = process.argv.includes('--axe')
let checked = 0
async function inspect(p, name) {
  await screen(p, name)
  const overflow = await p.evaluate(() =>
    [...document.querySelectorAll('.mt-intro, .mt-intro *')]
      .filter((el) => el.clientWidth && el.scrollWidth > el.clientWidth + 1 && !el.matches('input'))
      .map((el) => el.nodeName + '.' + el.className),
  )
  assert.deepEqual(overflow, [], name + ' 有内容超出容器')
  if (axe) {
    const issues = await p.evaluate(async () => {
      const audit = await window.axe.run(document, {
        runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'],
      })
      return audit.violations.map((issue) => [issue.id, issue.nodes[0].target, issue.nodes[0].failureSummary])
    })
    assert.deepEqual(issues, [], name)
  }
  checked++
}
function versions(db, employeeId, n, size) {
  const id = 'estimate-' + employeeId
  const createdAt = '2026-01-01'
  db.put('person_materials', {
    id,
    employeeId,
    currentRev: n,
    kind: '入职材料',
    title: '估算容量样件',
    source: '人事归档',
    state: '已退回',
    createdAt,
    updatedAt: createdAt,
  })
  for (let rev = 1; rev <= n; rev++) {
    db.put('material_versions', {
      id: id + '-' + rev,
      materialId: id,
      rev,
      ext: 'png',
      size,
      digest: 'c'.repeat(64),
      createdAt,
    })
  }
}
await journey('人事材料企业容量估算', async ({ view, db, today }) => {
  async function enter(role, width) {
    const p = await view(role, width)
    if (axe) {
      await p.addInitScript({ path: process.env.QH_AXE_PATH || resolve('node_modules/axe-core/axe.min.js') })
      await p.reload()
      await p.locator('.qh-home').waitFor()
    }
    await nav(p, '人事材料')
    await p.locator('.mt-cap').waitFor()
    return p
  }
  const p = await enter('管理员', 1366)
  const toggle = button(p, '估算容量')
  const estimate = p.locator('#mt-estimate')
  const status = estimate.getByRole('status')
  const people = p.getByLabel('预计人数')
  const copies = p.getByLabel('每人份数')
  const average = p.getByLabel('每份平均大小')
  const batch = async (persons, per, kib) => {
    for (const [field, value] of [
      [people, persons],
      [copies, per],
      [average, kib],
    ])
      await field.fill(String(value))
  }
  await expect(toggle).toHaveAttribute('aria-expanded', 'false')
  await expect(estimate).toBeHidden()
  await inspect(p, '容量桌面折叠')
  const sent = []
  const watch = (req) => {
    if (['fetch', 'xhr'].includes(req.resourceType()) && new URL(req.url()).pathname !== '/api/check')
      sent.push(req.url())
  }
  p.on('request', watch)
  const storage = () => p.evaluate(() => [JSON.stringify(localStorage), JSON.stringify(sessionStorage)])
  const before = await storage()
  await toggle.focus()
  await p.keyboard.press('Enter')
  await expect(toggle).toHaveAttribute('aria-expanded', 'true')
  await p.keyboard.press('Tab')
  await expect(people).toBeFocused()
  const active = db.one("SELECT COUNT(*) AS n FROM employees WHERE status<>'离职' AND hireDate<=?", today).n
  await expect(people).toHaveValue(String(active))
  await expect(estimate).toContainText('个人已用额度未知')
  await expect(estimate).toContainText('不预留空间')
  await batch(500, 1, 600)
  for (const text of ['预计超出 64 人', '最多可收 436 人', '约缺 36.97 MiB', '524.28 KiB'])
    await expect(status).toContainText(text)
  await inspect(p, '容量桌面五百人')
  await average.fill('524.28')
  await expect(status).toContainText('本批预计可收齐')
  await average.fill('524.29')
  await expect(status).toContainText('预计超出 1 人')
  await batch(256, 1, 1024)
  await expect(status).toContainText('最多可收 256 人')
  await expect(status).toContainText('0 字节')
  await inspect(p, '容量字节恰好足够')
  await batch(500, 10, 1)
  await expect(status).toContainText('预计还剩 0 件')
  await copies.fill('11')
  await expect(status).toContainText('缺 500 件')
  await expect(status).toContainText('每人最多 10 份')
  await batch(1, 12, 1024)
  await expect(status).toContainText('本批预计可收齐')
  await copies.fill('13')
  await expect(status).toContainText('每人缺 1 MiB')
  await expect(status).toContainText('最多可收 0 人')
  await batch(1, 200, 10)
  await expect(status).toContainText('本批预计可收齐')
  await copies.fill('201')
  await expect(status).toContainText('每人缺 1 件')
  await batch(1, 1, 1024.01)
  await expect(status).toContainText('超过单件上限 11 字节')
  await expect(status).toContainText('最多可收 0 人')
  await inspect(p, '容量单件超限')
  await batch(-1, 0, 'NaN')
  for (const field of [people, copies, average]) await expect(field).toHaveAttribute('aria-invalid', 'true')
  await expect(estimate.locator('.mt-forecast')).toHaveCount(0)
  await inspect(p, '容量输入校验')
  await batch(501, '', '0.001')
  for (const field of [people, copies, average]) await expect(field).toHaveAttribute('aria-invalid', 'true')
  await batch(256, 1, 1024)
  await toggle.click()
  await expect(estimate).toBeHidden()
  await toggle.click()
  await expect(people).toHaveValue('256')
  assert.deepEqual(sent, [])
  assert.deepEqual(await storage(), before)
  p.off('request', watch)
  console.log('通过 · 500 人、件数与字节、单件与每人、建议边界、键盘开合和本机计算')
  versions(db, 'e2', 1, 1)
  const filter = p.getByLabel('筛选类别')
  await filter.selectOption('合同扫描件')
  await expect(status).toContainText('缺 1 字节')
  await expect(status).toContainText('最多可收 255 人')
  await expect(p.locator('.mt-cap')).toContainText('1 / 5000 件')
  await inspect(p, '容量差一字节')
  const mobile = await enter('管理员', 360)
  await button(mobile, '估算容量').tap()
  await mobile.getByLabel('预计人数').fill('500')
  await expect(mobile.locator('#mt-estimate')).toContainText('最多可收 436 人')
  for (const width of [320, 360, 390, 720, 721, 1024, 1280]) {
    await mobile.setViewportSize({ width, height: 780 })
    await inspect(mobile, '容量估算' + width)
  }
  await mobile.setViewportSize({ width: 320, height: 660 })
  await mobile.getByLabel('每人份数').fill('5000')
  await mobile.getByLabel('每份平均大小').fill('99999.99')
  await inspect(mobile, '容量极值手机')
  await mobile.getByLabel('预计人数').fill('')
  await expect(mobile.locator('#mt-estimate .mt-forecast')).toHaveCount(0)
  await inspect(mobile, '容量校验手机')
  await mobile.close()
  db.transaction(() => {
    for (let i = 3; i <= 26; i++) versions(db, 'e' + i, 200, 1024)
    versions(db, 'e27', 198, 1024)
  })
  await filter.selectOption('培训凭证')
  await expect(p.locator('.mt-cap')).toContainText('4999 / 5000 件')
  await batch(1, 2, 1)
  await expect(status).toContainText('缺 1 件')
  await copies.fill('1')
  await expect(status).toContainText('最多可收 1 人')
  versions(db, 'e28', 1, 1)
  await filter.selectOption('入职材料')
  await expect(status).toContainText('企业额度已用尽')
  await expect(status).toContainText('最多可收 0 人')
  await inspect(p, '容量企业满额')
  await p.close()
  console.log('通过 · 临时版本账本、筛选不缩小企业用量、差一字节、最后一件和已满、跨设备尺寸')
  for (const [role, width] of [
    ['员工', 360],
    ['部门主管', 1280],
  ]) {
    const other = await enter(role, width)
    await expect(other.locator('#mt-estimate')).toHaveCount(0)
    await expect(button(other, '估算容量')).toHaveCount(0)
    await expect(other.locator('.mt-cap')).toContainText('个人文件空间')
    await inspect(other, role + '没有企业容量估算')
    await other.close()
  }
  console.log('通过 · ' + checked + ' 个界面布局' + (axe ? '与 axe-core 检查' : '检查'))
})
