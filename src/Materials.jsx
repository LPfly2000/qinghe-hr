import React, { useState, useEffect } from 'react'
import { Search, Upload, Download, ShieldCheck, FileText, ChevronDown } from 'lucide-react'
import MaterialCapacity from './MaterialCapacity'
import { WorkspaceTable, Tag } from './Table'
import { Modal, RemoteStatus } from './ui'
import { useRemote } from './remote'
import { kinds, statuses, limits, warning, fileKind, size, filename } from '../shared/materials'
import './materials.css'

function Capacity({ label, usage, company = false, children }) {
  if (!usage) return null
  const cap = company ? limits.company : limits.person
  const count = company ? limits.files : limits.perPerson
  return (
    <div className="mt-cap">
      <span>
        {label} · {size(usage.bytes)} / {size(cap)}
      </span>
      <progress max={cap} value={usage.bytes} aria-label={label} />
      <div className="mt-cap-footer">
        <small>
          {usage.files} / {count} 件，含历史版本
        </small>
        {children}
      </div>
    </div>
  )
}
const cols = [
  [
    '标题',
    'title',
    (v, x) => (
      <div className="mt-title">
        <b>{v}</b>
        <small>
          {x.kind} · V{x.currentRev}
        </small>
      </div>
    ),
  ],
  ['来源', 'source'],
  ['材料状态', 'state', (v, x) => <Tag>{v === '已归档' && x.ack ? '已收悉' : v}</Tag>],
  ['当前文件', (x) => (x.state === '已清理' ? '文件已清理' : x.ext.toUpperCase() + ' · ' + size(x.size))],
  ['最近办理', (x) => x.updatedAt.slice(0, 16)],
]
export default function Materials({ data: d, initialFilter, notify, refresh, api }) {
  const admin = d.user.role === 'admin'
  const self = d.user.employeeId
  const [filters, set] = useState({
    q: '',
    state: '',
    kind: '',
    employeeId: (admin && initialFilter?.employeeId) || '',
    page: 1,
    pageSize: 12,
  })
  const [modal, show] = useState(initialFilter?.id || '')
  const [estimating, estimate] = useState(false)
  const change = (values) => set((old) => ({ ...old, page: 1, ...values }))
  const query = new URLSearchParams(Object.entries(filters).filter(([, v]) => v)).toString()
  const request = useRemote('materials?' + query, d.revision, filters.q ? 140 : 0)
  const result = request.result
  useEffect(() => {
    if (result && !result.rows.length && result.page > 1)
      change({ page: Math.max(1, Math.ceil(result.total / result.limit)) })
  }, [result])
  const pagination = result && {
    page: result.page,
    pageSize: result.limit,
    total: result.total,
    setPage: (page) => change({ page }),
  }
  const person = d.employees.find((e) => e.id === filters.employeeId)
  async function saved(message) {
    show('')
    request.retry()
    notify(message)
    try {
      await refresh()
    } catch {
      notify('已保存，请刷新核对')
    }
  }
  const props = { d, self, admin, api, notify, saved, close: () => show('') }
  return (
    <section className="work mt-page">
      <div className="workhead">
        <div>
          <h1>人事材料</h1>
          <p>
            {admin
              ? '核对员工提交的文件，或直接为指定员工归档'
              : '向人事提交本人的材料，查看退回意见或签收归档文件'}
          </p>
        </div>
        <button className="act primary" onClick={() => show('new')}>
          <Upload />
          {admin ? '新增材料' : '提交材料'}
        </button>
      </div>
      <div className="paper mt-intro">
        <div>
          <ShieldCheck size={20} />
          <div>
            <b>仅本人和管理员可查阅</b>
            <p>{warning}</p>
          </div>
        </div>
        <Capacity
          label={admin ? '企业文件空间' : '个人文件空间'}
          usage={admin ? result?.company : result?.personal}
          company={admin}
        >
          {admin && (
            <button
              type="button"
              aria-expanded={estimating}
              aria-controls="mt-estimate"
              onClick={() => estimate((open) => !open)}
            >
              估算容量 <ChevronDown size={15} aria-hidden="true" />
            </button>
          )}
        </Capacity>
        {admin && (
          <MaterialCapacity open={estimating} usage={result?.company} employees={d.employees} today={d.today} />
        )}
      </div>
      <div className="paper">
        <div className="tools">
          {person && (
            <button
              type="button"
              className="act"
              title="清除人员限定"
              onClick={() => change({ employeeId: '' })}
            >
              {person.name} · {person.code} ×
            </button>
          )}
          <label className="query">
            <Search />
            <input
              type="search"
              value={filters.q}
              aria-label="查找材料"
              placeholder={admin ? '姓名、工号或标题' : '查找材料标题'}
              onChange={(e) => change({ q: e.target.value })}
            />
          </label>
          <select
            aria-label="筛选类别"
            value={filters.kind}
            onChange={(e) => change({ kind: e.target.value })}
          >
            <option value="">全部类别</option>
            {kinds.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
          <select
            aria-label="筛选状态"
            value={filters.state}
            onChange={(e) => change({ state: e.target.value })}
          >
            <option value="">全部状态</option>
            {statuses.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </div>
        <RemoteStatus request={request}>
          <WorkspaceTable
            caption="人事材料记录"
            rows={result?.rows || []}
            pagination={pagination}
            cols={admin ? [['所属员工', (x) => x.name + ' · ' + x.code], ...cols] : cols}
            empty="暂无符合条件的材料"
            action={(x) => (
              <div className="rowActions">
                <button onClick={() => show(x.id)}>
                  {admin && x.employeeId !== self && x.state === '待核对'
                    ? '核对'
                    : x.employeeId === self && x.state === '已退回'
                      ? '查看并补交'
                      : '查看'}
                </button>
              </div>
            )}
          />
        </RemoteStatus>
      </div>
      {modal === 'new' ? (
        <UploadDialog {...props} owner={filters.employeeId} />
      ) : modal ? (
        <Details key={modal} id={modal} {...props} />
      ) : null}
    </section>
  )
}
function readFile(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result.split(',')[1])
    reader.onerror = reader.onabort = () => reject(Error('读取失败，请重新选择文件'))
    reader.readAsDataURL(file)
  })
}
function UploadDialog({ d, self, admin, api, close, saved, owner, original }) {
  const [employeeId, choose] = useState(original?.employeeId || owner || (!admin ? self : ''))
  const [q, search] = useState('')
  const [title, write] = useState(original?.title || '')
  const [kind, select] = useState(original?.kind || kinds[0])
  const [note, explain] = useState('')
  const [file, pick] = useState(null),
    [busy, wait] = useState(false),
    [err, fail] = useState('')
  const own = self === employeeId
  const e = d.employees.find((x) => x.id === employeeId)
  const people = d.employees.filter(
    (x) => x === e || [x.name, x.code, x.department].join(' ').toLowerCase().includes(q.trim().toLowerCase()),
  )
  const capacity = useRemote(e ? 'materials?employeeId=' + encodeURIComponent(e.id) + '&pageSize=1' : null)
  const label = original ? '补交新版本' : own || !admin ? '提交材料' : '人事归档'
  function changeOwner(id) {
    if (id === employeeId) return
    choose(id)
    pick(null)
    write('')
    explain('')
    select(kinds[0])
    fail('')
  }
  function setFile(ev) {
    fail('')
    const v = ev.target.files[0]
    if (v && (!fileKind(v.name, v.type) || !v.size || v.size > limits.file)) {
      fail('请选择单一扩展名且不超过 1 MiB 的 PDF、JPG 或 PNG 文件')
      ev.target.value = ''
      pick(null)
    } else pick(v)
  }
  async function submit() {
    if (!e || !file || busy) return
    if (
      !window.confirm(
        '确认办理「' +
          label +
          '」？员工为 ' +
          e.name +
          '（' +
          e.code +
          '）。' +
          (own ? '将交管理员核对。' : '本人将可直接下载，请确认归属无误。'),
      )
    )
      return
    wait(true)
    try {
      const body = {
        employeeId: e.id,
        employeeVersion: e.version,
        note,
        name: file.name,
        mime: file.type,
        base64: await readFile(file),
        ...(original ? { id: original.id, version: original.version } : { kind, title }),
      }
      await api('materials/upload', body)
      await saved(own ? '已提交，等待管理员核对' : '已归档至指定员工名下')
    } catch (error) {
      fail(error.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      className="mt-dialog"
      title={original ? '补交新版本' : admin ? '新增材料' : '提交材料'}
      onSubmit={submit}
      busy={busy}
      error={err}
      close={close}
      actions={
        <button disabled={busy || !e || !file || !title.trim()} className="act primary">
          {busy ? '校验中…' : label}
        </button>
      }
    >
      <div className="wide mt-tip">{warning}</div>
      {admin && !original ? (
        <>
          <label>
            搜索员工
            <input
              type="search"
              disabled={busy}
              value={q}
              placeholder="姓名、部门或工号"
              onChange={(ev) => {
                search(ev.target.value)
                changeOwner('')
              }}
            />
          </label>
          <label>
            所属员工
            <select
              required
              disabled={busy}
              value={employeeId}
              onChange={(ev) => changeOwner(ev.target.value)}
            >
              <option value="">请选择员工</option>
              {people.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.code} · {x.name} · {x.department} · {x.status}
                </option>
              ))}
            </select>
          </label>
        </>
      ) : null}
      {e && (
        <div className="wide mt-identity">
          <b>
            {e.name} · {e.code} · {e.department}
          </b>
          <p>
            {own
              ? '由其他管理员核对后归档。'
              : e.status === '离职'
                ? '员工已离职，归档后不能以离职账号查阅。'
                : '归档到此员工名下，有效账号登录后可查阅。'}
          </p>
          <Capacity usage={capacity.result?.personal} label="个人文件空间" />
        </div>
      )}
      <label>
        材料类别
        <select value={kind} disabled={!e || busy || !!original} onChange={(ev) => select(ev.target.value)}>
          {kinds.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
      </label>
      <label>
        材料标题
        <input
          required
          value={title}
          disabled={!e || busy || !!original}
          maxLength={60}
          placeholder="例如 入职清单样件"
          onChange={(ev) => write(ev.target.value)}
        />
      </label>
      <label className="wide">
        选择文件
        <input
          key={employeeId}
          type="file"
          disabled={!e || busy}
          accept=".jpg,.jpeg,.png,.pdf"
          required
          onChange={setFile}
        />
        <small>
          单件最多 1 MiB，文件名只用一个点。支持静态 JPG、PNG 和普通 PDF（至多 20 页，无加密、表单或链接）。
          {file ? '已选 ' + size(file.size) : ''}
        </small>
      </label>
      <label className="wide">
        提交说明（选填）
        <textarea
          maxLength={240}
          rows={2}
          value={note}
          disabled={!e || busy}
          placeholder="本人和管理员可见，勿填敏感信息"
          onChange={(ev) => explain(ev.target.value)}
        />
      </label>
    </Modal>
  )
}
const labels = {
  return: '退回补充',
  archive: '核对归档',
  ack: '确认收悉',
  withdraw: '撤回材料',
  void: '作废材料',
  purge: '清理文件',
}
const explanations = {
  return: '请明确说明所需补充内容。员工可以在此记录下重新提交，旧版本会保留。',
  archive: '请在可信环境核对当前文件。下载记录不代表已完成核对，归档不证明内容真实。',
  ack: '仅确认收到该材料，不表示同意内容或完成电子签署。',
  withdraw: '撤回后停止核对，文件仍会保留，日后可以补交新版本。',
  void: '作废后本人将无法下载，管理员仍可核查。原文件继续占用存储空间。',
  purge:
    '将永久清除当前库内此材料的全部文件版本。保留标题、摘要、办理说明和事件。历史备份、日志及已下载的副本可能仍有文件。',
}
function Details(props) {
  const { id, admin, self, api, saved, notify, close } = props
  const detail = useRemote('materials/detail?id=' + encodeURIComponent(id))
  const [op, change] = useState(''),
    [note, explain] = useState(''),
    [confirmed, confirm] = useState(false),
    [suffix, verify] = useState('')
  const [busy, wait] = useState(false),
    [err, fail] = useState('')
  const [downloaded, mark] = useState(false)
  if (!detail.result)
    return (
      <Modal close={close} title="材料详情">
        <div className="wide">
          <RemoteStatus request={detail} />
        </div>
      </Modal>
    )
  const { row: m, revisions, events } = detail.result
  const own = m.employeeId === self,
    manage = admin && !own
  const canRead = m.state !== '已清理' && (m.state !== '已作废' || manage)
  function mode(value) {
    change(value)
    explain('')
    verify('')
    confirm(false)
    fail('')
  }
  async function download(v) {
    wait(true)
    fail('')
    try {
      const blob = await api(
        'materials/download',
        { id, revisionId: v.id, version: m.version },
        { attachment: true },
      )
      if (blob.size !== v.size || blob.type !== 'application/octet-stream')
        throw Error('下载文件校验失败，请刷新后重试')
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename(v)
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
      if (v.rev === m.currentRev) mark(true)
      notify('已发起下载，请在可信环境中检查后打开')
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  async function submit() {
    if (
      op === 'purge' &&
      !window.confirm(
        '确定永久清除 ' +
          m.name +
          '（' +
          m.code +
          '）的全部 ' +
          revisions.length +
          ' 版文件？此操作无法撤销。',
      )
    )
      return
    wait(true)
    try {
      await api('materials/act', {
        id,
        version: m.version,
        op,
        note,
        ...(op === 'purge' ? { confirmed, suffix } : {}),
      })
      await saved(labels[op] + '已完成')
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  if (op === 'replace') return <UploadDialog {...props} original={m} close={() => mode('')} />
  function button(key, primary = false, disabled = false) {
    return (
      <button
        className={'act' + (primary ? ' primary' : '')}
        disabled={busy || disabled}
        type="button"
        onClick={() => mode(key)}
      >
        {labels[key]}
      </button>
    )
  }
  const needsNote = !['ack', 'withdraw'].includes(op)
  const full = downloaded || detail.result.downloaded
  const pending = m.state === '待核对'
  const actionable =
    (manage && pending) ||
    (own && ['待核对', '已退回', '已撤回'].includes(m.state)) ||
    (own && m.state === '已归档' && !m.ack)
  const actions = op ? (
    <>
      <button className="act" type="button" disabled={busy} onClick={() => mode('')}>
        返回
      </button>
      <button
        className={'act ' + (op === 'purge' || op === 'void' ? 'mt-danger' : 'primary')}
        disabled={
          busy || (needsNote && !note.trim()) || (op === 'purge' && (!confirmed || suffix !== id.slice(-8)))
        }
      >
        {labels[op]}
      </button>
    </>
  ) : actionable ? (
    <>
      {own && pending && button('withdraw')}
      {manage && pending && (
        <>
          {button('return')}
          {button('archive', true, !full)}
        </>
      )}
      {own && ['已退回', '已撤回'].includes(m.state) && (
        <button className="act primary" type="button" disabled={busy} onClick={() => mode('replace')}>
          补交新版本
        </button>
      )}
      {own && m.state === '已归档' && !m.ack && button('ack', true)}
    </>
  ) : null
  return (
    <Modal
      className="mt-dialog"
      key={op}
      title={labels[op] || '材料详情'}
      onSubmit={op ? submit : undefined}
      close={close}
      actions={actions}
      busy={busy}
      error={err}
    >
      <div className="wide mt-identity">
        <b>{m.title}</b> <Tag>{m.state}</Tag>
        <p>
          {m.name} · {m.code} · {m.department} · {m.kind} · V{m.currentRev}
        </p>
        {m.ack && <p>收悉于 {m.ack}</p>}
        {(op === 'purge' || m.state === '已作废') && <p>材料编号 {id}</p>}
      </div>
      {op ? (
        <>
          <div className="wide mt-tip">{explanations[op]}</div>
          <label className="wide">
            {needsNote ? '处理说明' : '说明（选填）'}
            <textarea
              required={needsNote}
              rows={3}
              value={note}
              maxLength={240}
              placeholder="本人和管理员可见"
              onChange={(ev) => explain(ev.target.value)}
            />
          </label>
          {op === 'purge' && (
            <>
              <label className="wide check">
                <input type="checkbox" checked={confirmed} onChange={(ev) => confirm(ev.target.checked)} />
                已核实保留要求并确认可以清除全部版本
              </label>
              <label className="wide">
                材料编号末八位
                <input required value={suffix} onChange={(ev) => verify(ev.target.value)} maxLength={8} />
              </label>
            </>
          )}
        </>
      ) : (
        <>
          {canRead && (
            <div className="wide mt-tip">
              请先检查文件来源，在可信环境中扫描后打开。
              {manage && pending && !full && '请先下载当前版本，再进行核对归档。'}
            </div>
          )}
          <section className="wide mt-files" aria-label="材料版本">
            {revisions.map((v) => (
              <div key={v.id}>
                <FileText size={18} />
                <div>
                  <b>
                    V{v.rev} · {v.ext.toUpperCase()} · {size(v.size)}
                  </b>
                  <small>{v.createdAt}</small>
                </div>
                {canRead ? (
                  <button className="act" type="button" disabled={busy} onClick={() => download(v)}>
                    <Download />
                    下载 V{v.rev}
                  </button>
                ) : (
                  <span>{m.state === '已清理' ? '已清理' : '不可下载'}</span>
                )}
              </div>
            ))}
          </section>
          <section className="wide mt-history" aria-label="办理记录">
            <b>办理记录</b>
            {events.map((v, i) => (
              <div key={i}>
                <b>
                  {v.action} · {v.actor}
                </b>
                <small>
                  V{v.rev} · {v.createdAt}
                </small>
                {v.note && <p>{v.note}</p>}
              </div>
            ))}
          </section>
          {manage && m.state !== '已清理' && (
            <details className="wide mt-maintain">
              <summary>作废与文件保留</summary>
              <p>{m.state === '已作废' ? explanations.purge : explanations.void}</p>
              {button(m.state === '已作废' ? 'purge' : 'void')}
            </details>
          )}
        </>
      )}
    </Modal>
  )
}
