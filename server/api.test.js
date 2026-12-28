import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { connect, day } from './db.js'
import { createApp } from './index.js'
import { attendanceStatus } from './service.js'

const password = 'Qinghe2026!'
async function fixture(t, demo = true, dbFile = ':memory:') {
  const db = connect(dbFile, demo, demo ? undefined : 'test-company-123')
  const server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  })
  const client = () => {
    let cookie = ''
    const request = async (route, body, status = 200, headers = {}) => {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + route, {
        method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', cookie, ...headers },
        body: body ? JSON.stringify(body) : undefined,
      })
      cookie = response.headers.get('set-cookie')?.split(';')[0] ?? cookie
      const data = await response.json()
      if (status === null) return response.status
      assert.equal(response.status, status, route + ' ' + (data?.error || ''))
      if (status >= 400) assert.ok(data.error)
      else if (body) assert.equal(data.ok, true)
      return data
    }
    request.save = (key, row, status) => request('save', { key, row }, status)
    return request
  }
  async function login(username, pw = password) {
    const c = client()
    await c('login', { username, password: pw })
    return c
  }
  return { db, login, client }
}

test('登录、Cookie 会话及接口访问范围', async (t) => {
  const { client, login } = await fixture(t)
  const visitor = client()
  assert.deepEqual(await visitor('info'), { demo: true })
  await visitor('state', null, 401)
  await visitor('login', { username: 'admin', password: 'incorrect' }, 401)
  await visitor('login', { username: 'admin', password }, 403, { origin: 'https://example.org' })
  const [a, m, s] = await Promise.all(['admin', 'manager', 'staff'].map((x) => login(x)))
  const [all, team, mine] = await Promise.all([a('state'), m('state'), s('state')])
  assert.equal(all.employees.length, 126)
  assert.equal(all.departments.length, 6)
  assert.ok(all.attendance.length > 3400)
  assert.ok(all.accounts.every((x) => !('hash' in x)))
  assert.equal(mine.employees.length, 1)
  assert.equal(team.employees.length, 52)
  for (const scope of [mine, team]) {
    assert.ok(scope.employees.every((x) => x.department === '生产部' && !('salary' in x)))
    for (const key of ['requests', 'reviews', 'attendance'])
      assert.ok(scope[key].every((x) => scope.employees.some((e) => e.id === x.employeeId)))
    assert.ok(scope.payroll.every((x) => x.employeeId === scope.user.employeeId && x.status === '已发布'))
    for (const key of ['accounts', 'logs', 'candidates']) assert.equal(scope[key].length, 0)
  }
  await m.save('employees', { id: 'e11', salary: 80000 }, 403)
  await m.save('attendance', { employeeId: 'e1', date: all.today }, 403)
  await s.save('reviews', {}, 403)
  await s.save('requests', { employeeId: 'e1' }, 403)
  await s('logout', {})
  await s('state', null, 401)
})

test('员工录入、整批导入校验与回滚、部门级联更新', async (t) => {
  const { login } = await fixture(t)
  const a = await login('admin')
  const r = { code: 'NEW1', name: '李丽', department: '研发部', position: '工程师' }
  await a('import', { rows: [r, { ...r, code: 'new1' }] }, 409)
  assert.equal((await a('state')).employees.length, 126)
  await a('import', { rows: [r, { ...r, code: 'NEW2', hireDate: '2025-02-29' }] }, 400)
  await a('import', { rows: [r] })
  const current = await a('state')
  assert.equal(current.employees.length, 127)
  const dep = current.departments.find((x) => x.name === r.department)
  await a.save('departments', { id: dep.id, name: '技术中心' })
  assert.equal((await a('state')).employees.find((x) => x.code === r.code).department, '技术中心')
  await a.save('employees', { ...r, code: 'NEW3' }, 400)
  await a.save('employees', { id: 'e1', status: '离职' }, 400)
})

