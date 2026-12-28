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
  const period = '验收-季度'
  const employee = (id) => ({ id, version: db.byId('employees', id).version })
  const launch = {
    period,
    goals: [
      { goal: '质检数据', weight: 60 },
      { goal: '交付进度', weight: 40 },
    ],
    employees: [employee('e12')],
    strict: false,
  }
  const path = 'performance/'
  const start = async (u = m, b = launch) => {
    await u(path + 'launch', b)
    return db.all(
      'SELECT * FROM reviews WHERE employeeId=? AND period=? ORDER BY rowid',
      b.employees[0].id,
      b.period,
    )
  }
  const sheet = (id, u = m, status) => u(path + 'sheet?id=' + id, undefined, status)
  const detail = (id, u = a) => u(path + 'detail?id=' + id)
  const freeze = async (id, locked = true, status) =>
    a(path + 'freeze', { id, token: (await detail(id)).cycle.token, locked, reason: '核对后归档' }, status)
  const promotion = (u = s, id = '', status, owner = 'e12') =>
    u(path + 'promotion?employeeId=' + owner + (id ? '&requestId=' + id : ''), undefined, status)
  const nomination = async () => {
    const reason = '晋升材料验收'
    await s('save', {
      key: 'requests',
      row: { employeeId: 'e12', type: '晋升', targetLevel: 'P8', startDate: now().slice(0, 10), reason },
    })
    return (await a('state')).requests.find((x) => x.reason === reason)
  }
  return { db, a, m, s, root, employee, launch, start, sheet, detail, freeze, promotion, nomination }
}
const secret = '独立私有草稿-1703'
const pack = (x) => ({
  id: x.rows[0].id,
  token: x.token,
  items: x.rows.map((r, i) => ({ id: r.id, score: i === 0 ? 92.5 : 0, feedback: secret + i })),
})
test('目标模板仅在发起成功时保存，兼容个人与公司模板，批次失败不留下半组目标或通知', async (t) => {
  const { m, s, a, db, employee, launch, start } = await fixture(t)
  const b = { ...launch, templateName: '质检模板' }
  await s('performance/launch', b, 403)
  await s('performance/templates', undefined, 403)
  await m('performance/launch', { ...b, employees: [employee('e11')] }, 403)
  await m('performance/launch', { ...b, employees: [employee('e12'), employee('e1')] }, 403)
  await m('performance/launch', { ...b, employees: [employee('e12'), employee('e12')] }, 400)
  await m('performance/launch', { ...b, employees: [employee('e12'), employee('e14')], strict: true }, 409)
  await m(
    'performance/launch',
    {
      ...b,
      goals: [
        { goal: '相同', weight: 25 },
        { goal: '相同', weight: 75 },
      ],
    },
    400,
  )
  await m(
    'performance/launch',
    {
      ...b,
      goals: [
        { goal: '甲', weight: 1 },
        { goal: '乙', weight: 80 },
      ],
    },
    400,
  )
  await m(
    'performance/launch',
    {
      ...b,
      goals: [
        { goal: '甲', weight: 50, score: 100 },
        { goal: '乙', weight: 50 },
      ],
    },
    400,
  )
  assert.equal(db.one('SELECT COUNT(*) n FROM performance_templates').n, 0)
  assert.equal(db.one('SELECT COUNT(*) n FROM reviews WHERE period=?', b.period).n, 0)
  await start(m, b)
  assert.equal((await m('performance/templates')).items[0].name, b.templateName)
  assert.equal((await a('performance/templates')).items.length, 0)
  const other = { ...launch, employees: [employee('e14'), employee('e12')], templateName: '全员模板' }
  await a('performance/launch', other, 409)
  assert.equal(db.one("SELECT COUNT(*) n FROM reviews WHERE employeeId='e14' AND period=?", b.period).n, 0)
  await start(a, { ...other, period: '下一期' })
  assert.equal((await m('performance/templates')).items[0].name, other.templateName)
  assert.equal(
    db.one("SELECT COUNT(*) n FROM notices WHERE employeeId='e14' AND title='下一期 考核已发起'").n,
    1,
  )
})
test('各评分人的暂存互不可见，所有已发布投影、开放接口与晋升材料无评分草稿，发布后方可读取', async (t) => {
  const { a, m, s, root, db, start, sheet, detail, promotion } = await fixture(t)
  const [{ id }] = await start()
  const first = pack(await sheet(id))
  await s('performance/draft', first, 403)
  await sheet(id, s, 403)
  await m('performance/draft', first)
  await m('performance/draft', first, 409)
  const latest = await sheet(id)
  assert.equal(latest.rows[0].draft.feedback, secret + '0')
  assert.equal((await m('performance/overview?a=other')).draftPeriods[0].count, 2)
  for (const user of [a, s]) assert.deepEqual((await user('performance/overview')).draftPeriods, [])
  assert.equal((await sheet(id, a)).rows[0].draft, null)
  for (const u of [s, m, a]) {
    const views = await Promise.all([
      u('state'),
      u('profile?id=e12'),
      ...['工作台', '智能助手', '绩效考核', '晋升管理', '人力报表'].map((page) =>
        u('workspace?page=' + page, undefined, u === s && page === '人力报表' ? 403 : 200),
      ),
      u('notices'),
      detail(id, u),
      promotion(u),
    ])
    for (const data of views) assert.ok(!JSON.stringify(data).includes(secret))
    assert.equal(views[0].reviews.find((r) => r.id === id).score, null)
  }
  assert.equal(db.one('SELECT COUNT(*) n FROM review_events WHERE "after" LIKE ?', '%' + secret + '%').n, 0)
  const key = await a('keys', {
    name: '只读绩效',
    username: 'staff',
    scopes: ['reviews:read'],
    expires: day(now().slice(0, 10), 2),
  })
  const sdk = async () => {
    const res = await fetch(root + 'v1/reviews', { headers: { Authorization: 'Bearer ' + key.token } })
    assert.equal(res.status, 200)
    return (await res.json()).data.find((r) => r.id === id)
  }
  assert.equal((await sdk()).score, null)
  assert.equal((await sdk()).feedback, '')
  await m('performance/publish', pack(latest))
  assert.equal((await sdk()).score, 92.5)
  assert.equal((await sdk()).feedback, secret + '0')
  assert.equal((await detail(id)).cycle.total, '55.5')
  assert.equal(db.one('SELECT COUNT(*) n FROM review_drafts').n, 0)
  await m('performance/publish', pack(latest), 409)
})
test('自评使对应草稿失效；强制流程不能直接评分，复核完成并逐项确认后才可冻结', async (t) => {
  const { a, m, s, start, launch, sheet, detail, freeze } = await fixture(t)
  const [r1, r2] = await start(m, { ...launch, strict: true })
  await m('performance/draft', pack(await sheet(r1.id)))
  const old = await sheet(r1.id)
  await a('save', { key: 'reviews', row: { ...r2, score: 82 } }, 409)
  await s('self', { id: r1.id, version: r1.version, selfScore: 90, selfNote: '依据一' })
  await m('performance/publish', pack(old), 409)
  const partial = await sheet(r1.id)
  assert.equal(partial.rows[0].draft, null)
  assert.equal(partial.rows[1].draft.feedback, secret + '1')
  await m('performance/publish', pack(partial), 409)
  assert.equal((await detail(r1.id)).row.score, null)
  await s('self', { id: r2.id, version: r2.version, selfScore: 92, selfNote: '依据二' })
  await m('performance/publish', pack(await sheet(r1.id)))
  await freeze(r1.id, true, 409)
  for (const r of [r1, r2])
    await s('self', { id: r.id, version: (await detail(r.id)).row.version, response: '已确认' })
  await freeze(r1.id)
  await sheet(r1.id, m, 409)
})
test('超时草稿、跨部门、账号角色变更、越权目标和并发表单不得继续发布', async (t) => {
  const { db, m, a, start, sheet } = await fixture(t)
  const [{ id }] = await start()
  const b = pack(await sheet(id))
  await m('performance/publish', { ...b, items: [b.items[0], b.items[0]] }, 400)
  await m('performance/draft', { ...b, items: [b.items[0], { id: 'out', score: 71 }] }, 400)
  await m('performance/draft', b)
  const old = await sheet(id)
  db.run("UPDATE review_drafts SET expires='2000-01-01 00:00:00'")
  await m('performance/publish', pack(old), 409)
  assert.equal((await sheet(id)).rows[0].draft, null)
  await m('performance/draft', pack(await sheet(id)))
  db.run("UPDATE employees SET department='财务部' WHERE id='e12'")
  await sheet(id, m, 403)
  assert.equal(db.one('SELECT COUNT(*) n FROM review_drafts').n, 0)
  await a('performance/draft', pack(await sheet(id, a)))
  db.run("UPDATE accounts SET disabled=1 WHERE username='admin'")
  assert.equal(db.one('SELECT COUNT(*) n FROM review_drafts').n, 0)
})
test('晋升评审校验当前冻结与证据版本，驳回篡改，岗位调整与不可变快照在同一事务', async (t) => {
  const { db, s, a, m, start, nomination, promotion, freeze, sheet } = await fixture(t)
  const [{ id }] = await start()
  const r = await nomination()
  await m('performance/publish', pack(await sheet(id)))
  const cite = async () => {
    const { periods } = await promotion(a, r.id)
    return periods.map(({ period, token }) => ({ period, token }))
  }
  const decide = (evidence, status, comment = '复核两项交付记录') =>
    a('decide', { id: r.id, approve: true, comment, evidence }, status)
  assert.equal((await cite()).length, 0)
  await freeze(id)
  const refs = await cite()
  assert.ok(refs.length)
  await decide(refs, 400, '')
  await decide([...refs, ...refs], 400)
  await decide([{ ...refs[0], score: 100 }], 400)
  await decide([{ ...refs[0], token: '错误版本' }], 409)
  await freeze(id, false)
  await decide(refs, 409)
  await freeze(id)
  await decide(refs, 409)
  assert.equal(db.one('SELECT COUNT(*) n FROM promotion_records').n, 0)
  await decide(await cite())
  const saved = (await promotion(s, r.id)).histories[0]
  assert.equal(saved.evidence[0].total, '55.5')
  assert.equal(saved.comment, '复核两项交付记录')
  assert.equal(db.byId('employees', 'e12').level, 'P8')
  await freeze(id, false)
  assert.equal((await promotion(s, r.id)).periods.length, 0)
  assert.equal((await promotion(s, r.id)).histories[0].evidence[0].total, '55.5')
  assert.throws(() => db.run("UPDATE promotion_records SET evidence='[]'"), /不可更改/)
  assert.throws(() => db.run('DELETE FROM promotion_records'), /不可删除/)
  await promotion(s, r.id, 403, 'e1')
  db.run("UPDATE employees SET department='财务部' WHERE id='e12'")
  await promotion(m, r.id, 403)
  assert.equal((await promotion(a, r.id)).histories.length, 1)
})

