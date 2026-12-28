import React, { useCallback, useEffect, useState } from 'react'
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ClipboardPenLine,
  Files,
  History,
  RefreshCw,
  Search,
  Send,
  UserRound,
} from 'lucide-react'
import {
  Empty,
  ErrorLine,
  Facts,
  Field,
  PageBar,
  Read,
  Tag,
  short,
  useAction,
  useDirty,
  useRead,
  useSubpage,
  ymd,
} from './blocks'
import './orgForms.css'

const openDraft = (go, app) => go('apps', { app, mode: 'write' })
const unavailable = '当前没有其他在职管理员受理，请联系人事安排受理人。仍可查阅本人记录。'
const normalize = (s) => s.normalize('NFKC').toLowerCase().trim()
const refreshButton = (request) => (
  <button
    type="button"
    className="of-refresh"
    aria-label="刷新列表"
    onClick={request.retry}
    disabled={request.loading}
  >
    <RefreshCw size={17} />
    刷新
  </button>
)
function Catalogue({ forms, go }) {
  const [q, set] = useState('')
  return (
    <Read request={forms}>
      {({ items, canSubmit }) => {
        const list = items.filter((d) =>
          normalize([d.name, d.title, d.tip, ...d.extra.map((x) => x[1])].join(' ')).includes(normalize(q)),
        )
        return (
          <div className="md-stack">
            <div className="md-section">
              <h2>可用表单 · {items.length}</h2>
              {refreshButton(forms)}
            </div>
            {!items.length ? (
              <>
                <Empty icon={Files}>
                  暂时没有开放的企业表单。请联系人事在电脑端创建并启用允许员工提交的应用。
                </Empty>
                <button type="button" className="md-secondary" onClick={() => go('support')}>
                  前往人事服务
                </button>
              </>
            ) : (
              <>
                <label className="of-search">
                  <Search size={18} />
                  <input
                    type="search"
                    aria-label="搜索企业表单"
                    value={q}
                    onChange={(e) => set(e.target.value)}
                    placeholder="搜索表单名称或字段"
                  />
                </label>
                {!canSubmit && <p className="md-note">{unavailable}</p>}
                {!list.length && <Empty>找不到匹配的表单，请换个关键词。</Empty>}
                {list.map((d) => (
                  <article key={d.id} className="md-card of-app">
                    <div className="md-clock-head">
                      <span>
                        <ClipboardPenLine size={21} />
                      </span>
                      <div>
                        <h3>{d.name}</h3>
                        <p>{d.tip || [d.title, ...d.extra.slice(0, 2).map((x) => x[1])].join(' · ')}</p>
                      </div>
                    </div>
                    <div className="md-actions">
                      <button
                        type="button"
                        className="md-secondary"
                        aria-label={d.name + ' 我的记录'}
                        onClick={() => go('apps', { app: d.id })}
                      >
                        <History size={16} />
                        我的记录
                      </button>
                      <button
                        type="button"
                        className="md-primary"
                        aria-label={'填写' + d.name}
                        disabled={!canSubmit || forms.loading}
                        onClick={() => openDraft(go, d.id)}
                      >
                        填写
                        <ArrowRight size={16} />
                      </button>
                    </div>
                  </article>
                ))}
              </>
            )}
          </div>
        )
      }}
    </Read>
  )
}

function specs(def) {
  return [
    { key: 'title', label: def.title, type: 'text', max: 120, required: true },
    { key: 'due', label: '跟进日期', type: 'date', required: true },
    ...def.extra.map(([key, label, type]) => ({
      key,
      label,
      type,
      max: 240,
      required: def.fieldRules[key]?.required !== false,
      options: def.fieldRules[key]?.options,
    })),
    { key: 'detail', label: def.detail || '办理说明', type: 'area', required: false, max: 2000 },
  ]
}
const facts = (fields, values) =>
  fields.map(({ key, label, type }) => {
    const value = values[key]
    return [label, value != null && type === 'money' ? Number(value).toFixed(2) + ' 元' : value]
  })