test('请假审批隔离、自审拦截、审批幂等、排班保护', async (t) => {
  const { login } = await fixture(t)
  const a = await login('admin'),
    m = await login('manager'),
    s = await login('staff')
  const { today } = await s('state')
  const startDate = day(today, 6),
    endDate = day(today, 8)
  const row = { employeeId: 'e12', startDate, endDate, type: '请假', reason: '年假', status: '已通过' }
  await s.save('requests', row)
  await s.save('requests', row, 400)
  const r = (await s('state')).requests.find((x) => x.reason === '年假')
  assert.equal(r.status, '待审批')
  await s('decide', { id: r.id, approve: true }, 403)
  const outcomes = await Promise.all([
    m('decide', { id: r.id, approve: true }, null),
    a('decide', { id: r.id, approve: true }, null),
  ])
  assert.deepEqual(outcomes.sort(), [200, 409])
  assert.equal(
    (await s('state')).attendance.filter(
      (x) => x.date >= startDate && x.date <= endDate && x.status === '请假',
    ).length,
    3,
  )
  const schedule = { employeeIds: ['e12'], startDate, endDate: day(endDate, 1), shiftId: 'night' }
  assert.deepEqual(await m('schedule', schedule), { ok: true, count: 1, skipped: 3 })
  await m('schedule', { ...schedule, employeeIds: ['e12', 'e1'] }, 403)
  await m.save('attendance', { employeeId: 'e12', date: startDate, shiftId: 'early' }, 400)
  await m.save('requests', { ...row, employeeId: 'e11' })
  const own = (await m('state')).requests.find((x) => x.employeeId === 'e11')
  await m('decide', { id: own.id, approve: true }, 403)
  await a('decide', { id: own.id, approve: false, comment: '错峰安排' })
  assert.equal((await m('state')).requests.find((x) => x.id === own.id).status, '已驳回')
})

test('人事审批回写、离职停号及会话撤销', async (t) => {
  const { login, client } = await fixture(t)
  const a = await login('admin'),
    m = await login('manager'),
    s = await login('staff')
  const { today: startDate } = await s('state')
  async function submit(employeeId, type, extra = {}) {
    await (employeeId==='e13'?m:s).save('requests', { employeeId, startDate, type, reason: '测试' + type, ...extra })
    const row = (await a('state')).requests.find((x) => x.reason === '测试' + type)
    await m('decide', { id: row.id, approve: true }, 403)
    await a('decide', { id: row.id, approve: true })
  }
  await submit('e13', '转正')
  await submit('e12', '晋升', { targetLevel: 'P7', targetPosition: '生产主管' })
  const team = await m('state')
  assert.equal(team.employees.find((x) => x.id === 'e13').status, '正式')
  assert.equal(team.employees.find((x) => x.id === 'e12').level, 'P7')
  await submit('e12', '调岗', { targetDepartment: '研发部' })
  assert.equal(
    (await m('state')).employees.some((x) => x.id === 'e12'),
    false,
  )
  assert.equal((await s('state')).employees[0].department, '研发部')
  await submit('e12', '离职')
  await s('state', null, 401)
  await client()('login', { username: 'staff', password }, 401)
  await a('disable', { username: 'staff', disabled: false }, 400)
})

