import { networkInterfaces } from 'node:os'
import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { ensure } from './db.js'

const random = () => randomBytes(24).toString('base64url')
const privateIP = (ip) => /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2[0-9]|3[01])\.)/.test(ip)
const loopback = (ip) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip)
function interfaces() {
  const seen = new Set()
  const result = []
  for (const [name, rows] of Object.entries(networkInterfaces())) {
    if (/^(?:utun|tun|tap|docker|veth|tailscale|wg|vmnet|vboxnet|virbr)/i.test(name)) continue
    for (const { family, internal, address } of rows || []) {
      if (internal || family !== 'IPv4' || !privateIP(address) || seen.has(address)) continue
      result.push({ name, address })
      seen.add(address)
    }
  }
  return result
}
function localConsole(req) {
  const port = req.socket.localPort
  return (
    !req.trial &&
    loopback(req.socket.remoteAddress) &&
    ['127.0.0.1:' + port, 'localhost:' + port, '[::1]:' + port].includes(req.get('host')) &&
    !['forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip'].some((h) =>
      req.get(h),
    )
  )
}

// A deployment must supply its own canonical HTTPS origin. Never turn an
// untrusted Host header into a QR code shown to an employee.
export function siteOrigin(value, demo, secure) {
  if (!value) return ''
  let site
  try {
    site = new URL(value)
  } catch {}
  ensure(
    !demo &&
      secure &&
      site?.protocol === 'https:' &&
      !site.username &&
      !site.password &&
      !site.search &&
      !site.hash &&
      site.pathname === '/' &&
      site.hostname !== 'localhost' &&
      !loopback(site.hostname) &&
      !site.hostname.startsWith('[') &&
      site.hostname !== '0.0.0.0',
    '手机正式入口需使用企业模式、Secure Cookie 和完整的 HTTPS 站点根地址',
  )
  return site.origin
}

