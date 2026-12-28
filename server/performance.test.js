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
  const save = (u, row, status) => u('save', { key: 'reviews', row }, status)
  const make = (weight, score, goal = '质量目标') =>
    save(m, { employeeId: 'e12', period, weight, score, goal })
  const view = (u, id, status) => u('performance/detail?id=' + id, undefined, status)
  const freeze = (u, id, token, status, locked = true) =>
    u('performance/freeze', { id, token, locked, reason: '本期复盘核对' }, status)
  return { a, m, s, save, view, db, freeze, make, period }
}

test('复核保留原值、异议和修改后反馈，复核中不可覆盖，旧表单不可重复保存', async (t) => {
  const { s, m, a, make, view, save, db } = await fixture(t)
  const { id } = await make(100, null)
  let { row } = await view(s, id)
  await s('self', { id, version: row.version, selfScore: 91, selfNote: '完成交付' })
  await save(m, { ...row, score: 70 }, 409)
  row = (await view(m, id)).row
  await save(m, { ...row, score: 80, goal: '更改原目标' }, 400)
  await save(m, { ...row, score: 80, feedback: '待核对' })
  row = (await view(s, id)).row
  await s('self', { id, version: row.version, response: '申请复核', reply: '补充签收单' })
  row = (await view(s, id)).row
  await s('self', { id, version: row.version, response: '已确认' }, 409)
  await save(m, { ...row }, 400)
  await save(m, { ...row, score: 90, resolution: '签收单已核实' })
  row = (await view(s, id)).row
  assert.equal(row.response, '待重新确认')
  await s('self', { id, version: row.version, response: '已确认', reply: '确认结论' })
  const { events } = await view(a, id)
  const original = events.find((e) => e.action === '复核处理')
  assert.equal(original.before.score, 80)
  assert.equal(original.before.reply, '补充签收单')
  assert.equal(original.after.score, 90)
  assert.equal(original.note, '签收单已核实')
  assert.equal(events[0].after.reply, '确认结论')
  assert.equal(events.length, 6)
  assert.throws(() => db.run("UPDATE review_events SET note='改写'"), /不可更改/)
  assert.throws(() => db.run('DELETE FROM review_events'), /不可删除/)
})
test('按员工和周期冻结，权重、待评分、在途复核与重确认逐项校验，解冻后旧版本失效', async (t) => {
  const { s, m, a, make, view, save, freeze, db, period } = await fixture(t)
  const { id } = await make(50, 90, '交付')
  const cycle = async () => (await view(a, id)).cycle
  await freeze(a, id, (await cycle()).token, 409)
  const quality = (await make(30, null, '质量')).id
  await make(20, 85, '协作')
  await freeze(a, id, (await cycle()).token, 409)
  await save(m, { ...(await view(m, quality)).row, score: 80 })
  const c = await cycle()
  assert.equal(c.total, '86.0')
  await freeze(m, id, c.token, 403)
  let current = (await view(s, quality)).row
  await s('self', { id: quality, version: current.version, response: '申请复核', reply: '质量抽检已达标' })
  await freeze(a, id, c.token, 409)
  await freeze(a, id, (await cycle()).token, 409)
  current = (await view(m, quality)).row
  await save(m, { ...current, score: 90 })
  assert.equal((await cycle()).total, '89.0')
  await freeze(a, id, (await cycle()).token, 409)
  current = (await view(s, quality)).row
  await s('self', { id: quality, version: current.version, response: '已确认' })
  const ready = await cycle()
  await freeze(a, id, ready.token)
  await freeze(a, id, ready.token, 409)
  const locked = await cycle()
  assert(locked.locked)
  const old = (await view(s, id)).row
  await save(a, { ...old, score: 0 }, 409)
  await s('self', { id, version: old.version, response: '已确认' }, 409)
  assert.throws(() => db.run('UPDATE reviews SET score=0 WHERE id=?', id), /冻结/)
  assert.throws(() => db.run('DELETE FROM reviews WHERE id=?', id), /冻结/)
  await save(m, { employeeId: 'e13', period, weight: 100, goal: '其他员工', score: 0 })
  await save(m, { employeeId: 'e12', period: period + '2', weight: 100, goal: '另一周期', score: 0 })
  await freeze(a, id, locked.token, 200, false)
  await save(m, { ...old, score: 90 }, 409)
  const details = await view(s, quality)
  assert.equal(details.events.find((x) => x.action === '冻结结果').after.total, '89.0')
  assert.equal(details.cycle.locked, false)
})
test('冻结不阻断成长任务；限本人反馈、主管验收；退回后保留前次证据', async (t) => {
  const { a, m, s, view, make, freeze } = await fixture(t)
  const { id } = await make(100, 90)
  await freeze(a, id, (await view(a, id)).cycle.token)
  const path = 'performance/task'
  const body = { id, version: 1, action: '安排跟进', plan: '复盘三笔工单', due: day(now().slice(0, 10), 7) }
  await s(path, body, 403)
  await m(path, { ...body, due: '2026-02-31' }, 400)
  await m(path, body)
  await m(path, body, 409)
  const {
    tasks: [task],
  } = await view(s, id)
  const reply = { id, taskId: task.id, version: 1, action: '提交反馈', evidence: '已复盘两笔' }
  await m(path, reply, 403)
  await s(path, reply)
  await s(path, reply, 409)
  const back = { id, taskId: task.id, version: 2, action: '退回补充', comment: '还少一笔' }
  await s(path, back, 403)
  await m(path, back)
  await s(path, { ...reply, version: 3, evidence: '三笔已完成' })
  await m(path, { ...back, version: 4, action: '验收通过', comment: '复盘记录齐全' })
  const done = await view(s, id)
  assert.equal(done.tasks[0].status, '已完成')
  assert(done.events.some((x) => x.after.evidence === '已复盘两笔'))
  assert.equal(done.cycle.total, '90.0')
})
test('跨部门及换岗后历史不可读，周期概览遵循用户权限，保留原评分亦可完成复核', async (t) => {
  const { a, m, s, view, make, freeze, save, db, period } = await fixture(t)
  const { id } = await make(100, 0)
  await s('self', { id, version: 1, response: '申请复核', reply: '复核零分' })
  await save(m, { ...(await view(m, id)).row, resolution: '保留原分，已面谈' })
  await s('self', { id, version: (await view(s, id)).row.version, response: '已确认' })
  await freeze(a, id, (await view(a, id)).cycle.token)
  const second = await save(a, { employeeId: 'e2', goal: '他人目标', weight: 100, period, score: 87 })
  await view(s, second.id, 403)
  await view(m, second.id, 403)
  const path = 'performance/overview?a=' + encodeURIComponent(period)
  assert.equal((await m(path)).locks.length, 1)
  db.run("UPDATE employees SET department='财务部' WHERE id='e12'")
  await view(m, id, 403)
  assert.equal((await m(path)).locks.length, 0)
  assert.equal((await s(path)).locks.length, 1)
  assert.equal((await view(s, id)).cycle.total, '0.0')
})

test('不允许管理者给自己评分或冻结，但自评仍可用；历史周期显示待处理数', async (t) => {
  const { a, m, s, save, view, freeze, make, db, period } = await fixture(t)
  const own = { employeeId: 'e1', period, weight: 100, goal: '独立目标' }
  await save(a, own, 403)
  db.put('reviews', { ...own, id: 'mine', score: null, feedback: '' })
  await a('self', { id: 'mine', version: 1, selfScore: 91, selfNote: '说明' })
  const ownView = await view(a, 'mine')
  assert.equal(ownView.row.selfScore, 91)
  await save(a, { ...ownView.row, score: 90 }, 403)
  await freeze(a, 'mine', ownView.cycle.token, 403)
  const { id } = await make(100, 70)
  await save(m, { id, score: 90 }, 409)
  await s('self', { id, version: 1, response: '申请复核', reply: '核实原始材料' })
  const { attention } = await m('performance/overview?a=old')
  assert.deepEqual(attention, [{ period, appeals: 1, tasks: 0 }])
})