test('考勤补签、上下班打卡、班次规则', async (t) => {
  const { login } = await fixture(t)
  const m = await login('manager'),
    s = await login('staff')
  const { today } = await s('state')
  await s('punch', { kind: 'out' }, 400)
  await s('punch', { kind: 'in' })
  await s('punch', { kind: 'in' }, 409)
  await s('punch', { kind: 'out' })
  const result = await m('schedule', {
    startDate: today,
    endDate: today,
    employeeIds: ['e12'],
    shiftId: 'night',
  })
  assert.equal(result.skipped, 1)
  const startDate = day(today, 2)
  await m.save('attendance', { date: startDate, employeeId: 'e12', shiftId: 'night', inTime: '19:59' })
  await s.save('requests', {
    employeeId: 'e12',
    type: '补卡',
    startDate,
    outTime: '05:01',
    reason: '补下班卡',
  })
  const { id } = (await s('state')).requests.find((x) => x.reason === '补下班卡')
  await m('decide', { id, approve: true })
  const rec = (await s('state')).attendance.find((x) => x.date === startDate)
  assert.equal(rec.hours, 8.03)
  assert.equal(rec.status, '正常')
  const shift = { start: '20:00', end: '05:00', breakMinutes: 60 }
  const raw = { inTime: '20:04', outTime: '', date: '2026-01-01' }
  assert.equal(attendanceStatus(raw, shift, '2026-01-02 04:22:00').status, '迟到')
  assert.equal(attendanceStatus(raw, shift, '2026-01-02 05:22:00').status, '缺卡')
})

test('薪资汇总、未发布不可见、已发布锁定、考核权重', async (t) => {
  const { login } = await fixture(t)
  const a = await login('admin'),
    m = await login('manager'),
    s = await login('staff')
  const payroll = {
    employeeId: 'e12',
    month: '2030-11',
    base: 1234.25,
    bonus: 1.17,
    deduction: 33.22,
    total: 999,
  }
  await m.save('payroll', payroll, 403)
  await a.save('payroll', payroll)
  await a.save('payroll', payroll, 409)
  const row = (await a('state')).payroll.find((x) => x.month === payroll.month)
  assert.equal(row.total, 1202.2)
  assert.equal(
    (await s('state')).payroll.some((x) => x.id === row.id),
    false,
  )
  await a.save('payroll', { id: row.id, status: '已发布' })
  await a.save('payroll', { id: row.id, bonus: 300 }, 400)
  assert.equal(
    (await s('state')).payroll.some((x) => x.id === row.id),
    true,
  )
  const review = { employeeId: 'e12', period: '独立周期', goal: '交付准时率', weight: 60, score: null }
  await m.save('reviews', review)
  await m.save('reviews', { ...review, weight: 41 }, 400)
  await m.save('reviews', { ...review, weight: 40, score: 101 }, 400)
  await m.save('reviews', { ...review, weight: 40, score: 0 })
  assert.deepEqual(
    (await s('state')).reviews.filter((x) => x.period === review.period).map((x) => x.score),
    [0, null],
  )
})

