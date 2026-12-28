import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from '../tests/fixture.mjs'
import { day, now } from '../server/db.js'
import { QingheClient } from '../sdk/index.js'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { rehearse } from '../server/storage.js'
process.env.QH_STAGE = '1'
const today = now().slice(0, 10),
  month = today.slice(0, 7)
const prior = day(month + '-01', -1).slice(0, 7),
  next = day(month + '-01', 32).slice(0, 7)
const employeeId = 'e12'
const setup = async (t) => {
  const f = await fixture(t)
  return { ...f, ...(await f.roles()) }
}
const profile = async (a, id = employeeId) => (await a('profile?id=' + id)).employee
const hire = (a, code = 'FIVE-01', hireDate = day(today, -65), shiftId = 'day') =>
  a.save('employees', {
    code,
    name: '临时核验员工',
    hireDate,
    department: '生产部',
    position: '操作员',
    salary: 6500,
    shiftId,
  })
const closing = (a, month = prior) => a('closing?month=' + month)
const lock = (a, p, status) =>
  a(
    'closing',
    { month: p.month, token: p.token, lock: true, acknowledge: true, reason: '核对上月账务' },
    status,
  )
const pass = (c, r, status) => c('decide', { id: r.id, approve: true, comment: '已经核对' }, status)
const board = (a, month) => a('benefits/board?month=' + month)
async function benefits(a, period = month, ids = [employeeId]) {
  const { id } = await a('benefits/plan', {
    action: 'create',
    name: '五轮模拟方案',
    location: '业务核对',
    effective: prior,
    items: [{ label: '自设险种', kind: '社保', ownRate: '1.5', companyRate: '2.5' }],
    reason: '核定示例',
  })
  const form = (action, extra = {}) => ({
    action,
    month: period,
    employeeIds: ids,
    ...(action === '增员' ? { planId: id, socialBase: '1500', fundBase: '0' } : {}),
    ...extra,
  })
  const preview = (action, extra) => a('benefits/preview', form(action, extra))
  async function run(action, extra = {}) {
    const p = await preview(action, extra)
    assert.ok(p.token, action + ' ' + (p.rows[0]?.error || ''))
    return a('benefits/commit', {
      ...form(action, extra),
      token: p.token,
      acknowledge: true,
      confirmRisk: true,
      reason: '核实当月逐项登记',
    })
  }
  const item = async (id = ids[0]) => (await board(a, period)).roster.find((x) => x.id === id)
  await run('增员')
  return { id, run, form, preview, item }
}
async function piece(a, client, who = employeeId, date = today, reference = 'R5-001', unit = '件') {
  const { id, rateId } = await a('piecework/operation', {
    action: 'create',
    project: '五轮测试',
    process: '复查',
    unit,
    price: '3.25',
    effective: date,
    reason: '确认工序',
  })
  const form = {
    employeeId: who,
    due: date,
    operationId: id,
    rateId,
    quantity: 12,
    rejected: 0,
    reference,
    detail: '逐件复点',
  }
  const row = await client('piecework/submit', form)
  return { form, row }
}
const approvePiece = (c, row, status) =>
  c('piecework/decide', { id: row.id, version: row.version, action: 'approve', comment: '实际核对' }, status)
test('G01 提前公开下月福利后发起本月离职，不能留下任职期外不可更正的公开账单', async (t) => {
  const { a, s } = await setup(t)
  const b = await benefits(a, next)
  await b.run('登记')
  await b.run('公开')
  assert.equal((await b.item()).status, '已公开')
  const leaving = await s.submit({
    type: '离职',
    employeeId,
    startDate: day(next + '-01', -1),
    reason: '临时提前',
  })
  const result = await pass(a, leaving, null)
  if (result.status === 409) return
  assert.equal(result.status, 200)
  const bill = await b.item()
  const fix = await b.preview('更正')
  assert.ok(
    bill.eligible || bill.status !== '已公开' || !fix.summary.errors,
    '账单仍已公开，' + fix.rows[0].error,
  )
})
test('G02 管理员将入职日期更正到本月，不能令已公开的上月福利无从更正', async (t) => {
  const { a } = await setup(t)
  const { id } = await hire(a)
  const b = await benefits(a, prior, [id])
  await b.run('登记')
  await b.run('公开')
  const res = await a.save('employees', { ...(await profile(a, id)), hireDate: today }, null)
  if (res.status === 409) return
  assert.equal(res.status, 200)
  const x = await b.item(),
    fix = await b.preview('更正')
  assert.ok(
    x.status !== '已公开' || x.eligible || !fix.summary.errors,
    '调整入职后福利仍为已公开，但不能处理',
  )
})
test('G03 管理员打开月结预览后，另一人新增了该月未公开福利草稿，原预览不应直接锁月', async (t) => {
  const { a, login } = await setup(t)
  const b = await benefits(await login(), prior)
  const p = await closing(a)
  assert.deepEqual(p.blockers, [])
  await b.run('登记')
  assert.equal((await b.item()).status, '待公开')
  await lock(a, p, 409)
})
test('G04 月结预览后补交上月已核对计件，原预览不可静默封存未入薪工单', async (t) => {
  const { a, m, s } = await setup(t)
  const p = await closing(a)
  assert.deepEqual(p.blockers, [])
  const { row } = await piece(a, s, employeeId, prior + '-18')
  await approvePiece(m, row)
  await lock(a, p, 409)
})
test('G05 已公开对账且无待处理计件时可正常月结', async (t) => {
  const { a } = await setup(t)
  const b = await benefits(a, prior)
  await b.run('登记')
  await b.run('公开')
  await b.run('对账', { outcome: '已核实' })
  const p = await closing(a)
  await lock(a, p)
  assert.equal((await closing(a)).locked, true)
})
async function key(a, root, scopes = ['attendance:import'], username = 'admin', appIds) {
  const r = await a('keys', { name: '临时业务核对', scopes, username, appIds, expires: day(today, 2) })
  return new QingheClient({ baseUrl: root, token: r.token })
}
const listAttendance = async (a, id, from, to) =>
  (await a('state')).attendance
    .filter((r) => r.employeeId === id && r.date >= from && r.date <= to)
    .sort((x, y) => x.date.localeCompare(y.date))
