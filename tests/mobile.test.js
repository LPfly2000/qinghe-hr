import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture } from './fixture.mjs'
import { day } from '../server/db.js'

const home = (u) => u('mobile/home')
const post = (u, b, status, headers) => u('mobile/action', b, status, headers)
const body = (employeeId, action, payload) => ({
  employeeId,
  action,
  payload,
  issuedAt: Date.now(),
  key: randomUUID(),
})
const clock = ({ user, punch }) =>
  body(user.employeeId, 'punch', { date: punch.date, version: punch.record.version, kind: punch.kind })
const decide = (id, r, approve = true) =>
  body(id, 'decide', { id: r.id, version: r.version, approve, comment: '审批核对' })
const overtime = (id, startDate, reason = '客户交付') =>
  body(id, 'submit', { type: '加班', reason, hours: 1.5, startDate })
const month = (u, date) => u('mobile/attendance?month=' + date.slice(0, 7))
async function company(t, file = ':memory:') {
  const password = randomUUID()
  const f = await fixture(t, { file, demo: false, password })
  const a = await f.login()
  await a.save('departments', { name: '一组', head: '主管甲' })
  async function add(code, role = 'staff', department = '一组') {
    const { id } = await a.save('employees', {
      name: '员工' + code,
      code,
      department,
      hireDate: day(f.today, -120),
      shiftId: 'day',
      position: '仓管',
      phone: '1234500',
      salary: 4312.52,
    })
    await a('account', { employeeId: id, username: code, password, role })
    return { id, u: await f.login(code) }
  }
  const { u: s, id } = await add('worker')
  return { ...f, add, a, s, id, password }
}

test('手机首页只返回本人资料、班次和摘要，历史查询不生成推测的打卡记录', async (t) => {
  const { a, s, id, today } = await company(t)
  const tomorrow = day(today, 1)
  await a.save('attendance', { employeeId: id, date: tomorrow, shiftId: 'day', status: '休息' })
  const d = await home(s)
  assert.equal(d.profile.id, id)
  assert.equal(d.profile.phone, '1234500')
  assert.equal(d.profile.version, (await s('profile?id=' + id)).employee.version)
  assert.equal(d.company, (await a.page('企业设置')).settings.company)
  assert.equal(d.revision, (await s('check?page=手机工作台')).revision)
  assert.equal(d.today, today)
  assert.equal(d.punch.serverTime, d.serverTime)
  assert.equal(d.punch.shift.start, '09:00')
  assert.equal(d.punch.record.version, 0)
  assert.equal(d.punch.defaultShift, true)
  assert.equal(d.schedule.length, 7)
  assert.equal(d.schedule[1].date, tomorrow)
  assert.equal(d.schedule[1].status, '休息')
  assert.equal(d.schedule[1].defaultShift, false)
  assert.equal(d.schedule[2].defaultShift, true)
  assert.deepEqual(
    (await month(s, tomorrow)).items.map((x) => x.date),
    [tomorrow],
  )
  assert.doesNotMatch(JSON.stringify(d), /4312\.52|salary|context|token|accounts|employees|hash|idleMinutes/)
  for (const url of [
    'mobile/home?employeeId=e1',
    'mobile/attendance?employeeId=e1',
    'mobile/attendance?month=2026-13',
    'mobile/requests?scope=all',
    'mobile/requests?pageSize=51',
  ])
    await s(url, undefined, 400)
  await s('mobile/home', undefined, 401, { 'X-QH-Context': 'stale-window' })
})

