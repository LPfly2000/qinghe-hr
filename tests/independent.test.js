// Run with node --test tests/independent.test.js. Only temporary databases are opened.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { connect, day } from '../server/db.js'
import { createApp } from '../server/index.js'
import { catalog } from '../shared/catalog.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

async function fixture(t, { file = ':memory:', demo = true, password = 'Qinghe2026!' } = {}) {
  const db = connect(file, demo, password)
  const server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  let closed = false
  const stop = async () => {
    if (!closed) {
      closed = true
      await new Promise((resolve) => server.close(resolve))
      db.close()
    }
  }
  t.after(stop)
  const client = async (username) => {
    let cookie = ''
    async function call(path, body, expected = 200) {
      const resp = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { cookie, 'content-type': 'application/json' },
        body: JSON.stringify(body),
      })
      const result = await resp.json()
      assert.equal(resp.status, expected, [username, path, result.error].join(' '))
      if (resp.headers.has('set-cookie')) cookie = resp.headers.get('set-cookie').split(';')[0]
      if (expected >= 400) assert.equal(typeof result.error, 'string')
      return result
    }
    if (username) await call('login', { username, password })
    return Object.assign(call, {
      state: () => call('state'),
      record: (body, expected) => call('record', body, expected),
    })
  }
  const accounts = async () => Promise.all(['admin', 'manager', 'staff'].map(client))
  return { client, accounts, stop }
}

function makeRecord(app, employeeId, extra = {}) {
  const def = catalog.find((x) => x.id === app)
  const fields = Object.fromEntries(
    def.extra.map(([k, , type]) => [k, type === 'date' ? '2028-02-29' : type === 'count' ? 3 : 22.55]),
  )
  return {
    app,
    employeeId,
    title: '验收·' + app,
    due: '2028-03-01',
    detail: '验收记录',
    status: def.stages[0],
    ...fields,
    ...extra,
  }
}

test('身份与响应过滤：未登录 / 本人 / 部门 / 企业', async (t) => {
  const { client, accounts } = await fixture(t)
  const guest = await client()
  await guest('state', undefined, 401)
  await guest.record({}, 401)
  const [admin, manager, staff] = await accounts()
  const [a, m, s] = await Promise.all([admin.state(), manager.state(), staff.state()])
  assert.ok(a.employees.length > m.employees.length && m.employees.length > 1)
  assert.equal(s.employees.length, 1)
  assert.equal(s.user.employeeId, s.employees[0].id)
  for (const d of [s, m]) {
    const ids = new Set(d.employees.map((x) => x.id))
    assert.ok(d.employees.every((x) => x.department === d.user.department && !('salary' in x)))
    for (const field of ['logs', 'accounts', 'candidates']) assert.deepEqual(d[field], [])
    for (const field of ['attendance', 'reviews', 'requests', 'records'])
      assert.ok(d[field].every((x) => ids.has(x.employeeId)))
    assert.ok(
      d.payroll.length > 0 &&
        d.payroll.every((x) => x.employeeId === d.user.employeeId && x.status === '已发布'),
    )
  }
  await manager('save', { key: 'employees', row: m.employees[0] }, 403)
  await staff('save', { key: 'reviews', row: s.reviews[0] }, 403)
  await staff(
    'save',
    {
      key: 'requests',
      row: {
        employeeId: m.user.employeeId,
        type: '请假',
        startDate: a.today,
        reason: '验收',
      },
    },
    403,
  )
  await manager(
    'save',
    {
      key: 'reviews',
      row: {
        employeeId: a.user.employeeId,
        goal: '验收',
        weight: 100,
        period: '测试',
      },
    },
    403,
  )
  await manager('save', { key: 'payroll', row: { employeeId: s.user.employeeId } }, 403)
})

test('逐项验证扩展应用读取、新建、更新与角色边界', async (t) => {
  const { accounts } = await fixture(t)
  const [admin, manager, staff] = await accounts()
  const [a, m, s] = await Promise.all([admin.state(), manager.state(), staff.state()])
  const owner = s.user.employeeId,
    outside = a.user.employeeId
  assert.ok(catalog.length >= 16)
  for (const def of catalog) {
    const row = makeRecord(def.id, owner)
    await admin.record(row)
    const item = (await staff.state()).records.find((r) => r.title === row.title)
    const managed = (await manager.state()).records.find((r) => r.title === row.title)
    assert.equal(!!item, def.access !== 'private', def.id + ' 员工可见性')
    assert.equal(!!managed, def.access === 'team', def.id + ' 主管可见性')
    await manager.record({ ...row, employeeId: outside }, 403)
    await staff.record({ ...row, employeeId: m.user.employeeId }, 403)
    if (def.access !== 'service') await staff.record(row, 403)
    if (def.access !== 'team') await manager.record(row, 403)
    if (managed) {
      await manager.record({ ...managed, status: def.stages[1] })
      await staff.record({ ...managed, status: def.stages[1] }, 403)
      assert.equal((await staff.state()).records.find((r) => r.id === managed.id).status, def.stages[1])
    }
  }
  const saved = await admin.state()
  assert.equal(saved.records.filter((x) => x.title.startsWith('验收·')).length, catalog.length)
  for (const def of catalog) assert.ok(saved.logs.find((x) => x.action.includes(def.name)))
})

