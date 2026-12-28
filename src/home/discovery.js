import {
  AlarmClock,
  ArrowLeftRight,
  CalendarCheck,
  CalendarDays,
  ChartNoAxesCombined,
  ClipboardCheck,
  Clock3,
  ContactRound,
  FileClock,
  FilePenLine,
  FolderOpen,
  GraduationCap,
  HandHeart,
  Inbox,
  BookOpenText,
  ListChecks,
  NotebookPen,
  ShieldUser,
  Sparkles,
  TrendingUp,
  UserRoundPlus,
  Wallet,
} from 'lucide-react'
import { canManage } from '../../shared/catalog.js'
import { permits } from '../../shared/pages.js'

// The same vocabulary powers the workspace, the shortcut picker and the app directory.
// Only labels and configured field labels are indexed, never values from individual records.
const appNames = {
  plan: '人员编制 人力预算 用人计划 招人需求',
  onboard: '入职 入职办理 新人入职 新员工入职 入职清单',
  trial: '试用 试用期 转正面谈 试用跟进',
  contract: '合同 劳动合同 签约 续签 合同续期 合同归档',
  handover: '交接 离职交接单 离职办理 交接清单 交接确认',
  learning: '培训 培训台账 培训记录 学习记录',
  license: '证照 证书 资质 资质证书 证件 复审 特种作业证',
  growth: '人才盘点 继任 继任计划 接班人',
  talk: '面谈 一对一 沟通记录 访谈',
  leave: '年假 假期 休假余额 年假余额 调休余额 剩余假期 我的假期 我的年假',
  benefit: '社保 福利 参保 五险一金 公积金',
  piece: '计件 工价 报工 个人报工 计件工资 计件核对',
  asset: '资产 物品 领用 设备领用 资产归还 设备归还',
  request: '服务台 人事服务台账',
  cost: '报销 费用报销单 费用记录 报销记录 差旅费',
  relation: '劳动关系 员工关怀 劳资关系',
}

const alternative = {
  新增员工: '新员工 添加员工 录用入职',
  请假申请: '请假 我要请假 申请请假 休假 休假申请 申请休假 请假单',
  加班申请: '加班 申请加班 延时工作',
  补卡申请: '补卡 忘打卡 忘记打卡 漏打卡 申请补卡',
  报销申请: '报销 我要报销 差旅报销 提交报销 申请报销',
  晋升申请: '申请晋升 提名晋升 晋级 升职 升职申请',
  离职申请: '辞职 辞职申请 申请离职',
  转正申请: '转正 申请转正',
  调岗申请: '调岗 转岗 部门调动 调部门 申请调岗',
  上下班打卡: '上班打卡 下班打卡 打卡 签到 签退',
  月度考勤: '考勤汇总 考勤月报 月度汇总 出勤时长 本月工时 本月出勤',
  考勤异常: '异常考勤 迟到 早退 缺卡',
  个人档案: '我的资料 我的档案 个人信息 个人资料',
  我的绩效: '我的考核 我的评分',
  修改密码: '改密码 修改口令 更改密码',
  新增候选人: '新建候选人 候选人登记 添加简历',
  批量导入: '导入员工 花名册导入 导入档案',
  待我审批: '待审批 审批待办 待我处理',
  我发起的: '我的申请 申请进度 我的申请记录',
  发起申请: '发起审批 提交申请',
  试用提醒: '试用到期 待转正',
  合同提醒: '合同到期 续签提醒',
  考核目标: '考核指标 绩效目标 设定目标',
  工作台: '首页 主页',
  员工档案: '员工列表 员工花名册 通讯录 找人 人事档案',
  组织架构: '组织图 组织树 部门管理',
  消息中心: '通知 消息 未读 通知中心',
  人事材料: '入职材料 人事资料 文件下载 材料归档 证明附件 扫描件 电子档案',
  员工调研: '员工调查 脉搏调研 问卷 反馈 满意度 敬业度',
  制度中心: '规章制度 企业制度 规章 员工手册 签收制度',
  员工服务: '员工自助 自助服务 联系人事',
  业务应用: '全部应用 应用中心 表单 台账',
  智能助手: '全部助手 助手中心 智能体 异常提醒',
  考勤管理: '考勤 打卡记录 出勤 打卡明细 每日明细',
  排班管理: '排班 班表',
  绩效考核: '绩效 考核 目标管理 绩效评分',
  审批中心: '审批 申请记录 审批记录 申请列表 撤回 销假',
  晋升管理: '晋升 晋升记录 晋升审批',
  薪酬管理: '工资 薪酬 薪资 工资单 工资条 工资查询 薪资查询',
  招聘管理: '招聘 招人 职位 面试 简历 候选人 岗位计划',
  人力报表: '报表 人事报表 月报 月度统计',
  账号管理: '权限 人员权限 账号权限 新增账号 用户管理',
  企业设置: '公司设置 审批规则 审批路径 双人核薪',
  档案字段: '自定义字段 扩展字段',
  月结管理: '锁定月份 月结 锁账',
  操作日志: '审计 审计日志 日志',
  开放接口: 'api sdk 密钥 接口管理 接口文档 webhook 集成',
  数据管理: '备份 恢复 数据迁移 清理 存储',
}