test('手机跨月夜班下班卡沿用上班日，电脑立即可见，两次并发同键只有一张回执', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-03-01T05:58:00+08:00') })
  const { a, s, id, db, login } = await company(t)
  const date = '2027-02-28'
  const { id: shiftId } = await a.save('shifts', {
    name: '夜间值守',
    start: '21:00',
    end: '06:00',
    breakMinutes: 60,
  })
  await a.save('attendance', { employeeId: id, date, shiftId, inTime: '21:05' })
  const before = await home(s)
  assert.equal(before.punch.date, date)
  assert.equal(before.punch.kind, 'out')
  const ticket = clock(before)
  const again = await login('worker')
  const both = await Promise.all([post(s, ticket), post(again, ticket)])
  assert.deepEqual(both.map((x) => x.replayed).sort(), [false, true])
  assert.ok(both.every((x) => x.id === date))
  const pc = await s('attendance/current')
  assert.equal(pc.record.outDay, 1)
  assert.equal(pc.record.outTime, '05:58')
  const [row] = (await month(s, date)).items
  assert.equal(row.workMinutes, 473)
  assert.deepEqual(row.flags, ['迟到', '早退'])
  assert.equal((await month(s, '2027-03')).items.length, 0)
  assert.equal(db.one("SELECT COUNT(*) n FROM attendance_history WHERE action='下班打卡'").n, 1)
  assert.equal(db.one('SELECT COUNT(*) n FROM mobile_receipts').n, 1)
  await post(s, { ...ticket, key: randomUUID() }, 409)
  await post(s, { ...ticket, payload: { ...ticket.payload, kind: 'in' } }, 409)
})

test('失效会话、切换账号、离线旧打卡与桌面抢先操作均不能补写打卡', async (t) => {
  const { a, s, db, login } = await company(t)
  const ticket = clock(await home(s))
  await post(a, ticket, 409)
  await post(s, ticket, 401, { 'X-QH-Context': '' })
  await post(s, { ...ticket, issuedAt: Date.now() - 91000 }, 409)
  await post(s, { ...ticket, issuedAt: Date.now() + 30000 }, 409)
  await post(s, { ...ticket, payload: { ...ticket.payload, version: undefined } }, 409)
  await post(s, { ...ticket, payload: { ...ticket.payload, inTime: '10:16' } }, 400)
  await s('logout', {})
  await post(s, ticket, 401)
  const pc = await login('worker')
  await pc('punch', ticket.payload)
  await post(pc, ticket, 409)
  assert.equal((await home(pc)).punch.kind, 'out')
  assert.equal(db.one('SELECT count(*) n FROM mobile_receipts').n, 0)
  assert.equal(db.one("SELECT count(*) n FROM attendance_history WHERE action='上班打卡'").n, 1)
})

test('半班假从手机预检提交，主管手机初审、管理端终审，审批阶段、余额和消息同步', async (t) => {
  const { s, id, a, today, add } = await company(t)
  const m = await add('lead', 'manager')
  const grant = { employeeIds: [id], title: '年假', amount: 2, due: day(today, 80), detail: '批量发放' }
  const { token } = await a('leave/preview', grant)
  await a('leave/grant', { ...grant, token })
  const settings = (await a.page('企业设置')).settings
  await a('settings', { ...settings, routes: { ...settings.routes, 请假: 'double' } })
  const startDate = day(today, 3),
    endDate = startDate,
    leavePart = 'first'
  const grantInfo = (await home(s)).balances[0]
  const cal = await s(
    'leave/calendar?' + new URLSearchParams({ employeeId: id, startDate, endDate, leavePart }),
  )
  const ticket = body(id, 'submit', {
    type: '请假',
    reason: '上午请假',
    startDate,
    endDate,
    leavePart,
    leaveKind: '年假',
    leaveId: grantInfo.id,
    leaveVersion: grantInfo.version,
    calendarToken: cal.token,
  })
  const accepted = await post(s, ticket)
  const d = await home(s)
  assert.equal(d.counts.pending, 1)
  assert.equal(d.requests[0].canWithdraw, true)
  assert.equal(d.requests[0].days, 0.5)
  assert.equal(d.requests[0].stage, 'manager')
  assert.equal(d.balances[0].pending, 0.5)
  assert.equal(d.balances[0].available, 1.5)
  assert.equal((await home(a)).counts.approvals, 0)
  const review = await home(m.u)
  assert.equal(review.counts.approvals, 1)
  assert.equal(review.approvals[0].id, accepted.id)
  assert.equal(review.approvals[0].canDecide, true)
  assert.equal(review.balances.length, 0)
  const first = decide(m.id, review.approvals[0])
  await post(m.u, first)
  assert.equal((await post(m.u, first)).replayed, true)
  assert.equal((await home(m.u)).counts.approvals, 0)
  const r = (await home(a)).approvals[0]
  assert.equal(r.stage, 'hr')
  await post(s, body(id, 'withdraw', { id: r.id, version: d.requests[0].version, reason: '旧窗口' }), 409)
  await a('decide', { id: r.id, approve: true, version: r.version })
  const after = await home(s)
  assert.equal(after.schedule[3].leavePart, 'first')
  assert.match(after.schedule[3].halfLabel, /前半班/)
  assert.equal(after.requests[0].status, '已通过')
  assert.equal(after.requests[0].effect, '已生效')
  assert.equal(after.balances[0].used, 0.5)
  assert.equal(after.balances[0].pending, 0)
  assert.equal(after.counts.pending, 0)
  assert.equal(after.counts.unread, 3)
  assert.equal(after.notices[0].target, accepted.id)
  await s('read', { id: after.notices[0].id })
  assert.equal((await home(s)).counts.unread, 2)
  assert.equal((await post(s, ticket)).replayed, true)
  assert.equal((await s.details(r.id)).events.length, 3)
})

