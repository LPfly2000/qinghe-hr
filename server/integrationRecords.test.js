import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Ajv from 'ajv/dist/2020.js'
import { fixture } from '../tests/fixture.mjs'
import { QingheClient } from '../sdk/index.js'
import { day } from './db.js'
import { snapshot } from './backup.js'
import { recordScopes } from './integrationRecords.js'

const spec = JSON.parse(readFileSync(new URL('../docs/openapi.json', import.meta.url)))
const validator = new Ajv({ strict: false, validateFormats: false })
const checkInput = validator.compile(spec.components.schemas.CreateRecord)
const checkOutput = validator.compile(spec.components.schemas.RecordReceipt)
const design = {
  name: '园区配送',
  title: '配送单',
  access: 'team',
  stages: '待调度/已完成',
  extra: [
    { label: '配送区', type: 'choice', options: ['东区', '西区'] },
    { label: '箱数', type: 'count' },
    { label: '运费', type: 'money', required: false },
    { label: '配送日期', type: 'date', required: false },
  ],
}
const entry = (app) => ({
  app,
  appVersion: 1,
  employeeId: 'e12',
  title: '物资入仓',
  due: '2028-02-29',
  field0: '东区',
  field1: 5,
})
async function prepare(f) {
  const a = await f.login()
  const grant = async (appIds, username = 'admin', status = 200, scopes = recordScopes) => {
    const { token } = await a(
      'keys',
      { name: '内部 ERP', username, expires: day(f.today, 10), appIds, scopes },
      status,
    )
    if (token) return { token, client: new QingheClient({ baseUrl: f.root, token }) }
  }
  const write = async (token, row, key, status) => {
    const response = await fetch(f.root + '/api/v1/records', {
      method: 'POST',
      headers: {
        Authorization: 'Bearer ' + token,
        'Content-Type': 'application/json',
        ...(key ? { 'Idempotency-Key': key } : {}),
      },
      body: JSON.stringify(row),
    })
    const body = await response.json()
    assert.equal(response.status, status, JSON.stringify(body))
    if (status < 300) assert.ok(checkOutput(body), JSON.stringify(checkOutput.errors))
    else assert.ok(body.error)
    return body.data
  }
  return { a, grant, write }
}

test('建单授权必须限定单个自建应用，拒绝内置业务、错配角色及额外权限', async (t) => {
  const f = await fixture(t)
  const { a, grant, write } = await prepare(f)
  const { id } = await a('designer', design)
  const other = (await a('designer', { ...design, name: '其他配送' })).id
  await grant(undefined, 'admin', 400)
  await grant([id, other], 'admin', 400)
  await grant([id], 'admin', 400, ['records:create'])
  await grant([id], 'admin', 400, [...recordScopes, 'employees:read'])
  await grant([id], 'staff', 403)
  for (const app of ['benefit', 'contract', 'piece', 'custom-no-such-app']) await grant([app], 'admin', 403)
  const old = await grant(undefined, 'admin', 200, ['apps:read', 'records:read'])
  await write(old.token, entry(id), 'erp-order-old', 403)
  const { client, token } = await grant([id], 'manager')
  assert.deepEqual((await client.me()).appIds, [id])
  assert.deepEqual(
    (await client.list('apps')).data.map((a) => a.id),
    [id],
  )
  for (const app of [other, 'contract', 'leave', 'asset', 'benefit', 'learning', 'piece', 'cost']) {
    await write(token, entry(app), 'erp-order-010', 403)
    await assert.rejects(client.list('records', { app }), (e) => e.status === 403)
  }
  await write(token, { ...entry(id), employeeId: 'e1' }, 'erp-order-010', 403)
  await assert.rejects(client.list('employees'), (e) => e.status === 403)
  assert.equal(f.db.one('SELECT COUNT(*) AS n FROM integration_record_receipts').n, 0)
})

