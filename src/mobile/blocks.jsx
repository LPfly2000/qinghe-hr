import React, { useEffect, useLayoutEffect, useState, useRef } from 'react'
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  FolderOpen,
  RefreshCw,
  CheckCircle2,
  LoaderCircle,
} from 'lucide-react'
import { randomId } from '../identifier'

export function useRead(api, path, version = '') {
  const [stored, set] = useState({}),
    [epoch, bump] = useState(0)
  const key = JSON.stringify([path, version, epoch])
  useEffect(() => {
    if (!path) return
    const c = new AbortController()
    const timer = setTimeout(() => c.abort(), 22000)
    let valid = true
    api(path, undefined, { signal: c.signal })
      .then((value) => {
        if (valid) set({ key, path, value })
      })
      .catch((e) => {
        if (valid) set({ key, path, error: e.name === 'AbortError' ? '连接超时，请检查网络。' : e.message })
      })
      .finally(() => clearTimeout(timer))
    return () => {
      valid = false
      clearTimeout(timer)
      c.abort()
    }
  }, [path, key, api])
  return {
    value: stored.path === path && path ? stored.value : null,
    error: stored.key === key ? stored.error : null,
    loading: !!path && stored.key !== key,
    retry: () => bump((n) => n + 1),
  }
}
export function Read({ request: r, children }) {
  if (r.error) return <ErrorLine text={r.error} retry={r.retry} />
  if (!r.value)
    return (
      <div className="md-wait" role="status">
        <LoaderCircle size={18} />
        正在读取…
      </div>
    )
  return children(r.value)
}
export function ErrorLine({ text, retry, label = '重新加载' }) {
  return text ? (
    <div role="alert" className="md-error">
      <AlertCircle size={18} />
      <span>{text}</span>
      {retry && (
        <button type="button" onClick={retry}>
          <RefreshCw size={14} />
          {label}
        </button>
      )}
    </div>
  ) : null
}
export function Empty({ children, icon: Icon = FolderOpen }) {
  return (
    <div className="md-card md-empty">
      <Icon size={29} />
      <p>{children}</p>
    </div>
  )
}
export function Tag({ children }) {
  const tone = /撤回|撤销|作废|取消|过期|无可用/.test(children)
    ? 'muted'
    : /驳回|退回|缺卡|迟到|早退|异常|失败/.test(children)
      ? 'warn'
      : /待|审批|初审|终审|复核|未/.test(children)
        ? 'pending'
        : 'ok'
  return <span className={'md-tag md-tag-' + tone}>{children}</span>
}
function scrollRegionToTop(el) {
  const panel = el.closest('.qda-panel,dialog')
  const container = panel ? el.closest('[role="region"]') || panel : window
  container.scrollTo({ top: 0, behavior: 'instant' })
}
export function PageBar({ result: r, set }) {
  const total = Math.ceil(r.total / r.pageSize)
  if (total <= 1 && r.page <= 1) return null
  function jump(event, value) {
    scrollRegionToTop(event.currentTarget)
    set(value)
  }
  return (
    <nav className="md-pager" aria-label="翻页">
      <button type="button" disabled={r.page < 2} onClick={(event) => jump(event, r.page - 1)}>
        <ChevronLeft />
        上一页
      </button>
      <span>
        {r.page} / {Math.max(1, total)} 页
      </span>
      <button type="button" disabled={r.page >= total} onClick={(event) => jump(event, r.page + 1)}>
        下一页
        <ChevronRight />
      </button>
    </nav>
  )
}
export function Facts({ rows }) {
  return (
    <dl className="md-facts">
      {rows
        .filter((row) => row && row[1] !== undefined && row[1] !== null && row[1] !== '')
        .map(([label, value]) => (
          <div key={label}>
            <dt>{label}</dt>
            <dd>{value}</dd>
          </div>
        ))}
    </dl>
  )
}
export function OptionTabs({ items, value, onChange, label }) {
  return (
    <div className="md-switch" role="group" aria-label={label}>
      {items.map(([id, title]) => (
        <button type="button" key={id} aria-pressed={value === id} onClick={() => onChange(id)}>
          {title}
        </button>
      ))}
    </div>
  )
}
export function Field({ title, children, hint }) {
  const autoId = React.useId()
  const id = children.props.id || autoId
  return (
    <div className="md-label">
      <label htmlFor={id}>{title}</label>
      {React.cloneElement(children, { id, ...(hint ? { 'aria-describedby': id + '-hint' } : {}) })}
      {hint && <small id={id + '-hint'}>{hint}</small>}
    </div>
  )
}
// A step can live on a mobile page or in the assistant's own scrolling region.
// Move focus with the step without scrolling a page behind it.
export function useStepFocus(step, align = 'start') {
  const target = useRef(null),
    previous = useRef(step)
  useLayoutEffect(() => {
    if (previous.current === step) return
    previous.current = step
    const el = target.current
    if (!el) return
    el.focus({ preventScroll: true })
    if (align === 'nearest') {
      el.scrollIntoView({ block: 'nearest', behavior: 'instant' })
      return
    }
    scrollRegionToTop(el)
  }, [step, align])
  return target
}
export function useDirty(setDirty, value) {
  useEffect(() => {
    setDirty(!!value)
    return () => setDirty(false)
  }, [setDirty, !!value])
}
export function useSubpage(setBackHandler, active, callback) {
  const ref = useRef(callback)
  ref.current = callback
  useEffect(() => {
    if (!active) return
    setBackHandler(() => ref.current())
    return () => setBackHandler(null)
  }, [active, setBackHandler])
}
export const short = (t) => (t || '').slice(0, 16)
export const ymd = (iso, days) => new Date(Date.parse(iso) + 86400000 * days).toISOString().slice(0, 10)
export const readableDay = (iso) =>
  iso.slice(5).replace('-', ' 月 ') + ' 日 · 周' + '日一二三四五六'[new Date(iso + 'T00:00:00Z').getUTCDay()]
