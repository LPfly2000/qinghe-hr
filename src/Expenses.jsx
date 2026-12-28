import React, { useState } from 'react'
import { ArrowLeft, Plus, Download, Trash2, ReceiptText } from 'lucide-react'
import { WorkspaceTable, Tag } from './Table'
import { ListDates, ListSearch, Modal, RemoteStatus } from './ui'
import { useList, useRemote } from './remote'
import { download, person, addDays } from './shared'
import {
  categories,
  proofs,
  methods,
  statuses,
  amount,
  cents,
  money,
  normalizeRef,
  maxTotal,
  maxLines,
} from '../shared/expenses'
import './expenses.css'

const columns = [
  '导出批次',
  '单号',
  '内部记录号',
  '版本',
  '工号',
  '姓名',
  '部门',
  '费用事由',
  '状态',
  '提交时间',
  '复核人',
  '复核时间',
  '明细行',
  '费用类别',
  '发生日期',
  '凭证类型',
  '凭证号',
  '费用说明',
  '分项金额（元）',
  '支付日期',
  '支付方式',
  '当前流水号',
  '支付登记人',
]
const actions = {
  create: '申请报销',
  edit: '修改重提',
  view: '报销详情',
  approve: '复核报销',
  return: '退回修改',
  withdraw: '撤回申请',
  reopen: '撤销复核',
  pay: '登记支付',
  correct: '更正流水',
}
function access(d, r) {
  const own = r.employeeId === d.user.employeeId
  const handle = d.user.role === 'admin' && !own
  const pending = r.status === '待核实',
    approved = r.status === '待支付'
  return {
    edit: own && (['已撤回', '已退回'].includes(r.status) || (pending && !r.itemized)),
    withdraw: own && pending,
    approve: handle && pending && !!r.itemized,
    return: handle && (pending || approved),
    pay: handle && approved && !!r.itemized,
    reopen: handle && approved && !!r.itemized,
    correct: handle && r.status === '已支付' && !!r.reference,
  }
}
function menu(d, r) {
  const p = access(d, r)
  return ['edit', 'approve', 'pay', 'return', 'withdraw', 'reopen', 'correct'].filter((k) => p[k])
}
const Panel = ({ label, sub }) => (
  <div className="bx-label">
    {label}
    <small>{sub}</small>
  </div>
)
const normalizeExport = (x) => (typeof x === 'string' && /^[\s\uFEFF]*[=+@-]/.test(x) ? "'" + x : x)