test('排班变化导致请假预览过期，失败回滚无单无回执，排休不扣假，手机撤回可重试', async (t) => {
  const { s, a, db, id, today } = await company(t)
  const startDate = day(today, 1),
    endDate = day(today, 2)
  const preview = async () =>
    (await s('leave/calendar?' + new URLSearchParams({ employeeId: id, startDate, endDate }))).token
  const ticket = body(id, 'submit', {
    type: '请假',
    reason: '家庭安排',
    startDate,
    endDate,
    calendarToken: await preview(),
    leavePart: 'full',
    leaveKind: '事假',
  })
  await a.save('attendance', { employeeId: id, date: startDate, shiftId: 'day', status: '休息' })
  await post(s, ticket, 409)
  await post(s, { ...ticket, payload: { ...ticket.payload, calendarToken: undefined } }, 409)
  for (const table of ['requests', 'mobile_receipts', 'request_events'])
    assert.equal(db.one('SELECT count(*) n FROM ' + table).n, 0)
  ticket.payload.calendarToken = await preview()
  const accepted = await post(s, ticket)
  const { request } = await s.details(accepted.id)
  assert.equal(request.days, 1)
  const drop = body(id, 'withdraw', { id: request.id, version: request.version, reason: '日期调整' })
  await post(s, drop)
  assert.equal((await post(s, drop)).replayed, true)
  assert.equal((await a.details(request.id)).request.status, '已撤回')
  assert.equal((await s.details(request.id)).events.length, 2)
  assert.equal((await home(a)).counts.approvals, 0)
  assert.equal((await home(s)).counts.pending, 0)
})

test('工作台和手机共用审批范围，跨部门、代发、初审回避与人事审批均不能被手机越过', async (t) => {
  const { db, a, add, s, id, today } = await company(t)
  const m = await add('lead', 'manager'),
    other = await add('lead02', 'manager', '管理部')
  const ids = []
  for (let i = 0; i < 7; i++) ids.push((await post(s, overtime(id, day(today, i + 1), '现场值守' + i))).id)
  const proxy = await m.u.submit({
    employeeId: id,
    type: '加班',
    startDate: day(today, 20),
    reason: '代同事递交',
    hours: 2,
  })
  const exit = await s.submit({ employeeId: id, type: '离职', startDate: day(today, 40), reason: '职业规划' })
  const review = await home(m.u)
  assert.equal(review.counts.approvals, 7)
  assert.deepEqual(
    review.approvals.map((x) => x.id),
    ids.slice(0, 5),
  )
  assert.equal(review.approvals[0].name, '员工worker')
  assert.equal(review.requests[0].id, proxy.id)
  const proxyInfo = await a('mobile/request?id=' + proxy.id)
  assert.equal(proxyInfo.person.id, id)
  assert.equal(proxyInfo.request.submitterId, m.id)
  assert.equal(proxyInfo.correction, null)
  await other.u('mobile/request?id=' + proxy.id, undefined, 403)
  assert.equal(review.requests[0].canWithdraw, false)
  assert.equal(review.requests[0].canDecide, false)
  assert.equal(review.counts.pending, 1)
  const second = await m.u('mobile/requests?scope=review&pageSize=5&page=2')
  assert.deepEqual(
    second.items.map((x) => x.id),
    ids.slice(-2),
  )
  assert.equal(second.total, 7)
  assert.equal((await m.u('list/requests?queue=待我审批')).total, second.total)
  assert.equal((await s('mobile/requests?scope=mine')).total, 8)
  assert.equal((await home(s)).counts.pending, 8)
  assert.equal((await home(s)).requests.length, 5)
  const adminHome = await home(a)
  assert.equal(adminHome.counts.otherApprovals, 1)
  assert.equal(adminHome.counts.approvals, 8)
  assert.ok(!JSON.stringify(adminHome.approvals).includes(exit.id))
  assert.doesNotMatch(JSON.stringify(review), /现场值守|职业规划|代同事递交/)
  assert.equal((await home(other.u)).counts.approvals, 0)
  assert.equal((await home(s)).counts.approvals, 0)
  const r = review.approvals[0]
  await post(other.u, decide(other.id, r), 403)
  await post(s, decide(id, r), 403)
  await post(m.u, decide(m.id, { id: proxy.id, version: 1 }), 403)
  await post(m.u, body(m.id, 'withdraw', { id: proxy.id, version: 1 }), 403)
  await post(a, decide(adminHome.user.employeeId, { id: exit.id, version: 1 }), 403)
  await post(
    a,
    body(adminHome.user.employeeId, 'submit', { type: '离职', reason: '误操作', startDate: today }),
    400,
  )
  await post(
    a,
    body(adminHome.user.employeeId, 'submit', {
      type: '加班',
      employeeId: id,
      hours: 3,
      reason: '代发',
      startDate: today,
    }),
    400,
  )
  assert.ok(db.one("SELECT 1 FROM access_reads WHERE actor='lead' AND topic='手机审批列表'"))
  await a.save('employees', { ...(await a('profile?id=' + id)).employee, department: '管理部' })
  assert.equal((await home(m.u)).counts.approvals, 0)
  await post(m.u, decide(m.id, r), 403)
  const updated = await other.u('mobile/requests?scope=review')
  assert.equal(updated.total, 8)
  await post(other.u, decide(other.id, updated.items[0], false))
  assert.equal((await s.details(r.id)).request.status, '已驳回')
})

