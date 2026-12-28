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
const statusOf = async (fn) => {
  try {
    await fn()
    return 200
  } catch (err) {
    if ([400, 403, 409].includes(err.actual)) return err.actual
    throw err
  }
}
const newSlip = (status = '草稿') => ({
  employeeId,
  month: later,
  status,
  base: 8888,
  bonus: 0,
  deduction: 0,
  components: [],
})
const lock = (a, x) =>
  a('closing', { month: x.month, token: x.token, reason: '已核对月报', acknowledge: true, lock: true })
const dual = async (a, client) => {
  await a('manageAccount', { username: 'manager', role: 'admin' })
  const b = await client('manager')
  await a('settings', { ...(await a.settings()), dualPay: true })
  return b
}
async function previous(a, employee = employeeId) {
  const p = (await a.state()).payroll.find(
    (r) => r.employeeId === employee && r.month === before && r.status === '已发布',
  )
  assert.ok(p)
  return a.pay(p.id)
}
const next = day(future, 1)
async function holiday(s, startDate = future, endDate = startDate) {
  const c = await s(
    'leave/calendar?employeeId=' + employeeId + '&startDate=' + startDate + '&endDate=' + endDate,
  )
  return (
    await s.save('requests', {
      employeeId,
      startDate,
      endDate,
      type: '请假',
      reason: '隔离验收事假',
      calendarToken: c.token,
    })
  ).id
}
const entry = async (a, date) =>
  (await a.state()).attendance.find((e) => e.employeeId === employeeId && e.date === date)
const schedule = (a, date, shiftId, status = '') =>
  a.save('attendance', { employeeId, date, shiftId, status })
const createNight = (a, end = '10:00') =>
  a.save('shifts', { name: '跨日支援班', start: '21:00', end, breakMinutes: 60 })
