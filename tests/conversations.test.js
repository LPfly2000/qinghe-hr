import { test } from 'node:test'
import assert from 'node:assert/strict'
import { snapshot } from '../server/backup.js'
import { rehearse } from '../server/storage.js'
import { createHash, randomUUID } from 'node:crypto'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture } from './fixture.mjs'
import { purgeConversations } from '../server/conversations.js'

const post = 'chat/thread',
  list = 'chat/threads'
const detail = (r) => post + '?id=' + r.id
const attendance = {
  tool: 'attendance',
  query: {
    scope: 'mine',
    flag: '缺卡',
    side: 'out',
    date: 'yesterday',
    q: '',
    page: 1,
    pageSize: 20,
    handling: 'apply',
  },
}
const append = (r, extra = {}) => ({
  action: 'append',
  ...(r ? { id: r.id } : {}),
  version: r?.version ?? 0,
  key: randomUUID(),
  q: '昨日考勤缺卡',
  answer: '有未完成打卡，请先核对。',
  context: attendance,
  ...extra,
})
const rename = (r, title) => ({ action: 'rename', id: r.id, version: r.version, title })
const remove = (r) => ({ action: 'remove', id: r.id, version: r.version })

test('私有历史可跨设备续聊，列表不下发原文和上下文，不触发全员刷新或记录原文日志', async (t) => {
  const { db, login, root } = await fixture(t)
  assert.equal((await fetch(root + '/api/' + list)).status, 401)
  const s = await login('staff'),
    phone = await login('staff'),
    a = await login()
  const rev = db.pageRevision(),
    logs = db.one('SELECT count(*) n FROM logs').n
  const start = append(null, { q: '考勤查询的标题'.repeat(9) })
  const saved = await s(post, start)
  assert.equal(saved.title.length, 40)
  assert.equal(saved.count, 1)
  assert.equal(saved.version, 1)
  assert.deepEqual(Object.keys(saved).sort(), ['count', 'id', 'title', 'updatedAt', 'version'])
  assert.deepEqual(await phone(list), { items: [saved], retentionDays: 30, limit: 50 })
  const one = await phone(detail(saved))
  assert.deepEqual(one.context, attendance)
  assert.deepEqual(one.turns, [{ q: start.q, answer: start.answer, at: saved.updatedAt }])
  const next = append(saved, {
    q: '我发起的呢',
    answer: '仅显示本人申请。',
    context: { tool: 'requests', query: { scope: 'mine', type: '补卡', status: '待审批', page: 1 } },
  })
  const two = await phone(post, next)
  assert.deepEqual((await s(detail(two))).context, next.context)
  assert.equal(two.version, 2)
  const three = await s(post, rename(two, '我的申请进度'))
  assert.equal(three.count, 2)
  assert.equal(three.version, 3)
  assert.equal((await phone(detail(three))).title, '我的申请进度')
  await a(detail(saved), undefined, 404)
  await a(post, append(three), 404)
  await a(post, rename(three, '别人的'), 404)
  await a(post, remove(three), 404)
  await a(list + '?employeeId=e12', undefined, 400)
  assert.deepEqual((await a(list)).items, [])
  await phone(post, remove(saved), 409)
  await phone(post, remove(three))
  await s(detail(three), undefined, 404)
  await s(post, start, 409)
  assert.deepEqual((await s(list)).items, [])
  assert.equal(db.one('SELECT count(*) n FROM chat_turns').n, 0)
  assert.equal(db.one('SELECT count(*) n FROM logs').n, logs)
  assert.equal(db.pageRevision(), rev)
})

