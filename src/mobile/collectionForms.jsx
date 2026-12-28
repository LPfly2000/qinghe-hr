import React, { useEffect, useRef, useState } from 'react'
import { Camera, FileText, FolderOpen, Plus, Trash2, X } from 'lucide-react'
import { kinds, limits, size, warning } from '../../shared/materials.js'
import {
  categories,
  proofs,
  money,
  cents,
  amount,
  maxLines,
  maxTotal,
  normalizeRef,
} from '../../shared/expenses.js'
import { calculatePiece, rateAt } from '../../shared/piecework.js'
import { prepareFile, readBase64 } from './collectionPhoto.js'

export function useRead(api, path, revision, offline) {
  const [snapshot, update] = useState(null)
  const [nonce, retry] = useState(0)
  useEffect(() => {
    if (!path || offline) return
    const control = new AbortController()
    update((prev) => ({ path, loading: true, result: prev?.path === path ? prev.result : null }))
    api(path, undefined, { signal: control.signal })
      .then((result) => {
        if (!control.signal.aborted) update({ path, result })
      })
      .catch((e) => {
        if (!control.signal.aborted) update({ path, error: e.message })
      })
    return () => control.abort()
  }, [api, path, revision, offline, nonce])
  return { ...(snapshot?.path === path ? snapshot : {}), retry: () => retry((x) => x + 1) }
}
export function Load({ request, offline }) {
  if (request.result) return null
  if (offline)
    return (
      <p className="mc-info" role="status">
        网络已断开，联网后重新读取。
      </p>
    )
  return request.error ? (
    <div role="alert" className="mc-warning">
      {request.error}
      <button type="button" onClick={request.retry}>
        重新读取
      </button>
    </div>
  ) : (
    <p role="status" className="mc-info">
      正在读取…
    </p>
  )
}
const choices = (values) =>
  values.map((v) => (
    <option key={v} value={v}>
      {v}
    </option>
  ))
const token = (row) => (row ? { id: row.id, version: row.version } : {})
const field = (v, set, k) => ({ value: v[k], onChange: (e) => set({ ...v, [k]: e.target.value }) })
const noteRequired = (l) => l.category === '其他' || l.proof === '内部凭证'

