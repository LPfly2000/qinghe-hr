// Regression scenarios against normal application actions, with no persistent user data.
import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createApp } from '../server/index.js'
import { connect, day, now } from '../server/db.js'
import { applyDue } from '../server/flows.js'

async function setup(t) {
  const db = connect(':memory:', true)
  const server = createApp(db).listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    await new Promise((r) => server.close(r))
    db.close()
  })
  const url = 'http://127.0.0.1:' + server.address().port + '/api/'
  const today = now().slice(0, 10)
  const login = async (username, password = 'Qinghe2026!') => {
    let cookie = '',
      context = ''
    async function call(path, body, expected = 200) {
      const response = await fetch(url + path, {
        method: body ? 'POST' : 'GET',
        headers: { cookie, 'content-type': 'application/json', 'x-qh-context': context },
        body: JSON.stringify(body),
      })
      context = response.headers.get('x-qh-context') || context
      cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
      const result = await response.json()
      assert.ok(
        [expected].flat().includes(response.status),
        path + ' ' + response.status + ' ' + (result.error || ''),
      )
      return result
    }
    await call('login', { username, password })
    return Object.assign(call, {
      state: () => call('state'),
      page: (name, status) => call('workspace?page=' + encodeURIComponent(name), undefined, status),
      save: (key, row, status) => call('save', { key, row }, status),
    })
  }
  const a = await login('admin'),
    m = await login('manager')
  const flow = async (client, employeeId, type, extra = {}) => {
    const reason = '入转调离验收·' + type
    await client.save('requests', { employeeId, type, reason, startDate: today, ...extra })
    const all = await a.page('审批中心')
    return all.requests.find((r) => r.employeeId === employeeId && r.reason === reason)
  }
  async function recruit() {
    const row = {
      department: '生产部',
      position: '验收岗位',
      name: '实操新同事',
      stage: '录用',
      note: '招聘专用记录',
    }
    const { id } = await a('recruiting/candidate', row)
    const c = (await a.page('招聘管理')).candidates.find((r) => r.id === id)
    await a.save('employees', {
      candidateId: c.id,
      candidateVersion: c.version,
      code: 'QA-NEW',
      status: '试用',
      supervisorId: 'e11',
      hireDate: today,
      probationEnd: day(today, 60),
      salary: 8200,
      name: row.name,
      department: row.department,
      position: row.position,
    })
    const emp = (await a.page('员工档案')).employees.find((e) => e.code === 'QA-NEW')
    await a('account', {
      employeeId: emp.id,
      username: 'team_new',
      password: 'Testing-qa-123',
      role: 'staff',
    })
    const s = await login('team_new', 'Testing-qa-123')
    return { s, emp }
  }
  return { a, m, today, db, flow, recruit, login, url }
}
test('全周期：录用建档、员工自助、转正、调岗、离职及旧会话', async (t) => {
  const { a, m, today, recruit, flow } = await setup(t)
  const { s, emp } = await recruit()
  const list = await s.page('业务应用')
  assert.equal(list.records.filter((x) => x.app === 'onboard').length, 3)
  assert.ok(!JSON.stringify(list).includes('招聘专用记录'))
  await s.page('招聘管理', 403)
  const r = await flow(s, emp.id, '转正')
  await m('decide', { id: r.id, approve: true }, 403)
  await a('decide', { id: r.id, approve: true })
  assert.equal((await s.page('员工档案')).employees[0].status, '正式')
  const tfr = await flow(s, emp.id, '调岗', { targetDepartment: '财务部', targetPosition: '财务支持' })
  await a('decide', { id: tfr.id, approve: true })
  const main = await s.page('员工档案')
  assert.equal(main.employees[0].department, '财务部')
  assert.equal(main.employees[0].position, '财务支持')
  await m('profile?id=' + emp.id, undefined, 403)
  assert.ok(!(await m.page('业务应用')).records.some((r) => r.employeeId === emp.id))
  const draft = await flow(s, emp.id, '晋升', { targetLevel: 'P4', startDate: day(today, 10) })
  const off = await flow(s, emp.id, '离职')
  await a('decide', { id: off.id, approve: true })
  await s('state', undefined, 401)
  const final = await a('profile?id=' + emp.id)
  assert.equal(final.employee.status, '离职')
  assert.equal(final.employee.exitDate, today)
  assert.equal(final.requests.find((r) => r.id === draft.id).status, '已撤销')
  assert.ok((await a.page('账号管理')).accounts.find((u) => u.employeeId === emp.id).disabled)
  assert.deepEqual(
    final.changes.map((x) => x.action),
    ['离职', '调岗', '转正', '入职建档'],
  )
  await a.save('payroll', {
    employeeId: emp.id,
    month: today.slice(0, 7),
    status: '草稿',
    base: 600,
    bonus: 0,
    deduction: 0,
  })
})
test('跨日生效：转正前档案改变，须转到需复核，不能静默更新新岗位', async (t) => {
  const { a, today, recruit, flow, db } = await setup(t)
  const { s, emp } = await recruit()
  const startDate = day(today, 7)
  const request = await flow(s, emp.id, '转正', { startDate })
  await a('decide', { id: request.id, approve: true })
  const old = await a('profile?id=' + emp.id)
  assert.equal(old.employee.status, '试用')
  assert.equal(old.requests[0].effect, '待生效')
  await a.save('employees', { ...old.employee, position: '另一岗位' })
  applyDue(db, startDate + ' 09:00:00')
  const after = await a('profile?id=' + emp.id)
  assert.equal(after.employee.status, '试用')
  assert.equal(after.requests[0].effect, '需复核')
  await a('cancel', { id: request.id, reason: '岗位变动后重提' })
  assert.equal((await a('profile?id=' + emp.id)).requests[0].status, '已撤销')
})
test('两级审批：同一员工先主管后人事，第一位处理人不可重复审批', async (t) => {
  const { a, m, recruit, flow } = await setup(t)
  const { s, emp } = await recruit()
  const d = await a.page('企业设置')
  await a('settings', {
    company: d.settings.company,
    version: d.settings.version,
    routes: { ...d.settings.routes, 转正: 'double' },
  })
  const r = await flow(s, emp.id, '转正')
  await a('decide', { id: r.id, approve: true }, 403)
  await m('decide', { id: r.id, approve: true })
  assert.equal((await s.state()).employees[0].status, '试用')
  await m('decide', { id: r.id, approve: true }, 403)
  await a('decide', { id: r.id, approve: true })
  assert.equal((await s.state()).employees[0].status, '正式')
})
test('员工离职后不会在智能助手继续提示未办的入职清单', async (t) => {
  const { a, recruit, flow } = await setup(t)
  const { s, emp } = await recruit()
  const r = await flow(s, emp.id, '离职')
  await a('decide', { id: r.id, approve: true })
  const q=new URLSearchParams({agent:'事项提醒',q:emp.code,status:'全部'})
  const results=await a('list/insights?'+q)
  assert.equal(results.items.filter(x=>x.title.includes('入职')).length,0,'仍有离职员工的入职提醒')
  const ledger=await a('list/apps?'+new URLSearchParams({app:'onboard',employeeId:emp.id,due:'未完结'}))
  assert.equal(ledger.total,0,'离职后仍有待办入职任务')
})
test('到期生效任务撤销离职员工原有接口密钥，重新在职后也不得恢复', async (t) => {
  const { a, recruit, flow, url, db, today } = await setup(t)
  const { s, emp } = await recruit()
  const { token } = await a('keys', {
    name: '离职验收',
    username: 'team_new',
    scopes: ['employees:read'],
    expires: day(today, 60),
  })
  const me = async () =>
    (await fetch(url + 'v1/me', { headers: { authorization: 'Bearer ' + token } })).status
  assert.equal(await me(), 200)
  const startDate = day(today, 1)
  const r = await flow(s, emp.id, '离职', { startDate })
  await a('decide', { id: r.id, approve: true })
  assert.equal(await me(), 200)
  applyDue(db, startDate + ' 00:00:00')
  await s('state', undefined, 401)
  assert.equal(await me(), 401)
  const after = await a('profile?id=' + emp.id)
  await a.save('employees', { ...after.employee, status: '正式' })
  await a('disable', { username: 'team_new', disabled: false })
  assert.equal(await me(), 401)
})
test('招聘后已完成的交接保留，未办清单取消，旧页面不能覆盖离职结果', async (t) => {
  const { a, m, recruit, flow } = await setup(t)
  const { s, emp } = await recruit()
  const tasks = (await m.page('业务应用')).records.filter(
    (x) => x.employeeId === emp.id && x.app === 'onboard',
  )
  assert.equal(tasks.length, 3)
  await m('record', { ...tasks[0], status: '已完成' })
  const r = await flow(s, emp.id, '离职')
  await a('decide', { id: r.id, approve: true })
  const team = await m.page('业务应用')
  assert.equal(team.records.find((x) => x.id === tasks[0].id).status, '已完成')
  assert.equal(
    team.records.filter((x) => x.employeeId === emp.id && x.app === 'onboard' && x.status === '已取消')
      .length,
    2,
  )
  await m('record', { ...tasks[1], status: '办理中' }, [400, 409])
})
test('没有可用审批人时不给唯一管理员自己生成无法办结的申请', async (t) => {
  const { a, today } = await setup(t)
  const { user } = await a.state()
  await a.save(
    'requests',
    {
      employeeId: user.employeeId,
      type: '晋升',
      targetLevel: 'M5',
      reason: '无人审批边界',
      startDate: today,
    },
    409,
  )
  assert.equal(
    (await a.page('审批中心')).requests.some((r) => r.reason === '无人审批边界'),
    false,
  )
})
test('同部门无可用初审人时，两级转正不进入无法处理的队列', async (t) => {
  const { a, recruit, today } = await setup(t)
  const { s, emp } = await recruit()
  const { settings } = await a.page('企业设置')
  await a('settings', { ...settings, routes: { ...settings.routes, 转正: 'double' } })
  await a('disable', { username: 'manager', disabled: true })
  await s.save(
    'requests',
    { employeeId: emp.id, type: '转正', reason: '初审缺岗验收', startDate: today },
    409,
  )
})
test('主管在岗但唯一终审人代填时，两级审批也不能进入没人终审的队列', async (t) => {
  const { a, recruit, today } = await setup(t)
  const { emp } = await recruit()
  const { settings } = await a.page('企业设置')
  await a('settings', { ...settings, routes: { ...settings.routes, 转正: 'double' } })
  await a.save(
    'requests',
    { employeeId: emp.id, type: '转正', reason: '终审缺岗验收', startDate: today },
    409,
  )
  assert.ok(!(await a.state()).requests.some((r) => r.reason === '终审缺岗验收'))
})
