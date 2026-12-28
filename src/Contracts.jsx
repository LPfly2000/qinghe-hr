import React, { useEffect, useState, useRef } from 'react'
import { useNativeDialog } from './ui'
import { ArrowLeft, Plus, Search, Bell, X, Download, ArrowUpRight } from 'lucide-react'
import { WorkspaceTable, Tag, exportRows } from './Table'
import { addDays } from './shared'
import './contracts.css'

const person = (e) => e.name + ' · ' + e.code
const mayEdit = (d, r) => d.user.role === 'admin' && d.user.employeeId !== r.employeeId
const match = (v, q) => v?.toLowerCase().includes(q.trim().toLowerCase())
const labels = {
  view: '合同详情',
  create: '登记合同',
  renew: '登记续签',
  verify: '核验合同',
  correct: '更正合同',
  archive: '归档旧版记录',
  terminate: '终止合同',
  void: '作废登记',
  supplement: '补充说明',
  read: '确认阅读',
  remind: '到期提醒',
}
const stateList = ['待签署', '待生效', '履行中', '需复核', '已到期', '已续签', '已终止', '已作废']
const active = (r) => stateList.slice(0, 4).includes(r.status)
const renew = (r) =>
  r.empStatus !== '离职' &&
  r.due < '2099-12-31' &&
  r.verifiedAt &&
  !r.nextId &&
  ['履行中', '已到期'].includes(r.status)
const verify = (r) => r.empStatus !== '离职' && r.number && r.status === '待签署'
const expiring = (r, today, days) => r.due >= today && r.due <= addDays(today, days)
const canAlert = (d, r, days) =>
  mayEdit(d, r) &&
  r.empStatus !== '离职' &&
  r.verifiedAt &&
  r.status === '履行中' &&
  !r.nextId &&
  expiring(r, d.today, days) &&
  !r.remindedAt?.startsWith(d.today)
const token = ({ id, version }) => ({ id, version })

