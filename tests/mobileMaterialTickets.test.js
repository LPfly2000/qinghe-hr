// No external connections. Exercise the actual browser and native header contracts
// behind the same trusted reverse-proxy boundary as a hosted enterprise.
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { request } from 'node:http'
import sharp from 'sharp'
import { createApp } from '../server/index.js'
import { isAndroidClient } from '../src/mobile/runtime.js'
import { connect, now } from '../server/db.js'

const local = '127.0.0.1',
  site = 'https://mobile-docs.test:8443'
const issue = 'mobile/material-ticket',
  file = 'mobile/material-file'
const png = await sharp({ create: { width: 50, height: 50, channels: 3, background: '#782034' } })
  .png()
  .toBuffer()
const sample = (employeeId, employeeVersion) => ({
  employeeId,
  employeeVersion,
  kind: '入职材料',
  title: '虚构验收样件',
  name: 'sample.png',
  mime: 'image/png',
  base64: png.toString('base64'),
})

function client(port, origin) {
  const jar = new Map()
  let context
  const call = async (path, body, expected = 200, custom = {}) => {
    const headers = { origin, 'content-type': 'application/json', cookie: [...jar.values()].join('; ') }
    if (origin === site) Object.assign(headers, { host: new URL(site).host, 'x-forwarded-proto': 'https' })
    if (context && !path.startsWith(file)) headers['x-qh-context'] = context
    Object.assign(headers, custom)
    for (const key in headers) if (headers[key] === undefined) delete headers[key]
    const r = await new Promise((resolve, reject) => {
      const req = request(
        {
          host: local,
          port,
          path: '/api/' + path,
          method: body ? 'POST' : 'GET',
          headers,
          signal: AbortSignal.timeout(6000),
        },
        resolve,
      )
      req.on('error', reject).end(body ? JSON.stringify(body) : undefined)
    })
    const chunks = []
    for await (const part of r) chunks.push(part)
    const bytes = Buffer.concat(chunks)
    const binary = r.headers['content-type'] === 'application/octet-stream'
    const value = binary ? bytes : JSON.parse(bytes)
    if (expected !== null) assert.equal(r.statusCode, expected, path + ' ' + (value.error || ''))
    for (const raw of r.headers['set-cookie'] || []) jar.set(raw.split('=')[0], raw.split(';')[0])
    if (r.headers['x-qh-context']) context = r.headers['x-qh-context']
    if (binary) {
      assert.deepEqual(value, png)
      assert.match(r.headers['content-disposition'], /^attachment; filename="qh-[a-f0-9-]+-v1\.png"$/)
      assert.match(r.headers['cache-control'], /no-store/)
      if (path === file) assert.equal(r.headers['x-qh-context'], undefined)
    }
    return expected === null ? r.statusCode : value
  }
  call.jar = jar
  return call
}

async function setup(t, trial = false) {
  const password = trial ? 'Qinghe2026!' : randomUUID()
  const db = connect(':memory:', trial, trial ? undefined : password)
  const old = { QH_SITE_ORIGIN: process.env.QH_SITE_ORIGIN, QH_SECURE_COOKIE: process.env.QH_SECURE_COOKIE }
  process.env.QH_SITE_ORIGIN = trial ? '' : site
  process.env.QH_SECURE_COOKIE = trial ? '0' : '1'
  const app = createApp(db, {
    pairing: { available: () => [{ name: 'test', address: local }], testLoopback: true },
  })
  const server = app.listen(0, local)
  t.after(async () => {
    for (const [name, v] of Object.entries(old))
      if (v === undefined) delete process.env[name]
      else process.env[name] = v
    app.locals.stopPairing()
    app.locals.endLive()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    db.close()
  })
  await once(server, 'listening')
  const port = server.address().port
  const a = client(port, trial ? 'http://' + local + ':' + port : site)
  await a('login', { username: 'admin', password })
  let s, id
  if (trial) {
    await a(issue, {}, 403)
    const { trial } = await a('mobile/link', { action: 'open', address: local })
    const url = new URL(trial.url)
    s = client(Number(url.port), url.origin)
    await s('mobile/pair', { code: url.hash.slice(6) })
    id = 'e12'
  } else {
    id = (
      await a('save', {
        key: 'employees',
        row: {
          name: '验收海蓉',
          code: 'DOC3',
          department: '管理部',
          hireDate: now().slice(0, 10),
          shiftId: 'day',
          salary: 2000,
          position: '仓管',
        },
      })
    ).id
    await a('account', { employeeId: id, username: 'staff', role: 'staff', password })
    s = client(port, site)
  }
  const login = { username: 'staff', password }
  await s('login', login)
  const { id: material } = await s('materials/upload', sample(id, db.byId('employees', id).version))
  const info = await s('materials/detail?id=' + material)
  const meta = { id: material, revisionId: info.revisions[0].id, version: info.row.version }
  const count = () =>
    db.one("SELECT count(*) n FROM material_events WHERE materialId=? AND action='下载文件'", material).n
  return { db, meta, login, s, a, id, port, count }
}