test('T01 指派后修改跨夜班次不得导致相邻排班重叠', async (t) => {
  const { a } = await fixture(t)
  const { id } = await createNight(a, '06:00')
  await schedule(a, future, id)
  await schedule(a, next, 'early')
  const shift = (await a.state()).shifts.find((x) => x.id === id)
  assert.equal(await a.save('shifts', { ...shift, end: '10:00' }, null), 409)
})
test('T02 销假恢复原班次不能与最近调整的前夜班重叠', async (t) => {
  const { a, m, s } = await fixture(t)
  await schedule(a, next, 'early')
  const id = await holiday(s, next)
  await m('decide', { id, approve: true })
  assert.equal((await entry(a, next)).status, '请假')
  await schedule(a, future, (await createNight(a)).id)
  assert.equal(await a('cancel', { id, reason: '行程变化销假' }, null), 409)
  assert.equal((await entry(a, next)).status, '请假')
})
test('T03 请假跨度中的排休日改为出勤时，须能重新申请原先没扣的假', async (t) => {
  const { a, m, s } = await fixture(t)
  await schedule(a, next, 'early', '休息')
  const id = await holiday(s, future, day(future, 2))
  await m('decide', { id, approve: true })
  const row = await entry(a, next)
  assert.equal(row.status, '休息')
  await a.save('attendance', { ...row, status: '', correctionReason: '恢复出勤' })
  assert.notEqual((await entry(a, next)).status, '休息')
  await holiday(s, next)
})
test('T04 双人核薪更正后提案人依旧是制单人，不能自行作废', async (t) => {
  const { a, client } = await fixture(t)
  const b = await dual(a, client)
  const x = await previous(a),
    id = x.slip.id
  await a('payroll/correct', {
    id,
    token: x.token,
    row: { ...x.slip, base: x.slip.base + 888 },
    reason: '补发工资更正',
  })
  await b('payroll/reviewCorrection', {
    id,
    token: (await b.pay(id)).token,
    action: '通过',
    reason: '已核对补发',
  })
  const mine = await a.pay(id)
  assert.equal(await a('payroll/void', { id, token: mine.token, reason: '误发再次核对' }, null), 403)
  assert.equal(mine.ownEntry, true)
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
test('T05 预入职人员不能指派为当前在岗人员的直属上级', async (t) => {
  const { a } = await fixture(t)
  const { id } = await newHire(a)
  const e = await a.profile()
  await a.save('employees', { ...e, supervisorId: id }, 409)
})
test('T06 绑定部门负责人后不能将负责人入职日推至未来且仍展示为在岗负责人', async (t) => {
  const { a } = await fixture(t)
  const { id } = await newHire(a, today)
  const dept = (await a.state()).departments.find((x) => x.name === '生产部')
  await a('organization', { ...dept, headId: id })
  const code = await a.save('employees', { ...(await a.profile(id)), hireDate: future }, null)
  const label = (await a.state()).departments.find((x) => x.id === dept.id).head
  const unit = (await a('organization')).units.find((x) => x.id === dept.id)
  assert.ok(code === 409 || (code === 200 && unit.headId !== id && !unit.head && !label))
})
test('T07 部门纯更名不应导致本部门已经提交的晋升审批失效', async (t) => {
  const { a, s } = await fixture(t)
  const { id } = await s.save('requests', {
    type: '晋升',
    employeeId,
    startDate: today,
    targetLevel: 'P8',
    reason: '晋升评审测试',
  })
  const d = (await a.state()).departments.find((x) => x.name === '生产部')
  await a('organization', { ...d, name: '生产一部' })
  assert.equal((await a.profile()).department, '生产一部')
  await a('decide', { id, approve: true, comment: '同意晋升' })
  assert.equal((await a.profile()).level, 'P8')
})
test('T08 启用双人核薪后，预览工资时发生单份草稿更新，整批均不发布', async (t) => {
  const { a, client } = await fixture(t)
  const b = await dual(a, client)
  const ids = []
  for (const owner of ['e12', 'e24'])
    ids.push((await a.save('payroll', { ...newSlip(), employeeId: owner })).id)
  const { token } = await b('payroll/preview', { ids })
  const x = await a.pay(ids[1])
  await a.save('payroll', { ...x.slip, base: 5500 })
  await b('payroll/publish', { ids, token, reason: '批量复核发薪' }, 409)
  for (const id of ids) assert.equal((await a.pay(id)).slip.status, '草稿')
})
test('T09 单一管理员在自建员工服务提单须有人能够承接', async (t) => {
  const { a } = await fixture(t)
  const name = '自助工位报修'
  await a('designer', { name, title: '报修项', stages: '待处理/已处理', access: 'service', extra: [] })
  const d = await a.state()
  const app = d.customApps.find((x) => x.name === name).id
  const r = { app, employeeId: d.user.employeeId, title: '更换网线', due: next }
  assert.equal(await a('record', r, null), 409)
})
test('T10 正常员工提交晋升不能审批后倒写至比最近一次调岗更早的岗位生效日', async (t) => {
  const { a, s } = await fixture(t)
  await a.save('employees', { ...(await a.profile()), position: '新岗位' })
  const row = {
    type: '晋升',
    employeeId,
    startDate: day(today, -2),
    targetLevel: 'P8',
    targetPosition: '旧岗位组长',
    reason: '旧岗晋级',
  }
  const code = await statusOf(async () => {
    const { id } = await s.save('requests', row)
    await a('decide', { id, approve: true, comment: '复核补办事项' })
  })
  assert.ok(code !== 200 || (await a.profile()).position === '新岗位')
})
test('T11 备份恢复后能继续处理之前的晋升，备份时点以后的变更不带入，副本不会改到源库', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qh-round3-'))
  try {
    const root = join(dir, 'isolated-backups')
    const { a, s } = await fixture(t, join(dir, 'source.sqlite'), root)
    const { id } = await s.save('requests', {
      type: '晋升',
      employeeId,
      startDate: today,
      targetLevel: 'QA-LEVEL',
      reason: '恢复副本演练',
    })
    const prior = await a.profile()
    const { name } = await a('storage/snapshot', {})
    await a('storage/verify', { name })
    const record = (await a('storage')).backups.find((x) => x.name === name)
    assert.equal(record.last.success, 1)
    const restored = await rehearse(join(root, readdirSync(root)[0], name), record.checksum)
    await a('decide', { id, approve: false, comment: '变更源库' })
    const { a: b } = await fixture(t, restored, join(dir, 'recovery-backups'))
    assert.equal((await b.profile()).level, prior.level)
    await b('decide', { id, approve: true, comment: '副本内审批' })
    assert.equal((await b.profile()).level, 'QA-LEVEL')
    assert.equal((await a.profile()).level, prior.level)
  } finally {
    t.after(() => rmSync(dir, { recursive: true, force: true }))
  }
})
const agentList = async (c) => (await c('workspace?page=' + encodeURIComponent('智能助手'))).insights
const insights = (c, agent) => c('list/insights?' + new URLSearchParams({ agent, status: '全部' }))
test('T12 自建私有应用填报、归档、恢复应同步刷新管理员跟进清单，并且不出现在员工或主管视图', async (t) => {
  const { a, s, m } = await fixture(t)
  const name = '隔离验收私有事项',
    agent = name + ' · 跟进'
  await a('designer', { name, title: '事项', stages: '待处理/已处理', access: 'private', extra: [] })
  const app = (await a.state()).customApps.find((x) => x.name === name)
  const find = async (c) => (await agentList(c)).find((x) => x.name === agent)
  assert.equal((await find(a)).pending, 0)
  await a('record', { app: app.id, employeeId, title: '保密台账记录', due: today, status: '待处理' })
  assert.equal((await find(a)).pending, 1)
  const { items } = await insights(a, agent)
  assert.equal(items.length, 1)
  assert.equal(await find(m), undefined)
  assert.equal(await find(s), undefined)
  await a('designer', { id: app.id, version: app.version, archived: true })
  assert.equal(await find(a), undefined)
  const latest = (await a.state()).customApps.find((x) => x.id === app.id)
  await a('designer', { id: app.id, version: latest.version, archived: false })
  assert.equal((await find(a)).pending, 1)
})
test('T13 直属上级已关联下属时调整入职日到未来须同步解绑或阻止', async (t) => {
  const { a } = await fixture(t)
  const { id } = await newHire(a, today)
  const e = await a.profile()
  await a.save('employees', { ...e, supervisorId: id })
  const code = await a.save('employees', { ...(await a.profile(id)), hireDate: future }, null)
  assert.ok(code === 409 || (code === 200 && (await a.profile()).supervisorId !== id))
})
test('T14 已锁月后纯更名不得让原主管部门整月数据消失', async (t) => {
  const { a, m } = await fixture(t)
  const report = async () =>
    (await m('workspace?' + new URLSearchParams({ page: '人力报表', month: before }))).report
  await lock(a, await a.closing(before))
  const old = await report()
  assert.ok(old.rows[0].head > 0)
  const dept = (await a.state()).departments.find((x) => x.name === '生产部')
  await a('organization', { ...dept, name: '生产一部' })
  const after = await report()
  assert.equal(after.rows.length, 1)
  assert.equal(after.rows[0].head, old.rows[0].head)
  assert.ok(!('netFen' in after.rows[0]))
})
const launch = async (a, app, anchor = next) => {
  const draft = await a('lifecycle/template?app=' + app)
  const result = await a('lifecycle/launch', {
    ...draft,
    anchor,
    app,
    employeeId,
    employeeVersion: (await a.profile()).version,
  })
  return Promise.all(result.ids.map((id) => a('lifecycle/item?id=' + id)))
}
const act = (c, r, action, note = '实际交接已核实', status) =>
  c('lifecycle/act', { id: r.id, version: r.version, action, note }, status)
const asset = { app: 'asset', employeeId, title: '独立测试工作设备', status: '领用中', due: future }
test('T15 员工提交交接后，验收人仍需核对实际资产台账', async (t) => {
  const { a, s } = await fixture(t)
  const task = (await launch(a, 'handover')).find((x) => x.gate === 'asset')
  assert.ok(task)
  await a('record', asset)
  const current = await act(s, task, '提交交接')
  await act(a, current, '验收通过', '验收设备', 409)
  const item = await a('lifecycle/item?id=' + task.id)
  assert.ok(item.assetCount > 0)
})
test('T16 正式离职、完成资产交接后不再允许新发放领用中设备', async (t) => {
  const { a } = await fixture(t)
  const { id } = await newHire(a, today)
  const e = await a.profile(id)
  await a.save('employees', { ...e, status: '离职' })
  const items = (await a('lifecycle?app=handover&employeeId=' + id)).items
  await act(
    a,
    items.find((x) => x.gate === 'asset'),
    '线下核验',
  )
  await a('record', { ...asset, employeeId: id }, 409)
})
test('T17 调岗后原主管不能继续办理此前被指派的未完成任务', async (t) => {
  const { a, m, s } = await fixture(t)
  const task = (await launch(a, 'onboard')).find((x) => x.ownerId === 'e11')
  assert.ok(task)
  const { id } = await s.save('requests', {
    employeeId,
    type: '调岗',
    targetDepartment: '研发部',
    startDate: today,
    reason: '调整部门',
  })
  await a('decide', { id, approve: true, comment: '确认换岗' })
  await m('lifecycle/item?id=' + task.id, undefined, 404)
  const fresh = await a('lifecycle/item?id=' + task.id)
  assert.notEqual(fresh.ownerId, 'e11')
})
test('T18 自建服务恢复时不能复活只有本人且不允许本人处理的待办', async (t) => {
  const { a } = await fixture(t)
  const name = '待验收服务'
  await a('manageAccount', { username: 'manager', role: 'admin' })
  await a('designer', { name, title: '事项', stages: '待处理/已处理', access: 'service', extra: [] })
  const d = await a.state(),
    app = d.customApps.find((x) => x.name === name)
  await a('record', { app: app.id, employeeId: d.user.employeeId, title: '领取工具', due: today })
  await a('designer', { id: app.id, version: app.version, archived: true })
  await a('manageAccount', { username: 'manager', role: 'staff' })
  const current = (await a.state()).customApps.find((x) => x.id === app.id)
  await a('designer', { id: app.id, version: current.version, archived: false }, 409)
})
test('T19 原三日跨度经补请排休日再销假时，不得撤回独立补请的那一天', async (t) => {
  const { a, m, s } = await fixture(t)
  await schedule(a, next, 'early', '休息')
  const id = await holiday(s, future, day(future, 2))
  await m('decide', { id, approve: true })
  await a.save('attendance', { ...(await entry(a, next)), status: '', correctionReason: '排休日改为上班' })
  const added = await holiday(s, next)
  await m('decide', { id: added, approve: true })
  await a('cancel', { id, reason: '取消原两天请假' })
  assert.equal((await entry(a, next)).status, '请假')
  assert.notEqual((await entry(a, future))?.status, '请假')
  assert.notEqual((await entry(a, day(future, 2)))?.status, '请假')
})
test('T20 持有工资疑问的管理员不能在另一管理员降级后成为唯一答复人', async (t) => {
  const { a } = await fixture(t)
  await a('manageAccount', { username: 'manager', role: 'admin' })
  const owner = (await a.state()).user.employeeId
  const x = await previous(a, owner)
  await a('payroll/respond', { id: x.slip.id, token: x.token, action: '有疑问', note: '请其他管理员复核' })
  assert.equal(await a('manageAccount', { username: 'manager', role: 'staff' }, null), 409)
})
test('T21 调班双方确认后，管理员在终审前手工调整了其中一人排班，旧申请不应继续执行', async (t) => {
  const { a, s, m } = await fixture(t)
  await schedule(a, future, 'day')
  await a.save('attendance', { employeeId: 'e11', date: future, shiftId: 'night' })
  const row = await entry(a, future)
  const { id } = await s('rotation/swap', {
    attendanceId: row.id,
    date: future,
    version: row.version,
    peerId: 'e11',
    rightShift: 'night',
    reason: '换班验收',
  })
  await m('rotation/respond', { id, version: 1, action: '同意' })
  const code = await a.save(
    'attendance',
    { ...row, shiftId: 'early', correctionReason: '修正上班时间' },
    null,
  )
  if (code === 409) return
  assert.equal(code, 200)
  await a('rotation/respond', { id, version: 2, action: '批准' }, 409)
  assert.equal((await entry(a, future)).shiftId, 'early')
})
test('T22 未来离职待生效时，不应无预警地批准离职后才发生的假期', async (t) => {
  const { a, m, s } = await fixture(t)
  const end = day(future, -1)
  const { id } = await s.save('requests', {
    employeeId,
    type: '离职',
    startDate: end,
    reason: '离职交接安排',
  })
  await a('decide', { id, approve: true, comment: '离职日期已确认' })
  const code = await statusOf(async () => {
    const req = await holiday(s, future)
    await m('decide', { id: req, approve: true })
  })
  assert.equal(code, 409)
})
test('T23 新人建档后临时推迟入职时，不应继续按原入职日下发整套入职任务', async (t) => {
  const { a } = await fixture(t)
  const { id } = await a.save('employees', {
    name: '入职测试',
    code: 'QA-TEST-HIRE',
    hireDate: future,
    position: '技术员',
    department: '生产部',
    onboard: true,
  })
  const old = await a.profile(id)
  const amended = day(future, 45)
  const list = async () =>
    (await a('lifecycle?app=onboard&employeeId=' + id + '&filter=' + encodeURIComponent('待办'))).items
  const tasks = await list()
  assert.equal(tasks.length, 3)
  await a.save('employees', { ...old, hireDate: amended })
  const updated = await list()
  assert.equal(updated.length, 3)
  for (const task of tasks) {
    const fresh = updated.find((x) => x.id === task.id)
    assert.equal(fresh.anchor, amended)
    assert.equal(fresh.due, day(task.due, 45))
  }
})
const planExit = async (s, a, end) => {
  const { id } = await s.save('requests', {
    employeeId,
    type: '离职',
    startDate: end,
    reason: '提前办好离职计划',
  })
  await a('decide', { id, approve: true, comment: '按时办理离职' })
  return id
}
async function expectedExit(t, client, end) {
  // 只移动本测试进程内 JavaScript 时钟。重新登录，避免把旧会话自然到期误当作账号已停用。
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(end + 'T08:00:00+08:00') })
  const hr = await client('admin')
  const status = (await hr.profile()).status
  const guest = await client()
  const login = await guest('login', { username: 'staff', password: 'Qinghe2026!' }, null)
  assert.deepEqual({ status, login }, { status: '离职', login: 401 })
}
test('T24 已审批离职按期生效，重新登录也不能再进入系统', async (t) => {
  const { a, s, client } = await fixture(t)
  await planExit(s, a, future)
  await expectedExit(t, client, future)
})
test('T25 已先批准未来假期，再批更早的离职，不能无提示地导致离职当日仍在职', async (t) => {
  const { a, m, s, client } = await fixture(t)
  const leave = await holiday(s, next)
  await m('decide', { id: leave, approve: true })
  const { id } = await s.save('requests', {
    employeeId,
    type: '离职',
    startDate: future,
    reason: '提前办好离职计划',
  })
  await a('decide', { id, approve: true, comment: '按时办理离职' }, 409)
  await a('cancel', { id: leave, reason: '先销假再离职' })
  await a('decide', { id, approve: true, comment: '已核销假期' })
  await expectedExit(t, client, future)
})
test('T26 离职已定后批量工资候选不应再包含离职后下个月的员工', async (t) => {
  const { a, s } = await fixture(t)
  await planExit(s, a, future)
  const due = day(later + '-01', 33).slice(0, 7)
  const { list } = await a('payroll/drafts?month=' + due)
  assert.ok(!list.some((x) => x.id === employeeId))
})
test('T27 待离职员工不得新发离职后月份工资，防止到期离职受阻', async (t) => {
  const { a, s, client } = await fixture(t)
  await planExit(s, a, future)
  const month = day(later + '-01', 33).slice(0, 7)
  await a.save('payroll', { ...newSlip('已发布'), month }, 409)
  await expectedExit(t, client, future)
})
test('T28 离职计划撤销后工资候选恢复，离职交接待办同步撤回', async (t) => {
  const { a, s } = await fixture(t)
  const month = day(later + '-01', 33).slice(0, 7)
  const id = await planExit(s, a, future)
  const handover = async () =>
    (
      await a('lifecycle?app=handover&employeeId=' + employeeId + '&filter=' + encodeURIComponent('待办'))
    ).items.filter((x) => x.anchor === future)
  assert.ok((await handover()).length > 0)
  await a('cancel', { id, reason: '双方同意取消离职计划' })
  assert.equal((await handover()).length, 0)
  const { list } = await a('payroll/drafts?month=' + month)
  assert.ok(list.some((x) => x.id === employeeId))
})
test('T29 待离职员工仍能发放最后一个月工资，核薪人可见当月离职提示', async (t) => {
  const { a, s, client } = await fixture(t)
  await planExit(s, a, future)
  const { id } = await a.save('payroll', newSlip())
  const { selected, token } = await a('payroll/preview', { ids: [id] })
  assert.match(selected[0].warning, /离职/)
  await a('payroll/publish', { ids: [id], token, reason: '发放离职当月工资' })
  assert.equal((await s.pay(id)).slip.status, '已发布')
  await expectedExit(t, client, future)
})
test('T30 待生效离职遇到任职信息变化，日期已到但仍须管理员复核时也必须停止登录', async (t) => {
  const { a, s, client } = await fixture(t)
  const id = await planExit(s, a, future)
  await a.save('employees', { ...(await a.profile()), position: '临时协助交接' })
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse(future + 'T08:00:00+08:00') })
  const hr = await client('admin')
  const state = await hr.state()
  assert.equal(state.requests.find((x) => x.id === id).effect, '需复核')
  const guest = await client()
  await guest('login', { username: 'staff', password: 'Qinghe2026!' }, 401)
})
