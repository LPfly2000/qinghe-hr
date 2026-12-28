// 对应 docs/扩展指南.md。只通过临时实例的内部网页接口与正式 SDK 操作。
// 不使用环境中的企业数据库、URL、接口密钥或固定端口。
import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { day } from '../server/db.js'
import { QingheClient } from '../sdk/index.js'

test('扩展示例 · 工装申领从建表单、ERP 建单到提醒、升级和归档', async (t) => {
  const f = await fixture(t, { file: ':memory:', demo: true })
  const { a: admin, s: employee, m: manager } = await f.roles()
  // 该映射只属于内存演示库。实际集成从企业自己的员工映射表取得档案 id。
  const employeeId = 'e12'
  const design = {
    name: '工装申领',
    title: '品类',
    access: 'service',
    stages: '待受理 / 制作中 / 已发放',
    detail: '办理说明',
    lead: 3,
    tip: '核对尺寸及件数，发放后请本人确认',
    extra: [
      { label: '尺寸', type: 'choice', options: ['XS', 'S', 'M', 'L', 'XL', 'XXL'] },
      { label: '件数', type: 'count' },
      { label: '补充规格', type: 'text', required: false },
    ],
  }

  // 1. 模拟后台管理员创建应用。designer 与 keys 是网页接口，不能用 SDK 密钥操作。
  await employee('designer', design, 403)
  const { id, version } = await admin('designer', design)
  const { token } = await admin('keys', {
    name: '工装申领演示',
    username: 'staff',
    scopes: ['apps:read', 'records:read', 'records:create'],
    appIds: [id],
    expires: day(f.today, 7),
  })
  const client = new QingheClient({ baseUrl: f.root, token })
  assert.deepEqual((await client.me()).appIds, [id])
  await assert.rejects(client.list('employees'), { status: 403 })

  // 2. ERP 先校验当前配置，明确字段含义。服务端将单选编译成 text + options。
  const { data: [app] } = await client.list('apps')
  assert.equal(app.id, id)
  assert.equal(app.version, version)
  assert.deepEqual(app.extra, [
    ['field0', '尺寸', 'text'],
    ['field1', '件数', 'count'],
    ['field2', '补充规格', 'text'],
  ])
  assert.ok(app.fieldRules.field0.options.includes('M'))
  assert.equal(app.fieldRules.field2.required, false)
  const order = {
    app: id,
    appVersion: version,
    employeeId,
    title: '长袖工装',
    due: day(f.today, 3),
    field0: 'M',
    field1: 2,
  }
  const key = 'uniform-demo-001'
  await assert.rejects(client.createRecord({ ...order, field1: 0 }, key), { status: 400 })
  const receipt = await client.createRecord(order, key)
  assert.equal(receipt.replayed, false)
  const recordId = receipt.data.id
  await assert.rejects(client.createRecord({ ...order, field1: 3 }, key), { status: 409 })
  const lookup = async () => (await client.list('records', { recordId })).data[0]
  const initial = await lookup()
  assert.equal(initial.status, '待受理')
  assert.equal(initial.field1, 2)
  assert.equal('field2' in initial, false)
  const list = 'list/apps?app=' + id
  assert.equal((await employee(list)).total, 1)
  assert.equal((await manager(list)).total, 0)
  await employee('record', { ...initial, appVersion: version, status: '已发放' }, 403)

  // 3. 默认跟进助手和额外配置的企业规则分别按查看者权限计算。
  const reminders = (who, agent) => who('list/insights?' + new URLSearchParams({ agent }))
  const auto = design.name + ' · 跟进'
  assert.equal((await reminders(employee, auto)).total, 1)
  const path = 'assistants/rules'
  const rule = {
    name: '待领工装',
    source: 'record',
    appId: id,
    audience: 'company',
    mode: 'date',
    before: 3,
    after: 7,
  }
  const { preview, count } = await admin(path + '/preview', { rule })
  assert.equal(count, 1)
  const watch = await admin(path, { rule, preview })
  assert.equal((await reminders(employee, watch.name)).total, 1)
  assert.equal((await reminders(manager, watch.name)).total, 0)

  // 4. 追加字段及中间状态。旧记录不回填，旧表单不能覆盖当前数据。
  const changes = {
    ...design,
    id,
    version,
    mode: 'configure',
    stages: '待受理 / 制作中 / 待领取 / 已发放',
    extra: [...design.extra, { label: '领取点', type: 'text', required: false }],
  }
  const next = await admin('designer', changes)
  assert.equal(next.version, 2)
  assert.equal((await admin('designer?app=' + id + '&version=1')).definition.extra.length, 3)
  assert.equal('field3' in (await lookup()), false)
  await admin('record', { ...initial, appVersion: version, status: '已发放' }, 409)
  await assert.rejects(client.createRecord(order, 'uniform-demo-002'), { status: 409 })

  // 旧请求原样重送只重放回执。新增请求须重新检查表单及版本。
  const retried = await client.createRecord(order, key)
  assert.equal(retried.replayed, true)
  assert.equal(retried.data.id, recordId)
  assert.equal((await employee(list)).total, 1)
  const blocked = (await admin(path)).rules.find((r) => r.id === watch.id)
  assert.ok(blocked.blocked)
  const updatedRule = { ...rule, id: watch.id, version: watch.version }
  const check = await admin(path + '/preview', { rule: updatedRule })
  await admin(path, { rule: updatedRule, preview: check.preview })

  // 5. 管理员在网页处理。appVersion 是配置版本，version 是某条记录的版本。
  const row = (await admin(list)).items[0]
  const update = { ...row, appVersion: next.version, status: '待领取', field3: '一号库房' }
  await admin('record', update)
  await admin('record', update, 409)
  const current = (await admin(list)).items[0]
  await admin('record', { ...current, appVersion: next.version, status: '已发放', reply: '已交付 2 件' })
  const final = await lookup()
  assert.equal(final.status, '已发放')
  assert.equal(final.field3, '一号库房')
  assert.equal(final.reply, '已交付 2 件')
  assert.equal((await reminders(employee, auto)).total, 0)
  assert.equal((await reminders(employee, watch.name)).total, 0)

  // 6. 归档不清除历史。恢复以新版本开放，旧密钥若不再需要须显式撤销。
  const archived = await admin('designer', { id, version: next.version, archived: true })
  await employee(list, undefined, 404)
  assert.equal((await client.list('apps')).total, 0)
  assert.equal((await admin(list)).items[0].id, recordId)
  const restored = await admin('designer', { id, version: archived.version, archived: false })
  assert.equal(restored.version, 4)
  assert.equal((await employee(list)).items[0].status, '已发放')
  assert.equal((await client.list('apps')).data[0].version, restored.version)
  const { keys } = await admin('keys')
  const granted = keys.find((k) => k.name === '工装申领演示')
  await admin('keys/revoke', { id: granted.id })
  await assert.rejects(client.me(), { status: 401 })
})