const fold = (value) =>
  String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .trim()
const compact = (text) => text.replace(/[\s,，、·]+/g, '')
const split = (text) => text.split(/[\s,，、·]+/).filter(Boolean)
export const appAliases = (a) =>
  [
    a.name,
    a.title,
    a.group,
    appNames[a.id],
    a.id.startsWith('custom-') ? '自建表单 自建应用 自定义表单 自定义应用' : '',
    ...(a.extra || []).map((field) => field[1]),
  ]
    .filter(Boolean)
    .join(' ')

export function appMatches(a, query) {
  const source = fold([appAliases(a), a.detail].join(' '))
  return split(fold(query)).every((word) => source.includes(word))
}

export function serviceCatalog(data, route, edit, offset) {
  const { user, today } = data
  const admin = user.role === 'admin',
    manager = user.role !== 'staff'
  const to = (page, filter) => () => route(page, filter)
  const shifts = (mode, date = today) => to('排班管理', { mode, date })
  const ticket = (topic) => to('员工服务', { topic })
  const current = (tab) => to('员工服务', { tab })
  const rows = [
    [
      '调班申请',
      ArrowLeftRight,
      shifts('调班申请'),
      '换班 换班申请 调班 调休换班 班次互换 对调班次',
      '排班管理',
    ],
    ['本周排班', CalendarDays, shifts('周排班'), '周排班 本周班表 我的班表 我的排班 查看班次', '排班管理'],
    ['下周排班', CalendarDays, shifts('周排班', offset(today, 7)), '下周班表 下星期排班', '排班管理'],
    ['工资疑问', HandHeart, ticket('工资疑问'), '工资异议 工资问题 薪资疑问 咨询工资', '人事工单'],
    ['在职证明', FilePenLine, ticket('在职证明'), '开证明 工作证明 在职证明申请 在职证明样稿', '人事工单'],
    ['资料核对', ContactRound, ticket('资料核对'), '档案更正 个人信息更正 资料变更', '人事工单'],
    ['合同咨询', FileClock, ticket('合同咨询'), '合同问题', '人事工单'],
    ['社保福利咨询', HandHeart, ticket('社保福利'), '社保咨询 福利咨询', '人事工单'],
    ['服务咨询', HandHeart, ticket('其他服务'), '新建工单 提交工单 联系人事 其他服务', '人事工单'],
    ['我的更正', FilePenLine,to('档案字段',{mode:'我的更正'}),'更正档案 资料更正 更正扩展字段 申请更正资料','档案字段'],
    ['我的工单', Inbox, current('我的工单'), '工单 工单进度 我的服务', '员工服务'],
    ['我的工资单', Wallet, current('工资单'), '我的工资条 我的工资 本人工资 工资回执', '员工服务'],
    ['我的待办', ListChecks, current('我的待办'), '我的任务 个人待办', '员工服务'],
    [
      '查制度',
      BookOpenText,
      to('制度中心', { mode: '问答' }),
      '查政策 制度查询 规章查询 制度问答 咨询制度',
      '制度中心',
    ],
    [
      '问青禾',
      Sparkles,
      to('智能助手', { ask: '' }),
      '青禾问答 自然语言 问一问 智能问答 青禾助手',
      '智能助手',
    ],
    ['助手规则', ListChecks, to('智能助手', '助手规则'), '自定义规则 自定义提醒 规则提醒 到期提醒 创建助手', '智能助手'],
    [
      '登录设备',
      ShieldUser,
      () => edit('sessions'),
      '退出其他设备 登录记录 登录会话 登录安全 登录管理',
      '账号安全',
    ],
    ...[
      ['学习任务', '我的学习 学习计划 培训任务 培训计划 参加培训'],
      ['课程库', '课程 课程中心 培训课程'],
      ['成长计划', '个人发展计划 职业发展 成长目标'],
      ['岗位资格', '任职资格 岗位要求 岗位资质'],
      ['证照提醒', '证照到期 证书到期 资质到期'],
      ['学习台账', '学习明细 培训明细'],
    ].map(([name, aliases]) => [name, GraduationCap, to('人才发展', name), aliases, '人才发展']),
    ['与我相关', ClipboardCheck, to('审批中心', '与我相关'), '相关申请 与我相关审批', '审批中心'],
    ['待生效申请', Clock3, to('审批中心', '待生效'), '待生效 异动生效', '审批中心'],
    ...(manager
      ? [
          [
            '考核待评分',
            ChartNoAxesCombined,
            to('绩效考核', '待评分'),
            '待评分 绩效打分 待评目标',
            '绩效考核',
          ],
          [
            '经营趋势',
            TrendingUp,
            to('人力报表', { mode: '经营趋势' }),
            '多期分析 多月对比 人力趋势 经营分析 趋势报表',
            '人力报表',
          ],
          ['需复核申请', AlarmClock, to('审批中心', '需复核'), '需复核 异动复核申请', '审批中心'],
          [
            '资格核对',
            CalendarCheck,
            shifts('资格核对'),
            '班次资格 排班资格 班表资格 班前核对 上岗核对 上岗资格 证照缺口 资格跟进',
            '排班管理',
          ],
          ...['周期排班', '工作日历', '班次设置'].map((name) => [
            name,
            CalendarCheck,
            shifts(name),
            name === '工作日历' ? '节假日 日历' : name === '班次设置' ? '班次管理 班制' : '循环排班 轮班',
            '排班管理',
          ]),
        ]
      : []),
    ...(admin
      ? [
          [
            '自建表单',
            NotebookPen,
            () => edit('designer'),
            '自建应用 创建应用 新建应用 表单设计 自定义应用 自定义表单 新建表单 设计表单',
            '创建应用',
          ],
          [
            '发放假期额度',
            CalendarCheck,
            () => edit('leaveGrant'),
            '批量发放假期额度 年假发放 发放年假 发放调休',
            '假期余额',
          ],
          [
            '登录策略',
            ShieldUser,
            to('企业设置', { mode: '登录策略' }),
            '登录设置 登录限制 设备上限 同时登录 会话限制 自动退出 空闲退出 空闲超时 登录超时',
            '企业设置',
          ],
          ['权限核对', ShieldUser,to('账号管理',{mode:'权限核对'}),'权限复核 账号风险 授权范围 权限清单 核对权限 访问权限','账号管理'],
          ['更正核对', ClipboardCheck,to('档案字段',{mode:'更正核对'}),'档案更正核对 审核员工资料 资料更正审批','档案字段'],
          ['访问核查', FileClock, to('操作日志',{mode:'访问核查'}),'资料访问 访问记录 读取记录 谁查了员工资料 导出记录 导出核查 访问日志', '操作日志'],
          ['人事受理', HandHeart, current('人事受理'), '工单处理 受理工单 人事工单', '员工服务'],
          ['工资变动核对', Wallet, to('薪酬管理', {variance:true}), '明细差异 变动核对 工资核对 同额异项 漏发工资 薪资对比', '薪酬管理'],
          ['薪酬试算', Wallet, to('薪酬管理', {planning:true}), '算薪方案 工资试算 薪资试算 考勤算薪', '薪酬管理'],
          [
            '处理工资疑问',
            Wallet,
            to('薪酬管理', { status: '有疑问' }),
            '待处理工资疑问 工资答复 工资异议处理',
            '薪酬管理',
          ],
          ...(!data.drill
            ? [
                [
                  '邀请员工',
                  UserRoundPlus,
                  to('账号管理', { mode: '邀请员工' }),
                  '账号邀请 邀请 激活码 邀请开通 员工激活',
                  '账号管理',
                ],
              ]
            : []),
        ]
      : []),
  ]
  return rows.map(([name, Icon, action, lookup, hint]) => ({
    group: '办事',
    key: 'service:' + name,
    name,
    Icon,
    action,
    lookup,
    hint,
  }))
}

