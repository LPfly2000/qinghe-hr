import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  Bell,
  CalendarClock,
  ChevronRight,
  ClipboardCheck,
  Clock3,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react'
import {
  actionDestination,
  findIssues,
  kindPage,
  prepareNotice,
  routeDialogue,
  scopeLabels,
} from './dialogue'
import { listRequests } from './requestTools'
import { topicOf, topicNames, requestedTopic } from '../../shared/chatTopics'
import { IssueList, Preview } from './IssueList'
import { flowLabel, displayRequestStatus } from '../../shared/workflow'
import Applications from '../mobile/Applications'
import AttendancePages from '../mobile/Attendance'
import '../mobile/detail.css'
import './panel.css'

const labels = {
  leave: '请假申请',
  correction: '补卡申请',
  overtime: '加班申请',
  punch: '上下班打卡',
  request: '核对申请',
}
const quick = (staff) =>
  staff
    ? ['昨天我缺卡了吗', '明天请一天事假', '我的申请进度', '我明天上什么班']
    : ['昨天谁漏打卡了', '处理考勤异常', '待我审批的有哪些', '我明天上什么班']

function followups(turn, staff) {
  if (turn?.suggestions?.length) return [...turn.suggestions]
  if (turn?.result?.tool === 'attendance') return ['只看缺卡', '只看迟到', '只看异常', '我的申请进度']
  if (turn?.result?.tool === 'schedule') return ['那明天呢', '那后天呢', '那下周一呢', '我的申请进度']
  if (turn?.mode === 'issues')
    return [
      '只看缺卡',
      '只看迟到',
      turn.query.handling ? '全部状态' : staff ? '只看可补卡' : '只看可提醒',
      staff ? '我的申请进度' : '待我审批的补卡',
    ]
  if (turn?.mode === 'list') return ['只看补卡', '只看请假', '只看加班', '查看全部申请']
  return quick(staff).slice(0, 3)
}

