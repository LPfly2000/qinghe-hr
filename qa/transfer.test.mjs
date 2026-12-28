import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import {
  mkdtempSync,
  rmSync,
  chmodSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  statSync,
  symlinkSync,
  unlinkSync,
  linkSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture } from '../tests/fixture.mjs'
import { day } from '../server/db.js'
import { listFilters } from '../sdk/index.js'

function command(args, { root, token } = {}, expected = 0, executable = 'sdk/transfer.mjs') {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [executable, ...args], {
      timeout: 22000,
      env: { PATH: process.env.PATH, ...(token ? { QH_BASE_URL: root, QH_TOKEN: token } : {}) },
    })
    let out = '',
      err = ''
    child.stdout.on('data', (b) => (out += b))
    child.stderr.on('data', (b) => (err += b))
    child.on('error', reject)
    child.on('close', (code) => {
      try {
        if (token) assert.ok(!(out + err).includes(token), '令牌不可出现在输出中')
        assert.equal(code, expected, err)
        if (expected) assert.equal(out, '')
        resolve(expected ? err : JSON.parse(out))
      } catch (e) {
        reject(e)
      }
    })
  })
}
const txt = (d, n) => readFileSync(join(d, n), 'utf8')
const records = (d, n) =>
  txt(d, n + '.ndjson')
    .split('\n')
    .filter(Boolean)
    .map((x) => JSON.parse(x))
async function environment(t, scopes = ['employees:read'], username = 'admin') {
  const f = await fixture(t),
    a = await f.login()
  const { token } = await a('keys', { name: '交接测试', username, scopes, expires: day(f.today, 3) })
  const parent = mkdtempSync(join(tmpdir(), 'qh-交接 A-'))
  t.after(() => rmSync(parent, { recursive: true, force: true }))
  return { ...f, a, parent, token }
}
test('交接 · 十三类公开资源、多页、按月和文件逐条核对，核验端无需网络令牌', async (t) => {
  const all = Object.keys(listFilters),
    f = await environment(
      t,
      all.map((k) => k + ':read'),
    )
  const params = [all.join(','), f.today.substring(0, 7)]
  const plan = await command(['preview', ...params], f)
  assert.equal(plan.files.length, 13)
  assert.ok(!JSON.stringify(plan).includes('许清禾'))
  assert.deepEqual(readdirSync(f.parent), [])
  assert.ok(plan.files.find((x) => x.resource === 'attendance').rows > 200)
  const result = await command(['export', ...params, plan.preview, f.parent], f)
  assert.deepEqual(plan.files, result.files)
  const { directory: d, manifest } = result
  assert.equal(statSync(d).mode & 0o777, 0o700)
  assert.equal(readdirSync(d).length, 14)
  const receipt = await command(['verify', d, manifest])
  assert.equal(receipt.verified, true)
  assert.equal(receipt.files, 13)
  for (const x of result.files) {
    assert.equal(statSync(join(d, x.resource + '.ndjson')).mode & 0o777, 0o600)
    const rows = records(d, x.resource)
    assert.equal(rows.length, x.rows)
    if (x.month) assert.ok(rows.every((r) => (r.month || r.date).startsWith(x.month)))
  }
  assert.equal(records(d, 'employees').length, 126)
  assert.ok(records(d, 'employees').every((r) => !('salary' in r || 'phone' in r)))
  assert.ok(!txt(d, 'manifest.json').includes(f.token))
  assert.ok(!txt(d, 'manifest.json').includes(f.root))
})
test('交接 · 员工限定本人，拒绝越权、撤销密钥和附带写权限的凭据', async (t) => {
  const f = await environment(t, ['employees:read'], 'staff')
  const plan = await command(['preview', 'employees', '-'], f)
  assert.equal(plan.files[0].rows, 1)
  assert.match(await command(['preview', 'payroll', '2026-01'], f, 1), /超出/)
  const { token } = await f.a('keys', {
    name: '非只读测试',
    username: 'staff',
    scopes: ['employees:read', 'requests:write'],
    expires: day(f.today, 2),
  })
  assert.match(await command(['preview', 'employees', '-'], { ...f, token }, 1), /只读/)
  const key = (await f.a('keys')).keys.find((k) => k.name === '交接测试')
  await f.a('keys/revoke', { id: key.id })
  assert.match(await command(['export', 'employees', '-', plan.preview, f.parent], f, 1), /401|403/)
  assert.deepEqual(readdirSync(f.parent), [])
})
test('交接 · 只改一条记录且总数相同仍须重查，输出不留半份数据', async (t) => {
  const f = await environment(t)
  const plan = await command(['preview', 'employees', '-'], f)
  f.db.run('UPDATE employees SET position=? WHERE id=?', '仓库协调员', 'e12')
  assert.match(await command(['export', 'employees', '-', plan.preview, f.parent], f, 1), /不一致/)
  assert.deepEqual(readdirSync(f.parent), [])
  const next = await command(['preview', 'employees', '-'], f)
  assert.notEqual(plan.preview, next.preview)
  const { directory } = await command(['export', 'employees', '-', next.preview, f.parent], f)
  assert.equal(records(directory, 'employees').find((x) => x.id === 'e12').position, '仓库协调员')
})
test('交接 · 同长内容被替换、清单变化、硬链接、额外文件均拒收', async (t) => {
  const f = await environment(t)
  const { preview } = await command(['preview', 'employees', '-'], f)
  const { directory, manifest } = await command(['export', 'employees', '-', preview, f.parent], f)
  const run = (code = 1) => command(['verify', directory, manifest], {}, code)
  const data = join(directory, 'employees.ndjson'),
    raw = readFileSync(data)
  const copy = Buffer.from(raw)
  copy[5] ^= 1
  writeFileSync(data, copy)
  await run()
  writeFileSync(data, raw)
  const link = join(f.parent, '副本')
  linkSync(data, link)
  await run()
  unlinkSync(link)
  await run(0)
  const extra = join(directory, '额外文件')
  writeFileSync(extra, '')
  await run()
  unlinkSync(extra)
  writeFileSync(join(directory, 'manifest.json'), '{}')
  await run()
})
test('交接 · 不得输出到宽权限或链接，拒绝错误参数和不限定期间的薪酬', async (t) => {
  const f = await environment(t)
  const { preview } = await command(['preview', 'employees', '-'], f)
  const link = join(f.parent, '别名')
  symlinkSync(f.parent, link)
  await command(['export', 'employees', '-', preview, link], f, 1)
  await command(['export', 'employees', '-', preview, link + '/'], f, 1)
  unlinkSync(link)
  chmodSync(f.parent, 0o755)
  await command(['export', 'employees', '-', preview, f.parent], f, 1)
  assert.deepEqual(readdirSync(f.parent), [])
  for (const args of [
    ['payroll', '-'],
    ['employees', '2026-03'],
    ['attendance', '2026-14'],
    ['employees,employees', '-'],
    ['../x', '-'],
  ])
    await command(['preview', ...args], f, 1)
})

