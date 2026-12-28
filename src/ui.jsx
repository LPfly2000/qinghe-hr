import React, { useRef, useEffect, useLayoutEffect, useState } from 'react'
import { X, Search, Download, RotateCcw } from 'lucide-react'
import { download } from './shared'

// Close before React removes the node so native focus restoration still has a live opener.
// Custom editors and the shared Modal use the same lifecycle, including stacked dialogs.
export function useNativeDialog(ref) {
  useLayoutEffect(() => {
    const el = ref.current
    const prior = document.activeElement
    // A warning may interrupt typing. Let the browser focus the explicit, non-destructive
    // choice as it opens, before Enter can fall through to the first action.
    const preferred = el.querySelector('button[data-dialog-focus]:enabled')
    if (preferred) preferred.setAttribute('autofocus', '')
    el.showModal()
    if (preferred) {
      preferred.removeAttribute('autofocus')
      if (document.activeElement !== preferred) preferred.focus({ preventScroll: true })
    }
    return () => {
      el.close()
      if (prior?.isConnected && prior !== document.body) prior.focus({ preventScroll: true })
      if (document.activeElement === document.body && !document.querySelector('dialog[open]')) {
        document.getElementById('qh-content')?.focus({ preventScroll: true })
      }
    }
  }, [ref])
}

export function Modal({
  title,
  children,
  actions,
  close,
  error,
  busy,
  onSubmit,
  className = '',
  closeLabel,
  locked = false,
}) {
  const dialog = useRef()
  const fields = useRef()
  const [scrollable, setScrollable] = useState(false)
  useNativeDialog(dialog)
  useEffect(() => {
    const body = fields.current
    const measure = () => setScrollable(body.scrollHeight > body.clientHeight + 1)
    const size = new ResizeObserver(measure)
    size.observe(body)
    for (const child of body.children) size.observe(child)
    const mutations = new MutationObserver(measure)
    mutations.observe(body, { childList: true, subtree: true, characterData: true })
    measure()
    return () => {
      size.disconnect()
      mutations.disconnect()
    }
  }, [])
  return (
    <dialog
      ref={dialog}
      aria-label={title}
      className={'editor ' + className}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (!busy) onSubmit?.()
        }}
      >
        <header>
          <h2>{title}</h2>
          {!locked && (
            <button type="button" aria-label="关闭" disabled={busy} onClick={close}>
              <X size={19} />
            </button>
          )}
        </header>
        <div
          ref={fields}
          className="fields"
          {...(scrollable ? { role: 'region', 'aria-label': title + '内容', tabIndex: 0 } : {})}
        >
          {children}
        </div>
        {error && (
          <div role="alert" className="err">
            {error}
          </div>
        )}
        <footer>
          {!locked && (
            <button type="button" className="act" disabled={busy} onClick={close}>
              {closeLabel || (actions || onSubmit ? '取消' : '关闭')}
            </button>
          )}
          {actions}
          {onSubmit && !actions && (
            <button className="act primary" disabled={busy}>
              {busy ? '保存中…' : '保存'}
            </button>
          )}
        </footer>
      </form>
    </dialog>
  )
}
export function RemoteStatus({ request, children }) {
  if (request.error)
    return (
      <div className="empty" role="alert">
        {request.error}{' '}
        <button className="act" onClick={request.retry}>
          <RotateCcw />
          重试
        </button>
      </div>
    )
  if (request.loading)
    return (
      <div className="empty" role="status">
        正在读取…
      </div>
    )
  return children
}
export function ListSearch({ list, placeholder = '搜索当前列表' }) {
  return (
    <label className="query">
      <Search size={16} />
      <input
        type="search"
        maxLength={100}
        placeholder={placeholder}
        aria-label={placeholder}
        value={list.params.q || ''}
        onChange={(e) => list.change({ q: e.target.value })}
      />
    </label>
  )
}
export function ExportList({ list, cols, notify, name }) {
  const [busy, set] = useState(false)
  async function prepare() {
    set(true)
    try {
      const rows = await list.collect()
      download(name, [
        cols.map((c) => c[0]),
        ...rows.map((r) => cols.map(([, get]) => (typeof get === 'function' ? get(r) : r[get]))),
      ])
      notify('已导出 ' + rows.length + ' 条筛选记录')
    } catch (e) {
      notify(e.message)
    } finally {
      set(false)
    }
  }
  return (
    <button className="act" disabled={!list.total || busy} onClick={prepare}>
      <Download />
      {busy ? '导出中…' : '导出'}
    </button>
  )
}
export function ListDates({ list }) {
  return (
    <div className="datepick list-dates">
      <input
        aria-label="起始日期"
        type="date"
        value={list.params.start || ''}
        onChange={(e) => list.change({ start: e.target.value })}
      />
      <span>至</span>
      <input
        type="date"
        aria-label="截止日期"
        value={list.params.end || ''}
        onChange={(e) => list.change({ end: e.target.value })}
      />
    </div>
  )
}