async function late(t) {
  // Avoid treating the 00:04 exit as a future punch if run just after midnight on the first.
  if (today.endsWith('-01') && now().slice(11, 16) < '00:05')
    t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 3600000 })
  const { a, root } = await setup(t)
  const device = await key(a, root)
  const code = 'LATE-01',
    date = day(month + '-01', -1),
    following = day(date, 1)
  const { id } = await hire(a, code)
  const { id: shiftId } = await a.save('shifts', {
    name: '晚收班',
    start: '15:00',
    end: '23:55',
    breakMinutes: 45,
  })
  await a.save('attendance', { employeeId: id, shiftId, date })
  const incoming = { code, kind: 'IN', stamp: date + ' 15:00:02' },
    outgoing = { code, kind: 'OUT', stamp: following + ' 00:04:30' }
  const entries = () => listAttendance(a, id, date, following)
  return { a, device, id, date, following, incoming, outgoing, entries }
}
test('G06 23:55 结束的班次在次日 00:04 签退，设备批次不得静默写成两天各缺一张卡', async (t) => {
  const { device, incoming, outgoing, entries } = await late(t)
  const rows = [incoming, outgoing]
  const p = await device.previewPunches(rows)
  assert.equal(p.errorCount, 0, p.errors[0]?.message)
  await device.submitPunches(rows, p.previewId, 'G06-late-pair')
  const actual = await entries()
  assert.equal(actual.length, 1, '设备把同一个晚班拆成两条不同日期的记录')
  assert.equal(actual[0].outDay, 1)
  assert.equal(actual[0].workMinutes, 499)
})
test('G07 打卡正序与倒序文件均应保持跨午夜的单班归属', async (t) => {
  const { a, incoming, outgoing } = await late(t)
  for (const rows of [
    [outgoing, incoming],
    [incoming, outgoing],
  ]) {
    const p = await a('attendance/import/preview', { mode: 'events', rows })
    assert.equal(p.errorCount, 0, p.errors[0]?.message)
    assert.equal(p.count, 1)
    assert.equal(p.samples[0].outTime, '00:04')
  }
})
test('G08 上月末晚班已结账，单独补推次日凌晨签退不能凭空创建新月缺卡', async (t) => {
  const { a, device, incoming, outgoing, entries } = await late(t)
  const p = await device.previewPunches([incoming])
  await device.submitPunches([incoming], p.previewId, 'G08-in-only')
  await lock(a, await closing(a))
  const q = await device.previewPunches([outgoing])
  assert.ok(q.errorCount > 0 && !q.previewId, '新月收到签退时必须先核对已锁的原班次')
  assert.equal((await entries()).length, 1)
})
test('G09 文件和设备重叠采集同一夜班，文件先提交后设备的旧预检应失效，不重复算工时', async (t) => {
  const { a, root } = await setup(t)
  const code = 'NIGHT-01',
    date = day(today, -10),
    following = day(date, 1)
  const { id } = await hire(a, code, day(today, -60), 'night')
  const device = await key(a, root)
  const rows = [
    { code, kind: 'IN', stamp: date + ' 20:00:10' },
    { code, kind: 'OUT', stamp: following + ' 05:00:31' },
  ]
  const p = await device.previewPunches(rows)
  const file = { mode: 'daily', rows: [{ code, date, inTime: '20:00', outTime: '次日 05:00' }] }
  const { previewToken } = await a('attendance/import/preview', file)
  await a('attendance/import', { ...file, previewToken })
  await assert.rejects(device.submitPunches(rows, p.previewId, 'G09-original'), (e) => e.status === 409)
  const repeated = await device.previewPunches(rows)
  assert.equal(repeated.unchanged, 1)
  assert.equal(repeated.count, 0)
  const actual = await listAttendance(a, id, date, following)
  assert.equal(actual.length, 1)
  assert.equal(actual[0].outDay, 1)
})

async function payrollDraft(a, id = employeeId, period = month) {
  const existing = (await a('state')).payroll.find((x) => x.employeeId === id && x.month === period)
  if (existing) {
    assert.equal(existing.status, '草稿')
    return existing
  }
  return a.save('payroll', {
    employeeId: id,
    month: period,
    status: '草稿',
    base: 6800,
    bonus: 0,
    deduction: 0,
    components: [],
  })
}
const publish = (a, p, status) =>
  a(
    'payroll/publish',
    { ids: p.selected.map((x) => x.id), token: p.token, reason: '第五轮核对后发布' },
    status,
  )
test('G10 批量发布预览后新增已核对的计件工单，不能静默发布不含该笔计件的旧版工资', async (t) => {
  const { a, m, s } = await setup(t)
  const { id } = await payrollDraft(a)
  const { row } = await piece(a, s)
  const p = await a('payroll/preview', { ids: [id] })
  await approvePiece(m, row)
  const x = await a('payroll/reference?employeeId=' + employeeId + '&month=' + month)
  assert.ok(x.pieceValue >= 39)
  await publish(a, p, 409)
})
test('G11 已核对计件未入薪的员工，批量发布预览应提示人工核实计件差额', async (t) => {
  const { a, m, s } = await setup(t)
  const { row } = await piece(a, s)
  await approvePiece(m, row)
  const { id } = await payrollDraft(a)
  const p = await a('payroll/preview', { ids: [id] }, null)
  if (p.status === 409) return
  assert.equal(p.status, 200)
  assert.match(p.value.selected[0].warning, /计件|工单|报工/)
})