function Clarify({ turn, role, ask }) {
  const choices =
    turn.field === 'scope'
      ? Object.entries(scopeLabels)
          .filter(([k]) => role === 'admin' || k === 'mine' || (role === 'manager' && k === 'team'))
          .map(([, v]) => v)
      : ['date', 'range'].includes(turn.field)
        ? ['昨天', '今天', '近七天', '上周', '本月', '上个月']
        : turn.field === 'flag'
          ? ['缺卡', '缺上班卡', '缺下班卡', '迟到', '早退', '异常']
          : []
  return (
    <div className="qda-buttons">
      {choices.map((name) => (
        <button key={name} onClick={() => ask(name)}>
          {name}
        </button>
      ))}
    </div>
  )
}
function Answer({ value, follow }) {
  if (!value) return null
  return (
    <>
      {!!value.rows?.length && (
        <dl className="qda-facts">
          {value.rows.map(({ label, value }, i) => (
            <div key={i}>
              <dt>{label}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
      <div className="qda-buttons">
        {value.actions?.map((a, i) => (
          <button key={i} type="button" onClick={() => follow(a)}>
            {a.label}
            <ArrowUpRight size={14} />
          </button>
        ))}
      </div>
      {value.source && (
        <small className="qda-source">
          依据 · {value.source} · {value.at?.slice(0, 16)}
        </small>
      )}
    </>
  )
}
function FormStep({ step, data, api, refresh, offline, setDirty, setBackHandler, notify, move }) {
  const flow = step.page === 'punch' || step.page === 'attendance' ? AttendancePages : Applications
  const View = flow
  const [home, setHome] = useState(step.home)
  const latest = useRef(0)
  async function recheck() {
    const id = ++latest.current
    const fresh = await api('mobile/home')
    if (latest.current === id && fresh.user.employeeId === step.home.user.employeeId)
      setHome({ ...fresh, receivedAt: Date.now() })
    return fresh
  }
  useEffect(() => {
    if (data.revision !== step.revision) recheck().catch(() => {})
    return () => {
      latest.current++
    }
  }, [data.revision])
  const update = async () => {
    const res = await recheck()
    await refresh?.()
    return res
  }
  return (
    <div className="qda-form">
      <View
        {...{
          data: home,
          page: step.page,
          params: step.params,
          api,
          offline,
          setDirty,
          setBackHandler,
          go: move,
          replace: move,
          refresh: update,
          notify,
        }}
      />
    </div>
  )
}
import { History, EyeOff, BrainCircuit, SquarePen, LoaderCircle, PanelLeft, ArrowDown } from 'lucide-react'
import HistoryRail from './HistoryRail'
import MemoryDialog from './MemoryDialog'
import { useThreads } from './useThreads'
import { continuesThread, restoreRead, isSensitive, businessReceipt } from './memory'
import './room.css'

function greeting(staff) {
  return staff
    ? [
        [Clock3, '考勤核对', '昨天我缺卡了吗'],
        [CalendarClock, '发起请假', '明天请一天事假'],
        [ClipboardCheck, '办理进度', '我的申请进度'],
        [Bell, '查看班次', '我明天上什么班'],
      ]
    : [
        [Clock3, '考勤核对', '昨天谁漏打卡了'],
        [ClipboardCheck, '审核申请', '待我审批的补卡'],
        [CalendarClock, '出勤分析', '本周本部门谁迟到了'],
        [Bell, '个人事务', '我的假期还剩几天'],
      ]
}
function Welcome({ staff, name, ask, locked, temporary }) {
  return (
    <div className="qda-hello">
      <div className="qda-illustration" aria-hidden="true">
        <Sparkles size={35} strokeWidth={1.8} />
      </div>
      <h2>{name}，想办什么事？</h2>
      <p>
        {temporary
          ? '临时对话只在当前页面保留。提交业务仍会生成正式记录。'
          : '可以接着上文问，也能在手机和电脑间继续办理。'}
      </p>
      <div className="qda-examples">
        {greeting(staff).map(([Icon, title, q]) => (
          <button type="button" disabled={locked} key={q} onClick={() => ask(q)} aria-label={title + ' ' + q}>
            <span>
              <Icon size={20} />
            </span>
            <span>
              <b>{title}</b>
              <small>{q}</small>
            </span>
            <ArrowUpRight size={17} />
          </button>
        ))}
      </div>
    </div>
  )
}

const summaryOf = ({ q, answer, at }) => ({ q, answer, at })
export default function AgentPanel({
  data,
  api,
  mobile,
  offline,
  go,
  open,
  refresh,
  close,
  initial = '',
  backLabel = '返回工作台',
  desktopAllowed = true,
  setBackHandler: bindBack,
}) {
  const staff = data.user.role === 'staff'
  const [dialogue, set] = useState([]),
    [text, edit] = useState(''),
    [step, show] = useState(null)
  const [working, work] = useState(false),
    [chosen, choose] = useState([]),
    [notice, notify] = useState('')
  const [starting, boot] = useState(true),
    [sending, dispatch] = useState(''),
    [expanded, expand] = useState(false),
    [folded, fold] = useState(false)
  const [memory, viewMemory] = useState(false)
  const [writing, write] = useState(false),
    [below, more] = useState(false)
  const compact = useRef(null)
  const [narrow, shrink] = useState(() => matchMedia('(max-width: 850px)').matches)
  const field = useRef(),
    log = useRef(),
    active = useRef(),
    dirty = useRef(false),
    scenario = useRef()
  const backHandler = useRef(null),
    busy = useRef(false),
    alive = useRef(true),
    focus = useRef(),
    pop = useRef(),
    entryTitle = useRef(),
    later = useRef()
  const restoredTopics = useRef([])
  const threads = useThreads(api, () => {
    set([])
    choose([])
    scenario.current = null
    viewMemory(false)
    notify('原对话已删除或已到保留期限。')
  })
  const turn = dialogue.at(-1)
  const setDirty = useCallback((v) => {
    dirty.current = v
  }, [])
  const setHandler = useCallback((fn) => {
    backHandler.current = fn
  }, [])
  const waiting = working || writing || threads.saving || starting
  const locked = waiting || offline || threads.conflict || threads.retryable
  const title = threads.temporary ? '临时对话' : threads.current?.title || '新对话'
  function forget() {
    if (dirty.current && !window.confirm('还有未提交的内容，确定放弃并离开吗？')) return false
    dirty.current = false
    backHandler.current = null
    return true
  }
  function mayLeave() {
    if (busy.current || writing || threads.saving) return false
    if (threads.retryable && !window.confirm('有对话尚未同步，离开后不会再重试保存。确认离开吗？'))
      return false
    return forget()
  }
  function hideHistory() {
    expand(false)
    requestAnimationFrame(() => compact.current?.focus({ preventScroll: true }))
  }
  function dismiss() {
    if (mayLeave()) close()
  }
  function back() {
    if (writing) return
    if (backHandler.current) {
      backHandler.current()
      return
    }
    if (!forget()) return
    show(null)
    notify('')
    requestAnimationFrame(() => field.current?.focus({ preventScroll: true }))
  }
  pop.current = () => {
    if (memory) {
      if (!threads.saving) viewMemory(false)
      return true
    }
    if (expanded) {
      hideHistory()
      return true
    }
    if (step) {
      back()
      return true
    }
    return !mayLeave()
  }
  useLayoutEffect(() => {
    alive.current = true
    const narrowLayout = matchMedia('(max-width: 850px)')
    function resize() {
      shrink(narrowLayout.matches)
      expand(false)
    }
    const warn = (e) => {
      if (dirty.current) {
        e.preventDefault()
        e.returnValue = ''
      }
    }
    const esc = (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) return
      if (pop.current()) e.preventDefault()
    }
    narrowLayout.addEventListener('change', resize)
    window.addEventListener('beforeunload', warn)
    window.addEventListener('keydown', esc)
    bindBack?.(() => pop.current())
    return () => {
      alive.current = false
      narrowLayout.removeEventListener('change', resize)
      window.removeEventListener('beforeunload', warn)
      window.removeEventListener('keydown', esc)
      bindBack?.(null)
    }
  }, [])
  useEffect(() => {
    document.title = '问青禾 · 青禾人事'
    async function enter() {
      const recent = await threads.list()
      if (!alive.current) return
      let prior
      if (recent?.length && continuesThread(initial)) {
        prior = await restore(recent[0].id, false)
      }
      if (!alive.current) return
      boot(false)
      if (initial) void ask(initial, prior)
      else if (!mobile && !narrow) requestAnimationFrame(() => field.current?.focus({ preventScroll: true }))
    }
    void enter().catch((e) => {
      if (alive.current) {
        notify(e.message)
        boot(false)
      }
    })
  }, [])
  function measure() {
    const el = log.current
    if (el) more(el.scrollHeight - el.clientHeight - el.scrollTop > 145)
  }
  useLayoutEffect(() => {
    if (step) focus.current?.focus({ preventScroll: true })
    const region = log.current
    if (!region) return
    if (sending) region.scrollTop = region.scrollHeight
    else if (active.current) {
      const node = active.current
      const margin = Math.max(20, region.clientHeight - node.offsetHeight - 65)
      region.scrollTop = Math.max(0, node.offsetTop - margin)
    } else region.scrollTop = 0
    measure()
  }, [step, dialogue, sending, starting])
  function restart(temporary = false) {
    if (!mayLeave()) return
    restoredTopics.current = []
    threads.reset(temporary)
    set([])
    edit('')
    choose([])
    show(null)
    notify('')
    expand(false)
    scenario.current = null
    requestAnimationFrame(() =>
      mobile || narrow
        ? entryTitle.current?.focus({ preventScroll: true })
        : field.current?.focus({ preventScroll: true }),
    )
  }
  async function restore(id, interactive = true) {
    if (interactive && !mayLeave()) return
    busy.current = true
    work(true)
    notify('')
    show(null)
    expand(false)
    choose([])
    try {
      const thread = await threads.read(id)
      if (!thread || !alive.current) return
      restoredTopics.current = thread.topics || []
      if (interactive) edit('')
      const records = thread.turns.map(summaryOf)
      set(records)
      scenario.current = null
      if (!thread.context) return
      const result = await restoreRead(api, thread.context)
      if (!result || !alive.current) return
      const next = { ...result, restored: true, revision: data.revision }
      set([...records, next])
      scenario.current = next
      return next
    } catch (error) {
      if (alive.current) {
        notify('重新核对时遇到问题。' + error.message)
        void threads.list(true)
      }
    } finally {
      busy.current = false
      if (alive.current) {
        work(false)
        if (interactive) entryTitle.current?.focus({ preventScroll: true })
      }
    }
  }
  async function manage(action, subject, title) {
    if (action !== 'rename' && (action === 'clear' || subject?.id === threads.current?.id) && !forget())
      return false
    const clear = action === 'clear' || (action === 'remove' && subject?.id === threads.current?.id)
    const ok = await threads.manage(action, subject, title)
    if (ok && alive.current) {
      if (clear) {
        set([])
        show(null)
        choose([])
        edit('')
        scenario.current = null
      }
      notify(action === 'rename' ? '对话已重命名' : action === 'clear' ? '已清空对话记录' : '已删除对话')
    }
    return ok
  }
  async function forgetContext() {
    await threads.forgetContext()
    if (!alive.current) return
    scenario.current = null
    restoredTopics.current = []
    set((old) => old.filter((x) => !x.restored).map(summaryOf))
    choose([])
    notify('本次记忆已清除。对话文字和业务记录已保留。')
  }
  async function append(q, item, save = true) {
    if (!alive.current) return
    const row = { ...item, q, restored: false, revision: data.revision }
    if (
      row.mode === 'issues' ||
      row.mode === 'list' ||
      row.mode === 'clarify' ||
      (row.mode === 'answer' && row.result?.tool)
    )
      scenario.current = row
    set((old) => [
      ...old
        .filter((x) => !x.restored)
        .slice(-59)
        .map(summaryOf),
      row,
    ])
    choose([])
    if (save) await threads.append(row)
  }
  async function perform(q, task) {
    if (busy.current || !q || writing || threads.retryable || threads.conflict) return
    if (isSensitive(q)) {
      edit('')
      notify('请勿输入敏感号码、登录或交易凭证。已移除这段内容。')
      return
    }
    busy.current = true
    work(true)
    edit('')
    notify('')
    dispatch(q)
    try {
      const result = await task()
      if (!alive.current) return
      if (result?.mode === 'launch') {
        await append(q, {
          mode: 'opened',
          answer: result.answer,
          again: scenario.current?.query,
          listQuery: scenario.current?.listQuery,
        })
        await loadStep(result.page, result.params, result.requested)
      } else if (result?.mode === 'shown') return
      else if (result) await append(q, result)
      else await append(q, { mode: 'text', answer: '请补充要查的日期或换一种说法。' })
    } catch (e) {
      await append(
        q,
        { mode: 'error', answer: e.message || '暂时无法办理，请核对网络后重试。', again: turn?.query },
        false,
      )
    } finally {
      busy.current = false
      if (alive.current) {
        work(false)
        dispatch('')
      }
    }
  }
  function ask(q, prior) {
    const prev = prior || (turn?.mode === 'preview' ? turn : scenario.current || turn)
    const completed = turn?.mode === 'sent' || turn?.mode === 'receipt'
    return perform(q.trim(), async () => {
      const topic = requestedTopic(q)
      if (topic) {
        const saved = (starting ? restoredTopics.current : threads.topics).find((x) => x.topic === topic)
        if (!saved)
          return {
            mode: 'text',
            answer:
              '当前对话里还没有可恢复的' + topicNames[topic] + '查询。可以先提问，或切换到之前的历史对话。',
          }
        return restoreRead(api, saved.context)
      }
      if (threads.context.current && completed && continuesThread(q)) {
        const latest = await restoreRead(api, threads.context.current)
        return routeDialogue(api, q, latest, [], data.user.role)
      }
      return routeDialogue(api, q, prev, chosen, data.user.role)
    })
  }
  function query(params) {
    return perform('重新核对考勤记录', () => findIssues(api, params))
  }
  function list(page = turn.result.page) {
    return perform('核对申请 · 第 ' + page + ' 页', () => listRequests(api, { ...turn.listQuery, page }))
  }
  function preview(rows) {
    return perform('预览 ' + rows.length + ' 条核对提醒', () => prepareNotice(api, rows, turn.query))
  }
  function confirm(t) {
    if (t !== turn || turn.mode !== 'preview' || locked) return
    return perform('确认发送 ' + t.result.eligible + ' 条站内提醒', async () => {
      const { issuedAt, token } = t.result
      const answer = await api('dispatch/notify', { items: t.selection, issuedAt, token, confirmed: true })
      refresh?.().catch(() => {})
      return {
        mode: 'sent',
        answer:
          '已发送 ' +
          answer.count +
          ' 条考勤核对提醒。员工可以在手机消息中心查看，按实际情况提交补卡。' +
          (answer.skipped ? '另跳过 ' + answer.skipped + ' 条。' : ''),
        again: t.query,
      }
    })
  }
  async function loadStep(page, params = {}, requested = '') {
    const home = await api('mobile/home')
    if (!alive.current) return
    if (['employeeId', 'role', 'department'].some((k) => home.user[k] !== data.user[k]))
      throw Error('账号或权限有变化，请刷新后重试。')
    if (requested && home.punch.kind !== requested) {
      await append('核对打卡方向', {
        mode: 'text',
        answer:
          home.punch.reason ||
          (home.punch.kind === 'out'
            ? '已有上班记录，当前可打下班卡。'
            : '当前没有可签退的班次，请先核对上班记录。'),
      })
      return
    }
    show({ home: { ...home, receivedAt: Date.now() }, page, params, revision: data.revision })
  }
  function begin(page, params) {
    perform(labels[page] || '办理事项', async () => {
      await loadStep(page, params)
      // Opening a card is navigation. Keep the original results and selections
      // intact so Back can resume the list without adding a synthetic user turn.
      return { mode: 'shown' }
    })
  }
  const stepApi = useCallback(
    async (path, body, options) => {
      if (path !== 'mobile/action') return api(path, body, options)
      write(true)
      try {
        const response = await api(path, body, options)
        const note = businessReceipt(body.action, body.payload)
        if (note && alive.current) {
          try {
            await later.current(note)
          } catch {
            notify('业务已提交。对话记录暂未同步。')
          }
        }
        return response
      } finally {
        if (alive.current) write(false)
      }
    },
    [api],
  )
  later.current = (note) =>
    append(note.q, {
      mode: 'receipt',
      answer: note.answer,
      again: note.personal ? undefined : scenario.current?.query,
      listQuery: note.personal
        ? { scope: 'mine', page: 1, type: note.type || '', status: '' }
        : scenario.current?.listQuery,
    })
  function move(page, params = {}) {
    if (!forget()) return
    if (page === 'attendance') {
      close()
      if (mobile) go(page, params)
      else go('考勤管理', { employeeId: data.user.employeeId, date: params.date })
      return
    }
    show((old) => ({ ...old, page, params }))
  }
  function follow(item) {
    if (item.key === 'requests') return begin(kindPage[item.row?.type] || 'request', item.row)
    if (!mobile) {
      close()
      if (item.page) go(item.page, item.filter)
      else if (item.key) open(item.key, item.row)
      return
    }
    const dest =
      item.mobile ||
      (item.key === 'payroll'
        ? 'pay'
        : item.page === '审批中心' && item.filter?.queue === '待我审批'
          ? 'approvals'
          : actionDestination[item.page])
    if (!dest || (dest === 'desktop' && (data.trial || !desktopAllowed))) {
      notify('此事项请在电脑工作台打开。')
      return
    }
    close()
    if (dest === 'desktop') location.assign('/#' + encodeURIComponent(item.page))
    else go(dest, item.row || (typeof item.filter === 'object' ? item.filter : {}))
  }
  const suggested = followups(turn, staff)
  const toggleNavigation = () => (narrow ? expand((v) => !v) : fold((v) => !v))
  const previousTopic = threads.topics.find((t) => t.topic !== topicOf(threads.context.current))
  if (previousTopic) suggested.unshift('回到' + topicNames[previousTopic.topic])
  const identity =
    data.user.name + ' · ' + (staff ? '员工' : data.user.role === 'admin' ? '管理员' : data.user.department)
  return (
    <main
      className={
        'qda-panel' + (mobile ? ' qda-phone' : '') + (folded ? ' folded' : '') + (step ? ' is-editing' : '')
      }
      aria-label="问青禾 · 办事助手"
    >
      {(!folded || narrow) && (
        <HistoryRail
          {...{
            threads,
            open: expanded,
            close: hideHistory,
            back: dismiss,
            backLabel,
            load: restore,
            reset: restart,
            manage,
            locked: waiting,
            today: data.today,
          }}
        />
      )}
      <div className="qda-room" inert={expanded && narrow ? true : undefined}>
        <header className="qda-top">
          <button
            type="button"
            className="qda-back"
            onClick={dismiss}
            aria-label={backLabel}
            title={backLabel}
            disabled={waiting}
          >
            <ArrowLeft size={20} />
          </button>
          <button
            type="button"
            aria-label={narrow ? '对话历史' : folded ? '展开对话列表' : '收起对话列表'}
            className="qda-rail-toggle"
            title="对话历史"
            ref={compact}
            onClick={toggleNavigation}
          >
            {narrow ? <History size={20} /> : <PanelLeft size={18} />}
          </button>
          <div className="qda-thread-title">
            <h1 ref={entryTitle} tabIndex={-1} title={title}>
              {title}
            </h1>
            <small>
              {threads.temporary
                ? '本页临时对话'
                : threads.current?.count
                  ? threads.current.count + ' 轮对话'
                  : '问青禾 · 本地办事助手'}
            </small>
          </div>
          <button
            className="qda-memory-open"
            type="button"
            aria-label="对话记忆"
            title="查看或清除本次记忆"
            aria-haspopup="dialog"
            disabled={waiting || !!step}
            onClick={() => viewMemory(true)}
          >
            <BrainCircuit size={18} />
            <span>对话记忆</span>
            {!!threads.context.current && <i />}
          </button>
          <div className="qda-top-meta">
            <span className="qda-sync">
              {threads.temporary ? (
                <>
                  <EyeOff size={14} />
                  临时
                </>
              ) : threads.retryable || threads.conflict ? (
                '待同步'
              ) : offline ? (
                '离线'
              ) : threads.saving ? (
                '保存中…'
              ) : threads.current ? (
                '已同步'
              ) : (
                '自动保存'
              )}
            </span>
            <span className="qda-identity" title={identity}>
              {identity}
            </span>
          </div>
          <button
            type="button"
            title="新建对话"
            aria-label="新建对话"
            className="qda-top-new"
            onClick={() => restart()}
            disabled={waiting}
          >
            <SquarePen size={19} />
          </button>
        </header>
        {memory && (
          <MemoryDialog
            threads={threads}
            close={() => viewMemory(false)}
            ask={ask}
            clear={forgetContext}
            locked={locked}
          />
        )}
        {(threads.warning || threads.conflict) && (
          <div className="qda-banner" role="alert">
            <span>{threads.warning || '这条对话已在其他设备更新。请载入最新记录后继续。'}</span>
            {threads.retryable && (
              <button type="button" disabled={waiting || offline} onClick={threads.retry}>
                重试同步
              </button>
            )}
            {threads.conflict && threads.current && (
              <button type="button" disabled={waiting || offline} onClick={() => restore(threads.current.id)}>
                加载最新
              </button>
            )}
            {!threads.conflict && !threads.retryable && (
              <button type="button" onClick={threads.forgetWarning}>
                知道了
              </button>
            )}
          </div>
        )}
        {notice && (
          <div className="qda-notice" role="status">
            <span>{notice}</span>
            <button aria-label="关闭提示" onClick={() => notify('')}>
              <X size={16} />
            </button>
          </div>
        )}
        <div className="qda-split">
          <div className="qda-inner" inert={step ? true : undefined}>
            <div
              className="qda-log"
              ref={log}
              role="region"
              aria-label="对话记录"
              tabIndex={0}
              onScroll={measure}
            >
              <div className="qda-area">
                {!starting && !dialogue.length && !sending && (
                  <Welcome {...{ staff, name: data.user.name, ask, locked, temporary: threads.temporary }} />
                )}
                {dialogue.map((entry, i) => {
                  const last = i === dialogue.length - 1
                  return (
                    <div key={i} ref={last ? active : null} className="qda-turn">
                      {entry.restored ? (
                        <div className="qda-restored">
                          <RefreshCw size={13} />
                          已按当前权限重新核对 · 以下为最新结果
                        </div>
                      ) : (
                        <p className="qda-user">{entry.q}</p>
                      )}
                      <div className="qda-by">
                        <span className="qda-bot">
                          <Sparkles size={14} />
                        </span>
                        青禾助手{entry.at && <time>{entry.at.slice(5, 16)}</time>}
                      </div>
                      <div className={'qda-message' + (entry.mode === 'error' ? ' qda-problem' : '')}>
                        {entry.result?.title && <h3>{entry.result.title}</h3>}
                        <p aria-live={last ? 'polite' : 'off'}>{entry.answer}</p>
                        {last && !working && (
                          <>
                            {turn.mode === 'issues' && (
                              <IssueList {...{ turn, chosen, choose, query, preview, begin, locked }} />
                            )}
                            {turn.mode === 'preview' && <Preview {...{ turn, confirm, query, locked }} />}
                            {turn.mode === 'clarify' && (
                              <Clarify turn={turn} role={data.user.role} ask={ask} />
                            )}
                            {turn.mode === 'answer' && <Answer value={turn.result} follow={follow} />}
                            {turn.mode === 'list' && (
                              <>
                                <div className="qda-results">
                                  {turn.result.items.map((row) => (
                                    <button
                                      type="button"
                                      className="qda-case qda-approval"
                                      key={row.id}
                                      disabled={locked}
                                      onClick={() => begin('request', { id: row.id })}
                                    >
                                      <header>
                                        <strong>
                                          {row.name} · {row.type}
                                        </strong>
                                        <b>{displayRequestStatus(row)}</b>
                                      </header>
                                      <p>{flowLabel(row)}</p>
                                      <ChevronRight size={16} />
                                    </button>
                                  ))}
                                </div>
                                <div className="qda-pages">
                                  {(turn.result.page > 1 || turn.result.total > turn.result.pageSize) && (
                                    <>
                                      <button
                                        type="button"
                                        disabled={locked || turn.result.page <= 1}
                                        onClick={() => list(turn.result.page - 1)}
                                      >
                                        上一页
                                      </button>
                                      <span>
                                        {turn.result.page} /{' '}
                                        {Math.max(
                                          turn.result.page,
                                          Math.ceil(turn.result.total / turn.result.pageSize),
                                        )}
                                      </span>
                                      <button
                                        type="button"
                                        disabled={
                                          locked ||
                                          turn.result.page * turn.result.pageSize >= turn.result.total
                                        }
                                        onClick={() => list(turn.result.page + 1)}
                                      >
                                        下一页
                                      </button>
                                    </>
                                  )}
                                  <button type="button" disabled={locked} onClick={() => list()}>
                                    重新查询
                                  </button>
                                </div>
                                <Answer value={{ actions: turn.actions }} follow={follow} />
                              </>
                            )}
                            {turn.again && (
                              <button
                                className="qda-link"
                                type="button"
                                disabled={locked}
                                onClick={() => query(turn.again)}
                              >
                                <RefreshCw size={14} />
                                查看最新考勤
                              </button>
                            )}
                            {turn.mode === 'protected' && (
                              <div className="qda-buttons">
                                <button onClick={() => ask('我的申请进度')}>我的申请</button>
                                {!staff && (
                                  <button onClick={() => ask('待我审批的有哪些')}>逐笔核对待审</button>
                                )}
                              </div>
                            )}
                            {turn.revision !== data.revision &&
                              ['list', 'answer', 'issues'].includes(turn.mode) && (
                                <button
                                  className="qda-link"
                                  type="button"
                                  disabled={locked}
                                  onClick={() =>
                                    turn.query
                                      ? query(turn.query)
                                      : turn.listQuery
                                        ? list()
                                        : ask(turn.readQuestion || turn.q)
                                  }
                                >
                                  <RefreshCw size={14} />
                                  数据已变化，重新核对
                                </button>
                              )}
                            {['receipt', 'opened'].includes(turn.mode) && turn.listQuery && (
                              <button
                                className="qda-link"
                                disabled={locked}
                                onClick={() => list(turn.listQuery.page)}
                              >
                                <RefreshCw size={14} />
                                查看最新申请
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  )
                })}
                {sending && sending !== turn?.q && <p className="qda-user">{sending}</p>}
                {(working || starting) && (
                  <p className="qda-wait" role="status">
                    <LoaderCircle size={17} />
                    {starting ? '正在读取对话…' : '正在核对…'}
                  </p>
                )}
              </div>
            </div>
            {below && (
              <button
                aria-label="回到最新消息"
                type="button"
                className="qda-bottom"
                onClick={() => log.current.scrollTo({ top: log.current.scrollHeight })}
              >
                <ArrowDown size={18} />
              </button>
            )}
            <div className="qda-compose">
              <div className="qda-area">
                {!!dialogue.length && (
                  <div className="qda-suggest" aria-label="继续提问">
                    {suggested.map((q) => (
                      <button type="button" disabled={locked} key={q} onClick={() => ask(q)}>
                        {q}
                      </button>
                    ))}
                  </div>
                )}
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    if (!locked) ask(text)
                  }}
                >
                  <input
                    ref={field}
                    autoComplete="off"
                    aria-label="输入办事需求"
                    disabled={starting}
                    placeholder={
                      turn?.mode === 'clarify'
                        ? '继续补充信息…'
                        : dialogue.length
                          ? '接着问，或交代下一件事…'
                          : '输入你想了解或办理的事项…'
                    }
                    maxLength={140}
                    value={text}
                    onChange={(e) => edit(e.target.value)}
                  />
                  <button type="submit" aria-label="发送消息" disabled={locked || !text.trim()}>
                    <ArrowUp size={21} />
                  </button>
                </form>
                <small>
                  <ShieldCheck size={13} />
                  {offline
                    ? '网络已断开，请恢复连接后再办理'
                    : threads.temporary
                      ? '关闭页面后不保留对话 · 业务提交仍生效'
                      : '仅本人可见 · 业务操作需确认 · 请勿输入敏感号码或密码'}
                </small>
              </div>
            </div>
          </div>
          {!!step && (
            <section className="qda-task" aria-label="办理事项">
              <header className="qda-head">
                <button
                  type="button"
                  aria-label="返回对话"
                  title="返回对话"
                  disabled={writing}
                  onClick={back}
                >
                  <ArrowLeft />
                </button>
                <div>
                  <h2 aria-level={narrow ? 1 : 2} ref={focus} tabIndex="-1">
                    {labels[step.page]}
                  </h2>
                  <p>{data.user.name} · 核对后办理</p>
                </div>
              </header>
              <div className="qda-task-body" role="region" aria-label="核对办理信息" tabIndex={0}>
                <FormStep
                  key={step.page + (step.params.id || '')}
                  {...{
                    step,
                    api: stepApi,
                    data,
                    refresh,
                    offline,
                    setDirty,
                    setBackHandler: setHandler,
                    notify,
                    move,
                  }}
                />
              </div>
            </section>
          )}
        </div>
      </div>
    </main>
  )
}
