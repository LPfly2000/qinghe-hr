import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { payrollImportSchema } from './payrollImport.js'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { connect, day } from './db.js'
import { fixture } from '../tests/fixture.mjs'
import { fen } from '../shared/pay.js'
import { readPayrollSheet } from '../src/payrollCsv.js'

const root = 'payroll/import/',
  preview = root + 'preview',
  commit = root + 'commit',
  template = root + 'template'
const history = (month) => root + 'history?month=' + month
const file = (month, ...rows) => ({
  month,
  sheet: [['工号', '工资月份', '奖金'], ...rows.map(([code, amount]) => [code, month, amount])],
})
const confirm = (body, { token }, params = {}) => ({
  ...body,
  token,
  reason: '业务填报已核对',
  acknowledge: true,
  ...params,
})
async function setup(t, dual = false) {
  const f = await fixture(t),
    { a, m, s } = await f.roles()
  let b
  if (dual) {
    await a('manageAccount', { username: 'manager', role: 'admin' })
    b = await f.login('manager')
    await a('settings', { ...(await a.page('企业设置')).settings, dualPay: true })
  }
  const month = day(f.today, 70).slice(0, 7)
  const slip = (id = 'e12') => f.db.one('SELECT * FROM payroll WHERE month=? AND employeeId=?', month, id)
  return { ...f, a, b, m, s, month, slip }
}
test('升级不更改历史工资、不猜测旧草稿来源，空库及重复启动可用', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qh-pay-import-')),
    path = join(dir, 'test.sqlite')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const db = connect(path, true)
  const snapshot = db.all('SELECT * FROM payroll ORDER BY id')
  try {
    db.run('DROP TABLE pay_import_checks')
    db.run('DROP TABLE pay_imports')
  } finally {
    db.close()
  }
  for (let i = 0; i < 2; i++) {
    const connection = new DatabaseSync(path)
    try {
      payrollImportSchema(null, (sql) => connection.exec(sql))
    } finally {
      connection.close()
    }
    const reopened = connect(path, true)
    try {
      assert.deepEqual(reopened.all('SELECT * FROM payroll ORDER BY id'), snapshot)
      assert.equal(reopened.one('SELECT COUNT(*) n FROM pay_imports').n, 0)
      assert.equal(reopened.one('SELECT COUNT(*) n FROM pay_import_checks').n, 0)
    } finally {
      reopened.close()
    }
  }
})
test('工号精确匹配、姓名和部门交叉核对、别名、分位合计、追加明细与上月发布对比', async (t) => {
  const { a, db, month, slip, s, m } = await setup(t)
  const prior = day(month + '-01', -1).slice(0, 7)
  await a.save('payroll', { employeeId: 'e12', month: prior, base: 50, status: '已发布' })
  const e = db.byId('employees', 'e12')
  const { sheet } = await a(template, { month, department: e.department })
  assert.ok(sheet.length > 2 && sheet.slice(1).every((row) => row[2] === e.department && row[3] === month))
  assert.ok(sheet[0].includes('实扣个税') && !sheet[0].includes('基本工资'))
  const body = {
    month,
    sheet: [
      [
        '\uFEFF员工工号',
        '员工姓名',
        '部门',
        '月份',
        '奖金',
        '津贴',
        '手工扣款',
        '实扣个税',
        '个人社保',
        '增发：夜班',
        '扣减:住宿费',
      ],
      [
        e.code.toLowerCase(),
        e.name,
        e.department,
        month,
        '0.10',
        '0.20',
        '0.13',
        '33.01',
        '17.31',
        '2.79',
        '5.12',
      ],
    ],
  }
  const p = await a(preview, body)
  assert.equal(p.summary.total, fen(e.salary) + 309 - 5557)
  assert.equal(p.summary.bonus, 309)
  assert.equal(p.summary.deduction, 5557)
  assert.equal(p.summary.items.length, 7)
  assert.equal(p.summary.previous, 5000)
  assert.equal(p.summary.comparable, p.summary.total)
  assert.equal(p.summary.compared, 1)
  assert.match(p.results[0].warnings.join(' '), /20%/)
  assert.ok(!slip())
  const out = await a(commit, confirm(body, p, { status: '已发布' }))
  const row = slip()
  assert.equal(row.total, p.summary.total / 100)
  assert.equal(row.status, '草稿')
  const detail = await a('payroll/item?id=' + row.id)
  assert.equal(detail.slip.components[3].label, '个人所得税')
  assert.equal(detail.slip.components[4].label, '社保个人部分')
  assert.equal(detail.slip.bonus, 0)
  assert.equal(detail.slip.deduction, 0)
  assert.equal(detail.history[0].action, '导入工资变量')
  assert.match(detail.history[0].reason, new RegExp(out.id))
  assert.deepEqual((await a(history(month))).history[0].summary, p.summary)
  for (const c of [m, s]) {
    await c('payroll/item?id=' + row.id, undefined, 404)
    for (const path of [preview, commit, template, history(month)])
      await c(path, path.includes('?') ? undefined : confirm(body, p), 403)
  }
  assert.equal(db.one("SELECT count(*) n FROM logs WHERE detail LIKE '%业务填报已核对%'").n, 0)
  assert.throws(() => db.run('DELETE FROM pay_imports'), /不可删除/)
  assert.throws(() => db.run('UPDATE pay_imports SET summary=?', '{}'), /不可修改/)
  assert.throws(() => db.run('INSERT OR REPLACE INTO pay_imports SELECT * FROM pay_imports'), /不可替换/)
})
test('拒绝非法列和金额，逐行列出所有问题，不给部分有效行提交令牌', async (t) => {
  const { a, month, slip } = await setup(t)
  const invalid = [
    '-0.01',
    '1e3',
    '+1',
    '￥100',
    '0.001',
    '1,200',
    '1000000000.01',
    '=1+1',
    'NaN',
    'Infinity',
    '-0',
    '1.',
  ]
  for (const value of invalid) {
    const p = await a(preview, file(month, ['QH0012', value]))
    assert.equal(p.summary.errors, 1, value)
    assert.match(p.results[0].errors[0], /奖金/)
    assert.ok(!p.token)
  }
  for (const fields of [
    ['奖金', '增发：奖金'],
    ['实扣个税', '个人所得税'],
    ['姓名'],
    ['增发:姓名'],
    ['基本工资'],
    ['实发'],
    ['扣减:实发工资'],
    ['增发:实扣个税'],
    ['扣减:奖金'],
    ['增发:'],
    ['扣减:=SUM()'],
    ['未识别'],
    ['增发:重\n复'],
  ]) {
    await a(
      preview,
      {
        month,
        sheet: [
          ['工号', '工资月份', ...fields],
          ['QH0012', month, '2'],
        ],
      },
      400,
    )
  }
  for (const sheet of [
    null,
    [],
    [[]],
    [
      ['工号', '月份', '奖金'],
      [null, month, '3'],
    ],
    [
      ['工号', '月份', '奖金'],
      ['QH0012', month, 3],
    ],
    [['工号', '月份', '奖金'], ...Array(501).fill([])],
  ])
    await a(preview, { month, sheet }, 400)
  const body = {
    month,
    sheet: [
      ['工号', '月份', '姓名', '部门', '奖金', '手工扣款'],
      ['QH0012', month, '', '', '1', ''],
      ['QH0013', month, '', '', '2', ''],
      ['qh0013', month, '', '', '', ''],
      ['QH0145', month, '', '', '5', ''],
      ['QH0014', month, '错误', '错误', '1.001', '+2'],
      ['QH0015', '2000-01', '', '', '1', ''],
      ['QH0016', month, '', '', '', '9999999'],
      ['QH0017', month, '', '', '1000000000', ''],
      ['QH0018', month, '', '', '1'],
      ['QH0019', month, '', '', '', ''],
    ],
  }
  const check = await a(preview, body)
  assert.equal(check.summary.count, 1)
  assert.equal(check.summary.errors, 8)
  assert.equal(check.summary.skipped, 1)
  assert.equal(check.results[4].errors.length, 4)
  assert.match(check.results[2].errors.join(' '), /重复/)
  assert.match(check.results[6].errors.join(' '), /负/)
  assert.ok(!check.token)
  await a(commit, confirm(body, { token: '伪造' }), 409)
  assert.ok(!slip())
})
test('固定金额幂等，重复请求返回原回执，不累计。新补充列保留旧值，零覆盖另行确认', async (t) => {
  const { a, month, slip, db } = await setup(t)
  const body = file(month, ['QH0012', '0.33'])
  const first = await a(preview, body)
  const second = await a(preview, body)
  const request = confirm(body, first)
  const results = await Promise.all([a(commit, request), a(commit, request)])
  assert.deepEqual(results.map((x) => x.replayed).sort(), [false, true])
  assert.equal(results[0].id, results[1].id)
  assert.equal(db.one('SELECT COUNT(*) n FROM pay_events WHERE slipId=?', slip().id).n, 1)
  await a(commit, confirm(body, second), 409)
  await a(commit, { ...request, reason: '已改' }, 409)
  const noop = await a(preview, body)
  assert.equal(noop.summary.unchanged, 1)
  assert.ok(!noop.token)
  const next = {
    month,
    sheet: [
      ['工号', '月份', '奖金', '餐补'],
      ['QH0012', month, '', '0.15'],
    ],
  }
  const more = await a(preview, next)
  assert.equal(more.summary.replacements, 0)
  await a(commit, confirm(next, more))
  assert.equal(slip().bonus, 0.48)
  const clear = file(month, ['QH0012', '0'])
  const check = await a(preview, clear)
  assert.equal(check.summary.replacements, 1)
  assert.equal(check.results[0].changes[0].before, 33)
  assert.equal(check.summary.total - check.summary.before, -33)
  await a(commit, confirm(clear, check), 400)
  await a(commit, confirm(clear, check, { replace: true }))
  assert.equal(slip().bonus, 0.15)
  await a(commit, request)
  assert.equal(slip().bonus, 0.15)
  assert.equal((await a(history(month))).history.length, 3)
})
test('双人核薪、批量底稿、手工稿与发布保护，制单人不可自审', async (t) => {
  const { a, b, s, month, slip, db } = await setup(t, true)
  const { department } = db.byId('employees', 'e12')
  const pre = await a('payroll/drafts?' + new URLSearchParams({ month, department }))
  await a('drafts', { month, department, token: pre.token })
  const body = file(month, ['QH0012', '78.95'])
  const p = await a(preview, body)
  assert.equal(p.summary.updated, 1)
  assert.equal(p.dualPay, true)
  await b(commit, confirm(body, p), 409)
  assert.match((await b(preview, body)).results[0].errors.join(' '), /原制单人/)
  await a(commit, confirm(body, p))
  const ids = [slip().id]
  await a('payroll/preview', { ids }, 403)
  const review = await b('payroll/preview', { ids })
  await b('payroll/publish', { ids, token: review.token, reason: '复核明细' })
  const mine = await s('payroll/item?id=' + ids[0])
  assert.equal(mine.history.length, 1)
  assert.equal(mine.slip.components[0].amount, 78.95)
  assert.match((await a(preview, body)).results[0].errors.join(' '), /已发布/)
  const manual = pre.list.find((x) => x.id !== 'e12')
  const other = slip(manual.id)
  await a.save('payroll', { ...other, bonus: 9.5 })
  const edited = await a(preview, file(month, [manual.code, '10']))
  assert.match(edited.results[0].errors.join(' '), /人工/)
  const { sheet, skipped } = await a(template, { month, department })
  assert.ok(!sheet.some((row) => row[0] === 'QH0012' || row[0] === manual.code))
  assert.equal(skipped, 2)
})
test('预检绑定会话、文件和核算快照，防止重放过期令牌与锁定后跨月覆盖', async (t) => {
  const { a, db, month, slip, login } = await setup(t)
  const body = file(month, ['QH0012', '18.6'])
  const prepare = async () => confirm(body, await a(preview, body))
  const first = await prepare()
  await a(commit, { ...first, acknowledge: false }, 400)
  await a(commit, { ...first, reason: '  ' }, 400)
  await a(commit, { ...first, ...file(month, ['QH0012', '9']) }, 409)
  const other = await login()
  await other(commit, first, 409)
  db.run('UPDATE pay_import_checks SET expires=0 WHERE id=?', first.token)
  assert.match((await a(commit, first, 409)).error, /10 分钟/)
  const changed = await prepare()
  db.run("UPDATE employees SET salary=salary+1 WHERE id='e12'")
  await a(commit, changed, 409)
  const rules = await prepare()
  await a('manageAccount', { username: 'manager', role: 'admin' })
  await a('settings', { ...(await a.page('企业设置')).settings, dualPay: true })
  await a(commit, rules, 409)
  const locked = await prepare()
  db.run("INSERT INTO month_closures VALUES(?,1,'核对','2020-01-01','核实',1,'{}')", month)
  for (const path of [template, preview, commit]) assert.match((await a(path, locked, 409)).error, /已锁定/)
  db.run('UPDATE month_closures SET version=2,locked=0 WHERE month=?', month)
  await a(commit, locked, 409)
  const p = await prepare()
  await a.save('payroll', { employeeId: 'e12', month, base: 30, bonus: 42, status: '草稿' })
  await a(commit, p, 409)
  assert.equal(slip().bonus, 42)
  assert.match((await a(preview, body)).results[0].errors.join(' '), /人工/)
  for (let i = 0; i < 11; i++) await a(preview, file(month, ['QH0013', '0.01']))
  assert.equal(db.one('SELECT count(*) n FROM pay_import_checks').n, 10)
})
test('中途失败整批回滚，跟踪记录和预检凭据也保持事务一致', async (t) => {
  const { a, month, slip, db } = await setup(t)
  const body = file(month, ['QH0012', '14.56'], ['QH0013', '89.23'])
  const req = confirm(body, await a(preview, body))
  const counts = () =>
    ['payroll', 'pay_meta', 'pay_events', 'pay_imports', 'pay_import_checks', 'logs'].map(
      (table) => db.one('SELECT count(*) n FROM ' + table).n,
    )
  db.run(
    "CREATE TRIGGER simulate_rollback BEFORE INSERT ON payroll WHEN NEW.employeeId='e13' BEGIN SELECT RAISE(ABORT,'QH_LOCKED_MONTH'); END",
  )
  const state = counts()
  await a(commit, req, 409)
  assert.deepEqual(counts(), state)
  assert.ok(!slip())
  db.run('DROP TRIGGER simulate_rollback')
  const result = await a(commit, req)
  assert.equal(result.summary.count, 2)
  assert.equal(slip().bonus, 14.56)
  assert.equal(slip('e13').bonus, 89.23)
})
test('历史工资标准、入离职、已批准离职与作废规则在模板及提交中一致', async (t) => {
  const { a, db, month, slip } = await setup(t)
  const first = month + '-01'
  db.run("UPDATE employees SET hireDate=? WHERE id='e12'", day(first, 45))
  db.run("UPDATE employees SET exitDate=?,status='离职' WHERE id='e13'", day(first, -1))
  db.run("UPDATE employees SET hireDate=? WHERE id='e14'", day(first, 5))
  db.put('pay_rates', {
    id: 't1',
    employeeId: 'e14',
    effectiveDate: day(first, 6),
    amount: 250080,
    actor: '测试',
    reason: '旧标准',
    createdAt: first,
  })
  db.put('pay_rates', {
    id: 't2',
    employeeId: 'e14',
    effectiveDate: day(first, 42),
    amount: 800000,
    actor: '测试',
    reason: '新标准',
    createdAt: first,
  })
  const { id } = await a.save('payroll', { employeeId: 'e15', month, base: 10, status: '草稿' })
  const token = (await a('payroll/item?id=' + id)).token
  await a('payroll/void', { id, token, reason: '测试保护' })
  const before = file(month, ['QH0016', '1'])
  const pending = confirm(before, await a(preview, before))
  db.put('requests', {
    id: 'test-exit',
    employeeId: 'e16',
    type: '离职',
    status: '已通过',
    startDate: day(first, -1),
  })
  const flow = db.one('SELECT * FROM request_flow LIMIT 1')
  db.put('request_flow', { ...flow, id: 'test-exit', effect: '待生效' })
  await a(commit, pending, 409)
  const check = await a(preview, file(month, ...['12', '13', '14', '15', '16'].map((n) => ['QH00' + n, '1'])))
  assert.equal(check.summary.errors, 4)
  assert.equal(check.summary.count, 1)
  assert.match(check.results[3].errors[0], /作废/)
  const { sheet } = await a(template, { month })
  assert.deepEqual(
    sheet.map((row) => row[0]).filter((code) => /^QH001[2-6]$/.test(code)),
    ['QH0014'],
  )
  const body = file(month, ['QH0014', '1'])
  const p = await a(preview, body)
  assert.match(p.results[0].warnings.join(' '), /月内入职/)
  await a(commit, confirm(body, p))
  assert.equal(slip('e14').total, 2501.8)
})
test('500 人 × 40 个工资项目，逐项核对、整批提交、重新预检不重复', async (t) => {
  const { db, login, today } = await fixture(t, { demo: false })
  const a = await login(),
    month = day(today, 35).slice(0, 7)
  const sample = db.byId('employees', 'e1')
  db.transaction(() => {
    for (let i = 2; i <= 500; i++)
      db.put('employees', {
        ...sample,
        id: 'x' + i,
        code: 'X' + String(i).padStart(4, '0'),
        name: '样例' + i,
        salary: 8000.15,
      })
  })
  const { sheet: roster } = await a(template, { month })
  assert.equal(roster.length, 501)
  const sheet = [
    ['工号', '月份', ...Array.from({ length: 40 }, (_, i) => '增发:项目' + i)],
    ...roster.slice(1).map(([code]) => [code, month, ...Array(40).fill('0.29')]),
  ]
  const body = { month, sheet }
  const t0 = performance.now()
  const p = await a(preview, body)
  const t1 = performance.now()
  assert.equal(p.summary.count, 500)
  assert.equal(p.summary.bonus, 580000)
  const out = await a(commit, confirm(body, p))
  const t2 = performance.now()
  const batch = await a(root + 'batch?id=' + out.id)
  assert.equal(batch.ready.length, 500)
  assert.equal(batch.results[499].changes.length, 40)
  assert.deepEqual(out.summary, p.summary)
  assert.equal(db.one("SELECT count(*) n FROM payroll WHERE status='草稿'").n, 500)
  assert.equal(db.one('SELECT COUNT(*) n FROM pay_events').n, 500)
  const again = await a(preview, body)
  assert.equal(again.summary.unchanged, 500)
  const overflow = await a(preview, file(month, [roster[1][0], '2']))
  assert.match(overflow.results[0].errors.join(' '), /40 个附加项目/)
  assert.ok(!again.token)
  t.diagnostic(
    '500 人 × 40 项，临时内存库本机 HTTP 单次预检 ' +
      Math.round(t1 - t0) +
      ' ms、提交 ' +
      Math.round(t2 - t1) +
      ' ms',
  )
})
test('按批次复核保留原始逐项快照，隔离其他批次、后续修改、本人及变更档案，发布前两次复验', async (t) => {
  const { a, b, s, db, month, slip } = await setup(t, true)
  const body = file(month, ['QH0011', '1'], ['QH0012', '2'], ['QH0013', '3'], ['QH0014', '4'])
  const review = await a(preview, body)
  assert.equal(review.summary.noReviewer, 1)
  assert.equal(review.results[0].noReviewer, true)
  const { id: importId } = await a(commit, confirm(body, review))
  const info = root + 'batch?id=' + importId
  await s(info, undefined, 403)
  assert.deepEqual((await a(info)).ready, [])
  const batch = await b(info)
  assert.equal(batch.ready.length, 3)
  assert.ok(!batch.ready.includes(slip('e11').id))
  const other = file(month, ['QH0012', '8'], ['QH0015', '9'])
  await a(commit, confirm(other, await a(preview, other), { replace: true }))
  const current = await b(info)
  assert.equal(current.ready.length, 2)
  assert.equal(current.results[1].status, '已变更')
  assert.equal(current.results[1].changes[0].after, 200)
  assert.equal(slip().bonus, 8)
  await b('payroll/preview', { ids: batch.ready, importId }, 409)
  await b('payroll/preview', { ids: [slip('e14').id, slip('e15').id], importId }, 409)
  const params = { ids: current.ready, importId }
  const { token } = await b('payroll/preview', params)
  await b('payroll/publish', { ids: current.ready, token, reason: '漏传批次' }, 409)
  db.run("UPDATE employees SET salary=salary+1 WHERE id='e13'")
  await b('payroll/publish', { ...params, token, reason: '重验' }, 409)
  const { ready: ids } = await b(info)
  assert.deepEqual(ids, [slip('e14').id])
  const clean = await b('payroll/preview', { ids, importId })
  await b('payroll/publish', { ids, importId, token: clean.token, reason: '已核对本批次有效草稿' })
  assert.equal(slip('e14').status, '已发布')
  assert.equal(slip('e13').status, '草稿')
  assert.deepEqual((await b(info)).ready, [])
})
test('浏览器读取 UTF-8 BOM、制表符、前导零与 CSV 引号，拒绝损坏文件或超长表，不截断', async () => {
  function input(content, name = '核对.csv') {
    return new File([content], name)
  }
  const first = '工号,月份,奖金\r\n'
  const data = await readPayrollSheet(input('\ufeff' + first + '"0001",2029-02,"1,000"'))
  assert.deepEqual(data, [
    ['工号', '月份', '奖金'],
    ['0001', '2029-02', '1,000'],
  ])
  const tab = await readPayrollSheet(input('工号\t月份\t奖金\n0001\t2029-02\t23.50', '测试.tsv'))
  assert.deepEqual(tab[1], ['0001', '2029-02', '23.50'])
  const body = Array(500).fill('QH0001,2029-02,2').join('\r\n')
  assert.equal((await readPayrollSheet(input(first + body + '\r\n'))).length, 501)
  for (const item of [
    input(first + body + '\r\nQH0501,2029-02,3'),
    input(first + body + '\r\n\r\nQH0501,2029-02,3'),
    input(''),
    input('x', '工资.xlsx'),
    input(first + 'a,"b,c'),
    input(Buffer.from([0xff, 0xfe, 0x01])),
    input(Buffer.alloc(1024 * 1024 + 1)),
  ]) {
    await assert.rejects(readPayrollSheet(item))
  }
})
test('自定义项目不得在后续导入中翻转增减方向，手工更改后即使金额恢复也不再允许批量更新', async (t) => {
  const { a, month, slip } = await setup(t)
  const body = {
    month,
    sheet: [
      ['工号', '月份', '增发:驻场'],
      ['QH0012', month, '50'],
    ],
  }
  await a(commit, confirm(body, await a(preview, body)))
  const flip = {
    month,
    sheet: [
      ['工号', '月份', '扣减:驻场'],
      ['QH0012', month, '20'],
    ],
  }
  const p = await a(preview, flip)
  assert.match(p.results[0].errors.join(' '), /方向冲突/)
  const detail = await a('payroll/item?id=' + slip().id)
  await a.save('payroll', detail.slip)
  assert.equal(slip().bonus, 50)
  const next = await a(preview, body)
  assert.match(next.results[0].errors.join(' '), /人工/)
})
test('历史导入批次清楚区分最新发布、作废和重建金额，保留原分值',async t=>{
 const {a,month,slip}=await setup(t)
 const body=file(month,['QH0012','68.19'])
 const {id}=await a(commit,confirm(body,await a(preview,body)))
 const historyRow=async()=>(await a(root+'batch?id='+id)).results[0]
 const part=await historyRow()
 const {ready:ids}=await a(root+'batch?id='+id)
 const publish=await a('payroll/preview',{ids,importId:id})
 await a('payroll/publish',{ids,importId:id,token:publish.token,reason:'核对已完成'})
 const published=await historyRow()
 assert.deepEqual(published.current,part.after)
 assert.equal(published.warnings.length,0)
 const {token}=await a('payroll/item?id='+slip().id)
 await a('payroll/void',{id:slip().id,token,reason:'奖金计算需调整，重新制单'})
 assert.equal((await historyRow()).current,null)
 await a.save('payroll',{employeeId:'e12',month,base:slip().base,bonus:'59.99',status:'已发布'})
 const final=await historyRow()
 assert.equal(final.status,'已发布')
 assert.equal(final.current.total,part.after.total-820)
 assert.equal(final.after.total,part.after.total)
 assert.match(final.warnings.join(''),/当前工资单与导入时的金额不同/)
})
