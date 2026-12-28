import React, { useState, useEffect } from 'react'
import {
  CircleHelp,
  CircleCheckBig,
  FileUp,
  UserRoundPlus,
  ChevronDown,
  ChevronRight,
  Plus,
  Fingerprint,
  Check,
} from 'lucide-react'
import { createPortal } from 'react-dom'
import { Modal } from '../ui'
import { displayRequestStatus, workTypes, personnelTypes } from '../../shared/workflow'
import { monthDay } from './model'
import { Landscape } from './Brand'
import Trend from './AttendanceTrend'
import Shortcuts from './Shortcuts'
import Startup from './Startup'

function Queue({ data, go, open, personal }) {
  const [kind, setKind] = useState('')
  const groups = data.stats.queueByType
  const types = groups ? [...workTypes, ...personnelTypes].filter((type) => groups[type]?.count) : []
  const selected = types.includes(kind) ? kind : ''
  const sorted = selected ? groups[selected].items : data.stats.queue
  useEffect(() => {
    if (kind && !selected) setKind('')
  }, [kind, selected])
  const forward = personal ? '' : selected ? { queue: '待我审批', type: selected } : '待我审批'
  return (
    <section className="qh-panel qh-queue">
      <div className="qh-heading">
        <h2>
          {personal ? '我的申请' : '待我审批'}
          {!personal && !types.length && <span>{data.stats.reviewCount}</span>}
        </h2>
        {!!types.length && (
          <label className="qh-range">
            <select aria-label="待办申请类型" value={selected} onChange={(e) => setKind(e.target.value)}>
              <option value="">全部 {data.stats.reviewCount}</option>
              {types.map((type) => (
                <option key={type} value={type}>
                  {type} {groups[type].count}
                </option>
              ))}
            </select>
            <ChevronDown size={14} />
          </label>
        )}
        <button className="qh-link" onClick={() => go('审批中心', forward)}>
          查看全部
          <ChevronRight size={15} />
        </button>
      </div>
      {sorted.slice(0, 4).map((r, i) => {
        const emp = data.employees.find((e) => e.id === r.employeeId)
        const elapsed = (Date.parse(data.today) - Date.parse(r.createdAt?.slice(0, 10))) / 86400000
        const age = elapsed === 0 ? '今天' : elapsed === 1 ? '昨天' : monthDay(r.createdAt || r.startDate)
        return (
          <button key={r.id} className="qh-task" onClick={() => open('requests', r)}>
            <span className={'qh-avatar qh-color-' + i}>
              {personal ? r.type[0] : emp?.name?.slice(-2) || '员'}
            </span>
            <span className="qh-label">
              <strong title={personal ? undefined : emp?.name}>
                {!personal && (
                  <>
                    <span className="qh-task-name">{emp?.name || '员工'}</span>
                    {' · '}
                  </>
                )}
                {r.type}申请
                {!personal && r.startDate && (
                  <time className="qh-topic-date" dateTime={r.startDate} title={'事项日期 ' + r.startDate}>
                    {personnelTypes.includes(r.type)
                      ? '拟 ' + monthDay(r.startDate) + ' 生效'
                      : monthDay(r.startDate) + (r.type === '请假' ? ' 起' : '')}
                  </time>
                )}
              </strong>
              <small title={r.createdAt}>
                {!personal && emp?.department && (
                  <>
                    <span className="qh-task-name">{emp.department}</span>
                    {' · '}
                  </>
                )}
                {personal ? '事项日期 ' + monthDay(r.startDate) + ' · ' : ''}
                {!personal && elapsed >= 3 ? <span className="qh-age">已等 {elapsed} 天</span> : age + '提交'}
              </small>
            </span>
            <span
              data-progress={personal ? displayRequestStatus(r) : undefined}
              className={'qh-handle' + (personal ? ' qh-status' : '')}
            >
              {personal
                ? displayRequestStatus(r)
                : r.stage === 'manager'
                  ? '初审'
                  : r.route === 'double'
                    ? '终审'
                    : '处理'}
            </span>
          </button>
        )
      })}
      {!sorted.length && (
        <div className="qh-empty">
          <Check size={28} />
          {personal ? '暂时没有申请记录' : '暂无待处理审批'}
          {personal ? (
            <button
              className="qh-link"
              onClick={() => open('requests', { type: '请假', employeeId: data.user.employeeId })}
            >
              发起请假
              <ChevronRight size={14} />
            </button>
          ) : data.user.role === 'admin' && data.stats.startup?.activeAdmins < 2 ? (
            <button className="qh-link" onClick={() => go('企业设置')}>
              核对审批路径
              <ChevronRight size={14} />
            </button>
          ) : null}
        </div>
      )}
    </section>
  )
}

function MetricGuide({ data, personal, close }) {
  const scope = personal ? '本人' : data.user.role === 'admin' ? '全公司' : data.user.department
  const rows = [
    ...(personal
      ? [
          [
            '本月出勤',
            '从本月 1 日到今天，按排班日期统计。休息和整班请假不计入应到天数，有上班打卡记录即计出勤。',
          ],
          [
            '本月工时',
            '上下班打卡完整后计算工时，扣除实际休息时间，未填写则使用班次休息时间。汇总后保留一位小数。',
          ],
        ]
      : [
          ['在职员工', '入职日期截至今天、尚未离职的员工，包含试用员工。本月入职人数也从这些人中统计。'],
          [
            '出勤率',
            '实到人数除以应到人数。应到按排班日期统计，不含休息和整班请假。有上班打卡记录即计实到，未安排出勤时显示横线。区间出勤率用区间内实到总人次除以应到总人次。',
          ],
        ]),
    [
      '今日考勤异常',
      '同一人当日同时发生迟到、早退或缺卡，异常总数只计一次。下方各类异常分别计数，相加可能超过总数。',
    ],
    personal
      ? ['待批申请', '本人仍在审批中的申请。已通过、尚未到生效日期的申请不计入。']
      : [
          '待我审批',
          '仅统计当前环节轮到你审核的申请。请假、补卡和加班计入考勤类，其余计入人事类。列表优先显示等待最久的 4 项。',
        ],
  ]
  return createPortal(
    <Modal title="工作台指标口径" close={close} className="qh-metric-guide">
      <div className="wide">
        <p>
          {data.today} · 北京时间 · {scope}
        </p>
        <dl>
          {rows.map(([title, detail]) => (
            <div key={title}>
              <dt>{title}</dt>
              <dd>{detail}</dd>
            </div>
          ))}
        </dl>
      </div>
    </Modal>,
    document.body,
  )
}

