import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { day } from '../server/db.js'
async function setup(t) {
  const { roles, db, today } = await fixture(t)
  const { a, m, s } = await roles(),
    start = day(today, 40),
    end = day(start, 3)
  const employeeId = 'e12'
  const e = db.byId('employees', employeeId)
  const board = (client, opts = {}, status) =>
    client('schedule/qualification?' + new URLSearchParams({ start, end, ...opts }), undefined, status)
  const note = (client, r, status) =>
    client(
      'schedule/qualification',
      { start, end, evidence: r.evidence, note: '先调去学习区，安排复审' },
      status,
    )
  const shift = async (n, id, fields = {}) =>
    a.save('attendance', { employeeId, date: day(start, n), shiftId: id, ...fields })
  const cert = (due) =>
    db.run(
      "UPDATE extensions SET due=?,status='有效',version=version+1,payload=? WHERE employeeId='e12' AND app='license' AND title='特种作业资格复审'",
      due,
      JSON.stringify({ detail: '禁止显示原证件号' }),
    )
  const task = () =>
    db.run(
      "UPDATE talent_tasks SET status='已结业',version=version+1 WHERE employeeId='e12' AND courseId='demo-course-0'",
    )
  const plan = { employeeIds: ['e12'], startDate: start, endDate: end, shiftId: 'day' }
  return { a, m, s, e, db, start, end, today, cert, task, board, shift, note, plan }
}
test('夜班考察到次日，休息不计入，课程与证照去重，不带证件号与学习作业', async (t) => {
  const { db, m, s, cert, task, board, start, shift } = await setup(t)
  await shift(0, 'day')
  await shift(1, 'night')
  await shift(2, 'day', { status: '休息' })
  await shift(3, 'day')
  cert(day(start, 1))
  const r = await board(m)
  assert.equal(r.total, 3)
  assert.equal(r.people, 1)
  assert.equal(r.affected, 3)
  assert.equal(r.items.length, 2)
  assert.deepEqual(r.items.find((x) => x.kind === '证照').days, [day(start, 1), day(start, 3)])
  assert.doesNotMatch(JSON.stringify(r), /禁止显示原证件号|学习任务内容|salary|content|criteria/)
  await board(s, {}, 403)
  task()
  assert.equal((await board(m)).affected, 2)
  cert(day(start, 3))
  assert.equal((await board(m)).affected, 0)
  db.run('DELETE FROM talent_requirements')
  assert.equal((await board(m)).unconfigured, 3)
})
test('预检后证照或课程变化使原批量排班和周期令牌失效，其他人员无关改动不阻止提交', async (t) => {
  const { a, m, cert, task, db, start, end, plan } = await setup(t)
  let p = await m('schedule/preview', plan)
  assert.equal(p.eligibility.affected, 4)
  cert(end)
  await m('schedule', { ...plan, previewToken: p.previewToken }, 409)
  const cycle = { ...plan, anchor: start, pattern: ['day'], calendar: false, workShift: null }
  const r = await m('rotation/preview', cycle)
  await m('rotation/commit', { ...cycle, previewToken: r.previewToken }, 400)
  task()
  await m('rotation/commit', { ...cycle, previewToken: r.previewToken, confirmed: true }, 409)
  p = await a('schedule/preview', plan)
  assert.equal(p.eligibility.affected, 0)
  db.run("UPDATE employees SET name='其他员工' WHERE id='e66'")
  assert.equal((await a('schedule', { ...plan, previewToken: p.previewToken })).count, 4)
})
test('同一证据只能跟进一次，变化后显示旧意见供参考，换部门后隔离旧意见和原主管', async (t) => {
  const { db, a, m, s, board, note, start, end, shift } = await setup(t)
  await shift(0, 'day')
  await shift(1, 'day')
  const first = (await board(m)).items[0]
  await note(s, first, 403)
  const replies = await Promise.all([note(m, first, null), note(a, first, null)])
  assert.deepEqual(replies.map((x) => x.status).sort(), [200, 409])
  assert.equal((await board(m)).items[0].note.note, '先调去学习区，安排复审')
  const changed = (await board(m, { start: day(start, 1) })).items[0]
  assert.equal(changed.note, null)
  assert.equal(changed.history.length, 1)
  await shift(2, 'day')
  await note(m, first, 409)
  db.run("UPDATE employees SET department=(SELECT department FROM employees WHERE id='e65') WHERE id='e12'")
  assert.equal((await board(m)).items.length, 0)
  assert.equal((await board(a)).items[0].history.length, 0)
  await board(a, { end: day(start, 62) }, 400)
  await board(m, { start: '2026-88-05' }, 400)
  await board(a, { start: end, end: start }, 400)
})
test('待生效调岗要求生效后再核对，不泄露拟调去向，主管不得复核本人资格', async (t) => {
  const { db, a, m, s, board, start, end, note, shift, task, cert } = await setup(t)
  task()
  cert(end)
  await shift(0, 'early')
  await shift(2, 'day')
  const { id } = await s.submit({
    type: '调岗',
    employeeId: 'e12',
    startDate: day(start, 1),
    targetPosition: '专属方案',
    targetDepartment: '品质部',
    reason: '新事业部筹建',
  })
  await a('decide', { id, approve: true })
  const result = await board(m)
  assert.equal(result.affected, 1)
  assert.equal(result.items[0].kind, '任职')
  assert.doesNotMatch(JSON.stringify(result), /专属方案|新事业部筹建|品质部/)
  db.run(
    "INSERT INTO talent_requirements(id,title,kind,position) SELECT 'unit-check','特岗资格','证照',position FROM employees WHERE id='e11'",
  )
  await shift(0, 'early', { employeeId: 'e11' })
  const own = (await board(m)).items.find((x) => x.employeeId === 'e11')
  await note(m, own, 403)
  await note(a, own)
})
