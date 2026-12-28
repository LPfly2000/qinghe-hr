import React, { useRef, useState } from 'react'
import {
  Plus,
  ArrowRight,
  AlertTriangle,
  CheckCircle2,
  ChevronRight,
  CalendarClock,
  History,
  RotateCcw,
} from 'lucide-react'
import { Tag, WorkspaceTable } from './Table'
import { Modal, RemoteStatus, ListSearch, ExportList, ListDates } from './ui'
import { PromotionQueue, PromotionMethod } from './PerformancePromotion'
import { PromotionEvidence } from './PerformanceCycle'
import { person, reqTypes, roles } from './shared'
import { useList, useRemote } from './remote'
import {
  personnelTypes,
  kinds,
  routeNames,
  stageNames,
  displayRequestStatus,
  flowLabel,
} from '../shared/workflow'
import { Reminder, BatchTrigger } from './ApprovalDesk'
import './flows.css'
export default function Requests({ data: d, initialFilter, page, notify, open, api, refresh }) {
  const promo = page === '晋升管理',
    staff = d.user.role === 'staff'
  const stages = [
    '全部',
    ...(!staff ? ['待我审批'] : []),
    '我发起的',
    '与我相关',
    '待生效',
    ...(!staff ? ['需复核'] : []),
  ]
  const preset =
    initialFilter && typeof initialFilter === 'object'
      ? {
          ...(typeof initialFilter.employeeId === 'string'
            ? { employeeId: initialFilter.employeeId }
            : typeof initialFilter.q === 'string'
              ? { q: initialFilter.q }
              : {}),
          ...(stages.includes(initialFilter.queue) ? { queue: initialFilter.queue } : {}),
          ...(['待审批','已通过','已驳回','已撤回','已撤销'].includes(initialFilter.status) ? { status: initialFilter.status } : {}),
          ...(!promo && reqTypes.includes(initialFilter.type) ? { type: initialFilter.type } : {}),
        }
      : initialFilter
        ? stages.includes(initialFilter)
          ? { queue: initialFilter }
          : { status: initialFilter }
        : {}
  const list = useList(d, 'requests', promo ? { type: '晋升' } : {}, preset)
  const { items: rows, change, params: p, pagination } = list
  const people = new Map(d.employees.map((e) => [e.id, e]))
  const employee = (r) => people.get(r.employeeId) || {}
  const cols = [
    [
      '员工',
      (r) => employee(r).name,
      (v, r) => (
        <button className="person" onClick={() => open('employees', employee(r))}>
          {v}
          <small>
            {employee(r).code} · {employee(r).department}
          </small>
        </button>
      ),
    ],
    ...(!promo ? [['类型', 'type']] : []),
    [promo ? '拟任职级与岗位' : '事项', flowLabel],
    ['申请事由', 'reason'],
    [
      '进度',
      displayRequestStatus,
      (v, r) => (
        <span className="fl-progress">
          <Tag>{v}</Tag>
          {v === '待审批' && <small>{stageNames[r.stage]}</small>}
        </span>
      ),
    ],
    ['提交时间', 'createdAt', (v) => <time title={v}>{v?.slice(0, 16)}</time>],
  ]
  const exportCols = [
    ['工号', (r) => employee(r).code],
    ['部门', (r) => employee(r).department],
    ...cols,
    ['提交人', 'submitterName'],
    ['审批人', 'approver'],
    ['审批意见', 'comment'],
    ['生效时间', 'effectiveAt'],
  ]
  const queueValue = p.queue || '全部'
  return (
    <section className="work fl-list">
      <div className="workhead">
        <div>
          <h1>{page}</h1>
          <p>
            {promo
              ? '核对业绩、现任岗位与拟任职级，审批后按所选日期生效'
              : '跟踪请假、加班、补卡和人事变动的审批与生效进度'}
          </p>
        </div>
        <div className="buttons">
          {!promo && !staff && <BatchTrigger {...{ data: d, api, refresh, notify, filters: p }} />}
          <ExportList {...{ list, notify, name: page, cols: exportCols }} />
          <button className="act primary" onClick={() => open('requests', promo ? { type: '晋升' } : {})}>
            <Plus />
            {promo ? '提名晋升' : '发起申请'}
          </button>
        </div>
      </div>
      {promo && <PromotionQueue {...{ data: d, open, api, refresh, notify, initialFilter }} />}
      <div className="paper">
        <div className="fl-tabs" role="group" aria-label="申请范围">
          {stages.map((key) => (
            <button
              key={key}
              aria-pressed={queueValue === key}
              onClick={() => change({ queue: key === '全部' ? '' : key, status: '' })}
            >
              {key}
              {key === '待我审批' && !promo && <b>{d.stats.reviewCount}</b>}
            </button>
          ))}
        </div>
        <div className="tools">
          {p.employeeId && (
            <button className="act fl-bound" onClick={() => change({ employeeId: '' })} title="清除人员限定">
              仅 {people.get(p.employeeId)?.name || '指定员工'} {people.get(p.employeeId)?.code} ×
            </button>
          )}
          <ListSearch list={list} />
          {!promo && (
            <select
              aria-label="分类筛选"
              value={p.type || ''}
              onChange={(e) => change({ type: e.target.value })}
            >
              <option value="">全部类型</option>
              {reqTypes.map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          )}
          {!['待我审批', '待生效', '需复核'].includes(p.queue) && (
            <select
              aria-label="状态筛选"
              value={p.status || ''}
              onChange={(e) => change({ status: e.target.value })}
            >
              <option value="">全部状态</option>
              {['待审批', '已通过', '已驳回', '已撤回', '已撤销'].map((k) => (
                <option key={k}>{k}</option>
              ))}
            </select>
          )}
          {d.user.role === 'admin' && (
            <select
              aria-label="部门筛选"
              value={p.department || ''}
              onChange={(e) => change({ department: e.target.value })}
            >
              <option value="">全部部门</option>
              {d.departments.map((x) => (
                <option key={x.id}>{x.name}</option>
              ))}
            </select>
          )}
          <ListDates list={list} />
          <button className="link" onClick={list.reset}>
            重置
          </button>
        </div>
        <RemoteStatus request={list}>
          <WorkspaceTable
            {...{ rows, cols, pagination }}
            caption={page + '明细'}
            empty={
              Object.keys(p).some((k) => k !== 'page' && !(promo && k === 'type') && p[k]) ? (
                <>
                  <span>当前范围没有匹配的申请。</span>{' '}
                  <button className="link" onClick={list.reset}>
                    清除筛选
                  </button>
                </>
              ) : (
                <span>
                  还没有{promo ? '晋升' : ''}申请，可通过上方的“{promo ? '提名晋升' : '发起申请'}”办理。
                </span>
              )
            }
            action={(r) => (
              <div className="rowActions">
                <button onClick={() => open('requests', r)}>查看</button>
              </div>
            )}
          />
        </RemoteStatus>
      </div>
    </section>
  )
}
const requestCopy = [
  'employeeId',
  'type',
  'startDate',
  'endDate',
  'inTime',
  'outTime',
  'targetDepartment',
  'targetPosition',
  'targetLevel',
  'hours',
  'leaveKind',
  'leaveId',
  'leavePart',
  'reason',
]
function HistoryLine({ row: r, events = [] }) {
  const history = events.length
    ? events
    : [
        { actor: '历史记录', action: '已提交', createdAt: r.createdAt },
        ...(r.status !== '待审批' ? [{ actor: r.approver, action: r.status, comment: r.comment }] : []),
      ]
  return (
    <section className="wide fl-history">
      <strong>
        <History size={15} />
        流转记录
      </strong>
      <ol>
        {history.map((item, i) => (
          <li key={i}>
            <p>
              <b>{item.action}</b>　{item.actor}{' '}
              {item.role && roles[item.role] ? ' · ' + roles[item.role] : ''}{' '}
              <time>{item.createdAt?.slice(0, 16)}</time>
            </p>
            {item.comment && <div>{item.comment}</div>}
          </li>
        ))}
        {r.status === '待审批' && (
          <li>
            <p>
              <b>下一步</b>　{stageNames[r.stage] || '待处理'}
            </p>
          </li>
        )}
        {r.effect === '待生效' && (
          <li>
            <p>
              <b>计划生效</b>　{r.startDate}
            </p>
          </li>
        )}
      </ol>
    </section>
  )
}
function RequestReason({ text }) {
  const lines = (text || '').split(/\r?\n/)
  const chars = Array.from(text || '')
  if (chars.length <= 160 && lines.length <= 5) return text || '未填写'
  const preview = Array.from(lines.slice(0, 4).join('\n')).slice(0, 120).join('')
  return (
    <details className="fl-reason">
      <summary>
        <span>{preview}…</span>
        <b>查看完整事由（{chars.length} 字）</b>
        <b>收起长事由</b>
      </summary>
      <div>{text}</div>
    </details>
  )
}
function RequestDetails({ data: d, modal, open, notify, close, refresh, api }) {
  const { request: r, events, before, missing, canWithdraw, canDecide, canCancel, calendar } = modal.extra
  const [lastReminder, setLastReminder] = useState(null)
  async function remind() {
    if (busy) return
    setBusy(true)
    setErr('')
    try {
      const sent = await api('approval/remind', { id: r.id, version: r.version, stage: r.stage })
      setLastReminder(sent)
      notify('已向当前审批人发送站内提醒')
    } catch (error) {
      setErr(error.message)
    } finally {
      setBusy(false)
    }
  }
  const [evidence, setEvidence] = useState([])
  const [nominationAck, acknowledge] = useState(null)
  const [reviewState, setReviewState] = useState(null)
  const notes = useRef(null)
  function needComment(message) {
    setErr(message)
    requestAnimationFrame(() => notes.current?.focus())
  }
  const [comment, setComment] = useState(''),
    [busy, setBusy] = useState(false),
    [err, setErr] = useState('')
  const e = person(d, r.employeeId),
    personal = d.user.employeeId === r.employeeId
  const future = personnelTypes.includes(r.type) && r.startDate > d.today
  const copy = ['已撤销', '已驳回', '已撤回'].includes(r.status) && e.status !== '离职'
  const cancelName = r.type === '请假' && r.status === '已通过' ? '销假' : '撤销申请'
  async function act(mode) {
    if (busy) return
    if ((mode === 'cancel' || mode === 'reject') && !comment.trim()) {
      needComment('请填写' + (mode === 'cancel' ? cancelName + '原因' : '驳回意见'))
      return
    }
    const approve = mode === 'approve',
      decision = approve || mode === 'reject'
    if (decision && (evidence.length || reviewState?.requiresComment) && !comment.trim()) {
      needComment('请填写评审意见与依据')
      return
    }
    const effect =
      r.stage === 'manager'
        ? '通过后仍需管理员终审。'
        : future
          ? '事项将于 ' + r.startDate + ' 生效。'
          : '数据将立即更新。'
    const title = approve
      ? '确认通过' + e.name + '（' + e.code + '）的' + r.type + '申请？\n' + flowLabel(r) + '\n' + effect
      : mode === 'cancel'
        ? '确认' +
          cancelName +
          '？' +
          (r.leavePart
            ? '将保留现有打卡，按整班重新核算出勤并返还额度。'
            : r.type === '请假'
              ? '将恢复原始考勤并返还额度。'
              : '')
        : mode === 'withdraw'
          ? '确认撤回申请？可重新填写后提交。'
          : '确认驳回' + e.name + '（' + e.code + '）的' + r.type + '申请并通知申请人？'
    if (!window.confirm(title)) return
    setBusy(true)
    try {
      const res = await api(decision ? 'decide' : mode, {
        id: r.id,
        version: r.version,
        ...(decision
          ? { approve, comment, evidence, ...(nominationAck ? { nominationAck } : {}) }
          : { reason: comment }),
      })
      close()
      try {
        await refresh()
        notify(
          res.stage === 'hr'
            ? '初审已通过，等待管理员终审'
            : res.effect === '待生效'
              ? '已通过，将于 ' + r.startDate + ' 生效'
              : res.status || (mode === 'withdraw' ? '已撤回' : cancelName + '已完成'),
        )
      } catch {
        notify('操作已保存，请刷新核对进度')
      }
    } catch (error) {
      setErr(error.message)
    } finally {
      setBusy(false)
    }
  }
  const btn = (text, mode, css = '') => (
    <button
      type="button"
      disabled={busy || (mode === 'approve' && r.type === '晋升' && !reviewState?.ready)}
      className={'act ' + css}
      onClick={() => act(mode)}
    >
      {text}
    </button>
  )
  return (
    <Modal
      className="fl-detail"
      title={r.type + '申请'}
      {...{ close, busy, error: err }}
      actions={
        canDecide || canWithdraw || canCancel || copy ? (
          <>
            {canWithdraw && btn('撤回申请', 'withdraw')}
            {canCancel && !canWithdraw && btn(cancelName, 'cancel', 'fl-warn')}
            {canDecide && (
              <>
                {btn('驳回', 'reject', 'fl-warn')}
                {btn('通过', 'approve', 'primary')}
              </>
            )}
            {copy && (
              <button
                type="button"
                className="act primary"
                onClick={() =>
                  open(
                    'requests',
                    Object.fromEntries(requestCopy.filter((k) => r[k] != null).map((k) => [k, r[k]])),
                  )
                }
              >
                <RotateCcw />
                重新申请
              </button>
            )}
          </>
        ) : null
      }
    >
      <div className="fl-owner wide">
        <div>
          <strong>
            {e.name}　<small>{e.code}</small>
          </strong>
          <span>
            {e.department} · {e.position} · {e.level || '未设置职级'}
          </span>
        </div>
        <Tag>{displayRequestStatus(r)}</Tag>
      </div>
      <dl className="wide fl-body">
        <dt>{personnelTypes.includes(r.type) ? '拟生效日' : '申请事项'}</dt>
        <dd>
          <b>{personnelTypes.includes(r.type) ? r.startDate : flowLabel(r)}</b>
        </dd>
        {['调岗', '晋升'].includes(r.type) && (
          <>
            <dt>拟任信息</dt>
            <dd>
              {[r.targetDepartment, r.targetPosition, r.targetLevel].filter(Boolean).join(' · ') || '未登记'}
            </dd>
          </>
        )}
        {before && personnelTypes.includes(r.type) && (
          <>
            <dt>原任信息</dt>
            <dd>
              {[before.department, before.position, before.level, before.status].filter(Boolean).join(' · ')}
            </dd>
          </>
        )}
        <dt>申请事由</dt>
        <dd>
          <RequestReason text={r.reason} />
        </dd>
        <dt>提交人</dt>
        <dd>
          {r.submitterName || '历史记录未登记'}
          {r.submitterId && r.submitterId !== r.employeeId ? '（代为提交）' : ''}
        </dd>
        <dt>审批路径</dt>
        <dd>{r.routeNote || routeNames[r.route] || '历史审批'}</dd>
        {r.effectiveAt && (
          <>
            <dt>处理生效</dt>
            <dd>{r.effectiveAt}</dd>
          </>
        )}
      </dl>
      {calendar && (
        <div className="hint wide">
          按提交时排班核算 {calendar.days} 天 · {r.hours} 小时
          {calendar.segment && <p>{calendar.segment.label}</p>}
          {calendar.off.length > 0 && (
            <details>
              <summary>不扣假的休息日（{calendar.off.length} 天）</summary>
              <p>{calendar.off.join('、')}</p>
            </details>
          )}
        </div>
      )}
      {r.type === '晋升' && (
        <PromotionEvidence
          employeeId={r.employeeId}
          requestId={r.id}
          editable={canDecide}
          value={evidence}
          onChange={setEvidence}
          ack={nominationAck}
          onAck={acknowledge}
          onReviewState={setReviewState}
          revision={d.revision}
        />
      )}
      {r.issue && <div className="hint fl-alert wide">{r.issue}</div>}
      {missing && (
        <div className="hint fl-alert wide">当前节点没有可用审批人。可请管理员补齐账号，或由提交人撤回。</div>
      )}
      {!canDecide &&
        r.status === '待审批' &&
        (personal || r.submitterId === d.user.employeeId) &&
        !missing && <div className="hint wide">本人及代发人不能审批此单，请等待其他审批人处理。</div>}
      {canDecide && future && (
        <div className="hint wide">
          终审后在 {r.startDate} 生效。期间岗位、部门或状态发生变化时，将转为需复核。
        </div>
      )}
      {!missing && (
        <Reminder info={lastReminder?.reminder || modal.extra.reminder} r={r} busy={busy} send={remind} />
      )}
      <HistoryLine row={r} events={lastReminder?.events || events} />
      {(canDecide || canWithdraw || canCancel) && (
        <label className="wide">
          {canDecide ? '审批意见' : canWithdraw ? '撤回说明（选填）' : cancelName + '原因'}
          <textarea
            ref={notes}
            aria-invalid={!!err && err.startsWith('请填写')}
            rows={3}
            maxLength={2000}
            value={comment}
            onChange={(e) => {
              setErr('')
              setComment(e.target.value)
            }}
            placeholder={
              canDecide
                ? evidence.length || reviewState?.requiresComment
                  ? '请填写评审意见与依据'
                  : '驳回时请写明原因'
                : '说明本次操作的原因'
            }
          />
        </label>
      )}
    </Modal>
  )
}
export function RequestEditor(props) {
  return props.modal.row.id ? <RequestDetails {...props} /> : <CreateRequest {...props} />
}
function CreateRequest({ data: d, modal, notify, api, refresh, close }) {
  const me = d.user.employeeId
  const [conflict, warn] = useState(''),
    [generation, recheck] = useState(0)
  const revision = d.revision + '-' + generation
  const [selected, select] = useState(modal.row.promotionEvidence || [])
  const [recommend, ask] = useState(false)
  const source = modal.row.promotionIntentId
  const [r, set] = useState(() => ({
    employeeId: me,
    type: '请假',
    startDate: d.today,
    endDate: modal.row.startDate || d.today,
    leaveKind: d.settings.quotaKinds.includes('事假') ? '' : '事假',
    ...modal.row,
  }))
  const [err, setErr] = useState(''),
    [busy, setBusy] = useState(false),
    [q, setQuery] = useState('')
  const e = person(d, r.employeeId)
  const type = r.type,
    leave = type === '请假',
    personnel = personnelTypes.includes(type)
  const half = leave && ['first', 'last'].includes(r.leavePart)
  const self = me === r.employeeId,
    manage = self || d.user.role === 'admin'
  const seeking = self && type === '晋升' && recommend && !source
  const promotionOptions = useRemote(
    self && type === '晋升' && !source ? 'promotions/options' : null,
    revision,
  )
  const counted = d.settings.quotaKinds
  const options = useRemote(
    leave && manage ? 'balances?employeeId=' + encodeURIComponent(r.employeeId) : null,
    revision,
  )
  const active = d.employees.filter(
    (x) =>
      x.status !== '离职' &&
      (!q || [x.name, x.department, x.code].join(' ').toLowerCase().includes(q.trim().toLowerCase())),
  )
  const calendar = useRemote(
    leave && r.startDate && r.endDate
      ? 'leave/calendar?' +
          new URLSearchParams({
            employeeId: r.employeeId,
            startDate: r.startDate,
            endDate: r.endDate,
            leavePart: r.leavePart || 'full',
          })
      : null,
    revision,
  )
  const calc = calendar.result
  const days = calc?.days
  const amount = leave ? days : type === '加班' ? r.hours : 0
  const route = useRemote(
    seeking || (leave && !calc)
      ? null
      : 'route-preview?' + new URLSearchParams({ employeeId: r.employeeId, type, amount: amount || 0 }),
    revision,
    type === '加班' ? 100 : 0,
  )
  const accounts = options.result?.balances || [],
    account = accounts.find((x) => x.id === r.leaveId)
  // An empty or stale selection must stay empty. React otherwise displays the first available option.
  const eligibleKind = kinds.includes(r.leaveKind) && !counted.includes(r.leaveKind)
  const validAccount = account && (r.leaveVersion == null || r.leaveVersion === account.version)
  const choice = r.leaveId
    ? validAccount
      ? 'id:' + r.leaveId
      : ''
    : eligibleKind
      ? 'kind:' + r.leaveKind
      : ''
  const blocked =
    busy ||
    promotionOptions.loading ||
    !!promotionOptions.result?.own ||
    (seeking && !promotionOptions.result?.managerReady) ||
    calendar.loading ||
    route.loading ||
    !!conflict ||
    (leave && (!choice || options.loading))
  const future = personnel && r.startDate > d.today
  const routeError = route.result?.message || route.error
  function patch(v) {
    set((p) => ({ ...p, ...v }))
    setErr('')
  }
  function field(key, label, input = 'text', required = false, opts = {}) {
    return (
      <label>
        <span>
          {label}
          {required && <em> *</em>}
        </span>
        <input
          type={input}
          required={required}
          value={r[key] ?? ''}
          onChange={(ev) => {
            const value = ev.target.value
            patch({
              [key]: value,
              ...(key === 'startDate' && (half || value > r.endDate) ? { endDate: value } : {}),
            })
          }}
          {...opts}
        />
      </label>
    )
  }
  async function retry() {
    if (busy) return
    setBusy(true)
    try {
      await refresh()
      recheck((n) => n + 1)
      warn('')
      setErr('')
    } catch (error) {
      setErr(error.message)
    } finally {
      setBusy(false)
    }
  }
  async function submit() {
    if (blocked) return
    if (seeking) {
      setBusy(true)
      try {
        await api('promotions/seek', {
          targetLevel: r.targetLevel,
          targetPosition: r.targetPosition,
          startDate: r.startDate,
          reason: r.reason,
          evidence: selected,
        })
        close()
        notify('已请主管推荐，请在晋升管理查看进度')
        try {
          await refresh()
        } catch {
          notify('已提交，请刷新核对进度')
        }
      } catch (error) {
        setErr(error.message)
      } finally {
        setBusy(false)
      }
      return
    }
    if (routeError) {
      setErr(routeError)
      return
    }
    if (leave && calendar.error) {
      setErr(calendar.error)
      return
    }
    if (leave && !calc) {
      setErr('请等待系统核对排班后再提交')
      return
    }
    if (!route.result?.routeToken) {
      setErr('请等待审批路径试算完成')
      return
    }
    if (leave && calc?.days === 0) {
      setErr('所选日期均为休息日，无需请假')
      return
    }
    if (half && calc?.conflicts.length) {
      setErr('半班假期与已有打卡或请假冲突，请核实')
      return
    }
    if (leave && r.leaveId && (!account || account.available < days || account.due < r.endDate)) {
      setErr(
        !account
          ? '请选择可用假期账户'
          : account.due < r.endDate
            ? '假期结束日超过账户有效期'
            : '可用天数不足，请核对额度',
      )
      return
    }
    if (generation > 0) {
      const summary = leave
        ? '\n' +
          (account?.title || r.leaveKind) +
          ' · ' +
          days +
          ' 天' +
          (calc.segment ? ' · ' + calc.segment.label : '')
        : ''
      if (
        !window.confirm(
          '已重新核对。确认按以下条件提交' +
            e.name +
            '的' +
            type +
            '申请？' +
            summary +
            '\n' +
            route.result.routeNote,
        )
      )
        return
    }
    setBusy(true)
    try {
      const row = { ...r, routeToken: route.result.routeToken }
      delete row.suggestedPeriod
      delete row.intentStatement
      if (type === '晋升') row.promotionEvidence = selected
      if (leave)
        Object.assign(row, {
          leavePart: r.leavePart || 'full',
          calendarToken: calc.token,
          leaveVersion: r.leaveVersion ?? account?.version,
        })
      await api('save', { key: 'requests', row })
      close()
      try {
        await refresh()
        notify('已提交，进度可在审批中心查看')
      } catch {
        notify('已提交，请刷新核对进度')
      }
    } catch (error) {
      if (error.status === 409) warn(error.message)
      else setErr(error.message)
    } finally {
      setBusy(false)
    }
  }
  const problem = conflict ? (
    <div className="fl-retry">
      <span>
        {conflict}
        {err ? '。' + err : ''}
      </span>
      <button className="act" type="button" onClick={retry} disabled={busy}>
        {busy ? '正在更新…' : '保留输入，重新核对'}
      </button>
    </div>
  ) : (
    err
  )
  return (
    <Modal
      title={type === '晋升' ? '提名晋升' : '发起申请'}
      onSubmit={submit}
      error={problem}
      {...{ busy, close }}
      actions={
        <button className="act primary" disabled={blocked}>
          {busy && !conflict ? '提交中…' : seeking ? '提交推荐申请' : '提交申请'}
          <ArrowRight />
        </button>
      }
    >
      {d.user.role !== 'staff' && !source && (
        <label className="wide">
          <span>按姓名、工号或部门查找</span>
          <input
            type="search"
            placeholder="按姓名、工号或部门缩小下方选项"
            value={q}
            onChange={(ev) => setQuery(ev.target.value)}
          />
        </label>
      )}
      <label>
        <span>
          员工<em> *</em>
        </span>
        <select
          required
          disabled={d.user.role === 'staff' || !!source}
          value={r.employeeId}
          onChange={(ev) => {
            select([])
            ask(false)
            patch({
              employeeId: ev.target.value,
              ...(type === '晋升'
                ? { targetPosition: '', targetLevel: '', reason: '', suggestedPeriod: undefined }
                : {}),
              leaveId: '',
              leaveKind: counted.includes('事假') ? '' : '事假',
              leaveVersion: undefined,
            })
          }}
        >
          {!active.some((x) => x.id === r.employeeId) && (
            <option value={r.employeeId}>
              {e.name} · {e.code}（已选）
            </option>
          )}
          {active.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name} · {x.code} · {x.department}
            </option>
          ))}
        </select>
      </label>
      <label>
        申请类型
        <select
          required
          value={type}
          disabled={!!source}
          onChange={(ev) => {
            const next = ev.target.value
            ask(false)
            select([])
            patch({
              type: next,
              ...(type === '晋升'
                ? { reason: '', suggestedPeriod: undefined, targetPosition: '', targetLevel: '' }
                : {}),
              ...(next === '请假' && (['first', 'last'].includes(r.leavePart) || r.endDate < r.startDate)
                ? { endDate: r.startDate }
                : {}),
            })
          }}
        >
          {reqTypes.map((k) => (
            <option key={k}>{k}</option>
          ))}
        </select>
      </label>
      {type === '晋升' && self && !source && (
        <PromotionMethod value={recommend} onChange={ask} req={promotionOptions} />
      )}
      {source && (
        <div className="wide pc-material">
          <b>员工推荐申请</b>
          <p>{r.intentStatement}</p>
          <p>请核实材料，在申请事由中填写你的提名意见。提交后进入正式审批，提名人不能自批。</p>
        </div>
      )}
      {field('startDate', leave ? '开始日期' : personnel ? '预定生效日' : '申请事项日期', 'date', true)}
      {leave && (
        <>
          {field('endDate', '结束日期（含）', 'date', true, { readOnly: half })}
          <label>
            请假时段
            <select
              value={r.leavePart || 'full'}
              onChange={(ev) =>
                patch({
                  leavePart: ev.target.value,
                  ...(ev.target.value !== 'full' ? { endDate: r.startDate } : {}),
                })
              }
            >
              <option value="full">整班</option>
              <option value="first">前半班</option>
              <option value="last">后半班</option>
            </select>
          </label>
          <label>
            <span>
              假种和可用额度<em> *</em>
            </span>
            <select
              required
              value={choice}
              onChange={(ev) => {
                const value = ev.target.value
                if (value.startsWith('id:'))
                  patch({
                    leaveId: value.slice(3),
                    leaveKind: '',
                    leaveVersion: accounts.find((x) => x.id === value.slice(3))?.version,
                  })
                else patch({ leaveId: '', leaveKind: value.slice(5), leaveVersion: undefined })
              }}
            >
              <option value="">请选择</option>
              {accounts.length > 0 && (
                <optgroup label="扣减已授予额度">
                  {accounts.map((a) => (
                    <option key={a.id} value={'id:' + a.id}>
                      {a.title} · 可用 {a.available} 天 · 至 {a.due}
                    </option>
                  ))}
                </optgroup>
              )}
              <optgroup label="无需额度">
                {kinds
                  .filter((k) => !counted.includes(k))
                  .map((k) => (
                    <option key={k} value={'kind:' + k}>
                      {k}
                    </option>
                  ))}
              </optgroup>
            </select>
          </label>
          <div className="wide hint">
            {calc ? (
              <>
                <b>
                  计假 {days} 天 · {Math.round((calc.minutes * 100) / 60) / 100} 小时
                </b>
                {calc.segment && <p>{calc.segment.label}。按开班日申请，当天限一份假单。</p>}
                {calc.off.length > 0 && (
                  <p>
                    已排休 {calc.off.length} 天，不扣额度。{calc.off.slice(0, 5).join('、')}
                    {calc.off.length > 5 ? '…' : ''}
                  </p>
                )}
                {!!calc.defaultDays && <p>{calc.defaultDays} 天没有排班，按默认班次计入。</p>}
                {!!calc.conflicts.length && (
                  <p className="fl-warn">
                    {calc.conflicts[0]} 等 {calc.conflicts.length} 天已有打卡或请假，需先核实。
                  </p>
                )}
              </>
            ) : (
              calendar.error || '正在核对排班…'
            )}
            {r.leaveId && !validAccount && !options.loading && (
              <p className="fl-warn">额度账户已更新或不可用，请重新选择假种与额度。</p>
            )}
            {options.error && (
              <p className="fl-warn">
                {options.error}{' '}
                <button type="button" className="link" onClick={options.retry}>
                  重试
                </button>
              </p>
            )}
            {validAccount ? (
              <p>
                授予 {account.allocation} 天 · 已用 {account.used} 天 · 在途 {account.pending} 天 · 可用{' '}
                {account.available} 天
              </p>
            ) : counted.length > 0 ? (
              <p>
                {counted.join('、')}须使用有效额度。
                {!manage
                  ? '请由本人或管理员发起。'
                  : options.error ||
                    (!accounts.length && !options.loading ? '未查到可用账户，请联系管理员授予。' : '')}
              </p>
            ) : null}
          </div>
        </>
      )}
      {type === '加班' && field('hours', '加班小时', 'number', true, { min: 0.01, max: 24, step: '0.01' })}
      {type === '补卡' && (
        <>
          {field('inTime', '上班时间', 'time')}
          {field('outTime', '下班时间', 'time')}
          <div className="wide hint">至少填写一次打卡。跨日夜班请选择班次开始日。</div>
        </>
      )}
      {type === '调岗' && (
        <label>
          目标部门
          <select
            required
            value={r.targetDepartment || ''}
            onChange={(ev) => patch({ targetDepartment: ev.target.value })}
          >
            <option value="">请选择</option>
            {d.departments.map((x) => (
              <option key={x.id}>{x.name}</option>
            ))}
          </select>
        </label>
      )}
      {['晋升', '调岗'].includes(type) && (
        <>
          {field('targetPosition', '目标岗位')}
          {field('targetLevel', '目标职级', 'text', type === '晋升')}
        </>
      )}
      {personnel && (
        <div className="wide hint">
          当前　{[e.department, e.position, e.level, e.status].filter(Boolean).join(' · ')}
          <br />
          {seeking
            ? '推荐申请仅用于主管核对，正式提名通过审批后才会更新任职信息。'
            : future
              ? '通过后将在 ' + r.startDate + ' 生效。'
              : '终审通过后将立即生效。'}
          {type === '离职' ? '生效时停用登录和密钥，关闭未完成事项。' : ''}
        </div>
      )}
      {type === '晋升' && (
        <PromotionEvidence
          key={r.employeeId}
          employeeId={r.employeeId}
          editable
          value={selected}
          onChange={select}
          locked={modal.row.promotionEvidence || []}
          suggested={r.suggestedPeriod}
          revision={revision}
        />
      )}
      <label className="wide">
        <span>
          申请事由 <em>*</em>
        </span>
        <textarea
          rows={3}
          maxLength={2000}
          required
          placeholder="填写事项背景、理由或交接安排"
          value={r.reason || ''}
          onChange={(ev) => patch({ reason: ev.target.value })}
        />
      </label>
      {generation > 0 && (
        <p className="hint wide" role="status">
          已保留填写内容。请核对{leave ? '假种、计假天数和' : ''}审批路径，确认后再提交。
        </p>
      )}
      <aside className={'fl-route wide' + (routeError ? ' fl-alert' : '')} aria-live="polite">
        {seeking ? (
          '推荐不直接改变岗位。主管代提后，员工和提名人都不能审批该申请。'
        ) : routeError ? (
          <>
            <AlertTriangle />
            {routeError}{' '}
            <button type="button" className="link" onClick={route.retry}>
              重试
            </button>
          </>
        ) : route.result ? (
          <>
            <CheckCircle2 />
            {route.result.routeNote}　{self ? '本人回避审批' : '代发人和申请人回避审批'}
          </>
        ) : calendar.error ? (
          '请先核对排班'
        ) : (
          '正在核对审批路径…'
        )}
      </aside>
    </Modal>
  )
}
