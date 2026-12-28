import { androidApp } from './runtime'
import React, { useEffect, useState } from 'react'
import {
  ArrowRight,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  ClipboardCheck,
  Clock3,
  Coffee,
  FileText,
  LogIn,
  LogOut,
  ScanLine,
} from 'lucide-react'
import { displayRequestStatus } from '../../shared/workflow'
import { leaveParts } from '../../shared/halfDay'
import { commonServices, ServiceGrid, ServiceIcon } from './QuickServices'
import Art from './Art'

const letters = '日一二三四五六'
function dateText(value, year = false) {
  if (!/^\d{4}-\d{2}-\d{2}/.test(value || '')) return ''
  return (
    (year ? value.slice(0, 4) + '年' : '') +
    Number(value.slice(5, 7)) +
    '月' +
    Number(value.slice(8, 10)) +
    '日'
  )
}
function greeting(h) {
  if (h < 5 || h >= 18) return '晚上好'
  if (h < 11) return '早上好'
  if (h < 14) return '中午好'
  return '下午好'
}

function Clock({ data }) {
  // The API timestamps are Beijing wall time. Do not use the phone's time zone for the shift.
  const [now, tick] = useState(Date.now)
  const source = data.serverTime || data.punch?.serverTime
  const [start] = useState(Date.now)
  useEffect(() => {
    const update = () => tick(Date.now())
    update()
    const timer = window.setInterval(update, 1000)
    document.addEventListener('visibilitychange', update)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', update)
    }
  }, [])
  const anchor = Date.parse(source?.replace(' ', 'T') + 'Z')
  const at = Number.isFinite(anchor)
    ? new Date(anchor + Math.max(0, now - (data.receivedAt || start))).toISOString().slice(11, 19)
    : '--:--:--'
  return <time aria-label={'北京时间 ' + at}>{at}</time>
}

function PunchCard({ data, go, offline }) {
  const { punch = {}, today } = data
  const { record: r = {}, shift: s = {}, kind, reason, date, defaultShift } = punch
  const off = ['休息', '请假'].includes(r.status)
  const done = !!(r.inTime && r.outTime)
  const previous = date && date !== today
  const abnormal = ['迟到', '早退', '缺卡'].includes(r.status)
  const label = kind === 'out' ? '下班打卡' : '上班打卡'
  const status = r.flags?.length ? r.flags.join('、') : r.status || '待确认'
  const shiftTime =
    r.halfLabel || (s.start && s.end ? s.start + ' – ' + (s.end < s.start ? '次日 ' : '') + s.end : '')
  const stamp = (k) =>
    r[k + 'Time'] ? (
      <>
        {!!r[k + 'Day'] && <small>次日</small>}
        <span>{r[k + 'Time']}</span>
      </>
    ) : (
      '未打卡'
    )
  const explain = reason && !kind && !off && !(done && reason === '该班次已完成打卡')
  const next = kind ? 'punch' : off ? 'schedule' : 'attendance'
  return (
    <section className="mv-paper mv-punch" aria-label="打卡与班次">
      <div className="mv-punch-core">
        <div className="mv-shift">
          <div className="mv-shift-head">
            <h2>{off ? (r.status === '休息' ? '休息日' : '整班请假') : s.name || '本次班次'}</h2>
            {!off && (
              <span
                className={
                  'mv-pill ' + (abnormal ? 'mv-warning' : done || r.inTime ? 'mv-success' : 'mv-wait')
                }
              >
                {status}
              </span>
            )}
          </div>
          {previous && (
            <p className="mv-attribution">
              归属 {dateText(date, date.slice(0, 4) !== today?.slice(0, 4))} <span>班次</span>
            </p>
          )}
          {off ? (
            <p className="mv-shift-detail">本班无需打卡</p>
          ) : (
            <>
              {shiftTime && <p className="mv-shift-detail">{shiftTime.replaceAll('次日 ', '次日\u00a0')}</p>}
              {defaultShift && <p className="mv-attribution">未排班，按默认班次登记</p>}
            </>
          )}
          {!off ? (
            <dl className="mv-stamps">
              {['in', 'out'].map((k, i) => {
                const Icon = i === 0 ? LogIn : LogOut
                const recorded = !!r[k + 'Time']
                return (
                  <div key={k} className={recorded ? 'mv-stamped' : ''}>
                    <dt>
                      <Icon size={15} aria-hidden="true" />
                      {i === 0 ? '上班' : '下班'}
                    </dt>
                    <dd>{stamp(k)}</dd>
                  </div>
                )
              })}
            </dl>
          ) : (
            <button type="button" className="mv-txt" onClick={() => go('schedule')}>
              查看排班 <ChevronRight size={16} />
            </button>
          )}
        </div>
        {kind ? (
          <div className="mv-clock-wrap">
            <button
              className="mv-clock-action"
              type="button"
              disabled={offline}
              onClick={() => go(next)}
              title="按北京时间打卡"
            >
              <ScanLine size={25} strokeWidth={1.8} aria-hidden="true" />
              <span>{label}</span>
            </button>
            {offline ? <small>连接后可用</small> : <Clock data={data} />}
          </div>
        ) : off ? (
          <div className="mv-clock-passive" aria-hidden="true">
            <Coffee size={31} />
          </div>
        ) : (
          <button type="button" className="mv-clock-passive" onClick={() => go(next)}>
            {done ? <CheckCircle2 size={28} /> : <Clock3 size={26} />}
            <span>{done ? '已完成' : '考勤记录'}</span>
            {done && <small>查看记录</small>}
          </button>
        )}
      </div>
      {explain && <p className="mv-punch-reason">{reason}</p>}
      {previous && data.schedule?.[0]?.date === today && (
        <button type="button" className="mv-next-shift" onClick={() => go('schedule')}>
          <CalendarDays size={16} />
          <span>
            今日安排 ·{' '}
            {['请假', '休息'].includes(data.schedule[0].status)
              ? data.schedule[0].status
              : (data.schedule[0].defaultShift ? '默认班次' : '') +
                (data.schedule[0].shift?.name || '查看班次')}
          </span>
          <ChevronRight size={16} />
        </button>
      )}
    </section>
  )
}

