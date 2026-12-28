import React, { useEffect, useState } from 'react'
import {
  ArrowRight,
  CalendarRange,
  ChevronRight,
  CheckCircle2,
  ClipboardList,
  Clock3,
  Route,
  Send,
  Undo2,
  UserCheck,
} from 'lucide-react'
import {
  displayRequestStatus,
  flowLabel,
  stageNames,
  kinds,
  routeNames,
  workTypes,
  personnelTypes,
} from '../../shared/workflow.js'
import {
  useRead,
  Read,
  ErrorLine,
  Empty,
  OptionTabs,
  Field,
  Facts,
  useAction,
  Tag,
  useDirty,
  short,
  PageBar,
  useSubpage,
  useStepFocus,
} from './blocks'
import { stamp, interval } from './Attendance'
const requests = { leave: '请假', correction: '补卡', overtime: '加班' }
const conciseRoute = (note) => note?.replace(/^第 0 版 · /, '')

function Segments({ change, value }) {
  return (
    <OptionTabs
      label="请假时段"
      value={value}
      onChange={change}
      items={[
        ['full', '整班'],
        ['first', '前半班'],
        ['last', '后半班'],
      ]}
    />
  )
}
export function SubmitForm(props) {
  const { page, params, data, offline, api, replace, setDirty, setBackHandler } = props
  const type = requests[page],
    leave = page === 'leave',
    correction = page === 'correction'
  const initial = params.startDate || data.today
  const part = leave && ['first', 'last'].includes(params.leavePart) ? params.leavePart : 'full'
  const [form, update] = useState(() => ({
    startDate: initial,
    endDate: part === 'full' ? params.endDate || initial : initial,
    leavePart: part,
    choice: params.leaveId
      ? 'id:' + params.leaveId
      : params.leaveKind && !data.quotaKinds.includes(params.leaveKind)
        ? 'kind:' + params.leaveKind
        : '',
    reason: params.reason || '',
    hours: params.hours ?? '',
    inTime: params.inTime || '',
    outTime: params.outTime || '',
  }))
  const [dirty, touch] = useState(false),
    [confirm, review] = useState(null),
    [error, fail] = useState('')
  const action = useAction(props, (result) => {
    touch(false)
    replace('request', { id: result.id, receipt: result.replayed ? 'verified' : 'submitted' })
  })
  const locked = action.busy || !!action.pending
  const stepFocus = useStepFocus(!!confirm)
  function edit() {
    action.clear()
    review(null)
    setDirty(dirty)
  }
  useDirty(setDirty, dirty || locked)
  useSubpage(setBackHandler, !!confirm && !locked, edit)
  function change(patch) {
    touch(true)
    review(null)
    fail('')
    update((v) => ({ ...v, ...patch }))
  }
  const { startDate, endDate, leavePart, choice, reason, hours, inTime, outTime } = form
  const half = leavePart !== 'full',
    id = data.user.employeeId
  const calendar = useRead(
    api,
    leave && startDate && endDate
      ? 'leave/calendar?' + new URLSearchParams({ employeeId: id, startDate, endDate, leavePart })
      : null,
    data.revision,
  )
  const history = useRead(
    api,
    correction && startDate ? 'mobile/attendance?month=' + startDate.slice(0, 7) : null,
    data.revision,
  )
  const existing = history.value?.items.find((row) => row.date === startDate)
  const calc = calendar.value,
    amount = leave ? calc?.days : correction ? 0 : Number(hours || 0)
  const route = useRead(
    api,
    (!leave || calc) && Number.isFinite(amount)
      ? 'route-preview?' + new URLSearchParams({ employeeId: id, type, amount })
      : null,
    data.revision,
  )
  const routeInfo = route.value
  const choices = data.balances.filter((b) => b.due >= startDate || choice === 'id:' + b.id)
  const granted = choices.find((b) => 'id:' + b.id === choice)
  const kind =
    granted?.title || kinds.filter((k) => !data.quotaKinds.includes(k)).find((k) => 'kind:' + k === choice)
  const block =
    route.loading ||
    route.error ||
    routeInfo?.message ||
    !routeInfo?.routeToken ||
    (leave && (calendar.loading || calendar.error || !calc)) ||
    (correction && (history.loading || history.error || !history.value))
  function build() {
    const body = { type, reason: reason.trim(), startDate, routeToken: routeInfo?.routeToken }
    if (leave)
      Object.assign(body, {
        leaveKind: kind,
        endDate,
        leavePart,
        calendarToken: calc?.token,
        ...(granted ? { leaveId: granted.id, leaveVersion: granted.version } : {}),
      })
    else if (correction) Object.assign(body, { inTime, outTime, attendanceVersion: existing?.version || 0 })
    else body.hours = Number(hours)
    return body
  }
  function inspect(e) {
    e.preventDefault()
    if (locked || block || offline) return
    const problem = !reason.trim()
      ? '请填写真实事由。'
      : !startDate
        ? '请选择日期。'
        : leave
          ? !kind
            ? '请选择有效的假种或额度。'
            : !calc.days
              ? '所选日期都是休息日，无需请假。'
              : calc.conflicts?.length
                ? '所选时段与已有考勤或假期冲突，请核实。'
                : granted && granted.due < endDate
                  ? '请假日期超过该额度的有效期。'
                  : granted && granted.available < calc.days
                    ? '所选额度不足，请核对天数。'
                    : null
          : correction
            ? !inTime && !outTime
              ? '请至少填写一项实际打卡时间。'
              : ['请假', '休息'].includes(existing?.status)
                ? '整班请假或休息日不能补卡。'
                : (!inTime || inTime === existing?.inTime) && (!outTime || outTime === existing?.outTime)
                  ? '填写的时间与当前记录相同。'
                  : null
            : !amount || amount <= 0 || amount > 24
              ? '加班时长应大于 0 且不超过 24 小时。'
              : null
    if (problem) {
      fail(problem)
      return
    }
    review(build())
    fail('')
  }
  if (confirm) {
    const changed = !block && JSON.stringify(confirm) !== JSON.stringify(build())
    return (
      <div className="md-stack">
        <section className="md-card">
          <h2 ref={stepFocus} tabIndex={-1} className="md-step">
            <CheckCircle2 />
            确认{type}申请
          </h2>
          <Facts
            rows={[
              ['申请人', data.user.name],
              ['开班日期', confirm.startDate],
              leave && ['结束日期', confirm.endDate],
              leave && ['假种', confirm.leaveKind],
              leave && [
                '时段',
                confirm.leavePart === 'first' ? '前半班' : confirm.leavePart === 'last' ? '后半班' : '整班',
              ],
              leave && !changed && calc && ['扣假', calc.days + ' 天'],
              correction && ['补上班卡', confirm.inTime],
              correction && ['补下班卡', confirm.outTime],
              confirm.type === '加班' && ['加班时长', confirm.hours + ' 小时'],
              ['事由', confirm.reason],
              ['审批路径', conciseRoute(routeInfo?.routeNote)],
            ]}
          />
        </section>
        {changed && !action.pending && (
          <div className="md-error" role="alert">
            排班、余额或审批条件有变化，请返回重新核对。
          </div>
        )}
        {!action.pending && (
          <ErrorLine
            text={route.error || calendar.error || history.error || routeInfo?.message}
            retry={
              route.error
                ? route.retry
                : calendar.error
                  ? calendar.retry
                  : history.error
                    ? history.retry
                    : undefined
            }
          />
        )}
        {action.status}
        {!action.pending && (
          <>
            <button
              className="md-primary"
              disabled={!!block || offline || locked || changed}
              onClick={() => action.begin('submit', confirm)}
            >
              <Send size={18} />
              {locked ? '正在提交…' : '确认提交'}
            </button>
            <button className="md-secondary" disabled={locked} onClick={edit}>
              返回修改
            </button>
          </>
        )}
      </div>
    )
  }
  return (
    <form
      ref={stepFocus}
      aria-label={'填写' + type + '申请'}
      className="md-stack md-step"
      tabIndex={-1}
      autoComplete="off"
      onSubmit={inspect}
    >
      <div className="md-hint">
        <CalendarRange size={18} />
        <span>
          {data.user.name} · {data.user.department} · 本人申请
        </span>
      </div>
      <section className="md-card md-fields">
        {leave && (
          <>
            <Field title="请假类型">
              <select
                value={kind ? choice : ''}
                required
                onChange={(e) => change({ choice: e.target.value })}
              >
                <option value="">请选择假种或可用额度</option>
                {choices.map((b) => (
                  <option key={b.id} value={'id:' + b.id}>
                    {b.title} · 余 {b.available} 天 · 至 {b.due}
                  </option>
                ))}
                {kinds
                  .filter((k) => !data.quotaKinds.includes(k))
                  .map((k) => (
                    <option key={k} value={'kind:' + k}>
                      {k}
                    </option>
                  ))}
              </select>
            </Field>
            {params.leaveKind && data.quotaKinds.includes(params.leaveKind) && !kind && (
              <p>“{params.leaveKind}”需要选择对应的有效假期额度。</p>
            )}
            <Segments
              value={leavePart}
              change={(v) => change({ leavePart: v, ...(v !== 'full' ? { endDate: startDate } : {}) })}
            />
          </>
        )}
        <Field
          title={leave ? '开始日期' : correction ? '补卡日期' : '加班日期'}
          hint={correction ? '跨夜班请按开班日申请。' : null}
        >
          <input
            type="date"
            required
            min={data.profile.hireDate}
            max={correction ? data.today : '2199-12-31'}
            value={startDate}
            onChange={(e) => {
              const date = e.target.value
              change({
                startDate: date,
                ...(half || endDate < date || endDate === startDate ? { endDate: date } : {}),
                ...(correction ? { inTime: '', outTime: '' } : {}),
              })
            }}
          />
        </Field>
        {leave && !half && (
          <Field title="结束日期">
            <input
              type="date"
              value={endDate}
              min={startDate}
              max="2199-12-31"
              required
              onChange={(e) => change({ endDate: e.target.value })}
            />
          </Field>
        )}
        {leave && startDate && endDate && (
          <Read request={calendar}>
            {(c) => (
              <div className="md-note">
                预计扣假 <b>{c.days} 天</b> · 折算 {+(c.minutes / 60).toFixed(2)} 小时
                {c.segment && <p>{c.segment.label}</p>}
                {c.off?.length > 0 && <p>已排除 {c.off.length} 个排休日。</p>}
                {c.defaultDays > 0 && <p>{c.defaultDays} 天未单独排班，按默认班次核算。</p>}
                {c.conflicts?.length > 0 && <p>考勤冲突日期：{c.conflicts.slice(0, 3).join('、')}</p>}
              </div>
            )}
          </Read>
        )}
        {correction && (
          <>
            {startDate && (
              <Read request={history}>
                {() => (
                  <div className="md-note">
                    {existing ? (
                      <>
                        <strong>
                          {existing.shift?.name} {interval(existing.shift)}
                        </strong>
                        <p>
                          原上班 {stamp(existing, 'in')} · 原下班 {stamp(existing, 'out')}
                        </p>
                      </>
                    ) : (
                      <>当天还没有排班或打卡记录。</>
                    )}
                  </div>
                )}
              </Read>
            )}
            <Field title="补上班卡">
              <input type="time" value={inTime} onChange={(e) => change({ inTime: e.target.value })} />
            </Field>
            <Field title="补下班卡" hint="只填写要补登的实际时间，空白的打卡项保持原样。">
              <input type="time" value={outTime} onChange={(e) => change({ outTime: e.target.value })} />
            </Field>
          </>
        )}
        {page === 'overtime' && (
          <Field title="加班时长（小时）">
            <input
              type="number"
              required
              inputMode="decimal"
              min="0.01"
              max="24"
              step="0.01"
              placeholder="例如 1.5"
              value={hours}
              onChange={(e) => change({ hours: e.target.value })}
            />
          </Field>
        )}
        <Field title="申请事由">
          <textarea
            required
            rows={3}
            maxLength={2000}
            placeholder={correction ? '说明漏打卡原因及实际出勤情况' : '请填写' + type + '事由'}
            value={reason}
            onChange={(e) => change({ reason: e.target.value })}
          />
        </Field>
      </section>
      <div className="md-hint">
        <Route size={18} />
        <span>{conciseRoute(routeInfo?.routeNote) || '根据所填内容核对审批路径'}</span>
      </div>
      <ErrorLine
        text={route.error || routeInfo?.message || error}
        retry={route.error ? route.retry : undefined}
      />
      <button disabled={!!block || offline} className="md-primary">
        核对申请 <ArrowRight size={17} />
      </button>
    </form>
  )
}

