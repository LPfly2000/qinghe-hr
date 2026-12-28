import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from './index.js'
import { connect } from './db.js'

async function fixture(t) {
  const db = connect(':memory:', true)
  const server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  })
  const root = 'http://127.0.0.1:' + server.address().port
  const client = (token = '') => {
    let cookie = ''
    return async (path, body, status = 200, headers = {}) => {
      const r = await fetch(root + path, {
        method: body === undefined ? 'GET' : 'POST',
        headers: {
          'Content-Type': 'application/json',
          cookie,
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
          ...headers,
        },
        body: JSON.stringify(body),
      })
      cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie
      const data = await r.json()
      assert.equal(r.status, status, path + ' ' + (data.error || ''))
      if (status >= 400) assert.ok(data.error)
      return data
    }
  }
  const login = async (username) => {
    const c = client()
    await c('/api/login', { username, password: 'Qinghe2026!' })
    return c
  }
  return { db, root, client, login, admin: await login('admin') }
}

const readScopes = [
  'employees',
  'departments',
  'shifts',
  'attendance',
  'requests',
  'reviews',
  'apps',
  'records',
].map((key) => key + ':read')
async function grant(f, username, scopes = readScopes) {
  const expires = f.db.one("SELECT date('now','+8 hours','+30 days') AS expires").expires
  const { token } = await f.admin('/api/keys', { name: '测试连接', username, scopes, expires })
  const key = (await f.admin('/api/keys')).keys.find((x) => token.startsWith(x.prefix))
  return { client: f.client(token), key, token }
}

test('密钥只展示一次，管理会话与外部调用隔离，停用和撤销即时生效', async (t) => {
  const f = await fixture(t)
  const staff = await f.login('staff')
  await staff('/api/keys', undefined, 403)
  await staff('/api/keys', {}, 403)
  await staff('/api/keys/revoke', { id: 'example' }, 403)
  await f.admin('/api/v1/me', undefined, 401)
  const { client, key, token } = await grant(f, 'staff', ['employees:read'])
  assert.ok(/^qh_[a-zA-Z0-9_-]{43}$/.test(token))
  assert.equal(key.prefix, token.slice(0, 11))
  assert.equal(key.revoked, false)
  assert.equal(key.lastUsed, '')
  assert.equal('digest' in key, false)
  for (const info of [
    await f.admin('/api/keys'),
    await f.admin('/api/state'),
    f.db.all('SELECT * FROM integration_keys'),
    f.db.all('SELECT * FROM logs'),
  ]) {
    assert.equal(JSON.stringify(info).includes(token), false)
  }
  await client('/api/state', undefined, 401)
  await client('/api/keys', undefined, 401)
  await client('/api/v1/payroll', undefined, 403)
  await client('/api/v1/requests', {}, 403)
  await client('/api/v1/decide', {}, 404)
  await client('/api/v1/accounts', undefined, 404)
  assert.deepEqual((await client('/api/v1/me')).data, {
    name: key.name,
    scopes: key.scopes,
    role: 'staff',
    username: 'staff',
    expires: key.expires,
  })
  assert.ok((await f.admin('/api/keys')).keys[0].lastUsed)
  await f.admin('/api/disable', { username: 'staff', disabled: true })
  await client('/api/v1/me', undefined, 401)
  await f.admin('/api/disable', { username: 'staff', disabled: false })
  await client('/api/v1/me', undefined, 401)
  assert.ok((await f.admin('/api/keys')).keys[0].revoked)
  const replacement=await grant(f,'staff',['employees:read'])
  await replacement.client('/api/v1/me')
  await f.admin('/api/keys/revoke', { id: replacement.key.id })
  await replacement.client('/api/v1/me', undefined, 401)
  assert.ok((await f.admin('/api/keys')).keys.every(x=>x.revoked))
})

test('授权有效期、范围和实时角色校验', async (t) => {
  const f = await fixture(t)
  const today = (await f.admin('/api/state')).today
  const plus = (n) => new Date(Date.parse(today) + 86400000 * n).toISOString().slice(0, 10)
  const params = { name: '薪酬核对', username: 'admin', expires: plus(365), scopes: ['payroll:read'] }
  for (const patch of [
    { name: '' },
    { username: 'unknown' },
    { expires: today },
    { expires: plus(366) },
    { expires: '2027-02-29' },
    { scopes: ['unknown'] },
    { scopes: [] },
    { scopes: ['apps:read', 'apps:read'] },
  ]) {
    await f.admin('/api/keys', { ...params, ...patch }, 400)
  }
  await f.admin('/api/keys', { ...params, username: 'manager' }, 403)
  const token = (await f.admin('/api/keys', params)).token
  const client = f.client(token)
  const { data } = await client('/api/v1/payroll?month=' + today.slice(0, 7) + '&employeeId=e12')
  assert.equal(data.length, 1)
  f.db.run("UPDATE accounts SET role='staff' WHERE username='admin'")
  await client('/api/v1/payroll', undefined, 403)
  assert.deepEqual((await client('/api/v1/me')).data.scopes, [])
  f.db.run("UPDATE integration_keys SET expires='2000-01-01'")
  await client('/api/v1/me', undefined, 401)
})

