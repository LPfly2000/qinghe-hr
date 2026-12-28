import test from 'node:test'
import assert from 'node:assert/strict'
import { QingheClient, QingheError } from './index.js'

const options = { baseUrl: 'https://api.example.org/hr/', token: 'qh_ExampleForTestsOnly' }
test('密钥不出现在实例序列化内容，拒绝明文远程地址与凭证嵌入', () => {
  const client = new QingheClient(options)
  assert.ok(!JSON.stringify(client).includes(options.token))
  for (const baseUrl of [
    'http://api.example.org',
    'https://user@api.example.org',
    'https://api.example.org?token=text',
  ]) {
    assert.throws(() => new QingheClient({ ...options, baseUrl }), TypeError)
  }
})
test('本地校验无效的筛选参数、页码、月份与幂等键', async (t) => {
  const mock = t.mock.method(globalThis, 'fetch', () => {
    throw Error('不应联网')
  })
  const client = new QingheClient(options)
  await assert.rejects(client.list('attendance'), TypeError)
  await assert.rejects(client.list('attendance', { month: '2026-13' }), TypeError)
  await assert.rejects(client.list('employees', { month: '2026-01' }), TypeError)
  await assert.rejects(client.list('employees', { page: 0 }), RangeError)
  await assert.rejects(client.list('employees', { pageSize: 201 }), RangeError)
  await assert.rejects(client.list('keys'), TypeError)
  await assert.rejects(client.createRequest({ employeeId: 'abc' }, 'x'), TypeError)
  await assert.rejects(client.createRequest({}, 'valid-key'), TypeError)
  await assert.rejects(client.list('attendance', { month: '2200-01' }), TypeError)
  assert.equal(mock.mock.callCount(), 0)
})
test('支持反向代理路径、安全传输设置与查询参数转义', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, optionsIn) => {
    assert.equal(url, 'https://api.example.org/hr/api/v1/records?page=2&pageSize=1&app=A%26B')
    assert.equal(optionsIn.headers.Authorization, 'Bearer ' + options.token)
    assert.equal(optionsIn.credentials, 'omit')
    assert.equal(optionsIn.redirect, 'error')
    return Response.json({ page: 2, pageSize: 1, total: 2, data: [{ id: 'second' }] })
  })
  const result = await new QingheClient(options).list('records', { page: 2, pageSize: 1, app: 'A&B' })
  assert.equal(result.data[0].id, 'second')
})
test('错误保留状态，拒绝格式不符的分页响应', async (t) => {
  const responses = [
    Response.json({ error: '等待重试' }, { status: 429, headers: { 'Retry-After': '42' } }),
    new Response('not found', { status: 404 }),
    Response.json({ page: 2, pageSize: 50, total: 0, data: [] }),
  ]
  t.mock.method(globalThis, 'fetch', async () => responses.shift())
  const client = new QingheClient(options)
  await assert.rejects(
    client.me(),
    (e) =>
      e instanceof QingheError &&
      e.status === 429 &&
      e.retryAfterSeconds === 42 &&
      e.message === '等待重试',
  )
  await assert.rejects(client.me(), (e) => e instanceof QingheError && e.status === 404)
  await assert.rejects(client.list('employees'), (e) => e instanceof QingheError && e.status === 200)
})
test('增量拉取支持空的中间页，拒绝错误资源、游标与版本', async (t) => {
  const client = new QingheClient(options)
  const first = 'a'.repeat(36),
    next = 'b'.repeat(36)
  const mock = t.mock.method(globalThis, 'fetch', async (url) => {
    const params = new URL(url).searchParams
    const hasMore = !params.has('cursor')
    assert.equal(params.get('resource'), 'workflows')
    if (!hasMore) assert.equal(params.get('cursor'), first)
    return Response.json({ data: [], hasMore, nextCursor: hasMore ? first : next })
  })
  await assert.rejects(client.changes('attendanceDetails'), TypeError)
  await assert.rejects(client.changes('payroll'), TypeError)
  await assert.rejects(client.changes('employees', { cursor: '' }), TypeError)
  await assert.rejects(client.withdraw({ id: 'a' }, 'valid-key'), TypeError)
  await assert.rejects(client.cancelLeave({ id: 'a', version: 1 }, 'valid-key'), TypeError)
  assert.equal(mock.mock.callCount(), 0)
  const pages = []
  for await (const page of client.changePages('workflows')) pages.push(page.nextCursor)
  assert.deepEqual(pages, [first, next])
})

test('建单只发允许字段，回执须与原应用版本相符', async t => {
  const row = {app:'custom-test', appVersion:3, employeeId:'e12', title:'备料',due:'2027-02-01', field11:20}
  const key = 'erp-prep-007'
  const client = new QingheClient(options)
  const replies = [
    {id:'record',app:'custom-other', appVersion:3},
    {id:'record',app:row.app,appVersion:2},
    {id:'record',app:row.app,appVersion:3},
  ]
  const spy = t.mock.method(globalThis, 'fetch', async (url, optionsIn) => {
    assert.equal(url,'https://api.example.org/hr/api/v1/records')
    assert.deepEqual(JSON.parse(optionsIn.body),row)
    assert.equal(optionsIn.headers['Idempotency-Key'],key)
    return Response.json({data:replies.shift()})
  })
  for(const patch of [{app:'contract'},{appVersion:0},{id:'123'},{title:''},{field12:'x'},{status:'已完成'},{field11:NaN}])
    await assert.rejects(client.createRecord({...row,...patch},key),TypeError)
  await assert.rejects(client.createRecord(row,'bad'),TypeError)
  assert.equal(spy.mock.callCount(),0)
  await assert.rejects(client.createRecord(row,key),QingheError)
  await assert.rejects(client.createRecord(row,key),QingheError)
  assert.equal((await client.createRecord(row,key)).replayed,true)
})
