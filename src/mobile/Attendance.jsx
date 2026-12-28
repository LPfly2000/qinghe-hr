import React, { useState } from 'react'
import {
  ArrowRight,
  CalendarDays,
  Fingerprint,
  Timer,
  Clock3,
  ChevronLeft,
  ChevronRight,
  CalendarCheck2,
  WalletCards,
} from 'lucide-react'
import {
  useRead,
  Read,
  Tag,
  Facts,
  Empty,
  OptionTabs,
  Done,
  readableDay,
  useAction,
  useDirty,
  useStepFocus,
} from './blocks'

export const stamp = (row, key) =>
  row?.[key + 'Time'] ? (row[key + 'Day'] ? '次日 ' : '') + row[key + 'Time'] : '—'
export const interval = (s) =>
  s?.start && s.end ? s.start + ' – ' + (s.end < s.start ? '次日 ' : '') + s.end : ''
const off = (row) => ['休息', '请假'].includes(row.status)
function ClockRow({ row, go, now, focus, mode }) {
  const record = row.flags?.length ? row.flags.join('、') : row.status || '待出勤'
  const missing = row.flags?.includes('缺卡')
  return (
    <article className={'md-card md-shift' + (focus ? ' md-focus' : '')}>
      <header>
        <h2>
          {now === row.date ? '今天 · ' : ''}
          {readableDay(row.date)}
        </h2>
        <Tag>{record}</Tag>
      </header>
      {!off(row) && (
        <p>
          {row.shift?.name} {row.halfLabel || interval(row.shift)} {row.defaultShift ? ' · 默认班次' : ''}
        </p>
      )}
      {!off(row) && mode !== 'schedule' && (
        <div className="md-clock-grid">
          <div>
            <small>上班</small>
            <b>{stamp(row, 'in')}</b>
          </div>
          <div>
            <small>下班</small>
            <b>{stamp(row, 'out')}</b>
          </div>
          <div>
            <small>工时</small>
            <b>{Math.round(((row.workMinutes || 0) / 60) * 100) / 100} 小时</b>
          </div>
        </div>
      )}
      {(row.lateMinutes > 0 || row.earlyMinutes > 0) && (
        <p>
          {[
            row.lateMinutes > 0 && '迟到 ' + row.lateMinutes + ' 分钟',
            row.earlyMinutes > 0 && '早退 ' + row.earlyMinutes + ' 分钟',
          ]
            .filter(Boolean)
            .join(' · ')}
        </p>
      )}
      {missing && row.date <= now && (
        <button type="button" className="md-link" onClick={() => go('correction', { startDate: row.date })}>
          申请补卡
          <ArrowRight size={15} />
        </button>
      )}
      {mode === 'schedule' && !off(row) && !(row.inTime && row.outTime) && row.date >= now && (
        <button className="md-link" onClick={() => go('leave', { startDate: row.date })}>
          申请请假 <ArrowRight size={15} />
        </button>
      )}
    </article>
  )
}
function Punch(props) {
  const { data, replace, go, offline } = props
  const [original] = useState(data.punch),
    [saved, setSaved] = useState('')
  const action = useAction(props, (_result, body) => {
    setSaved(body.payload.kind)
    return ''
  })
  const p = data.punch,
    r = p.record,
    s = p.shift
  const label = p.kind === 'in' ? '上班打卡' : '下班打卡'
  const changed =
    original.kind !== p.kind || original.record.version !== r.version || original.date !== p.date
  const resultFocus = useStepFocus(saved)
  useDirty(props.setDirty, !saved && (action.busy || !!action.pending))
  if (saved) {
    const fresh = original.date === p.date ? r : data.schedule.find((row) => row.date === original.date)
    const direction = saved === 'in' ? '上班' : '下班'
    return (
      <div className="md-stack">
        <Done
          headingRef={resultFocus}
          title={direction + '打卡成功'}
          action={() => replace('attendance', { date: original.date })}
          label="查看考勤记录"
        >
          {original.date} · {original.shift.name}，已写入考勤记录。
          {fresh?.[saved + 'Time'] && (
            <strong className="md-result-time">
              {direction} {stamp(fresh, saved)}（北京时间）
            </strong>
          )}
        </Done>
      </div>
    )
  }
  return (
    <div className="md-stack">
      <section className="md-card">
        <div className="md-clock-head">
          <span>
            <Fingerprint size={28} />
          </span>
          <div>
            <h2>
              {data.user.name} · {s.name}
            </h2>
            <p>
              {p.date} 开班 {p.defaultShift ? ' · 默认班次' : ''}
            </p>
          </div>
        </div>
        <Facts
          rows={[
            ['班次时间', r.halfLabel || interval(s)],
            ['已记上班', stamp(r, 'in')],
            ['已记下班', stamp(r, 'out')],
            ['考勤状态', r.flags?.join('、') || r.status],
          ]}
        />
      </section>
      <div className="md-hint">
        <Clock3 size={17} />
        <span>
          按服务器收到操作时的北京时间登记。
          {p.date !== data.today ? '本次属于前一个开班日。' : '跨夜班按开班日归属。'}
        </span>
      </div>
      {!!action.pending && (
        <p className="md-stamp">
          待核对 · {action.pending.payload.date}{' '}
          {action.pending.payload.kind === 'in' ? '上班打卡' : '下班打卡'}
        </p>
      )}
      {action.status}
      {action.pending ? null : changed ? (
        <>
          <p className="md-note">考勤记录有更新，请重新核对打卡方向。</p>
          <button className="md-secondary" onClick={() => replace('punch')}>
            核对最新记录
          </button>
        </>
      ) : p.kind ? (
        <button
          className="md-primary"
          disabled={action.busy || offline}
          onClick={() => action.begin('punch', { kind: p.kind, date: p.date, version: r.version })}
        >
          <Fingerprint size={20} />
          {action.busy ? '正在打卡…' : '确认' + label}
        </button>
      ) : (
        <p className="md-note">{p.reason || '本班没有待打卡的事项。'}</p>
      )}
      <button
        className="md-secondary"
        disabled={action.busy}
        onClick={() => go('attendance', { date: p.date })}
      >
        {p.date.slice(0, 7) === data.today.slice(0, 7) ? '查看本月考勤' : '查看该班考勤'}
      </button>
    </div>
  )
}

