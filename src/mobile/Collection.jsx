import { androidApp } from './runtime'
import React, { useState, useEffect, useRef, useLayoutEffect } from 'react'
import {
  Camera,
  Download,
  Plus,
  FileText,
  ChevronRight,
  ChevronLeft,
  ClipboardList,
  ReceiptText,
  RotateCw,
  PackageCheck,
} from 'lucide-react'
import { statuses as materialStates, filename, size } from '../../shared/materials.js'
import { statuses as expenseStates, money } from '../../shared/expenses.js'
import { pieceStates } from '../../shared/piecework.js'
import { MaterialForm, PieceForm, ExpenseForm, ActionForm, useRead, Load, Capacity } from './collectionForms'
import './collection.css'

const modules = {
  materials: {
    title: '人事材料',
    create: '提交材料',
    status: materialStates,
    icon: FileText,
    add: Camera,
    Form: MaterialForm,
    list: 'materials',
    detail: 'materials/detail',
    help: '拍照或选择一件文件，提交给人事核对。试点仅用虚构样件。',
  },
  expenses: {
    title: '费用报销',
    create: '新建报销',
    status: expenseStates,
    icon: ReceiptText,
    add: Plus,
    Form: ExpenseForm,
    list: 'list/expenses',
    detail: 'expenses/detail',
    help: '分项登记实际费用和凭证号，跟踪复核及付款进度。',
  },
  piecework: {
    title: '计件报工',
    create: '新增报工',
    status: pieceStates,
    icon: PackageCheck,
    add: Plus,
    Form: PieceForm,
    list: 'piecework/list',
    detail: 'piecework/item',
    help: '选择项目与工序，按实际生产日期和有效单价填报。',
  },
}
const heading = (page, row) =>
  page === 'materials' ? (row.ack && row.state === '已归档' ? '已收悉' : row.state) : row.status
const tone = (status) =>
  ['已收悉', '已归档', '已支付', '已核对', '已入薪', '已结算'].includes(status)
    ? 'good'
    : status === '已退回'
      ? 'bad'
      : status.startsWith('待')
        ? 'wait'
        : 'muted'
const limit = 10

function RecordHeading({ page, row, full }) {
  const status = heading(page, row)
  const Icon = modules[page].icon
  const subtitle =
    page === 'materials'
      ? row.kind + ' · 第 ' + row.currentRev + ' 版'
      : page === 'expenses'
        ? row.number
        : row.reference || '历史登记'
  const when = page === 'piecework' ? row.due : (row.updatedAt || row.updated || '').slice(0, 16)
  return (
    <>
      <span className="mc-mainrow">
        <i>
          <Icon size={21} />
        </i>
        <span className="mc-title">
          <strong>{row.title}</strong>
          <small>{subtitle}</small>
        </span>
        <span className={'mc-tag ' + tone(status)}>{status}</span>
      </span>
      <span className="mc-subrow">
        <span>
          {page === 'piecework' ? '生产日 ' : ''}
          {when}
        </span>
        {page === 'materials' ? (
          <span>
            {row.state === '已清理' ? '文件已清理' : row.ext.toUpperCase() + ' · ' + size(row.size)}
          </span>
        ) : (
          <strong>{money(row.total)}</strong>
        )}
        {!full && <ChevronRight size={16} />}
      </span>
    </>
  )
}
function List({ page, data, api, offline, open, query, change, revision }) {
  const d = modules[page]
  const params = { employeeId: data.user.employeeId, page: query.page, pageSize: limit }
  if (page === 'piecework') params.scope = 'mine'
  if (page === 'expenses') params.scope = '我的'
  if (query.status) params[page === 'materials' ? 'state' : 'status'] = query.status
  const req = useRead(api, d.list + '?' + new URLSearchParams(params), revision, offline)
  const res = req.result
  const rows = res?.rows || res?.items || []
  const pages = Math.max(1, Math.ceil((res?.total || 0) / limit))
  useEffect(() => {
    if (res && query.page > pages) change({ ...query, page: pages })
  }, [res, pages, query.page])
  return (
    <>
      <div className="mc-row mc-top">
        <div>
          <h2>我的记录</h2>
          <p>
            {data.profile.name} · {data.profile.code}
          </p>
        </div>
        <button
          className="mc-primary"
          type="button"
          disabled={offline}
          onClick={() => open({ mode: 'form', personal: res?.personal })}
        >
          <d.add />
          {d.create}
        </button>
      </div>
      {page === 'materials' && res && <Capacity personal={res.personal} />}
      <div className="mc-row mc-filter">
        <select
          aria-label="按状态筛选"
          value={query.status}
          onChange={(e) => change({ status: e.target.value, page: 1 })}
        >
          <option value="">全部状态</option>
          {d.status.map((v) => (
            <option key={v} value={v}>
              {v}
            </option>
          ))}
        </select>
        <small aria-live="polite">{res && '共 ' + res.total + ' 条'}</small>
        <button
          type="button"
          disabled={!!req.loading || offline}
          onClick={req.retry}
          aria-label="刷新我的记录"
        >
          <RotateCw size={17} />
        </button>
      </div>
      <Load request={req} offline={offline} />
      {res && rows.length === 0 && (
        <div className="mc-card mc-empty">
          <ClipboardList size={34} />
          <h3>{query.status ? '没有“' + query.status + '”记录' : '暂无' + d.title + '记录'}</h3>
          {query.status ? (
            <button type="button" onClick={() => change({ status: '', page: 1 })}>
              查看全部
            </button>
          ) : (
            <p>{d.help}</p>
          )}
        </div>
      )}
      {rows
        .filter((x) => x.employeeId === data.user.employeeId)
        .map((row) => (
          <button
            key={row.id}
            type="button"
            className="mc-card mc-record"
            onClick={() => open({ mode: 'detail', id: row.id })}
          >
            <RecordHeading row={row} page={page} />
          </button>
        ))}
      {res && pages > 1 && (
        <div className="mc-row mc-pages">
          <button
            type="button"
            disabled={query.page === 1 || offline}
            onClick={() => change({ ...query, page: query.page - 1 })}
          >
            上一页
          </button>
          <small>
            第 {query.page} / {pages} 页
          </small>
          <button
            type="button"
            disabled={query.page >= pages || offline}
            onClick={() => change({ ...query, page: query.page + 1 })}
          >
            下一页
          </button>
        </div>
      )}
    </>
  )
}

