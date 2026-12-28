import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  History,
  MessageCircle,
  SquarePen,
  Search,
  ShieldCheck,
  Trash2,
  Pencil,
  RefreshCw,
  EyeOff,
  X,
} from 'lucide-react'

function ConversationEdit({ change, onCancel, manage }) {
  const { subject, action } = change
  const rename = action === 'rename'
  const dialog = useRef()
  const [title, set] = useState(subject?.title || ''),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  useLayoutEffect(() => {
    const el = dialog.current
    el.showModal()
    el.querySelector('input')?.select()
    return () => el.close()
  }, [])
  async function accept(e) {
    e.preventDefault()
    if (busy) return
    wait(true)
    fail('')
    try {
      if (await manage(action, subject, title.trim())) onCancel()
    } catch (error) {
      fail(error.message)
    } finally {
      wait(false)
    }
  }
  return (
    <dialog
      ref={dialog}
      className="qda-edit"
      aria-labelledby="qda-edit-name"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onCancel()
      }}
    >
      <form onSubmit={accept}>
        <h2 id="qda-edit-name">
          {rename ? '重命名对话' : action === 'clear' ? '清空全部对话？' : '删除这条对话？'}
        </h2>
        {rename ? (
          <label>
            对话名称
            <input value={title} required maxLength={40} onChange={(e) => set(e.target.value)} />
          </label>
        ) : (
          <p>
            {action === 'clear'
              ? '将删除当前账号的全部历史对话。'
              : '将删除“' + subject.title + '”及其历史消息。'}
            删除后无法恢复，已提交的申请、考勤和审批记录会保留。
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <footer>
          <button type="button" disabled={busy} onClick={onCancel}>
            取消
          </button>
          <button
            className={rename ? 'qda-primary' : 'qda-danger'}
            disabled={busy || (rename && !title.trim())}
            type="submit"
          >
            {rename ? '保存名称' : action === 'clear' ? '确认清空' : '确认删除'}
          </button>
        </footer>
      </form>
    </dialog>
  )
}

function HistoryGroup({ name, items, current, locked, load, edit }) {
  if (!items.length) return null
  return (
    <section className="qda-hgroup">
      <h3>{name}</h3>
      {items.map((row) => (
        <div className={'qda-history-row' + (row.id === current?.id ? ' current' : '')} key={row.id}>
          <button
            type="button"
            disabled={locked}
            className="qda-hopen"
            aria-current={row.id === current?.id ? 'page' : undefined}
            onClick={() => load(row.id)}
            title={row.title}
          >
            <MessageCircle size={16} />
            <span>{row.title}</span>
            <small>
              {row.updatedAt.slice(5, 16)} · {row.count} 轮
            </small>
          </button>
          <div className="qda-htools">
            <button
              type="button"
              title="重命名对话"
              aria-label={'重命名对话 ' + row.title}
              disabled={locked}
              onClick={() => edit({ action: 'rename', subject: row })}
            >
              <Pencil size={14} />
            </button>
            <button
              type="button"
              title="删除对话"
              aria-label={'删除对话 ' + row.title}
              disabled={locked}
              onClick={() => edit({ action: 'remove', subject: row })}
            >
              <Trash2 size={14} />
            </button>
          </div>
        </div>
      ))}
    </section>
  )
}

export default function HistoryRail({
  threads,
  open,
  close,
  back,
  backLabel,
  load,
  reset,
  manage,
  locked,
  today,
}) {
  const [query, filter] = useState(''),
    [change, edit] = useState(null)
  const { items, current, temporary } = threads
  const side = useRef()
  useEffect(() => {
    if (open) side.current?.querySelector('.qda-dismiss')?.focus()
  }, [open])
  const rows = items.filter((i) => i.title.toLowerCase().includes(query.trim().toLowerCase()))
  const shared = { current, locked, load, edit }
  return (
    <>
      {open && <div className="qda-shade" aria-hidden="true" onClick={close} />}
      <aside ref={side} className={'qda-history' + (open ? ' expanded' : '')} aria-label="对话历史">
        <div className="qda-hhead">
          <button type="button" className="qda-desktop-back" onClick={back} disabled={locked}>
            <ArrowLeft size={18} />
            {backLabel}
          </button>
          <button type="button" className="qda-dismiss" aria-label="关闭对话列表" onClick={close}>
            <X size={18} />
          </button>
        </div>
        <div className="qda-hmenu">
          <button className="qda-new" type="button" onClick={() => reset(false)} disabled={locked}>
            <SquarePen size={18} />
            新建对话
          </button>
          <button
            className="qda-temp"
            type="button"
            onClick={() => reset(true)}
            disabled={locked}
            aria-pressed={temporary}
          >
            <EyeOff size={17} />
            临时对话
          </button>
        </div>
        <div className="qda-hlabel">
          <History size={16} />
          <h2>历史对话</h2>
          <button
            type="button"
            aria-label="刷新对话列表"
            disabled={locked}
            title="刷新列表"
            onClick={() => threads.list()}
          >
            <RefreshCw size={15} />
          </button>
        </div>
        {items.length > 0 && (
          <label className="qda-hsearch">
            <Search size={15} />
            <input
              value={query}
              type="search"
              aria-label="搜索对话名称"
              maxLength={40}
              onChange={(e) => filter(e.target.value)}
              placeholder="搜索对话名称"
            />
          </label>
        )}
        <div className="qda-hlist" tabIndex={0} role="region" aria-label="已保存的会话列表">
          <HistoryGroup {...shared} name="今天" items={rows.filter((r) => r.updatedAt.startsWith(today))} />
          <HistoryGroup {...shared} name="更早" items={rows.filter((r) => !r.updatedAt.startsWith(today))} />
          {!rows.length && (
            <p className="qda-hempty">
              {items.length ? '没找到匹配的对话。' : '开始对话后，可以在这里接着聊。'}
            </p>
          )}
        </div>
        <footer>
          <div>
            <ShieldCheck size={16} />
            仅本人可见
            {!!items.length && (
              <button type="button" disabled={locked} onClick={() => edit({ action: 'clear' })}>
                清空记录
              </button>
            )}
          </div>
          <p>保留最近 50 个对话，每个最多 60 轮。30 天无活动自动清理。</p>
        </footer>
      </aside>
      {change && <ConversationEdit {...{ change, manage }} onCancel={() => edit(null)} />}
    </>
  )
}
