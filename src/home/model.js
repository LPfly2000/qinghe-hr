import {
  ArrowLeftRight,
  BadgeCheck,
  CalendarArrowUp,
  FileClock,
  ListChecks,
  ReceiptText,
  UserRoundMinus,
  UsersRound,
  CalendarClock,
  CalendarDays,
  ClipboardCheck,
  ChartNoAxesCombined,
  TrendingUp,
  Wallet,
  Plus,
  KeyRound,
  UserRoundPlus,
  Fingerprint,
  Clock3,
  CalendarCheck2,
  ClipboardPen,
  CircleAlert,
  Timer,
  FilePlus2,
  ContactRound,
  Sparkles,
  Blocks,
} from 'lucide-react'
import { allApps, canSee } from '../../shared/catalog.js'
import { appAliases, serviceCatalog } from './discovery.js'
import { availableAgents } from '../agents.js'

export const monthDay = (s) => (s ? s.slice(5, 10).replace('-', '/') : '—')

export function offset(date, delta) {
  const d = new Date(date + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + delta)
  return d.toISOString().slice(0, 10)
}

// The shortcut picker and the command search must use the same permission-checked actions.
export function actionCatalog(data, pages, route, edit, showSetup) {
  const { user } = data
  const admin = user.role === 'admin',
    personal = user.role === 'staff'
  const quick = [
    ...(admin ? [['新增员工', UserRoundPlus, () => edit('employees')]] : []),
    ['请假申请', CalendarDays, () => edit('requests', { type: '请假', employeeId: user.employeeId })],
    ['补卡申请', Clock3, () => edit('requests', { type: '补卡', employeeId: user.employeeId })],
    ['加班申请', Timer, () => edit('requests', { type: '加班', employeeId: user.employeeId })],
    ...(!personal
      ? [
          ['批量排班', CalendarClock, () => edit('schedule')],
          ['考核目标', ClipboardPen, () => edit('reviews')],
        ]
      : [
          ['我的绩效', ChartNoAxesCombined, () => route('绩效考核')],
          ['我的工资', Wallet, () => route('薪酬管理')],
        ]),
    ...(admin ? [['新增候选人', FilePlus2, () => edit('candidates')]] : []),
    ['晋升申请', TrendingUp, () => edit('requests', { type: '晋升' })],
    ...(!admin
      ? [
          ['业务应用', Blocks, () => route('业务应用')],
          ['智能助手', Sparkles, () => route('智能助手')],
        ]
      : []),
  ]
  const taskRows = [
    ...quick,
    ...(admin
      ? [
          ['批量导入', UsersRound, () => edit('import')],
          ['档案检查', ListChecks, () => edit('import', { mode: 'check' })],
        ]
      : []),
    ...(!personal
      ? [
          ['待我审批', ClipboardCheck, () => route('审批中心', '待我审批')],
          ['试用提醒', CalendarClock, () => route('员工档案', '试用提醒')],
          ['合同提醒', FileClock, () => route('员工档案', '合同提醒')],
          ['待入职', CalendarArrowUp, () => route('员工档案', '待入职')],
        ]
      : []),
    ['发起申请', Plus, () => edit('requests')],
    ['我发起的', FileClock, () => route('审批中心', '我发起的')],
    ['报销申请', ReceiptText, () => edit('record', { app: 'cost', employeeId: user.employeeId })],
    ['转正申请', BadgeCheck, () => edit('requests', { type: '转正' })],
    ['调岗申请', ArrowLeftRight, () => edit('requests', { type: '调岗' })],
    ['离职申请', UserRoundMinus, () => edit('requests', { type: '离职' })],
    ['上下班打卡', Fingerprint, () => edit('punch')],
    ['考勤异常', CircleAlert, () => route('考勤管理', '异常')],
    ['月度考勤', CalendarCheck2, () => route('考勤管理', { date: data.today, mode: '月度汇总' })],
    ['个人档案', ContactRound, () => edit('employees', { id: user.employeeId })],
    ['修改密码', KeyRound, () => edit('password')],
  ]
  const defaultNames = new Set(taskRows.map(([name]) => name))
  const list = [
    ...taskRows.map(([name, Icon, action]) => ({ group: '操作', key: 'task:' + name, name, Icon, action })),
    ...serviceCatalog(data, route, edit, offset),
    ...(admin && showSetup
      ? [
          {
            group: '办事',
            key: 'service:企业开通清单',
            name: '企业开通清单',
            Icon: ListChecks,
            lookup: '启用指南 开通指南 新手指南 新手引导 企业初始化 开通企业 首次使用',
            hint: '工作台',
            action: showSetup,
          },
        ]
      : []),
    ...pages
      .filter(([name]) => name !== '工作台' && !defaultNames.has(name))
      .map(([name, Icon]) => ({ group: '页面', key: 'page:' + name, name, Icon, action: () => route(name) })),
    ...allApps(data)
      .filter((a) => !a.archived && canSee(a, data.user.role))
      .map((a) => ({
        group: '应用',
        key: 'app:' + a.id,
        name: a.name,
        app: a,
        lookup: appAliases(a),
        Icon: Blocks,
        action: () => route('业务应用', a.id),
      })),
    ...[
      ...availableAgents({ ...data, customApps: data.customApps?.filter((a) => canSee(a, user.role)) }),
      { name: '异动复核' },
      ...(admin ? [{ name: '工资反馈' }] : []),
    ].map((a) => {
      const custom = data.customApps?.find((x) => a.name === x.name + ' · 跟进')
      return {
        group: '助手',
        key: custom ? 'custom-agent:' + custom.id : 'agent:' + a.name,
        name: a.name,
        Icon: Sparkles,
        action: () => route('智能助手', a.name),
      }
    }),
  ]
  const defaults = list.slice(0, Math.min(quick.length, 8)).map((v) => v.key)
  return { list, defaults }
}