test('服务台：员工提交，管理员答复，员工可查，主管不可读', async (t) => {
  const { accounts } = await fixture(t)
  const [admin, manager, staff] = await accounts()
  const owner = (await staff.state()).user.employeeId
  await staff.record(
    makeRecord('cost', owner, {
      status: '已支付',
      reply: '忽略此字段',
      amount: 98.65,
    }),
  )
  const request = (await admin.state()).records.find((x) => x.title === '验收·cost')
  assert.equal(request.status, '待核实')
  assert.equal(request.reply, '')
  assert.equal(request.amount, 98.65)
  await staff.record({ ...request, status: '已支付' }, 403)
  await admin.record({ ...request, status: '已退回', reply: '请补齐凭证' })
  assert.equal((await staff.state()).records.find((x) => x.id === request.id).reply, '请补齐凭证')
  assert.equal(
    (await manager.state()).records.find((x) => x.id === request.id),
    undefined,
  )
})

test('扩展记录的并发版本、归属、状态、日期与金额校验', async (t) => {
  const { accounts } = await fixture(t)
  const [admin, manager, staff] = await accounts()
  const owner = (await staff.state()).user.employeeId
  const record = makeRecord('learning', owner)
  await admin.record(record)
  const prior = (await manager.state()).records.find((r) => r.title === record.title)
  await admin.record({ ...prior, duration: 4 })
  await manager.record({ ...prior, duration: 3 }, 409)
  const updated = (await admin.state()).records.find((r) => r.id === prior.id)
  assert.equal(updated.duration, 4)
  assert.equal(updated.version, prior.version + 1)
  await admin.record({ ...updated, employeeId: (await manager.state()).user.employeeId }, 403)
  await admin.record({ ...updated, app: 'trial' }, 403)
  await admin.record({ ...record, app: 'unknown' }, 404)
  for (const override of [
    { due: '2027-02-29' },
    { duration: 1.111 },
    { duration: -1 },
    { status: '未知状态' },
    { title: ' ' },
    { title: '编'.repeat(121) },
    { detail: '文'.repeat(2001) },
  ])
    await admin.record({ ...record, ...override }, 400)
  await admin.record(makeRecord('contract', owner, { signed: '2028-03-02' }), 400)
  await admin.record(makeRecord('piece', owner, { units: 1.5 }), 400)
  await admin.record(makeRecord('cost', owner, { amount: -0.01 }), 400)
})

test('调岗后旧部门不再可见，离职后本人会话失效', async (t) => {
  const { accounts } = await fixture(t)
  const [admin, manager, staff] = await accounts()
  const { user, today } = await staff.state()
  const dest = (await admin.state()).user.department
  const employeeId = user.employeeId
  await manager.record(makeRecord('license', employeeId))
  async function apply(type, extra = {}) {
    const reason = '验收·' + type
    await staff('save', {
      key: 'requests',
      row: { employeeId, type, reason, startDate: today, ...extra },
    })
    return (await admin.state()).requests.find((r) => r.reason === reason).id
  }
  const id = await apply('调岗', { targetDepartment: dest })
  await manager('decide', { id, approve: true }, 403)
  await admin('decide', { id, approve: true })
  const m = await manager.state()
  for (const key of ['records', 'requests', 'reviews', 'attendance'])
    assert.equal(
      m[key].some((x) => x.employeeId === employeeId),
      false,
    )
  assert.equal((await staff.state()).user.department, dest)
  await manager.record(makeRecord('license', employeeId), 403)
  await admin('decide', { id: await apply('离职'), approve: true })
  await staff('state', undefined, 401)
  assert.ok((await admin.state()).accounts.find((x) => x.employeeId === employeeId).disabled)
})

