import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { connect, day, now } from './db.js'
import { createApp } from './index.js'
import { leaveCalendar } from './leave.js'

const today = now().slice(0, 10)
const start = day(day(today, 95).slice(0, 7) + '-01', -1)
const month = start.slice(0, 7)
const get = 'rotation?month=' + month
const base = {
  startDate: start,
  endDate: day(start, 6),
  employeeIds: ['e12'],
  pattern: ['night', null],
  anchor: start,
  calendar: true,
  workShift: 'early',
  overwrite: false,
}
async function fixture(t) {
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
    async function call(path, body, status = 200) {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
        headers: { cookie, 'Content-Type': 'application/json', 'X-QH-Context': context },
        method: body ? 'POST' : 'GET',
        body: JSON.stringify(body),
      })
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
      context = response.headers.get('x-qh-context') || context
      const result = await response.json()
      assert.equal(response.status, status, path + ' ' + JSON.stringify(result).slice(0, 300))
      return result
    }
    await call('login', { username, password: 'Qinghe2026!' })
    return call
  }
  const [admin, manager, staff] = await Promise.all(['admin', 'manager', 'staff'].map(login))
  const row = (date, id = 'e12') =>
    db.one('SELECT * FROM attendance WHERE employeeId=? AND date=?', id, date)
  const add = (id, date, shiftId, status = '') =>
    db.put('attendance', {
      id: id + '-' + date,
      date,
      employeeId: id,
      shiftId,
      inTime: '',
      outTime: '',
      status,
    })
  function prepare() {
    add('e12', start, 'day')
    add('e11', start, 'night')
    return {
      date: start,
      attendanceId: row(start).id,
      version: 1,
      reason: '与同事协商调班',
      peerId: 'e11',
      rightShift: 'night',
    }
  }
  return { db, admin, manager, staff, row, add, prepare }
}
test('周期按锚点跨月续排，人工节假日覆盖指定日期，休息日才免扣假，日历变更阻止旧预检', async (t) => {
  const { admin, manager, staff, row, db } = await fixture(t)
  const calendar = { dates: [{ date: day(start, 2), version: 0 }], kind: 'rest', label: '临时放假' }
  await staff('rotation/preview', base, 403)
  await manager('rotation/calendar', calendar, 403)
  await manager('rotation/preview', { ...base, employeeIds: ['e1'] }, 403)
  await admin('rotation/calendar', calendar)
  await admin('rotation/calendar', calendar, 409)
  assert.equal(row(day(start, 2)), undefined)
  const first = await manager('rotation/preview', base)
  assert.equal(first.people[0].work, 3)
  await admin('rotation/calendar', {
    ...calendar,
    dates: [{ date: day(start, 1), version: 0 }],
    kind: 'work',
    label: '补班',
  })
  await manager('rotation/commit', { ...base, previewToken: first.previewToken }, 409)
  assert.equal(row(start), undefined)
  const p = await manager('rotation/preview', base)
  assert.equal(p.people[0].work, 4)
  assert.deepEqual(
    p.details[0].map((r) => r[1]),
    ['night', 'early', '休息', '休息', 'night', '休息', 'night'],
  )
  assert.ok(p.alerts.some((a) => a.message.includes('班间休息')))
  await manager('rotation/commit', { ...base, previewToken: p.previewToken }, 400)
  await manager('rotation/commit', { ...base, confirmed: true, previewToken: p.previewToken })
  assert.equal(row(start).shiftId, 'night')
  assert.equal(row(day(start, 1)).shiftId, 'early')
  assert.equal(row(day(start, 2)).status, '休息')
  assert.equal(leaveCalendar(db, db.byId('employees', 'e12'), start, day(start, 7)).days, 5)
  assert.equal(db.one("SELECT COUNT(*) n FROM attendance_history WHERE action='周期排班'").n, 7)
  const next = await manager('rotation/preview', {
    ...base,
    startDate: day(start, 7),
    endDate: day(start, 9),
  })
  assert.deepEqual(
    next.details[0].map((r) => r[1]),
    ['休息', 'night', '休息'],
  )
})
test('模板班组个人隔离，主管不改本人和离职成员，过期版本拒绝，默认不覆盖，排班保护待审和锁月', async (t) => {
  const { admin, manager, staff, row, db, add } = await fixture(t)
  const body = { kind: 'team', title: '生产一组', value: ['e12', 'e13'] }
  await manager('rotation/preset', { ...body, value: ['e11'] }, 400)
  const { id } = await manager('rotation/preset', body)
  assert.equal((await admin(get)).presets.length, 0)
  assert.equal((await staff(get)).presets, undefined)
  await manager('rotation/preset', { ...body, id, version: 1, title: '生产二组' })
  await manager('rotation/preset', { ...body, id, version: 1 }, 409)
  db.run("UPDATE employees SET department='研发部' WHERE id='e13'")
  const p = (await manager(get)).presets[0]
  assert.equal(p.removed, 1)
  assert.deepEqual(p.value, ['e12'])
  await manager('rotation/preset', { kind: 'pattern', title: '隔日', value: base })
  const cfg = { ...base, employeeIds: ['e11', 'e12'] }
  add('e12', start, 'early')
  const old = await manager('rotation/preview', cfg)
  assert.equal(old.reasons['保留原班'], 1)
  assert.equal(old.reasons['主管本人'], 7)
  db.put('requests', {
    id: 'r-pending',
    employeeId: 'e12',
    type: '请假',
    startDate: day(start, 1),
    endDate: day(start, 2),
    status: '待审批',
  })
  await manager('rotation/commit', { ...cfg, previewToken: old.previewToken }, 409)
  db.run(
    "INSERT INTO month_closures(month,locked,actor,changedAt,reason,snapshot) VALUES(?,1,'admin','','','{}')",
    month,
  )
  const expected = await manager('rotation/preview', { ...cfg, overwrite: true })
  assert.equal(expected.reasons['已月结'], 1)
  assert.equal(expected.reasons['待审请假'], 2)
  await manager('rotation/commit', {
    ...cfg,
    overwrite: true,
    previewToken: expected.previewToken,
    confirmed: true,
  })
  assert.equal(row(start).shiftId, 'early')
  assert.equal(row(day(start, 1)), undefined)
})
test('调班要求同部门、明确排班、双方同意，非当事人终审，待审期保护调班并记录换班前后', async (t) => {
  const { admin, manager, staff, row, db, prepare } = await fixture(t)
  const request = prepare()
  const peers = (await staff(get)).peers
  assert.deepEqual(
    peers.map((p) => Object.keys(p).sort()),
    [['code', 'id', 'name']],
  )
  await staff('rotation/swap', { ...request, peerId: 'e1' }, 409)
  const { id } = await staff('rotation/swap', request)
  await staff('rotation/swap', request, 409)
  await staff(
    'save',
    {
      key: 'requests',
      row: {
        employeeId: 'e12',
        startDate: start,
        endDate: start,
        type: '请假',
        reason: '冲突',
        leaveKind: '病假',
      },
    },
    409,
  )
  const p = await admin('rotation/preview', { ...base, employeeIds: ['e11', 'e12'], overwrite: true })
  assert.equal(p.reasons['调班处理中'], 2)
  await admin('rotation/respond', { id, version: 1, action: '批准' }, 403)
  await staff('rotation/respond', { id, version: 1, action: '同意' }, 403)
  await manager('rotation/respond', { id, version: 1, action: '同意' })
  await manager('rotation/respond', { id, version: 2, action: '批准' }, 403)
  assert.equal(row(start).shiftId, 'day')
  const warning=await admin('rotation/respond', { id, version: 2, action: '批准' })
  assert.ok(warning.alerts.some(x=>x.message.includes('班组交接')))
  assert.equal(row(start).shiftId,'day')
  await admin('rotation/respond', { id, version: 2, action: '批准',warningKey:warning.warningKey })
  assert.equal(row(start).shiftId, 'night')
  assert.equal(row(start, 'e11').shiftId, 'day')
  assert.equal(
    db.one("SELECT COUNT(*) n FROM attendance_history WHERE action='调班审批' AND requestId=?", id).n,
    2,
  )
  assert.equal((await staff(get)).swaps[0].status, '已调班')
  await admin('rotation/respond', { id, version: 2, action: '批准' }, 409)
})
test('调班拒绝、撤回、原班次版本改变均不互换，调动后原部门无权审批', async (t) => {
  const { admin, manager, staff, row, db, prepare } = await fixture(t)
  const body = prepare()
  const req = async () => (await staff('rotation/swap', body)).id
  const a = await req()
  await manager('rotation/respond', { id: a, version: 1, action: '拒绝' }, 400)
  await manager('rotation/respond', { id: a, version: 1, action: '拒绝', comment: '不便' })
  await staff('rotation/respond', { id: await req(), version: 1, action: '撤回' })
  const b = await req()
  db.run("UPDATE attendance SET shiftId='early' WHERE id=?", row(start, 'e11').id)
  await manager('rotation/respond', { id: b, version: 1, action: '同意' }, 409)
  assert.equal((await staff(get)).swaps[0].status, '已失效')
  const { id } = await staff('rotation/swap', { ...body, rightShift: 'early' })
  await manager('rotation/respond', { id, version: 1, action: '同意' })
  db.run("UPDATE employees SET department='研发部' WHERE id='e12'")
  await admin('rotation/respond', { id, version: 2, action: '批准' }, 409)
  assert.equal(row(start).shiftId, 'day')
})
test('上一晚实际下班延长跨日时不排重合班，日周工时、连班和班间预警可核对', async (t) => {
  const { db, admin, add, row } = await fixture(t)
  add('e12', day(start, -1), 'night')
  db.run("UPDATE attendance SET inTime='20:00',outTime='09:10',outDay=1 WHERE id=?", row(day(start, -1)).id)
  const cfg = { ...base, pattern: ['day'], limits: { streak: 2, gap: 18, daily: 7, weekly: 16 } }
  const p = await admin('rotation/preview', cfg)
  assert.equal(p.reasons['相邻班次重叠'], 1)
  for (const label of ['单班', '本周排班', '连续排班', '班间休息'])
    assert.ok(p.alerts.some((a) => a.message.startsWith(label)))
  await admin('rotation/commit', { ...cfg, confirmed: true, previewToken: p.previewToken })
  assert.equal(row(start), undefined)
})
test('休息日与工作班可互换，接班人班间不足须复核，锁月失败双侧均不改变', async (t) => {
  const { db, admin, manager, staff, row, add } = await fixture(t)
  add('e12', start, 'day', '休息')
  add('e11', start, 'night')
  add('e12', day(start, 1), 'early')
  const { id } = await staff('rotation/swap', {
    date: start,
    attendanceId: row(start).id,
    version: 1,
    reason: '换休',
    peerId: 'e11',
    rightShift: 'night',
  })
  await manager('rotation/respond', { id, action: '同意', version: 1 })
  const body = { id, action: '批准', version: 2 }
  const result = await admin('rotation/respond', body)
  assert.ok(!result.ok && result.alerts.some((a) => a.message.includes('班间休息')))
  db.run(
    "INSERT INTO month_closures(month,locked,actor,changedAt,reason,snapshot) VALUES(?,1,'admin','','','{}')",
    month,
  )
  await admin('rotation/respond', { ...body, warningKey: result.warningKey }, 409)
  assert.equal(row(start).status, '休息')
  assert.equal(row(start, 'e11').shiftId, 'night')
  db.run('UPDATE month_closures SET locked=0 WHERE month=?', month)
  await admin('rotation/respond', { ...body, warningKey: result.warningKey })
  assert.equal(row(start).shiftId, 'night')
  assert.equal(row(start, 'e11').status, '休息')
})