test('相同首条或续聊请求幂等，不同内容不得重用；旧窗口不能覆盖新消息或在清空后恢复', async (t) => {
  const { login } = await fixture(t)
  const s = await login('staff'),
    s2 = await login('staff')
  const start = append()
  const [one, replay] = await Promise.all([
    s(post, start),
    s2(post, { ...start, context: { query: { ...attendance.query }, tool: 'attendance' } }),
  ])
  assert.deepEqual(one, replay)
  await s(post, { ...start, q: '另一个问题' }, 409)
  const first = append(one, {
    q: '本月呢',
    context: {
      tool: 'attendance',
      query: { startDate: '2026-02-01', endDate: '2026-02-28', question: '本月', scope: 'mine' },
    },
  })
  const second = append(one, { q: '今天呢' })
  const raced = await Promise.all([s(post, first, null), s2(post, second, null)])
  assert.deepEqual(raced.map((x) => x.status).sort(), [200, 409])
  const win = raced[0].status === 200 ? first : second
  const latest = await s(post, win)
  assert.equal(latest.count, 2)
  assert.deepEqual(await s(post, start), latest)
  await s(post, rename(one, '被覆盖'), 409)
  await s(post, { ...win, context: null }, 409)
  const turn = append(latest, { context: null })
  const done = await s(post, turn)
  assert.equal((await s(detail(done))).context, null)
  await s2(post, { action: 'clear' })
  await s(post, turn, 409)
  await s(post, start, 409)
  assert.equal((await s(list)).items.length, 0)
})

test('问答、名称、上下文均校验，拦截敏感内容、凭证及未授权的操作字段，不落半条数据', async (t) => {
  const { db, login } = await fixture(t)
  const s = await login('staff')
  for (const extra of [
    { q: ' ' },
    { q: '超'.repeat(141) },
    { answer: '答'.repeat(601) },
    { answer: ['不是文本'] },
    { q: '不合\0规' },
    { key: 'missing' },
    { version: 1 },
    { id: randomUUID(), version: 0 },
    { actor: 'admin' },
    { token: 'fake' },
    { context: { tool: 'read', question: '年假', confirm: true } },
    { context: { tool: 'read', question: { value: '排班' } } },
    { context: { tool: 'submit', query: { action: 'save' } } },
    { context: { tool: 'attendance', query: { pageSize: 51 } } },
    { context: { tool: 'attendance', query: { side: ['in'] } } },
    { context: { tool: 'attendance', query: { q: { name: '某人' } } } },
    { context: { tool: 'attendance', query: { date: '伪造日期' } } },
    { context: { tool: 'attendance', query: { startDate: '2026-02-29', endDate: '2026-03-01' } } },
    { context: { tool: 'attendance', query: { question: '考勤', rows: [] } } },
    { context: { tool: 'requests', query: { scope: 'mine', form: { reason: '事假' } } } },
    { context: { tool: 'requests', query: { scope: 'mine', type: '调薪' } } },
    { context: { tool: 'requests', query: { scope: 'mine', routeToken: 'fake' } } },
    { context: { tool: 'requests', query: { scope: 'mine', page: 0 } } },
  ])
    await s(post, append(null, extra), 400)
  for (const extra of [
    { q: '请联系＋８６ １３８-００００-００００' },
    { answer: '11010119900101001X' },
    { answer: 'Token: example' },
    { q: '{"routeToken":"fake"}' },
    { q: '验证码 123456' },
    { q: '支付流水号为QA202601010005' },
    { answer: '交易凭证：TX-ABC-123' },
    { answer: '６２２２ ００００ ００００ ００００' },
    { context: { tool: 'read', question: '核对发票号码 A-1199' } },
    { context: { tool: 'read', question: '密码是abc123' } },
    { context: { tool: 'attendance', query: { q: '13800000000' } } },
  ]) {
    const error = await s(post, append(null, extra), 400)
    assert.match(error.error, /疑似.*未保存/)
  }
  for (const context of [
    { tool: 'attendance', query: { scope: 'company' } },
    { tool: 'attendance', query: { scope: 'team' } },
  ])
    await s(post, append(null, { context }), 403)
  for (const table of ['chat_threads', 'chat_turns', 'chat_receipts'])
    assert.equal(db.one('SELECT count(*) n FROM ' + table).n, 0)
  const saved = await s(post, append(null, { context: { tool: 'read', question: '本人剩余年假' } }))
  await s(post, rename(saved, '138 0000 0000'), 400)
  await s(post, rename(saved, '🕙'.repeat(41)), 400)
  assert.equal((await s(detail(saved))).version, 1)
})

