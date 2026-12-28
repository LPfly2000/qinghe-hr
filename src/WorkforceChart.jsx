import React, { useEffect, useRef } from 'react'
import { ArrowUpRight, BookOpen, ChevronLeft, ChevronRight } from 'lucide-react'
import { money } from './shared'

// Raw counts and hundredths are aggregated before formatting, including in CSV and tooltips.
export const fields = {
  head: ['期末在职', '人'],
  trial: ['在职试用', '人'],
  new: ['入职', '人'],
  exits: ['离职', '人'],
  promo: ['已批晋升', '次'],
  rate: ['到岗率', '%'],
  scheduled: ['应到', '人日'],
  present: ['签到', '人日'],
  anomalies: ['考勤异常', '人日'],
  late: ['迟到', '人日'],
  early: ['早退', '人日'],
  missing: ['缺卡', '人日'],
  minutes: ['工时', '小时'],
  overtime100: ['批准加班', '小时'],
  leave: ['请假', '人日'],
  rest: ['休息', '人日'],
  recorded: ['考勤记录', '人日'],
  paid: ['已发工资单', '张'],
  netFen: ['已发布工资', '元'],
}
export const metricLabels = {
  head: '期末在职',
  moves: '入职与离职',
  rate: '到岗率',
  anomalies: '考勤异常',
  overtime100: '批准加班',
  minutes: '工时',
  netFen: '已发布工资',
}
const attendanceKeys = [
  'scheduled',
  'present',
  'anomalies',
  'late',
  'early',
  'missing',
  'minutes',
  'leave',
  'rest',
]
export const columns = (admin) => Object.keys(fields).filter((k) => admin || !['paid', 'netFen'].includes(k))
export const defaultColumns = (admin) => [
  'head',
  'new',
  'exits',
  'rate',
  'anomalies',
  'overtime100',
  ...(admin ? ['netFen'] : []),
]
export const graphs = (admin) => Object.keys(metricLabels).filter((k) => admin || k !== 'netFen')
export function aggregate(rows, admin) {
  if (!rows.length) return null
  const raw = {}
  for (const k of columns(admin)) {
    if (k !== 'rate') raw[k] = rows.reduce((n, r) => n + (r[k] ?? 0), 0)
  }
  return raw
}
export function series(months, items, unit, admin) {
  return months.map((month) => {
    const summary = items[month]
    if (!summary) return { month, waiting: true }
    const selected = unit ? summary.rows.filter((r) => r.departmentId === unit) : summary.rows
    return {
      month,
      lockedAt: summary.lockedAt,
      observedTo: summary.observedTo,
      current: month === summary.today.slice(0, 7),
      unknown: admin && summary.rows.some((r) => !r.departmentId),
      name: unit ? selected[0]?.name : '全公司',
      estimated: unit ? selected[0]?.estimated : summary.estimated,
      raw: aggregate(selected, admin),
    }
  })
}
function number(raw, k) {
  if (!raw || (!raw.recorded && attendanceKeys.includes(k))) return null
  if (k === 'rate') return raw.scheduled ? Math.round((1000 * raw.present) / raw.scheduled) / 10 : null
  if (k === 'netFen' && !raw.paid) return null
  return k === 'minutes' ? raw[k] / 60 : ['netFen', 'overtime100'].includes(k) ? raw[k] / 100 : raw[k]
}
const count = (n) => n.toLocaleString('zh-CN')
export function format(raw, k, csv = false) {
  const v = number(raw, k)
  if (v === null) return csv ? '' : '—'
  if (k === 'netFen') return csv ? v.toFixed(2) : money(v)
  if (k === 'rate') return v.toFixed(1) + (csv ? '' : '%')
  if (k === 'minutes' || k === 'overtime100') return v.toFixed(2)
  return csv ? v : count(v)
}
export function basis(row, admin) {
  if (row.waiting) return '待读取'
  if (row.lockedAt) return '锁月快照'
  if (row.current || !admin) return '当前部门'
  return '月末任职优先'
}

