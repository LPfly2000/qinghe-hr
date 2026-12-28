// Isolated API checks supplementing round5. Historical labels cannot be saved
// through today's stricter editor. P01 seeds old row labels, signs and totals in memory.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from '../tests/fixture.mjs'
import { day } from '../server/db.js'

process.env.QH_STAGE = '1'
async function setup(t) {
  const f = await fixture(t)
  const [a, s] = await Promise.all([f.login(), f.login('staff')]),
    month = f.today.slice(0, 7)
  return {
    ...f,
    a,
    s,
    month,
    prior: day(month + '-01', -1).slice(0, 7),
    next: day(month + '-01', 32).slice(0, 7),
  }
}
const hire = async (f, code = 'P5-CHECK', status = '正式', hireDate = f.prior + '-01') =>
  (
    await f.a.save('employees', {
      name: '专项核对员',
      code,
      department: '生产部',
      position: '操作员',
      status,
      salary: 6500,
      hireDate,
      shiftId: 'day',
    })
  ).id
const employee = async (f, id) => (await f.a('profile?id=' + id)).employee
const payroll = async (f, id, month = f.prior) =>
  (await f.a('state')).payroll.find((x) => x.employeeId === id && x.month === month)
const item = (client, p) => client('payroll/item?id=' + p.id)
const review = (f, id) => f.a('payroll/reference?employeeId=' + id + '&month=' + f.prior)
const verify = (f) => f.a('closing?month=' + f.prior)
const close = (f, p, lock = true, status = 200) =>
  f.a(
    'closing',
    { month: f.prior, token: p.token, lock, acknowledge: true, reason: '逐项核对并核实变动' },
    status,
  )
async function welfare(f, id = 'e12') {
  const { a, prior } = f
  const { id: planId } = await a('benefits/plan', {
    action: 'create',
    name: '专项个人扣项' + (await employee(f, id)).code,
    location: '测试区',
    effective: prior,
    items: [
      { label: '自设社保', kind: '社保', ownRate: '1.5', companyRate: '2.5' },
      { label: '自设公积金', kind: '公积金', ownRate: '1', companyRate: '1' },
    ],
    reason: '模拟已核定的两项金额',
  })
  async function run(action, extra = {}) {
    const body = { action, month: prior, employeeIds: [id], ...extra }
    const p = await a('benefits/preview', body)
    assert.ok(p.token, JSON.stringify(p.rows))
    return a('benefits/commit', {
      ...body,
      token: p.token,
      acknowledge: true,
      confirmRisk: true,
      reason: '核定金额复查',
    })
  }
  await run('增员', { planId, socialBase: '1500', fundBase: '805' })
  await run('登记')
  await run('公开')
  const record = async () => (await a('benefits/board?month=' + prior)).roster.find((x) => x.id === id)
  return { record, run }
}
const posting = (f, body, status) =>
  f.a('payroll/import/commit', { ...body, acknowledge: true, reason: '按原始凭证逐人核对' }, status)
const checkFile = (f, body, status) => f.a('payroll/import/preview', body, status)

test('P01 历史工资单上的近义标签、反向项目与重复扣项，按分检查且查询不改写旧单', async (t) => {
  const f = await setup(t),
    id = await hire(f)
  const { record } = await welfare(f, id)
  const p = await f.a.save('payroll', {
    employeeId: id,
    month: f.prior,
    base: 6500,
    status: '草稿',
    components: [
      { label: '社保个人部分', side: 'minus', amount: 22.5 },
      { label: '个人公积金', side: 'minus', amount: 8.05 },
    ],
  })
  for (const [social, fund, status, deduction] of [
    [[['个人社保', 22.5]], '公积金个人部分', '一致', 2250],
    [[['实扣社保', 22.5]], '实扣公积金', '一致', 2250],
    [[[' 社保 个人扣款 ', 22.5]], '个人公积金', '一致', 2250],
    [[['个人社保', 22.5, 'plus']], '个人公积金', '增减方向异常', -2250],
    [
      [
        ['社保个人部分', 11.25],
        ['个人社保', 11.25],
      ],
      '个人公积金',
      '重复扣项',
      2250,
    ],
    [
      [
        ['社保个人部分', 22.5],
        ['个人社保', 22.5],
      ],
      '个人公积金',
      '重复扣项',
      4500,
    ],
  ]) {
    const components = [
      ...social.map(([label, amount, side = 'minus']) => ({ label, amount, side })),
      { label: fund, amount: 8.05, side: 'minus' },
    ]
    const raw = JSON.stringify(components)
    const plus = status === '增减方向异常' ? 22.5 : 0,
      minus = (805 + Math.max(0, deduction)) / 100
    f.db.run(
      'UPDATE payroll SET bonus=?,deduction=?,total=? WHERE id=?',
      plus,
      minus,
      (650000 + Math.round(100 * plus) - Math.round(100 * minus)) / 100,
      p.id,
    )
    f.db.run('UPDATE pay_meta SET components=? WHERE id=?', raw, p.id)
    const { comparison } = await record()
    assert.equal(comparison.status, status)
    assert.equal(comparison.lines.find((x) => x.kind === '社保').deducted, deduction)
    assert.equal(comparison.lines.find((x) => x.kind === '公积金').deducted, 805)
    assert.equal(f.db.byId('pay_meta', p.id).components, raw)
  }
})

