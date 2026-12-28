import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { day } from '../server/db.js'

const preview = (c, items, status) => c('approval/batch-preview', { items }, status)
const commit = (c, items, p, fields = {}, status) =>
  c(
    'approval/batch',
    { items, token: p.token, issuedAt: p.issuedAt, confirmed: true, comment: '逐项查验通过', ...fields },
    status,
  )
const remind = (c, { id, stage, version }, status) => c('approval/remind', { id, version, stage }, status)
async function context(t) {
  const f = await fixture(t),
    { a, m, s } = await f.roles()
  const { db, today } = f
  const create = async (offset = 0, extras = {}, client = s) => {
    const { id } = await client.submit({
      type: '加班',
      employeeId: 'e12',
      startDate: day(today, -60 + offset),
      reason: '增补班次核对 ' + offset,
      hours: 1.25,
      ...extras,
    })
    const { request } = await client.details(id)
    return request
  }
  const two = async () => [await create(), await create(1)]
  const route = async () =>
    a('settings', {
      ...(await a.page('企业设置')).settings,
      rules: [{ type: '加班', departmentId: '', minimum: 2, route: 'double' }],
    })
  const table = (name) => db.all('SELECT * FROM ' + name + ' ORDER BY rowid')
  const count = () =>
    ['request_events', 'notices', 'attendance', 'logs', 'approval_batch_items'].map(
      (x) => db.one('SELECT COUNT(*) AS n FROM ' + x).n,
    )
  return { ...f, a, m, s, create, two, route, count, table }
}
test('审批预检可反复使用，无写入，不能省略复核、改序、换登录或重复提交', async (t) => {
  const { m, s, two, count, table, db, login } = await context(t)
  const other = await login('manager')
  const items = await two(),
    before = count(),
    revision = db.pageRevision()
  const snap = await preview(m, items)
  assert.equal(snap.rows.length, 2)
  assert.deepEqual(before, count())
  assert.equal(db.pageRevision(), revision)
  await commit(m, items, snap, { comment: '' }, 400)
  await commit(m, items, snap, { confirmed: false }, 400)
  await commit(m, items, snap, { issuedAt: Date.now() - 601000 }, 409)
  await commit(other, items, snap, {}, 409)
  await commit(m, items.slice().reverse(), snap, {}, 409)
  assert.deepEqual(before, count())
  const res = await Promise.all([commit(m, items, snap, {}, null), commit(m, items, snap, {}, null)])
  assert.deepEqual(res.map((x) => x.status).sort(), [200, 409])
  const records = table('approval_batch_items')
  assert.equal(records.length, 2)
  assert.equal(records[0].batchId, records[1].batchId)
  for (const row of items) {
    const info = await s.details(row.id)
    assert.equal(info.request.status, '已通过')
    assert.equal(info.events.at(-1).comment, '逐项查验通过')
    assert.equal(info.reminder, null)
  }
})
test('人员异动、重复项、跨部门、个人与代发回避、混合类型和混合节点均被拒绝', async (t) => {
  const { db, login, a, m, s, create, route } = await context(t)
  const first = await create()
  await preview(m, [], 400)
  await preview(m, [first, first], 400)
  await preview(m, [{ id: first.id }], 400)
  await preview(m, Array(26).fill(first), 400)
  await preview(s, [first], 403)
  const leave = await create(2, { type: '请假', endDate: undefined })
  await preview(m, [first, leave], 400)
  const personnel = await create(3, {
    type: '晋升',
    targetPosition: '高级技师',
    targetLevel: 'P6',
    startDate: first.startDate,
  })
  await preview(a, [personnel], 400)
  const delegated = await create(4, {}, a)
  await preview(a, [delegated], 403)
  db.run(
    "INSERT INTO accounts (username,employeeId,role,hash) SELECT 'outside','e70','staff',hash FROM accounts WHERE username='staff'",
  )
  const other = await create(6, { employeeId: 'e70' }, await login('outside'))
  await preview(m, [other], 403)
  await route()
  const double = await create(7, { hours: 2.25 })
  await preview(m, [first, double], 400)
  await preview(a, [double], 403)
})
test('主管批量初审仅流转，管理员另行终审，催办每个节点限频并只发当前审批人', async (t) => {
  const { db, a, m, s, create, route } = await context(t)
  await route()
  const x = await create(0, { hours: 3.25 }),
    y = await create(1, { hours: 3 })
  assert.equal(x.stage, 'manager')
  const received = () =>
    db.all("SELECT employeeId,target,body FROM notices WHERE title LIKE '催办%' AND target=?", x.id)
  await remind(a, x, 403)
  assert.equal((await a.details(x.id)).reminder, null)
  const attempts = await Promise.all([remind(s, x, null), remind(s, x, null)])
  assert.deepEqual(attempts.map((x) => x.status).sort(), [200, 409])
  assert.equal(received().length, 1)
  assert.equal(received()[0].employeeId, 'e11')
  assert.equal((await s.details(x.id)).reminder.available, false)
  const batch = [x, y]
  const stamp = await preview(m, batch)
  assert.equal((await commit(m, batch, stamp)).next, 'hr')
  await remind(s, x, 409)
  const latest = await Promise.all(batch.map(async (r) => (await s.details(r.id)).request))
  assert.ok(latest.every((t) => t.status === '待审批' && t.stage === 'hr'))
  await remind(s, latest[0])
  assert.equal(received().at(-1).employeeId, 'e1')
  assert.ok(received().every((x) => !x.body.includes('增补')))
  const checked = await preview(a, latest)
  assert.equal(checked.rows[0].earlier.comment, '逐项查验通过')
  assert.equal((await commit(a, latest, checked)).next, 'done')
  await remind(s, latest[0], 409)
})
test('审批前遇到人员、打卡、催办、后单撤回变化时整批保留', async (t) => {
  const { db, a, m, s, two } = await context(t)
  const items = await two(),
    p = await preview(m, items)
  db.run("UPDATE employees SET name='已更新' WHERE id='e12'")
  await commit(m, items, p, {}, 409)
  const p2 = await preview(m, items)
  await a.save('attendance', {
    employeeId: 'e12',
    date: items[1].startDate,
    shiftId: 'early',
    inTime: '08:02',
    outTime: '17:10',
  })
  await commit(m, items, p2, {}, 409)
  const p3 = await preview(m, items)
  await remind(s, items[1])
  await commit(m, items, p3, {}, 409)
  const p4 = await preview(m, items)
  await s('withdraw', { id: items[1].id, version: items[1].version })
  await commit(m, items, p4, {}, 409)
  assert.equal((await s.details(items[0].id)).request.status, '待审批')
  assert.equal(db.one('SELECT count(*) AS n FROM approval_batch_items').n, 0)
})
test('批量批假试运行无痕，末单排班异常、锁月时不留下第一单考勤记录', async (t) => {
  const { db, a, m, s, create, today, count } = await context(t)
  const items = await Promise.all(
    [0, 1].map((i) => create(i, { type: '请假', startDate: day(today, 80 + i * 35), hours: 0 })),
  )
  const clean = count(),
    p = await preview(m, items)
  assert.deepEqual(count(), clean)
  const date = items[1].startDate,
    month = date.slice(0, 7)
  db.run(
    "INSERT INTO month_closures(month,locked,actor,changedAt,reason,snapshot) VALUES(?,1,'测试','今天','已核对','{}')",
    month,
  )
  await commit(m, items, p, {}, 409)
  assert.deepEqual(count(), clean)
  await preview(m, items, 409)
  db.run('DELETE FROM month_closures WHERE month=?', month)
  await a.save('attendance', { employeeId: 'e12', date, status: '休息', shiftId: 'early' })
  await preview(m, items, 409)
  assert.equal(
    db.one('SELECT count(*) AS n FROM attendance WHERE employeeId=? AND date=?', 'e12', items[0].startDate).n,
    0,
  )
  assert.equal((await s.details(items[0].id)).request.status, '待审批')
})
test('通过补卡写回真实考勤，两笔单独列出原卡时间', async (t) => {
  const { a, m, create, db, today } = await context(t)
  const rows = []
  for (const n of [0, 1]) {
    const date = day(today, -60 + n)
    await a.save('attendance', { employeeId: 'e12', date, shiftId: 'day', inTime: '09:10' })
    rows.push(await create(n, { type: '补卡', outTime: '18:22' }))
  }
  const p = await preview(m, rows)
  assert.equal(p.rows[0].original.inTime, '09:10')
  await commit(m, rows, p)
  for (const r of rows)
    assert.equal(
      db.one('SELECT outTime FROM attendance WHERE employeeId=? AND date=?', r.employeeId, r.startDate)
        .outTime,
      '18:22',
    )
})