function delta(rows, i, k) {
  const current = number(rows[i]?.raw, k),
    previous = number(rows[i - 1]?.raw, k)
  if (current == null || previous == null) return ''
  if (rows[i].current && k !== 'head') return '本月未结束，暂不与整月比较'
  const comparison = k === 'head' ? '较上月末 ' : '较上月 '
  const delta = current - previous
  const decimals = k === 'rate' ? 1 : ['overtime100', 'minutes', 'netFen'].includes(k) ? 2 : 0
  const shown = Number(delta.toFixed(decimals))
  if (!shown) return '与上月持平'
  return (
    comparison +
    (shown > 0 ? '+' : '') +
    shown.toLocaleString('zh-CN', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) +
    (k === 'rate' ? ' 个百分点' : ' ' + fields[k][1])
  )
}

export function Summary({ rows, ready, admin, metric, choose }) {
  const last = rows.at(-1)?.raw
  const available = rows.map((r) => r.raw).filter(Boolean)
  const combined = ready ? aggregate(available, admin) : null
  const movement = combined ? format(combined, 'new') + ' / ' + format(combined, 'exits') : '—'
  const cover = (key) => available.filter((raw) => raw[key]).length + ' / ' + rows.length + ' 个月'
  const kpis = [
    [
      'head',
      rows.at(-1)?.current ? '截至今日在职' : '期末在职',
      format(last, 'head'),
      delta(rows, rows.length - 1, 'head') || rows.at(-1)?.observedTo || '',
    ],
    ['moves', '区间入职 / 离职', movement, '按登记月份累计'],
    [
      'rate',
      '区间到岗率',
      format(combined, 'rate'),
      combined?.scheduled ? '应到 ' + count(combined.scheduled) + ' 人日' : '暂无应到记录',
    ],
    ['anomalies', '异常人日', format(combined, 'anomalies'), '有考勤 ' + cover('recorded')],
    ['overtime100', '批准加班（时）', format(combined, 'overtime100'), '区间合计'],
    ...(admin
      ? [
          [
            'netFen',
            '已发布工资',
            format(combined, 'netFen'),
            combined?.paid ? count(combined.paid) + ' 张 · ' + cover('paid') : '暂无已发布工资单',
          ],
        ]
      : []),
  ]
  return (
    <div className={'wf-kpis paper' + (admin ? '' : ' manager')} role="group" aria-label="区间指标">
      {kpis.map(([key, label, value, note]) => (
        <button key={key} aria-pressed={key === metric} onClick={() => choose(key)}>
          <span>{label}</span>
          <strong className={value.length > 10 ? 'wf-long' : ''}>{value}</strong>
          <small>{!ready && key !== 'head' ? '正在汇总…' : note}</small>
        </button>
      ))}
    </div>
  )
}

function explain(row, metric) {
  const { raw } = row
  if (!raw) return row.waiting ? '正在读取' : '没有可归集的记录'
  switch (metric) {
    case 'head':
      return '试用 ' + format(raw, 'trial') + ' 人'
    case 'moves':
      return '按入职、离职日期归集'
    case 'anomalies':
      return raw.recorded
        ? '记录 ' +
            format(raw, 'recorded') +
            ' 人日 · 迟到 ' +
            format(raw, 'late') +
            ' · 早退 ' +
            format(raw, 'early') +
            ' · 缺卡 ' +
            format(raw, 'missing')
        : '没有考勤记录'
    case 'rate':
      return raw.scheduled
        ? '签到 ' + format(raw, 'present') + ' / 应到 ' + format(raw, 'scheduled') + ' 人日'
        : '没有应到记录'
    case 'netFen':
      return raw.paid ? '已发布 ' + format(raw, 'paid') + ' 张' : '没有已发布工资单'
    case 'minutes':
      return raw.recorded ? count(raw.minutes) + ' 分钟，已扣休息' : '没有考勤记录'
    case 'overtime100':
      return '按申请开始月汇总'
  }
}