test('主管角色恢复、部门调回或账号重新启用均不复活旧会话，个人清空不影响其他用户', async (t) => {
  const { db, roles } = await fixture(t)
  const { a, m, s } = await roles()
  const body = append()
  const mine = await s(post, body)
  const team = await m(
    post,
    append(null, { context: { tool: 'attendance', query: { scope: 'team', date: '今天' } } }),
  )
  const own = await a(post, append())
  await a(post, { action: 'clear' })
  assert.equal((await s(list)).items.length, 1)
  assert.equal((await m(list)).items.length, 1)
  await a(detail(own), undefined, 404)
  db.run("UPDATE accounts SET role='staff' WHERE username='manager'")
  assert.deepEqual((await m(list)).items, [])
  db.run("UPDATE accounts SET role='manager' WHERE username='manager'")
  await m(detail(team), undefined, 404)
  const pending = await m(
    post,
    append(null, { context: { tool: 'requests', query: { scope: 'review', type: '加班' } } }),
  )
  const original = db.byId('employees', 'e11').department
  const other = db.one('SELECT name FROM departments WHERE name<>? LIMIT 1', original).name
  for (const department of [other, original])
    db.run("UPDATE employees SET department=? WHERE id='e11'", department)
  await m(detail(pending), undefined, 404)
  db.run("UPDATE accounts SET disabled=1 WHERE username='staff'")
  db.run("UPDATE accounts SET disabled=0 WHERE username='staff'")
  await s(detail(mine), undefined, 404)
  await s(post, body, 409)
  assert.equal(db.one("SELECT count(*) n FROM chat_receipts WHERE threadId<>'' OR digest<>''").n, 0)
  assert.equal(db.one('SELECT count(*) n FROM chat_threads').n, 0)
  assert.equal(db.one('SELECT count(*) n FROM chat_turns').n, 0)
})

test('按活跃时间只保留最近 50 个会话、每个最近 60 轮，30 天过期同步清理内容与旧回执', async (t) => {
  const { db, login } = await fixture(t)
  const a = await login()
  const first = append(),
    old = await a(post, first)
  let r = await a(post, append())
  for (let i = 0; i < 61; i++) {
    if (i === 55) r = await a(post, rename(r, '常查'))
    r = await a(post, append(r, { q: '问题' + i }))
  }
  const detailRow = await a(detail(r))
  assert.equal(detailRow.count, 60)
  assert.equal(detailRow.turns.length, 60)
  assert.equal(detailRow.turns[0].q, '问题1')
  assert.equal(detailRow.turns.at(-1).q, '问题60')
  for (let i = 0; i < 49; i++) await a(post, append(null, { q: '其他' + i }))
  await a(detail(old), undefined, 404)
  await a(post, first, 409)
  let items = (await a(list)).items
  assert.equal(items.length, 50)
  assert.equal(items[0].title, '其他48')
  assert.equal(items.at(-1).id, r.id)
  r = await a(post, rename(r, '置顶'))
  items = (await a(list)).items
  assert.equal(items[0].id, r.id)
  const past = Date.now() - 30 * 86400000
  db.run('UPDATE chat_threads SET touched=? WHERE id=?', past, r.id)
  db.run('UPDATE chat_receipts SET accepted=? WHERE threadId=?', past, r.id)
  await a(detail(r), undefined, 404)
  for (const table of ['chat_receipts', 'chat_turns'])
    assert.equal(db.one('SELECT count(*) n FROM ' + table + ' WHERE threadId=?', r.id).n, 0)
  db.run('UPDATE chat_threads SET touched=?', past)
  purgeConversations(db)
  assert.equal((await a(list)).items.length, 0)
})

test('企业库从 48 迁移并重开，登录同一身份仍可恢复和幂等重试', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'qh-dialog-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const config = { file: join(dir, 'isolated.sqlite'), demo: false }
  const original = await fixture(t, config)
  original.db.run('DROP TRIGGER chat_account')
  original.db.run('DROP TRIGGER chat_employee')
  for (const table of ['chat_turns', 'chat_receipts', 'chat_threads']) original.db.run('DROP TABLE ' + table)
  original.db.run('DELETE FROM schema_migrations WHERE version>=49')
  await original.close()
  const upgraded = await fixture(t, config)
  const a = await upgraded.login()
  const first = append()
  const row = await a(post, first)
  await upgraded.close()
  const reopened = await fixture(t, config)
  const b = await reopened.login()
  assert.deepEqual(await b(post, first), row)
  assert.deepEqual((await b(detail(row))).context, first.context)
  assert.equal(reopened.db.one('SELECT count(*) n FROM schema_migrations WHERE version=49').n, 1)
})

