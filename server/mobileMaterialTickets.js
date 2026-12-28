import { createHash, randomBytes } from 'node:crypto'
import { ensure } from './db.js'
import { filename } from '../shared/materials.js'

const ttl = 120_000,
  accountMax = 8,
  globalMax = 256
const fingerprint = (ticket) => createHash('sha256').update(ticket).digest('hex')
const identity = ({ username, employeeId, role, department }) =>
  JSON.stringify([username, employeeId, role, department])

// One process per company. Do not persist tickets, session identifiers or file bytes
// in a second store. Restart, logout and ending a LAN trial invalidate the handoff.
export function mountMobileMaterialTickets(app, auth, { site, checkSession }, { inspect, send }) {
  const live = new Map()
  function release(key) {
    clearTimeout(live.get(key)?.timer)
    live.delete(key)
  }
  function gate(req, res, next) {
    const origin = req.trial ? 'http://' + req.trial.host : site
    ensure(origin && req.get('origin') === origin, '请从已连接的企业站点或配对演示页面保存', 403)
    ensure(!req.originalUrl.includes('?'), '保存凭据只可放入请求正文')
    for (const [id, item] of live) if (item.until <= Date.now()) release(id)
    next()
  }
  app.post('/api/mobile/material-ticket', gate, auth, (req, res) => {
    const context = req.get('x-qh-context')
    ensure(context, '请从当前登录页面办理材料', 401)
    const v = inspect(req.user, req.body)
    const username = req.user.username
    let pending = 0
    for (const entry of live.values()) if (entry.username === username) pending++
    ensure(pending < accountMax && live.size < globalMax, '待保存的材料较多，请先完成保存或两分钟后再试', 429)
    const ticket = randomBytes(32).toString('base64url')
    const until = Math.min(Date.now() + ttl, req.trial?.expiresAt ?? Infinity)
    const key = fingerprint(ticket)
    live.set(key, {
      timer: setTimeout(release, Math.max(1, until - Date.now()), key).unref(),
      until,
      username,
      context,
      origin: req.get('origin'),
      session: req.token,
      owner: identity(req.user),
      target: { id: v.materialId, revisionId: v.id, version: req.body.version },
    })
    res.json({ ticket, name: filename(v), expiresAt: until })
  })

  app.post('/api/mobile/material-file', gate, (req, res) => {
    const { ticket } = req.body
    ensure(
      Object.keys(req.body).length === 1 && typeof ticket === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(ticket),
      '请重新选择要保存的文件',
    )
    const key = fingerprint(ticket)
    const item = live.get(key)
    ensure(item && item.until > Date.now(), '保存凭据已使用或过期，请重新发起下载', 410)
    ensure(
      item.origin === req.get('origin') &&
        item.session === req.token &&
        (!req.get('x-qh-context') || req.get('x-qh-context') === item.context),
      '请使用申请下载时的登录会话',
      403,
    )
    // No async gap: one matching redemption consumes the ticket, including if the
    // document subsequently fails revalidation. Other sessions cannot spend it.
    release(key)
    checkSession(req, res, item.context)
    res.removeHeader('X-QH-Context')
    ensure(item.owner === identity(req.user), '当前身份已有变化，请重新登录核对', 403)
    send(req.user, item.target, res)
  })
}
