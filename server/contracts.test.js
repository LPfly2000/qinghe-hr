import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { connect, day, now } from './db.js'
import { createApp } from './index.js'

async function fixture(t) {
  const db = connect(':memory:', true),
    server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const root = 'http://127.0.0.1:' + server.address().port + '/api/'
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  })
  async function client(username) {
    const headers = { 'Content-Type': 'application/json', origin: new URL(root).origin }
    const auth = await fetch(root + 'login', {
      method: 'POST',
      headers,
      body: JSON.stringify({ username, password: 'Qinghe2026!' }),
    })
    assert.equal(auth.status, 200)
    headers.cookie = auth.headers.get('set-cookie').split(';')[0]
    headers['X-QH-Context'] = auth.headers.get('x-qh-context')
    return async (path, body, status = 200) => {
      const result = await fetch(root + path, {
        method: body ? 'POST' : 'GET',
        headers,
        body: JSON.stringify(body),
      })
      const data = await result.json()
      assert.equal(result.status, status, path + ' ' + (data.error || ''))
      return data
    }
  }
  const [a, m, s] = await Promise.all(['admin', 'manager', 'staff'].map(client))
  const info = (id, u = a, status = 200) => u('contracts/detail?id=' + id, undefined, status)
  const e = (employeeId = 'e12') => db.byId('employees', employeeId)
  const draft = (number = 'QA-01', employeeId = 'e12') => ({
    number,
    employeeId,
    empVersion: e(employeeId).version,
    title: '固定期限劳动合同',
    archive: '甲柜·内档-17',
    signed: day(on, -7),
    due: day(on, 14),
    detail: '员工可见摘要',
  })
  const create = (b = draft()) => a('contracts/create', b)
  const verify = (r, employeeId = 'e12') =>
    a('contracts/verify', { ...token(r), empVersion: e(employeeId).version, verified: true })
  return { db, a, s, m, e, info, draft, create, verify }
}
import { applyContracts } from './contracts.js'
const on = now().slice(0, 10)
const token = ({ id, version }) => ({ id, version })

