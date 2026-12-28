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
      if (Array.isArray(status)) {
        assert.ok(status.includes(result.status), path + ' ' + result.status + ' ' + (data.error || ''))
        return { ...data, httpStatus: result.status }
      }
      assert.equal(result.status, status, path + ' ' + (data.error || ''))
      return data
    }
  }
  const [a, m, s] = await Promise.all(['admin', 'manager', 'staff'].map(client))
  const view = (r, u = a, status) => u('assets/detail?id=' + r.id, undefined, status)
  const issue = (extra = {}, u = a, status) => u('assets/issue', { ...base, ...extra }, status)
  const act = (type, r, data = {}, u = a, status) =>
    u('assets/' + type, { id: r.id, version: r.version, ...data }, status)
  const list = (query = {}, u = a, status) =>
    u('list/assets?' + new URLSearchParams(query), undefined, status)
  return { db, a, m, s, client, view, issue, act, list }
}
const today = now().slice(0, 10),
  due = day(today, 60)
const base = {
  employeeId: 'e12',
  assetNo: 'IT-524',
  title: '便携采集终端',
  due,
  category: '办公设备',
  location: '备料间',
  detail: '含充电器',
}
const target = { employeeId: 'e11', due, location: '仓库 B 区', note: '当面移交' }
const back = { location: '行政仓', note: '已核对实物' }
const old = { app: 'asset', title: '传统工具套装', employeeId: 'e12', status: '领用中', due }
const next = ({ id, version }) => ({ id, version })
const hire = (a, hireDate = today) =>
  a('save', {
    key: 'employees',
    row: {
      code: 'ATS-81',
      department: '生产部',
      hireDate,
      name: '测试领用员工',
      position: '技工',
      salary: 6000,
    },
  })
