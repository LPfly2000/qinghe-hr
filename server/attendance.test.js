import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { connect, now, day } from './db.js'
import { createApp } from './index.js'
import { attendanceStatus, current, punchAt, saveEntry } from './attendance.js'
const start = day(now().slice(0, 10), 50)
const edge = day(day(start, 32).slice(0, 7) + '-01', -1)
const after = day(edge, 1)

async function setup(t) {
  const db = connect(':memory:', true)
  const server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  })
  async function login(username) {
    let cookie = '',
      context = ''
    async function api(path, body, status = 200) {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
        method: body ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json', cookie, 'X-QH-Context': context },
        body: body ? JSON.stringify(body) : undefined,
      })
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
      context = response.headers.get('x-qh-context') || context
      const result = await response.json()
      assert.equal(response.status, status, path + ': ' + JSON.stringify(result).slice(0, 400))
      return result
    }
    await api('login', { username, password: 'Qinghe2026!' })
    return api
  }
  const manager = await login('manager')
  const staff = { role: 'staff', employeeId: 'e12', username: 'staff' }
  const row = (date = edge, id = 'e12') =>
    db.one('SELECT * FROM attendance WHERE employeeId=? AND date=?', id, date)
  const save = (patch, status) =>
    manager(
      'save',
      { key: 'attendance', row: { employeeId: 'e12', date: edge, shiftId: 'night', ...patch } },
      status,
    )
  const punch = (kind, stamp, more = {}) =>
    db.transaction(() => punchAt(db, staff, { kind, ...more }, stamp + ':00'))
  return { db, row, login, staff, manager, save, punch }
}