export function valueLabel(raw, key) {
  if (key === 'moves') return !raw ? '—' : '入职 ' + format(raw, 'new') + ' · 离职 ' + format(raw, 'exits')
  const value = format(raw, key)
  return value + (value === '—' || ['rate', 'netFen'].includes(key) ? '' : ' ' + fields[key][1])
}
const monthName = (m) => m.slice(0, 4) + '年' + Number(m.slice(5)) + '月'
function scale(max, metric) {
  if (metric === 'rate') return 100
  if (max <= 4) return 4
  const step = 10 ** Math.floor(Math.log10(max / 4))
  return Math.ceil(max / (step * 4)) * step * 4
}
function compact(n) {
  return n >= 1e8
    ? (n / 1e8).toFixed(1).replace(/\.0$/, '') + '亿'
    : n >= 1e4
      ? (n / 1e4).toFixed(1).replace(/\.0$/, '') + '万'
      : count(n)
}

function Plot({ rows, metric, index, choose }) {
  const strip = useRef(),
    controls = useRef([])
  const movements = metric === 'moves'
  const values = rows.map(({ raw }) => (movements ? ['new', 'exits'] : [metric]).map((k) => number(raw, k)))
  const upper = scale(Math.max(0, ...values.flat().filter((x) => x != null)), metric)
  // Separate paths preserve gaps. Padding the ends by half a column keeps the dots centered.
  const tracks = []
  for (const [i, [v]] of values.entries()) {
    if (v == null) continue
    if (i === 0 || values[i - 1][0] == null) tracks.push([])
    tracks.at(-1).push([(1000 * (i + 0.5)) / rows.length, 200 * (1 - v / upper)])
  }
  useEffect(() => {
    const el = strip.current,
      btn = controls.current[index]
    if (!el || !btn) return
    function show() {
      const slots = Math.max(1, Math.floor(el.clientWidth / 48))
      el.style.setProperty('--wf-slot', el.clientWidth / slots + 'px')
      el.parentElement.dataset.scrollable = String(rows.length > slots)
      const left = btn.offsetLeft,
        right = left + btn.offsetWidth
      if (left < el.scrollLeft) el.scrollLeft = left
      else if (right > el.scrollLeft + el.clientWidth) el.scrollLeft = right - el.clientWidth
    }
    show()
    const observer = new ResizeObserver(show)
    observer.observe(el)
    return () => observer.disconnect()
  }, [rows.length, index])
  function navigate(e, i) {
    const next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: rows.length - 1 }[e.key]
    if (!Number.isInteger(next)) return
    e.preventDefault()
    if (controls.current[next]) {
      choose(next)
      controls.current[next].focus({ preventScroll: true })
    }
  }
  return (
    <div className="wf-grid">
      <div className="wf-axis" aria-hidden="true">
        {[4, 3, 2, 1, 0].map((n) => (
          <span key={n}>
            {compact((upper * n) / 4)}
            {metric === 'rate' ? '%' : ''}
          </span>
        ))}
      </div>
      <div className="wf-scroll" ref={strip}>
        <div
          className="wf-track"
          role="group"
          aria-label="按月份查看指标，左右键选择"
          style={{ '--wf-count': rows.length }}
        >
          {!movements && (
            <svg aria-hidden="true" focusable="false" viewBox="0 0 1000 200" preserveAspectRatio="none">
              <defs>
                <linearGradient id="wf-fill" x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0" stopColor="#7364ec" stopOpacity=".18" />
                  <stop offset="1" stopColor="#7364ec" stopOpacity=".015" />
                </linearGradient>
              </defs>
              {tracks
                .filter((points) => points.length > 1)
                .map((points) => {
                  const path = 'M' + points.map((p) => p.join(',')).join(' L')
                  return (
                    <g key={points[0][0]}>
                      <path
                        fill="url(#wf-fill)"
                        d={path + ' L' + points.at(-1)[0] + ',200 L' + points[0][0] + ',200 Z'}
                      />
                      <path
                        d={path}
                        fill="none"
                        stroke="#6758dc"
                        strokeWidth="2.5"
                        vectorEffect="non-scaling-stroke"
                      />
                    </g>
                  )
                })}
            </svg>
          )}
          {rows.map((row, i) => {
            const [v, v2] = values[i]
            const caption = v == null ? '' : metric === 'rate' ? v.toFixed(1) + '%' : compact(Math.round(v))
            return (
              <button
                key={row.month}
                ref={(node) => {
                  controls.current[i] = node
                }}
                aria-pressed={index === i}
                aria-label={
                  monthName(row.month) +
                  ' ' +
                  metricLabels[metric] +
                  ' ' +
                  (row.waiting ? '待读取' : v === null ? '无记录' : valueLabel(row.raw, metric))
                }
                tabIndex={index === i ? 0 : -1}
                onClick={() => choose(i)}
                onKeyDown={(e) => navigate(e, i)}
              >
                <span className="wf-value-zone" aria-hidden="true">
                  {v == null ? (
                    <span className="wf-missing">{row.waiting ? '…' : '—'}</span>
                  ) : movements ? (
                    <>
                      <i
                        className="wf-bar"
                        data-caption={v || ''}
                        style={{ height: (v / upper) * 100 + '%' }}
                      />
                      <i
                        className="wf-bar wf-teal"
                        data-caption={v2 || ''}
                        style={{ height: (v2 / upper) * 100 + '%' }}
                      />
                      {!v && !v2 && <span className="wf-double-zero" />}
                    </>
                  ) : (
                    <i
                      className="wf-dot"
                      data-caption={['rate', 'head', 'anomalies'].includes(metric) ? caption : ''}
                      data-high={v / upper > 0.83}
                      style={{ bottom: (v / upper) * 100 + '%' }}
                    />
                  )}
                </span>
                <span className="wf-tick" aria-hidden="true">
                  {Number(row.month.slice(5))}月
                </span>
              </button>
            )
          })}
        </div>
      </div>
      <p className="wf-swipe">左右滑动查看更多月份</p>
    </div>
  )
}