test('编号归一，重复提交和两个窗口同号发放仅能有一人成功', async (t) => {
  const { a, client, issue, list, db } = await fixture(t)
  const b = await client('admin')
  const outcomes = await Promise.all([
    issue({}, a, [200, 409]),
    issue({ assetNo: ' ＩＴ－ ５２４ ', employeeId: 'e11' }, b, [200, 409]),
  ])
  assert.deepEqual(outcomes.map((x) => x.httpStatus).sort(), [200, 409])
  const rows = await list({ q: 'it-524' })
  assert.equal(rows.total, 1)
  assert.equal(rows.items[0].assetNo, base.assetNo)
  assert.equal(rows.summary.pending, 1)
  assert.equal(db.one('SELECT COUNT(*) n FROM asset_events').n, 1)
  await issue({ assetNo: 'it–524' }, a, 409)
  await issue({ assetNo: '? 不合规' }, a, 400)
  await issue({ due: day(today, -1) }, a, 409)
  await issue({ due: '2026-02-30' }, a, 400)
})
test('签收仅本人有效；签收、转交、收回、再次发放全程按版本与当前领用单办理', async (t) => {
  const { a, m, s, issue, act, view, list, db } = await fixture(t)
  const first = await issue()
  await act('receive', first, { confirmed: true }, m, 404)
  await act('receive', first, { confirmed: true }, a, 403)
  await act('receive', first, { confirmed: false }, s, 400)
  await act('receive', first, { confirmed: true, employeeId: 'e11' }, s, 400)
  const signed = await act('receive', first, { confirmed: true }, s)
  await act('receive', signed, { confirmed: true }, s, 409)
  await act('transfer', first, target, a, 409)
  await act('transfer', signed, { ...target, employeeId: base.employeeId }, a, 409)
  const moved = await act('transfer', signed, target)
  assert.notEqual(moved.id, first.id)
  assert.equal((await view(first)).item.status, '已转交')
  assert.equal((await view(moved)).item.confirmedAt, null)
  const nextOwner = await act('receive', moved, { confirmed: true }, m)
  const returned = await act('return', nextOwner, back)
  const again = await act('reissue', returned, { employeeId: 'e12', due, location: '新车间' })
  await act('reissue', returned, target, a, 409)
  const newest = await view(again)
  assert.equal(newest.item.assetNo, base.assetNo)
  assert.equal(newest.item.confirmedAt, null)
  assert.equal(newest.item.detail, '')
  assert.deepEqual(
    newest.events.map((x) => x.action),
    ['再次发放', '收回入库', '本人签收', '转入领用', '转出结清', '本人签收', '首次发放'],
  )
  assert.equal((await list({ q: base.assetNo })).total, 1)
  assert.equal((await list({ q: base.assetNo, scope: 'history' })).total, 3)
  assert.equal(db.all('PRAGMA foreign_key_check').length, 0)
})
test('已转交原使用人、接收人及主管无法读取他人领用、办理备注、后续去向或工资', async (t) => {
  const { a, m, s, issue, act, view, list } = await fixture(t)
  const first = await issue({ note: '仅管理人留存' })
  const moved = await act('transfer', first, { ...target, detail: '后续领用说明' })
  await view(moved, s, 404)
  await view(first, m, 404)
  const prior = await view(first, s),
    fresh = await view(moved, m)
  assert.equal(prior.events.length, 2)
  assert.equal(fresh.events.length, 1)
  assert.equal(fresh.item.detail, '后续领用说明')
  for (const u of [s, m]) {
    const { items } = await list({ q: base.assetNo }, u)
    assert.equal(items.length, 1)
    const visible = JSON.stringify([items, await view(items[0], u)])
    for (const field of ['salary', 'latestId', 'holder', 'actor', 'note', '仅管理人留存', '当面移交'])
      assert.ok(!visible.includes(field))
    await u('assets/export', {}, 403)
    await issue({}, u, 403)
    await act('transfer', items[0], target, u, 403)
  }
  assert.ok(!JSON.stringify(prior).includes(target.location))
  assert.equal((await list({ employeeId: 'e12' }, m)).total, 0)
  assert.equal((await list({ employeeId: 'e11' }, s)).total, 0)
  assert.ok(!(await list({ q: '后续领用说明' }, s)).total)
  assert.equal((await a('assets/export', { scope: 'history', q: base.assetNo })).total, 2)
})
test('新员工预留不可提前签收、转交或占用同号；取消预留后可以重新发放', async (t) => {
  const { a, issue, act, list } = await fixture(t)
  const { id: employeeId } = await hire(a, day(today, 5))
  await issue({ employeeId }, a, 409)
  await issue({ employeeId, due: today, status: '待发放' }, a, 409)
  const r = await issue({ employeeId, status: '待发放' })
  await issue({}, a, 409)
  await act('transfer', r, target, a, 409)
  await act('release', r, { due, location: base.location }, a, 409)
  const stock = await act('cancel', r, back)
  assert.equal(stock.status, '已取消')
  assert.equal((await list({ focus: 'stock' })).total, 1)
  const next = await act('reissue', stock, { ...target, status: '待发放' })
  const released = await act('release', next, { due, location: target.location })
  assert.equal(released.status, '领用中')
  assert.equal((await list({ focus: 'stock' })).total, 0)
})
test('调整需写明原因，提醒每日一次，报损保留永久占用编号', async (t) => {
  const { a, s, issue, act, list, view } = await fixture(t)
  const r = await issue()
  const patch = { due: day(today, 3), location: '组装间' }
  await act('adjust', r, patch, a, 400)
  const changed = await act('adjust', r, { ...patch, note: '工序调整' })
  assert.equal((await list({ due: '本周', q: '组装间' })).total, 1)
  assert.equal((await view(changed)).item.due, patch.due)
  const ping = await act('remind', changed)
  await act('remind', ping, {}, a, 409)
  const signed = await act('receive', ping, { confirmed: true }, s)
  await act('loss', signed, {}, a, 400)
  const lost = await act('loss', signed, { note: '已核实损坏，报损留档' })
  await act('reissue', lost, target, a, 409)
  await act('return', lost, back, a, 409)
  await issue({}, a, 409)
  assert.equal((await list({ status: '已报损' })).total, 1)
  assert.equal((await list({ focus: 'stock' })).total, 0)
})
test('转交失败整笔回滚，原记录、流转历史、最新去向都不变', async (t) => {
  const { a, issue, act, view, list, db } = await fixture(t)
  const row = await issue()
  const before = await view(row)
  const count = () => db.one('SELECT COUNT(*) n FROM app_events').n
  const oldCount = count()
  await act('transfer', row, { ...target, due: day(today, -3) }, a, 409)
  assert.deepEqual(await view(row), before)
  assert.equal(count(), oldCount)
  assert.equal((await list({ q: base.assetNo })).items[0].employeeId, 'e12')
  assert.throws(() => db.run("UPDATE asset_events SET action='更改' WHERE recordId=?", row.id))
  assert.throws(() => db.run('DELETE FROM asset_events WHERE recordId=?', row.id))
})
test('旧台账明确缺号，管理员核实后再签收；拒绝从旧接口重复编号或覆盖状态', async (t) => {
  const { a, s, act, view, list, issue } = await fixture(t)
  const demo = (await list({ q: 'IT-012' })).items[0]
  assert.equal(demo.assetNo, null)
  await issue({ assetNo: 'it-012' }, a, 409)
  const r = await a('record', old)
  await a('record', { ...old, employeeId: 'e13' }, 409)
  await act('receive', r, { confirmed: true }, s, 409)
  await act('transfer', r, target, a, 409)
  await act('bind', r, { assetNo: 'TT-78', category: '生产工具', location: '工位 1' }, a, 400)
  const bound = await act('bind', r, {
    assetNo: 'TT-78',
    category: '生产工具',
    location: '工位 1',
    note: '现场盘点',
  })
  const item = await view(bound)
  assert.equal(item.item.issuedAt, null)
  assert.equal(item.events.at(-1).action, '无编号登记 · 领用中')
  await a('record', { ...old, ...next(bound), status: '已归还' }, 409)
  await a('record', { ...old, title: '工具 · TT-78' }, 409)
  await a('record', { app: 'asset', ...base, assetNo: 'tt-78' }, 409)
  await a('record', { ...old, title: '其他', code: 'TT-78' }, 400)
  const receipt = await act('receive', bound, { confirmed: true }, s)
  assert.ok((await view(receipt)).item.confirmedAt)
})
test('未补号的旧记录也可核销，不允许跨员工修改，不能把历史记录重开', async (t) => {
  const { a, s, act, list } = await fixture(t)
  const r = await a('record', old)
  await a('record', { ...old, ...next(r), employeeId: 'e13' }, 403)
  await s('record', { ...old, ...next(r), status: '已归还' }, 403)
  const item = (await list({ q: old.title })).items[0]
  assert.equal(item.status, '领用中')
  const closed = await act('return', r, back)
  await a('record', { ...old, ...next(closed) }, 409)
})
test('交接核验完成后再发放会重开验收，转交后新持有人继续受交接检查', async (t) => {
  const { a, issue, act } = await fixture(t)
  async function handover(employeeId) {
    const draft = await a('lifecycle/template?app=handover')
    const { employee } = await a('profile?id=' + employeeId)
    const result = await a('lifecycle/launch', {
      ...draft,
      anchor: day(today, 7),
      app: 'handover',
      employeeId,
      employeeVersion: employee.version,
    })
    const items = await Promise.all(result.ids.map((id) => a('lifecycle/item?id=' + id)))
    return items.find((x) => x.gate === 'asset')
  }
  const refresh = (r) => a('lifecycle/item?id=' + r.id)
  const pass = (r, code) =>
    a('lifecycle/act', { ...next(r), action: '线下核验', note: '线下实物已经核验' }, code)
  const x = await handover('e12'),
    y = await handover('e11')
  await pass(x)
  await pass(y)
  const reserve = await issue({ status: '待发放' })
  assert.equal((await refresh(x)).status, '已结清')
  const r = await act('release', reserve, { due, location: base.location })
  const blocked = await refresh(x)
  assert.equal(blocked.status, '待交接')
  assert.equal(blocked.assetCount, 1)
  await pass(blocked, 409)
  const moved = await act('transfer', r, target)
  assert.equal((await refresh(x)).assetCount, 0)
  await pass(await refresh(x))
  assert.equal((await refresh(y)).assetCount, 1)
  await pass(await refresh(y), 409)
  await act('return', moved, back)
  await pass(await refresh(y))
})
test('新发放后不能把入职推迟至发放之后；预留尚未交付不拦截合理改期', async (t) => {
  const { a, issue } = await fixture(t)
  const { id: employeeId } = await hire(a)
  async function move(when, code) {
    const { employee } = await a('profile?id=' + employeeId)
    await a('save', { key: 'employees', row: { ...employee, hireDate: when } }, code)
  }
  await issue({ employeeId, status: '待发放' })
  await move(day(today, 1))
  await move(today)
  await issue({ assetNo: 'ABC-2', employeeId })
  await move(day(today, 1), 409)
})
test('不能把离职日补至实际发放日前；正式离职后仍可核验收回', async (t) => {
  const { a, issue, act, list, client } = await fixture(t)
  await a('manageAccount', { username: 'manager', role: 'admin' })
  const b = await client('manager')
  const { id: employeeId } = await hire(a, day(today, -10))
  const { employee } = await a('profile?id=' + employeeId)
  const r = await issue({ employeeId })
  const request = await a('save', {
    key: 'requests',
    row: { employeeId, type: '离职', startDate: day(today, -3), reason: '核对交接日期' },
  })
  const rejected = await b('decide', { id: request.id, approve: true, comment: '核对越界日期' }, 409)
  assert.match(rejected.error, /资产/)
  await b('decide', { id: request.id, approve: false, comment: '重申请离职日期' })
  await a('save', { key: 'employees', row: { ...employee, status: '离职' } })
  assert.equal((await list({ focus: 'departed' })).total, 1)
  await issue({ employeeId, assetNo: 'GO-2' }, a, 409)
  await act('return', r, back)
  assert.equal((await list({ focus: 'departed' })).total, 0)
})
test('旧接口关闭原领用和编号创建均有记录，不允许以其他应用 ID 更改资产', async (t) => {
  const { a, view, list } = await fixture(t)
  const r = await a('record', old)
  const result = await a('record', { ...old, ...next(r), status: '已归还' })
  assert.equal(result.status, '已归还')
  const numbered = await a('record', { ...base, app: 'asset' })
  assert.equal((await view(numbered)).item.assetNo, base.assetNo)
  const [unrelated] = (await a('list/apps?app=learning')).items
  await a('record', { ...old, ...next(unrelated) }, 403)
  assert.equal((await list({ q: base.assetNo })).total, 1)
})
test('历史分页保留编号链，切换当前单后查看侧最新去向不引用旧地址', async (t) => {
  const { a, issue, act, list } = await fixture(t)
  let r = await issue()
  for (let i = 1; i < 23; i++) {
    r = await act('adjust', r, { due, location: '工位 ' + i, note: '盘点调整 ' + i })
  }
  const first = await a('assets/detail?id=' + r.id)
  const next = await a('assets/detail?id=' + r.id + '&page=2')
  assert.equal(first.events.length, 20)
  assert.equal(next.events.length, 3)
  assert.equal(first.events[0].version, 23)
  assert.equal(next.events.at(-1).action, '首次发放')
  assert.equal((await list({ q: '工位 22' })).items[0].id, r.id)
  assert.equal((await list({ q: '工位 1' })).total, 0)
})
test('批量提醒只发给可联系的领用人，已经签收导致整批作废，重复提交不多发', async (t) => {
  const { a, m, s, client, issue, act, view } = await fixture(t)
  const first = await issue()
  const second = await issue({ assetNo: 'A-002', employeeId: 'e11' })
  await issue({ assetNo: 'A-003', employeeId: (await hire(a)).id })
  const filters = { focus: 'pending', scope: 'current' }
  const route = 'assets/reminders'
  const path = route + '?' + new URLSearchParams(filters)
  await m(path, undefined, 403)
  await s(route, { filters, confirmed: true }, 403)
  const initial = await a(path)
  assert.equal(initial.count, 2)
  assert.equal(initial.people, 2)
  assert.equal(initial.entries.filter((r) => r.reason === '无可用账号').length, 1)
  const send = (who, token, code) => who(route, { filters, confirmed: true, token }, code)
  await act('receive', first, { confirmed: true }, s)
  await send(a, initial.token, 409)
  assert.equal((await view(second)).item.lastReminded, null)
  const updated = await a(path)
  assert.equal(updated.count, 1)
  const b = await client('admin')
  const outcomes = await Promise.all([a, b].map((u) => send(u, updated.token, [200, 409])))
  assert.deepEqual(outcomes.map((x) => x.httpStatus).sort(), [200, 409])
  assert.equal((await a(path)).count, 0)
  assert.equal((await view(second)).events.filter((x) => x.action === '提醒签收').length, 1)
})
test('逾期筛选按日期切换，已归还及预留不算逾期未还，重新登录可提醒原已签收人', async (t) => {
  const { a, s, issue, act, client } = await fixture(t)
  const first = await issue({ due: today })
  await act('receive', first, { confirmed: true }, s)
  const other = await issue({ due: today, assetNo: 'A-002' })
  await act('return', other, back)
  await issue({ due: today, assetNo: 'A-003', status: '待发放' })
  assert.equal((await a('list/assets?focus=overdue')).total, 0)
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() + 86400000 })
  const nextDay = await client('admin')
  const overdue = await nextDay('list/assets?focus=overdue')
  assert.equal(overdue.total, 1)
  assert.equal(overdue.items[0].assetNo, base.assetNo)
  const snapshot = await nextDay('assets/reminders?focus=overdue')
  assert.equal(snapshot.entries[0].action, '提醒归还')
  await nextDay('assets/reminders', { filters: { focus: 'overdue' }, token: snapshot.token, confirmed: true })
  assert.equal((await nextDay('assets/reminders?focus=overdue')).count, 0)
})
test('补号后保留管理员核实的标准名称，原台账中的人名备注不会带进新领用单', async (t) => {
  const { a, m, act, view } = await fixture(t)
  const legacy = await a('record', { ...old, title: '从 QH0012 回收设备', detail: '早期领用细节' })
  const checked = await act('bind', legacy, {
    assetNo: 'R-101',
    title: '扫码工具',
    location: '装配台',
    category: '生产工具',
    note: '核对纸质台账',
  })
  const moved = await act('transfer', checked, target)
  const mine = await view(moved, m)
  assert.equal(mine.item.title, '扫码工具')
  assert.ok(!JSON.stringify(mine).includes('QH0012'))
  assert.ok(!JSON.stringify(mine).includes('早期领用细节'))
  assert.ok((await view(moved)).events.some((x) => x.note.includes('从 QH0012 回收设备')))
})
test('领用人资料变动使旧发放、转交表单失效，原资产保持可用', async (t) => {
  const { a, issue, act, view } = await fixture(t)
  const { employee } = await a('profile?id=e11')
  const first = await issue()
  await a('save', { key: 'employees', row: { ...employee, position: '调度专员' } })
  await issue({ assetNo: 'Q-2', employeeId: 'e11', employeeVersion: employee.version }, a, 409)
  await act('transfer', first, { ...target, employeeVersion: employee.version }, a, 409)
  assert.equal((await view(first)).item.status, '领用中')
  assert.equal((await view(first)).events.length, 1)
})
test('跨 25 页的 501 件工具能准确筛选和导出，批量提醒超上限先缩小范围', async (t) => {
  const { a, issue, list } = await fixture(t)
  const active = (await a('state')).employees.filter((x) => x.hireDate <= today && x.status !== '离职')
  assert.ok(active.length > 1)
  for (let i = 1; i <= 501; i++) {
    await issue({
      employeeId: active[i % active.length].id,
      assetNo: 'SCALE-' + String(i).padStart(4, '0'),
      title: '装配工具',
      category: '生产工具',
    })
  }
  const end = await list({ page: 26, q: 'SCALE-' })
  assert.equal(end.pageSize, 20)
  assert.equal(end.total, 501)
  assert.equal(end.items.length, 1)
  const result = await a('assets/export', { q: 'SCALE-' })
  assert.equal(new Set(result.items.map((x) => x.assetNo)).size, 501)
  await a('assets/reminders?focus=pending&q=SCALE-', undefined, 409)
  const preview = await a('assets/reminders?focus=pending&q=SCALE-00')
  assert.equal(preview.entries.length, 99)
  assert.equal((await list({ q: 'scale-0501' })).total, 1)
})
test('离职后未发放的预留不占用交接件数，管理员可定位后取消，恢复库存', async (t) => {
  const { a, issue, act, list } = await fixture(t)
  const { id: employeeId } = await hire(a)
  const r = await issue({ employeeId, status: '待发放' })
  const { employee } = await a('profile?id=' + employeeId)
  await a('save', { key: 'employees', row: { ...employee, status: '离职' } })
  const reservations = await list({ focus: 'unreleased' })
  assert.equal(reservations.items[0].id, r.id)
  assert.equal(reservations.summary.departed, 0)
  await act('release', r, { due, location: '备件室' }, a, 409)
  await act('cancel', r, back)
  assert.equal((await list({ focus: 'unreleased' })).total, 0)
  assert.equal((await list({ focus: 'stock', q: r.id })).items[0].id, r.id)
})
