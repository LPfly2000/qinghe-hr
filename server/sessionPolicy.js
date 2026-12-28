import { createHmac } from 'node:crypto'
import { ensure, now } from './db.js'
export function sessionPolicySchema(db, exec) {
  if (!db.all('PRAGMA table_info(sessions)').some((x) => x.name === 'lastActivity'))
    exec('ALTER TABLE sessions ADD COLUMN lastActivity INTEGER NOT NULL DEFAULT 0')
  db.run('UPDATE sessions SET lastActivity=? WHERE lastActivity=0', Date.now())
  exec(`CREATE TABLE IF NOT EXISTS session_policy(
  id INTEGER PRIMARY KEY CHECK(id=1),version INTEGER NOT NULL,idleMinutes INTEGER NOT NULL,
  maxDevices INTEGER NOT NULL,updatedAt TEXT,actor TEXT);
  INSERT OR IGNORE INTO session_policy(id,version,idleMinutes,maxDevices) VALUES(1,1,30,0);
  CREATE INDEX IF NOT EXISTS sessions_inactive ON sessions(lastActivity)`)
}
export const readSessionPolicy = (db) =>
  db.one('SELECT version,idleMinutes,maxDevices,updatedAt,actor FROM session_policy WHERE id=1')
export function purgeSessions(db, stamp = Date.now(), policy = readSessionPolicy(db)) {
  db.run(
    'DELETE FROM sessions WHERE expires<=? OR lastActivity<=?',
    stamp,
    stamp - policy.idleMinutes * 60000,
  )
}
export function limitDevices(db, username, max) {
  if (!max) return
  const count = db.run(
    'DELETE FROM sessions WHERE username=? AND rowid NOT IN (SELECT rowid FROM sessions WHERE username=? ORDER BY rowid DESC LIMIT ?)',
    username,
    username,
    max,
  ).changes
  if (count) db.log(username, '超出登录设备上限', count + ' 个旧会话已退出')
}
// A browser poll alone must never renew an unattended session.
export function validateSession(db, req, res) {
  const { user, token } = req
  const stamp = Date.now(),
    lifetime = user.idleMinutes * 60000
  if (user.lastActivity + lifetime <= stamp) {
    db.run('DELETE FROM sessions WHERE token=?', token)
    ensure(false, '超过空闲时间，已退出登录', 401)
  }
  const explicit = req.method === 'POST' && req.path === '/api/sessions/continue'
  if (
    req.get('x-qh-context') === user.context &&
    (explicit || (req.get('x-qh-activity') === '1' && stamp - user.lastActivity >= 15000))
  ) {
    db.run('UPDATE sessions SET lastActivity=? WHERE token=?', stamp, token)
    user.lastActivity = stamp
  }
  res.set('X-QH-Idle', String(Math.max(0, Math.floor((user.lastActivity + lifetime - stamp) / 1000))))
  delete user.lastActivity
  delete user.idleMinutes
}
function preview(db, req, write) {
  const { user, body, token } = req
  ensure(user.role === 'admin', '仅管理员可修改登录策略', 403)
  const previous = readSessionPolicy(db),
    { version, idleMinutes, maxDevices } = body
  ensure(version === previous.version, '策略已被其他管理员修改，请重新核对', 409)
  ensure(
    [5, 10, 15, 30, 60, 120, 240].includes(idleMinutes) && [0, 1, 2, 3, 5, 10].includes(maxDevices),
    '请选择有效的空闲时间和设备上限',
  )
  ensure(previous.idleMinutes !== idleMinutes || previous.maxDevices !== maxDevices, '登录策略未变化')
  const stamp = Date.now(),
    issuedAt = write ? body.issuedAt : stamp
  ensure(
    Number.isSafeInteger(issuedAt) && issuedAt <= stamp && stamp - issuedAt < 300000,
    '策略预览已过期，请重新预检',
    409,
  )
  // Clean expired sessions under the old policy first: expanding the duration
  // must not resurrect a login that was already beyond its deadline.
  purgeSessions(db, stamp, previous)
  const sessions = db.all(
    'SELECT sid,username,lastActivity,token=? AS current FROM sessions ORDER BY current DESC,rowid DESC',
    token,
  )
  const counts = new Map(),
    remove = [],
    affected = new Set()
  let idle = 0
  for (const s of sessions) {
    const kept = counts.get(s.username) || 0
    if (!s.current && (s.lastActivity + idleMinutes * 60000 <= stamp || (maxDevices && kept >= maxDevices))) {
      if (s.lastActivity + idleMinutes * 60000 <= stamp) idle++
      remove.push(s.sid)
      affected.add(s.username)
    } else counts.set(s.username, kept + 1)
  }
  const proof = createHmac('sha256', token)
    .update(JSON.stringify([issuedAt, version, idleMinutes, maxDevices, remove]))
    .digest('hex')
  if (!write)
    return { issuedAt, proof, active: sessions.length, removed: remove.length, idle, accounts: affected.size }
  ensure(body.confirmed === true && body.proof === proof, '受影响的会话已变化，请重新预检', 409)
  db.run('UPDATE sessions SET lastActivity=? WHERE token=?', stamp, token)
  if (remove.length)
    db.run('DELETE FROM sessions WHERE sid IN (SELECT value FROM json_each(?))', JSON.stringify(remove))
  db.run(
    'UPDATE session_policy SET version=version+1,idleMinutes=?,maxDevices=?,actor=?,updatedAt=? WHERE id=1',
    idleMinutes,
    maxDevices,
    user.name,
    now(),
  )
  db.log(
    user.username,
    '更新登录策略',
    [
      '空闲 ' + previous.idleMinutes + ' → ' + idleMinutes + ' 分钟',
      '会话上限 ' + (previous.maxDevices || '不限') + ' → ' + (maxDevices || '不限'),
      '退出 ' + remove.length + ' 个旧会话',
    ].join(' · '),
  )
  return { ok: true, removed: remove.length }
}
export function mountSessionPolicy(app, db, auth) {
  app.get('/api/session-policy', auth, (req, res) => {
    ensure(req.user.role === 'admin', '仅管理员可查看登录策略', 403)
    res.json(readSessionPolicy(db))
  })
  for (const [path, write] of [
    ['session-policy/preview', false],
    ['session-policy', true],
  ]) {
    app.post('/api/' + path, auth, (req, res) => {
      const result = db.transaction(() => preview(db, req, write))
      if (write) res.set('X-QH-Idle', String(req.body.idleMinutes * 60))
      res.json(result)
    })
  }
  app.post('/api/sessions/continue', auth, (_req, res) => res.json({ ok: true }))
}