import AgentEntry from '../dispatch/AgentEntry'
export default function Dashboard({
  menuOpen,
  startChat,
  refresh,
  data,
  go,
  open,
  personal,
  stats,
  catalog,
  reminders,
  guide,
  toggleGuide,
  prefs,
}) {
  const [info, showInfo] = useState(false)
  const [compact, setCompact] = useState(() => window.matchMedia('(max-width:730px)').matches)
  useEffect(() => {
    const m = window.matchMedia('(max-width:730px)')
    const sync = () => setCompact(m.matches)
    sync()
    m.addEventListener('change', sync)
    return () => m.removeEventListener('change', sync)
  }, [])
  const chart = <Trend key="trend" data={data} go={go} />
  const queue = <Queue key="queue" {...{ data, go, open, personal }} />
  const shortcuts = <Shortcuts key="shortcuts" {...{ catalog, prefs }} />
  const pinned = !compact && prefs.pinned
  const { today, user } = data
  const firstRun = guide && !data.demo && !data.drill && data.stats.startup.active <= 1
  const hr = Number(
    new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Shanghai' }).format(
      new Date(),
    ),
  )
  const salutation =
    hr < 6 ? '夜深了' : hr < 12 ? '上午好' : hr < 14 ? '中午好' : hr < 18 ? '下午好' : '晚上好'
  const stamp = new Date(today + 'T00:00:00Z').toLocaleDateString('zh-CN', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    weekday: 'long',
    timeZone: 'Asia/Shanghai',
  })
  const scope = personal
    ? '今日' + (data.stats.trend[today]?.status || '未排班')
    : user.role === 'admin'
      ? '全公司'
      : user.department
  return (
    <div className="qh-home">
      <section className="qh-hero">
        <div className="qh-land">
          <Landscape />
        </div>
        <div className="qh-intro">
          <h1 title={user.name || user.username}>
            {salutation}，{user.name || user.username}
          </h1>
          <p>
            <time dateTime={today}>{stamp}</time>
            <span title={scope}>{scope}</span>
            <button
              className="qh-metric-link"
              title="工作台指标口径"
              aria-label="工作台指标口径"
              onClick={() => showInfo(true)}
            >
              <CircleHelp size={16} />
              <b>指标口径</b>
            </button>
          </p>
          <div>
            {firstRun ? (
              <>
                <button className="qh-primary" onClick={() => open('employees')}>
                  <UserRoundPlus size={17} />
                  添加同事
                </button>
                <button onClick={() => open('import')}>
                  <FileUp size={17} />
                  导入花名册
                </button>
              </>
            ) : (
              <>
                <button className={personal ? '' : 'qh-primary'} onClick={() => open('requests')}>
                  <Plus size={17} />
                  发起申请
                </button>
                {user.employeeId && (
                  <button className={personal ? 'qh-primary' : ''} onClick={() => open('punch')}>
                    <Fingerprint size={17} />
                    上下班打卡
                  </button>
                )}
              </>
            )}
          </div>
        </div>
      </section>
      <AgentEntry data={data} startChat={startChat}/>
      {info && <MetricGuide data={data} personal={personal} close={() => showInfo(false)} />}
      {guide && <Startup data={data} go={go} open={open} hide={() => toggleGuide(false)} />}
      <div className="qh-stats" inert={menuOpen}>
        {stats.map(([label, n, unit, Icon, tone, desc, target, filter]) => (
          <button className="qh-panel qh-stat" key={label} onClick={() => go(target, filter)}>
            <span className={'qh-stat-icon qh-color-' + tone}>
              <Icon size={20} strokeWidth={1.9} />
            </span>
            {label}
            <strong>
              {n}
              <small>{unit}</small>
            </strong>
            <span className="qh-descr">
              {desc.split(' · ').map((part, idx) => (
                <span key={idx}>{part}</span>
              ))}
            </span>
          </button>
        ))}
      </div>
      <div inert={menuOpen} className={'qh-grid' + (pinned ? ' qh-pinned' : '')}>
        {compact ? [shortcuts, queue, chart] : pinned ? [shortcuts, chart, queue] : [chart, queue, shortcuts]}
        <section className="qh-panel qh-remind-panel">
          <div className="qh-heading">
            <h2>工作提醒</h2>
            <button className="qh-link" onClick={() => go('消息中心')}>
              消息中心
              <ChevronRight size={15} />
            </button>
          </div>
          {reminders.length ? (
            reminders.map(([hint, action]) => (
              <button className="qh-reminder" key={hint} onClick={action}>
                <span>{hint}</span>
                <ChevronRight size={16} />
              </button>
            ))
          ) : (
            <div className="qh-empty">
              <CircleCheckBig size={26} />
              目前没有待跟进事项
              <button className="qh-link" onClick={() => go('员工服务', { tab: '我的待办' })}>
                查看个人待办
                <ChevronRight size={14} />
              </button>
            </div>
          )}
        </section>
      </div>
    </div>
  )
}
