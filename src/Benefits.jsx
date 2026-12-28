import React, { useState } from 'react'
import Papa from 'papaparse'
import { ArrowLeft, Plus, Download, Search, ChevronRight, FileCheck, Trash2 } from 'lucide-react'
import { useRemote } from './remote'
import { Modal, RemoteStatus } from './ui'
import { WorkspaceTable, Tag } from './Table'
import { money, download, addDays } from './shared'
import { fen, yuan } from '../shared/pay.js'
import {
  centsText,
  benefitKinds,
  memberActions,
  billActions,
  billing,
  normalizeRates,
  rateFor,
} from '../shared/benefits.js'
import './benefits.css'

const root = 'benefits/'
const cash = (n) => (n == null ? '—' : money(yuan(n)))
const difference = (n) => (n == null ? '—' : n ? (n > 0 ? '+' : '−') + cash(Math.abs(n)) : '持平')
const baseRule = (label = '', kind = '社保') => ({
  label,
  kind,
  ownRate: '',
  companyRate: '',
  ownFixed: '',
  companyFixed: '',
})
const openForm = (open, mode, params = {}) => open('record', { app: 'benefit', mode, ...params })
const delta = (r, key) => (r.previous && r[key] != null ? difference(r[key] - r.previous[key]) : '—')
const projectTitle = (x) => x.name + (x.location ? ' · ' + x.location : '')
const pageTitle = {
  增员: '新增参保',
  调整: '调整参保方案或基数',
  停保: '办理停保',
  登记: '登记月度账单',
  重算: '重算未公开草稿',
  公开: '公开本人明细',
  更正: '更正已公开金额',
  撤销公开: '撤销公开并取消账单',
  取消草稿: '取消未公开草稿',
  对账: '记录工资核对结论',
}
function Head({ title, subtitle, back, children }) {
  return (
    <div className="workhead bf-head">
      <div>
        <h1>{title}</h1>
        <p>{subtitle}</p>
      </div>
      <div className="buttons">
        <button className="act" onClick={back}>
          <ArrowLeft />
          返回
        </button>
        {children}
      </div>
    </div>
  )
}
function Summary({ pairs }) {
  return (
    <div className="bf-summary">
      {pairs.map(([label, value]) => (
        <div key={label}>
          <span>{label}</span>
          <b>{value}</b>
        </div>
      ))}
    </div>
  )
}
function Comparison({ value }) {
  if (!value) return null
  return (
    <div className="bf-check">
      <div className="bf-flex">
        <b>{value.status}</b>
        <Tag>{value.review}</Tag>
      </div>
      <p>工资单　{value.payStatus || '未找到有效工资单'}</p>
      {value.lines.map((x) => (
        <div key={x.kind}>
          <strong>{x.kind}{x.issue?' · '+x.issue:''}</strong>　个人 {cash(x.own)}，工资扣项 {cash(x.deducted)}
          <br />
          工资扣项减个人核定额　{difference(x.delta)}
        </div>
      ))}
      <p>只比对“社保个人部分”和“个人公积金”两个扣减项目。工资合并扣款不拆分，其他福利不参与。</p>
    </div>
  )
}
function BillLines({ items, privateView = false }) {
  return (
    <div className="bf-lines">
      {items.map((x) => (
        <article key={x.label}>
          <b>{x.label}</b> · {x.kind}
          <p>
            个人 <b>{cash(x.own)}</b>　单位 <b>{cash(x.company)}</b>
          </p>
          {privateView && (
            <>
              <p>基数 {cash(x.base)} · 参考额按每项四舍五入至分</p>
              <p>
                个人 {centsText(x.ownRate)}% + {cash(x.ownFixed)} → {cash(x.expectedOwn)}
                <br />
                单位 {centsText(x.companyRate)}% + {cash(x.companyFixed)} → {cash(x.expectedCompany)}
              </p>
              {x.adjusted && <p className="bf-warn">核定金额与参考额不同</p>}
            </>
          )}
        </article>
      ))}
    </div>
  )
}
function Statement({ result, form }) {
  const { bill, employee, history, reviews, comparison } = result
  return form(
    bill.month + ' 社保与福利',
    '',
    null,
    <>
      {employee && (
        <div className="wide bf-flex">
          <b>
            {employee.code} · {employee.name}
          </b>
          <Tag>{bill.status}</Tag>
        </div>
      )}
      <div className="wide">
        <Summary
          pairs={[
            ['个人核定', cash(bill.own)],
            ['单位核定', cash(bill.company)],
          ]}
        />
        {result.plan && (
          <p>
            方案 {result.plan}　{result.effective} 版
          </p>
        )}
        <BillLines items={bill.items} privateView={!!employee} />
        <p className="bf-muted">
          {bill.published && '公开时间 ' + bill.published + '。'}金额由企业登记，不代表已经实际扣款或缴费。
        </p>
        <Comparison value={comparison} />
        {!!reviews?.length && (
          <details>
            <summary>人工核对记录（{reviews.length}）</summary>
            {reviews.map((r) => (
              <p key={r.id}>
                {r.createdAt} · {r.actor} · {r.outcome} · {r.comparison.status}
                <br />
                {r.note}
              </p>
            ))}
          </details>
        )}
        {!!history?.length && (
          <details>
            <summary>账单记录（{history.length}）</summary>
            {history.map((x) => (
              <details key={x.after.version}>
                <summary>
                  {x.action}　{x.actor} · {x.createdAt}
                </summary>
                <p>{x.reason}</p>
                {x.before && (
                  <p>
                    上版个人 {cash(x.before.own)}　单位 {cash(x.before.company)}
                  </p>
                )}
                <BillLines items={x.after.items} privateView />
              </details>
            ))}
          </details>
        )}
      </div>
    </>,
  )
}
function LegacyForm({ form, d, old }) {
  const admin = d.user.role === 'admin'
  const [row, set] = useState(
    old || {
      employeeId: d.user.employeeId,
      title: '',
      due: d.today,
      status: '待办理',
      detail: '',
      amount: '',
    },
  )
  const locked = d.lockedMonths.includes((old?.due || row.due).slice(0, 7))
  const editable = admin && (!old || !locked)
  const input = (key) => ({
    disabled: !editable,
    value: row[key],
    onChange: (e) => set({ ...row, [key]: e.target.value }),
  })
  return form(
    old ? '福利旧台账' : '补录旧台账',
    editable ? '保存旧台账' : '',
    () => ['record', { ...row, app: 'benefit' }],
    <>
      <p className="wide hint">
        旧记录保留原金额，个人部分和单位部分未拆分，不纳入月度账单、工资对账或年报。
        {locked ? '该月份已锁定。' : ''}
      </p>
      {admin && (
        <label>
          员工
          <select aria-label="员工" {...input('employeeId')} disabled={!!old || !editable}>
            {d.employees.map((e) => (
              <option key={e.id} value={e.id}>
                {e.code} · {e.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        日期
        <input required type="date" {...input('due')} />
      </label>
      <label className="wide">
        福利项目或参保月份
        <input required maxLength={120} {...input('title')} />
      </label>
      <label>
        金额（元）
        <input required type="number" step=".01" min="0" max="100000000" {...input('amount')} />
      </label>
      <label>
        状态
        <select aria-label="状态" {...input('status')}>
          {['待办理', '已办理', '已停止'].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      <label className="wide">
        办理说明
        <textarea rows={3} maxLength={2000} {...input('detail')} />
      </label>
    </>,
    locked,
  )
}
function PlanForm({ form, d, target }) {
  const plan = target.plan,
    archive = target.mode === 'archive',
    latest = plan?.rates[0]
  const now = target.month || d.today.slice(0, 7)
  const min = latest ? addDays(latest.effective + '-01', 32).slice(0, 7) : '1900-01'
  const [r, set] = useState({
    name: plan?.name || '',
    location: plan?.location || '',
    effective: min > now ? min : now,
    reason: '',
  })
  const [items, edit] = useState(
    latest
      ? latest.items.map((i) => ({
          ...i,
          ownRate: centsText(i.ownRate),
          companyRate: centsText(i.companyRate),
          ownFixed: centsText(i.ownFixed),
          companyFixed: centsText(i.companyFixed),
        }))
      : [baseRule()],
  )
  const input = (k) => ({ value: r[k], onChange: (e) => set({ ...r, [k]: e.target.value }) })
  const title = archive ? (plan.archived ? '恢复方案' : '停用方案') : plan ? '新增生效版本' : '新增方案'
  function patch(index, p) {
    edit(items.map((x, i) => (i === index ? { ...x, ...p } : x)))
  }
  return form(
    title,
    title,
    () => {
      if (!archive) normalizeRates(items)
      return [
        'plan',
        {
          ...r,
          items,
          action: archive ? 'archive' : plan ? 'revise' : 'create',
          archived: !plan?.archived,
          id: plan?.id,
          version: plan?.version,
        },
      ]
    },
    <>
      {plan ? (
        <div className="wide hint">
          {projectTitle(plan)} · 最新版本自 {latest.effective} 起生效
        </div>
      ) : (
        <>
          <label>
            方案名称
            <input maxLength={50} required {...input('name')} />
          </label>
          <label>
            适用地区或团队
            <input maxLength={50} {...input('location')} />
          </label>
        </>
      )}
      {!archive ? (
        <>
          <label className="wide">
            生效月份
            <input type="month" min={min} max="2199-12" required {...input('effective')} />
          </label>
          <div className="wide bf-rules">
            <p>
              个人和单位分别依据员工基数 × 企业填写的比例 +
              固定金额给出参考值。比例按百分数填写，空白按零。其他福利仅填固定金额。
            </p>
            {items.map((x, i) => (
              <article key={i}>
                <div className="bf-flex">
                  <strong>项目 {i + 1}</strong>
                  <button
                    className="link"
                    type="button"
                    aria-label={'移除项目 ' + (i + 1)}
                    disabled={items.length === 1}
                    onClick={() => edit(items.filter((_, j) => i !== j))}
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
                <div className="bf-pair">
                  <label>
                    项目名称
                    <input
                      required
                      maxLength={32}
                      value={x.label}
                      aria-label={'项目名称 ' + (i + 1)}
                      onChange={(e) => patch(i, { label: e.target.value })}
                    />
                  </label>
                  <label>
                    类别
                    <select
                      aria-label={'项目类别 ' + (i + 1)}
                      value={x.kind}
                      onChange={(e) =>
                        patch(i, {
                          kind: e.target.value,
                          ...(e.target.value === '其他福利' ? { ownRate: '', companyRate: '' } : {}),
                        })
                      }
                    >
                      {benefitKinds.map((k) => (
                        <option key={k}>{k}</option>
                      ))}
                    </select>
                  </label>
                  {[
                    ['ownRate', '个人比例（%）'],
                    ['companyRate', '单位比例（%）'],
                    ['ownFixed', '个人固定（元）'],
                    ['companyFixed', '单位固定（元）'],
                  ].map(([k, label]) => {
                    const rate = k.endsWith('Rate')
                    return (
                      <label key={k}>
                        {label}
                        <input
                          type="number"
                          step=".01"
                          inputMode="decimal"
                          min="0"
                          max={rate ? 100 : 1e9}
                          disabled={rate && x.kind === '其他福利'}
                          value={x[k]}
                          aria-label={label + ' ' + (i + 1)}
                          onChange={(e) => patch(i, { [k]: e.target.value })}
                        />
                      </label>
                    )
                  })}
                </div>
              </article>
            ))}
            <button
              type="button"
              className="act"
              disabled={items.length >= 20}
              onClick={() => edit([...items, baseRule()])}
            >
              <Plus />
              添加项目
            </button>
          </div>
        </>
      ) : (
        <p className="wide bf-muted">停用后不可新增参保或改用此方案，原在保人员及历史账单不变。</p>
      )}
      <label className="wide">
        方案说明
        <textarea rows={2} maxLength={300} required {...input('reason')} />
      </label>
    </>,
  )
}
export function BenefitEditor({ data: d, modal, api, notify, refresh, close }) {
  const target = modal.row,
    mode = target.mode,
    id = target.targetId || target.id
  const [busy, wait] = useState(false),
    [error, report] = useState('')
  const request = useRemote(
    id ? root + (mode === 'history' ? 'history?employeeId=' : 'item?id=') + encodeURIComponent(id) : null,
  )
  function form(title, action, build, content, disabled = false) {
    async function submit() {
      if (!action || disabled || busy) return
      wait(true)
      report('')
      try {
        const [path, body] = build()
        await api(path === 'record' ? 'record' : root + path, body)
        close()
        try {
          await refresh()
          notify(action + '成功')
        } catch {
          notify('已保存，请刷新页面')
        }
      } catch (e) {
        report(e.message)
      } finally {
        wait(false)
      }
    }
    return (
      <Modal
        className="bf-editor"
        {...{ title, busy, error, close }}
        onSubmit={action ? submit : null}
        actions={
          action ? (
            <button className="act primary" disabled={busy || disabled}>
              {action}
            </button>
          ) : null
        }
      >
        {content}
      </Modal>
    )
  }
  if (id && !request.result) return form('社保与福利', '', null, <RemoteStatus request={request} />)
  if (mode === 'history')
    return form(
      '参保变更记录',
      '',
      null,
      <div className="wide bf-lines">
        {request.result.rows.length === 0 && <p>暂无参保变更记录。</p>}
        {request.result.rows.map((x, i) => (
          <article key={i}>
            <b>
              {x.month} · {x.kind}　{x.plan}
            </b>
            {x.plan && (
              <p>
                社保基数 {cash(x.socialBase)}　公积金基数 {cash(x.fundBase)}
              </p>
            )}
            <p>
              {x.actor} · {x.createdAt}　{x.reason}
            </p>
          </article>
        ))}
      </div>,
    )
  if (['plan', 'archive'].includes(mode)) return <PlanForm {...{ d, form, target }} />
  if (request.result?.bill) return <Statement form={form} result={request.result} />
  return <LegacyForm d={d} form={form} old={request.result?.legacy} />
}

function PublicRecords({ d, open, admin, target, initialMonth }) {
  const [q, search] = useState(''),
    [month, setMonth] = useState(initialMonth || '')
  const req = useRemote(root + 'published?month=' + month, d.revision)
  const rows = (req.result?.rows || []).filter(
    (x) =>
      (!target || x.employeeId === target) &&
      [x.title, x.name, x.code].join(' ').toLowerCase().includes(q.trim().toLowerCase()),
  )
  const cols = [
    ['项目', 'title'],
    ...(admin ? [['员工', (r) => r.code + ' · ' + r.name]] : []),
    ['日期', 'due'],
    ['来源', (r) => (r.published ? '月度明细' : '旧台账')],
    ['金额', 'amount', money],
    ['状态', 'status', (x) => <Tag>{x}</Tag>],
  ]
  return (
    <>
      <p className="bf-help">
        {admin
          ? '原单项记录仍可办理，不拆分、也不计入新账单。'
          : '仅可查看本人的已公开月度明细和旧台账。新明细列表金额为个人核定额，旧台账金额未拆分。'}
      </p>
      <section className="paper">
        <div className="tools">
          <label className="query">
            <Search />
            <input
              aria-label="搜索福利记录"
              type="search"
              placeholder={admin ? '工号、姓名或项目' : '搜索福利项目'}
              value={q}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <input
            aria-label="记录月份"
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
          />
          {month && (
            <button className="link" onClick={() => setMonth('')}>
              全部月份
            </button>
          )}
          {admin && (
            <button className="act" onClick={() => openForm(open, 'legacy')}>
              <Plus />
              补录旧台账
            </button>
          )}
        </div>
        <RemoteStatus request={req}>
          <WorkspaceTable
            rows={rows}
            cols={cols}
            action={(r) => (
              <div className="rowActions">
                <button onClick={() => open('record', { app: 'benefit', id: r.id })}>
                  {admin ? '办理' : '查看'}
                </button>
              </div>
            )}
          />
        </RemoteStatus>
      </section>
    </>
  )
}
function Plans({ plans, open, month }) {
  const [q, search] = useState('')
  const selected = plans.filter((x) => projectTitle(x).toLowerCase().includes(q.trim().toLowerCase()))
  return (
    <section className="paper bf-pad">
      <div className="bf-flex">
        <label className="query">
          <Search />
          <input
            type="search"
            aria-label="查找企业方案"
            placeholder="方案、地区或团队"
            value={q}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <button className="act primary" onClick={() => openForm(open, 'plan', { month })}>
          <Plus />
          新增方案
        </button>
      </div>
      <p className="bf-help">
        企业自行维护项目与生效月，版本保留历史。调整参考参数后，已生成的未公开账单需要重新核对。
      </p>
      <div className="bf-grid">
        {selected.map((plan) => {
          const current = rateFor(plan, month)
          return (
            <article key={plan.id}>
              <div className="bf-flex">
                <h3>{projectTitle(plan)}</h3>
                <Tag>{plan.archived ? '停用' : '启用'}</Tag>
              </div>
              <p>
                {current
                  ? current.effective + ' 起生效 · ' + current.items.length + ' 项'
                  : month + ' 尚未生效'}
              </p>
              <details>
                <summary>方案版本（{plan.rates.length}）</summary>
                {plan.rates.map((x) => (
                  <section key={x.id}>
                    <b>
                      {x.effective} 起　{x.actor}
                    </b>
                    {x.items.map((row) => (
                      <p key={row.label}>
                        {row.label} · {row.kind}
                        <br />
                        个人 {centsText(row.ownRate)}% + {cash(row.ownFixed)}
                        <br />
                        单位 {centsText(row.companyRate)}% + {cash(row.companyFixed)}
                      </p>
                    ))}
                    <p>{x.reason}</p>
                  </section>
                ))}
              </details>
              <div className="buttons">
                {!plan.archived && (
                  <button className="act" onClick={() => openForm(open, 'plan', { plan, month })}>
                    新增版本
                  </button>
                )}
                <button className="link" onClick={() => openForm(open, 'archive', { plan })}>
                  {plan.archived ? '恢复方案' : '停用方案'}
                </button>
              </div>
            </article>
          )
        })}
      </div>
      {!selected.length && <p className="empty">暂无匹配方案。请先建立企业方案，再到参保档案办理增员。</p>}
    </section>
  )
}
function Annual({ month, revision, report, go }) {
  const req = useRemote(root + 'annual?month=' + month, revision)
  const rows = req.result?.rows || []
  const total = (key) => rows.reduce((n, x) => n + x[key], 0)
  return (
    <section className="paper bf-pad">
      <div className="bf-flex">
        <h2>{month.slice(0, 4)} 年费用汇总</h2>
        <button className="act" onClick={() => report('annual')}>
          <Download />
          导出年度汇总
        </button>
      </div>
      <p>按有效账单统计，包含待公开草稿，不含已取消、旧台账或实际扣缴数据。变更按当月办理次数计。</p>
      <RemoteStatus request={req}>
        <Summary
          pairs={[
            ['账单人次', total('count')],
            ['公开人次', total('published')],
            ['个人合计', cash(total('own'))],
            ['单位合计', cash(total('company'))],
          ]}
        />
        <WorkspaceTable
          caption="年度费用汇总"
          rows={rows}
          cols={[
            ['月份', 'month'],
            ['增员', 'joins'],
            ['调整', 'changes'],
            ['停保', 'stops'],
            ['账单人数', 'count'],
            ['已公开', 'published'],
            ['个人合计', 'own', cash],
            ['单位合计', 'company', cash],
          ]}
          action={(r) => (
            <div className="rowActions">
              <button onClick={() => go(r.month)}>查账单</button>
            </div>
          )}
        />
      </RemoteStatus>
    </section>
  )
}
function boardAction(row, action) {
  const active = row.membership === '在保'
  if (action === '增员') return row.eligible && !active
  if (action === '调整') return row.eligible && active && row.status !== '已公开'
  if (action === '停保') return active && ['未登记', '已取消'].includes(row.status)
  if (action === '登记') return active && row.eligible && ['未登记', '已取消'].includes(row.status)
  if (action === '对账') return row.comparison && !row.stale
  if (action === '更正' || action === '撤销公开') return row.status === '已公开'
  return row.status === '待公开' && (action !== '公开' || !row.stale)
}
function Roster({ data, month, open, isBill, d, report, start, target }) {
  const [q, search] = useState(''),
    [dept, choose] = useState(''),
    [filter, setFilter] = useState(''),
    [selection, pick] = useState([]),
    [action, setAction] = useState(isBill ? '登记' : '增员')
  const [scheme, setPlan] = useState(''),
    [only, ready] = useState(false)
  const choices = isBill ? billActions : memberActions
  const filters = isBill
    ? [
        '待登记',
        '待公开',
        '已公开',
        '已取消',
        '须重算',
        '核定额变化',
        '合计持平',
        '上月无账单',
        '本月无账单',
        '工资差异',
        '需复核',
        '待处理',
      ]
    : ['在保', '未增员', '已停保', '本月入职', '本月离职', '任职期外仍在保']
  const rows = data.roster.filter((r) => {
    if (target && r.id !== target) return false
    if (!target && isBill && r.membership !== '在保' && !r.billId && !r.previous) return false
    if (
      (dept && r.department !== dept) ||
      (scheme && r.planId !== scheme) ||
      (only && !boardAction(r, action))
    )
      return false
    if (![r.name, r.code, r.department].join(' ').toLowerCase().includes(q.trim().toLowerCase())) return false
    if (!filter) return true
    if (filter === '待登记') return boardAction(r, '登记')
    if (filter === '工资差异') return r.comparison && !['一致', '无对应项'].includes(r.comparison.status)
    return [r.membership, r.status, r.trend, r.comparison?.review, ...r.flags].includes(filter)
  })
  const total = (key) => rows.reduce((n, r) => n + (r[key] || 0), 0)
  const valid = rows.filter((r) => boardAction(r, action))
  const checked = valid.filter((r) => selection.includes(r.id))
  const all = valid.length > 0 && valid.length === checked.length
  const locked = data.locked
  const ids = rows.map((r) => r.id)
  function alter(set) {
    return (e) => {
      pick([])
      set(e.target.value)
    }
  }
  const cols = [
    [
      '选择',
      'id',
      (id, r) => (
        <input
          type="checkbox"
          aria-label={'选择 ' + r.code}
          disabled={locked || !boardAction(r, action)}
          checked={selection.includes(id) && !!boardAction(r, action)}
          onChange={(e) => pick(e.target.checked ? [...selection, id] : selection.filter((x) => x !== id))}
        />
      ),
    ],
    [
      '员工',
      'name',
      (name, r) => (
        <div className="bf-cell">
          <b>{name}</b>
          <small>
            {r.code} · {r.department}
          </small>
        </div>
      ),
    ],
    [
      '参保方案',
      'plan',
      (plan, r) => (
        <div className="bf-cell">
          {plan || '—'}
          <small>
            {r.membership}
            {r.effective ? ' · ' + r.effective + ' 起' : ''}
          </small>
          {r.originalPlan && r.originalPlan !== plan && (
            <small className="bf-warn">账单原方案 · {r.originalPlan}</small>
          )}
        </div>
      ),
    ],
    ...(isBill
      ? [
          [
            '个人核定',
            'own',
            (v, r) => (
              <div className="bf-cell">
                {cash(v)}
                <small>较上月 {delta(r, 'own')}</small>
              </div>
            ),
          ],
          [
            '单位核定',
            'company',
            (v, r) => (
              <div className="bf-cell">
                {cash(v)}
                <small>较上月 {delta(r, 'company')}</small>
              </div>
            ),
          ],
          [
            '状态',
            'status',
            (s, r) => (
              <div className="bf-cell">
                <Tag>{s}</Tag>
                {r.trend && <small>{r.trend}</small>}
                {r.stale && <small className="bf-warn">须重算</small>}
              </div>
            ),
          ],
          [
            '工资对账',
            'comparison',
            (c) =>
              c ? (
                <div className="bf-cell">
                  {c.status}
                  <small>{c.review}</small>
                </div>
              ) : (
                '—'
              ),
          ],
        ]
      : [
          ['社保基数', 'socialBase', cash],
          ['公积金基数', 'fundBase', cash],
          ['核查提示', 'flags', (v) => <span className="bf-note">{v.join(' · ') || '—'}</span>],
        ]),
  ]
  const metrics = isBill
    ? [
        ['待登记', rows.filter((r) => boardAction(r, '登记')).length],
        ['已公开', rows.filter((r) => r.status === '已公开').length],
        ['个人合计', cash(total('own'))],
        ['单位合计', cash(total('company'))],
      ]
    : [
        ['当前名单', rows.length],
        ['在保人数', rows.filter((r) => r.membership === '在保').length],
        ['待增员', rows.filter((r) => boardAction(r, '增员')).length],
        ['任职期外仍在保', rows.filter((r) => r.flags.includes('任职期外仍在保')).length],
      ]
  return (
    <section className="paper">
      <div className="tools bf-filters">
        <label className="query">
          <Search />
          <input
            aria-label="搜索参保员工"
            type="search"
            value={q}
            onChange={alter(search)}
            placeholder="工号、姓名或部门"
          />
        </label>
        <select aria-label="部门筛选" value={dept} onChange={alter(choose)}>
          <option value="">全部部门</option>
          {d.departments.map((x) => (
            <option key={x.id}>{x.name}</option>
          ))}
        </select>
        <select aria-label="方案筛选" value={scheme} onChange={alter(setPlan)}>
          <option value="">全部方案</option>
          {data.plans.map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
        </select>
        <select aria-label="办理情况筛选" value={filter} onChange={alter(setFilter)}>
          <option value="">全部状态</option>
          {filters.map((f) => (
            <option key={f}>{f}</option>
          ))}
        </select>
        <button
          className="act"
          disabled={!ids.length}
          onClick={() => report(isBill ? 'items' : 'members', ids)}
        >
          <Download />
          {isBill ? '导出明细' : '导出名单'}
        </button>
        {isBill && (
          <button className="act" disabled={!ids.length} onClick={() => report('changes', ids)}>
            导出月差异
          </button>
        )}
        {isBill && (
          <button className="act" disabled={!ids.length} onClick={() => report('compare', ids)}>
            导出对账表
          </button>
        )}
      </div>
      <Summary pairs={metrics} />
      {locked ? (
        <p className="bf-warn bf-select">{month} 已锁定，仅可查阅和导出。</p>
      ) : (
        <div className="bf-select">
          <select aria-label="批量办理" value={action} onChange={alter(setAction)}>
            {choices.map((x) => (
              <option key={x} value={x}>
                {pageTitle[x]}
              </option>
            ))}
          </select>
          <label className="bf-choice">
            <input
              type="checkbox"
              checked={only}
              onChange={(e) => {
                ready(e.target.checked)
                pick([])
              }}
            />
            只看可选人员
          </label>
          <label className="bf-choice">
            <input
              type="checkbox"
              disabled={!valid.length}
              checked={all}
              onChange={(e) => pick(e.target.checked ? valid.map((r) => r.id) : [])}
            />
            全选可选人员（{valid.length}）
          </label>
          <button
            className="act primary"
            disabled={!checked.length || checked.length > 500}
            onClick={() => start({ action, month, people: checked, plans: data.plans })}
          >
            办理 {checked.length} 人<ChevronRight />
          </button>
        </div>
      )}
      <WorkspaceTable
        caption={isBill ? '月度账单' : '参保名单'}
        key={[q, dept, filter, scheme, only, action].join('|')}
        rows={rows}
        cols={cols}
        action={(r) => (
          <div className="rowActions">
            {isBill && r.billId ? (
              <button onClick={() => openForm(open, 'bill', { targetId: r.billId })}>明细</button>
            ) : (
              <button onClick={() => openForm(open, 'history', { targetId: r.id })}>记录</button>
            )}
          </div>
        )}
      />
      <p className="bf-foot">
        勾选范围和导出均按当前筛选。
        {isBill
          ? '个人和单位合计包含未公开草稿，差额按本月减上月计算，缺少任一月份账单时留空。'
          : '每人同月使用一套方案，停保自所选月起不再登记。'}
        一次最多办理 500 人。
      </p>
    </section>
  )
}

const baseCols = ['工号', '月份', '社保基数', '公积金基数']
const itemCols = ['工号', '月份', '项目', '个人核定（元）', '单位核定（元）']
function sheetTemplate(batch, preview) {
  const lines = billing.includes(batch.action)
  if (!lines) return [baseCols, ...batch.people.map((p) => [p.code, batch.month, '', ''])]
  return [
    itemCols,
    ...(preview?.rows || []).flatMap((x) =>
      (x.items || []).map((it) => [x.code, batch.month, it.label, '', '']),
    ),
  ]
}
async function parseSheet(file, batch, preview) {
  if (!file || !file.size || file.size > 1500000 || !file.name.toLowerCase().endsWith('.csv'))
    throw Error('请选择不超过 1.5 MB 的 UTF-8 CSV 文件')
  let text
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  } catch {
    throw Error('请先另存为 UTF-8 CSV')
  }
  const { data, errors, meta } = Papa.parse(text, { delimiter: ',', preview: 10003 })
  if (errors.length || meta.truncated) throw Error('文件格式错误或超出 10000 行明细')
  while (data.length && data.at(-1).length === 1 && data.at(-1)[0] === '') data.pop()
  const template = sheetTemplate(batch, preview)
  const matched = (x, y) => x.length === y.length && x.every((v, i) => v.trim() === y[i])
  if (!matched(data[0] || [], template[0]) || data.length > 10001)
    throw Error('请使用当前步骤下载的表头，最多 10000 行明细')
  const itemized = billing.includes(batch.action)
  const byCode = new Map(batch.people.map((x) => [x.code.toLowerCase(), x.id]))
  const labels = new Set(template.slice(1).map((x) => JSON.stringify([x[0].toLowerCase(), x[2]])))
  const seen = new Set(),
    edits = {}
  for (const [i, row] of data.slice(1).entries()) {
    const [code, month, label] = row.map((x) => x.trim())
    const employeeId = byCode.get(code.toLowerCase())
    const key = JSON.stringify([code.toLowerCase(), itemized ? label : null])
    const line = '第 ' + (i + 2) + ' 行'
    if (
      row.length !== template[0].length ||
      month !== batch.month ||
      !employeeId ||
      (itemized && !labels.has(key))
    )
      throw Error(line + '列数、工号、月份或项目不匹配')
    if (seen.has(key)) throw Error(line + '与其他行重复')
    seen.add(key)
    const [v1, v2] = row.slice(-2).map((s) => s.trim())
    if (!v1 && !v2) continue
    if (v1) fen(v1, line + '第一列金额')
    if (v2) fen(v2, line + '第二列金额')
    const current = (edits[employeeId] ??= { employeeId })
    if (itemized) {
      const values = { label }
      if (v1) values.own = v1
      if (v2) values.company = v2
      ;(current.items ??= []).push(values)
    } else {
      if (v1) current.socialBase = v1
      if (v2) current.fundBase = v2
    }
  }
  if (!Object.keys(edits).length) throw Error('未填写任何金额，请核对文件')
  return edits
}
function AmountLine({ item, values, onChange, code }) {
  return (
    <article>
      <strong>
        {item.label} · {item.kind}
      </strong>
      <p>
        基数 {cash(item.base)}　个人 {centsText(item.ownRate)}% + {cash(item.ownFixed)}，单位{' '}
        {centsText(item.companyRate)}% + {cash(item.companyFixed)}
      </p>
      <div className="bf-pair">
        {[
          ['own', '个人核定', 'expectedOwn'],
          ['company', '单位核定', 'expectedCompany'],
        ].map(([key, label, estimate]) => (
          <label key={key}>
            {label}（元）
            <input
              type="number"
              min="0"
              step=".01"
              inputMode="decimal"
              max="1000000000"
              aria-label={code + ' ' + item.label + ' ' + label}
              value={values?.[key] ?? centsText(item[key])}
              onChange={(e) => onChange(key, e.target.value)}
            />
            <small>参考 {cash(item[estimate])}</small>
          </label>
        ))}
      </div>
    </article>
  )
}
function PreviewRows({ rows, action, edits, patch, busy }) {
  const [q, search] = useState(''),
    [page, turn] = useState(0),
    [issues, only] = useState(false)
  const selected = rows.filter(
    (r) =>
      [r.name, r.code, r.department].join(' ').toLowerCase().includes(q.trim().toLowerCase()) &&
      (!issues || r.error || r.adjusted || r.warning || r.flags?.length),
  )
  const size = 12
  const bases = ['增员', '调整'].includes(action)
  const itemized = billing.includes(action)
  function amount(id, label, key, value) {
    const items = edits[id]?.items || []
    const prior = items.find((x) => x.label === label)
    patch(id, { items: [...items.filter((x) => x.label !== label), { ...prior, label, [key]: value }] })
  }
  return (
    <section className="paper bf-pad">
      <div className="bf-flex">
        <h2>人员与明细 · {selected.length} 人</h2>
        <div className="buttons">
          <label className="query">
            <Search />
            <input
              aria-label="搜索预检名单"
              type="search"
              value={q}
              placeholder="工号、姓名或部门"
              onChange={(e) => {
                search(e.target.value)
                turn(0)
              }}
            />
          </label>
          <label className="bf-choice">
            <input
              type="checkbox"
              checked={issues}
              onChange={(e) => {
                only(e.target.checked)
                turn(0)
              }}
            />
            只看提示
          </label>
        </div>
      </div>
      <p>
        展开逐人核对{itemized ? '，可填写个人和单位实际核定额' : bases ? '，可为个别员工另填基数' : ''}
        。筛选不影响整批提交。
      </p>
      {selected.slice(page * size, (page + 1) * size).map((r) => {
        const edit = edits[r.employeeId]
        return (
          <details className="bf-check-row" key={r.employeeId}>
            <summary>
              <span>
                <b>{r.name}</b>　{r.code}
                <small>{r.department || ''}</small>
              </span>
              <span>
                {r.plan || r.before?.plan || '—'}
                <small>{r.unchanged ? '无变化' : r.membership || r.comparison?.status || ''}</small>
              </span>
              <span>
                个人 {cash(r.own)}
                <small>单位 {cash(r.company)}</small>
              </span>
              <span>
                {r.error ? '需修正' : r.adjusted ? '核定有差异' : r.warning ? '需核对' : '核对明细'}
              </span>
              {r.error && <small className="bf-full bf-danger">{r.error}</small>}
              {r.flags?.length > 0 && <small className="bf-full bf-warn">{r.flags.join(' · ')}</small>}
            </summary>
            {r.before?.membership && (
              <p>
                原档案　{r.before.membership}　{r.before.plan || ''}　社保基数 {cash(r.before.socialBase)}
                　公积金基数 {cash(r.before.fundBase)}
              </p>
            )}
            {r.before?.own != null && (
              <p>
                原金额　个人 {cash(r.before.own)}　单位 {cash(r.before.company)}
              </p>
            )}
            {r.previous && r.own != null && (
              <p>
                较上月　个人 {delta(r, 'own')}　单位 {delta(r, 'company')}
              </p>
            )}
            {bases && (
              <div className="bf-pair">
                {[
                  ['socialBase', '社保基数'],
                  ['fundBase', '公积金基数'],
                ].map(([key, name]) => (
                  <label key={key}>
                    {name}
                    <input
                      aria-label={r.code + ' ' + name}
                      type="number"
                      min={0}
                      step=".01"
                      disabled={busy}
                      value={edit?.[key] ?? centsText(r[key])}
                      onChange={(e) => patch(r.employeeId, { [key]: e.target.value })}
                    />
                  </label>
                ))}
              </div>
            )}
            {r.items &&
              (itemized ? (
                <fieldset className="bf-lines" disabled={busy}>
                  {r.items.map((x) => (
                    <AmountLine
                      key={x.label}
                      item={x}
                      code={r.code}
                      values={edit?.items?.find((v) => v.label === x.label)}
                      onChange={(key, v) => amount(r.employeeId, x.label, key, v)}
                    />
                  ))}
                </fieldset>
              ) : (
                <BillLines items={r.items} privateView />
              ))}
            <Comparison value={r.comparison} />
          </details>
        )
      })}
      {selected.length > size && (
        <div className="bf-pager">
          <button className="act" disabled={!page} onClick={() => turn(page - 1)}>
            上一页
          </button>
          <span>
            {page + 1} / {Math.ceil(selected.length / size)}
          </span>
          <button
            className="act"
            disabled={(page + 1) * size >= selected.length}
            onClick={() => turn(page + 1)}
          >
            下一页
          </button>
        </div>
      )}
    </section>
  )
}
function Batch({ batch, api, done, back }) {
  const { people, plans, month, action } = batch
  const [setup, configure] = useState({ planId: '', socialBase: '', fundBase: '', outcome: '待处理' })
  const [edits, change] = useState({}),
    [check, show] = useState(),
    [dirty, mark] = useState(false)
  const [busy, wait] = useState(false),
    [error, report] = useState(''),
    [reason, note] = useState('')
  const alertRef = React.useRef(null)
  React.useEffect(() => {
    if (error) alertRef.current?.scrollIntoView({ block: 'center' })
  }, [error])
  const [acknowledge, ack] = useState(false),
    [confirmRisk, accept] = useState(false)
  const bases = ['增员', '调整'].includes(action),
    itemized = billing.includes(action)
  const summary = check?.summary
  const risk = !!(
    summary?.warning ||
    summary?.adjusted ||
    ['公开', '更正', '取消草稿', '撤销公开'].includes(action)
  )
  function changed() {
    mark(true)
    ack(false)
    accept(false)
    report('')
  }
  function field(k) {
    return {
      value: setup[k],
      disabled: busy,
      onChange: (e) => {
        configure({ ...setup, [k]: e.target.value })
        changed()
      },
    }
  }
  function patch(employeeId, v) {
    change({ ...edits, [employeeId]: { employeeId, ...edits[employeeId], ...v } })
    changed()
  }
  const input = {
    ...setup,
    employeeIds: people.map((x) => x.id),
    action,
    month,
    inputs: Object.values(edits),
  }
  async function prepare() {
    if (busy) return
    changed()
    wait(true)
    try {
      if (new Blob([JSON.stringify(input)]).size > 1900000) throw Error('明细过多，请减少本批人数后再预检')
      const out = await api(root + 'preview', input)
      show(out)
      mark(false)
    } catch (e) {
      report(e.message)
    } finally {
      wait(false)
    }
  }
  async function submit() {
    if (!acknowledge || !check?.token || dirty || busy || (risk && !confirmRisk)) return
    wait(true)
    report('')
    try {
      const result = await api(root + 'commit', {
        ...input,
        token: check.token,
        acknowledge,
        confirmRisk,
        reason,
      })
      await done(result)
    } catch (e) {
      report(e.message)
      if (e.status === 409) mark(true)
    } finally {
      wait(false)
    }
  }
  async function upload(e) {
    const file = e.target.files[0]
    e.target.value = ''
    if (!file || busy) return
    wait(true)
    changed()
    try {
      change(await parseSheet(file, batch, check))
    } catch (err) {
      report(err.message + '。未采用本次文件，之前的个别值保留。')
    } finally {
      wait(false)
    }
  }
  return (
    <section className="work bf">
      <div className="workhead">
        <div>
          <h1>{pageTitle[action]}</h1>
          <p>
            {month} · 共选择 {people.length} 人。办理前须由经办人核实，不触发实际扣款、申报或缴费。
          </p>
        </div>
        <button className="act" disabled={busy} onClick={back}>
          <ArrowLeft />
          返回名单
        </button>
      </div>
      <section className="paper bf-pad">
        <h2>办理条件</h2>
        {bases && (
          <>
            <div className="bf-form">
              <label>
                参保方案
                <select aria-label="参保方案" {...field('planId')}>
                  <option value="">{action === '调整' ? '沿用原方案' : '选择生效方案'}</option>
                  {plans
                    .filter((x) => !x.archived && rateFor(x, month))
                    .map((x) => (
                      <option value={x.id} key={x.id}>
                        {projectTitle(x)}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                统一社保基数（元）
                <input type="number" min="0" step=".01" {...field('socialBase')} />
              </label>
              <label>
                统一公积金基数（元）
                <input type="number" min="0" step=".01" {...field('fundBase')} />
              </label>
            </div>
            <p>个别员工可另填基数，个别值优先。调整时统一基数留空表示沿用原值，填 0 表示清零。</p>
          </>
        )}
        {action === '停保' && (
          <p>从 {month} 起停保，之前已登记的金额保持原样。已生成当月草稿的人员，请先核实并取消草稿。</p>
        )}
        {action === '对账' && (
          <label>
            人工结论
            <select aria-label="人工结论" {...field('outcome')}>
              <option>待处理</option>
              <option>已核实</option>
            </select>
          </label>
        )}
        {itemized && (
          <p>
            首次登记按企业自设基数、比例及固定额提供参考。审核后可逐项填写实际金额，或上传企业已核定的明细。逐项清空金额恢复参考值。若方案或基数已变更，重算会重新取参考值，请再次核定。更正后立即向本人展示新金额。
          </p>
        )}
        {action === '公开' && (
          <p>
            公开后，员工可查看本人各项核定的个人和单位金额。原有业务记录权限下会显示本人月度个人合计，不含基数、比例或内部核对说明。
          </p>
        )}
        {action === '撤销公开' && (
          <p className="bf-warn">
            仅用于误发。确认后取消所选账单，员工将收到通知，原记录不再可见。系统保留办理历史，不会改工资或撤回员工已下载的信息。若仅金额有误，可返回选择「更正已公开金额」。
          </p>
        )}
        {action === '取消草稿' && <p>本次仅取消未公开账单，保留办理历史。需要时可重新登记。</p>}
        {(bases || (itemized && check)) && (
          <details className="bf-csv">
            <summary>{bases ? '批量填写基数' : '批量填写企业核定金额'}（CSV）</summary>
            <p>
              按当前名单下载空白模板。金额单位为元，最多两位小数。仅接受 UTF-8
              CSV，工号和月份请保留原格式。重新上传会替换本次逐人修改，空白沿用统一设置、原有核定额或当月参考值。
            </p>
            <div className="buttons">
              <button
                className="act"
                disabled={busy}
                onClick={() => download(action + '模板-' + month, sheetTemplate(batch, check))}
              >
                <Download />
                下载模板
              </button>
              <input aria-label="上传福利模板" type="file" accept=".csv" disabled={busy} onChange={upload} />
            </div>
          </details>
        )}
        <div className="buttons bf-run">
          <button
            className="act primary"
            disabled={busy || (action === '增员' && !setup.planId)}
            onClick={prepare}
          >
            <FileCheck />
            {check ? '重新预检' : '开始预检'}
          </button>
          {!!Object.keys(edits).length && (
            <button
              className="link"
              disabled={busy}
              onClick={() => {
                change({})
                show(null)
                changed()
              }}
            >
              清除 {Object.keys(edits).length} 人的个别值
            </button>
          )}
          {dirty && <strong className="bf-warn">条件或金额有变化，请重新预检。</strong>}
        </div>
      </section>
      {error && (
        <div className="bf-alert" role="alert" ref={alertRef}>
          {error}
        </div>
      )}
      {check && (
        <>
          <section className="paper bf-pad">
            <h2>
              {dirty ? '上次预检' : '预检结果'} · 可写入 {summary.count} 人 · 错误 {summary.errors} 人 · 不变{' '}
              {summary.unchanged} 人
            </h2>
            {summary.errors > 0 && (
              <p className="bf-danger">存在错误，整批不会写入。请核对工号与提示，修正后重新预检。</p>
            )}
            {!summary.count && !summary.errors && <p>暂无变化，请展开人员修改实际核定金额后重新预检。</p>}
            {summary.count > 0 && !['停保', '取消草稿'].includes(action) && (
              <Summary
                pairs={[
                  [bases ? '个人参考' : '个人核定', cash(summary.own)],
                  [bases ? '单位参考' : '单位核定', cash(summary.company)],
                  ['合计', cash(summary.company + summary.own)],
                  ['核定有差异', summary.adjusted + ' 人'],
                ]}
              />
            )}
            {!!summary.comparable && (
              <p>
                {summary.comparable} 人有上月账单，较上月个人{' '}
                {difference(summary.comparableOwn - summary.previousOwn)}，单位{' '}
                {difference(summary.comparableCompany - summary.previousCompany)}。
              </p>
            )}
          </section>
          <PreviewRows key={check.token || 'initial'} rows={check.rows} {...{ action, edits, patch, busy }} />
          {dirty && (
            <section className="paper bf-pad bf-flex">
              <span className="bf-warn">金额或条件有变化，当前合计尚未更新。</span>
              <button
                className="act"
                disabled={busy || (action === '增员' && !setup.planId)}
                onClick={prepare}
              >
                更新预检结果
              </button>
            </section>
          )}
          {check.token && (
            <section className="paper bf-pad bf-confirm">
              <h2>确认办理</h2>
              <label>
                核实说明
                <textarea
                  required
                  rows={2}
                  maxLength={400}
                  value={reason}
                  onChange={(e) => note(e.target.value)}
                  placeholder="核定依据或差异处理说明，请勿填写身份证号或账户信息"
                />
              </label>
              {risk && (
                <label className="bf-choice bf-warn">
                  <input type="checkbox" checked={confirmRisk} onChange={(e) => accept(e.target.checked)} />
                  {['更正', '公开'].includes(action)
                    ? '确认向本人公开本批核定金额，已核实差异'
                    : action === '撤销公开'
                      ? '我确认所选账单为误发，将取消并通知本人，已另行核实工资影响'
                      : action === '取消草稿'
                        ? '确认取消选中的未公开草稿'
                        : '已核实与参考金额或工资扣项之间的差异'}
                </label>
              )}
              <label className="bf-choice">
                <input type="checkbox" checked={acknowledge} onChange={(e) => ack(e.target.checked)} />
                已核实 {month} 全部待写入的 {summary.count} 人及金额
              </label>
              <button
                className="act primary"
                disabled={busy || dirty || !reason.trim() || !acknowledge || (risk && !confirmRisk)}
                onClick={submit}
              >
                确认{action} {summary.count} 人
              </button>
            </section>
          )}
        </>
      )}
    </section>
  )
}

export default function Benefits({ data: d, back, api, open, notify, refresh, initialFilter }) {
  const admin = d.user.role === 'admin'
  const [target, setTarget] = useState(admin ? initialFilter?.employeeId || '' : '')
  const [tab, set] = useState('参保档案'),
    [month, choose] = useState(initialFilter?.month || d.today.slice(0, 7))
  const [batch, start] = useState(null),
    [exporting, wait] = useState(false),
    [success, mark] = useState()
  const valid = /^(19|20|21)\d\d-(0[1-9]|1[012])$/.test(month)
  const current = useRemote(
    admin && valid && !['年度汇总', '旧台账'].includes(tab) ? root + 'board?month=' + month : null,
    d.revision,
  )
  const record = d.employees.find((x) => x.id === target)
  const monthly = tab === '月度账单'
  async function report(mode, employeeIds) {
    if (exporting) return
    if (employeeIds?.length > 500) return notify('一次最多导出 500 人，请按部门或办理情况筛选')
    wait(true)
    try {
      const result = await api(root + 'export', { month, mode, employeeIds })
      download(
        {
          members: '参保档案',
          items: '福利明细',
          changes: '福利月差异',
          compare: '福利工资核对',
          annual: '福利年度汇总',
        }[mode] +
          '-' +
          month,
        result.rows,
      )
      notify('已导出 ' + (result.rows.length - 1) + ' 行，请注意保管')
    } catch (e) {
      notify(e.message)
    } finally {
      wait(false)
    }
  }
  async function done(out) {
    mark({ action: batch.action, month, id: out.id, count: out.summary.count })
    start(null)
    window.scrollTo(0, 0)
    try {
      await refresh()
    } catch {
      notify('已保存，请刷新页面核对')
    }
  }
  if (batch && admin) return <Batch {...{ batch, api, done }} back={() => start(null)} />
  return (
    <section className="work bf">
      <Head
        title="社保与福利"
        subtitle={
          admin ? '管理企业自设方案、人员变更、月度明细及工资对账。' : '本人月度核定金额与原福利记录。'
        }
        back={back}
      />
      {admin && (
        <div className="bf-flex bf-bar">
          <div className="bf-nav">
            {['参保档案', '月度账单', '企业方案', '年度汇总', '旧台账'].map((v) => (
              <button
                key={v}
                className="act"
                aria-pressed={v === tab}
                onClick={() => {
                  set(v)
                  mark(null)
                }}
              >
                {v}
              </button>
            ))}
          </div>
          {tab !== '旧台账' && (
            <label>
              办理月份{' '}
              <input
                type="month"
                min="1900-01"
                max="2199-12"
                value={month}
                onChange={(e) => {
                  choose(e.target.value)
                  mark(null)
                }}
              />
            </label>
          )}
        </div>
      )}
      {admin && target && !['企业方案', '年度汇总'].includes(tab) && (
        <div className="bf-target">
          <span>已定位　{record ? record.code + ' · ' + record.name : '指定人员'}</span>
          <button className="link" onClick={() => setTarget('')}>
            清除人员筛选
          </button>
        </div>
      )}
      {success && (
        <div role="status" className="bf-ready">
          <details>
            <summary>
              {success.month} 已完成{success.action} · {success.count} 人　查看批次
            </summary>
            {success.id}
          </details>
        </div>
      )}
      {!admin || tab === '旧台账' ? (
        <PublicRecords initialMonth={initialFilter?.month} {...{ d, open, admin, target }} />
      ) : !valid ? (
        <div className="paper empty">请选择有效月份。</div>
      ) : tab === '年度汇总' ? (
        <Annual
          month={month}
          revision={d.revision}
          report={report}
          go={(value) => {
            choose(value)
            set('月度账单')
            setTarget('')
          }}
        />
      ) : (
        <RemoteStatus request={current}>
          {current.result &&
            (tab === '企业方案' ? (
              <Plans plans={current.result.plans} {...{ open, month }} />
            ) : (
              <>
                {!current.result.plans.length && (
                  <div className="paper bf-pad">
                    <h2>先建立一套企业方案</h2>
                    <p>按企业核定的项目、比例和固定费用设置方案。之后可批量增员，按月登记个人与单位金额。</p>
                    <button className="act primary" onClick={() => openForm(open, 'plan', { month })}>
                      <Plus />
                      新增方案
                    </button>
                  </div>
                )}
                <Roster
                  key={tab + month + target}
                  data={current.result}
                  {...{ month, open, d, report, target }}
                  start={(b) => {
                    start(b)
                    mark(null)
                    window.scrollTo(0, 0)
                  }}
                  isBill={monthly}
                />
              </>
            ))}
        </RemoteStatus>
      )}
    </section>
  )
}
