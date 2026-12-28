// Local black-box user journeys. All writes go to isolated, in-memory demo databases.
import { chromium, expect } from '@playwright/test'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { resolve, join } from 'node:path'
import { readFileSync, existsSync } from 'node:fs'
import Papa from 'papaparse'
const target = resolve(process.argv[2] || '.')
if (target === resolve(import.meta.dirname, '..') || !existsSync(join(target, 'dist/index.html')))
  throw Error('请提供临时基线目录或临时构建目录。')
const load = (file) => import(pathToFileURL(join(target, file)).href)
const { createApp } = await load('server/index.js')
const { connect, day } = await load('server/db.js')
const browser = await chromium.launch({ channel: 'chrome', headless: true })
const stats = []
const btn = (root, name) => root.getByRole('button', { name, exact: true }).first()
const click = (root, name) => btn(root, name).click()
const field = (p, name) => p.locator('dialog:visible').getByLabel(name).first()
const dialog = (p) => p.locator('dialog:visible')
async function nav(p, name) {
  // A page reload may resolve before React has mounted the responsive navigation.
  await p.locator('nav').first().waitFor({ state: 'attached' })
  if (await btn(p, '打开导航').isVisible()) await click(p, '打开导航')
  await p.locator('nav').getByText(name, { exact: true }).first().click()
  await expect(p.locator('.work h1')).toHaveText(name, { timeout: 3000 })
}
async function login(p, role) {
  await click(p, role)
  await p.locator('nav').waitFor({ state: 'attached' })
}
async function save(p, name = '保存') {
  await click(dialog(p), name)
  try {
    await dialog(p).waitFor({ state: 'hidden', timeout: 1800 })
  } catch (error) {
    throw Error(name + '后，表单未完成 ' + (await dialog(p).getByRole('alert').allTextContents()).join())
  }
  await p.waitForLoadState('networkidle')
}
async function csv(p, name = '导出') {
  const got = p.waitForEvent('download')
  await click(p, name)
  const raw = readFileSync(await (await got).path(), 'utf8')
  const parsed = Papa.parse(raw, { header: true, skipEmptyLines: true })
  assert.equal(parsed.errors.length, 0)
  return parsed
}
async function state(p) {
  return (await p.request.get(new URL('/api/state', p.url()).href)).json()
}
async function setup(p, path, body) {
  const identity = (await p.request.get(new URL('/api/state', p.url()).href)).headers()['x-qh-context']
  const req = await p.request.post(new URL('/api/' + path, p.url()).href, {
    data: body,
    headers: identity ? { 'X-QH-Context': identity } : {},
  })
  const data = await req.json()
  assert.equal(req.ok(), true, path + ' ' + (data.error || ''))
  return data
}
async function check(id, name, run) {
  if (process.argv[3] && !new RegExp(process.argv[3]).test(id)) return
  const db = connect(':memory:', true),
    server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const root = 'http://127.0.0.1:' + server.address().port
  const contexts = new Set(),
    errors = []
  const user = async (role, share, viewport = { width: 1440, height: 900 }) => {
    const c = share
      ? share.context()
      : await browser.newContext({ viewport, isMobile: viewport.width < 600, hasTouch: viewport.width < 600 })
    contexts.add(c)
    const p = await c.newPage()
    p.setDefaultTimeout(3500)
    p.on('dialog', (dialog) => dialog.accept())
    p.on('pageerror', (e) => errors.push(e.message))
    await p.goto(root)
    if (role) await login(p, role)
    else await p.locator('nav').waitFor({ state: 'attached' })
    return p
  }
  try {
    const extra = await run(user)
    assert.deepEqual(errors, [])
    console.log('PASS', id, name, extra || '')
    stats.push({ id, name, pass: true })
  } catch (e) {
    console.log('FAIL', id, name, e.message.slice(0, 450), errors)
    stats.push({ id, name, pass: false })
  } finally {
    await Promise.all([...contexts].map((c) => c.close()))
    await new Promise((resolve) => server.close(resolve))
    db.close()
  }
}
async function switchAccount(user, p) {
  const other = await user(null, p)
  await click(other, '个人菜单')
  await click(other, '退出登录')
  await login(other, '员工')
  await p.bringToFront()
  await p.waitForTimeout(400)
  return other
}
await runScenarios()
await browser.close()
console.log(stats.filter((x) => x.pass).length + '/' + stats.length + ' 通过')
if (!stats.length || stats.some((x) => !x.pass)) process.exitCode = 1