test('P02 导入别名归一、错向与重复列、二人批次失效时不写第一人，重试只建一份', async (t) => {
  const f = await setup(t),
    id = await hire(f, 'P5-UP1'),
    other = await hire(f, 'P5-UP2')
  const { record } = await welfare(f, id)
  const data = {
    month: f.prior,
    sheet: [
      ['工号', '月份', '实扣社保', '公积金个人部分', '个税', '奖金'],
      ['P5-UP1', f.prior, '22.50', '8.05', '0.01', '0.04'],
      ['P5-UP2', f.prior, '0', '0', '0', '0.03'],
    ],
  }
  for (const name of ['增发:个人社保', '扣减:社保个人扣款', '增发:个税']) {
    const bad = structuredClone(data)
    bad.sheet[0][5] = name
    await checkFile(f, bad, 400)
  }
  const { token } = await checkFile(f, data)
  assert.ok(token)
  await f.a.save('employees', { ...(await employee(f, other)), position: '技术员' })
  await posting(f, { ...data, token }, 409)
  assert.equal(await payroll(f, id), undefined)
  assert.equal(await payroll(f, other), undefined)
  const next = await checkFile(f, data)
  assert.equal(next.summary.count, 2)
  assert.equal(next.summary.total, 646948 + 650003)
  const posted = await posting(f, { ...data, token: next.token })
  assert.equal(posted.replayed, false)
  assert.equal((await posting(f, { ...data, token: next.token })).replayed, true)
  const first = await payroll(f, id)
  assert.equal(first.total, 6469.48)
  assert.equal(first.deduction, 30.56)
  assert.equal((await payroll(f, other)).total, 6500.03)
  assert.equal((await record()).comparison.status, '一致')
  assert.equal(f.db.one('SELECT count(*) n FROM payroll WHERE employeeId=? AND month=?', id, f.prior).n, 1)
  const replace = structuredClone(data)
  replace.sheet[0][2] = '个人社保'
  replace.sheet[1][2] = '22.51'
  const delta = await checkFile(f, replace)
  assert.equal(delta.summary.replacements, 1)
  await posting(f, { ...replace, token: delta.token }, 400)
  await posting(f, { ...replace, token: delta.token, replace: true })
  const slip = (await item(f.a, first)).slip
  assert.equal(slip.total, 6469.47)
  assert.equal(slip.components.filter((x) => x.label === '社保个人部分').length, 1)
  assert.equal((await record()).comparison.status, '金额不符')
})

async function hourly(f) {
  const id = await hire(f)
  const date = f.prior + '-15'
  await f.a.save('attendance', { employeeId: id, date, shiftId: 'day', inTime: '09:00', outTime: '18:00' })
  const plan = {
    name: '小时项目',
    reason: '人工核对出勤和计价标准',
    lines: [{ source: 'hours', label: '工时津贴', price: '18.50' }],
  }
  const { id: planId, version } = await f.a('payroll/plans/configure', plan)
  const body = { month: f.prior, employeeIds: [id], planId, version }
  const { token } = await f.a('payroll/plans/preview', body)
  await trial(f, { ...body, token })
  const pay = await payroll(f, id)
  assert.equal(pay.total, 6648)
  return { id, date, pay, plan, body }
}
const trial = (f, body, status) =>
  f.a('payroll/plans/commit', { ...body, acknowledge: true, reason: '核实实际出勤依据及金额' }, status)