const requestType = { 请假: 'leave', 加班: 'overtime', 补卡: 'correction' }
function detail(r, today) {
  const when = (v) => dateText(v, v?.slice(0, 4) !== today?.slice(0, 4))
  const date = when(r.startDate) + (r.endDate && r.endDate !== r.startDate ? '至' + when(r.endDate) : '')
  if (r.type === '请假')
    return [
      date,
      r.leaveKind,
      r.leavePart && r.leavePart !== 'full' ? leaveParts[r.leavePart] : r.days ? r.days + ' 天' : '',
    ]
      .filter(Boolean)
      .join(' · ')
  if (r.type === '加班' && r.hours) return date + ' · ' + r.hours + ' 小时'
  if (r.type === '补卡')
    return [date, r.inTime && '上班 ' + r.inTime, r.outTime && '下班 ' + r.outTime]
      .filter(Boolean)
      .join(' · ')
  return date || '提交于 ' + when(r.createdAt)
}
function Recent({ data, go }) {
  const own = data.requests || []
  return (
    <section className="mv-paper mv-recent">
      <div className="mv-section-head">
        <h2>最近进度</h2>
        <button type="button" onClick={() => go('progress')}>
          全部进度 <ChevronRight size={16} />
        </button>
      </div>
      {own.length ? (
        own.slice(0, 3).map((r) => {
          const status = displayRequestStatus(r)
          const tint =
            r.status === '待审批' || ['待生效', '需复核'].includes(status)
              ? 'mv-warning'
              : r.status === '已通过'
                ? 'mv-success'
                : r.status === '已驳回'
                  ? 'mv-red'
                  : 'mv-grey'
          return (
            <button
              type="button"
              key={r.id}
              className="mv-recent-row"
              onClick={() => go('request', { id: r.id })}
            >
              <ServiceIcon id={requestType[r.type]} />
              <span className="mv-request-text">
                <b>{r.type}申请</b>
                <small>{detail(r, data.today)}</small>
              </span>
              <span className={'mv-pill ' + tint}>{status}</span>
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          )
        })
      ) : (
        <div className="mv-recent-empty">
          <FileText size={23} />
          <span>还没有申请记录</span>
          <button type="button" className="mv-txt" onClick={() => go('services')}>
            去办事 <ArrowRight size={16} />
          </button>
        </div>
      )}
    </section>
  )
}

export default function Today({ data, go, offline, assistant }) {
  const { profile, user, counts = {}, today } = data
  const name = profile?.name || user?.name || user?.username
  const h = Number(data.serverTime?.slice(11, 13)) || 0
  const dow = letters[new Date(today + 'T00:00Z').getUTCDay()]
  const approval = counts.approvals || 0
  const other = data.trial ? 0 : counts.otherApprovals || 0
  return (
    <div className="mv-today">
      <section className="mv-greeting">
        <Art evening={h >= 17 || h < 6} />
        <div>
          <h2 title={greeting(h) + '，' + name}>
            {greeting(h)}，<span>{name}</span>
          </h2>
          <p>
            <time dateTime={today}>{dateText(today)}</time> {dow && '星期' + dow}
          </p>
        </div>
      </section>
      <PunchCard data={data} go={go} offline={offline} />
      {assistant}
      {(approval > 0 || other > 0) && (
        <section className="mv-approval" aria-label="待我审批">
          {approval > 0 && (
            <button type="button" onClick={() => go('approvals')}>
              <ClipboardCheck size={20} />
              <b>待我审批</b>
              <span>{approval} 项假勤申请</span>
              <ChevronRight size={17} />
            </button>
          )}
          {other > 0 &&
            (androidApp ? (
              <div className="mv-desktop-note">
                <FileText size={19} />
                <span>{other} 项人事审批请在电脑工作台的审批中心办理</span>
              </div>
            ) : (
              <button type="button" onClick={() => go('desktop')}>
                <FileText size={19} />
                <span>{other} 项人事审批需在完整版处理</span>
                <ChevronRight size={17} />
              </button>
            ))}
        </section>
      )}
      <section className="mv-paper mv-common">
        <div className="mv-section-head">
          <h2>常用服务</h2>
          <button type="button" onClick={() => go('services')}>
            全部服务 <ChevronRight size={16} />
          </button>
        </div>
        <ServiceGrid ids={commonServices} go={go} data={data} />
      </section>
      <Recent data={data} go={go} />
    </div>
  )
}
