import assert from 'node:assert/strict'
import test from 'node:test'
import { actionCatalog } from '../src/home/model.js'
import {
  catalogMatches,
  appMatches,
  shortcutKeys,
  searchIndex,
  searchWorkspace,
} from '../src/home/discovery.js'
import { permits } from '../shared/pages.js'

const employees = [
  { id: 'a', code: 'A1', name: '李华', department: '综合部', position: '人事' },
  { id: 'm', code: 'M1', name: '陈主管', department: '生产部', position: '主管' },
  { id: 's', code: 'S2', name: '张敏', department: '生产部', position: '技师' },
  { id: 'x', code: 'S20', name: '张敏', department: '综合部', position: '技师' },
]
const pages = [
  '工作台',
  '薪酬管理',
  '业务应用',
  '员工服务',
  '审批中心',
  '考勤管理',
  '人力报表',
  '账号管理',
  '智能助手',
  '员工档案',
  '绩效考核',
  '制度中心',
  '人事材料',
].map((x) => [x, null])
const app = (name, access = 'team', archived = false) => ({
  id: 'custom-' + name,
  name,
  group: '自建应用',
  title: '编号',
  access,
  archived,
  extra: [['amount', '计量单位', 'text']],
})
const customApps = [
  app('技术验证'),
  app('考核机密', 'private'),
  app('旧台账', 'team', true),
  app('餐费补录', 'service'),
]
const lookup = (role = 'admin', drill = false) => {
  const index = { admin: 0, manager: 1, staff: 2 }[role]
  const user = { role, employeeId: employees[index].id, department: employees[index].department }
  // Include deliberately overscoped fixture rows; the client must still not expose them.
  const data = { user, customApps, employees, drill, today: '2028-02-27' }
  const permitted = pages.filter(([page]) => permits(role, page))
  const route = (page, filter) => ({ page, filter })
  const edit = (key, row) => ({ key, row })
  const catalog = actionCatalog(data, permitted, route, edit)
  const source = searchIndex(data, permitted, catalog, route, edit)
  const search = (query, group) => searchWorkspace(source, catalog, { query, group }).results
  const first = (q) => search(q)[0]?.action()
  const forPerson = (query) => searchWorkspace(source, catalog, { query }).personActions || []
  return { catalog, first, search, forPerson }
}
test('员工快捷入口只出现在一位可见员工下，与姓名加事项使用同权限和员工标识', () => {
  const all = ['考勤', '排班', '审批', '绩效', '材料', '工资']
  const admin = lookup(),
    manager = lookup('manager'),
    staff = lookup('staff')
  assert.deepEqual(admin.forPerson('张敏'), [])
  assert.deepEqual(admin.forPerson('S2'), []) // Also matches S20 until further narrowed.
  for (const [actor, query, labels] of [
    [admin, 'S20', all],
    [manager, 'M1', all],
    [manager, 'S2', all.slice(0, 4)],
    [staff, 'S2', all],
    [manager, 'S20', []],
    [staff, 'M1', []],
  ]) {
    const choices = actor.forPerson(query)
    assert.deepEqual(
      choices.map((x) => x.name),
      labels,
    )
    for (const choice of choices) assert.deepEqual(choice.action(), actor.first(query + ' ' + choice.name))
  }
})
test('只显示当前身份的可用入口，未授权、归档应用和助手不出现在任何分组', () => {
  for (const role of ['admin', 'manager', 'staff']) {
    const { catalog, search } = lookup(role)
    const keys = catalog.list.map((x) => x.key)
    assert.equal(keys.length, new Set(keys).size)
    assert.equal(catalog.defaults.length, 8)
    assert.equal(search('旧台账').length, 0)
    assert.equal(search('考核机密').length, role === 'admin' ? 2 : 0)
    assert.equal(search('邀请员工').length, role === 'admin' ? 1 : 0)
    assert.equal(search('经营趋势').length, role === 'staff' ? 0 : 1)
    for (const q of ['资格核对', '排班资格', '班次资格', '证照缺口']) {
      const answers = search(q)
      if (role === 'staff') assert.equal(answers.length, 0)
      else
        assert.deepEqual(answers[0].action(), {
          page: '排班管理',
          filter: { mode: '资格核对', date: '2028-02-27' },
        })
    }
    for (const q of ['登录策略', '同时登录', '空闲退出', '设备上限']) {
      const answers = search(q)
      if (role !== 'admin') assert.equal(answers.length, 0)
      else assert.deepEqual(answers[0].action(), { page: '企业设置', filter: { mode: '登录策略' } })
    }
    assert.equal(search('创建应用').length, role === 'admin' ? 1 : 0)
    assert.ok(!keys.includes('app:custom-旧台账'))
    assert.deepEqual(shortcutKeys(catalog, ['不存在', 'task:请假申请', 'task:请假申请']), ['task:请假申请'])
    assert.deepEqual(shortcutKeys(catalog, ['app:custom-旧台账']), catalog.defaults)
    assert.deepEqual(shortcutKeys(catalog, {}), catalog.defaults)
  }
  assert.equal(lookup('admin', true).search('邀请员工').length, 0)
})
test('同名人员保留工号和部门，姓名或精确工号才能带入筛选', () => {
  const { search, first } = lookup()
  assert.equal(search('张敏 考勤').length, 2)
  assert.equal(search('张敏').length, 2)
  assert.deepEqual(first('生产部 张敏 绩效'), { page: '绩效考核', filter: { employeeId: 's', q: 'S2' } })
  assert.deepEqual(first('工资条，ｓ２０'), { page: '薪酬管理', filter: { employeeId: 'x', q: 'S20' } })
  assert.deepEqual(first('S2的审批'), { page: '审批中心', filter: { employeeId: 's' } })
  assert.deepEqual(first('S2 材料'), { page: '人事材料', filter: { employeeId: 's' } })
  assert.equal(search('张敏 人事材料').length, 2)
  assert.deepEqual(first('S2请假'), { page: '审批中心', filter: { employeeId: 's', type: '请假' } })
  assert.deepEqual(first('S2 合同'), {
    page: '业务应用',
    filter: { app: 'contract', employeeId: 's', q: 'S2' },
  })
  assert.deepEqual(first('s2'), { key: 'employees', row: { id: 's' } })
  assert.equal(first('S 工资条'), undefined)
  assert.equal(first('S200 审批'), undefined)
  assert.equal(search('张敏 考勤', '应用').length, 0)
})
test('人员限定遵守部门和敏感资料边界，主管不得查询下属个人项目', () => {
  const manager = lookup('manager'),
    staff = lookup('staff')
  for (const query of ['S20 审批', '综合部 张敏', '李华', '人事']) {
    assert.equal(manager.search(query, '人员').length, 0)
    assert.equal(staff.search(query, '人员').length, 0)
  }
  for (const type of ['工资', '合同', '材料', '年假余额', '社保', '资产', '计件', '报销', '餐费补录']) {
    assert.equal(manager.first('S2 ' + type), undefined, type)
    assert.equal(manager.first('M1 ' + type)?.filter?.employeeId, 'm', type)
    assert.equal(staff.first('S2 ' + type)?.filter?.employeeId, 's', type)
  }
  for (const type of ['证照', '试用期', '离职交接', '技术验证', '入职任务', '审批', '排班', '考勤', '绩效']) {
    assert.equal(manager.first('S2 ' + type)?.filter?.employeeId, 's', type)
    assert.equal(staff.first('M1 ' + type), undefined, type)
  }
})
test('首页和应用目录使用同一批别名，按关键词命中真实工单及可见自建字段', () => {
  const { first, catalog } = lookup('staff')
  assert.equal(catalogMatches(catalog.list, '换班')[0].name, '调班申请')
  assert.equal(appMatches(customApps[0], '技术 计量单位'), true)
  assert.equal(first('计量单位').page, '业务应用')
  assert.deepEqual(first('工资疑问'), { page: '员工服务', filter: { topic: '工资疑问' } })
  assert.deepEqual(first('在职证明'), { page: '员工服务', filter: { topic: '在职证明' } })
  assert.deepEqual(first('问青禾'), { page: '智能助手', filter: { ask: '' } })
  assert.deepEqual(first('下周排班'), { page: '排班管理', filter: { mode: '周排班', date: '2028-03-05' } })
  assert.deepEqual(first('报销'), { key: 'record', row: { employeeId: 's', app: 'cost' } })
})
test('所有新增办事操作均可按全名打开且只进入获准页面或编辑器', () => {
  const allowed = new Set(['sessions', 'designer', 'leaveGrant'])
  for (const role of ['admin', 'manager', 'staff']) {
    const { catalog, search } = lookup(role)
    for (const item of catalog.list.filter((x) => x.group === '办事')) {
      const hit = search(item.name)[0]
      assert.equal(hit.key, item.key, item.name)
      const result = hit.action()
      assert.ok(result.page ? permits(role, result.page) : allowed.has(result.key), role + ' ' + item.name)
    }
  }
})
