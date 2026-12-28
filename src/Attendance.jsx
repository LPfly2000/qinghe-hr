import {leaveParts,leaveDays} from '../shared/halfDay.js'
import {useViewState} from './PageMemory'
import React, { useEffect, useMemo, useState } from 'react'
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Download,
  Fingerprint,
  Plus,
  Search,
  Upload,
} from 'lucide-react'
import { addDays, download } from './shared'
import './attendance.css'
import Rotation from './Rotation'
import Qualifications from './Qualifications'
export { AttendanceEditor } from './AttendanceEditor'

const pad = (n) => String(n).padStart(2, '0')
const exceptions = ['迟到', '早退', '缺卡']
const dateText = (d) => d.slice(5).replace('-', '/')
const key = (id, d) => id + '@' + d
const canEdit = (u, id) => u.role === 'admin' || (u.role === 'manager' && u.employeeId !== id)
const off = (r) => ['休息', '请假', '未排班', '入职前'].includes(r.status)
const flags = (r) => (r.flags?.length ? r.flags : [r.status])
const duration = (m) => Math.floor(m / 60) + ':' + pad(m % 60)
const clock = (r, side) => (r[side + 'Time'] ? (r[side + 'Day'] ? '次日 ' : '') + r[side + 'Time'] : '—')
const nextMonth = (m) => addDays(m + '-01', 32).slice(0, 7) + '-01'
const shiftLabel = (s) => s.start + '–' + (s.end < s.start ? '次日 ' : '') + s.end
function matches(r, filter) {
  return (
    !filter ||
    (filter === '异常' && flags(r).some((x) => exceptions.includes(x))) ||
    (filter === '请假' && !!r.leavePart) ||
    (filter === '实到' && !!r.inTime) ||
    flags(r).includes(filter)
  )
}
function Badge({ text }) {
  const kind = ['缺卡'].includes(text)
    ? 'red'
    : ['迟到', '早退'].includes(text)
      ? 'orange'
      : ['正常', '出勤中'].includes(text)
        ? 'green'
        : ['未排班', '休息', '待打卡', '入职前'].includes(text)
          ? 'gray'
          : ''
  return <span className={'pill ' + kind}>{text}</span>
}
function PagerTable({ headers, rows, render, caption, kind }) {
  const [page, setPage] = useState(0)
  const size = 12,
    count = Math.max(1, Math.ceil(rows.length / size)),
    p = Math.min(page, count - 1)
  return (
    <>
      <div className={'scrolltable at-' + kind} tabIndex={0} role="region" aria-label={caption}>
        <table aria-label={caption}>
          <thead>
            <tr>
              {headers.map((h) => (
                <th key={h} scope="col">
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>{rows.slice(p * size, p * size + size).map(render)}</tbody>
        </table>
      </div>
      {!rows.length && <div className="empty">暂无匹配记录</div>}
      <div className="pager">
        共 {rows.length} 条
        <button aria-label="上一页" disabled={!p} onClick={() => setPage(p - 1)}>
          <ChevronLeft />
        </button>
        {p + 1} / {count}
        <button aria-label="下一页" disabled={p + 1 >= count} onClick={() => setPage(p + 1)}>
          <ChevronRight />
        </button>
      </div>
    </>
  )
}
const who = (e) => (
  <span className="at-name">
    {e.name}
    <small>
      {e.code} · {e.department}
    </small>
  </span>
)
function summary(e, days) {
  const out = {
    e,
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
    未排班: 0,
    待打卡: 0,
    出勤中: 0,
  }
  for (const r of days) {
    out.请假+=leaveDays(r)
    if (!off(r)) out.expected++
    if (r.inTime) out.present++
    if (r.inTime && r.outTime) out.complete++
    out.work += r.workMinutes || 0
    out.late += r.lateMinutes || 0
    out.early += r.earlyMinutes || 0
    for (const x of flags(r)) if (x!=='请假' && Object.hasOwn(out, x)) out[x]++
  }
  return out
}
function rollDate(d, n, monthly) {
  if (monthly)
    return n > 0 ? nextMonth(d.slice(0, 7)) : addDays(d.slice(0, 7) + '-01', -1).slice(0, 7) + '-01'
  return addDays(d, n)
}
const weeknames = Array.from('一二三四五六日')
export function Attendance({
  data: d,
  page,
  open,
  selectMonth,
  selectRange,
  go:navigateTo,
  initialFilter,
  notify,
  api,
  refresh,
}) {
  const schedule = page === '排班管理',
    admin = d.user.role === 'admin',
    staff = d.user.role === 'staff'
  const tabs = schedule
    ? staff
      ? ['周排班', '调班申请']
      : ['周排班', '周期排班', '工作日历', '调班申请', '资格核对', '班次设置']
    : ['每日明细', '月度汇总']
  const [mode, setMode] = useViewState('mode', tabs.includes(initialFilter?.mode) ? initialFilter.mode : tabs[0]),
    [date, setDate] = useViewState('date', initialFilter?.date || d.today)
  const [search, setSearch] = useViewState('search', initialFilter?.q || ''),
    [department, setDepartment] = useViewState('department', initialFilter?.department || ''),
    [filter, setFilter] = useViewState('filter', 
      (typeof initialFilter === 'string' ? initialFilter : initialFilter?.filter) || '',
    )
  const [subject, selectSubject] = useViewState('subject', initialFilter?.employeeId || '')
  const [detail, setDetail] = useViewState('detail', initialFilter?.detail && initialFilter?.employeeId || '')
  const extra = schedule && ['周期排班', '工作日历', '调班申请', '资格核对'].includes(mode)
  const week = mode === '周排班',
    monthly = mode === '月度汇总',
    settings = mode === '班次设置'
  const month = date.slice(0, 7),
    projected = typeof d.range === 'string' && !!selectRange,
    view = week
      ? 'week'
      : monthly
        ? detail
          ? 'detail'
          : 'month'
        : mode === '调班申请'
          ? 'swap'
          : schedule
            ? 'none'
            : 'day',
    target = monthly ? detail || subject : '',
    range = view + ':' + date + (target ? ':' + target : ''),
    loaded = projected ? d.range === range : d.loadedMonth === month
  // Always pass the latest selection to the shell, even when navigating back to
  // the displayed date while a different request is still in flight.
  useEffect(() => {
    if (projected) selectRange(range)
    else selectMonth(month)
  }, [range, projected])
  const monday = addDays(date, -((new Date(date).getUTCDay() + 6) % 7))
  const weekDates = weeknames.map((_, i) => addDays(monday, i))
  const allDays = useMemo(
    () =>
      Array.from(
        { length: Number(addDays(nextMonth(month), -1).slice(-2)) },
        (_, i) => month + '-' + pad(i + 1),
      ),
    [month],
  )
  const shiftMap = useMemo(() => new Map(d.shifts.map((x) => [x.id, x])), [d.shifts])
  const index = useMemo(
    () => new Map((d.attendance || []).map((x) => [key(x.employeeId, x.date), x])),
    [d.attendance],
  )
  const byId = useMemo(() => new Map(d.employees.map((e) => [e.id, e])), [d.employees])
  const term = search.trim().toLowerCase(),
    test = (s) => s.toLowerCase().includes(term)
  const people = d.employees.filter(
    (e) =>
      (!subject || e.id === subject) &&
      (!department || e.department === department) &&
      test([e.code, e.name, e.department, e.position].join(' ')),
  )
  const record = (e, date) =>
    index.get(key(e.id, date)) || {
      employeeId: e.id,
      date,
      shiftId: e.shiftId,
      status: date < e.hireDate ? '入职前' : '未排班',
    }
  const forPerson = (e) =>
    allDays.flatMap((day) => {
      const r = record(e, day)
      return r.status === '入职前' || (e.status === '离职' && !r.id) ? [] : [r]
    })
  const all =
    monthly && !projected ? people.map((e) => ({ e, days: forPerson(e) })).filter((x) => x.days.length) : []
  const roster = week
    ? people.filter((e) => e.status !== '离职' || weekDates.some((day) => index.has(key(e.id, day))))
    : []
  const daily = monthly
    ? projected
      ? loaded && detail && byId.has(detail)
        ? forPerson(byId.get(detail))
        : []
      : all.find((x) => x.e.id === detail)?.days || []
    : !schedule
      ? people
          .map((e) => record(e, date))
          .filter((r) => r.status !== '入职前' && (byId.get(r.employeeId).status !== '离职' || r.id))
      : []
  const peopleSet = new Set(people.map((e) => e.id))
  const totals =
    projected && monthly && loaded && !detail
      ? (d.attendanceTotals || [])
          .filter((r) => byId.has(r.id) && peopleSet.has(r.id))
          .map((r) => ({ ...r, e: byId.get(r.id) }))
      : all.map(({ e, days }) => summary(e, days))
  const shifts = d.shifts.filter((s) => test(s.name + ' ' + s.start + ' ' + s.end))
  const showDaily = !schedule && (!monthly || detail)
  const rows = settings
    ? shifts
    : week
      ? roster
      : showDaily
        ? daily.filter((r) => matches(r, filter))
        : totals
  function clear() {
    setSearch('')
    selectSubject('')
    setDepartment('')
    setFilter('')
    setDetail('')
  }
  function exportTable() {
    const common = ['工号', '姓名', '部门'],
      info = (e) => [e.code, e.name, e.department]
    const monthRows = [
      [
        ...common,
        '月份',
        '应出勤天数',
        '实到天数',
        '完整打卡天数',
        '工时合计',
        '分钟合计',
        '迟到次数',
        '迟到分钟',
        '早退次数',
        '早退分钟',
        '缺卡天数',
        '请假天数',
        '休息天数',
        '未排班天数',
        '待打卡天数',
        '出勤中天数',
      ],
      ...totals.map((r) => [
        ...info(r.e),
        month,
        r.expected,
        r.present,
        r.complete,
        (r.work / 60).toFixed(2),
        r.work,
        r.迟到,
        r.late,
        r.早退,
        r.early,
        r.缺卡,
        r.请假,
        r.休息,
        r.未排班,
        r.待打卡,
        r.出勤中,
      ]),
    ]
    const sheet = settings
      ? [
          ['班次名称', '上班', '下班', '跨夜', '休息分钟'],
          ...shifts.map((s) => [s.name, s.start, s.end, s.end < s.start ? '是' : '否', s.breakMinutes]),
        ]
      : week
        ? [
            [...common, ...weekDates],
            ...roster.map((e) => [
              ...info(e),
              ...weekDates.map((date) => {
                const r = record(e, date)
                return off(r) ? r.status : shiftMap.get(r.shiftId).name+(r.leavePart?" · "+leaveParts[r.leavePart]+"假":"")
              }),
            ]),
          ]
        : showDaily
          ? [
              [
                ...common,
                '出勤日期',
                '班次',
                '上班时间',
                '下班时间',
                '休息分钟',
                '实际工时',
                '实际分钟',
                '状态',
                '迟到分钟',
                '早退分钟',
              ],
              ...rows.map((r) => [
                ...info(byId.get(r.employeeId)),
                r.date,
                off(r) ? '' : shiftMap.get(r.shiftId).name,
                clock(r, 'in'),
                clock(r, 'out'),
                off(r) ? '' : (r.actualBreakMinutes ?? r.plannedBreak ?? shiftMap.get(r.shiftId).breakMinutes),
                r.hours ?? '',
                r.workMinutes ?? '',
                flags(r).join(' / ')+(r.leavePart?' / '+leaveParts[r.leavePart]+'请假':''),
                r.lateMinutes || 0,
                r.earlyMinutes || 0,
              ]),
            ]
          : monthRows
    download((detail ? '个人月度明细' : mode) + '-' + (monthly ? month : week ? monday : date), sheet)
    notify('已导出 ' + rows.length + ' 条记录')
  }
  const edit = (r) => open('attendance', r)
  const todayAction = () => {
    setDate(d.today)
    setDetail('')
    setFilter('')
  }
  const step = (n) => rollDate(date, n * (week ? 7 : 1), monthly)
  const allowed = (v) => v >= '1900-01-01' && v <= '2199-12-31'
  function go(v) {
    if (v && allowed(v)) setDate(v)
  }
  const defaultDay = monthly && month === d.today.slice(0, 7) ? d.today : date
  const title = week
    ? dateText(monday) + ' 至 ' + dateText(weekDates[6]) + ' · 跨夜班次归入开始日'
    : settings
      ? '各班次的时段、休息安排与默认人数'
      : monthly
        ? '月报按班次归属日汇总，迟到与早退分别统计'
        : '按出勤日期核对打卡、异常与实际工时'
  const locked = (v) => d.lockedMonths?.includes(v.slice(0, 7))
  const lockedPeriod = Array.from(
    new Set((week ? weekDates : [date]).filter(locked).map((v) => v.slice(0, 7))),
  ).join('、')
  const labels = week
    ? ['员工', ...weekDates.map((day, i) => '周' + weeknames[i] + ' ' + dateText(day))]
    : settings
      ? ['班次名称', '上班', '下班', '休息（分钟）', '默认人数', '操作']
      : showDaily
        ? [
            detail ? '日期' : '员工',
            detail ? '班次' : '班次 / 归属日期',
            '上班',
            '下班',
            '工时',
            '状态',
            '操作',
          ]
        : [
            '员工',
            '应到 / 实到',
            '完整打卡',
            '工时合计',
            '迟到',
            '早退',
            '缺卡',
            '请假',
            '休息',
            '未排班',
            '操作',
          ]
  function render(r) {
    if (settings)
      return (
        <tr key={r.id}>
          <td>{r.name}</td>
          <td>{r.start}</td>
          <td>
            {r.end < r.start ? '次日 ' : ''}
            {r.end}
          </td>
          <td>{r.breakMinutes}</td>
          <td>{d.employees.filter((x) => x.status !== '离职' && r.id === x.shiftId).length}</td>
          <td>
            <button className="link" onClick={() => open('shifts', r)}>
              {admin ? '编辑' : '查看'}
            </button>
          </td>
        </tr>
      )
    if (week)
      return (
        <tr key={r.id}>
          <td>{who(r)}</td>
          {weekDates.map((day, i) => {
            const rec = record(r, day),
              s = shiftMap.get(rec.shiftId),
              label = off(rec) ? rec.status : s.name + (rec.leavePart?' · '+leaveParts[rec.leavePart]+'假':''),
              visibleLabel = label + (locked(day) ? ' · 锁定' : ''),
              timeLabel = off(rec) ? '' : s.start + '–' + s.end + (s.end < s.start ? ' ⁺¹' : '')
            return (
              <td
                key={day}
                data-day={dateText(day) + ' 周' + weeknames[i]}
                className={day === d.today ? 'at-today' : ''}
              >
                <button
                  className={
                    'at-slot ' +
                    (off(rec)
                      ? rec.status === '请假'
                        ? 'leave'
                        : 'off'
                      : s.end < s.start
                        ? 'night'
                        : 'day')
                  }
                  disabled={
                    rec.status === '入职前' ||
                    (!rec.id && (!canEdit(d.user, r.id) || r.status === '离职' || locked(day)))
                  }
                  aria-label={[r.name, r.code, day, visibleLabel, timeLabel, locked(day) ? '已月结' : '']
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => edit(rec)}
                >
                  <b>{visibleLabel}</b>
                  {timeLabel && <small>{timeLabel}</small>}
                </button>
              </td>
            )
          })}
        </tr>
      )
    if (!showDaily)
      return (
        <tr key={r.id}>
          <td>{who(r.e)}</td>
          <td data-label="应到 / 实到">
            {r.expected} / {r.present}
          </td>
          <td data-label="完整打卡">{r.complete}</td>
          <td data-label="合计时分">{duration(r.work)}</td>
          <td data-label="迟到">
            {r.迟到} 次 · {r.late} 分
          </td>
          <td data-label="早退">
            {r.早退} 次 · {r.early} 分
          </td>
          {['缺卡', '请假', '休息', '未排班'].map((x) => (
            <td data-label={x} key={x}>
              {r[x]}
            </td>
          ))}
          <td>
            <button
              className="link"
              onClick={() => {
                setDetail(r.id)
                setFilter('')
              }}
            >
              逐日核对
            </button>
          </td>
        </tr>
      )
    const e = byId.get(r.employeeId),
      editable = canEdit(d.user, e.id) && r.status !== '请假' && !locked(r.date)
    return (
      <tr key={key(e.id, r.date)}>
        <td>{detail ? r.date : who(e)}</td>
        <td data-label="班次">
          <span className="at-shift-name">{off(r) ? '—' : shiftMap.get(r.shiftId).name}</span>
          {!detail && (
            <time className="at-record-date" dateTime={r.date}>
              {r.date}
            </time>
          )}
        </td>
        <td data-label="上班">{clock(r, 'in')}</td>
        <td data-label="下班">{clock(r, 'out')}</td>
        <td data-label="工时">{r.inTime && r.outTime ? duration(r.workMinutes) : '—'}</td>
        <td className="at-flags">
          {r.leavePart&&<Badge text={leaveParts[r.leavePart]+"假"}/>}
          {flags(r).map((x) => (
            <Badge key={x} text={x} />
          ))}
        </td>
        <td>
          <div className="rowActions">
            {(r.id || editable) && (
              <button onClick={() => edit(r)}>{editable ? (r.id ? '编辑' : '排班') : '查看'}</button>
            )}
            {!off(r) && !locked(r.date) && e.status !== '离职' && (
              <button
                onClick={() =>
                  open('requests', {
                    type: '补卡',
                    employeeId: r.employeeId,
                    startDate: r.date,
                    inTime: r.inTime,
                    outTime: r.outTime,
                  })
                }
              >
                补卡
              </button>
            )}
          </div>
        </td>
      </tr>
    )
  }
  return (
    <section className="work attendance">
      <div className="workhead">
        <div>
          <h1>{page}</h1>
          <p>
            {extra
              ? {
                  资格核对: '排班日期内的课程、证照和任职变化，按工作班次核对',
                  周期排班: '按固定周期生成班表，发布前先核对工时与冲突',
                  工作日历: '维护企业统一休息日与调休上班日',
                  调班申请: '同事确认后由主管或管理员审批，双方班表同步更新',
                }[mode]
              : title}
          </p>
        </div>
        {!extra && (
          <div className="buttons">
            {!schedule && (
              <button className="act" onClick={() => open('punch')}>
                <Fingerprint />
                打卡
              </button>
            )}
            {!schedule && admin && (
              <button className="act" onClick={() => open('attendance', { importMode: true })}>
                <Upload />
                导入考勤
              </button>
            )}
            <button className="act" disabled={!rows.length || !loaded} onClick={exportTable}>
              <Download />
              导出
            </button>
            {schedule && !staff && (
              <button
                className="act primary"
                onClick={() => open('schedule', { startDate: monday, endDate: weekDates[6] })}
              >
                <CalendarDays />
                批量排班
              </button>
            )}
            {schedule && admin && (
              <button className="act" onClick={() => open('shifts')}>
                <Plus />
                新增班次
              </button>
            )}
            {!schedule && !staff && (
              <button
                className="act primary"
                disabled={locked(defaultDay) || !loaded}
                onClick={() => open('attendance', { date: defaultDay })}
              >
                <Plus />
                录入考勤
              </button>
            )}
          </div>
        )}
      </div>
      {showDaily && loaded && !detail && (
        <div className="metricrow">
          {['', '实到', '迟到', '早退', '缺卡', '未排班'].map((x) => (
            <button
              key={x}
              className={filter === x ? 'chosen' : ''}
              aria-pressed={filter === x}
              onClick={() => setFilter(filter === x ? '' : x)}
            >
              {x || '全部员工'}
              <b>{daily.filter((r) => matches(r, x)).length}</b>
            </button>
          ))}
        </div>
      )}
      <div className="paper">
        <div className="tabs">
          {tabs.map((x) => (
            <button
              key={x}
              className={x === mode ? 'selected' : ''}
              aria-pressed={x === mode}
              onClick={() => {
                if (x === '调班申请' && date <= d.today) setDate(addDays(d.today, 1))
                setMode(x)
                setFilter('')
                setDetail('')
              }}
            >
              {x}
            </button>
          ))}
        </div>
        {mode === '资格核对' && extra && !staff ? (
          <Qualifications {...{d,date,go:navigateTo,api,notify}}/>
        ) : extra ? (
          <Rotation
            key={mode}
            {...{
              d: loaded ? d : { ...d, attendance: [], loadedMonth: '' },
              mode,
              api,
              notify,
              refresh,
              date,
              setDate,
              initialFilter,
            }}
          />
        ) : (
          <>
            <div className="tools">
              {!settings && (
                <>
                  <div className="datepick">
                    <button aria-label="上一期" disabled={!allowed(step(-1))} onClick={() => go(step(-1))}>
                      <ChevronLeft />
                    </button>
                    <input
                      type={monthly ? 'month' : 'date'}
                      aria-label={monthly ? '考勤月份' : week ? '排班所在日期' : '考勤日期'}
                      value={monthly ? month : date}
                      min={monthly ? '1900-01' : '1900-01-01'}
                      max={monthly ? '2199-12' : '2199-12-31'}
                      onChange={(e) => e.target.value && go(e.target.value + (monthly ? '-01' : ''))}
                    />
                    <button aria-label="下一期" disabled={!allowed(step(1))} onClick={() => go(step(1))}>
                      <ChevronRight />
                    </button>
                  </div>
                  <button className="link" onClick={todayAction}>
                    {monthly ? '本月' : week ? '本周' : '今天'}
                  </button>
                </>
              )}
              {subject && !settings && (
                <button className="act" onClick={() => selectSubject('')}>
                  仅 {byId.get(subject)?.name || '指定员工'} ×
                </button>
              )}
              {!detail && (
                <label className="query">
                  <Search />
                  <input
                    type="search"
                    placeholder="搜索当前列表"
                    aria-label={settings ? '搜索班次' : '搜索姓名、工号、部门或岗位'}
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </label>
              )}
              {!staff && !settings && !detail && (
                <select
                  value={department}
                  aria-label="部门筛选"
                  onChange={(e) => setDepartment(e.target.value)}
                >
                  <option value="">全部部门</option>
                  {d.departments.map((x) => (
                    <option key={x.id}>{x.name}</option>
                  ))}
                </select>
              )}
              {showDaily && (
                <select aria-label="状态筛选" value={filter} onChange={(e) => setFilter(e.target.value)}>
                  <option value="">全部状态</option>
                  {[
                    '实到',
                    '异常',
                    '正常',
                    '出勤中',
                    '待打卡',
                    ...exceptions,
                    '请假',
                    '休息',
                    '未排班',
                  ].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              )}
              <button
                className="link"
                onClick={() => {
                  clear()
                  todayAction()
                }}
              >
                重置
              </button>
            </div>
            {!settings && lockedPeriod && (
              <p role="status" className="at-lock">
                {lockedPeriod} 已月结，归入该月的考勤和排班仅可查看、导出。需调整时请联系管理员核对并解锁。
              </p>
            )}
            {detail && (
              <div className="at-sub">
                <button className="link" onClick={() => setDetail('')}>
                  返回月度汇总
                </button>
                　{byId.get(detail)?.name} · {byId.get(detail)?.code}
              </div>
            )}
            {loaded ? (
              <PagerTable
                key={[mode, date, detail, filter, department, term].join('|')}
                {...{
                  headers: labels,
                  rows,
                  render,
                  kind: week ? 'week' : settings ? 'settings' : showDaily ? 'day' : 'month',
                  caption: mode,
                }}
              />
            ) : (
              <div className="empty" role="status">
                正在加载 {month} 考勤…
              </div>
            )}
          </>
        )}
      </div>
      {!settings && !extra && (
        <p className="at-foot">
          {week
            ? '浅紫色代表跨夜班。未排班时，首次打卡按员工默认班次登记。'
            : monthly && !detail
              ? '应到按当月已排工作班次统计，不含整班请假、休息和未排班。半班假计 0.5 天，剩余时段仍应打卡。实到指有上班卡。工时以小时和分钟显示。'
              : '工时以小时和分钟显示，扣除实际休息时间或班次默认休息时间。'}
        </p>
      )}
    </section>
  )
}
