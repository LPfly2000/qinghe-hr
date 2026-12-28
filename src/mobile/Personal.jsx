import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, ChevronLeft, ChevronRight, ClipboardList, RotateCw } from 'lucide-react'
import { useRead, Load } from './collectionForms'
import { PersonalRow, PaySummary, Payroll, Review } from './personalViews'
import './collection.css'
import './personal.css'

const belongs = (r, owner, pay) => r?.employeeId === owner && (!pay || r.status === '已发布')
const take = 10
function Mine({ data, pay, api, offline, filter, change, open }) {
  const key = pay ? 'month' : 'period'
  const q = new URLSearchParams({ page: filter.page, pageSize: take })
  if (filter.value) q.set(key, filter.value)
  const req = useRead(api, 'mobile/' + (pay ? 'pay' : 'performance') + '?' + q, data.revision, offline)
  const result = req.result
  const choices = (pay ? result?.months : result?.periods) || []
  const rows = result?.items.filter((r) => belongs(r, data.user.employeeId, pay))
  const pages = Math.max(1, Math.ceil((result?.total || 0) / take))
  useEffect(() => {
    if (result && filter.page > pages) change({ ...filter, page: pages })
  }, [pages, filter.page, result])
  return (
    <>
      <div className="mc-row mc-top">
        <div>
          <h2>{pay ? '工资单' : '考核目标'}</h2>
          <p>
            {data.profile.name} · {data.profile.code}
          </p>
        </div>
        <button type="button" disabled={offline || req.loading} onClick={req.retry}>
          <RotateCw />
          刷新列表
        </button>
      </div>
      <div className="mc-row mc-filter">
        <select
          aria-label={pay ? '工资月份' : '考核周期'}
          value={filter.value}
          disabled={offline}
          onChange={(e) => change({ page: 1, value: e.target.value })}
        >
          <option value="">{pay ? '全部月份' : '全部周期'}</option>
          {filter.value && !choices.includes(filter.value) && (
            <option value={filter.value}>{filter.value}</option>
          )}
          {choices.map((x) => (
            <option key={x} value={x}>
              {x}
            </option>
          ))}
        </select>
        {result && (
          <small aria-live="polite">
            共 {result.total} {pay ? '份' : '项'}
          </small>
        )}
      </div>
      {pay && <p>仅显示已发布的本人账单。点开后可查看工资金额，请留意周围环境。</p>}
      <Load request={req} offline={offline} />
      {rows && !rows.length && (
        <section className="mc-card mc-empty">
          <ClipboardList size={32} />
          <h3>{pay ? '暂无已发布工资单' : '暂无考核目标'}</h3>
          {filter.value ? (
            <button type="button" onClick={() => change({ page: 1, value: '' })}>
              查看全部
            </button>
          ) : (
            <p>{pay ? '人事发布本人工资单后可在这里核对。' : '主管安排本期目标后可在这里填写自评。'}</p>
          )}
        </section>
      )}
      {rows?.map((row) => (
        <PersonalRow key={row.id} {...{ row, pay, open, offline }} />
      ))}
      {result && pages > 1 && (
        <div className="mc-row mc-pages">
          <button
            type="button"
            disabled={filter.page === 1 || offline}
            onClick={() => change({ ...filter, page: filter.page - 1 })}
          >
            <ChevronLeft />
            上一页
          </button>
          <small>
            第 {filter.page} / {pages} 页
          </small>
          <button
            type="button"
            disabled={filter.page >= pages || offline}
            onClick={() => change({ ...filter, page: filter.page + 1 })}
          >
            下一页
            <ChevronRight />
          </button>
        </div>
      )}
    </>
  )
}