test('所有只读资源、分页过滤、敏感字段裁剪及按月身份范围', async (t) => {
  const f = await fixture(t)
  const month = (await f.admin('/api/state')).today.slice(0, 7)
  for (const [username, total] of [
    ['admin', 126],
    ['manager', 52],
    ['staff', 1],
  ]) {
    const { client } = await grant(f, username)
    const staff = await client('/api/v1/employees?pageSize=200')
    assert.equal(staff.total, total)
    assert.equal(staff.page, 1)
    assert.ok(staff.data.every((x) => !('salary' in x) && !('phone' in x)))
    const ids = new Set(staff.data.map((x) => x.id))
    const empty = await client('/api/v1/employees?page=130&pageSize=1')
    assert.equal(empty.total, total)
    assert.equal(empty.data.length, 0)
    assert.equal((await client('/api/v1/departments')).total, 6)
    assert.equal((await client('/api/v1/shifts')).total, 3)
    const apps = await client('/api/v1/apps')
    assert.equal(
      apps.data.some((x) => x.access === 'private'),
      username === 'admin',
    )
    for (const resource of ['requests', 'reviews', 'records', 'attendance?month=' + month]) {
      const { data } = await client('/api/v1/' + resource)
      assert.ok(data.every((x) => ids.has(x.employeeId)))
      if (resource.startsWith('attendance')) {
        assert.ok(data.length)
        assert.ok(data.every((r) => r.date.startsWith(month) && r.status && typeof r.hours === 'number'))
      }
    }
    const records = await client('/api/v1/records?app=piece&employeeId=e12')
    assert.equal(records.total, username === 'manager' ? 0 : 1)
    const other = await client('/api/v1/attendance?month=' + month + '&employeeId=e1')
    assert.equal(other.total > 0, username === 'admin')
    for (const path of [
      'attendance',
      'attendance?month=2026-13',
      'reviews?month=2026-01',
      'employees?page=0',
      'requests?pageSize=201',
      'apps?page=1&page=2',
    ]) {
      await client('/api/v1/' + path, undefined, 400)
    }
  }
})

test('自建应用的实时可见性以及归档后的数据边界', async (t) => {
  const f = await fixture(t)
  const { client } = await grant(f, 'staff')
  await f.admin('/api/designer', {
    name: '办公用品',
    access: 'personal',
    stages: '待领取,已领取',
    title: '名称',
    extra: [],
  })
  const app = (await client('/api/v1/apps')).data.find((a) => a.name === '办公用品')
  const row = { employeeId: 'e12', app: app.id, title: '笔记本', due: '2029-11-12', status: '待领取' }
  await f.admin('/api/record', row)
  const url = '/api/v1/records?app=' + app.id
  assert.equal((await client(url)).total, 1)
  await f.admin('/api/designer', { id: app.id, archived: true })
  assert.equal((await client(url)).total, 0)
  assert.ok(!(await client('/api/v1/apps')).data.some((x) => x.id === app.id))
})

test('外部写入复用审批权限、并发重放仅落一条、拒绝更改内容、幂等键按应用隔离', async (t) => {
  const f = await fixture(t)
  const { client } = await grant(f, 'staff', ['requests:write'])
  const route = '/api/v1/requests'
  const headers = { 'Idempotency-Key': 'request-001' }
  const row = {
    type: '加班',
    employeeId: 'e12',
    reason: 'SDK 请求',
    hours: 2,
    startDate: '2028-11-01',
  }
  await client(route, row, 400)
  await client(route, row, 400, { 'Idempotency-Key': 'short' })
  await client(route, { ...row, employeeId: 'e1' }, 403, headers)
  await client(route, { ...row, hours: 0 }, 400, headers)
  await client(route, { ...row, id: 'q1' }, 400, headers)
  await client(route, { ...row, status: '已通过' }, 400, headers)
  await client(route, { ...row, approver: '管理员' }, 400, headers)
  await client(route, { ...row, hours: '1' }, 400, headers)
  const result = await client(route, row, 201, headers)
  assert.equal(result.data.status, '待审批')
  const shuffled = Object.fromEntries(Object.entries(row).reverse())
  const replays = await Promise.all(Array.from({ length: 8 }, () => client(route, shuffled, 200, headers)))
  assert.ok(replays.every((x) => x.data.id === result.data.id))
  await client(route, { ...row, reason: '不同内容' }, 409, headers)
  assert.equal(f.db.one('SELECT COUNT(*) AS n FROM requests WHERE reason=?', row.reason).n, 1)
  const second = (await grant(f, 'staff', ['requests:write'])).client
  // Independent application keys share the business-level duplicate check.
  // A different request still succeeds with the same idempotency key in the other app.
  await second(route,row,409,headers)
  const evening={...row,reason:'分段加班 · 晚班点检'}
  assert.notEqual((await second(route, evening, 201, headers)).data.id, result.data.id)
  assert.equal(f.db.one('SELECT COUNT(*) AS n FROM requests WHERE reason=?',row.reason).n,1)
  await f.admin('/api/decide', { id: result.data.id, approve: true })
  assert.deepEqual(await client(route, row, 200, headers), result)
  assert.equal(f.db.byId('requests', result.data.id).status, '已通过')
})

