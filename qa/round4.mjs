import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../server/index.js'
import { connect, day, now } from '../server/db.js'

import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { rehearse } from '../server/storage.js'
async function fixture(t, file = ':memory:', root) {
  const db = connect(file, true)
  const orig = process.env.QH_BACKUP_DIR
  let server
  try {
    if (root) process.env.QH_BACKUP_DIR = root
    server = createApp(db).listen(0, '127.0.0.1')
  } finally {
    if (orig === undefined) delete process.env.QH_BACKUP_DIR
    else process.env.QH_BACKUP_DIR = orig
  }
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  })
  const base = 'http://127.0.0.1:' + server.address().port + '/api/'
  async function client(role) {
    let cookie = '',
      identity = ''
    async function request(path, body, status = 200) {
      const response = await fetch(base + path, {
        method: body ? 'POST' : 'GET',
        headers: { cookie, 'X-QH-Context': identity, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const result = await response.json()
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
      identity = response.headers.get('X-QH-Context') || identity
      if (status === null) return response.status
      assert.equal(response.status, status, path + ' ' + (result.error || ''))
      return result
    }
    if (role) await request('login', { username: role, password: 'Qinghe2026!' })
    return Object.assign(request, {
      profile: async (id = 'e12') => (await request('profile?id=' + id)).employee,
      save: (key, row, status) => request('save', { key, row }, status),
      state: () => request('state'),
      pay: (id) => request('payroll/item?id=' + id),
      closing: (month) => request('closing?month=' + month),
      settings: async () => (await request('workspace?page=' + encodeURIComponent('企业设置'))).settings,
    })
  }
  const a = await client('admin'),
    s = await client('staff'),
    m = await client('manager')
  return { a, s, m, client }
}
const today = now().slice(0, 10),
  month = today.slice(0, 7),
  before = day(month + '-01', -1).slice(0, 7),
  future = day(today, 62),
  later = future.slice(0, 7),
  employeeId = 'e12'
async function grant(a) {
  const body = {
    employeeIds: [employeeId],
    title: '年假',
    detail: '年度分配',
    due: day(today, 100),
    amount: 5,
  }
  const { token } = await a('leave/preview', body)
  await a('leave/grant', { ...body, token })
  return (await a('balances?employeeId=' + employeeId)).balances.find((x) => x.title === '年假').id
}
const attendance = async (a, date = future) =>
  (await a.state()).attendance.find((x) => x.employeeId === employeeId && x.date === date)
const calendar = (s, leavePart = 'first', date = future) =>
  s('leave/calendar?' + new URLSearchParams({ employeeId, leavePart, startDate: date, endDate: date }))
async function half(s, leavePart = 'first', date = future, extra = {}) {
  const { token } = await calendar(s, leavePart, date)
  return (
    await s.save('requests', {
      type: '请假',
      employeeId,
      startDate: date,
      endDate: date,
      leavePart,
      calendarToken: token,
      reason: '半班核对',
      ...extra,
    })
  ).id
}
const decide = (c, id, status = 200) => c('decide', { id, approve: true, comment: '已核对' }, status)
const ref = (a, month = later) => a('payroll/reference?employeeId=' + employeeId + '&month=' + month)
const plan = (a, date = future, shiftId = 'day') => a.save('attendance', { employeeId, date, shiftId })
test('F01 前半班年假在请假余额、月结和工资核对参考应同为半天', async (t) => {
  const { a, m, s } = await fixture(t)
  const leaveId = await grant(a)
  await decide(m, await half(s, 'first', future, { leaveId }))
  assert.equal((await a.closing(later)).people.find((x) => x.id === employeeId).leave, 0.5)
  assert.equal((await s('balances')).balances.find((x) => x.id === leaveId).used, 0.5)
  assert.equal((await ref(a)).leave, 0.5)
})
test('F02 先批未来半班年假再办更早的离职，须提示销假', async (t) => {
  const { a, m, s } = await fixture(t)
  await decide(m, await half(s, 'last', future, { leaveId: await grant(a) }))
  const { id } = await s.save('requests', {
    employeeId,
    type: '离职',
    reason: '提前交接',
    startDate: day(future, -2),
  })
  await decide(a, id, 409)
})
test('F03 跨日夜班后半班请假且前半班已经打卡，销假不能清除真实打卡', async (t) => {
  const { a, m, s } = await fixture(t)
  await plan(a, future, 'night')
  const id = await half(s, 'last')
  await decide(m, id)
  await a.save('attendance', {
    ...(await attendance(a)),
    inTime: '20:00',
    outTime: '00:00',
    outNextDay: true,
    correctionReason: '实际出勤确认',
  })
  const r = await attendance(a)
  assert.equal(r.workMinutes, 240)
  await a('cancel', { id, reason: '撤销半班申请' })
  const x = await attendance(a)
  assert.equal(x.inTime, '20:00')
  assert.equal(x.outTime, '00:00')
  assert.equal(x.outDay, 1)
  assert.ok(!x.leavePart)
})
test('F04 0.5 天规则正好命中，初审后更改新规则，原单仍需两个不同审批人', async (t) => {
  const { a, m, s } = await fixture(t)
  const rules = [{ type: '请假', minimum: 0.5, departmentId: '', route: 'double' }]
  await a('settings', { ...(await a.settings()), rules })
  const id = await half(s)
  await decide(m, id)
  await a('settings', { ...(await a.settings()), rules: [] })
  await decide(m, id, 403)
  assert.ok(!(await attendance(a))?.leavePart)
  await decide(a, id)
  assert.equal((await attendance(a)).leavePart, 'first')
})
const newHire = (a, hireDate = future, code = 'QA-NEW') =>
  a.save('employees', {
    code,
    name: '档案隔离验收',
    position: '技师',
    hireDate,
    salary: 6000,
    department: '生产部',
  })
import { randomUUID } from 'node:crypto'
const path = 'accounts/invitations'
const preview = (a, employeeIds) => a(path + '/preview', { employeeIds, validHours: 24 })
const issue = (a, employeeIds, token, status) =>
  a(path + '/issue', { employeeIds, validHours: 24, token }, status)
const invite = async (a, ids) => issue(a, ids, (await preview(a, ids)).token)
const activate = (c, { username, activationCode }, password, status) =>
  c('activate', { username, activationCode, password }, status)
const randomPass = () => randomUUID().slice(0, 16) + 'Qh2!'
test('F05 同一批次多人仅在职且未开户人员可获邀，重复点击签发和并发激活各仅一次成功', async (t) => {
  const { a, client, s, m } = await fixture(t)
  const person = (await newHire(a, today)).id
  const ids = [employeeId, person, (await newHire(a, future, 'QA-PRE')).id]
  await m(path, undefined, 403)
  await s(path, undefined, 403)
  const { token, selected, skipped } = await preview(a, ids)
  assert.deepEqual(
    selected.map((x) => x.employeeId),
    [person],
  )
  assert.equal(skipped.length, 2)
  const b = await client('admin')
  const outcomes = await Promise.all([a, b].map((c) => issue(c, ids, token, null)))
  assert.deepEqual(outcomes.sort(), [200, 409])
  const { id } = (await a(path)).rows[0]
  await a(path + '/revoke', { id })
  const [r] = (await invite(a, [person])).invitations
  const password = randomPass()
  const guests = await Promise.all([client(), client()])
  const results = await Promise.all(guests.map((g) => activate(g, r, password, null)))
  assert.deepEqual(results.sort(), [200, 400])
  assert.ok(!JSON.stringify(await a(path)).includes(r.activationCode))
  for (const g of guests) await g('login', { username: r.username, password })
  const user = (await guests[0].state()).user
  assert.equal(user.employeeId, person)
  assert.equal(user.role, 'staff')
  await guests[0]('sessions/close', { others: true })
  await guests[1]('state', undefined, 401)
  assert.equal((await guests[0]('sessions')).rows.length, 1)
})
test('F06 签发者降级再恢复后，之前的未使用邀请不得自动复活', async (t) => {
  const { a, client } = await fixture(t)
  const ids = [(await newHire(a, today)).id]
  const change = (role) => a('manageAccount', { username: 'manager', role })
  await change('admin')
  const [r] = (await invite(await client('manager'), ids)).invitations
  await change('staff')
  await change('admin')
  await activate(await client(), r, randomPass(), 400)
  assert.equal((await preview(a, ids)).selected.length, 1)
})
test('F07 在线备份只撤销副本里的未使用邀请，主库原邀请仍能正常激活', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qh-r4-'))
  try {
    const root = join(dir, 'backups')
    const { a, client } = await fixture(t, join(dir, 'source.db'), root)
    const ids = [(await newHire(a, today)).id]
    const [r] = (await invite(a, ids)).invitations
    const { name } = await a('storage/snapshot', {})
    const b = (await a('storage')).backups.find((x) => x.name === name)
    const copy = await rehearse(join(root, readdirSync(root)[0], name), b.checksum)
    const restored = await fixture(t, copy, join(dir, 'side'))
    assert.equal((await restored.a(path)).rows[0].result, '副本撤销')
    await restored.a(path + '/preview', { employeeIds: ids, validHours: 24 }, 403)
    await activate(await client(), r, randomPass())
    assert.equal((await a(path)).rows[0].result, '已激活')
  } finally {
    t.after(() => rmSync(dir, { recursive: true, force: true }))
  }
})
const publish = async (a) => {
  const departmentIds = [(await a.state()).departments.find((x) => x.name === '生产部').id]
  const d = await a('policies/draft', {
    title: '轮岗交接确认',
    category: '日常协作',
    summary: '交接核对',
    content: '交接时请核对领用清单及当班移交记录。',
    audience: 'departments',
    departmentIds,
    effectiveOn: today,
  })
  return a('policies/publish', { ...d, confirmed: true })
}
test('F08 制度先发布再邀请员工，激活后可确认，员工转出后回执归档', async (t) => {
  const { a, client } = await fixture(t)
  const { id } = await newHire(a, today)
  const doc = await publish(a)
  const readers = () => a('policies/readers?id=' + doc.id)
  const prior = await readers()
  const [r] = (await invite(a, [id])).invitations
  const password = randomPass(),
    g = await client()
  await activate(g, r, password)
  await g('login', { username: r.username, password })
  assert.equal((await readers()).reachable, prior.reachable + 1)
  await g('policies/acknowledge', { ...doc, confirmed: true })
  assert.equal((await readers()).confirmed, prior.confirmed + 1)
  await a.save('employees', { ...(await a.profile(id)), department: '研发部' })
  assert.equal((await readers()).prior, prior.prior + 1)
  await g('policies/detail?id=' + doc.id, undefined, 404)
})
test('F09 半班审批自动补默认班前，不能和前一日跨夜排班重叠', async (t) => {
  const { a, m, s } = await fixture(t)
  const { id } = await a.save('shifts', { name: '支援班', start: '21:00', end: '10:00', breakMinutes: 60 })
  await plan(a, day(future, -1), id)
  const form = await half(s, 'last')
  await decide(m, form, 409)
  assert.ok(!(await attendance(a)))
})
test('F10 只有半天调休余额时两个登录窗口同时申请不同日，共占用半天', async (t) => {
  const { a, s, client } = await fixture(t)
  const b = {
    employeeIds: [employeeId],
    title: '调休',
    detail: '临时授予',
    due: day(today, 100),
    amount: 0.5,
  }
  const p = await a('leave/preview', b)
  await a('leave/grant', { ...b, token: p.token })
  const leaveId = (await s('balances')).balances.find((x) => x.title === '调休' && x.due === b.due).id
  const sessions = [s, await client('staff')]
  const result = await Promise.allSettled(
    sessions.map((c, i) => half(c, i ? 'first' : 'last', day(future, i), { leaveId })),
  )
  assert.equal(result.filter((x) => x.status === 'fulfilled').length, 1)
  const failed = result.find((x) => x.status === 'rejected')
  assert.equal(failed.reason.actual, 409)
  assert.equal((await s('balances')).balances.find((x) => x.id === leaveId).available, 0)
})
const bodyPay = (bonus = '398.05') => ({
  month: later,
  sheet: [
    ['工号', '工资月份', '奖金'],
    ['QH0012', later, bonus],
    ['QH0013', later, '59.99'],
  ],
})
const prePay = (a, body) => a('payroll/import/preview', body)
const commitPay = (a, body, { token }, status) =>
  a('payroll/import/commit', { ...body, token, acknowledge: true, reason: '逐项核对通过' }, status)
test('F11 工资导入预检后员工提前离职，原批整批中止，其他人不会生成草稿', async (t) => {
  const { a, s } = await fixture(t)
  const rows = bodyPay()
  const preview = await prePay(a, rows)
  assert.ok(preview.token)
  const { id } = await s.save('requests', {
    employeeId,
    type: '离职',
    reason: '薪酬预检后变动',
    startDate: day(today, 7),
  })
  await decide(a, id)
  await commitPay(a, rows, preview, 409)
  assert.ok(!(await a.state()).payroll.some((x) => x.month === later))
})
test('F12 已导入两人的工资由不同管理员同时发布一批，员工只能收到一版并与明细一致', async (t) => {
  const { a, s, client } = await fixture(t)
  await a('manageAccount', { username: 'manager', role: 'admin' })
  await a('settings', { ...(await a.settings()), dualPay: true })
  const b = await client('manager'),
    c = await client('manager')
  const rows = bodyPay()
  const { id: importId } = await commitPay(a, rows, await prePay(a, rows))
  const info = 'payroll/import/batch?id=' + importId
  const plan = { ids: (await b(info)).ready, importId }
  assert.equal(plan.ids.length, 2)
  await s(info, undefined, 403)
  await a('payroll/preview', plan, 409)
  const checks = await Promise.all([b, c].map((x) => x('payroll/preview', plan)))
  const codes = await Promise.all(
    [b, c].map((x, i) =>
      x('payroll/publish', { ...plan, token: checks[i].token, reason: '账务已核对' }, null),
    ),
  )
  assert.deepEqual(codes.sort(), [200, 409])
  const slips = (await s.state()).payroll.filter((x) => x.month === later)
  assert.equal(slips.length, 1)
  const slip = await s.pay(slips[0].id)
  assert.equal(slip.issue, 1)
  assert.equal(slip.published.bonus, 398.05)
})
const claim = (prefix = 'QHFOUR') => ({
  title: '团队驻点报销',
  detail: '外出安排',
  items: [
    {
      category: '差旅交通',
      spent: day(today, -1),
      proof: '发票',
      receipt: prefix + 'A1',
      note: '区间费用',
      amount: '0.01',
    },
    {
      category: '餐饮',
      spent: today,
      proof: '发票',
      receipt: prefix + 'B1',
      note: '工作餐',
      amount: '54.30',
    },
  ],
})
const token = ({ id, version }) => ({ id, version })
const approve = (c, r) => c('expenses/approve', { ...token(r), confirmed: true, note: '票据已核对' })
const payment = (c, r, reference, status) =>
  c(
    'expenses/pay',
    { ...token(r), reference, amount: '54.31', method: '银行转账', paidOn: today, confirmed: true },
    status,
  )
test('F13 发生日期与报销类别需命中同一行，匹配后导出整单；付款登记不能改变工资', async (t) => {
  const { a, s } = await fixture(t)
  const old = (await s.state()).payroll
  const r = await s('expenses/submit', claim())
  const criteria = { basis: '发生日', category: '差旅交通', employeeId, start: today, end: today }
  assert.equal((await a('list/expenses?' + new URLSearchParams(criteria))).total, 0)
  const file = await a('expenses/export', { filters: { ...criteria, category: '餐饮' } })
  assert.equal(file.rows.length, 2)
  await payment(a, await approve(a, r), 'F13-BANK')
  assert.deepEqual((await s.state()).payroll, old)
})
test('F14 管理员本人报销单已通过待支付，此时降级唯一可支付人应被阻止', async (t) => {
  const { a, client } = await fixture(t)
  await a('manageAccount', { username: 'manager', role: 'admin' })
  const b = await client('manager')
  const r = await a('expenses/submit', claim())
  await approve(b, r)
  await a('manageAccount', { username: 'manager', role: 'staff' }, 409)
})
test('F15 两笔费用并发登记相同流水，只有一笔能登记成功', async (t) => {
  const { a, m, s, client } = await fixture(t)
  const b = await client('admin')
  const x = await approve(a, await s('expenses/submit', claim('A001')))
  const y = await approve(b, await m('expenses/submit', claim('B001')))
  const codes = await Promise.all([payment(a, x, 'F15-BANK', null), payment(b, y, 'F15-BANK', null)])
  assert.deepEqual(codes.sort(), [200, 409])
  const details = await Promise.all([x, y].map((r) => a('expenses/detail?id=' + r.id)))
  assert.equal(details.filter((x) => x.row.status === '已支付').length, 1)
  assert.equal(details.filter((x) => x.row.status === '待支付').length, 1)
})
const spec = {
  name: '线边物料申请',
  title: '物料型号',
  stages: '待申领/已完成',
  access: 'service',
  extra: [
    { type: 'choice', label: '规格', options: ['大', '小'] },
    { type: 'count', label: '数量' },
  ],
}
const application = (app) => ({
  app,
  employeeId,
  title: '专用周转箱',
  due: today,
  field0: '小',
  field1: 1,
  appVersion: 1,
})
test('F16 修改自建应用为新版后旧表单无法提交，原字段仍能核对，新增字段需按新版规则填写', async (t) => {
  const { a, s } = await fixture(t)
  const v1 = await a('designer', spec)
  const original = application(v1.id)
  await s('record', original)
  const config = {
    ...spec,
    id: v1.id,
    version: v1.version,
    mode: 'configure',
    extra: [...spec.extra, { type: 'money', label: '预算' }],
  }
  await a('designer', config)
  await s('record', { ...original, title: '重复' }, 409)
  const {
    items: [x],
  } = await a('list/apps?app=' + v1.id)
  assert.equal(x.field0, '小')
  assert.equal(x.field1, 1)
  const edit = { ...x, appVersion: 2, status: '已完成' }
  await a('record', edit, 400)
  await a('record', { ...edit, field2: '0.00' })
  const old = (await a('designer?app=' + v1.id + '&version=1')).definition
  assert.equal(old.extra.length, 2)
  const latest = (await s('list/apps?app=' + v1.id)).items[0]
  assert.equal(latest.field2, 0)
  assert.equal(latest.status, '已完成')
})
test('F17 两个管理员并发修改应用配置，不能覆盖先保存的新版本', async (t) => {
  const { a, client } = await fixture(t)
  const { id, version } = await a('designer', spec)
  const b = await client('admin')
  const codes = await Promise.all(
    [a, b].map((c, i) => c('designer', { ...spec, id, version, mode: 'configure', lead: 12 + i }, null)),
  )
  assert.deepEqual(codes.sort(), [200, 409])
  const { history } = await a('designer?app=' + id)
  assert.equal(history.length, 2)
})
test('F18 自建字段不能和表单固定字段跟进日期重名，避免录入与导出混淆', async (t) => {
  const { a } = await fixture(t)
  await a('designer', { ...spec, extra: [{ type: 'date', label: '跟进日期' }] }, 400)
})
test('F19 自建字段不能与说明栏重名', async (t) => {
  const { a } = await fixture(t)
  await a('designer', { ...spec, detail: '物料型号' }, 400)
})
const report = (c, month = before) => c('workforce/month?month=' + month)
test('F20 主管趋势报表在部门更名后可以看原部门人数，不应混入同名新部门人员和薪资', async (t) => {
  const { a, m } = await fixture(t)
  const d = (await a.state()).departments.find((x) => x.name === '生产部')
  const closing = await a.closing(before)
  await a('closing', {
    month: before,
    token: closing.token,
    lock: true,
    acknowledge: true,
    reason: '冻结部门归属',
  })
  const baseline = await report(m)
  await a('organization', { ...d, name: '生产二部' })
  await a('organization', { name: '生产部' })
  await newHire(a, before + '-01', 'QA-TRANSFER')
  const fresh = await report(m)
  assert.equal(fresh.rows.length, 1)
  assert.equal(fresh.rows[0].departmentId, d.id)
  assert.equal(fresh.rows[0].head, baseline.rows[0].head)
  assert.ok(!('netFen' in fresh.rows[0]))
})
test('F21 已批后半班假在工作台、主管月报和管理员报表均体现半天差额', async (t) => {
  const { a, m, s } = await fixture(t)
  const owner = (await a.state()).departments.find((x) => x.name === '生产部').id
  const read = async (c) => (await report(c, month)).rows.find((x) => x.departmentId === owner).leave
  const old = (await a.state()).requests.find(
    (x) => x.type === '加班' && x.employeeId === employeeId && x.startDate === today && x.status === '已通过',
  )
  if (old) await a('cancel', { id: old.id, reason: '验收前取消演示加班' })
  const home = async () => (await s('workspace')).stats.today.leave
  const was = await read(a),
    team = await read(m),
    personal = await home()
  await decide(m, await half(s, 'last', today))
  assert.equal(await home(), personal + 0.5)
  assert.equal(await read(a), was + 0.5)
  assert.equal(await read(m), team + 0.5)
  assert.equal(
    (await ref(a, month)).leave,
    (await a.closing(month)).people.find((x) => x.id === employeeId).leave,
  )
})
async function provision(a, client, hireDate = day(today, -6)) {
  const { id } = await newHire(a, hireDate)
  const [r] = (await invite(a, [id])).invitations
  const password = randomPass(),
    g = await client()
  await activate(g, r, password)
  await g('login', { username: r.username, password })
  return { id, g }
}
test('F22 员工已有待核实差旅明细，改入职日不能让报销发生日落在入职前', async (t) => {
  const { a, client } = await fixture(t)
  const { id, g } = await provision(a, client)
  const r = await g('expenses/submit', claim('QADATE'))
  const status = await a.save('employees', { ...(await a.profile(id)), hireDate: today }, null)
  if (status === 409) return
  assert.equal(status, 200)
  await a('expenses/approve', { ...token(r), confirmed: true, note: '核对差旅费用' }, 409)
})
test('F23 已支付报销单的发生日晚于补办的离职日期，不能直接通过补办', async (t) => {
  const { a, client } = await fixture(t)
  const { g, id } = await provision(a, client)
  const r = await g('expenses/submit', claim('QAEXIT'))
  await payment(a, await approve(a, r), 'QA-EXIT-PAID')
  const leaving = await g.save('requests', {
    employeeId: id,
    type: '离职',
    startDate: day(today, -3),
    reason: '补办离职手续',
  })
  await decide(a, leaving.id, 409)
})
test('F24 人事更名后先前未交付的邀请自动作废，签发新邀请可使用', async (t) => {
  const { a, client } = await fixture(t)
  const { id } = await newHire(a, today)
  const [r] = (await invite(a, [id])).invitations
  await a.save('employees', { ...(await a.profile(id)), name: '更名验收' })
  const g = await client(),
    password = randomPass()
  await activate(g, r, password, 400)
  const [fresh] = (await invite(a, [id])).invitations
  await activate(g, fresh, password)
  await g('login', { username: fresh.username, password })
  assert.equal((await g.state()).user.name, '更名验收')
})
test('F25 邀请到期前最后一秒可用，达到有效期结束瞬间即失效', async (t) => {
  const { a, client } = await fixture(t)
  const { id } = await newHire(a, today)
  const other = (await newHire(a, today, 'QA-02')).id
  const { expires, invitations } = await invite(a, [id, other])
  t.mock.timers.enable({ apis: ['Date'], now: expires - 1000 })
  await activate(await client(), invitations[0], randomPass())
  t.mock.timers.tick(1000)
  await activate(await client(), invitations[1], randomPass(), 400)
  const fresh = await client('admin')
  assert.equal((await preview(fresh, [id, other])).selected.length, 1)
})
const route = (s, amount) => s('route-preview?' + new URLSearchParams({ employeeId, type: '加班', amount }))
test('F26 审批试算临界值 2.50 小时，条件更新后旧试算不得送审', async (t) => {
  const { a, s } = await fixture(t)
  const rules = [{ type: '加班', departmentId: '', minimum: 2.5, route: 'double' }]
  await a('settings', { ...(await a.settings()), rules })
  const p = await route(s, '2.50')
  assert.equal(p.route, 'double')
  assert.equal((await route(s, '2.49')).route, 'either')
  await a('settings', { ...(await a.settings()), rules: [] })
  const row = { employeeId, type: '加班', startDate: future, hours: 2.5, reason: '临界条件验收' }
  await s.save('requests', { ...row, routeToken: p.routeToken }, 409)
  const { id } = await s.save('requests', { ...row, routeToken: (await route(s, '2.50')).routeToken })
  assert.equal((await s('request?id=' + id)).request.route, 'either')
})
test('F27 前半班假使用特殊分段分钟数，考勤核算与销假前后在岗分钟一致', async (t) => {
  const { a, m, s } = await fixture(t)
  const { id } = await a.save('shifts', {
    name: '三小时分段班',
    start: '07:00',
    end: '16:00',
    breakMinutes: 60,
    firstMinutes: 180,
  })
  await plan(a, future, id)
  const c = await calendar(s)
  assert.equal(c.minutes, 180)
  const req = await half(s)
  await decide(m, req)
  await a.save('attendance', {
    ...(await attendance(a)),
    inTime: '11:00',
    outTime: '16:00',
    correctionReason: '按实际出勤录入',
  })
  assert.equal((await attendance(a)).workMinutes, 300)
  await a('cancel', { id: req, reason: '撤销后保留实际打卡' })
  assert.equal((await attendance(a)).workMinutes, 300)
})
test('F28 跨月奇数分钟夜班，前半班假和次月凌晨出勤须按开班月合计', async (t) => {
  const { a, m, s } = await fixture(t)
  const date = day(later + '-01', -1),
    startMonth = date.slice(0, 7)
  const { id } = await a.save('shifts', {
    name: '月末交接班',
    start: '20:00',
    end: '05:01',
    breakMinutes: 60,
  })
  await plan(a, date, id)
  const c = await calendar(s, 'first', date)
  assert.equal(c.minutes, 240)
  await decide(m, await half(s, 'first', date))
  await a.save('attendance', {
    ...(await attendance(a, date)),
    inTime: '01:00',
    outTime: '05:01',
    inNextDay: true,
    outNextDay: true,
    correctionReason: '开班次日补录',
  })
  const line = (await a.closing(startMonth)).people.find((x) => x.id === employeeId)
  assert.equal(line.leave, 0.5)
  assert.equal(line.minutes, 241)
  assert.equal((await a.closing(later)).people.find((x) => x.id === employeeId).minutes, 0)
  assert.equal((await attendance(a, date)).flags.length, 0)
})
test('F29 员工两个窗口同时申请半班假和同日加班，不允许二者均占用', async (t) => {
  const { s, client, a } = await fixture(t)
  const second = await client('staff')
  const { token } = await calendar(s)
  const save = (c, row) =>
    c.save('requests', { employeeId, reason: '班次变更', startDate: future, ...row }, null)
  const codes = await Promise.all([
    save(s, { type: '请假', leavePart: 'first', endDate: future, calendarToken: token }),
    save(second, { type: '加班', hours: 2 }),
  ])
  assert.deepEqual(codes.sort(), [200, 409])
  const pending = (await a.state()).requests.filter(
    (x) => x.employeeId === employeeId && x.startDate === future && x.status === '待审批',
  )
  assert.equal(pending.length, 1)
})
test('F30 一次性签发三名员工，一人激活后撤回整批不影响已开通者，余下两人可另行签发', async (t) => {
  const { a, client } = await fixture(t)
  const ids = []
  for (let i = 0; i < 3; i++) ids.push((await newHire(a, today, 'QA-V' + i)).id)
  const {
    batch,
    invitations: [first, ...rest],
  } = await invite(a, ids)
  const pass = randomPass(),
    g = await client()
  await activate(g, first, pass)
  assert.equal((await a(path + '/revoke', { batch })).count, 2)
  await g('login', { username: first.username, password: pass })
  assert.equal((await g.state()).user.employeeId, first.employeeId)
  for (const pending of rest) await activate(await client(), pending, randomPass(), 400)
  assert.equal((await invite(a, ids)).invitations.length, 2)
})
test('F31 重导只更改一名员工的奖金，原批发布计划失效，两批分别准确核薪', async (t) => {
  const { a, s } = await fixture(t)
  const first = bodyPay('1.01'),
    second = bodyPay('0.01')
  const commit = async (b) => (await commitPay(a, b, await prePay(a, b))).id
  const info = (id) => a('payroll/import/batch?id=' + id)
  const importId = await commit(first)
  const old = { importId, ids: (await info(importId)).ready }
  const before = await a('payroll/preview', old)
  const preview = await prePay(a, second)
  await commitPay(a, second, preview, 400)
  const fresh = (await commitPay(a, { ...second, replace: true }, await prePay(a, second))).id
  await a('payroll/publish', { ...old, token: before.token, reason: '核验旧批次' }, 409)
  for (const id of [importId, fresh]) {
    const plan = { importId: id, ids: (await info(id)).ready }
    assert.equal(plan.ids.length, 1)
    const { token } = await a('payroll/preview', plan)
    await a('payroll/publish', { ...plan, token, reason: '核验剩余数据' })
  }
  const x = (await s.state()).payroll.filter((x) => x.month === later)
  assert.equal(x.length, 1)
  assert.equal((await s.pay(x[0].id)).published.bonus, 0.01)
})
test('F32 制度适用范围跟随部门本身，更名后新建的同名部门不能签收原制度', async (t) => {
  const { a, s } = await fixture(t)
  const d = (await a.state()).departments.find((x) => x.name === '生产部')
  const doc = await publish(a)
  await a('organization', { ...d, name: '专用加工部' })
  await a('organization', { name: '生产部' })
  await s('policies/detail?id=' + doc.id)
  await a.save('employees', { ...(await a.profile()), department: '生产部' })
  await s('policies/detail?id=' + doc.id, undefined, 404)
  const status = await s('policies/acknowledge', { ...doc, confirmed: true }, null)
  assert.ok([403, 404, 409].includes(status))
})
test('F33 员工报销流水更正与另一张报销单使用同号并发，只能占用一次', async (t) => {
  const { a, m, s, client } = await fixture(t)
  const b = await client('admin')
  const x = await payment(a, await approve(a, await s('expenses/submit', claim('R3301'))), 'R33-OLD')
  const y = await approve(b, await m('expenses/submit', claim('R3302')))
  const fix = {
    ...token(x),
    confirmed: true,
    original: 'R33-OLD',
    reference: 'R33-NEW',
    reason: '核对付款单号',
  }
  const codes = await Promise.all([a('expenses/correct', fix, null), payment(b, y, 'r33 new', null)])
  assert.deepEqual(codes.sort(), [200, 409])
  const payments = (await a('expenses/detail?id=' + x.id)).payments
  assert.equal(payments.length, codes[0] === 200 ? 2 : 1)
})
test('F34 两份工资草稿导入预检十分钟整失效，不得生成任何工资单', async (t) => {
  const { a } = await fixture(t)
  const body = bodyPay()
  const preview = await prePay(a, body)
  t.mock.timers.enable({ apis: ['Date'], now: preview.expires })
  await commitPay(a, body, preview, 409)
  assert.equal((await a.state()).payroll.filter((x) => x.month === later).length, 0)
})
test('F35 旧部门更名再复用原名，两位上月实到人员分别补录，不能在月报合成同一部门', async (t) => {
  const { a } = await fixture(t)
  const d = (await a.state()).departments.find((x) => x.name === '生产部')
  const old = await newHire(a, before + '-01', 'QA-OLD')
  await a('organization', { ...d, name: '精工部' })
  await a('organization', { name: '生产部' })
  const fresh = await newHire(a, before + '-01', 'QA-NEW')
  const people = (await a.closing(before)).people
  const previous = people.find((x) => x.id === old.id)
  const next = people.find((x) => x.id === fresh.id)
  assert.notEqual(previous.departmentId, next.departmentId)
  const app = (await a('workspace?' + new URLSearchParams({ page: '人力报表', month: before }))).report.rows
  const trend = (await report(a)).rows
  assert.equal(app.length, trend.length, '同月份的月报和趋势部门数不一致')
  const expected = trend.find((x) => x.departmentId === next.departmentId)
  assert.equal(expected.head, 1)
  assert.equal(app.find((x) => x.id === '生产部').head, 1, '名称复用后原部门员工被计入了新部门')
  assert.equal(next.department, '生产部', '新部门员工错误归集至另一部门更名后的名称')
  assert.equal(new Set(app.map((x) => x.id)).size, app.length, '同名月度行必须可辨别')
})
