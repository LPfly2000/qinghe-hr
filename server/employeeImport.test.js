import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { employeeQualitySummary } from './employeeImport.js'
import { connect, now } from './db.js'
import { createApp } from './index.js'
const password = 'Ephemeral!79'
async function fixture(t, demo = false) {
  const db = connect(':memory:', demo, password)
  const server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const root = 'http://127.0.0.1:' + server.address().port + '/api/'
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  })
  const login = async (username) => {
    let cookie = ''
    const call = async (path, body, status = 200) => {
      const response = await fetch(root + path, {
        method: body ? 'POST' : 'GET',
        headers: { cookie, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
      const result = await response.json()
      if (Array.isArray(status)) assert.ok(status.includes(response.status))
      else assert.equal(response.status, status, path + ' · ' + (result.error || ''))
      return result
    }
    await call('login', { username, password: demo ? 'Qinghe2026!' : password })
    return call
  }
  const admin = await login('admin')
  return {
    db,
    login,
    admin,
    preview: (body, status) => admin('employee-import/preview', body, status),
    commit: (body, token, status) => admin('employee-import/commit', { ...body, token }, status),
  }
}
const make = (code, extra = {}) => ({
  code,
  name: '同事' + code,
  department: '管理部',
  position: '工程师',
  ...extra,
})
const snapshot = (db) =>
  [
    'employees',
    'departments',
    'organization_events',
    'employee_changes',
    'pay_rates',
    'logs',
    'accounts',
  ].map((table) => db.one('SELECT COUNT(*) n FROM ' + table).n)
test('空白企业新增部门，支持后置上级、新人默认值、日期和薪酬历史，预检不写库', async (t) => {
  const { db, preview, commit } = await fixture(t)
  const before = snapshot(db)
  const rows = [
    make('007', {
      supervisorCode: 'lead',
      hireDate: '2025年6月2日',
      salary: '6300.55',
      username: 'new-user',
    }),
    make('Lead', { department: '设计部', supervisorCode: '001' }),
  ]
  const noCreate = await preview({ rows })
  assert.equal(noCreate.invalid, 2)
  assert.equal(noCreate.token, null)
  const body = { rows, createDepartments: true }
  const result = await preview(body)
  assert.deepEqual(snapshot(db), before)
  assert.equal(result.invalid, 0)
  assert.equal(result.count, 2)
  assert.equal(result.rows[0].hireDate, '2025-06-02')
  assert.equal(result.rows[1].hireDate, now().slice(0, 10))
  assert.equal(result.rows[0].shift, '行政班')
  assert.ok(!JSON.stringify(result).includes('6300.55'))
  assert.deepEqual(result.departments, ['设计部'])
  await commit(body, 'x', 409)
  await commit({ ...body, rows: rows.slice(1) }, result.token, 409)
  await commit(body, result.token)
  assert.deepEqual(snapshot(db).slice(0, 2), [3, 2])
  const owner = db.one("SELECT * FROM employees WHERE code='007'")
  const boss = db.one("SELECT * FROM employees WHERE code='LEAD'")
  assert.equal(boss.department, '设计部')
  assert.equal(owner.supervisorId, boss.id)
  assert.equal(boss.supervisorId, 'e1')
  assert.equal(db.one('SELECT amount FROM pay_rates WHERE employeeId=?', owner.id).amount, 630055)
  assert.ok(db.one('SELECT * FROM employee_changes WHERE employeeId=?', owner.id))
  assert.ok(!db.one('SELECT * FROM accounts WHERE employeeId=?', owner.id))
  await commit(body, result.token, 409)
})
test('一次指出全部重复工号、登录账号、部门班次、循环上级及非法日期，拒绝内部字段', async (t) => {
  const { preview, commit, db } = await fixture(t)
  const rows = [
    make('z', { username: 'admin' }),
    make('Z', { username: 'User_01' }),
    make('001', { username: 'user_01' }),
    make('P1', { supervisorCode: 'P2' }),
    make('P2', { supervisorCode: 'P1' }),
    make('P3', { supervisorCode: 'P3' }),
    make('P4', {
      supervisorCode: 'missing',
      hireDate: '2031-02-29',
      department: '待建',
      salary: '10.555',
      shift: '未知班次',
    }),
    make('P5', { hireDate: '2025/1/2', contractEnd: '2024.12.01', phone: '@bad' }),
    make('P6', { line: 22, width: 2, expected: 3 }),
  ]
  const result = await preview({ rows })
  assert.equal(result.invalid, rows.length)
  assert.ok(result.rows[0].errors.some((x) => x.includes('其他档案')))
  assert.ok(result.rows[1].errors.some((x) => x.includes('账号在文件中重复')))
  assert.ok(result.rows[2].errors.some((x) => x.includes('工号已存在')))
  for (const i of [3, 4, 5]) assert.match(result.rows[i].errors.join(), /循环/)
  assert.ok(result.rows[6].errors.length >= 5)
  assert.match(result.rows[7].errors.join(), /早于/)
  assert.equal(result.rows.at(-1).line, 22)
  await commit({ rows }, result.token, 409)
  assert.equal(db.one('SELECT COUNT(*) n FROM employees').n, 1)
  for (const k of ['id', 'password', 'role', 'supervisorId', 'candidateId', 'version'])
    await preview({ rows: [make('Z', { [k]: 'bad' })] }, 400)
})
test('仅管理员可访问，新增已绑定工号不能覆盖原档案，兼容旧入口', async (t) => {
  const { db, preview, admin, login } = await fixture(t, true)
  for (const who of ['staff', 'manager']) {
    const call = await login(who)
    for (const route of ['preview', 'commit'])
      await call('employee-import/' + route, { rows: [make('A')] }, 403)
  }
  const e = db.byId('employees', 'e12')
  const row = make(e.code.toLowerCase(), { department: e.department })
  assert.equal((await preview({ rows: [row] })).invalid, 1)
  await admin('import', { rows: [make('legacy', { department: e.department })] })
  assert.ok(db.one("SELECT * FROM employees WHERE code='LEGACY'"))
})
test('在职按列更新，空值保留、账号核验、阻止待核对手机被覆盖，更新期间数据变化须重验', async (t) => {
  const { db, admin, preview, commit, login } = await fixture(t, true)
  const e = db.byId('employees', 'e12')
  const values = { code: e.code, name: e.name, phone: '13812345678', contractEnd: '', username: 'staff' }
  const batch = { mode: 'update', columns: ['phone', 'contractEnd'], rows: [values] }
  const initial = await preview(batch)
  assert.deepEqual(
    initial.rows[0].changes.map((x) => x.key),
    ['phone'],
  )
  assert.ok(!JSON.stringify(initial).includes(values.phone))
  for (const patch of [
    { salary: 5000 },
    { position: '班长' },
    { status: '离职' },
    { supervisorCode: 'QH0011' },
  ])
    await preview({ ...batch, rows: [{ ...values, ...patch }] }, 400)
  for (const patch of [{ name: '不同的人' }, { username: 'manager' }])
    assert.equal((await preview({ ...batch, rows: [{ ...values, ...patch }] })).invalid, 1)
  db.run('UPDATE employees SET level=? WHERE id=?', 'P8', e.id)
  await commit(batch, initial.token, 409)
  await commit(batch, (await preview(batch)).token)
  const after = db.byId('employees', e.id)
  assert.equal(after.contractEnd, e.contractEnd)
  assert.equal(after.salary, e.salary)
  assert.equal(after.phone, values.phone)
  assert.equal(after.level, 'P8')
  assert.equal((await preview(batch)).token, null)
  const staff = await login('staff')
  await staff('service', { action: 'phone', phone: '13912345678', version: after.version })
  assert.equal((await preview({ ...batch, rows: [{ ...values, phone: '13700000000' }] })).invalid, 1)
})
test('在职上级重排按最终链路校验，不能通过文件中未出现的员工制造循环', async (t) => {
  const { db, preview, commit } = await fixture(t)
  const initial = {
    rows: [make('A', { supervisorCode: 'B' }), make('B', { supervisorCode: 'C' }), make('C')],
  }
  await commit(initial, (await preview(initial)).token)
  const row = (code, supervisorCode) => ({ code, name: '同事' + code, supervisorCode })
  const update = { mode: 'update', columns: ['supervisorCode'], rows: [row('C', 'A')] }
  assert.equal((await preview(update)).invalid, 1)
  update.rows.push(row('A', '001'))
  const result = await preview(update)
  assert.equal(result.invalid, 0)
  await commit(update, result.token)
  const find = (code) => db.one('SELECT * FROM employees WHERE code=?', code)
  assert.equal(find('A').supervisorId, 'e1')
  assert.equal(find('C').supervisorId, find('A').id)
})
test('提交过程中任一员工触发约束失败时，员工、部门、历史与日志整批回滚', async (t) => {
  const { db, preview, commit } = await fixture(t)
  const body = { createDepartments: true, rows: [make('T1', { department: '新部门' }), make('T2')] }
  const before = snapshot(db),
    result = await preview(body)
  db.run(
    "CREATE TRIGGER stop_batch BEFORE INSERT ON employees WHEN NEW.code='T2' BEGIN SELECT RAISE(ABORT,'QH_LOCKED_MONTH');END",
  )
  await commit(body, result.token, 409)
  assert.deepEqual(snapshot(db), before)
})
test('预检与并发重放支持 500 行，超出上限拒绝', async (t) => {
  const { db, preview, commit } = await fixture(t)
  const rows = Array.from({ length: 500 }, (_, i) => make('H' + i))
  await preview({ rows: [...rows, make('H500')] }, 400)
  const result = await preview({ rows })
  assert.equal(result.count, 500)
  const replies = await Promise.all([
    commit({ rows }, result.token, [200, 409]),
    commit({ rows }, result.token, [200, 409]),
  ])
  assert.equal(replies.filter((r) => r.ok).length, 1)
  assert.equal(db.one('SELECT COUNT(*) n FROM employees').n, 501)
})
test('档案体检只允许管理员，助手仅接收去重汇总，异常轨迹不暴露电话、密码或薪酬', async (t) => {
  const { db, admin, login } = await fixture(t, true)
  for (const role of ['staff', 'manager']) {
    const client = await login(role)
    await client('employee-import/quality', undefined, 403)
    assert.equal(employeeQualitySummary(db, { role }), null)
  }
  db.run("UPDATE employees SET phone='15812345678',supervisorId='e12' WHERE id='e11'")
  db.run(
    "UPDATE employees SET phone='+86 15812345678',supervisorId='e11',contractEnd='2000-01-01' WHERE id='e12'",
  )
  const before = snapshot(db)
  const { summary, rows } = await admin('employee-import/quality')
  assert.deepEqual(summary, employeeQualitySummary(db, { role: 'admin' }))
  assert.equal(summary.affected, rows.length)
  assert.ok(summary.errors >= 2)
  assert.ok(
    !JSON.stringify(summary).includes('e12') &&
      !JSON.stringify(rows).includes('15812345678') &&
      !JSON.stringify(rows).includes('salary'),
  )
  assert.equal(summary.groups.find((g) => g.key === 'sharedPhone').count, 2)
  assert.ok(rows.find((e) => e.id === 'e12').issues.includes('managerChain'))
  assert.ok(rows.find((e) => e.id === 'e12').issues.includes('expiredContract'))
  assert.deepEqual(snapshot(db), before)
})
test('预入职员工不计入在职与未开户提醒，不可批量更新或提前成为现有员工上级', async (t) => {
  const { preview, commit, admin } = await fixture(t)
  const future = make('F', { hireDate: '2090-08-08' })
  const payload = { rows: [future] }
  await commit(payload, (await preview(payload)).token)
  const { summary } = await admin('employee-import/quality')
  assert.equal(summary.active, 1)
  assert.equal(summary.groups.find((g) => g.key === 'noAccount').count, 0)
  const notYet = await preview({
    mode: 'update',
    columns: ['phone'],
    rows: [{ code: 'F', name: future.name, phone: '13900010000' }],
  })
  assert.equal(notYet.invalid, 1)
  const blocked = await preview({ rows: [make('now', { supervisorCode: 'f' })] })
  assert.equal(blocked.invalid, 1)
})