const statuses = ['待审批', '已通过', '已驳回', '已撤回', '已撤销']
const types = [...workTypes, ...personnelTypes]
// Use the existing, short-lived route entry as the key. Returning from a detail
// restores the filter without putting an employee's history in the URL or storage.
const filtersByRoute = new WeakMap()
function RequestList({ page, data, api, go, params = {} }) {
  const review = page === 'approvals'
  const allowed = review ? workTypes : types
  const [filters, change] = useState(
    () =>
      filtersByRoute.get(params) || {
        page: 1,
        type: allowed.includes(params.type) ? params.type : '',
        status: !review && statuses.includes(params.status) ? params.status : '',
      },
  )
  const { type, status, page: n } = filters
  const active = !!(type || status)
  const query = new URLSearchParams({ scope: review ? 'review' : 'mine', page: n, pageSize: 12 })
  if (type) query.set('type', type)
  if (status) query.set('status', status)
  const list = useRead(api, 'mobile/requests?' + query, data.revision)
  useEffect(() => {
    filtersByRoute.set(params, filters)
  }, [params, filters])
  useEffect(() => {
    if (n > 1 && list.value && !list.value.items.length) {
      const last = Math.max(1, Math.ceil(list.value.total / list.value.pageSize))
      if (last < n) change((old) => ({ ...old, page: last }))
    }
  }, [list.value, n])
  function set(patch) {
    change((old) => ({ ...old, page: 1, ...patch }))
  }
  return (
    <div className="md-stack">
      <section className="md-summary">
        <div>
          <span>{review ? '待我审批的假勤申请' : '我发起的待批申请'}</span>
          <strong>
            {review ? data.counts.approvals : data.counts.pending}
            <small> 项</small>
          </strong>
        </div>
        {!review && (
          <button type="button" onClick={() => go('services')}>
            发起申请 <ChevronRight size={16} />
          </button>
        )}
        {review && <ClipboardList size={39} />}
      </section>
      {data.user.role !== 'staff' && !review && (
        <button className="md-line md-card" onClick={() => go('approvals')}>
          <UserCheck size={18} />
          待我审批的假勤申请 <strong>{data.counts.approvals} 项</strong>
          <ChevronRight size={17} />
        </button>
      )}
      {review && data.counts.otherApprovals > 0 && (
        <div className="md-note">
          另有 {data.counts.otherApprovals} 项人事类审批，请在电脑工作台核对办理。
        </div>
      )}
      {review ? (
        <OptionTabs
          value={type}
          label="申请类型"
          items={[['', '全部'], ...workTypes.map((t) => [t, t])]}
          onChange={(type) => set({ type })}
        />
      ) : (
        <div className="md-filters" role="group" aria-label="筛选我的申请">
          <select aria-label="审批状态" value={status} onChange={(e) => set({ status: e.target.value })}>
            <option value="">全部状态</option>
            {statuses.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          <select aria-label="申请类型" value={type} onChange={(e) => set({ type: e.target.value })}>
            <option value="">全部类型</option>
            {types.map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
        </div>
      )}
      <Read request={list}>
        {(r) => (
          <>
            <div className="md-section">
              <h2>
                {review ? '审批队列' : '我的申请'} <span role="status">共 {r.total} 项</span>
              </h2>
              {active && (
                <button className="md-link" type="button" onClick={() => set({ status: '', type: '' })}>
                  清除筛选
                </button>
              )}
            </div>
            {status === '已通过' && r.items.some((x) => ['待生效', '需复核'].includes(x.effect)) && (
              <p className="md-hint">人事申请通过审批后，仍可能等待生效或需要复核。</p>
            )}
            {!r.items.length ? (
              <Empty>
                {active
                  ? '没有符合筛选条件的申请。'
                  : review
                    ? '暂时没有待审批的假勤申请。'
                    : '还没有发起过申请。'}
              </Empty>
            ) : (
              r.items.map((row) => (
                <button
                  className="md-card md-record"
                  key={row.id}
                  onClick={() => go('request', { id: row.id })}
                >
                  <header>
                    <h3>
                      {review
                        ? row.name + ' · '
                        : row.employeeId !== data.user.employeeId
                          ? '代 ' + row.name + ' · '
                          : ''}
                      {row.type}
                    </h3>
                    <Tag>{displayRequestStatus(row)}</Tag>
                  </header>
                  <p>{flowLabel(row)}</p>
                  <footer>
                    {short(row.createdAt)} 提交 <ChevronRight size={16} />
                  </footer>
                </button>
              ))
            )}
            <PageBar result={r} set={(page) => set({ page })} />
          </>
        )}
      </Read>
    </div>
  )
}

function RequestDetail(props) {
  const { api, params, data, go, offline, setDirty } = props
  const remote = useRead(api, 'mobile/request?id=' + encodeURIComponent(params.id), data.revision)
  const [note, set] = useState(''),
    [review, setChoice] = useState(null)
  const decision = useStepFocus(review?.mode, 'nearest')
  const [handled, receipt] = useState('')
  const resultFocus = useStepFocus(handled)
  const action = useAction(props, (_result, body) => {
    setChoice(null)
    set('')
    remote.retry()
    receipt(body.action === 'withdraw' ? '申请已撤回' : body.payload.approve ? '已通过本次审核' : '已驳回')
  })
  const editable =
    remote.value?.canDecide || (remote.value?.canWithdraw && remote.value?.person.id === data.user.employeeId)
  useDirty(setDirty, (note.length > 0 && (editable || !remote.value)) || action.busy || action.pending)
  return (
    <Read request={remote}>
      {({ request: r, events, canWithdraw, canDecide, missing, person, correction: c }) => {
        const mine = person.id === data.user.employeeId
        const allow = workTypes.includes(r.type)
        const label = review?.mode === 'withdraw' ? '撤回' : review?.mode === 'approve' ? '通过' : '驳回'
        const conflict = review && review.version !== r.version
        const staleCorrection = review?.mode === 'approve' && c?.changed
        const locked = action.busy || offline || remote.loading
        function accept() {
          if (locked || conflict || staleCorrection || !review) return
          const payload = { id: r.id, version: review.version }
          if (review.mode === 'withdraw') action.begin('withdraw', { ...payload, reason: note })
          else action.begin('decide', { ...payload, approve: review.mode === 'approve', comment: note })
        }
        const submitted =
          mine &&
          !review &&
          !note &&
          r.status === '待审批' &&
          (params.receipt === 'submitted'
            ? '申请已提交'
            : params.receipt === 'verified'
              ? '已核对原申请，未重复提交'
              : '')
        return (
          <div className="md-stack">
            {(handled || submitted) && (
              <p role="status" className="md-step md-saved" ref={resultFocus} tabIndex={-1}>
                <CheckCircle2 size={18} />
                {handled || submitted}
              </p>
            )}
            <section className="md-card">
              <header>
                <h2>
                  {person.name} · {r.type}
                </h2>
                <Tag>{displayRequestStatus(r)}</Tag>
              </header>
              <p>
                {person.code} · {person.department}
              </p>
              <Facts
                rows={[
                  ['申请内容', flowLabel(r)],
                  ['事由', r.reason],
                  ['提交人', r.submitterName],
                  ['提交于', short(r.createdAt)],
                  ['审批路径', conciseRoute(r.routeNote) || routeNames[r.route]],
                  r.status === '待审批' && ['当前环节', stageNames[r.stage]],
                  ['审批人', r.approver],
                  ['处理意见', r.comment],
                  ['生效时间', short(r.effectiveAt)],
                ]}
              />
              {missing && <div className="md-note">当前缺少合适的审批人，请联系人事核查。</div>}
            </section>
            {c && (
              <section className="md-card">
                <h2>
                  <Clock3 />
                  当前考勤
                </h2>
                <p>
                  {c.date} · {c.shift?.name} {interval(c.shift)}
                </p>
                <Facts
                  rows={[
                    ['上班时间', stamp(c, 'in')],
                    ['下班时间', stamp(c, 'out')],
                  ]}
                />
                {c.changed && !staleCorrection && r.status === '待审批' && (
                  <ErrorLine
                    text={
                      canDecide
                        ? '申请提交后考勤已变化，请核对后驳回重提。'
                        : '申请提交后考勤已变化，请撤回并核对最新记录。'
                    }
                  />
                )}
              </section>
            )}
            {events?.length > 0 && (
              <section className="md-card">
                <h2>办理记录</h2>
                <ol className="md-timeline">
                  {events.map((ev, i) => (
                    <li key={i}>
                      <strong>
                        {ev.actor} · {ev.action}
                      </strong>
                      <small>{short(ev.createdAt)}</small>
                      {ev.comment && (
                        <p>{ev.action === '提交申请' ? conciseRoute(ev.comment) : ev.comment}</p>
                      )}
                    </li>
                  ))}
                </ol>
              </section>
            )}
            {action.status}
            {note && !editable && !action.busy && !action.pending && (
              <p role="status" className="md-note">
                办理权限或申请状态已有变化，你填写的内容尚未提交。
              </p>
            )}
            {!action.pending && allow && (canDecide || (canWithdraw && mine)) && (
              <section
                ref={decision}
                tabIndex={-1}
                aria-label={review ? '确认' + label : canDecide ? '审核申请' : '撤回申请'}
                className="md-card md-fields md-step"
              >
                <Field title={canDecide ? '审批意见' : '撤回说明'}>
                  <textarea
                    autoComplete="off"
                    rows={2}
                    value={note}
                    readOnly={!!review}
                    maxLength={1000}
                    placeholder={canDecide ? '如需驳回，请说明原因' : '可填写撤回原因'}
                    onChange={(e) => set(e.target.value)}
                  />
                </Field>
                {review ? (
                  <>
                    {conflict ? (
                      <ErrorLine text="审批环节已变更，请重新核对原单。" />
                    ) : staleCorrection ? (
                      <ErrorLine text="申请提交后考勤已变化，请取消本次通过操作，核对后驳回重提。" />
                    ) : (
                      <div className="md-note">
                        {label}
                        {person.name}的{r.type}申请？
                        {review.mode === 'approve'
                          ? r.stage === 'manager'
                            ? '初审通过后仍需管理员终审。'
                            : '确认后将按原单生效。'
                          : '处理结果会记录在此申请中。'}
                      </div>
                    )}
                    <button
                      type="button"
                      onClick={accept}
                      disabled={locked || conflict || staleCorrection}
                      className={review.mode === 'approve' ? 'md-primary' : 'md-negative'}
                    >
                      确认{label}
                    </button>
                    <button
                      type="button"
                      className="md-secondary"
                      disabled={action.busy}
                      onClick={() => {
                        action.clear()
                        setChoice(null)
                      }}
                    >
                      取消
                    </button>
                  </>
                ) : canDecide ? (
                  <div className="md-actions">
                    <button
                      type="button"
                      className="md-negative"
                      disabled={locked || !note.trim()}
                      onClick={() => setChoice({ mode: 'reject', version: r.version })}
                    >
                      驳回
                    </button>
                    <button
                      type="button"
                      className="md-primary"
                      disabled={locked || c?.changed}
                      onClick={() => setChoice({ mode: 'approve', version: r.version })}
                    >
                      通过
                    </button>
                  </div>
                ) : (
                  <button
                    className="md-secondary"
                    disabled={locked}
                    onClick={() => setChoice({ mode: 'withdraw', version: r.version })}
                  >
                    <Undo2 size={17} />
                    撤回申请
                  </button>
                )}
              </section>
            )}
            {!allow && r.status === '待审批' && <p className="md-note">人事异动请在电脑工作台继续办理。</p>}
            {mine && ['已通过', '已撤回', '已驳回'].includes(r.status) && workTypes.includes(r.type) && (
              <button className="md-secondary" onClick={() => go('attendance', { date: r.startDate })}>
                查看当日考勤
              </button>
            )}
          </div>
        )
      }}
    </Read>
  )
}
export default function Applications(props) {
  if (requests[props.page]) return <SubmitForm {...props} />
  return props.page === 'request' ? <RequestDetail {...props} /> : <RequestList {...props} />
}