test('每个应用令牌独立限流', async (t) => {
  const f = await fixture(t)
  const { client } = await grant(f, 'staff')
  for (let i = 0; i < 120; i++) await client('/api/v1/me')
  await client('/api/v1/me', undefined, 429)
  const other = await grant(f, 'staff')
  await other.client('/api/v1/me')
})

test('七类申请的输入字段与回执符合公开约定，读取和写入均记录应用前缀', async (t) => {
  const f = await fixture(t)
  const { client, key, token } = await grant(f, 'manager', ['requests:read', 'requests:write'])
  const rows = [
    { type: '请假', endDate: '2030-02-03' },
    { type: '加班', startDate: '2030-02-04', hours: 0.25 },
    { type: '补卡', startDate: '2030-02-05', outTime: '17:30' },
    { type: '晋升', targetLevel: 'P5', targetPosition: '主管' },
    { type: '转正' },
    { type: '离职' },
    { type: '调岗', targetDepartment: '研发部', targetLevel: 'P4' },
  ]
  for (const [index, fields] of rows.entries()) {
    const row = { employeeId: 'e13', startDate: '2030-02-02', reason: '申请测试', ...fields }
    const receipt = await client('/api/v1/requests', row, 201, { 'Idempotency-Key': 'form-0000' + index })
    assert.equal(receipt.data.status, '待审批')
    assert.equal(f.db.byId('requests', receipt.data.id).type, row.type)
  }
  await client('/api/v1/me')
  const res = await client('/api/v1/requests?employeeId=e13')
  assert.ok(res.total >= 7)
  const logs = f.db.all('SELECT * FROM logs WHERE actor=?', 'manager · ' + key.prefix)
  assert.equal(logs.filter((r) => r.action === '接口读取').length, 2)
  assert.equal(logs.filter((r) => r.action === '新增申请').length, 7)
  assert.ok(!JSON.stringify(logs).includes(token))
})

