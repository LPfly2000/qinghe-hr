import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from '../tests/fixture.mjs'
import { day } from './db.js'
import { monthlyReport } from './closing.js'

async function setup(t) {
  const ctx = await fixture(t),
    actors = await ctx.roles(),
    current = ctx.today.slice(0, 7)
  return { ...ctx, ...actors, current, previous: day(current + '-01', -1).slice(0, 7) }
}
const defs = (departmentId = '') => ({
  departmentId,
  metric: 'head',
  span: 6,
  columns: ['head', 'trial', 'new', 'exits', 'anomalies', 'rate', 'overtime100'],
})
const read = (client, month, rev, status) =>
  client('workforce/month?month=' + month + (rev ? '&revision=' + rev : ''), undefined, status)
const save = (client, options, name = '月度人力分析', status) =>
  client('workforce/views', { name, options }, status)
const identity = (db, username) =>
  db.one(
    'SELECT a.employeeId,e.department,a.role FROM accounts a JOIN employees e ON e.id=a.employeeId WHERE a.username=?',
    username,
  )
async function lock(client, month) {
  const { token } = await client('closing?month=' + month)
  return client('closing', { month, lock: true, reason: '月结核验完成', token, acknowledge: true })
}
const sum = (data, key) => data.rows.reduce((n, x) => n + x[key], 0)
test('每次只读一个自然月，按当前权限复用月报口径，主管看不到薪酬和个人记录', async (t) => {
  const { a, m, db, current, previous } = await setup(t)
  const revision = db.revision()
  for (const month of [current, previous])
    for (const [role, client] of [
      ['admin', a],
      ['manager', m],
    ]) {
      const { revision, scope } = await client('workforce/check')
      assert.equal(scope, role === 'manager' ? 'd2' : '')
      const response = await read(client, month, revision)
      assert.equal(response.revision, revision)
      assert.deepEqual(await read(client, month, revision), response)
      const original = monthlyReport(db, identity(db, role), month)
      assert.equal(response.observedTo, original.observedTo)
      assert.equal(response.rows.length, original.rows.length)
      for (const row of original.rows) {
        const match = response.rows.find((r) => r.name === row.id)
        assert.ok(match.departmentId)
        for (const [key, val] of Object.entries(row))
          if (key !== 'id') assert.equal(match[key], val, role + ' ' + month + ' ' + key)
        if (role === 'manager') assert.equal(match.departmentId, 'd2')
      }
      if (role === 'manager')
        assert.doesNotMatch(JSON.stringify(response), /netFen|paid|estimated|人事行政部|薪酬/)
      assert.doesNotMatch(JSON.stringify(response), /employeeId|people|salary|code|payId|receipt|QH00|林晓雨/)
      if (role === 'admin' && month === previous) {
        assert.ok(sum(response, 'paid') > 0)
        assert.equal(sum(response, 'estimated'), response.estimated)
      }
    }
  assert.equal(db.revision(), revision)
})

test('范围和登录身份在服务端验证，拒绝未来、混合参数和员工直连', async (t) => {
  const { a, m, s, current } = await setup(t)
  for (const path of ['workforce/month?month=' + current, 'workforce/views', 'workforce/check'])
    await s(path, undefined, 403)
  await save(s, defs(), '越权', 403)
  await s('workforce/views/delete', {}, 403)
  for (const month of [
    'bad',
    '2199-12',
    '2024-13',
    current + '&month=' + current,
    current + '&departmentId=d1',
    current + '&span=12',
  ])
    await read(m, month, null, 400)
  await read(a, current, 'invalid', 400)
  await read(m, current, (await a('workforce/check')).revision, 409)
  await m('workforce/check?scope=d1', undefined, 400)
})

test('月结锁定后按部门稳定 ID 回看，改名与同名复用不可串人，主管调出成员即时失去权限', async (t) => {
  const { a, m, db, previous } = await setup(t)
  const before = await read(m, previous)
  await lock(a, previous)
  await read(m, previous, before.revision, 409)
  const original = await read(m, previous)
  assert.ok(original.lockedAt)
  assert.ok(sum(original, 'head') > 0)
  db.run("UPDATE departments SET name='生产一部' WHERE id='d2'")
  db.put('departments', { id: 'new-unit', name: '生产部', head: '' })
  const after = await read(m, previous)
  assert.equal(after.rows[0].departmentId, 'd2')
  assert.equal(after.rows[0].name, '生产部')
  assert.equal(sum(after, 'head'), sum(original, 'head'))
  const row = db.one('SELECT snapshot FROM month_closures WHERE month=?', previous)
  const snapshot = JSON.parse(row.snapshot)
  const staff = snapshot.people.find((r) => r.departmentId === 'd2' && r.id !== 'e11' && r.head)
  db.run("UPDATE employees SET department='生产部' WHERE id=?", staff.id)
  await m('workforce/check?revision=' + after.revision, undefined, 409)
  assert.equal(sum(await read(m, previous), 'head'), sum(original, 'head') - 1)
  assert.equal(
    (await read(a, previous)).rows.find((r) => r.departmentId === 'd2').head,
    sum(original, 'head'),
  )
  // Simulate a legacy snapshot predating department IDs. The old name is ambiguous now.
  for (const p of snapshot.people) delete p.departmentId
  db.run('UPDATE month_closures SET snapshot=? WHERE month=?', JSON.stringify(snapshot), previous)
  assert.deepEqual((await read(m, previous)).rows, [])
  const unknown = (await read(a, previous)).rows.find((r) => r.name === '生产部')
  assert.equal(unknown.departmentId, null)
  assert.equal(unknown.head, sum(original, 'head'))
})

