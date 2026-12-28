// Same SQLite fixture and authenticated HTTP path for both projections. No existing files are opened.
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { populate } from '../bench/fixture.mjs'
import { createApp } from '../server/index.js'
import { connect } from '../server/db.js'
assert.equal(process.env.QH_STAGE, '1')
const dir = mkdtempSync(join(tmpdir(), 'qh-att-load-')),
  password = randomUUID(),
  db = connect(join(dir, 'test.sqlite'), false, password)
const app = createApp(db)
const { today } = populate(db)
const server = app.listen(0, '127.0.0.1')
try {
  await once(server, 'listening')
  const root = 'http://127.0.0.1:' + server.address().port + '/api/'
  const login = await fetch(root + 'login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password }),
  })
  assert.ok(login.ok)
  const headers = { cookie: login.headers.get('set-cookie').split(';')[0], 'Accept-Encoding': 'gzip' }
  for (const mode of ['legacy', 'day', 'week', 'month', 'detail', 'swap']) {
    const params = new URLSearchParams({
      page: ['week', 'swap'].includes(mode) ? '排班管理' : '考勤管理',
      month: today.slice(0, 7),
    })
    if (mode !== 'legacy') {
      params.set('compact', '1')
      params.set('range', mode + ':' + today + (mode === 'detail' ? ':e52' : ''))
    }
    const times = []
    let result
    for (let i = 0; i <= 20; i++) {
      const t = performance.now()
      const r = await fetch(root + 'workspace?' + params, { headers })
      const bytes = await r.arrayBuffer()
      if (i) times.push(performance.now() - t)
      assert.equal(r.status, 200)
      if (!i) {
        const d = JSON.parse(Buffer.from(bytes).toString())
        result = {
          mode,
          rows: d.attendance.length,
          totals: d.attendanceTotals?.length || 0,
          bytes: bytes.byteLength,
          gzip: Number(r.headers.get('content-length')),
        }
        assert.equal(d.employees.length, 500)
        assert.equal(r.headers.get('content-encoding'), 'gzip')
        if (mode === 'day') assert.equal(result.rows, 500)
        if (mode === 'week') assert.ok(result.rows <= 3500)
        if (mode === 'month') assert.ok(result.totals === 500 && !result.rows)
        if (mode === 'detail' || mode === 'swap') assert.ok(result.rows <= 31)
      }
    }
    times.sort((a, b) => a - b)
    console.log(JSON.stringify({ ...result, p50: +times[9].toFixed(2), p95: +times[18].toFixed(2) }))
  }
} finally {
  await new Promise((resolve) => server.close(resolve))
  db.close()
  rmSync(dir, { recursive: true, force: true })
}
