import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import test from 'node:test'
import assert from 'node:assert/strict'
import { day, now, connect } from './db.js'
import { createApp } from './index.js'
import { snapshot } from './backup.js'
import { subscribe } from './integrationEvents.js'

function issue(db, id, scopes) {
  const token = 'qh_' + id.padEnd(43, 'x')
  db.put('integration_keys', {
    id,
    name: '测试',
    username: 'admin',
    prefix: token.slice(0, 11),
    scopes: JSON.stringify(scopes),
    expires: day(now().slice(0, 10), 7),
    createdAt: now(),
    digest: createHash('sha256').update(token).digest('hex'),
  })
  subscribe(db, id, scopes)
  return token
}
async function serve(db, run) {
  const server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  try {
    await run(async (token, path = '/events?resource=employees', status = 200) => {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1' + path, {
        headers: { Authorization: 'Bearer ' + token },
      })
      const payload = await response.json()
      assert.equal(response.status, status, payload.error)
      return payload
    })
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}
function isolated(t) {
  const dir = mkdtempSync(join(tmpdir(), 'integration-migrate-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
test('新企业启用事件、重启保留回执，备份恢复前撤销全部密钥并抹去订阅', async (t) => {
  const dir = isolated(t),
    path = join(dir, 'empty.sqlite'),
    target = join(dir, 'backup.sqlite')
  let db = connect(path, false, 'Isolated-Test-2026!')
  let token, receipt
  try {
    await serve(db, async (call) => {
      assert.equal(db.one('SELECT COUNT(*) n FROM integration_events').n, 0)
      token = issue(db, 'one', ['events:employees'])
      db.run("UPDATE employees SET position='新岗位' WHERE id='e1'")
      receipt = (await call(token)).receipt
      assert.ok(receipt)
    })
  } finally {
    db.close()
  }
  db = connect(path, false)
  try {
    await serve(db, async (call) => {
      assert.equal((await call(token)).receipt, receipt)
      await snapshot(path, target)
      assert.equal((await call(token)).receipt, receipt)
    })
  } finally {
    db.close()
  }
  const backup = connect(target, false)
  try {
    await serve(backup, async (call) => {
      assert.equal(backup.one('SELECT COUNT(*) n FROM integration_subscriptions').n, 0)
      await call(token, undefined, 401)
      const fresh = issue(backup, 'two', ['events:employees'])
      assert.deepEqual((await call(fresh, '/events?resource=employees&after=0')).data, [])
    })
  } finally {
    backup.close()
  }
})
test('旧版密钥与 18 个月考勤原地升级，既不回填也不扩大授权，二次启动不重复注册', async (t) => {
  const dir = isolated(t),
    path = join(dir, 'legacy.sqlite')
  let db = connect(path, true)
  let token
  try {
    createApp(db)
    token = issue(db, 'legacy', ['employees:read', 'changes:read'])
    // Recreate a pre-event installation with valid keys and business history.
    for (const { name } of db.all(
      "SELECT name FROM sqlite_master WHERE type='trigger' AND (name GLOB 'qhe_*' OR name GLOB 'integration_*')",
    ))
      db.run('DROP TRIGGER ' + name)
    for (const table of ['integration_subscriptions', 'integration_events', 'integration_topics'])
      db.run('DROP TABLE ' + table)
    db.run(`WITH RECURSIVE days(n) AS(VALUES(0) UNION ALL SELECT n+1 FROM days WHERE n<547)
 INSERT INTO attendance(id,employeeId,date,shiftId,status)
 SELECT 'old-'||id||'-'||n,id,date('2100-01-01','+'||n||' days'),'day','' FROM employees CROSS JOIN days`)
  } finally {
    db.close()
  }
  db = connect(path, true)
  try {
    createApp(db)
    await serve(db, async (call) => {
      assert.equal(db.one("SELECT COUNT(*) n FROM attendance WHERE id LIKE 'old-%'").n, 126 * 548)
      assert.equal(db.one('SELECT COUNT(*) n FROM integration_events').n, 0)
      assert.equal((await call(token, '/employees')).total, 126)
      await call(token, undefined, 403)
      issue(db, 'event', ['events:attendance'])
      db.run("UPDATE attendance SET actualBreakMinutes=45 WHERE id='old-e12-7'")
      assert.equal(db.one('SELECT COUNT(*) n FROM integration_events').n, 1)
      assert.deepEqual(db.all('PRAGMA foreign_key_check'), [])
    })
  } finally {
    db.close()
  }
})