function HistoryView({ props, def, canSubmit }) {
  const { api, data, go, setBackHandler, params } = props
  const [page, change] = useState(1)
  const [expanded, view] = useState(params.recordId || '')
  const records = useRead(
    api,
    'mobile/records?' + new URLSearchParams({ app: def.id, page, pageSize: 10 }),
    data.revision,
  )
  const rows = records.value?.items || []
  const selected = rows.some((x) => x.id === expanded)
  useSubpage(setBackHandler, selected, () => view(''))
  useEffect(() => {
    if (!records.loading && !records.error && page > 1 && records.value && !rows.length) change(page - 1)
  }, [page, records.value, records.loading, records.error])
  return (
    <div className="md-stack">
      <section className="md-card">
        <h2>
          <Files />
          {def.name}
        </h2>
        {def.tip && <p>{def.tip}</p>}
        {canSubmit ? (
          <button className="md-primary" onClick={() => openDraft(go, def.id)}>
            填写新表单 <ArrowRight size={17} />
          </button>
        ) : (
          <p>{unavailable}</p>
        )}
      </section>
      <div className="md-section">
        <h2>我的记录{records.value ? ' · ' + records.value.total : ''}</h2>
        {refreshButton(records)}
      </div>
      <Read request={records}>
        {(r) => (
          <>
            {!r.items.length && <Empty>你还没有这张表单的记录。提交后可在这里查看办理状态和回复。</Empty>}
            {!!r.items.length && !!expanded && !selected && (
              <div className="md-note">当前页未找到指定记录，请刷新或翻页查看。</div>
            )}
            {r.items.map((row) => {
              const show = row.id === expanded
              return (
                <article className={'md-card of-record' + (show ? ' md-focus' : '')} key={row.id}>
                  <button
                    className="of-toggle"
                    aria-expanded={show}
                    type="button"
                    onClick={() => view(show ? '' : row.id)}
                  >
                    <span className="of-line">
                      <strong>{row.title}</strong>
                      <Tag>{row.status}</Tag>
                    </span>
                    <span className="of-line">
                      <small>
                        {short(row.updated)} 更新{row.reply ? ' · 有回复' : ''}
                      </small>
                      <ChevronDown size={18} />
                    </span>
                  </button>
                  {show && (
                    <>
                      {row.reply && (
                        <div className="md-note">
                          <strong>处理回复</strong>
                          <p>{row.reply}</p>
                        </div>
                      )}
                      <Facts rows={facts(specs(def), row)} />
                    </>
                  )}
                </article>
              )
            })}
            <PageBar
              result={r}
              set={(n) => {
                view('')
                change(n)
              }}
            />
          </>
        )}
      </Read>
      <button type="button" className="md-secondary" onClick={() => go('apps')}>
        查看全部表单
      </button>
    </div>
  )
}