test('企业空库、密码轮换、跨会话停用与数据库重开', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qinghe-'))
  const dbFile = join(dir, 'company.sqlite')
  try {
    await t.test('从空库开户与停用', async (t) => {
      const { login, client } = await fixture(t, false, dbFile)
      const a = await login('admin', 'test-company-123')
      const d = await a('state')
      assert.equal(d.demo, false)
      assert.equal(d.employees.length, 1)
      assert.equal(d.attendance.length, 0)
      await a.save('employees', { code: 'T2', name: '测试', department: '管理部', position: '专员' })
      const employeeId = (await a('state')).employees.find((x) => x.code === 'T2').id
      const account = { employeeId, username: 'demo2', password: 'new-staff-password', role: 'staff' }
      await a('account', account)
      const x = await login(account.username, account.password)
      const y = await login(account.username, account.password)
      await x('password', { oldPassword: account.password, password: 'updated-12345' })
      await y('state', null, 401)
      await a('disable', { username: 'ADMIN', disabled: true }, 400)
      await a('disable', { username: 'demo2', disabled: true })
      await x('state', null, 401)
      await client()('login', { username: 'demo2', password: 'updated-12345' }, 401)
    })
    const db = connect(dbFile, false)
    assert.equal(db.one('SELECT count(*) AS count FROM employees').count, 2)
    assert.equal(db.one("SELECT disabled FROM accounts WHERE username='demo2'").disabled, 1)
    db.close()
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
test('主管不能自行给本人打主管分、自改考勤或通过排班改本人记录，已用班次工时锁定', async (t) => {
  const { login } = await fixture(t)
  const a = await login('admin'),
    m = await login('manager')
  const { today } = await m('state')
  await m.save('reviews', { employeeId: 'e11', goal: '达标', period: '测试', weight: 100, score: 100 }, 403)
  await m.save('attendance', { employeeId: 'e11', date: today, inTime: '07:50' }, 403)
  const result = await m('schedule', {
    employeeIds: ['e11', 'e15'],
    startDate: day(today, 2),
    endDate: day(today, 2),
    shiftId: 'day',
  })
  assert.deepEqual(result, { ok: true, count: 1, skipped: 1 })
  await a.save('shifts', { id: 'early', start: '08:30' }, 409)
  await a.save('shifts', { id: 'early', name: '早间班' })
  await m('punch', { kind: 'in' })
})

test('按月加载考勤，保留跨月周及工作台日期范围，维持员工与部门权限', async (t) => {
  const { login } = await fixture(t)
  const a = await login('admin'),
    m = await login('manager'),
    s = await login('staff')
  const { today } = await s('state')
  const first = day(today, 200).slice(0, 7) + '-01'
  const next = day(first, 32).slice(0, 7) + '-01'
  await a('schedule', {
    employeeIds: ['e1', 'e12', 'e13'],
    startDate: day(first, -8),
    endDate: day(next, 7),
    shiftId: 'early',
  })
  const route = 'state?month=' + first.slice(0, 7)
  for (const [c, n] of [
    [s, 1],
    [m, 2],
    [a, 3],
  ]) {
    const { attendance } = await c(route)
    assert.equal(attendance.filter((x) => x.date === day(first, -7)).length, n)
    assert.equal(attendance.filter((x) => x.date === day(next, 6)).length, n)
    assert.ok(attendance.some((x) => x.date === today))
    assert.ok(!attendance.some((x) => x.date === day(first, -8) || x.date === day(next, 7)))
  }
  await s('state?month=2026-13', null, 400)
})

test('打卡和审批后，旧考勤表单不得覆盖新值', async (t) => {
  const { login } = await fixture(t)
  const a = await login('admin'),
    s = await login('staff')
  const d = await a('state')
  const row = d.attendance.find((x) => x.employeeId === 'e12' && x.date === d.today)
  await s('punch', { kind: 'in' })
  await a.save('attendance', { ...row, inTime: '06:00' }, 409)
  const employee = d.employees.find((x) => x.id === 'e27')
  await a('decide', { id: d.requests.find((x) => x.type === '晋升').id, approve: true })
  await a.save('employees', { ...employee, name: '姓名更正' }, 409)
})

test('运行中备份，恢复后数据完整、会话清空，拒绝覆盖原文件', async (t) => {
  const { snapshot } = await import('./backup.js')
  const dir = mkdtempSync(join(tmpdir(), 'qinghe-backup-'))
  const file = join(dir, 'company.sqlite'),
    target = join(dir, 'snapshot.sqlite')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const { login } = await fixture(t, false, file)
  const a = await login('admin', 'test-company-123')
  await a.save('departments', { name: '测试部门' })
  await a('keys', {
    name: '恢复测试',
    username: 'admin',
    expires: day((await a('state')).today, 1),
    scopes: ['employees:read'],
  })
  await snapshot(file, target)
  assert.equal((await a('keys')).keys[0].revoked, false)
  await assert.rejects(snapshot(file, target), { code: 'EEXIST' })
  const copy = connect(target, false)
  try {
    assert.equal(copy.one('SELECT revoked FROM integration_keys').revoked, 1)
    assert.equal(copy.one('SELECT count(*) AS n FROM departments').n, 2)
    assert.equal(copy.one('SELECT count(*) AS n FROM sessions').n, 0)
  } finally {
    copy.close()
  }
  assert.equal((await a('state')).departments.length, 2)
})