test('P03 同一方案改名并新增定额，替换须再次确认，重复提交与重算均不重复入账', async (t) => {
  const f = await setup(t)
  const { id, pay, plan, body } = await hourly(f)
  const updated = await f.a('payroll/plans/configure', {
    ...plan,
    id: body.planId,
    version: body.version,
    lines: [
      { ...plan.lines[0], label: '工时补贴' },
      { source: 'fixed', label: '定额补助', price: '2.50' },
    ],
  })
  const request = { ...body, version: updated.version }
  const preview = await f.a('payroll/plans/preview', request)
  assert.equal(preview.rows[0].replacing, true)
  assert.deepEqual(preview.rows[0].removed, [{ label: '工时津贴', side: 'plus', amount: 14800 }])
  await trial(f, { ...request, token: preview.token }, 400)
  assert.equal((await payroll(f, id)).total, 6648)
  const input = { ...request, token: preview.token, replace: true }
  const receipt = await trial(f, input)
  assert.equal((await trial(f, input)).replayed, true)
  const slip = (await item(f.a, pay)).slip
  assert.equal(slip.total, 6650.5)
  assert.deepEqual(
    slip.components.map((x) => [x.label, x.amount]),
    [
      ['工时补贴', 148],
      ['定额补助', 2.5],
    ],
  )
  const batch = await f.a('payroll/import/batch?id=' + receipt.id)
  const changes = batch.results[0].changes
  assert.deepEqual(
    changes.filter((x) => x.removed),
    [{ label: '工时津贴', side: 'plus', before: 14800, after: 0, removed: true }],
  )
  assert.equal(
    changes.reduce((n, x) => n + x.after - (x.before ?? 0), 0),
    250,
  )
  const trace = await f.a('payroll/plans/run?id=' + receipt.id)
  assert.equal(trace.rows[0].removed[0].amount, 14800)
  assert.equal((await f.a('payroll/plans/preview', request)).token, undefined)
  assert.equal((await review(f, id)).flags.length, 0)
})

test('P04 试算配置拒绝汇总名，8 小时改成 7 小时后旧依据、缺失依据均不能直接单发', async (t) => {
  const f = await setup(t)
  const { id, date, pay, plan, body } = await hourly(f)
  for (const label of ['总计', '合 计', '税前工资']) {
    await f.a(
      'payroll/plans/configure',
      { ...plan, name: '禁止汇总测试', lines: [{ label, source: 'fixed', price: '1.00' }] },
      400,
    )
  }
  const original = (await item(f.a, pay)).slip
  const old = await review(f, id)
  const day = (await f.a('state')).attendance.find((x) => x.employeeId === id && x.date === date)
  await f.a.save('attendance', { ...day, outTime: '17:00' })
  const ref = await review(f, id)
  assert.notEqual(old.sourceToken, ref.sourceToken)
  assert.equal(ref.workedMinutes, 420)
  assert.ok(ref.flags.some((x) => x.includes('129.50')))
  for (const sourceToken of [undefined, old.sourceToken])
    await f.a.save('payroll', { ...original, status: '已发布', sourceToken }, 409)
  assert.equal((await payroll(f, id)).status, '草稿')
  const fresh = await f.a('payroll/plans/preview', body)
  await trial(f, { ...body, replace: true, token: fresh.token })
  const revised = (await item(f.a, pay)).slip
  assert.equal(revised.total, 6629.5)
  const refreshed = await review(f, id)
  assert.equal(refreshed.flags.length, 0)
  await f.a.save('payroll', { ...revised, status: '已发布', sourceToken: refreshed.sourceToken })
  const sent = await payroll(f, id)
  assert.equal(sent.total, 6629.5)
  assert.equal(sent.status, '已发布')
})

