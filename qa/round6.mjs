// New company for each case. Public business routes only, including all setup.
// fixture owns the in-memory database and ephemeral loopback listener.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from '../tests/fixture.mjs'
import { day } from '../server/db.js'

const dept = '交付六组'
async function company(t) {
  const f = await fixture(t, { demo: false, password: randomUUID() })
  const a = await f.login()
  await a.save('departments', { name: dept, head: '交付组长' })
  const staff = async (code, role = 'staff', department = dept, position = '终检员') => {
    const pw = randomUUID()
    const { id } = await a.save('employees', {
      name: '六组' + code,
      code,
      department,
      position,
      hireDate: day(f.today, -120),
      salary: 4100,
      shiftId: 'day',
    })
    await a('account', { employeeId: id, role, username: code, password: pw })
    const login = () => f.login(code, pw)
    return { id, code, login, user: await login() }
  }
  const prev = day(f.today.slice(0, 7) + '-01', -1).slice(0, 7)
  const month = day(f.today, 75).slice(0, 7)
  return { a, staff, prev, month, today: f.today, login: f.login }
}
const approval = (u, r, status) => u('approval/batch-preview', { items: r }, status)
const confirm = (u, items, p, status) =>
  u(
    'approval/batch',
    { items, token: p.token, issuedAt: p.issuedAt, comment: '按现有材料已逐笔核对', confirmed: true },
    status,
  )
const record = async (u, x) => (await u.details(x.id)).request
const submit = async (p, type, startDate, extra = {}) =>
  record(p.user, await p.user.submit({ type, startDate, employeeId: p.id, reason: '六组业务交接', ...extra }))
const readPay = (u, id, status) => u('payroll/item?id=' + id, undefined, status)
const setting = async (a, patch) => a('settings', { ...(await a.page('企业设置')).settings, ...patch })
const closeMonth = (a, month) => a('closing?month=' + month)
const previewPlan = (a, plan, status) => a('payroll/plans/preview', plan, status)
const grantPolicy = async (u, idleMinutes, maxDevices) => {
  const { version } = await u('session-policy')
  const input = { idleMinutes, maxDevices, version }
  const { issuedAt, proof } = await u('session-policy/preview', input)
  return u('session-policy', { ...input, issuedAt, proof, confirmed: true })
}

test('R6-01 限制设备数后主管旧会话失效，旧预检不能流转；审批分支变更仅影响新增申请', async (t) => {
  const { a, staff, prev } = await company(t)
  const lead = await staff('super', 'manager'),
    worker = await staff('line01')
  await setting(a, { rules: [{ type: '加班', minimum: 2, departmentId: '', route: 'double' }] })
  const date = prev + '-10'
  const slips = [
    await submit(worker, '加班', date, { hours: 2 }),
    await submit(worker, '加班', prev + '-11', { hours: 2.5 }),
  ]
  const old = await approval(lead.user, slips)
  const second = await lead.login()
  await grantPolicy(a, 15, 1)
  await confirm(lead.user, slips, old, 401)
  await confirm(second, slips, old, 409)
  for (const r of slips) assert.equal((await record(worker.user, r)).stage, 'manager')
  await setting(a, { rules: [] })
  const later = await submit(worker, '加班', date, { hours: 1.25, reason: '另一时段的交接' })
  assert.equal(later.stage, 'either')
  const fresh = await approval(second, slips)
  assert.equal(fresh.rows.find((x) => x.id === slips[0].id).otherHours, 1.25)
  await worker.user('withdraw', { id: later.id, version: later.version, reason: '同事已接班' })
  await confirm(second, slips, fresh, 409)
  await confirm(second, slips, await approval(second, slips))
  const pending = await Promise.all(slips.map((r) => record(a, r)))
  assert.ok(pending.every((r) => r.stage === 'hr'))
  const final = await approval(a, pending)
  assert.equal(final.rows.find((x) => x.id === slips[0].id).otherHours, 0)
  await confirm(a, pending, final)
  const plan = await a('payroll/plans/configure', {
    name: '交班时数核对',
    reason: '实批小时',
    lines: [{ label: '加班费', source: 'overtime', price: '11.40' }],
  })
  const payroll = await previewPlan(a, {
    planId: plan.id,
    version: plan.version,
    month: prev,
    employeeIds: [worker.id],
  })
  assert.equal(payroll.rows[0].outputs[0].cents, 5130)
})

