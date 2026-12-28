import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  mkdtempSync,
  mkdirSync,
  rmSync,
  readdirSync,
  statSync,
  readFileSync,
  writeFileSync,
  symlinkSync,
  linkSync,
  renameSync,
  unlinkSync,
  chmodSync,
} from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { rehearse, drillInfo, assertDrillPath } from './storage.js'
import { createApp } from './index.js'
import { connect } from './db.js'
async function fixture(t, memory = false, demo = true) {
  const dir = mkdtempSync(join(tmpdir(), 'qh-storage-test-'))
  const root = join(dir, 'snapshots')
  const db = connect(memory ? ':memory:' : join(dir, 'source.db'), demo, 'temporary-test-password')
  const previous = process.env.QH_BACKUP_DIR
  process.env.QH_BACKUP_DIR = root
  let app
  try {
    app = createApp(db)
  } finally {
    if (previous === undefined) delete process.env.QH_BACKUP_DIR
    else process.env.QH_BACKUP_DIR = previous
  }
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  const cookies = {}
  const origin = 'http://127.0.0.1:' + server.address().port
  const call = async (path = '', body, status = 200, role = 'admin') => {
    if (role && !cookies[role]) {
      const login = await fetch(origin + '/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: role, password: demo ? 'Qinghe2026!' : 'temporary-test-password' }),
      })
      assert.equal(login.status, 200)
      cookies[role] = {
        cookie: login.headers.get('set-cookie').split(';')[0],
        'X-QH-Context': login.headers.get('x-qh-context'),
      }
    }
    const res = await fetch(origin + '/api/storage' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'Content-Type': 'application/json', origin, ...cookies[role] },
      body: JSON.stringify(body),
    })
    const raw = await res.text()
    assert.equal(res.status, status, raw.slice(0, 200))
    assert(!raw.includes(dir))
    return status === 401 ? null : JSON.parse(raw)
  }
  const file = (name) => join(root, readdirSync(root)[0], name)
  return { db, dir, root, call, file }
}
test('管理员专属，严格限定方法参数和备份编号', async (t) => {
  const { call } = await fixture(t)
  for (const role of ['staff', 'manager', '']) {
    for (const path of ['', '/check', '/snapshot', '/verify'])
      await call(path, path ? {} : undefined, role ? 403 : 401, role)
  }
  await call('?path=other', undefined, 400)
  await call('/snapshot', { path: '/tmp' }, 400)
  await call('/verify', { name: 'qh-' + '0'.repeat(14) + '-' + 'a'.repeat(32) + '.sqlite' }, 404)
  for (const name of ['../x', 'a.sqlite', '/tmp/file', 'file:xxx', null, ['xyz']])
    await call('/verify', { name }, 400)
})
test('备份、校验、重开新实例；副本清理身份信息，来源保留，写入有审计', async (t) => {
  const { call, file, db } = await fixture(t)
  db.run(
    "INSERT INTO integration_keys(id,name,username,digest,prefix,scopes,expires,createdAt) VALUES('old','demo','staff','test','fake','[]','2099-01-01','time')",
  )
  const info = await call()
  assert(info.logical > 0 && info.storage.free > 0 && info.sqlite && info.schema)
  assert.equal(info.journal, 'wal')
  assert.equal(info.rows.find((x) => x.key === 'employees').count, 126)
  assert.equal(info.backups.length, 0)
  await call('/check', {})
  await call('/check', {}, 429)
  const { name } = await call('/snapshot', {})
  await call('/snapshot', {}, 429)
  const target = file(name)
  assert.equal(statSync(target).mode & 0o777, 0o600)
  assert.equal(db.one('SELECT COUNT(*) n FROM sessions').n, 1)
  assert.equal(db.one('SELECT revoked FROM integration_keys').revoked, 0)
  const copy = new DatabaseSync(target, { readOnly: true })
  try {
    assert.equal(copy.prepare('SELECT COUNT(*) n FROM sessions').get().n, 0)
    assert.equal(copy.prepare('SELECT revoked FROM integration_keys').get().revoked, 1)
  } finally {
    copy.close()
  }
  await call('/verify', { name })
  const {
    backups: [first],
    lastCheck,
  } = await call()
  assert.equal(first.last.success, 1)
  assert.equal(lastCheck.success, 1)
  assert(first.available)
  assert.match(first.checksum, /^[0-9a-f]{64}$/)
  assert.equal(
    db.one("SELECT COUNT(*) n FROM logs WHERE action IN ('在线备份通过','备份校验通过','主库检查通过')").n,
    3,
  )
  const restored = await rehearse(target, first.checksum)
  const recovered = connect(restored, true)
  try {
    createApp(recovered)
    recovered.run("UPDATE employees SET name='变更副本' WHERE id='e1'")
    assert.notEqual(db.byId('employees', 'e1').name, '变更副本')
  } finally {
    recovered.close()
  }
  await assert.rejects(rehearse(target, '0'.repeat(64)))
})
test('替换副本内容即使字节长度相同也拒绝', async (t) => {
  const { call, file } = await fixture(t)
  const { name } = await call('/snapshot', {})
  const bytes = readFileSync(file(name))
  bytes[bytes.length - 4] ^= 1
  writeFileSync(file(name), bytes)
  await call('/verify', { name }, 409)
  assert.equal((await call()).backups[0].last.success, 0)
})
test('目录符号链接、宽权限、软硬链接和旁路文件均拒绝', async (t) => {
  const { root, call, dir } = await fixture(t)
  const elsewhere = join(dir, 'elsewhere')
  mkdirSync(elsewhere, { mode: 0o700 })
  symlinkSync(elsewhere, root)
  await call('/snapshot', {}, 409)
  assert.deepEqual(readdirSync(elsewhere), [])
  const more = await fixture(t)
  mkdirSync(more.root)
  chmodSync(more.root, 0o755)
  await more.call('/snapshot', {}, 409)
  const other = await fixture(t)
  const { name } = await other.call('/snapshot', {})
  const target = other.file(name)
  renameSync(target, target + '.other')
  symlinkSync(target + '.other', target)
  await other.call('/verify', { name }, 409)
  assert.equal((await other.call()).backups[0].available, false)
  unlinkSync(target)
  linkSync(target + '.other', target)
  assert.equal((await other.call()).backups[0].available, false)
  unlinkSync(target + '.other')
  writeFileSync(target + '-wal', 'bad')
  assert.equal((await other.call()).backups[0].available, false)
})
test('内存数据库仅提供分布信息', async (t) => {
  const { call } = await fixture(t, true)
  assert.equal((await call()).storage, null)
  await call('/check', {}, 409)
  await call('/snapshot', {}, 409)
})
test('备份数量达上限时不覆盖旧副本，来源库仍可读', async (t) => {
  const { call, root, db } = await fixture(t)
  const { createHash } = await import('node:crypto')
  const source = db.one('PRAGMA database_list').file
  const storage = join(root, createHash('sha256').update(source).digest('hex').slice(0, 24))
  mkdirSync(storage, { recursive: true, mode: 0o700 })
  for (let i = 0; i < 30; i++)
    writeFileSync(join(storage, 'qh-20261201000000-' + String(i).padStart(32, '0') + '.sqlite'), 'reserved', {
      mode: 0o600,
    })
  await call('/snapshot', {}, 409)
  assert.equal(readdirSync(storage).length, 30)
  const { health } = await call()
  assert.equal(health.capacity.count, 30)
  assert.equal(health.capacity.used, 30 * 8)
  assert.ok(health.alerts.some((x) => x.includes('上限')))
  assert.equal((await call()).backups.length, 0)
  assert.equal(db.one("SELECT COUNT(*) n FROM logs WHERE action='在线备份失败'").n, 1)
})