function FilePreview({ selection, clear }) {
  const { file, original } = selection
  const [preview, set] = useState('')
  useEffect(() => {
    if (file.type === 'application/pdf') return
    const url = URL.createObjectURL(file)
    set(url)
    return () => URL.revokeObjectURL(url)
  }, [file])
  return (
    <div className="mc-photo">
      {file.type === 'application/pdf' ? (
        <div className="mc-info">
          <FileText size={22} />
          PDF 仅核对文件名和大小，不在线打开。
        </div>
      ) : (
        preview && <img alt="待提交图片预览" src={preview} />
      )}
      <div className="mc-row">
        <span>
          {file.name} · {size(file.size)}
        </span>
        <button type="button" aria-label="移除文件" onClick={clear}>
          <X size={17} />
          移除
        </button>
      </div>
      {!original && file.type !== 'application/pdf' && (
        <p>将提交原图，可能含定位等拍摄信息。请先核对隐私。</p>
      )}
      {original && <p>原图 {size(original)}，已在本机压缩为 JPG。请放大核对清晰度，提交的是上方副本。</p>}
    </div>
  )
}
export function Capacity({ personal }) {
  if (!personal) return null
  return (
    <div className="mc-space">
      <span>材料用量（含历史版本）</span>
      <strong>
        {size(personal.bytes)} / {size(limits.person)}
      </strong>
      <progress value={personal.bytes} max={limits.person} aria-label="个人材料空间" />
      <small>
        {personal.files} / {limits.perPerson} 件 · 每件最多 1 MiB
      </small>
    </div>
  )
}
export function MaterialForm({ data, row, send, commit, personal, dirty, refresh }) {
  const [version, record] = useState(data.profile.version)
  const [v, set] = useState({ kind: row?.kind || kinds[0], title: row?.title || '', note: '' })
  const [selection, select] = useState(null)
  const [reading, read] = useState(false),
    [error, fail] = useState('')
  const photo = useRef(),
    library = useRef(),
    counter = useRef(0)
  const stale = version !== data.profile.version
  async function choose(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const id = ++counter.current
    select(null)
    fail('')
    read(true)
    dirty()
    try {
      const result = await prepareFile(file)
      if (id === counter.current) select(result)
    } catch (err) {
      if (id === counter.current) fail(err.message)
    } finally {
      if (id === counter.current) read(false)
    }
  }
  const full =
    personal &&
    (personal.files >= limits.perPerson || personal.bytes + (selection?.file.size || 0) > limits.person)
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (!selection || reading || full || stale) return
        send(async () => {
          const { file } = selection
          return [
            'materials/upload',
            {
              employeeId: data.user.employeeId,
              employeeVersion: version,
              ...(row ? token(row) : { kind: v.kind, title: v.title.trim() }),
              note: v.note.trim(),
              name: file.name,
              mime: file.type,
              base64: await readBase64(file),
            },
            '材料已提交，等待人事核对',
          ]
        })
      }}
    >
      <div className="mc-info">{warning}</div>
      <section className="mc-card">
        <label>
          材料类别
          <select {...field(v, set, 'kind')} disabled={!!row}>
            {choices(kinds)}
          </select>
        </label>
        <label>
          材料标题
          <input
            maxLength={60}
            required
            placeholder="例如：入职培训记录"
            {...field(v, set, 'title')}
            readOnly={!!row}
          />
        </label>
        <label>
          备注（选填）
          <textarea rows="2" maxLength={240} {...field(v, set, 'note')} />
        </label>
      </section>
      <section className="mc-card">
        <h3>{row ? '选择新的文件' : '添加文件'}</h3>
        {row && <p>已提交过的相同文件不能重复使用。</p>}
        <input
          type="file"
          aria-label="相机拍照"
          ref={photo}
          accept="image/jpeg,image/png"
          capture="environment"
          onChange={choose}
          hidden
        />
        <input
          type="file"
          aria-label="材料文件"
          ref={library}
          accept="image/jpeg,image/png,application/pdf,.pdf,.jpg,.jpeg,.png"
          onChange={choose}
          hidden
        />
        <div className="mc-actions">
          <button type="button" disabled={reading} onClick={() => photo.current.click()}>
            <Camera />
            拍照
          </button>
          <button type="button" disabled={reading} onClick={() => library.current.click()}>
            <FolderOpen />
            选择文件
          </button>
        </div>
        {reading && <p role="status">正在本机处理照片…</p>}
        {error && (
          <p role="alert" className="mc-danger">
            {error}
          </p>
        )}
        {selection && (
          <FilePreview
            selection={selection}
            clear={() => {
              select(null)
              fail('')
            }}
          />
        )}
        <p>单件 PDF、JPG 或 PNG。图片过大时尝试本机压缩，PDF 限 1 MiB 和 20 页。</p>
        <Capacity personal={personal} />
        {full && (
          <p role="alert" className="mc-danger">
            个人件数或容量不足，请联系管理员核对。
          </p>
        )}
      </section>
      {stale && (
        <div className="mc-warning" role="alert">
          档案已更新，请重新核对本人信息。
          <button type="button" onClick={() => record(data.profile.version)}>
            确认仍为 {data.profile.name} · {data.profile.code}
          </button>
        </div>
      )}
      {commit(row ? '确认补交' : '确认提交材料', !selection || reading || full || stale || !v.title.trim())}
    </form>
  )
}