// The desktop detail APIs also serve managers. Resolve the message target
// through the personal projection first, even if the current user is HR.
function useOwned({ api, data, pay, id, offline, revealed, nonce }) {
  const owner = data.user.employeeId
  const read = useCallback(
    async (path, _, opts) => {
      const list = await api(path, undefined, opts)
      const row = list.items.find((r) => r.id === id && belongs(r, owner, pay))
      if (!row) throw new Error('记录已不可用或不属于本人，请返回列表核对。')
      if (pay && !revealed) return { row }
      const info = await api(
        (pay ? 'payroll/item' : 'performance/detail') + '?id=' + encodeURIComponent(id),
        undefined,
        opts,
      )
      const item = pay ? info.slip : info.row
      if (item?.id !== id || !belongs(item, owner, pay)) throw new Error('无法读取本人记录，请返回列表核对。')
      if (pay) {
        const { slip, published, question, answer, issuer, token, receipt, issue } = info
        if (
          published?.status !== '已发布' ||
          row.issue !== issue ||
          row.receipt !== receipt ||
          row.month !== slip.month
        )
          throw new Error('工资单已变化，请重新读取。')
        return { row, info: { slip, published, question, answer, issuer, token, receipt, issue } }
      }
      if (row.version !== item.version || row.locked !== info.cycle.locked)
        throw new Error('考核已变化，请重新读取。')
      return { row, info }
    },
    [api, id, pay, owner, revealed],
  )
  return useRead(
    read,
    'mobile/' + (pay ? 'pay' : 'performance') + '?id=' + encodeURIComponent(id),
    data.revision + '-' + nonce,
    offline,
  )
}
function usePrivacy(pay, initial) {
  const [visible, set] = useState(!pay || !!initial)
  useEffect(() => {
    if (!pay) return
    function hide() {
      set(false)
    }
    function onVisibility() {
      if (document.visibilityState !== 'visible') hide()
    }
    onVisibility()
    window.addEventListener('pagehide', hide)
    window.addEventListener('blur', hide)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('blur', hide)
      document.removeEventListener('visibilitychange', onVisibility)
    }
  }, [pay])
  return [visible, set]
}
function formFor(pay, action, info, task) {
  const self = action === '自评',
    growth = action === '提交反馈',
    question = action === '有疑问',
    appeal = action === '申请复核'
  const confirm = action === '已确认'
  const withdraw = pay && confirm && info.receipt === '有疑问'
  const title = self
    ? '提交自评'
    : growth
      ? '提交反馈'
      : question
        ? '反馈疑问'
        : appeal
          ? '申请复核'
          : withdraw
            ? '撤回疑问并确认'
            : pay
              ? '确认收悉'
              : '确认评分'
  const label = self
    ? '完成情况与依据'
    : growth
      ? '完成情况'
      : question
        ? '疑问说明'
        : appeal
          ? '复核理由'
          : '补充说明（选填）'
  const hint = withdraw
    ? '提交后将撤回当前疑问，并确认收悉本版工资单。'
    : pay
      ? question
        ? '请说明需要核对的项目。不要填写银行卡号等敏感信息。'
        : '只记录收悉，不代表款项到账。确认后仍可提问。'
      : growth
        ? task.plan
        : self
          ? '按实际成果填写，发布评分前可以再次修改。'
          : appeal
            ? '请描述需复核的项目和依据。提交后需等待处理。'
            : '仅确认当前目标评分，结果冻结前仍可申请复核。'
  return {
    pay,
    action,
    self,
    growth,
    confirm,
    title,
    label,
    hint,
    task,
    base: info,
    score: self ? String(info.row.selfScore ?? '') : '',
    note: self ? info.row.selfNote || '' : growth ? task.evidence || '' : '',
    dirty: false,
  }
}
function isStale(f, info) {
  if (!info) return true
  if (f.pay) return f.base.token !== info.token
  if (f.growth)
    return !info.tasks.some(
      (t) => t.id === f.task.id && t.version === f.task.version && t.status === '待反馈',
    )
  return f.base.row.version !== info.row.version || info.cycle.locked
}
function payload(f) {
  const { action, base, note, task } = f
  if (f.pay) return ['payroll/respond', { action, id: base.slip.id, token: base.token, note }]
  const { id, version } = base.row
  if (f.growth)
    return ['performance/task', { id, taskId: task.id, version: task.version, action, evidence: note }]
  return [
    'self',
    { id, version, ...(f.self ? { selfScore: f.score, selfNote: note } : { response: action, reply: note }) },
  ]
}
function PersonalForm({ form, change, info, save, busy, offline, cancel, problem, locked }) {
  const f = form
  const stale = isStale(f, info)
  const validScore = !f.self || (/^\d+(\.\d{1,2})?$/.test(f.score) && Number(f.score) <= 100)
  const valid = validScore && (f.confirm || f.note.trim()) && !offline && !busy && !locked && !stale
  const max = f.pay ? 1000 : 2000
  function update(key, e) {
    change({ ...f, dirty: true, [key]: e.target.value })
  }
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        if (valid) save()
      }}
    >
      <section className="mc-card">
        <div className="mc-row">
          <h3>{f.title}</h3>
          <button type="button" onClick={cancel} disabled={busy}>
            取消
          </button>
        </div>
        <p>{f.hint}</p>
        {f.self && (
          <label>
            自评分（0–100）
            <input
              required
              inputMode="decimal"
              placeholder="最多两位小数"
              maxLength={6}
              disabled={busy || locked}
              value={f.score}
              onChange={(e) => update('score', e)}
            />
          </label>
        )}
        {!validScore && f.score && (
          <p role="alert" className="mc-danger">
            请填写 0 至 100 分，最多两位小数。
          </p>
        )}
        <label>
          {f.label}
          <textarea
            aria-label={f.label}
            autoComplete="off"
            required={!f.confirm}
            rows={f.confirm ? 2 : 5}
            maxLength={max}
            disabled={busy || locked}
            value={f.note}
            onChange={(e) => update('note', e)}
          />
        </label>
        <small className="mp-count">
          {f.note.length} / {max}
        </small>
        {stale && (
          <div className="mc-warning" role="alert">
            原记录已更新，填写内容未提交。请核对最新详情后重新办理。
          </div>
        )}
        {problem && (
          <div className="mc-warning" role="alert">
            {problem}
          </div>
        )}
        {offline && (
          <p className="mc-info" role="status">
            离线期间仅在本页保留输入，联网后请核对再提交。
          </p>
        )}
        {locked || stale ? (
          <button type="button" onClick={cancel}>
            返回详情核对
          </button>
        ) : null}
      </section>
      <button type="submit" className="mc-primary" disabled={!valid}>
        {busy ? '正在提交…' : f.title}
      </button>
    </form>
  )
}
function Detail(props) {
  const { id, pay, initial, offline, setDirty, setBackHandler, api, notify, refresh, data, close } = props
  const [revealed, show] = usePrivacy(pay, initial)
  const [nonce, bump] = useState(0)
  const req = useOwned({ ...props, revealed, nonce })
  const { row, info } = req.result || {}
  const [form, edit] = useState(null),
    [busy, wait] = useState(false)
  const [problem, fail] = useState(''),
    [locked, lock] = useState(false)
  const inFlight = useRef(false),
    mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      setDirty(false)
    }
  }, [setDirty])
  useEffect(() => {
    setDirty(busy || !!form?.dirty)
  }, [busy, form?.dirty, setDirty])
  useLayoutEffect(() => {
    window.scrollTo(0, 0)
  }, [!!form, nonce])
  const reset = useCallback(() => {
    edit(null)
    fail('')
    lock(false)
    bump((x) => x + 1)
  }, [])
  useEffect(() => {
    setBackHandler(() => {
      if (inFlight.current) return
      if (form) reset()
      else close()
    })
    return () => setBackHandler(null)
  }, [setBackHandler, reset, close, !!form])
  function cancel() {
    if (inFlight.current) return
    if (form.dirty && !confirm('放弃这次填写？未提交内容不会保存。')) return
    reset()
  }
  function begin(action, task) {
    edit(formFor(pay, action, info, task))
  }
  async function save() {
    if (inFlight.current || offline || locked || isStale(form, info) || !revealed) return
    inFlight.current = true
    wait(true)
    fail('')
    const controller = new AbortController(),
      timer = setTimeout(() => controller.abort(), 45000)
    try {
      const [path, body] = payload(form)
      await api(path, body, { signal: controller.signal })
      if (!mounted.current) return
      reset()
      notify(form.title + '成功')
      Promise.resolve()
        .then(refresh)
        .catch(() => notify('已保存，请刷新核对进度'))
    } catch (e) {
      if (!mounted.current) return
      const uncertain = !e.status || e.status < 400 || e.status >= 500
      lock(uncertain)
      fail(uncertain ? '提交结果未知，请核对最新记录，勿重复提交。' : e.message)
      if (e.status === 409) bump((x) => x + 1)
    } finally {
      clearTimeout(timer)
      inFlight.current = false
      if (mounted.current) wait(false)
    }
  }
  const hasForm = !!form
  return (
    <>
      <div className="mc-row mc-top">
        <h2>{hasForm ? '填写回应' : pay ? '核对工资' : '目标详情'}</h2>
        <button type="button" disabled={busy} onClick={hasForm ? cancel : close}>
          <ArrowLeft />
          {hasForm ? '返回详情' : '返回列表'}
        </button>
      </div>
      <Load request={req} offline={offline} />
      {pay && row && <PaySummary {...{ row, revealed, show, offline }} />}
      {revealed &&
        row &&
        info &&
        (hasForm ? (
          <>
            <section className="mc-card">
              <strong>{pay ? row.month + ' 工资单 · 第 ' + row.issue + ' 版' : row.goal}</strong>
              {!pay && row.score != null && (
                <p>
                  评分 {row.score} 分　{info.row.feedback}
                </p>
              )}
              {pay && info.question && <p>我的疑问　{info.question}</p>}
              {pay && info.answer && <p>人事答复　{info.answer}</p>}
            </section>
            <PersonalForm {...{ form, change: edit, info, save, busy, offline, cancel, problem, locked }} />
          </>
        ) : pay ? (
          <Payroll {...{ info, begin, offline: offline || !!req.loading }} />
        ) : (
          <Review {...{ info, row, begin, today: data.today, offline: offline || !!req.loading }} />
        ))}
    </>
  )
}
function Workspace(props) {
  const pay = props.page === 'pay'
  const [item, select] = useState(() => ({ id: props.params?.id || null, initial: false }))
  const [filter, change] = useState({ value: '', page: 1 })
  const close = useCallback(() => select({ id: null }), [])
  useLayoutEffect(() => {
    window.scrollTo(0, 0)
  }, [item.id, filter.page])
  return (
    <section className="mc mp" aria-label={pay ? '本人薪酬' : '本人绩效'}>
      {item.id ? (
        <Detail key={item.id} {...{ ...props, ...item, pay, close }} />
      ) : (
        <Mine {...{ ...props, pay, filter, change, open: (id) => select({ id, initial: pay }) }} />
      )}
    </section>
  )
}
export default function Personal(props) {
  return (
    <Workspace key={JSON.stringify([props.page, props.data.user.employeeId, props.params?.id])} {...props} />
  )
}