function Files({ info, api, offline, notify }) {
  const [busy, wait] = useState(false)
  const [error, fail] = useState('')
  const row = info.row
  if (['已作废', '已清理'].includes(row.state))
    return <p className="mc-info">材料{row.state}，文件不可下载。</p>
  async function download(v) {
    if (busy) return
    wait(true)
    fail('')
    try {
      const target = { id: row.id, revisionId: v.id, version: row.version }
      // WebView cannot transfer an in-memory blob URL to Android's document picker.
      // The scheme contains a disposable, session-bound reference, never the file.
      if (androidApp) {
        const { ticket, name } = await api('mobile/material-ticket', target)
        if (!/^[a-zA-Z0-9_-]{43}$/.test(ticket) || name !== filename(v)) {
          throw new Error('保存凭据无效，请刷新材料后重试')
        }
        window.location.href = 'qinghe-save://material/' + ticket + '?name=' + encodeURIComponent(name)
        return
      }
      const blob = await api('materials/download', target, { attachment: true })
      if (blob.type !== 'application/octet-stream' || blob.size !== v.size)
        throw new Error('文件校验失败，请联系管理员。')
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename(v)
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 30000)
      notify('已发起下载，请在可信环境核对文件')
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <section className="mc-card">
      <h3>文件版本</h3>
      {info.revisions.map((v) => (
        <div key={v.id} className="mc-row">
          <span>
            第 {v.rev} 版 · {v.ext.toUpperCase()} · {size(v.size)}
          </span>
          <button
            aria-label={'下载第 ' + v.rev + ' 版'}
            type="button"
            disabled={offline || busy}
            onClick={() => download(v)}
          >
            <Download size={16} />
            下载
          </button>
        </div>
      ))}
      {error && (
        <p className="mc-danger" role="alert">
          {error}
        </p>
      )}
      <p>下载会留存办理记录。请使用可信设备，不要在共用手机上保留文件。</p>
    </section>
  )
}