function blank(spent) {
  return { category: categories[0], spent, amount: '', proof: proofs[0], receipt: '', note: '' }
}
export function ExpenseForm({ data, info, row, send, commit, dirty }) {
  const [v, set] = useState({ title: row?.title || '', detail: row?.detail || '' })
  const [items, update] = useState(() =>
    info?.items?.length
      ? info.items.map(({ line, cents, ...x }) => ({ ...x, amount: amount(cents) }))
      : [{ ...blank(row ? '' : data.today), amount: row ? amount(row.total) : '' }],
  )
  const total = items.reduce((s, x) => s + (cents(x.amount) ?? 0), 0)
  const targets = useRef([]),
    pending = useRef(null)
  const seen = new Set()
  const issues = items.map((item, i) => {
    const ref = normalizeRef(item.receipt)
    const first = seen.has(ref) ? items.findIndex((x) => normalizeRef(x.receipt) === ref) + 1 : 0
    if (ref) seen.add(ref)
    return item.amount && !cents(item.amount)
      ? '金额须大于零，最多两位小数。'
      : item.receipt && !ref
        ? '凭证号需含 4 至 64 位汉字、字母或数字。'
        : first
          ? '凭证号与第 ' + first + ' 项重复。'
          : noteRequired(item) && !item.note.trim()
            ? '其他类别或内部凭证请写明费用说明。'
            : ''
  })
  useEffect(() => {
    if (pending.current !== null) {
      targets.current[pending.current]?.scrollIntoView({ block: 'start' })
      pending.current = null
    }
  }, [items.length])
  const change = (i, key) => ({
    value: items[i][key],
    onChange: (e) => update(items.map((x, index) => (i === index ? { ...x, [key]: e.target.value } : x))),
  })
  function add() {
    dirty()
    pending.current = items.length
    update([...items, blank(data.today)])
  }
  function remove(i) {
    if (
      (items[i].amount || items[i].receipt || items[i].note) &&
      !confirm('移除费用明细第 ' + (i + 1) + ' 项？')
    )
      return
    dirty()
    update(items.filter((_, j) => j !== i))
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (issues.some(Boolean) || total > maxTotal) return
        send(() => ['expenses/submit', { ...token(row), ...v, items }, '报销已提交，等待复核'])
      }}
    >
      <section className="mc-card">
        <label>
          费用事由
          <input maxLength={120} required placeholder="例如：客户现场交通费" {...field(v, set, 'title')} />
        </label>
        <label>
          补充说明（选填）
          <textarea maxLength={2000} rows="2" {...field(v, set, 'detail')} />
        </label>
        <p>逐项登记凭证号，请另行保管原件。系统不会自动转账。</p>
      </section>
      {items.map((item, i) => (
        <section
          key={i}
          className="mc-card"
          ref={(el) => {
            targets.current[i] = el
          }}
        >
          <div className="mc-row">
            <h3>费用明细 {i + 1}</h3>
            {items.length > 1 && (
              <button type="button" aria-label={'移除第 ' + (i + 1) + ' 项'} onClick={() => remove(i)}>
                <Trash2 size={15} />
                移除
              </button>
            )}
          </div>
          <label>
            费用类别<select {...change(i, 'category')}>{choices(categories)}</select>
          </label>
          <label>
            发生日期
            <input
              type="date"
              required
              min={data.profile.hireDate}
              max={data.today}
              {...change(i, 'spent')}
            />
          </label>
          <label>
            金额（元）
            <input inputMode="decimal" required placeholder="0.00" maxLength={12} {...change(i, 'amount')} />
          </label>
          <label>
            凭证类型<select {...change(i, 'proof')}>{choices(proofs)}</select>
          </label>
          <label>
            凭证号
            <input
              required
              maxLength={80}
              autoCapitalize="characters"
              placeholder="按原凭证填写，至少 4 位"
              {...change(i, 'receipt')}
            />
          </label>
          <label>
            费用说明{!noteRequired(item) && '（选填）'}
            <input maxLength={300} required={noteRequired(item)} {...change(i, 'note')} />
          </label>
          {issues[i] && (
            <p className="mc-danger" role="status">
              {issues[i]}
            </p>
          )}
        </section>
      ))}
      {items.length < maxLines && (
        <button type="button" className="mc-add" onClick={add}>
          <Plus />
          再添一项
        </button>
      )}
      <div className="mc-sum">
        <span>合计 · {items.length} 项</span>
        <b>{items.every((x) => cents(x.amount)) ? money(total) : '待填写'}</b>
      </div>
      {total > maxTotal && (
        <p role="alert" className="mc-danger">
          合计超过 {money(maxTotal)}。
        </p>
      )}
      {commit(row ? '确认重提' : '提交报销', issues.some(Boolean) || total > maxTotal)}
    </form>
  )
}