async function swapSetup(t) {
  const base = await company(t)
  const { a, staff, month } = base
  const foreman = await staff('foreman', 'manager')
  const lee = await staff('turn001')
  const han = await staff('turn002', 'staff', dept, '配料员')
  const date = day(month + '-01', -1)
  const { id: night } = await a.save('shifts', {
    name: '质检夜班',
    start: '20:00',
    end: '05:00',
    breakMinutes: 60,
  })
  const { id: attendanceId } = await a.save('attendance', { employeeId: lee.id, date, shiftId: 'day' })
  const { id: peerAttendanceId } = await a.save('attendance', { employeeId: han.id, date, shiftId: night })
  const offer = { attendanceId, version: 1, peerId: han.id, date, reason: '配合同事调班', rightShift: night }
  const swap = () => lee.user('rotation/swap', offer)
  const accept = (id) => han.user('rotation/respond', { id, version: 1, action: '同意' })
  const approve = (id, warningKey, status) =>
    foreman.user('rotation/respond', { id, version: 2, action: '批准', warningKey }, status)
  const board = () => foreman.user('schedule/qualification?start=' + date + '&end=' + date)
  const status = async (id, u = lee.user) =>
    (await u('rotation?month=' + date.slice(0, 7))).swaps.find((x) => x.id === id)
  return {
    ...base,
    foreman,
    lee,
    han,
    date,
    night,
    swap,
    accept,
    approve,
    board,
    status,
    offer,
    peerAttendanceId,
  }
}

test('R6-02 月末换夜班才暴露资格缺口，换班审批中新增岗位要求须重新核实', async (t) => {
  const { a, lee, han, date, swap, accept, approve, board, status } = await swapSetup(t)
  const rule = (title) => a('talent/requirement', { kind: '证照', position: '终检员', title })
  const certify = (title, due) =>
    a('record', {
      app: 'license',
      title,
      employeeId: lee.id,
      status: '有效',
      due,
      detail: '私人证照编号留在人事端',
    })
  const title = '质检上岗复审'
  await rule(title)
  await certify(title, date)
  assert.equal((await board()).affected, 0)
  const { id } = await swap()
  await accept(id)
  const first = await approve(id)
  assert.ok(
    first.warningKey && first.alerts.some((x) => x.employeeId === lee.id && x.message.includes(title)),
  )
  assert.doesNotMatch(JSON.stringify(first), /私人证照编号/)
  const extra = '补充设备上机复审'
  await rule(extra)
  const next = await approve(id, first.warningKey)
  assert.equal(next.ok, false)
  assert.notEqual(first.warningKey, next.warningKey)
  assert.ok(next.alerts.some((x) => x.message.includes(extra)))
  assert.equal((await status(id, han.user)).status, '待主管审批')
  await certify(extra, day(date, 5))
  const third = await approve(id, next.warningKey)
  assert.ok(!third.ok && third.warningKey && !third.alerts.some((x) => x.message.includes(extra)))
  assert.equal((await board()).affected, 0)
  const fresh = await approve(id, third.warningKey)
  assert.equal(fresh.ok, true)
  const actual = await board()
  assert.equal(actual.affected, 1)
  assert.deepEqual(
    actual.items.map((x) => [x.employeeId, x.title]),
    [[lee.id, title]],
  )
  assert.equal((await status(id)).status, '已调班')
})

const tasks = (u, filter, criteria = {}) => u('lifecycle?' + new URLSearchParams({ filter, ...criteria }))
const task = (u, id, status) => u('lifecycle/item?id=' + id, undefined, status)
const taskAct = (u, item, action, extra = {}, status) =>
  u(
    'lifecycle/act',
    { id: item.id, version: item.version, action, note: '六组资产与收据复核', ...extra },
    status,
  )

