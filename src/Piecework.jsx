import React, { useState } from 'react'
import { ArrowLeft, Plus, Search, ChevronRight, ClipboardCheck, Download } from 'lucide-react'
import { Modal, RemoteStatus } from './ui'
import { useRemote } from './remote'
import { WorkspaceTable, Tag } from './Table'
import { money, addDays, download } from './shared'
import { calculatePiece, pieceUnits, pieceStates, rateAt, displayQuantity } from '../shared/piecework.js'
import { yuan } from '../shared/pay.js'
import './piecework.css'

const cash = (n) => (n == null ? '—' : money(yuan(n)))
const prefix = 'piecework/'
const params = (values) => new URLSearchParams(values).toString()
const title = (op) => op.project + ' · ' + op.process
const operationName = (op) =>
  title(op) + '（' + (op.department || (op.departmentId ? '原部门已移除' : '全公司')) + '）'
const amount = (row) => row.units + ' ' + row.unit + ' × ' + cash(row.cents) + ' = ' + cash(row.total)
function PersonSelect({ d, id, choose, locked }) {
  if (locked || d.user.role === 'staff') return null
  return (
    <label>
      报工员工
      <select aria-label="报工员工" required value={id} onChange={(e) => choose(e.target.value)}>
        {d.employees.map((x) => (
          <option key={x.id} value={x.id}>
            {x.code} · {x.name} · {x.department}
          </option>
        ))}
      </select>
    </label>
  )
}
function Reports({ data: d, open, filter, set, notify, api }) {
  const [selected, pick] = useState([]),
    [exporting, wait] = useState(false)
  async function exportList() {
    wait(true)
    try {
      const { rows } = await api(prefix + 'export', filter)
      if (!rows.length) {
        notify('暂无可导出的报工')
        return
      }
      download('报工对账-' + (filter.month || d.today), [
        [
          '工号',
          '姓名',
          '部门',
          '生产日期',
          '工单编号',
          '项目',
          '工序或旧台账名称',
          '单位',
          '完成量',
          '不合格数',
          '计价量',
          '单价（元）',
          '参考金额（元）',
          '状态',
          '来源',
          '记录号',
          '版本',
        ],
        ...rows,
      ])
      notify('已导出 ' + rows.length + ' 条报工，请妥善保管')
    } catch (e) {
      notify(e.message)
    } finally {
      wait(false)
    }
  }
  const f = filter
  const req = useRemote(prefix + 'list?' + params(f), d.revision, f.q ? 180 : 0)
  const { items, stats, total, page, pageSize } = req.result || {}
  function change(patch) {
    pick([])
    set({ ...f, page: 1, ...patch })
  }
  const batch = f.scope === 'review'
  const eligible = (items || []).filter((r) => r.canReview && r.workerVersion)
  const checked = eligible.filter((r) => selected.includes(r.id))
  const all = !!eligible.length && eligible.length === checked.length
  const cols = [
    ...(batch
      ? [
          [
            '选择',
            'id',
            (id, r) =>
              r.canReview && r.workerVersion ? (
                <input
                  aria-label={'选择工单 ' + r.reference}
                  type="checkbox"
                  checked={selected.includes(id)}
                  onChange={(e) =>
                    pick(e.target.checked ? [...selected, id] : selected.filter((x) => x !== id))
                  }
                />
              ) : (
                <small>单独核对</small>
              ),
          ],
        ]
      : []),
    ['生产日期', 'due'],
    [
      '报工员工',
      (r) => r.name,
      (name, r) => (
        <div className="pw-cell">
          {name}
          <small>
            {r.code} · {r.department}
          </small>
        </div>
      ),
    ],
    [
      '项目与工序',
      'title',
      (value, r) => (
        <div className="pw-cell">
          {value}
          <small>{r.reference || '旧台账'}</small>
        </div>
      ),
    ],
    [
      '计价量',
      (r) => r.units,
      (units, r) => (
        <div className="pw-cell">
          {units} {r.unit}
          {r.rejected > 0 && <small>不合格 {r.rejected}</small>}
        </div>
      ),
    ],
    ['单价', 'cents', cash],
    ['参考金额', 'total', (v) => <b>{cash(v)}</b>],
    ['状态', 'status', (v) => <Tag>{v}</Tag>],
  ]
  return (
    <>
      <section className="paper">
        <div className="tools">
          <label className="query">
            <Search />
            <input
              value={f.q}
              type="search"
              maxLength={100}
              placeholder="姓名、工单、工序"
              aria-label="搜索报工"
              onChange={(e) => change({ q: e.target.value })}
            />
          </label>
          <select aria-label="报工范围" value={f.scope} onChange={(e) => change({ scope: e.target.value })}>
            <option value="">全部可见</option>
            <option value="mine">本人报工</option>
            {d.user.role !== 'staff' && <option value="review">待我复核</option>}
            <option value="legacy">旧台账</option>
          </select>
          {f.employeeId && (
            <button className="link" onClick={() => change({ employeeId: '' })}>
              {d.employees.find((e) => e.id === f.employeeId)?.name || '指定员工'} ×
            </button>
          )}
          {f.due && (
            <button className="link" onClick={() => change({ due: '' })}>
              {f.due} ×
            </button>
          )}
          <select aria-label="报工状态" value={f.status} onChange={(e) => change({ status: e.target.value })}>
            <option value="">全部状态</option>
            {pieceStates.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <input
            type="month"
            value={f.month}
            min="2000-01"
            max="2099-12"
            aria-label="报工月份"
            onChange={(e) => change({ month: e.target.value })}
          />
          {f.month && (
            <button className="link" onClick={() => change({ month: '' })}>
              全部月份
            </button>
          )}
          <button className="act" disabled={exporting || !total} onClick={exportList}>
            <Download />
            导出对账表
          </button>
        </div>
        <RemoteStatus request={req}>
          {stats && (
            <>
              <div className="pw-totals">
                <span>共 {total} 条</span>
                <span>待核对 {stats.pending}</span>
                <span>退回 {stats.returned}</span>
                <span>已入薪 {stats.transferred}</span>
                <span>
                  已核对未入薪 {stats.reviewed} 单　<b>{cash(stats.amount)}</b>
                </span>
              </div>
              {batch && (
                <div className="pw-totals">
                  <label className="pw-choice">
                    <input
                      type="checkbox"
                      checked={all}
                      disabled={!eligible.length}
                      onChange={(e) => pick(e.target.checked ? eligible.map((x) => x.id) : [])}
                    />
                    选本页可批量项（{eligible.length}）
                  </label>
                  <span>含不合格、重提、零金额的工单请单独核对</span>
                  <button
                    className="act"
                    disabled={!checked.length}
                    onClick={() => open('piecework', { mode: 'batch', rows: checked })}
                  >
                    批量核对 {checked.length} 单
                  </button>
                </div>
              )}
              <WorkspaceTable
                caption="报工记录"
                rows={items}
                cols={cols}
                pagination={{ total, page, pageSize, setPage: (next) => change({ page: next }) }}
                action={(r) => (
                  <div className="rowActions">
                    <button onClick={() => open('piecework', { recordId: r.id })}>
                      {r.canReview
                        ? '复核'
                        : r.canRevise
                          ? '重提'
                          : r.legacy && d.user.role === 'admin' && r.status !== '已结算'
                            ? '办理'
                            : '查看'}
                    </button>
                  </div>
                )}
              />
            </>
          )}
        </RemoteStatus>
      </section>
      <div className="pw-info">
        已核对未入薪金额仅计入当前筛选中的新报工。旧台账仍可查看，已核对金额仅作工资参考。已入薪表示写入过工资草稿，实际发放以企业通知为准。
      </div>
      {d.user.role === 'admin' && (
        <button className="link" onClick={() => open('piecework', { mode: 'legacy' })}>
          补录旧台账
        </button>
      )}
    </>
  )
}
function Rates({ data: d, open }) {
  const [q, search] = useState(''),
    [status, set] = useState('active')
  const req = useRemote(prefix + 'options?manage=1', d.revision)
  const ops = req.result?.operations.filter(
    (x) =>
      (!status || (status === 'active' ? !x.archived : x.archived)) &&
      operationName(x).toLowerCase().includes(q.trim().toLowerCase()),
  )
  return (
    <section className="paper pw-panel">
      <div className="tools">
        <label className="query">
          <Search />
          <input
            type="search"
            aria-label="搜索项目工序"
            placeholder="项目、工序、部门"
            value={q}
            onChange={(e) => search(e.target.value)}
          />
        </label>
        <select aria-label="工序状态" value={status} onChange={(e) => set(e.target.value)}>
          <option value="active">启用</option>
          <option value="archived">停用</option>
          <option value="">全部状态</option>
        </select>
      </div>
      <RemoteStatus request={req}>
        <div className="pw-rates">
          {ops?.map((op) => {
            const rate = rateAt(op, d.today)
            return (
              <article key={op.id}>
                <div className="pw-flex">
                  <h3>{title(op)}</h3>
                  <Tag>{op.archived ? '停用' : '启用'}</Tag>
                </div>
                <p>
                  {op.department || '全公司'}　按{op.unit}计价
                </p>
                <div className="pw-price">
                  <b>{rate ? cash(rate.cents) + ' / ' + op.unit : '单价待生效'}</b>
                  <span>{rate ? rate.effective + ' 起' : '首期 ' + op.rates.at(-1)?.effective}</span>
                </div>
                <details>
                  <summary>单价历史与计划（{op.rates.length}）</summary>
                  {op.rates.map((r) => (
                    <p key={r.id}>
                      {r.effective}　{cash(r.cents)} / {op.unit}
                      <br />
                      {r.actor} · {r.reason}
                    </p>
                  ))}
                </details>
                <div className="buttons">
                  {!op.archived && (
                    <button className="act" onClick={() => open('piecework', { mode: 'rate', op })}>
                      追加单价
                    </button>
                  )}
                  <button className="link" onClick={() => open('piecework', { mode: 'archive', op })}>
                    {op.archived ? '恢复工序' : '停用工序'}
                  </button>
                </div>
              </article>
            )
          })}
        </div>
        {ops?.length === 0 && (
          <div className="empty">暂无匹配工序。可为生产线、门店或项目建立第一道工序。</div>
        )}
      </RemoteStatus>
    </section>
  )
}
function PriceEditor({ d, mode, op, form }) {
  const archive = mode === 'archive'
  const submit = archive ? (op.archived ? '恢复工序' : '停用工序') : op ? '追加单价' : '新增工序'
  const next = op ? addDays(op.rates[0].effective, 1) : '2000-01-01'
  const [r, set] = useState({
    project: '',
    process: '',
    unit: op?.unit || '件',
    departmentId: '',
    effective: next > d.today ? next : d.today,
    price: '',
    reason: '',
  })
  function field(key) {
    return { value: r[key], onChange: (e) => set({ ...r, [key]: e.target.value }) }
  }
  return form(
    submit,
    submit,
    () => [
      'operation',
      { ...r, action: op ? mode : 'create', id: op?.id, version: op?.version, archived: !op?.archived },
    ],
    <>
      {op ? (
        <div className="wide hint">
          {operationName(op)}
          <br />
          最后一版单价 {cash(op.rates[0].cents)} / {op.unit}，自 {op.rates[0].effective} 起生效。
        </div>
      ) : (
        <>
          <label>
            项目名称
            <input required maxLength={48} placeholder="如 A32 外壳" {...field('project')} />
          </label>
          <label>
            工序名称
            <input required maxLength={48} placeholder="如 组装" {...field('process')} />
          </label>
          <label>
            计价单位
            <select aria-label="计价单位" {...field('unit')}>
              {pieceUnits.map((unit) => (
                <option key={unit}>{unit}</option>
              ))}
            </select>
          </label>
          <label>
            适用部门
            <select aria-label="适用部门" {...field('departmentId')}>
              <option value="">全公司</option>
              {d.departments.map((x) => (
                <option value={x.id} key={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      {!archive ? (
        <>
          <label>
            单价（元）
            <input
              type="number"
              required
              min=".01"
              step=".01"
              max="1000000"
              inputMode="decimal"
              {...field('price')}
            />
          </label>
          <label>
            生效日期
            <input type="date" required min={next} max="2099-12-31" {...field('effective')} />
          </label>
          <p className="wide pw-help">
            按报工日期取当时生效的单价。单位与范围确定后不能修改，新增单价不能追溯覆盖已有报工。
          </p>
        </>
      ) : (
        <p className="wide pw-help">停用后不能新增报工，已有报工和单价历史保留。</p>
      )}
      <label className="wide">
        操作说明
        <textarea required rows={2} maxLength={300} {...field('reason')} />
      </label>
    </>,
  )
}
function WorkEditor({ d, old, form }) {
  const [r, set] = useState({
    employeeId: old?.employeeId || d.user.employeeId,
    due: old?.due || d.today,
    operationId: old?.operationId || '',
    reference: old?.reference || '',
    quantity: old?.quantity ?? '',
    rejected: old?.rejected ?? '0',
    defect: old?.defect || '',
    detail: old?.detail || '',
  })
  const request = useRemote(prefix + 'options?employeeId=' + encodeURIComponent(r.employeeId))
  const ops = request.result?.operations
  const op = ops?.find((x) => x.id === r.operationId),
    rate = rateAt(op, r.due)
  const hours = op?.unit === '小时'
  let result,
    error = ''
  if (rate && r.quantity !== '') {
    try {
      result = calculatePiece(op.unit, r.quantity, hours ? 0 : r.rejected, rate.cents)
    } catch (err) {
      error = err.message
    }
  }
  function field(key) {
    return { value: r[key], onChange: (e) => set({ ...r, [key]: e.target.value }) }
  }
  return form(
    old ? '修改重提' : '新增报工',
    old ? '重新提交' : '提交报工',
    () => [
      'submit',
      { ...r, rejected: hours ? 0 : r.rejected, id: old?.id, version: old?.version, rateId: rate?.id },
    ],
    <>
      {old && <div className="wide hint">退回原因　{old.comment}</div>}
      <PersonSelect
        d={d}
        id={r.employeeId}
        locked={!!old}
        choose={(employeeId) => set({ ...r, employeeId, operationId: '' })}
      />
      <label>
        生产日期
        <input required type="date" min="2000-01-01" max={d.today} {...field('due')} />
      </label>
      <label className="wide">
        项目与工序
        <select
          aria-label="项目与工序"
          required
          value={r.operationId}
          onChange={(e) =>
            set({ ...r, operationId: e.target.value, quantity: '', rejected: '0', defect: '' })
          }
        >
          <option value="">请选择</option>
          {ops?.map((item) => (
            <option value={item.id} key={item.id}>
              {operationName(item)} · 按{item.unit}
            </option>
          ))}
        </select>
      </label>
      <RemoteStatus request={request}>
        {!ops?.length && <p className="wide pw-help">暂无适用工序，请联系管理员新增或启用工序。</p>}
      </RemoteStatus>
      <label className="wide">
        工单编号
        <input required maxLength={64} placeholder="如 A32-20261120-01" {...field('reference')} />
        <small>本人编号不能重复。多工序或分次填报请使用不同子单号。</small>
      </label>
      <label>
        {hours ? '工时（小时）' : '完成总数'}
        <input
          required
          type="number"
          min={hours ? 0.01 : 1}
          step={hours ? 0.01 : 1}
          max={hours ? 24 : 1e6}
          {...field('quantity')}
        />
      </label>
      {!hours && (
        <label>
          不合格数
          <input required type="number" min={0} step={1} max={r.quantity || 1e6} {...field('rejected')} />
        </label>
      )}
      {!hours && Number(r.rejected) > 0 && (
        <label className="wide">
          不合格原因
          <input maxLength={240} required {...field('defect')} />
        </label>
      )}
      <div className="wide pw-calc" role="status">
        {rate ? (
          <>
            <span>
              {rate.effective} 起　{cash(rate.cents)} / {op.unit}
            </span>
            {result ? (
              <b>
                {hours ? r.quantity + ' 小时' : '合格 ' + result.qualified + ' ' + op.unit} ×{' '}
                {cash(rate.cents)} = {cash(result.cents)}
              </b>
            ) : (
              <span>{error || '请填写数量核对金额'}</span>
            )}
          </>
        ) : op ? (
          '生产当日没有生效单价，请核对日期'
        ) : (
          '选择工序后显示计价依据'
        )}
      </div>
      <label className="wide">
        报工说明
        <textarea maxLength={500} rows={2} {...field('detail')} />
      </label>
    </>,
    !result,
  )
}
function Timeline({ events }) {
  if (!events.length) return null
  return (
    <details className="wide pw-events">
      <summary>处理记录（{events.length}）</summary>
      {events.map((x) => (
        <article key={x.version}>
          <b>{x.action}</b> · {x.actor} · {x.createdAt}
          <p>
            {x.day}　{x.title}　{x.ref}　{x.units} {x.unit || '件'} × {money(x.price)}
            {x.rejected ? ' · 不合格 ' + x.rejected : ''}
          </p>
          {x.defect && <p>不合格原因　{x.defect}</p>}
          {x.detail && <p>{x.detail}</p>}
          {x.note && <p>{x.note}</p>}
        </article>
      ))}
    </details>
  )
}
function LegacyEditor({ d, old, form, history = [], locked }) {
  const canEdit = d.user.role === 'admin' && !locked && (!old || old.status === '待核对')
  const canDecide =
    d.user.role === 'admin' &&
    !locked &&
    old &&
    old.status !== '已结算' &&
    old.employeeId !== d.user.employeeId
  const [r, set] = useState(
    old || {
      employeeId: d.user.employeeId,
      title: '',
      units: '',
      price: '',
      detail: '',
      due: d.today,
      status: '待核对',
    },
  )
  const [status, choose] = useState(canDecide && old.status === '已核对' ? '已结算' : '待核对')
  const editable = canEdit && status === '待核对'
  const disabled =
    canDecide &&
    status === '已核对' &&
    ['title', 'units', 'price', 'due'].some((k) => String(r[k]) !== String(old[k]))
  function field(k) {
    return { value: r[k], disabled: !editable, onChange: (e) => set({ ...r, [k]: e.target.value }) }
  }
  return form(
    '旧计件台账',
    canEdit || canDecide
      ? status === '待核对'
        ? '保存记录'
        : status === '已核对'
          ? '确认核对'
          : '登记外部结算'
      : '',
    () => [
      'record',
      {
        app: 'piece',
        id: old?.id,
        version: old?.version,
        employeeId: r.employeeId,
        title: r.title,
        due: r.due,
        units: r.units,
        price: r.price,
        detail: r.detail,
        status,
      },
    ],
    <>
      <div className="wide hint">
        旧台账保留原单价和合格数，仅供核对参考，不进入报工入薪批次。{locked ? '该月份已锁定。' : ''}
      </div>
      {old ? (
        <div className="wide">
          {old.code} · {old.name}　<Tag>{old.status}</Tag>
        </div>
      ) : (
        <PersonSelect d={d} id={r.employeeId} choose={(employeeId) => set({ ...r, employeeId })} />
      )}
      <label>
        生产日期
        <input required type="date" {...field('due')} />
      </label>
      <label className="wide">
        产品与工序
        <input required maxLength={120} {...field('title')} />
      </label>
      <label>
        合格数量
        <input type="number" step="1" min={1} required {...field('units')} />
      </label>
      <label>
        单价（元）
        <input type="number" step=".01" min={0} required {...field('price')} />
      </label>
      <div className="wide pw-calc">参考金额 {money(Number(r.price) * Number(r.units) || 0)}</div>
      {canDecide && old.status === '待核对' && (
        <label className="wide">
          操作
          <select aria-label="旧台账操作" value={status} onChange={(e) => choose(e.target.value)}>
            <option value="待核对">修改待核对记录</option>
            <option value="已核对">核对原记录</option>
          </select>
        </label>
      )}
      {disabled && <div className="wide hint">刚修改了计价信息，请先保存待核对记录，再单独核对。</div>}
      <label className="wide">
        {status === '已结算' && canDecide ? '说明及外部结算凭证' : '办理说明'}
        <textarea
          rows={3}
          maxLength={2000}
          disabled={!canEdit && !canDecide}
          value={r.detail}
          onChange={(e) => set({ ...r, detail: e.target.value })}
        />
      </label>
      {canDecide && status === '已结算' && (
        <p className="wide pw-help">仅登记线下已完成的结算，须补充凭证编号。登记后不能修改，不发起付款。</p>
      )}
      <Timeline events={history} />
    </>,
    disabled,
  )
}
function Review({ payload, form, revise }) {
  const { row: r, locked, history } = payload
  const [comment, note] = useState('')
  const options = r.canReview
    ? { approve: '通过核对', return: '退回重提' }
    : r.canReopen
      ? { reopen: '撤销核对并退回' }
      : r.canCancel
        ? { cancel: '作废报工' }
        : {}
  const [action, select] = useState(Object.keys(options)[0] || '')
  const label = locked ? '' : options[action]
  return form(
    '报工明细',
    label,
    () => ['decide', { id: r.id, version: r.version, action, comment }],
    <>
      <div className="wide pw-flex">
        <strong>
          {r.name} · {r.code} · {r.department}
        </strong>
        <Tag>{r.status}</Tag>
      </div>
      <div className="wide pw-breakdown">
        <h3>{r.title}</h3>
        <p>
          {r.due} · 工单 {r.reference}
        </p>
        <p>
          {r.unit === '小时'
            ? '工时 ' + r.quantity + ' 小时'
            : '完成 ' + r.quantity + ' ' + r.unit + '，不合格 ' + r.rejected + '，合格 ' + r.units}
        </p>
        {r.defect && <p>不合格原因　{r.defect}</p>}
        {r.detail && <p>报工说明　{r.detail}</p>}
        <div className="pw-calc">
          <span>按 {r.effective} 生效的单价计算</span>
          <b>{amount(r)}</b>
        </div>
        {r.comment && <p>处理说明　{r.comment}</p>}
        {r.status === '已入薪' && <p>此记录已写入过工资草稿，请以实际发布的工资单为准。</p>}
      </div>
      <Timeline events={history} />
      {locked && <p className="wide hint">该月份已锁定，不能修改。</p>}
      {!locked && r.canRevise && (
        <button type="button" className="act primary wide" onClick={revise}>
          修改并重提
        </button>
      )}
      {label && (
        <>
          {r.canReview && (
            <label className="wide">
              复核结果
              <select aria-label="复核结果" value={action} onChange={(e) => select(e.target.value)}>
                {Object.entries(options).map(([key, v]) => (
                  <option value={key} key={key}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label className="wide">
            {action === 'cancel' ? '作废原因' : action === 'approve' ? '核对说明' : '退回原因'}
            <textarea
              required
              maxLength={400}
              rows={2}
              value={comment}
              onChange={(e) => note(e.target.value)}
            />
          </label>
          {action === 'cancel' && <p className="wide pw-help">作废后保留历史，原工单编号不再复用。</p>}
        </>
      )}
    </>,
    !comment.trim(),
  )
}
export function PieceworkEditor(props) {
  const { modal, data: d, api, notify, close, refresh } = props
  const target = modal.row
  const id = target.recordId || target.id
  const [editing, edit] = useState(false),
    [busy, wait] = useState(false),
    [error, report] = useState('')
  const req = useRemote(id ? prefix + 'item?id=' + encodeURIComponent(id) : null)
  function form(title, action, build, content, disabled = false) {
    async function submit() {
      if (!action || busy || disabled) return
      wait(true)
      report('')
      try {
        const [method, input] = build()
        await api(method === 'record' ? 'record' : prefix + method, input)
        close()
        try {
          await refresh()
          notify(action + '成功')
        } catch {
          notify('已保存，请刷新后核对')
        }
      } catch (e) {
        report(e.message)
      } finally {
        wait(false)
      }
    }
    const actions = action ? (
      <button
        className={'act ' + (action === '作废报工' ? 'pay-void' : 'primary')}
        disabled={busy || disabled}
      >
        {busy ? '提交中…' : action}
      </button>
    ) : null
    return (
      <Modal
        className="pw-editor"
        {...{ title, close, busy, error, actions }}
        onSubmit={action ? submit : null}
      >
        {content}
      </Modal>
    )
  }
  if (id && !req.result) return form('报工明细', '', null, <RemoteStatus request={req} />)
  const old = req.result?.row
  if (target.mode === 'batch') return <BatchEditor rows={target.rows} form={form} />
  if (['operation', 'rate', 'archive'].includes(target.mode))
    return <PriceEditor {...{ d, form }} mode={target.mode} op={target.op} />
  if (old?.legacy || target.mode === 'legacy' || (!old && target.app === 'piece'))
    return <LegacyEditor {...{ d, form, old }} history={req.result?.history} locked={req.result?.locked} />
  if (id && !editing)
    return (
      <Review
        payload={req.result}
        form={form}
        revise={() => {
          edit(true)
          report('')
        }}
      />
    )
  return <WorkEditor {...{ d, form, old }} />
}
function VerifyOrders({ row, month, close }) {
  const [page, setPage] = useState(1)
  const req = useRemote(
    prefix + 'list?' + params({ page, pageSize: 20, scope: 'verified', month, employeeId: row.employeeId }),
  )
  const out = req.result
  return (
    <Modal title={row.name + ' · 已核对工单'} close={close} className="pw-editor">
      <div className="wide">
        <RemoteStatus request={req}>
          {out && (
            <>
              <div className="pw-calc">
                共 {out.total} 单 · {cash(out.stats.amount)}
              </div>
              {(out.total !== row.orderCount || out.stats.amount !== row.changes?.[0]?.after) && (
                <p className="pw-error">工单与预检不一致，请返回重新预检。</p>
              )}
              <div className="pw-events">
                {out.items.map((x) => (
                  <article key={x.id}>
                    <b>
                      {x.due} · {x.reference}
                    </b>
                    <p>
                      {x.title}
                      {x.rejected ? ' · 不合格 ' + x.rejected : ''}
                    </p>
                    {amount(x)}
                  </article>
                ))}
              </div>
              {out.total > 20 && (
                <div className="buttons">
                  <button
                    type="button"
                    className="act"
                    disabled={page === 1}
                    onClick={() => setPage(page - 1)}
                  >
                    上一页
                  </button>
                  <span>
                    {page} / {Math.ceil(out.total / 20)}
                  </span>
                  <button
                    type="button"
                    className="act"
                    disabled={page * 20 >= out.total}
                    onClick={() => setPage(page + 1)}
                  >
                    下一页
                  </button>
                </div>
              )}
            </>
          )}
        </RemoteStatus>
      </div>
    </Modal>
  )
}
function PayPreview({ preview, commit, busy, stale, reset }) {
  const [review, inspect] = useState(null)
  const [reason, note] = useState(''),
    [ack, confirm] = useState(false)
  const s = preview.summary
  const cols = [
    ['工号', 'code'],
    ['姓名', 'name'],
    ['写入', 'status'],
    ['本月计件工资', (r) => r.changes?.[0]?.after, cash],
    ['原实发', (r) => r.before?.total, cash],
    ['预计实发', (r) => r.after?.total, cash],
    [
      '核对提示',
      (r) => [...r.errors, ...r.warnings].join(' · ') || '—',
      (v) => <span className="pw-note">{v}</span>,
    ],
  ]
  return (
    <section className="paper pw-panel pw-preview">
      <div className="pw-flex">
        <h2>工资草稿预检</h2>
        <button className="act" disabled={busy} onClick={reset}>
          返回选择
        </button>
      </div>
      <div className="pw-totals">
        <span>已核对 {preview.count} 单</span>
        <span>
          计件金额 <b>{cash(preview.amount)}</b>
        </span>
        <span>
          新增 {s.created} · 更新 {s.updated} · 错误 {s.errors}
        </span>
        <span>
          拟写入草稿实发合计 <b>{cash(s.total)}</b>
        </span>
      </div>
      <WorkspaceTable
        caption="报工工资预检"
        rows={preview.results}
        cols={cols}
        action={(r) => (
          <div className="rowActions">
            <button disabled={busy} onClick={() => inspect(r)}>
              核对 {r.orderCount} 单
            </button>
          </div>
        )}
      />
      {review && <VerifyOrders row={review} month={preview.month} close={() => inspect(null)} />}
      <details className="pw-check">
        <summary>
          计算明细（{preview.lines.length} / {preview.count} 单）
        </summary>
        {preview.count > preview.lines.length && (
          <p>此处列出前 100 单，可点击上方对应员工行的核对按钮查看所有工单。</p>
        )}
        {preview.lines.map((line) => (
          <div key={line.code + ':' + line.reference}>
            <span>
              {line.code} · {line.due} · {line.reference}
              <br />
              {line.title}
            </span>
            <span>
              {line.units} {line.unit} × {money(line.price)} = <b>{cash(line.total)}</b>
            </span>
          </div>
        ))}
      </details>
      {preview.token ? (
        <form
          className="pw-confirm"
          onSubmit={(e) => {
            e.preventDefault()
            commit(reason, ack)
          }}
        >
          <p>
            每位员工每月只可导入一次。导入后不能继续填报该月工单。后续补差请在工资单中单独处理。
            {preview.dualPay ? '双人核薪已开启，需交另一名管理员复核发布。' : ''}
          </p>
          <label>
            核对说明
            <textarea
              required
              value={reason}
              rows={2}
              maxLength={240}
              disabled={busy}
              onChange={(e) => note(e.target.value)}
            />
          </label>
          <label className="pw-choice">
            <input
              type="checkbox"
              required
              disabled={busy}
              checked={ack}
              onChange={(e) => confirm(e.target.checked)}
            />
            已核对工单与计价，确认本月报工已齐，未重复计入其他工资项目
          </label>
          <button className="act primary" disabled={busy || stale || !ack || !reason.trim()}>
            确认写入 {s.count} 份草稿
          </button>
        </form>
      ) : (
        <p className="pw-error">整批未写入，请先解决预检问题。</p>
      )}
    </section>
  )
}
function Transfer({ data: d, api, refresh, notify, go, inspect }) {
  const [month, setMonth] = useState(d.today.slice(0, 7)),
    [q, search] = useState(''),
    [selection, select] = useState([])
  const [preview, show] = useState(),
    [receipt, save] = useState(),
    [busy, wait] = useState(false),
    [error, report] = useState(''),
    [stale, setStale] = useState(false)
  const [readyOnly, setReadyOnly] = useState(false)
  const req = useRemote(month ? prefix + 'pay?month=' + month : null, d.revision)
  const rows = (req.result?.rows || []).filter(
    (r) =>
      !(readyOnly && r.block) &&
      [r.code, r.name, r.department].join(' ').toLowerCase().includes(q.trim().toLowerCase()),
  )
  const valid = rows.filter((r) => !r.block)
  const checked = valid.filter((r) => selection.includes(r.id))
  const all = !!valid.length && valid.length === checked.length
  function clear() {
    show(null)
    select([])
    report('')
    setStale(false)
    save(null)
  }
  async function prepare() {
    if (busy || !checked.length) return
    wait(true)
    report('')
    save(null)
    const employeeIds = checked.map((x) => x.id)
    try {
      show({ ...(await api(prefix + 'pay/preview', { month, employeeIds })), employeeIds })
    } catch (err) {
      report(err.message)
      req.retry()
    } finally {
      wait(false)
    }
  }
  async function commit(reason, ack) {
    if (busy || !ack || !reason.trim() || stale || !preview?.token) return
    wait(true)
    report('')
    try {
      const receipt = await api(prefix + 'pay/commit', {
        month,
        employeeIds: preview.employeeIds,
        reason,
        acknowledge: ack,
        confirmPiece: ack,
        token: preview.token,
      })
      clear()
      save(receipt)
      req.retry()
      window.scrollTo(0, 0)
      try {
        await refresh()
      } catch {
        notify('已写入工资草稿，请刷新查看')
      }
    } catch (err) {
      report(err.message)
      if (err.status === 409) setStale(true)
    } finally {
      wait(false)
    }
  }
  const cols = [
    [
      '选择',
      'id',
      (v, r) => (
        <input
          type="checkbox"
          aria-label={'选择 ' + r.code}
          disabled={!!r.block || busy}
          checked={!r.block && selection.includes(v)}
          onChange={(e) => select(e.target.checked ? [...selection, v] : selection.filter((i) => i !== v))}
        />
      ),
    ],
    [
      '员工',
      'name',
      (name, r) => (
        <div className="pw-cell">
          {name}
          <small>
            {r.code} · {r.department}
          </small>
        </div>
      ),
    ],
    [
      '工单',
      (r) => r.records,
      (n, r) => (
        <div className="pw-cell">
          {n} 单
          <small>
            待处理 {r.pending} · 参考旧账 {r.legacy}
          </small>
        </div>
      ),
    ],
    ['核对金额', (r) => r.posted ?? r.cents, cash],
    ['状态', 'block', (v) => (v ? <span className="pw-note">{v}</span> : <Tag>可写入</Tag>)],
  ]
  return (
    <>
      <div className="pw-info">
        按人汇总当月全部已核对的计件与计时报工，写入“计件工资”增发项。旧台账、人工草稿、已有同名项目或待处理工单的员工不自动入薪。
      </div>
      {receipt && (
        <div role="status" className="paper pw-panel pw-ready">
          <h2>
            {receipt.month} 已写入 {receipt.summary.count} 份工资草稿
          </h2>
          <p>导入批次 {receipt.id}。仅保存草稿，未发布或发放。可到薪酬管理的导入记录按批次复核。</p>
          <button className="act" onClick={() => go('薪酬管理', { range: receipt.month, importing: true })}>
            前往批次复核
            <ChevronRight />
          </button>
        </div>
      )}
      {preview ? (
        <PayPreview
          {...{ preview, commit, busy, stale }}
          reset={() => {
            clear()
            req.retry()
          }}
        />
      ) : (
        <section className="paper">
          <div className="tools">
            <input
              type="month"
              min="2000-01"
              max="2099-12"
              aria-label="核薪月份"
              disabled={busy}
              value={month}
              onChange={(e) => {
                setMonth(e.target.value)
                clear()
              }}
            />
            <label className="query">
              <Search />
              <input
                type="search"
                aria-label="核薪名单搜索"
                placeholder="工号、姓名或部门"
                value={q}
                disabled={busy}
                onChange={(e) => {
                  search(e.target.value)
                  select([])
                }}
              />
            </label>
            <label className="pw-choice">
              <input
                type="checkbox"
                checked={readyOnly}
                disabled={busy}
                onChange={(e) => {
                  setReadyOnly(e.target.checked)
                  select([])
                }}
              />
              只看可写入
            </label>
          </div>
          {!month ? (
            <p className="empty">请选择核薪月份</p>
          ) : (
            <RemoteStatus request={req}>
              {req.result?.locked && <div className="pw-error">该月份已锁定，仅可核对。</div>}
              <div className="pw-totals">
                <label className="pw-choice">
                  <input
                    type="checkbox"
                    disabled={busy || !valid.length}
                    checked={all}
                    onChange={(e) => select(e.target.checked ? valid.map((v) => v.id) : [])}
                  />
                  全选当前可写入人员（{valid.length}）
                </label>
                <span>
                  已选 {checked.length} 人 · <b>{cash(checked.reduce((n, x) => n + x.cents, 0))}</b>
                </span>
                <button
                  className="act primary"
                  disabled={!checked.length || busy || checked.length > 500}
                  onClick={prepare}
                >
                  <ClipboardCheck />
                  预检工资
                </button>
              </div>
              <WorkspaceTable
                caption="核薪名单"
                rows={rows}
                cols={cols}
                action={(r) => (
                  <div className="rowActions">
                    <button onClick={() => inspect(month, r.id)}>查工单</button>
                  </div>
                )}
              />
            </RemoteStatus>
          )}
        </section>
      )}
      {error && (
        <div role="alert" className="pw-error">
          {error}
        </div>
      )}
    </>
  )
}
export default function Piecework(props) {
  const { data: d, open, back, initialFilter } = props
  const [tab, set] = useState('报工明细')
  const [filter, change] = useState({
    scope: '',
    month: initialFilter?.month || '',
    status: initialFilter?.status || '',
    q: initialFilter?.q || '',
    employeeId: initialFilter?.employeeId || '',
    due: initialFilter?.due || '',
    page: 1,
    pageSize: 15,
  })
  const admin = d.user.role === 'admin'
  function inspect(month, employeeId) {
    change({ ...filter, employeeId, q: '', due: '', month, page: 1, scope: '', status: '' })
    set('报工明细')
  }
  return (
    <section className="work pw">
      <div className="workhead">
        <div>
          <h1>计件记录</h1>
          <p>按项目与工序记录完成量、工时和质量，核对计价依据。</p>
        </div>
        <div className="buttons">
          <button className="act" onClick={back}>
            <ArrowLeft />
            业务应用
          </button>
          {tab === '报工明细' && (
            <button className="act primary" onClick={() => open('piecework', { mode: 'submit' })}>
              <Plus />
              新增报工
            </button>
          )}
          {tab === '工序单价' && admin && (
            <button className="act primary" onClick={() => open('piecework', { mode: 'operation' })}>
              <Plus />
              新增工序
            </button>
          )}
        </div>
      </div>
      {admin && (
        <div className="pw-nav">
          {['报工明细', '工序单价', '工资核对'].map((k) => (
            <button className="act" aria-pressed={k === tab} key={k} onClick={() => set(k)}>
              {k}
            </button>
          ))}
        </div>
      )}
      {tab === '工序单价' && admin ? (
        <Rates {...props} />
      ) : tab === '工资核对' && admin ? (
        <Transfer {...props} inspect={inspect} />
      ) : (
        <Reports {...props} filter={filter} set={change} />
      )}
    </section>
  )
}
function BatchEditor({ rows, form }) {
  const [comment, set] = useState(''),
    [acknowledge, check] = useState(false)
  const total = rows.reduce((s, r) => s + r.total, 0)
  return form(
    '批量核对报工',
    '确认通过 ' + rows.length + ' 单',
    () => [
      'batchApprove',
      {
        comment,
        acknowledge,
        items: rows.map(({ id, version, workerVersion }) => ({ id, version, workerVersion })),
      },
    ],
    <>
      <div className="wide hint">
        共 {rows.length} 单 · 参考金额 {cash(total)}。本次只标记已核对，尚未写入工资。
      </div>
      <div className="wide pw-events">
        {rows.map((r) => (
          <article key={r.id}>
            <strong>
              {r.name} · {r.code} · {r.reference}
            </strong>
            <p>
              {r.due}　{r.title}
            </p>
            <b>{amount(r)}</b>
            {r.detail && <p>说明　{r.detail}</p>}
          </article>
        ))}
      </div>
      <label className="wide">
        核对说明
        <textarea required rows={2} maxLength={360} value={comment} onChange={(e) => set(e.target.value)} />
      </label>
      <label className="wide pw-choice">
        <input required type="checkbox" checked={acknowledge} onChange={(e) => check(e.target.checked)} />
        已逐单核实人员、数量、单价与说明
      </label>
    </>,
    !comment.trim() || !acknowledge,
  )
}