test('同一批次跨月和导出前校验版本，数据变更使历史缓存失效', async (t) => {
  const { db, a, current, previous } = await setup(t)
  const first = await read(a, previous)
  const exists = db.one("SELECT id FROM payroll WHERE month=? AND status='已发布' LIMIT 1", previous)
  db.run("UPDATE payroll SET status='已作废' WHERE id=?", exists.id)
  await read(a, current, first.revision, 409)
  await a('workforce/check?revision=' + first.revision, undefined, 409)
  const changed = await read(a, previous)
  assert.notEqual(changed.revision, first.revision)
  assert.equal(sum(changed, 'paid'), sum(first, 'paid') - 1)
  const another = await read(a, current, changed.revision)
  assert.equal(another.revision, changed.revision)
})

test('个人视图仅保留配置，按人、角色和主管权限分开，旧部门同名视图不可见', async (t) => {
  const { db, a, m } = await setup(t)
  const config = defs()
  config.metric = 'netFen'
  config.columns.push('netFen', 'paid')
  const admin = (await save(a, config)).items[0]
  assert.deepEqual(admin.options, config)
  assert.deepEqual((await m('workforce/views')).items, [])
  const manager = (await save(m, defs('d2'))).items[0]
  assert.equal((await a('workforce/views')).items.length, 1)
  assert.deepEqual((await m('workforce/views')).items, [manager])
  await a('workforce/views/delete', { id: manager.id, version: manager.version }, 404)
  await m('workforce/views', { name: '修改', id: admin.id, version: 1, options: defs('d2') }, 404)
  db.run("UPDATE accounts SET role='manager' WHERE username='admin'")
  db.run("UPDATE employees SET department='生产部' WHERE id='e1'")
  assert.deepEqual((await a('workforce/views')).items, [])
  db.run("UPDATE employees SET department='市场部' WHERE id='e11'")
  assert.deepEqual((await m('workforce/views')).items, [])
  await m('workforce/views/delete', { id: manager.id, version: 1 }, 404)
  const transferred = await save(m, defs('d5'))
  assert.equal(transferred.items.length, 1)
  assert.equal(transferred.items[0].options.departmentId, 'd5')
  db.run("UPDATE employees SET department='生产部' WHERE id='e11'")
  assert.deepEqual((await m('workforce/views')).items, [manager])
  const stored = db.all('SELECT options FROM workforce_views').map((x) => JSON.parse(x.options))
  assert.deepEqual(stored, [config, defs('d2'), defs('d5')])
})
test('报表列、单位及视图名称严格校验，不允许夹带原始明细', async (t) => {
  const { m, a } = await setup(t)
  const valid = defs('d2')
  for (const patch of [{ departmentId: '' }, { departmentId: 'd1' }])
    await save(m, { ...valid, ...patch }, '范围', 403)
  for (const patch of [
    { columns: [] },
    { columns: ['paid'] },
    { columns: ['netFen'] },
    { columns: ['head', 'head'] },
    { metric: 'netFen' },
    { span: 24 },
    { rows: [{ salary: 99999 }] },
    { metric: 'abc' },
  ])
    await save(m, { ...valid, ...patch }, '无效配置', 400)
  await save(a, defs('missing'), '无效部门', 400)
  await a('workforce/views', { name: 'A', owner: 'e12', options: valid }, 400)
  for (const name of ['  ', 'X'.repeat(49), '换\n行']) await save(a, valid, name, 400)
  assert.equal((await m('workforce/views')).items.length, 0)
  assert.equal((await a('workforce/views')).items.length, 0)
})
test('重名、并发修改及删除有版本保护，单人每个范围最多 20 个视图', async (t) => {
  const { a, db } = await setup(t)
  const initial = (await save(a, defs(), '常用')).items[0]
  await save(a, defs(), ' 常用 ', 409)
  const update = { id: initial.id, version: 1, name: '新名称', options: { ...defs(), span: 12 } }
  const changed = await Promise.all([a('workforce/views', update, null), a('workforce/views', update, null)])
  assert.deepEqual(changed.map((x) => x.status).sort(), [200, 409])
  await a('workforce/views/delete', { id: initial.id, version: 1 }, 409)
  await a('workforce/views/delete', { id: initial.id, version: 2 })
  for (let i = 1; i <= 20; i++) await save(a, defs(), '收藏' + i)
  await save(a, defs(), '第21个', 409)
  assert.equal((await a('workforce/views')).items.length, 20)
  assert.equal(db.one("SELECT count(*) AS n FROM logs WHERE action LIKE '%个人报表视图'").n, 23)
})

