import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './fixture.mjs'
import { day } from '../server/db.js'

const ask = (u, question, extra = {}, code) => u('dispatch/query', { question, ...extra }, code)
const detail = async (u, id) => (await u('dispatch/item?id=' + id)).item
const select = (rows) => rows.map(({ id, date, employeeId, version }) => ({ id, date, employeeId, version }))
const preview = (u, items, code) => u('dispatch/preview', { items }, code)
const send = (u, items, { token, issuedAt }, code, patch = {}) =>
  u('dispatch/notify', { items, issuedAt, token, confirmed: true, ...patch }, code)
async function setup(t) {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-03-01T20:01:00+08:00') })
  const f = await fixture(t, { demo: false, password: randomUUID() })
  const a = await f.login()
  await a.save('departments', { name: '生产部', head: '领班' })
  const create = async (code, name, role = 'staff', department = '生产部') => {
    const { id } = await a.save('employees', {
      code,
      name,
      department,
      position: '操作员',
      salary: 3200,
      hireDate: day(f.today, -180),
      shiftId: 'day',
    })
    await a('account', { employeeId: id, username: code, role, password: 'OnlyForFixture-108' })
    const login = () => f.login(code, 'OnlyForFixture-108')
    return { id, login, u: await login() }
  }
  const lead = await create('leader', '组长', 'manager')
  const first = await create('S001', '陈远')
  const second = await create('S002', '杨清')
  const other = await create('O003', '郑冬', 'staff', '管理部')
  const y = day(f.today, -1)
  const plan = async (person, date, patch = {}) =>
    (await a.save('attendance', { employeeId: person.id, date, shiftId: 'day', ...patch })).id
  const miss = await plan(first, y, { inTime: '08:59' })
  const both = await plan(second, y, { inTime: '09:06', outTime: '17:50' })
  const secret = await plan(other, y)
  const alerts = () => f.db.all("SELECT * FROM notices WHERE kind='attendanceAlert'")
  return {
    ...f,
    a,
    lead,
    m: lead.u,
    s: first.u,
    first,
    second,
    other,
    y,
    plan,
    miss,
    both,
    secret,
    alerts,
    create,
  }
}

test('调度问法、精确日期、负责人范围、双异常不重复计人和按工号翻页', async (t) => {
  const { a, m, s, y, today, first, second, plan, miss } = await setup(t)
  await plan(first, day(y, -1), { inTime: '09:05', outTime: '18:01' })
  await plan(second, today, { inTime: '09:00' })
  const all = await ask(a, '查一下昨天谁漏打卡了')
  assert.equal(all.stats.total, 2)
  assert.equal(all.stats.missing, 2)
  assert.equal(all.filters.scope, 'company')
  const members = await ask(m, '昨天本部门有哪些考勤异常', { pageSize: 1 })
  assert.deepEqual(members.stats, {
    total: 2,
    people: 2,
    late: 1,
    early: 1,
    missing: 1,
    eligible: 2,
    pending: 0,
  })
  assert.equal(members.items[0].id, miss)
  const next = await ask(m, '昨天本部门有哪些考勤异常', { ...members.filters, page: 2, pageSize: 1 })
  assert.deepEqual(next.items[0].flags, ['迟到', '早退'])
  assert.equal(next.items[0].lateMinutes, 6)
  assert.equal(next.items[0].earlyMinutes, 10)
  assert.equal(next.items[0].canApply, false)
  assert.doesNotMatch(JSON.stringify(members), /郑冬|O003|salary|phone|hireDate|accountVersion/)
  assert.equal((await ask(m, '现在有哪些人缺卡')).items[0].employeeId, second.id)
  const self = await ask(s, '我昨天忘了打卡，帮我补卡')
  assert.equal(self.items[0].canNotify, false)
  assert.equal(self.items[0].canApply, true)
  assert.equal(self.items[0].missingIn, false)
  assert.equal(self.items[0].missingOut, true)
  const person = await ask(a, '上个月陈远迟到了几次')
  assert.equal(person.filters.q, 'S001')
  assert.equal(person.total, 1)
  assert.equal(person.filters.startDate, '2027-02-01')
  assert.equal(person.filters.endDate, y)
  assert.equal((await ask(m, '上月工号s001考勤异常')).total, 2)
  assert.equal((await ask(s, '本月考勤异常')).filters.endDate, today)
  assert.equal((await ask(a, '2027-02-27 至 2027-02-28 考勤异常', { q: '陈远' })).total, 2)
  assert.equal((await ask(a, '昨日本人缺卡')).total, 0)
})

