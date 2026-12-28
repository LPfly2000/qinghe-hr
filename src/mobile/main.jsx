import { androidApp } from './runtime'
import React, { useCallback, useState, useEffect, useRef, lazy, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import { timedApi as api, sessionWindow, dismissNearLimit, clearSession } from '../client'
import { useLive } from '../live'
import { titles, useNavigation } from './navigation'
import MobileLogin from './MobileLogin'
import MobileShell from './MobileShell'
import AgentEntry from '../dispatch/AgentEntry'
import Today from './Today'
import QuickServices from './QuickServices'
import Install from './Install'
import './detail.css'

const Collection = lazy(() => import('./Collection'))
const Details = lazy(() => import('./Details'))
const AgentPage = lazy(() => import('../dispatch/AgentPanel'))
const pendingPair = location.hash.startsWith('#pair=') ? location.hash.slice(6) : ''
if (pendingPair) history.replaceState(null, '', location.pathname)
function Expiry({ trial, notify }) {
  const [value, set] = useState(sessionWindow)
  const dialog = useRef()
  useEffect(() => {
    const update = () => set(sessionWindow())
    window.addEventListener('qh-expiring', update)
    return () => window.removeEventListener('qh-expiring', update)
  }, [])
  useEffect(() => {
    if (!value) return
    const node = dialog.current
    node.showModal()
    const timer = setInterval(() => set(sessionWindow()), 1000)
    return () => {
      clearInterval(timer)
      node.close()
    }
  }, [Boolean(value)])
  if (!value) return null
  async function proceed() {
    try {
      if (value.absolute) dismissNearLimit()
      else await api('sessions/continue', {})
    } catch (e) {
      notify(e.message)
    }
  }
  return (
    <dialog ref={dialog} className="md-dialog" aria-label="登录即将到期" onCancel={(e) => e.preventDefault()}>
      <h2>还剩 {value.seconds} 秒</h2>
      <p>
        {value.absolute
          ? trial
            ? '同网演示即将结束，未提交的数据不会保存。'
            : '登录即将满 8 小时，请保存工作并重新登录。'
          : '即将因为长时间未操作退出，继续使用可保留当前填写的内容。'}
      </p>
      <button className="md-primary" onClick={proceed}>
        {value.absolute ? '返回保存' : '继续使用'}
      </button>
    </dialog>
  )
}
class Boundary extends React.Component {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <div className="md-card" role="alert">
        <h2>页面暂时无法使用</h2>
        <p>请核对连接或重新打开最新版本。</p>
        <button className="md-secondary" onClick={() => location.reload()}>
          重新加载
        </button>
      </div>
    ) : (
      this.props.children
    )
  }
}