test('P05 入职、转正、跨部门调岗、当日离职，各阶段重新试算合法任职月和按月留痕', async (t) => {
  const f = await setup(t)
  const id = await hire(f, 'P5-HIRE', '试用')
  const username = 'p5life',
    password = 'Life-approval-2026!'
  await f.a('account', { username, password, employeeId: id, role: 'staff' })
  const sheet = (month) => ({
    month,
    sheet: [
      ['工号', '月份', '奖金'],
      ['P5-HIRE', month, '0.01'],
    ],
  })
  const before = await checkFile(f, sheet(day(f.prior + '-01', -1).slice(0, 7)))
  assert.equal(before.summary.errors, 1)
  assert.ok(!before.token)
  const change = async (type, extra = {}) => {
    const s = await f.login(username, password)
    const r = await s.submit({ type, employeeId: id, startDate: f.today, reason: '核实人事变动', ...extra })
    await f.a('decide', { id: r.id, approve: true, comment: '已确认当日生效' })
  }
  const current = sheet(f.month)
  const entry = await checkFile(f, current)
  assert.ok(entry.token)
  await change('转正')
  assert.equal((await employee(f, id)).status, '正式')
  await posting(f, { ...current, token: entry.token }, 409)
  const regular = await checkFile(f, current)
  assert.ok(regular.token)
  await change('调岗', { targetDepartment: '研发部', targetPosition: '技术员' })
  const moved = await employee(f, id)
  assert.equal(moved.department, '研发部')
  assert.equal(moved.position, '技术员')
  await posting(f, { ...current, token: regular.token }, 409)
  const historical = (await verify(f)).people.find((x) => x.id === id)
  assert.equal(historical.department, '生产部')
  assert.equal(historical.trial, 1)
  const after = await checkFile(f, sheet(f.next))
  const transfer = await checkFile(f, current)
  assert.ok(after.token && transfer.token)
  await change('离职')
  const exit = await employee(f, id)
  assert.equal(exit.status, '离职')
  assert.equal(exit.exitDate, f.today)
  await posting(f, { ...current, token: transfer.token }, 409)
  await posting(f, { ...sheet(f.next), token: after.token }, 409)
  assert.ok(!(await checkFile(f, sheet(f.next))).token)
  const final = await checkFile(f, current)
  assert.ok(final.token)
  assert.ok(final.results[0].warnings.some((x) => x.includes('离职')))
  await posting(f, { ...current, token: final.token })
  assert.equal((await payroll(f, id, f.month)).total, 6500.01)
  assert.equal(await payroll(f, id, f.next), undefined)
})

test('P06 锁月后询问、答复和签收仅更新回执，不改工资、历史快照或福利对账', async (t) => {
  const f = await setup(t)
  const { record, run } = await welfare(f)
  const pay = await payroll(f, 'e12')
  const original = await item(f.s, pay)
  await run('对账', { outcome: '已核实' })
  const before = (await record()).comparison
  await close(f, await verify(f))
  const locked = await verify(f)
  const snapshot = () => f.a('closing/archive?month=' + f.prior + '&id=' + locked.history[0].archiveId)
  const archive = await snapshot()
  const respond = async (client, action, note) => {
    const { token } = await item(client, pay)
    await client('payroll/respond', { id: pay.id, token, action, note })
    assert.deepEqual((await record()).comparison, before)
    assert.equal((await item(f.s, pay)).slip.total, original.slip.total)
    assert.deepEqual(await snapshot(), archive)
    assert.deepEqual((await verify(f)).people, locked.people)
  }
  await respond(f.s, '有疑问', '请确认扣减依据')
  const current = await item(f.a, pay)
  assert.equal(current.receipt, '有疑问')
  await f.a('payroll/void', { id: pay.id, token: current.token, reason: '锁定期间不应执行' }, 409)
  await respond(f.a, '回复', '已单独核实扣减构成')
  await respond(f.s, '已确认', '')
  assert.equal((await item(f.s, pay)).receipt, '已确认')
  await close(f, locked, false)
  const refreshed = await verify(f)
  assert.deepEqual(refreshed.blockers, [])
  assert.equal(refreshed.people.find((x) => x.id === 'e12').receipt, '已确认')
  assert.deepEqual(await snapshot(), archive)
})

