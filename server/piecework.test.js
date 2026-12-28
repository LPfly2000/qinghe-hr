import assert from 'node:assert/strict'
import test from 'node:test'
import { fixture } from '../tests/fixture.mjs'
import { day } from './db.js'
import { calculatePiece } from '../shared/piecework.js'

const p = 'piecework/',
  op = p + 'operation',
  submit = p + 'submit',
  decide = p + 'decide',
  preview = p + 'pay/preview',
  commit = p + 'pay/commit'
const item = (id) => p + 'item?id=' + id
const approval = (r, action = 'approve') => ({
  id: r.id,
  version: r.version,
  action,
  comment: '核对实际报工',
})
const confirm = (b, v) => ({
  ...b,
  token: v.token,
  reason: '已核实人员与金额',
  acknowledge: true,
  confirmPiece: true,
})
async function setup(t, unit = '件') {
  const f = await fixture(t)
  const { a, m, s } = await f.roles()
  const month = f.today.slice(0, 7)
  const create = {
    action: 'create',
    project: '组件 A32',
    process: '测试与组装',
    unit,
    price: '3.25',
    effective: day(f.today, -20),
    reason: '项目初始报价',
  }
  const { id, rateId } = await a(op, create)
  const report = {
    employeeId: 'e12',
    due: f.today,
    operationId: id,
    rateId,
    quantity: 12,
    rejected: 2,
    defect: '划伤',
    reference: 'JOB-01',
    detail: '已复点',
  }
  const work = async (employeeId, reference = 'O-01', patch = {}) => {
    const r = await a(submit, { ...report, employeeId, reference, ...patch })
    return m(decide, approval(r))
  }
  const payroll = (id = 'e21') => f.db.one('SELECT * FROM payroll WHERE employeeId=? AND month=?', id, month)
  const reference = (id) => 'payroll/reference?employeeId=' + id + '&month=' + month
  const transfer = (...employeeIds) => ({ month, employeeIds })
  return { ...f, a, m, s, month, create, id, rateId, report, work, payroll, reference, transfer }
}
test('合格量、百小时分与舍入，拒绝不安全数量、负数或超额', () => {
  assert.equal(calculatePiece('件', 33, 1, 3).cents, 96)
  assert.equal(calculatePiece('件', 20, 20, 655).cents, 0)
  assert.equal(calculatePiece('小时', '1.50', 0, 333).cents, 500)
  assert.equal(calculatePiece('小时', '0.01', 0, 50).cents, 1)
  for (const x of [
    ['件', 0, 0],
    ['件', '5e3', 1],
    ['件', 1.2, 0],
    ['件', 4, 5],
    ['批', true, 0],
    ['件', 1, -1],
    ['小时', 0, 0],
    ['小时', '1.333', 0],
    ['小时', '1.23', 1],
    ['小时', 24.1, 0],
  ]) {
    assert.throws(() => calculatePiece(...x, 13))
  }
  assert.throws(() => calculatePiece('件', 1e6, 0, 1e8))
})
test('管理员建工序，指定范围和单价生效版本；禁止追溯改写、并发改价和跨部门读取', async (t) => {
  const { a, m, s, db, id, create, report, today } = await setup(t)
  for (const c of [m, s]) {
    await c(op, create, 403)
    await c(p + 'options?manage=1', undefined, 403)
  }
  const departmentId = db.one("SELECT id FROM departments WHERE name='人事行政部'").id
  const other = await a(op, { ...create, departmentId })
  assert.ok(!(await s(p + 'options')).operations.some((x) => x.id === other.id))
  await s(submit, { ...report, operationId: other.id, rateId: other.rateId }, 403)
  await m(p + 'options?employeeId=e1', undefined, 403)
  await a(op, { ...create, project: '组件 ａ３２' }, 409)
  const rate = { action: 'rate', id, version: 1, effective: today, price: '4.33', reason: '调整' }
  const result = await a(op, rate)
  await a(op, rate, 409)
  await s(submit, report, 409)
  const prior = await s(submit, { ...report, due: day(today, -1) })
  assert.equal((await a(item(prior.id))).row.total, 3250)
  const next = await s(submit, { ...report, rateId: result.rateId, reference: 'JOB-02' })
  assert.equal((await m(item(next.id))).row.total, 4330)
  await a(op, { ...rate, version: 2 }, 409)
  const archive = { action: 'archive', archived: true, id, version: 2, reason: '停用' }
  await a(op, archive)
  await s(submit, { ...report, rateId: result.rateId, reference: 'JOB-03' }, 409)
  await a(decide, approval(prior))
  await a(op, { ...archive, archived: false, version: 3 })
  const { operations } = await s(p + 'options')
  assert.equal(operations.find((x) => x.id === id).rates.length, 2)
  assert.ok(!('actor' in operations[0].rates[0]))
  assert.throws(() => db.run('UPDATE piece_rates SET cents=1'), /不可修改/)
  assert.throws(() => db.run('DELETE FROM piece_events'), /不可删除/)
  assert.throws(() => db.run('INSERT OR REPLACE INTO piece_events SELECT * FROM piece_events'), /不可替换/)
})
test('报工审核和退回重提，按人防重、异人复核、工单权限与员工调岗实时生效', async (t) => {
  const { a, m, s, db, report, month } = await setup(t)
  const r = await s(submit, { ...report, status: '已核对', total: 100, price: '20' })
  const pending = await m(item(r.id))
  assert.equal(pending.row.status, '待核对')
  assert.equal(pending.row.total, 3250)
  assert.equal(pending.row.units, 10)
  assert.ok(!('salary' in pending.row) && !('slipId' in pending.row))
  await s(decide, approval(r), 403)
  await s(submit, { ...report, employeeId: 'e21' }, 403)
  await s(submit, { ...report, reference: ' job-０１ ' }, 409)
  const second = await m(submit, { ...report, employeeId: 'e21' })
  await m(decide, approval(second), 403)
  await a(decide, approval(second))
  await s(item(second.id), undefined, 403)
  await m(decide, { ...approval(r), comment: ' ' }, 400)
  const sentBack = await m(decide, approval(r, 'return'))
  await a(decide, approval(r), 409)
  await s(submit, { ...report, ...r }, 409)
  const fixed = await s(submit, { ...report, ...sentBack, quantity: 20 })
  await m(decide, approval(fixed))
  const data = await s(item(r.id))
  assert.equal(data.row.total, 5850)
  assert.deepEqual(
    data.history.map((x) => x.action),
    ['已核对', '修改重提', '已退回', '提交报工'],
  )
  assert.equal(data.history[3].units, 10)
  assert.ok(db.one("SELECT 1 FROM notices WHERE kind='piecework' AND target=? AND employeeId='e12'", r.id))
  await s(decide, approval(data.row, 'cancel'), 409)
  const back = await a(decide, approval(data.row, 'reopen'))
  db.run("UPDATE employees SET department='人事行政部' WHERE id='e12'")
  await m(item(r.id), undefined, 403)
  assert.equal(
    (await m(p + 'list?month=' + month)).items.some((x) => x.id === r.id),
    false,
  )
  const voided = await s(decide, approval(back, 'cancel'))
  assert.equal(voided.status, '已作废')
  await s(submit, report, 409)
})
test('计时报工按小时统一核算，校验任职期间、锁月、总量、质量说明与同日 24 小时上限', async (t) => {
  const { a, m, s, db, month, today, report, id, create } = await setup(t, '小时')
  const row = { ...report, quantity: '1.50', rejected: 0 }
  await s(submit, { ...row, due: day(today, 1) }, 400)
  await s(submit, { ...row, due: '2000-01-01' }, 409)
  await s(submit, report, 400)
  const r = await s(submit, row)
  assert.equal((await m(item(r.id))).row.total, 488)
  await s(submit, { ...row, reference: 'X2', quantity: '22.51' }, 400)
  await s(submit, { ...row, reference: 'X2', quantity: '22.5' })
  const other = await a(op, { ...create, process: '质量检验', unit: '件' })
  await s(
    submit,
    { ...report, operationId: other.id, rateId: other.rateId, reference: 'QA', defect: '' },
    400,
  )
  await a(op, { action: 'rate', id, version: 1, price: 10, effective: today, reason: '追溯' }, 409)
  db.run("INSERT INTO month_closures VALUES(?,1,'管理','2020-01-01','锁定',1,'{}')", month)
  await s(submit, { ...row, reference: 'X3' }, 409)
  await m(decide, approval(r), 409)
  await s(decide, approval(r, 'cancel'), 409)
  await a(op, { ...create, process: '新工序', effective: today }, 409)
  assert.ok((await s(item(r.id))).locked)
})
test('兼容原计件记录和演示，不可经通用写入路径改动新流程，旧台账不能直接宣告结算', async (t) => {
  const { a, s, m, db, today, report, reference, month } = await setup(t)
  const admin = (await a('state')).records.filter((x) => x.app === 'piece')
  assert.ok(admin.length)
  assert.equal((await s(item(admin[0].id))).row.price, 3.2)
  assert.equal(
    (await m('state')).records.some((x) => x.app === 'piece'),
    false,
  )
  const r = await s(submit, report)
  const shadow = (await a('record?id=' + r.id)).record
  assert.equal(shadow.units, 10)
  assert.equal(shadow.price, 3.25)
  assert.ok(!('reference' in shadow) && !('defect' in shadow))
  await a('record', { ...shadow, status: '已核对' }, 409)
  await m('record', shadow, 403)
  await s('record', shadow, 403)
  await a(decide, approval(r))
  const input = {
    employeeId: 'e12',
    app: 'piece',
    title: '历史条目',
    due: today,
    price: '1.55',
    units: 3,
    status: '待核对',
    detail: '原始登记',
  }
  await a('record', { ...input, status: '已结算' }, 400)
  const { id } = await a('record', input)
  const verify = { ...input, id, status: '已核对', version: 1 }
  await a('record', { ...verify, price: 10 }, 409)
  await a('record', verify)
  const ref = await a(reference('e12'))
  assert.equal(ref.pieceValue, 37.15)
  assert.equal(ref.pieces, 2)
  assert.equal(ref.pieceDetail.legacy, 1)
  await a('record', { ...verify, status: '已结算', version: 2 }, 400)
  await a('record', { ...verify, status: '已结算', version: 2, detail: '线下凭证 001' })
  assert.equal((await a(reference('e12'))).pieceValue, 32.5)
  await a('record', { ...verify, version: 3 }, 409)
  db.run("INSERT INTO month_closures VALUES(?,1,'管理','2020-01-01','锁定',1,'{}')", month)
  await a('record', input, 409)
})
test('按月入薪锁定已核对工单和金额，不可覆盖已发或人工工资、跨路径篡改或重复入账', async (t) => {
  const { a, m, s, db, month, work, transfer, payroll, reference } = await setup(t)
  const r = await work('e21')
  await work('e21', 'O-02', { quantity: 5, rejected: 0 })
  await work('e22')
  await work('e23')
  await work('e24')
  const manual={ employeeId: 'e22', month, base: 10, status: '已发布' }
  await a.save('payroll',manual,409)
  const inputProof=await a(reference('e22'))
  assert.ok(inputProof.flags.some(x=>x.includes('计件')))
  await a.save('payroll',{...manual,sourceToken:inputProof.sourceToken})
  await a.save('payroll', { employeeId: 'e23', month, base: 10, status: '草稿' })
  const csv = {
    month,
    sheet: [
      ['工号', '月份', '计件工资'],
      ['QH0021', month, '48.75'],
    ],
  }
  const ordinary = await a('payroll/import/preview', csv)
  assert.equal(ordinary.summary.errors, 1)
  for (const c of [m, s]) {
    await c(p + 'pay?month=' + month, undefined, 403)
    await c(preview, transfer('e21'), 403)
    await c(commit, {}, 403)
    await c(reference('e21'), undefined, 403)
  }
  const { rows } = await a(p + 'pay?month=' + month)
  assert.match(rows.find((x) => x.id === 'e22').block, /已发布/)
  assert.match(rows.find((x) => x.id === 'e23').block, /人工/)
  await a(preview, transfer('e21', 'e21'), 400)
  await a(preview, transfer('e21', 'e22'), 409)
  const body = transfer('e21')
  const v = await a(preview, body)
  assert.equal(v.amount, 4875)
  assert.equal(v.count, 2)
  assert.ok(!payroll())
  await a(commit, { ...confirm(body, v), confirmPiece: false }, 400)
  await a(commit, { ...confirm(body, v), employeeIds: ['e24'] }, 409)
  await a('payroll/import/commit', { ...csv, ...confirm(body, v) }, 409)
  const before = await a(preview, body)
  const [first, replay] = await Promise.all([a(commit, confirm(body, v)), a(commit, confirm(body, v))])
  assert.deepEqual([first.replayed, replay.replayed].sort(), [false, true])
  assert.equal(payroll().bonus, 48.75)
  assert.equal(payroll().status, '草稿')
  assert.equal((await a(item(r.id))).row.status, '已入薪')
  assert.equal((await a(reference('e21'))).pieceDetail.posting.cents, 4875)
  await a(commit, confirm(body, before), 409)
  await a(commit, { ...confirm(body, v), employeeIds: ['e24'] }, 409)
  await a(preview, body, 409)
  await a(decide, approval((await a(item(r.id))).row, 'reopen'), 409)
  await a(submit, { ...(await a(item(r.id))).row, reference: 'other', id: undefined }, 409)
  assert.equal(db.one('SELECT COUNT(*) n FROM piece_postings').n, 1)
  assert.throws(() => db.run('DELETE FROM piece_postings'), /不可删除/)
  const detail = await a('payroll/item?id=' + payroll().id)
  await a.save('payroll', { ...detail.slip, month: day(month + '-01', 45).slice(0, 7) }, 409)
  const check = await a('payroll/import/preview', csv)
  assert.match(check.results[0].errors.join(' '), /计件记录/)
  const bonus = {
    month,
    sheet: [
      ['工号', '月份', '奖金'],
      ['QH0021', month, '20'],
    ],
  }
  const bonusPreview = await a('payroll/import/preview', bonus)
  await a('payroll/import/commit', {
    ...bonus,
    token: bonusPreview.token,
    acknowledge: true,
    reason: '补充奖励',
  })
  assert.equal(payroll().bonus, 68.75)
  assert.equal((await a(reference('e21'))).pieceDetail.posting.componentCents, 4875)
  const updated = await a('payroll/item?id=' + payroll().id)
  await a('payroll/void', { id: payroll().id, token: updated.token, reason: '单据核实' })
  assert.equal((await a(reference('e21'))).pieceDetail.posting.slipStatus, '已作废')
  await a(preview, body, 409)
})
test('核对后退回、相同金额重提、锁月使原工资预检失效；待处理报工不允许遗漏', async (t) => {
  const { a, m, db, month, work, report, transfer, payroll } = await setup(t)
  const body = transfer('e21')
  const r = await work('e21')
  const prepared = confirm(body, await a(preview, body))
  const pending = await a(submit, { ...report, employeeId: 'e21', reference: 'extra' })
  await a(commit, prepared, 409)
  await a(preview, body, 409)
  await a(decide, approval(pending, 'cancel'))
  const returned = await a(decide, approval(r, 'reopen'))
  await a(preview, body, 409)
  const fresh = await a(submit, { ...report, ...returned, employeeId: 'e21', reference: 'O-01' })
  await m(decide, approval(fresh))
  await a(commit, prepared, 409)
  const next = confirm(body, await a(preview, body))
  db.run("INSERT INTO month_closures VALUES(?,1,'管理','2020-01-01','锁定',1,'{}')", month)
  assert.ok((await a(p + 'pay?month=' + month)).locked)
  await a(commit, next, 409)
  await a(preview, body, 409)
  assert.equal(payroll(), undefined)
})
test('入薪事务在工单末行失败时回滚工资单、审计、导入凭据占用和明细状态，原令牌仍可重试', async (t) => {
  const { a, db, work, transfer, payroll } = await setup(t)
  const r = await work('e21')
  await work('e22')
  const body = transfer('e21', 'e22')
  const req = confirm(body, await a(preview, body))
  const counts = () =>
    [
      'payroll',
      'pay_events',
      'piece_events',
      'logs',
      'pay_imports',
      'pay_import_checks',
      'piece_postings',
    ].map((t) => db.one('SELECT COUNT(*) n FROM ' + t).n)
  const before = counts()
  db.run(
    "CREATE TRIGGER force_rollback BEFORE UPDATE ON extensions WHEN NEW.app='piece' AND NEW.status='已入薪' AND NEW.employeeId='e22' BEGIN SELECT RAISE(ABORT,'QH_LOCKED_MONTH'); END",
  )
  await a(commit, req, 409)
  assert.deepEqual(counts(), before)
  assert.equal((await a(item(r.id))).row.status, '已核对')
  assert.ok(!payroll())
  db.run('DROP TRIGGER force_rollback')
  await a(commit, req)
  assert.equal(payroll().bonus, 32.5)
  assert.equal(payroll('e22').bonus, 32.5)
})
test('同工单号多人协作，500 人各一单，分工序复核与批量入薪', async (t) => {
  const { a, db, work, transfer } = await setup(t)
  const sample = db.byId('employees', 'e21')
  const ids = Array.from({ length: 500 }, (_, i) => 'X' + String(i + 1).padStart(4, '0'))
  db.transaction(() => {
    for (const id of ids) db.put('employees', { ...sample, id, code: id, name: '演示' + id })
  })
  for (const id of ids) await work(id, 'SHIFT-01')
  const start = performance.now()
  const body = transfer(...ids)
  const v = await a(preview, body)
  const middle = performance.now()
  assert.equal(v.amount, 500 * 3250)
  assert.equal(v.count, 500)
  const receipt = await a(commit, confirm(body, v))
  const end = performance.now()
  assert.equal(receipt.summary.count, 500)
  assert.equal(receipt.summary.bonus, 500 * 3250)
  assert.equal(db.one('SELECT COUNT(*) n FROM piece_postings').n, 500)
  t.diagnostic(
    '500 人各一张工单，内存库本机 HTTP 预检 ' +
      Math.round(middle - start) +
      ' ms，提交 ' +
      Math.round(end - middle) +
      ' ms',
  )
})
test('严格区分演示模式和正式库，样例工序不产生任何工资或报工', async (t) => {
  const real = await fixture(t, { demo: false })
  const admin = await real.login()
  assert.equal((await admin(p + 'options?manage=1')).operations.length, 0)
  const demo = await fixture(t)
  const other = await demo.login()
  assert.equal((await other(p + 'options?manage=1')).operations.length, 2)
  assert.equal(demo.db.one('SELECT COUNT(*) n FROM piece_work').n, 0)
  assert.equal(demo.db.one('SELECT COUNT(*) n FROM piece_postings').n, 0)
})
test('批量核对逐项重验、同人不可自审，拒绝瑕疵重提和档案变化；导出范围按当前权限重新查询', async (t) => {
  const { a, m, s, db, report } = await setup(t)
  const reportA = await s(submit, { ...report, reference: 'A1', rejected: 0 })
  const reportB = await s(submit, { ...report, reference: 'B1', rejected: 0 })
  const reportC = await s(submit, { ...report, reference: 'C1', rejected: 2 })
  const outside = await a(submit, { ...report, employeeId: 'e21', reference: 'P1', rejected: 0 })
  const batch = p + 'batchApprove'
  const input = (items) => ({ items, acknowledge: true, comment: '核对生产交接单' })
  const view = await m(p + 'list?scope=review')
  const clean = view.items.filter((x) => x.workerVersion)
  const person = db.byId('employees', 'e12')
  const damaged = { ...reportC, workerVersion: person.version }
  assert.equal(clean.length, 3)
  await s(batch, input(clean), 403)
  await a(batch, input(clean), 403)
  await m(batch, { ...input(clean), acknowledge: false }, 400)
  await m(batch, input([clean[0], damaged]), 409)
  assert.equal((await m(item(clean[0].id))).row.status, '待核对')
  const rejected = await m(decide, approval(reportC, 'return'))
  await s(submit, { ...report, ...rejected, reference: 'C1', rejected: 0 })
  assert.equal(
    (await m(p + 'list?scope=review')).items.find((x) => x.id === reportC.id).workerVersion,
    undefined,
  )
  db.run("UPDATE employees SET name='已更新' WHERE id='e12'")
  await m(batch, input(clean), 409)
  const verified = (await m(p + 'list?scope=review')).items.filter((x) => x.workerVersion)
  await m(batch, input(verified))
  assert.equal((await s(item(reportA.id))).row.status, '已核对')
  assert.equal((await s(item(reportB.id))).row.status, '已核对')
  assert.equal((await a(item(outside.id))).row.status, '已核对')
  const own = await s(p + 'export', { scope: 'mine' })
  assert.ok(own.rows.length > 0 && own.rows.every((row) => row[0] === person.code))
  assert.equal((await m(p + 'export', { scope: 'legacy' })).rows.length, 0)
  assert.equal((await m(p + 'export', { q: 'QH0012' })).rows.length, 3)
  db.run("UPDATE employees SET department='人事行政部' WHERE id='e12'")
  assert.equal((await m(p + 'export', { q: 'QH0012' })).rows.length, 0)
  assert.ok(db.one("SELECT 1 FROM logs WHERE action='导出计件记录'"))
})
