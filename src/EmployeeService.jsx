import React, { useEffect, useState, useRef } from 'react'
import { useNativeDialog } from './ui'
import {
  CalendarDays,
  Clock3,
  ReceiptText,
  FileCheck2,
  Headphones,
  ChevronRight,
  X,
  Eye,
  EyeOff,
} from 'lucide-react'
import './employee-service.css'
const serviceTabs = ['我的待办', '我的申请', '假期余额', '工资单', '业务记录', '我的工单']
const topics = ['在职证明', '资料核对', '工资疑问', '合同咨询', '社保福利', '其他服务']
const money = (n) => '¥ ' + Number(n).toLocaleString('zh-CN', { minimumFractionDigits: 2 })
function useRead(api, path, revision) {
  const [result, set] = useState({})
  useEffect(() => {
    if (!path) return
    const c = new AbortController()
    api(path, undefined, { signal: c.signal })
      .then((data) => {
        if (!c.signal.aborted) set({ path, data })
      })
      .catch((e) => {
        if (!c.signal.aborted) set({ path, error: e.message })
      })
    return () => c.abort()
  }, [path, revision, api])
  return result.path === path ? result : {}
}
function Row({ title, sub, tag, onClick }) {
  const Element = onClick ? 'button' : 'div'
  return (
    <Element className="ess-row" onClick={onClick}>
      <span>
        <b>{title}</b>
        <small>{sub}</small>
      </span>
      <em>{tag}</em>
      {onClick && <ChevronRight size={15} />}
    </Element>
  )
}
export default function EmployeeService({ data: d, go, open, api, notify, refresh, filter }) {
  const [tab, select] = useState(() =>
    serviceTabs.includes(filter?.tab) || (d.user.role === 'admin' && filter?.tab === '人事受理')
      ? filter.tab
      : topics.includes(filter?.topic) ? '我的工单' : '我的待办',
  )
  const [dialog, pop] = useState(() =>
    topics.includes(filter?.topic) ? { title: filter.topic }
      : typeof filter === 'string' && filter ? { id: filter } : null,
  ),
    [n, reload] = useState(0)
  const [shown, reveal] = useState(false)
  useEffect(() => {
    const hidden = () => {
      if (document.hidden) reveal(false)
    }
    document.addEventListener('visibilitychange', hidden)
    return () => document.removeEventListener('visibilitychange', hidden)
  }, [])
  const revision = d.revision + '-' + n
  const { data: mine, error } = useRead(api, 'service', revision)
  const hr = d.user.role === 'admin'
  const entered = useRef(false)
  const tabs = useRef(null)
  useEffect(() => {
    if (!mine || entered.current || !serviceTabs.includes(filter?.tab)) return
    entered.current = true
    const active = tabs.current?.querySelector('[aria-pressed=true]')
    if (!active || document.querySelector('.qh-results,dialog[open]')) return
    if (active.getBoundingClientRect().bottom > window.innerHeight * 0.6) {
      tabs.current.scrollIntoView({block:'start'})
    }
    active.focus({ preventScroll: true })
  }, [mine, filter])
  const retry = () => reload((i) => i + 1)
  const item = (id) => pop({ id })
  const ticket = (title = '在职证明') => pop({ title })
  if (!mine)
    return (
      <section className="work">
        <h1>员工服务</h1>
        {error ? (
          <div role="alert">
            {error}
            <button onClick={retry}>重试</button>
          </div>
        ) : (
          '正在读取个人资料…'
        )}
      </section>
    )
  const e = mine.employee
  const todos = mine.records.filter((x) => x.myAction ||
    [
      '待办理',
      '办理中',
      '待签署',
      '待参加',
      '学习中',
      '需补训',
      '待交接',
      '验收中',
      '待面谈',
      '跟进中',
    ].includes(x.status),
  )
  const count = todos.length + mine.reviews.length
  const actions = [
    [CalendarDays, '请假', () => open('requests', { type: '请假', employeeId: e.id })],
    [Clock3, '补卡', () => open('requests', { type: '补卡', employeeId: e.id })],
    [ReceiptText, '报销', () => open('record', { app: 'cost', employeeId: e.id })],
    [FileCheck2, '在职证明', () => ticket()],
    [Headphones, '服务咨询', () => ticket('其他服务')],
  ]
  function done() {
    pop(null)
    select('我的工单')
    retry()
    refresh().catch(() => notify('请刷新工作台'))
    notify('已提交，可在我的工单查看')
  }
  const record = (r) => (
    <Row
      key={r.id}
      title={r.title}
      sub={r.name + ' · ' + (r.app==='piece'?'报工日 ':r.app==='asset'?'归还日 ':'') + r.due + (r.myAction?' · '+r.myAction:todos.includes(r) && r.due < d.today ? ' 已逾期' : '')}
      tag={r.status}
      onClick={() => open('record', r)}
    />
  )
  const empty = <p className="ess-empty">暂无相关事项</p>
  return (
    <section className="work ess">
      <div className="workhead">
        <div>
          <h1>员工服务</h1>
          <p>核对本人资料，办理申请，跟进人事回复</p>
        </div>
        {hr && (
          <button
            className={'act ' + (tab === '人事受理' ? '' : 'primary')}
            onClick={() => select(tab === '人事受理' ? '我的待办' : '人事受理')}
          >
            {tab === '人事受理' ? '返回本人服务' : '人事受理'}
          </button>
        )}
      </div>
      {tab === '人事受理' ? (
        <div className="paper ess-panel">
          <h2>人事受理</h2>
          <p>仅列出其他员工的申请。核实身份与依据后再办理。</p>
          <Inbox {...{ api, revision, item, retry }} hr />
        </div>
      ) : (
        <>
          <div className="ess-actions">
            {actions.map(([Icon, title, fn]) => (
              <button key={title} onClick={fn}>
                <Icon size={20} />
                {title}
              </button>
            ))}
          </div>
          <div className="ess-grid">
            <aside className="paper ess-panel">
              <div className="ess-name">
                <i>{e.name.slice(-1)}</i>
                <div>
                  <h2>{e.name}</h2>
                  {e.code} · {e.status}
                </div>
              </div>
              <dl>
                {[
                  ['部门', e.department],
                  ['岗位', e.position],
                  ['职级', e.level],
                  ['入职日期', e.hireDate],
                  ...(e.status === '试用' ? [['试用期至', e.probationEnd]] : []),
                  ['合同到期', e.contractEnd],
                  ['联系电话', e.phone],
                ].map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v || '未登记'}</dd>
                  </div>
                ))}
              </dl>
              <button
                className="act"
                onClick={() =>
                  mine.pending ? item(mine.pending) : pop({ phone: true, version: e.version, old: e.phone })
                }
              >
                {mine.pending ? '查看手机更正进度' : '更正手机号'}
              </button>
              <button className="link" onClick={()=>go('档案字段',{mode:'我的更正'})}>申请更正扩展档案</button>
              <button className="link" onClick={() => ticket('资料核对')}>
                其他资料有误
              </button>
              {!mine.canSubmit && <p>还没有其他管理员受理，请联系企业负责人增设账号。</p>}
            </aside>
            <div className="paper ess-panel">
              <div className="ess-tabs" role="group" aria-label="个人服务范围" ref={tabs}>
                {serviceTabs.map((t) => (
                  <button key={t} aria-pressed={tab === t} onClick={() => select(t)}>
                    {t}
                    {t === '我的待办' ? ' ' + count : ''}
                  </button>
                ))}
              </div>
              {tab === '我的待办' && (
                <>
                  {mine.reviews.map((r) => (
                    <Row
                      key={r.id}
                      title={r.goal}
                      sub={r.period + ' · 绩效考核'}
                      tag={r.score == null ? '自评' : '回应'}
                      onClick={() => open('self', r)}
                    />
                  ))}
                  {todos.map(record)}
                  {count === 0 && empty}
                </>
              )}
              {tab === '我的申请' && (
                <>
                  <p>最近 20 条，待审批优先</p>
                  {mine.requests.map((r) => (
                    <Row
                      key={r.id}
                      title={r.type}
                      tag={r.status}
                      sub={r.startDate + (r.endDate && r.endDate !== r.startDate ? ' 至 ' + r.endDate : '')}
                      onClick={() => open('requests', r)}
                    />
                  ))}
                  {!mine.requests.length && empty}
                  <button className="link" onClick={() => go('审批中心')}>
                    进入审批中心
                  </button>
                </>
              )}
              {tab === '假期余额' && (
                <>
                  {mine.leave.map((r) => (
                    <Row
                      key={r.id}
                      title={r.title}
                      tag={r.due < d.today ? '已过期' : '可用 ' + r.available + ' 天'}
                      sub={'已用 ' + r.used + ' 天 · 待审批 ' + r.pending + ' 天 · 有效至 ' + r.due}
                    />
                  ))}
                  {!mine.leave.length && empty}
                </>
              )}
              {tab === '工资单' && (
                <>
                  <button className="act" onClick={() => reveal(!shown)}>
                    {shown ? <EyeOff /> : <Eye />}
                    {shown ? '隐藏金额' : '显示金额'}
                  </button>
                  <p>最近 12 期已发布工资单</p>
                  {mine.payroll.map((r) => (
                    <Row
                      key={r.month}
                      title={r.month}
                      sub={
                        shown
                          ? '基本 ' +
                            money(r.base) +
                            '　增发 ' +
                            money(r.bonus) +
                            '　扣减 ' +
                            money(r.deduction)
                          : '已发布'
                      }
                      tag={shown ? money(r.total) : '••••••'}
                    />
                  ))}
                  {!mine.payroll.length && empty}
                </>
              )}
              {tab === '业务记录' && (
                <>
                  {mine.records.map(record)}
                  {!mine.records.length && empty}
                </>
              )}
              {tab === '我的工单' && <Inbox {...{ api, revision, item, retry }} />}
            </div>
          </div>
        </>
      )}
      {dialog && (
        <ServiceDialog
          {...{ dialog, api, notify, mine }}
          close={() => pop(null)}
          done={
            dialog.id
              ? () => {
                  pop(null)
                  retry()
                  refresh().catch(() => notify('请刷新工作台'))
                  notify('办理成功')
                }
              : done
          }
        />
      )}
    </section>
  )
}
function Inbox({ api, revision, item, retry, hr = false }) {
  const [page, to] = useState(1),
    [search, find] = useState(''),
    [pending, toggle] = useState(hr)
  const q = new URLSearchParams({ scope: hr ? 'hr' : 'me', search, pending: pending ? '1' : '0', page })
  const { data, error } = useRead(api, 'service/inbox?' + q, revision)
  useEffect(() => {
    if (data && !data.rows.length && page > 1) to(1)
  }, [data, page])
  return (
    <>
      <div className="ess-tools">
        <input
          aria-label="查找工单"
          placeholder="工单、姓名或工号"
          maxLength={100}
          value={search}
          onChange={(e) => {
            find(e.target.value)
            to(1)
          }}
        />
        <button
          className="act"
          aria-pressed={pending}
          onClick={() => {
            toggle(!pending)
            to(1)
          }}
        >
          {pending ? '显示全部' : '仅待办理'}
        </button>
      </div>
      {error ? (
        <div role="alert">
          {error}
          <button onClick={retry}>重试</button>
        </div>
      ) : !data ? (
        '正在加载…'
      ) : (
        <>
          {data.rows.map((r) => (
            <Row
              key={r.id}
              title={r.title}
              sub={(hr ? r.name + ' · ' + r.code + ' · ' : '') + r.updated.slice(0, 16)}
              tag={r.status}
              onClick={() => item(r.id)}
            />
          ))}
          {!data.rows.length && <p className="ess-empty">没有匹配的工单</p>}
          {data.count > 20 && (
            <div className="ess-tools">
              <button className="act" disabled={page === 1} onClick={() => to(page - 1)}>
                上一页
              </button>
              {page} / {Math.ceil(data.count / 20)}
              <button className="act" disabled={page * 20 >= data.count} onClick={() => to(page + 1)}>
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </>
  )
}
function Preview({ draft }) {
  const x = JSON.parse(draft)
  return (
    <div className="ess-preview">
      <strong>在职证明 · 核对样稿</strong>
      <p>
        兹证明 {x.name} 自 {x.hireDate} 起在 {x.company} 工作，所在部门为 {x.department}，岗位为 {x.position}
        。
      </p>
      <p>
        {x.company}
        <br />
        {x.date}
      </p>
      <b>未经签章，仅供核对。正式证明请向人事部门领取。</b>
    </div>
  )
}
function ServiceDialog({ dialog, mine, api, close, done }) {
  const ref = useRef(),
    [title, topic] = useState(dialog.title),
    [phone, number] = useState(''),
    [message, write] = useState(''),
    [busy, set] = useState(false),
    [problem, report] = useState('')
  const { data: r, error } = useRead(
    api,
    dialog.id ? 'service/item?id=' + encodeURIComponent(dialog.id) : '',
    0,
  )
  useNativeDialog(ref)
  async function send(action) {
    set(true)
    report('')
    try {
      await api('service', {
        action,
        title,
        phone,
        message,
        id: r?.id,
        preview: action === 'draft' ? r?.preview : undefined,
        version: r?.version ?? dialog.version,
      })
      done()
    } catch (e) {
      report(e.message)
      set(false)
    }
  }
  const isPhone = r?.kind === 'phone'
  const actions = dialog.phone
    ? [['phone', '提交更正']]
    : dialog.title
      ? [['ticket', '提交工单']]
      : !r
        ? []
        : isPhone
          ? r.status !== '待核对'
            ? []
            : r.own
              ? [['withdraw', '撤回更正']]
              : [['reject', '驳回'], ...(!r.stale ? [['approve', '核实通过']] : [])]
          : r.status === '已关闭'
            ? []
            : r.own
              ? [
                  ['close', '关闭工单'],
                  ['ask', '补充说明'],
                ]
              : [
                  ...(r.status === '待受理' ? [['accept', '受理']] : []),
                  ...(r.preview ? [['draft', '生成样稿并答复']] : []),
                  ['answer', '答复'],
                ]
  const available = r || mine.canSubmit
  return (
    <dialog
      className="ess-dialog"
      ref={ref}
      aria-labelledby="ess-heading"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <div className="ess-tools">
        <h2 id="ess-heading">
          {dialog.phone ? '更正手机号' : dialog.title ? '提交人事工单' : r?.title || '办理详情'}
        </h2>
        <button disabled={busy} aria-label="关闭窗口" onClick={close}>
          <X size={20} />
        </button>
      </div>
      {dialog.phone && (
        <>
          <p>现有号码　{dialog.old || '未登记'}</p>
          <label>
            新手机号
            <input
              type="tel"
              maxLength={11}
              value={phone}
              onChange={(e) => number(e.target.value)}
              placeholder="11 位大陆手机号"
            />
          </label>
          <p>仅更新档案联系方式，需其他管理员核实通过。不会修改登录账号。</p>
        </>
      )}
      {dialog.title && (
        <>
          <label>
            服务事项
            <select value={title} onChange={(e) => topic(e.target.value)}>
              {topics.map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
          </label>
          <p>
            预计跟进日为提交后第 3 天。{title === '在职证明' ? '在线提供核对样稿，正式件请线下领取。' : ''}
          </p>
        </>
      )}
      {r && (
        <>
          <p>
            {r.name} · {r.code} · {r.department}　<strong>{r.status}</strong>
            {r.due && '　跟进日 ' + r.due}
          </p>
          {r.status === '待核对' && (
            <>
              <p>
                现有号码　{r.current || '未登记'}
                <br />
                新手机号　<strong>{r.proposed}</strong>
              </p>
              {r.stale && <p role="alert">档案已有更新，请撤回或驳回后重新申请。</p>}
            </>
          )}
          {r.preview && (
            <details open>
              <summary>核对本次样稿后再答复</summary>
              <Preview draft={r.preview} />
            </details>
          )}
          {r.detail && <p className="ess-note">{r.detail}</p>}
          {r.events.map((ev, i) => (
            <div className="ess-event" key={i}>
              <b>{ev.action}</b>
              <small>
                {ev.actor} · {ev.created}
              </small>
              {ev.message && <p>{ev.message}</p>}
              {ev.draft && <Preview draft={ev.draft} />}
            </div>
          ))}
          {r.reply &&
            [...r.events]
              .reverse()
              .find((ev) => ['受理服务工单', '答复服务工单', '生成在职证明样稿'].includes(ev.action))
              ?.message !== r.reply && <p>台账回复　{r.reply}</p>}
        </>
      )}
      {!r && dialog.id && !error && '正在加载…'}
      {available && actions.some(([k]) => !['phone', 'withdraw', 'close'].includes(k)) && (
        <label>
          {dialog.title ? '事项说明' : r.own ? '补充内容' : '办理意见'}
          <textarea
            value={message}
            maxLength={800}
            rows={3}
            onChange={(e) => write(e.target.value)}
            placeholder="请勿填写证件号、银行卡、密码等信息"
          />
        </label>
      )}
      {!dialog.id && !mine.canSubmit && <p role="alert">没有其他管理员可以受理，请先增设管理员账号。</p>}
      {(error || problem) && <p role="alert">{error || problem}</p>}
      <div className="ess-end">
        {actions.map(([k, t], i) => (
          <button
            key={k}
            disabled={busy || !available}
            className={'act ' + (i === actions.length - 1 ? 'primary' : '')}
            onClick={() => send(k)}
          >
            {t}
          </button>
        ))}
      </div>
    </dialog>
  )
}