export default function Contracts({ data: d, api, open, back, initialFilter }) {
  const admin = d.user.role === 'admin'
  const [book, set] = useState(null),
    [error, fail] = useState(''),
    [filter, select] = useState(''),
    [days, horizon] = useState(30)
  const [status, stage] = useState(''),
    [q, search] = useState(initialFilter?.app === 'contract' ? initialFilter.q || '' : ''),
    [dept, dep] = useState(''),
    [retry, again] = useState(0)
  useEffect(() => {
    let active = true
    fail('')
    api('contracts').then(
      (x) => {
        if (active) set(x)
      },
      (err) => {
        if (active) {
          fail(err.message)
          set(null)
        }
      },
    )
    return () => {
      active = false
    }
  }, [d, retry])
  const records = book?.rows || []
  const people = new Map(d.employees.map((e) => [e.id, e]))
  const openFor = new Map(records.filter(active).map((r) => [r.employeeId, r]))
  const manual = (book?.manual || [])
    .map((id) => people.get(id))
    .filter(Boolean)
    .map((e) => ({ ...e, employeeId: e.id, due: e.contractEnd }))
  const tests = {
    全部合同: () => true,
    [days + ' 天内到期']: (r) => r.status === '履行中' && expiring(r, d.today, days),
    待核验: (r) => ['待签署', '需复核'].includes(r.status) || (!r.number && r.status === '履行中'),
    尚未阅读: (r) => !r.readAt && r.status !== '已作废',
    ...(admin ? { 离职未清: (r) => r.empStatus === '离职' && active(r), 档案待核实: () => false } : {}),
  }
  const tab = filter || (manual.length && !records.length ? '档案待核实' : '全部合同')
  const original = tab === '档案待核实'
  const locate = (name) => {
    select(name)
    stage('')
    search('')
    dep('')
  }
  const rows = (original ? manual : records.filter(tests[tab])).filter(
    (r) =>
      (!initialFilter?.employeeId || q !== initialFilter.q || r.employeeId === initialFilter.employeeId) &&
      (!dept || r.department === dept) &&
      (!status || r.status === status) &&
      [r.name, r.code, r.title, r.number].some((v) => match(v, q)),
  )
  const alerts = rows.filter((r) => canAlert(d, r, days))
  function show(row, mode = 'view') {
    open('record', { app: 'contract', targetId: row.id, mode })
  }
  function create(e) {
    locate('全部合同')
    open('record', { app: 'contract', mode: 'create', employeeId: e?.id })
  }
  const cols = [
    ['员工', person],
    [
      '合同编号',
      (r) => r.number || '旧版待补',
      (v, r) => (
        <div className="ct-primary">
          {v}
          <small>{r.title}</small>
        </div>
      ),
    ],
    ['起始日', 'signed'],
    [
      '到期日',
      'due',
      (v, r) => (
        <div className="ct-primary">
          {v}
          {r.nextId ? (
            <small>已有续签记录</small>
          ) : r.remindedAt?.startsWith(d.today) ? (
            <small>今天已提醒</small>
          ) : r.status === '履行中' && expiring(r, d.today, days) ? (
            <small className="ct-soon">
              距到期 {Math.round((Date.parse(v) - Date.parse(d.today)) / 86400000)} 天
            </small>
          ) : null}
        </div>
      ),
    ],
    ['状态', 'status', (s) => <Tag>{s}</Tag>],
    ['当前版本', (r) => 'v' + r.version + ' · ' + (r.readAt ? '已读' : '未读')],
  ]
  const pending = [
    ['员工', person],
    ['部门', 'department'],
    ['入职日', 'hireDate'],
    ['档案登记到期日', (r) => r.due || '未登记'],
    ['台账', (r) => openFor.get(r.id)?.status || '尚未登记'],
  ]
  return (
    <section className="work ct-ledger">
      <div className="workhead">
        <div>
          <h1>合同台账</h1>
          <p>{admin ? '核对固定期限合同，跟进续签与到期。' : '查看本人的合同期限、变更历史和最新摘要。'}</p>
        </div>
        <div className="buttons">
          <button className="act" onClick={back}>
            <ArrowLeft />
            业务应用
          </button>
          {admin && (
            <>
              <button
                className="act"
                disabled={!rows.length}
                onClick={() => exportRows(tab, rows, original ? pending : cols)}
              >
                <Download />
                导出<span className="ct-export">筛选结果</span>
              </button>
              <button className="act primary" onClick={() => create()}>
                <Plus />
                登记合同
              </button>
            </>
          )}
        </div>
      </div>
      <div className={admin ? 'paper ct-tabs ct-admin-tabs' : 'paper ct-tabs'}>
        {Object.entries(tests).map(([name, predicate]) => (
          <button key={name} aria-pressed={tab === name} onClick={() => locate(name)}>
            {name}
            <b>{book ? (name === '档案待核实' ? manual.length : records.filter(predicate).length) : '—'}</b>
          </button>
        ))}
      </div>
      <div className="paper">
        <div className="tools">
          <label className="query">
            <Search />
            <input
              type="search"
              placeholder={original ? '搜索员工或工号' : '搜索工号、姓名、合同编号或名称'}
              value={q}
              onChange={(e) => search(e.target.value)}
            />
          </label>
          {admin && (
            <select aria-label="筛选部门" value={dept} onChange={(e) => dep(e.target.value)}>
              <option value="">全部部门</option>
              {d.departments.map((x) => (
                <option key={x.id}>{x.name}</option>
              ))}
            </select>
          )}
          {!original && (
            <>
              <select
                aria-label="筛选合同状态"
                value={status}
                onChange={(e) => {
                  stage(e.target.value)
                  if (e.target.value) select('全部合同')
                }}
              >
                <option value="">全部状态</option>
                {stateList.map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              <select
                aria-label="到期范围"
                value={days}
                onChange={(e) => {
                  horizon(+e.target.value)
                  select(e.target.value + ' 天内到期')
                  stage('')
                }}
              >
                {[7, 30, 60, 90].map((x) => (
                  <option key={x} value={x}>
                    {x} 天内到期
                  </option>
                ))}
              </select>
              {admin && (
                <button
                  className="act"
                  disabled={!alerts.length}
                  onClick={() =>
                    open('record', { app: 'contract', mode: 'remind', days, items: alerts.slice(0, 500) })
                  }
                >
                  <Bell />
                  批量提醒（{Math.min(alerts.length, 500)}）
                </button>
              )}
            </>
          )}
        </div>
        <p className="ct-sub">
          {original
            ? '以下员工尚无当前生效的托管合同。请核对档案原登记日期，按实际签署情况补录。'
            : tab === '离职未清'
              ? '员工离职不会自动终止合同，请先核对归档依据。'
              : admin
                ? '仅对筛选结果中 ' +
                  days +
                  ' 天内到期、已核验且未登记续签的在职员工发送站内提醒。每份每天一次，每批最多 500 份。'
                : '确认阅读只记录本版摘要的阅读时间。签署请按公司正式流程办理。'}
        </p>
        {error ? (
          <div className="empty" role="alert">
            {error}{' '}
            <button className="link" onClick={() => again(retry + 1)}>
              重试
            </button>
          </div>
        ) : !book ? (
          <div className="empty" role="status">
            正在加载合同…
          </div>
        ) : (
          <WorkspaceTable
            key={[tab, status, q, dept].join('/')}
            caption={tab}
            rows={rows}
            cols={original ? pending : cols}
            action={(r) => (
              <div className="rowActions">
                {original ? (
                  openFor.has(r.id) ? (
                    <button onClick={() => show(openFor.get(r.id))}>查看登记</button>
                  ) : mayEdit(d, r) ? (
                    <button onClick={() => create(r)}>补录合同</button>
                  ) : (
                    <span>请他人办理</span>
                  )
                ) : (
                  <>
                    <button onClick={() => show(r)}>详情</button>
                    {mayEdit(d, r) && verify(r) && <button onClick={() => show(r, 'verify')}>核验</button>}
                    {mayEdit(d, r) && renew(r) && <button onClick={() => show(r, 'renew')}>续签</button>}
                    {r.employeeId === d.user.employeeId && !r.readAt && (
                      <button onClick={() => show(r, 'read')}>确认阅读</button>
                    )}
                  </>
                )}
              </div>
            )}
          />
        )}
      </div>
    </section>
  )
}

function History({ events }) {
  const fields = {
    title: '名称',
    number: '编号',
    signed: '起始日',
    due: '到期日',
    status: '状态',
    ended: '终止日期',
    archive: '归档索引',
    detail: '摘要',
  }
  return (
    <details className="wide ct-log">
      <summary>变更与回执 · {events.length}</summary>
      {events.length === 0 && <p>旧版记录未保存逐次变更。</p>}
      {events.map((e) => (
        <section key={e.id}>
          <b>
            v{e.version} · {e.action}
          </b>
          <small>{[e.createdAt, e.actor].filter(Boolean).join(' · ')}</small>
          {e.before &&
            Object.entries(fields)
              .filter(([key]) => (e.before[key] || '') !== (e.after[key] || ''))
              .map(([key, label]) => (
                <p key={key}>
                  {label}　{e.before[key] || '空'} → {e.after[key] || '空'}
                </p>
              ))}
          {e.reason && <p>内部原因　{e.reason}</p>}
          {e.supplement && <p>{e.supplement}</p>}
        </section>
      ))}
    </details>
  )
}
function Chain({ r, related, go }) {
  const list = new Map(related.map((x) => [x.id, x]))
  const links = [
    ['上一份', r.previousId],
    ['下一份', r.nextId],
  ].filter(([, id]) => list.has(id))
  return !links.length ? null : (
    <div className="wide ct-links">
      {links.map(([label, id]) => (
        <button key={id} type="button" onClick={() => go(id)}>
          {label} · {list.get(id).number}（{list.get(id).status}）<ArrowUpRight size={14} />
        </button>
      ))}
    </div>
  )
}
function initial(mode, d, b, r) {
  const create = mode === 'create',
    renew = mode === 'renew'
  const p = d.employees.find((x) => x.id === b.employeeId)
  const start = renew ? addDays(r.due, 1) : create ? p?.hireDate || d.today : r?.signed || ''
  const due = renew
    ? addDays(String(Number(start.slice(0, 4)) + 1) + start.slice(4), -1)
    : create
      ? p?.contractEnd || ''
      : r?.due || ''
  return {
    employeeId: b.employeeId || '',
    title: r?.title || '固定期限劳动合同',
    number: renew ? '' : r?.number || '',
    archive: renew ? '' : r?.archive || '',
    detail: renew ? '' : r?.detail || '',
    signed: start,
    due,
    verified: false,
    reason: '',
    supplement: '',
    ended: d.today,
  }
}

export function ContractEditor({ modal, data: d, close, api, refresh, notify }) {
  const b = modal.row
  const [target, focus] = useState(b.id || b.targetId)
  const [mode, change] = useState(b.mode || (target ? 'view' : 'create')),
    [detail, load] = useState(null)
  const [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [form, set] = useState(() => initial('create', d, b))
  const [lookup, find] = useState('')
  const ref = useRef(null),
    body = useRef(null)
  const r = detail?.row,
    owner = r?.employeeId === d.user.employeeId,
    editor = r && mayEdit(d, r)
  const e = d.employees.find((x) => x.id === form.employeeId)
  const choices = d.employees.filter(
    (x) =>
      x.status !== '离职' &&
      x.id !== d.user.employeeId &&
      (match(x.code, lookup) || match(x.name, lookup) || match(x.department, lookup)),
  )
  const selected = mode === 'create' ? e : r
  const ready = !target || !!r
  const edit = ['create', 'renew', 'correct'].includes(mode),
    gap = mode === 'renew' && r && form.signed > addDays(r.due, 1)
  const attestation = mode === 'verify' || (mode === 'correct' && r?.status !== '待签署')
  const warning = mode === 'terminate' || mode === 'void'
  useNativeDialog(ref)
  useEffect(() => {
    if (!target) return
    let alive = true
    api('contracts/detail?id=' + encodeURIComponent(target)).then(
      (x) => {
        if (!alive) return
        load(x)
        set(initial(mode, d, b, x.row))
      },
      (err) => {
        if (alive) fail(err.message)
      },
    )
    return () => {
      alive = false
    }
  }, [target])
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0
  }, [mode, target])
  function go(id) {
    fail('')
    load(null)
    focus(id)
    change('view')
  }
  function switchTo(next) {
    fail('')
    change(next)
    set(initial(next, d, b, r))
  }
  function bind(key) {
    return { value: form[key], onChange: (e) => set({ ...form, [key]: e.target.value }) }
  }
  function choose(id) {
    const who = d.employees.find((x) => x.id === id)
    set({ ...form, employeeId: id, signed: who?.hireDate || d.today, due: who?.contractEnd || '' })
  }
  async function submit(event) {
    event.preventDefault()
    if (!ready || busy || mode === 'view') return
    fail('')
    wait(true)
    try {
      const { title, number, signed, due, detail, archive, reason, supplement, employeeId, ended, verified } =
        form
      const info = { title, number, signed, due, detail, archive }
      const base = r ? token(r) : {}
      const link = { ...base, empVersion: r?.empVersion }
      const payload = {
        create: { ...info, employeeId, empVersion: e?.version },
        correct: { ...info, ...link, reason, verified },
        archive: { ...link, number, archive, reason, verified },
        renew: { ...info, ...link, reason },
        terminate: { ...link, reason, ended },
        void: { ...link, reason },
        verify: { ...link, verified },
        supplement: { ...base, supplement },
        read: base,
        remind: { days: b.days, items: b.items?.map(token) },
      }[mode]
      const result = await api('contracts/' + mode, payload)
      close()
      notify(
        mode === 'remind'
          ? '已记录 ' +
              result.sent +
              ' 条提醒，跳过 ' +
              result.skipped +
              ' 条' +
              (result.noAccount ? '。' + result.noAccount + ' 人无可用账号，请线下跟进' : '')
          : mode === 'read'
            ? '已确认阅读当前版本'
            : labels[mode] + '已保存 · ' + result.status,
      )
      try {
        await refresh()
      } catch {
        notify('已保存，刷新失败，请重新加载')
      }
    } catch (err) {
      fail(err.message)
    } finally {
      wait(false)
    }
  }
  const title = mode === 'correct' && !r?.number ? '接管旧版合同' : labels[mode]
  const previous = target && mode !== 'view'
  return (
    <dialog
      ref={ref}
      className="editor ct-editor"
      aria-label={title}
      onCancel={(ev) => {
        ev.preventDefault()
        if (!busy) close()
      }}
    >
      <form onSubmit={submit}>
        <header>
          <h2>{title}</h2>
          <button type="button" aria-label="关闭" disabled={busy} onClick={close}>
            <X size={19} />
          </button>
        </header>
        <div className="fields" ref={body}>
          {!ready ? (
            !error && (
              <p className="wide" role="status">
                正在核对记录…
              </p>
            )
          ) : (
            <>
              {r && (
                <div className="wide ct-intro">
                  <div>
                    <b>{person(r)}</b>
                    <Tag>{r.status}</Tag>
                  </div>
                  <p>
                    {r.number || '旧版未编号'} · {r.title} · v{r.version}
                  </p>
                  <p>
                    {r.signed} 至 {r.due} {r.ended && ' · 已于 ' + r.ended + ' 终止'}
                  </p>
                  {editor && (
                    <p>
                      档案当前到期日　{r.contractEnd || '未登记'} {r.empStatus === '离职' && ' · 已离职'}
                    </p>
                  )}
                  {d.user.role === 'admin' && <p>归档索引　{r.archive || '未填写'}</p>}
                  {r.verifiedAt && (
                    <p>
                      最后核验　{r.verifiedAt} {r.verifiedBy}
                    </p>
                  )}
                  <p>本版阅读　{r.readAt || '尚未确认'}</p>
                  {r.detail && <p className="ct-note">{r.detail}</p>}
                  {detail.events
                    .filter((ev) => ev.supplement)
                    .map((ev) => (
                      <p key={ev.id}>
                        补充 v{ev.version}　{ev.supplement}
                      </p>
                    ))}
                </div>
              )}
              {r && mode === 'view' && (
                <>
                  <Chain {...{ r, related: detail.related, go }} />
                  {editor && (
                    <div className="wide ct-actions">
                      {verify(r) && (
                        <button type="button" className="act primary" onClick={() => switchTo('verify')}>
                          核验合同
                        </button>
                      )}
                      {renew(r) && (
                        <button type="button" className="act primary" onClick={() => switchTo('renew')}>
                          登记续签
                        </button>
                      )}
                      {r.empStatus !== '离职' && ['待签署', '履行中', '待生效'].includes(r.status) && (
                        <button type="button" className="act" onClick={() => switchTo('correct')}>
                          {r.number ? '更正合同' : '接管旧版合同'}
                        </button>
                      )}
                      {!r.number &&
                        (['已续签', '已终止', '已到期'].includes(r.status) ||
                          (r.status === '履行中' && r.due < d.today)) && (
                          <button type="button" className="act" onClick={() => switchTo('archive')}>
                            归档旧版记录
                          </button>
                        )}
                      <button type="button" className="act" onClick={() => switchTo('supplement')}>
                        补充说明
                      </button>
                      {r.status === '履行中' && !r.nextId && (
                        <button type="button" className="act ct-danger" onClick={() => switchTo('terminate')}>
                          终止合同
                        </button>
                      )}
                      {['待签署', '待生效', '需复核'].includes(r.status) && (
                        <button type="button" className="act ct-danger" onClick={() => switchTo('void')}>
                          作废登记
                        </button>
                      )}
                    </div>
                  )}
                  {r.nextId && editor && (
                    <p className="wide hint">已有续签记录。更改到期日或终止前，请先核对下一份合同。</p>
                  )}
                  {owner && <p className="wide hint">本人仅可确认阅读。需要修改时请联系人事管理员。</p>}
                  <History events={detail.events} />
                </>
              )}
              {mode === 'create' && (
                <>
                  <label>
                    查找员工
                    <input
                      type="search"
                      placeholder="输入工号、姓名或部门"
                      value={lookup}
                      onChange={(ev) => {
                        find(ev.target.value)
                        if (form.employeeId) choose('')
                      }}
                    />
                  </label>
                  <label>
                    选择员工
                    <select required value={form.employeeId} onChange={(ev) => choose(ev.target.value)}>
                      <option value="">{choices.length ? '请选择员工' : '未找到可办员工'}</option>
                      {choices.map((x) => (
                        <option key={x.id} value={x.id}>
                          {person(x)} · {x.department}
                        </option>
                      ))}
                    </select>
                  </label>
                  {e ? (
                    <div className="wide hint">
                      入职日 {e.hireDate} · 档案登记到期日 {e.contractEnd || '未填写'}。请核对并修正下方日期。
                    </div>
                  ) : (
                    <p className="wide hint">
                      本人合同由其他管理员办理。只登记固定期限合同，摘要对本人可见。
                    </p>
                  )}
                </>
              )}
              {mode === 'renew' && (
                <p className="wide hint">
                  续签默认从原合同到期次日开始，请核实实际起止日期。新合同仍需单独核验，到起始日才会接续。
                </p>
              )}
              {edit && (
                <>
                  <label>
                    合同名称
                    <input {...bind('title')} required maxLength={120} />
                  </label>
                  <label>
                    合同编号
                    <input {...bind('number')} required maxLength={64} placeholder="例如 HT-2027-001" />
                  </label>
                  <label>
                    起始日
                    <input
                      type="date"
                      {...bind('signed')}
                      required
                      min={mode === 'renew' ? addDays(r.due, 1) : selected?.hireDate || '2000-01-01'}
                      max="2099-12-31"
                    />
                  </label>
                  <label>
                    到期日
                    <input
                      type="date"
                      {...bind('due')}
                      required
                      min={form.signed > d.today ? form.signed : d.today}
                      max="2099-12-31"
                      readOnly={mode === 'correct' && !!r.nextId}
                    />
                  </label>
                  <label className="wide">
                    归档索引（仅管理员）
                    <input
                      {...bind('archive')}
                      placeholder="可留空，填写内部柜位或档案号，不填链接"
                      maxLength={120}
                    />
                  </label>
                  <label className="wide">
                    合同摘要（员工可见）
                    <textarea
                      {...bind('detail')}
                      rows={3}
                      placeholder="仅填写必要信息，不粘贴原件、证件号码或私人资料"
                      maxLength={2000}
                    />
                  </label>
                  {mode === 'create' && (
                    <p className="wide ct-note">保存后状态为待签署。核对签署依据后可办理生效。</p>
                  )}
                </>
              )}
              {mode === 'remind' && (
                <>
                  <p className="wide hint">
                    向以下 {b.items.length}{' '}
                    人发送站内到期提醒。未开通账号的员工需线下跟进。提醒不代表签署或续签。
                  </p>
                  <div className="wide ct-log">
                    {b.items.map((x) => (
                      <p key={x.id}>
                        {person(x)} · {x.number} · {x.due}
                      </p>
                    ))}
                  </div>
                </>
              )}
              {warning && (
                <p className="wide hint">
                  {mode === 'terminate'
                    ? '终止后不能撤回。已托管记录将清空员工档案的合同到期日，员工在职状态保持不变。'
                    : '仅作废未生效的登记，保留原有记录和操作历史。'}
                </p>
              )}
              {mode === 'terminate' && (
                <label className="wide">
                  实际终止日期
                  <input
                    type="date"
                    {...bind('ended')}
                    min={r.signed}
                    max={r.due < d.today ? r.due : d.today}
                    required
                  />
                </label>
              )}
              {mode === 'supplement' && (
                <label className="wide">
                  补充说明（员工可见）
                  <textarea
                    {...bind('supplement')}
                    maxLength={1000}
                    rows={4}
                    required
                    placeholder="保存后生成新版本，已有回执保留在历史中"
                  />
                </label>
              )}
              {mode === 'archive' && (
                <>
                  <p className="wide hint">
                    只补录历史编号与位置，不修改员工档案。已过期的旧版履行中记录将标为已到期。
                  </p>
                  <label>
                    合同编号
                    <input {...bind('number')} required maxLength={64} />
                  </label>
                  <label>
                    归档索引（仅管理员）
                    <input {...bind('archive')} maxLength={120} />
                  </label>
                  <label className="wide check">
                    <input
                      type="checkbox"
                      required
                      checked={form.verified}
                      onChange={(ev) => set({ ...form, verified: ev.target.checked })}
                    />
                    已核对历史合同资料和期限
                  </label>
                </>
              )}
              {(warning || mode === 'archive' || mode === 'correct' || gap) && (
                <label className="wide">
                  {gap ? '间隔原因' : '处理原因'}（仅管理员）
                  <textarea {...bind('reason')} required maxLength={500} rows={2} />
                </label>
              )}
              {attestation && (
                <>
                  <p className="wide hint">
                    {(mode === 'verify' ? r.signed : form.signed) > d.today
                      ? '核验后进入待生效，起始日自动接续。当前档案到期日暂时保留。'
                      : '核验后立即生效，员工档案的合同到期日同步为 ' +
                        (mode === 'verify' ? r.due : form.due) +
                        '。'}{' '}
                    这里只登记核验结果，签署请另按公司流程办理。
                  </p>
                  <label className="wide check">
                    <input
                      type="checkbox"
                      required
                      checked={form.verified}
                      onChange={(ev) => set({ ...form, verified: ev.target.checked })}
                    />
                    已核对员工身份、合同编号、日期与签署依据
                  </label>
                </>
              )}
              {mode === 'read' && (
                <p className="wide hint">
                  仅记录你已阅读第 {r.version} 版合同摘要。此操作不表示同意条款，也不构成电子签名。
                </p>
              )}
            </>
          )}
        </div>
        {error && (
          <div className="err" role="alert">
            {error}
          </div>
        )}
        <footer key={mode}>
          <button
            type="button"
            className="act"
            onClick={() => (previous && ready ? switchTo('view') : close())}
            disabled={busy}
          >
            {previous && ready ? '返回' : mode === 'view' ? '关闭详情' : '取消'}
          </button>
          {mode === 'view' ? (
            owner &&
            !r.readAt && (
              <button type="button" className="act primary" onClick={() => switchTo('read')}>
                确认阅读
              </button>
            )
          ) : (
            <button
              type="submit"
              className={'act primary' + (warning ? ' ct-confirm' : '')}
              disabled={busy || !ready}
            >
              {busy
                ? '提交中…'
                : mode === 'read'
                  ? '我已阅读'
                  : mode === 'verify'
                    ? '确认核验'
                    : mode === 'remind'
                      ? '发送提醒'
                      : warning
                        ? '确认' + (mode === 'terminate' ? '终止' : '作废')
                        : '保存'}
            </button>
          )}
        </footer>
      </form>
    </dialog>
  )
}
