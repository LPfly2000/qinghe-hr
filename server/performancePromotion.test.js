import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { connect, day, now } from './db.js'
import { createApp } from './index.js'
import { applyDue } from './flows.js'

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
        assert.ok(status.includes(result.status), path + ' ' + result.status + (data.error || ''))
        return { ...data, httpStatus: result.status }
      }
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
  return { client, db, a, m, s, root, employee, launch, start, sheet, detail, freeze, promotion, nomination }
}
const secret = '独立私有草稿-1703'
const pack = (x) => ({
  id: x.rows[0].id,
  token: x.token,
  items: x.rows.map((r, i) => ({ id: r.id, score: i === 0 ? 92.5 : 0, feedback: secret + i })),
})
const request = {
  targetPosition: '质量带教师',
  targetLevel: 'P8',
  startDate: now().slice(0, 10),
  reason: '新人培训和交付反馈',
}
const inbox = (u) => u('promotions/inbox')
const view = (u, id, status) => u('promotions/intent?id=' + id, undefined, status)
const seek = (s, b = {}, status) => s('promotions/seek', { ...request, ...b }, status)
const nominate = (u, id, refs = [], status, custom = {}) =>
  u(
    'save',
    {
      key: 'requests',
      row: {
        ...request,
        employeeId: 'e12',
        type: '晋升',
        promotionIntentId: id,
        promotionEvidence: refs,
        ...custom,
      },
    },
    status,
  )
const decide = (u, id, b = {}, status) =>
  u('decide', { id, approve: true, comment: '核对培训交付情况', ...b }, status)
