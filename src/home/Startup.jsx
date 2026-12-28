import React, { useState } from 'react'
import { createPortal } from 'react-dom'
import {
  BookOpen,
  CalendarClock,
  ChevronRight,
  ChevronUp,
  ListChecks,
  Network,
  Settings2,
  ShieldUser,
  UsersRound,
} from 'lucide-react'
import { Modal } from '../ui'
import { monthDay, offset } from './model'

// Direct actions only. The guide never modifies company data or records artificial completion flags.
function setupPlan(data, go, open) {
  const { today, settings, employees } = data
  const {
    active,
    activeAccounts,
    activeScheduled,
    activeAdmins,
    activeManagers,
    eligibleInvites,
    pendingInvites,
    departments,
  } = data.stats.startup
  const future = employees.filter((e) => e.hireDate > today && e.status !== '离职').length
  const end = offset(today, 7)
  const period = monthDay(today) + ' 至 ' + monthDay(end)
  const missingAccounts = active - activeAccounts
  const missingSchedules = active - activeScheduled
  const twoStages =
    Object.values(settings.routes || {}).includes('double') ||
    settings.rules?.some((r) => r.route === 'double')
  const settingsStatus = settings.version ? '第 ' + settings.version + ' 版' : '使用默认配置'
  const checks = [
    ['企业设置', Settings2, settingsStatus],
    ['组织架构', Network, departments + ' 个部门'],
    ['员工档案', UsersRound, '在职 ' + active + ' 人' + (future ? ' · 待入职 ' + future : '')],
    ['排班管理', CalendarClock, activeScheduled + ' / ' + active + ' 人有排班记录'],
    ['账号管理', ShieldUser, activeAccounts + ' / ' + active + ' 人已启用'],
  ]
  const company = () => go('企业设置')
  const schedule = () => open('schedule')
  const accounts = () => go('账号管理')
  const invite = () => go('账号管理', { mode: '邀请员工' })
  const checkInvites = () => go('账号管理', { mode: '邀请员工', history: true })
  const people = () => go('员工档案', '待入职')
  const checksForPeople = () => open('import', { mode: 'check' })
  const makeDepartment = () => go('组织架构')
  function recommend() {
    if (!settings.version && active <= 1 && !future)
      return ['请先核对企业名称、审批路径和假期规则。默认配置也可直接使用。', '核对设置', company]
    if (active <= 1)
      return future
        ? ['有 ' + future + ' 人待入职。入职当天起可邀请本人激活账号。', '查看待入职', people]
        : ['先为同事建档，再安排班次和开通账号。导入花名册时可一起新建部门。', '维护部门', makeDepartment]
    if (!activeScheduled)
      return [period + ' 暂无排班记录。先核对班次，再为需要考勤的同事排班。', '安排班次', schedule]
    if (missingAccounts) {
      if (!data.drill && eligibleInvites)
        return [
          '有 ' +
            missingAccounts +
            ' 名在职员工未启用账号，其中 ' +
            eligibleInvites +
            ' 人可邀请。' +
            (pendingInvites ? '另有 ' + pendingInvites + ' 人待激活。' : '激活后默认为员工权限。'),
          '邀请员工',
          invite,
        ]
      if (!data.drill && pendingInvites)
        return [
          pendingInvites + ' 人待激活。可在管理邀请中核对有效期，无需重复邀请。',
          '核对邀请',
          checkInvites,
        ]
      return [
        '有 ' + missingAccounts + ' 名在职员工未启用账号，请核对账号状态和离职计划。',
        '核对账号',
        accounts,
      ]
    }
    if (missingSchedules)
      return [
        period + ' 有 ' + missingSchedules + ' 名在职员工没有排班记录。请按需补排。',
        '核对班表',
        () => go('排班管理', { date: today, mode: '周排班' }),
      ]
    if (twoStages && !activeManagers)
      return ['已设置两级审批，当前没有已启用的在职主管。请核对审批人。', '检查审批人', company]
    if (activeAdmins < 2)
      return [
        settings.dualPay
          ? '已启用双人核薪，发布工资还需要另一名管理员复核。'
          : '只有一名在职管理员。本人发起需要管理员终审的申请时，无法自行审批。',
        '核对审批规则',
        company,
      ]
    return ['每名在职员工均有启用的账号和近期排班记录。可继续检查档案中的缺项。', '检查档案', checksForPeople]
  }
  const steps = [
    {
      title: '核对企业名称与审批规则',
      status: settingsStatus,
      text: '核对企业名称、审批路径和假期额度规则。保留默认值时无需保存，后续修改只影响新申请。',
      actions: [
        ['企业设置', company],
        ['管理假期余额', () => go('业务应用', 'leave')],
      ],
    },
    {
      title: '整理部门与员工档案',
      status:
        departments + ' 个部门 · 在职 ' + active + ' 人' + (future ? ' · 待入职 ' + future + ' 人' : ''),
      text: '可以逐一添加同事，或导入花名册。在预览中核对工号和字段，确认后才写入。缺少的部门可在导入时一并创建。',
      actions: [
        ['维护部门', makeDepartment],
        ['新增员工', () => open('employees')],
        ['导入花名册', () => open('import')],
        ['档案检查', checksForPeople],
      ],
    },
    {
      title: '确定班次和工作日历',
      status: '有排班记录 ' + activeScheduled + ' 人 · 无记录 ' + missingSchedules + ' 人',
      text: '统计 ' + period + '，同一人有任一天记录即计入一次，含排休。请在班表中逐日核对出勤安排。',
      actions: [
        ['班次设置', () => go('排班管理', { mode: '班次设置', date: today })],
        ['工作日历', () => go('排班管理', { mode: '工作日历', date: today })],
        ['批量排班', schedule],
      ],
    },
    {
      title: '开通账号与授权',
      status: '已启用 ' + activeAccounts + ' 人 · 未启用 ' + missingAccounts + ' 人',
      text:
        '建档不会自动开通账号。' +
        (data.drill
          ? '恢复演练中不能邀请员工。'
          : eligibleInvites +
            ' 人可邀请，' +
            pendingInvites +
            ' 人待激活。激活后默认为员工，主管等角色需另行授权。'),
      actions: [
        ['管理账号', accounts],
        ...(!data.drill && eligibleInvites ? [['邀请员工', invite]] : []),
        ...(!data.drill && pendingInvites ? [['核对邀请', checkInvites]] : []),
      ],
    },
    {
      title: '上线前复核',
      status: '管理员 ' + activeAdmins + ' 人 · 部门主管 ' + activeManagers + ' 人',
      text:
        (activeAdmins < 2 ? '管理员不能审批本人发起的申请或核发本人工资。' : '请核对管理员的权限范围。') +
        (twoStages ? '两级审批还需核对各部门的主管。' : '') +
        '建议在数据管理中检查备份。',
      actions: [
        ['检查审批人', company],
        ['数据管理', () => go('数据管理')],
      ],
    },
  ]
  return { checks, next: recommend(), steps, period }
}