// A separate socket is created only after an explicit local demo-admin action.
// It invokes the very same Express instance, transactions and SQLite connection.
// No port is exposed by default. Production and recovery copies cannot start it.
export function mountPairing(app, db, auth, options = {}) {
  const { available = interfaces, lifetime = 30 * 60000, testLoopback = false, site = '' } = options
  let active
  function dispose(item = active) {
    if (!item || active !== item) return
    active = undefined
    clearTimeout(item.timer)
    app.locals.endTrialLive?.(item)
    item.server.close()
    // Give an in-flight expiry notice a moment to flush on slow Wi-Fi.
    const drain = setTimeout(() => item.server.closeAllConnections(), 500)
    drain.unref()
    for (const token of item.sessions) db.run('DELETE FROM sessions WHERE token=?', token)
    item.sessions.clear()
    item.key = ''
    item.access = ''
  }
  app.locals.stopPairing = dispose

  function eligible(req) {
    return (
      db.demo &&
      !db.drill &&
      !site &&
      !process.env.QH_SECURE_COOKIE?.match(/^1$/) &&
      req.user.role === 'admin' &&
      localConsole(req)
    )
  }
  function state(req) {
    if (db.drill) return { mode: 'drill' }
    if (site) return { mode: 'hosted', url: site + '/mobile/' }
    if (!eligible(req)) return { mode: db.demo ? 'restricted' : 'local' }
    const result = { mode: 'demo', addresses: available() }
    if (active?.host) {
      result.trial = {
        address: active.address,
        expiresAt: active.expiresAt,
        remaining: Math.max(0, Math.floor((active.expiresAt - Date.now()) / 1000)),
        paired: !!active.access,
        ...(active.key ? { url: 'http://' + active.host + '/mobile/#pair=' + active.key } : {}),
      }
    }
    return result
  }

  // The public part is restricted to static app files and the one-time pairing
  // endpoint. Signed-in checks below bind demo sessions to this exact trial.
  app.use((req, res, next) => {
    const trial = req.trial
    if (!trial) return next()
    ensure(trial.isLive(), '同网演示已关闭', 403)
    const read = req.method === 'GET' || req.method === 'HEAD'
    if (
      read &&
      (req.path === '/mobile/' ||
        req.path === '/mobile' ||
        req.path.startsWith('/mobile/') ||
        req.path.startsWith('/assets/') ||
        req.path === '/icon.svg')
    )
      return next()
    const allowed = trial.access && req.headers.cookie?.split(/;\s*/).includes('qh_pair=' + trial.access)
    if (req.method === 'POST' && req.path === '/api/mobile/pair') {
      ensure(req.get('origin') === 'http://' + trial.host, '请用手机浏览器打开配对链接', 403)
      ensure(trial.key && req.body?.code === trial.key, '配对链接无效或已使用，请在工作台重新生成', 403)
      trial.key = ''
      trial.access = random()
      res.cookie('qh_pair', trial.access, {
        path: '/',
        sameSite: 'strict',
        httpOnly: true,
        maxAge: trial.expiresAt - Date.now(),
      })
      return res.json({ ok: true })
    }
    ensure(allowed, '请重新扫描工作台的手机端二维码', 403)
    if (!read) {
      ensure(
        req.method === 'POST' && req.get('origin') === 'http://' + trial.host,
        '请用当前手机页面操作',
        403,
      )
      if (req.path === '/api/login') {
        ensure(['staff', 'manager'].includes(req.body?.username), '同网体验仅限员工和主管演示账号', 403)
        const role = db.one('SELECT role FROM accounts WHERE username=?', req.body.username)?.role
        ensure(role === req.body.username, '演示账号角色已变化，请联系管理员', 403)
      }
    }
    ensure(
      !/^\/api\/(?:v1|activate|accounts?|keys|password|sessions(?!\/continue\/?$)|mobile\/link)/i.test(
        req.path,
      ),
      '同网演示不开放此操作',
      403,
    )
    next()
  })
  app.get('/api/mobile/link', auth, (req, res) => res.json(state(req)))
  app.post('/api/mobile/link', auth, async (req, res) => {
    ensure(eligible(req), '只能在本机管理员演示工作台开启临时连接', 403)
    ensure(
      req.get('origin') === 'http://' + req.get('host') && req.get('x-qh-context'),
      '请使用本机工作台操作',
      403,
    )
    const { action, address } = req.body
    if (action === 'stop') {
      dispose()
      return res.json(state(req))
    }
    ensure(action === 'open', '请指定连接方式')
    ensure(!active, '已有临时连接，请先关闭', 409)
    ensure(
      available().some((x) => x.address === address) &&
        (privateIP(address) || (testLoopback && address === '127.0.0.1')),
      '请选择当前设备的局域网地址',
    )
    const item = {
      address,
      key: random(),
      access: '',
      prefix: random(),
      sessions: new Set(),
      expiresAt: Date.now() + lifetime,
      isLive: () => item === active && item.expiresAt > Date.now(),
    }
    const listener = createServer((request, response) => {
      if (
        !item.isLive() ||
        request.headers.host !== item.host ||
        !request.url.startsWith('/') ||
        request.url.startsWith('//') ||
        !(privateIP(request.socket.remoteAddress) || (testLoopback && loopback(request.socket.remoteAddress)))
      ) {
        response.writeHead(403, { 'Cache-Control': 'no-store' }).end()
        return
      }
      request.trial = item
      app(request, response)
    })
    listener.maxConnections = 32
    listener.requestTimeout = 20000
    listener.headersTimeout = 10000
    listener.unref()
    item.server = listener
    active = item
    try {
      listener.listen(0, address)
      await once(listener, 'listening')
      ensure(item === active, '配对已取消', 409)
      item.host = address + ':' + listener.address().port
      item.timer = setTimeout(() => dispose(item), lifetime)
      item.timer.unref()
      listener.on('error', () => dispose(item))
      res.json(state(req))
    } catch (error) {
      dispose(item)
      ensure(false, '无法打开这个局域网地址，请检查网络或换一个地址重试', 409)
    }
  })
}
