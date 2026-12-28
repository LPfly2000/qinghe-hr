import React, { useState, useEffect, useRef } from 'react'
import {
  ChevronLeft,
  Plus,
  Download,
  Check,
  RefreshCw,
  Search,
  SlidersHorizontal,
  FolderOpen,
  Archive,
} from 'lucide-react'
import { api as profileApi } from './client'
import { WorkspaceTable, Tag } from './Table'
import { download } from './shared'
import './attributes.css'
import AttributeRequests from './AttributeRequests'
const kinds = { text: '文本', number: '数字', date: '日期', choice: '单选', boolean: '开关' }
const visibility = { hr: '人事私有', self: '本人和人事', department: '本人、当前部门主管和人事' }
const empty = {
  section: '',
  label: '',
  kind: 'text',
  visibility: 'hr',
  required: false,
  external: false,
  selfPropose: false,
  options: [],
}
const desc = (f) => f.section + ' / ' + f.label
const show = (x) => (x === true ? '是' : x === false ? '否' : (x ?? '—'))
const parse = (kind, v) =>
  v === '' ? null : kind === 'number' ? Number(v) : kind === 'boolean' ? v === 'true' : v
function useRead(api, path, revision, body) {
  const [result, set] = useState({})
  const key = JSON.stringify([path, revision, body])
  useEffect(() => {
    const c = new AbortController()
    api(path, body, { signal: c.signal })
      .then((data) => {
        if (!c.signal.aborted) set({ key, data })
      })
      .catch((e) => {
        if (!c.signal.aborted) set({ key, error: e.message })
      })
    return () => c.abort()
  }, [key])
  return result.key === key ? result : {}
}
function Hint({ error, retry }) {
  return (
    <p role={error ? 'alert' : 'status'} className={error ? 'af-error' : 'af-muted'}>
      {error || '正在读取档案字段…'}
      {error && retry && (
        <button type="button" className="link" onClick={retry}>
          重新读取
        </button>
      )}
    </p>
  )
}
function grouped(fields) {
  const map = new Map()
  for (const f of fields) {
    if (!map.has(f.section)) map.set(f.section, [])
    map.get(f.section).push(f)
  }
  return [...map]
}
export function ProfileAttributes({ data: d, employeeId, go }) {
  const { data, error } = useRead(
    profileApi,
    'attributes?employeeId=' + encodeURIComponent(employeeId),
    d.user.username,
  )
  if (error)
    return (
      <p className="wide af-error" role="alert">
        {error}
      </p>
    )
  if (!data?.fields.length) return null
  return (
    <details className="wide af-summary">
      <summary>扩展档案 · {data.fields.length} 项</summary>
      {grouped(data.fields).map(([section, fs]) => (
        <div key={section}>
          <h4>{section}</h4>
          {fs.map((f) => (
            <dl key={f.id}>
              <dt>{f.label}</dt>
              <dd>
                {show(f.value)}
                {f.retired ? '（历史选项）' : f.required && f.value === null ? ' 待补' : ''}
              </dd>
            </dl>
          ))}
        </div>
      ))}
      <button className="link" type="button" onClick={() => go('档案字段', { employeeId })}>
        {d.user.role === 'admin' ? '维护扩展档案' : '查看档案字段'}
      </button>
    </details>
  )
}
function Input({ field: f, value, onChange, filter = false }) {
  const props = {
    value,
    onChange: (e) => onChange(e.target.value),
    'aria-label': filter ? '精确匹配值' : desc(f),
    required: filter || (f.required && f.value !== null),
  }
  if (f.kind === 'boolean')
    return (
      <select {...props}>
        <option value="">未填写</option>
        <option value="true">是</option>
        <option value="false">否</option>
      </select>
    )
  if (f.kind === 'choice' && !filter)
    return (
      <select {...props}>
        <option value="">未填写</option>
        {f.retired && <option value={f.value}>{f.value}（历史）</option>}
        {f.options.map((s) => (
          <option key={s}>{s}</option>
        ))}
      </select>
    )
  if (f.kind === 'choice')
    return (
      <>
        <input {...props} list="af-options" placeholder="可输入历史选项" />
        <datalist id="af-options">
          {f.options.map((x) => (
            <option key={x} value={x} />
          ))}
        </datalist>
      </>
    )
  if (f.kind === 'date') return <input {...props} type="date" min="1900-01-01" max="2199-12-31" />
  if (f.kind === 'number') return <input {...props} type="number" step="any" min={-1e12} max={1e12} />
  return <input {...props} maxLength={300} type="text" />
}
function Profile({ api, admin, employeeId, back, notify }) {
  const [tick, reload] = useState(0),
    [values, edit] = useState({}),
    [error, fail] = useState(''),
    [busy, wait] = useState(false)
  const { data, error: problem } = useRead(
    api,
    'attributes?employeeId=' + encodeURIComponent(employeeId),
    tick,
  )
  const changes = Object.keys(values).length
  const discard = () => !changes || confirm('放弃尚未保存的字段修改？')
  const refresh = () => {
    if (discard()) {
      edit({})
      reload(tick + 1)
      fail('')
    }
  }
  async function save(e) {
    e.preventDefault()
    if (busy || !changes) return
    try {
      wait(true)
      fail('')
      const delta = Object.fromEntries(
        data.fields
          .filter((f) => Object.hasOwn(values, f.id))
          .map((f) => [f.id, parse(f.kind, values[f.id])]),
      )
      const r = await api('attributes/update', { employeeId, values: delta, version: data.version })
      edit({})
      reload(tick + 1)
      notify('已保存 ' + r.count + ' 项字段')
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <>
      <div className="af-line">
        <button className="link" disabled={busy} onClick={() => discard() && back()}>
          <ChevronLeft />
          返回档案查询
        </button>
        <span className="af-grow" />
        <button className="act" disabled={busy} onClick={refresh}>
          <RefreshCw />
          刷新字段
        </button>
      </div>
      {!data ? (
        <Hint error={problem} retry={refresh} />
      ) : (
        <form onSubmit={save}>
          <div className="af-line">
            <h2>
              {data.employee.name} · {data.employee.code}
            </h2>
            <span>{data.employee.department}</span>
            <Tag>{data.employee.status}</Tag>
          </div>
          <p className="af-muted">
            {admin
              ? '仅保存改动项。已有必填值不能清空，未补齐的旧档案仍可维护其他内容。'
              : '只显示你有权读取的内容。更正资料请联系人事。'}
          </p>
          {!data.fields.length && <p className="af-empty">暂无可见的扩展字段</p>}
          <fieldset disabled={busy}>
            {grouped(data.fields).map(([section, fs]) => (
              <section key={section} className="af-section">
                <h3>
                  {section}
                  <span>{fs.length} 项</span>
                </h3>
                <div className="af-grid">
                  {fs.map((f) => (
                    <label key={f.id}>
                      <span>
                        {f.label}
                        {f.required ? ' *' : ''}
                        {f.required && f.value === null && <em>待补</em>}
                        {f.retired && <em>历史选项</em>}
                      </span>
                      {admin ? (
                        <Input
                          field={f}
                          value={values[f.id] ?? String(f.value ?? '')}
                          onChange={(v) =>
                            edit((existing) => {
                              const n = { ...existing }
                              if (v === String(f.value ?? '')) delete n[f.id]
                              else n[f.id] = v
                              return n
                            })
                          }
                        />
                      ) : (
                        <strong>{show(f.value)}</strong>
                      )}
                      {admin && (
                        <small>
                          {visibility[f.visibility]}
                          {f.external ? ' · 允许外部读取' : ''}
                        </small>
                      )}
                    </label>
                  ))}
                </div>
              </section>
            ))}
          </fieldset>
          {error && (
            <p className="af-error" role="alert">
              {error}
            </p>
          )}
          {admin && !!data.fields.length && (
            <div className="af-line af-save">
              <span>改动 {changes} 项</span>
              <span className="af-grow" />
              <button className="act primary" disabled={busy || !changes}>
                <Check />
                保存员工字段
              </button>
            </div>
          )}
          {!!data.history?.length && (
            <details className="af-history">
              <summary>字段变更记录 · 最近 {data.history.length} 次</summary>
              {data.history.map((h, i) => (
                <div key={i}>
                  <small>
                    {h.createdAt} · {h.actor}
                  </small>
                  <p>{h.names.join('、')}</p>
                </div>
              ))}
            </details>
          )}
        </form>
      )}
    </>
  )
}
function Configure({ field, done, api, notify, sections }) {
  const [v, update] = useState({ ...field, options: field.options.join('\n') }),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  const change = (patch) => {
    update({ ...v, ...patch })
    fail('')
  }
  const changedScope =
    field.id && (v.visibility !== field.visibility || v.external !== field.external || field.selfPropose)
  async function submit(e) {
    e.preventDefault()
    if (busy) return
    if (changedScope && !confirm('新设置会应用于已填写的资料，当前字段的待核对申请会失效。确认继续？')) return
    wait(true)
    try {
      const { archived, ...body } = v
      await api('attributes/configure', {
        ...body,
        options:
          v.kind === 'choice'
            ? v.options
                .split('\n')
                .map((s) => s.trim())
                .filter(Boolean)
            : [],
      })
      notify('字段设置已保存')
      done()
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <form onSubmit={submit} className="af-definition">
      <h2>{field.id ? '编辑字段' : '新增字段'}</h2>
      <p className="af-muted">
        只收集工作必需的信息。避免存放证件号、银行卡号和医疗资料。字段名称将进入操作记录。
      </p>
      <fieldset disabled={busy}>
        <div className="af-grid">
          <label>
            分组名称
            <input
              required
              maxLength={24}
              list="af-sections"
              value={v.section}
              placeholder="如 工作安排"
              onChange={(e) => change({ section: e.target.value })}
            />
            <datalist id="af-sections">
              {sections.map((x) => (
                <option key={x} value={x} />
              ))}
            </datalist>
          </label>
          <label>
            字段名称
            <input
              required
              maxLength={32}
              value={v.label}
              placeholder="如 常驻园区"
              onChange={(e) => change({ label: e.target.value })}
            />
          </label>
          <label>
            字段类型
            <select disabled={!!v.id} value={v.kind} onChange={(e) => change({ kind: e.target.value })}>
              {Object.entries(kinds).map(([k, s]) => (
                <option key={k} value={k}>
                  {s}
                </option>
              ))}
            </select>
            <small>保存后类型固定，需更换时请新建字段。</small>
          </label>
          <label>
            可见范围
            <select
              value={v.visibility}
              onChange={(e) => change({ visibility: e.target.value, external: false, selfPropose: false })}
            >
              {Object.entries(visibility).map(([k, s]) => (
                <option value={k} key={k}>
                  {s}
                </option>
              ))}
            </select>
            <small>正式值由管理员维护。</small>
          </label>
          {v.kind === 'choice' && (
            <label className="af-wide">
              选项，每行一项
              <textarea
                required
                rows={5}
                value={v.options}
                placeholder={'东区\n西区'}
                onChange={(e) => change({ options: e.target.value })}
              />
              <small>最多 50 个。移除或改名后原值会标为历史选项，不会改写员工档案。</small>
            </label>
          )}
        </div>
        <label className="af-check">
          <input
            type="checkbox"
            checked={v.required}
            onChange={(e) => change({ required: e.target.checked })}
          />
          设为必填，已有空值列入待补
        </label>
        <label className="af-check">
          <input
            type="checkbox"
            disabled={v.visibility === 'hr'}
            checked={v.selfPropose}
            onChange={(e) => change({ selfPropose: e.target.checked })}
          />
          允许本人申请更正，须另一名管理员核对
        </label>
        <label className="af-check">
          <input
            type="checkbox"
            disabled={v.visibility === 'hr'}
            checked={v.external}
            onChange={(e) => change({ external: e.target.checked })}
          />
          允许外部读取
        </label>
        <p className="af-muted">
          {v.visibility === 'hr'
            ? '人事私有字段禁止外部读取。'
            : '开启后，持有档案扩展字段权限的应用可按绑定账号范围读取已有值和后续变更。'}
        </p>
      </fieldset>
      {error && (
        <p role="alert" className="af-error">
          {error}
        </p>
      )}
      <div className="af-line af-save">
        <button className="act" disabled={busy} type="button" onClick={done}>
          取消
        </button>
        <button className="act primary" disabled={busy}>
          <Check />
          保存设置
        </button>
      </div>
    </form>
  )
}
function Settings({ api, notify }) {
  const [tick, reload] = useState(0),
    [editing, open] = useState(null),
    [archive, toggle] = useState(false),
    [busy, wait] = useState(false)
  const { data, error } = useRead(api, 'attributes', tick)
  if (!data) return <Hint error={error} retry={() => reload(tick + 1)} />
  const fields = data.fields.filter((f) => f.archived === archive)
  async function flip(f) {
    if (
      !confirm(
        f.archived
          ? '恢复此字段和历史值？外部读取和本人更正默认关闭。'
          : '归档后不再展示、查询或导出此字段，已填值会保留，待核对申请将失效。确认归档？',
      )
    )
      return
    wait(true)
    try {
      await api('attributes/archive', { id: f.id, version: f.version, archived: !f.archived })
      notify(f.archived ? '已恢复字段' : '已归档字段')
      reload(tick + 1)
    } catch (e) {
      notify(e.message)
    } finally {
      wait(false)
    }
  }
  if (editing)
    return (
      <Configure
        field={editing}
        api={api}
        notify={notify}
        sections={[...new Set(data.fields.map((f) => f.section))]}
        done={() => {
          open(null)
          reload(tick + 1)
        }}
      />
    )
  return (
    <>
      <div className="af-line">
        <button className="act" aria-pressed={!archive} onClick={() => toggle(false)}>
          启用中 {data.fields.filter((f) => !f.archived).length}
        </button>
        <button className="act" aria-pressed={archive} onClick={() => toggle(true)}>
          <Archive />
          已归档 {data.fields.filter((f) => f.archived).length}
        </button>
        <span className="af-grow" />
        {!archive && (
          <button className="act primary" onClick={() => open(empty)}>
            <Plus />
            新增字段
          </button>
        )}
      </div>
      {!fields.length && (
        <div className="af-empty">
          {archive ? (
            '暂无归档字段'
          ) : (
            <>
              <p>从一个常用字段开始，名称与范围都可以调整。</p>
              <div className="af-line">
                {[
                  ['常驻园区', 'choice', ['东区', '西区']],
                  ['工位编号', 'text', []],
                  ['可跨店支援', 'boolean', []],
                ].map(([label, kind, options]) => (
                  <button
                    key={label}
                    className="act"
                    onClick={() => open({ ...empty, label, kind, options, section: '工作安排' })}
                  >
                    <Plus />
                    {label}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
      {grouped(fields).map(([section, fs]) => (
        <section className="af-section" key={section}>
          <h3>
            {section}
            <span>{fs.length} 项</span>
          </h3>
          {fs.map((f) => (
            <article className="af-line af-rule" key={f.id}>
              <div>
                <strong>{f.label}</strong>
                <small>
                  {kinds[f.kind]}
                  {f.kind === 'choice' ? ' · ' + f.options.length + ' 个选项' : ''} ·{' '}
                  {f.required ? '必填' : '选填'}
                </small>
              </div>
              <div>
                <span>{visibility[f.visibility]}</span>
                <small>
                  {f.external ? '允许外部读取' : '仅系统内可见'}
                  {f.selfPropose ? ' · 可申请更正' : ''}
                </small>
              </div>
              <span className="af-grow" />
              {!archive && (
                <button className="link" onClick={() => open(f)}>
                  编辑
                </button>
              )}
              <button className="link" disabled={busy} onClick={() => flip(f)}>
                {archive ? '恢复' : '归档'}
              </button>
            </article>
          ))}
        </section>
      ))}
    </>
  )
}
const initial = { q: '', department: '', status: 'active', fieldId: '', condition: 'all', value: '' }
function Directory({ api, open, admin, staff, configure, notify, previous }) {
  const [draft, set] = useState(() => ({
      ...initial,
      ...previous.current,
      value: String(previous.current.value ?? ''),
    })),
    [query, setQuery] = useState(previous.current),
    [tick, reload] = useState(0),
    [busy, wait] = useState(false)
  function apply(next) {
    previous.current = next
    setQuery(next)
  }
  const { data, error } = useRead(api, 'attributes/query', tick, query)
  if (!data)
    return (
      <>
        <Hint error={error} retry={() => reload(tick + 1)} />
        {!!error && (
          <button
            className="act"
            onClick={() => {
              set(initial)
              apply({})
              reload(tick + 1)
            }}
          >
            清除筛选
          </button>
        )}
      </>
    )
  if (!data.fields.length)
    return (
      <div className="af-empty">
        <FolderOpen />
        <h2>{admin ? '添加第一项档案字段' : '暂无可见的档案字段'}</h2>
        <p>
          {admin
            ? '可按工作地点、设备使用等业务需要配置选项，再为员工补充信息。'
            : '人事开放的字段会显示在这里。'}
        </p>
        {admin && (
          <button className="act primary" onClick={configure}>
            <SlidersHorizontal />
            前往字段设置
          </button>
        )}
      </div>
    )
  const field = data.fields.find((x) => x.id === draft.fieldId)
  const active = data.fields.find((x) => x.id === query.fieldId)
  function search(e) {
    e.preventDefault()
    apply({
      ...draft,
      value: draft.condition === 'exact' ? parse(field.kind, draft.value) : undefined,
      page: 1,
    })
  }
  function clear() {
    set(initial)
    apply({})
    reload(tick + 1)
  }
  async function exportRows() {
    if (!confirm('将按上次查询结果重新核对权限，导出所有可见字段。请妥善保管文件。')) return
    wait(true)
    try {
      const { fields, entries } = await api('attributes/export', query)
      download('扩展档案', [
        ['工号', '姓名', '部门', '状态', ...fields.map(desc)],
        ...entries.map((e) => [
          e.code,
          e.name,
          e.department,
          e.status,
          ...fields.map((f) => (Object.hasOwn(e.values, f.id) ? show(e.values[f.id]) : '')),
        ]),
      ])
      notify('已导出 ' + entries.length + ' 份档案')
    } catch (e) {
      notify(e.message)
    } finally {
      wait(false)
    }
  }
  const cols = [
    ['姓名', 'name'],
    ['工号', 'code'],
    ['部门', 'department'],
    ...(active ? [['字段值', (r) => show(r.value), (v) => <span className="af-value">{v}</span>]] : []),
    ['已填', (r) => r.filled + ' / ' + r.count],
    [
      '核对情况',
      (r) =>
        [r.missing ? r.missing + ' 项待补' : '', r.retired ? r.retired + ' 项历史选项' : '']
          .filter(Boolean)
          .join(' · ') || '完整',
      (v, r) => (r.missing || r.retired ? <span className="af-warn">{v}</span> : <Tag>{v}</Tag>),
    ],
  ]
  return (
    <>
      <form className="af-filters" onSubmit={search}>
        {!staff && (
          <>
            <label>
              姓名或工号
              <input
                type="search"
                maxLength={64}
                value={draft.q}
                onChange={(e) => set({ ...draft, q: e.target.value })}
              />
            </label>
            <label>
              部门
              <select
                value={draft.department}
                onChange={(e) => set({ ...draft, department: e.target.value })}
              >
                <option value="">全部部门</option>
                {data.departments.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            <label>
              员工状态
              <select value={draft.status} onChange={(e) => set({ ...draft, status: e.target.value })}>
                <option value="active">未离职</option>
                <option value="left">已离职</option>
                <option value="all">全部状态</option>
              </select>
            </label>
          </>
        )}
        <label>
          查询字段
          <select
            value={draft.fieldId}
            onChange={(e) => set({ ...draft, fieldId: e.target.value, value: '', condition: 'all' })}
          >
            <option value="">全部可见字段</option>
            {grouped(data.fields).map(([section, fs]) => (
              <optgroup key={section} label={section}>
                {fs.map((f) => (
                  <option key={f.id} value={f.id}>
                    {desc(f)}
                  </option>
                ))}
              </optgroup>
            ))}
          </select>
        </label>
        <label>
          筛选条件
          <select
            value={draft.condition}
            onChange={(e) => set({ ...draft, condition: e.target.value, value: '' })}
          >
            <option value="all">全部</option>
            <option value="required">必填待补</option>
            <option value="retired">含历史选项</option>
            {field && (
              <>
                <option value="missing">未填写</option>
                <option value="exact">精确匹配</option>
              </>
            )}
          </select>
        </label>
        {field && draft.condition === 'exact' && (
          <label>
            精确匹配值
            <Input filter field={field} value={draft.value} onChange={(value) => set({ ...draft, value })} />
          </label>
        )}
        <div className="af-line">
          <button className="act primary">
            <Search />
            查询
          </button>
          <button className="link" type="button" onClick={clear}>
            重置
          </button>
        </div>
      </form>
      <div className="af-line af-results">
        <span>
          {active ? desc(active) + ' · ' : ''}匹配 <b>{data.total}</b> 人 · 必填待补 <b>{data.missing}</b> 人
          · 含历史选项 <b>{data.legacy}</b> 人
        </span>
        <span className="af-grow" />
        <button className="act" disabled={busy || !data.total} onClick={exportRows}>
          <Download />
          导出结果
        </button>
      </div>
      <WorkspaceTable
        rows={data.entries}
        cols={cols}
        caption="档案字段查询结果"
        pagination={{
          page: data.page,
          total: data.total,
          pageSize: data.limit,
          setPage: (page) => apply({ ...query, page }),
        }}
        action={(r) => (
          <button className="link" onClick={() => open(r.id)}>
            {admin ? '维护字段' : '查看字段'}
          </button>
        )}
      />
    </>
  )
}
export default function Attributes({ data: d, api, notify, initialFilter }) {
  const admin = d.user.role === 'admin',
    staff = d.user.role === 'staff'
  const previous = useRef({})
  const tabs = admin ? ['档案查询', '字段设置', '我的更正', '更正核对'] : ['档案查询', '我的更正']
  const first = tabs.includes(initialFilter?.mode) ? initialFilter.mode : '档案查询'
  const [employeeId, open] = useState(initialFilter?.employeeId),
    [mode, tab] = useState(first)
  const [initialId, clear] = useState(initialFilter?.proposalId)
  useEffect(() => {
    open(initialFilter?.employeeId)
    tab(first)
  }, [initialFilter?.employeeId, first])
  return (
    <section className="work af">
      <div className="workhead">
        <div>
          <h1>档案字段</h1>
          <p>
            {admin
              ? '按业务分组补充员工信息，控制每个字段的可见范围'
              : staff
                ? '查看人事向你开放的个人信息'
                : '查询本人和本部门获授权的档案字段'}
          </p>
        </div>
      </div>
      <div className="paper">
        {employeeId ? (
          <div className="af-body">
            <Profile key={employeeId} {...{ api, admin, employeeId, notify }} back={() => open(null)} />
          </div>
        ) : (
          <>
            {
              <div className="tabs aq-tabs">
                {tabs.map((x) => (
                  <button
                    key={x}
                    aria-pressed={mode === x}
                    className={mode === x ? 'selected' : ''}
                    onClick={() => {
                      previous.current = {}
                      clear(null)
                      tab(x)
                    }}
                  >
                    {x}
                  </button>
                ))}
              </div>
            }
            {['我的更正', '更正核对'].includes(mode) ? (
              <AttributeRequests
                key={mode}
                {...{ d, api, notify, initialId, Input, parse }}
                mine={mode === '我的更正'}
              />
            ) : mode === '档案查询' ? (
              <Directory
                {...{ api, admin, staff, notify, open, previous }}
                configure={() => tab('字段设置')}
              />
            ) : (
              <div className="af-body">
                <Settings api={api} notify={notify} />
              </div>
            )}
          </>
        )}
      </div>
    </section>
  )
}
