import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  Bell,
  BookOpenText,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Download,
  FileClock,
  FilePenLine,
  FileText,
  History,
  MessageSquareText,
  NotebookTabs,
  Plus,
  Search,
  Send,
  UsersRound,
  X,
} from 'lucide-react'
import { Modal, RemoteStatus } from './ui'
import { useRemote } from './remote'
import { download } from './shared'
import './policies.css'

const views = { library: '适用制度', pending: '待我确认', manage: '发布管理', history: '历史版本' }
const labels = {
  read: '制度原文',
  publish: '核对发布范围',
  withdraw: '撤回制度',
  readers: '阅读回执',
  history: '版本记录',
}
const badge = (item) =>
  item.state === '生效中' && item.mine ? (item.acknowledgedAt ? '已确认' : '待确认') : item.state
const number = (doc) => '编号 ' + String(doc.series).padStart(3, '0') + ' · 第 ' + doc.edition + ' 版'
const validity = (doc) => doc.effectiveOn + ' 起' + (doc.expiresOn ? '，至 ' + doc.expiresOn : '')
const rowKey = (item) => ({ id: item.id, version: item.version })
const active = (doc) => doc?.state === '生效中'
const writable = (doc) => doc?.state === '草稿'
function Tag({ label }) {
  const color = ['生效中', '已确认'].includes(label)
    ? 'green'
    : label === '待确认'
      ? 'orange'
      : ['草稿', '待生效'].includes(label)
        ? 'blue'
        : 'gray'
  return <span className={'pill ' + color}>{label}</span>
}

