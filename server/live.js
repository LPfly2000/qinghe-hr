import { ensure, now } from './db.js'

// Send a data-free invalidation, never a business record or session ID. A normal,
// identity-bound GET still checks the page's permissions and returns the new data.
export function mountLive(app, db, auth) {
  const clients = new Set()
  let timer, revision, lastPulse, inboxEpoch
  function drop(c) {
    clients.delete(c)
    if (!clients.size) {
      clearInterval(timer)
      timer = null
    }
  }
  function close(c) {
    drop(c)
    c.res.end()
  }
  app.locals.endLive = () => {
    for (const client of clients) close(client)
  }
  app.locals.endTrialLive = (trial) => {
    for (const client of clients)
      if (client.trial === trial) {
        client.res.write('event: trial-ended\ndata: closed\n\n')
        close(client)
      }
  }
  function tick() {
    const current = db.pageRevision()
    const t = Date.now()
    const pulse = t - lastPulse >= 15000
    const changed = current !== revision
    if (!pulse && !changed && inboxEpoch === db.inboxRevision()) return
    inboxEpoch = db.inboxRevision()
    if (pulse) lastPulse = t
    revision = current
    // Revalidate without treating the heartbeat as account activity.
    const day = now().slice(0, 10)
    for (const client of clients) {
      const { res, token } = client
      if (res.destroyed || res.writableEnded) {
        drop(client)
        continue
      }
      const inbox = db.inboxRevision(client.employeeId)
      const notify = changed || inbox !== client.inbox
      if (!notify && !pulse) continue
      client.inbox = inbox
      if (
        pulse &&
        !db.one(
          `SELECT 1 AS ok FROM sessions s JOIN accounts a ON a.username=s.username
        JOIN employees e ON e.id=a.employeeId JOIN session_policy p ON p.id=1
        WHERE s.token=? AND s.expires>? AND s.lastActivity+p.idleMinutes*60000>?
        AND a.disabled=0 AND e.status<>'离职' AND e.hireDate<=?`,
          token,
          t,
          t,
          day,
        )
      ) {
        res.write('data: recheck\n\n')
        close(client)
        continue
      }
      if (!res.write(notify ? 'data: changed\n\n' : ': pulse\n\n')) close(client)
    }
  }
  app.get('/api/live', auth, (req, res) => {
    ensure(req.method === 'GET' && req.get('accept')?.includes('text/event-stream'), '请使用事件流连接', 406)
    ensure(['same-origin', 'none', undefined].includes(req.get('sec-fetch-site')), '请从当前服务连接', 403)
    ensure(Object.keys(req.query).length === 0, '事件连接无需参数')
    if (clients.size >= 1200 || Array.from(clients).filter((c) => c.token === req.token).length >= 3) {
      // HTTP/1.1 needs room for normal requests. More tabs use /check polling.
      return res.status(204).end()
    }
    res.set({
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Accel-Buffering': 'no',
    })
    res.flushHeaders()
    res.write('retry: 5000\ndata: ready\n\n')
    const employeeId = req.user.employeeId
    const client = {
      res,
      token: req.token,
      trial: req.trial,
      employeeId,
      inbox: db.inboxRevision(employeeId),
    }
    clients.add(client)
    res.once('close', () => drop(client))
    if (!timer) {
      revision = db.pageRevision()
      inboxEpoch = db.inboxRevision()
      lastPulse = Date.now()
      timer = setInterval(() => {
        try {
          tick()
        } catch {
          app.locals.endLive()
        }
      }, 650)
      timer.unref()
    }
  })
}
