import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from '../tests/fixture.mjs'
import { day } from './db.js'
import { applyPolicies } from './policies.js'

const title = '采购申请与归档'
const base = (today, extra = {}) => ({
  title,
  category: '日常协作',
  summary: '提交采购单后如何归档',
  content: '一、发起采购\n采购申请请提交给部门主管。审批后请归档采购单原件。',
  audience: 'company',
  effectiveOn: today,
  ...extra,
})
const draft = (a, today, extra) => a('policies/draft', base(today, extra))
const publish = (a, document, status) => a('policies/publish', { ...document, confirmed: true }, status)
const ack = (person, doc, status) => person('policies/acknowledge', { ...doc, confirmed: true }, status)
const view = (person, id, status) => person('policies/detail?id=' + encodeURIComponent(id), undefined, status)
const readers = (person, id, status) =>
  person('policies/readers?id=' + encodeURIComponent(id), undefined, status)
const ask = async (person, question) => person('policies/ask', { question })
const withdraw = (a, doc, status) => a('policies/withdraw', { ...doc, reason: '内部修订' }, status)
const department = (db, name) => db.one('SELECT id FROM departments WHERE name=?', name).id
const targeted = (db, name) => ({ audience: 'departments', departmentIds: [department(db, name)] })

test('新企业没有预置制度，未登录不可访问，管理员可以发布并确认第一版', async (t) => {
  const { db, root, today, login } = await fixture(t, { demo: false })
  const admin = await login()
  assert.equal(db.one('SELECT COUNT(*) n FROM policy_versions').n, 0)
  assert.equal((await fetch(root + '/api/policies')).status, 401)
  assert.equal((await admin('policies')).total, 0)
  const doc = await draft(admin, today)
  const release = await publish(admin, doc)
  assert.equal(release.sent, 1)
  assert.equal(release.state, '生效中')
  assert.equal((await admin('policies')).summary.pending, 1)
  assert.equal((await ack(admin, release)).duplicate, false)
  assert.equal((await admin('policies')).summary.pending, 0)
  assert.equal((await readers(admin, doc.id)).confirmed, 1)
})

test('草稿、名单、管理权限隔离，普通员工和主管不能通过版本编号或检索越权', async (t) => {
  const { db, today, roles } = await fixture(t)
  const { a, s, m } = await roles()
  const doc = await draft(a, today, targeted(db, '人事行政部'))
  for (const who of [m, s]) {
    for (const path of ['draft', 'publish', 'withdraw', 'remind']) await who('policies/' + path, doc, 403)
    for (const view of ['manage', 'history', 'drafts', 'scheduled'])
      await who('policies?view=' + view, undefined, 403)
    await view(who, doc.id, 404)
    await readers(who, doc.id, 403)
    assert.deepEqual((await ask(who, '如何归档采购单')).results, [])
  }
  const released = await publish(a, doc)
  for (const who of [m, s]) {
    await view(who, released.id, 404)
    await ack(who, released, 404)
    assert.ok(!(await who('policies')).items.some((x) => x.id === doc.id))
    assert.equal((await ask(who, '如何归档采购单')).results.length, 0)
  }
  assert.equal(released.sent, 1)
  const record = (await view(a, doc.id)).item
  assert.equal(record.scopeLabel, '人事行政部')
  assert.deepEqual(
    (await ask(a, '如何归档采购单')).results.map((x) => x.id),
    [doc.id],
  )
})

