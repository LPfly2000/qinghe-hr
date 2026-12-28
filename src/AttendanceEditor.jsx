import { EligibilitySummary } from './Qualifications'
import AttendanceImport from './AttendanceImport'
import { useNativeDialog } from './ui'
import {splitShift,describeHalf,defaultBreak,inConflict,timeLabel} from '../shared/halfDay.js'
import React, { useEffect, useRef, useState } from 'react'
import { AlertCircle, CheckCircle2, Clock3, Fingerprint, History, X } from 'lucide-react'
import { person, shift } from './shared'

function useSubmit({ close, api, refresh, notify }) {
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const pending = useRef(false)
  async function send(path, body, message, prepare) {
    if (pending.current) return
    pending.current = true
    setBusy(true)
    setError('')
    try {
      if (prepare && !(await prepare())) return
      const result = await api(path, body)
      close()
      try {
        await refresh()
        notify(typeof message === 'function' ? message(result) : message)
      } catch {
        notify('已提交，请刷新页面核对最新结果')
      }
    } catch (err) {
      setError(err.message)
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return { busy, error, setError, send }
}
function Dialog({ title, children, submit, error, busy, close, action = '保存', blocked, extra }) {
  const dialog = useRef()
  useNativeDialog(dialog)
  return (
    <dialog
      className="editor at-editor"
      aria-label={title}
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (!busy && !blocked && submit) submit()
        }}
      >
        <header>
          <h2>{title}</h2>
          <button type="button" onClick={close} disabled={busy} aria-label="关闭">
            <X size={20} />
          </button>
        </header>
        <div className="fields" aria-busy={busy}>
          {children}
        </div>
        {error && (
          <div role="alert" className="err">
            {error}
          </div>
        )}
        <footer>
          {extra}
          <button className="act" type="button" disabled={busy} onClick={close}>
            {submit ? '取消' : '关闭'}
          </button>
          {submit && (
            <button className="act primary" disabled={blocked || busy} type="submit">
              {busy ? '处理中…' : action}
            </button>
          )}
        </footer>
      </form>
    </dialog>
  )
}
function Field({
  label,
  value,
  type = 'text',
  change,
  disabled,
  options,
  wide,
  required = false,
  ...rest
}) {
  const attrs = {
    value: value ?? '',
    onChange: (e) => change(e.target.value),
    disabled,
    required,
    'aria-label': label,
    ...rest,
  }
  return (
    <label className={wide ? 'wide' : ''}>
      <span>
        {label}
        {required && !disabled && <em> *</em>}
      </span>
      {options ? (
        <select {...attrs}>
          {!options.some(([id]) => id === attrs.value) && <option value="">请选择</option>}
          {options.map(([id, text]) => (
            <option key={id} value={id}>
              {text}
            </option>
          ))}
        </select>
      ) : (
        <input type={type} {...attrs} />
      )}
    </label>
  )
}
function Check({ label, checked, change, disabled, wide }) {
  return (
    <label className={'check' + (wide ? ' wide' : '')}>
      <input
        type="checkbox"
        disabled={disabled}
        checked={!!checked}
        onChange={(e) => change(e.target.checked)}
      />
      {label}
    </label>
  )
}
function Note({ children }) {
  return <div className="hint wide">{children}</div>
}
const dateAttrs = { type: 'date', min: '1900-01-01', max: '2199-12-31', required: true }
const shiftLabel = (s) => s.start + '–' + (s.end < s.start ? '次日 ' : '') + s.end
const shiftOptions = (d) => d.shifts.map((s) => [s.id, s.name + ' · ' + shiftLabel(s)])
const off = (r) => ['休息', '请假'].includes(r?.status)
const stamp = (r, k) => (r?.[k + 'Time'] ? (r[k + 'Day'] ? '次日 ' : '') + r[k + 'Time'] : '未打卡')
const minutes = (t) => (t ? Number(t.slice(0, 2)) * 60 + Number(t.slice(-2)) : 0)
function ShiftDialog(props) {
  const {
    data: d,
    modal: { row },
    close,
  } = props
  const [value, set] = useState({ start: '09:00', end: '18:00', breakMinutes: 60, ...row })
  const locked = d.user.role !== 'admin',
    form = useSubmit(props)
  const update = (field) => (v) => {
    set({ ...value, [field]: v })
    form.setError('')
  }
  const preview=splitShift(value,'first')
  const span = ((minutes(value.end) - minutes(value.start) + 1440) % 1440) - Number(value.breakMinutes)
  return (
    <Dialog
      {...form}
      title={(!row.id ? '新增' : locked ? '查看' : '编辑') + '班次'}
      close={close}
      submit={!locked ? () => form.send('save', { key: 'shifts', row: value }, '班次已保存') : null}
    >
      <Field
        label="班次名称"
        required
        disabled={locked}
        value={value.name}
        maxLength={80}
        change={update('name')}
      />
      <Field
        label="休息分钟"
        disabled={locked}
        type="number"
        min="0"
        max="1439"
        required
        value={value.breakMinutes}
        change={update('breakMinutes')}
      />
      <Field
        label="上班"
        disabled={locked}
        type="time"
        required
        value={value.start}
        change={update('start')}
      />
      <Field label="下班" disabled={locked} type="time" required value={value.end} change={update('end')} />
      <Field label="前半班工作分钟" disabled={locked} type="number" min="1" max={Math.max(span-1,1)}
        value={value.firstMinutes??''} placeholder="留空均分净工时" change={update('firstMinutes')} />
      <Note>
        {value.end < value.start ? '跨夜班 · 工时归入开班日。' : '当日班 · '}
        {span > 0
          ? '扣除休息后 ' + Math.floor(span / 60) + ' 小时 ' + (span % 60) + ' 分钟。'
          : '请核对上下班时间和休息分钟。'}
        {preview&&<p>前半班 {value.start} – {timeLabel(preview.pauseStart)}　后半班 {timeLabel(preview.pauseEnd)} – {timeLabel(preview.end)}。休息排在两段之间。</p>}
        {row.id && '已有考勤的班次不可追溯修改时段，可另建班次。'}
      </Note>
    </Dialog>
  )
}

