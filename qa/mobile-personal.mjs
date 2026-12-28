// Use an isolated stage build. Only in-memory SQLite and synthetic demo records are used.
import assert from 'node:assert/strict'
import { chromium, expect } from '@playwright/test'
import { fixture } from '../tests/fixture.mjs'
import { day } from '../server/db.js'
process.env.QH_STAGE = '1'
const f = await fixture()
let browser, p
try {
  const { a, m, s } = await f.roles()
  const employeeId = 'e12'
  const month = day(f.today, 63).slice(0, 7)
  const unpublished = day(f.today, 125).slice(0, 7)
  const { id: sid } = await a.save('payroll', {
    employeeId,
    month,
    base: 8123.45,
    bonus: 42.5,
    deduction: 10,
    status: '已发布',
    components: [
      { side: 'plus', label: '补贴', amount: 88.88 },
      { side: 'minus', label: '个人所得税', amount: 39.99 },
    ],
  })
  await a.save('payroll', { employeeId, month: unpublished, status: '草稿', base: 9123.45 })
  const period = '现场复评 · QA',
    goal = '首件检验完成率和质量反馈'
  const { version } = f.db.byId('employees', employeeId)
  await m('performance/launch', {
    period,
    employees: [{ id: employeeId, version }],
    strict: true,
    goals: [
      { goal, weight: 60 },
      { goal: '按时交接', weight: 40 },
    ],
  })
  const review = async () => (await s('mobile/performance?period=' + encodeURIComponent(period))).items[0]
  const { id: rid } = await review()
  const peer = async () => (await s('mobile/performance?period=' + encodeURIComponent(period))).items[1]
  const second = await peer()
  await s('self', { id: second.id, version: second.version, selfScore: 83, selfNote: '交接已记录' })
  await m.save('reviews', { ...(await peer()), score: 83, feedback: '交接通过' })
  await s('self', { id: second.id, version: (await peer()).version, response: '已确认' })
  const detail = () => s('performance/detail?id=' + rid)
  const payDetail = () => a('payroll/item?id=' + sid)
  const errors = []
  browser = await chromium.launch({ channel: 'chrome' })
  p = await browser.newPage({
    isMobile: true,
    viewport: { width: 320, height: 760 },
    hasTouch: true,
    serviceWorkers: 'block',
  })
  p.setDefaultTimeout(5500)
  p.on('pageerror', (err) => errors.push(err.message))
  p.on('response', (res) => {
    if (res.status() >= 500) errors.push(res.url())
  })
  p.on('dialog', (dialog) => dialog.accept())
  const login = async (username) => {
    const auth = await p.request.post(f.root + '/api/login', {
      headers: { origin: f.root },
      data: { username, password: 'Qinghe2026!' },
    })
    assert.equal(auth.status(), 200)
  }
  const root = p.locator('.mp')
  const btn = (name) => root.getByRole('button', { name, exact: true })
  const click = (name) => btn(name).click()
  const field = (name) => root.getByLabel(name, { exact: true })
  const record = (text) => root.locator('.mp-row').filter({ hasText: text })
  const goto = async (key) => {
    await p.goto(f.root + '/mobile/#' + key)
    await expect(root).toBeVisible()
  }
  const check = async (name) => {
    assert.ok(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
      ),
      name + ' 横向溢出',
    )
    if (process.env.QH_SHOTS) {
      await p.evaluate(() => window.scrollTo(0, 0))
      await p.screenshot({ path: '.sandbox/' + name + '.png', fullPage: true })
    }
  }
  await login('staff')
  await goto('pay')
  await expect(record(month)).toContainText('待确认')
  await expect(root).not.toContainText('8,123.45')
  await expect(root).not.toContainText(unpublished)
  await field('工资月份').selectOption(month)
  await expect(root.locator('.mp-row')).toHaveCount(1)
  await check('pay-list')
  await record(month).click()
  await expect(root).toContainText('8,204.84')
  await expect(root).toContainText('88.88')
  await expect(root).toContainText('39.99')
  await check('pay-visible')
  await p.evaluate(() => window.dispatchEvent(new Event('blur')))
  await expect(root).not.toContainText('8,204.84')
  await expect(root).not.toContainText('个人所得税')
  await check('pay-locked')
  await click('查看工资详情')
  await click('反馈疑问')
  await expect(btn('反馈疑问')).toBeDisabled()
  await field('疑问说明').fill('请核对补贴清单')
  await p.evaluate(() => window.dispatchEvent(new Event('pagehide')))
  await expect(root).not.toContainText('请核对补贴清单')
  await expect(field('疑问说明')).toHaveCount(0)
  await click('查看工资详情')
  await expect(field('疑问说明')).toHaveValue('请核对补贴清单')
  await click('反馈疑问')
  await expect(root).toContainText('等待人事回复')
  assert.equal((await payDetail()).receipt, '有疑问')
  await a('payroll/respond', {
    id: sid,
    token: (await payDetail()).token,
    action: '回复',
    note: '按出勤天数已复核',
  })
  await click('返回列表')
  await expect(record(month)).toContainText('待重新确认')
  await record(month).click()
  await expect(root).toContainText('按出勤天数已复核')
  await click('确认收悉')
  await click('确认收悉')
  await expect(root.locator('.mc-tag')).toHaveText('已确认')
  await click('反馈疑问')
  await field('疑问说明').fill('补充反馈')
  await click('反馈疑问')
  await click('撤回疑问并确认')
  await expect(root).toContainText('提交后将撤回当前疑问')
  await click('撤回疑问并确认')
  await expect(root.locator('.mc-tag')).toHaveText('已确认')
  assert.equal((await payDetail()).question, '')
  await click('返回列表')
  await a('payroll/void', { id: sid, token: (await payDetail()).token, reason: '撤销样例工资单' })
  await click('刷新列表')
  await expect(record(month)).toHaveCount(0)
  await p.setViewportSize({ width: 390, height: 780 })
  await goto('performance')
  await field('考核周期').selectOption(period)
  await expect(record(goal)).toContainText('待自评')
  await check('performance-list')
  await record(goal).click()
  await click('填写自评')
  await field('自评分（0–100）').fill('100.1')
  await field('完成情况与依据').fill('已完成 32 件首检，请核对质检记录')
  await expect(btn('提交自评')).toBeDisabled()
  await field('自评分（0–100）').fill('91.50')
  await check('performance-form')
  await p.context().setOffline(true)
  await expect(btn('提交自评')).toBeDisabled()
  await p.context().setOffline(false)
  await click('提交自评')
  await expect(root).toContainText('自评已提交')
  assert.equal((await review()).selfScore, 91.5)
  await click('修改自评')
  await field('完成情况与依据').fill('已完成 32 件首检，其中 1 件复检')
  await m.save('reviews', { ...(await review()), score: 80, feedback: '已复核质检记录' })
  await click('提交自评')
  await expect(root).toContainText('原记录已更新')
  await expect(field('完成情况与依据')).toHaveValue('已完成 32 件首检，其中 1 件复检')
  await click('返回详情核对')
  await expect(root).toContainText('已复核质检记录')
  await click('申请复核')
  await expect(btn('申请复核')).toBeDisabled()
  await field('复核理由').fill('样品已复检合格')
  await click('申请复核')
  await expect(root).toContainText('已提交复核')
  await m.save('reviews', { ...(await review()), score: 89, resolution: '核对复检单，加回分数' })
  await click('返回列表')
  await expect(record(goal)).toContainText('待重新确认')
  await record(goal).click()
  await expect(root).toContainText('核对复检单，加回分数')
  await check('performance-score')
  await click('确认评分')
  await click('确认评分')
  await expect(root.locator('.mc-tag').first()).toHaveText('已确认')
  const latest = await detail()
  await a('performance/freeze', { id: rid, token: latest.cycle.token, locked: true, reason: '本期考核结束' })
  await m('performance/task', {
    id: rid,
    version: (await review()).version,
    action: '安排跟进',
    due: f.today,
    plan: '整理改进清单',
  })
  await click('返回列表')
  await expect(record(goal)).toContainText('已冻结')
  await record(goal).click()
  await expect(btn('申请复核')).toHaveCount(0)
  await click('填写完成情况')
  await field('完成情况').fill('清单已核对')
  await click('提交反馈')
  await expect(root).toContainText('待验收')
  const task = (await detail()).tasks[0]
  assert.equal(task.evidence, '清单已核对')
  await m('performance/task', {
    id: rid,
    taskId: task.id,
    version: task.version,
    action: '验收通过',
    comment: '检查通过',
  })
  await click('返回列表')
  await record(goal).click()
  await expect(root).toContainText('检查通过')
  await check('performance-done')
  await login('admin')
  await p.reload()
  await expect(root.locator('.mc-filter')).toContainText(/共 [0-9]+ 项/)
  await expect(root).not.toContainText(goal)
  assert.deepEqual(errors, [])
  console.log(
    'PASS 手机工资隐私、分项、疑问处理、回执、作废隐藏，绩效自评、版本冲突、复核改分、确认、冻结和成长反馈',
  )
} catch (e) {
  if (p && !p.isClosed()) console.error((await p.locator('body').innerText()).slice(0, 900))
  throw e
} finally {
  await browser?.close()
  await f.close()
}