test('补卡复核与电脑更正碰撞不覆盖，驳回重提成功后月度记录即时更新', async (t) => {
  const { s, a, id, db, today } = await company(t)
  const date = day(today, -2)
  const person = (await home(a)).user.employeeId
  const ticket = body(id, 'submit', {
    type: '补卡',
    startDate: date,
    reason: '遗漏登记',
    inTime: '09:02',
    outTime: '17:55',
  })
  const { id: rid } = await post(s, ticket)
  const r = (await a.details(rid)).request
  const view = () => a('mobile/request?id=' + rid)
  const initial = await view()
  assert.deepEqual(initial.request, r)
  assert.equal(initial.correction.defaultShift, true)
  assert.equal(initial.correction.changed, false)
  assert.deepEqual(Object.keys(initial.person).sort(), ['code', 'department', 'id', 'name'])
  assert.equal(initial.person.id, id)
  assert.equal(db.one("SELECT COUNT(*) n FROM access_reads WHERE topic='手机审批详情'").n, 1)
  await a.save('attendance', { employeeId: id, date, shiftId: 'day', inTime: '09:00' })
  const latest = await view()
  assert.equal(latest.correction.inTime, '09:00')
  assert.equal(latest.correction.shift.start, '09:00')
  assert.equal(latest.correction.changed, true)
  await post(a, decide(person, r), 409)
  assert.equal((await s.details(rid)).request.status, '待审批')
  assert.equal(db.one('SELECT COUNT(*) n FROM mobile_receipts').n, 1)
  const retry = decide(person, r, false)
  await post(a, retry)
  const resubmit = await post(s, { ...ticket, key: randomUUID(), payload: { ...ticket.payload, inTime: '' } })
  const accepted = decide(person, (await a.details(resubmit.id)).request)
  const duplicate = await Promise.all([post(a, accepted), post(a, accepted)])
  assert.deepEqual(duplicate.map((r) => r.replayed).sort(), [false, true])
  const [row] = (await month(s, date)).items
  assert.equal(row.inTime, '09:00')
  assert.equal(row.outTime, '17:55')
  assert.equal(row.workMinutes, 475)
  assert.deepEqual(row.flags, ['早退'])
  assert.equal(db.one("SELECT COUNT(*) n FROM attendance_history WHERE action='补卡审批'").n, 1)
  assert.equal((await s.details(resubmit.id)).events.length, 2)
})