const labels = { 操作: '快捷操作', 办事: '直接办理', 应用: '业务应用', 助手: '智能助手', 页面: '导航' }
export const discoveryGroups = ['全部', '人员', '办事', '页面', '应用', '助手']

export function catalogMatches(list, query) {
  const input = fold(query)
  const words = split(input),
    text = compact(input)
  if (!text) return list
  const hits = []
  for (const row of list) {
    const title = fold(row.name)
    const aliases = fold(
      [row.lookup, ['操作', '页面'].includes(row.group) ? alternative[row.name] : '']
        .filter(Boolean)
        .join(' '),
    )
    const index = title + ' ' + aliases
    if (!words.every((word) => index.includes(word))) continue
    const rank =
      compact(title) === text
        ? 0
        : split(aliases).includes(text)
          ? 1
          : title.startsWith(text)
            ? 2
            : title.includes(text)
              ? 3
              : 4
    hits.push({ row, rank })
  }
  return hits.sort((a, b) => a.rank - b.rank).map((item) => item.row)
}

export function shortcutKeys(catalog, saved) {
  const valid = new Set(catalog.list.map((x) => x.key))
  const keys = Array.isArray(saved) ? [...new Set(saved)].filter((key) => valid.has(key)).slice(0, 8) : []
  return keys.length ? keys : catalog.defaults
}