test('P07 三次一分钟按月取整，工资与月结明细按分一致', async (t) => {
  const f = await setup(t)
  const id = await hire(f)
  for (const d of ['10', '11', '12']) {
    await f.a.save('attendance', {
      employeeId: id,
      date: f.prior + '-' + d,
      shiftId: 'day',
      inTime: '09:00',
      outTime: '09:01',
      actualBreakMinutes: 0,
    })
  }

  const ref = await review(f, id)
  assert.equal(ref.workedMinutes, 3)
  const plan = await f.a('payroll/plans/configure', {
    name: '月累计分钟计费',
    reason: '仅测算项目金额取整',
    lines: [
      { label: '执勤费', source: 'hours', price: '10.00' },
      { label: '交通补助', source: 'fixed', price: '0.01' },
    ],
  })
  const body = { month: f.prior, employeeIds: [id], planId: plan.id, version: plan.version }
  const preview = await f.a('payroll/plans/preview', body)
  assert.deepEqual(
    preview.rows[0].outputs.map((x) => x.cents),
    [50, 1],
  )
  assert.equal(preview.summary.total, 650051)
  await trial(f, { ...body, token: preview.token })
  const p = await payroll(f, id)
  assert.equal(p.total, 6500.51)
  const publication = await f.a('payroll/preview', { ids: [p.id] })
  assert.equal(publication.summary.total, 650051)
  await f.a('payroll/publish', { ids: [p.id], token: publication.token, reason: '已核对月累计工时' })
  assert.equal((await verify(f)).people.find((x) => x.id === id).netFen, 650051)
})

test('P08 两人试算中一人缺公积金整批不写，补齐后原始账单更正使整批旧预检失效', async (t) => {
  const f = await setup(t)
  const id = await hire(f, 'P5-FUND1'),
    other = await hire(f, 'P5-FUND2')
  const b = await welfare(f, id)
  const plan = await f.a('payroll/plans/configure', {
    name: '福利按公开额',
    reason: '混合批次复验',
    lines: [
      { source: 'social', label: '社保个人部分' },
      { source: 'fund', label: '个人公积金' },
    ],
  })
  const body = { month: f.prior, employeeIds: [id, other], planId: plan.id, version: plan.version }
  const preview = () => f.a('payroll/plans/preview', body)
  const partial = await preview()
  assert.equal(partial.summary.count, 0)
  assert.equal(partial.summary.errors, 1)
  assert.ok(!partial.token)
  const missing = partial.rows.find((x) => x.id === other)
  assert.ok(missing.errors.some((x) => x.includes('公积金')))
  await welfare(f, other)
  const before = await preview()
  assert.equal(before.summary.total, 1293890)
  await b.run('更正', { inputs: [{ employeeId: id, items: [{ label: '自设社保', own: '22.51' }] }] })
  await trial(f, { ...body, token: before.token }, 409)
  assert.equal(await payroll(f, id), undefined)
  assert.equal(await payroll(f, other), undefined)
  const next = await preview()
  assert.equal(next.summary.total, 1293889)
  const posted = await trial(f, { ...body, token: next.token })
  assert.equal(posted.summary.count, 2)
  assert.equal((await payroll(f, id)).total, 6469.44)
  assert.equal((await payroll(f, other)).total, 6469.45)
  assert.equal((await b.record()).comparison.status, '一致')
})

test('P09 更正入职日期先撤销超期公开账单，保留历史金额，不能借撤销重写工资', async (t) => {
  const f = await setup(t)
  const id = await hire(f, 'P5-TERM')
  const b = await welfare(f, id)
  const old = await employee(f, id)
  const pay = await f.a.save('payroll', {
    employeeId: id,
    month: f.month,
    base: 6500,
    status: '草稿',
    components: [{ label: '个人社保', side: 'minus', amount: 22.5 }],
  })
  const before = await item(f.a, pay)
  const blocked = await f.a.save('employees', { ...old, hireDate: f.today }, null)
  assert.equal(blocked.status, 409)
  assert.match(blocked.value.error, /福利/)
  assert.equal((await employee(f, id)).hireDate, old.hireDate)
  const invoice = f.db.one('SELECT * FROM benefit_bills WHERE employeeId=? AND month=?', id, f.prior)
  assert.equal(invoice.status, '已公开')
  assert.equal(invoice.own, 3055)
  await b.run('撤销公开')
  const cancelled = f.db.byId('benefit_bills', invoice.id)
  assert.equal(cancelled.status, '已取消')
  assert.equal(cancelled.own, invoice.own)
  assert.equal(cancelled.version, invoice.version + 1)
  assert.equal(f.db.byId('extensions', invoice.id), undefined)
  await f.a.save('employees', { ...(await employee(f, id)), hireDate: f.today })
  assert.equal((await employee(f, id)).hireDate, f.today)
  assert.equal((await b.record()).eligible, false)
  const after = await item(f.a, pay)
  assert.deepEqual(before.slip.components, after.slip.components)
  assert.equal(before.slip.total, after.slip.total)
})
