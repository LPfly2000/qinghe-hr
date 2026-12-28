import { chromium, expect } from '@playwright/test'
import { createApp } from '../server/index.js'
import { connect, now, day } from '../server/db.js'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

process.env.QH_STAGE = '1'
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const desktop = { width: 1440, height: 950 },
  mobile = { width: 360, height: 740 }
const nav = async (p, name) => {
  const opener = p.getByRole('button', { name: '打开导航', exact: true })
  if (await opener.isVisible()) await opener.click()
  await p.locator('nav').getByText(name, { exact: true }).click()
  await expect(p.locator('.work h1')).toHaveText(name)
}
const click = (root, name) => root.getByRole('button', { name, exact: true }).first().click()
async function run(viewport) {
  const db = connect(':memory:', true)
  const server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  const errors = []
  const p = await browser.newPage({ viewport, isMobile: viewport === mobile, hasTouch: viewport === mobile })
  const title = viewport === mobile ? '手机端' : '桌面端'
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('dialog', (d) => d.accept())
  p.setDefaultTimeout(4800)
  const dialog = p.locator('dialog:visible')
  const field = (label) => dialog.getByLabel(label).first()
  const save = async () => {
    await click(dialog, '保存')
    await dialog.waitFor({ state: 'hidden', timeout: 2400 })
  }
  try {
    await p.goto(url)
    await click(p, '管理员')
    await p.locator('nav').waitFor({ state: 'attached' })
    await nav(p, '招聘管理')
    await expect(p.locator('.rc-card').first()).toBeVisible()
    const overflow = await p.evaluate(() => document.documentElement.scrollWidth)
    assert.ok(overflow <= viewport.width, '页面宽度溢出 ' + overflow)
    if (process.env.QH_RECRUIT_PREVIEW)
      await p.screenshot({ path: process.env.QH_RECRUIT_PREVIEW + '-' + viewport.width + '.png' })
    if (viewport === mobile) {
      await click(p, '筛选')
      await p.getByLabel('阶段筛选').selectOption('录用')
      assert.equal(await p.locator('.rc-column').count(), 1)
      await click(p, '重置')
      await click(p, '收起')
    }
    await click(p, '新增岗位')
    await field('用人部门').selectOption('生产部')
    await field('招聘岗位').fill('物控专员')
    await click(dialog, '生产现场模板')
    await field('评价维度 1').fill('库存准确性')
    await field('招聘人数').fill('2')
    await field('岗位要求').fill('会使用库存台账')
    await save()
    await click(p, '岗位计划')
    const opening = p.locator('.rc-job').filter({ hasText: '物控专员' })
    await expect(opening).toContainText('0 / 2')
    await click(opening, '添加候选人')
    await field('候选人姓名').fill('验收新同事')
    await field('简历来源').fill('校招')
    await save()
    await expect(opening).toContainText('1 名候选人')
    await click(p, '看板')
    const card = p.locator('.rc-card').filter({ hasText: '验收新同事' })
    await click(card, '安排面试')
    await field('面试时间').fill(day(now().slice(0, 10), -1) + 'T13:00')
    await field('面试官').fill('面试官甲')
    await field('面试地点').fill('二楼会议室')
    await save()
    await click(card, '面试反馈')
    await field('办理方式').selectOption('通过')
    for (const dimension of ['库存准确性', '质量追溯', '交接协作']) {
      await field(dimension + '评价').selectOption('符合')
      await field(dimension + '依据').fill('面试证据·' + dimension)
    }
    await field('面试反馈').fill('熟悉库存流程')
    await save()
    await click(card, '确认录用')
    await expect(dialog).toContainText('熟悉库存流程')
    await expect(dialog).toContainText('面试证据·质量追溯')
    await click(dialog, '下一轮面试')
    await expect(field('面试官')).toBeVisible()
    await click(dialog, '取消')
    await card.getByText('验收新同事').click()
    await expect(dialog).toContainText('熟悉库存流程')
    await field('招聘阶段').selectOption('录用')
    await field('预计入职日').fill(now().slice(0, 10))
    await save()
    await click(card, '建档')
    await expect(field('姓名')).toHaveValue('验收新同事')
    await expect(field('岗位')).toHaveValue('物控专员')
    await field('工号').fill('RC-719')
    await save()
    await expect(card).toContainText('RC-719')
    assert.equal(await card.getByRole('button', { name: '建档' }).count(), 0)
    await click(p, '列表')
    await p.getByPlaceholder('搜索当前列表').fill('RC-719')
    await expect(p.locator('.rc-list article')).toHaveCount(1)
    const exportReady = p.waitForEvent('download')
    await click(p, '导出')
    const csv = readFileSync(await (await exportReady).path(), 'utf8')
    assert.ok(csv.includes('验收新同事') && csv.includes('RC-719') && csv.includes('已入职'))
    assert.ok(!csv.includes('面试证据'))
    await click(p, '岗位计划')
    await expect(opening).toContainText('1 / 2')
    await nav(p, '业务应用')
    await p.locator('.tile').filter({ hasText: '入职任务' }).first().click()
    await expect(p.locator('.work')).toContainText('入职材料与合同核对')
    await expect(p.locator('.work')).toContainText('工位、工具与账号交付')
    await expect(p.locator('.work')).toContainText('岗位培训与适应跟进')
    assert.deepEqual(errors, [])
    console.log(title + '招聘验证通过 · 新增岗位 → 面试 → 录用 → 建档 → 列表导出 → 入职清单')
  } catch (error) {
    console.log(
      title,
      errors,
      await dialog.getByRole('alert').allTextContents(),
      (await p.locator('body').innerText()).slice(-800),
    )
    throw error
  } finally {
    await p.close()
    await new Promise((resolve) => server.close(resolve))
    db.close()
  }
}
try {
  for (const viewport of [desktop, mobile]) await run(viewport)
} finally {
  await browser.close()
}