test('额度范围、实时占用、撤回和销假与内部审批共用同一状态版本', async (t) => {
  const f = await fixture(t)
  const common = ['workflows:read', 'leaveAccounts:read', 'requests:write', 'requests:withdraw']
  const { client } = await grant(f, 'staff', common)
  const manager = (await grant(f, 'manager', common)).client
  const admin = (await grant(f, 'admin', [...common, 'requests:cancelLeave'])).client
  const old = (await grant(f, 'staff', ['requests:write', 'requests:read'])).client
  const account = {
    app: 'leave',
    employeeId: 'e12',
    title: '年假',
    due: '2030-12-31',
    balance: 5,
    status: '有效',
  }
  await f.admin('/api/record', account)
  const url = '/api/v1/leaveAccounts?employeeId=e12'
  await manager(url, undefined, 403)
  await client('/api/v1/leaveAccounts?employeeId=e1', undefined, 403)
  await old(url, undefined, 403)
  await old('/api/v1/workflows', undefined, 403)
  const balance = async () => (await client(url)).data.find((r) => r.due === account.due)
  assert.equal((await balance()).available, 5)
  assert.deepEqual((await admin(url)).data, (await client(url)).data)
  assert.deepEqual((await client('/api/v1/leavePolicy')).data.quotaKinds, ['年假', '调休'])
  const req = '/api/v1/requests',
    row = {
      employeeId: 'e12',
      type: '请假',
      startDate: '2030-06-10',
      endDate: '2030-06-11',
      reason: '联调',
      leaveId: (await balance()).id,
      leaveVersion: (await balance()).version,
    }
  const key = { 'Idempotency-Key': 'leave-001' }
  await old(req, row, 403, key)
  await manager(req, row, 403, key)
  await client(req, { ...row, leaveVersion: row.leaveVersion + 1 }, 409, key)
  await client(req, { ...row, leaveKind: '年假' }, 400, key)
  await client(req, { ...row, leaveId: undefined, leaveVersion: undefined, leaveKind: '年假' }, 409, key)
  const flow = async (id) => (await client('/api/v1/workflows?requestId=' + id)).data[0]
  const {
    data: { id },
  } = await client(req, row, 201, key)
  assert.equal((await balance()).pending, 2)
  const r = await flow(id)
  assert.ok(r.canWithdraw && !('reason' in r) && !('leaveId' in r) && !('issue' in r))
  const input = { id, version: r.version },
    wk = { 'Idempotency-Key': 'withdraw-1' }
  await client(req + '/withdraw', { id }, 400, wk)
  await client(req + '/withdraw', { ...input, version: 55 }, 409, wk)
  await manager(req + '/withdraw', input, 403, wk)
  await client(req + '/withdraw', input, 409, key)
  await client(req + '/withdraw', input, 201, wk)
  assert.equal((await client(req + '/withdraw', input, 200, wk)).data.status, '已撤回')
  assert.equal((await balance()).pending, 0)
  assert.equal((await flow(id)).canWithdraw, false)
  const next = (await client(req, row, 201, { 'Idempotency-Key': 'leave-002' })).data.id
  const ck = { 'Idempotency-Key': 'cancel-001' }
  await admin(req + '/cancelLeave', { id: next, version: 1, reason: '撤销' }, 409, ck)
  await f.admin('/api/decide', { id: next, approve: true })
  assert.equal((await balance()).used, 2)
  const approved = await flow(next)
  assert.equal(approved.effect, '已生效')
  const cancel = { id: next, version: approved.version, reason: '行程调整' }
  await client(req + '/cancelLeave', cancel, 403, ck)
  await admin(req + '/cancelLeave', cancel, 201, ck)
  await admin(req + '/cancelLeave', cancel, 200, ck)
  assert.equal((await flow(next)).status, '已撤销')
  assert.equal((await balance()).available, 5)
})
test('拉取快照差异时重新核验可见范围，越权、丢包重试、过期和清理', async (t) => {
  const f = await fixture(t)
  const scopes = ['employees:read', 'changes:read', 'workflows:read', 'attendanceDetails:read']
  const { client, key } = await grant(f, 'manager', scopes)
  const other = (await grant(f, 'staff', scopes)).client
  const path = '/api/v1/changes?resource=employees'
  const read = (cursor) => client(path + '&pageSize=20' + (cursor ? '&cursor=' + cursor : ''))
  await client('/api/v1/changes?resource=payroll', undefined, 400)
  await client('/api/v1/changes?resource=requests', undefined, 403)
  await client('/api/v1/changes?resource=attendanceDetails', undefined, 400)
  await client(path + '&month=2027-02', undefined, 400)
  const first = await read()
  assert.ok(first.hasMore)
  const second = await read(first.nextCursor)
  const retry = await read(first.nextCursor)
  assert.deepEqual(retry.data, second.data)
  const last = await read(retry.nextCursor)
  assert.equal(last.hasMore, false)
  assert.equal(last.data.length, 12)
  await client(path + '&cursor=' + first.nextCursor, undefined, 409)
  await other(path + '&cursor=' + last.nextCursor, undefined, 409)
  await client('/api/v1/changes?resource=workflows&cursor=' + last.nextCursor, undefined, 409)
  const empty = await read(last.nextCursor)
  assert.deepEqual(empty.data, [])
  const old = f.db.byId('employees', 'e12')
  const dest = f.db.one('SELECT name FROM departments WHERE name<>?', old.department)
  f.db.run('UPDATE employees SET department=? WHERE id=?', dest.name, old.id)
  const removed = await read(empty.nextCursor)
  assert.deepEqual(removed.data, [{ id: old.id, operation: 'remove', record: null }])
  f.db.run('UPDATE employees SET department=? WHERE id=?', old.department, old.id)
  const added = await read(removed.nextCursor)
  assert.equal(added.data[0].operation, 'upsert')
  assert.equal(added.data[0].record.id, old.id)
  assert.ok(!('salary' in added.data[0].record))
  assert.ok(f.db.one("SELECT * FROM logs WHERE action='接口同步' AND actor=?", 'manager · ' + key.prefix))
  f.db.run('UPDATE integration_sync SET updatedAt=0')
  await client(path + '&cursor=' + added.nextCursor, undefined, 409)
  for (let i = 0; i < 25; i++)
    await client('/api/v1/changes?resource=attendanceDetails&month=' + (2030 + i) + '-01')
  assert.equal(f.db.one('SELECT COUNT(*) n FROM integration_sync').n, 24)
  await read()
  assert.equal(f.db.one('SELECT COUNT(*) n FROM integration_hashes').n, 20)
  await f.admin('/api/keys/revoke', { id: key.id })
  assert.equal(f.db.one('SELECT COUNT(*) n FROM integration_hashes').n, 0)
})

