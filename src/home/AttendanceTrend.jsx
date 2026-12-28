import React, { useState, useEffect, useId, useRef } from 'react'
import { List, ChartLine, CalendarDays, ChevronDown, ChevronRight } from 'lucide-react'
import { offset, monthDay } from './model'

export default function Trend({ data, go }) {
  const [table, setTable] = useState(false)
  const [days, setDays] = useState(7)
  const [focus, setFocus] = useState(null)
  const [w, setWidth] = useState(500)
  const ref = useRef(null)
  const id = useId()
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.max(180, entry.contentRect.width)))
    if (ref.current) observer.observe(ref.current)
    return () => observer.disconnect()
  }, [table, data, days])
  const personal = data.user.role === 'staff'
  const points = Array.from({ length: days }, (_, i) => {
    const date = offset(data.today, i - days + 1)
    const item = data.stats.trend[date]
    return {
      ...item,
      date,
      value: personal ? item?.hours : item?.rate,
      hasData: !!item,
    }
  })
  const numbers = points.filter((p) => p.hasData && p.value != null).map((p) => p.value)
  const lo = personal ? 0 : Math.max(0, Math.min(80, Math.floor(Math.min(...numbers) / 20) * 20))
  const hi = personal ? Math.max(12, Math.ceil(Math.max(...numbers) / 4) * 4) : 100
  const start = 45,
    span = w - start - 18
  const x = (i) => start + (i * span) / (days - 1),
    y = (v) => 15 + (157 * (hi - v)) / (hi - lo)
  const active = focus != null ? points[focus] : null
  const paths = []
  for (let i = 0; i < days; i++) {
    const p = points[i],
      prev = points[i - 1]
    if (!p.hasData || p.value == null) continue
    if (!prev?.hasData || prev.value == null)
      paths.push({ from: x(i), to: x(i), d: `M${x(i)} ${y(p.value)}` })
    else {
      const path = paths[paths.length - 1],
        mid = (x(i) + x(i - 1)) / 2
      path.d += `C${mid} ${y(prev.value)} ${mid} ${y(p.value)} ${x(i)} ${y(p.value)}`
      path.to = x(i)
    }
  }
  const unit = personal ? '小时' : '%'
  const pointAt = (e) => {
    const index = Math.round(
      ((e.clientX - ref.current.getBoundingClientRect().left - start) / span) * (days - 1),
    )
    return Math.max(0, Math.min(days - 1, index))
  }
  const selectPoint = (e) => setFocus(pointAt(e))
  const inspect = (date) => go('考勤管理', { date, mode: '每日明细' })
  const total = points.reduce((sum, p) => sum + (p.present || 0), 0),
    planned = points.reduce((sum, p) => sum + (p.scheduled || 0), 0)
  const description = personal ? '每日工时已扣除休息时间' : '实到 ÷ 应到，不含整班请假和休息'
  const headline = personal
    ? '出勤 ' + total + ' 天'
    : planned
      ? '区间出勤率 ' + Number(((total * 100) / planned).toFixed(1)) + '%'
      : '暂无应出勤数据'
  return (
    <section className="qh-panel qh-trend">
      <div className="qh-heading">
        <h2>{personal ? '工时趋势' : '出勤率趋势'}</h2>
        <div className="qh-chart-actions">
          <button
            className="qh-chart-toggle"
            aria-label={table ? '切换至趋势图' : '切换至每日明细'}
            title={table ? '切换至趋势图' : '切换至每日明细'}
            onClick={() => {
              setTable(!table)
              setFocus(null)
            }}
          >
            {table ? <ChartLine size={16} /> : <List size={16} />}
          </button>
          <label className="qh-range">
            <select
              aria-label="趋势时间范围"
              value={days}
              onChange={(e) => {
                setDays(Number(e.target.value))
                setFocus(null)
              }}
            >
              <option value="7">近 7 天</option>
              <option value="14">近 14 天</option>
              <option value="30">近 30 天</option>
            </select>
            <ChevronDown size={14} />
          </label>
        </div>
      </div>
      <div className="qh-key" aria-live="polite">
        <i />
        <b>{headline}</b>
        <span>{description}</span>
      </div>
      {table ? (
        <div className="qh-day-table" key={days}>
          <table aria-label={personal ? '每日工时' : '每日出勤率'}>
            <thead>
              <tr>
                <th>日期</th>
                <th>{personal ? '状态' : '实到 / 应到'}</th>
                <th>{personal ? '工时' : '出勤率'}</th>
              </tr>
            </thead>
            <tbody>
              {[...points].reverse().map((p) => (
                <tr key={p.date}>
                  <td>
                    <button onClick={() => inspect(p.date)} aria-label={'查看 ' + p.date + ' 考勤'}>
                      {monthDay(p.date)}
                      <ChevronRight size={13} />
                    </button>
                  </td>
                  <td>{!p.hasData ? '暂无记录' : personal ? p.status : p.present + ' / ' + p.scheduled}</td>
                  <td>{p.value != null ? p.value + unit : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : !numbers.length ? (
        <div className="qh-empty qh-zero-trend">
          <CalendarDays size={28} />
          <span>
            近 {days} 天没有{personal ? '工时' : '出勤率'}记录
          </span>
          <button className="qh-link" onClick={() => go('排班管理', { mode: '周排班', date: data.today })}>
            {personal ? '查看我的班表' : '核对排班'} <ChevronRight size={14} />
          </button>
        </div>
      ) : (
        <div className="qh-plot-wrap">
          <button
            type="button"
            ref={ref}
            className="qh-plot"
            aria-describedby={active ? id + '-feedback' : undefined}
            aria-label="点击日期查看考勤，也可使用左右键选择日期并按回车查看"
            onFocus={(e) => {
              if (e.currentTarget.matches(':focus-visible')) setFocus((i) => i ?? days - 1)
            }}
            onClick={(e) => inspect(e.detail ? points[pointAt(e)].date : active?.date || data.today)}
            onPointerMove={selectPoint}
            onPointerDown={selectPoint}
            onPointerLeave={(e) => {
              if (e.pointerType !== 'touch') setFocus(null)
            }}
            onBlur={() => setFocus(null)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') setFocus(null)
              if (['Home', 'End'].includes(e.key)) {
                e.preventDefault()
                setFocus(e.key === 'Home' ? 0 : days - 1)
              }
              if (['ArrowLeft', 'ArrowRight'].includes(e.key)) {
                e.preventDefault()
                setFocus((i) =>
                  i === null
                    ? days - 1
                    : Math.min(days - 1, Math.max(0, i + (e.key === 'ArrowLeft' ? -1 : 1))),
                )
              }
            }}
          />
          <svg
            width="100%"
            height="100%"
            viewBox={`0 0 ${w} 207`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <defs>
              <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
                <stop stopColor="#7d6cf7" stopOpacity=".26" />
                <stop offset="1" stopColor="#7d6cf7" stopOpacity=".02" />
              </linearGradient>
            </defs>
            {[0, 1, 2, 3, 4].map((i) => {
              const tick = lo + ((hi - lo) * i) / 4
              return (
                <g key={i}>
                  <text x="0" y={y(tick) + 4}>
                    {tick}
                    {unit}
                  </text>
                  <line
                    x1={start}
                    x2={w - 10}
                    y1={y(tick)}
                    y2={y(tick)}
                    stroke="#e5e8f0"
                    strokeDasharray={i ? '4 4' : ''}
                  />
                </g>
              )
            })}
            {paths.map((p) => (
              <g key={p.from}>
                <path d={p.d + `L${p.to} 172H${p.from}Z`} fill={'url(#' + id + ')'} />
                <path d={p.d} stroke="#6b5aed" strokeWidth="2.7" fill="none" />
              </g>
            ))}
            {active && <path d={`M${x(focus)} 8V172`} stroke="#a89dfd" strokeDasharray="4 3" />}
            {points.map((p, i) => {
              const step = Math.ceil((46 * (days - 1)) / span)
              const shown = i === days - 1 || (i % step === 0 && x(days - 1) - x(i) >= 44)
              return (
                <g key={p.date}>
                  {p.hasData && p.value != null && (
                    <circle
                      cx={x(i)}
                      cy={y(p.value)}
                      fill="white"
                      r={focus === i ? 5 : days > 14 ? 2 : 3.7}
                      stroke="#6b5aed"
                      strokeWidth="2"
                    />
                  )}
                  {shown && (
                    <text x={x(i)} y="200" textAnchor="middle">
                      {monthDay(p.date)}
                    </text>
                  )}
                </g>
              )
            })}
          </svg>

          {active && (
            <span
              role="status"
              id={id + '-feedback'}
              className="qh-tooltip"
              style={{ left: Math.min(w - 139, Math.max(0, x(focus) + (focus < days / 2 ? 12 : -150))) }}
            >
              {active.date}
              <b>{active.hasData && active.value != null ? active.value + unit : '—'}</b>
              {!active.hasData
                ? '暂无记录'
                : personal
                  ? active.status
                  : `实到 ${active.present} / 应到 ${active.scheduled}`}
              <small>查看当日考勤 ›</small>
            </span>
          )}
        </div>
      )}
    </section>
  )
}
