import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { connect, day, now } from './db.js'
import { createApp } from './index.js'
const today = () => now().slice(0, 10)
async function setup(t) {
  const db = connect(':memory:', true),
    server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  })
  const root = 'http://127.0.0.1:' + server.address().port + '/api/'
  async function login(username) {
    let cookie = ''
    const call = async (path, body, status = 200) => {
      const r = await fetch(
        root + (path.includes('.') ? path.slice(1) : 'talent' + (path ? '/' + path : '')),
        {
          method: body ? 'POST' : 'GET',
          headers: { cookie, 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
      )
      cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie
      const data = await r.json()
      assert.equal(r.status, status, path + ' · ' + JSON.stringify(data.error))
      return data
    }
    await call('.login', { username, password: 'Qinghe2026!' })
    return call
  }
  const [admin, manager, staff] = await Promise.all(['admin', 'manager', 'staff'].map(login))
  const due = day(today(), 12)
  return { db, admin, manager, staff, due }
}
const course = { title: '作业标准', duration: 2, content: '核对当班记录。', criteria: '提交一份模拟记录' }
test('分派前核对账号、岗位和范围，重试不重复，课程修改不会覆盖学习任务', async (t) => {
  const { admin, manager, staff, db, due } = await setup(t)
  await staff('course', course, 403)
  await manager('course', course, 403)
  await admin('course', { ...course, duration: 1.2 }, 400)
  const { id } = await admin('course', course)
  const batch = { courseId: id, due, employeeIds: ['e12', 'e13'] }
  await staff('preview', batch, 403)
  await manager('preview', { ...batch, employeeIds: ['e1'] }, 403)
  await manager('preview', { ...batch, employeeIds: ['e12', 'e12'] }, 400)
  const preview = await manager('preview', batch)
  assert.deepEqual(preview.employeeIds, ['e12'])
  assert.deepEqual(preview.skipped, [{ employeeId: 'e13', reason: '账号未启用' }])
  await manager('assign', { ...batch, token: preview.token, due: today() }, 409)
  db.run("UPDATE employees SET position='装配班长' WHERE id='e12'")
  await manager('assign', { ...batch, token: preview.token }, 409)
  const payload = { ...batch, token: (await manager('preview', batch)).token }
  const assigned = await manager('assign', payload)
  assert.equal(assigned.count, 1)
  await manager('assign', payload, 409)
  assert.ok((await manager('preview', batch)).skipped.some((x) => x.reason === '已有未结束任务'))
  await admin('course', { id, version: 1, ...course, content: '调整后内容' })
  await admin('course', { id, version: 1, archived: true }, 409)
  await admin('course', { id, version: 2, archived: true })
  await manager('preview', batch, 409)
  const task = (await staff('task?id=' + assigned.tasks[0])).task
  assert.equal(task.content, course.content)
  assert.ok(!(await staff('')).courses.some((x) => x.id === id))
  assert.equal(
    db.one('SELECT COUNT(*) AS n FROM notices WHERE kind=? AND target=?', 'training', task.id).n,
    1,
  )
})
test('学员本人回执、主管退回、重新提交、独立验收及岗位达标，禁止覆盖历史', async (t) => {
  const { db, manager, staff, admin, due } = await setup(t)
  const { tasks } = await staff('')
  const task = tasks.find((x) => x.status === '待学习')
  const id = task.id
  const action = (client, version, action, status = 200) =>
    client('action', { id, version, action, note: '已阅读并附模拟回执', due }, status)
  await action(manager, 1, '开始学习', 403)
  await action(staff, 1, '提交成果', 409)
  await action(staff, 1, '开始学习')
  await action(staff, 1, '提交成果', 409)
  await action(staff, 2, '提交成果')
  await action(staff, 3, '验收通过', 403)
  await action(manager, 3, '退回补训')
  await action(manager, 4, '验收通过', 409)
  await action(staff, 4, '提交成果')
  await action(admin, 5, '验收通过')
  await action(manager, 6, '退回补训', 409)
  const detail = await staff('task?id=' + id)
  assert.equal(detail.task.status, '已结业')
  assert.equal(detail.events.length, 6)
  assert.equal(detail.events[3].action, '退回补训')
  assert.ok((await staff('')).matrix.some((x) => x.recordId === id && x.met))
  assert.throws(() => db.run("UPDATE talent_events SET note='改写' WHERE taskId=?", id), /不可修改/)
  assert.throws(() => db.run('DELETE FROM talent_events WHERE taskId=?', id), /不可删除/)
  const batch = { courseId: task.courseId, employeeIds: ['e12'], due }
  assert.equal((await manager('preview', batch)).skipped[0].reason, '已结业')
  assert.deepEqual((await manager('preview', { ...batch, repeat: true })).employeeIds, ['e12'])
})
test('个人成长目标与绩效隔离，调岗改变可见范围，员工不得给他人设目标或自验', async (t) => {
  const { db, manager, staff, admin, due } = await setup(t)
  const target = { employeeId: 'e12', title: '交接改进', content: '每周复盘', criteria: '两份记录', due }
  await staff('goal', { ...target, employeeId: 'e11' }, 403)
  await manager('goal', { ...target, employeeId: 'e1' }, 403)
  await admin('goal', { ...target, employeeId: 'e1' }, 409)
  const { id } = await staff('goal', target)
  await staff('goal', target, 409)
  await staff('action', { id, version: 1, action: '提交成果', note: '成果一' })
  const seen = await manager('task?id=' + id)
  assert.equal(seen.task.courseId, null)
  await staff('action', { id, version: 2, action: '验收通过', note: '自验' }, 403)
  db.run("UPDATE employees SET department='研发部' WHERE id='e12'")
  await manager('task?id=' + id, undefined, 403)
  await manager('action', { id, version: 2, action: '验收通过', note: '调岗后无权验收' }, 403)
  assert.ok(!(await manager('')).tasks.some((x) => x.id === id))
  await admin('action', { id, version: 2, action: '取消任务', note: '目标变化' })
  assert.equal((await staff('task?id=' + id)).task.status, '已取消')
  assert.equal(db.one('SELECT COUNT(*) AS n FROM review_tasks WHERE id=?', id).n, 0)
})
test('证照复审边界、历史台账隔离、自记拦截和岗位要求维护', async (t) => {
  const { db, manager, staff, admin, due } = await setup(t)
  const record = { app: 'license', title: '示例资格', employeeId: 'e12', status: '有效', due }
  await manager('.record', { ...record, employeeId: 'e11' }, 403)
  await admin('.record', { ...record, employeeId: 'e1' }, 403)
  await staff('.record', record, 403)
  const rule = { position: db.byId('employees', 'e12').position, kind: '证照', title: record.title }
  await manager('requirement', rule, 403)
  const { id } = await admin('requirement', rule)
  await admin('requirement', rule, 409)
  const result = async () => (await staff('')).matrix.find((x) => x.requirementId === id)
  assert.equal((await result()).status, '缺证')
  await manager('.record', { ...record, due: day(today(), 30) })
  const r = await result()
  assert.ok(r.met && r.status === '待复审')
  const reminder = { id: r.recordId, version: 1 }
  await staff('remind', reminder, 403)
  await manager('remind', { ...reminder, version: 99 }, 409)
  assert.equal((await manager('remind', reminder)).sent, true)
  assert.equal((await admin('remind', reminder)).sent, false)
  assert.equal((await manager('')).licenses.find((x) => x.id === r.recordId).reminded, true)
  assert.equal(
    db.one("SELECT COUNT(*) n FROM notices WHERE employeeId='e12' AND target=?", 'license:' + r.recordId).n,
    1,
  )
  await manager('.record', { ...record, id: r.recordId, version: 1, due: day(today(), -1) })
  assert.equal((await result()).status, '复审逾期')
  assert.equal((await result()).met, false)
  await admin('requirement', { id, version: 1, remove: true })
  assert.equal(await result(), undefined)
  const learning = {
    app: 'learning',
    title: '班组交接与异常报告',
    employeeId: 'e12',
    status: '已结业',
    due,
    duration: 3,
  }
  await manager('.record', learning)
  const data = await staff('')
  assert.ok(data.legacy.some((x) => x.title === learning.title))
  assert.ok(
    !data.matrix.find((x) => x.recordId === data.tasks.find((t) => t.title === learning.title).id).met,
  )
  await admin('course', { id: 'demo-course-0', version: 1, archived: true }, 409)
})