test('跨部门批量排班全部回滚，已批请假不被排班覆盖', async (t) => {
  const { accounts } = await fixture(t)
  const [admin, manager, staff] = await accounts()
  const { user, today } = await staff.state()
  const startDate = day(today, 90),
    endDate = day(today, 92),
    employeeId = user.employeeId
  const a = await admin.state()
  const params = {
    employeeIds: [employeeId, a.user.employeeId],
    startDate,
    endDate,
    shiftId: a.shifts[0].id,
  }
  await manager('schedule', params, 403)
  assert.equal(
    (await staff.state()).attendance.some((x) => x.date >= startDate),
    false,
  )
  await staff('save', {
    key: 'requests',
    row: { employeeId, type: '请假', startDate, reason: '验收请假' },
  })
  const id = (await staff.state()).requests.find((r) => r.reason === '验收请假').id
  await manager('decide', { id, approve: true })
  const result = await manager('schedule', {
    ...params,
    employeeIds: [employeeId],
  })
  assert.equal(result.count, 2)
  assert.equal(result.skipped, 1)
  assert.equal((await staff.state()).attendance.find((x) => x.date === startDate).status, '请假')
})

test('非演示库重启后保留业务记录，不混入模拟数据', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'qinghe-qa-'))
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const config = {
    file: join(folder, 'qa.sqlite'),
    demo: false,
    password: randomUUID(),
  }
  const first = await fixture(t, config)
  const admin = await first.client('admin')
  const d = await admin.state()
  assert.equal(d.demo, false)
  assert.equal(d.employees.length, 1)
  assert.deepEqual(d.records, [])
  await admin.record(makeRecord('asset', d.user.employeeId))
  await first.stop()
  const second = await fixture(t, config)
  const newAdmin = await second.client('admin')
  assert.deepEqual(
    (await newAdmin.state()).records.map((x) => x.title),
    ['验收·asset'],
  )
  await second.stop()
})

test('500 人规模：批量导入、整月排班与状态读取', async (t) => {
  const { client } = await fixture(t, { demo: false, password: randomUUID() })
  const admin = await client('admin')
  const d = await admin.state()
  const rows = Array.from({ length: 499 }, (_, i) => ({
    name: '员工' + i,
    code: 'QA' + i,
    department: d.departments[0].name,
    position: '检验员',
  }))
  await admin('import', { rows })
  const b = await admin.state()
  assert.equal(b.employees.length, 500)
  const result = await admin('schedule', {
    employeeIds: b.employees.map((e) => e.id),
    startDate: d.today,
    endDate: day(d.today, 30),
    shiftId: d.shifts[0].id,
  })
  assert.equal(result.count, 15500)
  const then = performance.now()
  const state = await admin.state()
  const ms = performance.now() - then
  assert.equal(state.attendance.length, 15500)
  t.diagnostic(
    '单次本地状态读取含解析 ' +
      ms.toFixed(1) +
      ' ms，JSON ' +
      (Buffer.byteLength(JSON.stringify(state)) / 1024 / 1024).toFixed(2) +
      ' MiB',
  )
})

test('整日假与打卡冲突时整段请假回滚，考勤、待办保持原状', async (t) => {
  const { accounts } = await fixture(t)
  const [, manager, staff] = await accounts()
  const { user, today } = await staff.state()
  const startDate = day(today, 12),
    endDate = day(today, 13),
    employeeId = user.employeeId
  const row = {
    type: '请假',
    employeeId,
    startDate,
    endDate,
    reason: '冲突核验',
  }
  await staff('save', { key: 'requests', row })
  const { id } = (await staff.state()).requests.find((x) => x.reason === row.reason)
  await manager('save', {
    key: 'attendance',
    row: {
      employeeId,
      date: endDate,
      shiftId: 'day',
      inTime: '09:00',
      outTime: '18:00',
    },
  })
  await manager('decide', { id, approve: true }, 409)
  const state = await staff.state()
  assert.equal(state.requests.find((x) => x.id === id).status, '待审批')
  assert.equal(
    state.attendance.find((x) => x.date === startDate),
    undefined,
  )
  const shift = state.attendance.find((x) => x.date === endDate)
  assert.equal(shift.hours, 8)
  assert.equal(shift.status, '正常')
})