function Input({ field: f, value, change }) {
  const number = ['count', 'money', 'number'].includes(f.type)
  const hint = f.type === 'count' ? '请输入正整数' : number ? '可填 0，最多两位小数' : null
  const props = {
    'aria-label': f.label,
    name: f.key,
    value: value ?? '',
    required: f.required,
    onChange: (e) => change(f.key, e.target.value),
  }
  return (
    <Field
      title={
        <>
          {f.label}
          {!f.required && <small>（选填）</small>}
        </>
      }
      hint={hint}
    >
      {f.options ? (
        <select {...props}>
          <option value="">请选择</option>
          {f.options.map((x) => (
            <option key={x} value={x}>
              {x}
            </option>
          ))}
        </select>
      ) : f.type === 'date' ? (
        <input {...props} type="date" min="2000-01-01" max="2099-12-31" />
      ) : f.type === 'area' ? (
        <textarea {...props} rows={4} maxLength={f.max} />
      ) : (
        <input
          {...props}
          type="text"
          maxLength={number ? 16 : f.max}
          inputMode={number ? (f.type === 'count' ? 'numeric' : 'decimal') : 'text'}
        />
      )}
    </Field>
  )
}
function assemble(def, fields, raw) {
  const payload = { app: def.id, appVersion: def.version }
  for (const f of fields) {
    const value = (raw[f.key] || '').trim()
    const error = (msg) => ({ key: f.key, error: '「' + f.label + '」' + msg })
    if (!value) {
      if (f.required) return error('需要填写')
      continue
    }
    if (f.options && !f.options.includes(value)) return error('请重新选择')
    if (
      f.type === 'date' &&
      (!/^20\d\d-\d\d-\d\d$/.test(value) || !Number.isFinite(Date.parse(value)) || ymd(value, 0) !== value)
    )
      return error('请填写 2000 至 2099 年的有效日期')
    if (['money', 'count', 'number'].includes(f.type)) {
      const digits = normalize(value),
        n = Number(digits)
      if (f.type === 'count' && (!/^\d+$/.test(digits) || n < 1)) return error('必须是正整数')
      if (!/^\d+(?:\.\d{1,2})?$/.test(digits) || n > 1e8) return error('须在 0 至 1 亿之间，最多两位小数')
      payload[f.key] = n
    } else payload[f.key] = value
  }
  return { payload }
}
function Draft({ props, forms, live }) {
  const { data, offline, replace, setDirty } = props
  const [def, update] = useState(live)
  const [raw, set] = useState(() => ({ due: ymd(data.today, 7) }))
  const [review, check] = useState(null)
  const [error, fail] = useState(null)
  const [dirty, touch] = useState(false)
  const action = useAction(props, (result) => {
    replace('apps', { app: def.id, recordId: result.id })
    return result.replayed ? '已找回原记录，没有重复提交' : '表单已提交'
  })
  const locked = !!action.pending || action.busy
  useDirty(setDirty, dirty || locked)
  const stale = !forms.loading && !forms.error && live?.version !== def.version
  const blocked = locked || offline || !!forms.error || forms.loading || stale || !forms.value?.canSubmit
  const fields = specs(def)
  function change(key, value) {
    touch(true)
    fail(null)
    set((old) => ({ ...old, [key]: value }))
  }
  function inspect(e) {
    e.preventDefault()
    if (blocked) return
    const result = assemble(def, fields, raw)
    if (result.error) {
      fail(result)
      e.currentTarget.elements.namedItem(result.key)?.focus()
      return
    }
    check(result.payload)
    fail(null)
    window.scrollTo(0, 0)
  }
  const edit = () => {
    check(null)
    fail(null)
    window.scrollTo(0, 0)
  }
  const applyUpdate = () => {
    // Only fields whose identities and labels still match may carry over.
    const next = {}
    const compatible = specs(live)
    for (const f of fields) {
      const target = compatible.find((x) => x.key === f.key && x.label === f.label && x.type === f.type)
      if (target && (!target.options || target.options.includes(raw[f.key]))) next[f.key] = raw[f.key]
    }
    set(next)
    update(live)
    edit()
  }
  return (
    <div className="md-stack">
      <div className="md-hint">
        <UserRound />
        <span>
          {data.user.name} · {data.user.department} · 本人填写
        </span>
      </div>
      {stale && !locked && (
        <div className="md-note" role="alert">
          {live ? (
            <>
              表单已更新，请按新版重新核对。名称和类型不变的项目会保留，其他项目需重填。
              <button type="button" className="md-secondary" onClick={applyUpdate}>
                按新版继续填写
              </button>
            </>
          ) : (
            <>该表单已停用，不能再提交。你可以在离开前复制需要保留的内容。</>
          )}
        </div>
      )}
      <ErrorLine text={forms.error} retry={forms.retry} />
      {live && !forms.value.canSubmit && <p className="md-note">{unavailable}</p>}
      {review ? (
        <>
          <section className="md-card">
            <h2>
              <CheckCircle2 />
              核对{def.name}
            </h2>
            <p>提交后进入「{def.stages[0]}」，由管理员处理。</p>
            <Facts rows={facts(fields, review)} />
          </section>
          {action.status}
          {!action.pending && (
            <>
              <button
                type="button"
                className="md-primary"
                disabled={blocked}
                onClick={() => action.begin('record', review)}
              >
                <Send size={17} />
                {action.busy ? '正在提交…' : '确认提交'}
              </button>
              <button type="button" className="md-secondary" disabled={locked} onClick={edit}>
                返回修改
              </button>
              {action.error && (
                <button type="button" className="md-link" disabled={locked || offline} onClick={forms.retry}>
                  重新读取表单
                </button>
              )}
            </>
          )}
        </>
      ) : (
        <form className="md-stack" autoComplete="off" noValidate onSubmit={inspect}>
          <section className="md-card md-fields">
            <h2>
              <ClipboardPenLine />
              {def.name}
            </h2>
            {def.tip && <p>{def.tip}</p>}
            {fields.map((f) => (
              <div className="of-control" key={f.key}>
                <Input field={f} value={raw[f.key]} change={change} />
                {error?.key === f.key && <ErrorLine text={error.error} />}
              </div>
            ))}
          </section>
          <button className="md-primary" disabled={blocked}>
            核对表单 <ArrowRight size={17} />
          </button>
        </form>
      )}
    </div>
  )
}

export default function OrgForms(props) {
  const { api, data, params, go } = props
  // The designer caps this catalogue at 100 forms. Search both pages,
  // never merge records across forms or identities.
  const reader = useCallback(
    async (path, body, opts) => {
      const first = await api(path, body, opts)
      if (first.total <= first.pageSize) return first
      const rest = await api(path + '&page=2', body, opts)
      const items = first.items.concat(rest.items)
      if (first.total !== rest.total || new Set(items.map((x) => x.id)).size !== first.total)
        throw new Error('表单列表已变化，请重新加载。')
      return { ...first, items }
    },
    [api],
  )
  const forms = useRead(reader, 'mobile/apps?pageSize=50', data.revision)
  const current = forms.value?.items.find((d) => d.id === params.app)
  const [opened, remember] = useState(false)
  useEffect(() => {
    if (current) remember(true)
  }, [current])
  let content
  if (!params.app) content = <Catalogue forms={forms} go={go} />
  else if ((current || opened) && params.mode === 'write')
    content = <Draft props={props} forms={forms} live={current} />
  else
    content = (
      <Read request={forms}>
        {(r) =>
          current ? (
            <HistoryView props={props} def={current} canSubmit={r.canSubmit} />
          ) : (
            <Empty>表单已停用或不可查看。请返回表单列表。</Empty>
          )
        }
      </Read>
    )
  return <div className="of-screen">{content}</div>
}
