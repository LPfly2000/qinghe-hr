import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  BookOpen,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  CheckCircle2,
  ClipboardList,
  Headphones,
  Plus,
  RefreshCw,
  Search,
  ShieldCheck,
  Type,
} from 'lucide-react'
import { prompts, scales, privacy } from '../../shared/surveys'
import { useRead } from './blocks'
import './community.css'

const topics = ['在职证明', '资料核对', '工资疑问', '合同咨询', '社保福利', '其他服务']
const pageSize = 10
const stamp = (v) => v?.slice(0, 16)
const encode = (value) => {
  // maxLength can split an emoji in half on some mobile keyboards.
  const text = String(value)
  return encodeURIComponent(text.toWellFormed ? text.toWellFormed() : text.replace(/[\uD800-\uDFFF]$/u, ''))
}
const heading = { policies: '我的制度', surveys: '收到的邀请', support: '我的工单' }
const icons = { policies: BookOpen, surveys: ClipboardList, support: Headphones }
const subtitle = {
  policies: '仅列出当前适用于你的生效版本。',
  surveys: '仅显示你收到的邀请。参加调研完全自愿。',
  support: '向人事提问，在这里跟进答复和补充说明。',
}

function Tag({ children }) {
  const tint = /已签阅|已提交|已答复|已落实/.test(children) ? 'ok' : /待|处理中/.test(children) ? 'wait' : ''
  return <span className={'cm-tag cm-' + tint}>{children}</span>
}
function Feedback({ text, retry, label = '重新加载' }) {
  return (
    <div className="cm-error" role="alert">
      <span>{text}</span>
      {retry && (
        <button type="button" onClick={retry}>
          <RefreshCw size={15} />
          {label}
        </button>
      )}
    </div>
  )
}
function Loading({ r, children }) {
  if (r.error) return <Feedback text={r.error} retry={r.retry} />
  return r.value ? (
    children(r.value)
  ) : (
    <p role="status" className="cm-waiting">
      正在读取…
    </p>
  )
}
function Success({ children }) {
  return (
    <div role="status" className="cm-success">
      <CheckCircle2 size={19} />
      <span>{children}</span>
    </div>
  )
}

// Never replay a write after a timeout. A fresh read must settle the status first.
function useCommand({ api, offline, notify, setDirty, refresh }, check) {
  const sending = useRef(false),
    mounted = useRef(true)
  const [busy, wait] = useState(false),
    [problem, fail] = useState(null)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  async function send(path, body, success) {
    if (sending.current || offline || problem?.uncertain) return
    sending.current = true
    wait(true)
    fail(null)
    try {
      const result = await api(path, body)
      if (!mounted.current) return
      setDirty(false)
      success(result)
      refresh().catch(() => {
        if (mounted.current) notify('已保存，请恢复网络后刷新查看。')
      })
    } catch (e) {
      if (mounted.current)
        fail({
          text: e.message,
          uncertain: !e.status || e.status >= 500 || e.status === 409 || e.status === 200 || e.status === 404,
        })
    } finally {
      sending.current = false
      if (mounted.current) wait(false)
    }
  }
  return {
    busy,
    uncertain: !!problem?.uncertain,
    blocked: busy || offline || !!problem?.uncertain,
    send,
    error: problem && (
      <Feedback
        text={problem.text}
        retry={
          problem.uncertain && !offline
            ? () => {
                if (check() !== false) fail(null)
              }
            : null
        }
        label="核对状态"
      />
    ),
  }
}