test('逐项校验开放 API 的实际 JSON 响应、字段白名单、权限和增量类型', async (t) => {
  const { default: Ajv } = await import('ajv/dist/2020.js')
  const { readFileSync } = await import('node:fs')
  const spec = JSON.parse(readFileSync(new URL('../docs/openapi.json', import.meta.url)))
  const ajv = new Ajv({ strict: false, validateFormats: false })
  const f = await fixture(t)
  // records:create requires an isolated single-app key. Its complete contract is in integrationRecords.test.js.
  const compatible = spec.components.schemas.Access.properties.scopes.items.enum.filter(s => s !== 'records:create')
  const { client } = await grant(f, 'admin', compatible)
  const month = (await f.admin('/api/state')).today.slice(0, 7)
  const validate = (schema, data) => {
    const check = ajv.compile({ components: spec.components, ...schema })
    assert.ok(check(data), JSON.stringify(check.errors?.slice(0, 4)))
  }
  f.db.run('ALTER TABLE attendance ADD COLUMN future_private TEXT')
  f.db.run('ALTER TABLE requests ADD COLUMN future_private TEXT')
  for (const [route, methods] of Object.entries(spec.paths)) {
    const { get } = methods
    if (!get) continue
    const schema = get.responses['200'].content['application/json'].schema
    if (route === '/events') {
      f.db.run("UPDATE employees SET position='合同管理员' WHERE id='e12'")
      const page = await client('/api/v1/events?resource=employees')
      validate(schema, page)
      assert.equal(page.data[0].resourceId, 'e12')
      const body = { resource: 'employees', receipt: page.receipt }
      const ack = spec.paths['/events/ack'].post
      validate(ack.requestBody.content['application/json'].schema, body)
      validate(
        ack.responses[200].content['application/json'].schema,
        await client('/api/v1/events/ack', body),
      )
    } else if (route === '/changes') {
      for (const resource of get.parameters.find((x) => x.name === 'resource').schema.enum) {
        const extra = resource.startsWith('attendance') ? '&month=' + month : ''
        const response = await client('/api/v1/changes?resource=' + resource + extra)
        validate(schema, response)
      }
    } else {
      const response = await client(
        '/api/v1' +
          route +
          (route === '/leaveCalendar'
            ? '?employeeId=e12&startDate=2030-04-06&endDate=2030-04-08'
            : ['/attendance', '/attendanceDetails'].includes(route)
              ? '?month=' + month
              : ''),
      )
      validate(schema, response)
    }
  }
  for (const [type, row] of [
    ['请假', { leaveKind: '病假' }],
    ['请假', { leaveId: 'a1' }],
    ['加班', { hours: 1 }],
  ]) {
    validate(spec.paths['/requests'].post.requestBody.content['application/json'].schema, {
      type,
      employeeId: 'e12',
      startDate: '2030-05-11',
      reason: '测试',
      ...row,
    })
  }
})

test('跨月夜班的偏移、分钟、异常标志独立授权，原考勤字段保持不变', async (t) => {
  const f = await fixture(t)
  const { client } = await grant(f, 'staff', ['attendanceDetails:read', 'changes:read'])
  const legacy = (await grant(f, 'staff', ['attendance:read', 'changes:read'])).client
  f.db.put('attendance', {
    id: 'night-demo',
    employeeId: 'e12',
    date: '2030-01-31',
    shiftId: 'night',
    inTime: '20:10',
    outTime: '04:40',
    inDay: 0,
    outDay: 1,
    actualBreakMinutes: 30,
    status: '',
  })
  const details = '/api/v1/attendanceDetails?month=2030-01'
  await legacy(details, undefined, 403)
  await legacy('/api/v1/attendanceFormats', undefined, 403)
  await legacy('/api/v1/changes?resource=attendanceDetails&month=2030-01', undefined, 403)
  const old = (await legacy('/api/v1/attendance?month=2030-01')).data[0]
  assert.equal(old.status, '迟到')
  assert.ok(!('inDay' in old) && !('flags' in old) && !('workMinutes' in old))
  const [row] = (await client(details)).data
  assert.deepEqual(row.flags, ['迟到', '早退'])
  assert.deepEqual(
    [row.lateMinutes, row.earlyMinutes, row.workMinutes, row.outDay, row.hours],
    [10, 20, 480, 1, 8],
  )
  assert.equal((await client('/api/v1/attendanceDetails?month=2030-02')).total, 0)
  const {
    data: { aliases },
  } = await client('/api/v1/attendanceFormats')
  assert.ok(aliases.code.includes('employeeid') && aliases.stamp.includes('打卡时间'))
  const path = '/api/v1/changes?resource=attendanceDetails&month=2030-01'
  const initial = await client(path)
  assert.deepEqual(initial.data[0].record, row)
  await client(path.replace('2030-01', '2030-02') + '&cursor=' + initial.nextCursor, undefined, 409)
  f.db.run("DELETE FROM attendance WHERE id='night-demo'")
  const delta = await client(path + '&cursor=' + initial.nextCursor)
  assert.deepEqual(delta.data, [{ id: row.id, record: null, operation: 'remove' }])
})
test('待生效与需复核可增量读取，隐藏员工原始档案与异常原因', async (t) => {
  const { applyDue } = await import('./flows.js')
  const f = await fixture(t)
  const { client } = await grant(f, 'staff', ['workflows:read', 'requests:write', 'changes:read'])
  const {
    data: { id },
  } = await client(
    '/api/v1/requests',
    { employeeId: 'e12', type: '晋升', reason: '独立接口验证', targetLevel: 'P9', startDate: '2035-05-06' },
    201,
    { 'Idempotency-Key': 'promote-01' },
  )
  await f.admin('/api/decide', { id, approve: true })
  const path = '/api/v1/changes?resource=workflows'
  const initial = await client(path)
  const pending = initial.data.find((x) => x.id === id).record
  assert.equal(pending.status, '已通过')
  assert.equal(pending.effect, '待生效')
  f.db.run("UPDATE employees SET position='临时岗位' WHERE id='e12'")
  applyDue(f.db, '2035-05-06 12:00:00')
  const next = await client(path + '&cursor=' + initial.nextCursor)
  const blocked = next.data.find((x) => x.id === id).record
  assert.equal(blocked.effect, '需复核')
  assert.ok(blocked.version > pending.version)
  assert.ok(!['issue', 'profile', 'reason', 'firstReviewerId', 'leaveId'].some((k) => k in blocked))
})
test('签发前检查组合权限，绑定账号降权后实时停止销假', async (t) => {
  const f = await fixture(t)
  const expires = f.db.one("SELECT date('now','+30 days') expires").expires
  const base = { name: '校验接口', username: 'manager', expires }
  await f.admin('/api/keys', { ...base, scopes: ['changes:read', 'payroll:read'] }, 403)
  await f.admin('/api/keys', { ...base, scopes: ['workflows:read', 'requests:cancelLeave'] }, 403)
  await f.admin('/api/keys', { ...base, scopes: ['requests:withdraw'] }, 400)
  await f.admin('/api/keys', { ...base, scopes: ['changes:read', 'apps:read'] }, 400)
  const { client } = await grant(f, 'admin', ['workflows:read', 'requests:cancelLeave'])
  f.db.run("UPDATE accounts SET role='manager' WHERE username='admin'")
  assert.deepEqual((await client('/api/v1/me')).data.scopes, ['workflows:read'])
  await client('/api/v1/requests/cancelLeave', {}, 403)
})