test('按当前部门校验，转出即失效，转入即时生效，保留签收时人员快照', async (t) => {
  const { db, today, roles } = await fixture(t)
  const { a, s, m } = await roles()
  const doc = await publish(a, await draft(a, today, targeted(db, '生产部')))
  assert.equal(doc.sent, 2)
  const personal = await view(s, doc.id)
  assert.ok(!personal.history && !personal.events && !personal.item.scopes && !personal.item.editor)
  await ack(a, doc, 404)
  await ack(s, doc)
  db.run("UPDATE employees SET department='市场部' WHERE id='e12'")
  await view(s, doc.id, 404)
  await ack(s, doc, 404)
  assert.deepEqual((await ask(s, '采购申请')).results, [])
  const historical = await readers(a, doc.id)
  assert.equal(historical.prior, 1)
  const archived = historical.items.find((x) => x.id === 'e12')
  assert.equal(archived.department, '生产部')
  assert.ok(archived.archived)
  db.run("UPDATE employees SET department='生产部' WHERE id='e12'")
  assert.equal((await ack(s, doc)).duplicate, true)
  assert.equal((await readers(a, doc.id)).confirmed, 1)
  assert.equal((await view(m, doc.id)).item.acknowledgedAt, null)
})

test('无效范围、非法日期、超长值、跨窗口身份、并发保存和重复发布均受保护', async (t) => {
  const { db, today, roles } = await fixture(t)
  const { a } = await roles()
  for (const extra of [
    { title: ' ' },
    { category: '' },
    { content: 'x'.repeat(32001) },
    { content: '内\0文' },
    { summary: { bad: true } },
    { audience: 'departments', departmentIds: [] },
    { audience: '部门' },
    { audience: 'company', departmentIds: ['oops'] },
    { effectiveOn: '2026-02-31' },
    { effectiveOn: day(today, -1) },
    { expiresOn: day(today, -1) },
  ])
    await a('policies/draft', base(today, extra), 400)
  await a('policies/draft', base(today, { audience: 'departments', departmentIds: ['missing'] }), 409)
  const starter = await draft(a, today)
  const edits = await Promise.all(
    ['编辑一', '编辑二'].map((x) => a('policies/draft', base(today, { ...starter, summary: x }), null)),
  )
  assert.deepEqual(edits.map((x) => x.status).sort(), [200, 409])
  const updated = edits.find((x) => x.status === 200).value
  await publish(a, starter, 409)
  await a('policies/publish', updated, 400)
  await a('policies/publish', { ...updated, confirmed: true }, 401, { 'X-QH-Context': 'stale-tab' })
  const released = await publish(a, updated)
  await publish(a, updated, 409)
  await a('policies/draft', base(today, released), 409)
  assert.equal(db.one('SELECT COUNT(*) n FROM policy_deliveries WHERE policyId=?', starter.id).n, 3)
  const revision = await draft(a, today, { sourceId: released.id, sourceVersion: released.version })
  await a('policies/draft', base(today, { sourceId: released.id, sourceVersion: released.version }), 409)
  assert.equal(revision.edition, 2)
  await withdraw(a, revision)
  assert.equal((await view(a, revision.id)).item.state, '已作废')
})

test('更新版替代旧版，回执不沿用，已撤回版本不能重新生效，历史记录仅限管理员', async (t) => {
  const { db, today, roles } = await fixture(t)
  const { a, s } = await roles()
  const first = await publish(a, await draft(a, today))
  const old = await ack(s, first)
  const revision = await draft(a, today, {
    sourceId: first.id,
    sourceVersion: first.version,
    content: '更新的采购申请单交给仓库核对。',
  })
  assert.equal((await view(s, first.id)).item.acknowledgedAt, old.acknowledgedAt)
  const second = await publish(a, revision)
  assert.equal((await view(a, first.id)).item.state, '已替代')
  await view(s, first.id, 404)
  await ack(s, first, 404)
  assert.equal((await view(s, second.id)).item.acknowledgedAt, null)
  await ack(s, second)
  assert.equal((await readers(a, first.id)).prior, 1)
  assert.equal((await view(a, second.id)).history.length, 2)
  await a('policies/withdraw', { ...second, reason: '  ' }, 400)
  await withdraw(a, second)
  await view(s, second.id, 404)
  await view(s, first.id, 404)
  await a('policies/remind', { ...second, employeeIds: ['e12'] }, 409)
  assert.equal((await ask(s, '如何采购')).results.length, 0)
  assert.equal(db.one('SELECT COUNT(*) n FROM policy_receipts WHERE employeeId=?', 'e12').n, 2)
  assert.equal((await view(a, second.id)).events[0].note, '内部修订')
  assert.ok(!JSON.stringify(db.all('SELECT * FROM logs')).includes('仓库核对'))
})