const approvalRule = (type, minimum, route, departmentId = '') => ({ type, minimum, route, departmentId })
const rules = async (a, rules) => a('settings', { ...(await a.page('企业设置')).settings, rules })
const overtime = (date, hours = 2, extra = {}) => ({
  employeeId,
  type: '加班',
  startDate: date,
  hours,
  reason: '设备复查',
  ...extra,
})
async function doubleRule(a) {
  const dept = (await a('state')).departments.find((x) => x.name === '生产部')
  await rules(a, [approvalRule('加班', 2, 'double', dept.id), approvalRule('加班', 1, 'hr')])
}
test('G12 双级审批唯一主管降级后不能留下无人可初审的存量业务', async (t) => {
  const { a, s } = await setup(t)
  await doubleRule(a)
  const { id } = await s.submit(overtime(day(today, 65)))
  const before = (await s.details(id)).request
  assert.equal(before.stage, 'manager')
  const change = await a('manageAccount', { username: 'manager', role: 'staff' }, null)
  if (change.status === 409) return
  assert.equal(change.status, 200)
  const req = (await s.details(id)).request
  const after = await s('route-preview?' + new URLSearchParams({ employeeId, type: '加班', amount: 2 }))
  assert.ok(
    req.stage !== 'manager' || after.stages[0].count > 0,
    '原申请等待主管初审，唯一合规初审人已降级，当前可用初审人数为 0',
  )
})
test('G13 双级审批中管理员代提后撤去唯一非代提的终审人，不能在主管通过后才发现终审无人', async (t) => {
  const { a, m, s } = await setup(t)
  const replacement = await hire(a, 'ALT-REV')
  await a('account', {
    employeeId: replacement.id,
    role: 'admin',
    username: 'alternate',
    password: 'QA-Only-Demo-39!',
  })
  await doubleRule(a)
  const { id } = await a.submit(overtime(day(today, 65)))
  const before = (await s.details(id)).request
  assert.equal(before.stage, 'manager')
  const change = await a('manageAccount', { username: 'alternate', role: 'staff' }, null)
  if (change.status === 409) return
  assert.equal(change.status, 200)
  const result = await pass(m, { id }, null)
  if (result.status === 409) return
  assert.equal(result.status, 200)
  const req = (await s.details(id)).request
  const after = await a('route-preview?' + new URLSearchParams({ employeeId, type: '加班', amount: 2 }))
  assert.ok(
    req.stage !== 'hr' || after.stages.at(-1).count > 0,
    '代提人禁止自审，主管已通过，当前无合规终审人',
  )
})
test('G14 员工两次提交同人同日同时长同理由加班，核薪参考只能计入一次', async (t) => {
  const { a, s, m, login } = await setup(t)
  const s2 = await login('staff')
  const date = day(next + '-01', 12)
  const request = overtime(date, 1.25)
  const ref = () => a('payroll/reference?employeeId=' + employeeId + '&month=' + next)
  const before = await ref()
  const received = await Promise.all([s, s2].map((client) => client.submit(request, null)))
  for (const response of received) assert.ok([200, 400, 409].includes(response.status))
  const ids = [...new Set(received.filter((x) => x.status === 200).map((x) => x.value.id))]
  assert.ok(ids.length >= 1)
  for (const id of ids) {
    const decision = await pass(m, { id }, null)
    assert.ok([200, 409].includes(decision.status))
  }
  const after = await ref()
  assert.equal(after.ot - before.ot, 1.25, '同一申请不应被重复计入工资核对参考')
})
const ask = (c, question, status) => c('assistants/ask', { question }, status)
test('G15 助手遇到未指明前后的半日申请，不能生成全天假草案', async (t) => {
  const { s } = await setup(t)
  const q = await ask(s, '明天请半日事假', null)
  assert.ok([200, 400].includes(q.status))
  if (q.status === 200)
    assert.ok(!q.value.actions.some((x) => x.row?.type === '请假'), '半日需要先澄清前后半班')
})
test('G16 助手收到按工作日计的假期，不可将两天擅自简化为一天', async (t) => {
  const { s } = await setup(t)
  const q = await ask(s, '从明天开始请2个工作日的事假', null)
  assert.ok([200, 400].includes(q.status))
  if (q.status === 200) {
    const r = q.value.actions.find((x) => x.row?.type === '请假')?.row
    if (r) assert.ok(r.endDate > r.startDate, '请求两天的申请实际只生成一个开班日')
  }
})

const inv = 'accounts/invitations'
const invitePreview = (a, employeeIds) => a(inv + '/preview', { employeeIds, validHours: 24 })
const inviteIssue = (a, employeeIds, token, status) =>
  a(inv + '/issue', { employeeIds, validHours: 24, token }, status)
const issueInvites = async (a, ids) => inviteIssue(a, ids, (await invitePreview(a, ids)).token)
async function cleanCompany(t, size) {
  const f = await fixture(t, { demo: false })
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 86400000 })
  const a = await f.login()
  for (let i = 1; i < size; i++)
    await a.save('employees', {
      code: 'R5-' + String(i).padStart(4, '0'),
      name: '临时员工' + i,
      hireDate: today,
      department: '管理部',
      position: '操作员',
      salary: 5500,
      shiftId: 'day',
    })
  const roster = (await a('state')).employees
  assert.equal(roster.length, size)
  return { ...f, a, roster }
}
test('G17 500 人空白企业，整批 1000 打卡，分页工时与员工邀请名单均不得截断、串人或重复提交', async (t) => {
  const { a, root, roster } = await cleanCompany(t, 500)
  const device = await key(a, root)
  const audit = await key(a, root, ['attendanceDetails:read'])
  const rows = roster.flatMap(({ code }) => [
    { code, kind: 'IN', stamp: today + ' 09:00:00' },
    { code, kind: 'OUT', stamp: today + ' 18:00:00' },
  ])
  const preview = await device.previewPunches(rows)
  assert.equal(preview.errorCount, 0, preview.errors[0]?.message)
  assert.equal(preview.count, 500)
  const nonce = 'G17-device-batch'
  const first = await device.submitPunches(rows, preview.previewId, nonce)
  assert.equal(first.data.count, 500)
  const retry = await device.submitPunches(rows, preview.previewId, nonce)
  assert.equal(retry.replayed, true)
  assert.equal(first.replayed, false)
  assert.equal(retry.data.recordedAt, first.data.recordedAt)
  await assert.rejects(device.list('attendanceDetails', { month }), (e) => e.status === 403)
  await assert.rejects(audit.previewPunches(rows), (e) => e.status === 403)
  const unique = new Set()
  let total = 0
  for await (const r of audit.iterate('attendanceDetails', { month, pageSize: 197 })) {
    assert.ok(!unique.has(r.employeeId))
    unique.add(r.employeeId)
    assert.equal(r.date, today)
    assert.equal(r.workMinutes, 480)
    total += r.workMinutes
  }
  assert.equal(total, 240000)
  assert.ok(roster.every((e) => unique.has(e.id)))
  const ids = roster.map((e) => e.id)
  const p = await invitePreview(a, ids)
  assert.equal(p.selected.length, 499)
  assert.equal(p.skipped.length, 1)
  const issued = await inviteIssue(a, ids, p.token)
  assert.equal(issued.invitations.length, 499)
  assert.equal(new Set(issued.invitations.map((x) => x.username)).size, 499)
  await inviteIssue(a, ids, p.token, 409)
  const reported = (await a(inv)).rows
  assert.equal(reported.length, 499)
  assert.ok(reported.every((x) => !('activationCode' in x) && !('digest' in x)))
  assert.equal((await a(inv + '/revoke', { batch: issued.batch })).count, 499)
})
const asset = async (a, assetNo = 'QA5-IT-07') =>
  a('assets/issue', {
    employeeId,
    assetNo,
    title: '五轮采集终端',
    due: day(today, 27),
    location: '配料库',
    detail: '测试配件检查',
    category: '办公设备',
  })