export function buildOverview(data, route, edit) {
  const { user, employees, today } = data
  const personal = user.role === 'staff'
  const active = employees.filter((e) => e.status !== '离职' && e.hireDate <= today)
  const {
    pendingCount: pending,
    reviewCount: todo,
    workCount,
    waiting,
    interviews,
    follow,
    unread,
  } = data.stats
  const summary = personal && data.stats.month ? data.stats.month : data.stats.today
  const probation = active.filter((e) => e.status === '试用').length
  const newHires = active.filter(
    (e) => e.hireDate?.slice(0, 7) === today.slice(0, 7) && e.hireDate <= today,
  ).length
  const threshold = offset(today, 30)
  const expiring = active.filter((e) => e.contractEnd && e.contractEnd <= threshold)
  const probationDue = personal
    ? 0
    : active.filter((e) => e.status === '试用' && (!e.probationEnd || e.probationEnd <= threshold)).length
  const incoming = personal ? 0 : employees.filter((e) => e.status !== '离职' && e.hireDate > today).length
  const { present, scheduled, leave, hours, rate } = summary
  const { anomaly: absent, late, early, missing } = data.stats.today
  const reminders = [
    ...(unread ? [[unread + ' 条消息待阅读', () => route('消息中心')]] : []),
    ...(follow ? [[`${follow} 项业务已逾期或即将到期`, () => route('智能助手', '事项提醒')]] : []),
    ...(todo ? [[`${todo} 项申请等待你审批`, () => route('审批中心', '待我审批')]] : []),
    ...(absent ? [[`今日有 ${absent} 条考勤异常`, () => route('考勤管理', '异常')]] : []),
    ...(incoming ? [[`${incoming} 位员工待入职`, () => route('员工档案', '待入职')]] : []),
    ...(probationDue
      ? [[`${probationDue} 位试用员工需核对转正日期`, () => route('员工档案', '试用提醒')]]
      : []),
    ...(expiring.length
      ? [
          [
            personal
              ? expiring[0].contractEnd < today
                ? '你的合同已到期'
                : '你的合同将在 30 天内到期'
              : `${expiring.length} 份合同已到期或 30 天内到期`,
            () => (expiring.length === 1 ? edit('employees', expiring[0]) : route('员工档案', '合同提醒')),
          ],
        ]
      : []),
    ...(waiting ? [[`${waiting} 项绩效目标待评分`, () => route('绩效考核', '待评分')]] : []),
    ...(interviews ? [[`${interviews} 位候选人进入面试阶段`, () => route('招聘管理', '面试')]] : []),
    ...(personal && pending ? [[`${pending} 项申请等待审批`, () => route('审批中心', '待审批')]] : []),
  ]
  const stats = [
    ...(personal
      ? [
          [
            '本月出勤',
            present,
            '天',
            CalendarCheck2,
            0,
            `应到 ${scheduled} · 请假 ${leave}`,
            '考勤管理',
            { date: today, mode: '月度汇总' },
          ],
          [
            '本月工时',
            hours,
            '小时',
            Clock3,
            1,
            '已记录的出勤工时',
            '考勤管理',
            { date: today, mode: '月度汇总' },
          ],
        ]
      : [
          [
            '在职员工',
            active.length,
            '人',
            UsersRound,
            0,
            `本月入职 ${newHires} · 试用 ${probation}`,
            '员工档案',
            '在职员工',
          ],
          [
            '今日出勤率',
            rate ?? '—',
            rate == null ? '' : '%',
            CalendarCheck2,
            1,
            `实到 ${present} · 应到 ${scheduled}`,
            '考勤管理',
          ],
        ]),
    [
      '今日考勤异常',
      absent,
      personal ? '条' : '人',
      CircleAlert,
      2,
      `迟到 ${late} · 早退 ${early} · 缺卡 ${missing}`,
      '考勤管理',
      '异常',
    ],
    [
      personal ? '待批申请' : '待我审批',
      personal ? pending : todo,
      '项',
      ClipboardCheck,
      3,
      personal ? '我的申请进度' : `考勤 ${workCount} · 人事 ${todo - workCount}`,
      '审批中心',
      personal ? '待审批' : '待我审批',
    ],
  ]
  return { stats, reminders }
}
