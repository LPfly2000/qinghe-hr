import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fixture } from './fixture.mjs'
import { connect, day, now } from '../server/db.js'
import { requestList } from '../server/lists.js'

const marker = '验收个人申请'
function sample(db) {
  const date = day(now().slice(0, 10), 22)
  const records = [
    ['legacy-missing', 'e12', undefined],
    ['legacy-empty', 'e12', null],
    ['mine-staff', 'e12', 'e12'],
    ['mine-lead', 'e11', 'e11'],
    ['on-behalf', 'e12', 'e11'],
    ['other-lead', 'e13', 'e11'],
    ['mine-admin', 'e1', 'e1'],
    ['old-admin', 'e1', null],
    ['hr-on-behalf', 'e12', 'e1'],
    ['hr-on-behalf-lead', 'e11', 'e1'],
  ]
  db.transaction(() => {
    for (const [id, employeeId, submitterId] of records) {
      db.put('requests', {
        id,
        employeeId,
        type: '加班',
        startDate: date,
        endDate: date,
        reason: marker + id,
        hours: 1,
        status: '待审批',
        createdAt: date + ' 08:12:00',
      })
      if (submitterId !== undefined)
        db.put('request_flow', {
          id,
          submitterId,
          route: 'either',
          stage: 'either',
          effect: '',
          updatedAt: now(),
        })
    }
  })
}
function mine(db, username, extra = {}) {
  const user = db.one(
    'SELECT a.username,a.role,a.employeeId,e.department FROM accounts a JOIN employees e ON e.id=a.employeeId WHERE a.username=?',
    username,
  )
  return requestList(db, user, { queue: '我发起的', q: marker, ...extra })
}
const ids = (items) => items.map((r) => r.id)
const expected = {
  staff: ['mine-staff', 'legacy-empty', 'legacy-missing'],
  manager: ['other-lead', 'on-behalf', 'mine-lead'],
  admin: ['hr-on-behalf-lead', 'hr-on-behalf', 'old-admin', 'mine-admin'],
}
test('我发起的保留无流程与空发起人，按提交人区分主管代填，同时间翻页不重不漏', async (t) => {
  const f = await fixture(t)
  sample(f.db)
  const { a, m, s } = await f.roles()
  for (const [username, call] of [
    ['staff', s],
    ['manager', m],
    ['admin', a],
  ]) {
    const wanted = expected[username]
    const { items, total } = mine(f.db, username)
    assert.equal(total, wanted.length)
    assert.deepEqual(ids(items), wanted)
    const pages = await Promise.all(
      [1, 2].map((n) =>
        call(
          'mobile/requests?scope=mine&type=' +
            encodeURIComponent('加班') +
            '&status=' +
            encodeURIComponent('待审批') +
            '&pageSize=2&page=' +
            n,
        ),
      ),
    )
    assert.deepEqual(ids(pages.flatMap((r) => r.items)).slice(0, wanted.length), wanted)
    const home = await call('mobile/home')
    assert.deepEqual(ids(home.requests).slice(0, wanted.length), wanted)
    assert.equal(home.counts.pending, mineTotal(f.db, username))
    const serialized = JSON.stringify(home)
    assert.equal(serialized.includes(marker), false)
    assert.ok(!('salary' in home.profile))
  }
  assert.deepEqual(ids(mine(f.db, 'admin', { employeeId: 'e12' }).items), ['hr-on-behalf'])
  assert.equal(mine(f.db, 'manager', { status: '已通过' }).total, 0)
})
function mineTotal(db, username) {
  const user = db.one(
    'SELECT a.username,a.role,a.employeeId,e.department FROM accounts a JOIN employees e ON e.id=a.employeeId WHERE a.username=?',
    username,
  )
  return requestList(db, user, { queue: '我发起的', status: '待审批' }).total
}
test('转部门后保留员工本人历史，原部门主管不能从“我发起的”或手机详情访问原代填记录', async (t) => {
  const { db, roles } = await fixture(t)
  sample(db)
  const { m, s } = await roles()
  assert.ok((await m('mobile/requests?scope=mine')).items.some((r) => r.id === 'on-behalf'))
  const dest = db.byId('employees', 'e1').department
  db.run("UPDATE employees SET department=? WHERE id='e12'", dest)
  assert.deepEqual(ids(mine(db, 'manager').items), ['other-lead', 'mine-lead'])
  assert.equal(
    (await m('mobile/requests?scope=mine')).items.some((r) => r.employeeId === 'e12'),
    false,
  )
  const manager = await m('mobile/home')
  assert.equal(
    [...manager.requests, ...manager.approvals].some((r) => r.employeeId === 'e12'),
    false,
  )
  await m('mobile/request?id=on-behalf', undefined, 403)
  assert.deepEqual(ids((await s('mobile/home')).requests).slice(0, 3), expected.staff)
})
test('申请发起人索引在临时旧库升级后生效，不重写记录且能二次打开', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'qh-mobile-index-'))
  const file = join(dir, 'test.db')
  let db
  try {
    db = connect(file, true)
    sample(db)
    const prior = db.all('SELECT id,submitterId,version FROM request_flow ORDER BY id')
    // Reproduce a database just before migration 48, in this disposable file only.
    db.run('DROP INDEX flow_submitter')
    db.run('DELETE FROM schema_migrations WHERE version>=48')
    db.close()
    db = null
    for (let i = 0; i < 2; i++) {
      db = connect(file, true)
      assert.deepEqual(
        db.all("PRAGMA index_info('flow_submitter')").map((r) => r.name),
        ['submitterId', 'id'],
      )
      assert.equal(db.one('SELECT count(*) n FROM schema_migrations WHERE version=48').n, 1)
      assert.deepEqual(db.all('SELECT id,submitterId,version FROM request_flow ORDER BY id'), prior)
      for (const key of Object.keys(expected)) assert.deepEqual(ids(mine(db, key).items), expected[key])
      db.close()
      db = null
    }
  } finally {
    db?.close()
    await rm(dir, { recursive: true })
  }
})

