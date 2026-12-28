import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from './index.js'
import { connect, day, now } from './db.js'

async function fixture(t, demo = true) {
  const db = connect(':memory:', demo, 'qa-local-demo-pass')
  const server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  })
  const base = 'http://127.0.0.1:' + server.address().port + '/api/'
  async function client(role) {
    let cookie = '',
      identity = ''
    async function request(path, body, status = 200) {
      const response = await fetch(base + path, {
        method: body ? 'POST' : 'GET',
        headers: { cookie, 'X-QH-Context': identity, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const result = await response.json()
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
      identity = response.headers.get('X-QH-Context') || identity
      if (status === null) return response.status
      assert.equal(response.status, status, path + ' ' + (result.error || ''))
      return result
    }
    if (role)
      await request('login', { username: role, password: demo ? 'Qinghe2026!' : 'qa-local-demo-pass' })
    return Object.assign(request, {
      service: (body, status) => request('service', body, status),
      item: (id, status) => request('service/item?id=' + id, undefined, status),
    })
  }
  const a = await client('admin'),
    s = demo && (await client('staff')),
    m = demo && (await client('manager'))
  return { a, s, m, db, client }
}
const number = '19900000001'
const apply = async (s) =>
  s.service({ action: 'phone', phone: number, version: (await s.service()).employee.version })
test('员工服务按本人隔离，主管和管理员也不能在个人视图看到其他人工资或服务工单', async (t) => {
  const { a, s, m, db, client } = await fixture(t)
  await (await client(null)).service(undefined, 401)
  const { id } = await apply(s)
  for (const actor of [s, m, a]) {
    const r = await actor.service()
    assert.ok(!('salary' in r.employee))
    assert.equal(
      r.payroll.length,
      db.one("SELECT COUNT(*) AS n FROM payroll WHERE employeeId=? AND status='已发布'", r.employee.id).n,
    )
    for (const row of (await actor('service/inbox')).rows) assert.equal(row.employeeId, r.employee.id)
  }
  await m.item(id, 403)
  await m('service/inbox?scope=hr', undefined, 403)
  await s('service/inbox?scope=hr', undefined, 403)
  assert.equal((await a.item(id)).proposed, number)
  assert.ok(!JSON.stringify(await a('service/inbox?scope=hr')).includes(number))
  await s.service({ employeeId: 'e11', action: 'ticket', title: '资料核对', message: '核对工号' }, 400)
})
test('手机更正通过立即变更本人号码，审批回避、并发与审计去敏', async (t) => {
  const { a, m, s, db } = await fixture(t)
  const old = (await s.service()).employee
  await s.service({ action: 'phone', phone: 'abc', version: old.version }, 400)
  const { id } = await apply(s)
  assert.equal((await s.service()).employee.phone, old.phone)
  await s.service({ action: 'phone', phone: number, version: old.version }, 409)
  const b = { id, action: 'approve', message: '已当面核对', version: 1 }
  await s.service(b, 403)
  await m.service(b, 403)
  await a.service({ ...b, message: '' }, 400)
  await a.service(b)
  await a.service(b, 409)
  assert.equal((await s.service()).employee.phone, number)
  assert.ok((await s.service()).employee.version > old.version)
  const after = await s.item(id)
  assert.equal(after.status, '已通过')
  assert.equal(after.events.length, 2)
  assert.equal(db.byId('phone_changes', id).proposed, '')
  for (const table of ['notices', 'logs', 'service_events'])
    assert.ok(!JSON.stringify(db.all('SELECT * FROM ' + table)).includes(number))
  assert.equal(db.one("SELECT count(*) AS n FROM notices WHERE target=? AND kind='service'", id).n, 2)
})
test('过期档案保护、驳回重提、员工撤回、离职作废', async (t) => {
  const { a, s, db } = await fixture(t)
  const { id } = await apply(s)
  const e = (await s.service()).employee
  db.run("UPDATE employees SET position='新岗位' WHERE id=?", e.id)
  assert.ok((await a.item(id)).stale)
  await a.service({ action: 'approve', id, version: 1, message: '核实' }, 409)
  await a.service({ action: 'reject', id, version: 1, message: '请重提' })
  assert.equal((await s.item(id)).events.at(-1).message, '请重提')
  const next = await apply(s)
  await s.service({ action: 'withdraw', id: next.id, version: 1 })
  assert.equal((await s.item(next.id)).status, '已撤回')
  const third = await apply(s)
  db.run("UPDATE employees SET status='离职' WHERE id=?", e.id)
  assert.equal((await a.item(third.id)).status, '已失效')
  await a.service({ action: 'approve', version: 1, id: third.id, message: '确认' }, 409)
})
test('本人为唯一管理员时不产生死单，增加其他管理员后仍不可自审', async (t) => {
  const { a, db, m } = await fixture(t)
  assert.equal((await a.service()).canSubmit, false)
  await a.service({ action: 'phone', phone: number, version: (await a.service()).employee.version }, 409)
  db.run("UPDATE accounts SET role='admin' WHERE username='manager'")
  const { id } = await apply(a)
  const b = { id, action: 'approve', message: '核实通过', version: 1 }
  await a.service(b, 403)
  assert.ok(!(await a('service/inbox?scope=hr')).rows.some((x) => x.id === id))
  await m.service(b)
  assert.equal((await a.service()).employee.phone, number)
})
test('服务台同一台账受理、补充、证明样稿、关闭和旧版本保护', async (t) => {
  const { s, a, m, db } = await fixture(t)
  const body = { action: 'ticket', title: '在职证明', message: '需要工作证明' }
  const { id } = await s.service(body)
  await s.service(body, 409)
  await m.item(id, 403)
  const update = (action, version) => ({ id, version, message: '核对' + version, action })
  await s.service(update('answer', 1), 403)
  await a.service(update('accept', 1))
  await s.service(update('ask', 1), 409)
  await a.service({ ...update('draft', 2), preview: '过期证明' }, 409)
  await a.service({ ...update('draft', 2), preview: (await a.item(id)).preview })
  const proof = (await s.item(id)).events.at(-1)
  const draft = JSON.parse(proof.draft)
  assert.equal(draft.name, (await s.service()).employee.name)
  assert.ok(!('phone' in draft))
  await s.service(update('ask', 3))
  await a.service(update('answer', 4))
  assert.equal((await s.item(id)).reply, '核对4')
  await s.service(update('close', 5))
  assert.equal(db.byId('extensions', id).status, '已关闭')
  await s.service(update('ask', 6), 409)
})
test('通用工单的回复同步可见，非在职证明与普通咨询不允许出具样稿', async (t) => {
  const { s, a } = await fixture(t)
  const { id } = await s.service({ action: 'ticket', title: '合同咨询', message: '核实续签时间' })
  const r = await s.item(id)
  await a.service({ action: 'draft', id, version: r.version, message: '办理' }, 409)
  await a('record', { ...r, app: 'request', reply: '已核实', status: '已答复' })
  assert.equal((await s.item(id)).reply, '已核实')
  await s.service({ action: 'ask', id, version: r.version, message: '核对' }, 409)
})
test('按员工检索、分页无重叠，管理员受理列表不混入本人数据', async (t) => {
  const { s, a, m } = await fixture(t)
  for (let i = 0; i < 24; i++)
    await s.service({ action: 'ticket', title: '合同咨询', message: '请核对合同 ' + i })
  await m.service({ action: 'ticket', title: '合同咨询', message: '主管本人' })
  const first = await a('service/inbox?scope=hr&search=QH0012&page=1')
  const second = await a('service/inbox?scope=hr&search=QH0012&page=2')
  assert.equal(first.rows.length, 20)
  assert.equal(new Set([...first.rows, ...second.rows].map((x) => x.id)).size, first.count)
  assert.equal((await m('service/inbox')).count, 1)
  assert.equal((await a('service/inbox')).count, 0)
  await a('service/inbox?scope=hr&page=0', undefined, 400)
})
test('管理员直接变更手机号时原更正失效，不能写入或在意见中保存过期号码', async (t) => {
  const { s, a, db } = await fixture(t)
  const { id } = await apply(s)
  await a.service({ action: 'approve', version: 1, id, message: number }, 400)
  const e = (await s.service()).employee
  db.run("UPDATE employees SET phone='19900000002' WHERE id=?", e.id)
  assert.equal((await s.item(id)).status, '已失效')
  await a.service({ action: 'approve', version: 1, id, message: '核对' }, 409)
  assert.equal((await s.service()).employee.phone, '19900000002')
})