test('含糊、越权、重名和非考勤问题不扩大范围，不会在查询中发出消息', async (t) => {
  const { a, m, s, miss, secret, alerts, create } = await setup(t)
  for (const question of [
    '帮我补卡 上班08:00',
    '迟到怎么办',
    '我还有多少年假',
    '昨天审批的补卡申请',
    '直接批准昨天缺卡的补卡申请',
  ])
    assert.ok((await ask(a, question)).fallback)
  for (const [question, field] of [
    ['帮我处理考勤异常', 'date'],
    ['最近迟到', 'date'],
    ['明天缺卡', 'range'],
    ['2027-02-29迟到', 'date'],
    ['上月黄明早退', 'person'],
    ['昨天和今天缺卡', 'range'],
    ['昨天缺卡早退', 'flag'],
  ]) {
    const result = await ask(a, question)
    assert.equal(result.clarify, field, question)
    assert.equal(result.items, undefined)
  }
  await ask(m, '昨天全公司谁迟到了', {}, 403)
  await ask(s, '我的部门昨天缺卡', {}, 403)
  await ask(s, '昨天考勤异常', { scope: 'company' }, 403)
  await ask(s, '昨天考勤异常', { employeeId: 'e1' }, 400)
  await ask(s, '昨天考勤异常', { page: 0 }, 400)
  assert.equal((await ask(s, '昨天缺卡', { q: 'O003' })).total, 0)
  await s('dispatch/item?id=' + secret, undefined, 404)
  await m('dispatch/item?id=' + secret, undefined, 404)
  await create('S004', '陈远')
  assert.equal((await ask(m, '昨天陈远缺卡')).clarify, 'person')
  assert.equal((await ask(m, '昨天工号S001缺卡')).items[0].id, miss)
  assert.equal(alerts().length, 0)
})

test('预览仅选择真实记录，旧窗口和过期预览不能发送，并发跨主管确认只提醒一次且不改打卡', async (t) => {
  const { a, m, s, lead, secret, alerts, db } = await setup(t)
  const rows = (await ask(m, '昨天考勤异常')).items
  const items = select(rows)
  const before = db.all('SELECT * FROM attendance')
  await preview(s, [items[0]], 403)
  await preview(m, [], 400)
  await preview(m, [items[0], items[0]], 400)
  await preview(m, [{ ...items[0], version: 0 }], 400)
  await preview(m, [{ ...items[0], date: '2027-03-01' }], 409)
  await preview(m, [{ ...items[0], id: secret }], 403)
  const prepared = await preview(m, items)
  assert.equal(prepared.eligible, 2)
  await send(m, items, prepared, 400, { confirmed: false })
  await send(m, [items[0]], prepared, 409)
  await send(m, [...items].reverse(), prepared, 409)
  await send(await lead.login(), items, prepared, 409)
  t.mock.timers.tick(300001)
  await send(m, items, prepared, 409)
  assert.equal(alerts().length, 0)
  const p = await preview(m, items),
    p2 = await preview(a, items)
  const results = await Promise.all([send(m, items, p, null), send(a, items, p2, null)])
  assert.deepEqual(results.map((x) => x.status).sort(), [200, 409])
  assert.deepEqual(before, db.all('SELECT * FROM attendance'))
  assert.equal(alerts().length, 2)
  assert.deepEqual(
    alerts().map((r) => r.body),
    p.items.map((x) => x.noticeBody),
  )
  assert.equal(db.one('SELECT COUNT(*) n FROM attendance_alerts').n, 2)
  assert.equal(db.one("SELECT COUNT(*) n FROM logs WHERE action='发送考勤核对提醒'").n, 2)
  assert.equal((await preview(m, items)).eligible, 0)
  assert.equal((await ask(m, '昨天考勤异常')).stats.eligible, 0)
  assert.equal((await s('mobile/home')).notices[0].target, items[0].id)
  assert.ok((await detail(s, items[0].id)).canApply)
})

test('预览后提交补卡则整批重验；手机本人补卡、电脑主管审批、原通知回查最新状态', async (t) => {
  const { m, s, first, alerts, miss, y } = await setup(t)
  const items = select((await ask(m, '昨天考勤异常')).items)
  const prev = await preview(m, items)
  const ticket = {
    employeeId: first.id,
    key: randomUUID(),
    action: 'submit',
    issuedAt: Date.now(),
    payload: {
      type: '补卡',
      startDate: y,
      reason: '遗漏离场',
      outTime: '18:01',
      attendanceVersion: items[0].version,
    },
  }
  const accepted = await s('mobile/action', ticket)
  await send(m, items, prev, 409)
  assert.equal(alerts().length, 0)
  const pending = await detail(m, miss)
  assert.equal(pending.pending[0].id, accepted.id)
  assert.equal(pending.pending[0].canDecide, true)
  assert.equal((await detail(s, miss)).canApply, false)
  assert.equal((await ask(m, '昨天考勤异常')).stats.pending, 1)
  const fresh = await preview(m, items)
  assert.equal(fresh.eligible, 1)
  assert.deepEqual(await send(m, items, fresh), { ok: true, count: 1, skipped: 1 })
  assert.equal(alerts()[0].target, items[1].id)
  await m('decide', { id: accepted.id, approve: true, version: pending.pending[0].version })
  const completed = await detail(s, miss)
  assert.equal(completed.resolved, true)
  assert.equal(completed.corrected, true)
  assert.equal(completed.canApply, false)
  assert.equal(completed.outTime, '18:01')
  assert.equal((await ask(m, '昨天谁缺卡')).total, 0)
  await preview(m, [items[0]], 409)
})