function ScheduleDialog(props) {
  const {
      data: d,
      modal: { row },
      api,
      close,
    } = props,
    form = useSubmit(props)
  const [value, set] = useState({
    employeeIds: [],
    startDate: d.today,
    endDate: d.today,
    shiftId: d.shifts[0]?.id,
    rest: false,
    skipWeekend: true,
    ...row,
  })
  const [search, q] = useState(''),
    [department, f] = useState(''),
    [preview, setPreview] = useState(null),
    [checking, setChecking] = useState(false)
  const people = d.employees.filter(
    (e) =>
      e.status !== '离职' &&
      (d.user.role === 'admin' || e.id !== d.user.employeeId) &&
      (!department || department === e.department) &&
      (e.name + ' ' + e.code).toLowerCase().includes(search.trim().toLowerCase()),
  )
  const change = (k) => (v) => {
    set({ ...value, [k]: v })
    setPreview(null)
    form.setError('')
  }
  const selected = new Set(value.employeeIds)
  const check = async () => {
    const result = await api('schedule/preview', value)
    setPreview(result)
    return result
  }
  async function showPreview() {
    form.setError('')
    setChecking(true)
    try {
      await check()
    } catch (err) {
      form.setError(err.message)
    } finally {
      setChecking(false)
    }
  }
  function submit() {
    const body = { ...value }
    form.send(
      'schedule',
      body,
      (r) => '已安排 ' + r.count + ' 人次，跳过 ' + r.skipped + ' 人次',
      async () => {
        const p = preview || (await check())
        if (!p.count)
          throw Error(
            p.reasons['已月结']
              ? '日期包含已月结月份，无可写入记录，请核对锁定月份。'
              : '没有可安排的日期，请查看预检结果',
          )
        body.previewToken = p.previewToken
        const details = Object.entries(p.reasons)
          .map(([k, n]) => k + ' ' + n + ' 人次')
          .join('、')
        return window.confirm(
          value.startDate +
            ' 至 ' +
            value.endDate +
            '，安排' +
            (value.rest ? '休息' : '「' + shift(d, value.shiftId).name + '」') +
            '。\n新增 ' +
            p.created +
            ' 人次，覆盖 ' +
            p.replaced +
            ' 人次，跳过 ' +
            p.skipped +
            ' 人次。' +
            (details ? '\n' + details : '') +
            (p.eligibility?.affected?'\n'+p.eligibility.affected+' 人次存在资格提醒。请在预检中核对后安排，正式上岗前须确认实际任务和原证。':'')+
            '\n确认保存排班？',
        )
      },
    )
  }
  const busy = form.busy || checking
  const closed = (d.lockedMonths || []).filter(
    (m) => m >= value.startDate.slice(0, 7) && m <= value.endDate.slice(0, 7),
  )
  return (
    <Dialog
      {...form}
      busy={busy}
      title="批量排班"
      close={close}
      submit={submit}
      blocked={!selected.size}
      extra={
        <button type="button" className="act" onClick={showPreview} disabled={!selected.size || busy}>
          预检排班
        </button>
      }
    >
      <Field
        label="开始日期"
        value={value.startDate}
        change={change('startDate')}
        disabled={busy}
        {...dateAttrs}
      />
      <Field
        label="结束日期"
        value={value.endDate}
        change={change('endDate')}
        disabled={busy}
        {...dateAttrs}
      />
      {!!closed.length && <Note>{closed.join('、')} 已月结，锁定日期将跳过。</Note>}
      {!value.rest && (
        <Field
          label="班次"
          options={shiftOptions(d)}
          value={value.shiftId}
          required
          wide
          disabled={busy}
          change={change('shiftId')}
        />
      )}
      <Check label="安排休息" checked={value.rest} disabled={busy} change={change('rest')} />
      <Check label="跳过周末" checked={value.skipWeekend} disabled={busy} change={change('skipWeekend')} />
      <Field
        label="部门筛选"
        options={[['', '全部部门'], ...d.departments.map((x) => [x.name, x.name])]}
        value={department}
        change={f}
      />
      <Field label="搜索员工" type="search" placeholder="姓名或工号" value={search} change={q} />
      <div className="wide at-pickbar">
        <button
          className="link"
          type="button"
          disabled={busy || !people.length}
          onClick={() => change('employeeIds')([...new Set([...selected, ...people.map((x) => x.id)])])}
        >
          选中筛选结果
        </button>
        <button
          className="link"
          type="button"
          disabled={!selected.size || busy}
          onClick={() => change('employeeIds')([])}
        >
          清空
        </button>
        <span aria-live="polite">已选 {selected.size} 人</span>
      </div>
      <div className="pick wide">
        {people.map((e) => (
          <Check
            key={e.id}
            label={e.name + ' · ' + e.code}
            checked={selected.has(e.id)}
            disabled={busy}
            change={(v) =>
              change('employeeIds')(v ? [...selected, e.id] : value.employeeIds.filter((id) => id !== e.id))
            }
          />
        ))}
        {!people.length && <span className="wide">暂无可选员工</span>}
      </div>
      {preview ? (
        <div className="wide at-preview" role="status">
          <strong>
            新增 {preview.created} · 覆盖 {preview.replaced} · 跳过 {preview.skipped} 人次
          </strong>
          <p>
            {Object.entries(preview.reasons)
              .map(([k, n]) => k + ' ' + n + ' 人次')
              .join('、')}
          </p>
          <EligibilitySummary value={preview.eligibility}/>
          {!!preview.samples.length && (
            <details>
              <summary>查看跳过明细（前 {preview.samples.length} 项）</summary>
              {preview.samples.map((x) => (
                <p key={x.employeeId + x.date}>
                  {person(d, x.employeeId).name} · {x.date} · {x.reason}
                </p>
              ))}
            </details>
          )}
        </div>
      ) : (
        <Note>最多 62 天。保存前自动预检，跳过已打卡、请假、月结、班次重叠和入职前日期。</Note>
      )}
    </Dialog>
  )
}