test('企业站点只允许本人凭原登录窗口领取，重复提交并发一次，浏览器下载仍要求上下文', async (t) => {
  const { s, a, port, login, meta, count } = await setup(t)
  await a(issue, meta, 403)
  await s(issue, meta, 401, { 'x-qh-context': undefined })
  await s(issue, meta, 403, { origin: undefined })
  await s('materials/download', meta, 401, { 'x-qh-context': undefined })
  const second = client(port, site)
  await second('login', login)
  const pass = await s(issue, meta)
  assert.match(pass.ticket, /^[a-zA-Z0-9_-]{43}$/)
  assert.equal(pass.name, 'qh-' + meta.revisionId + '-v1.png')
  assert.ok(pass.expiresAt > Date.now() + 115000 && pass.expiresAt <= Date.now() + 120000)
  const body = { ticket: pass.ticket }
  await s(file, body, 403, { origin: 'https://other.test' })
  await s(file, body, 403, { origin: undefined })
  await s(file, body, 403, { cookie: '' })
  await s(file, body, 403, { 'x-qh-context': 'other' })
  await s(file, body, 415, { 'content-type': 'text/plain' })
  await s(file + '?ticket=invalid', body, 400)
  await s(file, { ...body, id: meta.id }, 400)
  await s(file, undefined, 404)
  await a(file, body, 403)
  await second(file, body, 403)
  assert.equal(count(), 0)
  assert.deepEqual((await Promise.all([s(file, body, null), s(file, body, null)])).sort(), [200, 410])
  assert.equal(count(), 1)
  await s(file, body, 410)
  await s('materials/download', meta)
  assert.equal(count(), 2)
})

test('选保存位置期间撤回或作废，不发旧材料也不留成功审计', async (t) => {
  const { a, s, meta, count } = await setup(t)
  const mint = async () => ({ ticket: (await s(issue, meta)).ticket })
  const first = await mint()
  await s('materials/act', { op: 'withdraw', id: meta.id, version: 1 })
  await s(file, first, 409)
  await s(file, first, 410)
  await s(issue, meta, 409)
  meta.version++
  const second = await mint()
  await a('materials/act', { op: 'void', id: meta.id, version: meta.version, note: '虚构资料撤销' })
  await s(file, second, 409)
  await s(issue, { ...meta, version: 3 }, 403)
  assert.equal(count(), 0)
})

test('账号停用、部门变化、超出空闲时限重新核对', async (t) => {
  const { s, db, id, meta, count } = await setup(t)
  const mint = async () => ({ ticket: (await s(issue, meta)).ticket })
  const before = await mint()
  db.put('departments', { id: 'qhtt', name: '仓库', head: '验收管理员' })
  db.run('UPDATE employees SET department=? WHERE id=?', '仓库', id)
  await s(file, before, 403)
  const next = await mint()
  db.run('UPDATE accounts SET disabled=1 WHERE employeeId=?', id)
  await s(file, next, 401)
  db.run('UPDATE accounts SET disabled=0 WHERE employeeId=?', id)
  const expired = await mint()
  db.run('UPDATE sessions SET lastActivity=0 WHERE username=?', 'staff')
  await s(file, expired, 401)
  assert.equal(count(), 0)
})

test('未保存的票据按账号限额，两分钟过期后回收', async (t) => {
  const { s, meta, count } = await setup(t)
  let ticket
  for (let i = 0; i < 8; i++) ticket = (await s(issue, meta)).ticket
  await s(issue, meta, 429)
  const future = Date.now() + 120001
  t.mock.method(Date, 'now', () => future)
  await s(file, { ticket }, 410)
  assert.equal(count(), 0)
  const fresh = await s(issue, meta)
  await s(file, { ticket: fresh.ticket })
  assert.equal(count(), 1)
})

test('临时演示仅允许当前配对和演示会话，直连主站和缺少配对 Cookie 均不可下载', async (t) => {
  const { a, s, meta, count } = await setup(t, true)
  for (const view of [a, s]) {
    const info = await view('info')
    assert.equal(info.demo, true)
    assert.ok(!Object.hasOwn(info, 'androidReady'))
  }
  const { ticket } = await s(issue, meta)
  const cookie = [...s.jar.entries()]
    .filter(([k]) => k !== 'qh_pair')
    .map(([, v]) => v)
    .join('; ')
  await s(file, { ticket }, 403, { cookie })
  await a(file, { ticket }, 403)
  assert.equal(count(), 0)
  await s(file, { ticket })
  await s(file, { ticket }, 410)
  assert.equal(count(), 1)
  const later = await s(issue, meta)
  await a('mobile/link', { action: 'stop' })
  await a(file, { ticket: later.ticket }, 403)
  assert.equal(count(), 1)
})

test('原生版本号可升级，普通 Android 浏览器、仿似名称与空版本不启用应用 UI', () => {
  const common = 'Mozilla/5.0 (Linux; Android 13; wv) Chrome/130 Mobile Safari/537.36'
  for (const version of ['2.1.0', '2.1.1', '3.0.0-rc.1+48', '2028.11.9-dev', '4']) {
    assert.ok(isAndroidClient('QingheHR-Android/' + version))
    assert.ok(isAndroidClient(common + ' QingheHR-Android/' + version + ' Extra/1'))
  }
  for (const ua of [
    undefined,
    '',
    common,
    common + ' OtherQingheHR-Android/2.1.0',
    common + ' QingheHR-Android/',
    common + ' QingheHR-Android/dev',
    common + ' QingheHR-Android/2.1.0/other',
  ])
    assert.equal(isAndroidClient(ua), false)
})

test('未配置企业站点时，即使请求传入域名与 HTTPS 转发头也不能启用原生材料交换', async (t) => {
  const db = connect(':memory:', false, randomUUID())
  const previous = process.env.QH_SITE_ORIGIN
  delete process.env.QH_SITE_ORIGIN
  const app = createApp(db)
  if (previous !== undefined) process.env.QH_SITE_ORIGIN = previous
  const server = app.listen(0, local)
  t.after(async () => {
    app.locals.endLive()
    server.closeAllConnections()
    await new Promise((resolve) => server.close(resolve))
    db.close()
  })
  await once(server, 'listening')
  const guest = client(server.address().port, site)
  assert.deepEqual(await guest('info'), { demo: false })
  await guest(issue, {}, 403)
})