async function departure(a, worker, startDate) {
  const req = await submit(worker, '离职', startDate, { reason: '内部人事原因勿向同事披露' })
  await a('decide', { id: req.id, version: req.version, approve: true })
  return record(a, req)
}
async function additionalOffer(context, date) {
  const { a, lee, han, night } = context
  const { id: attendanceId } = await a.save('attendance', { employeeId: lee.id, date, shiftId: 'day' })
  await a.save('attendance', { employeeId: han.id, date, shiftId: night })
  return { attendanceId, version: 1, peerId: han.id, date, reason: '倒班协作', rightShift: night }
}
test('R6-03 两级离职终审释放两个进行中调班，旧确认不能换班，撤销离职后同事可重办', async (t) => {
  const context = await swapSetup(t)
  const { a, lee, han, date, swap, accept, approve, status, foreman } = context
  const { routes } = (await a.page('企业设置')).settings
  await setting(a, { routes: { ...routes, 离职: 'double' } })
  const exitDate = day(date, -5)
  const second = await additionalOffer(context, day(date, 4))
  const { id: firstId } = await swap()
  await accept(firstId)
  const { id: secondId } = await lee.user('rotation/swap', second)
  await a('talent/requirement', { kind: '证照', position: '终检员', title: '终检资格' })
  const warning = await approve(firstId)
  assert.ok(warning.warningKey)
  const r = await submit(lee, '离职', exitDate, { reason: '仅供人事核查' })
  await foreman.user('decide', { id: r.id, version: r.version, approve: true })
  assert.equal((await status(firstId)).status, '待主管审批')
  assert.equal((await status(secondId)).status, '待同事确认')
  const pending = await record(a, r)
  await a('decide', { id: r.id, version: pending.version, approve: true })
  for (const id of [firstId, secondId]) {
    const visible = await status(id, han.user)
    assert.equal(visible.status, '已失效')
    assert.deepEqual(visible.actions, [])
    const alerts = (await han.user('notices')).items.filter(
      (x) => x.target === id && x.title.includes('失效'),
    )
    assert.equal(alerts.length, 1)
    assert.doesNotMatch(JSON.stringify([alerts, visible]), new RegExp('仅供人事核查|离职|' + exitDate))
  }
  const blocked = await approve(firstId, warning.warningKey, 409)
  const rejected = await han.user('rotation/respond', { id: secondId, version: 1, action: '同意' }, 409)
  assert.doesNotMatch(JSON.stringify([blocked, rejected]), new RegExp('离职|' + exitDate))
  const leave = await submit(han, '请假', date, { endDate: date, leaveKind: '事假' })
  assert.equal(leave.status, '待审批')
  const planned = await record(a, r)
  await a('cancel', { id: r.id, version: planned.version, reason: '暂缓交接' })
  for (const id of [firstId, secondId]) assert.equal((await status(id)).status, '已失效')
  const fresh = await lee.user('rotation/swap', second)
  assert.notEqual(fresh.id, secondId)
  assert.equal((await status(fresh.id)).status, '待同事确认')
})
test('R6-04 先批准离职后请求互换，发起人或接班人任职期外均不能邀请，离职当日按开班日核对', async (t) => {
  const context = await swapSetup(t)
  const { a, lee, han, date, offer, accept, approve, status } = context
  const end = day(date, -3)
  const finalDay = await additionalOffer(context, end)
  await departure(a, han, end)
  const peer = await lee.user('rotation/swap', offer, 409)
  const self = await han.user(
    'rotation/swap',
    { ...offer, peerId: lee.id, attendanceId: context.peerAttendanceId, version: 1, rightShift: 'day' },
    409,
  )
  assert.equal(peer.error, self.error)
  assert.doesNotMatch(peer.error, new RegExp('内部人事|离职|' + end))
  const sameDate = await lee.user('rotation/swap', finalDay)
  await accept(sameDate.id)
  assert.ok((await approve(sameDate.id)).ok)
  assert.equal((await status(sameDate.id)).status, '已调班')
})

