import { addDays, person, summary } from './metrics.js'
import { allApps, isClosed } from './catalog.js'
// Pure, read-only tools. Handlers return evidence and an optional editor target.
// The UI never turns an assistant result directly into a write.
function item(title, evidence, key, row) {
  return { title, evidence, key, row }
}
const admin = (d) => d.user.role === 'admin'
export const agents = [
  {
    name: '合同管家',
    description: '排查已过期和未来 30 天到期的在职合同',
    run(d) {
      return d.employees
        .filter((e) => e.status !== '离职' && (!e.hireDate||e.hireDate<=d.today) && e.contractEnd && e.contractEnd <= addDays(d.today, 30))
        .sort((a, b) => a.contractEnd.localeCompare(b.contractEnd))
        .map((e) =>
          item(
            e.name + ' · ' + e.department,
            e.contractEnd + (e.contractEnd < d.today ? ' 已到期，请核对续签记录' : ' 到期，请确认续签意向'),
            'employees',
            e,
          ),
        )
    },
  },
  {
    name: '考勤核查',
    description: '核对近 30 天缺卡、迟到、早退，排除待审补卡',
    run(d) {
      const pending = new Set(
        d.requests
          .filter((r) => r.status === '待审批' && r.type === '补卡')
          .map((r) => r.employeeId + r.startDate),
      )
      return d.attendance
        .filter(
          (a) =>
            ['迟到', '缺卡', '早退'].includes(a.status) &&
            a.date >= addDays(d.today, -29) &&
            a.date <= d.today &&
            !pending.has(a.employeeId + a.date),
        )
        .map((a) =>
          item(
            person(d, a.employeeId).name + ' · ' + a.status,
            a.date + '　' + (a.inDay?'次日 ':'')+(a.inTime || '未打卡') + ' 至 ' + (a.outDay?'次日 ':'')+(a.outTime || '未打卡') + '，请先核实实际出勤',
            'attendance',
            a,
          ),
        )
    },
  },
  {
    name: '绩效复核',
    description: '核对员工复核申请、周期权重与评分进度',
    run(d) {
      const groups = new Map()
      for (const r of d.reviews) {
        const key = JSON.stringify([r.employeeId, r.period])
        if (!groups.has(key) || r.score == null) groups.set(key, r)
      }
      const appeals = d.reviews
        .filter((r) => r.response === '申请复核')
        .map((r) =>
          item(person(d, r.employeeId).name + ' · ' + r.period, '员工申请复核 · ' + r.reply, 'reviews', r),
        )
      return appeals.concat(
        [...groups.values()].flatMap((r) => {
          const text = summary(d, r.employeeId, r.period)
          return text.endsWith(' 分')
            ? []
            : [
                item(
                  person(d, r.employeeId).name + ' · ' + r.period,
                  text + '，请核对周期目标与反馈',
                  'reviews',
                  r,
                ),
              ]
        }),
      )
    },
  },
  {
    name: '试用期跟进',
    description: '提醒 15 天内试用到期人员。未登记到期日时按入职满 60 天检查',
    run(d) {
      return d.employees
        .filter((e) => e.status === '试用' && (!e.hireDate||e.hireDate<=d.today) && (e.probationEnd?e.probationEnd<=addDays(d.today,15):e.hireDate <= addDays(d.today, -60)))
        .map((e) =>
          item(
            e.name + ' · ' + e.position,
            e.probationEnd?e.probationEnd+(e.probationEnd<d.today?' 试用已到期，请核对转正进度':' 试用到期，请安排面谈'):e.hireDate + ' 入职，60 天为内部提醒阈值，请核实实际约定',
            'employees',
            e,
          ),
        )
    },
  },
  {
    name: '事项提醒',
    description: '按应用规则检查未完结事项，默认提前 7 天提醒',
    run(d) {
      return d.records
        .filter((r) => followUp(d, r))
        .sort((a, b) => a.due.localeCompare(b.due))
        .map((r) =>
          item(
            allApps(d).find((a) => a.id === r.app).name + ' · ' + person(d, r.employeeId).name,
            r.due + '　' + r.status + ' · ' + r.title,
            'record',
            r,
          ),
        )
    },
  },
  {
    name: '资质复审',
    description: '识别 30 天内到期且尚未注销的证照',
    run(d) {
      return d.records
        .filter((r) => r.app === 'license' && r.status !== '已注销' && r.due <= addDays(d.today, 30))
        .map((r) =>
          item(
            person(d, r.employeeId).name + ' · ' + r.title,
            r.due + ' 到期，请核对复审进度与排班资格',
            'record',
            r,
          ),
        )
    },
  },
  {
    name: '审批分拣',
    description: '按提交时间从早到晚整理待审批事项',
    run(d) {
      return d.requests
        .filter((r) => r.status === '待审批')
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((r) =>
          item(
            person(d, r.employeeId).name + ' · ' + r.type,
            r.createdAt + ' 提交 · ' + r.reason,
            'requests',
            r,
          ),
        )
    },
  },
  {
    name: '薪酬核对',
    description: '核对本月未建工资单以及基本工资差异',
    visible: admin,
    run(d) {
      const month = d.today.slice(0, 7)
      const pays = new Map(d.payroll.filter((p) => p.month === month).map((p) => [p.employeeId, p]))
      return d.employees
        .filter((e) => e.status !== '离职' && e.hireDate <= d.today)
        .flatMap((e) => {
          const p = pays.get(e.id)
          return p?.base === e.salary
            ? []
            : [
                item(
                  e.name + ' · ' + month,
                  p ? '基本工资和当前档案不一致，请人工核对' : '未创建工资单，打开时按档案带入基本工资，请核对增减项',
                  'payroll',
                  p || { employeeId: e.id, base: e.salary, month },
                ),
              ]
        })
    },
  },
  {
    name: '档案检查',
    description: '检查在职员工的联系电话、职级和默认班次',
    visible: admin,
    run(d) {
      return d.employees.flatMap((e) => {
        const missing = ['phone', 'level', 'shiftId']
          .map((key, i) => !e[key] && ['联系电话', '职级', '班次'][i])
          .filter(Boolean)
        return missing.length && e.status !== '离职'
          ? [item(e.name + ' · ' + e.code, '待补充 ' + missing.join('、'), 'employees', e)]
          : []
      })
    },
  },
  {
    name: '招聘跟进',
    description: '核对已录用候选人是否有同名同手机的员工档案',
    visible: admin,
    run(d) {
      return d.candidates
        .filter(
          (c) =>
            c.stage === '录用' && !c.employeeId &&
            (!c.phone || !d.employees.some((e) => e.name === c.name && e.phone === c.phone)),
        )
        .map((c) =>
          item(c.name + ' · ' + c.position, '未匹配到档案，建档前请再次核实身份', 'employees', {
            candidateId:c.id,candidateVersion:c.version,hireDate:c.expectedDate||d.today,
            name: c.name,
            department: c.department,
            phone: c.phone,
            position: c.position,
          }),
        )
    },
  },
]
export function followUp(d, r) {
  const def = d.customApps?.find((x) => x.id === r.app)
  return !def?.archived && !isClosed(d, r) && r.due <= addDays(d.today, def?.lead ?? 7)
}
export function availableAgents(data) {
  return agents
    .filter((a) => !a.visible || a.visible(data))
    .concat(
      (data.customApps || [])
        .filter((a) => !a.archived)
        .map((a) => ({
          name: a.name + ' · 跟进',
          description: '查找逾期或 ' + (a.lead ?? 7) + ' 天内到期且未完结的记录',
          run: (d) =>
            d.records
              .filter((r) => r.app === a.id && followUp(d, r))
              .sort((x, y) => x.due.localeCompare(y.due))
              .map((r) =>
                item(
                  person(d, r.employeeId).name + ' · ' + r.title,
                  r.due + '　' + r.status + '　' + (a.tip || '请核对办理进度'),
                  'record',
                  r,
                ),
              ),
        })),
    )
}
