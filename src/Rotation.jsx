import React, { useState, useEffect, useRef } from 'react'
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  RefreshCw,
  Download,
  ChevronsRight,
  ArrowRightLeft,
  UsersRound,
} from 'lucide-react'
import { addDays, download } from './shared'
import './attendanceRotation.css'
import {EligibilitySummary} from './Qualifications'
const pad = (n) => String(n).padStart(2, '0')
const monday = (date) => addDays(date, -((new Date(date).getUTCDay() + 6) % 7))
const days = ['一', '二', '三', '四', '五', '六', '日']
const weekday = (d) => '周' + days[(new Date(d).getUTCDay() + 6) % 7]
const label = (d, id, full = false) => {
  const s = d.shifts.find((s) => s.id === id)
  return s
    ? s.name + (full ? ' ' + s.start + '–' + (s.end < s.start ? '次日 ' : '') + s.end : '')
    : id || '休息'
}
function Shift({ d, id, change, title, work = false }) {
  return (
    <label>
      {title}
      <select value={id || ''} onChange={(e) => change(e.target.value || null)}>
        <option value="">{work ? '员工默认班次' : '休息'}</option>
        {d.shifts.map((s) => (
          <option key={s.id} value={s.id}>
            {label(d, s.id, true)}
          </option>
        ))}
      </select>
    </label>
  )
}
function Calendar({ d, snapshot, month, setMonth, run, busy }) {
  const [selected, select] = useState([]),
    [kind, choose] = useState('rest'),
    [title, name] = useState('')
  const first = month + '-01',
    next = addDays(first, 32).slice(0, 7) + '-01',
    end = addDays(next, -1)
  const entries = new Map(snapshot.calendar.map((x) => [x.date, x]))
  const active = snapshot.calendar.filter((x) => x.kind !== 'default')
  const admin = d.user.role === 'admin',
    locked = d.lockedMonths?.includes(month)
  const move = (v) => {
    if (v && /^20\d\d-\d\d$/.test(v)) {
      setMonth(v)
      select([])
    }
  }
  return (
    <>
      <div className="rt-line">
        <button aria-label="上个月" className="act" onClick={() => move(addDays(first, -1).slice(0, 7))}>
          <ChevronLeft />
        </button>
        <input
          aria-label="工作日历月份"
          type="month"
          value={month}
          min="2000-01"
          max="2099-12"
          onChange={(e) => move(e.target.value)}
        />
        <button aria-label="下个月" className="act" onClick={() => move(next.slice(0, 7))}>
          <ChevronRight />
        </button>
        <button className="link" onClick={() => move(d.today.slice(0, 7))}>
          本月
        </button>
        <span className="rt-spacer" />
        <span>
          休息 {active.filter((x) => x.kind === 'rest').length} 天 · 调休上班{' '}
          {active.filter((x) => x.kind === 'work').length} 天
        </span>
      </div>
      <div className="rt-columns">
        <section className="rt-calendar">
          {days.map((x) => (
            <strong key={x}>周{x}</strong>
          ))}
          {Array.from({ length: Number(end.slice(-2)) }, (_, i) => {
            const date = addDays(first, i),
              row = entries.get(date),
              text = row?.kind === 'work' ? '班' : row?.kind === 'rest' ? '休' : '',
              marked = selected.includes(date)
            return (
              <button
                key={date}
                disabled={!admin || locked || date < d.today || busy}
                style={!i ? { gridColumnStart: days.indexOf(weekday(date).slice(1)) + 1 } : undefined}
                aria-pressed={marked}
                aria-label={date + ' ' + weekday(date) + (text ? ' ' + row.label + ' ' + text : '')}
                className={
                  (text === '班' ? 'rt-work' : text ? 'rt-rest' : '') + (date === d.today ? ' rt-now' : '')
                }
                onClick={() => select(marked ? selected.filter((v) => v !== date) : [...selected, date])}
              >
                <b>{i + 1}</b>
                {text && <i>{text}</i>}
                {text && <small>{row.label}</small>}
              </button>
            )
          })}
        </section>
        <aside className="rt-card">
          <h3>{locked ? '本月已锁定' : admin ? '设置特殊日期' : '本月特殊日期'}</h3>
          <p>
            只影响勾选企业日历的新周期排班。保存后请到「周期排班」预览并发布。既有班表和请假扣天保持不变。
          </p>
          {admin && !locked && (
            <>
              <div className="rt-line">
                <b>已选 {selected.length} 天</b>
                <button className="link" onClick={() => select([])}>
                  清空选择
                </button>
              </div>
              <label>
                日期类型
                <select value={kind} onChange={(e) => choose(e.target.value)}>
                  <option value="rest">休息</option>
                  <option value="work">调休上班</option>
                  <option value="default">恢复按周期排班</option>
                </select>
              </label>
              {kind !== 'default' && (
                <label>
                  日历说明
                  <input
                    value={title}
                    maxLength={32}
                    placeholder="如 春节放假"
                    onChange={(e) => name(e.target.value)}
                  />
                </label>
              )}
              <button
                className="act primary"
                disabled={busy || !selected.length || (kind !== 'default' && !title.trim())}
                onClick={() =>
                  run(
                    'calendar',
                    {
                      kind,
                      label: title,
                      dates: [...selected]
                        .sort()
                        .map((date) => ({ date, version: entries.get(date)?.version || 0 })),
                    },
                    () => {
                      select([])
                      name('')
                      return '工作日历已保存，现有排班不变'
                    },
                  )
                }
              >
                保存日历
              </button>
            </>
          )}
          {active.map((x) => (
            <div className="rt-mini" key={x.date}>
              <b>
                {x.date.slice(5)} · {x.kind === 'work' ? '上班' : '休息'}
              </b>{' '}
              {x.label}
            </div>
          ))}
        </aside>
      </div>
    </>
  )
}
function Presets({ kind, presets, d, run, write, load, busy }) {
  const list = presets.filter((x) => x.kind === kind)
  const name = kind === 'team' ? '班组' : '模板'
  const [current, set] = useState(''),
    [title, edit] = useState('')
  const entry = list.find((x) => x.id === current)
  const choose = (e) => {
    const v = list.find((x) => x.id === e.target.value)
    set(v?.id || '')
    edit(v?.title || '')
    if (v) load(v.value)
  }
  return (
    <details className="rt-presets">
      <summary>
        我的{name} · {list.length} 份
      </summary>
      <div className="rt-line">
        <select aria-label={'载入' + name} value={current} onChange={choose}>
          <option value="">新建{name}</option>
          {list.map((x) => (
            <option key={x.id} value={x.id}>
              {x.title} · {kind === 'team' ? x.value.length + ' 人' : x.value.pattern.length + ' 天'}
            </option>
          ))}
        </select>
        <input
          aria-label={name + '名称'}
          placeholder={name + '名称'}
          value={title}
          maxLength={32}
          onChange={(e) => edit(e.target.value)}
        />
        <button
          className="act"
          disabled={busy || !title.trim() || (kind === 'team' && !write.length)}
          onClick={() =>
            run('preset', { kind, title, id: entry?.id, version: entry?.version, value: write }, (r) => {
              set(r.id)
              return name + '已保存'
            })
          }
        >
          {entry ? '更新' : '保存'}
          {name}
        </button>
        {entry && (
          <button
            className="link"
            disabled={busy}
            onClick={() =>
              confirm('移除' + entry.title + '？已发布的班表不会改变。') &&
              run('preset', { kind, id: entry.id, version: entry.version, remove: true }, () => {
                set('')
                edit('')
                return '已移除'
              })
            }
          >
            移除
          </button>
        )}
      </div>
      {entry?.removed > 0 && <p>已排除离职或超出权限的 {entry.removed} 人。</p>}
      <p>仅你能使用。载入后可调整本次安排，更新{name}才会保存修改。</p>
    </details>
  )
}
function Cycle({ d, snapshot, run, busy, defaultDate }) {
  const primary = d.shifts.find((x) => x.id === 'day')?.id || d.shifts[0]?.id
  const workweek = [primary, primary, primary, primary, primary, null, null]
  const seed = defaultDate > d.today ? defaultDate : d.today
  const [cfg, set] = useState({
    startDate: seed,
    endDate: addDays(seed, 13),
    employeeIds: [],
    pattern: workweek,
    anchor: monday(seed),
    calendar: true,
    workShift: null,
    overwrite: false,
    limits: { daily: 10, weekly: 48, streak: 6, gap: 10 },
  })
  const [preview, show] = useState(null),
    [q, search] = useState(''),
    [dept, filter] = useState(''),
    [person, focus] = useState(0),
    [confirmed, check] = useState(false),
    [view, setView] = useState('班表')
  const panel = useRef()
  const change = (patch) => {
    set((x) => ({ ...x, ...patch }))
    show(null)
    check(false)
  }
  const { employeeIds: ids, pattern, anchor, startDate, endDate, calendar, workShift } = cfg
  const people = d.employees.filter(
    (e) => e.status !== '离职' && (d.user.role === 'admin' || e.id !== d.user.employeeId),
  )
  const selected = new Set(ids)
  const filtered = people.filter(
    (e) =>
      (!dept || e.department === dept) &&
      [e.name, e.code, e.position, e.department].join(' ').toLowerCase().includes(q.trim().toLowerCase()),
  )
  const names = new Map(d.employees.map((e) => [e.id, e.name + ' · ' + e.code]))
  const personName = (id) => names.get(id) || id
  const common = { d, presets: snapshot.presets, run, busy }
  function preset(pattern, weekly = false) {
    if (startDate) change({ pattern, anchor: weekly ? monday(startDate) : startDate })
  }
  const visiblePerson = preview?.people[person]
  const cal = new Map(preview?.calendar.map((x) => [x.date, x]))
  const risky = preview && (preview.eligibility?.affected || preview.alerts.length || preview.reasons['已月结'] || preview.replaced)
  function exportReview() {
    const warnings = new Map()
    for (const item of preview.alerts) {
      const key = item.employeeId + item.date
      warnings.set(key, [...(warnings.get(key) || []), item.message])
    }
    const qualification=new Map()
    for(const item of preview.eligibility?.items||[]){
      for(const date of item.days){
       const k=item.employeeId+date
       qualification.set(k,[...(qualification.get(k)||[]),item.title+' · '+item.reason])
      }
    }
    download('排班预检-' + startDate, [
      ['员工', '日期', '原班次', '预期班次', '处理', '日历', '工时提醒','本次变更资格提醒'],
      ...preview.people.flatMap((p, i) =>
        preview.details[i].map(([a, b, r], j) => {
          const day = addDays(startDate, j)
          return [
            personName(p.employeeId),
            day,
            label(d, a, true),
            label(d, b, true),
            r || '待写入',
            cal.get(day)?.label || '',
            (warnings.get(p.employeeId + day) || []).join('、'),
            (qualification.get(p.employeeId + day) || []).join('、'),
          ]
        }),
      ),
      ...preview.alerts
        .filter((x) => x.date > endDate)
        .map((x) => [personName(x.employeeId), x.date, '', '', '相邻日期', '', '' + x.message,'']),
    ])
  }
  return (
    <>
      <div className="rt-columns rt-cycle">
        <section className="rt-card">
          <h3>
            <CalendarDays />
            排班周期
          </h3>
          <div className="rt-grid">
            <label>
              开始日期
              <input
                type="date"
                min={d.today}
                value={startDate}
                onChange={(e) => change({ startDate: e.target.value })}
              />
            </label>
            <label>
              结束日期
              <input
                type="date"
                min={startDate}
                max={startDate ? addDays(startDate, 61) : undefined}
                value={endDate}
                onChange={(e) => change({ endDate: e.target.value })}
              />
            </label>
          </div>
          <Presets
            {...common}
            kind="pattern"
            write={{ pattern, anchor, calendar, workShift }}
            load={change}
          />
          <div className="rt-line rt-fast">
            <button className="act" onClick={() => preset(workweek, true)}>
              周一至周五
            </button>
            <button className="act" onClick={() => preset([primary, null])}>
              隔日上班
            </button>
            <button className="act" onClick={() => preset([primary, primary, null])}>
              上二休一
            </button>
            <button
              className="act"
              onClick={() =>
                preset([
                  primary,
                  primary,
                  d.shifts.find((x) => x.start > x.end)?.id || primary,
                  d.shifts.find((x) => x.start > x.end)?.id || primary,
                  null,
                  null,
                ])
              }
            >
              上四休二
            </button>
          </div>
          <div className="rt-grid">
            <label>
              周期长度
              <select
                value={pattern.length}
                onChange={(e) =>
                  change({
                    pattern: Array.from({ length: Number(e.target.value) }, (_, i) =>
                      i < pattern.length ? pattern[i] : primary,
                    ),
                  })
                }
              >
                {Array.from({ length: 42 }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {i + 1} 天
                  </option>
                ))}
              </select>
            </label>
            <label>
              第 1 天对应日期
              <input type="date" value={anchor} onChange={(e) => change({ anchor: e.target.value })} />
            </label>
          </div>
          <p>从对应日期按自然日循环，跨月续排保持起点不变。中途休假和节假日不会重置周期。</p>
          <div className="rt-grid rt-pattern">
            {pattern.map((id, i) => (
              <Shift
                key={i}
                {...{ d, id }}
                title={
                  '第 ' +
                  (i + 1) +
                  ' 天' +
                  (anchor && pattern.length % 7 === 0 ? ' · ' + weekday(addDays(anchor, i)) : '')
                }
                change={(v) => change({ pattern: pattern.map((x, j) => (i === j ? v : x)) })}
              />
            ))}
          </div>
          <label className="rt-check">
            <input type="checkbox" checked={calendar} onChange={() => change({ calendar: !calendar })} />
            应用企业工作日历
          </label>
          {calendar && (
            <Shift
              d={d}
              work
              id={workShift}
              title="调休上班日使用"
              change={(workShift) => change({ workShift })}
            />
          )}
          <label className="rt-check">
            <input
              type="checkbox"
              checked={cfg.overwrite}
              onChange={() => change({ overwrite: !cfg.overwrite })}
            />
            允许替换已有空班和休息日
          </label>
        </section>
        <section className="rt-card">
          <h3>
            <UsersRound />
            选择人员 <span className="rt-spacer" />
            已选 {ids.length} 人
          </h3>
          <Presets {...common} kind="team" write={ids} load={(employeeIds) => change({ employeeIds })} />
          <select aria-label="人员部门" value={dept} onChange={(e) => filter(e.target.value)}>
            <option value="">全部部门</option>
            {[...new Set(people.map((e) => e.department))].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <input
            type="search"
            aria-label="搜索排班成员"
            placeholder="搜索姓名、工号或岗位"
            value={q}
            onChange={(e) => search(e.target.value)}
          />
          <div className="rt-line">
            <button
              className="link"
              onClick={() => change({ employeeIds: [...new Set([...ids, ...filtered.map((e) => e.id)])] })}
            >
              全选筛选结果 ({filtered.length})
            </button>
            <button className="link" onClick={() => change({ employeeIds: [] })}>
              清空已选
            </button>
          </div>
          <div className="rt-members">
            {filtered.map((e) => (
              <label key={e.id} className="rt-check">
                <input
                  type="checkbox"
                  checked={selected.has(e.id)}
                  onChange={() =>
                    change({
                      employeeIds: selected.has(e.id) ? ids.filter((x) => x !== e.id) : [...ids, e.id],
                    })
                  }
                />
                <span>
                  {e.name} · {e.code}
                  <small>
                    {e.department} · {e.position}
                  </small>
                </span>
              </label>
            ))}
          </div>
          <details>
            <summary>排班预警阈值</summary>
            <div className="rt-grid">
              {Object.entries({
                daily: '单班小时',
                weekly: '自然周小时',
                streak: '连续工作天数',
                gap: '最少休息小时',
              }).map(([key, text]) => (
                <label key={key}>
                  {text}
                  <input
                    type="number"
                    min="1"
                    max={{ daily: 24, weekly: 168, streak: 7, gap: 24 }[key]}
                    value={cfg.limits[key] || ''}
                    onChange={(e) => change({ limits: { ...cfg.limits, [key]: Number(e.target.value) } })}
                  />
                </label>
              ))}
            </div>
            <p>按已排班次扣除班内休息，按周一到周日累计。阈值用于内部提醒。</p>
          </details>
        </section>
      </div>
      <div className="rt-line rt-end">
        <p>未排班按默认班次请假计天。只有明确排休才免扣假。</p>
        <button
          className="act primary"
          disabled={busy || !ids.length || !startDate || !endDate || !anchor}
          onClick={() =>
            run('preview', cfg, (p) => {
              focus(0)
              show(p)
              setView('班表')
              check(false)
              setTimeout(() => panel.current?.scrollIntoView({ block: 'nearest' }), 80)
            })
          }
        >
          预览周期排班
          <ChevronsRight />
        </button>
      </div>
      {preview && (
        <section className="rt-card" ref={panel}>
          <div className="rt-line">
            <h3>发布前核对</h3>
            <span className="rt-spacer" />
            <button className="act" onClick={exportReview}>
              <Download />
              下载预检表
            </button>
          </div>
          <div className="rt-counts">
            {[
              ['新增', preview.created],
              ['覆盖', preview.replaced],
              ['跳过', preview.skipped],
              ['工时提醒', preview.alerts.length],
            ].map(([k, n]) => (
              <span key={k}>
                {k}
                <b>{n}</b>
              </span>
            ))}
          </div>
          <EligibilitySummary value={preview.eligibility}/>
          <p>
            {Object.entries(preview.reasons)
              .map(([r, n]) => r + ' ' + n + ' 人次')
              .join(' · ') || '全部日期均可排班'}
          </p>
          <div className="rt-line">
            <select aria-label="预览内容" value={view} onChange={(e) => setView(e.target.value)}>
              <option>班表</option>
              <option>工时提醒</option>
            </select>
            {view === '班表' && (
              <select value={person} aria-label="预览员工" onChange={(e) => focus(Number(e.target.value))}>
                {preview.people.map((p, i) => (
                  <option key={p.employeeId} value={i}>
                    {personName(p.employeeId)} · {(p.minutes / 60) | 0} 时 {p.minutes % 60} 分 ·{' '}
                    {p.warnings} 个提醒
                  </option>
                ))}
              </select>
            )}
          </div>
          {view === '班表' ? (
            <>
              <p>
                预计工作 {visiblePerson.work} 天 · 休息 {visiblePerson.rest} 天 · 变更 {visiblePerson.count}{' '}
                天
              </p>
              <div className="rt-details">
                {preview.details[person].map(([a, b, r], i) => {
                  const day = addDays(startDate, i)
                  return (
                    <div key={day} className={r ? 'rt-retain' : b === '休息' ? 'rt-off' : 'rt-fill'}>
                      <small>
                        {day.slice(5)} {weekday(day)}
                      </small>
                      <strong>{label(d, b)}</strong>
                      <small>{r || '原 ' + label(d, a)}</small>
                      {cal.has(day) && <em>{cal.get(day).label}</em>}
                    </div>
                  )
                })}
              </div>
            </>
          ) : (
            <div className="rt-members">
              {preview.alerts.slice(0, 200).map((a, i) => (
                <p key={i}>
                  {personName(a.employeeId)} · {a.date} · {a.message}
                </p>
              ))}
              {preview.alerts.length > 200 && <p>仅显示前 200 项，完整内容请下载预检表。</p>}
              {!preview.alerts.length && <p>没有触发排班预警。</p>}
            </div>
          )}
          {!!risky && (
            <label className="rt-check">
              <input type="checkbox" checked={confirmed} onChange={(e) => check(e.target.checked)} />
              已核对覆盖、月结跳过、工时和排班资格提醒
            </label>
          )}
          <button
            className="act primary"
            disabled={busy || !preview.count || (!!risky && !confirmed)}
            onClick={() =>
              run('commit', { ...cfg, previewToken: preview.previewToken, confirmed }, (r) => {
                show(null)
                return '已发布 ' + r.count + ' 人次，跳过 ' + r.skipped + ' 人次'
              })
            }
          >
            发布 {preview.count} 人次
          </button>
        </section>
      )}
    </>
  )
}
function Swaps({ d, snapshot, run, busy, date, setDate, swapId }) {
  const [peerId, choose] = useState(''),
    [rightShift, pick] = useState(null),
    [reason, explain] = useState(''),
    [active, expand] = useState(swapId),
    [comment, edit] = useState(''),
    [warning, ask] = useState(null)
  const [filter, view] = useState('全部')
  const record = d.attendance.find((r) => r.employeeId === d.user.employeeId && r.date === date)
  const upcoming = d.attendance
    .filter(
      (r) =>
        r.employeeId === d.user.employeeId &&
        r.date > d.today &&
        r.date <= addDays(d.today, 366) &&
        !d.lockedMonths?.includes(r.date.slice(0, 7)) &&
        !r.inTime &&
        !r.outTime &&
        r.status !== '请假',
    )
    .sort((a, b) => a.date.localeCompare(b.date))
  const own = record?.status === '休息' ? '休息' : record?.shiftId
  const blocked =
    d.loadedMonth !== date.slice(0, 7)
      ? '正在读取班表'
      : date <= d.today
        ? '请选择明天或之后的日期'
        : d.lockedMonths?.includes(date.slice(0, 7))
          ? '归属月份已锁定'
          : !record
            ? '当天未排班，请先联系主管'
            : record.inTime || record.outTime || record.status === '请假'
              ? '当天已有考勤或请假'
              : null
  const rows = snapshot.swaps.filter((x) => filter === '全部' || x.actions.length > 0)
  const target = useRef(null)
  useEffect(() => {
    if (swapId) target.current?.scrollIntoView({ block: 'nearest' })
  }, [swapId])
  return (
    <div className="rt-columns rt-swap">
      <section className="rt-card">
        <h3>
          <ArrowRightLeft />
          发起调班
        </h3>
        <p>与同部门同事商量好后填写双方在同一天的现有班次。同事同意后，需由非当事人主管或管理员审批。</p>
        <label>
          调班日期
          <input
            type="date"
            min={addDays(d.today, 1)}
            max={addDays(d.today, 366)}
            value={date}
            onChange={(e) => e.target.value && setDate(e.target.value)}
          />
        </label>
        {!!upcoming.length && (
          <div className="rt-line rt-fast">
            {upcoming.slice(0, 4).map((r) => (
              <button
                key={r.date}
                className="act"
                aria-pressed={date === r.date}
                onClick={() => setDate(r.date)}
              >
                {r.date.slice(5)} · {r.status === '休息' ? '休息' : label(d, r.shiftId)}
              </button>
            ))}
          </div>
        )}
        <div className="rt-tip">{blocked || '我的班次 · ' + label(d, own, true)}</div>
        <label>
          调班同事
          <select value={peerId} onChange={(e) => choose(e.target.value)}>
            <option value="">选择同部门同事</option>
            {snapshot.peers.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name} · {x.code}
              </option>
            ))}
          </select>
        </label>
        {!snapshot.peers.length && <p>同部门没有其他已启用账号的在职同事。</p>}
        <Shift d={d} id={rightShift} change={pick} title="希望换入的班次" />
        <label>
          调班原因
          <textarea
            value={reason}
            maxLength={200}
            onChange={(e) => explain(e.target.value)}
            placeholder="写给同事和审批人，避免填写敏感信息"
          />
        </label>
        <button
          className="act primary"
          disabled={busy || !!blocked || !peerId || !reason.trim() || own === (rightShift || '休息')}
          onClick={() =>
            run(
              'swap',
              {
                date,
                peerId,
                rightShift: rightShift || '休息',
                attendanceId: record.id,
                version: record.version,
                reason,
              },
              (r) => {
                expand(r.id)
                explain('')
                choose('')
                view('全部')
                return '已邀请同事确认'
              },
            )
          }
        >
          发送调班邀请
        </button>
      </section>
      <section className="rt-card">
        <div className="rt-line">
          <h3>调班记录</h3>
          <span className="rt-spacer" />
          <select aria-label="调班记录范围" value={filter} onChange={(e) => view(e.target.value)}>
            <option>全部</option>
            <option>我可处理</option>
          </select>
        </div>
        {!rows.length && <p className="rt-tip">暂无调班记录</p>}
        {rows.map((x) => (
          <article key={x.id} ref={x.id === swapId ? target : null}>
            <button
              className="rt-open"
              aria-expanded={active === x.id}
              onClick={() => {
                expand(active === x.id ? '' : x.id)
                edit('')
                ask(null)
              }}
            >
              <span>
                {x.date}　{x.owner} ⇄ {x.peer}
              </span>
              <strong>{x.status}</strong>
            </button>
            {x.id === active && (
              <>
                <div className="rt-tip">
                  {x.owner}　{label(d, x.leftShift, true)} → {label(d, x.rightShift, true)}
                  <br />
                  {x.peer}　{label(d, x.rightShift, true)} → {label(d, x.leftShift, true)}
                </div>
                <p>
                  {x.createdAt} · {x.reason}
                </p>
                {x.timeline.map((e, i) => (
                  <p key={i}>
                    {e.createdAt} · {e.actor} {e.action}　{e.comment}
                  </p>
                ))}
                {x.status === '已失效' && <p>日期已到或人员、原班次已发生变化。请重新核对。</p>}
                {!!x.actions.length && (
                  <>
                    <label>
                      处理意见
                      <input
                        maxLength={200}
                        value={comment}
                        placeholder="拒绝或驳回时必填"
                        onChange={(e) => edit(e.target.value)}
                      />
                    </label>
                    {warning && (
                      <div className="rt-warning" role="alert">
                        {warning.alerts.map((a, i) => (
                          <div key={i}>
                            {a.date} · {a.message}
                          </div>
                        ))}
                        请核对工时和岗位要求后再次确认。
                      </div>
                    )}
                    <div className="rt-line">
                      {x.actions.map((action) => (
                        <button
                          key={action}
                          className={'act ' + (['同意', '批准'].includes(action) ? 'primary' : '')}
                          disabled={busy || (['拒绝', '驳回'].includes(action) && !comment.trim())}
                          onClick={() =>
                            run(
                              'respond',
                              {
                                id: x.id,
                                version: x.version,
                                action,
                                comment,
                                warningKey: warning?.warningKey,
                              },
                              (r) => {
                                if (!r.ok) {
                                  ask(r)
                                  return
                                }
                                edit('')
                                ask(null)
                                return '调班处理成功'
                              },
                            )
                          }
                        >
                          {action === '批准' ? (warning ? '确认预警并批准' : '批准并互换') : action}
                        </button>
                      ))}
                    </div>
                  </>
                )}
              </>
            )}
          </article>
        ))}
      </section>
    </div>
  )
}
export default function Rotation({ d, api, notify, refresh, mode, date, setDate, initialFilter }) {
  const [snapshot, load] = useState(null),
    [month, setMonth] = useState(date.slice(0, 7)),
    [error, show] = useState(''),
    [busy, wait] = useState(false)
  const serial = useRef(0)
  async function reload() {
    const stamp = ++serial.current
    try {
      const data = await api(
        'rotation?month=' +
          month +
          (initialFilter?.swapId ? '&focus=' + encodeURIComponent(initialFilter.swapId) : ''),
      )
      if (stamp === serial.current) load(data)
    } catch (e) {
      if (stamp === serial.current) show(e.message)
    }
  }
  useEffect(() => {
    load(null)
    show('')
    reload()
    return () => {
      serial.current++
    }
  }, [month])
  async function run(path, body, done) {
    if (busy) return
    show('')
    wait(true)
    try {
      const r = await api('rotation/' + path, body)
      const message = done(r)
      if (message) notify(message)
      if (path !== 'preview' && r.ok) {
        await reload()
        if (['commit', 'respond', 'swap'].includes(path)) await refresh()
      }
    } catch (e) {
      show(e.message)
      notify(e.message)
    } finally {
      wait(false)
    }
  }
  const common = { snapshot, d, run, busy }
  return (
    <section className="rotation">
      <div className="rt-line rt-top">
        <h2>{mode}</h2>
        <span className="rt-spacer" />
        <button
          className="link"
          disabled={busy}
          onClick={() => {
            show('')
            reload()
            refresh()
          }}
        >
          <RefreshCw size={15} /> 刷新
        </button>
      </div>
      {error && (
        <div role="alert" className="rt-warning">
          {error}
        </div>
      )}
      {!snapshot ? (
        !error && <p>正在读取排班信息…</p>
      ) : (
        <fieldset disabled={busy}>
          {mode === '周期排班' ? (
            <Cycle {...common} defaultDate={date} />
          ) : mode === '工作日历' ? (
            <Calendar {...common} month={month} setMonth={setMonth} />
          ) : (
            <Swaps {...common} date={date} setDate={setDate} swapId={initialFilter?.swapId} />
          )}
        </fieldset>
      )}
    </section>
  )
}