test('提交前更正、调部门或停用账号让旧预览作废，不给其余人部分发信', async (t) => {
  const { a, m, first, second, miss, y, alerts, db } = await setup(t)
  const items = select((await ask(m, '昨天考勤异常')).items)
  const pre = await preview(m, items)
  await a.save('attendance', {
    ...db.byId('attendance', miss),
    outTime: '18:05',
    correctionReason: '主管核查原班表',
  })
  await send(m, items, pre, 409)
  const subset = [items[1]]
  const revised = await preview(m, subset)
  await a.save('employees', { ...(await a('profile?id=' + second.id)).employee, department: '管理部' })
  await send(m, subset, revised, 403)
  assert.equal((await ask(m, '昨天考勤异常')).total, 0)
  const fromHR = await preview(a, subset)
  await a('disable', { username: 'S002', disabled: true })
  await send(a, subset, fromHR, 409)
  assert.equal((await preview(a, subset)).eligible, 0)
  assert.equal(alerts().length, 0)
})

test('未完班夜班、休息、休假、无排班、待批假与锁月不会被催办', async (t) => {
  const { a, m, s, y, today, plan, first, second, db } = await setup(t)
  const { id: shiftId } = await a.save('shifts', {
    name: '夜间',
    start: '20:00',
    end: '05:00',
    breakMinutes: 60,
  })
  const active = await plan(first, today, { inTime: '20:01', shiftId })
  const rest = await plan(second, today, { status: '休息' })
  assert.equal((await detail(m, active)).canNotify, false)
  assert.match((await detail(m, active)).blockedReason, /班次尚未结束/)
  assert.equal((await detail(m, rest)).resolved, true)
  assert.equal((await ask(m, '今天谁缺卡')).total, 0)
  const date = day(y, -3)
  await plan(first, date)
  const leave = await s.submit({ employeeId: first.id, type: '请假', reason: '休息', startDate: date })
  const waiting = await ask(m, date + '考勤异常')
  assert.equal(waiting.stats.eligible, 0)
  assert.match(waiting.items[0].blockedReason, /请假/)
  await m('decide', { id: leave.id, approve: true })
  assert.equal((await ask(m, date + '考勤异常')).total, 0)
  const before = select((await ask(m, '昨日考勤异常')).items)
  const prepared = await preview(m, before)
  db.run(
    "INSERT INTO month_closures(month,locked,actor,changedAt,reason,snapshot) VALUES(?,1,'admin',?,'验收锁定','{}')",
    y.slice(0, 7),
    today,
  )
  await send(m, before, prepared, 409)
  assert.ok((await preview(m, before)).items.every((x) => !x.canNotify && x.blockedReason.includes('锁定')))
  assert.equal((await ask(s, '我的昨天缺卡')).items[0].canApply, false)
})

test('按缺少哪一张卡筛选，使用原记录版本，经办人点开详情前已离职则不能投递', async (t) => {
  const { a, s, m, y, today, first, miss, alerts } = await setup(t)
  const checkout = await ask(m, '昨天有没有人没打下班卡？请提醒他们补卡')
  assert.equal(checkout.filters.side, 'out')
  assert.deepEqual(
    checkout.items.map((r) => r.id),
    [miss],
  )
  const invite = await ask(m, '昨天谁缺了下班卡')
  assert.equal(invite.items[0].id, miss)
  assert.equal((await ask(m, '昨天谁没打上班卡')).total, 0)
  assert.equal((await ask(m, '查一下' + y + '至' + today + '考勤异常')).total, 2)
  const items = select(checkout.items)
  const before = await preview(m, items)
  const departure = await s.submit({
    employeeId: first.id,
    type: '离职',
    startDate: today,
    reason: '交接已完成',
  })
  await a('decide', { id: departure.id, approve: true })
  await send(m, items, before, 409)
  assert.equal((await preview(m, items)).eligible, 0)
  assert.equal(alerts().length, 0)
  await s('dispatch/item?id=' + miss, undefined, 401)
})

test('新企业演示账号昨天上班缺卡可提醒，前天在途补卡可核对，通知指向原始记录', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2027-02-01T00:30:00+08:00') })
  const f = await fixture(t)
  const { s, m, a } = await f.roles()
  const issue = await ask(s, '我昨天忘了打卡，帮我补卡')
  assert.equal(issue.items[0].canApply, true)
  const items = select(issue.items)
  const prepared = await preview(m, items)
  await send(m, items, prepared)
  const alert = (await s('mobile/home')).notices.find((x) => x.kind === 'attendanceAlert')
  assert.equal(alert.target, items[0].id)
  const latest = await detail(s, alert.target)
  assert.ok(latest.canApply && latest.missingIn && !latest.missingOut)
  assert.equal((await s('mobile/home')).punch.kind, 'in')
  const prior = await ask(m, '林晓雨前天缺卡')
  assert.equal(prior.items[0].pending.length, 1)
  assert.equal(prior.items[0].canNotify, false)
  const info = await a('mobile/request?id=' + prior.items[0].pending[0].id)
  assert.equal(info.person.id, items[0].employeeId)
  assert.equal(info.correction.date, prior.items[0].date)
})