if (process.env.QH_STORAGE_LOAD === '1')
  test('500 人在线备份期间写入事务并恢复到新实例', async (t) => {
    const { populate } = await import('../bench/fixture.mjs')
    const { call, db, file } = await fixture(t, false, false)
    const { begin, end } = populate(db)
    await call()
    const start = performance.now()
    const job = call('/snapshot', {})
    for (let i = 0; i < 10; i++) {
      await new Promise((resolve) => setTimeout(resolve, 12))
      db.transaction(() => {
        for (let j = 0; j < 25; j++) db.log('bench', 'during-snapshot', 'batch-' + i)
      })
      await call()
    }
    const { name } = await job
    const saved = performance.now()
    await call('/verify', { name })
    const checked = performance.now()
    const {
      backups: [{ checksum, size }],
    } = await call()
    const target = await rehearse(file(name), checksum)
    const recovered = connect(target, false)
    try {
      createApp(recovered)
      const groups = recovered.all(
        "SELECT count(*) n FROM logs WHERE action='during-snapshot' GROUP BY detail",
      )
      for (const group of groups) assert.equal(group.n, 25)
      assert.equal(db.one("SELECT count(*) n FROM logs WHERE action='during-snapshot'").n, 250)
      assert.equal(
        recovered.one('SELECT count(*) n FROM attendance').n,
        500 * ((Date.parse(end) - Date.parse(begin)) / 86400000 + 1),
      )
      assert.equal(recovered.one('SELECT SUM(total) n FROM payroll').n, 117000000)
      t.diagnostic(
        JSON.stringify({
          size,
          backupMs: Math.round(saved - start),
          checkMs: Math.round(checked - saved),
          drillMs: Math.round(performance.now() - checked),
          committedBatches: groups.length,
        }),
      )
    } finally {
      recovered.close()
    }
  })