export function PieceForm({ data, row, send, commit, api, offline }) {
  const [v, set] = useState({
    due: row?.due || data.today,
    operationId: row?.operationId || '',
    reference: row?.reference || '',
    quantity: row?.quantity ?? '',
    rejected: row?.rejected ?? '0',
    defect: row?.defect || '',
    detail: row?.detail || '',
  })
  const req = useRead(
    api,
    'piecework/options?employeeId=' + encodeURIComponent(data.user.employeeId),
    null,
    offline,
  )
  const ops = req.result?.operations
  const op = ops?.find((x) => x.id === v.operationId)
  const hours = op?.unit === '小时'
  const rate = rateAt(op, v.due)
  const [price, setPrice] = useState(null)
  function refreshPrices() {
    setPrice(rate?.id || null)
    req.retry()
  }
  let bill, error
  try {
    if (v.quantity !== '' && rate)
      bill = calculatePiece(op.unit, v.quantity, hours ? 0 : v.rejected, rate.cents)
  } catch (e) {
    error = e.message
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (!bill || req.loading) return
        send(() => [
          'piecework/submit',
          {
            ...token(row),
            employeeId: data.user.employeeId,
            ...v,
            rejected: hours ? 0 : v.rejected,
            defect: bill.rejected ? v.defect : '',
            rateId: rate.id,
          },
          '报工已提交，等待核对',
        ])
      }}
    >
      <section className="mc-card">
        <label>
          生产日期
          <input
            type="date"
            min={data.profile.hireDate}
            max={data.today}
            required
            {...field(v, set, 'due')}
          />
        </label>
        <label>
          工单编号
          <input
            required
            maxLength={64}
            autoCapitalize="characters"
            placeholder="例如：A26-001"
            {...field(v, set, 'reference')}
          />
        </label>
        <p>每人每张工单只报一次。分次或分工序请使用不同子单号。</p>
        <div className="mc-row">
          <h3>项目与工序</h3>
          <button type="button" onClick={refreshPrices} disabled={req.loading || offline}>
            刷新单价
          </button>
        </div>
        <Load request={req} offline={offline} />
        {ops?.length === 0 && <p role="status">暂无可用工序，请联系管理员启用工序和单价。</p>}
        {!!ops?.length && (
          <label>
            选择工序
            <select
              required
              value={op ? v.operationId : ''}
              onChange={(e) => {
                setPrice(null)
                set({ ...v, operationId: e.target.value, quantity: '', rejected: '0', defect: '' })
              }}
            >
              <option value="">请选择适用工序</option>
              {ops.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.project} · {x.process} · {x.department || '全公司'}（{x.unit}）
                </option>
              ))}
            </select>
          </label>
        )}
        {ops && v.operationId && !op && <p className="mc-danger">原工序已不可用，请重新选择。</p>}
        {op && (
          <p>
            {op.project} · {op.process}　{op.department || '全公司'}
          </p>
        )}
        {op && !rate && <p className="mc-danger">所选日期没有生效的单价，请核对生产日期或联系人事。</p>}
        {rate && (
          <div className="mc-info">
            {money(rate.cents)} / {op.unit} · {rate.effective} 起生效
            {price && price !== rate.id && <p className="mc-danger">单价已变化，请重新核对。</p>}
          </div>
        )}
      </section>
      {op && (
        <section className="mc-card">
          <label>
            {hours ? '工时（小时）' : '完成数量（' + op.unit + '）'}
            <input
              required
              inputMode={hours ? 'decimal' : 'numeric'}
              maxLength={7}
              placeholder={hours ? '最多 24 小时' : '含不合格数'}
              {...field(v, set, 'quantity')}
            />
          </label>
          {!hours && (
            <label>
              不合格数
              <input inputMode="numeric" required maxLength={7} {...field(v, set, 'rejected')} />
            </label>
          )}
          {!hours && Number(v.rejected) > 0 && (
            <label>
              不合格原因
              <input required maxLength={240} {...field(v, set, 'defect')} />
            </label>
          )}
          <label>
            报工说明（选填）
            <textarea rows="2" maxLength={500} {...field(v, set, 'detail')} />
          </label>
          {error && (
            <p className="mc-danger" role="alert">
              {error}
            </p>
          )}
          {bill && (
            <div className="mc-sum" role="status">
              <span>
                {hours ? '计时' : '合格'} {bill.qualified} {op.unit} · 预计
              </span>
              <b>{money(bill.cents)}</b>
            </div>
          )}
          <p>按生产当日生效单价试算，核对和入薪进度请查看报工记录。</p>
        </section>
      )}
      {commit(row ? '重新提交' : '提交报工', !bill || req.loading)}
    </form>
  )
}

export function ActionForm({ row, send, commit, action }) {
  const [note, set] = useState('')
  const cancel = action === '作废报工',
    ack = action === '确认收悉'
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (cancel && !note.trim()) return
        send(() => {
          if (cancel)
            return ['piecework/decide', { ...token(row), action: 'cancel', comment: note }, '已作废报工']
          if (action === '撤回报销') return ['expenses/withdraw', { ...token(row), note }, '已撤回报销']
          return [
            'materials/act',
            { ...token(row), op: ack ? 'ack' : 'withdraw', note },
            ack ? '已确认收悉' : '已撤回材料',
          ]
        })
      }}
    >
      <section className="mc-card">
        <p>
          {cancel
            ? '作废后不可恢复，原工单编号也不可复用。'
            : ack
              ? '收悉仅表示已收到，不代表签字或核实内容。'
              : '撤回后可修改并重新提交。'}
        </p>
        <label>
          {cancel ? '作废原因' : ack ? '收悉说明（选填）' : '撤回说明（选填）'}
          <textarea
            rows="3"
            maxLength={cancel ? 400 : 240}
            required={cancel}
            value={note}
            onChange={(e) => set(e.target.value)}
          />
        </label>
      </section>
      {commit(ack ? action : '确认' + action, cancel && !note.trim(), cancel)}
    </form>
  )
}