function SetupGuide({ today, steps, close }) {
  return createPortal(
    <Modal title="企业启用指南" close={close} closeLabel="返回工作台" className="qh-setup-guide">
      <div className="wide">
        <p>按需选择步骤。人员数按 {today} 在职员工统计，含试用期，待入职另列。</p>
        <ol>
          {steps.map(({ title, status, text, actions }, index) => (
            <li key={title}>
              <span aria-hidden="true">{index + 1}</span>
              <div>
                <div>
                  <h3>{title}</h3>
                  <span>{status}</span>
                </div>
                <p>{text}</p>
                <div className="qh-setup-actions">
                  {actions.map(([label, action]) => (
                    <button
                      type="button"
                      key={label}
                      onClick={() => {
                        close()
                        action()
                      }}
                    >
                      {label}
                      <ChevronRight size={14} />
                    </button>
                  ))}
                </div>
              </div>
            </li>
          ))}
        </ol>
        <p>可随时收起清单，之后通过个人菜单或搜索“企业开通清单”重新打开。</p>
      </div>
    </Modal>,
    document.body,
  )
}

export default function Startup({ data, go, open, hide }) {
  const [details, show] = useState(false)
  if (data.user.role !== 'admin' || !data.stats.startup) return null
  const {
    checks,
    next: [hint, label, action],
    steps,
    period,
  } = setupPlan(data, go, open)
  return (
    <section className="qh-panel qh-startup" aria-label="企业开通清单">
      <div className="qh-heading">
        <h2 tabIndex={-1}>
          <ListChecks size={18} />
          企业开通清单
        </h2>
        <button className="qh-link qh-guide-button" aria-haspopup="dialog" onClick={() => show(true)}>
          <BookOpen size={15} />
          启用指南
        </button>
        <button className="qh-link" onClick={hide} title="可在个人菜单重新打开">
          收起清单
          <ChevronUp size={15} />
        </button>
      </div>
      <div className="qh-startup-next">
        <p>{hint}</p>
        <button onClick={action}>
          {label}
          <ChevronRight size={15} />
        </button>
      </div>
      <div className="qh-startup-links">
        {checks.map(([name, Icon, info]) => (
          <button key={name} onClick={() => go(name)}>
            <span>
              <Icon size={17} />
              {name}
              <ChevronRight size={13} />
            </span>
            <small>{info}</small>
          </button>
        ))}
      </div>
      <p className="qh-setup-note">账号和排班按在职人数统计。排班统计 {period}，含排休。</p>
      {details && <SetupGuide today={data.today} steps={steps} close={() => show(false)} />}
    </section>
  )
}
