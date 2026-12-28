// Isolated, non-persistent 500-person full-year exercise. Durations depend on the host.
import { fixture } from '../tests/fixture.mjs'
import { day } from '../server/db.js'
import assert from 'node:assert/strict'

const { db, today, login, close } = await fixture(null, { demo: false })
const end = day(today.slice(0, 7) + '-01', -1)
const first = day(end, -364)
const months = [end.slice(0, 7)]
while (months.length < 12) months.push(day(months.at(-1) + '-01', -1).slice(0, 7))
try {
  db.transaction(() => {
    db.run("UPDATE employees SET hireDate=? WHERE id='e1'", first)
    for (let i = 2; i <= 20; i++) db.put('departments', { id: 'd' + i, name: '部门' + i, head: '' })
    for (let i = 2; i <= 500; i++) {
      const unit = Math.ceil(i / 25)
      db.put('employees', {
        id: 'e' + i,
        code: 't' + i,
        name: '模拟员工' + i,
        department: unit === 1 ? '管理部' : '部门' + unit,
        position: '员工',
        level: '',
        status: '正式',
        hireDate: first,
        contractEnd: '',
        phone: '',
        salary: 0,
        shiftId: 'day',
      })
    }
    db.run(
      `WITH RECURSIVE dates(d) AS (
      VALUES(?) UNION ALL SELECT date(d,'+1 day') FROM dates WHERE d<?
    ) INSERT INTO attendance (id,employeeId,date,shiftId,inTime,outTime,status)
    SELECT e.id||'-'||d,e.id,d,'day','09:00','18:00','' FROM dates CROSS JOIN employees e`,
      first,
      end,
    )
  })
  assert.equal(db.one('SELECT count(*) AS n FROM attendance').n, 182500)
  const a = await login()
  const { revision } = await a('workforce/check')
  const ms = (n) => Number(n.toFixed(1))
  const measure = (times) => {
    const sorted = [...times].sort((a, b) => a - b)
    const at = Math.floor(times.length / 2)
    return {
      total: ms(times.reduce((a, b) => a + b, 0)),
      median: ms(times.length % 2 ? sorted[at] : (sorted[at - 1] + sorted[at]) / 2),
      max: ms(Math.max(...times)),
    }
  }
  const calls = []
  for (const run of ['首次读取', '重复读取']) {
    const timings = [],
      health = []
    let bytes = 0,
      records = 0,
      minutes = 0
    for (const month of months) {
      const start = performance.now()
      const response = await a('workforce/month?' + new URLSearchParams({ month, revision }))
      timings.push(performance.now() - start)
      assert.equal(response.rows.length, 20)
      bytes += Buffer.byteLength(JSON.stringify(response))
      for (const unit of response.rows) {
        records += unit.recorded
        minutes += unit.minutes
        assert.equal(unit.head, 25)
      }
      // The same HTTP server must remain available between monthly computations.
      const checkpoint = performance.now()
      await a('workforce/check?revision=' + revision)
      health.push(performance.now() - checkpoint)
    }
    assert.equal(records, 182500)
    assert.equal(minutes, 182500 * 480)
    assert.ok(bytes < 200000)
    calls.push({ run, records, bytes, monthMs: measure(timings), checkMs: measure(health) })
  }
  console.log(
    JSON.stringify({ first, end, months: months.length, employees: 500, departments: 20, calls }, null, 2),
  )
} finally {
  await close()
}