test('本人标记已读后同账号其他窗口检查到变化，不触发无关用户重读，重复已读无新变化', async (t) => {
  const { db, login, roles } = await fixture(t)
  const { s, m, a } = await roles()
  const other = await login('staff')
  const insert = (employeeId) =>
    db.put('notices', {
      id: 'notice-' + employeeId,
      employeeId,
      kind: 'service',
      target: 'sample',
      title: '隐私回归',
      body: '专属消息' + employeeId,
      createdAt: now(),
    })
  insert('e12')
  insert('e11')
  db.put('notices', {
    id: 'another-personal',
    employeeId: 'e12',
    kind: 'service',
    target: 'sample-2',
    title: '本人另一条未读',
    body: '用于测试全部已读',
    createdAt: now(),
  })
  const counts = async (connection) =>
    Promise.all(['工作台', '消息中心'].map(async (name) => (await connection.page(name)).stats.unread))
  const managerBefore = await counts(m)
  const revision = async (api) => (await api('check?page=' + encodeURIComponent('手机工作台'))).revision
  const start = await Promise.all([s, other, m, a].map(revision))
  const before = await s('mobile/home')
  assert.deepEqual(await counts(other), [before.counts.unread, before.counts.unread])
  assert.ok(before.notices.every((x) => x.body !== '专属消息e11'))
  await s('read', { id: 'notice-e12' })
  const end = await Promise.all([s, other, m, a].map(revision))
  assert.notEqual(end[0], start[0])
  assert.equal(end[0], end[1])
  assert.deepEqual(end.slice(2), start.slice(2))
  const after = await other('mobile/home')
  assert.equal(after.revision, end[0])
  assert.equal(after.counts.unread, before.counts.unread - 1)
  assert.deepEqual(await counts(other), [after.counts.unread, after.counts.unread])
  assert.deepEqual(await counts(s), [after.counts.unread, after.counts.unread])
  await s('read', { id: 'notice-e12' })
  assert.equal(await revision(s), end[0])
  await other('read', { all: true })
  assert.deepEqual(await counts(s), [0, 0])
  assert.equal((await s('mobile/home')).counts.unread, 0)
  assert.deepEqual(await counts(m), managerBefore)
  assert.equal(db.byId('notices', 'notice-e11').seenAt, null)
})

