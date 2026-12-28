// Repository-only integration test. A temporary server is isolated from all company data.
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { connect, day, now } from '../server/db.js'
import { createApp } from '../server/index.js'
import { QingheClient, QingheError, eventResources, listFilters, syncResources } from './index.js'
const db = connect(':memory:', true)
const server = createApp(db).listen(0, '127.0.0.1')
try {
  await once(server, 'listening')
  const baseUrl = 'http://127.0.0.1:' + server.address().port
  const today = now().slice(0, 10)
  // Only this test setup uses the admin session. The SDK never receives it.
  let cookie = ''
  async function admin(path, body) {
    const response = await fetch(baseUrl + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { cookie, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
    const result = await response.json()
    assert.equal(response.ok, true, path + ' ' + (result.error || ''))
    return result
  }
  await admin('login', { username: 'admin', password: 'Qinghe2026!' })
  const scopes = [
    'events:workflows',
    'attributes:read',
    'employees:read',
    'departments:read',
    'shifts:read',
    'attendance:read',
    'requests:read',
    'requests:write',
    'workflows:read',
    'leaveCalendar:read',
    'requests:withdraw',
    'leaveAccounts:read',
    'attendanceDetails:read',
    'changes:read',
    'apps:read',
    'records:read',
    'reviews:read',
  ]
  const { token } = await admin('keys', {
    name: 'SDK 联调',
    username: 'manager',
    scopes,
    expires: day(today, 2),
  })
  const { keys } = await admin('keys')
  assert.equal(keys.length, 1)
  assert.ok(!JSON.stringify(keys).includes(token))
  const api = new QingheClient({ baseUrl, token })
  const who = await api.me()
  assert.equal(who.role, 'manager')
  assert.equal(who.name, 'SDK 联调')
  const employees = await api.list('employees', { pageSize: 3 })
  assert.equal(employees.data.length, 3)
  assert.ok(employees.total > 3)
  const ids = new Set()
  for await (const row of api.iterate('employees', { pageSize: 10 })) {
    assert.ok(!('phone' in row) && !('salary' in row))
    ids.add(row.id)
  }
  assert.equal(ids.size, employees.total)
  const employeeId = employees.data[0].id
  const attr = await admin('attributes/configure', {
    label: '可外派',
    section: '协作',
    kind: 'boolean',
    required: true,
    visibility: 'department',
    external: true,
  })
  const detail = await admin('attributes?employeeId=' + employeeId)
  await admin('attributes/update', { employeeId, version: detail.version, values: { [attr.id]: false } })
  const attributes = await api.list('attributes', { employeeId })
  assert.equal(attributes.total, 1)
  assert.equal(attributes.data[0].value, false)
  assert.equal(attributes.data[0].kind, 'boolean')
  assert.equal(attributes.data[0].fieldId, attr.id)
  const month = today.slice(0, 7)
  const shifts = await api.list('attendance', { employeeId, month })
  assert.ok(
    shifts.data.length > 0 &&
      shifts.data.every((x) => x.employeeId === employeeId && x.date.startsWith(month)),
  )
  for (const name of ['apps', 'records', 'reviews', 'departments', 'shifts']) {
    const result = await api.list(name)
    assert.ok(result.total > 0, name)
  }
  const statusIs = (expected) => (err) => err instanceof QingheError && err.status === expected
  await assert.rejects(api.list('payroll'), statusIs(403))
  const payload = { type: '加班', employeeId, startDate: today, hours: 1.5, reason: 'SDK 联调' }
  const key = 'demo-unique-001'
  const initial = await api.createRequest(payload, key)
  assert.equal(initial.replayed, false)
  assert.equal(initial.data.status, '待审批')
  const replay = await api.createRequest(payload, key)
  assert.equal(replay.replayed, true)
  assert.deepEqual(replay.data, initial.data)
  await assert.rejects(api.createRequest({ ...payload, hours: 2 }, key), statusIs(409))
  const { data } = await api.list('requests', { employeeId })
  assert.equal(data.filter((x) => x.id === initial.data.id && x.reason === payload.reason).length, 1)
  const flow = (await api.list('workflows', { requestId: initial.data.id })).data[0]
  assert.ok(flow.canWithdraw)
  const action = { id: flow.id, version: flow.version }
  assert.equal((await api.withdraw(action, 'js-withdraw-001')).data.status, '已撤回')
  assert.equal((await api.withdraw(action, 'js-withdraw-001')).replayed, true)
  assert.ok((await api.leavePolicy()).kinds.includes('病假'))
  assert.ok((await api.attendanceFormats()).aliases.code.includes('工号'))
  const period = { employeeId, startDate: '2031-04-01', endDate: '2031-04-02' }
  const calendar = await api.leaveCalendar(period)
  assert.equal(calendar.days, 2)
  const half = {employeeId,startDate:'2031-04-03',endDate:'2031-04-03',leavePart:'last'}
  const trial=await api.leaveCalendar(half)
  assert.equal(trial.days,0.5)
  assert.ok(trial.segment.label.includes('后半班'))
  const filed=await api.createRequest({...half,type:'请假',reason:'JS 半班试算',calendarToken:trial.token},'js-half-001')
  const halfFlow=(await api.list('workflows',{requestId:filed.data.id})).data[0]
  assert.equal(halfFlow.leavePart,'last')
  assert.equal(halfFlow.days,0.5)
  await api.withdraw({id:halfFlow.id,version:halfFlow.version},'js-half-withdraw-001')
  assert.equal(
    (
      await api.createRequest(
        { ...period, calendarToken: calendar.token, type: '请假', reason: 'JS 预览', leaveKind: '病假' },
        'js-preview-001',
      )
    ).data.status,
    '待审批',
  )
  const changes = new Set()
  let cursor
  for await (const page of api.changePages('employees', { pageSize: 12 })) {
    for (const x of page.data) changes.add(x.id)
    cursor = page.nextCursor
  }
  assert.deepEqual(changes, ids)
  assert.deepEqual((await api.changes('employees', { cursor })).data, [])
  const events = await api.events('workflows')
  assert.ok(events.data.length >= 3)
  assert.deepEqual(events, await api.events('workflows'))
  assert.deepEqual(events.data, (await api.events('workflows', { after: 0 })).data)
  assert.equal((await api.ackEvents('workflows', events.receipt)).checkpoint, events.nextAfter)
  assert.equal((await api.events('workflows')).receipt, null)
  await assert.rejects(api.events('payroll'), statusIs(403))
  await assert.rejects(api.events('workflows', { after: 0, recover: true }), RangeError)
  const options = {
    cwd: fileURLToPath(new URL('.', import.meta.url)),
    env: {
      ...process.env,
      QH_BASE_URL: baseUrl,
      QH_TOKEN: token,
      EMPLOYEE: employeeId,
      QH_EMPLOYEE_ID: employeeId,
      QH_START_DATE: '2030-07-01',
      QH_END_DATE: '2030-07-03',
      MONTH: month,
      QH_FILTERS: JSON.stringify(listFilters),
      QH_EVENTS: JSON.stringify(eventResources),
      QH_SYNC: JSON.stringify(syncResources),
    },
    timeout: 30000,
  }
  const run = promisify(execFile)
  assert.ok((await run(process.execPath, ['example.mjs'], options)).stdout.includes('可见员工人数'))
  const python = process.env.PYTHON || 'python3'
  assert.ok((await run(python, ['-B', 'example.py'], options)).stdout.includes('可见员工人数'))
  await run(
    python,
    [
      '-B',
      '-c',
      `
import os
import json
from qinghe import QingheClient, QingheError, EVENT_RESOURCES, _FILTERS, _SYNC
assert json.loads(json.dumps(_FILTERS))==json.loads(os.environ['QH_FILTERS'])
assert list(EVENT_RESOURCES)==json.loads(os.environ['QH_EVENTS'])
assert sorted(_SYNC)==sorted(json.loads(os.environ['QH_SYNC']))
client=QingheClient(os.environ['QH_BASE_URL'],os.environ['QH_TOKEN'])
assert client.me()['role']=='manager'
attrs = list(client.iterate('attributes', employeeId=os.environ['EMPLOYEE']))
assert len(attrs)==1 and attrs[0]['kind']=='boolean' and attrs[0]['value'] is False
period=dict(employeeId=os.environ['EMPLOYEE'],startDate='2031-04-08',endDate='2031-04-09')
calendar=client.leave_calendar(**period)
assert calendar['days']==2 and len(calendar['token'])==64
half=dict(employeeId=os.environ['EMPLOYEE'],startDate='2031-04-13',endDate='2031-04-13',leavePart='first')
trial=client.leave_calendar(**half)
assert trial['days']==0.5 and '前半班' in trial['segment']['label']
receipt=client.create_request(dict(**half,calendarToken=trial['token'],type='请假',reason='Python 半班'),'python-half-001')
assert receipt['data']['status']=='待审批'
assert client.create_request(dict(**period,calendarToken=calendar['token'],type='请假',reason='Python 预览',leaveKind='病假'),'python-003')['data']['status']=='待审批'
assert '年假' in client.leave_policy()['kinds']
assert '工号' in client.attendance_formats()['aliases']['code']
assert len(list(client.iterate('attendanceDetails',month=os.environ['MONTH'],employeeId=os.environ['EMPLOYEE'])))>0
pages=list(client.change_pages('departments',page_size=3))
assert len(pages)==2 and not client.changes('departments',cursor=pages[-1]['nextCursor'])['data']
row=dict(type='加班',hours=1,startDate='2031-02-01',reason='Python SDK',employeeId=os.environ['EMPLOYEE'])
receipt=client.create_request(row,'python-001')
assert not receipt['replayed'] and client.create_request(row,'python-001')['replayed']
flow=client.list('workflows',requestId=receipt['data']['id'])['data'][0]
assert client.withdraw(dict(id=flow['id'],version=flow['version']),'python-002')['data']['status']=='已撤回'
events=client.events('workflows')
assert len(events['data'])>=3 and events==client.events('workflows')
assert client.events('workflows', after=0)['receipt'] is None
assert client.ack_events('workflows',events['receipt'])['checkpoint']==events['nextAfter']
assert not client.events('workflows')['data']
try:
    client.list('payroll')
except QingheError as exc:
    assert exc.status==403
else:
    raise AssertionError('权限未拦截')
`,
    ],
    options,
  )
  await admin('keys/revoke', { id: keys[0].id })
  await assert.rejects(api.me(), statusIs(401))
  console.log(
    'JS、Python SDK 和可运行示例联调通过，已验证事件重试、断点确认、重放、增量、撤回、密钥签发、身份、分页、查询、权限、申请、重放、冲突与撤销。',
  )
} finally {
  await new Promise((resolve) => server.close(resolve))
  db.close()
}
