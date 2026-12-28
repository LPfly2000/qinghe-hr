import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../server/index.js'
import { connect, day, now } from '../server/db.js'

async function fixture(t, demo = true) {
  const db = connect(':memory:', demo, 'qa-local-demo-pass')
  const server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  })
  const base = 'http://127.0.0.1:' + server.address().port + '/api/'
  async function client(role) {
    let cookie = '',
      identity = ''
    async function request(path, body, status = 200) {
      const response = await fetch(base + path, {
        method: body ? 'POST' : 'GET',
        headers: { cookie, 'X-QH-Context': identity, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const result = await response.json()
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
      identity = response.headers.get('X-QH-Context') || identity
      if (status === null) return response.status
      assert.equal(response.status, status, path + ' ' + (result.error || ''))
      return result
    }
    if (role)
      await request('login', { username: role, password: demo ? 'Qinghe2026!' : 'qa-local-demo-pass' })
    return Object.assign(request, {
      profile: async (id = 'e12') => (await request('profile?id=' + id)).employee,
      save: (key, row, status) => request('save', { key, row }, status),
      state: () => request('state'),
      pay: (id) => request('payroll/item?id=' + id),
      closing: (month) => request('closing?month=' + month),
      settings: async () => (await request('workspace?page=' + encodeURIComponent('企业设置'))).settings,
    })
  }
  const a = await client('admin'),
    s = demo && (await client('staff')),
    m = demo && (await client('manager'))
  return { a, s, m, client }
}
const today = now().slice(0, 10),
  month = today.slice(0, 7),
  before = day(month + '-01', -1).slice(0, 7),
  future = day(today, 62),
  later = future.slice(0, 7),
  employeeId = 'e12'
const statusOf = async (fn) => {
  try {
    await fn()
    return 200
  } catch (err) {
    if ([400, 403, 409].includes(err.actual)) return err.actual
    throw err
  }
}
const newSlip = (status = '草稿') => ({
  employeeId,
  month: later,
  status,
  base: 8888,
  bonus: 0,
  deduction: 0,
  components: [],
})
async function exit(a) {
  const e = await a.profile()
  return statusOf(() => a.save('employees', { ...e, status: '离职' }))
}
const lock = (a, x) =>
  a('closing', { month: x.month, token: x.token, reason: '已核对月报', acknowledge: true, lock: true })
test('R01 提前备薪后员工离职，离职后月份的草稿必须有办法清理', async (t) => {
  const { a } = await fixture(t)
  const { id } = await a.save('payroll', newSlip())
  if ((await exit(a)) !== 200) return
  const item = (await a.closing(later)).people.find((x) => x.id === employeeId)
  assert.ok(!item?.draft, '离职未来月份仍存在草稿，工资单 ' + id + ' 既不可发布又不能撤销，月结将被其阻塞')
})
test('R02 已发布未来工资单不能与本月离职互相矛盾', async (t) => {
  const { a } = await fixture(t)
  if ((await statusOf(() => a.save('payroll', newSlip('已发布')))) !== 200) return
  if ((await exit(a)) !== 200) return
  const x = await a.closing(later)
  assert.ok(!x.blockers.some((s) => s.includes('在职日期')), '系统允许产生无法更正的离职后已发布工资单')
})
async function grant(a) {
  const body = {
    employeeIds: [employeeId],
    title: '年假',
    detail: '年度分配',
    due: day(today, 100),
    amount: 5,
  }
  const { token } = await a('leave/preview', body)
  await a('leave/grant', { ...body, token })
  return (await a('balances?employeeId=' + employeeId)).balances.find((x) => x.title === '年假').id
}
async function leave(s, date, leaveId) {
  const calendar = await s(
    'leave/calendar?employeeId=' + employeeId + '&startDate=' + date + '&endDate=' + date,
  )
  const { id } = await s.save('requests', {
    employeeId,
    startDate: date,
    endDate: date,
    type: '请假',
    reason: '验收年假',
    leaveId,
    calendarToken: calendar.token,
  })
  return id
}
test('R03 已批的未来年假在离职后不得继续占用额度和考勤', async (t) => {
  const { a, m, s } = await fixture(t)
  const leaveId = await grant(a)
  const id = await leave(s, future, leaveId)
  await m('decide', { id, approve: true })
  if ((await exit(a)) !== 200) return
  const r = (await a('balances?employeeId=' + employeeId)).balances.find((x) => x.id === leaveId)
  const x = await a.closing(later)
  assert.equal(
    r.used,
    0,
    '离职后仍扣年假，未来月份请假天数为 ' + x.people.find((x) => x.id === employeeId)?.leave,
  )
})
test('R04 唯一管理员不能提交本人无人可答复的工资异议并卡死月结', async (t) => {
  const { a } = await fixture(t)
  const id = (await a.state()).payroll.find((r) => r.employeeId === 'e1' && r.month === before)?.id
  assert.ok(id)
  const slip = await a.pay(id)
  const status = await statusOf(() =>
    a('payroll/respond', { id, token: slip.token, action: '有疑问', note: '核对发放额' }),
  )
  if (status !== 200) return
  const after = await a.pay(id)
  const result = await statusOf(() => a('payroll/respond', { id, token: after.token, action: '已确认' }))
  assert.ok(
    result === 200 || !(await a.closing(before)).blockers.some((x) => x.includes('工资单有员工疑问')),
    '异议无法撤回、本人无权答复，月结被锁',
  )
})
test('R05 双人核薪时批量发布草稿，制单和复核回避', async (t) => {
  const { a, client } = await fixture(t)
  await a('manageAccount', { username: 'manager', role: 'admin' })
  const other = await client('manager')
  await a('settings', { ...(await a.settings()), dualPay: true })
  const { id } = await a.save('payroll', { ...newSlip(), employeeId: 'e24', month })
  await a('payroll/preview', { ids: [id] }, 403)
  const preview = await other('payroll/preview', { ids: [id] })
  await other('payroll/publish', { ids: [id], token: preview.token, reason: '金额已核实' })
  assert.equal((await a.pay(id)).published.status, '已发布')
})
const dual = async (a, client) => {
  await a('manageAccount', { username: 'manager', role: 'admin' })
  const b = await client('manager')
  await a('settings', { ...(await a.settings()), dualPay: true })
  return b
}
async function previous(a, employee = employeeId) {
  const p = (await a.state()).payroll.find(
    (r) => r.employeeId === employee && r.month === before && r.status === '已发布',
  )
  assert.ok(p)
  return a.pay(p.id)
}
test('R06 管理员 A 以双人核薪打开更正，B 关闭该制度，A 的提案不能自动变成直接重发', async (t) => {
  const { a, client } = await fixture(t)
  const b = await dual(a, client)
  const x = await previous(a)
  await b('settings', { ...(await b.settings()), dualPay: false })
  const result = await statusOf(() =>
    a('payroll/correct', {
      id: x.slip.id,
      token: x.token,
      row: { ...x.slip, base: x.slip.base + 888 },
      reason: '准备交由另一人复核',
    }),
  )
  const after = await a.pay(x.slip.id)
  assert.equal(
    after.published.total,
    x.published.total,
    '原先要求复核的更正被直接发出，金额变动 ' + (after.published.total - x.published.total),
  )
  assert.ok(result === 409 || after.proposal)
})
test('R07 工资草稿编辑窗口中员工姓名和工号已变化，单张发布必须重新核对', async (t) => {
  const { a, client } = await fixture(t)
  const b = await client('admin')
  const { id } = await a.save('payroll', { ...newSlip(), employeeId: 'e24', month })
  const x = await a.pay(id)
  const e = await b.profile('e24')
  await b.save('employees', { ...e, name: '姓名已更正', code: 'QA-RENUMBERED' })
  const result = await statusOf(() =>
    a.save('payroll', { ...x.slip, employeeVersion: e.version, status: '已发布' }),
  )
  assert.equal(result, 409, '旧窗口仍以原姓名工号确认发布，新单实际显示 ' + (await a.pay(id)).issueName)
})
test('R08 两位管理员并发更新工资草稿，后者不能覆盖第一张草稿', async (t) => {
  const { a, client } = await fixture(t)
  const b = await client('admin')
  const { id } = await a.save('payroll', { ...newSlip(), employeeId: 'e24', month })
  const [x, y] = await Promise.all([a.pay(id), b.pay(id)])
  const codes = await Promise.all([
    statusOf(() => a.save('payroll', { ...x.slip, bonus: 111 })),
    statusOf(() => b.save('payroll', { ...y.slip, bonus: 222 })),
  ])
  assert.deepEqual(codes.sort(), [200, 409])
})
test('R09 草稿发布名单变化后拒绝整批提交，不能只发其中一部分', async (t) => {
  const { a, client } = await fixture(t)
  const b = await client('admin')
  const ids = []
  for (const e of ['e22', 'e23'])
    ids.push((await a.save('payroll', { ...newSlip(), employeeId: e, month })).id)
  const { token } = await a('payroll/preview', { ids })
  await b.save('payroll', { ...(await b.pay(ids[1])).slip, base: 888 })
  await a('payroll/publish', { ids, token, reason: '确认批量发布' }, 409)
  for (const id of ids) assert.equal((await a.pay(id)).slip.status, '草稿')
})
test('R10 主管不可查看下属薪资和假期余额、访问月结、修改配置，离职后旧会话失效', async (t) => {
  const { a, m } = await fixture(t)
  const x = await previous(a)
  await m('payroll/item?id=' + x.slip.id, undefined, 404)
  assert.deepEqual((await m('profile?id=e12')).rates, [])
  await m('balances?employeeId=e12', undefined, 403)
  await m('closing?month=' + before, undefined, 403)
  await m('settings', await a.settings(), 403)
  const old = await a.profile('e11')
  await a.save('employees', { ...old, status: '离职' })
  await m('profile?id=e12', undefined, 401)
})
test('R11 已预览月结但员工又反馈工资疑问，不能覆盖疑问锁定本月', async (t) => {
  const { a, s } = await fixture(t)
  const x = await a.closing(before)
  assert.deepEqual(x.blockers, [])
  const slip = await previous(s)
  await s('payroll/respond', {
    id: slip.slip.id,
    token: slip.token,
    action: '有疑问',
    note: '薪资核算请复核',
  })
  assert.equal(await statusOf(() => lock(a, x)), 409)
  assert.equal((await a.closing(before)).locked, false)
})
test('R12 员工已批准年假和同日 24 小时加班不能同时入账', async (t) => {
  const { a, s, m } = await fixture(t)
  const id = await leave(s, future, await grant(a))
  await m('decide', { id, approve: true })
  const result = await statusOf(async () => {
    const approval = await s.save('requests', {
      employeeId,
      startDate: future,
      type: '加班',
      reason: '全天加班',
      hours: 24,
    })
    await m('decide', { id: approval.id, approve: true })
  })
  const emp = (await a.closing(later)).people.find((x) => x.id === employeeId)
  assert.ok(
    result !== 200 || !(emp.leave && emp.overtime100 === 2400),
    '同人同日工资依据同时记入整日年假与24小时加班',
  )
})
test('R13 两个管理员窗口分别改角色和维护账号，旧表单不能恢复已撤销角色', async (t) => {
  const { a, client } = await fixture(t)
  const b = await client('admin')
  const old = (await b('workspace?page=' + encodeURIComponent('账号管理'))).accounts.find(
    (r) => r.username === 'manager',
  )
  assert.equal(old.role, 'manager')
  await a('manageAccount', { username: old.username, role: 'staff' })
  const status = await statusOf(() => b('manageAccount', { ...old, password: 'Local-Only-QA-731!' }))
  const current = (await a('workspace?page=' + encodeURIComponent('账号管理'))).accounts.find(
    (r) => r.username === old.username,
  )
  assert.equal(current.role, 'staff', '角色被旧的维护窗口意外还原')
  assert.equal(status, 409)
})
test('R14 员工选择年假额度后管理员将其更名为调休，提交时必须重新确认假种', async (t) => {
  const { s, a } = await fixture(t)
  const leaveId = await grant(a)
  const account = (await s('balances')).balances.find((x) => x.id === leaveId)
  const data = await a('record?id=' + leaveId)
  const c = await s('leave/calendar?employeeId=' + employeeId + '&startDate=' + future + '&endDate=' + future)
  await a('record', { ...data.record, title: '调休', detail: '修正额度类型' })
  const result = await statusOf(() =>
    s.save('requests', {
      employeeId,
      leaveId,
      leaveVersion: account.version,
      startDate: future,
      endDate: future,
      type: '请假',
      reason: '年假申请',
      calendarToken: c.token,
    }),
  )
  assert.equal(result, 409, '员工选择年假但单据将按调休提交')
})
test('R15 剩余一天额度两个员工窗口同时申请不同日期，仅一张成功，撤回后额度恢复', async (t) => {
  const { s, a, client } = await fixture(t)
  const second = await client('staff')
  const id = await grant(a)
  const data = await a('record?id=' + id)
  await a('record', { ...data.record, balance: 1, detail: '额度调整' })
  const pair = await Promise.all([
    statusOf(() => leave(s, future, id)),
    statusOf(() => leave(second, day(future, 1), id)),
  ])
  assert.deepEqual(pair.sort(), [200, 409])
  const pending = (await s('balances')).balances.find((x) => x.id === id)
  assert.equal(pending.available, 0)
  const request = (await s.state()).requests.find((x) => x.reason === '验收年假')
  await s('withdraw', { id: request.id, version: request.version })
  assert.equal((await s('balances')).balances.find((x) => x.id === id).available, 1)
})
test('R16 员工和管理员同时操作联系方式，更正通过后旧档案不能覆盖', async (t) => {
  const { a, s } = await fixture(t)
  const e = await a.profile()
  const { id } = await s('service', { action: 'phone', phone: '19900000008', version: e.version })
  await a('service', { action: 'approve', id, version: 1, message: '已核实' })
  await a.save('employees', { ...e, position: '资料更新' }, 409)
  assert.equal((await a.profile()).phone, '19900000008')
})
test('R17 预录未来入职员工入职前调整工资，入职月草稿应采用最后确认工资', async (t) => {
  const { a } = await fixture(t)
  const { id } = await a.save('employees', {
    code: 'QA-NEW',
    name: '预入职验收',
    position: '采购助理',
    hireDate: day(later + '-01', 4),
    salary: 6000,
    department: '生产部',
  })
  const old = await a.profile(id)
  await a.save('employees', { ...old, salary: 7100 })
  const { list } = await a('payroll/drafts?month=' + later)
  const row = list.find((x) => x.id === id)
  assert.equal(row.base, 7100, '档案已调薪到 7100，但入职月批量生成草稿仍带入 6000')
})
test('R18 企业设置并行变更，不能覆盖另一管理员新保存的审批规则', async (t) => {
  const { a, client } = await fixture(t)
  const b = await client('admin')
  const old = await b.settings()
  await a('settings', { ...old, routes: { ...old.routes, 请假: 'double' } })
  await b('settings', { ...old, company: '验收公司' }, 409)
  assert.equal((await b.settings()).routes.请假, 'double')
})
test('R19 员工提交时未启用额度，启用额度后审批仍保留原有制度', async (t) => {
  const { a, s, m } = await fixture(t)
  const old = await a.settings()
  const id = await leave(s, future)
  await a('settings', { ...old, quotaKinds: [...old.quotaKinds, '事假'] })
  await m('decide', { id, approve: true })
  await s.save(
    'requests',
    {
      employeeId,
      reason: '新增事假',
      type: '请假',
      startDate: day(future, 2),
      endDate: day(future, 2),
      leaveKind: '事假',
    },
    409,
  )
})
test('R20 历史月份离职遇到下月已发布工资，应阻止产生无法对账的工资冲突', async (t) => {
  const { a, s } = await fixture(t)
  const earlier = day(before + '-01', -1)
  const { id } = await s.save('requests', {
    employeeId,
    type: '离职',
    reason: '补录历史离职',
    startDate: earlier,
  })
  const code = await statusOf(() => a('decide', { id, approve: true }))
  if (code === 200)
    assert.ok(
      !(await a.closing(before)).blockers.some((x) => x.includes('在职日期')),
      '补录离职成功，已结束月份工资随后永远无法月结',
    )
})
async function staged(a, role = 'admin') {
  const { id } = await a.save('employees', {
    name: '预入职测试',
    department: '生产部',
    position: '助理',
    code: 'QA-STAGED',
    hireDate: future,
    salary: 6800,
  })
  await a('account', { employeeId: id, role, username: 'staged', password: 'QA-Only-Demo-39!' })
  return id
}
test('R21 无其他管理员的空企业，修改本人入职日期到未来不能使全部账号失效', async (t) => {
  const { a } = await fixture(t, false)
  const e = await a.profile('e1')
  const result = await statusOf(() => a.save('employees', { ...e, hireDate: future }))
  assert.equal(await a('state', undefined, null), 200, '唯一管理员被本人修改入职时间锁在系统外')
  assert.notEqual(result, 200)
})
test('R22 预入职管理员不能提前受理或被计入可用管理员', async (t) => {
  const { a, client } = await fixture(t)
  await staged(a)
  const guest = await client(null)
  await guest('login', { username: 'staged', password: 'QA-Only-Demo-39!' }, 401)
  await a('settings', { ...(await a.settings()), dualPay: true }, 409)
  assert.equal((await a('service')).canSubmit, false, '预入职管理员被员工服务当作在职受理人')
})
test('R23 工资作废后重新新建必须返回正确单号，历史可回看，旧确认失效', async (t) => {
  const { a, s } = await fixture(t)
  const old = await previous(a)
  const employee = await previous(s)
  await a('payroll/void', { id: old.slip.id, token: old.token, reason: '误录项目' })
  await s('payroll/item?id=' + old.slip.id, undefined, 404)
  const { id } = await a.save('payroll', { ...newSlip('已发布'), month: before, base: 7800 })
  const after = await a.pay(id)
  assert.ok(after.history.some((x) => x.action.includes('作废')))
  await s('payroll/respond', { token: employee.token, id: employee.slip.id, action: '已确认' }, 409)
})
test('R24 停用、重新启用后旧页面仍不得访问个人资料', async (t) => {
  const { a, s, client } = await fixture(t)
  await a('disable', { username: 'staff', disabled: true })
  await s('service', undefined, 401)
  await a('disable', { username: 'staff', disabled: false })
  await s('service', undefined, 401)
  assert.equal((await (await client('staff'))('service')).employee.id, employeeId)
})
test('R25 调岗前打开申请，调岗后旧主管不能查看或审批', async (t) => {
  const { a, m, s } = await fixture(t)
  const { id } = await s.save('requests', {
    employeeId,
    type: '加班',
    hours: 1,
    reason: '跨部门验证',
    startDate: future,
  })
  const { request } = await m('request?id=' + id)
  const { id: transfer } = await s.save('requests', {
    employeeId,
    type: '调岗',
    targetDepartment: '财务部',
    targetPosition: '专员',
    reason: '部门验证',
    startDate: today,
  })
  await a('decide', { id: transfer, approve: true })
  await m('request?id=' + id, undefined, 403)
  await m('decide', { id, version: request.version, approve: true }, 403)
  await m('profile?id=' + employeeId, undefined, 403)
})
test('R26 月结锁定后仍可反馈工资疑问，但不可作废已发工资、补交加班或新增考勤', async (t) => {
  const { a, s } = await fixture(t)
  const old = await previous(a)
  await lock(a, await a.closing(before))
  await a('payroll/void', { id: old.slip.id, token: old.token, reason: '月结检验' }, 409)
  await a.save(
    'attendance',
    { employeeId, date: before + '-20', shiftId: 'day', inTime: '09:00', outTime: '18:00' },
    409,
  )
  await s.save(
    'requests',
    { type: '加班', employeeId, startDate: before + '-20', reason: '月结检验', hours: 3 },
    409,
  )
  const emp = await previous(s)
  await s('payroll/respond', { id: emp.slip.id, token: emp.token, action: '有疑问', note: '待核实' })
  const after = await a.closing(before)
  assert.ok(after.locked)
  assert.equal(
    after.totals.netFen,
    after.people.reduce((sum, x) => sum + x.netFen, 0),
  )
})
test('R27 预入职管理员不能提前获发可用的员工接口访问权限', async (t) => {
  const { a } = await fixture(t)
  await staged(a)
  const result = await statusOf(() =>
    a('keys', {
      username: 'staged',
      name: '预入职联调',
      expires: day(today, 15),
      scopes: ['employees:read'],
    }),
  )
  assert.notEqual(result, 200, '员工尚未入职但已可发放人员读取权限')
})
test('R28 双人核薪中的第二位管理员不能悄然被停用或降级', async (t) => {
  const { a, client } = await fixture(t)
  await dual(a, client)
  await a('disable', { username: 'manager', disabled: true }, 409)
  await a('manageAccount', { username: 'manager', role: 'staff' }, 409)
})
test('R29 未来草稿作废后可正常离职，原工资不应继续阻塞月结', async (t) => {
  const { a } = await fixture(t)
  const { id } = await a.save('payroll', newSlip())
  assert.equal(await exit(a), 409)
  const x = await a.pay(id)
  await a('payroll/void', { id, reason: '实际提前离职', token: x.token })
  assert.equal(await exit(a), 200)
  const after = await a.closing(later)
  assert.equal(after.totals.draft, 0)
  assert.equal(after.totals.paid, 0)
})
test('R30 预录员工提前入职并调薪后，旧预录工资标准不得覆盖最新金额', async (t) => {
  const { a } = await fixture(t)
  const { id } = await a.save('employees', {
    code: 'QA-ADV',
    name: '入职提前',
    department: '生产部',
    position: '采购',
    hireDate: future,
    salary: 5500,
  })
  const e = await a.profile(id)
  await a.save('employees', { ...e, salary: 7300, hireDate: day(today, 1) })
  const { list } = await a('payroll/drafts?month=' + later)
  assert.equal(list.find((x) => x.id === id).base, 7300, '先修改预入职日期并调薪后，旧生效日又自动回到低工资')
})