function Attendance({ data, go, api, params, page }) {
  const schedule = page === 'schedule',
    today = data.today,
    selected = params.date || today
  const [mode, set] = useState(schedule ? 'week' : params.flag ? 'exceptions' : 'all')
  const [month, change] = useState(selected.slice(0, 7))
  const result = useRead(api, mode === 'week' ? null : 'mobile/attendance?month=' + month, data.revision)
  const move = (n) => {
    const d = new Date(month + '-01T00:00:00Z')
    d.setUTCMonth(d.getUTCMonth() + n)
    change(d.toISOString().slice(0, 7))
  }
  const rowList = (rows) =>
    rows.map((row) => (
      <ClockRow key={row.date} row={row} mode={page} focus={params.date === row.date} go={go} now={today} />
    ))
  return (
    <div className="md-stack">
      <OptionTabs
        label="考勤显示范围"
        value={mode}
        items={
          schedule
            ? [
                ['week', '未来七天'],
                ['all', '月度排班'],
              ]
            : [
                ['all', '全部记录'],
                ['exceptions', '只看异常'],
              ]
        }
        onChange={set}
      />
      {mode === 'week' ? (
        <>
          <div className="md-hint">
            <CalendarDays />
            <span>含今天在内的七天。未正式排班的日期，按档案默认班次展示。</span>
          </div>
          {rowList(data.schedule)}
        </>
      ) : (
        <>
          <div className="md-card md-month">
            <button aria-label="上个月" disabled={month <= '1900-01'} onClick={() => move(-1)}>
              <ChevronLeft />
            </button>
            <input
              type="month"
              aria-label="月份"
              min="1900-01"
              max="2199-12"
              value={month}
              onChange={(e) => {
                if (/^(19|20|21)\d\d-(0[1-9]|1[0-2])$/.test(e.target.value)) change(e.target.value)
              }}
            />
            <button aria-label="下个月" disabled={month >= '2199-12'} onClick={() => move(1)}>
              <ChevronRight />
            </button>
          </div>
          <Read request={result}>
            {({ items }) => {
              const flagged = items.filter((x) => x.flags?.length)
              const rows = (mode === 'exceptions' ? flagged : items).slice()
              if (!schedule) rows.reverse()
              if (params.date)
                rows.sort((a, b) => Number(b.date === params.date) - Number(a.date === params.date))
              const minutes = items.reduce((n, x) => n + (x.workMinutes || 0), 0)
              return (
                <>
                  {schedule ? (
                    <div className="md-hint">
                      月度排班只列已排班或有考勤记录的日期。默认班次请查看未来七天。
                    </div>
                  ) : (
                    <>
                      <div className="md-stats">
                        <div>
                          <span>有打卡</span>
                          <b>{items.filter((x) => x.inTime || x.outTime).length} 天</b>
                        </div>
                        <div>
                          <span>异常</span>
                          <b>{flagged.length} 天</b>
                        </div>
                        <div>
                          <span>月工时</span>
                          <b>{+(minutes / 60).toFixed(2)} 小时</b>
                        </div>
                      </div>
                      {mode === 'exceptions' && (
                        <div className="md-hint">上方统计整月，列表仅显示迟到、早退或缺卡的日期。</div>
                      )}
                    </>
                  )}
                  {!!params.date &&
                    params.date.startsWith(month) &&
                    !items.some((r) => r.date === params.date) && (
                      <div className="md-note">{params.date} 尚无考勤或排班记录。</div>
                    )}
                  {rows.length ? (
                    rowList(rows)
                  ) : (
                    <Empty icon={CalendarCheck2}>
                      {mode === 'exceptions' && items.length
                        ? '该月已有记录中没有异常。'
                        : '该月暂时没有排班或打卡记录。'}
                    </Empty>
                  )}
                </>
              )
            }}
          </Read>
        </>
      )}
      {!schedule && (
        <button
          className="md-secondary"
          onClick={() =>
            go(
              'correction',
              params.date?.startsWith(month) && params.date <= today ? { startDate: params.date } : {},
            )
          }
        >
          <Timer />
          申请补卡
        </button>
      )}
    </div>
  )
}
function Balances({ data, go }) {
  return (
    <div className="md-stack">
      <p className="md-hint">
        <WalletCards size={18} />
        已扣除等待审批的天数。请留意每笔假期额度的有效期。
      </p>
      {!data.balances.length && <Empty>没有可查看的假期账户。可向人事确认额度或申请其他假种。</Empty>}
      {data.balances.map((b) => (
        <section className="md-card" key={b.id}>
          <header>
            <h2>
              {b.title} · {b.available} 天
            </h2>
            <Tag>{b.due < data.today ? '已过期' : b.available > 0 ? '可用' : '无可用余额'}</Tag>
          </header>
          <p>有效至 {b.due}</p>
          <Facts
            rows={[
              ['获授', b.allocation + ' 天'],
              ['已使用', b.used + ' 天'],
              ['待审批', b.pending + ' 天'],
            ]}
          />
          {b.due >= data.today && b.available > 0 && (
            <button className="md-link" onClick={() => go('leave', { leaveId: b.id })}>
              使用此额度 <ArrowRight size={16} />
            </button>
          )}
        </section>
      ))}
      <button className="md-primary" onClick={() => go('leave')}>
        申请请假
      </button>
    </div>
  )
}
export default function AttendancePages(props) {
  return props.page === 'punch' ? (
    <Punch {...props} />
  ) : props.page === 'balances' ? (
    <Balances {...props} />
  ) : (
    <Attendance {...props} />
  )
}