test('交接 · 授权期间角色改变、重复行、分页不足和临时限流', async (t) => {
  const { createServer } = await import('node:http')
  const { once } = await import('node:events')
  const profile = { name: '独立验收', username: 'worker', role: 'manager', scopes: ['employees:read'] }
  let calls = 0,
    variant = 'role'
  const server = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url === '/api/v1/me') {
      const role = variant === 'role' && ++calls > 1 ? 'staff' : profile.role
      return res.end(JSON.stringify({ data: { ...profile, role } }))
    }
    if (variant === 'rate' && calls++ === 0) {
      res.statusCode = 429
      res.setHeader('Retry-After', '1')
      return res.end(JSON.stringify({ error: '一秒后重试' }))
    }
    const data =
      variant === 'missing' ? [{ id: 'a' }] : [{ id: 'a' }, { id: variant === 'repeat' ? 'a' : 'b' }]
    res.end(JSON.stringify({ data, total: 2, page: 1, pageSize: 200 }))
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const f = { token: 'qh_dry_fixture', root: 'http://127.0.0.1:' + server.address().port }
  const p = ['preview', 'employees', '-']
  assert.match(await command(p, f, 1), /授权范围发生变化/)
  variant = 'repeat'
  assert.match(await command(p, f, 1), /重复/)
  variant = 'missing'
  assert.match(await command(p, f, 1), /分页/)
  variant = 'rate'
  calls = 0
  const plan = await command(p, f)
  assert.equal(plan.files[0].rows, 2)
  assert.equal(calls, 2)
})