function ExpenseLines({ info }) {
  const { row, items } = info
  return (
    <>
      {row.paidOn && (
        <div className="mc-info">
          {row.paidOn} · {row.method} 已登记支付，请自行核对实际到账。
        </div>
      )}
      {!items.length && <p className="mc-info">旧版报销记录没有费用明细。</p>}
      {!!items.length && (
        <section className="mc-card">
          <h3>费用明细 · {items.length} 项</h3>
          {items.map((x) => (
            <div key={x.line} className="mc-line">
              <div className="mc-row">
                <strong>{x.category}</strong>
                <strong>{money(x.cents)}</strong>
              </div>
              <p>
                {x.spent} · {x.proof} · {x.receipt}
              </p>
              {x.note && <p>{x.note}</p>}
            </div>
          ))}
        </section>
      )}
    </>
  )
}
function PieceSummary({ row, locked }) {
  return (
    <section className="mc-card">
      <h3>{row.legacy ? '历史登记' : '报工明细'}</h3>
      {row.unit !== '小时' && (
        <p>
          完成 {row.quantity} {row.unit} · 不合格 {row.rejected || 0} {row.unit}
        </p>
      )}
      {row.defect && <p>不合格原因　{row.defect}</p>}
      <div className="mc-sum">
        <span>
          {row.units} {row.unit} × {money(row.cents)}
        </span>
        <b>{money(row.total)}</b>
      </div>
      {row.effective && <p>采用 {row.effective} 起生效的单价</p>}
      {locked && <p>本月已锁定，仅可查看。</p>}
    </section>
  )
}
function Detail({ page, data, id, revision, api, offline, notify, open }) {
  const d = modules[page]
  const req = useRead(api, d.detail + '?id=' + encodeURIComponent(id), revision, offline)
  const info = req.result
  if (!info) return <Load request={req} offline={offline} />
  const r = info.row
  if (r.employeeId !== data.user.employeeId) return <p role="alert">此处仅可查看本人记录。</p>
  const events = info.events || info.history || []
  const reason = r.reply || r.comment || events.find((x) => x.action === '退回补充')?.note
  const edit = (text, action) => (
    <button
      className={action && action !== '确认收悉' ? '' : 'mc-primary'}
      type="button"
      disabled={offline}
      onClick={() => open({ mode: 'form', info, id, action })}
    >
      {text}
    </button>
  )
  return (
    <>
      <section className="mc-card">
        <RecordHeading row={r} page={page} full />
        {r.detail && <p>{r.detail}</p>}
        {(r.reply || r.comment) && <p>处理意见　{r.reply || r.comment}</p>}
        {r.state === '已退回' && reason && <p className="mc-danger">请补充　{reason}</p>}
      </section>
      {page === 'materials' && <Files {...{ info, api, offline, notify }} />}
      <div className="mc-actions">
        {page === 'materials' && (
          <>
            {r.state === '待核对' && edit('撤回材料', '撤回材料')}
            {r.source === '本人提交' && ['已退回', '已撤回'].includes(r.state) && edit('补交新版本')}
            {r.state === '已归档' && !r.ack && edit('确认收悉', '确认收悉')}
          </>
        )}
        {page === 'expenses' && (
          <>
            {r.status === '待核实' && edit('撤回报销', '撤回报销')}
            {(['已退回', '已撤回'].includes(r.status) || (!r.itemized && r.status === '待核实')) &&
              edit('修改重提')}
          </>
        )}
        {page === 'piecework' && !info.locked && (
          <>
            {r.canCancel && edit('作废报工', '作废报工')}
            {r.canRevise && edit('修改重提')}
          </>
        )}
      </div>
      {page === 'expenses' && <ExpenseLines info={info} />}
      {page === 'piecework' && <PieceSummary row={r} locked={info.locked} />}
      {!!events.length && (
        <section className="mc-card">
          <h3>办理记录</h3>
          {events.map((ev, i) => (
            <div className="mc-line" key={i}>
              <strong>
                {ev.action} · {ev.actor}
              </strong>
              <small>{ev.createdAt?.slice(0, 16)}</small>
              {ev.note && <p>{ev.note}</p>}
            </div>
          ))}
        </section>
      )}
    </>
  )
}