const assetAct = (u, act, { id, version }, extra = {}) => u('assets/' + act, { id, version, ...extra })
const scopes = ['records:read', 'apps:read']
const forbidden = (e) => [401, 403].includes(e.status)
test('G18 资产在主管与员工间转交，专用外部令牌只返回本人相关资产，跨应用无关数据不可见', async (t) => {
  const { a, m, s, root } = await setup(t)
  const staff = await key(a, root, scopes, 'staff', ['asset'])
  const manager = await key(a, root, scopes, 'manager', ['asset'])
  const first = await asset(a)
  const checked = await assetAct(s, 'receive', first, { confirmed: true })
  const recipientNote = '仅给新领用人备注'
  const moved = await assetAct(a, 'transfer', checked, {
    employeeId: 'e11',
    due: day(today, 33),
    location: '新办公地点',
    note: recipientNote,
  })
  await assetAct(m, 'receive', moved, { confirmed: true })
  for (const [client, ownerId, expectedId, hiddenId] of [
    [staff, employeeId, first.id, moved.id],
    [manager, 'e11', moved.id, first.id],
  ]) {
    const data = (await client.list('records')).data
    assert.ok(data.every((x) => x.employeeId === ownerId && x.app === 'asset'))
    assert.ok(data.some((x) => x.id === expectedId))
    assert.ok(!data.some((x) => x.id === hiddenId))
    assert.ok(!JSON.stringify(data).includes(ownerId === employeeId ? recipientNote : '测试配件检查'))
    await assert.rejects(client.list('records', { app: 'learning' }), forbidden)
    await assert.rejects(client.list('employees'), forbidden)
  }
  await a('manageAccount', { username: 'staff', role: 'manager' })
  await assert.rejects(staff.list('records'), forbidden)
  await a('manageAccount', { username: 'staff', role: 'staff' })
  await assert.rejects(staff.list('records'), forbidden)
})
async function delta(sdk, resource, cursor) {
  const records = []
  for await (const page of sdk.changePages(resource, { ...(cursor ? { cursor } : {}), pageSize: 9 })) {
    records.push(...page.data)
    cursor = page.nextCursor
  }
  return { records, cursor }
}
test('G19 员工当日调岗，原部门主管增量同步应收到移除指令，主管本人调岗时令牌不能带入新部门', async (t) => {
  const { a, s, m, root } = await setup(t)
  const client = await key(a, root, ['changes:read', 'employees:read'], 'manager')
  const baseline = await delta(client, 'employees')
  assert.ok(baseline.records.some((x) => x.id === employeeId && x.operation === 'upsert'))
  const relocate = async (u, id) =>
    pass(
      a,
      await u.submit({
        employeeId: id,
        type: '调岗',
        targetDepartment: '研发部',
        startDate: today,
        reason: '内部轮岗',
      }),
    )
  await relocate(s, employeeId)
  const update = await delta(client, 'employees', baseline.cursor)
  assert.ok(update.records.some((x) => x.id === employeeId && x.operation === 'remove' && x.record === null))
  assert.ok(!(await client.list('employees')).data.some((x) => x.id === employeeId))
  await relocate(m, 'e11')
  await assert.rejects(client.list('employees'), forbidden)
  await assert.rejects(client.changes('employees', { cursor: update.cursor }), forbidden)
})
async function reconciled(a) {
  const b = await benefits(a, prior)
  await b.run('登记')
  await b.run('公开')
  await b.run('对账', { outcome: '已核实' })
  assert.equal((await b.item()).comparison.review, '已核实')
  return b
}
const priorPay = async (s) => {
  const { id } = (await s('state')).payroll.find(
    (x) => x.employeeId === employeeId && x.month === prior && x.status === '已发布',
  )
  return s('payroll/item?id=' + id)
}
const confirmPay = async (s) => {
  const pay = await priorPay(s)
  assert.equal(pay.receipt, '待确认')
  return s('payroll/respond', { id: pay.slip.id, token: pay.token, action: '已确认' })
}
test('G20 上月已锁账后员工确认工资，金额没有改变，不应导致该月既有福利对账结论失效', async (t) => {
  const { a, s } = await setup(t)
  const b = await reconciled(a)
  await lock(a, await closing(a))
  const before = await b.item()
  await confirmPay(s)
  const after = await b.item()
  assert.deepEqual(before.comparison.lines, after.comparison.lines)
  assert.equal((await closing(a)).locked, true)
  assert.equal(after.comparison.review, '已核实')
})
test('G21 员工确认已核工资后，月结前的福利核对状态不能无故退回待处理', async (t) => {
  const { a, s } = await setup(t)
  await reconciled(a)
  assert.deepEqual((await closing(a)).blockers, [])
  await confirmPay(s)
  assert.deepEqual((await closing(a)).blockers, [])
})
async function fileTenant(file, dir) {
  const previous = process.env.QH_BACKUP_DIR
  process.env.QH_BACKUP_DIR = dir
  try {
    return await fixture(null, { file })
  } finally {
    if (previous === undefined) delete process.env.QH_BACKUP_DIR
    else process.env.QH_BACKUP_DIR = previous
  }
}
test('G22 在线恢复演练应还原同一时点的待收资产、已公开福利和已核对报工，不恢复邀请或接口访问能力', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'qh-r5-'))
  let source, copy
  try {
    const root = join(dir, 'snapshots')
    source = await fileTenant(join(dir, 'tenant.sqlite'), root)
    const { a, s, m } = await source.roles()
    const { id } = await hire(a, 'REST-R5')
    await issueInvites(a, [id])
    const client = await key(a, source.root, scopes, 'staff', ['asset'])
    const first = await asset(a)
    const original = (await a('assets/detail?id=' + first.id)).item
    const b = await reconciled(a)
    const own = (await b.item()).own
    const { row } = await piece(a, s)
    await approvePiece(m, row)
    const { name } = await a('storage/snapshot', {})
    const item = (await a('storage')).backups.find((x) => x.name === name)
    const file = join(root, readdirSync(root)[0], name)
    const checked = await assetAct(s, 'receive', first, { confirmed: true })
    await assetAct(a, 'return', checked, { location: '管理员收回', note: '逐件点收完毕' })
    await b.run('撤销公开')
    assert.equal((await client.list('records')).data.find((x) => x.id === first.id).status, '已归还')
    const path = await rehearse(file, item.checksum)
    copy = await fileTenant(path, join(dir, 'copy'))
    assert.equal(copy.db.one('SELECT COUNT(*) n FROM sessions').n, 0)
    assert.equal(copy.db.one('SELECT COUNT(*) n FROM integration_keys WHERE revoked=0').n, 0)
    const restored = await copy.login()
    assert.equal((await restored('state')).drill, true)
    assert.equal((await restored(inv)).rows[0].result, '副本撤销')
    const held = (await restored('assets/detail?id=' + first.id)).item
    assert.equal(held.confirmedAt, null)
    assert.equal(held.employeeId, employeeId)
    assert.equal(held.status, original.status)
    assert.equal(held.version, original.version)
    const who = (await board(restored, prior)).roster.find((x) => x.id === employeeId)
    assert.equal(who.status, '已公开')
    assert.equal(who.own, own)
    assert.equal(who.comparison.review, '已核实')
    assert.equal(copy.db.byId('extensions', row.id).status, '已核对')
    assert.equal((await a('assets/detail?id=' + first.id)).item.status, '已归还')
    assert.notEqual((await b.item()).status, '已公开')
    assert.equal((await a(inv)).rows.filter((x) => x.result === '副本撤销').length, 0)
  } finally {
    await copy?.close()
    await source?.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('G23 夜班延时工作与次日实际出勤重叠时，按日文件正序倒序均整批拒绝且不落库', async (t) => {
  const { a } = await setup(t)
  const code = 'HISTORY-A',
    date = day(today, -3),
    following = day(date, 1)
  const { id } = await hire(a, code)
  const { id: shiftId } = await a.save('shifts', {
    name: '深夜班',
    start: '20:00',
    end: '05:00',
    breakMinutes: 45,
  })
  await a.save('attendance', { employeeId: id, date, shiftId })
  const one = { code, date, inTime: '20:00', outTime: '次日 09:30' }
  const two = { code, date: following, inTime: '09:00', outTime: '18:00' }
  for (const rows of [
    [one, two],
    [two, one],
  ]) {
    const p = await a('attendance/import/preview', { mode: 'daily', rows })
    assert.ok(p.errorCount > 0 && !p.previewToken)
  }
  const actual = await listAttendance(a, id, date, following)
  assert.equal(actual.length, 1)
  assert.ok(!actual[0].inTime && !actual[0].outTime)
})
test('G24 离职前一天的设备离线记录晚到，HR 应有途径在未锁月内补录真实出勤且不能写到离职之后', async (t) => {
  const { a } = await setup(t)
  const code = 'HISTORY-B',
    date = day(today, -1)
  const { id } = await hire(a, code)
  await a.save('employees', { ...(await profile(a, id)), status: '离职' })
  const row = { code, date, inTime: '09:00', outTime: '18:00' }
  const p = await a('attendance/import/preview', { mode: 'daily', rows: [row] })
  if (p.previewToken && !p.errorCount)
    await a('attendance/import', { mode: 'daily', rows: [row], previewToken: p.previewToken })
  else {
    const r = await a.save(
      'attendance',
      { employeeId: id, date, shiftId: 'day', inTime: row.inTime, outTime: row.outTime },
      null,
    )
    assert.equal(r.status, 200, '文件预检拒绝离职前考勤，管理员人工途径也无法追补')
  }
  const actual = await listAttendance(a, id, date, today)
  assert.equal(actual[0].workMinutes, 480)
  const after = await a.save(
    'attendance',
    { employeeId: id, date: day(today, 1), shiftId: 'day', inTime: '09:00', outTime: '18:00' },
    null,
  )
  assert.ok([400, 409].includes(after.status))
})
async function watch(a, rule) {
  const { preview } = await a('assistants/rules/preview', { rule })
  return a('assistants/rules', { rule, preview })
}
const insights = (u, agent, q, status = '全部') =>
  u('list/insights?' + new URLSearchParams({ agent, q, status }))
test('G25 个人处理资产到期提醒后发生转交，新接收人重新收到提醒，原接收人历史处理结果不得跨人继承', async (t) => {
  const { a, m, s } = await setup(t)
  const { name } = await watch(a, {
    name: '资产期限复核',
    source: 'record',
    appId: 'asset',
    mode: 'date',
    audience: 'company',
    before: 60,
    after: 0,
  })
  const first = await asset(a)
  const checked = await assetAct(s, 'receive', first, { confirmed: true })
  const search = '五轮采集终端'
  const pending = await insights(s, name, search)
  assert.equal(pending.total, 1)
  const [{ id, version }] = pending.items
  await s('assistants/mark', { agent: name, id, version, status: '已核实', note: '本人明细核对' })
  assert.equal((await insights(s, name, search, '待核实')).total, 0)
  assert.equal((await insights(m, name, search)).total, 0)
  const moved = await assetAct(a, 'transfer', checked, {
    employeeId: 'e11',
    due: day(today, 33),
    location: '新库房',
    note: '转移设备',
  })
  assert.equal((await insights(s, name, search)).total, 0)
  const current = await insights(m, name, search, '待核实')
  assert.equal(current.total, 1)
  assert.ok(!JSON.stringify(current).includes('本人明细核对'))
  assert.notEqual(current.items[0].id, id)
  await assetAct(a, 'return', moved, { location: '仓库', note: '核实退回' })
  assert.equal((await insights(m, name, search)).total, 0)
})
test('G26 预检后更正工号，并将原工号分给另一员工，无论文件或设备都不能借旧预检将工时写给后者', async (t) => {
  const { a, root } = await setup(t)
  const device = await key(a, root)
  const code = 'PUNCH-R5',
    date = day(today, -2)
  const first = await hire(a, code)
  const rows = [
    { code, kind: 'IN', stamp: date + ' 09:00:00' },
    { code, kind: 'OUT', stamp: date + ' 18:00:00' },
  ]
  const p = await device.previewPunches(rows)
  assert.equal(p.count, 1)
  const file = { mode: 'events', rows }
  const { previewToken } = await a('attendance/import/preview', file)
  await a.save('employees', { ...(await profile(a, first.id)), code: 'PUNCH-R5-1' })
  const next = await hire(a, code)
  await assert.rejects(device.submitPunches(rows, p.previewId, 'G26-reassigned'), (e) => e.status === 409)
  await a('attendance/import', { ...file, previewToken }, 409)
  for (const id of [first.id, next.id]) {
    assert.equal((await listAttendance(a, id, date, date)).length, 0)
  }
})
test('G27 助手的未完结工单提醒应保留已退回待本人重提的计件单，作废后再移除', async (t) => {
  const { a, m, s } = await setup(t)
  const { name } = await watch(a, {
    name: '未完结工单复查',
    source: 'record',
    appId: 'piece',
    mode: 'date',
    audience: 'company',
    before: 1,
    after: 30,
  })
  const { row } = await piece(a, s)
  const active = () => insights(s, name, '五轮测试')
  assert.equal((await active()).total, 1)
  const returned = await m('piecework/decide', { ...row, action: 'return', comment: '请补充不合格品说明' })
  const unresolved = (await active()).total
  await s('piecework/decide', {
    id: row.id,
    version: returned.version,
    action: 'cancel',
    comment: '重复登记已核实',
  })
  assert.equal((await active()).total, 0)
  assert.equal(unresolved, 1, '工单退回待修改，不能按全部完结处理')
})
const benefitChange = (b) =>
  b.run('更正', { inputs: [{ employeeId, items: [{ label: '自设险种', own: '31.50' }] }] })
const priorReference = (a) => a('payroll/reference?employeeId=' + employeeId + '&month=' + prior)
const deductionChange = (pay, ref) => ({
  id: pay.slip.id,
  token: pay.token,
  row: {
    ...pay.slip,
    sourceToken: ref.sourceToken,
    components: [{ label: '社保个人部分', side: 'minus', amount: 22.5 }],
  },
  reason: '按先前核定个人社保更正',
})
test('G28 工资更正页面按已公开社保 22.50 元备单，提交前已更正为 31.50 元，不能静默按旧参考重发', async (t) => {
  const { a, login } = await setup(t)
  const b = await reconciled(await login())
  const pay = await priorPay(a)
  const before = await priorReference(a)
  assert.equal(before.benefit.own, 2250)
  await benefitChange(b)
  const after = await priorReference(a)
  assert.equal(after.benefit.own, 3150)
  assert.notEqual(before.sourceToken, after.sourceToken)
  await a('payroll/correct', deductionChange(pay, before), 409)
})
test('G29 双人核薪复核更正期间社保核定额已变，审批旧提案需重新核对，不得按已过时数据重发', async (t) => {
  const { a, login } = await setup(t)
  await a('manageAccount', { username: 'manager', role: 'admin' })
  const approver = await login('manager')
  await a('settings', { ...(await a.page('企业设置')).settings, dualPay: true })
  const b = await reconciled(a)
  const pay = await priorPay(a)
  const proof = await priorReference(a)
  const sent = await a('payroll/correct', deductionChange(pay, proof))
  assert.equal(sent.pending, true)
  const before = await priorPay(approver)
  assert.ok(before.proposal)
  await benefitChange(b)
  await approver(
    'payroll/reviewCorrection',
    { id: pay.slip.id, token: before.token, action: '通过', reason: '核实旧核定明细' },
    409,
  )
  const current = await priorPay(approver)
  assert.equal(current.proposal.sourceChanged, true)
  await approver(
    'payroll/reviewCorrection',
    { id: pay.slip.id, token: current.token, action: '通过', reason: '未重新核实明细' },
    409,
  )
  await approver('payroll/reviewCorrection', {
    id: pay.slip.id,
    token: current.token,
    action: '驳回',
    reason: '扣款不符，按新标准核实',
  })
  const next = await priorPay(a)
  assert.equal(next.proposal, null)
  const fixed = deductionChange(next, await priorReference(a))
  fixed.row.components[0].amount = 31.5
  await a('payroll/correct', fixed)
  const corrected = await priorPay(approver)
  assert.equal(corrected.proposal.sourceChanged, false)
  await approver('payroll/reviewCorrection', {
    id: pay.slip.id,
    token: corrected.token,
    action: '通过',
    reason: '核实更正金额相符',
  })
  assert.equal((await priorPay(a)).slip.components.find((x) => x.label === '社保个人部分').amount, 31.5)
})
test('G30 500 人单批导入，复核人各自回避本人，两个不完全相同的发布名单并发后补发余单，逐份与报表对到分', async (t) => {
  const { a, login, roster } = await cleanCompany(t, 500)
  const create = async (i, role = 'admin') => {
    const username = 'r5user' + i,
      password = 'Temporary-Pay-Spec-5!'
    await a('account', { username, employeeId: roster[i].id, role, password })
    return login(username, password)
  }
  const reviewers = [await create(1), await create(2)]
  const lead = await create(3, 'manager')
  await a('settings', { ...(await a.page('企业设置')).settings, dualPay: true })
  const sheet = [
    ['工号', '月份', '奖金', '社保个人部分'],
    ...roster.map((x, i) => [x.code, month, ((i + 1) / 100).toFixed(2), '0.01']),
  ]
  const body = { month, sheet }
  const p = await a('payroll/import/preview', body)
  assert.equal(p.summary.count, 500)
  const values = new Map(roster.map((x, i) => [x.id, Math.round(x.salary * 100) + i]))
  const expected = [...values.values()].reduce((n, v) => n + v, 0)
  const out = await a('payroll/import/commit', {
    ...body,
    token: p.token,
    acknowledge: true,
    reason: '全部人核实',
  })
  const info = 'payroll/import/batch?id=' + out.id
  const plan = async (u) => ({ importId: out.id, ids: (await u(info)).ready })
  assert.equal((await plan(a)).ids.length, 0)
  const jobs = await Promise.all(reviewers.map(plan))
  assert.ok(jobs.every((x) => x.ids.length === 499))
  assert.equal(new Set(jobs.flatMap((x) => x.ids)).size, 500)
  const proofs = await Promise.all(reviewers.map((u, i) => u('payroll/preview', jobs[i])))
  const send = (u, params, preview) =>
    u('payroll/publish', { ...params, token: preview.token, reason: '三人交叉分单复核' }, null)
  const results = await Promise.all(reviewers.map((u, i) => send(u, jobs[i], proofs[i])))
  assert.deepEqual(results.map((x) => x.status).sort(), [200, 409])
  const other = reviewers[results.findIndex((x) => x.status === 409)]
  const remaining = await plan(other)
  assert.equal(remaining.ids.length, 1)
  const last = await send(other, remaining, await other('payroll/preview', remaining))
  assert.equal(last.status, 200)
  const slips = (await a('state')).payroll.filter((x) => x.month === month && x.status === '已发布')
  assert.equal(slips.length, 500)
  assert.equal(new Set(slips.map((x) => x.employeeId)).size, 500)
  for (const slip of slips) assert.equal(Math.round(slip.total * 100), values.get(slip.employeeId))
  const report = (u) => u('workforce/month?month=' + month)
  const summary = await report(a)
  assert.equal(
    summary.rows.reduce((n, x) => n + x.paid, 0),
    500,
  )
  assert.equal(
    summary.rows.reduce((n, x) => n + x.netFen, 0),
    expected,
  )
  assert.ok((await report(lead)).rows.every((x) => !('netFen' in x) && !('paid' in x)))
})
async function attendanceTrial(a) {
  const { id } = await hire(a, 'R5-TIME-PAY')
  const date = prior + '-16'
  await a.save('attendance', { employeeId: id, shiftId: 'day', date, inTime: '09:00', outTime: '18:00' })
  const plan = await a('payroll/plans/configure', {
    name: '工时计费',
    reason: '逐小时计费',
    lines: [{ label: '工时津贴', source: 'hours', price: '18.50' }],
  })
  const body = { month: prior, planId: plan.id, version: plan.version, employeeIds: [id] }
  const preview = await a('payroll/plans/preview', body)
  assert.equal(preview.rows[0].outputs[0].cents, 14800)
  await a('payroll/plans/commit', {
    ...body,
    token: preview.token,
    acknowledge: true,
    reason: '按上月有效出勤工时试算',
  })
  const p = (await a('state')).payroll.find((x) => x.employeeId === id && x.month === prior)
  assert.equal(p.bonus, 148)
  return { id, date, body, p }
}
test('G31 试算草稿关联上月 8 小时实际出勤，不能直接改工资月份带到零工时的新月并丢失关联依据', async (t) => {
  const { a } = await setup(t)
  const { id, p } = await attendanceTrial(a)
  const original = await a('payroll/item?id=' + p.id)
  const changed = await a.save('payroll', { ...original.slip, month }, null)
  if (changed.status === 409) return
  assert.equal(changed.status, 200)
  const updated = await a('payroll/item?id=' + p.id)
  const ref = await a('payroll/reference?employeeId=' + id + '&month=' + month)
  assert.equal(ref.workedMinutes, 0)
  assert.ok(
    !updated.slip.components.some((x) => x.label === '工时津贴' && x.amount === 148) ||
      ref.flags.some((x) => /工时津贴|试算/.test(x)),
    '新月仍有 148 元工时计薪，却没有任何试算依据变化提示',
  )
})
test('G32 同月设备出勤、已批加班、核准工单、公开社保进入同一张工资草稿，复验旧预检与最终核薪、关账一致性', async (t) => {
  const { a, m, root } = await setup(t)
  const code = 'R5-INPUTS',
    date = prior + '-16'
  const { id } = await hire(a, code)
  const device = await key(a, root)
  const rows = [
    { code, kind: 'IN', stamp: date + ' 09:00:00' },
    { code, kind: 'OUT', stamp: date + ' 18:00:00' },
  ]
  const check = await device.previewPunches(rows)
  await device.submitPunches(rows, check.previewId, 'G32-inputs')
  const membership = await benefits(a, prior, [id])
  await membership.run('登记')
  await membership.run('公开')
  const ot = await a.submit({ ...overtime(date, 1.25), employeeId: id })
  await pass(m, ot)
  const work = await piece(a, a, id, date)
  await approvePiece(m, work.row)
  const plan = await a('payroll/plans/configure', {
    name: '复合计薪',
    reason: '按月归集',
    lines: [
      { label: '工时津贴', source: 'hours', price: '18.50' },
      { label: '加班费', source: 'overtime', price: '30.00' },
      { label: '社保个人部分', source: 'social' },
    ],
  })
  const people = { month: prior, employeeIds: [id] }
  const body = { ...people, planId: plan.id, version: plan.version }
  const preview = () => a('payroll/plans/preview', body)
  const commit = (token, status) =>
    a(
      'payroll/plans/commit',
      { ...body, token, acknowledge: true, reason: '归集出勤、审批、公开社保' },
      status,
    )
  const before = await preview()
  assert.deepEqual(
    before.rows[0].outputs.map((x) => x.cents),
    [14800, 3750, 2250],
  )
  const pre = await a('piecework/pay/preview', people)
  await a('piecework/pay/commit', {
    ...people,
    token: pre.token,
    confirmPiece: true,
    acknowledge: true,
    reason: '先导入生产工单',
  })
  await commit(before.token, 409)
  const fresh = await preview()
  assert.ok(fresh.token)
  await commit(fresh.token)
  const slip = (await a('state')).payroll.find((x) => x.employeeId === id && x.month === prior)
  assert.equal(slip.bonus, 224.5)
  assert.equal(slip.deduction, 22.5)
  assert.equal(slip.total, 6702)
  const report = await a('payroll/preview', { ids: [slip.id] })
  assert.equal(report.summary.total, 670200)
  await publish(a, report)
  await membership.run('对账', { outcome: '已核实' })
  const bill = await membership.item()
  assert.equal(bill.comparison.status, '一致')
  assert.equal(bill.comparison.review, '已核实')
  const c = await closing(a)
  const line = c.people.find((x) => x.id === id)
  assert.equal(line.piece.cents, 3900)
  assert.equal(line.benefit.own, 2250)
  assert.equal(line.trialChanges ?? 0, 0)
  await lock(a, c)
  assert.ok((await closing(a)).locked)
})
const trialPreview=(a,body)=>a('payroll/plans/preview',body)
const trialCommit=(a,body,p,status)=>a('payroll/plans/commit',{...body,token:p.token,acknowledge:true,replace:true,reason:'已核实同额依据变化'},status)
const trialRef=(a,id)=>a('payroll/reference?employeeId='+id+'&month='+prior)
async function moveAttendance(a,id,date,start='09:05',end='18:05'){
 const [old]=await listAttendance(a,id,date,date)
 await a.save('attendance',{...old,inTime:start,outTime:end})
}
test('G33 原工时卡更正但月累计不变，重新试算后应能确认新依据并消除旧依据告警，同时不重复入账',async t=>{
 const {a}=await setup(t)
 const {id,p,body,date}=await attendanceTrial(a)
 const earlier=await a('payroll/preview',{ids:[p.id]})
 await moveAttendance(a,id,date)
 const after=await trialRef(a,id)
 assert.equal(after.workedMinutes,480)
 assert.ok(after.flags.some(x=>x.includes('试算依据')))
 const fresh=await trialPreview(a,body)
 assert.equal(fresh.rows[0].outputs[0].cents,14800)
 assert.ok(fresh.token,'同额试算被完全跳过，无法更新原班次依据及解除过时提示')
 const outcome=await trialCommit(a,body,fresh)
 const replay=await trialCommit(a,body,fresh)
 assert.ok(replay.replayed&&replay.id===outcome.id)
 const ref=await trialRef(a,id)
 assert.ok(!ref.flags.some(x=>x.includes('试算依据')))
 const edited=await a('payroll/item?id='+p.id)
 assert.equal(edited.slip.components.filter(x=>x.label==='工时津贴').length,1)
 assert.equal(edited.slip.components.find(x=>x.label==='工时津贴').amount,148)
 await publish(a,earlier,409)
 const unchanged=await trialPreview(a,body)
 assert.ok(!unchanged.token)
})
test('G34 同额但计费规则切换，多人混合重算应按人更新来源，固定津贴此后不应再随打卡变化告警',async t=>{
 const {a}=await setup(t)
 const {id,p,date}=await attendanceTrial(a)
 const other=await hire(a,'R5-OTHER-PAY')
 const fixed=await a('payroll/plans/configure',{name:'标准改为全月定额',reason:'明确按固定金额核实',lines:[{label:'工时津贴',source:'fixed',price:'148.00'}]})
 const body={month:prior,planId:fixed.id,version:fixed.version,employeeIds:[other.id,id]}
 const input=await trialPreview(a,body)
 assert.ok(input.token)
 const result=await trialCommit(a,body,input)
 const trace=await a('payroll/plans/run?id='+result.id)
 assert.equal(trace.rows.length,2,'同额规则切换没有进入最新批次')
 assert.ok(trace.rows.every(x=>x.outputs[0].cents===14800))
 await moveAttendance(a,id,date,'09:00','17:00')
 const ref=await trialRef(a,id)
 assert.equal(ref.workedMinutes,420)
 assert.ok(!ref.flags.some(x=>/工时津贴/.test(x)),'已改用固定金额，但历史按小时试算仍然影响工资核对')
 const updated=await a('payroll/item?id='+p.id)
 assert.equal(updated.slip.components.filter(x=>x.label==='工时津贴').length,1)
})
test('G35 同一试算方案改名后重新计费，不可静默将同一人同一班的同一笔工资算两次',async t=>{
 const {a}=await setup(t)
 const {body,id,p}=await attendanceTrial(a)
 const revised=await a('payroll/plans/configure',{id:body.planId,version:body.version,name:'工时计费',reason:'统一津贴用语，仅修订显示名称',lines:[{label:'工时补贴',source:'hours',price:'18.50'}]},null)
 if(revised.status===409)return
 assert.equal(revised.status,200)
 const request={...body,version:revised.value.version}
 const updated=await trialPreview(a,request)
 const item=updated.rows.find(x=>x.id===id||x.code==='R5-TIME-PAY')
 assert.ok(item)
 if(!updated.token||item.errors.length||item.replacing||item.notes.some(x=>/重复|改名|旧项目|原项目|同一来源/.test(x)))return
 await trialCommit(a,request,updated)
 const payroll=await a('payroll/item?id='+p.id)
 const paid=payroll.slip.components.filter(x=>x.label.startsWith('工时')).reduce((n,x)=>n+x.amount,0)
 assert.equal(paid,148,'仅改项目名称，同一笔工时津贴重复生成而且没有专项提示')
})

test('G36 同一工资单手填“个人社保”和“社保个人部分”各扣一次时，对账不能只读取其中一条后显示一致',async t=>{
 const {a}=await setup(t)
 const b=await benefits(a)
 await b.run('登记')
 await b.run('公开')
 const pay=await payrollDraft(a)
 const {slip}=await a('payroll/item?id='+pay.id)
 const components=['社保个人部分','个人社保'].map(label=>({label,side:'minus',amount:22.50}))
 const changed=await a.save('payroll',{...slip,components,deduction:0},null)
 if([400,409].includes(changed.status))return
 assert.equal(changed.status,200)
 const item=await b.item()
 const total=(await a('state')).payroll.find(x=>x.id===pay.id).deduction
 assert.ok(total===22.5||item.comparison.status!=='一致','工资重复扣了 45 元，核定 22.50 元却显示一致')
})