test('双人晋升各留一份评审快照，已验收的成长证据发生变化时拒绝过期引用', async (t) => {
  const { db, a, m, s, start, nomination, promotion, freeze, sheet, detail } = await fixture(t)
  const { settings } = await a('workspace?page=企业设置')
  await a('settings', { ...settings, routes: { ...settings.routes, 晋升: 'double' } })
  const [{ id }] = await start()
  await m('performance/publish', pack(await sheet(id)))
  await freeze(id)
  const r = await nomination()
  const cite = async (u) => (await promotion(u, r.id)).periods.map(({ period, token }) => ({ period, token }))
  const decision = { id: r.id, approve: true, comment: '主管面谈意见', evidence: await cite(m) }
  await m('decide', decision)
  const initial = (await promotion(a, r.id)).histories[0]
  assert.equal(initial.stage, 'manager')
  assert.equal(initial.evidence[0].tasks.length, 0)
  assert.notEqual(db.byId('employees', 'e12').level, 'P8')
  const original = (await detail(id)).row
  await m('performance/task', {
    id,
    version: original.version,
    action: '安排跟进',
    due: day(now().slice(0, 10), 3),
    plan: '补充抽检记录',
  })
  const task = (await detail(id)).tasks[0]
  await s('performance/task', { id, taskId: task.id, version: 1, action: '提交反馈', evidence: '抽检已完成' })
  await m('performance/task', { id, taskId: task.id, version: 2, action: '验收通过', comment: '已核实' })
  await a('decide', decision, 409)
  await a('decide', { ...decision, comment: '终审考察抽检反馈', evidence: await cite(a) })
  const records = (await promotion(s, r.id)).histories
  assert.equal(records.length, 2)
  assert.equal(records[0].evidence[0].tasks.length, 0)
  assert.equal(records[1].evidence[0].tasks[0].evidence, '抽检已完成')
  assert.equal(db.byId('employees', 'e12').level, 'P8')
})
test('500 人企业中 499 位非本人参与同一期，每人只发送一次发起通知', async (t) => {
  const { db, a, launch } = await fixture(t)
  const example = db.byId('employees', 'e14')
  for (let i = db.one('SELECT COUNT(*) n FROM employees').n + 1; i <= 500; i++) {
    db.put('employees', { ...example, id: 'scale-' + i, code: 'scale-' + i })
  }
  const employees = db.all("SELECT id,version FROM employees WHERE id<>'e1'")
  assert.equal(employees.length, 499)
  const b = {
    ...launch,
    employees,
    goals: [
      { goal: '交付', weight: 50 },
      { goal: '质量', weight: 30 },
      { goal: '协作', weight: 20 },
    ],
  }
  const then = performance.now()
  await a('performance/launch', b)
  t.diagnostic('内存库单次发起 1497 项耗时 ' + (performance.now() - then).toFixed(1) + ' ms')
  assert.equal(db.one('SELECT COUNT(*) n FROM performance_assignments WHERE period=?', b.period).n, 499)
  assert.equal(db.one('SELECT COUNT(*) n FROM reviews WHERE period=?', b.period).n, 1497)
  assert.equal(db.one('SELECT COUNT(*) n FROM notices WHERE title=?', b.period + ' 考核已发起').n, 499)
  assert.equal((await a('workspace?page=绩效考核&range=' + b.period)).reviews.length, 1497)
})