function PunchDialog(props) {
  const { api, close, data: d } = props,
    form = useSubmit(props)
  const [info, setInfo] = useState(),
    [tries, retry] = useState(0),
    [clock, setClock] = useState('')
  useEffect(() => {
    let live = true,
      timer
    form.setError('')
    api('attendance/current')
      .then((res) => {
        if (!live) return
        setInfo(res)
        const reference = Date.parse(res.serverTime.replace(' ', 'T') + 'Z'),
          at = Date.now()
        const tick = () => setClock(new Date(reference + Date.now() - at).toISOString().slice(11, 19))
        tick()
        timer = setInterval(tick, 1000)
      })
      .catch((err) => {
        if (live) form.setError(err.message)
      })
    return () => {
      live = false
      clearInterval(timer)
    }
  }, [tries])
  const record = info?.record,
    shiftRow = shift(d, record?.shiftId)
  const label = info?.kind === 'out' ? '下班打卡' : '上班打卡'
  function submit() {
    form.send(
      'punch',
      { kind: info.kind, date: info.date, version: record.version ?? 0 },
      label + '成功，归属 ' + info.date,
    )
  }
  return (
    <Dialog
      {...form}
      title="上下班打卡"
      close={close}
      action={label}
      submit={info?.kind ? submit : null}
      extra={
        <button
          type="button"
          disabled={form.busy}
          className="link"
          onClick={() => {
            setInfo(null)
            retry((v) => v + 1)
          }}
        >
          刷新班次
        </button>
      }
    >
      {record ? (
        <>
          <div className="wide at-clock">
            <Clock3 size={20} />
            <span>北京时间 · {info.serverTime.slice(0, 10)}</span>
            <b aria-live="off">{clock}</b>
            <p>
              {d.user.name} · {shiftRow.name} · {record.halfLabel||shiftLabel(shiftRow)}
            </p>
            <small>
              归属 {info.date}
              {info.defaultShift ? ' · 未排班，使用默认班次' : ''}
            </small>
          </div>
          {['in', 'out'].map((k) => (
            <div key={k} className="at-punch">
              <span>{k === 'in' ? '上班' : '下班'}</span>
              <strong>{stamp(record, k)}</strong>
            </div>
          ))}
          <div className="wide at-status">
            {info.kind ? (
              <Fingerprint size={18} />
            ) : record.outTime && record.inTime ? (
              <CheckCircle2 size={18} />
            ) : (
              <AlertCircle size={18} />
            )}
            {info.reason || '以提交时的服务器时间为准，跨夜班归入开班日。'}
          </div>
        </>
      ) : (
        !form.error && <Note>正在核对班次…</Note>
      )}
    </Dialog>
  )
}

