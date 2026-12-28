import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import Ajv from 'ajv/dist/2020.js'
import { connect, now, day } from './db.js'
import { createApp } from './index.js'

const location = 'attributes',
  config = location + '/configure',
  archive = location + '/archive',
  write = location + '/update',
  query = location + '/query',
  download = location + '/export'
const base = {
  section: '工作安排',
  label: '园区',
  kind: 'choice',
  options: ['东区', '南区'],
  required: true,
  visibility: 'department',
}
const profile = (id = 'e12') => location + '?employeeId=' + id
async function fixture(t) {
  const db = connect(':memory:', true),
    server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  })
  async function client(name, token) {
    let cookie = '',
      context = ''
    async function call(path, body, status = 200) {
      const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
        method: body ? 'POST' : 'GET',
        headers: {
          cookie,
          'Content-Type': 'application/json',
          'X-QH-Context': context,
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        body: JSON.stringify(body),
      })
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
      context = response.headers.get('x-qh-context') || context
      const data = await response.json()
      assert.equal(response.status, status, path + ': ' + JSON.stringify(data).slice(0, 350))
      return data
    }
    if (name) await call('login', { username: name, password: 'Qinghe2026!' })
    return call
  }
  const [admin, manager, staff] = await Promise.all(['admin', 'manager', 'staff'].map((x) => client(x)))
  const add = async (patch) => (await admin(config, { ...base, ...patch })).id
  async function save(values, employeeId = 'e12', status = 200) {
    return admin(write, { employeeId, values, version: (await admin(profile(employeeId))).version }, status)
  }
  async function external(username, scopes = ['attributes:read']) {
    const { token } = await admin('keys', {
      name: '档案接入',
      expires: day(now().slice(0, 10), 7),
      username,
      scopes,
    })
    return client(null, token)
  }
  return { db, admin, manager, staff, save, add, external }
}
test('迁移仅新增独立表，旧档不受影响，未预填任何值，重开保持一致', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'attributes-')),
    file = join(dir, 'old.sqlite')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  let db = connect(file, false, 'Isolated-2026#example')
  const employee = db.byId('employees', 'e1')
  try {
    for (const table of ['attr_history', 'attr_values', 'attr_definitions']) db.run('DROP TABLE ' + table)
    db.run('DELETE FROM schema_migrations WHERE version>=19')
  } finally {
    db.close()
  }
  for (let i = 0; i < 2; i++) {
    db = connect(file, false)
    try {
      assert.deepEqual(db.byId('employees', 'e1'), employee)
      assert.equal(db.one('SELECT COUNT(*) n FROM attr_values').n, 0)
      assert.equal(db.one('SELECT COUNT(*) n FROM attr_definitions').n, 0)
      assert.deepEqual(db.all('PRAGMA foreign_key_check'), [])
    } finally {
      db.close()
    }
  }
})
test('五类字段、中文选项和严格服务器校验，旧档缺失标记、禁止清空必填、并发和整单回滚', async (t) => {
  const { admin, manager, staff, add, save, db } = await fixture(t)
  assert.equal((await admin(location)).fields.length, 0)
  await manager(config, base, 403)
  await staff(config, base, 403)
  await manager(location, undefined, 403)
  for (const options of [
    [],
    ['空', '空'],
    ['A', 'ａ'],
    ['   '],
    Array.from({ length: 51 }, (_, i) => String(i)),
  ])
    await admin(config, { ...base, options }, 400)
  await admin(config, { ...base, external: true, visibility: 'hr' }, 400)
  const a = await add({}),
    b = await add({ label: '服务时长', kind: 'number', options: [] }),
    c = await add({ label: '可外派', kind: 'boolean', options: [] }),
    d = await add({ label: '复核日', kind: 'date', options: [] }),
    e = await add({ label: '办公位', kind: 'text', options: [], required: false })
  await admin(config, { ...base, section: ' 工作安排 ' }, 400)
  const initial = await admin(profile())
  assert.equal((await admin(query, { condition: 'required', q: 'QH0012' })).missing, 1)
  await save({ [e]: '临时工位' })
  await admin(write, { employeeId: 'e12', version: initial.version, values: { [a]: '东区' } }, 409)
  for (const bad of [
    { [a]: '北区' },
    { [b]: '9' },
    { [b]: 2e13 },
    { [c]: 'false' },
    { [d]: '2025-02-29' },
    { [e]: ' '.repeat(301) },
    { unknown: true },
  ])
    await save(bad, 'e12', 400)
  await save({ [a]: '南区', [b]: 0, [c]: false, [d]: '2028-02-29', [e]: '标识值不得出现在日志' })
  const current = await admin(profile())
  assert.equal(current.history.length, 2)
  assert.equal(current.fields.find((x) => x.id === c).value, false)
  assert.equal((await admin(query, { fieldId: b, condition: 'exact', value: 0 })).total, 1)
  assert.equal((await admin(query, { fieldId: c, condition: 'exact', value: false })).total, 1)
  await save({ [a]: '东区', [c]: null }, 'e12', 400)
  assert.equal((await admin(profile())).fields.find((x) => x.id === a).value, '南区')
  assert.ok(
    !JSON.stringify([
      current.history,
      db.all("SELECT * FROM logs WHERE action LIKE '%档案字段%'"),
    ]).includes('标识值不得出现在日志'),
  )
  assert.throws(() => db.run('DELETE FROM attr_history'), /不可删除/)
  await save({ [e]: null })
  assert.equal((await admin(query, { condition: 'missing', fieldId: e, q: 'QH0012' })).total, 1)
  await staff(write, { employeeId: 'e12', version: current.version, values: { [e]: '改' } }, 403)
  await manager(write, { employeeId: 'e12', version: current.version, values: { [e]: '改' } }, 403)
})
test('按人及按字段双层授权，精确筛选、待补计数和导出不能泄露本人私有值，调岗即时生效', async (t) => {
  const { admin, manager, staff, save, add, db } = await fixture(t)
  const shared = await add({}),
    own = await add({ label: '仅自己', visibility: 'self', kind: 'text', options: [] }),
    hidden = await add({ label: '私密条目', visibility: 'hr', kind: 'text', options: [] })
  await save({ [shared]: '南区', [own]: '个人专属', [hidden]: '绝不可泄露' })
  await save({ [own]: '管理者本人' }, 'e11')
  await save({ [shared]: '南区' }, 'e1')
  const me = await staff(profile())
  assert.equal(me.fields.length, 2)
  assert.equal(me.history, undefined)
  assert.equal((await manager(profile())).fields.length, 1)
  await staff(profile('e11'), undefined, 403)
  await manager(profile('e1'), undefined, 403)
  for (const actor of [manager, staff]) {
    await actor(query, { fieldId: hidden, condition: 'missing' }, 403)
    await actor(download, { fieldId: hidden, condition: 'exact', value: '绝不可泄露' }, 403)
    const payload = await actor(download, { status: 'all' })
    assert.ok(!JSON.stringify(payload).includes('绝不可泄露'))
    assert.ok(!JSON.stringify(payload).includes('私密条目'))
    assert.ok(!payload.entries.some((x) => x.id === 'e1'))
  }
  assert.equal((await manager(query, { fieldId: own, condition: 'exact', value: '个人专属' })).total, 0)
  assert.equal((await manager(query, { fieldId: own, condition: 'exact', value: '管理者本人' })).total, 1)
  assert.equal((await manager(query, { fieldId: shared, condition: 'exact', value: '南区' })).total, 1)
  assert.equal((await manager(query, { q: 'QH0012' })).missing, 0)
  assert.ok(!JSON.stringify(await manager(download, {})).includes('个人专属'))
  assert.equal((await admin(query, { fieldId: shared, condition: 'exact', value: '南区' })).total, 2)
  db.run("UPDATE employees SET department='研发部' WHERE id='e12'")
  assert.equal((await manager(query, { fieldId: shared, condition: 'exact', value: '南区' })).total, 0)
  await manager(profile(), undefined, 403)
  assert.equal((await staff(profile())).fields.length, 2)
})
test('归档可恢复，旧单选仅保留不可重新录入，恢复默认关闭外部，定义变化阻断旧页面写入', async (t) => {
  const { admin, add, save, staff, db } = await fixture(t)
  const id = await add({ external: true })
  await save({ [id]: '南区' })
  const old = await admin(profile())
  await admin(config, { ...base, id, version: 1, kind: 'text', options: [] }, 400)
  await admin(config, { ...base, id, version: 1, options: ['北区'], external: true })
  await admin(write, { employeeId: 'e12', values: { [id]: '北区' }, version: old.version }, 409)
  await admin(config, { ...base, id, version: 1 }, 409)
  await save({ [id]: '南区' }, 'e13', 400)
  assert.equal((await staff(profile())).fields[0].retired, true)
  assert.equal((await admin(query, { condition: 'retired' })).total, 1)
  assert.equal((await admin(query, { condition: 'exact', value: '南区', fieldId: id })).total, 1)
  await admin(archive, { id, version: 2, archived: true })
  await admin(archive, { id, version: 2, archived: false }, 409)
  assert.equal((await staff(profile())).fields.length, 0)
  assert.equal((await admin(download, {})).fields.length, 0)
  assert.equal(db.one('SELECT COUNT(*) n FROM attr_values').n, 1)
  await admin(archive, { id, version: 3, archived: false })
  const f = (await admin(profile())).fields[0]
  assert.equal(f.value, '南区')
  assert.equal(f.external, false)
  assert.equal(f.retired, true)
})
test('独立外部只读权限与字段开关，既有接口不附带数据，JS 对照 OpenAPI 验证真实返回值', async (t) => {
  const { external, add, save, admin, db } = await fixture(t)
  const open = await add({ external: true }),
    closed = await add({ label: '仅内部' }),
    own = await add({ label: '本人可查', external: true, visibility: 'self' })
  await save({ [open]: '东区', [closed]: '南区', [own]: '南区' })
  const legacy = await external('admin', ['employees:read']),
    staff = await external('staff'),
    manager = await external('manager'),
    hr = await external('admin')
  const path = 'v1/attributes'
  await legacy(path, undefined, 403)
  assert.ok(!JSON.stringify(await legacy('v1/employees')).includes(open))
  await staff('v1/employees', undefined, 403)
  const page = await staff(path)
  assert.equal(page.total, 2)
  assert.ok(!JSON.stringify(page).includes(closed))
  assert.equal((await manager(path)).total, 1)
  assert.equal((await hr(path + '?employeeId=e12&pageSize=1')).data.length, 1)
  const doc = JSON.parse(readFileSync(new URL('../docs/openapi.json', import.meta.url)))
  const validate = new Ajv({ strict: false, validateFormats: false }).compile({
    components: doc.components,
    $ref: '#/components/schemas/ProfileAttributePage',
  })
  assert.ok(validate(page), JSON.stringify(validate.errors))
  await staff(path + '?fieldId=' + open, undefined, 400)
  await admin(archive, { id: own, version: 1, archived: true })
  assert.equal((await staff(path)).total, 1)
  db.run("UPDATE employees SET department='研发部' WHERE id='e12'")
  assert.equal((await manager(path)).total, 0)
  await admin(config, { ...base, id: open, version: 1, external: false })
  assert.equal((await hr(path)).total, 0)
})