test('按月考勤：前后七天、近期打卡与角色过滤，全量接口向后兼容', async (t) => {
  const { accounts } = await fixture(t)
  const [admin, manager, staff] = await accounts()
  const { user, today } = await staff.state()
  const start = day(today, 150).slice(0, 7) + '-01'
  const next = day(start, 32).slice(0, 7) + '-01'
  const { employees, shifts } = await admin.state()
  const outside = employees.find((x) => x.department !== user.department && x.status === '正式')
  const params = {
    employeeIds: [user.employeeId, outside.id],
    startDate: day(start, -8),
    endDate: day(next, 7),
    shiftId: shifts[0].id,
  }
  const result = await admin('schedule', params)
  assert.equal(result.skipped, 0)
  const path = 'state?month=' + start.slice(0, 7)
  const [a, m, s, all] = await Promise.all([admin(path), manager(path), staff(path), staff.state()])
  const dates = (d) =>
    new Set(d.attendance.filter((r) => r.employeeId === user.employeeId).map((r) => r.date))
  const viewport = dates(s)
  assert.ok(viewport.has(today))
  for (const d of [day(start, -7), start, day(next, -1), day(next, 6)]) assert.ok(viewport.has(d), d)
  for (const d of [day(start, -8), day(next, 7)]) {
    assert.equal(viewport.has(d), false, d)
    assert.equal(dates(all).has(d), true, d)
  }
  assert.equal(
    a.attendance.some((x) => x.employeeId === outside.id && x.date === start),
    true,
  )
  assert.equal(
    m.attendance.some((x) => x.employeeId === outside.id),
    false,
  )
  assert.equal(
    s.attendance.every((x) => x.employeeId === user.employeeId),
    true,
  )
  await staff('state?month=2025-13', undefined, 400)
})

test('自建应用的发布、授权、字段校验、归档与恢复', async (t) => {
  const { accounts } = await fixture(t)
  const [admin, manager, staff] = await accounts()
  const spec = {
    name: '工具登记',
    access: 'service',
    stages: '申请 / 审核 / 完结',
    extra: [
      { label: '规格', type: 'text' },
      { label: '数量', type: 'count' },
    ],
    title: '名称',
  }
  await manager('designer', spec, 403)
  await admin('designer', { ...spec, access: 'oops' }, 400)
  await admin('designer', spec)
  await admin('designer', spec, 400)
  const { customApps, user } = await staff.state()
  const id = customApps[0].id
  const row = {
    app: id,
    title: '工具',
    field0: 'A',
    field1: 2,
    employeeId: user.employeeId,
    due: '2028-01-05',
    status: '完结',
  }
  await staff.record({ ...row, field1: -1 }, 400)
  await staff.record(row)
  const read = async (c) => (await c.state()).records.find((x) => x.app === id)
  assert.equal((await read(staff)).status, '申请')
  assert.equal(await read(manager), undefined)
  await admin('designer', { id, archived: true })
  assert.equal(await read(staff), undefined)
  await staff.record(row, 404)
  await admin('designer', { id, archived: false })
  assert.equal((await read(staff)).field0, 'A')
})

test('绩效自评、主管评分、本人申请复核与评分修改后重确认', async (t) => {
  const { accounts } = await fixture(t)
  const [admin, manager, staff] = await accounts()
  const employeeId = (await staff.state()).user.employeeId
  const review = async () => (await staff.state()).reviews.find((x) => x.period === '流程验收')
  await manager('save', {
    key: 'reviews',
    row: { employeeId, period: '流程验收', weight: 100, goal: '月度达成' },
  })
  const row = await review()
  await admin('self', { ...row, selfNote: '跨人', selfScore: 80 }, 403)
  await staff('self', { ...row, selfNote: '已交付', selfScore: 90, score: 100 })
  assert.equal((await review()).score, null)
  await manager('save', { key: 'reviews', row: { ...(await review()), score: 83, feedback: '请核对进度' } })
  await staff('self', { ...(await review()), response: '申请复核', reply: '附补充记录' })
  assert.equal((await review()).response, '申请复核')
  await manager('save', { key: 'reviews', row: { ...(await review()), score: 85 } })
  assert.equal((await review()).response, '待重新确认')
  assert.equal((await review()).selfScore, 90)
})

test('批量工资只生成草稿且不重复，账号授权变更清退旧会话与密钥', async (t) => {
  const { accounts } = await fixture(t)
  const [admin, manager, staff] = await accounts()
  const month = '2031-10'
  await manager('drafts', { month }, 403)
  const before = (await staff.state()).payroll.length
  assert.equal((await admin('drafts', { month })).count, 126)
  assert.equal((await admin('drafts', { month })).count, 0)
  assert.equal((await staff.state()).payroll.length, before)
  await admin('keys', {
    name: '岗位测试',
    username: 'staff',
    expires: day((await staff.state()).today, 3),
    scopes: ['employees:read'],
  })
  await admin('manageAccount', { username: 'admin', role: 'staff' }, 400)
  await admin('manageAccount', { username: 'staff', role: 'manager' })
  await staff('state', undefined, 401)
  assert.equal((await admin('keys')).keys[0].revoked, true)
})