export function Chart({ admin, rows, metric, setMetric, index, setIndex, inspect, openMonth }) {
  const moves = metric === 'moves'
  const row = rows[index]
  const change = !moves && delta(rows, index, metric)
  const unit = moves ? '人' : fields[metric][1]
  const empty = rows.every((r) => !r.waiting && number(r.raw, moves ? 'new' : metric) == null)
  return (
    <section className="paper wf-chart" aria-label="趋势图">
      <div className="wf-head">
        <div>
          <h2>
            {metricLabels[metric]}趋势 <small>（{unit}）</small>
          </h2>
          {moves ? (
            <p className="wf-key">
              <span>入职</span>
              <span>离职</span>
            </p>
          ) : (
            <p>选择月份查看数值和计算依据</p>
          )}
        </div>
        <select aria-label="趋势指标" value={metric} onChange={(e) => setMetric(e.target.value)}>
          {graphs(admin).map((k) => (
            <option key={k} value={k}>
              {metricLabels[k]}
            </option>
          ))}
        </select>
      </div>
      {empty ? (
        <div className="wf-chart-empty">
          {metric === 'netFen'
            ? '本区间没有已发布的工资单。'
            : metric === 'rate'
              ? '本区间没有应到记录，无法计算到岗率。'
              : '本区间没有该指标的可用记录。'}
        </div>
      ) : (
        <Plot {...{ rows, metric, index, choose: setIndex }} />
      )}
      <div className="wf-observation">
        <div aria-live="polite">
          <div className="wf-month-step">
            <button aria-label="上一个趋势月" onClick={() => setIndex(index - 1)} disabled={!index}>
              <ChevronLeft size={16} />
            </button>
            <strong>{row.month}</strong>
            <button
              aria-label="下一个趋势月"
              onClick={() => setIndex(index + 1)}
              disabled={index === rows.length - 1}
            >
              <ChevronRight size={16} />
            </button>
          </div>
          <b>{valueLabel(row.raw, metric)}</b>
          {change && <span>{change}</span>}
          <span>{explain(row, metric)}</span>
        </div>
        <div className="buttons">
          <button className="link" onClick={inspect} disabled={row.waiting}>
            <BookOpen size={15} />
            计算依据
          </button>
          <button className="link" onClick={openMonth} disabled={row.waiting}>
            查看月报
            <ArrowUpRight size={15} />
          </button>
        </div>
      </div>
    </section>
  )
}