// A named task is a read-only route. An explicit, visible name/code must match before a
// filter is built; partial IDs cannot silently pick another employee (e.g. S2 and S20).
function namedTasks(data, catalog, route, edit) {
  const { user, today } = data
  const own = (e) => user.role === 'admin' || e.id === user.employeeId
  const requests = (type) => ({
    label: type + '申请记录',
    names: type + ' ' + type + '记录 ' + type + '申请',
    Icon: ClipboardCheck,
    page: '审批中心',
    filter: (e) => ({ employeeId: e.id, type }),
  })
  const tasks = [
    {
      label: '员工档案',
      names: '档案 个人档案 员工档案 资料 个人资料',
      Icon: ContactRound,
      page: '员工档案',
      open: (e) => edit('employees', { id: e.id }),
    },
    {
      label: '本月考勤',
      shortcut: '考勤',
      names: '考勤 考勤管理 本月考勤 考勤明细 本月出勤 出勤 打卡记录 月度考勤',
      Icon: CalendarCheck,
      page: '考勤管理',
      filter: (e) => ({ mode: '月度汇总', date: today, employeeId: e.id }),
    },
    {
      label: '本周排班',
      shortcut: '排班',
      names: '排班 班表 班次 排班管理 周排班 本周排班',
      Icon: CalendarDays,
      page: '排班管理',
      filter: (e) => ({ mode: '周排班', date: today, employeeId: e.id }),
    },
    {
      label: '审批记录',
      shortcut: '审批',
      names: '审批 审批记录 申请 申请记录 审批中心',
      Icon: ClipboardCheck,
      page: '审批中心',
      filter: (e) => ({ employeeId: e.id }),
    },
    {
      label: '绩效考核',
      shortcut: '绩效',
      names: '绩效 考核 绩效考核 评分 考核成绩 绩效目标',
      Icon: ChartNoAxesCombined,
      page: '绩效考核',
      filter: (e) => ({ q: e.code, employeeId: e.id }),
    },
    {
      label: '人事材料',
      shortcut: '材料',
      names: '材料 人事材料 入职材料 证明附件 归档材料',
      Icon: FolderOpen,
      page: '人事材料',
      allow: own,
      filter: (e) => ({ employeeId: e.id }),
    },
    {
      label: '工资单',
      shortcut: '工资',
      names: '工资 工资条 工资单 薪酬 薪资 薪酬管理',
      Icon: Wallet,
      page: '薪酬管理',
      allow: own,
      filter: (e) => ({ q: e.code, employeeId: e.id }),
    },
    ...['请假', '加班', '补卡', '调岗', '离职', '转正', '晋升'].map(requests),
    ...catalog.list
      .filter((item) => item.app)
      .map(({ app, Icon }) => ({
        label: app.name,
        names: [app.name, appNames[app.id]].filter(Boolean).join(' '),
        Icon,
        page: '业务应用',
        allow: (e) => e.id === user.employeeId || canManage(app, user.role),
        filter: (e) => ({ app: app.id, employeeId: e.id, ...(app.id === 'contract' ? { q: e.code } : {}) }),
      })),
  ]
  return tasks
    .filter((task) => permits(user.role, task.page))
    .map((task) => ({
      ...task,
      terms: [...new Set([compact(fold(task.label)), ...split(fold(task.names))])].filter(
        (t) => t.length >= 2,
      ),
      run: task.open || ((e) => route(task.page, task.filter(e))),
    }))
}