function App() {
  const [info, setInfo] = useState(null),
    [data, set] = useState(null),
    [error, fail] = useState('')
  const [offline, down] = useState(!navigator.onLine),
    [syncing, wait] = useState(false),
    [lastSync, mark] = useState(0)
  const [toast, say] = useState(''),
    [showHelp, help] = useState(false)
  const navigation = useNavigation()
  const { page, stamp, go } = navigation
  const generation = useRef(0),
    clock = useRef(),
    current = useRef(null),
    pair = useRef(pendingPair),
    loading = useRef(false)
  const invalidated = useRef(false)
  const notify = useCallback((msg) => {
    say({ msg, route: navigation.currentRoute() })
    clearTimeout(clock.current)
    clock.current = setTimeout(() => say(''), 3600)
  }, [])
  async function refresh() {
    const id = ++generation.current
    wait(true)
    loading.current = true
    try {
      const value = await api('mobile/home')
      if (id !== generation.current) return
      const receivedAt = Date.now()
      const previous = current.current?.user
      if (
        previous &&
        ['username', 'employeeId', 'role', 'department'].some((k) => previous[k] !== value.user[k])
      ) {
        navigation.reset()
        notify('账号或权限有变化，已返回今日')
      }
      current.current = { ...value, receivedAt }
      set(current.current)
      mark(receivedAt)
      down(false)
      fail('')
      return current.current
    } catch (e) {
      if (id === generation.current && e.status !== 401) {
        down(true)
        if (!current.current) fail(e.message)
      }
      throw e
    } finally {
      if (id === generation.current) {
        loading.current = false
        wait(false)
        if (invalidated.current) {
          invalidated.current = false
          recheck()
        }
      }
    }
  }
  async function start() {
    fail('')
    wait(true)
    try {
      if (pair.current) {
        await api('mobile/pair', { code: pair.current })
        pair.current = ''
      }
      const next = await api('info')
      setInfo({ ...next, expiresAt: next.trial ? Date.now() + next.remainingMs : undefined })
      await refresh()
    } catch (e) {
      if (e.status !== 401) fail(e.message)
    } finally {
      wait(false)
    }
  }
  useEffect(() => {
    function end() {
      generation.current++
      if (current.current) navigation.reset()
      current.current = null
      loading.current = false
      invalidated.current = false
      set(null)
      wait(false)
      mark(0)
      say('')
      fail('')
      help(false)
    }
    window.addEventListener('signedout', end)
    const disconnected = () => down(true)
    window.addEventListener('offline', disconnected)
    start()
    return () => {
      window.removeEventListener('signedout', end)
      window.removeEventListener('offline', disconnected)
      clearTimeout(clock.current)
    }
  }, [])
  useEffect(() => {
    document.title = (data ? titles[page] : '登录') + ' · 青禾人事'
  }, [page, Boolean(data)])
  useEffect(() => {
    if (!info?.trial) return
    function stop() {
      clearSession()
      setInfo(null)
      fail('同网演示已结束。如需继续，请在电脑上重新开启演示并扫码。')
    }
    const timer = setTimeout(stop, Math.max(0, info.expiresAt - Date.now()))
    const expire = () => {
      if (Date.now() >= info.expiresAt) stop()
    }
    window.addEventListener('qh-trial-ended', stop)
    window.addEventListener('pageshow', expire)
    document.addEventListener('visibilitychange', expire)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('qh-trial-ended', stop)
      window.removeEventListener('pageshow', expire)
      document.removeEventListener('visibilitychange', expire)
    }
  }, [info])
  const recheck = useLive(
    Boolean(data),
    async () => {
      if (!current.current) return
      if (loading.current) {
        invalidated.current = true
        return
      }
      const previous = current.current
      try {
        const { revision, date, identity } = await api('check?page=' + encodeURIComponent('手机工作台'))
        if (loading.current) {
          invalidated.current = true
          return
        }
        if (previous !== current.current) return
        if (
          revision !== previous.revision ||
          date !== previous.today ||
          offline ||
          Date.now() - previous.receivedAt >= 60000 ||
          ['role', 'department', 'employeeId'].some((k) => previous.user[k] !== identity[k])
        )
          await refresh()
        else {
          down(false)
          mark(Date.now())
        }
      } catch (e) {
        if (current.current && e.status !== 401) down(true)
      }
    },
    20000,
  )
  if (!data) {
    if (showHelp)
      return (
        <main className="md-guest">
          <Install back={() => help(false)} />
        </main>
      )
    return (
      <MobileLogin
        {...{ api, info, error, refresh, retry: start }}
        install={androidApp ? undefined : () => help(true)}
      />
    )
  }
  const props = {
    ...navigation,
    data: { ...data, ...info },
    api,
    refresh,
    notify,
    offline,
    syncing,
    lastSync,
    title: titles[page],
    install: androidApp ? undefined : () => go('install'),
  }
  if (page === 'today') props.assistant = <AgentEntry mobile data={props.data} startChat={() => go('chat')} />
  if (page === 'chat')
    return (
      <>
        <Boundary key={page + stamp}>
          <Suspense
            fallback={
              <p role="status" className="md-wait">
                正在打开对话…
              </p>
            }
          >
            <AgentPage
              {...props}
              mobile
              desktopAllowed={!androidApp}
              close={() => navigation.replace('today')}
              go={(to, p) => navigation.replace(to, p)}
            />
          </Suspense>
        </Boundary>
        <Expiry trial={info?.trial} notify={notify} />
      </>
    )
  const View =
    page === 'today'
      ? Today
      : page === 'services'
        ? QuickServices
        : page === 'install'
          ? Install
          : ['materials', 'expenses', 'piecework'].includes(page)
            ? Collection
            : Details
  return (
    <>
      <MobileShell {...props}>
        <Boundary key={page + stamp}>
          <Suspense
            fallback={
              <p role="status" className="md-wait">
                正在打开…
              </p>
            }
          >
            <View {...props} />
          </Suspense>
        </Boundary>
      </MobileShell>
      <Expiry trial={info?.trial} notify={notify} />
      {toast && toast.route === stamp && (
        <div className="md-toast" role="status">
          {toast.msg}
        </div>
      )}
    </>
  )
}
createRoot(document.getElementById('root')).render(
  <Boundary>
    <App />
  </Boundary>,
)