const query = (q) => 'list/notices?' + new URLSearchParams({ q, pageSize: '1' })
function placeholder(item, raw) {
  assert.equal(item.id, raw.id)
  assert.equal(item.kind, 'transferred')
  assert.equal(item.target, '')
  assert.equal(item.title, '原事项已移交')
  assert.equal(item.body, '当前无权查看此事项，如需核对请联系人事。')
  assert.equal(item.createdAt, raw.createdAt)
  assert.equal(item.seenAt, raw.seenAt)
  assert.ok(!JSON.stringify(item).includes(raw.target))
}
test('原主管的历史审批通知按当前范围遮蔽，关键词和条数也不再匹配原文，保留本人和人事可见内容', async (t) => {
  const { db, roles, today } = await fixture(t)
  const { s, m, a } = await roles()
  const startDate = day(today, 34)
  const r = await s.submit({ type: '加班', employeeId: 'e12', reason: '移动交接测试', hours: 2, startDate })
  const raw = db.one("SELECT * FROM notices WHERE employeeId='e11' AND target=? AND kind='requests'", r.id)
  assert.ok(raw)
  const employee = db.byId('employees', 'e12')
  assert.ok(
    raw.title.includes(employee.name) && raw.body.includes(employee.code) && raw.body.includes(startDate),
  )
  const original = (await m(query(raw.title))).items[0]
  assert.equal(original.target, r.id)
  assert.equal(original.kind, 'requests')
  for (const employeeId of ['e1', 'e12']) {
    db.put('notices', { ...raw, id: 'retained-' + employeeId, employeeId })
  }
  db.run("UPDATE employees SET department=? WHERE id='e12'", db.byId('employees', 'e1').department)
  const find = (rows) => rows.find((x) => x.id === raw.id)
  for (const rows of [
    (await m('notices')).items,
    (await m('list/notices')).items,
    (await m('mobile/home')).notices,
    (await m.page('消息中心')).list.items,
  ])
    placeholder(find(rows), raw)
  for (const q of [raw.title, raw.body, employee.code, startDate]) {
    const page = await m(query(q))
    assert.equal(page.total, 0)
    assert.deepEqual(page.items, [])
  }
  const moved = await m(query('原事项已移交'))
  assert.equal(moved.total, 1)
  placeholder(moved.items[0], raw)
  await m('mobile/request?id=' + r.id, undefined, 403)
  await m('message-item?id=' + raw.id, undefined, 404)
  await m('read', { id: raw.id })
  assert.equal((await m(query('原事项已移交') + '&unread=1')).total, 0)
  assert.equal(db.byId('notices', raw.id).title, raw.title)
  for (const [account, owner] of [
    [a, 'e1'],
    [s, 'e12'],
  ]) {
    const keep = (await account('notices')).items.find((n) => n.id === 'retained-' + owner)
    assert.equal(keep.title, raw.title)
    assert.equal(keep.body, raw.body)
    assert.equal(keep.target, r.id)
  }
})
test('原主管的绩效提醒及失去人事授权后的工资提醒不能从历史消息打开，个人通知仍可用', async (t) => {
  const { db, roles } = await fixture(t)
  const { s, m, a } = await roles()
  const pay = db.one("SELECT id FROM payroll WHERE employeeId='e12' AND status='已发布' LIMIT 1")
  const review = db.one("SELECT id FROM reviews WHERE employeeId='e12' LIMIT 1")
  assert.ok(pay && review)
  function add(employeeId, kind, target) {
    const row = {
      id: kind + '-' + employeeId,
      kind,
      employeeId,
      target,
      title: '历史提醒-' + kind,
      body: '核对原记录',
      createdAt: now(),
      seenAt: null,
    }
    db.put('notices', row)
    return row
  }
  const salary = add('e11', 'payroll', pay.id)
  const goal = add('e11', 'reviews', review.id)
  const mine = add('e12', 'payroll', pay.id)
  const hr = add('e1', 'payroll', pay.id)
  assert.equal((await s('message-item?id=' + mine.id)).item.id, pay.id)
  assert.equal((await a('message-item?id=' + hr.id)).item.id, pay.id)
  assert.equal((await m('message-item?id=' + goal.id)).item.id, review.id)
  await m('message-item?id=' + salary.id, undefined, 404)
  await m('message-item?id=' + mine.id, undefined, 404)
  db.run("UPDATE employees SET department=? WHERE id='e12'", db.byId('employees', 'e1').department)
  for (const row of [salary, goal]) {
    placeholder(
      (await m('notices')).items.find((x) => x.id === row.id),
      row,
    )
    await m('message-item?id=' + row.id, undefined, 404)
    assert.equal((await m(query(row.title))).total, 0)
  }
  assert.equal((await s('message-item?id=' + mine.id)).item.id, pay.id)
})