export function searchIndex(data, pages, catalog, route, edit) {
  const { user } = data
  const people = data.employees
    .filter(
      (e) =>
        e.id === user.employeeId ||
        user.role === 'admin' ||
        (user.role === 'manager' && e.department === user.department),
    )
    .map((e) => ({
      employee: { id: e.id, code: e.code, department: e.department, name: e.name },
      name: compact(fold(e.name)),
      code: compact(fold(e.code)),
      department: compact(fold(e.department)),
      searchable: fold([e.name, e.code, e.department, e.position].join(' ')),
    }))
  const nav = pages
    .filter(([name]) => permits(user.role, name))
    .map(([name, Icon]) => ({ group: '页面', key: 'page:' + name, name, Icon, action: () => route(name) }))
  const actions = catalog.list.filter(
    (row) => row.group !== '页面' && !(row.group === '操作' && nav.some((n) => n.name === row.name)),
  )
  const tasks = namedTasks(data, catalog, route, edit)
  const patterns = tasks
    .flatMap((task) => task.terms.map((term) => ({ term, task })))
    .sort((a, b) => b.term.length - a.term.length)
  return { people, items: [...actions, ...nav], patterns, personTasks: tasks.filter((t) => t.shortcut), edit }
}

function actionsForPerson(index, query) {
  const found = new Map()
  let longest = 0
  for (const { task, term } of index.patterns) {
    if (term.length < longest) break
    if (term.length >= query.length) continue
    const name = query.endsWith(term)
      ? query.slice(0, -term.length).replace(/的$/, '')
      : query.startsWith(term)
        ? query.slice(term.length)
        : ''
    if (!name) continue
    const candidates = index.people.filter(
      (p) =>
        name === p.code ||
        name === p.name ||
        name === p.department + p.name ||
        name === p.name + p.code ||
        name === p.code + p.name,
    )
    if (!candidates.length) continue
    longest = term.length
    for (const { employee: e } of candidates) {
      if (task.allow && !task.allow(e)) continue
      const key = task.label + ':' + e.id
      found.set(key, {
        key,
        name: e.name + ' · ' + task.label,
        Icon: task.Icon,
        hint: e.department + ' · ' + e.code,
        action: () => task.run(e),
      })
    }
  }
  return [...found.values()]
}

export function searchWorkspace(index, catalog, { query = '', group = '全部', saved } = {}) {
  const terms = split(fold(query))
  const text = terms.join('')
  const showAll = group === '全部'
  const result = (row) => ({ ...row, hint: row.hint || labels[row.group] })
  if (showAll && !text) {
    const byKey = new Map(catalog.list.map((row) => [row.key, row]))
    return { results: shortcutKeys(catalog, saved).map((key) => result(byKey.get(key))), isDefault: true }
  }
  const candidates = showAll
    ? index.items
    : index.items.filter((row) => row.group === group || (group === '办事' && row.group === '操作'))
  const entries = catalogMatches(candidates, query).map(result)
  const includePeople = showAll || group === '人员'
  const combo = includePeople && text ? actionsForPerson(index, text) : []
  const people = includePeople
    ? index.people.filter((p) => terms.every((term) => p.searchable.includes(term)))
    : []
  if (terms.length) {
    const rank = (p) => (terms.includes(p.code) ? 0 : terms.includes(p.name) ? 1 : 2)
    people.sort((a, b) => rank(a) - rank(b))
  }
  const matched = people.map((p) => p.employee)
  const profiles = matched
    .slice(0, 20)
    .map((e) => ({
      key: 'employee:' + e.id,
      name: e.name,
      Icon: ContactRound,
      hint: e.department + ' · ' + e.code,
      action: () => index.edit('employees', { id: e.id }),
    }))
  const results = [...combo.slice(0, 20), ...entries, ...profiles]
  const person = text && matched.length === 1 && !entries.length && !combo.length ? matched[0] : null
  const personActions = person
    ? index.personTasks
        .filter((task) => !task.allow || task.allow(person))
        .map((task) => ({ name: task.shortcut, label: task.label, action: () => task.run(person) }))
    : []
  return {
    results,
    totalPeople: matched.length + combo.length,
    person,
    personActions,
  }
}
