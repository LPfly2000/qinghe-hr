import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from '../tests/fixture.mjs'
import { day } from './db.js'

const root = 'leave-desk/',
  board = root + 'board',
  preview = root + 'preview',
  commit = root + 'commit',
  history = root + 'history',
  download = root + 'export'
const detail = (id, mode = 'requests') => root + 'detail?id=' + id + '&mode=' + mode
const sign = (body, p, extra = {}) => ({
  ...body,
  token: p.token,
  reason: '经办人已核实名单',
  acknowledge: true,
  confirmTransfer: true,
  ...extra,
})
const employeeId = 'e12'
async function setup(t) {
  const f = await fixture(t)
  const { a, m, s } = await f.roles()
  const due = day(f.today, 120),
    later = day(f.today, 240),
    future = day(f.today, 360)
  const create = { action: '发放', title: '企业自设假期', due, ids: [employeeId], amount: '5.50' }
  const make = async (b) => {
    const p = await a(preview, b)
    assert.ok(p.token, JSON.stringify(p.rows))
    return sign(b, p)
  }
  const run = async (b) => a(commit, await make(b))
  const issue = async (patch = {}) => {
    const r = await run({ ...create, ...patch })
    return (await a(history + '?id=' + r.id)).rows[0].targetId
  }
  const item = async (id) => (await s(detail(id))).item
  const half = async (leaveId, startDate = day(f.today, 40), code = 200) => {
    const x = { employeeId, startDate, endDate: startDate, leavePart: 'first' }
    const { token } = await s('leave/calendar?' + new URLSearchParams(x))
    return s.submit(
      { ...x, leaveId, calendarToken: token, type: '请假', reason: '隐私不应含在公共明细中' },
      code,
    )
  }
  const approve = (id) => m('decide', { id, approve: true })
  const cancel = (id, code = 200) => a('cancel', { id, reason: '计划调整' }, code)
  return { ...f, a, m, s, due, later, future, create, make, run, issue, item, half, approve, cancel }
}

