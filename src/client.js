import {randomId} from './identifier'
// Cookie authentication is complemented by a non-secret, per-login context.
// A form opened under A can never silently submit under B on a shared computer.
let context = ''
let expiryTimer
let generation = 0
const channel = 'BroadcastChannel' in window ? new BroadcastChannel('qinghe:identity') : null
const key = 'qh.session-changed'
function broadcast() {
  channel?.postMessage('changed')
  try {
    localStorage.setItem(key, randomId())
  } catch {
    /* Private browsing: the server-side context check remains mandatory. */
  }
}
export function clearSession(announce = false) {
  clearTimeout(expiryTimer)
  clearTimeout(warningTimer)
  deadline = activity = 0
  context = ''
  generation++
  window.dispatchEvent(new Event('signedout'))
  if (announce) broadcast()
}
function onElsewhere() {
  if (context) clearSession()
}
channel?.addEventListener('message', onElsewhere)
window.addEventListener('storage', (e) => {
  if (e.key === key) onElsewhere()
})
let deadline = 0,
  absolute = false,
  warningTimer,
  activity = 0,
  absoluteDismissed = false
let notice = ''
export const loginNotice = () => notice
export function sessionWindow() {
  const remaining = deadline - Date.now()
  return remaining <= 61000 && remaining > 0 && (!absolute || !absoluteDismissed)
    ? { seconds: Math.ceil(remaining / 1000), absolute }
    : null
}
function signal() {
  window.dispatchEvent(new Event('qh-expiring'))
}
export function dismissNearLimit() {
  if (absolute) {
    absoluteDismissed = true
    signal()
  }
}
function markActivity(e) {
  if (e.isTrusted && context && !document.hidden && !sessionWindow()) activity = Date.now()
}
for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart', 'input'])
  window.addEventListener(type, markActivity, { capture: true, passive: true })
function expired() {
  if (context && deadline && Date.now() >= deadline) {
    notice = absolute ? '登录已满 8 小时，请重新登录。' : '登录空闲超时，请重新登录。'
    clearSession()
  }
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) expired()
})
window.addEventListener('pageshow', expired)
function bind(next, ttl, idle) {
  if (next !== context) {
    notice = ''
    absoluteDismissed = false
    activity = 0
  }
  const wasNear = sessionWindow()
  context = next
  clearTimeout(expiryTimer)
  clearTimeout(warningTimer)
  if (ttl > 0) {
    absolute = idle == null || !Number.isFinite(idle) || ttl <= idle
    const left = Math.min(2147483647, Math.max(0, absolute ? ttl : idle) * 1000)
    deadline = Date.now() + left
    if (left > 60000) warningTimer = setTimeout(signal, left - 60000)
    expiryTimer = setTimeout(expired, left + 5)
    if (wasNear || left <= 60000) signal()
  }
}
export class ApiError extends Error {
  constructor(message, status, body) {
    super(message)
    this.status = status
    this.body = body
  }
}
export async function api(path, body, { signal, attachment = false } = {}) {
  const post = body !== undefined
  const headers = {}
  const login = path === 'login'
  const guest = login || path === 'info' || path === 'activate' || path === 'mobile/pair'
  if (context && !guest) headers['X-QH-Context'] = context
  if (context && !guest && activity && Date.now() - activity < 45000 && !sessionWindow()) {
    headers['X-QH-Activity'] = '1'
    activity = 0
  }
  if (post) headers['Content-Type'] = 'application/json'
  if (post && !guest && !context) throw new ApiError('登录已变化，请重新登录', 401)
  const version = generation
  let res
  try {
    res = await fetch('/api/' + path, {
      method: post ? 'POST' : 'GET',
      headers,
      body: post ? JSON.stringify(body) : undefined,
      cache: 'no-store',
      signal,
    })
  } catch (err) {
    if (err.name === 'AbortError') throw err
    throw new ApiError(
      post ? '连接中断，操作结果未知。请刷新核对后再试。' : '连接失败，请检查网络后重试。',
      0,
    )
  }
  const result = await (attachment && res.ok ? res.blob() : res.json()).catch(() => null)
  if (version !== generation) throw new ApiError('登录已变化，请重新登录', 401)
  if (!res.ok || !result) {
    if (res.status === 401 && !guest) {
      if (context) notice = result?.error || '登录已过期，请重新登录。'
      clearSession()
    }
    throw new ApiError(result?.error || '服务暂时不可用，请稍后重试', res.status, result)
  }
  const next = res.headers.get('X-QH-Context')
  if (!guest && context && next !== context) {
    clearSession()
    throw new ApiError('会话已变化，请重新登录', 401)
  }
  if (next)
    bind(
      next,
      Number(res.headers.get('X-QH-TTL')),
      res.headers.has('X-QH-Idle') ? Number(res.headers.get('X-QH-Idle')) : null,
    )
  if (login) broadcast()
  if (path === 'logout') clearSession(true)
  return result
}

// Mobile requests and conversational actions have a bounded wait. A timed-out
// write still requires an explicit status check and is never auto-replayed.
export async function timedApi(path,body,options={}){
  const ctrl=new AbortController()
  const cancel=()=>ctrl.abort()
  if(options.signal?.aborted)cancel()
  else options.signal?.addEventListener('abort',cancel,{once:true})
  const timeout=setTimeout(()=>ctrl.abort(),options.attachment?60000:35000)
  try{return await api(path,body,{...options,signal:ctrl.signal})}
  catch(error){
    if(!options.signal?.aborted && ctrl.signal.aborted)throw new ApiError(body?'响应超时，请核对提交结果再操作。':'连接超时，请检查网络。',0)
    throw error
  }finally{clearTimeout(timeout);options.signal?.removeEventListener('abort',cancel)}
}