test('夜班按开班月份计，午夜后迟到及早退同时记录，固定或实际休息按分钟计算', async (t) => {
  const { save, punch, db, row, staff, manager } = await setup(t)
  await save({})
  await save({ date: after, status: '休息' })
  const view = current(db, staff, after + ' 00:12:00')
  assert.equal(view.date, edge)
  assert.equal(view.kind, 'in')
  punch('in', after + ' 00:12')
  assert.throws(
    () => punch('out', after + ' 03:15', { date: edge, version: view.record.version }),
    /已变化/,
  )
  punch('out', after + ' 03:15')
  const record = attendanceStatus(row(), db.byId('shifts', 'night'), after + ' 14:00:00')
  assert.equal(record.status, '迟到')
  assert.deepEqual(record.flags, ['迟到', '早退'])
  assert.deepEqual(
    [record.inDay, record.outDay, record.workMinutes, record.lateMinutes, record.earlyMinutes],
    [1, 1, 123, 252, 105],
  )
  assert.equal(row(after).status, '休息')
  assert.equal(current(db, staff, after + ' 14:20:00').kind, null)
  await save({ ...row(), actualBreakMinutes: 0, correctionReason: '临时连续值守' })
  await save({ ...row(), actualBreakMinutes: 184 }, 400)
  const trail = (await manager('attendance/history?employeeId=e12&date=' + edge)).history
  assert.equal(trail.length, 4)
  assert.equal(trail[0].before.workMinutes, 123)
  assert.equal(trail[0].after.workMinutes, 183)
  assert.equal(trail[0].actor, 'manager')
  assert.equal(trail[0].reason, '临时连续值守')
  assert.equal(trail[1].actor, 'staff')
  assert.throws(() => db.run("UPDATE attendance_history SET actor='xxx'"), /不可更改/)
  assert.throws(() => db.run('DELETE FROM attendance_history'), /不可更改/)
  assert.throws(
    () => db.run('INSERT OR REPLACE INTO attendance_history SELECT * FROM attendance_history'),
    /不可替换/,
  )
  await manager('attendance/history?employeeId=e1&date=' + edge, null, 403)
  await save({ ...row(), inTime: '00:10', outTime: '00:05' }, 400)
  assert.equal((await manager('attendance/history?employeeId=e12&date=' + edge)).history.length, 4)
})
test('未排班按员工默认班次打卡，日班跨零点下班不丢卡，今天独立保留', async (t) => {
  const { punch, db, row, staff, save } = await setup(t)
  assert.ok(current(db, staff, edge + ' 08:01:00').defaultShift)
  punch('in', edge + ' 08:01')
  punch('out', after + ' 00:45')
  assert.equal(row().outDay, 1)
  assert.equal(row(after), undefined)
  assert.equal(attendanceStatus(row(), db.byId('shifts', 'early'), after + ' 03:00:00').workMinutes, 944)
  punch('in', after + ' 07:58')
  assert.equal(row(after).inDay, 0)
  await save({ ...row(), outTime: '08:00', outNextDay: true }, 409)
  assert.equal(row().outTime, '00:45')
  const prior = day(db.byId('employees', 'e12').hireDate, -1)
  assert.throws(() => punch('in', prior + ' 09:00'), /入职前/)
  await save({ date: prior, inTime: '08:00' }, 400)
})
test('预检与正式排班一致，主管本人跳过，跨夜重叠跳过，过期令牌整批回滚', async (t) => {
  const { save, manager, row, db, login } = await setup(t)
  const a = await login('admin')
  await a('save', {
    key: 'shifts',
    row: { name: '凌晨班', start: '04:30', end: '12:30', breakMinutes: 30 },
  })
  const dawn = db.one("SELECT id FROM shifts WHERE name='凌晨班'").id
  await save({})
  const params = { startDate: after, endDate: after, employeeIds: ['e11', 'e12', 'e13'], shiftId: dawn }
  const p = await manager('schedule/preview', params)
  assert.equal(p.created, 1)
  assert.equal(p.reasons['主管本人'], 1)
  assert.equal(p.reasons['相邻班次重叠'], 1)
  assert.equal(row(after, 'e13'), undefined)
  await save({ employeeId: 'e13', date: after, shiftId: 'early' })
  await manager('schedule', { ...params, previewToken: p.previewToken }, 409)
  await manager('schedule', params, 409)
  const changed = await manager('schedule/preview', params)
  assert.equal(changed.replaced, 1)
  await manager('schedule', { ...params, previewToken: changed.previewToken })
  assert.equal(row(after, 'e13').shiftId, dawn)
  await manager('schedule', { ...params, previewToken: changed.previewToken }, 409)
  assert.equal((await manager('schedule/preview', params)).count, 0)
  await manager('schedule/preview', { ...params, employeeIds: ['e1'] }, 403)
  const staff = await login('staff')
  await staff('schedule/preview', params, 403)
})
test('休息日不能被整日假覆盖，补卡单不覆盖申请之后的新打卡，撤假支持恢复前值或删除', async (t) => {
  const { save, manager, row, db, login } = await setup(t)
  const staff = await login('staff')
  const apply = async (type, extra = {}) => {
    await staff('save', {
      key: 'requests',
      row: { employeeId: 'e12', startDate: edge, type, reason: '测试审批', ...extra },
    })
    return db.one('SELECT id FROM requests ORDER BY rowid DESC LIMIT 1').id
  }
  await save({ date: after, status: '休息' })
  const leave = await apply('请假', { endDate: after })
  await manager('decide', { id: leave, approve: true }, 409)
  assert.equal(row(), undefined)
  assert.equal(row(after).status, '休息')
  await manager('decide', { id: leave, approve: false })
  const correction = await apply('补卡', { inTime: '20:01' })
  await save({ inTime: '19:50' })
  await manager('decide', { id: correction, approve: true }, 409)
  assert.equal(row().inTime, '19:50')
  const actor = { username: 'admin' }
  db.transaction(() => saveEntry(db, actor, row(), null, '测试清除'))
  const approval = await apply('请假')
  await manager('decide', { id: approval, approve: true })
  assert.equal(row().status, '请假')
  db.transaction(() => saveEntry(db, actor, row(), null, '撤假', '', approval))
  assert.equal(row(), undefined)
  assert.equal(db.one('SELECT COUNT(*) AS n FROM attendance_history WHERE requestId=?', approval).n, 2)
})

