import React, { useState, useLayoutEffect, useRef } from 'react'
import {
  Bell,
  ChevronLeft,
  ClipboardList,
  House,
  LayoutGrid,
  RotateCw,
  UserRound,
  WifiOff,
  ShieldAlert,
} from 'lucide-react'
import './visual.css'

const tabs = [
  ['today', '今日', House],
  ['services', '办事', LayoutGrid],
  ['progress', '进度', ClipboardList],
  ['me', '我的', UserRound],
]

export function Badge({ count }) {
  if (!Number(count)) return null
  return (
    <span aria-hidden="true" className="mv-badge">
      {count > 99 ? '99+' : count}
    </span>
  )
}

function clock(value) {
  if (!value) return ''
  return new Date(value).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
}

export default function MobileShell({
  page,
  title,
  data,
  go,
  back,
  refresh,
  notify,
  offline,
  syncing,
  lastSync,
  children,
}) {
  const active = tabs.find(([key]) => key === page)
  const home = page === 'today'
  const unread = data?.counts?.unread || 0
  const main = useRef(null)
  const [updating, setUpdating] = useState(false)
  const busy = updating || syncing
  const previous = useRef(page)
  useLayoutEffect(() => {
    window.scrollTo(0, 0)
  }, [])
  useLayoutEffect(() => {
    if (previous.current === page) return
    previous.current = page
    if (document.activeElement === document.body) main.current?.focus({ preventScroll: true })
  }, [page])
  async function reload() {
    if (busy) return
    setUpdating(true)
    try {
      await refresh()
    } catch (err) {
      notify?.(err.message || '刷新未完成，请检查网络。')
    } finally {
      setUpdating(false)
    }
  }

  return (
    <div className={'mv-shell' + (home ? ' mv-home' : '') + (active ? ' mv-root' : ' mv-sub')}>
      <a
        className="mv-skip"
        href="#mobile-content"
        onClick={(event) => {
          event.preventDefault()
          main.current?.focus({ preventScroll: true })
          window.scrollTo(0, 0)
        }}
      >
        跳至主要内容
      </a>
      <header className="mv-header">
        {!active && (
          <button type="button" className="mv-head-btn" aria-label="返回" onClick={back}>
            <ChevronLeft size={26} />
          </button>
        )}
        {home ? (
          <h1 className="mv-wordmark" title={data?.company || '青禾人事'}>
            <img src="/icon.svg" width="29" height="29" alt="" />
            <span>{data?.company || '青禾人事'}</span>
            {data?.demo && !data?.drill && <small>演示</small>}
          </h1>
        ) : (
          <h1>{title || active?.[1] || '青禾人事'}</h1>
        )}
        {active && (
          <div className="mv-head-tools">
            <button
              type="button"
              aria-label="刷新数据"
              className={'mv-head-btn' + (busy ? ' mv-rotating' : '')}
              disabled={busy}
              onClick={reload}
              title={lastSync ? '上次更新 ' + clock(lastSync) : '刷新数据'}
            >
              <RotateCw size={20} />
            </button>
            <button
              type="button"
              className="mv-head-btn"
              aria-label="消息中心"
              aria-describedby={unread ? 'mv-unread' : undefined}
              onClick={() => go('notices')}
            >
              <Bell size={22} />
            </button>
            <Badge count={unread} />
            {!!unread && (
              <span className="mv-sr" id="mv-unread">
                {unread} 条未读消息
              </span>
            )}
          </div>
        )}
      </header>
      {data?.drill && (
        <div className="mv-banner">
          <ShieldAlert size={17} />
          恢复演练 · 修改仅保存在演练副本
        </div>
      )}
      {offline && (
        <div role="status" className={data?.trial ? 'mv-banner mv-ended' : 'mv-banner'}>
          <WifiOff size={17} />
          <span>连接已断开{lastSync ? ' · 上次更新 ' + clock(lastSync) : ''}</span>
          <button type="button" disabled={busy} onClick={reload}>
            {busy ? '重试中…' : '重试'}
          </button>
          {data?.trial && (
            <>
              <span>电脑可能已关闭演示，可重新扫码。</span>
              <button type="button" onClick={() => window.dispatchEvent(new Event('qh-trial-ended'))}>
                清除本地画面
              </button>
            </>
          )}
        </div>
      )}
      <main ref={main} tabIndex="-1" id="mobile-content" className="mv-body">
        {children}
      </main>
      {active && (
        <nav className="mv-tabs" aria-label="底部导航">
          {tabs.map(([key, name, Icon]) => (
            <button
              key={key}
              type="button"
              aria-current={key === page ? 'page' : undefined}
              onClick={() => {
                if (key === page) window.scrollTo({ top: 0, behavior: 'instant' })
                else go(key)
              }}
            >
              <Icon aria-hidden="true" size={23} strokeWidth={key === page ? 2.15 : 1.8} />
              <span>{name}</span>
            </button>
          ))}
        </nav>
      )}
    </div>
  )
}