function Lookup({ admin, api, show }) {
  const [kind, select] = useState('凭证号'),
    [reference, type] = useState(''),
    [busy, wait] = useState(false),
    [message, tell] = useState('')
  async function search(e) {
    e.preventDefault()
    if (busy) return
    wait(true)
    tell('')
    try {
      const x = await api('expenses/lookup', { kind, reference })
      if (x.found) {
        type('')
        show(x)
      } else tell('未查到可见的占用记录。请核对编号，旧版未分项、已退回和已撤回的凭证不在占用范围内。')
    } catch (e) {
      tell(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <details className="bx-lookup">
      <summary>{admin ? '按凭证或流水查单' : '按凭证号查单'}</summary>
      <form onSubmit={search} className="bx-controls" autoComplete="off">
        {admin && (
          <select
            aria-label="查单类型"
            disabled={busy}
            value={kind}
            onChange={(e) => {
              select(e.target.value)
              tell('')
              type('')
            }}
          >
            <option>凭证号</option>
            <option>支付流水号</option>
          </select>
        )}
        <input
          aria-label="核对编号"
          required
          maxLength={80}
          disabled={busy}
          placeholder={'完整' + kind}
          value={reference}
          onChange={(e) => {
            type(e.target.value)
            tell('')
          }}
        />
        <button type="submit" disabled={busy} className="act">
          {busy ? '查询中…' : '查原单'}
        </button>
      </form>
      <p role="status">
        {message ||
          (kind === '凭证号'
            ? '按当前占用的凭证号查找原单，不受列表筛选限制。'
            : '支持当前和更正前的付款流水，不受列表筛选限制。')}
      </p>
    </details>
  )
}

export default function Expenses({ data: d, open, back, api, notify, initialFilter }) {
  const admin = d.user.role === 'admin'
  const preset =
    initialFilter?.app === 'cost'
      ? { q: initialFilter.q || '', employeeId: initialFilter.employeeId || '', due: initialFilter.due || '' }
      : {}
  const list = useList(d, 'expenses', {}, preset)
  const { params: p, change, summary = [], items, pagination } = list
  const [busy, wait] = useState(false)
  const [expanded, toggle] = useState(Boolean(preset.employeeId || preset.due))
  const activeFilters = ['scope', 'dept', 'employeeId', 'category', 'due', 'start', 'end'].filter(
    (k) => p[k],
  ).length
  function show(r, mode = 'view') {
    open('record', {
      app: 'cost',
      targetId: r?.id,
      expectedVersion: r?.version,
      historical: r?.historical,
      mode,
    })
  }
  const launch = () => {
    list.reset()
    show(null, 'create')
  }
  const cols = [
    [
      '报销单',
      'title',
      (title, r) => <Panel label={title} sub={r.number + (!r.itemized && r.serial ? ' · 旧版' : '')} />,
    ],
    ...(admin ? [['申请人', 'name', (v, r) => <Panel label={v} sub={r.code} />]] : []),
    ['申请金额', (r) => money(r.total), (v) => <b className="bx-money">{v}</b>],
    ['进度', 'status', (v) => <Tag>{v}</Tag>],
    [
      '最近办理',
      (r) => r.updated?.slice(0, 10),
      (v, r) => (
        <Panel
          label={v}
          sub={
            r.paidOn
              ? '支付 ' + r.paidOn
              : ['待核实', '待支付'].includes(r.status)
                ? '跟进 ' + r.due
                : 'v' + r.version
          }
        />
      ),
    ],
  ]
  async function csv() {
    if (
      busy ||
      !window.confirm('导出当前筛选下的整单明细？文件含员工姓名、票据号和付款流水，请按财务资料权限保管。')
    )
      return
    wait(true)
    try {
      const filters = Object.fromEntries(Object.entries(p).filter(([k, v]) => k !== 'page' && v))
      const result = await api('expenses/export', { filters })
      download('费用报销-' + result.id.slice(0, 8), [
        columns,
        ...result.rows.map((row) => row.map(normalizeExport)),
      ])
      notify('已生成 ' + result.count + ' 份报销单、' + result.rows.length + ' 行明细，导出批次已留档')
    } catch (e) {
      notify(e.message)
    } finally {
      wait(false)
    }
  }
  const select = (key, label, options) => (
    <select aria-label={label} value={p[key] || ''} onChange={(e) => change({ [key]: e.target.value })}>
      <option value="">{label}</option>
      {options.map((v) => (
        <option key={v} value={v}>
          {key === 'due' && v === '本周' ? '7 天内到期' : v}
        </option>
      ))}
    </select>
  )
  return (
    <section className="work bx-page">
      <div className="workhead">
        <div>
          <h1>费用报销</h1>
          <p>
            {admin
              ? '核对凭证和实付记录。此处不转账，报销金额不计入工资。'
              : '填写费用明细，查看复核意见和支付登记。'}
          </p>
        </div>
        <div className="buttons">
          <button className="act" onClick={back}>
            <ArrowLeft />
            业务应用
          </button>
          {admin && (
            <button className="act" disabled={busy || !list.total} onClick={csv}>
              <Download />
              {busy ? '准备中…' : '导出明细'}
            </button>
          )}
          <button className="act primary" onClick={launch}>
            <Plus />
            申请报销
          </button>
        </div>
      </div>
      <div className="paper bx-metrics" role="group" aria-label="报销进度">
        {['', ...statuses].map((s) => {
          const parts = (summary || []).filter((x) => !s || x.status === s)
          const n = parts.reduce((acc, x) => acc + x.n, 0),
            value = parts.reduce((acc, x) => acc + x.cents, 0)
          return (
            <button key={s} aria-pressed={s === (p.status || '')} onClick={() => change({ status: s })}>
              <span>{s || '全部申请'}</span>
              <b>{list.loading ? '—' : n}</b>
              <small>{list.loading ? '' : money(value)}</small>
            </button>
          )
        })}
      </div>
      <div className={expanded ? 'paper bx-filters bx-open' : 'paper bx-filters'}>
        <div className="tools bx-main">
          <ListSearch list={list} placeholder={admin ? '单号、事由、员工或工号' : '搜索单号或事由'} />
          <button className="act bx-toggle" aria-expanded={expanded} onClick={() => toggle((x) => !x)}>
            {expanded ? '收起' : '筛选'}
            {activeFilters ? ' · ' + activeFilters : ''}
          </button>
          {admin && (
            <select
              aria-label="办理范围"
              value={p.scope || ''}
              onChange={(e) => change({ scope: e.target.value })}
            >
              <option value="">全部人员</option>
              <option value="经办">他人申请</option>
              <option value="我的">我的申请</option>
            </select>
          )}
          {admin &&
            select(
              'dept',
              '全部部门',
              d.departments.map((x) => x.name),
            )}
          {select('category', '全部类别', categories)}
          {select('due', '跟进范围', ['未完结', '已完结', '逾期', '本周'])}
        </div>
        <div className="tools bx-more">
          <select
            aria-label="日期类型"
            value={p.basis || '提交日'}
            onChange={(e) => change({ basis: e.target.value })}
          >
            {['提交日', '发生日', '支付日'].map((v) => (
              <option key={v} value={v}>
                {v}
              </option>
            ))}
          </select>
          <ListDates list={list} />
          {p.employeeId && <span>指定人员 · {person(d, p.employeeId).name}</span>}
          <button className="link" onClick={list.reset}>
            重置筛选
          </button>
        </div>
        <Lookup {...{ admin, api, show }} />
        <p className="bx-caption">
          申请额含退回和撤回。按发生日或类别筛选时保留整单。
          {admin ? '「已支付」中的旧版记录可能缺少付款日期。' : ''}
        </p>
        <RemoteStatus request={list}>
          <WorkspaceTable
            rows={items}
            cols={cols}
            caption="费用报销单"
            pagination={pagination}
            action={(r) => {
              const first = menu(d, r)[0]
              return (
                <div className="rowActions">
                  <button onClick={() => show(r)}>详情</button>
                  {first && ['approve', 'pay', 'edit'].includes(first) && (
                    <button onClick={() => show(r, first)}>{actions[first]}</button>
                  )}
                </div>
              )
            }}
          />
        </RemoteStatus>
      </div>
    </section>
  )
}

function History({ events, payments }) {
  return (
    <details className="wide bx-history">
      <summary>办理记录 · {events.length} 次</summary>
      {!events.length && <p>尚无新版办理记录，旧版状态按原登记保留。</p>}
      {events.map((x) => {
        const payment = payments.find((p) => p.version === x.version)
        return (
          <section key={x.version}>
            <b>
              v{x.version} · {x.action}
            </b>
            <small>
              {x.actor}　{x.createdAt}
            </small>
            {x.note && <p>{x.note}</p>}
            {payment && (
              <p>
                {payment.method} · {payment.paidOn} · {money(payment.cents)}
                <br />
                流水　{payment.reference}
                {payment.reason && '　更正原因：' + payment.reason}
              </p>
            )}
            {x.before && x.before.total !== x.after.total && (
              <p>
                金额　{money(x.before.total)} → {money(x.after.total)}
              </p>
            )}
            {x.action === '重新提交' && (
              <div className="bx-diff">
                重提前　{x.before.title} · {money(x.before.total)}
                <p>{x.before.detail}</p>
                {x.before.items.map((l) => (
                  <p key={l.line}>
                    {l.spent} · {l.category} · {money(l.cents)} · {l.proof} {l.receipt}　{l.note}
                  </p>
                ))}
              </div>
            )}
          </section>
        )
      })}
    </details>
  )
}

function Summary({ r, items, admin, matches = [], historical }) {
  return (
    <div className="wide bx-summary">
      <div className="bx-line">
        <b>{r.title}</b>
        <Tag>{r.status}</Tag>
      </div>
      <p>
        {r.number} · {r.name} · {r.code} · {r.department} · v{r.version}
      </p>
      <div className="bx-line">
        <span>申请合计</span>
        <strong>{money(r.total)}</strong>
      </div>
      {historical && (
        <p className="bx-warn">命中更正前的流水号。下方显示当前流水，请展开办理记录核对原号。</p>
      )}
      {matches.length > 0 && (
        <div className="bx-alert">
          <b>同人同日同额，请核对是否重复</b>
          {matches.slice(0, 5).map((x, i) => (
            <p key={i}>
              第 {x.line} 项与{x.number === r.number ? '本单' : x.number}第 {x.otherLine} 项 · {x.spent} ·{' '}
              {money(x.cents)}
            </p>
          ))}
          <small>仅提示核对，正常的多笔同额费用可继续办理。{matches.length > 5 ? '仅列前五处。' : ''}</small>
        </div>
      )}
      {r.submitted && <p>提交于 {r.submitted}</p>}
      {r.detail && <p>补充说明　{r.detail}</p>}
      {r.employeeStatus === '离职' && <p className="bx-warn">该员工已离职，请核对原始凭证和线下支付安排。</p>}
      {!r.itemized && (
        <p className="bx-warn">
          旧版记录未分项，无法核实票据占用。
          {r.status === '已支付' ? '仅保留原支付状态。' : '支付前请申请人补齐明细，重新复核。'}
        </p>
      )}
      {items.map((l) => (
        <div key={l.line} className="bx-item">
          <div className="bx-line">
            <b>
              {l.line}. {l.category}
            </b>
            <b>{money(l.cents)}</b>
          </div>
          <p>
            {l.spent} · {l.proof} {l.receipt}
          </p>
          {l.note && <p>{l.note}</p>}
        </div>
      ))}
      {r.reviewBy && (
        <p>
          复核　{r.reviewBy} · {r.reviewAt}
        </p>
      )}
      {r.reply && <p className="bx-note">办理意见　{r.reply}</p>}
      {r.paidOn && (
        <p className="bx-note">
          已登记　{r.method} · {r.paidOn}
          <br />
          登记人　{r.payer}
          {admin && r.reference && (
            <>
              <br />
              流水　{r.reference}
            </>
          )}
        </p>
      )}
    </div>
  )
}
const blank = (spent) => ({
  spent,
  amount: '',
  note: '',
  category: categories[0],
  proof: proofs[0],
  receipt: '',
})
function ExpenseLines({ items, set, employee, today }) {
  function change(i, k, value) {
    set(items.map((x, j) => (j === i ? { ...x, [k]: value } : x)))
  }
  return (
    <div className="wide bx-lines">
      {items.map((l, i) => {
        const prefix = '第 ' + (i + 1) + ' 项'
        const field = (k, label, options) => (
          <label key={k}>
            {label}
            <select aria-label={prefix + label} value={l[k]} onChange={(e) => change(i, k, e.target.value)}>
              {options.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
        )
        const key = normalizeRef(l.receipt)
        const duplicate = key && items.slice(0, i).some((x) => normalizeRef(x.receipt) === key)
        const required = l.proof === '内部凭证' || l.category === '其他'
        return (
          <section key={i} className="bx-section">
            <div className="wide bx-line">
              <b>
                <ReceiptText size={15} />
                费用明细 {i + 1}
              </b>
              <button
                type="button"
                className="link"
                aria-label={'移除' + prefix}
                disabled={items.length === 1}
                onClick={() => set(items.filter((_, j) => i !== j))}
              >
                <Trash2 size={15} />
                移除
              </button>
            </div>
            {field('category', '费用类别', categories)}
            <label>
              发生日期
              <input
                required
                aria-label={prefix + '发生日期'}
                type="date"
                value={l.spent}
                min={employee.hireDate}
                max={today}
                onChange={(e) => change(i, 'spent', e.target.value)}
              />
            </label>
            <label>
              金额（元）
              <input
                required
                aria-label={prefix + '金额'}
                inputMode="decimal"
                placeholder="0.00"
                maxLength={12}
                value={l.amount}
                onChange={(e) => change(i, 'amount', e.target.value)}
              />
            </label>
            {field('proof', '凭证类型', proofs)}
            <label className="wide">
              票据或凭证号
              <input
                aria-label={prefix + '凭证号'}
                required
                maxLength={80}
                value={l.receipt}
                onChange={(e) => change(i, 'receipt', e.target.value)}
                placeholder={l.proof === '内部凭证' ? '请填已获批准的内部凭证编号' : '按原票填写，至少 4 位'}
              />
            </label>
            {duplicate && (
              <span className="wide bx-warn" role="alert">
                与本单其他凭证号重复
              </span>
            )}
            <label className="wide">
              费用说明{required ? '（必填）' : '（选填）'}
              <input
                aria-label={prefix + '费用说明'}
                required={required}
                maxLength={300}
                value={l.note}
                placeholder="填写用途或归档索引"
                onChange={(e) => change(i, 'note', e.target.value)}
              />
            </label>
          </section>
        )
      })}
      <button
        type="button"
        className="act"
        disabled={items.length >= maxLines}
        onClick={() => set([...items, blank(today)])}
      >
        <Plus />
        添加明细
      </button>
    </div>
  )
}

export function ExpenseEditor(props) {
  const b = props.modal.row,
    id = b.targetId || b.id
  const remote = useRemote(id ? 'expenses/detail?id=' + encodeURIComponent(id) : null)
  const stale =
    id && remote.result && b.expectedVersion != null && b.expectedVersion !== remote.result.row.version
  if (id && (!remote.result || stale)) {
    return (
      <Modal title="报销详情" close={props.close}>
        <div className="wide">
          <RemoteStatus request={remote}>
            {stale && (
              <p className="hint" role="alert">
                单据已有新进展，请关闭后刷新并核对。
              </p>
            )}
          </RemoteStatus>
        </div>
      </Modal>
    )
  }
  return <LoadedEditor {...props} info={remote.result} initial={id ? b.mode || 'view' : 'create'} />
}
function LoadedEditor({ data: d, api, close, notify, refresh, info, initial, modal }) {
  const r = info?.row,
    admin = d.user.role === 'admin'
  const [mode, to] = useState(initial)
  const [title, rename] = useState(r?.title || ''),
    [detail, describe] = useState(r?.detail || '')
  const [items, set] = useState(() =>
    info?.items?.length
      ? info.items.map(({ line, cents, ...x }) => ({ ...x, amount: amount(cents) }))
      : [{ ...blank(r ? '' : d.today), amount: r ? amount(r.total) : '' }],
  )
  const [args, update] = useState({ paidOn: d.today, method: methods[0] })
  const [err, fail] = useState(''),
    [busy, wait] = useState(false)
  const entry = mode === 'create' || mode === 'edit'
  const total = items.reduce((sum, l) => sum + (cents(l.amount) || 0), 0)
  const valid = items.every((l) => cents(l.amount) != null) && total <= maxTotal
  const me = person(d, d.user.employeeId)
  const choices = r ? menu(d, r) : []
  const titleMap = {
    create: '提交报销',
    edit: '确认重提',
    approve: '确认通过',
    return: '确认退回',
    withdraw: '确认撤回',
    reopen: '确认撤销复核',
    pay: '确认登记',
    correct: '确认更正',
  }
  const notes = { approve: '复核意见', return: '退回原因', withdraw: '撤回说明', reopen: '撤销复核原因' }
  const confirms = {
    approve: '已核对原始凭证、费用用途及合计金额',
    pay: '已核对线下付款凭据，确认实际款项已支付',
    correct: '已核对原始流水，更正不产生新的付款',
  }
  const change = (next) => {
    fail('')
    update({ paidOn: d.today, method: methods[0] })
    to(next)
  }
  const field = (k) => ({ value: args[k] || '', onChange: (e) => update({ ...args, [k]: e.target.value }) })
  async function save() {
    if (mode === 'view' || busy) return
    fail('')
    if (entry && !valid) return fail('金额必须大于 0，最多两位小数，合计不得超过 ' + money(maxTotal))
    const token = r ? { id: r.id, version: r.version } : {}
    const { paidOn, method, reference, reason, note, confirmed, original, amount: actual } = args
    const body = entry
      ? { ...token, title, detail, items }
      : mode === 'pay'
        ? { ...token, paidOn, method, reference, amount: actual, confirmed }
        : mode === 'correct'
          ? { ...token, confirmed, original, reference, reason }
          : { ...token, note, ...(mode === 'approve' ? { confirmed } : {}) }
    wait(true)
    try {
      const result = await api('expenses/' + (entry ? 'submit' : mode), body)
      close()
      notify(
        result.number +
          ' · ' +
          (mode === 'correct' ? '流水已更正，未新增付款' : mode === 'pay' ? '线下支付已登记' : result.status),
      )
      try {
        await refresh()
      } catch {
        notify('已保存，请刷新核对结果')
      }
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  const blocked = mode !== 'view' && mode !== 'create' && !choices.includes(mode)
  const buttons =
    mode === 'view' || blocked ? null : (
      <>
        {entry && (
          <span className="bx-sum">
            合计 <b>{valid ? money(total) : '待填写'}</b>
          </span>
        )}
        {r && (
          <button type="button" className="act" disabled={busy} onClick={() => change('view')}>
            返回
          </button>
        )}
        <button type="submit" className="act primary" disabled={busy}>
          {busy ? '正在办理…' : titleMap[mode]}
        </button>
      </>
    )
  return (
    <Modal
      key={mode}
      title={actions[mode]}
      className="bx-editor"
      close={close}
      busy={busy}
      error={err}
      actions={buttons}
      onSubmit={mode === 'view' || blocked ? undefined : save}
    >
      {blocked ? (
        <p className="wide hint">当前状态或权限不支持这项操作，请关闭后刷新。</p>
      ) : entry ? (
        <>
          <div className="wide bx-help">
            <b>
              {me.name} · {me.code}
            </b>
            <p>每张凭证填一项。凭证原件按公司要求保管，请勿录入银行卡号或证件号码。</p>
            {r?.reply && <p>上次意见　{r.reply}</p>}
          </div>
          <label className="wide">
            费用事由
            <input
              required
              maxLength={120}
              value={title}
              placeholder="例如 杭州客户现场差旅"
              onChange={(e) => rename(e.target.value)}
            />
          </label>
          <ExpenseLines {...{ items, set, employee: me, today: d.today }} />
          <label className="wide">
            补充说明（选填）
            <textarea rows={2} maxLength={2000} value={detail} onChange={(e) => describe(e.target.value)} />
          </label>
          <p className="wide hint">
            提交后交其他管理员复核，建议跟进日为 {addDays(d.today, 7)}。待核实时可自行撤回。
          </p>
        </>
      ) : (
        <>
          <Summary
            r={r}
            items={info.items}
            admin={admin}
            matches={info.matches}
            historical={modal.row?.historical}
          />
          {mode === 'view' && (
            <>
              {choices.length > 0 && (
                <div className="wide bx-controls">
                  {choices.map((key, i) => (
                    <button
                      key={key}
                      type="button"
                      className={
                        'act ' +
                        (i === 0 && !['return', 'withdraw', 'correct'].includes(key) ? 'primary' : '')
                      }
                      onClick={() => change(key)}
                    >
                      {actions[key]}
                    </button>
                  ))}
                </div>
              )}
              {r.status === '已支付' && (
                <p className="wide hint">
                  本单只登记线下支付结果，未向银行发起指令。如到账有疑问，请联系经办人。
                </p>
              )}
              <History {...info} />
            </>
          )}
          {notes[mode] && (
            <label className="wide">
              {notes[mode]}
              {['approve', 'withdraw'].includes(mode) ? '（选填）' : ''}
              <textarea
                rows={3}
                required={!['approve', 'withdraw'].includes(mode)}
                {...field('note')}
                maxLength={500}
                placeholder="申请人可见"
              />
            </label>
          )}
          {mode === 'return' && <p className="wide hint">退回后释放凭证号，员工可补充明细后重提。</p>}
          {mode === 'withdraw' && <p className="wide hint">撤回后释放凭证号，原始记录仍可追溯。</p>}
          {mode === 'reopen' && <p className="wide hint">本单将回到待核实，支付登记前必须重新复核。</p>}
          {mode === 'pay' && (
            <>
              <p className="wide hint">
                只登记已完成的线下付款，不发起转账。确认后不允许重复登记或撤销。金额和日期请仔细核对。
              </p>
              <label>
                支付方式
                <select {...field('method')}>
                  {methods.map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
              </label>
              <label>
                实际支付日期
                <input
                  type="date"
                  required
                  min={r.reviewAt.slice(0, 10)}
                  max={d.today}
                  {...field('paidOn')}
                />
              </label>
              <label>
                实付金额（元）
                <input
                  inputMode="decimal"
                  required
                  {...field('amount')}
                  maxLength={12}
                  placeholder="对照实付凭据填写"
                />
              </label>
              <label>
                支付流水号
                <input
                  required
                  {...field('reference')}
                  maxLength={80}
                  placeholder="至少 4 位，现金填凭证号"
                />
              </label>
            </>
          )}
          {mode === 'correct' && (
            <>
              <p className="wide hint">
                只更正支付流水号。原号和新号均保留占用，金额、支付日期和状态保持不变。
              </p>
              <label>
                原流水号
                <input required {...field('original')} maxLength={80} />
              </label>
              <label>
                新流水号
                <input required {...field('reference')} maxLength={80} />
              </label>
              <label className="wide">
                更正原因（仅管理员）
                <textarea rows={2} required {...field('reason')} maxLength={500} />
              </label>
            </>
          )}
          {confirms[mode] && (
            <label className="wide check">
              <input
                type="checkbox"
                required
                checked={!!args.confirmed}
                onChange={(e) => update({ ...args, confirmed: e.target.checked })}
              />
              {confirms[mode]}
            </label>
          )}
        </>
      )}
    </Modal>
  )
}