test('培训、报工、业务台账和交接任务按现有职责核验，保留仍有效的跨部门交接指派与本人证照提醒', async (t) => {
  const { db, roles, today } = await fixture(t)
  const { m, s } = await roles()
  const stamp = now()
  const rows = []
  const add = (kind, target, who = 'e11') => {
    const row = {
      id: 'qa-' + kind + '-' + who,
      employeeId: who,
      kind,
      target,
      title: '测试员工相关业务',
      body: '培训与交接测试',
      createdAt: stamp,
      seenAt: null,
    }
    db.put('notices', row)
    return row
  }
  const addExtension = (id, app) => {
    db.put('extensions', {
      id,
      app,
      employeeId: 'e12',
      title: '验收',
      due: today,
      status: '待完成',
      payload: '{}',
      updated: stamp,
      version: 1,
    })
  }
  addExtension('owned', 'onboard')
  addExtension('qc-123', 'piece')
  addExtension('contract', 'contract')
  db.put('task_assignments', { id: 'owned', ownerId: 'e11', assignment: '部门' })
  db.put('talent_tasks', {
    id: 'lesson',
    employeeId: 'e12',
    title: '补检课程',
    content: '培训任务',
    criteria: '验收',
    duration: 1,
    due: today,
    status: '待验收',
    updatedAt: stamp,
  })
  rows.push(add('training', 'lesson'), add('piecework', 'qc-123'), add('lifecycle', 'owned'))
  const own = add('training', 'license:abc', 'e12')
  const denied = add('record', 'contract')
  const personal = add('record', 'contract', 'e12')
  const inbox = async (u = m) => (await u('notices')).items
  const find = (list, r) => list.find((x) => x.id === r.id)
  const before = await inbox()
  for (const r of rows) assert.equal(find(before, r).target, r.target)
  placeholder(find(before, denied), denied)
  db.run("UPDATE employees SET department=? WHERE id='e12'", db.byId('employees', 'e1').department)
  const after = await inbox()
  for (const r of rows.slice(0, 2)) placeholder(find(after, r), r)
  assert.equal(find(after, rows[2]).target, 'owned')
  db.run("UPDATE task_assignments SET ownerId='e1' WHERE id='owned'")
  placeholder(find(await inbox(), rows[2]), rows[2])
  for (const r of [own, personal]) assert.equal(find(await inbox(s), r).target, r.target)
})
