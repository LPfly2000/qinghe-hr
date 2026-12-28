import { test } from 'node:test'
import assert from 'node:assert/strict'
import { availableAgents } from '../src/agents.js'
import { summary } from '../src/shared.js'
const data = {
  today: '2026-12-27',
  user: { role: 'staff' },
  reviews: [],
  employees: [{ id: '1', name: '测试', contractEnd: '2027-01-26', status: '正式' }],
  attendance: [],
  records: [],
  customApps: [],
  requests: [],
}
const run = (name, d) =>
  availableAgents(d)
    .find((a) => a.name === name)
    .run(d)
test('助手遵守角色可见性、合同边界和补卡去重', () => {
  const d = { ...data, attendance: [{ date: data.today, employeeId: '1', status: '缺卡' }] }
  assert.equal(availableAgents(d).length, 7)
  assert.equal(availableAgents({ ...d, user: { role: 'admin' } }).length, 10)
  assert.equal(run('合同管家', d).length, 1)
  assert.equal(run('考勤核查', d).length, 1)
  assert.equal(
    run('考勤核查', {
      ...d,
      requests: [{ type: '补卡', status: '待审批', startDate: d.today, employeeId: '1' }],
    }).length,
    0,
  )
})
test('绩效权重、零分、未评分和员工复核', () => {
  const reviews = [50, 30, 20].map((weight, i) => ({
    weight,
    score: [90, 80, 85][i],
    period: '月',
    employeeId: '1',
  }))
  const d = { ...data, reviews }
  assert.equal(summary(d, '1', '月'), '86.0 分')
  assert.equal(run('绩效复核', d).length, 0)
  assert.equal(summary({ ...d, reviews: reviews.map((r) => ({ ...r, score: 0 })) }, '1', '月'), '0.0 分')
  assert.equal(run('绩效复核', { ...d, reviews: reviews.map((r) => ({ ...r, score: null })) }).length, 1)
  assert.equal(
    run('绩效复核', { ...d, reviews: [{ ...reviews[0], response: '申请复核' }, ...reviews.slice(1)] }).length,
    1,
  )
})
test('自建应用的提前量、完结和归档从提醒中移除记录', () => {
  const a = { id: 'custom-one', stages: ['待领', '已领'], lead: 2, name: '工装' }
  const d = {
    ...data,
    customApps: [a],
    records: ['2026-12-29', '2026-12-30'].map((due) => ({ app: a.id, due, status: '待领', employeeId: '1' })),
  }
  assert.equal(run('工装 · 跟进', d).length, 1)
  assert.equal(run('事项提醒', d).length, 1)
  assert.equal(run('事项提醒', { ...d, records: d.records.map((r) => ({ ...r, status: '已领' })) }).length, 0)
  assert.equal(run('事项提醒', { ...d, customApps: [{ ...a, archived: true }] }).length, 0)
})