function PolicyText({ content }) {
  const [text, search] = useState(''),
    [at, move] = useState(0),
    [large, resize] = useState(false)
  const [finding, toggle] = useState(false)
  const q = text.trim()
  const pieces = q ? content.split(q) : [content]
  const n = pieces.length - 1
  const article = useRef(null),
    field = useRef(null)
  function find(i) {
    if (!n) return
    const next = (i + n) % n
    move(next)
    article.current?.querySelectorAll('mark')[next]?.scrollIntoView({ block: 'center' })
  }
  return (
    <>
      <div className="cm-reader-toolbar">
        <button type="button" aria-pressed={large} onClick={() => resize(!large)}>
          <Type size={17} />
          大字阅读
        </button>
        <button
          type="button"
          aria-expanded={finding}
          onClick={() => {
            toggle(!finding)
            search('')
            move(0)
            if (!finding) requestAnimationFrame(() => field.current?.focus())
          }}
        >
          <Search size={17} />
          查找正文
        </button>
      </div>
      {finding && (
        <div className="cm-find">
          <input
            type="search"
            aria-label="查找正文关键词"
            ref={field}
            value={text}
            maxLength={60}
            placeholder="查找关键词"
            onChange={(e) => {
              search(e.target.value)
              move(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                find(at)
              }
            }}
          />
          <span role="status">{n ? at + 1 + '/' + n : q ? '无结果' : ''}</span>
          <button type="button" disabled={!n} aria-label="上一处" onClick={() => find(at - 1)}>
            <ChevronUp size={17} />
          </button>
          <button type="button" disabled={!n} aria-label="下一处" onClick={() => find(at + 1)}>
            <ChevronDown size={17} />
          </button>
        </div>
      )}
      <div className={'cm-policy-text' + (large ? ' cm-large' : '')} ref={article}>
        {pieces.map((part, i) => (
          <React.Fragment key={i}>
            {i > 0 && <mark className={at === i - 1 ? 'cm-current' : ''}>{q}</mark>}
            {part}
          </React.Fragment>
        ))}
      </div>
    </>
  )
}

function Policy({ doc, r, props }) {
  const [checked, confirm] = useState(false)
  const [stampAt, ack] = useState('')
  const sent = doc.acknowledgedAt || stampAt
  const cmd = useCommand(props, () => {
    confirm(false)
    props.setDirty(false)
    r.retry()
  })
  useEffect(() => {
    if (sent) props.setDirty(false)
  }, [sent, props.setDirty])
  if (!doc.mine || doc.state !== '生效中') return <Feedback text="该版本当前不可签阅，请返回核对最新制度。" />
  return (
    <article className="cm-card">
      <div className="cm-line">
        <span>
          {doc.category} · 第 {doc.edition} 版
        </span>
        <Tag>{sent ? '已签阅' : '待签阅'}</Tag>
      </div>
      <h2>{doc.title}</h2>
      <p className="cm-note">
        {doc.scopeLabel} · {doc.effectiveOn} 生效{doc.expiresOn ? ' · 有效至 ' + doc.expiresOn : ''}
      </p>
      {doc.summary && <p className="cm-summary">{doc.summary}</p>}
      <PolicyText content={doc.content} />
      <div className="cm-tail">
        {sent ? (
          <Success>
            已于 {stamp(sent)} 确认阅读第 {doc.edition} 版
          </Success>
        ) : (
          <>
            <label className="cm-consent">
              <input
                type="checkbox"
                checked={checked}
                disabled={cmd.blocked || r.loading}
                onChange={(e) => {
                  confirm(e.target.checked)
                  props.setDirty(e.target.checked)
                }}
              />
              我已阅读第 {doc.edition} 版全文
            </label>
            <p className="cm-note">签阅会记录本人和确认时间，仅作为阅读回执。</p>
            {cmd.error}
            <button
              type="button"
              className="cm-primary"
              disabled={!checked || r.loading || cmd.blocked}
              onClick={() =>
                cmd.send(
                  'policies/acknowledge',
                  { id: doc.id, version: doc.version, confirmed: true },
                  (res) => ack(res.acknowledgedAt),
                )
              }
            >
              {cmd.busy ? '正在确认…' : '确认签阅'}
            </button>
          </>
        )}
      </div>
    </article>
  )
}

