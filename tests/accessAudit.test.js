import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fixture } from './fixture.mjs'
import { day } from '../server/db.js'
import { QingheClient } from '../sdk/index.js'
async function setup(t) {
  const f = await fixture(t)
  const { a, m, s } = await f.roles()
  const filters = { start: f.today, end: f.today }
  const list = (opts = {}, status = 200, user = a) =>
    user('access-report?' + new URLSearchParams({ ...filters, ...opts }), undefined, status)
  return { ...f, a, m, s, filters, list }
}
test('档案查看聚合不影响业务页版本，员工自查及越权失败不计入；核查与名册只对管理员开放', async (t) => {
  const { db, a, m, s, filters, list } = await setup(t)
  const version = db.pageRevision('员工档案')
  await s('profile?id=e12')
  await s('profile?id=e11', undefined, 403)
  assert.equal((await list()).summary.total, 0)
  await a('profile?id=e12')
  await a('profile?id=e12')
  await m('profile?id=e12')
  const r = await list({ employeeId: 'e12' })
  assert.equal(r.items.length, 2)
  assert.deepEqual(r.summary, { total: 2, readers: 2, hits: 3, downloads: 0 })
  assert.equal(r.items.find((i) => i.actor === 'admin').hits, 2)
  assert.equal((await list({ employeeId: 'e11' })).summary.total, 0)
  const id = r.items[0].id
  assert.equal((await a('access-report/people?id=' + id)).items[0].id, 'e12')
  for (const u of [s, m]) {
    await list({}, 403, u)
    await u('access-report/people?id=' + id, undefined, 403)
    await u('access-report/export', { ...filters, token: r.token }, 403)
  }
  assert.equal(db.one('select count(*) n from access_people').n, 1)
  assert.equal(db.pageRevision('员工档案'), version)
})
test('页面名册、薪酬与绩效按实际范围记录，查看详情分页，导出前复核期间和次数', async (t) => {
  const { a, list, filters, today } = await setup(t)
  const d = await a.page('员工档案')
  await a.page('薪酬管理')
  await a.page('绩效考核')
  const r = await list({ topic: '档案名册' })
  assert.equal(r.summary.total, 1)
  assert.equal(r.items[0].people, d.employees.length)
  const p = 'access-report/people?id=' + r.items[0].id + '&pageSize=2&page='
  const one = await a(p + 1),
    two = await a(p + 2)
  assert.equal(one.total, d.employees.length)
  assert.ok(!one.items.some((x) => two.items.some((y) => y.id === x.id)))
  assert.equal((await list({ topic: '基本工资名册' })).summary.total, 1)
  assert.equal((await list({ topic: '绩效列表' })).summary.total, 1)
  const match = { topic: '档案名册', ...filters, token: r.token }
  await a('access-report/export', { ...match, topic: '' }, 409)
  assert.equal((await a('access-report/export', match)).items.length, 1)
  await a.page('员工档案')
  await a('access-report/export', match, 409)
  await list({ start: '2026-02-30' }, 400)
  await list({ end: day(today, 93) }, 400)
  await list({ end: day(today, 92) })
  await list({ pageSize: 101 }, 400)
})
test('档案及工资字段导出按名单留痕，不复制金额或电话，失败导出不累计', async (t) => {
  const { a, list, db } = await setup(t)
  const e = (await a('profile?id=e12')).employee
  const body = { rows: [{ id: e.id, version: e.version }], fields: ['code', 'name', 'salary', 'phone'] }
  await a('exports/directory', body)
  await a('exports/directory', { ...body, rows: [{ id: e.id, version: e.version - 1 }] }, 409)
  const r = await list({ channel: '导出', actor: 'ADMIN', employeeId: e.id })
  assert.equal(r.summary.hits, 1)
  assert.equal(r.summary.downloads, 1)
  assert.equal(r.items[0].topic, '档案含基本工资')
  for (const row of db.all('SELECT * FROM access_reads')) {
    assert.ok(!('phone' in row) && !('salary' in row) && !('name' in row))
  }
})
test('外部应用只记录本页返回的人员，可用应用名检索，不保留完整密钥和无关查询文本', async (t) => {
  const { a, today, root, list, db } = await setup(t)
  const { token } = await a('keys', {
    name: '分部排班终端',
    username: 'admin',
    scopes: ['employees:read'],
    expires: day(today, 1),
  })
  const sdk = new QingheClient({ baseUrl: root, token })
  const page = await sdk.list('employees', { page: 1, pageSize: 2 })
  const r = await list({ channel: '接口', actor: '排班终端' })
  assert.equal(r.summary.hits, 1)
  assert.equal(r.items[0].people, 2)
  assert.deepEqual(
    (await a('access-report/people?id=' + r.items[0].id)).items.map((x) => x.id).sort(),
    page.data.map((x) => x.id).sort(),
  )
  assert.ok(!JSON.stringify(db.all('select * from access_reads')).includes(token))
})
test('接口增量按实际更新记录汇总，无变动的翻页不虚增读取次数', async (t) => {
  const { a, root, today, list } = await setup(t)
  const { token } = await a('keys', {
    name: '增量读取核对',
    username: 'admin',
    scopes: ['employees:read', 'changes:read'],
    expires: day(today, 3),
  })
  const sdk = new QingheClient({ baseUrl: root, token })
  const r = await sdk.changes('employees', { pageSize: 200 })
  assert.ok(!r.hasMore)
  const other = await sdk.changes('employees', { cursor: r.nextCursor })
  assert.equal(other.data.length, 0)
  const report = await list({ topic: '同步 · 档案名册' })
  assert.equal(report.summary.hits, 1)
  assert.equal(report.items[0].people, r.data.length)
})
test('另一位主管只读档案不会使跨页申请表无法导出，真实业务变更仍令其失效', async (t) => {
  const { a, m, db } = await setup(t)
  const first = await a('list/requests?pageSize=1')
  await m('profile?id=e12')
  const second = await a('list/requests?pageSize=1&page=2')
  assert.equal(first.revision, second.revision)
  db.run("UPDATE employees SET position='业务部门复核' WHERE id='e12'")
  assert.notEqual((await a('list/requests?pageSize=1')).revision, first.revision)
})
