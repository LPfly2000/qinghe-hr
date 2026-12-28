import {leaveDays} from '../shared/halfDay.js'
import { day, ensure } from './db.js'
import { scope, monthBounds } from './access.js'
import { attendanceStatus } from './attendance.js'

// One request owns the staff list, locks, shifts and projected rows. Never reuse a slice across users.
const columns = 'id,employeeId,date,shiftId,inTime,outTime,status,inDay,outDay,actualBreakMinutes,version,leavePart'
export const dayColumns = [...columns.split(','), 'hours', 'workMinutes', 'flags', 'lateMinutes', 'earlyMinutes', 'plannedBreak']
const weekColumns = ['id', 'employeeId', 'date', 'shiftId', 'status', 'leavePart']
function aggregate(people, records, shifts, stamp, start, end) {
  const totals = new Map(),
    eligibleFrom = new Map()
  for (const e of people) {
    const first = e.hireDate > start ? e.hireDate : start
    const missing =
      e.status === '离职' || first >= end ? 0 : (Date.parse(end) - Date.parse(first)) / 86400000
    if (missing) eligibleFrom.set(e.id, first)
    totals.set(e.id, {
      id: e.id,
      expected: 0,
      present: 0,
      complete: 0,
      work: 0,
      late: 0,
      early: 0,
      迟到: 0,
      早退: 0,
      缺卡: 0,
      请假: 0,
      休息: 0,
      未排班: missing,
      待打卡: 0,
      出勤中: 0,
    })
  }
  const seen = new Set()
  for (const row of records) {
    const sum = totals.get(row.employeeId)
    if (!sum) continue
    seen.add(row.employeeId)
    const r = attendanceStatus(row, shifts.get(row.shiftId), stamp)
    if (sum.未排班 > 0 && row.date >= eligibleFrom.get(row.employeeId)) sum.未排班--
    if (!['休息', '请假'].includes(r.status)) sum.expected++
    sum.请假+=leaveDays(r)
    if (r.inTime) sum.present++
    if (r.inTime && r.outTime) sum.complete++
    sum.work += r.workMinutes
    sum.late += r.lateMinutes
    sum.early += r.earlyMinutes
    for (const flag of r.flags.length ? r.flags : [r.status]) if (flag!=='请假' && Object.hasOwn(sum, flag)) sum[flag]++
  }
  return [...totals.values()].filter((r) => seen.has(r.id) || r.未排班 > 0)
}
export function projectAttendance(db, d, stamp, range) {
  const roster = d.page === '排班管理'
  const fallback = d.loadedMonth === d.today.slice(0, 7) ? d.today : d.loadedMonth + '-01'
  if (range === undefined || range === '') range = (roster ? 'week:' : 'day:') + fallback
  const match =
    typeof range === 'string' &&
    /^(day|week|month|detail|swap|none):((?:19|20|21)\d\d-\d\d-\d\d)(?::([^:\x00-\x1f]{1,80}))?$/.exec(
      range,
    )
  ensure(match, '考勤视图参数无效')
  const [, mode, date, focus] = match
  ensure(
    (roster ? ['week', 'swap', 'none'] : ['day', 'month', 'detail']).includes(mode),
    '视图与页面不匹配',
  )
  ensure(Number.isFinite(Date.parse(date)) && day(date, 0) === date, '请选择有效日期')
  ensure(!(roster && focus) && !(mode === 'detail' && !focus), '请核对考勤人员范围')
  d.loadedMonth = date.slice(0, 7)
  d.range = range
  d.attendance = []
  d.attendanceColumns = mode === 'week' ? weekColumns : dayColumns
  if (mode === 'none') return
  let [start, end] = monthBounds(d.loadedMonth)
  if (mode === 'day') {
    start = date
    end = day(date, 1)
  }
  if (mode === 'week') {
    start = day(date, -((new Date(date).getUTCDay() + 6) % 7))
    end = day(start, 7)
  }
  const id = mode === 'swap' ? d.user.employeeId : focus
  const [where, args] = scope(d.user)
  const select = mode === 'week' ? weekColumns.join(',') : columns
  const rows = db.all(
    `SELECT ${select} FROM attendance WHERE date>=? AND date<? AND ${where}${id ? ' AND employeeId=?' : ''} ORDER BY date DESC,rowid DESC`,
    start,
    end,
    ...args,
    ...(id ? [id] : []),
  )
  const shifts = new Map(d.shifts.map((s) => [s.id, s]))
  if (mode === 'month') {
    d.attendanceTotals = aggregate(
      id ? d.employees.filter((e) => e.id === id) : d.employees,
      rows,
      shifts,
      stamp,
      start,
      end,
    )
    return
  }
  d.attendance = rows.map((row) => {
    const r = mode === 'week' ? row : attendanceStatus(row, shifts.get(row.shiftId), stamp)
    return d.attendanceColumns.map((k) => r[k])
  })
}