async function prepare(t) {
  const f = await fixture(t)
  const [{ id }] = await f.start()
  await f.m('performance/publish', pack(await f.sheet(id)))
  await f.freeze(id)
  const refs = async () => (await f.promotion()).periods.map(({ period, token }) => ({ period, token }))
  return { ...f, review: id, refs, evidence: await refs() }
}
test('员工推荐、主管正式提名、管理员批准、员工查询原始任职和生效记录', async (t) => {
  const { a, s, m, db, evidence, promotion } = await prepare(t)
  const { id } = await seek(s, { evidence })
  assert.equal((await inbox(m)).waiting, 1)
  assert.equal((await inbox(s)).own, id)
  assert.equal((await view(m, id)).canNominate, true)
  assert.equal((await view(a, id)).routeBlocked, true)
  assert.equal((await view(s, id)).canReturn, false)
  await s('promotions/return', { id, note: '本人不可退回' }, 403)
  await m('promotions/withdraw', { id }, 403)
  await seek(s, {}, 409)
  await nominate(s, id, evidence, 403)
  await nominate(m, id, [], 409)
  await nominate(a, id, evidence, 409)
  assert.equal((await view(s, id)).row.status, '待推荐')
  const prior = db.byId('employees', 'e12')
  const r = await nominate(m, id, evidence)
  assert.equal((await view(s, id)).resolution.requestId, r.id)
  assert.equal((await inbox(m)).waiting, 0)
  await m('promotions/return', { id, note: '不能重复处理' }, 409)
  await decide(s, r.id, {}, 403)
  await decide(m, r.id, {}, 403)
  await decide(a, r.id, { comment: '' }, 400)
  const packet = (await promotion(s, r.id)).nomination
  assert.equal(packet.actor, '陈远')
  assert.equal(packet.profile.level, prior.level)
  assert.equal(packet.source.reason, request.reason)
  assert.equal(packet.evidence[0].total, '55.5')
  assert.equal(packet.actual, undefined)
  await decide(a, r.id)
  const data = await promotion(s, r.id)
  assert.equal(data.nomination.actual.before.level, prior.level)
  assert.equal(data.nomination.actual.after.level, 'P8')
  assert.equal(data.nomination.actual.after.position, request.targetPosition)
  assert.ok(!('salary' in data.nomination.actual.before))
  assert.equal(data.histories[0].comment, '核对培训交付情况')
  for (const table of ['promotion_intents', 'promotion_resolutions', 'promotion_nominations']) {
    assert.throws(() => db.run('DELETE FROM ' + table), /不可删除/)
    assert.throws(() => db.run('INSERT OR REPLACE INTO ' + table + ' SELECT * FROM ' + table), /不可替换/)
  }
})
test('引用材料由服务端取证，伪造与跨周期被拒；提名后解冻须明确核对且确认不得复用', async (t) => {
  const { a, m, s, evidence, review, freeze, promotion, db } = await prepare(t)
  await seek(s, { evidence: [{ ...evidence[0], score: 100 }] }, 400)
  await seek(s, { employeeId: 'e11' }, 400)
  await seek(s, { evidence: [{ period: evidence[0].period, token: '伪造' }] }, 409)
  const r = await nominate(m, undefined, evidence)
  await freeze(review, false)
  const first = (await promotion(a, r.id)).nomination
  assert.ok(first.ack)
  assert.equal(first.changed[0].token, null)
  await decide(a, r.id, {}, 409)
  await decide(a, r.id, { nominationAck: '任意' }, 409)
  await freeze(review)
  const second = (await promotion(a, r.id)).nomination
  assert.notEqual(first.ack, second.ack)
  await decide(a, r.id, { nominationAck: first.ack }, 409)
  assert.equal(db.one('SELECT count(*) n FROM promotion_records').n, 0)
  await decide(a, r.id, { nominationAck: second.ack })
  const archive = await promotion(s, r.id)
  assert.equal(archive.nomination.evidence[0].token, evidence[0].token)
  assert.equal(archive.histories[0].changed[0].period, evidence[0].period)
  assert.equal(db.one('SELECT count(*) n FROM promotion_rechecks').n, 1)
})
test('重新冻结的员工推荐不自动更新原稿，主管退回，本人重提和撤回', async (t) => {
  const { m, s, review, freeze, evidence, refs } = await prepare(t)
  const { id } = await seek(s, { evidence })
  await freeze(review, false)
  await freeze(review)
  const info = await view(m, id)
  assert.equal(info.changed.length, 1)
  assert.equal(info.canNominate, false)
  await nominate(m, id, await refs(), 409)
  await m('promotions/return', { id, note: ' ' }, 400)
  await m('promotions/return', { id, note: '请更新证明材料' })
  assert.equal((await view(s, id)).resolution.note, '请更新证明材料')
  const again = await seek(s, { evidence: await refs() })
  await s('promotions/withdraw', { id: again.id })
  assert.equal((await view(m, again.id)).row.status, '已撤回')
})
test('调部门后转需重提并通知本人，原主管和新主管均不可查看旧推荐', async (t) => {
  const { a, m, s, db, evidence } = await prepare(t)
  const { id } = await seek(s, { evidence })
  db.run("UPDATE employees SET department='财务部' WHERE id='e12'")
  await view(m, id, 403)
  assert.equal((await inbox(m)).rows.length, 0)
  assert.equal((await view(a, id)).row.status, '需重提')
  assert.equal((await view(s, id)).row.status, '需重提')
  assert.ok(db.one("SELECT 1 FROM notices WHERE title='晋升推荐需重提' AND employeeId='e12'"))
  db.run("UPDATE employees SET department='财务部' WHERE id='e11'")
  await view(m, id, 403)
  assert.equal((await inbox(m)).rows.length, 0)
})
test('主管停用后按当前授权重新分派，旧通知无敏感内容，新主管可继续提名', async (t) => {
  const { a, s, db, evidence, client } = await prepare(t)
  const { id } = await seek(s, { evidence })
  db.run("UPDATE accounts SET disabled=1 WHERE username='manager'")
  assert.equal((await view(a, id)).managerReady, false)
  assert.ok(
    db.one("SELECT 1 FROM notices WHERE employeeId='e12' AND title='晋升推荐暂缺主管' AND target=?", id),
  )
  const old = db.one("SELECT * FROM accounts WHERE username='manager'")
  const target = db.one(
    "SELECT id FROM employees WHERE department='生产部' AND status<>'离职' AND id NOT IN (SELECT employeeId FROM accounts) AND hireDate<=?",
    request.startDate,
  )
  db.run("UPDATE employees SET department='财务部' WHERE id='e11'")
  db.run(
    "INSERT INTO accounts(username,employeeId,role,hash) VALUES('next.manager',?,'manager',?)",
    target.id,
    old.hash,
  )
  assert.ok(
    db.one(
      "SELECT 1 FROM notices WHERE employeeId=? AND title='有待接手的晋升推荐' AND target=?",
      target.id,
      id,
    ),
  )
  const other = await client('next.manager')
  assert.equal((await inbox(other)).waiting, 1)
  assert.equal((await view(other, id)).canNominate, true)
  await nominate(other, id, evidence)
  assert.doesNotMatch(
    JSON.stringify(db.all("SELECT title,body FROM notices WHERE kind='promotion'")),
    /新人培训|独立私有|P8/,
  )
})
test('提名后调部门禁止原主管访问，现主管不读取原快照，原申请不能直接生效', async (t) => {
  const { m, s, a, db, evidence, promotion } = await prepare(t)
  const r = await nominate(m, undefined, evidence)
  db.run("UPDATE employees SET department='财务部' WHERE id='e12'")
  await promotion(m, r.id, 403)
  assert.ok(db.one("SELECT 1 FROM notices WHERE title='晋升申请需核实' AND employeeId='e12'"))
  db.run("UPDATE employees SET department='财务部' WHERE id='e11'")
  const redacted = await promotion(m, r.id)
  assert.deepEqual(redacted.nomination, { restricted: true })
  assert.equal(redacted.periods.length, 0)
  assert.equal((await promotion(s, r.id)).nomination.evidence.length, 1)
  await decide(a, r.id, {}, 409)
})
test('唯一主管兼初审人时不制造无人可审的代提，仍可由员工走原有两级审批', async (t) => {
  const { s, m, a, evidence, promotion } = await prepare(t)
  const { settings } = await a('workspace?page=企业设置')
  await a('settings', { ...settings, routes: { ...settings.routes, 晋升: 'double' } })
  await seek(s, { evidence }, 409)
  const r = await nominate(s, undefined, evidence)
  await decide(m, r.id)
  assert.equal((await promotion(s, r.id)).histories[0].stage, 'manager')
  await decide(a, r.id)
  assert.equal((await promotion(s, r.id)).histories.length, 2)
})
test('并发撤回与提名只能有一个成功，不残留冲突记录', async (t) => {
  const { m, s, db, evidence } = await prepare(t)
  const { id } = await seek(s, { evidence })
  const results = await Promise.all([
    nominate(m, id, evidence, [200, 409]),
    s('promotions/withdraw', { id }, [200, 409]),
  ])
  assert.deepEqual(results.map((x) => x.httpStatus).sort(), [200, 409])
  const retained = results[0].httpStatus === 200 ? 1 : 0
  const { row, resolution } = await view(s, id)
  assert.equal(row.status, retained ? '已提名' : '已撤回')
  assert.equal(resolution.requestId, retained ? results[0].id : null)
  assert.equal(db.one('SELECT count(*) n FROM promotion_nominations WHERE sourceId=?', id).n, retained)
  assert.equal(
    db.one("SELECT count(*) n FROM requests WHERE employeeId='e12' AND reason=?", request.reason).n,
    retained,
  )
})
test('部门改名沿用稳定编号，保留待处理推荐与提名资格', async (t) => {
  const { db, s, m, evidence } = await prepare(t)
  const { id } = await seek(s, { evidence })
  db.run("UPDATE departments SET name='生产一部' WHERE name='生产部'")
  assert.equal(db.byId('employees', 'e12').department, '生产一部')
  const current = await view(m, id)
  assert.equal(current.row.status, '待推荐')
  assert.equal(current.canNominate, true)
  assert.equal(current.row.profile.department, '生产部')
  const r = await nominate(m, id, evidence)
  assert.equal(JSON.parse(db.byId('promotion_nominations', r.id).profile).department, '生产一部')
})
test('推荐详情不出现在工作台、日志、通知、提名选项和其他员工账号，错误编号无法绕过引用核验', async (t) => {
  const { db, s, m, evidence, client } = await prepare(t)
  const reason = '客户验收回执私有附件索引489042'
  const { id } = await seek(s, { reason, evidence })
  const opt = await s('promotions/options')
  assert.deepEqual(opt, { own: id, managerReady: true })
  assert.deepEqual(await m('promotions/options'), { managerReady: false })
  for (const url of ['state', 'workspace?page=晋升管理', 'promotions/inbox', 'promotions/options'])
    assert.equal(JSON.stringify(await m(url)).includes(reason), false)
  for (const table of ['notices', 'logs'])
    assert.equal(JSON.stringify(db.all('SELECT * FROM ' + table)).includes(reason), false)
  const target = db.one(
    "SELECT id FROM employees WHERE department='生产部' AND status<>'离职' AND id NOT IN (SELECT employeeId FROM accounts) AND hireDate<=?",
    request.startDate,
  )
  db.run(
    "INSERT INTO accounts(username,employeeId,role,hash) SELECT 'workmate',?,'staff',hash FROM accounts WHERE username='staff'",
    target.id,
  )
  const other = await client('workmate')
  assert.equal((await inbox(other)).rows.length, 0)
  await view(other, id, 403)
  await view(m, id + '%20', 403)
  await nominate(m, id + ' ', evidence, 400)
  await nominate(m, false, evidence, 400)
  assert.equal((await view(s, id)).row.status, '待推荐')
})
for (const moved of [false, true])
  test(
    '延期晋升批准保留提名快照，到期' + (moved ? '岗位变动须复核' : '按期生效且只写一次履历'),
    async (t) => {
      const { db, s, m, a, evidence, promotion } = await prepare(t)
      const tomorrow = day(request.startDate, 1)
      const prior = db.byId('employees', 'e12')
      const r = await nominate(m, undefined, evidence, undefined, { startDate: tomorrow })
      await decide(a, r.id)
      const record = async () => (await promotion(s, r.id)).nomination
      assert.equal((await record()).actual, undefined)
      assert.equal(db.byId('request_flow', r.id).effect, '待生效')
      assert.equal(db.byId('employees', 'e12').level, prior.level)
      if (moved) db.run("UPDATE employees SET position='现场质检' WHERE id='e12'")
      for (let i = 0; i < 2; i++) applyDue(db, tomorrow + ' 08:00:00')
      const after = await record()
      assert.equal(after.profile.level, prior.level)
      assert.equal(after.profile.startDate, tomorrow)
      assert.equal(db.byId('request_flow', r.id).effect, moved ? '需复核' : '已生效')
      assert.equal(db.byId('employees', 'e12').level, moved ? prior.level : 'P8')
      assert.equal(
        db.one("SELECT count(*) n FROM employee_changes WHERE requestId=? AND action='晋升'", r.id).n,
        moved ? 0 : 1,
      )
      if (moved) assert.equal(after.actual, undefined)
      else assert.equal(after.actual.date, tomorrow)
    },
  )