function Survey({ row: x, r, props }) {
  const [answers, choose] = useState({}),
    [sent, finish] = useState(false)
  const filled = Object.keys(answers).length
  const answered = sent || x.answered
  const open = x.canAnswer && !answered
  const cmd = useCommand(props, r.retry)
  useEffect(() => {
    if (!open) {
      choose({})
      props.setDirty(false)
    }
  }, [open, props.setDirty])
  const history = x.updates || []
  function submit(e) {
    e.preventDefault()
    if (!open || filled !== x.items.length || r.loading) return
    cmd.send('surveys/answer', { id: x.id, values: x.items.map((k) => answers[k]) }, () => {
      choose({})
      finish(true)
      window.scrollTo(0, 0)
    })
  }
  if (!x.mine) return <Feedback text="未收到本次调研邀请。" />
  return (
    <>
      <header className="cm-card">
        <div className="cm-line">
          <span>
            {x.scope} · {x.size} 题
          </span>
          <Tag>{answered ? '已提交' : open ? '待填写' : x.status}</Tag>
        </div>
        <h2>{x.title}</h2>
        <p className="cm-note">
          {x.closed ? '提前结束于 ' + stamp(x.closed) : x.deadline + ' 当天结束时截止'}
        </p>
        {open ? (
          <div className="cm-privacy">
            <ShieldCheck size={19} />
            <p>{privacy}</p>
          </div>
        ) : answered ? (
          <Success>调研已提交。系统不提供个人答案，提交后无法修改。</Success>
        ) : (
          <p className="cm-note">本次调研已结束，未参与。</p>
        )}
      </header>
      {open ? (
        <form className="cm-questionnaire" autoComplete="off" onSubmit={submit}>
          <div className="cm-progress">
            <progress aria-label="填写进度" value={filled} max={x.items.length} />
            <span>
              已答 {filled} / {x.items.length}
            </span>
          </div>
          {x.items.map((key, i) => (
            <fieldset key={key} className="cm-card" disabled={cmd.blocked || r.loading}>
              <legend>
                <small>
                  {i + 1} · {prompts[key][0]}
                </small>
                {prompts[key][1]}
              </legend>
              <div className="cm-answers">
                {[1, 2, 3, 4, 5, 0].map((v) => (
                  <label key={v}>
                    <input
                      type="radio"
                      name={key}
                      value={v}
                      checked={answers[key] === v}
                      onChange={() => {
                        choose((old) => ({ ...old, [key]: v }))
                        props.setDirty(true)
                      }}
                    />
                    <span>{scales[v]}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
          {cmd.error}
          <p className="cm-note">
            {filled === x.items.length
              ? '请核对选择，提交后无法修改。'
              : '还有 ' + (x.items.length - filled) + ' 题未选择，可以选择“不便回答”。'}
          </p>
          <button
            type="submit"
            className="cm-primary"
            disabled={cmd.blocked || filled !== x.items.length || r.loading}
          >
            {cmd.busy ? '正在提交…' : '提交调研'}
          </button>
        </form>
      ) : (
        <>
          {!!(x.action || history.length) && (
            <section className="cm-card">
              <div className="cm-line">
                <h2>改进进度</h2>
                <Tag>{x.followup}</Tag>
              </div>
              {x.action && <p className="cm-break">{x.action}</p>}
              {x.due && <p className="cm-note">预计完成 {x.due}</p>}
              <ol className="cm-history">
                {history.map((item, i) => (
                  <li key={i}>
                    <b>{item.kind}</b>
                    <time>{stamp(item.stamp)}</time>
                    <p>{item.note}</p>
                  </li>
                ))}
              </ol>
            </section>
          )}
          <details className="cm-card cm-review">
            <summary>查看调研题目</summary>
            {x.items.map((k, i) => (
              <p key={k}>
                {i + 1}. {prompts[k][1]}
              </p>
            ))}
          </details>
        </>
      )}
    </>
  )
}

export default function Community(props) {
  const { page, params = {}, setBackHandler, setDirty, data, api } = props
  const [selected, select] = useState(() =>
    params.id
      ? { id: params.id, direct: true }
      : page === 'support' && topics.includes(params.topic)
        ? { create: true, direct: true }
        : null,
  )
  const [query, filter] = useState({ q: '', pending: false, index: 1 })
  const [epoch, bump] = useState(0)
  const trigger = useRef(null),
    position = useRef(0)
  const top = useRef(null)
  const [debounced, settle] = useState('')
  useEffect(() => {
    const t = setTimeout(() => settle(query.q.trim()), 180)
    return () => clearTimeout(t)
  }, [query.q])
  const policy = page === 'policies',
    support = page === 'support'
  const url = policy
    ? 'policies?mine=1&view=' + (query.pending ? 'pending' : 'library') + '&q=' + encode(debounced)
    : support
      ? 'service/inbox?kind=request&pending=' + (query.pending ? '1' : '0') + '&search=' + encode(debounced)
      : 'surveys?mine=1'
  const request = useRead(
    api,
    selected?.direct && selected.id
      ? null
      : url + (page === 'surveys' ? '' : '&pageSize=' + pageSize + '&page=' + query.index),
    String(data.revision) + ':' + epoch,
  )
  useEffect(() => {
    if (!request.value || query.index === 1 || selected) return
    const n = policy
      ? request.value.total
      : support
        ? request.value.count
        : request.value.rows.filter((x) => x.mine && (!query.pending || x.canAnswer)).length
    const last = Math.max(1, Math.ceil(n / pageSize))
    if (query.index > last) filter((o) => ({ ...o, index: last }))
  }, [request.value, query.index, selected, policy, support, query.pending])
  function open(item) {
    trigger.current = document.activeElement
    position.current = window.scrollY
    select(item)
    window.scrollTo(0, 0)
  }
  useLayoutEffect(() => {
    if (!selected) return
    top.current?.focus({ preventScroll: true })
    if (!selected.direct)
      setBackHandler(() => {
        select(null)
        setDirty(false)
        bump((x) => x + 1)
        requestAnimationFrame(() => {
          window.scrollTo(0, position.current)
          if (trigger.current?.isConnected) trigger.current.focus({ preventScroll: true })
          else document.getElementById('mobile-content')?.focus({ preventScroll: true })
        })
      })
    return () => {
      setBackHandler(null)
      setDirty(false)
    }
  }, [selected, setBackHandler, setDirty])
  const set = (p) => filter((o) => ({ ...o, index: 1, ...p }))
  const Icon = icons[page]
  return (
    <div className="cm-page">
      <div hidden={!!selected}>
        <section className="cm-card cm-intro">
          <div className="cm-line">
            <h2>
              <Icon size={20} />
              {heading[page]}
            </h2>
            {support && (
              <button
                type="button"
                className="cm-new"
                disabled={props.offline || !request.value?.canSubmit}
                onClick={() => open({ create: true })}
              >
                <Plus size={17} />
                新建工单
              </button>
            )}
          </div>
          <p className="cm-note">
            {request.value?.canSubmit === false
              ? '需要其他在职管理员受理，请联系企业管理员配置账号。'
              : subtitle[page]}
          </p>
          {page !== 'surveys' && (
            <label className="cm-search">
              <Search size={18} />
              <input
                type="search"
                aria-label={policy ? '搜索制度' : '搜索工单'}
                value={query.q}
                maxLength={80}
                placeholder={policy ? '搜索标题、分类或摘要' : '按工单标题搜索'}
                onChange={(e) => set({ q: e.target.value })}
              />
            </label>
          )}
        </section>
        <div className="cm-tabs" role="group" aria-label="查看范围">
          {[false, true].map((p) => (
            <button
              type="button"
              key={String(p)}
              aria-pressed={query.pending === p}
              onClick={() => set({ pending: p })}
            >
              {p ? (policy ? '待签阅' : support ? '办理中' : '待填写') : '全部'}
            </button>
          ))}
        </div>
        <Loading r={request}>
          {(res) => {
            const rows = policy
              ? res.items
              : support
                ? res.rows
                : res.rows
                    .filter((x) => x.mine && (!query.pending || x.canAnswer))
                    .sort((a, b) => Number(b.canAnswer) - Number(a.canAnswer))
            const total = policy ? res.total : support ? res.count : rows.length
            const last = Math.max(1, Math.ceil(total / pageSize))
            const shown =
              page === 'surveys' ? rows.slice((query.index - 1) * pageSize, query.index * pageSize) : rows
            const jump = (i) => {
              set({ index: i })
              window.scrollTo(0, 0)
            }
            return (
              <>
                {shown.map((x) => (
                  <button
                    type="button"
                    key={x.id}
                    className="cm-card cm-list-entry"
                    onClick={() => open({ id: x.id })}
                  >
                    <span className="cm-line">
                      <b>{x.title}</b>
                      <Tag>
                        {policy
                          ? x.acknowledgedAt
                            ? '已签阅'
                            : '待签阅'
                          : support
                            ? x.status
                            : x.answered
                              ? '已提交'
                              : x.canAnswer
                                ? '待填写'
                                : x.status}
                      </Tag>
                    </span>
                    <span className="cm-line">
                      <small>
                        {policy
                          ? x.category + ' · 第 ' + x.edition + ' 版 · ' + x.effectiveOn + ' 生效'
                          : support
                            ? '更新于 ' + stamp(x.updated)
                            : x.scope + ' · ' + x.size + ' 题 · ' + x.deadline + ' 截止'}
                      </small>
                      <ChevronRight size={17} />
                    </span>
                    {policy && x.summary && <span className="cm-excerpt">{x.summary}</span>}
                  </button>
                ))}
                {!shown.length && (
                  <p className="cm-waiting" role="status">
                    {query.q
                      ? '未找到匹配的记录'
                      : query.pending
                        ? '暂无待办事项'
                        : policy
                          ? '暂无适用于你的制度'
                          : support
                            ? '还没有工单，可新建工单向人事提问。'
                            : '暂未收到调研邀请'}
                  </p>
                )}
                {(last > 1 || query.index > 1) && (
                  <nav className="cm-pager" aria-label="列表分页">
                    <button type="button" disabled={query.index === 1} onClick={() => jump(query.index - 1)}>
                      上一页
                    </button>
                    <span>
                      {query.index} / {last} 页
                    </span>
                    <button
                      type="button"
                      disabled={query.index >= last}
                      onClick={() => jump(query.index + 1)}
                    >
                      下一页
                    </button>
                  </nav>
                )}
              </>
            )
          }}
        </Loading>
      </div>
      {selected && (
        <div ref={top} tabIndex="-1" className="cm-item">
          {selected.create ? (
            <NewTicket
              props={props}
              saved={(id) => {
                select({ id, direct: selected.direct, created: true })
                bump((x) => x + 1)
                window.scrollTo(0, 0)
              }}
            />
          ) : (
            <Detail key={selected.id} props={props} id={selected.id} created={selected.created} />
          )}
        </div>
      )}
    </div>
  )
}
// Preserve an unsent note during a transient refresh failure. Discard the previous
// item on an access change. Never persist drafts, receipt texts or survey answers.
function useItem(api, path, revision) {
  const [state, set] = useState({ loading: true })
  const [attempt, next] = useState(0)
  useEffect(() => {
    let active = true
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), 22000)
    set((old) => ({ ...old, error: '', loading: true }))
    api(path, undefined, { signal: ctrl.signal })
      .then((value) => {
        if (active) set({ value, loading: false })
      })
      .catch((e) => {
        if (!active) return
        const keep = !e.status || e.status >= 500
        set((old) => ({
          value: keep ? old.value : null,
          error: e.name === 'AbortError' ? '连接超时，请检查网络。' : e.message,
          loading: false,
        }))
      })
      .finally(() => clearTimeout(timer))
    return () => {
      active = false
      clearTimeout(timer)
      ctrl.abort()
    }
  }, [api, path, revision, attempt])
  return {
    ...state,
    loading: state.loading || !!state.error,
    retry: () => {
      set((old) => ({ ...old, loading: true }))
      next((x) => x + 1)
    },
  }
}
function Detail({ props, id, created }) {
  const { page, api } = props
  const path =
    (page === 'support' ? 'service/item?kind=request' : page + '/detail?mine=1') + '&id=' + encode(id)
  const r = useItem(api, path, page === 'support' ? '' : props.data.revision)
  const value = r.value
  useEffect(() => {
    if (r.error && !value) props.setDirty(false)
  }, [r.error, value, props.setDirty])
  return (
    <>
      {r.error && (!value || page !== 'support') && <Feedback text={r.error} retry={r.retry} />}
      {!value && !r.error && (
        <p className="cm-waiting" role="status">
          正在读取…
        </p>
      )}
      {value &&
        (page === 'policies' ? (
          <Policy doc={value.item} r={r} props={props} />
        ) : page === 'surveys' ? (
          <Survey row={value} r={r} props={props} />
        ) : (
          <Ticket x={value} props={props} r={r} created={created} />
        ))}
    </>
  )
}

function MessageField({ label, value, onChange, disabled }) {
  return (
    <label className="cm-label">
      {label}
      <textarea
        aria-label={label}
        maxLength={800}
        rows={5}
        autoComplete="off"
        value={value}
        placeholder="说明要办理的事和希望得到的帮助"
        required
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      />
      <small>
        请勿填写密码、身份证号或银行账号。<span className="cm-count">{value.length} / 800</span>
      </small>
    </label>
  )
}
function NewTicket({ props, saved }) {
  const start = topics.includes(props.params?.topic) ? props.params.topic : topics[0]
  const [topic, pick] = useState(start),
    [body, write] = useState('')
  const cmd = useCommand(props, () => {
    // Even cancelling the leave confirmation must not re-enable an unverified write.
    if (props.params?.topic) props.replace('support')
    else props.back()
    return false
  })
  function submit(e) {
    e.preventDefault()
    if (!body.trim()) return
    cmd.send('service', { action: 'ticket', title: topic, message: body.trim() }, (res) => saved(res.id))
  }
  return (
    <form className="cm-card cm-form" autoComplete="off" onSubmit={submit}>
      <h2>新建工单</h2>
      <p className="cm-note">使用本人的账号提交，受理人员可以看到你的姓名和工号。</p>
      <label className="cm-label">
        服务类别
        <select
          value={topic}
          disabled={cmd.blocked}
          onChange={(e) => {
            pick(e.target.value)
            props.setDirty(!!body || e.target.value !== start)
          }}
        >
          {topics.map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select>
      </label>
      <MessageField
        label="问题描述"
        value={body}
        disabled={cmd.busy || cmd.uncertain}
        onChange={(v) => {
          write(v)
          props.setDirty(!!v || topic !== start)
        }}
      />
      {cmd.error}
      <button type="submit" disabled={!body.trim() || cmd.blocked} className="cm-primary">
        {cmd.busy ? '提交中…' : '提交工单'}
      </button>
    </form>
  )
}

function Certificate({ raw }) {
  let x
  try {
    x = JSON.parse(raw)
  } catch {
    return <p>样稿暂时无法显示</p>
  }
  return (
    <details className="cm-preview">
      <summary>查看在职证明样稿</summary>
      <p>
        兹证明 {x.name} 自 {x.hireDate} 起在 {x.company} 工作，所在部门为 {x.department}，岗位为 {x.position}
        。
      </p>
      <p>
        {x.company} · {x.date}
      </p>
      <strong>未经签章，仅供核对。正式证明请向人事部门领取。</strong>
    </details>
  )
}
function Ticket({ x, props, r, created }) {
  const [receipt, showReceipt] = useState('')
  const [body, write] = useState('')
  const [closing, confirm] = useState(false)
  const attempt = useRef(null)
  const cmd = useCommand(props, () => {
    confirm(false)
    r.retry()
  })
  const open = x.status !== '已关闭'
  // If the response was lost, a later read may show that this exact note was accepted.
  // A different update (e.g. an HR reply) must leave the unsent text intact.
  useEffect(() => {
    const last = attempt.current
    if (!last || last.version === x.version) return
    attempt.current = null
    if (
      body.trim() === last.message &&
      x.events.slice(last.count).some((e) => e.action === '补充工单说明' && e.message === last.message)
    ) {
      write('')
      props.setDirty(false)
      showReceipt('已核对，这条说明已记录。')
    }
  }, [x.version, x.events, body, props.setDirty])
  useEffect(() => {
    if (!open) {
      write('')
      props.setDirty(false)
    }
  }, [open, props.setDirty])
  if (!x.own || x.kind !== 'request' || x.employeeId !== props.data.user.employeeId)
    return <Feedback text="仅能查看本人的服务工单。" />
  const send = (action) => {
    if (cmd.blocked || r.loading || !open || (action === 'ask' && !body.trim())) return
    if (action === 'ask')
      attempt.current = { message: body.trim(), count: x.events.length, version: x.version }
    cmd.send(
      'service',
      { id: x.id, version: x.version, action, ...(action === 'ask' ? { message: body.trim() } : {}) },
      () => {
        attempt.current = null
        if (action === 'ask') showReceipt('已补充说明。')
        confirm(false)
        write('')
        r.retry()
      },
    )
  }
  return (
    <>
      <section className="cm-card">
        <div className="cm-line">
          <h2>{x.title}</h2>
          <Tag>{x.status}</Tag>
        </div>
        <p className="cm-note">最近更新于 {stamp(x.updated)}</p>
        <p className="cm-summary">{x.detail}</p>
        {created && open && x.events.length === 1 && <Success>工单已提交，可在这里跟进答复。</Success>}
      </section>
      <section className="cm-card">
        <div className="cm-line">
          <h2>办理记录</h2>
          <button
            type="button"
            className="cm-link"
            disabled={cmd.busy || cmd.uncertain || r.loading || props.offline}
            onClick={r.retry}
          >
            <RefreshCw size={15} />
            刷新
          </button>
        </div>
        <ol className="cm-history">
          {x.events.map((e, i) => (
            <li key={i}>
              <b>{e.action}</b>
              <time>{stamp(e.created)}</time>
              <small>{e.actor}</small>
              {e.message && <p>{e.message}</p>}
              {e.draft && <Certificate raw={e.draft} />}
            </li>
          ))}
        </ol>
        {!x.events.length && <p className="cm-note">暂无办理记录</p>}
        {x.reply && !x.events.some((e) => e.message === x.reply) && (
          <p className="cm-summary">人事答复 · {x.reply}</p>
        )}
      </section>
      {r.error && <Feedback text={r.error} retry={r.retry} />}
      {open ? (
        <section className="cm-card cm-form">
          {!closing ? (
            <>
              {!!receipt && !body && !r.error && <Success>{receipt}</Success>}
              <MessageField
                label="补充说明"
                value={body}
                disabled={cmd.busy || cmd.uncertain}
                onChange={(v) => {
                  showReceipt('')
                  write(v)
                  props.setDirty(!!v)
                }}
              />
              {cmd.error}
              <button
                type="button"
                className="cm-primary"
                disabled={!body.trim() || cmd.blocked || r.loading}
                onClick={() => send('ask')}
              >
                提交补充
              </button>
              <button
                type="button"
                className="cm-secondary"
                disabled={cmd.blocked || !!body.trim() || r.loading}
                onClick={() => confirm(true)}
              >
                关闭工单
              </button>
              {body.trim() && <p className="cm-note">请先提交或清空补充内容，再关闭工单。</p>}
            </>
          ) : (
            <>
              <h2>确认关闭工单？</h2>
              <p className="cm-note">关闭后仍可查看历史，不能继续补充或接收答复。</p>
              {cmd.error}
              <button
                type="button"
                className="cm-secondary"
                disabled={cmd.busy}
                onClick={() => confirm(false)}
              >
                继续办理
              </button>
              <button
                type="button"
                className="cm-danger"
                disabled={cmd.blocked || r.loading}
                onClick={() => send('close')}
              >
                确认关闭
              </button>
            </>
          )}
        </section>
      ) : (
        <Success>此工单已关闭，仍可查阅历史记录。</Success>
      )}
    </>
  )
}