test('整月 500 人考勤快照不重复，空中间页能继续，跨页修改和删除可同步', async (t) => {
  const f = await fixture(t)
  f.db.transaction(() => {
    const template = f.db.byId('employees', 'e12')
    for (let i = 127; i <= 500; i++) f.db.put('employees', { ...template, id: 'e' + i, code: 'TEST-' + i })
    f.db.run(`WITH RECURSIVE days(n) AS(VALUES(1) UNION ALL SELECT n+1 FROM days WHERE n<31)
     INSERT INTO attendance(id,employeeId,date,shiftId,inTime,outTime,status)
     SELECT 'sync-'||e.id||'-'||n,e.id,printf('2030-01-%02d',n),'night','20:30','04:30','' FROM employees e CROSS JOIN days`)
  })
  const { client } = await grant(f, 'admin', ['changes:read', 'attendanceDetails:read'])
  const path = '/api/v1/changes?resource=attendanceDetails&month=2030-01&pageSize=200'
  let cursor
  const next = async () => {
    const page = await client(path + (cursor ? '&cursor=' + cursor : ''))
    cursor = page.nextCursor
    return page
  }
  const ids = new Set()
  for (;;) {
    const { data, hasMore } = await next()
    for (const row of data) {
      assert.equal(row.operation, 'upsert')
      assert.ok(!ids.has(row.id))
      ids.add(row.id)
    }
    if (!hasMore) break
  }
  assert.equal(ids.size, 15500)
  const unchanged = await next()
  assert.deepEqual(unchanged.data, [])
  assert.ok(unchanged.hasMore)
  while ((await next()).hasMore) {}
  f.db.run("UPDATE attendance SET inTime='20:41' WHERE id='sync-e99-31'")
  f.db.run("DELETE FROM attendance WHERE id='sync-e1-1'")
  const diff = []
  for (;;) {
    const { data, hasMore } = await next()
    diff.push(...data)
    if (!hasMore) break
  }
  assert.deepEqual(
    diff.map((r) => [r.id, r.operation]),
    [
      ['sync-e1-1', 'remove'],
      ['sync-e99-31', 'upsert'],
    ],
  )
  assert.equal(diff[1].record.lateMinutes, 41)
})
test('主管调离后不得重放原部门申请回执，撤销同步通道前可在授权台查看', async (t) => {
  const f = await fixture(t)
  const { client } = await grant(f, 'manager', ['requests:write', 'workflows:read', 'changes:read'])
  const request = '/api/v1/requests'
  const row = { employeeId: 'e12', type: '加班', startDate: '2030-08-01', hours: 1, reason: '权限核验' }
  const key = { 'Idempotency-Key': 'move-team-1' }
  await client(request, row, 201, key)
  await client('/api/v1/changes?resource=workflows')
  const [info] = (await f.admin('/api/keys')).keys
  assert.equal(info.channels, 1)
  assert.deepEqual(info.effectiveScopes, info.scopes)
  f.db.run(
    "UPDATE employees SET department='研发部' WHERE id=(SELECT employeeId FROM accounts WHERE username='manager')",
  )
  await client(request, row, 403, key)
})