test('预约版本到期启用，撤销预约不替代现行版，最后有效日可读，过期不会恢复旧版', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() })
  const { db, today, roles } = await fixture(t)
  const { a, s } = await roles()
  const first = await publish(a, await draft(a, today))
  const next = async (source) =>
    publish(
      a,
      await draft(a, today, {
        sourceId: source.id,
        sourceVersion: source.version,
        effectiveOn: day(today, 1),
        expiresOn: day(today, 1),
      }),
    )
  const cancelled = await next(first)
  assert.equal(cancelled.state, '待生效')
  assert.equal(cancelled.sent, 0)
  const gone = await withdraw(a, cancelled)
  const live = await next(gone)
  await view(s, live.id, 404)
  await ack(s, live, 404)
  await a('policies/remind', { ...live, employeeIds: ['e12'] }, 409)
  assert.equal((await view(s, first.id)).item.state, '生效中')
  assert.equal(applyPolicies(db), 0)
  t.mock.timers.tick(86400000)
  const users = await roles()
  const count = (id) => db.one('SELECT COUNT(*) n FROM policy_deliveries WHERE policyId=?', id).n
  assert.equal(count(cancelled.id), 0)
  assert.equal(count(live.id), 3)
  assert.equal(applyPolicies(db), 0)
  assert.equal((await view(users.s, live.id)).item.state, '生效中')
  await view(users.s, first.id, 404)
  t.mock.timers.tick(86400000)
  const after = await roles()
  await view(after.s, live.id, 404)
  await view(after.s, first.id, 404)
  assert.equal((await view(after.a, live.id)).item.state, '已过期')
  assert.equal((await view(after.a, first.id)).item.state, '已替代')
  assert.equal((await view(after.a, cancelled.id)).item.state, '已撤回')
})

test('确认须本人明确提交，消息已读不等于确认，重试不重复签收，提醒仅投递给可达且未确认的收件人', async (t) => {
  const { db, today, roles } = await fixture(t)
  const { a, s, m } = await roles()
  const doc = await publish(a, await draft(a, today, targeted(db, '生产部')))
  await s('read', { all: true })
  assert.equal((await view(s, doc.id)).item.acknowledgedAt, null)
  await s('policies/acknowledge', doc, 400)
  await s('policies/acknowledge', { ...doc, confirmed: true, employeeId: 'e11' }, 403)
  const results = await Promise.all([ack(s, doc), ack(s, doc)])
  assert.equal(results.filter((x) => !x.duplicate).length, 1)
  assert.equal(results[0].acknowledgedAt, results[1].acknowledgedAt)
  const model = await readers(a, doc.id)
  assert.ok(model.blocked > 0)
  assert.equal(model.confirmed, 1)
  assert.equal(model.reachable, 1)
  const body = { ...doc, employeeIds: ['e1', 'e11', 'e12', model.items.find((x) => !x.enabled).id] }
  assert.deepEqual(await a('policies/remind', body), { sent: 1, skipped: 3 })
  assert.deepEqual(await a('policies/remind', body), { sent: 0, skipped: 4 })
  const notices = db.all("SELECT * FROM notices WHERE kind='policy' AND target=?", doc.id)
  assert.equal(notices.length, 3)
  assert.ok(notices.every((n) => !n.body.includes(title)))
  assert.equal(notices.filter((n) => n.employeeId === 'e11' && !n.seenAt).length, 2)
  await ack(m, doc)
  assert.equal(
    db.one("SELECT COUNT(*) n FROM notices WHERE kind='policy' AND target=? AND seenAt IS NULL", doc.id).n,
    0,
  )
  assert.deepEqual(await a('policies/remind', body), { sent: 0, skipped: 4 })
})