test('R6-05 唯一管理员本人没有人事接手人，待分派可由部门主管转交并独立验收', async (t) => {
  const { a, staff, today } = await company(t)
  const { user: m } = await staff('officelead', 'manager', '管理部')
  const { user: other } = await staff('otherlead', 'manager')
  const receiver = await staff('officepeer', 'staff', '管理部')
  const subject = (await a('state')).user.employeeId
  const e = (await m('profile?id=' + subject)).employee
  const {
    ids: [id],
  } = await m('lifecycle/launch', {
    app: 'onboard',
    employeeId: subject,
    employeeVersion: e.version,
    anchor: today,
    version: 0,
    tasks: [['回收临时工位', '收齐单据，不登个人档案', 1, '人事']],
  })
  const pool = await tasks(m, '待分派')
  assert.deepEqual([pool.total, pool.summary.unassigned, pool.items[0].id], [1, 1, id])
  assert.equal((await tasks(other, '待分派')).summary.unassigned, 0)
  assert.equal((await tasks(receiver.user, '待分派')).total, 0)
  const before = await task(m, id)
  assert.ok(!(await task(a, id)).actions.includes('转派'))
  await taskAct(m, before, '转派', { ownerId: receiver.id })
  const assigned = await task(receiver.user, id)
  assert.equal((await tasks(m, '待分派')).summary.unassigned, 0)
  assert.equal((await tasks(receiver.user, '我负责')).items[0].id, id)
  await taskAct(receiver.user, assigned, '提交交接')
  await a('disable', { username: receiver.code, disabled: true })
  assert.equal((await tasks(m, '待验收')).total, 1)
  const current = await task(m, id)
  assert.equal(current.ownerId, (await m('state')).user.employeeId)
  assert.equal(current.submittedBy, receiver.id)
  await taskAct(m, current, '验收通过')
  const result = await task(a, id)
  assert.equal(result.status, '已完成')
  assert.deepEqual(result.events.map((r) => r.action).slice(0, 4), ['验收通过', '转派', '提交交接', '转派'])
  assert.equal((await tasks(m, '待分派')).total, 0)
  assert.equal((await tasks(m, '待验收')).total, 0)
})

test('R6-06 双人核薪的已发工资作废后，旧导入、试算、员工回执和月结预检不会落到手工新单', async (t) => {
  const { a, staff, prev: month } = await company(t)
  const { user: b } = await staff('finance', 'admin', '管理部')
  const employee = await staff('op005')
  await setting(a, { dualPay: true })
  const payload = {
    month,
    sheet: [
      ['工号', '工资月份', '奖金'],
      [employee.code, month, '68.19'],
    ],
  }
  const pre = await a('payroll/import/preview', payload)
  const submission = { ...payload, token: pre.token, acknowledge: true, reason: '已核对交付激励' }
  const { id: importId } = await a('payroll/import/commit', submission)
  const batch = () => b('payroll/import/batch?id=' + importId)
  const [id] = (await batch()).ready
  const publish = async (opts = {}) => {
    const p = await b('payroll/preview', { ids: [id], ...opts })
    return b('payroll/publish', { ids: [id], ...opts, token: p.token, reason: '内部汇总只供复核' })
  }
  const plan = await a('payroll/plans/configure', {
    name: '临时调度奖',
    reason: '试用固定标准',
    lines: [{ label: '调度增发', source: 'fixed', price: '1.23' }],
  })
  const params = { planId: plan.id, version: plan.version, month, employeeIds: [employee.id] }
  const fresh = await previewPlan(a, params)
  assert.ok(fresh.token)
  await publish({ importId })
  const old = await readPay(employee.user, id)
  assert.equal(old.published.total, 4168.19)
  const initial = await closeMonth(a, month)
  assert.equal(initial.totals.netFen, 416819)
  const voidBody = async (u) => ({
    id,
    token: (await readPay(u, id)).token,
    reason: '不适用本期奖励，另行核对',
  })
  await a('payroll/void', await voidBody(a), 403)
  await b('payroll/void', await voidBody(b))
  assert.equal((await closeMonth(a, month)).totals.netFen, 0)
  const original = await batch()
  assert.equal(original.results[0].status, '已作废')
  assert.equal((await a('payroll/import/commit', submission)).replayed, true)
  assert.equal((await a('payroll/import/preview', payload)).summary.errors, 1)
  const restricted = await previewPlan(a, params)
  assert.ok(!restricted.token && restricted.rows[0].errors.some((x) => x.includes('作废')))
  const added = await a.save('payroll', {
    employeeId: employee.id,
    month,
    base: 4100,
    bonus: 59.99,
    deduction: 0,
    status: '草稿',
  })
  assert.equal(added.id, id)
  await a(
    'payroll/plans/commit',
    { ...params, token: fresh.token, acknowledge: true, reason: '沿用旧预检' },
    409,
  )
  assert.deepEqual((await batch()).ready, [])
  await b('payroll/preview', { ids: [id], importId }, 409)
  await publish()
  await employee.user('payroll/respond', { id, token: old.token, action: '已确认' }, 409)
  const now = await readPay(employee.user, id)
  assert.equal(now.issue, 2)
  assert.equal(now.receipt, '待确认')
  assert.equal(now.published.total, 4159.99)
  const entry = (await batch()).results[0]
  assert.equal(entry.after.total, 416819)
  assert.ok(entry.warnings.some((x) => x.includes('金额') && x.includes('不同')))
  const closing = { month, lock: true, reason: '月末重新核验', acknowledge: true }
  await a('closing', { ...closing, token: initial.token }, 409)
  const after = await closeMonth(a, month)
  assert.equal(after.totals.netFen, 415999)
  assert.deepEqual(after.blockers, [])
  await a('closing', { ...closing, token: after.token })
  await employee.user('payroll/respond', { id, token: now.token, action: '有疑问', note: '重核本月补差' })
  assert.equal((await readPay(b, id)).receipt, '有疑问')
  const locked = await closeMonth(a, month)
  assert.ok(locked.locked)
  assert.equal(locked.totals.netFen, 415999)
  assert.equal(locked.people.find((x) => x.id === employee.id).receipt, '待确认')
})