function Editor({ page, data, current, open, api, notify, offline, refresh, setDirty, done }) {
  const { info, action } = current,
    row = info?.row
  const d = modules[page],
    Form = action ? ActionForm : d.Form
  const [changed, edit] = useState(false),
    [busy, wait] = useState(false)
  const [error, fail] = useState(''),
    [unknown, unsure] = useState(false)
  // Keep a snapshot of the edited version. A background refresh must never
  // replace the form or silently advance the token used for the next write.
  const initialRevision = useRef(data.revision)
  const [conflict, checkVersion] = useState(0)
  const watch = row && (conflict || initialRevision.current !== data.revision)
  const latest = useRead(
    api,
    watch ? d.detail + '?id=' + encodeURIComponent(row.id) : null,
    data.revision + '-' + conflict,
    offline,
  )
  const stale = latest.result?.row && latest.result.row.version !== row.version
  const lock = useRef(false),
    live = useRef(true)
  const errorBox = useRef()
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
      setDirty?.(false)
    }
  }, [setDirty])
  useEffect(() => {
    setDirty?.(changed || busy)
  }, [changed, busy, setDirty])
  useEffect(() => {
    if (error) errorBox.current?.scrollIntoView({ block: 'center' })
  }, [error])
  const dirty = () => edit(true)
  const name = action || (row ? (page === 'materials' ? '补交新版本' : '修改重提') : d.create)
  function cancel() {
    if (lock.current || (changed && !confirm('放弃这次填写？尚未提交的内容不会保存。'))) return
    open(row ? { mode: 'detail', id: row.id } : { mode: 'list' })
  }
  async function send(build) {
    if (lock.current || offline || unknown || stale) return
    lock.current = true
    wait(true)
    fail('')
    let dispatched = false
    try {
      const [path, body, message] = await build()
      if (!live.current) return
      dispatched = true
      const control = new AbortController()
      const timer = setTimeout(() => control.abort(), 45000)
      const value = await api(path, body, { signal: control.signal }).finally(() => clearTimeout(timer))
      if (!live.current) return
      edit(false)
      setDirty?.(false)
      done(value.id || row?.id)
      notify((value.number ? value.number + ' · ' : '') + message)
      Promise.resolve()
        .then(refresh)
        .catch(() => notify('已保存，请刷新核对最新进度'))
    } catch (e) {
      if (!live.current) return
      const uncertain = dispatched && (!e.status || e.status >= 500 || e.status < 400)
      unsure(uncertain)
      fail(uncertain ? '提交结果未知，请先检查我的记录，不要重复提交。' : e.message)
      if (e.status === 409) {
        checkVersion((x) => x + 1)
        Promise.resolve()
          .then(refresh)
          .catch(() => {})
      }
    } finally {
      if (live.current) wait(false)
      lock.current = false
    }
  }
  function commit(label, disabled, danger = false) {
    return (
      <>
        {stale && (
          <div className="mc-warning" role="alert">
            这条记录已更新为“{heading(page, latest.result.row)}”。本页填写内容尚未提交，请重新核对。
            <button type="button" onClick={cancel}>
              返回最新详情
            </button>
          </div>
        )}
        {error && !stale && (
          <div className="mc-warning" role="alert" ref={errorBox}>
            {error}
            {unknown && (
              <button type="button" onClick={() => open({ mode: 'list' })}>
                返回我的记录核对
              </button>
            )}
          </div>
        )}
        {offline && (
          <p role="status" className="mc-info">
            当前离线，填写内容仅在此页保留。恢复网络后请核对并手动提交。
          </p>
        )}
        <button
          type="submit"
          className={danger ? 'mc-primary mc-destructive' : 'mc-primary'}
          disabled={!!disabled || busy || offline || unknown || !!stale}
        >
          {busy ? '正在提交…' : label}
        </button>
      </>
    )
  }
  return (
    <>
      <div className="mc-row mc-top">
        <h2>{name}</h2>
        <button type="button" disabled={busy} onClick={cancel}>
          {changed ? '放弃填写' : '取消'}
        </button>
      </div>
      <p className="mc-owner">
        {data.profile.name} · {data.profile.code} · {data.profile.department}
      </p>
      {row && (
        <section className="mc-card">
          <RecordHeading page={page} row={row} full />
          {row.status === '已退回' && <p>退回意见　{row.reply || row.comment}</p>}
        </section>
      )}
      <fieldset disabled={busy} onChangeCapture={dirty}>
        <Form
          {...{
            data,
            row,
            info,
            action,
            send,
            commit,
            api,
            offline,
            dirty,
            refresh,
            personal: info?.personal || current.personal,
          }}
        />
      </fieldset>
    </>
  )
}
function Content(props) {
  const [current, open] = useState({ mode: 'list' })
  const [query, change] = useState({ status: '', page: 1 })
  const [tick, bump] = useState(0)
  const revision = props.data.revision + '-' + tick
  const { setBackHandler } = props
  useEffect(() => {
    if (current.mode === 'list' || !setBackHandler) return
    setBackHandler(() =>
      open(current.mode === 'form' && current.id ? { mode: 'detail', id: current.id } : { mode: 'list' }),
    )
    return () => setBackHandler(null)
  }, [current.mode, current.id, setBackHandler])
  const key = current.mode + '-' + (current.id || '') + '-' + query.page
  useLayoutEffect(() => {
    window.scrollTo(0, 0)
  }, [key])
  function done(id) {
    change({ status: '', page: 1 })
    bump((x) => x + 1)
    open(id ? { mode: 'detail', id } : { mode: 'list' })
  }
  return (
    <section className="mc" aria-label={modules[props.page].title + '办理'} key={key}>
      {current.mode === 'list' ? (
        <List {...{ ...props, query, change, open, revision }} />
      ) : current.mode === 'detail' ? (
        <>
          <div className="mc-row mc-top">
            <h2>办理详情</h2>
            <button type="button" onClick={() => open({ mode: 'list' })}>
              <ChevronLeft size={17} />
              我的记录
            </button>
          </div>
          <Detail {...{ ...props, id: current.id, revision, open }} />
        </>
      ) : (
        <Editor {...{ ...props, current, open, done }} />
      )}
    </section>
  )
}
export default function Collection(props) {
  return <Content key={props.page + '-' + props.data.user.employeeId} {...props} />
}