test('严格校验、事务回滚、并发重试、版本变动、换钥和按编号读取实时状态', async (t) => {
  const f = await fixture(t)
  const { a, grant, write } = await prepare(f)
  const { id } = await a('designer', design)
  const { client, token } = await grant([id], 'manager')
  const row = entry(id),
    key = 'erp-receive-001'
  assert.ok(checkInput(row))
  assert.ok(!checkInput({ ...row, status: '已完成' }))
  await write(token, row, null, 400)
  await write(token, row, 'invalid', 400)
  for (const patch of [
    { id: 'injected' },
    { status: '已完成' },
    { reply: '回复' },
    { version: 1 },
    { field4: 1 },
    { field11: true },
    { field0: '其他' },
    { field1: 1.5 },
    { field1: 0 },
    { field1: '0x42' },
    { field2: -0.1 },
    { field2: 1.234 },
    { field3: '2027-02-29' },
    { field0: undefined },
    { field2: null },
    { title: ' ' },
    { detail: {} },
    { appVersion: undefined },
    { due: '2027-02-29' },
  ])
    await write(token, { ...row, ...patch }, key, 400)
  await write(token, { ...row, appVersion: 2 }, key, 409)
  const count = (table) => f.db.one('SELECT COUNT(*) AS n FROM ' + table).n
  const before = ['extensions', 'app_events', 'integration_record_receipts'].map(count)
  f.db.run(
    "CREATE TRIGGER test_erp_rollback BEFORE INSERT ON integration_record_receipts BEGIN SELECT RAISE(ABORT,'模拟回执写入失败'); END",
  )
  const failure = t.mock.method(console, 'error', () => {})
  await write(token, row, key, 500)
  failure.mock.restore()
  assert.equal(failure.mock.callCount(), 1)
  assert.match(failure.mock.calls[0].arguments[0].message, /模拟回执写入失败/)
  f.db.run('DROP TRIGGER test_erp_rollback')
  assert.deepEqual(['extensions', 'app_events', 'integration_record_receipts'].map(count), before)
  const results = await Promise.all(Array.from({ length: 4 }, () => client.createRecord(row, key)))
  assert.equal(results.filter((x) => x.replayed).length, 3)
  const recordId = results[0].data.id
  assert.ok(results.every((x) => x.data.id === recordId))
  assert.deepEqual(
    ['extensions', 'app_events', 'integration_record_receipts'].map(count),
    before.map((x) => x + 1),
  )
  const current = await client.list('records', { recordId })
  assert.equal(current.total, 1)
  assert.equal(current.data[0].status, '待调度')
  assert.equal(current.data[0].field1, 5)
  assert.ok(!('field2' in current.data[0]))
  await a('record', { ...row, id: recordId, version: 1, status: '已完成' })
  await a('designer', { ...design, id, version: 1, mode: 'configure', tip: '新版说明' })
  await write(token, row, 'erp-receive-002', 409)
  await write(token, { ...row, appVersion: 2 }, key, 409)
  const rotated = await grant([id], 'manager')
  const replay = await write(rotated.token, Object.fromEntries(Object.entries(row).reverse()), key, 200)
  assert.equal(replay.id, recordId)
  assert.equal((await client.list('records', { recordId })).data[0].status, '已完成')
  assert.equal((await client.list('records', { recordId, employeeId: 'e1' })).total, 0)
  assert.equal((await client.list('records', { recordId: 'does-not-exist' })).total, 0)
  assert.equal(
    f.db.one(
      "SELECT count(*) AS n FROM logs WHERE action='接口新建业务记录' AND detail LIKE ?",
      '%' + recordId,
    ).n,
    1,
  )
  assert.ok(!JSON.stringify(f.db.all('SELECT * FROM integration_record_receipts')).includes(key))
  await a('designer', { id, version: 2, archived: true })
  assert.deepEqual((await client.me()).appIds, [])
  assert.ok(!(await client.me()).scopes.includes('records:create'))
  await write(token, row, key, 403)
  assert.equal((await client.list('records', { recordId })).total, 0)
  await a('designer', { id, version: 3, archived: false })
  await write(token, row, key, 200)
  f.db.run("UPDATE employees SET department=(SELECT department FROM employees WHERE id='e1') WHERE id='e12'")
  await write(token, row, key, 403)
  assert.equal((await client.list('records', { recordId })).total, 0)
  f.db.run("UPDATE accounts SET role='staff' WHERE username='manager'")
  await write(token, { ...row, employeeId: 'e11', appVersion: 4 }, 'erp-receive-004', 403)
  assert.ok(!(await client.me()).scopes.includes('records:create'))
})

test('服务申请仅可代本人提交，重放不重复通知，读写隔离', async (t) => {
  const f = await fixture(t)
  const { a, grant, write } = await prepare(f)
  const { id } = await a('designer', { ...design, access: 'service' })
  const { client, token } = await grant([id], 'staff')
  const row = entry(id),
    key = 'personal-service'
  await write(token, { ...row, employeeId: 'e1' }, key, 403)
  const created = await write(token, row, key, 201)
  await write(token, row, key, 200)
  assert.equal(f.db.one("SELECT count(*) n FROM notices WHERE kind='record' AND target=?", created.id).n, 1)
  const manager = await grant([id], 'manager')
  await write(manager.token, row, key, 403)
  assert.equal((await manager.client.list('records', { recordId: created.id })).total, 0)
  assert.equal((await client.list('records', { recordId: created.id })).total, 1)
  const keyId = (await a('keys')).keys.find((x) => x.username === 'staff').id
  await a('keys/revoke', { id: keyId })
  await write(token, row, key, 401)
})

test('无旧表升级不假造回执，恢复备份旧密钥失效，重签后保留业务去重', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qh-record-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'legacy.sqlite'),
    copy = join(dir, 'backup.sqlite')
  const old = await fixture(t, { file })
  const legacy = await prepare(old)
  const { id } = await legacy.a('designer', design)
  const oldGrant = await legacy.grant(undefined, 'admin', 200, ['apps:read', 'records:read'])
  await legacy.a('record', { ...entry(id), status: '待调度' })
  old.db.run('DROP TABLE integration_record_receipts')
  await old.close()
  const f = await fixture(t, { file })
  const { grant, write } = await prepare(f)
  const legacyClient = new QingheClient({ baseUrl: f.root, token: oldGrant.token })
  assert.equal((await legacyClient.list('records', { app: id })).total, 1)
  assert.equal(f.db.one('SELECT COUNT(*) n FROM integration_record_receipts').n, 0)
  const { token } = await grant([id])
  const row = entry(id),
    key = 'restore-order-003'
  const receipt = await write(token, row, key, 201)
  await snapshot(file, copy)
  await f.close()
  const restored = await fixture(t, { file: copy })
  const next = await prepare(restored)
  await next.write(token, row, key, 401)
  const after = await next.grant([id])
  assert.deepEqual(await next.write(after.token, row, key, 200), receipt)
  assert.equal((await after.client.list('records', { app: id })).total, 2)
  await restored.close()
})