test('原文检索只返回版本、行号和可核对片段，未知问题转人工，正文与问题不写入日志', async (t) => {
  const { db, today, roles } = await fixture(t)
  const { a, s } = await roles()
  const citation = (await ask(s, '请问忘了打卡怎么办？')).results[0]
  assert.ok(citation.text.includes('补卡申请'))
  assert.equal(citation.line, 2)
  assert.equal(citation.edition, 1)
  const manual = await ask(s, '如何在火星开设仓库？')
  assert.deepEqual(manual.results, [])
  assert.match(manual.hint, /服务台/)
  assert.equal((await ask(s, '公司规定有哪些')).results.length, 0)
  const content = '段落一\n' + '背景说明'.repeat(70) + '密封存档请使用蓝色文件袋。' + '注释'.repeat(200)
  const released = await publish(a, await draft(a, today, { content }))
  const result = (await ask(s, '密封存档')).results[0]
  assert.equal(result.id, released.id)
  assert.equal(result.line, 2)
  assert.ok(result.text.length <= 250 && result.text.includes('蓝色文件袋'))
  assert.equal(result.text, content.slice(result.offset, result.offset + result.text.length))
  assert.ok(!Object.hasOwn(result, 'content'))
  assert.ok(!JSON.stringify(db.all('SELECT * FROM logs')).includes('密封存档'))
  await s('policies/ask', { question: 'x'.repeat(141) }, 400)
  await s('policies?view=__proto__', undefined, 400)
  await s('policies?pageSize=5000', undefined, 400)
})

test('数据库拒绝改写、替换和删除已发布正文、回执与审计记录', async (t) => {
  const { db, today, roles } = await fixture(t)
  const { a, s } = await roles()
  const doc = await publish(a, await draft(a, today))
  await ack(s, doc)
  assert.throws(() => db.run("UPDATE policy_versions SET content='篡改' WHERE id=?", doc.id), /不可更改/)
  assert.throws(() => db.run("UPDATE policy_versions SET status='草稿' WHERE id=?", doc.id), /不可回退/)
  assert.throws(
    () => db.run('INSERT OR REPLACE INTO policy_versions SELECT * FROM policy_versions WHERE id=?', doc.id),
    /不可覆盖/,
  )
  for (const table of ['policy_events', 'policy_receipts', 'policy_deliveries']) {
    assert.throws(() => db.run('DELETE FROM ' + table + ' WHERE policyId=?', doc.id), /不可删除/)
    assert.throws(
      () => db.run('UPDATE ' + table + ' SET policyId=policyId WHERE policyId=?', doc.id),
      /不可修改/,
    )
    assert.throws(
      () =>
        db.run('INSERT OR REPLACE INTO ' + table + ' SELECT * FROM ' + table + ' WHERE policyId=?', doc.id),
      /不可覆盖/,
    )
  }
})