test('R6-07 两笔半班假初审前紧急停号，在途额度保留，审批人核查定位到单，补位后终审、销假进月结', async (t) => {
  const { a, staff, prev, today } = await company(t)
  const lead = await staff('shiftlead', 'manager')
  const relief = await staff('relief'),
    one = await staff('op101'),
    two = await staff('op102')
  await setting(a, { rules: [{ type: '请假', minimum: 0.5, departmentId: '', route: 'double' }] })
  const workerIds = [one.id, two.id]
  const grant = {
    employeeIds: workerIds,
    title: '补休账户',
    amount: 1,
    due: day(today, 90),
    detail: '季度工时折抵核准',
  }
  await a('leave/grant', { ...grant, token: (await a('leave/preview', grant)).token })
  const account = async (p) => (await p.user('balances')).balances[0]
  const date = prev + '-18'
  const items = []
  for (const p of [one, two]) {
    const query = {
      employeeId: p.id,
      startDate: date,
      endDate: date,
      leavePart: p === one ? 'first' : 'last',
    }
    const cal = await p.user('leave/calendar?' + new URLSearchParams(query))
    items.push(
      await submit(p, '请假', date, { ...query, leaveId: (await account(p)).id, calendarToken: cal.token }),
    )
  }
  const before = await approval(lead.user, items)
  const gaps = async () => (await a.page('智能助手')).insights.find((x) => x.name === '审批人核查').all
  assert.equal(await gaps(), 0)
  await a('disable', { username: lead.code, disabled: true })
  await confirm(lead.user, items, before, 401)
  assert.equal(await gaps(), 2)
  assert.equal((await closeMonth(a, prev)).totals.pending, 2)
  for (const p of [one, two]) {
    const row = await account(p)
    assert.deepEqual([row.used, row.pending, row.available], [0, 0.5, 0.5])
  }
  await a('manageAccount', { username: relief.code, role: 'manager' })
  const backup = await relief.login()
  assert.equal(await gaps(), 0)
  await confirm(backup, items, await approval(backup, items))
  const waiting = await Promise.all(items.map((r) => record(a, r)))
  assert.equal((await account(one)).pending, 0.5)
  const final = await approval(a, waiting)
  assert.deepEqual(
    final.rows.map((r) => r.days),
    [0.5, 0.5],
  )
  assert.ok(final.rows.every((x) => x.earlier.actor.includes('relief')))
  await confirm(a, waiting, final)
  const current = await closeMonth(a, prev)
  assert.equal(current.totals.leave, 1)
  assert.equal(current.totals.pending, 0)
  const latest = await record(a, items[0])
  await a('cancel', { id: latest.id, version: latest.version, reason: '实际已到岗' })
  const after = await closeMonth(a, prev)
  assert.equal(after.totals.leave, 0.5)
  assert.equal((await account(one)).available, 1)
  assert.equal((await account(two)).available, 0.5)
  await a(
    'closing',
    { month: prev, lock: true, token: current.token, acknowledge: true, reason: '旧快照应作废' },
    409,
  )
})