test('考勤机导入仅限管理员，逐条跨月聚合、去重、幂等、预检与月结锁定', async (t) => {
  const { login, save, manager, row, db } = await setup(t)
  const admin = await login('admin')
  const base = 'attendance/import',
    preview = base + '/preview'
  await save({})
  const first = { code: 'QH0012', stamp: edge + ' 20:05:19', kind: 'IN' }
  const body = {
    mode: 'events',
    rows: [first, first, { code: 'QH0012', stamp: after + ' 04:58:02', kind: '签退' }],
  }
  await manager(preview, body, 403)
  await manager(base, body, 403)
  const baseline = db.one('SELECT COUNT(*) AS n FROM attendance_history').n
  const p = await admin(preview, body)
  assert.deepEqual([p.count, p.duplicates, p.errorCount], [1, 1, 0])
  assert.equal(row().inTime, '')
  assert.equal(db.one('SELECT COUNT(*) AS n FROM attendance_history').n, baseline)
  const commit = { ...body, previewToken: p.previewToken }
  assert.equal((await admin(base, commit)).count, 1)
  assert.equal((await admin(base, commit)).replayed, true)
  assert.equal((await admin(preview, body)).unchanged, 1)
  assert.equal(row().outDay, 1)
  assert.equal(row().outTime, '04:58')
  assert.equal(db.one('SELECT COUNT(*) AS n FROM attendance_history').n, baseline + 1)
  const revised = {
    mode: 'daily',
    rows: [
      { code: 'QH0012', date: edge, inTime: '20:06' },
      { code: 'QH0013', date: after, inTime: '08:00' },
    ],
  }
  assert.equal((await admin(preview, revised)).errorCount, 1)
  assert.equal(row(after, 'e13'), undefined)
  await admin(base, { ...revised, previewToken: p.previewToken }, 409)
  assert.equal(row(after, 'e13'), undefined)
  db.run(
    'INSERT INTO month_closures(month,actor,changedAt,reason,snapshot) VALUES(?,?,?,?,?)',
    after.slice(0, 7),
    'admin',
    now(),
    '测试月结',
    '{}',
  )
  const locked = await admin(preview, { mode: 'daily', rows: [revised.rows[1]] })
  assert.match(locked.errors[0].message, /月结/)
  const blocked = await admin('schedule/preview', {
    employeeIds: ['e13'],
    startDate: after,
    endDate: after,
    shiftId: 'day',
  })
  assert.equal(blocked.reasons['已月结'], 1)
})
test('按日导入保留前导零，缺失工号、重复冲突、休息和预检后修改阻止提交', async (t) => {
  const { login, save, db, row } = await setup(t)
  const a = await login('admin')
  const preview = 'attendance/import/preview'
  db.run("UPDATE employees SET code='000012' WHERE id='e12'")
  const record = { code: '000012', date: edge, inTime: '20:00', outTime: '次日 05:01', shift: '夜班' }
  const body = { mode: 'daily', rows: [record] }
  const p = await a(preview, body)
  assert.equal(p.count, 1)
  assert.equal(
    (
      await a(preview, {
        mode: 'daily',
        rows: [record, { ...record, code: '' }, { ...record, outTime: '04:55' }],
      })
    ).errorCount,
    2,
  )
  await save({ status: '休息' })
  await a('attendance/import', { ...body, previewToken: p.previewToken }, 409)
  assert.equal(row().status, '休息')
  assert.equal((await a(preview, body)).errorCount, 1)
})

test('跨月夜班以开班月锁定，可能变化的预检令牌拒绝旧结果，混排明确跳过锁期', async (t) => {
  const { db, manager, staff, punch, save, row } = await setup(t)
  const mixed = { employeeIds: ['e13'], startDate: edge, endDate: after, shiftId: 'day' }
  const before = await manager('schedule/preview', mixed)
  await save({})
  punch('in', edge + ' 20:00')
  db.run(
    'INSERT INTO month_closures(month,actor,changedAt,reason,snapshot) VALUES(?,?,?,?,?)',
    edge.slice(0, 7),
    'admin',
    now(),
    '跨月锁定测试',
    '{}',
  )
  const view = current(db, staff, after + ' 05:00:00')
  assert.equal(view.kind, null)
  assert.equal(view.date, edge)
  assert.match(view.reason, /锁定/)
  assert.throws(
    () => punch('out', after + ' 05:00'),
    (error) => error.status === 409 && /锁定/.test(error.message),
  )
  assert.equal(row().outTime, '')
  assert.equal((await manager('attendance/history?employeeId=e12&date=' + edge)).locked, true)
  await save({ ...row(), outTime: '05:00' }, 409)
  await manager('schedule', { ...mixed, previewToken: before.previewToken }, 409)
  await manager('schedule', { ...mixed, endDate: edge }, 409)
  await manager('schedule', mixed, 409)
  const pre = await manager('schedule/preview', mixed)
  assert.equal(pre.created, 1)
  assert.equal(pre.reasons['已月结'], 1)
  const result = await manager('schedule', { ...mixed, previewToken: pre.previewToken })
  assert.equal(result.reasons['已月结'], 1)
  assert.equal(row(edge, 'e13'), undefined)
  assert.equal(row(after, 'e13').shiftId, 'day')
  db.run('UPDATE month_closures SET locked=0')
  punch('out', after + ' 05:00')
  assert.equal(row().outTime, '05:00')
  assert.equal(row().outDay, 1)
})