export function envelope(data, action, payload) {
  return {
    employeeId: data.user.employeeId,
    key: randomId(),
    action,
    payload,
    issuedAt: data.serverNow + Math.max(0, Date.now() - data.receivedAt),
  }
}
// Keep a pending write only in memory. A dropped response may hide a successful
// commit. A deliberate retry reuses exactly the same envelope and key.
export function useAction({ api, data, notify, refresh, offline, setDirty }, onSuccess) {
  const [pending, set] = useState(null),
    [error, fail] = useState(''),
    [busy, wait] = useState(false)
  const active = useRef(false),
    mounted = useRef(true)
  // A lost response replaces the original submit button, often below a long
  // confirmation. Put keyboard and touch users at the same recovery action.
  const recovery = useStepFocus(pending, 'nearest')
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  async function send(body) {
    if (active.current || !body) return
    if (offline || !navigator.onLine) {
      fail('请先恢复网络连接。')
      return
    }
    active.current = true
    wait(true)
    fail('')
    try {
      const result = await api('mobile/action', body)
      if (!mounted.current) return
      set(null)
      setDirty(false)
      const success = onSuccess(result, body)
      if (success) notify(success)
      try {
        await refresh()
      } catch {
        if (mounted.current) notify('已保存，请重新连接后刷新查看')
      }
    } catch (e) {
      if (!mounted.current) return
      if (!e.status || e.status >= 500 || e.status === 200) set(body)
      else {
        set(null)
        if (e.status === 409) refresh().catch(() => {})
      }
      fail(e.message)
    } finally {
      active.current = false
      if (mounted.current) wait(false)
    }
  }
  return {
    busy,
    pending,
    error,
    clear: () => {
      if (!pending && !active.current) fail('')
    },
    begin: (action, payload) => send(pending || envelope(data, action, payload)),
    status: (
      <>
        {pending ? (
          <div ref={recovery} tabIndex={-1} className="md-note" role="alert">
            连接中断，服务器可能已收到。请先用原编号核对，未收到时将重试，不会重复办理。
            <button
              type="button"
              className="md-secondary"
              disabled={busy || offline}
              onClick={() => send(pending)}
            >
              核对并重试原操作
            </button>
          </div>
        ) : (
          <ErrorLine text={error} />
        )}
      </>
    ),
  }
}
export function Done({ title, children, action, label, headingRef }) {
  return (
    <section className="md-card md-done" role="status">
      <CheckCircle2 size={40} />
      <h2 ref={headingRef} tabIndex={headingRef ? -1 : undefined} className="md-step">
        {title}
      </h2>
      <p>{children}</p>
      {action && (
        <button className="md-secondary" onClick={action}>
          {label}
        </button>
      )}
    </section>
  )
}