async function runScenarios() {
  await check('S1', '同浏览器换成普通员工，旧标签页应清除管理员工资弹窗', async (user) => {
    const a = await user('管理员')
    await nav(a, '薪酬管理')
    await a.getByPlaceholder('搜索当前列表').fill('QH0001')
    await a.locator('tbody tr').first().locator('.rowActions button').first().click()
    assert.ok(await field(a, '基本工资').inputValue())
    await switchAccount(user, a)
    assert.equal(await field(a, '基本工资').isVisible(), false, '管理员工资单仍在旧标签页可见')
  })
  await check('S2', '切换账号后旧打卡页不能为新员工误打卡', async (user) => {
    const a = await user('管理员')
    await nav(a, '考勤管理')
    await click(a, '打卡')
    await expect(btn(dialog(a), '上班打卡')).toBeVisible()
    const staff = await switchAccount(user, a)
    const before = await state(staff)
    assert.equal(before.user.employeeId, 'e12')
    const today = (x) => x.attendance.find((r) => r.date === x.today)?.inTime
    if (await btn(dialog(a), '上班打卡').isVisible()) {
      await click(dialog(a), '上班打卡')
      await a.waitForLoadState('networkidle')
    }
    assert.equal(
      today(await state(staff)),
      today(before),
      '标签页显示管理员身份，实际却给普通员工记入上班时间',
    )
  })
  await check('S3', '主管代员工发起加班，不能由同一提交人独自放行', async (user) => {
    const m = await user('部门主管')
    await nav(m, '审批中心')
    await click(m, '发起申请')
    await field(m, '员工').selectOption('e12')
    await field(m, '申请类型').selectOption('加班')
    await field(m, '加班小时').fill('2')
    await field(m, '申请事由').fill('主管代办验收')
    await save(m, '提交申请')
    await m.getByPlaceholder('搜索当前列表').fill('主管代办验收')
    await m.locator('tbody tr').first().getByText('查看').click()
    if (await btn(dialog(m), '通过').isVisible()) {
      await click(dialog(m), '通过')
      await m.waitForLoadState('networkidle')
    }
    const r = (await state(m)).requests.find((x) => x.reason === '主管代办验收')
    assert.ok(r)
    assert.notEqual(r.status, '已通过', '同一主管既代填又放行，无第二人核验')
    const a = await user('管理员')
    await nav(a, '审批中心')
    await a.getByPlaceholder('搜索当前列表').fill('主管代办验收')
    await click(a.locator('tbody tr').filter({ hasText: '主管代办验收' }), '查看')
    await field(a, '审批意见').fill('代办检查通过')
    await save(a, '通过')
    assert.equal((await state(m)).requests.find((x) => x.id === r.id).status, '已通过')
  })
  await check('S4', '导出工资单含工号，可区分同名员工', async (user) => {
    const p = await user('管理员')
    const d = await state(p)
    const fixture = d.employees
      .filter((e) => d.payroll.some((x) => x.employeeId === e.id && x.status === '已发布'))
      .slice(0, 2)
    assert.equal(fixture.length, 2)
    for (const e of fixture) await setup(p, 'save', { key: 'employees', row: { ...e, name: '同名验收' } })
    await p.reload()
    await nav(p, '薪酬管理')
    await p.getByPlaceholder('搜索当前列表').fill('同名验收')
    const out = await csv(p)
    assert.ok(out.data.length >= 2)
    assert.ok(
      fixture.every((e) => out.data.some((r) => Object.values(r).includes(e.code))),
      '导出工资单无法区分同名人员，表头为 ' + out.meta.fields.join(' / '),
    )
  })
  await check('S5', '部门主管查看组织架构时不将其他部门显示为零人', async (user) => {
    const a = await user('管理员'),
      m = await user('部门主管')
    const d = await state(a)
    const n = d.employees.filter((e) => e.department === '财务部' && e.status !== '离职').length
    await nav(m, '组织架构')
    assert.ok(n > 0)
    const ours = d.employees.filter((e) => e.department === '生产部' && e.status !== '离职').length
    await expect(m.locator('tbody tr').filter({ hasText: '生产部' }).locator('td').nth(2)).toHaveText(
      String(ours),
    )
    const row = m.locator('tbody tr').filter({ hasText: '财务部' })
    if (await row.count()) {
      const count = (await row.locator('td').nth(2).innerText()).trim()
      assert.ok(count !== '0', '财务部实际有 ' + n + ' 人，在主管的组织架构里显示 0 人')
    }
  })
  await check('S6', '员工工资草稿发布后本人可见、主管不可查他人薪资', async (user) => {
    const a = await user('管理员'),
      s = await user('员工'),
      m = await user('部门主管')
    const month = (await state(s)).today.slice(0, 7)
    await nav(a, '薪酬管理')
    await a.getByPlaceholder('搜索当前列表').fill('QH0012')
    await a.locator('tr').filter({ hasText: '草稿' }).getByText('编辑').first().click()
    await field(a, '增发').fill('123.45')
    await field(a, '状态').selectOption('已发布')
    const base = Number(await field(a, '基本工资').inputValue())
    await save(a)
    assert.ok(!(await state(m)).payroll.some((r) => r.employeeId === 'e12'))
    await s.reload()
    await nav(s, '薪酬管理')
    const out = await csv(s)
    const row = out.data.find((r) => r['工资月份'] === month)
    assert.equal(Number(row?.['合计']), base + 123.45)
  })
  await extended()
}
async function extended() {
  const mobile = { width: 360, height: 740 }
  await check('M1', '手机端员工提交跨月请假，主管审批后员工可查首尾日', async (user) => {
    const s = await user('员工', null, mobile),
      m = await user('部门主管', null, mobile)
    const today = (await state(s)).today
    const endDate = day(today, 62).slice(0, 7) + '-01',
      startDate = day(endDate, -1)
    await nav(s, '审批中心')
    await click(s, '发起申请')
    await field(s, '开始日期').fill(startDate)
    await field(s, '结束日期').fill(endDate)
    await field(s, '申请事由').fill('跨月请假手机验收')
    await save(s, '提交申请')
    await m.reload()
    await nav(m, '审批中心')
    await m.getByPlaceholder('搜索当前列表').fill('跨月请假手机验收')
    await m.locator('tbody tr').first().getByText('查看').click()
    await field(m, '审批意见').fill('审批手机验收')
    await save(m, '通过')
    await s.reload()
    await nav(s, '考勤管理')
    for (const date of [startDate, endDate]) {
      await s.locator('.datepick input').fill(date)
      await expect(s.locator('tbody')).toContainText(date)
      await expect(s.locator('tbody tr').filter({ hasText: date }).first()).toContainText('请假')
    }
  })
  await check('M2', '手机端自评、主管评分、申请复核、改分、重新确认', async (user) => {
    const s = await user('员工', null, mobile),
      m = await user('部门主管', null, mobile)
    const { reviews } = await state(s)
    const target = reviews.find((x) => x.score == null)
    assert.ok(target)
    const reviewRow = async (p) => {
      await p.reload()
      await nav(p, '绩效考核')
      await p.getByPlaceholder('搜索当前列表').fill('QH0012')
      return p.locator('tbody tr').filter({ hasText: target.goal }).first()
    }
    await click(await reviewRow(s), '自评')
    await field(s, '自评分').fill('89')
    await field(s, '完成情况与依据').fill('实操验收已完成')
    await save(s)
    await click(await reviewRow(m), '编辑')
    await expect(dialog(m)).toContainText('实操验收已完成')
    await field(m, '得分').fill('81')
    await field(m, '评价与改进建议').fill('以月末记录为准')
    await save(m)
    await click(await reviewRow(s), '回应')
    await field(s, '我的回应').selectOption('申请复核')
    await field(s, '回应说明').fill('复核验收')
    await save(s)
    await click(await reviewRow(m), '编辑')
    await expect(dialog(m)).toContainText('复核验收')
    await field(m, '得分').fill('92')
    await save(m)
    const row = await reviewRow(s)
    await expect(row).toContainText('待重新确认')
    await click(row, '回应')
    await field(s, '我的回应').selectOption('已确认')
    await field(s, '回应说明').fill('已收到')
    await save(s)
    assert.equal((await state(s)).reviews.find((r) => r.id === target.id).response, '已确认')
  })
  await check('M3', '360 像素屏幕无需横向拖动即可发现关键操作', async (user) => {
    const s = await user('员工', null, mobile)
    const measurements = []
    for (const name of ['绩效考核', '审批中心', '考勤管理', '薪酬管理']) {
      await nav(s, name)
      const trigger = s.locator('tbody .rowActions button:visible').first()
      await expect(trigger).toBeVisible({ timeout: 3000 })
      const rect = await trigger.boundingBox()
      if (rect.x < 0 || rect.x + rect.width > mobile.width)
        measurements.push(name + ' x=' + Math.round(rect.x))
    }
    assert.deepEqual(measurements, [], '动作入口位于屏幕右侧不可见区域 ' + measurements.join('，'))
  })
  await check('M4', '手机端管理员新增员工并以工号查询、给新员工开户', async (user) => {
    const a = await user('管理员', null, mobile)
    await nav(a, '员工档案')
    await click(a, '新增员工')
    await field(a, '姓名').fill('清单验收')
    await field(a, '工号').fill('00087')
    await field(a, '岗位').fill('电工')
    await field(a, '基本工资').fill('7520.50')
    await save(a)
    await a.getByPlaceholder('搜索当前列表').fill('00087')
    await expect(a.locator('tbody')).toContainText('清单验收')
    await nav(a, '账号管理')
    await click(a, '新增账号')
    await a.getByPlaceholder('按姓名、工号或部门缩小下方选项').fill('00087')
    const select = field(a, '员工')
    const id = await select.locator('option').filter({ hasText: '00087' }).getAttribute('value')
    await select.selectOption(id)
    await field(a, '登录账号').fill('qa-mobile')
    await field(a, '初始密码').fill('DemoHR2026!')
    await save(a)
    await expect(a.locator('tbody')).toContainText('qa-mobile')
  })
  await check('H1', '离职后仍可补建离职月份最后一张工资单', async (user) => {
    const a = await user('管理员')
    const d = await state(a)
    const e = d.employees.find(
      (x) =>
        x.status !== '离职' &&
        !d.payroll.find((r) => r.employeeId === x.id && r.month === d.today.slice(0, 7)),
    )
    await nav(a, '员工档案')
    await a.getByPlaceholder('搜索当前列表').fill(e.code)
    await click(a.locator('tbody'), '编辑')
    await field(a, '员工状态').selectOption('离职')
    await save(a)
    await nav(a, '薪酬管理')
    await click(a, '新增工资单')
    await field(a, '员工').waitFor()
    assert.ok(
      await field(a, '员工').locator('option').filter({ hasText: e.code }).count(),
      '离职人员从新增工资单的员工名单中消失',
    )
    await field(a, '员工').selectOption(e.id)
    await field(a, '基本工资').fill('1123.45')
    await field(a, '状态').selectOption('草稿')
    await save(a)
    const payroll = (await state(a)).payroll.find(
      (r) => r.employeeId === e.id && r.month === d.today.slice(0, 7),
    )
    assert.equal(payroll?.base, 1123.45)
    assert.equal(payroll.status, '草稿')
  })
  await check('H2', '新员工入职前月份不能误发整月工资', async (user) => {
    const a = await user('管理员')
    const { today } = await state(a)
    const row = {
      name: '测试新人',
      position: '装配员',
      code: 'QA2026',
      department: '生产部',
      salary: 8000,
      hireDate: today,
    }
    await setup(a, 'save', { key: 'employees', row })
    const id = (await state(a)).employees.find((x) => x.code === row.code).id
    await a.reload()
    await nav(a, '薪酬管理')
    await click(a, '新增工资单')
    await field(a, '员工').selectOption(id)
    const month = day(today.slice(0, 7) + '-01', -1).slice(0, 7)
    await field(a, '工资月份').fill(month)
    await field(a, '状态').selectOption('已发布')
    await click(dialog(a), '保存')
    await a.waitForLoadState('networkidle')
    assert.equal(
      (await state(a)).payroll.some((x) => x.employeeId === id && x.month === month && x.status === '已发布'),
      false,
      '上月未入职的员工收到已发布的整月工资单',
    )
  })
  await check('H3', '录用候选人成功入职一次后不能重复建档', async (user) => {
    const a = await user('管理员')
    const candidate = (await state(a)).candidates.find((x) => x.stage === '录用')
    await nav(a, '招聘管理')
    await a.getByPlaceholder('搜索当前列表').fill(candidate.name)
    const create = btn(
      a.locator('tbody tr, .rc-card, .rc-list article').filter({ hasText: candidate.name }),
      '建档',
    )
    await create.click()
    await field(a, '工号').fill('QA023')
    await field(a, '入职日期').fill((await state(a)).today)
    await save(a)
    if ((await create.isVisible()) && (await create.isEnabled())) {
      await create.click()
      await field(a, '工号').fill('QA024')
      await click(dialog(a), '保存')
      await a.waitForLoadState('networkidle')
    }
    const created = (await state(a)).employees.filter((x) => ['QA023', 'QA024'].includes(x.code))
    assert.equal(created.length, 1, '录用候选人两次建档后有两份在职档案')
  })
  await check('H4', '员工自助不应提交早于入职日的整日假', async (user) => {
    const s = await user('员工')
    const hireDate = (await state(s)).employees[0].hireDate
    const start = day(hireDate, -1)
    await nav(s, '审批中心')
    await click(s, '发起申请')
    await field(s, '开始日期').fill(start)
    await field(s, '结束日期').fill(start)
    await field(s, '申请事由').fill('入职边界验收')
    await click(dialog(s), '提交申请')
    await s.waitForLoadState('networkidle')
    assert.ok(
      !(await state(s)).requests.find((x) => x.reason === '入职边界验收'),
      '早于入职日的请假仍进入待审批',
    )
  })
  await check('H5', '工资误发前可在保存时发现无效基本工资', async (user) => {
    const a = await user('管理员')
    await nav(a, '薪酬管理')
    await a.getByPlaceholder('搜索当前列表').fill('QH0012')
    await click(a.locator('tr').filter({ hasText: '草稿' }), '编辑')
    await field(a, '扣减').fill('9000000')
    await field(a, '状态').selectOption('已发布')
    await click(dialog(a), '保存')
    await expect(dialog(a).getByRole('alert')).toContainText('负')
  })
  await check('H6', '申请被驳回后员工可以看到事由与审批人', async (user) => {
    const s = await user('员工'),
      m = await user('部门主管')
    await nav(s, '审批中心')
    await click(s, '发起申请')
    await field(s, '申请类型').selectOption('加班')
    await field(s, '加班小时').fill('2.5')
    await field(s, '申请事由').fill('加班驳回验收')
    await save(s, '提交申请')
    await m.reload()
    await nav(m, '审批中心')
    await m.getByPlaceholder('搜索当前列表').fill('加班驳回验收')
    await click(m.locator('tbody'), '查看')
    await field(m, '审批意见').fill('排班已调整，请按原工时下班')
    await save(m, '驳回')
    await s.reload()
    await nav(s, '审批中心')
    await s.getByPlaceholder('搜索当前列表').fill('加班驳回验收')
    await click(s.locator('tbody'), '查看')
    await expect(dialog(s)).toContainText('已驳回')
    await expect(dialog(s)).toContainText('陈远')
    await expect(dialog(s)).toContainText('排班已调整')
  })
}