test('请假排休试算使用独立权限，拒绝跨员工读取、伪造与过期确认，审批跳过休息日', async (t) => {
  const f = await fixture(t)
  const { client } = await grant(f, 'staff', [
    'leaveCalendar:read',
    'requests:write',
    'workflows:read',
    'attendance:read',
  ])
  const old = (await grant(f, 'staff', ['leaveAccounts:read', 'requests:write'])).client
  const path = '/api/v1/leaveCalendar?employeeId=e12&startDate=2031-07-31&endDate=2031-08-02'
  await old(path, undefined, 403)
  await client(path.replace('e12', 'e1'), undefined, 403)
  await client(path.replace('2031-08-02', '2033-08-02'), undefined, 400)
  await client(path + '&balance=1', undefined, 400)
  const { data: preview } = await client(path)
  assert.equal(preview.days, 3)
  assert.equal(preview.defaultDays, 3)
  f.db.put('attendance', {
    id: 'calendar-1',
    employeeId: 'e12',
    date: '2031-08-01',
    shiftId: 'night',
    status: '休息',
    inTime: '',
    outTime: '',
  })
  const { data: updated } = await client(path)
  assert.deepEqual(updated.off, ['2031-08-01'])
  assert.equal(updated.days, 2)
  assert.equal(updated.minutes, 960)
  const key = { 'Idempotency-Key': 'calendar-001' }
  const row = {
    type: '请假',
    employeeId: 'e12',
    startDate: '2031-07-31',
    endDate: '2031-08-02',
    leaveKind: '病假',
    reason: '试算后确认',
    calendarToken: updated.token,
  }
  const route = '/api/v1/requests'
  await old(route, row, 403, key)
  await client(route, { ...row, calendarToken: 'abcd' }, 400, key)
  await client(route, { ...row, calendarToken: preview.token }, 409, key)
  const {
    data: { id },
  } = await client(route, row, 201, key)
  await f.admin('/api/decide', { id, approve: true })
  assert.equal((await client('/api/v1/workflows?requestId=' + id)).data[0].days, 2)
  assert.equal(f.db.byId('attendance', 'calendar-1').status, '休息')
  const { data: approved } = await client(path)
  assert.deepEqual(approved.conflicts, ['2031-07-31', '2031-08-02'])
  assert.deepEqual((await client(route, row, 200, key)).data, { id, status: '待审批' })
})

const eventsPath = '/api/v1/events?resource=',
  ackPath = '/api/v1/events/ack'
test('业务事件按主题和签发时点隔离，回滚不留痕，丢包后可重复确认，重放不移动断点', async (t) => {
  const f = await fixture(t)
  const { db } = f,
    path = eventsPath + 'employees',
    resource = 'employees'
  const legacy = await grant(f, 'admin', ['employees:read', 'changes:read'])
  await legacy.client(path, undefined, 403)
  const { client, key } = await grant(f, 'admin', ['events:employees'])
  await client('/api/v1/employees', undefined, 403)
  await client(eventsPath + 'training', undefined, 403)
  const change = () => db.run("UPDATE employees SET position=position||'新' WHERE id='e12'")
  assert.throws(
    () =>
      db.transaction(() => {
        change()
        throw Error('冲突')
      }),
    /冲突/,
  )
  db.run("UPDATE employees SET salary=salary+1 WHERE id='e12'")
  assert.equal((await client(path)).receipt, null)
  const version = db.byId('employees', 'e12').version
  change()
  const newer = await grant(f, 'admin', ['events:employees'])
  change()
  const { receipt, data, hasMore, nextAfter } = await client(path + '&pageSize=1')
  assert.ok(hasMore && receipt && data[0].seq === nextAfter)
  assert.equal(data[0].version, version + 1)
  assert.deepEqual(Object.keys(data[0]).sort(), ['createdAt', 'resourceId', 'seq', 'type', 'version'])
  assert.equal((await client(path)).receipt, receipt)
  assert.deepEqual((await client(path)).data, data)
  const replay = await client(path + '&after=0')
  assert.equal(replay.receipt, null)
  assert.equal(replay.data.length, 2)
  assert.equal((await newer.client(path + '&after=0')).data.length, 1)
  await newer.client(ackPath, { receipt, resource }, 409)
  const body = { receipt, resource }
  await client(ackPath, { ...body, seq: 9 }, 400)
  const confirmed = await client(ackPath, body)
  assert.equal(confirmed.data.checkpoint, nextAfter)
  const second = await client(path)
  assert.deepEqual(second.data, replay.data.slice(1))
  assert.deepEqual(await client(ackPath, body), confirmed)
  await client(ackPath, { resource, receipt: second.receipt })
  await client(ackPath, body, 409)
  assert.equal((await client(path)).receipt, null)
  for (const query of [
    'after=-1',
    'after=0&recover=true',
    'recover=1',
    'pageSize=201',
    'user=1',
    'after=0&after=1',
  ])
    await client(path + '&' + query, undefined, 400)
  await client(path + '&after=999', undefined, 409)
  await f.admin('/api/keys/revoke', { id: key.id })
  await client(path + '&after=0', undefined, 401)
  assert.ok(!db.one('SELECT 1 FROM integration_subscriptions WHERE keyId=?', key.id))
})