test('已提交申请在服务重启后可按原编号取回，重试不再发消息，超期旧稿不能建单', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qh-mobile-test-'))
  try {
    const file = join(dir, 'fixture.sqlite')
    const first = await company(t, file)
    const { s, id, today, password } = first
    const prepared = overtime(id, today, '补打包仅本单可见')
    const original = await post(s, prepared)
    await first.close()
    const second = await fixture(t, { demo: false, file, password })
    try {
      const next = await second.login('worker')
      const { db } = second
      const ticket = { ...prepared, payload: Object.fromEntries(Object.entries(prepared.payload).reverse()) }
      const before = db.pageRevision()
      assert.deepEqual(await post(next, ticket), { ...original, replayed: true })
      assert.equal(before, db.pageRevision())
      assert.equal(db.one('SELECT COUNT(*) n FROM requests').n, 1)
      assert.equal(db.one('SELECT COUNT(*) n FROM notices WHERE target=?', original.id).n, 1)
      assert.doesNotMatch(JSON.stringify(db.all('SELECT * FROM mobile_receipts')), /补打包仅本单可见/)
      await post(next, { ...ticket, payload: { ...ticket.payload, hours: 2 } }, 409)
      await post(next, { ...ticket, key: randomUUID(), issuedAt: Date.now() - 31 * 60000 }, 409)
      db.run('UPDATE mobile_receipts SET acceptedAt=?', Date.now() - 49 * 3600000)
      await post(next, overtime(id, day(today, 1)))
      assert.equal(db.one('SELECT COUNT(*) n FROM mobile_receipts').n, 1)
      assert.equal(db.one('SELECT COUNT(*) n FROM mobile_receipts WHERE receiptKey=?', ticket.key).n, 0)
    } finally {
      await second.close()
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('员工和主管同时办理同一笔申请，只有一个事务生效，另一端需刷新', async (t) => {
  const { s, a, id, today, db } = await company(t)
  const { id: rid } = await post(s, overtime(id, today))
  const manager = await home(a)
  const final = decide(manager.user.employeeId, manager.approvals[0])
  const drop = body(id, 'withdraw', { id: rid, version: 1, reason: '不再加班' })
  const both = await Promise.all([post(s, drop, null), post(a, final, null)])
  assert.deepEqual(both.map((r) => r.status).sort(), [200, 409])
  const end = await s.details(rid)
  assert.equal(end.request.status, both[0].status === 200 ? '已撤回' : '已通过')
  assert.equal(end.events.length, 2)
  assert.equal(db.one('SELECT COUNT(*) n FROM mobile_receipts').n, 2)
  assert.equal((await home(a)).counts.approvals, 0)
})

test('工资页按本人已发布月份分页，管理员本人看不到草稿，反馈、回复和确认沿用发布版本', async (t) => {
  const { a, s, id, today } = await company(t)
  const current = today.slice(0, 7),
    prev = day(current + '-01', -1).slice(0, 7),
    next = day(today, 50).slice(0, 7)
  const pay = (employeeId, month, status) =>
    a.save('payroll', { employeeId, month, status, base: 4123.45, bonus: 33.23, deduction: 50 })
  const adminId = (await home(a)).profile.id
  await pay(adminId, current, '草稿')
  await pay(id, next, '草稿')
  await pay(id, prev, '已发布')
  const { id: sid } = await pay(id, current, '已发布')
  assert.deepEqual((await a('mobile/pay')).items, [])
  await a('mobile/pay?employeeId=' + id, undefined, 400)
  await s('mobile/pay?month=2026-14', undefined, 400)
  const rows = await s('mobile/pay?pageSize=1')
  assert.equal((await s('mobile/pay?id=' + sid)).items[0].id, sid)
  assert.equal((await a('mobile/pay?id=' + sid)).total, 0)
  assert.equal((await s('mobile/pay?id=' + sid + '&month=' + prev)).total, 0)
  await s('mobile/pay?id=', undefined, 400)
  assert.equal(rows.total, 2)
  assert.deepEqual(rows.months, [current, prev])
  assert.equal(rows.items[0].total, 4106.68)
  assert.equal(rows.items[0].receipt, '待确认')
  assert.equal((await s('mobile/pay?page=2&pageSize=1')).items[0].month, prev)
  assert.doesNotMatch(JSON.stringify(rows), /bonus|deduction|pendingCorrection|ownEntry|issuer|token/)
  const slip = async () => (await s('mobile/pay?month=' + current)).items[0]
  const open = (u) => u('payroll/item?id=' + sid)
  const old = await open(s)
  await s('payroll/respond', { id: sid, token: old.token, action: '有疑问', note: '请核对补贴来源' })
  assert.equal((await slip()).receipt, '有疑问')
  await a('payroll/respond', {
    id: sid,
    token: (await open(a)).token,
    action: '回复',
    note: '已与经办部门核实',
  })
  assert.equal((await slip()).receipt, '待重新确认')
  await s('payroll/respond', { id: sid, token: old.token, action: '已确认' }, 409)
  await s('payroll/respond', { id: sid, token: (await open(s)).token, action: '已确认' })
  assert.equal((await slip()).receipt, '已确认')
  await a('payroll/void', { id: sid, token: (await open(a)).token, reason: '重复计提待重算' })
  assert.equal(await slip(), undefined)
  assert.equal((await s('mobile/pay?id=' + sid)).total, 0)
  assert.deepEqual((await s('mobile/pay')).months, [prev])
  await s('payroll/item?id=' + sid, undefined, 404)
})

test('绩效页严格自评、主管评分、复核、再确认与冻结均体现当前可办操作，隐藏其他人和草稿', async (t) => {
  const { a, s, id, add } = await company(t)
  const boss = await add('lead', 'manager')
  const period = '一组考评'
  const employee = { id, version: (await home(s)).profile.version }
  await boss.u('performance/launch', {
    period,
    strict: true,
    employees: [employee],
    goals: [
      { goal: '库存', weight: 60 },
      { goal: '交接', weight: 40 },
    ],
  })
  const next = async () => (await s('mobile/performance?period=' + period)).items
  assert.deepEqual((await a('mobile/performance')).periods, [])
  assert.equal((await boss.u('mobile/performance')).total, 0)
  await a('mobile/performance?employeeId=' + id, undefined, 400)
  const first = await s('mobile/performance?pageSize=1')
  assert.equal(first.total, 2)
  assert.deepEqual(first.periods, [period])
  const [r] = first.items
  assert.deepEqual(
    (await s('mobile/performance?id=' + r.id)).items.map((x) => x.id),
    [r.id],
  )
  assert.equal((await s('mobile/performance?id=' + r.id + '&period=other')).total, 0)
  assert.equal((await boss.u('mobile/performance?id=' + r.id)).total, 0)
  assert.equal((await a('mobile/performance?id=' + r.id)).items.length, 0)
  await s('mobile/performance?id=', undefined, 400)
  assert.ok(r.strict && r.canSelf && !r.canAppeal && !r.canConfirm)
  await s('self', { id: r.id, version: r.version, selfScore: 0, selfNote: '待补交' })
  const [self] = await next()
  assert.equal(self.selfScore, 0)
  assert.equal(self.canSelf, true)
  const score = (row) => boss.u.save('reviews', { ...row, score: 0, feedback: '交接明细已复核' })
  await score(self)
  const [published] = await next()
  assert.ok(!published.canSelf && published.canConfirm && published.canAppeal)
  assert.equal(published.score, 0)
  await s('self', { id: r.id, version: published.version, response: '申请复核', reply: '请复查实际记录' })
  const [appeal] = await next()
  assert.ok(!appeal.canSelf && !appeal.canConfirm && !appeal.canAppeal)
  await boss.u.save('reviews', { ...appeal, score: 82, resolution: '查明补交情况' })
  const [resolved, second] = await next()
  assert.equal(resolved.response, '待重新确认')
  assert.ok(resolved.canConfirm && resolved.canAppeal)
  await s('self', { id: second.id, version: second.version, selfScore: 80, selfNote: '复核完成' })
  await score((await next())[1])
  for (const row of await next()) await s('self', { id: row.id, version: row.version, response: '已确认' })
  const detail = await s('performance/detail?id=' + r.id)
  await a('performance/freeze', { id: r.id, token: detail.cycle.token, locked: true, reason: '考核结束' })
  const locked = await next()
  assert.ok(locked.every((x) => x.locked && !x.canConfirm && !x.canSelf && !x.canAppeal))
  assert.doesNotMatch(JSON.stringify(locked), /selfNote|feedback|reply|token/)
  await s('self', { id: r.id, version: locked[0].version, response: '申请复核', reply: '迟交' }, 409)
})

test('手机表单只接收当前服务型自建应用，字段跟随定义，断网重试不重复，管理员回复实时可见', async (t) => {
  const { a, s, id, today, db } = await company(t)
  const base = {
    name: '工牌补领',
    title: '领取事项',
    stages: '待确认/已办理',
    detail: '情况说明',
    access: 'service',
    extra: [
      { label: '园区', type: 'choice', options: ['东区', '南区'] },
      { label: '数量', type: 'count' },
      { label: '备注编号', type: 'text', required: false },
    ],
  }
  const { id: app } = await a('designer', base)
  const denied = await a('designer', { ...base, name: '内部评估', access: 'private' })
  assert.equal((await a('mobile/apps')).canSubmit, false)
  const forms = await s('mobile/apps')
  const [form] = forms.items
  assert.deepEqual(
    forms.items.map((x) => x.id),
    [app],
  )
  assert.equal(forms.canSubmit, true)
  assert.deepEqual(form.fieldRules.field0.options, ['东区', '南区'])
  assert.equal(form.fieldRules.field2.required, false)
  const payload = { app, appVersion: form.version, title: '登记领取', due: today, field0: '东区', field1: 1 }
  const record = (patch = {}) => body(id, 'record', { ...payload, ...patch })
  const list = (u) => u('mobile/records?app=' + app)
  for (const unsupported of ['request', 'leave', 'cost', denied.id]) {
    await s('mobile/records?app=' + unsupported, undefined, 404)
    await post(s, record({ app: unsupported }), 404)
  }
  for (const patch of [
    { field0: '西区' },
    { field1: 0 },
    { status: '已办理' },
    { reply: '已收到' },
    { employeeId: 'e1' },
    { field3: 4 },
  ])
    await post(s, record(patch), 400)
  assert.equal((await list(s)).total, 0)
  const ticket = record()
  const { id: rid } = await post(s, ticket)
  assert.equal((await post(s, ticket)).replayed, true)
  assert.equal((await list(s)).total, 1)
  assert.equal((await list(a)).total, 0)
  await a('mobile/records?app=' + app + '&employeeId=' + id, undefined, 400)
  const [saved] = (await list(s)).items
  assert.equal(saved.id, rid)
  assert.equal(saved.status, '待确认')
  assert.ok(!('field2' in saved))
  assert.equal(db.one("SELECT COUNT(*) n FROM notices WHERE kind='record' AND target=?", rid).n, 1)
  await a('record', { ...saved, status: '已办理', reply: '可到前台领取' })
  assert.equal((await list(s)).items[0].reply, '可到前台领取')
  const { version } = await a('designer', {
    ...base,
    id: app,
    mode: 'configure',
    version: form.version,
    tip: '请先确认工牌状态',
  })
  await post(s, record(), 409)
  await post(s, record({ appVersion: version }))
  assert.equal((await s('mobile/records?app=' + app + '&pageSize=1&page=2')).items[0].id, rid)
  await a('designer', { id: app, version, archived: true })
  assert.equal((await a('mobile/apps')).total, 0)
  await s('mobile/records?app=' + app, undefined, 404)
  await post(s, record({ appVersion: version }), 404)
})

test('手机只读与申请在锁月后保持一致，未写入的旧打卡不能跨锁期落账', async (t) => {
  const { db, s, id, today } = await company(t)
  const ticket = clock(await home(s))
  db.run(
    "INSERT INTO month_closures(month,locked,actor,changedAt,reason,snapshot) VALUES(?,1,'admin',?,'临时库锁月','{}')",
    today.slice(0, 7),
    today,
  )
  const stopped = await home(s)
  assert.equal(stopped.punch.kind, null)
  assert.match(stopped.punch.reason, /锁定/)
  await post(s, ticket, 409)
  await post(s, overtime(id, today), 409)
  assert.equal(db.one('SELECT count(*) n FROM requests').n, 0)
  assert.equal(db.one('SELECT count(*) n FROM mobile_receipts').n, 0)
})

test('手机补卡校验开班日和记录版本，跨窗口不同编号只能发起一笔，不重复占用原单', async (t) => {
  const { a, s, id, today, db } = await company(t)
  const date = day(today, -7)
  const payload = {
    type: '补卡',
    startDate: date,
    outTime: '18:01',
    attendanceVersion: 0,
    reason: '补离场卡',
  }
  const submit = (patch = {}) => body(id, 'submit', { ...payload, ...patch })
  await a.save('attendance', { employeeId: id, date, shiftId: 'day', inTime: '09:05' })
  await post(s, submit(), 409)
  const [before] = (await month(s, date)).items
  await post(s, submit({ attendanceVersion: String(before.version) }), 409)
  const t1 = submit({ attendanceVersion: before.version }),
    t2 = submit({ attendanceVersion: before.version, outTime: '18:02' })
  const pair = await Promise.all([post(s, t1, null), post(s, t2, null)])
  assert.deepEqual(pair.map((x) => x.status).sort(), [200, 409])
  const first = pair[0].status === 200 ? t1 : t2
  assert.equal((await post(s, first)).replayed, true)
  await post(s, submit({ attendanceVersion: undefined }), 409)
  const pending = (await home(s)).requests[0]
  await post(s, body(id, 'withdraw', { id: pending.id, version: pending.version, reason: '日期选择有误' }))
  await post(s, submit({ startDate: day(today, -8), attendanceVersion: 0 }))
  assert.equal(db.one("SELECT COUNT(*) n FROM requests WHERE status='待审批'").n, 1)
})

test('手机申请按本人和待审范围先筛选再分页，不把被筛掉的假勤误计成人事审批', async (t) => {
  const { s, a, id, today, add } = await company(t)
  const m = await add('lead', 'manager'),
    other = await add('other', 'manager', '管理部')
  const createOT = async (n) => (await post(s, overtime(id, day(today, n), '计划值守' + n))).id
  const first = await createOT(1)
  const b = await post(
    s,
    body(id, 'submit', { type: '补卡', startDate: day(today, -1), reason: '返场补登', outTime: '18:12' }),
  )
  const second = await createOT(2)
  const last = await createOT(3)
  const exit = await s.submit({ employeeId: id, type: '离职', startDate: day(today, 60), reason: '计划返乡' })
  const mine = async (q) => s('mobile/requests?' + q)
  const queue = (user, q) => user('mobile/requests?scope=review&' + q)
  const ids = (rows) => rows.items.map((r) => r.id)
  const minePage = await mine('type=加班&page=2&pageSize=2')
  assert.deepEqual(ids(minePage), [first])
  assert.deepEqual([minePage.page, minePage.pageSize, minePage.total], [2, 2, 3])
  assert.deepEqual(ids(await mine('status=待审批&type=离职')), [exit.id])
  assert.deepEqual(ids(await mine('status=&type=')).sort(), [exit.id, last, second, b.id, first].sort())
  const review = await queue(a, 'type=加班&page=2&pageSize=2')
  assert.deepEqual(ids(review), [last])
  assert.equal(review.total, 3)
  assert.equal(review.otherApprovals, 1)
  const missing = await queue(a, 'type=请假')
  assert.equal(missing.total, 0)
  assert.equal(missing.otherApprovals, 1)
  assert.deepEqual(ids(await queue(m.u, 'status=待审批&type=补卡')), [b.id])
  assert.deepEqual(ids(await queue(other.u, 'type=加班')), [])
  assert.equal((await queue(s, 'type=补卡')).total, 0)
  const get = async (rid) => (await s.details(rid)).request
  await post(m.u, decide(m.id, await get(first)))
  await post(m.u, decide(m.id, await get(second), false))
  await post(s, body(id, 'withdraw', { id: last, version: (await get(last)).version, reason: '调整' }))
  for (const [status, expected] of [
    ['已通过', [first]],
    ['已驳回', [second]],
    ['已撤回', [last]],
    ['已撤销', []],
    ['待审批', []],
  ]) {
    assert.deepEqual(ids(await mine('type=加班&status=' + status)), expected)
  }
  assert.deepEqual(ids(await queue(a, 'status=待审批')), [b.id])
  for (const suffix of [
    'scope=review&status=已撤回',
    'scope=review&type=离职',
    'status=待生效',
    'status=待审批&status=待审批',
    'type=请假&type=请假',
    'type=借款',
    'employeeId=' + m.id,
  ]) {
    await s('mobile/requests?' + suffix, undefined, 400)
  }
})