test('员工、主管仅看本人，管理员回避，摘要确认不具签署效力，归档和内部原因隔离', async (t) => {
  const { a, m, s, info, create, draft, verify, db } = await fixture(t)
  const r = await create()
  await a('contracts/create', draft('QA-03', 'e1'), 403)
  await m('contracts/create', draft(), 403)
  await s('contracts/create', draft(), 403)
  await info(r.id, m, 403)
  await m('contracts/read', token(r), 403)
  await a('contracts/read', token(r), 403)
  await s('contracts/verify', { ...token(r), verified: true }, 403)
  assert.equal((await m('contracts')).rows.length, 0)
  assert.equal((await s('contracts')).rows.length, 1)
  assert.equal((await info(r.id)).row.archive, draft().archive)
  await s('contracts/read', token(r))
  await s('contracts/read', token(r), 409)
  assert.equal((await info(r.id)).row.status, '待签署')
  const v = await verify(r)
  await s('contracts/read', token(r), 409)
  assert.equal((await info(r.id)).row.readAt, null)
  await s('contracts/read', token(v))
  const b = draft()
  delete b.employeeId
  const changed = await a('contracts/correct', {
    ...token(v),
    ...b,
    empVersion: (await info(r.id)).row.empVersion,
    verified: true,
    number: 'QA-04',
    reason: '内部原因保密',
  })
  assert.equal(changed.version, 3)
  for (const obj of [
    await s('contracts'),
    await info(r.id, s),
    await s('state'),
    await a('state'),
    await s('workspace?page=业务应用'),
  ]) {
    assert.doesNotMatch(JSON.stringify(obj), /甲柜·内档|内部原因保密/)
  }
  const h = await info(r.id)
  assert.equal(h.events[0].before.number, 'QA-01')
  assert.equal(h.events[0].after.number, 'QA-04')
  assert.throws(() => db.run('DELETE FROM contract_events'), /不可删除/)
  assert.throws(() => db.run("UPDATE contract_events SET reason=''"), /不可更改/)
  assert.throws(
    () => db.run('INSERT OR REPLACE INTO contract_events SELECT * FROM contract_events LIMIT 1'),
    /不可替换/,
  )
})
test('核验、续签、跨日自动接续、幂等与员工档案联动，手工覆盖被阻止', async (t) => {
  const { a, e, info, create, draft, verify, db } = await fixture(t)
  const old = e()
  const first = await create()
  assert.equal(old.contractEnd, e().contractEnd)
  assert.ok((await a('contracts')).manual.includes('e12'))
  const v = await verify(first)
  assert.equal(v.status, '履行中')
  assert.equal(e().contractEnd, draft().due)
  assert.equal(e().version, old.version + 1)
  assert.ok(!(await a('contracts')).manual.includes('e12'))
  assert.throws(() => db.run("UPDATE employees SET contractEnd='' WHERE id='e12'"), /QH_CONTRACT_MANAGED/)
  await a('save', { key: 'employees', row: { ...e(), contractEnd: day(on, 8) } }, 409)
  const b = { ...draft('QA-02'), ...token(v), signed: day(on, 15), due: day(on, 365) }
  delete b.employeeId
  await a('contracts/renew', { ...b, signed: day(on, 14) }, 400)
  await a('contracts/renew', { ...b, signed: day(on, 16) }, 400)
  const second = await a('contracts/renew', b)
  await a('contracts/renew', b, 409)
  await a('contracts/terminate', { ...token(v), empVersion: e().version, reason: '测试', ended: on }, 409)
  assert.equal((await verify(second)).status, '待生效')
  assert.equal((await info(v.id)).row.status, '履行中')
  assert.equal(e().contractEnd, draft().due)
  assert.equal(applyContracts(db, b.signed + ' 00:01:00'), 2)
  assert.equal(applyContracts(db, b.signed + ' 00:02:00'), 0)
  assert.equal((await info(v.id)).row.status, '已续签')
  const child = (await info(second.id)).row
  assert.equal(child.status, '履行中')
  assert.equal(child.previousId, v.id)
  assert.equal(e().contractEnd, b.due)
  assert.equal(
    db.one("SELECT COUNT(*) n FROM employee_changes WHERE employeeId='e12' AND action='合同台账同步'").n,
    2,
  )
  applyContracts(db, day(b.due, 1))
  assert.equal((await info(second.id)).row.status, '已到期')
  assert.deepEqual(db.all('PRAGMA foreign_key_check'), [])
})
test('日期、重复编号、重叠、员工版本、变更原因、补充和终止边界', async (t) => {
  const { a, e, info, create, draft, verify, db } = await fixture(t)
  const b = draft()
  await a('contracts/create', { ...b, employeeId: null }, 400)
  await a('contracts/create', { ...b, signed: '2027-02-29' }, 400)
  await a('contracts/create', { ...b, archive: 'https://invalid.example/' }, 400)
  await a('contracts/create', { ...b, signed: day(e().hireDate, -1) }, 400)
  await a('contracts/create', { ...b, empVersion: 0 }, 409)
  await a('contracts/create', { ...b, status: '履行中' }, 400)
  const first = await create(b)
  await a('contracts/create', { ...b, number: 'ｑａ-01' }, 409)
  const pending = await create(draft('QA-02'))
  await a('contracts/verify', { ...token(first), empVersion: 1, verified: false }, 400)
  const v = await verify(first)
  await a('contracts/verify', { ...token(pending), empVersion: e().version, verified: true }, 409)
  const v2 = await a('contracts/supplement', { ...token(v), supplement: '补充说明' })
  const update = draft()
  delete update.employeeId
  const correct = { ...update, ...token(v2), due: day(on, 10), verified: true }
  await a('contracts/correct', correct, 400)
  const v3 = await a('contracts/correct', { ...correct, reason: '原日期误填' })
  assert.equal(e().contractEnd, correct.due)
  const terminate = { ...token(v3), empVersion: e().version, reason: '双方已办理终止', ended: on }
  await a('contracts/terminate', { ...terminate, ended: day(on, 1) }, 400)
  await a('contracts/terminate', { ...terminate, ended: day(b.signed, -1) }, 400)
  await a('contracts/terminate', { ...terminate, empVersion: 1 }, 409)
  const done = await a('contracts/terminate', terminate)
  assert.equal(e().contractEnd, '')
  assert.notEqual(e().status, '离职')
  assert.equal((await info(done.id)).row.ended, on)
  await a('contracts/correct', { ...correct, ...token(done), empVersion: e().version, reason: '再改' }, 409)
  assert.equal(db.byId('extensions', done.id).version, done.version)
})
test('未开账号提示、重复提醒与跨人批量失败回滚', async (t) => {
  const { a, e, s, info, create, draft, verify, db } = await fixture(t)
  const first = await verify(await create())
  const second = await verify(await create(draft('QA-02', 'e14')), 'e14')
  const body = { days: 30, items: [token(first), token(second)] }
  const reminders = () => db.one("SELECT COUNT(*) n FROM contract_events WHERE action='到期提醒'").n
  await s('contracts/remind', body, 403)
  await a('contracts/remind', { ...body, items: [token(first), { id: second.id, version: 1 }] }, 409)
  assert.equal(reminders(), 0)
  await a('contracts/remind', { ...body, days: 7 }, 409)
  assert.deepEqual(await a('contracts/remind', body), { sent: 2, skipped: 0, noAccount: 1 })
  assert.deepEqual(await a('contracts/remind', body), { sent: 0, skipped: 2, noAccount: 0 })
  assert.equal(reminders(), 2)
  assert.ok((await info(first.id)).row.remindedAt)
})
test('旧版记录保留，旧入口不可绕过接管、跨应用、跨人或覆盖状态', async (t) => {
  const { a, s, e, info, draft, verify, db } = await fixture(t)
  const { number, archive, empVersion, ...fields } = draft()
  const r = await a('record', { ...fields, app: 'contract', status: '待签署' })
  const old = { ...fields, ...token(r), app: 'contract', status: '履行中' }
  await a('record', old, 409)
  await s('record', old, 403)
  db.run("UPDATE extensions SET status='履行中' WHERE id=?", r.id)
  const change = { ...draft(), ...token(r), reason: '查验归档后接管', verified: true }
  delete change.employeeId
  await a('contracts/correct', { ...change, verified: false }, 400)
  const updated = await a('contracts/correct', change)
  assert.equal(e().contractEnd, fields.due)
  assert.equal((await info(updated.id)).events[0].before.number, null)
  await a('record', { ...old, ...token(updated), status: '待签署' }, 409)
  await a('record', { ...old, ...token(updated), app: 'asset' }, 403)
})
test('待生效合同遇离职挂起，管理员可作废，档案原日期仍在', async (t) => {
  const { a, e, info, create, draft, verify, db } = await fixture(t)
  const old = e().contractEnd
  const v = await verify(await create({ ...draft(), signed: day(on, 3) }))
  assert.equal(e().contractEnd, old)
  db.run("UPDATE employees SET status='离职' WHERE id='e12'")
  applyContracts(db, day(on, 3))
  const row = (await info(v.id)).row
  assert.equal(row.status, '需复核')
  assert.equal(e().contractEnd, old)
  assert.ok(
    db.one("SELECT 1 FROM notices WHERE employeeId='e1' AND target=? AND title='合同自动生效受阻'", v.id),
  )
  await a('contracts/void', { ...token(row), empVersion: e().version, reason: '撤销待生效登记' })
  assert.equal((await info(v.id)).row.status, '已作废')
})