test('累计工资精确到分，零元已发布单可计数，草稿和作废均不计', async (t) => {
  const { db, a, m, previous } = await setup(t)
  const sample = db.all("SELECT id FROM payroll WHERE month=? AND status='已发布' LIMIT 4", previous)
  assert.equal(sample.length, 4)
  db.run("UPDATE payroll SET status='草稿' WHERE month=?", previous)
  db.run("UPDATE payroll SET status='已发布',total=0 WHERE id=?", sample[0].id)
  db.run("UPDATE payroll SET status='已发布',total=102.01 WHERE id=?", sample[1].id)
  db.run("UPDATE payroll SET status='已发布',total=0.29 WHERE id=?", sample[2].id)
  db.run("UPDATE payroll SET status='已作废',total=9000 WHERE id=?", sample[3].id)
  const report = await read(a, previous)
  assert.equal(sum(report, 'paid'), 3)
  assert.equal(sum(report, 'netFen'), 10230)
  assert.doesNotMatch(JSON.stringify(await read(m, previous)), /netFen|paid/)
})

test('过期身份不能导出原范围，缓存不能跨账号、跨库命中', async (t) => {
  const { db, a, previous, current } = await setup(t)
  const first = await read(a, previous)
  assert.ok(first.rows.length > 1)
  const { a: otherAdmin } = await setup(t)
  await read(otherAdmin, previous, first.revision, 409)
  db.run("UPDATE accounts SET role='manager' WHERE username='admin'")
  await a('workforce/check?revision=' + first.revision, undefined, 409)
  await read(a, current, first.revision, 409)
  const own = await read(a, previous)
  assert.deepEqual(
    own.rows.map((r) => r.departmentId),
    ['d1'],
  )
  assert.doesNotMatch(JSON.stringify(own), /netFen|paid/)
})

test('单月计算过程中库版本变化时，不发送也不缓存混合数据', async (t) => {
  const { db, a, previous } = await setup(t)
  const raw = db.all
  let changed = false
  db.all = (sql, ...args) => {
    const rows = raw(sql, ...args)
    if (!changed && sql.includes('FROM attendance WHERE date>=')) {
      changed = true
      db.run("UPDATE payroll SET status='已作废' WHERE month=?", previous)
    }
    return rows
  }
  try {
    await read(a, previous, null, 409)
    assert.ok(changed)
  } finally {
    db.all = raw
  }
  const updated = await read(a, previous)
  assert.equal(sum(updated, 'paid'), 0)
  assert.equal(sum(updated, 'netFen'), 0)
})

test('月初跨夜班在次日结束后重新判缺卡，无写入也不能复用前月旧状态', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-05-01T04:59:00+08:00') })
  const { db, login, today } = await fixture(t, { demo: false })
  assert.equal(today, '2026-05-01')
  db.run("UPDATE employees SET hireDate='2026-03-01' WHERE id='e1'")
  db.put('shifts', { id: 'night', name: '夜班', start: '20:00', end: '05:00', breakMinutes: 60 })
  db.put('attendance', {
    id: 'overnight',
    employeeId: 'e1',
    date: '2026-04-30',
    shiftId: 'night',
    inTime: '20:00',
    outTime: '',
    status: '',
  })
  const a = await login()
  const early = await read(a, '2026-04')
  assert.equal(early.live, true)
  assert.equal(sum(early, 'missing'), 0)
  assert.equal((await read(a, '2026-03')).live, false)
  t.mock.timers.tick(120000)
  const ended = await read(a, '2026-04', early.revision)
  assert.equal(ended.revision, early.revision)
  assert.equal(sum(ended, 'missing'), 1)
})

test('整日请假和休息不计应到，半班假按 0.5 日、1 个应到人日、实做工时核算', async (t) => {
  const { db, login, today } = await fixture(t, { demo: false })
  const previous = day(today.slice(0, 7) + '-01', -1).slice(0, 7)
  db.run('UPDATE employees SET hireDate=? WHERE id=?', previous + '-01', 'e1')
  const add = (d, status, half = false) =>
    db.put('attendance', {
      id: 'attendance-' + d,
      employeeId: 'e1',
      date: previous + '-' + d,
      shiftId: 'day',
      status,
      inTime: half ? '14:00' : '',
      outTime: half ? '18:00' : '',
      leavePart: half ? 'first' : null,
    })
  add('01', '请假')
  add('02', '休息')
  add('03', '', true)
  const result = await read(await login(), previous)
  assert.equal(sum(result, 'recorded'), 3)
  assert.equal(sum(result, 'leave'), 1.5)
  assert.equal(sum(result, 'rest'), 1)
  assert.equal(sum(result, 'scheduled'), 1)
  assert.equal(sum(result, 'present'), 1)
  assert.equal(sum(result, 'minutes'), 240)
  assert.equal(sum(result, 'anomalies'), 0)
})
