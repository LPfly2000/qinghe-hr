import { connect } from '../server/db.js'
import { createApp } from '../server/index.js'
import { snapshot } from '../server/backup.js'
import { populate } from './fixture.mjs'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { monitorEventLoopDelay } from 'node:perf_hooks'
if (!process.send) throw new Error('请用 node bench/run.mjs 启动')
const source = join(process.argv[2], 'bench.db'),
  copy = source + '.snapshot'
const password = randomUUID()
const db = connect(source, false, password)
const app = createApp(db)
const { today, begin, end } = populate(db)
const tables = [
  'employees',
  'attendance',
  'payroll',
  'reviews',
  'requests',
  'extensions',
  'logs',
  'candidates',
]
function totals(d) {
  return {
    ...Object.fromEntries(tables.map((t) => [t, d.one('SELECT count(*) n FROM ' + t).n])),
    ...d.one('SELECT SUM(total) wages FROM payroll'),
  }
}
const queries = {
  month: [
    'SELECT * FROM attendance WHERE date BETWEEN ? AND ? ORDER BY date DESC,rowid DESC',
    end.slice(0, 7) + '-01',
    end,
  ],
  lastChecks: [
    'SELECT * FROM attendance WHERE employeeId=? AND date BETWEEN ? AND ? ORDER BY date DESC',
    'e52',
    begin,
    end,
  ],
  extensionScan: ['SELECT * FROM extensions ORDER BY rowid DESC'],
  extensionOwner: ['SELECT * FROM extensions WHERE employeeId=? ORDER BY rowid DESC', 'e52'],
  reviews: ['SELECT * FROM reviews ORDER BY rowid DESC'],
  payroll: ['SELECT * FROM payroll ORDER BY month DESC,rowid DESC'],
  requests: ['SELECT * FROM requests ORDER BY createdAt DESC,rowid DESC'],
  logs: ['SELECT * FROM logs ORDER BY rowid DESC LIMIT 1000'],
}
const round = (x) => Math.round(x * 100) / 100
function report() {
  return Object.fromEntries(
    Object.entries(queries).map(([name, [sql, ...args]]) => {
      const plan = db.all('EXPLAIN QUERY PLAN ' + sql, ...args).map((x) => x.detail)
      const times = []
      for (let i = 0; i < 7; i++) {
        let t = performance.now()
        db.all(sql, ...args)
        times.push(round(performance.now() - t))
      }
      return [name, { median: times.sort((a, b) => a - b)[3], plan }]
    }),
  )
}
const stats = totals(db)
const server = app.listen(0, '127.0.0.1')
await once(server, 'listening')
const query = report()
const delay = monitorEventLoopDelay({ resolution: 10 })
delay.enable()
process.send({ port: server.address().port, password, today, begin, end, stats, query })
process.once('message', async () => {
  delay.disable()
  const perf = {
    peakRSSKiB: process.resourceUsage().maxRSS,
    loopP95: round(delay.percentile(95) / 1e6),
    loopMax: round(delay.max / 1e6),
  }
  const start = performance.now()
  await snapshot(source, copy)
  const saved = performance.now()
  const recovered = connect(copy, false)
  try {
    assert.deepEqual(totals(recovered), totals(db))
    assert.equal(recovered.one('SELECT COUNT(*) n FROM sessions').n, 0)
    assert.equal(recovered.one('SELECT COUNT(*) n FROM integration_keys WHERE revoked=0').n, 0)
    assert.equal(recovered.one('PRAGMA integrity_check').integrity_check, 'ok')
    assert(!recovered.one('PRAGMA foreign_key_check'))
    const restored = createApp(recovered).listen(0, '127.0.0.1')
    await once(restored, 'listening')
    try {
      const url = 'http://127.0.0.1:' + restored.address().port
      const login = await fetch(url + '/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'staff', password }),
      })
      assert.equal(login.status, 200)
      const response = await fetch(url + '/api/state?month=' + today.slice(0, 7), {
        headers: { cookie: login.headers.get('set-cookie').split(';')[0] },
      })
      assert.equal(response.status, 200)
      assert.equal((await response.json()).employees.length, 1)
    } finally {
      restored.close()
    }
    process.send({
      perf,
      backup: {
        size: statSync(copy).size,
        snapshotMs: round(saved - start),
        recoverAndVerifyMs: round(performance.now() - saved),
      },
    })
  } finally {
    recovered.close()
    server.close()
    db.close()
  }
})