test('调岗保留员工本人台账，正式离职流程提醒管理员并撤销访问，终止须核实', async (t) => {
  const { a, m, s, e, info, create, verify, db } = await fixture(t)
  const first = await verify(await create())
  async function approve(type, other = {}) {
    const reason = '合同验收' + type
    await s('save', { key: 'requests', row: { employeeId: 'e12', type, reason, startDate: on, ...other } })
    const { id } = (await a('state')).requests.find((r) => r.reason === reason)
    await a('decide', { id, approve: true })
  }
  const dest = (await a('state')).user.department
  await approve('调岗', { targetDepartment: dest })
  await info(first.id, m, 403)
  assert.equal((await info(first.id, s)).row.department, dest)
  await approve('离职')
  await s('contracts', undefined, 401)
  assert.equal((await info(first.id)).row.status, '履行中')
  assert.equal(e().status, '离职')
  assert.equal(
    db.one(
      "SELECT COUNT(*) n FROM notices WHERE target=? AND employeeId='e1' AND title='离职交接 · 合同待核对'",
      first.id,
    ).n,
    1,
  )
  await a('contracts/remind', { items: [token(first)], days: 30 }, 409)
  await a('contracts/terminate', { ...token(first), empVersion: e().version, reason: '归档结案', ended: on })
  assert.equal(e().contractEnd, '')
})
test('历史过期登记补编号归档不覆盖员工实际日期，无合同的员工也在待核实名单', async (t) => {
  const { a, s, e, info, draft, db } = await fixture(t)
  const manual = e().contractEnd
  db.run("UPDATE employees SET contractEnd='' WHERE id='e14'")
  assert.ok((await a('contracts')).manual.includes('e14'))
  const row = await a('record', {
    app: 'contract',
    employeeId: 'e12',
    title: '旧合同',
    signed: day(on, -45),
    due: day(on, -1),
    status: '待签署',
  })
  db.run("UPDATE extensions SET status='履行中' WHERE id=?", row.id)
  const body = {
    ...token(row),
    empVersion: e().version,
    reason: '历史合同已核对',
    number: 'OLD-001',
    archive: draft().archive,
    verified: true,
  }
  await a('contracts/archive', { ...body, verified: false }, 400)
  await s('contracts/archive', body, 403)
  const archived = await a('contracts/archive', body)
  assert.equal(archived.status, '已到期')
  assert.equal(e().contractEnd, manual)
  assert.ok((await a('contracts')).manual.includes('e12'))
  assert.equal((await info(row.id)).events[0].before.status, '履行中')
  await a('contracts/archive', { ...body, ...token(archived) }, 409)
})
test('核验期间禁止后移入职日到合同之后，撤销唯一待生效记录解除原日期保护', async (t) => {
  const { a, e, create, verify, draft, db } = await fixture(t)
  const scheduled = await verify(await create({ ...draft(), signed: day(on, 2) }))
  assert.throws(
    () => db.run("UPDATE employees SET hireDate=? WHERE id='e12'", day(on, 3)),
    /QH_CONTRACT_MANAGED/,
  )
  assert.throws(() => db.run("UPDATE employees SET contractEnd='' WHERE id='e12'"), /QH_CONTRACT_MANAGED/)
  await a('contracts/void', { ...token(scheduled), empVersion: e().version, reason: '撤回预登记' })
  db.run("UPDATE employees SET contractEnd='' WHERE id='e12'")
  assert.equal(e().contractEnd, '')
})

test('服务重启补办跨日事项，当天重复检查不重复通知，续签衔接只产生一条上份合同变更', async (t) => {
  const { a, info, create, verify, draft, e, db } = await fixture(t)
  const v = await verify(await create({ ...draft(), due: day(on, 1) }))
  const b = { ...draft('RENEW-001'), ...token(v), signed: day(on, 2) }
  delete b.employeeId
  const c = await verify(await a('contracts/renew', b))
  const before = db.one('SELECT COUNT(*) n FROM contract_events WHERE contractId=?', v.id).n
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 86400000 * 3 })
  const second = createApp(db)
  second.locals.ensureCurrentDay()
  second.locals.ensureCurrentDay()
  assert.equal(db.byId('extensions', c.id).status, '履行中')
  assert.equal(db.byId('extensions', v.id).status, '已续签')
  assert.equal(e().contractEnd, b.due)
  assert.equal(db.one('SELECT COUNT(*) n FROM contract_events WHERE contractId=?', v.id).n, before + 1)
  assert.equal(
    db.one("SELECT COUNT(*) n FROM notices WHERE target=? AND title='合同台账 · 按期生效'", c.id).n,
    1,
  )
})
