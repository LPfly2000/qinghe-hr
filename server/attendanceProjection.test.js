import test from 'node:test'
import assert from 'node:assert/strict'
import { connect, day, now } from './db.js'
import { workspace } from './workspace.js'
import { createApp } from './index.js'

function setup(t) {
  const db = connect(':memory:', true)
  createApp(db)
  t.after(() => db.close())
  const today = now().slice(0, 10)
  const read = (
    range = '',
    role = 'admin',
    page = '考勤管理',
    compact = '1',
    month = today.slice(0, 7),
  ) => {
    const u = db.one(
      'SELECT a.username,a.employeeId,a.role,e.department,e.name FROM accounts a JOIN employees e ON e.id=a.employeeId WHERE username=?',
      role,
    )
    const d = workspace(db, u, { range, page, compact, month })
    const rows = d.attendance.map((row) =>
      Object.fromEntries(d.attendanceColumns.map((k, i) => [k, row[i]])),
    )
    return { ...d, rows }
  }
  const add = (employeeId, date, values = {}) =>
    db.put('attendance', {
      id: employeeId + '-' + date,
      employeeId,
      date,
      shiftId: 'day',
      inTime: '',
      outTime: '',
      status: '',
      ...values,
    })
  return { db, read, today, add }
}

test('按日返回与旧工作区相同的可见打卡，非 compact 仍覆盖月前后七天，周历跨月省略原始打卡', (t) => {
  const { read, today, add } = setup(t)
  const old = read('', 'admin', '考勤管理', '0')
  const todayOnly = read()
  assert.equal(todayOnly.range, 'day:' + today)
  assert.deepEqual(
    todayOnly.rows,
    old.rows.filter((r) => r.date === today),
  )
  const first = '2099-03-01'
  for (let n = -8; n < 39; n++) add('e12', day(first, n))
  const month = read('', 'admin', '考勤管理', '0', '2099-03')
  assert.equal(month.rows.length, 45)
  const week = read('week:2099-03-01', 'manager', '排班管理')
  assert.equal(week.loadedMonth, '2099-03')
  assert.equal(week.rows.length, 7)
  assert.equal(new Date(week.rows.at(-1).date).getUTCDay(), 1)
  assert.equal(new Date(week.rows[0].date).getUTCDay(), 0)
  assert.ok(week.rows.every((r) => !('inTime' in r) && !('outTime' in r)))
  assert.equal(read('none:2099-03-01', 'admin', '排班管理').rows.length, 0)
})
test('按月汇总跨夜分钟、双异常、休假、零值及入离职，逐人跳转不受工号前缀影响', (t) => {
  const { db, read, add } = setup(t)
  const month = '2096-02'
  add('e12', month + '-29', { shiftId: 'night', inTime: '20:10', outTime: '04:40', actualBreakMinutes: 30 })
  add('e12', month + '-03', { status: '休息' })
  add('e12', month + '-04', { status: '请假' })
  add('e12', month + '-05')
  db.run("UPDATE employees SET code='QH0012-B',hireDate='2096-02-27' WHERE id='e13'")
  db.run("UPDATE employees SET status='离职' WHERE id IN ('e14','e15')")
  add('e14', month + '-02')
  const data = read('month:' + month + '-01')
  assert.equal(data.rows.length, 0)
  const sum = (id) => data.attendanceTotals.find((r) => r.id === id)
  assert.deepEqual(sum('e12'), {
    id: 'e12',
    expected: 2,
    present: 1,
    complete: 1,
    work: 480,
    late: 10,
    early: 20,
    迟到: 1,
    早退: 1,
    缺卡: 0,
    请假: 1,
    休息: 1,
    未排班: 25,
    待打卡: 1,
    出勤中: 0,
  })
  assert.equal(sum('e13').未排班, 3)
  assert.equal(sum('e14').未排班, 0)
  assert.equal(sum('e15'), undefined)
  assert.deepEqual(read('month:' + month + '-01:e12').attendanceTotals, [sum('e12')])
  const detail = read('detail:' + month + '-29:e12')
  assert.equal(detail.rows.length, 4)
  assert.equal(detail.rows[0].workMinutes, 480)
  assert.equal(detail.rows[0].outDay, 1)
})
test('切片不缓存跨人数据，实时调岗后原主管无法获取月报或逐日明细，调班只读本人', (t) => {
  const { db, read, add } = setup(t)
  for (const e of ['e1', 'e11', 'e12']) add(e, '2099-05-02')
  const range = 'detail:2099-05-01:e12'
  assert.equal(read(range, 'manager').rows.length, 1)
  assert.equal(read('detail:2099-05-01:e11', 'staff').rows.length, 0)
  assert.deepEqual(
    read('swap:2099-05-01', 'admin', '排班管理').rows.map((r) => r.employeeId),
    ['e1'],
  )
  assert.deepEqual(
    read('swap:2099-05-01', 'manager', '排班管理').rows.map((r) => r.employeeId),
    ['e11'],
  )
  db.run("UPDATE employees SET department='研发部' WHERE id='e12'")
  assert.equal(read(range, 'manager').rows.length, 0)
  assert.deepEqual(read('month:2099-05-01:e12', 'manager').attendanceTotals, [])
  assert.equal(read(range, 'staff').rows.length, 1)
  db.run("UPDATE attendance SET inTime='09:25' WHERE id='e12-2099-05-02'")
  assert.equal(read(range, 'staff').rows[0].lateMinutes, 25)
  for (const invalid of [
    'day:2026-02-31',
    'detail:2026-02-01',
    'week:2026-02-01',
    'day:0000-01-01',
    'month:2099-05-01:e12:extra',
    ['day:2099-05-01'],
  ])
    assert.throws(
      () => read(invalid),
      (e) => e.status === 400,
    )
})