test('部门主管调离或角色变动后，原通知不能继续访问，接岗提醒只指向仍待办材料', async (t) => {
  const { db, s, m, evidence } = await prepare(t)
  const { id } = await seek(s, { evidence })
  db.run("UPDATE employees SET department='财务部' WHERE id='e11'")
  assert.equal(db.one("SELECT count(*) n FROM notices WHERE title='晋升推荐暂缺主管' AND target=?", id).n, 1)
  await view(m, id, 403)
  db.run("UPDATE employees SET department='生产部' WHERE id='e11'")
  assert.equal(
    db.one(
      "SELECT count(*) n FROM notices WHERE employeeId='e11' AND title='有待接手的晋升推荐' AND target=?",
      id,
    ).n,
    1,
  )
  db.run("UPDATE accounts SET role='staff' WHERE username='manager'")
  await view(m, id, 403)
  db.run("UPDATE accounts SET role='manager' WHERE username='manager'")
  assert.equal(
    db.one(
      "SELECT count(*) n FROM notices WHERE employeeId='e11' AND title='有待接手的晋升推荐' AND target=?",
      id,
    ).n,
    2,
  )
  await s('promotions/withdraw', { id })
  db.run("UPDATE accounts SET disabled=1 WHERE username='manager'")
  db.run("UPDATE accounts SET disabled=0 WHERE username='manager'")
  assert.equal(
    db.one(
      "SELECT count(*) n FROM notices WHERE employeeId='e11' AND title='有待接手的晋升推荐' AND target=?",
      id,
    ).n,
    2,
  )
})
test('调岗后新的初审主管可驳回旧单，但不能追加评审凭据或审批通过', async (t) => {
  const { a, s, m, evidence, db, promotion } = await prepare(t)
  const { settings } = await a('workspace?page=企业设置')
  await a('settings', { ...settings, routes: { ...settings.routes, 晋升: 'double' } })
  const r = await nominate(s, undefined, evidence)
  db.run("UPDATE employees SET department='财务部' WHERE id IN ('e11','e12')")
  assert.ok((await promotion(m, r.id)).nomination.restricted)
  await decide(m, r.id, {}, 409)
  await decide(m, r.id, { approve: false, evidence }, 403)
  await decide(m, r.id, { approve: false, comment: '岗位已更新，请在现部门重提' })
  assert.equal(db.byId('requests', r.id).status, '已驳回')
  assert.equal((await promotion(s, r.id)).histories.length, 0)
})
