import test from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { benefitSchema } from './benefits.js'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { fixture } from '../tests/fixture.mjs'
import { day } from './db.js'
import { calculateBenefit, normalizeRates } from '../shared/benefits.js'

const root = 'benefits/',
  scheme = root + 'plan',
  preview = root + 'preview',
  commit = root + 'commit',
  download = root + 'export'
const board = (month) => root + 'board?month=' + month,
  detail = (id) => root + 'item?id=' + id
const rates = [
  { label: '企业自设养老项目', kind: '社保', ownRate: '2.25', companyRate: '3.55' },
  { label: '住房项目', kind: '公积金', ownRate: '0.5', companyRate: '0.5', ownFixed: '0.10' },
  { label: '团体保障', kind: '其他福利', companyFixed: '15.03' },
]
const ack = (body, p, extra = {}) => ({
  ...body,
  token: p.token,
  reason: '已按企业核定表逐项检查',
  acknowledge: true,
  confirmRisk: true,
  ...extra,
})
async function setup(t) {
  const f = await fixture(t)
  const { a, m, s } = await f.roles()
  const month = f.today.slice(0, 7),
    next = day(month + '-01', 32).slice(0, 7),
    prior = day(month + '-01', -1).slice(0, 7)
  const plan = {
    action: 'create',
    name: '企业自设 A',
    location: '服务点',
    effective: prior,
    items: rates,
    reason: '公司审核',
  }
  const { id } = await a(scheme, plan)
  const body = (action, extra = {}) => ({
    action,
    month,
    employeeIds: ['e12'],
    ...(action === '增员' ? { planId: id, socialBase: '1000', fundBase: '500' } : {}),
    ...extra,
  })
  const run = async (action, extra = {}, params = {}) => {
    const b = body(action, extra)
    const p = await a(preview, b)
    assert.ok(p.token, JSON.stringify(p.rows[0]))
    return a(commit, ack(b, p, params))
  }
  const get = async (id = 'e12', m = month) => (await a(board(m))).roster.find((e) => e.id === id)
  const raw = (id = 'e12') =>
    f.db.one('SELECT * FROM benefit_bills WHERE employeeId=? AND month=?', id, month)
  return { ...f, a, m, s, month, next, prior, plan, id, body, run, get, raw }
}
test('严格金额与百分比，以整数分和基点逐项四舍五入，支持个人和单位独立核定', () => {
  const base = normalizeRates([
    { label: '测试', kind: '社保', ownRate: '0.50', companyRate: '0.49', ownFixed: '1.25' },
  ])
  assert.equal(base[0].ownRate, 50)
  const value = calculateBenefit(base, 100, 0)
  assert.equal(value.own, 126)
  assert.equal(value.company, 0)
  const changed = calculateBenefit(base, 100, 0, [{ label: '测试', own: '0', company: '0.12' }])
  assert.equal(changed.own, 0)
  assert.equal(changed.company, 12)
  assert.equal(changed.adjusted, true)
  for (const patch of [
    { ownRate: '0.123' },
    { ownRate: '100.01' },
    { companyRate: '-1' },
    { companyFixed: '2e3' },
    { label: '=SUM()' },
    { kind: '其他福利' },
    { label: '  ' },
  ])
    assert.throws(() => normalizeRates([{ ...rates[0], ...patch }]))
  assert.throws(() =>
    normalizeRates([
      { ...rates[0], label: 'A1' },
      { ...rates[1], label: 'ａ１' },
    ]),
  )
  assert.throws(() => calculateBenefit(base, 1e11 + 1, 1))
  assert.throws(() => calculateBenefit(base, 100, 100, [{ label: '其他项目', own: '0' }]))
})
test('员工和主管无权访问他人，公开前状态、通用台账、工资、审计和通知隔离，原金额绝不拆分', async (t) => {
  const { a, m, s, month, run, get, body } = await setup(t)
  for (const c of [m, s]) {
    for (const path of [board(month), root + 'history?employeeId=e12', root + 'annual?month=' + month])
      await c(path, undefined, 403)
    for (const path of [preview, commit, scheme, download]) await c(path, body('增员'), 403)
  }
  const legacy = {
    app: 'benefit',
    employeeId: 'e12',
    title: '旧福利',
    due: month + '-01',
    amount: '55.05',
    status: '已办理',
    detail: '旧账不拆分',
  }
  const old = await a('record', legacy)
  assert.equal((await s(detail(old.id))).legacy.amount, 55.05)
  await m(detail(old.id), undefined, 404)
  await m('record', legacy, 403)
  await run('增员')
  await run('登记')
  const { billId, own, company } = await get()
  assert.equal(own, 2510)
  assert.equal(company, 5303)
  await s(detail(billId), undefined, 404)
  await m(detail(billId), undefined, 404)
  assert.equal(
    (await s('state')).records.some((r) => r.id === billId),
    false,
  )
  assert.equal((await s(root + 'published')).rows.length, 1)
  const b = body('公开')
  const v = await a(preview, b)
  await a(commit, ack(b, v, { confirmRisk: false }), 400)
  await a(commit, ack(b, v))
  const mine = await s(detail(billId))
  assert.deepEqual(Object.keys(mine), ['bill'])
  assert.equal(mine.bill.own, 2510)
  assert.equal(mine.bill.company, 5303)
  assert.ok(!JSON.stringify(mine).includes('公司审核'))
  assert.ok(!('ownRate' in mine.bill.items[0]))
  const projected = (await s('record?id=' + billId)).record
  assert.equal(projected.amount, 25.1)
  assert.ok(!('company' in projected))
  await a('record', { ...projected, amount: 0 }, 409)
  await m(detail(billId), undefined, 404)
  assert.equal((await m(root + 'published?employeeId=e12')).rows.length, 0)
  assert.equal((await s(root + 'published')).rows.length, 2)
  assert.equal((await a(detail(billId))).history.length, 2)
  const ex = await a(download, { mode: 'items', month, employeeIds: ['e12'] })
  assert.equal(ex.rows.length, 4)
  assert.ok(!JSON.stringify(ex).includes('旧福利'))
})
test('增员、调整、同月重算、停保恢复、追溯限制与历史版本', async (t) => {
  const { a, month, prior, next, body, run, get, raw, id, plan, db } = await setup(t)
  await run('增员', { month: prior })
  await run('登记', { month: prior })
  await run('公开', { month: prior })
  await run('登记')
  const initial = raw()
  await run('调整', { socialBase: '2000' })
  assert.ok((await get()).stale)
  const bad = await a(preview, body('公开'))
  assert.equal(bad.summary.errors, 1)
  await run('重算')
  assert.equal(raw().id, initial.id)
  assert.equal(raw().own, 4760)
  assert.equal((await get()).previous.own, 2510)
  await run('公开')
  assert.equal((await a(preview, body('停保'))).summary.errors, 1)
  await run('停保', { month: next })
  assert.equal((await get('e12', next)).membership, '已停保')
  assert.equal((await get()).membership, '在保')
  assert.equal((await a(preview, body('调整', { month: prior, socialBase: '1' }))).summary.errors, 1)
  await a(scheme, { ...plan, id, version: 1, action: 'revise', effective: month }, 409)
  const nextPlan = {
    ...plan,
    id,
    version: 1,
    action: 'revise',
    effective: next,
    items: [{ label: '新项目', kind: '其他福利', companyFixed: '123.12' }],
  }
  await a(scheme, nextPlan)
  await a(scheme, nextPlan, 409)
  await run('增员', { month: next })
  await run('登记', { month: next })
  assert.equal((await get('e12', next)).company, 12312)
  assert.equal(raw().own, 4760)
  assert.throws(() => db.run('DELETE FROM benefit_rates'), /不可删除/)
  assert.throws(() => db.run('UPDATE benefit_members SET socialBase=0'), /不可修改/)
  assert.throws(
    () => db.run('INSERT OR REPLACE INTO benefit_events SELECT * FROM benefit_events'),
    /不可替换/,
  )
  assert.equal((await a(root + 'history?employeeId=e12')).rows.length, 4)
})
test('逐项覆盖、有差异须确认、公开更正与工资单变动后的对账复核', async (t) => {
  const { a, s, body, run, get, db, month, raw } = await setup(t)
  await run('增员')
  const inputs = [
    {
      employeeId: 'e12',
      items: [
        { label: rates[0].label, own: '0', company: '55.07' },
        { label: rates[1].label, own: '12.55' },
      ],
    },
  ]
  const edit = body('登记', { inputs })
  const p = await a(preview, edit)
  assert.equal(p.summary.adjusted, 1)
  await a(commit, ack(edit, p, { confirmRisk: false }), 400)
  await a(commit, ack(edit, p))
  assert.equal(raw().own, 1255)
  assert.equal(raw().company, 7260)
  assert.equal((await get()).comparison.status, '缺少分项')
  await run('公开')
  const key = raw().id
  const changed = body('更正', {
    inputs: [{ employeeId: 'e12', items: [{ label: rates[0].label, own: '7.52' }] }],
  })
  const check = await a(preview, changed)
  assert.equal(check.rows[0].company, 7260)
  await a(commit, ack(changed, check))
  assert.equal((await s(detail(key))).bill.own, 2007)
  const pay = db.byId('payroll', 'p12d')
  await a.save('payroll', {
    ...pay,
    components: [
      { label: '社保个人部分', side: 'minus', amount: 7.52 },
      { label: '个人公积金', side: 'minus', amount: 12.55 },
    ],
  })
  assert.equal((await get()).comparison.status, '一致')
  await run('对账', { outcome: '已核实' })
  assert.equal((await get()).comparison.review, '已核实')
  const detailPay = await a('payroll/item?id=p12d')
  detailPay.slip.components[0].amount = 8
  await a.save('payroll', detailPay.slip)
  const compare = (await get()).comparison
  assert.equal(compare.review, '需复核')
  assert.equal(compare.status, '金额不符')
  assert.equal(compare.lines[0].delta, 48)
  const ex = await a(download, { mode: 'compare', month, employeeIds: ['e12'] })
  assert.ok(ex.rows[1].includes(0.48))
  assert.equal((await a(detail(key))).reviews.length, 1)
  const history = (await a(detail(key))).history
  assert.equal(history[0].before.own, 1255)
  assert.equal(history[0].after.own, 2007)
})
test('预检绑定登录、员工版本和规则，跨月锁定、转档、重复提交和失效保护', async (t) => {
  const { a, db, login, month, prior, plan, id, body, run, get } = await setup(t)
  const b = body('增员')
  const other = await login()
  const prep = async () => ack(b, await a(preview, b))
  const first = await prep()
  await other(commit, first, 409)
  await a(commit, { ...first, socialBase: '0' }, 409)
  db.run('UPDATE benefit_checks SET expires=0')
  await a(commit, first, 409)
  const second = await prep()
  db.run("UPDATE employees SET name='新姓名' WHERE id='e12'")
  await a(commit, second, 409)
  const third = await prep()
  await a(scheme, { action: 'archive', id, version: 1, archived: true, reason: '暂停' })
  await a(commit, third, 409)
  await a(scheme, { action: 'archive', id, version: 2, archived: false, reason: '恢复' })
  const req = await prep()
  const both = await Promise.all([a(commit, req), a(commit, req)])
  assert.deepEqual(both.map((x) => x.replayed).sort(), [false, true])
  assert.equal(db.one('SELECT count(*) n FROM benefit_members').n, 1)
  const bills = body('登记')
  const locked = ack(bills, await a(preview, bills))
  db.run("INSERT INTO month_closures VALUES(?,1,'主管','2001-01-01','封账',1,'{}')", month)
  await a(commit, locked, 409)
  await a(preview, bills, 409)
  await a(preview, body('增员', { month: prior, employeeIds: ['e13'] }), 409)
  await a(scheme, { ...plan, name: '其他方案', effective: month }, 409)
  await a(
    'record',
    { app: 'benefit', employeeId: 'e12', title: '手工', due: month + '-01', status: '待办理', amount: 1 },
    409,
  )
  db.run('UPDATE month_closures SET locked=0,version=2')
  await a(commit, locked, 409)
  await run('登记')
  await run('取消草稿')
  await run('停保')
  assert.equal((await get()).membership, '已停保')
})
test('更正和登记严格验证金额、空值及重复项目，版本变化时不能悄悄公开', async (t) => {
  const { a, run, body, month, raw, get, plan, id } = await setup(t)
  await run('增员')
  for (const items of [
    [{ label: '未知', own: 1 }],
    [
      { label: rates[0].label, own: 1 },
      { label: rates[0].label, own: 1 },
    ],
    [{ label: rates[0].label, own: '1.111' }],
  ]) {
    const v = await a(preview, body('登记', { inputs: [{ employeeId: 'e12', items }] }))
    assert.equal(v.summary.errors, 1)
    assert.ok(!v.token)
  }
  await run('登记')
  const send = body('公开')
  const ready = ack(send, await a(preview, send))
  await a(scheme, {
    ...plan,
    action: 'revise',
    effective: month,
    id,
    version: 1,
    items: [{ ...rates[0], ownRate: '10.25' }],
  })
  await a(commit, ready, 409)
  assert.equal((await get()).stale, true)
  assert.equal(raw().own, 2510)
  await run('重算')
  await run('公开')
  assert.equal(raw().own, 10250)
  const same = await a(preview, body('更正'))
  assert.equal(same.summary.unchanged, 1)
  assert.ok(!same.token)
  assert.equal(same.rows[0].items.length, 1)
})
test('在公开末行强制失败，月度账单、通知和公开投影全量回滚，同一请求可重试', async (t) => {
  const { a, db, run, body } = await setup(t)
  const employeeIds = ['e12', 'e13']
  await run('增员', { employeeIds })
  await run('登记', { employeeIds })
  const send = body('公开', { employeeIds })
  const ready = ack(send, await a(preview, send))
  const counts = () =>
    [
      'notices',
      'benefit_events',
      'extensions',
      'benefit_checks',
      'benefit_batches',
      'app_events',
      'logs',
    ].map((table) => db.one('SELECT count(*) n FROM ' + table).n)
  const before = counts()
  db.run(
    "CREATE TRIGGER force_abort BEFORE INSERT ON extensions WHEN NEW.app='benefit' AND NEW.employeeId='e13' BEGIN SELECT RAISE(ABORT,'QH_LOCKED_MONTH');END",
  )
  await a(commit, ready, 409)
  assert.deepEqual(counts(), before)
  assert.equal(db.one("SELECT count(*) n FROM benefit_bills WHERE status='已公开'").n, 0)
  db.run('DROP TRIGGER force_abort')
  await a(commit, ready)
  assert.equal(db.one("SELECT count(*) n FROM benefit_bills WHERE status='已公开'").n, 2)
})
test('正式空库逐人增员基数、500 人 × 20 个项目批量登记，前后月、汇总和导出一致', async (t) => {
  const { db, login, today } = await fixture(t, { demo: false })
  const a = await login()
  const month = today.slice(0, 7),
    next = day(month + '-01', 32).slice(0, 7)
  const employeeIds = Array.from({ length: 500 }, (_, i) => (i ? 'E' + i : 'e1'))
  const e = db.byId('employees', 'e1')
  db.transaction(() =>
    employeeIds.slice(1).forEach((id) => db.put('employees', { ...e, id, code: id, name: id })),
  )
  const items = Array.from({ length: 20 }, (_, i) => ({
    label: '项目' + i,
    kind: '社保',
    ownRate: '0.10',
    companyRate: '0.20',
  }))
  const { id } = await a(scheme, {
    name: '测试专用',
    items,
    action: 'create',
    effective: month,
    reason: '空库',
  })
  const all = async (action, extra = {}) => {
    const b = { action, month, employeeIds, ...extra }
    const p = await a(preview, b)
    assert.equal(p.summary.count, 500, p.rows[0].error || '')
    return a(commit, ack(b, p))
  }
  await all('增员', {
    planId: id,
    inputs: employeeIds.map((employeeId, i) => ({ employeeId, socialBase: String(1000 + i) })),
  })
  const start = performance.now()
  const result = await all('登记')
  const end = performance.now()
  const { rows } = await a(download, { mode: 'items', month, employeeIds })
  assert.equal(rows.length, 10001)
  const members = await a(download, { mode: 'members', month, employeeIds })
  assert.equal(members.rows.length, 501)
  assert.equal(members.rows.at(-1)[7], 1499)
  await all('公开')
  const period = await a(root + 'annual?month=' + month)
  const report = period.rows.find((x) => x.month === month)
  assert.equal(report.own, result.summary.own)
  assert.equal(report.company, result.summary.company)
  assert.equal(report.published, 500)
  const future = await all('登记', { month: next })
  assert.equal(future.summary.comparable, 500)
  assert.equal(future.summary.previousOwn, result.summary.own)
  assert.equal(future.summary.previousCompany, result.summary.company)
  t.diagnostic('500 人 × 20 项，本机 HTTP 临时内存库单次预检和提交总计 ' + Math.round(end - start) + ' ms')
})
test('月差异在个人维度仅一行，缺月与已取消不填差额，调整更换方案不污染原账单归属', async (t) => {
  const { a, month, prior, next, run, get, plan } = await setup(t)
  const yearly = async (m) => {
    const { rows } = await a(download, { mode: 'changes', month: m, employeeIds: ['e12'] })
    assert.equal(rows.length, 2)
    assert.equal(rows[0].length, rows[1].length)
    return Object.fromEntries(rows[0].map((k, i) => [k, rows[1][i]]))
  }
  await run('增员', { month: prior })
  await run('登记', { month: prior })
  const first = await yearly(prior)
  assert.equal(first['较上月'], '上月无账单')
  assert.equal(first['个人差额（元）'], '')
  await run('登记')
  assert.equal((await yearly(month))['个人差额（元）'], 0)
  const replacement = await a(scheme, { ...plan, effective: month, name: '新车间方案' })
  await run('调整', { planId: replacement.id, socialBase: '700' })
  const stale = await yearly(month)
  assert.equal(stale['待重算'], '是')
  assert.equal(stale['方案'], plan.name)
  await run('重算')
  const updated = await yearly(month)
  assert.equal(updated['较上月'], '核定额变化')
  assert.equal(updated['个人差额（元）'], -6.75)
  assert.equal(updated['单位差额（元）'], -10.65)
  assert.equal(updated['方案'], '新车间方案')
  await run('登记', { month: next })
  await run('取消草稿', { month: next })
  await run('停保', { month: next })
  const empty = await yearly(next)
  assert.equal(empty['较上月'], '本月无账单')
  assert.equal(empty['本月个人（元）'], '')
  assert.equal(empty['个人差额（元）'], '')
  assert.equal((await get('e12', next)).trend, '本月无账单')
})
test('历史台账原样升级并重复启动，拒绝伪造版本、转归属、绕锁改日期', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qh-benefits-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'old.sqlite')
  const initial = await fixture(t, { file })
  const admin = await initial.login()
  const month = initial.today.slice(0, 7),
    next = day(month + '-01', 32).slice(0, 7)
  const legacy = {
    app: 'benefit',
    employeeId: 'e12',
    title: '旧记录',
    due: month + '-01',
    amount: 807.3,
    status: '已办理',
    detail: '未拆分',
  }
  const { id } = await admin('record', legacy)
  const snapshot = initial.db.byId('extensions', id)
  for (const name of ['reviews', 'events', 'bills', 'members', 'rates', 'plans', 'batches', 'checks'])
    initial.db.run('DROP TABLE benefit_' + name)
  await initial.close()
  for (let n = 0; n < 2; n++) {
    const database = new DatabaseSync(file)
    try {
      benefitSchema(null, (sql) => database.exec(sql))
    } finally {
      database.close()
    }
  }
  const { db, roles } = await fixture(t, { file })
  const { a, s } = await roles()
  assert.deepEqual(db.byId('extensions', id), snapshot)
  assert.equal(db.one('SELECT COUNT(*) n FROM benefit_bills').n, 0)
  assert.equal(db.one('SELECT COUNT(*) n FROM benefit_plans').n, 0)
  const old = (await a(detail(id))).legacy
  assert.equal(old.amount, 807.3)
  await a('record', { ...old, employeeId: 'e13' }, 403)
  await a('record', { ...old, appVersion: 2 }, 409)
  await a('record', { ...old, amount: '-50' }, 400)
  await a('record', { ...old, due: '2025-02-29' }, 400)
  await a('record', { ...old, amount: 2 })
  await a('record', { ...old, amount: 3 }, 409)
  const latest = (await s(detail(id))).legacy
  assert.equal(latest.amount, 2)
  db.run("INSERT INTO month_closures VALUES(?,1,'复核人','2001-01-01','封账',1,'{}')", month)
  await a('record', { ...latest, due: next + '-01' }, 409)
  assert.equal(db.byId('extensions', id).due, legacy.due)
})
test('同一批中的任意错误仅给提示，修正后可核验，每一人和每一项均核对唯一标识', async (t) => {
  const { a, body, run, db } = await setup(t)
  const employeeIds = ['e12', 'e13']
  const join = body('增员', { employeeIds })
  await a(preview, { ...join, employeeIds: ['e12', 'e12'] }, 400)
  await a(preview, { ...join, inputs: [{ employeeId: 'e12' }, { employeeId: 'e12' }] }, 400)
  await a(preview, { ...join, inputs: [{ employeeId: 'e14' }] }, 400)
  await a(preview, { ...join, employeeIds: Array.from({ length: 501 }, (_, i) => String(i)) }, 400)
  await run('增员', { employeeIds })
  const second = { employeeId: 'e13', items: [{ label: rates[1].label, own: '2.006' }] }
  const request = body('登记', { employeeIds, inputs: [second] })
  const blocked = await a(preview, request)
  assert.equal(blocked.rows.length, 2)
  assert.equal(blocked.summary.errors, 1)
  assert.equal(blocked.rows[1].items.length, 3)
  assert.match(blocked.rows[1].error, /两位/)
  assert.ok(!blocked.token)
  assert.equal(db.one('SELECT COUNT(*) n FROM benefit_bills').n, 0)
  second.items[0].own = '2.00'
  const fixed = await a(preview, request)
  await a(commit, ack(request, fixed))
  assert.equal(db.one('SELECT COUNT(*) n FROM benefit_bills').n, 2)
})