function snapshot(r) {
  if (!r) return '无考勤记录'
  return (
    r.shiftName +
    ' · ' +
    (off(r)
      ? r.status
      : stamp(r, 'in') +
        ' — ' +
        stamp(r, 'out') +
        ' · ' +
        (r.flags?.join(' / ') || r.status) +
        ' · 休息 ' +
        (r.actualBreakMinutes ?? r.plannedBreak ?? r.breakMinutes) +
        ' 分钟')
  )
}

function EntryDialog(props) {
  const {
      api,
      data: d,
      modal: { row },
      close,
    } = props,
    form = useSubmit(props)
  const [employeeId, setId] = useState(row.employeeId || ''),
    [date, setDate] = useState(row.date || d.today)
  const [value, set] = useState(null),
    [history, setHistory] = useState([]),
    [baseline, setBaseline] = useState(null),
    [currentLock, setCurrentLock] = useState(null),
    [loading, setLoading] = useState(false),
    [tries, retry] = useState(0)
  const people = d.employees.filter(
    (e) =>
      e.id === employeeId ||
      (e.status !== '离职' && (d.user.role === 'admin' || e.id !== d.user.employeeId)),
  )
  const e = person(d, employeeId)
  const lockedMonth = currentLock ?? d.lockedMonths?.includes(date.slice(0, 7))
  const editable =
    (d.user.role === 'admin' || (d.user.role === 'manager' && d.user.employeeId !== employeeId)) &&
    !lockedMonth &&
    value?.status !== '请假' &&
    (e.status !== '离职' || value?.id)
  const name = !editable ? '查看考勤' : value?.id ? '编辑考勤' : '录入考勤'
  function reset() {
    set(null)
    setCurrentLock(null)
    setBaseline(null)
    setHistory([])
    form.setError('')
  }
  useEffect(() => {
    if (!employeeId || !date) return
    let active = true
    setLoading(true)
    api('attendance/history?' + new URLSearchParams({ employeeId, date }))
      .then((result) => {
        if (!active) return
        set(
          result.record || {
            date,
            employeeId,
            shiftId: e.shiftId,
            inTime: '',
            outTime: '',
            status: '待打卡',
          },
        )
        setCurrentLock(result.locked)
        setBaseline(result.record)
        setHistory(result.history)
      })
      .catch((err) => {
        if (active) form.setError(err.message)
      })
      .finally(() => {
        if (active) setLoading(false)
      })
    return () => {
      active = false
    }
  }, [employeeId, date, tries])
  const update = (patch) => {
    set({ ...value, ...patch })
    form.setError('')
  }
  const s = shift(d, value?.shiftId)
  const disabled = !editable || form.busy
  const setSide = (k) => (t) => update({ [k + 'Time']: t, [k + 'NextDay']: undefined })
  function isNextDay(k) {
    const t = value[k + 'Time'],
      starts = minutes(s.start),
      limit = Math.max(minutes(s.end), starts - 720)
    const inferred =
      s.end < s.start &&
      minutes(t) < starts &&
      (minutes(t) <= limit || (k === 'out' && minutes(t) < minutes(value.inTime)))
    const unchanged = baseline && baseline.shiftId === s.id && t === baseline[k + 'Time']
    return !!t && (value[k + 'NextDay'] ?? (unchanged ? !!baseline[k + 'Day'] : inferred))
  }
  function estimate() {
    if (!value.inTime || !value.outTime) return value.flags?.join(' / ') || value.status
    const from = minutes(value.inTime) + (isNextDay('in') ? 1440 : 0)
    const until = minutes(value.outTime) + (isNextDay('out') ? 1440 : 0)
    const rest =
      value.actualBreakMinutes == null || value.actualBreakMinutes === ''
        ? defaultBreak(s,value.leavePart,from,until)
        : Number(value.actualBreakMinutes)
    if (until < from || until - from >= 1440) return '请检查打卡顺序与跨日标记'
    const work = Math.max(0, until - from - rest)
    if(value.leavePart&&inConflict(s,value.leavePart,from,until))return '打卡时间与已批半班假期冲突'
    const {start,end}=splitShift(s,value.leavePart)
    const late = Math.max(0, from - start)
    const early = Math.max(0, end - until)
    return (
      '预计工时 ' +
      Math.floor(work / 60) +
      ' 时 ' +
      (work % 60) +
      ' 分' +
      (late ? ' · 迟到 ' + late + ' 分' : '') +
      (early ? ' · 早退 ' + early + ' 分' : '')
    )
  }
  function submit() {
    const resetTimes =
      (value.inTime === '' && baseline?.inTime) || (value.outTime === '' && baseline?.outTime)
    if (resetTimes && !window.confirm('本次操作将清空已登记的打卡时间，确认继续？')) return
    form.send('save', { key: 'attendance', row: value }, '考勤已保存')
  }
  return (
    <Dialog
      {...form}
      title={name}
      close={close}
      submit={editable ? submit : null}
      blocked={!value || loading || date < e.hireDate}
      extra={
        form.error && employeeId ? (
          <button
            type="button"
            className="link"
            onClick={() => {
              reset()
              retry((x) => x + 1)
            }}
          >
            重新读取
          </button>
        ) : null
      }
    >
      <Field
        label="员工"
        options={people.map((x) => [x.id, x.name + ' · ' + x.code + ' · ' + x.department])}
        value={employeeId}
        required
        wide
        disabled={!!row.employeeId || form.busy}
        change={(v) => {
          reset()
          setId(v)
        }}
      />
      <Field
        label="出勤日期"
        {...dateAttrs}
        value={date}
        wide
        disabled={!!row.id || form.busy}
        change={(v) => {
          reset()
          setDate(v)
        }}
      />
      {loading ? (
        <Note>正在读取考勤…</Note>
      ) : (
        value && (
          <>
            {lockedMonth ? (
              <Note>本月已月结，不可修改。</Note>
            ) : date < e.hireDate ? (
              <Note>尚未入职，无法登记考勤。</Note>
            ) : value.status === '请假' ? (
              <Note>已批准整日请假，不能直接修改。</Note>
            ) : (
              !value.id && <Note>当日未排班，默认使用员工档案中的班次。</Note>
            )}
            <Field
              label="班次"
              options={shiftOptions(d)}
              value={value.shiftId}
              wide
              required
              disabled={disabled || off(value) || !!value.leavePart}
              change={(shiftId) => update({ shiftId, inNextDay: undefined, outNextDay: undefined })}
            />
            {value.leavePart && <Note>{describeHalf(s,value.leavePart)}。换班前请先销假。</Note>}
            {editable && !value.leavePart && (
              <Check
                label="安排休息（清空打卡时间）"
                wide
                checked={value.status === '休息'}
                disabled={form.busy}
                change={(v) =>
                  update({
                    status: v ? '休息' : '待打卡',
                    inTime: '',
                    outTime: '',
                    actualBreakMinutes: null,
                  })
                }
              />
            )}
            {!off(value) && (
              <>
                {['in', 'out'].map((k) => (
                  <Field
                    key={k}
                    label={k === 'in' ? '上班时间' : '下班时间'}
                    value={value[k + 'Time']}
                    type="time"
                    disabled={disabled}
                    change={setSide(k)}
                  />
                ))}
                {['in', 'out'].map((k) => {
                  const t = value[k + 'Time'],
                    checked = isNextDay(k)
                  return (
                    <Check
                      key={k}
                      label={(k === 'in' ? '上班' : '下班') + '在次日'}
                      checked={checked}
                      disabled={disabled || !t || (k === 'in' && s.end >= s.start)}
                      change={(v) => update({ [k + 'NextDay']: v })}
                    />
                  )
                })}
                <Field
                  label="实际休息（分钟）"
                  value={value.actualBreakMinutes}
                  type="number"
                  min="0"
                  max="1439"
                  placeholder={value.leavePart?'按实际覆盖的休息区间':('默认 ' + s.breakMinutes + ' 分钟')}
                  disabled={disabled}
                  change={(v) => update({ actualBreakMinutes: v })}
                />
                <div className="at-status">
                  <span aria-live="polite">{estimate()}</span>
                  {value.id && editable && '原工时 ' + (value.workMinutes || 0) + ' 分钟'}
                </div>
              </>
            )}
            {editable && (
              <Field
                label="更正原因"
                wide
                value={value.correctionReason}
                maxLength={500}
                placeholder="选填，随本次变更一起留存"
                disabled={form.busy}
                change={(v) => update({ correctionReason: v })}
              />
            )}
            <div className="wide at-history">
              <h3>
                <History size={16} />
                变更记录 · {history.length}
              </h3>
              {history.map((item) => (
                <details key={item.id}>
                  <summary>
                    {item.createdAt} · {item.actor} · {item.action}
                  </summary>
                  <p>变更前　{snapshot(item.before)}</p>
                  <p>变更后　{snapshot(item.after)}</p>
                  {item.reason && <p>原因　{item.reason}</p>}
                  {item.requestId && <p>申请编号　{item.requestId}</p>}
                </details>
              ))}
              {!history.length && <p>暂无变更记录，历史从启用追溯后开始保存。</p>}
            </div>
          </>
        )
      )}
    </Dialog>
  )
}
function ImportDialog(props) {
  const form = useSubmit(props)
  return <AttendanceImport {...props} Dialog={Dialog} form={form} />
}
export function AttendanceEditor(props) {
  if (props.modal.row.importMode && props.data.user.role === 'admin') return <ImportDialog {...props} />
  const Component = {
    shifts: ShiftDialog,
    schedule: ScheduleDialog,
    punch: PunchDialog,
    attendance: EntryDialog,
  }[props.modal.key]
  return <Component {...props} />
}