function Question({ api, go, show, revision, initial, demo }) {
  const [q, ask] = useState('')
  const [answer, setAnswer] = useState()
  const [busy, wait] = useState(false)
  const [error, warn] = useState('')
  const input = useRef()
  const request = useRef()
  useEffect(() => {
    if (initial) input.current?.focus()
    return () => request.current?.abort()
  }, [])
  function clear(value = '') {
    request.current?.abort()
    ask(value)
    setAnswer(null)
    warn('')
    wait(false)
  }
  async function submit(value) {
    const question = value.trim()
    if (!question || busy) return
    clear(question)
    const ctrl = new AbortController()
    request.current = ctrl
    wait(true)
    try {
      const result = await api('policies/ask', { question }, { signal: ctrl.signal })
      if (!ctrl.signal.aborted) setAnswer({ revision, ...result })
    } catch (e) {
      if (!ctrl.signal.aborted) warn(e.message)
    } finally {
      if (!ctrl.signal.aborted) wait(false)
    }
  }
  const current = answer && answer.revision === revision
  return (
    <section className="paper policy-ask" aria-label="制度问答">
      <div className="policy-ask-title">
        <BookOpenText size={21} />
        <h2>查制度</h2>
        <span>按关键词查找适用于你的现行原文</span>
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          submit(q)
        }}
      >
        <div className="policy-input">
          <Search size={18} />
          <input
            ref={input}
            type="text"
            maxLength={140}
            value={q}
            aria-label="制度问题"
            autoComplete="off"
            placeholder="输入想核对的问题"
            onChange={(e) => clear(e.target.value)}
          />
          {q && (
            <button
              type="button"
              aria-label="清空问题"
              onClick={() => {
                clear()
                input.current.focus()
              }}
            >
              <X size={17} />
            </button>
          )}
        </div>
        <button className="act primary" disabled={busy || !q.trim()}>
          {busy ? '查询中' : '查找原文'}
        </button>
      </form>
      {demo && !answer && !error && (
        <div className="policy-chips">
          {['忘了打卡怎么办？', '费用报销需要哪些票据？', '如何申请在职证明？'].map((question) => (
            <button key={question} disabled={busy} onClick={() => submit(question)}>
              {question}
            </button>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="policy-warning">
          {error}
        </p>
      )}
      {current && (
        <div className="policy-answers">
          <p role="status">
            {answer.results.length
              ? '找到 ' + answer.results.length + ' 段相关原文，点击可核对完整上下文。'
              : answer.hint}
          </p>
          {answer.results.map((row) => (
            <button key={row.id} onClick={() => show({ id: row.id, citation: row })}>
              <strong>{row.title}</strong>
              <span>
                {number(row)} · 第 {row.line} 行 · {row.effectiveOn} 生效
              </span>
              <q>
                {row.before ? '…' : ''}
                {row.text}
                {row.after ? '…' : ''}
              </q>
              <b>
                核对原文
                <ChevronRight size={15} />
              </b>
            </button>
          ))}
          <div className="policy-assist">
            <span>{answer.results.length ? '仍没解决？' : '可在员工服务中选择“服务咨询”。'}</span>
            <button className="link" onClick={() => go('员工服务')}>
              <MessageSquareText size={15} /> 联系员工服务台
            </button>
          </div>
        </div>
      )}
      {answer && !current && (
        <p className="policy-note" role="status">
          数据已更新，请重新查找原文。
        </p>
      )}
    </section>
  )
}

function ListRow({ item, show, managing }) {
  const status = managing ? item.state : badge(item)
  const action = writable(item) ? '编辑草稿' : active(item) && managing ? '查看回执' : '查阅原文'
  return (
    <article className="policy-row">
      <button className="policy-row-body" onClick={() => show({ id: item.id })}>
        <span className="policy-file" data-doc={item.state}>
          {writable(item) ? (
            <FilePenLine size={19} />
          ) : item.state === '待生效' ? (
            <FileClock size={19} />
          ) : (
            <FileText size={19} />
          )}
        </span>
        <span className="policy-row-main">
          <span className="policy-title">
            <b>{item.title}</b>
            <Tag label={status} />
          </span>
          <small>
            {item.category} · {number(item)} · {item.scopeLabel}
          </small>
          {item.summary && <span className="policy-row-summary">{item.summary}</span>}
        </span>
        {item.progress ? (
          <span className="policy-progress">
            <span>
              已确认 {item.progress.confirmed} / {item.progress.total}
            </span>
            {item.progress.total > 0 && (
              <progress aria-label="阅读确认进度" value={item.progress.confirmed} max={item.progress.total} />
            )}
            <small>
              {item.progress.total - item.progress.confirmed} 人待确认
              {item.progress.blocked ? ' · ' + item.progress.blocked + ' 人无可用账号' : ''}
            </small>
          </span>
        ) : (
          <span className="policy-date">
            <CalendarDays size={15} />
            {writable(item) ? item.updatedAt.slice(0, 10) + ' 编辑' : item.effectiveOn + ' 生效'}
          </span>
        )}
      </button>
      <button
        className="policy-row-action"
        aria-label={action + ' ' + item.title}
        onClick={() =>
          show({
            id: item.id,
            expected: item.version,
            mode: writable(item) ? 'edit' : active(item) && managing ? 'readers' : 'read',
          })
        }
      >
        {action}
        <ChevronRight size={15} />
      </button>
    </article>
  )
}

function Library({ data, show, revision, view, setView }) {
  const admin = data.user.role === 'admin'
  const [filter, change] = useState('')
  const [q, search] = useState('')
  const [page, paginate] = useState(1)
  const managing = view === 'manage' || view === 'history'
  const query = new URLSearchParams({
    page,
    pageSize: 8,
    view: view === 'manage' && filter ? filter : view,
    q,
  })
  const list = useRemote('policies?' + query, revision, q ? 180 : 0)
  const current = list.result
  const [counts, remember] = useState({})
  useEffect(() => {
    if (!current) return
    remember(current.summary)
    if (current.page > 1 && !current.items.length)
      paginate(Math.max(1, Math.ceil(current.total / current.pageSize)))
  }, [current])
  useEffect(() => {
    paginate(1)
    search('')
    change('')
  }, [view])
  const main = useRef()
  function move(step) {
    paginate(page + step)
    main.current?.scrollIntoView({ block: 'start' })
  }
  const pages = current ? Math.ceil(current.total / current.pageSize) || 1 : 1
  return (
    <section ref={main} className="paper policy-library" aria-label="制度目录">
      <div className="policy-views" role="group" aria-label="查看范围">
        {Object.entries(views)
          .filter(([key]) => admin || ['library', 'pending'].includes(key))
          .map(([key, label]) => (
            <button key={key} aria-pressed={view === key} onClick={() => setView(key)}>
              {label}
              <span>{counts[key] ?? '—'}</span>
            </button>
          ))}
      </div>
      <div className="policy-tools">
        <label className="query">
          <Search />
          <input
            type="search"
            placeholder="搜标题、分类或编号"
            aria-label="筛选制度"
            maxLength={80}
            value={q}
            onChange={(e) => {
              search(e.target.value)
              paginate(1)
            }}
          />
        </label>
        {view === 'manage' && (
          <select
            aria-label="发布状态"
            value={filter}
            onChange={(e) => {
              change(e.target.value)
              paginate(1)
            }}
          >
            <option value="">全部在管版本</option>
            <option value="drafts">草稿 {counts.drafts ?? 0}</option>
            <option value="scheduled">待生效 {counts.scheduled ?? 0}</option>
          </select>
        )}
        {(filter || q) && (
          <button
            className="link"
            onClick={() => {
              search('')
              change('')
              paginate(1)
            }}
          >
            清除筛选
          </button>
        )}
      </div>
      <RemoteStatus request={list}>
        {current?.items.map((item) => (
          <ListRow key={item.id} {...{ item, show, managing }} />
        ))}
        {current && !current.items.length && (
          <div className="policy-empty">
            <NotebookTabs size={30} />
            <b>
              {q || filter
                ? '没有匹配的制度'
                : view === 'pending'
                  ? '暂无需要确认的版本'
                  : view === 'history'
                    ? '暂无历史版本'
                    : view === 'manage'
                      ? '还没有在管制度'
                      : '暂无适用于你的现行制度'}
            </b>
            {admin && !q && !filter && view === 'manage' && (
              <span>点击“新建制度”起草，核对范围后再发布。</span>
            )}
          </div>
        )}
        {current && !!current.total && (
          <div className="pager">
            <span>共 {current.total} 份</span>
            <button disabled={page === 1} onClick={() => move(-1)} aria-label="上一页">
              <ChevronLeft size={16} />
            </button>
            <span>
              {page} / {pages}
            </span>
            <button disabled={page >= pages} onClick={() => move(1)} aria-label="下一页">
              <ChevronRight size={16} />
            </button>
          </div>
        )}
      </RemoteStatus>
    </section>
  )
}

function Metadata({ doc }) {
  return (
    <div className="wide policy-meta">
      <div className="policy-title">
        <h3>{doc.title}</h3>
        <Tag label={doc.state} />
      </div>
      <span>
        {number(doc)} · {doc.category} · {doc.scopeLabel}
      </span>
      <span>
        有效期 {validity(doc)}
        {doc.publisher ? ' · ' + doc.publisher + ' 发布' : ''}
      </span>
      {doc.reason && (
        <p className="policy-warning">
          {doc.state === '已作废' ? '作废' : '撤回'}原因　{doc.reason}
        </p>
      )}
    </div>
  )
}

function Original({ item, citation }) {
  const marked = useRef()
  const hit =
    citation &&
    citation.id === item.id &&
    item.content.slice(citation.offset, citation.offset + citation.text.length) === citation.text
  useEffect(() => {
    const frame = requestAnimationFrame(() => marked.current?.scrollIntoView({ block: 'center' }))
    return () => cancelAnimationFrame(frame)
  }, [hit])
  return (
    <div className="wide policy-reading">
      {item.summary && <p>{item.summary}</p>}
      <article className="policy-content" aria-label="制度正文">
        {hit ? (
          <>
            {item.content.slice(0, citation.offset)}
            <mark ref={marked}>{citation.text}</mark>
            {item.content.slice(citation.offset + citation.text.length)}
          </>
        ) : (
          item.content
        )}
      </article>
    </div>
  )
}

function DraftDialog({ data, source, revise, api, close, done }) {
  const [form, change] = useState(() => ({
    title: source?.title || '',
    category: source?.category || '',
    summary: source?.summary || '',
    content: source?.content || '',
    effectiveOn: revise || !source ? data.today : source.effectiveOn,
    expiresOn: revise ? '' : source?.expiresOn || '',
    audience: source ? (source.scopes.length ? 'departments' : 'company') : '',
    departmentIds: source?.scopes.map((x) => x.id) || [],
  }))
  const [error, warn] = useState('')
  const [dirty, touch] = useState(false)
  const [closing, discard] = useState(false)
  const [busy, wait] = useState(false)
  const [preview, read] = useState(false)
  const [q, search] = useState('')
  const absent = form.departmentIds.filter((id) => !data.departments.some((x) => x.id === id))
  const valid =
    !!form.title.trim() &&
    !!form.category.trim() &&
    !!form.content.trim() &&
    form.effectiveOn >= data.today &&
    (!form.expiresOn || form.expiresOn >= form.effectiveOn) &&
    !!form.audience &&
    (form.audience === 'company' || (form.departmentIds.length && !absent.length))
  function update(patch) {
    touch(true)
    warn('')
    discard(false)
    change((prev) => ({ ...prev, ...patch }))
  }
  function field(key) {
    return { value: form[key], onChange: (e) => update({ [key]: e.target.value }) }
  }
  function cancel() {
    if (dirty) discard(!closing)
    else close()
  }
  async function save() {
    if (!valid || busy || closing) return
    wait(true)
    try {
      const base = source
        ? revise
          ? { sourceId: source.id, sourceVersion: source.version }
          : rowKey(source)
        : {}
      const saved = await api('policies/draft', { ...form, ...base })
      done({ id: saved.id }, '草稿已保存', 'manage')
    } catch (e) {
      warn(e.message)
    } finally {
      wait(false)
    }
  }
  const title = revise ? '修订新版' : source ? '编辑草稿' : '新建制度'
  return (
    <Modal
      title={title}
      className="policy-dialog policy-draft"
      busy={busy}
      error={error}
      close={cancel}
      onSubmit={save}
      actions={
        closing ? (
          <>
            <button type="button" className="act" onClick={() => discard(false)}>
              继续编辑
            </button>
            <button type="button" className="act policy-danger" onClick={close}>
              放弃修改
            </button>
          </>
        ) : (
          <button className="act primary" disabled={busy || !valid}>
            {busy ? '保存中…' : '保存草稿'}
          </button>
        )
      }
    >
      {source && (
        <div className="wide hint">
          {revise
            ? number(source) + ' 将保留。新版本生效后，原文停止适用，读者须重新确认。'
            : number(source) + ' · 草稿仅管理员可见'}
        </div>
      )}
      <label className="wide">
        制度标题
        <input required maxLength={100} placeholder="例如，差旅报销指引" {...field('title')} />
      </label>
      <label>
        制度分类
        <input required maxLength={30} placeholder="例如，财务报销" {...field('category')} />
      </label>
      <label>
        发布范围
        <select
          required
          value={form.audience}
          onChange={(e) => {
            update({ audience: e.target.value, departmentIds: [] })
            search('')
          }}
        >
          <option value="">请选择范围</option>
          <option value="company">全公司</option>
          <option value="departments">指定部门</option>
        </select>
      </label>
      {form.audience === 'departments' && (
        <fieldset className="wide policy-units">
          <legend>选择部门 · 已选 {form.departmentIds.length} 个</legend>
          {data.departments.length > 12 && (
            <input
              type="search"
              placeholder="按部门名称查找"
              aria-label="查找部门"
              value={q}
              onChange={(e) => search(e.target.value)}
            />
          )}
          <div>
            {data.departments
              .filter((x) => x.name.includes(q.trim()))
              .map((unit) => (
                <label className="check" key={unit.id}>
                  <input
                    type="checkbox"
                    checked={form.departmentIds.includes(unit.id)}
                    onChange={(e) =>
                      update({
                        departmentIds: e.target.checked
                          ? [...form.departmentIds, unit.id]
                          : form.departmentIds.filter((x) => x !== unit.id),
                      })
                    }
                  />
                  {unit.name}
                </label>
              ))}
          </div>
          {!!absent.length && (
            <p role="alert" className="policy-warning">
              原范围内有部门已移除。
              <button
                type="button"
                className="link"
                onClick={() =>
                  update({ departmentIds: form.departmentIds.filter((x) => !absent.includes(x)) })
                }
              >
                清除无效部门
              </button>
            </p>
          )}
        </fieldset>
      )}
      <label>
        生效日期
        <input type="date" min={data.today} max="2099-12-31" required {...field('effectiveOn')} />
      </label>
      <label>
        最后有效日（可留空）
        <input type="date" min={form.effectiveOn || data.today} max="2099-12-31" {...field('expiresOn')} />
      </label>
      {(form.effectiveOn < data.today || (form.expiresOn && form.expiresOn < form.effectiveOn)) && (
        <p className="wide policy-warning">请核对有效期，生效日期不能早于今天。</p>
      )}
      <label className="wide">
        摘要或修订说明（可留空）
        <input maxLength={240} placeholder="概括适用事项，或说明本次主要调整" {...field('summary')} />
      </label>
      <div className="wide policy-compose">
        <div>
          <label htmlFor="policy-content">制度正文</label>
          <small>{form.content.length} / 32000</small>
          <button type="button" className="link" aria-pressed={preview} onClick={() => read(!preview)}>
            {preview ? '继续撰写' : '预览排版'}
          </button>
        </div>
        {preview ? (
          <article className="policy-content" aria-label="正文预览">
            {form.content || '填写正文后可预览。'}
          </article>
        ) : (
          <textarea
            id="policy-content"
            maxLength={32000}
            placeholder="输入纯文本，可按章节换行。"
            required
            {...field('content')}
          />
        )}
      </div>
      {closing && (
        <p role="alert" className="wide policy-warning">
          有未保存的修改，请选择继续编辑或放弃修改。
        </p>
      )}
    </Modal>
  )
}

// Compare the exact changed range in linear time. Preserve blank lines and all
// intervening unchanged paragraphs when multiple parts were edited.
function ChangedText({ before, after }) {
  const earlier = before.split('\n'),
    later = after.split('\n')
  let start = 0,
    end = 0
  while (start < earlier.length && start < later.length && earlier[start] === later[start]) start++
  while (
    end < earlier.length - start &&
    end < later.length - start &&
    earlier.at(-end - 1) === later.at(-end - 1)
  )
    end++
  const oldPart = earlier.slice(start, earlier.length - end)
  const newPart = later.slice(start, later.length - end)
  return (
    <div className="policy-diff-text">
      <b>{'正文从第 ' + (start + 1) + ' 行起有改动'}</b>
      {(start > 0 || end > 0) && <small>省略首尾未改动的段落</small>}
      <div>
        {[
          ['原文', oldPart],
          ['修订', newPart],
        ].map(([label, lines]) => (
          <section key={label}>
            <h4>
              {label} · {lines.length} 行
            </h4>
            <p>{lines.length ? lines.join('\n') : '（空）'}</p>
          </section>
        ))}
      </div>
    </div>
  )
}
function Compare({ item, history, revision }) {
  const [open, toggle] = useState(false)
  const previous = history.find((v) => v.publishedAt && v.edition < item.edition)
  const old = useRemote(
    open && previous ? 'policies/detail?id=' + encodeURIComponent(previous.id) : null,
    revision,
  )
  if (!previous) return null
  const earlier = old.result?.item
  const fields = [
    ['title', '标题'],
    ['category', '分类'],
    ['scopeLabel', '范围'],
    ['effectiveOn', '生效日期'],
    ['expiresOn', '最后有效日'],
    ['summary', '摘要'],
  ]
  const changed = earlier ? fields.filter(([field]) => earlier[field] !== item[field]) : []
  return (
    <div className="wide policy-compare">
      <button type="button" className="link" aria-expanded={open} onClick={() => toggle(!open)}>
        <History size={16} />
        {open ? '收起修订对比' : '与第 ' + previous.edition + ' 版对比'}
      </button>
      {open && (
        <RemoteStatus request={old}>
          {earlier && (
            <>
              <h3>
                第 {earlier.edition} 版 → 第 {item.edition} 版
              </h3>
              {changed.map(([field, name]) => (
                <p key={field}>
                  <b>{name}</b>　{earlier[field] || '未填写'} → {item[field] || '未填写'}
                </p>
              ))}
              {earlier.content === item.content ? (
                <p>两版正文相同。</p>
              ) : (
                <ChangedText before={earlier.content} after={item.content} />
              )}
            </>
          )}
        </RemoteStatus>
      )}
    </div>
  )
}

function VersionHistory({ result, show, revision }) {
  const { item, history, events } = result
  return (
    <div className="wide policy-history">
      <Compare {...{ item, history, revision }} />
      <h3>全部版本</h3>
      {history.map((entry) => (
        <button key={entry.id} type="button" onClick={() => show({ id: entry.id })}>
          <span>第 {entry.edition} 版</span>
          <b>
            {entry.title}
            {entry.id === item.id ? '（当前）' : ''}
          </b>
          <Tag label={entry.state} />
          <ChevronRight size={16} />
        </button>
      ))}
      <h3>本版最近操作</h3>
      <ol>
        {events.map((event, index) => (
          <li key={index}>
            <b>{event.action}</b>
            <span>
              {event.actor} · {event.createdAt}
            </span>
            {event.note && <p>{event.note}</p>}
          </li>
        ))}
      </ol>
    </div>
  )
}

function Counts({ roster, preview }) {
  return (
    <div className="wide policy-totals">
      <div>
        <span>
          {preview ? '在职范围' : '当前应读'}
          <b>{roster.total}</b>
        </span>
        {preview ? (
          <span>
            可收消息<b>{roster.reachable}</b>
          </span>
        ) : (
          <>
            <span>
              已确认<b>{roster.confirmed}</b>
            </span>
            <span>
              待确认<b>{roster.pending}</b>
            </span>
          </>
        )}
        <span>
          未启用账号<b>{roster.blocked}</b>
        </span>
      </div>
      {roster.blocked > 0 && <p>未确认且账号未启用的员工收不到通知，可在账号管理中核对。</p>}
    </div>
  )
}

function ReaderList({ doc, roster, today, busy, send }) {
  const available = active(doc)
  const [state, filter] = useState(available ? 'pending' : 'all')
  const [q, search] = useState('')
  const [ids, choose] = useState([])
  const [confirm, check] = useState(false)
  const [page, move] = useState(1)
  const rows = roster.items.filter((p) => {
    if (state === 'pending' && (p.acknowledgedAt || p.archived)) return false
    if (state === 'confirmed' && !p.acknowledgedAt) return false
    if (state === 'blocked' && (p.enabled || p.acknowledgedAt)) return false
    return [p.code, p.name, p.department, p.acknowledgedName, p.acknowledgedCode, p.acknowledgedDepartment]
      .join(' ')
      .toLowerCase()
      .includes(q.trim().toLowerCase())
  })
  const reminded = (p) => p.remindedAt?.slice(0, 10) === today
  const can = (p) => available && !p.archived && !p.acknowledgedAt && p.enabled && !reminded(p)
  const eligible = rows.filter(can).map((p) => p.id)
  const selected = eligible.filter((id) => ids.includes(id))
  const listHead = useRef()
  function turn(next) {
    move(next)
    requestAnimationFrame(() => listHead.current?.scrollIntoView({ block: 'start' }))
  }
  const pageCount = Math.ceil(rows.length / 12) || 1
  const current = Math.min(pageCount, page)
  const change = () => {
    choose([])
    move(1)
    check(false)
  }
  function exportLedger() {
    download('制度' + doc.series + '第' + doc.edition + '版阅读回执', [
      [
        '制度编号',
        '版次',
        '制度标题',
        '工号',
        '姓名',
        '部门',
        '确认状态',
        '确认时间',
        '最近提醒',
        '当前范围',
      ],
      ...rows.map((p) => [
        doc.series,
        doc.edition,
        doc.title,
        p.acknowledgedCode || p.code,
        p.acknowledgedName || p.name,
        p.acknowledgedDepartment || p.department,
        p.acknowledgedAt ? '已确认' : p.enabled ? '待确认' : '账号未启用',
        p.acknowledgedAt || '',
        p.remindedAt || '',
        p.archived ? '历史回执' : '当前适用',
      ]),
    ])
  }
  return (
    <div className="wide policy-readers">
      {available ? (
        <Counts roster={roster} />
      ) : (
        <p className="policy-note">这是历史版本，仅保留曾经确认的回执。</p>
      )}
      <p className="policy-note">
        {available ? '读者按当前在职范围统计，确认时的姓名和部门随回执保留。' : ''}
        {!!roster.prior && '另有 ' + roster.prior + ' 份历史回执。'}
      </p>
      <div className="policy-tools" ref={listHead}>
        <label className="query">
          <Search />
          <input
            type="search"
            placeholder="姓名、工号或部门"
            aria-label="搜索回执"
            value={q}
            onChange={(e) => {
              search(e.target.value)
              change()
            }}
          />
        </label>
        {available && (
          <select
            aria-label="回执状态"
            value={state}
            onChange={(e) => {
              filter(e.target.value)
              change()
            }}
          >
            <option value="pending">待确认</option>
            <option value="confirmed">已确认（含历史）</option>
            <option value="blocked">账号未启用</option>
            <option value="all">全部回执</option>
          </select>
        )}
        <button type="button" className="act" onClick={exportLedger} disabled={!rows.length}>
          <Download />
          导出筛选名单
        </button>
      </div>
      {available && (
        <div className="policy-batch">
          <label className="check">
            <input
              type="checkbox"
              disabled={!eligible.length || busy}
              checked={!!eligible.length && selected.length === eligible.length}
              onChange={(e) => {
                choose(e.target.checked ? eligible : [])
                check(false)
              }}
            />
            全选可提醒人员（{eligible.length}）
          </label>
          <button
            type="button"
            className="act"
            disabled={!selected.length || busy}
            onClick={() => check(!confirm)}
          >
            <Bell />
            {confirm ? '取消提醒' : '提醒已选 ' + selected.length + ' 人'}
          </button>
        </div>
      )}
      {confirm && !!selected.length && (
        <div className="policy-confirm">
          <span>将向 {selected.length} 人发送站内消息。每人每版每天最多提醒一次。</span>
          <button type="button" disabled={busy} className="act primary" onClick={() => send(selected)}>
            确认发送
          </button>
        </div>
      )}
      {rows.slice((current - 1) * 12, current * 12).map((p) => (
        <div className="policy-person" key={p.id}>
          <label className="check">
            {can(p) && (
              <input
                aria-label={'选择 ' + p.name + ' ' + p.code}
                type="checkbox"
                disabled={busy}
                checked={selected.includes(p.id)}
                onChange={(e) => {
                  choose(e.target.checked ? [...selected, p.id] : selected.filter((x) => x !== p.id))
                  check(false)
                }}
              />
            )}
            <span>
              <b>{p.acknowledgedName || p.name}</b>
              <small>
                {p.acknowledgedCode || p.code} · {p.acknowledgedDepartment || p.department}
              </small>
            </span>
          </label>
          <span>
            <Tag
              label={
                p.acknowledgedAt
                  ? '已确认'
                  : !p.enabled
                    ? '账号未启用'
                    : reminded(p)
                      ? '今日已提醒'
                      : '待确认'
              }
            />
            {!!p.archived && <small>历史回执</small>}
            {p.acknowledgedAt && <small>{p.acknowledgedAt}</small>}
          </span>
        </div>
      ))}
      {!rows.length && <p className="policy-empty">暂无匹配的读者</p>}
      {!!rows.length && (
        <div className="pager">
          <span>共 {rows.length} 人</span>
          <button
            type="button"
            aria-label="上一页回执"
            disabled={current === 1}
            onClick={() => turn(current - 1)}
          >
            <ChevronLeft size={16} />
          </button>
          <span>
            {current} / {pageCount}
          </span>
          <button
            type="button"
            aria-label="下一页回执"
            disabled={current === pageCount}
            onClick={() => turn(current + 1)}
          >
            <ChevronRight size={16} />
          </button>
        </div>
      )}
    </div>
  )
}

function DocumentDialog({ data, api, choice, show, revision, done, close }) {
  const first = useRef(revision)
  const mode = choice.mode || 'read'
  const editing = ['edit', 'revise'].includes(mode)
  const doc = useRemote(
    'policies/detail?id=' + encodeURIComponent(choice.id),
    editing ? first.current : revision,
  )
  const item = doc.result?.item
  const [busy, wait] = useState(false)
  const [error, warn] = useState('')
  const [reason, explain] = useState('')
  const [approved, setApproval] = useState('')
  const admin = data.user.role === 'admin'
  const roster = useRemote(
    admin && ['readers', 'publish'].includes(mode)
      ? 'policies/readers?id=' + encodeURIComponent(choice.id) + (mode === 'publish' ? '&summary=1' : '')
      : null,
    revision,
  )
  const approvalKey = JSON.stringify([
    item?.id,
    item?.version,
    item?.state,
    roster.result?.total,
    roster.result?.reachable,
  ])
  const confirmed = approved === approvalKey
  const agree = (checked) => setApproval(checked ? approvalKey : '')
  const draft = writable(item)
  const latest = doc.result?.history?.[0]?.id === item?.id
  const consent = mode === 'read' && active(item) && item.mine && !item.acknowledgedAt
  const next = (mode) => show({ id: choice.id, mode, expected: item?.version })
  const future = item?.effectiveOn > data.today
  const title = mode === 'withdraw' && draft ? '作废草稿' : labels[mode] || '制度原文'
  const expiredDate = draft && item.effectiveOn < data.today
  async function act(action, extra) {
    if (!item || busy) return
    wait(true)
    warn('')
    try {
      const result = await api('policies/' + action, { ...rowKey(item), ...extra })
      if (action === 'publish')
        done(
          null,
          future ? '已预约，将在生效日发送通知。' : '制度已发布，已通知 ' + result.sent + ' 人。',
          'manage',
        )
      if (action === 'withdraw') done(null, draft ? '草稿已作废' : '制度已撤回', 'history')
      if (action === 'acknowledge') done(null, '已确认阅读第 ' + item.edition + ' 版。')
      if (action === 'remind')
        done(
          { ...choice, stamp: Date.now() },
          '已提醒 ' + result.sent + ' 人' + (result.skipped ? '，跳过 ' + result.skipped + ' 人。' : '。'),
        )
    } catch (e) {
      warn(e.message)
    } finally {
      wait(false)
    }
  }
  if (doc.error || doc.loading || !item)
    return (
      <Modal title={title} close={close} className="policy-dialog">
        <div className="wide">
          <RemoteStatus request={doc} />
        </div>
      </Modal>
    )
  if (mode !== 'read' && choice.expected && choice.expected !== item.version)
    return (
      <Modal title={title} close={close} className="policy-dialog">
        <p role="alert" className="wide policy-warning">
          版本已变更，请先打开最新原文重新核对。
        </p>
        <button type="button" className="act primary wide" onClick={() => next('read')}>
          重新核对
        </button>
      </Modal>
    )
  if (editing && admin)
    return <DraftDialog {...{ data, api, close, done }} source={item} revise={mode === 'revise'} />
  function submit() {
    if (mode === 'publish' && confirmed && roster.result && !expiredDate) act('publish', { confirmed })
    if (mode === 'withdraw' && reason.trim()) act('withdraw', { reason })
    if (consent && confirmed) act('acknowledge', { confirmed })
  }
  const actions =
    mode === 'publish' ? (
      <button className="act primary" disabled={busy || !confirmed || !roster.result || expiredDate}>
        {future ? '确认预约' : '确认发布'}
      </button>
    ) : mode === 'withdraw' ? (
      <button className="act policy-danger" disabled={busy || !reason.trim()}>
        {draft ? '确认作废' : '确认撤回'}
      </button>
    ) : consent ? (
      <button className="act primary" disabled={busy || !confirmed}>
        <Check size={16} />
        确认已读
      </button>
    ) : null
  return (
    <Modal
      title={title}
      className="policy-dialog"
      onSubmit={actions ? submit : undefined}
      {...{ close, busy, error, actions }}
    >
      {mode !== 'read' && (
        <button type="button" className="link wide policy-back" disabled={busy} onClick={() => next('read')}>
          <ArrowLeft size={15} />
          返回原文
        </button>
      )}
      <Metadata doc={item} />
      {mode === 'read' && (
        <>
          {admin && (
            <div className="wide policy-admin">
              {draft && (
                <>
                  <button className="act" type="button" onClick={() => next('edit')}>
                    <FilePenLine />
                    编辑草稿
                  </button>
                  <button className="act primary" type="button" onClick={() => next('publish')}>
                    <Send />
                    发布制度
                  </button>
                </>
              )}
              {!!item.publishedAt && item.state !== '待生效' && (
                <button className="act" type="button" onClick={() => next('readers')}>
                  <UsersRound />
                  查看回执
                </button>
              )}
              {latest && !draft && item.state !== '待生效' && (
                <button className="act" type="button" onClick={() => next('revise')}>
                  <FilePenLine />
                  修订新版
                </button>
              )}
              <button className="act" type="button" onClick={() => next('history')}>
                <History />
                版本记录
              </button>
              {['待生效', '生效中', '草稿'].includes(item.state) && (
                <button className="act policy-danger" type="button" onClick={() => next('withdraw')}>
                  {draft ? '作废草稿' : '撤回制度'}
                </button>
              )}
            </div>
          )}
          {admin && !latest && (
            <div className="wide policy-note">已有更新版本。请从“版本记录”打开最新版本再修订。</div>
          )}
          <Original item={item} citation={choice.citation} />
          {consent && (
            <label className="wide check policy-consent">
              <input type="checkbox" checked={confirmed} onChange={(e) => agree(e.target.checked)} />
              我已阅读第 {item.edition} 版全文
            </label>
          )}
          {item.acknowledgedAt && (
            <div className="wide policy-signed">
              <CheckCircle2 size={17} />
              你已于 {item.acknowledgedAt} 确认阅读
            </div>
          )}
        </>
      )}
      {mode === 'publish' && (
        <>
          <div className="wide">
            <RemoteStatus request={roster}>
              {roster.result && <Counts roster={roster.result} preview />}
            </RemoteStatus>
          </div>
          <div className="wide hint">
            <p>
              {future
                ? '预约后，在生效日首次访问系统时发送通知。收件人以生效时为准。'
                : '确认后立即生效，并向范围内的已启用账号发送站内通知。'}
            </p>
            {item.edition > 1 && (
              <p>新版生效时会替代此前版本，即使此次缩小适用范围，原版也会停止适用。读者须重新确认。</p>
            )}
          </div>
          <Compare item={item} history={doc.result.history} revision={revision} />
          <Original item={item} />
          {roster.result?.total === 0 && (
            <p className="wide policy-warning">范围内暂无在职人员。新成员进入后可查阅，当前不会发送通知。</p>
          )}
          {expiredDate ? (
            <p className="wide policy-warning">草稿生效日期已过，请返回编辑后再发布。</p>
          ) : (
            <label className="wide check policy-consent">
              <input type="checkbox" checked={confirmed} onChange={(e) => agree(e.target.checked)} />
              我已核对正文、时间和发布范围
            </label>
          )}
        </>
      )}
      {mode === 'withdraw' && (
        <>
          <p className="wide policy-warning">
            {draft
              ? '作废后将保留草稿历史，不能再次发布此稿。'
              : item.state === '待生效'
                ? '撤回后不再按预约时间生效，当前适用的旧版本保持不变。'
                : '撤回后员工将无法继续查阅和确认。已有回执保留，更早版本不会自动恢复。'}
          </p>
          <label className="wide">
            {draft ? '作废原因' : '撤回原因'}
            <textarea
              rows={4}
              required
              value={reason}
              maxLength={300}
              onChange={(e) => explain(e.target.value)}
            />
          </label>
        </>
      )}
      {mode === 'history' && admin && <VersionHistory result={doc.result} show={show} revision={revision} />}
      {mode === 'readers' && admin && (
        <div className="wide">
          <RemoteStatus request={roster}>
            {roster.result && (
              <ReaderList
                doc={item}
                roster={roster.result}
                today={data.today}
                busy={busy}
                send={(employeeIds) => act('remind', { employeeIds })}
              />
            )}
          </RemoteStatus>
        </div>
      )}
    </Modal>
  )
}

export default function Policies({ data, api, initialFilter, refresh, notify, go }) {
  const admin = data.user.role === 'admin'
  const ask = initialFilter?.mode === '问答'
  const [view, setView] = useState(admin && !ask ? 'manage' : 'library')
  const [choice, show] = useState(initialFilter?.id ? { id: initialFilter.id } : null)
  const [seq, reload] = useState(0)
  const revision = data.revision + '-' + data.today + '-' + seq
  const close = () => show(null)
  function done(next, message, tab) {
    if (tab) setView(tab)
    show(next)
    notify(message)
    reload((n) => n + 1)
    refresh().catch(() => notify('操作已完成，请刷新后核对最新数据'))
  }
  return (
    <section className="work policy-work">
      <div className="workhead">
        <div>
          <h1>制度中心</h1>
          <p>{admin ? '维护制度版本与发布范围，跟进阅读确认。' : '查阅适用制度，核对办理要求并确认阅读。'}</p>
        </div>
        {admin && (
          <button className="act primary" onClick={() => show({ create: true })}>
            <Plus />
            新建制度
          </button>
        )}
      </div>
      <Question {...{ api, go, show, revision }} initial={ask} demo={data.demo} />
      <Library {...{ data, show, revision, view, setView }} />
      {choice?.create && admin ? (
        <DraftDialog {...{ data, api, close, done }} />
      ) : (
        choice?.id && (
          <DocumentDialog
            key={[choice.id, choice.mode, choice.stamp].join('/')}
            {...{ data, api, choice, show, revision, done, close }}
          />
        )
      )}
    </section>
  )
}