test('公开错误单撤销保留证据、撤回本人可见金额，二次确认及并发重试、锁月、再登记隔离', async (t) => {
  const { a, s, m, db, month, run, raw, body, get } = await setup(t)
  await run('增员')
  await run('登记')
  await run('公开')
  const old = raw()
  const req = body('撤销公开')
  const token = await a(preview, req)
  const form = ack(req, token)
  await m(commit, form, 403)
  await s(preview, req, 403)
  await a(commit, { ...form, confirmRisk: false }, 400)
  db.run("INSERT INTO month_closures VALUES(?,1,'复核人','2001-01-01','封账',1,'{}')", month)
  await a(commit, form, 409)
  db.run('UPDATE month_closures SET locked=0,version=2')
  await a(commit, form, 409)
  const retry = ack(req, await a(preview, req))
  const res = await Promise.all([a(commit, retry), a(commit, retry)])
  assert.deepEqual(res.map((r) => r.replayed).sort(), [false, true])
  assert.equal(raw().status, '已取消')
  assert.equal(raw().published, null)
  assert.equal(raw().own, old.own)
  assert.equal((await get()).own, null)
  assert.equal((await a(preview, req)).summary.errors, 1)
  await s(detail(old.id), undefined, 404)
  assert.ok(!db.byId('extensions', old.id))
  assert.ok(!(await s('state')).records.some((x) => x.id === old.id))
  assert.equal((await s(root + 'published')).rows.length, 0)
  assert.equal(
    db.one(
      "SELECT COUNT(*) n FROM notices WHERE employeeId='e12' AND kind='benefit' AND target=? AND title LIKE '%已撤销'",
      month,
    ).n,
    1,
  )
  const trace = await a(detail(old.id))
  assert.equal(trace.history[0].action, '撤销公开月度明细')
  assert.equal(trace.history[0].before.published, old.published)
  assert.equal(trace.history[0].after.status, '已取消')
  await run('登记')
  await s(detail(old.id), undefined, 404)
  await run('公开')
  assert.ok((await s(detail(old.id))).bill)
  assert.equal(db.byId('extensions', old.id).version, raw().version)
})
test('任职日期同月交集可行，入职或离职月外须先更正，存量越界账单仍可撤销', async (t) => {
  const { a, db, run, month, next, prior, raw } = await setup(t)
  const { assertBenefitServiceDates } = await import('./benefits.js')
  await run('增员')
  await run('登记')
  assert.throws(() => assertBenefitServiceDates(db, 'e12', next + '-01'), /取消草稿/)
  await run('公开')
  assert.doesNotThrow(() => assertBenefitServiceDates(db, 'e12', month + '-27'))
  assert.doesNotThrow(() => assertBenefitServiceDates(db, 'e12', month + '-01', true))
  assert.throws(() => assertBenefitServiceDates(db, 'e12', prior + '-01', true), /撤销公开/)
  db.run("UPDATE employees SET hireDate=? WHERE id='e12'", next + '-01')
  await run('撤销公开')
  assert.equal(raw().status, '已取消')
  assert.doesNotThrow(() => assertBenefitServiceDates(db, 'e12', next + '-01'))
})