test('核验清单只包含当前可信的本地副本，属性变更和校验失败后停止导出', async (t) => {
  const { db, call, file } = await fixture(t)
  await call('/manifest', {}, 403, 'staff')
  await call('/manifest', {}, 403, 'manager')
  await call('/manifest', { path: 'x' }, 400)
  await call('/manifest', {}, 409)
  const { health } = await call()
  assert.equal(health.lastTrusted, null)
  assert.equal(health.capacity.count, 0)
  assert.ok(health.capacity.free > 0)
  const { name } = await call('/snapshot', {})
  const current = await call()
  assert.equal(current.health.capacity.count, 1)
  assert.equal(current.health.capacity.used, current.backups[0].size)
  assert.equal(current.health.lastTrusted, current.backups[0].createdAt)
  assert.equal(current.health.alerts.length, 0)
  const list = await call('/manifest', {})
  assert.deepEqual(Object.keys(list).sort(), ['copies', 'format', 'generatedAt', 'mode', 'timezone'])
  assert.deepEqual(Object.keys(list.copies[0]).sort(), ['createdAt', 'name', 'sha256', 'size', 'verifiedAt'])
  assert.equal(list.copies[0].sha256, current.backups[0].checksum)
  assert.doesNotMatch(JSON.stringify(list), /admin|employee|actor|username|password|staff/)
  db.run('DELETE FROM storage_proofs')
  assert.equal((await call()).health.lastTrusted, null)
  await call('/verify', { name })
  assert.ok((await call()).health.lastTrusted)
  const bytes = readFileSync(file(name))
  bytes[bytes.length - 1] ^= 1
  writeFileSync(file(name), bytes)
  assert.equal((await call()).health.lastTrusted, null)
  await call('/manifest', {}, 409)
})
test('演练标记随副本持久化，禁止误连正式库、签发密钥、外部调用和在线备份', async (t) => {
  const { db, call, file } = await fixture(t)
  const { name } = await call('/snapshot', {})
  const { copies } = await call('/manifest', {})
  const source = file(name),
    raw = readFileSync(source)
  assert.equal(drillInfo(db), null)
  assert.throws(() => assertDrillPath(db.one('PRAGMA database_list').file), /取消/)
  assert.throws(() => assertDrillPath(source), /取消/)
  const wrong = spawnSync(process.execPath, [join(import.meta.dirname, 'index.js')], {
    env: { ...process.env, QH_STAGE: '1', QH_DRILL: '1', QH_DB: source, QH_DEMO: '1', PORT: '0' },
    timeout: 4500,
    encoding: 'utf8',
  })
  assert.equal(wrong.status, 1)
  assert.match(wrong.stderr, /演练启动已取消/)
  const path = await rehearse(source, copies[0].sha256)
  assert.deepEqual(readFileSync(source), raw)
  assertDrillPath(path)
  const recovered = connect(path, true)
  const server = createApp(recovered).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port + '/api/'
  try {
    const { id } = drillInfo(recovered)
    assert.ok((await (await fetch(base + 'info')).json()).drill)
    const headers = { 'Content-Type': 'application/json' }
    const post = (path, data = {}) =>
      fetch(base + path, { method: 'POST', headers, body: JSON.stringify(data) })
    const login = await post('login', { username: 'admin', password: 'Qinghe2026!' })
    headers.cookie = login.headers.get('set-cookie').split(';')[0]
    assert.ok(headers.cookie.startsWith('qh_drill_' + id + '='))
    for (const route of ['workspace', 'state', 'storage']) {
      const result = await (await fetch(base + route, { headers })).json()
      assert.ok(result.drill)
      if (route === 'storage') assert.deepEqual(result.backups, [])
    }
    assert.equal((await post('keys')).status, 403)
    assert.equal((await fetch(base + 'v1/me')).status, 403)
    assert.equal((await post('storage/snapshot')).status, 403)
    assert.equal((await post('storage/verify', { name })).status, 403)
    assert.equal((await post('storage/manifest')).status, 409)
    assert.equal((await post('storage/check')).status, 200)
    const { snapshot } = await import('./backup.js')
    await assert.rejects(snapshot(path, path + '.copy'), /演练库/)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    recovered.close()
  }
  assertDrillPath(path)
})