test('按人授予整数和半天，拒绝重复、越权和隐私泄露，支持批次、逐人和导出核对', async (t) => {
  const { a, m, s, create, run } = await setup(t)
  for (const caller of [s, m]) {
    await caller(preview, create, 403)
    await caller(commit, create, 403)
    await caller(download, { ids: ['anything'] }, 403)
    await caller(history, undefined, 403)
  }
  for (const amount of ['0', '0.25', '-2', '1e2', null, true, 366.5, '1.500']) {
    const denied = await a(preview, { ...create, amount })
    assert.equal(denied.summary.errors, 1)
    assert.ok(!denied.token)
  }
  for (const ids of [[], ['e12', 'e12'], [1], Array.from({ length: 501 }, (_, n) => String(n))])
    await a(preview, { ...create, ids }, 400)
  await a(preview, { ...create, amounts: [{ employeeId: 'e13', amount: 4 }] }, 400)
  await a(preview, { ...create, due: '2027-02-29' }, 400)
  const batch = { ...create, ids: ['e12', 'e13'], amounts: [{ employeeId: 'e13', amount: 2.5 }] }
  const receipt = await run(batch)
  assert.equal(receipt.total, 8)
  assert.equal((await a(history)).rows[0].count, 2)
  const b = await a(history + '?id=' + receipt.id)
  assert.equal(b.rows.length, 2)
  const [mine, other] = b.rows.map((x) => x.targetId)
  assert.equal((await s(detail(mine))).item.current, 5.5)
  await s(detail(other), undefined, 404)
  await m(detail(mine), undefined, 404)
  assert.equal((await m(board + '?employeeId=e12')).rows.length, 0)
  assert.equal((await s(board)).rows.length, 1)
  assert.deepEqual(
    (await a(download, { ids: [mine, other] })).rows.slice(1).map((r) => r[6]),
    [5.5, 2.5],
  )
  const repeat = await a(preview, batch)
  assert.equal(repeat.summary.errors, 2)
  assert.equal((await a(history)).total, 1)
})
test('老版授予可续期，新旧入口不能重复提交历史同名同到期账户，待批余额保持原扣假口径', async (t) => {
  const { a, s, create, due, later, item, run, half, approve } = await setup(t)
  const legacy = { title: create.title, due, amount: 3, detail: '旧入口', employeeIds: ['e12'] }
  const { token } = await a('leave/preview', legacy)
  await a('leave/grant', { ...legacy, token })
  const [{ id }] = (await s('balances')).balances
  const pending = await half(id)
  const x = await a(preview, { action: '结转', ids: [id], due: later })
  assert.match(x.rows[0].error, /待批/)
  const renewal = { action: '续期', ids: [id], due: later }
  const applied = await run(renewal)
  assert.equal(applied.total, 2.5)
  const v = await item(id)
  assert.equal(v.due, later)
  assert.equal(v.pending, 0.5)
  assert.equal(v.allocation, 3)
  assert.equal((await a('leave/preview', legacy)).eligible.length, 0)
  assert.equal((await a(preview, create)).summary.errors, 1)
  await a(
    'record',
    { app: 'leave', employeeId: 'e12', balance: 2, title: create.title, due, status: '有效', detail: '测试' },
    409,
  )
  await approve(pending.id)
  assert.equal((await item(id)).used, 0.5)
  assert.equal((await item(id)).pending, 0)
  const entries = await s(detail(id, 'history') + '&pageSize=1')
  assert.equal(entries.total, 2)
  assert.equal(entries.rows[0].before.due, due)
  assert.equal(entries.rows[0].after.due, later)
  assert.equal((await s(detail(id, 'history') + '&pageSize=1&page=2')).rows[0].action, '授予额度')
})
test('结转与重新授予的版本并发，原转出、转入账户禁止泛编辑，误转撤销须新账户无历史', async (t) => {
  const { a, s, issue, make, run, due, later, create, item, half } = await setup(t)
  const source = await issue()
  const transfer = { action: '结转', ids: [source], due: later, title: '结转假' }
  const req = await make(transfer)
  await a(commit, { ...req, confirmTransfer: false }, 400)
  const both = await Promise.all([a(commit, req), a(commit, req)])
  assert.deepEqual(both.map((r) => r.replayed).sort(), [false, true])
  const out = await item(source),
    dest = out.target
  assert.equal(out.current, 0)
  assert.equal(out.transferred, 5.5)
  assert.equal((await item(dest)).origin, source)
  assert.equal((await s('balances')).balances[0].id, dest)
  await half(source, undefined, 409)
  const legacy = { title: create.title, employeeIds: ['e12'], amount: 5, due, detail: '重复' }
  assert.equal((await a('leave/preview', legacy)).eligible.length, 0)
  for (const id of [dest, source]) {
    const { record } = await a('record?id=' + id)
    await a('record', { ...record, status: '有效', balance: 15, detail: '不通过直接编辑调整结转' }, 409)
  }
  const undo = { action: '撤销结转', ids: [source] }
  await run(undo)
  assert.equal((await item(source)).current, 5.5)
  assert.equal((await item(dest)).status, '已失效')
  assert.equal((await a(preview, undo)).summary.errors, 1)
  await run(transfer)
  const second = (await item(source)).target
  await half(second)
  assert.equal((await a(preview, undo)).summary.errors, 1)
  assert.equal((await item(second)).current, 5)
})
test('半班销假沿结转链显式补转一次，不能重复释放或改写原审批', async (t) => {
  const { a, s, issue, run, item, half, approve, cancel, later, future, make, db } = await setup(t)
  const first = await issue()
  const { id } = await half(first)
  await approve(id)
  await run({ action: '结转', ids: [first], due: later })
  const second = (await item(first)).target
  assert.equal((await item(second)).allocation, 5)
  await run({ action: '结转', ids: [second], due: future })
  const third = (await item(second)).target
  const entries = await s(detail(first))
  assert.equal(entries.rows[0].days, 0.5)
  assert.equal(entries.rows[0].leavePart, 'first')
  assert.equal(entries.rows[0].status, '已通过')
  assert.ok(!JSON.stringify(entries.rows).includes('隐私不应'))
  await cancel(id)
  assert.equal((await item(first)).released, 0.5)
  assert.equal((await item(first)).current, 0)
  assert.equal((await item(third)).current, 5)
  const credit = { action: '补转', ids: [first] }
  const before = await make(credit),
    other = await make(credit)
  await a(commit, before)
  await a(commit, other, 409)
  assert.equal((await item(third)).current, 5.5)
  assert.equal(
    db.one(
      "SELECT COUNT(*) n FROM notices WHERE employeeId='e12' AND kind='leaveDesk' AND target=? AND title='假期额度 · 补转'",
      third,
    ).n,
    1,
  )
  assert.equal((await item(first)).released, 0)
  assert.equal((await a(preview, credit)).summary.errors, 1)
  assert.equal((await s(detail(first))).rows[0].status, '已撤销')
  assert.equal(db.byId('request_flow', id).leaveId, first)
  assert.equal((await s(detail(third, 'moves'))).rows[0].action, '补转')
  assert.equal((await a(preview, { action: '撤销结转', ids: [second] })).summary.errors, 1)
})
test('跨月冻结排休日及原批假天数，锁定月内销假不被结转绕过', async (t) => {
  const { db, a, m, s, issue, run, item, cancel, approve, today, later } = await setup(t)
  const source = await issue()
  const mid = day(today, 90).slice(0, 7) + '-01'
  const params = { employeeId, startDate: day(mid, -1), endDate: day(mid, 1) }
  await m.save('attendance', { employeeId, date: mid, shiftId: 'day', status: '休息' })
  const { token } = await s('leave/calendar?' + new URLSearchParams(params))
  const { id } = await s.submit({
    ...params,
    type: '请假',
    leaveId: source,
    reason: '计划出行',
    calendarToken: token,
  })
  await approve(id)
  const snapshot = db.byId('request_flow', id)
  db.run("INSERT INTO month_closures VALUES(?,1,'核实','2001-01-01','封账',1,'{}')", mid.slice(0, 7))
  await run({ action: '结转', ids: [source], due: later })
  await cancel(id, 409)
  assert.deepEqual(db.byId('request_flow', id), snapshot)
  const data = await s(detail(source))
  assert.deepEqual(data.rows[0].off, [mid])
  assert.equal(data.rows[0].days, 2)
  assert.equal(data.item.transferred, 3.5)
  assert.equal((await item(data.item.target)).current, 3.5)
})
test('预检凭据绑定会话、内容、员工状态、占用和期限，整批失败回滚', async (t) => {
  const { a, s, make, run, create, db, login, later, half } = await setup(t)
  const args = { ...create, ids: ['e12', 'e13'] }
  const p = await make(args)
  const second = await login()
  await second(commit, p, 409)
  await a(commit, { ...p, amount: '5' }, 409)
  db.run("UPDATE employees SET name='变更姓名' WHERE id='e13'")
  await a(commit, p, 409)
  const expired = await make(args)
  db.run('UPDATE leave_desk_checks SET expires=0')
  await a(commit, expired, 409)
  const ready = await make(args)
  db.run(
    "CREATE TRIGGER stop_leave BEFORE INSERT ON leave_desk_items WHEN NEW.employeeId='e13' BEGIN SELECT RAISE(ABORT,'QH_LOCKED_MONTH'); END",
  )
  const counts = () =>
    ['leave_desk_items', 'leave_desk_batches', 'extensions', 'app_events', 'notices', 'grant_events'].map(
      (n) => db.one('SELECT COUNT(*) n FROM ' + n).n,
    )
  const before = counts()
  await a(commit, ready, 409)
  assert.deepEqual(counts(), before)
  db.run('DROP TRIGGER stop_leave')
  await a(commit, ready)
  const ids = (await a(board)).rows.map((r) => r.id)
  const req = await make({ ids, due: later, action: '结转' })
  await half(ids[0])
  await a(commit, req, 409)
  assert.equal((await s('balances')).balances.length, 1)
  assert.equal((await a(history)).total, 1)
  assert.throws(() => db.run('DELETE FROM leave_desk_items'), /不可删除/)
  assert.throws(
    () => db.run('INSERT OR REPLACE INTO leave_desk_batches SELECT * FROM leave_desk_batches'),
    /不可替换/,
  )
})
test('新增企业 500 人批量发放与整笔结转，余额、批次和导出一致', async (t) => {
  const { db, today, login } = await fixture(t, { demo: false })
  const a = await login()
  const employeeIds = Array.from({ length: 500 }, (_, i) => (i ? 'T' + i : 'e1'))
  const first = db.byId('employees', 'e1')
  db.transaction(() =>
    employeeIds.slice(1).forEach((id) => db.put('employees', { ...first, id, code: id, name: id })),
  )
  const all = async (b) => {
    const start = performance.now()
    const p = await a(preview, b)
    assert.equal(p.summary.count, 500, p.rows[0].error || '')
    const r = await a(commit, sign(b, p))
    t.diagnostic(b.action + ' 500 人 HTTP 临时库预检和保存 ' + Math.round(performance.now() - start) + ' ms')
    return r
  }
  const provision = await all({
    ids: employeeIds,
    action: '发放',
    title: '批量额度',
    amount: 3.5,
    due: day(today, 90),
    amounts: [{ employeeId: 'e1', amount: 2 }],
  })
  assert.equal(provision.total, 1748.5)
  const ids = (await a(board)).rows.map((x) => x.id)
  const carry = await all({ ids, action: '结转', due: day(today, 180) })
  assert.equal(carry.total, 1748.5)
  assert.equal((await a(board)).rows.length, 1000)
  assert.equal((await a(download, { ids })).rows.length, 501)
  assert.equal((await a(history + '?id=' + carry.id)).rows.length, 500)
})
test('同人多账户冲突逐条定位，续期/结转不合并或覆盖，过期前后分开显示', async (t) => {
  const { a, s, run, issue, today, later, due, future, item } = await setup(t)
  const first = await issue({ amount: 1 })
  const second = await issue({ amount: 2, due: later })
  for (const action of ['结转', '续期']) {
    const clash = await a(preview, { action, ids: [first, second], due: future })
    assert.ok(clash.rows.every((x) => x.error.includes('重复')))
    assert.equal(clash.summary.errors, 2)
    assert.ok(!clash.token)
  }
  assert.equal((await a(preview, { action: '续期', ids: [first], due: later })).summary.errors, 1)
  const old = {
    app: 'leave',
    title: '旧历史假期',
    employeeId: 'e12',
    due: day(today, -1),
    balance: 2.25,
    status: '有效',
    detail: '已核实旧记录',
  }
  await a('record', { ...old, status: '已结转' }, 409)
  await a('record', old)
  const legacy = (await s(board)).rows.find((r) => r.title === old.title)
  assert.equal(legacy.available, 2.25)
  assert.equal(legacy.current, 0)
  await run({ action: '续期', ids: [legacy.id], due: today })
  assert.equal((await item(legacy.id)).current, 2.25)
  await run({ action: '结转', ids: [legacy.id], due })
  const oldNow = await item(legacy.id)
  assert.equal(oldNow.current, 0)
  assert.equal(oldNow.transferred, 2.25)
  assert.equal((await item(oldNow.target)).allocation, 2.25)
})
test('明细导出分开列示已用、待批与销假，不输出申请事由，历史分页超出原界面 25 条', async (t) => {
  const { a, s, m, issue, half, approve, cancel, today } = await setup(t)
  const id = await issue()
  const use = await half(id),
    pending = await half(id, day(today, 41))
  await approve(use.id)
  const body = { ids: [id], mode: 'requests' }
  await s(download, body, 403)
  await m(download, body, 403)
  const exported = await a(download, body)
  assert.equal(exported.rows.length, 3)
  assert.ok(!JSON.stringify(exported).includes('隐私不应'))
  assert.deepEqual(exported.rows[1].slice(-3), ['待审批', 0, 0.5])
  assert.deepEqual(exported.rows[2].slice(-3), ['已通过', 0.5, 0])
  await cancel(use.id)
  await s('withdraw', { id: pending.id, version: 1 })
  assert.ok((await a(download, body)).rows.slice(1).every((r) => !r.at(-1) && !r.at(-2)))
  for (let n = 1; n <= 26; n++) {
    const { record } = await a('record?id=' + id)
    await a('record', { ...record, detail: '复核记录 ' + n })
  }
  const ledger = await s(detail(id, 'history') + '&pageSize=25&page=2')
  assert.equal(ledger.total, 27)
  assert.equal(ledger.rows.length, 2)
  assert.equal(ledger.rows[1].before, null)
})
test('旧库从迁移 32 升级后保留存量额度和流水，多次打开不自动补余额', async (t) => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const folder = mkdtempSync(join(tmpdir(), 'qh-leave-desk-')),
    file = join(folder, 'legacy.sqlite')
  t.after(() => rmSync(folder, { recursive: true, force: true }))
  const original = await fixture(t, { file })
  const { a } = await original.roles()
  const input = {
    title: '迁移核对',
    due: day(original.today, 30),
    amount: 2.5,
    detail: '旧版入口',
    employeeIds: ['e12'],
  }
  await a('leave/grant', { ...input, token: (await a('leave/preview', input)).token })
  const source = original.db.one("SELECT * FROM extensions WHERE app='leave'")
  const events = original.db.all('SELECT * FROM grant_events')
  for (const table of ['leave_desk_items', 'leave_desk_batches', 'leave_desk_checks'])
    original.db.run('DROP TABLE ' + table)
  original.db.run('DELETE FROM schema_migrations WHERE version>=33')
  await original.close()
  for (let i = 0; i < 2; i++) {
    const f = await fixture(t, { file })
    const s = await f.login('staff')
    const [r] = (await s(board)).rows
    assert.equal(r.current, 2.5)
    assert.deepEqual(f.db.byId('extensions', r.id), source)
    assert.deepEqual(f.db.all('SELECT * FROM grant_events'), events)
    assert.equal(f.db.one('SELECT COUNT(*) n FROM leave_desk_items').n, 0)
    await f.close()
  }
})