test('事件重试、确认及历史重放实时受部门与账号约束，不把调入前历史暴露给新主管', async (t) => {
  const f = await fixture(t),
    { db } = f
  const path = eventsPath + 'employees',
    resource = 'employees'
  const { client } = await grant(f, 'manager', ['events:employees'])
  const staff = await grant(f, 'staff', ['events:employees'])
  db.run("UPDATE employees SET level='L9' WHERE id IN ('e12','e1')")
  const first = await client(path)
  assert.deepEqual(
    first.data.map((x) => x.resourceId),
    ['e12'],
  )
  assert.deepEqual((await staff.client(path)).data, first.data)
  db.run("UPDATE employees SET department='研发部' WHERE id='e12'")
  assert.deepEqual((await client(path)).data, [])
  assert.deepEqual((await client(path + '&after=0')).data, [])
  await staff.client(path, undefined, 403)
  await staff.client(ackPath, { resource, receipt: first.receipt }, 403)
  db.run("UPDATE employees SET department='生产部' WHERE id='e1'")
  assert.equal((await client(path + '&after=0')).data.length, 1)
  db.run(
    "UPDATE employees SET department='研发部' WHERE id=(SELECT employeeId FROM accounts WHERE username='manager')",
  )
  await client(path + '&after=0', undefined, 403)
  await client(ackPath, { resource, receipt: first.receipt }, 403)
  assert.deepEqual((await client('/api/v1/me')).data.scopes, [])
})
test('断点越过保留窗口会明确拒绝，重放可补读保留区间，核对后才能恢复推进', async (t) => {
  const f = await fixture(t),
    { db } = f
  const { client } = await grant(f, 'admin', ['events:departments'])
  const path = eventsPath + 'departments',
    resource = 'departments'
  db.run("UPDATE departments SET head='新负责人'")
  const first = await client(path + '&pageSize=1')
  db.run("UPDATE integration_events SET createdAt='2000-01-01 12:00:00' WHERE seq<=2")
  await client(path, undefined, 409)
  await client(ackPath, { resource, receipt: first.receipt }, 409)
  await client(path + '&after=1', undefined, 409)
  assert.equal((await client(path + '&after=0')).data[0].seq, 3)
  await client(path, undefined, 409)
  const second = await client(path + '&recover=true')
  assert.equal(second.data[0].seq, 3)
  assert.equal(second.receipt, (await client(path)).receipt)
  await client(ackPath, { resource, receipt: second.receipt })
  assert.equal((await client(path)).receipt, null)
})
test('考勤、审批、学习任务、绩效与发布薪酬各自落事件，不含原始载荷或工资草稿', async (t) => {
  const f = await fixture(t),
    { db } = f
  const resources = ['attendance', 'training', 'reviews', 'workflows', 'payroll']
  await f.admin(
    '/api/keys',
    { username: 'manager', name: '拒绝', expires: '2030-01-02', scopes: ['events:payroll'] },
    403,
  )
  const { client } = await grant(
    f,
    'admin',
    resources.map((r) => 'events:' + r),
  )
  db.put('attendance', {
    id: 'ev-night',
    employeeId: 'e12',
    date: '2031-02-01',
    shiftId: 'night',
    status: '',
  })
  db.run("UPDATE attendance SET actualBreakMinutes=10 WHERE id='ev-night'")
  db.run("DELETE FROM attendance WHERE id='ev-night'")
  db.run(
    "UPDATE talent_tasks SET status='已结业',version=version+1 WHERE id=(SELECT id FROM talent_tasks WHERE status<>'已结业' LIMIT 1)",
  )
  db.run("UPDATE request_flow SET effect='需复核' WHERE id=(SELECT id FROM request_flow LIMIT 1)")
  db.run('UPDATE reviews SET score=19.35 WHERE id=(SELECT id FROM reviews LIMIT 1)')
  const pay = db.one('SELECT * FROM payroll LIMIT 1')
  for (const action of ['生成工资草稿', '发布工资单', '更正重发工资单', '作废已发布工资单'])
    db.put('pay_events', {
      id: action,
      action,
      slipId: pay.id,
      employeeId: pay.employeeId,
      internal: 0,
      reason: '不可泄漏',
    })
  for (const resource of resources) {
    const page = await client(eventsPath + resource)
    const actions =
      resource === 'attendance'
        ? ['created', 'updated', 'deleted']
        : resource === 'payroll'
          ? ['published', 'corrected', 'voided']
          : ['updated']
    assert.deepEqual(
      page.data.map((x) => x.type),
      actions.map((a) => resource + '.' + a),
    )
    assert.ok(!JSON.stringify(page.data).includes('不可泄漏'))
  }
})

test('自建应用对外保留三元组并仅返回公开的可选规则和版本', async (t) => {
  const f = await fixture(t)
  const { client } = await grant(f, 'staff', ['apps:read'])
  const app = {
    id: 'custom-proof',
    name: '园区预约',
    group: '自建应用',
    access: 'personal',
    title: '预约',
    detail: '说明',
    stages: ['待确认', '已确认'],
    extra: [['field0', '园区', 'text']],
    version: 3,
    fieldRules: {
      field0: { required: false, options: ['东区', '西区'], privateNote: '内部配置' },
      other: { required: true },
    },
  }
  f.db.put('app_definitions', { id: app.id, spec: JSON.stringify(app), archived: 0 })
  const item = (await client('/api/v1/apps')).data.find((x) => x.id === app.id)
  assert.equal(item.version, 3)
  assert.deepEqual(item.extra, app.extra)
  assert.deepEqual(item.fieldRules, { field0: { required: false, options: ['东区', '西区'] } })
  const { default: Ajv } = await import('ajv/dist/2020.js')
  const { readFileSync } = await import('node:fs')
  const spec = JSON.parse(readFileSync(new URL('../docs/openapi.json', import.meta.url)))
  const validate = new Ajv({ strict: false, validateFormats: false }).compile(spec.components.schemas.App)
  assert.ok(validate(item), JSON.stringify(validate.errors))
})