test('500 人发布和提醒、已确认人员排除、精确编号检索与按页汇总不回传读者明细', async (t) => {
  const { db, today, login } = await fixture(t, { demo: false })
  const a = await login()
  const employee = db.one('SELECT * FROM employees LIMIT 1')
  db.transaction(() => {
    for (let i = 2; i <= 500; i++) {
      const id = 'policy-staff-' + i
      db.put('employees', { ...employee, id, code: 'PS' + i, name: '制度测试员工' + i })
      db.run(
        "INSERT INTO accounts(username,employeeId,role,hash) SELECT ?,?,'staff',hash FROM accounts WHERE role='admin' LIMIT 1",
        'staff-' + i,
        id,
      )
    }
  })
  const q = await draft(a, today)
  const preview = await a('policies/readers?id=' + q.id + '&summary=1')
  assert.deepEqual(preview, { total: 500, confirmed: 0, pending: 500, blocked: 0, reachable: 500 })
  const release = await publish(a, q)
  assert.equal(release.sent, 500)
  await ack(a, release)
  const list = await a('policies?view=manage&pageSize=8&q=001')
  assert.equal(list.total, 1)
  assert.deepEqual(list.items[0].progress, { total: 500, confirmed: 1, blocked: 0 })
  assert.ok(!JSON.stringify(list).includes('制度测试员工'))
  assert.ok(!Object.hasOwn(list.items[0], 'content'))
  const roster = await readers(a, release.id)
  assert.equal(roster.items.length, 500)
  const employeeIds = roster.items.map((r) => r.id)
  const results = await Promise.all([
    a('policies/remind', { ...release, employeeIds }),
    a('policies/remind', { ...release, employeeIds }),
  ])
  assert.deepEqual(
    results.map((x) => x.sent).sort((a, b) => a - b),
    [0, 499],
  )
  assert.equal(db.one('SELECT COUNT(*) n FROM policy_deliveries WHERE policyId=?', q.id).n, 999)
  assert.equal(
    db.one("SELECT COUNT(*) n FROM notices WHERE kind='policy' AND target=? AND seenAt IS NULL", q.id).n,
    998,
  )
  const second = await publish(a, await draft(a, today, { sourceId: q.id, sourceVersion: release.version }))
  assert.equal(second.sent, 500)
  assert.equal(
    db.one("SELECT COUNT(*) n FROM notices WHERE kind='policy' AND target=? AND seenAt IS NULL", q.id).n,
    0,
  )
  assert.equal(db.one('SELECT COUNT(*) n FROM policy_receipts WHERE policyId=?', q.id).n, 1)
})
test('改名部门需重新核对草稿，已发布版本仍按稳定部门标识授权', async (t) => {
  const { db, today, roles } = await fixture(t)
  const { a, s } = await roles()
  const creating = await draft(a, today, targeted(db, '生产部'))
  db.run("UPDATE departments SET name='生产二部' WHERE name='生产部'")
  await publish(a, creating, 409)
  const updated = await draft(a, today, { ...creating, ...targeted(db, '生产二部') })
  const released = await publish(a, updated)
  db.run("UPDATE departments SET name='生产业务部' WHERE name='生产二部'")
  const result = await view(s, released.id)
  assert.equal(result.item.scopeLabel, '生产业务部')
  assert.equal((await view(a, released.id)).item.scopeLabel, '生产二部')
  assert.equal((await ack(s, released)).duplicate, false)
  assert.equal(
    (await readers(a, released.id)).items.find((x) => x.id === 'e12').acknowledgedDepartment,
    '生产业务部',
  )
})
test('检索超过一批时继续寻找更相关的原始段落，列表查询使用独立服务端分页', async (t) => {
  const { db, today, roles } = await fixture(t)
  const { a, s } = await roles()
  const doc = await publish(a, await draft(a, today))
  const row = db.byId('policy_versions', doc.id)
  db.transaction(() => {
    for (let i = 1; i <= 45; i++)
      db.put('policy_versions', {
        ...row,
        id: 'qa-' + String(i).padStart(2, '0'),
        series: 100 + i,
        title: i === 45 ? '采购申请' : '备查',
        content: '采购申请请核对资料。',
      })
  })
  const answer = await ask(s, '采购申请')
  assert.ok(answer.results.some((x) => x.id === 'qa-45'))
  assert.equal(answer.results.length, 4)
  const first = await s('policies?q=备查&pageSize=9')
  const last = await s('policies?q=备查&pageSize=9&page=5')
  assert.equal(first.total, 44)
  assert.equal(last.items.length, 8)
  assert.ok(last.items.every((x) => !first.items.some((f) => f.id === x.id)))
})
