import { fork } from 'node:child_process'
import { mkdtempSync, rmSync, statfsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { gzipSync } from 'node:zlib'
const volume = statfsSync(tmpdir())
assert(volume.bavail * volume.bsize > 512 * 1024 * 1024, '临时目录至少需要 512 MiB 可用空间')
const dir = mkdtempSync(join(tmpdir(), 'qh-500-'))
const child = fork(new URL('./worker.mjs', import.meta.url), [dir], { execArgv: [] })
const ended = once(child, 'exit')
for (const signal of ['SIGINT', 'SIGTERM'])
  process.once(signal, async () => {
    child.kill()
    await ended
    rmSync(dir, { recursive: true, force: true })
    process.exit(130)
  })
async function receive() {
  return Promise.race([
    once(child, 'message').then(([m]) => m),
    ended.then(() => {
      throw new Error('测试服务提前退出')
    }),
  ])
}
const print = (x) => console.log(JSON.stringify(x))
const round = (x) => Math.round(x * 10) / 10
try {
  const { port, password, today, ...meta } = await receive()
  print({ node: process.version, sqlite: process.versions.sqlite, today, ...meta })
  const base = 'http://127.0.0.1:' + port
  const sessions = {}
  for (const username of ['admin', 'manager', 'staff']) {
    const login = await fetch(base + '/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    })
    assert.equal(login.status, 200)
    sessions[username] = login.headers.get('set-cookie').split(';')[0]
  }
  const month = today.slice(0, 7),
    url =
      base +
      (process.env.QH_STAGE === '1'
        ? '/api/workspace?page=' + encodeURIComponent('工作台') + '&month='
        : '/api/state?month=') +
      month +
      (process.env.QH_STAGE === '1' ? '&compact=1' : '')
  const issue = await fetch(base + '/api/keys', {
    method: 'POST',
    headers: { cookie: sessions.admin, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: '压测',
      username: 'staff',
      scopes: ['records:read'],
      expires: new Date(Date.parse(today) + 86400000).toISOString().slice(0, 10),
    }),
  })
  assert.equal(issue.status, 200)
  const token = (await issue.json()).token
  async function query(role, path = url) {
    const start = performance.now()
    const res = await fetch(path, {
      headers: role === 'external' ? { Authorization: 'Bearer ' + token } : { cookie: sessions[role] },
      signal: AbortSignal.timeout(30000),
    })
    assert.equal(res.status, 200)
    const bytes = Buffer.from(await res.arrayBuffer())
    return {
      ms: performance.now() - start,
      bytes,
      encoding: res.headers.get('content-encoding') || 'identity',
      wire: Number(res.headers.get('content-length')) || null,
    }
  }
  for (const role of ['staff', 'manager', 'admin']) {
    const { bytes, encoding, wire } = await query(role)
    let start = performance.now()
    const body = JSON.parse(bytes.toString())
    const parseMs = round(performance.now() - start)
    const fields = Object.fromEntries(
      Object.entries(body)
        .filter(([, x]) => Array.isArray(x))
        .map(([k, x]) => [k, [x.length, Buffer.byteLength(JSON.stringify(x))]]),
    )
    assert.equal(body.employees.length, { staff: 1, manager: 50, admin: 500 }[role])
    if (process.env.QH_STAGE === '1') {
      assert(body.stats && typeof body.stats === 'object')
      for (const key of ['attendance', 'payroll', 'logs']) assert.equal(body[key]?.length, 0, key)
      for (const e of body.employees) assert(!('salary' in e || 'phone' in e))
    }
    print({
      role,
      encoding,
      wire,
      bytes: bytes.length,
      estimatedGzip: gzipSync(bytes, { level: 1 }).length,
      parseMs,
      fields,
    })
  }
  async function run(name, roles, batches, path) {
    const start = performance.now(),
      times = []
    for (let i = 0; i < batches; i++)
      await Promise.all(roles.map(async (role) => times.push((await query(role, path)).ms)))
    const elapsed = performance.now() - start
    times.sort((a, b) => a - b)
    const p = (q) => round(times[Math.ceil(times.length * q) - 1])
    print({
      name,
      concurrency: roles.length,
      n: times.length,
      rps: round((1000 * times.length) / elapsed),
      p50: p(0.5),
      p95: p(0.95),
      max: p(1),
    })
  }
  for (const role of ['staff', 'manager', 'admin']) await run(role, [role], 20)
  await run('staff x 8', Array(8).fill('staff'), 5)
  await run('mixed', ['admin', 'manager', ...Array(6).fill('staff')], 5)
  await run('staff records', ['external'], 20, base + '/api/v1/records?pageSize=50')
  if (process.env.QH_STAGE === '1') {
    for (const page of ['考勤管理', '绩效考核', '薪酬管理', '业务应用', '审批中心']) {
      const path = base + '/api/workspace?' + new URLSearchParams({ page, month, compact: '1' })
      const { bytes, encoding, wire } = await query('admin', path)
      const t = performance.now(),
        d = JSON.parse(bytes.toString()),
        parse = performance.now()
      const cols = d.attendanceColumns
      if (cols)
        d.attendance = d.attendance.map((values) => {
          const row = {}
          cols.forEach((c, i) => {
            row[c] = values[i]
          })
          return row
        })
      print({
        page,
        encoding,
        wire,
        bytes: bytes.length,
        parseMs: round(parse - t),
        unpackMs: round(performance.now() - parse),
        attendance: d.attendance.length,
      })
      await run(page, ['admin'], 10, path)
    }
  }
  if (process.argv.includes('--browser')) await (await import('./browser.mjs')).measure(base, sessions.admin)
  child.send('backup')
  print(await receive())
} finally {
  if (child.exitCode === null && child.signalCode === null) child.kill()
  await ended
  rmSync(dir, { recursive: true, force: true })
}