test('兼容旧核对快照，工资反馈与答复不改变既有福利核实状态，账单更正仍要求复核', async (t) => {
  const { a, s, db, prior, get, run } = await setup(t)
  const { createHash, randomUUID } = await import('node:crypto')
  await run('增员', { month: prior })
  await run('登记', { month: prior })
  await run('公开', { month: prior })
  await run('对账', { month: prior, outcome: '已核实' })
  const bill = db.one('SELECT * FROM benefit_bills WHERE month=?', prior)
  const pay = db.one('SELECT * FROM payroll WHERE month=? AND employeeId=?', prior, 'e12')
  const rev = db.byId('pay_meta', pay.id)?.revision
  const snapshot = db.one('SELECT * FROM benefit_reviews WHERE billId=?', bill.id)
  const legacy = JSON.parse(snapshot.comparison)
  delete legacy.schema
  legacy.key = createHash('sha256')
    .update(JSON.stringify([bill.id, bill.version, pay.id, pay.version, rev, legacy.lines]))
    .digest('hex')
  const historical = { ...snapshot, id: randomUUID(), comparison: JSON.stringify(legacy) }
  db.put('benefit_reviews', historical)
  const check = async () => assert.equal((await get('e12', prior)).comparison.review, '已核实')
  await check()
  for (const [who, action] of [
    [s, '有疑问'],
    [a, '回复'],
    [s, '已确认'],
  ]) {
    const { token } = await who('payroll/item?id=' + pay.id)
    await who('payroll/respond', { id: pay.id, action, token, note: '核对历史记录' })
    await check()
    assert.equal((await a(detail(bill.id))).comparison.review, '已核实')
  }
  await run('更正', {
    month: prior,
    inputs: [{ employeeId: 'e12', items: [{ label: rates[0].label, company: '66' }] }],
  })
  assert.equal((await get('e12', prior)).comparison.review, '需复核')
  assert.equal(db.byId('benefit_reviews', historical.id).comparison, historical.comparison)
})
