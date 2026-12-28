import { createHash } from 'node:crypto'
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
      if (Array.isArray(status)) {
        assert.ok(status.includes(result.status), path + ' ' + result.status + ' ' + (data.error || ''))
        return { ...data, httpStatus: result.status }
      }
      assert.equal(result.status, status, path + ' ' + (data.error || ''))
      return data
    }
  }
  const [a, m, s] = await Promise.all(['admin', 'manager', 'staff'].map(client))
  const view = (id, u = a, status) => u('expenses/detail?id=' + id, undefined, status)
  const submit = (b = claim(), u = s, status) => u('expenses/submit', b, status)
  const act = (kind, r, b = {}, u = a, status) => u('expenses/' + kind, { ...token(r), ...b }, status)
  const approve = (r, status) => act('approve', r, { confirmed: true, note: '凭证已核对' }, a, status)
  const pay = (r, b = {}, status) => act('pay', r, { ...payment, ...b }, a, status)
  return { a, m, s, db, view, submit, act, approve, pay, root }
}
const date = now().slice(0, 10)
const token = ({ id, version }) => ({ id, version })
const line = (receipt, amount = '0.10') => ({
  category: '差旅交通',
  spent: date,
  proof: '发票',
  receipt,
  note: '客户现场往返',
  amount,
})
const payment = { amount: '0.30', confirmed: true, reference: 'BANK-0001', method: '银行转账', paidOn: date }
const claim = (prefix = 'TEST') => ({
  title: '外出差旅',
  detail: '参加项目会',
  items: [line(prefix + '001'), line(prefix + '002', '0.20')],
})
test('整数分合计、日期与凭证规范化去重，待处理和付款后不可重复占用', async (t) => {
  const { db, a, s, submit, approve, pay } = await fixture(t)
  for (const amount of ['0', '-1', '0.001', 1.2, '1e2', '100000000.01', '', null])
    await submit({ ...claim(), items: [line('APP01', amount)] }, s, 400)
  for (const spent of ['2025-02-29', day(date, 1), '2000-01-01'])
    await submit({ ...claim(), items: [{ ...line('APP1'), spent }] }, s, 400)
  for (const invalid of [
    { category: '未知' },
    { receipt: 'XX' },
    { receipt: 'https://example.com' },
    { proof: '内部凭证', note: '' },
    { proof: '其他' },
    { cents: 1000 },
  ])
    await submit({ ...claim(), items: [{ ...line('APP1'), ...invalid }] }, s, 400)
  await submit({ ...claim(), items: [] }, s, 400)
  await submit({ ...claim(), items: [line('ABC01'), line('ａＢＣ-０１')] }, s, 400)
  await submit({ ...claim(), items: [line('AA01', '100000000.00'), line('AA02', '0.01')] }, s, 400)
  for (const injected of [
    { total: 10 },
    { version: 1 },
    { employeeId: 'e11' },
    { status: '已支付' },
    { reply: '伪造意见' },
  ])
    await submit({ ...claim(), ...injected }, s, 400)
  const r = await submit()
  assert.equal(r.total, 30)
  assert.equal(JSON.parse(db.byId('extensions', r.id).payload).amount, 0.3)
  await submit({ ...claim('other'), items: [line('test - 001')] }, s, 409)
  await pay(await approve(r))
  await submit(claim(), s, 409)
  assert.equal(db.one('SELECT count(*) n FROM expense_reports').n, 1)
  assert.equal(db.one('SELECT count(*) n FROM expense_lines').n, 2)
  assert.equal(db.one('SELECT count(*) n FROM expense_payments').n, 1)
  assert.deepEqual(db.all('PRAGMA foreign_key_check'), [])
})
test('个人与主管互相隔离；管理员本人必须回避；旧通道不可绕过新单', async (t) => {
  const { db, a, m, s, view, submit, act, root } = await fixture(t)
  const r = await submit()
  await view(r.id, m, 403)
  assert.equal((await m('list/expenses')).total, 0)
  await m('expenses/export', { filters: {} }, 403)
  await s('expenses/export', { filters: {} }, 403)
  await s('list/expenses?scope=经办', undefined, 403)
  await act('approve', r, { confirmed: true }, s, 403)
  await act('return', r, { note: '不能退回' }, m, 403)
  await act('withdraw', r, {}, a, 403)
  const generic = (await a('state')).records.find((x) => x.id === r.id)
  assert.equal(generic.status, '待核实')
  assert.doesNotMatch(JSON.stringify(generic), /TEST001|客户现场往返/)
  await a('record', { ...generic, status: '已支付' }, 409)
  await a('record', { ...generic, status: '已退回', reply: '不能代改' }, 409)
  await a('record', { ...generic, app: 'asset' }, 403)
  await submit(claim('SELF'), a, 409)
  db.run("UPDATE accounts SET role='admin' WHERE username='manager'")
  const own = await submit(claim('SELF'), a)
  await act('approve', own, { confirmed: true }, a, 403)
  await act('return', own, { note: '回避' }, a, 403)
  const ok = await act('approve', own, { confirmed: true }, m)
  await act('pay', ok, payment, a, 403)
  assert.equal((await act('pay', ok, payment, m)).status, '已支付')
  await act('correct', { ...ok, version: 3 }, {}, a, 403)
  const key = await a('keys', {
    name: '业务摘要',
    username: 'staff',
    scopes: ['records:read'],
    expires: day(date, 1),
  })
  const res = await fetch(root + 'v1/records?app=cost', { headers: { Authorization: 'Bearer ' + key.token } })
  assert.equal(res.status, 200)
  const data = (await res.json()).data
  assert.equal(data.length, 1)
  assert.equal(data[0].id, r.id)
  assert.doesNotMatch(JSON.stringify(data), /TEST001|BANK|客户现场往返/)
})
test('撤回与退回释放凭证，重提保留旧版本明细；冲突整单回滚', async (t) => {
  const { a, m, s, db, submit, view, act, approve } = await fixture(t)
  const r = await submit()
  const withdrawn = await act('withdraw', r, { note: '需补充凭证' }, s)
  assert.equal(withdrawn.status, '已撤回')
  assert.equal(db.one('SELECT count(reserved) n FROM expense_lines').n, 0)
  await approve(r, 409)
  const alt = await submit(claim(), m)
  await submit({ ...claim(), ...token(withdrawn) }, s, 409)
  assert.equal((await view(r.id)).row.version, 2)
  await act('withdraw', alt, {}, m)
  const current = await submit({ ...claim(), ...token(withdrawn) })
  await act('return', current, { note: ' ' }, a, 400)
  const back = await act('return', current, { note: '请补齐住宿说明' })
  const changed = await submit({
    ...claim('EDIT'),
    ...token(back),
    items: [{ ...line('HOTEL01', '39.50'), category: '住宿' }],
  })
  const info = await view(r.id, s)
  assert.equal(info.row.total, 3950)
  assert.equal(info.events[0].before.items[0].receipt, 'TEST001')
  assert.equal(info.events[0].after.items[0].receipt, 'HOTEL01')
  assert.equal(info.events[1].note, '请补齐住宿说明')
  assert.equal(info.events.length, 5)
  const reviewed = await approve(changed)
  await act('withdraw', reviewed, {}, s, 409)
  const reopened = await act('reopen', reviewed, { note: '财务复核' })
  assert.equal(reopened.status, '待核实')
  assert.equal((await view(r.id)).row.reviewAt, '')
  assert.throws(() => db.run("UPDATE expense_events SET note=''"), /不可修改/)
  assert.throws(() => db.run('DELETE FROM expense_events'), /不可删除/)
  assert.throws(
    () => db.run('INSERT OR REPLACE INTO expense_events SELECT * FROM expense_events LIMIT 1'),
    /不可替换/,
  )
})
test('支付核对、版本竞争、旧新流水号长期占用，未改变工资，员工仅见付款状态', async (t) => {
  const { db, s, a, m, act, view, submit, approve, pay } = await fixture(t)
  const wages = () => db.one('SELECT COUNT(*) n,SUM(total) value FROM payroll')
  const before = wages()
  const r = await submit()
  await pay(r, {}, 409)
  await act('approve', r, { confirmed: false }, a, 400)
  const v = await approve(r)
  for (const extra of [
    { method: '虚拟' },
    { amount: '0.29' },
    { amount: '0.31' },
    { confirmed: false },
    { paidOn: day(date, 1) },
    { paidOn: day(date, -1) },
    { reference: '' },
  ])
    await pay(v, extra, 400)
  const result = await Promise.all([pay(v, {}, [200, 409]), pay(v, {}, [200, 409])])
  assert.deepEqual(result.map((x) => x.httpStatus).sort(), [200, 409])
  const paid = result.find((x) => x.httpStatus === 200)
  assert.equal(paid.status, '已支付')
  await pay(paid, { reference: 'BANK-1111' }, 409)
  await act('reopen', paid, { note: '禁止回退' }, a, 409)
  await act('return', paid, { note: '禁止退回' }, a, 409)
  const fix = { confirmed: true, reference: 'BANK-0022', original: 'BANK-0001', reason: '核对原凭证后更正' }
  await act('correct', paid, { ...fix, original: '错误值' }, a, 409)
  await act('correct', paid, { ...fix, reason: '' }, a, 400)
  const corrected = await act('correct', paid, fix)
  assert.equal(corrected.status, '已支付')
  const next = await approve(await submit(claim('OTHER'), m))
  for (const reference of ['bank0001', 'bank 0022']) await pay(next, { reference }, 409)
  const info = await view(r.id)
  assert.equal(info.payments.length, 2)
  assert.equal(info.row.reference, fix.reference)
  assert.equal(info.payments[1].reference, fix.original)
  assert.doesNotMatch(JSON.stringify(await view(r.id, s)), /BANK|核对原凭证后更正/)
  assert.doesNotMatch(JSON.stringify(await s('state')), /BANK|核对原凭证后更正/)
  assert.deepEqual(wages(), before)
  assert.throws(() => db.run('DELETE FROM expense_payments'), /不可删除/)
  assert.throws(
    () => db.run('INSERT OR REPLACE INTO expense_payments SELECT * FROM expense_payments'),
    /不可替换/,
  )
})
test('旧版未分项申请按原状态保留，不能直接支付，退回补齐后适用新流程', async (t) => {
  const { a, s, db, view, submit, pay, approve, act } = await fixture(t)
  const old = {
    app: 'cost',
    title: '原记录',
    employeeId: 'e12',
    due: date,
    detail: '旧说明',
    status: '已支付',
    amount: 19.99,
  }
  const reg = await s('record', old)
  assert.equal((await view(reg.id)).row.status, '待核实')
  await approve(reg, 409)
  await a('record', old, 409)
  const back = await a('record', { ...old, ...token(reg), status: '已退回', reply: '补齐票据' })
  const v = await submit({ ...claim(), ...token(back) })
  assert.equal((await pay(await approve(v))).status, '已支付')
  for (const status of ['待支付', '已支付']) {
    const x = {
      id: 'old-' + status,
      app: 'cost',
      employeeId: 'e12',
      title: '其他旧单',
      due: date,
      status,
      version: 1,
      updated: now(),
      payload: JSON.stringify({ amount: 19.99, reply: '', detail: '历史备注' }),
    }
    db.put('extensions', x)
    await pay(x, {}, 409)
    if (status === '已支付') await act('return', x, { note: '禁止回退' }, a, 409)
    else assert.equal((await act('return', x, { note: '补单' })).status, '已退回')
  }
})
test('按发生日期、类别、支付日和经办范围筛选，导出当前明细并留存不可改写的核验记录', async (t) => {
  const { db, s, a, m, submit, approve, pay } = await fixture(t)
  const item = await submit()
  await submit(claim('MGR'), m)
  await pay(await approve(item))
  const criteria = { basis: '支付日', start: date, end: date, scope: '经办', status: '已支付', q: 'QH0012' }
  const result = await a('list/expenses?' + new URLSearchParams(criteria))
  assert.equal(result.total, 1)
  assert.equal(result.summary[0].cents, 30)
  assert.equal((await a('list/expenses?basis=发生日&category=差旅交通&start=' + date)).total, 2)
  assert.equal((await s('list/expenses?employeeId=e11')).total, 0)
  const file = await a('expenses/export', { filters: criteria })
  assert.equal(file.rows.length, 2)
  assert.equal(file.count, 1)
  assert.equal(file.rows[0][0], file.id)
  assert.equal(file.rows[1][18], '0.20')
  assert.equal(db.one('SELECT reportCount FROM expense_exports WHERE id=?', file.id).reportCount, 1)
  assert.throws(() => db.run('DELETE FROM expense_exports'), /不可删除/)
  assert.equal(db.one("SELECT COUNT(*) n FROM logs WHERE action='导出费用报销明细'").n, 1)
  await a('expenses/export', { filters: { status: '已退回' } }, 400)
})
test('同人同日同额只提示核对，按凭证号隔离原单，历史支付流水只供管理员核对', async (t) => {
  const { a, s, m, submit, approve, pay, act, view } = await fixture(t)
  const lookup = (user, reference, kind = '凭证号', status) =>
    user('expenses/lookup', { reference, kind }, status)
  const first = await submit()
  assert.equal((await lookup(s, 'test-001')).id, first.id)
  assert.deepEqual(await lookup(m, 'test-001'), { found: false })
  await submit(claim('someone'), m)
  assert.deepEqual((await view(first.id)).matches, [])
  const alt = await submit(claim('ALT'))
  assert.deepEqual(
    (await view(alt.id, s)).matches.map((x) => x.number),
    [first.number, first.number],
  )
  await act('withdraw', first, {}, s)
  assert.deepEqual((await view(alt.id)).matches, [])
  assert.deepEqual(await lookup(s, 'test-001'), { found: false })
  const paid = await pay(await approve(alt))
  await lookup(s, 'bank0001', '支付流水号', 403)
  const corrected = await act('correct', paid, {
    reference: 'NEW0002',
    original: 'BANK-0001',
    confirmed: true,
    reason: '更正',
  })
  assert.deepEqual(await lookup(a, 'bank0001', '支付流水号'), {
    found: true,
    ...token(corrected),
    historical: true,
  })
  assert.deepEqual(await lookup(a, 'new0002', '支付流水号'), {
    found: true,
    ...token(corrected),
    historical: false,
  })
  const other = await submit({ ...claim('DUP'), items: [line('DUP01'), line('DUP02')] })
  assert.deepEqual(
    (await view(other.id)).matches.map((x) => x.number),
    [alt.number, other.number, alt.number],
  )
  await approve(other)
})
test('跨账号抢占同一批凭证只有一张生效，上限 30 项，超限无副作用', async (t) => {
  const { a, s, m, submit, db } = await fixture(t)
  const items = Array.from({ length: 30 }, (_, i) => line('PAY-TRIP-' + i))
  const body = { ...claim(), items }
  await submit({ ...body, items: items.concat(line('PAY-TRIP-30')) }, s, 400)
  const both = await Promise.all([s, m].map((u) => submit(body, u, [200, 409])))
  assert.deepEqual(both.map((r) => r.httpStatus).sort(), [200, 409])
  assert.equal(db.one('SELECT count(*) n FROM expense_events').n, 1)
  assert.equal(db.one('SELECT count(reserved) n FROM expense_lines').n, 30)
  const x = (await a('list/expenses')).items[0]
  assert.equal(x.total, 300)
  assert.equal(x.number, 'BX00000001')
})
test('旧单分页、跨页导出 500 份，批次摘要可复算，超限整批不导出', async (t) => {
  const { a, db } = await fixture(t)
  function old(i) {
    db.put('extensions', {
      id: 'old' + String(i).padStart(5, '0'),
      app: 'cost',
      employeeId: 'e12',
      title: '历史费用',
      due: date,
      status: '已支付',
      version: 1,
      updated: now(),
      payload: JSON.stringify({ amount: 12.34 }),
    })
  }
  db.transaction(() => {
    for (let i = 0; i < 500; i++) old(i)
  })
  const page = await a('list/expenses?page=2&pageSize=50')
  assert.equal(page.total, 500)
  assert.equal(page.items.length, 50)
  const matched = await a('list/expenses?q=' + encodeURIComponent(page.items[0].number))
  assert.equal(matched.total, 1)
  const out = await a('expenses/export', { filters: {} })
  assert.equal(out.rows.length, 500)
  const audit = db.byId('expense_exports', out.id)
  assert.equal(JSON.parse(audit.versions).length, 500)
  assert.equal(audit.digest, createHash('sha256').update(JSON.stringify(out.rows)).digest('hex'))
  old(500)
  await a('expenses/export', { filters: {} }, 400)
  assert.equal(db.one('SELECT count(*) n FROM expense_exports').n, 1)
})