test('R6-08 登录设备限额即时生效，旧制单窗口不能继续导入，保留端需按当前月重新核对', async (t) => {
  const { a, staff, login, prev: month } = await company(t)
  const worker = await staff('wage21')
  const peer = await staff('wage22', 'admin', '管理部')
  const payload = {
    month,
    sheet: [
      ['工号', '工资月份', '补贴'],
      [worker.code, month, '320.10'],
    ],
  }
  const prepare = async (u) => ({
    ...payload,
    token: (await u('payroll/import/preview', payload)).token,
    acknowledge: true,
    reason: '月度统一标准已核实',
  })
  const old = await prepare(a)
  const keep = await login()
  const out = await grantPolicy(peer.user, 15, 1)
  assert.equal(out.removed, 1)
  await a('payroll/import/commit', old, 401)
  await keep('payroll/import/commit', old, 409)
  const plan = await prepare(keep)
  const handheld = await login()
  await keep('payroll/import/commit', plan, 401)
  assert.equal((await handheld('payroll/import/history?month=' + month)).history.length, 0)
  const created = await handheld('payroll/import/commit', await prepare(handheld))
  assert.equal(created.summary.total, 442010)
  assert.equal((await peer.user('payroll/import/history?month=' + month)).history.length, 1)
  assert.equal((await worker.user('state')).payroll.length, 0)
})

test('R6-09 同一员工已有完成调班和多张待办，离职终审仅释放后续邀请，待确认与终审并发仍留一条失效通知', async (t) => {
  const context = await swapSetup(t)
  const { a, lee, han, date, swap, accept, approve, status, night } = context
  const leaveDate = day(date, -10)
  const valid = await additionalOffer(context, day(leaveDate, -4))
  const previous = await additionalOffer(context, day(date, 4))
  const { id: completed } = await lee.user('rotation/swap', previous)
  await accept(completed)
  assert.equal((await approve(completed)).ok, true)
  const { id: retain } = await lee.user('rotation/swap', valid)
  const waiting = await swap()
  const plan = await submit(han, '离职', leaveDate)
  const [agreed] = await Promise.all([
    han.user('rotation/respond', { id: waiting.id, version: 1, action: '同意' }, null),
    a('decide', { id: plan.id, version: plan.version, approve: true }),
  ])
  assert.ok([200, 409].includes(agreed.status))
  assert.equal((await status(waiting.id)).status, '已失效')
  assert.equal((await status(retain)).status, '待同事确认')
  assert.equal((await status(completed)).status, '已调班')
  for (const u of [lee.user, han.user]) {
    const alerts = (await u('notices')).items.filter((r) => r.kind === 'swap' && r.title.includes('失效'))
    assert.deepEqual(
      alerts.map((x) => x.target),
      [waiting.id],
    )
  }
  await accept(retain)
  assert.ok((await approve(retain)).ok)
  for (const [shiftDate, first, second, expected] of [
    [date, 'day', night, null],
    [valid.date, night, 'day', retain],
    [previous.date, night, 'day', completed],
  ]) {
    for (const [employeeId, shift] of [
      [lee.id, first],
      [han.id, second],
    ]) {
      const log = await a('attendance/history?' + new URLSearchParams({ employeeId, date: shiftDate }))
      assert.equal(log.record.shiftId, shift)
      assert.deepEqual(
        log.history.filter((x) => x.action === '调班审批').map((x) => x.requestId),
        expected ? [expected] : [],
      )
    }
  }
})