test('恢复上下文只保留查询条件，重查时以最新权限为准，不能通过保存授予审批资格', async (t) => {
  const { login, db } = await fixture(t)
  const staff = await login('staff')
  const actual = await staff('dispatch/query', {
    question: '昨天我有缺卡吗',
    scope: 'mine',
    flag: '缺卡',
    date: 'yesterday',
    pageSize: 8,
  })
  assert.equal(actual.filters.scope, 'mine')
  const query = { question: '考勤异常', ...actual.filters, page: actual.page, pageSize: actual.pageSize }
  const r = await staff(post, append(null, { context: { tool: 'attendance', query } }))
  const ctx = (await staff(detail(r))).context
  assert.deepEqual(ctx, { tool: 'attendance', query })
  assert.equal((await staff('dispatch/query', ctx.query)).filters.scope, 'mine')
  const review = { scope: 'review', type: '补卡', status: '待审批', page: 1 }
  await staff(post, append(r, { context: { tool: 'requests', query: review } }), 403)
  assert.equal((await staff(detail(r))).version, r.version)
  const manager = await login('manager')
  const two = await manager(post, append(null, { context: { tool: 'requests', query: review } }))
  const queue = (await manager(detail(two))).context.query
  assert.deepEqual(queue, review)
  assert.equal((await staff('mobile/requests?' + new URLSearchParams(queue))).total, 0)
  assert.equal(db.one('SELECT count(*) n FROM attendance_alerts').n, 0)
})

test('企业备份的恢复演练使用自己的对话库，过期清理不会写回源库或备份', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'qh-chat-copy-'))
  t.after(() => rm(dir, { force: true, recursive: true }))
  const source = join(dir, 'main.sqlite')
  const main = await fixture(t, { file: source, demo: false })
  const a = await main.login()
  const saved = await a(post, append())
  const target = join(dir, 'qh-20261231010101-' + randomUUID().replaceAll('-', '') + '.sqlite')
  await snapshot(source, target)
  const checksum = async () =>
    createHash('sha256')
      .update(await readFile(target))
      .digest('hex')
  const original = await checksum()
  const file = await rehearse(target, original)
  const drill = await fixture(t, { file, demo: false })
  assert.ok(drill.db.drill)
  const b = await drill.login()
  assert.deepEqual((await b(list)).items, [])
  for (const table of ['chat_threads', 'chat_turns', 'chat_receipts'])
    assert.equal(drill.db.one('SELECT count(*) n FROM ' + table).n, 0)
  await b(post, append())
  drill.db.run('UPDATE chat_threads SET touched=0')
  drill.db.run('UPDATE chat_receipts SET accepted=0')
  purgeConversations(drill.db)
  for (const table of ['chat_threads', 'chat_turns', 'chat_receipts']) {
    assert.equal(drill.db.one('SELECT count(*) n FROM ' + table).n, 0)
    assert.equal(main.db.one('SELECT count(*) n FROM ' + table).n, 1)
  }
  assert.deepEqual((await a(list)).items, [saved])
  assert.equal(await checksum(), original)
})

test('清除当前对话的查询记忆会同步到其他设备，保留原文、重试收据与其他对话', async (t) => {
  const { roles, login } = await fixture(t)
  const { s, a } = await roles()
  const other = await login('staff')
  const initial = append()
  const first = await s(post, initial)
  const second = await s(
    post,
    append(first, { q: '我明天上什么班', context: { tool: 'read', question: '我明天上什么班' } }),
  )
  const untouched = await s(post, append())
  const before = await other(detail(second))
  assert.equal(before.topics.length, 2)
  const clear = { id: second.id, version: second.version, action: 'forget' }
  await a(post, clear, 404)
  await other(post, { ...clear, version: first.version }, 409)
  await other(post, { ...clear, title: '无关内容' }, 400)
  const result = await s(post, clear)
  assert.equal(result.version, second.version + 1)
  const after = await other(detail(second))
  assert.equal(after.context, null)
  assert.deepEqual(after.topics, [])
  assert.deepEqual(after.turns, before.turns)
  assert.deepEqual((await s(detail(untouched))).context, attendance)
  await other(post, append(second), 409)
  assert.equal((await s(post, initial)).version, result.version)
  assert.equal((await s(detail(second))).context, null)
})
