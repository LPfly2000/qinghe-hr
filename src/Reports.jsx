import React, { useState, useEffect, useRef } from 'react'
import { Download } from 'lucide-react'
import { exportRows, WorkspaceTable } from './Table'
import { money } from './shared'
import Workforce, { Segment, initialSettings } from './Workforce'
import './Workforce.css'

export default function Reports(props) {
  const { user, departments } = props.data
  const scope = user.role === 'manager' ? departments.find((d) => d.name === user.department)?.id : ''
  // Drop the previous role's columns, dialogs and in-memory totals if permissions change in this tab.
  return <ReportPage {...props} key={JSON.stringify([user.employeeId, user.role, scope])} />
}
function ReportPage({ data: d, selectMonth, initialFilter, notify, refresh }) {
  const today = d.today.slice(0, 7)
  const selected = initialFilter?.date?.slice(0, 7) || initialFilter?.month || d.loadedMonth
  const initial = /^(19|20|21)\d\d-(0[1-9]|1[0-2])$/.test(selected) ? selected : today
  const limit = (month) => (month <= '1900-11' || month > today ? today : month)
  const [trend, setTrend] = useState(initialFilter?.mode === '经营趋势')
  const [end, setEnd] = useState(limit(initial))
  const [settings, setSettings] = useState(() => initialSettings(d))
  const [month, setMonth] = useState(initial)
  useEffect(() => selectMonth(month), [month])
  const admin = d.user.role === 'admin'
  const report = d.loadedMonth === month ? d.report : null
  const { lockedAt, observedTo } = report || {}
  const origin = lockedAt
    ? '已锁月 · ' + lockedAt + ' 结算快照'
    : !admin || month >= today
      ? '未锁月 · 按当前部门归集'
      : '未锁月 · 优先采用月末任职记录'
  const scope = admin
    ? '按部门跟踪人数、考勤、加班和已发布工资'
    : '未锁月份按当前部门归集，已锁月份仅含当前仍有权限的本部门人员'
  async function showMonth(next) {
    try {
      // Switching back to the previous month also needs a new permission and snapshot check.
      if (next === month && !(await refresh())?.report) return
      setMonth(next)
      setTrend(false)
      window.scrollTo(0, 0)
    } catch (e) {
      notify(e.message)
    }
  }
  return (
    <section className="work wf-report">
      <div className="workhead">
        <div>
          <h1>人力报表</h1>
          <p>
            {trend
              ? scope
              : !report
                ? '正在加载 ' + month + ' 月报…'
                : origin +
                  ' · 人数统计截至 ' +
                  observedTo +
                  (!admin ? ' · 仅含当前有权限且属于本部门的人员' : '')}
          </p>
        </div>
        <Segment
          value={trend}
          label="报表类型"
          items={[
            [false, '月度汇总'],
            [true, '经营趋势'],
          ]}
          set={(next) => (next ? setTrend(true) : trend && showMonth(month))}
        />
      </div>
      {trend ? (
        <Workforce
          {...{ settings, setSettings, end, setEnd, notify, refresh }}
          data={d}
          openMonth={showMonth}
        />
      ) : (
        <Monthly
          {...{ admin, month, report, refresh, notify }}
          user={d.user}
          today={today}
          change={(value) => {
            setMonth(value)
            setEnd(limit(value))
          }}
        />
      )}
    </section>
  )
}

function Monthly({ report, month, today, admin, change, refresh, notify, user }) {
  const [busy, setBusy] = useState(false)
  const active = useRef(true)
  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])
  const { estimated } = report || {}
  const rows = (report?.rows || []).map((x) => ({
    ...x,
    hours: x.minutes / 60,
    ot: x.overtime100 / 100,
    amount: (x.netFen ?? 0) / 100,
    rate: x.scheduled ? Math.round((1000 * x.present) / x.scheduled) / 10 + '%' : '—',
  }))
  const sum = (k) => rows.reduce((a, r) => a + r[k], 0)
  const charts = [
    ['期末在职人数', 'head'],
    ['月度工时', 'hours'],
  ]
  const cols = [
    ['部门', 'id'],
    ['期内在职', 'head'],
    ['在职试用', 'trial'],
    ['入职', 'new'],
    ['离职', 'exits'],
    ['到岗率', 'rate'],
    ['晋升', 'promo'],
    ['工时', (r) => r.hours.toFixed(2)],
    ['批准加班（时）', (r) => r.ot.toFixed(2)],
    ['迟到', 'late'],
    ['早退', 'early'],
    ['缺卡', 'missing'],
    ['请假（天）', 'leave'],
    ...(admin
      ? [
          ['已发工资单', 'paid'],
          ['已发布金额', (r) => money(r.amount), (v, row) => (row.paid ? v : '—')],
        ]
      : []),
  ]
  async function exportMonth() {
    if (busy || !report) return
    setBusy(true)
    try {
      const fresh = await refresh()
      if (!active.current || !fresh?.report || fresh.loadedMonth !== month) return
      if (
        fresh.user.role !== user.role ||
        fresh.user.employeeId !== user.employeeId ||
        fresh.user.department !== user.department ||
        JSON.stringify(fresh.report) !== JSON.stringify(report)
      ) {
        notify('月报或查看范围已更新，请核对后重新导出')
        return
      }
      exportRows('人力报表' + month, rows, cols)
    } catch (e) {
      notify(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="wf-month">
      <div className="buttons wf-month-actions">
        <input
          aria-label="报表月份"
          type="month"
          value={month}
          onChange={(e) => /^(19|20|21)\d\d-(0[1-9]|1[0-2])$/.test(e.target.value) && change(e.target.value)}
        />
        <button className="act primary" disabled={!report || busy} onClick={exportMonth}>
          <Download />
          {busy ? '核对月报…' : '导出报表'}
        </button>
      </div>
      {!report ? (
        <div className="hint" role="status">
          正在加载 {month} 报表…
        </div>
      ) : (
        <>
          {month > today && (
            <p className="hint">
              所选月份尚未开始，人数截止今天，入离职按登记月份统计。实际发生情况以后续记录为准。
            </p>
          )}
          {estimated > 0 && (
            <p className="hint fl-alert">{estimated} 人缺少月末任职记录，部门和试用状态按归集时档案估算。</p>
          )}
          <div className="metricrow">
            {[
              ['期末在职', sum('head')],
              ['当月入职', sum('new')],
              ['异常人日', sum('anomalies')],
              ['当月已批晋升', sum('promo')],
              ...(admin ? [['已发布工资合计', sum('paid') ? money(sum('netFen') / 100) : '—']] : []),
            ].map(([k, v]) => (
              <div key={k}>
                {k}
                <b>{v}</b>
              </div>
            ))}
          </div>
          <div className="plots">
            {charts.map(([title, k]) => (
              <section key={k} className="paper" tabIndex={0} aria-label={title}>
                <h2>{title}</h2>
                {!rows.length && <p className="wf-empty">所选月份暂无对应记录</p>}
                {rows.map((r) => (
                  <div className="bar" key={r.id}>
                    <span title={r.id}>{r.id}</span>
                    <div>
                      <i style={{ width: (100 * r[k]) / Math.max(1, ...rows.map((x) => x[k])) + '%' }} />
                    </div>
                    <strong>{Number(r[k].toFixed(2))}</strong>
                  </div>
                ))}
              </section>
            ))}
          </div>
          <div className="paper">
            <WorkspaceTable
              rows={rows}
              cols={[...cols, ['异常人日', 'anomalies'], ['应到人日', 'scheduled'], ['签到人日', 'present']]}
              caption="部门人力报表"
            />
          </div>
          <p className="hint">
            工时按分钟汇总后换算，已扣除班中休息。异常总数以人日去重，迟到与早退分别统计。到岗率按签到人日除以应到人日计算。休息和整班请假不计应到，半班请假记
            0.5 日假，当天仍计 1
            个应到人日。试用人数按归集时状态统计。入离职按登记月份统计，可能包含本月尚未到岗的员工。
          </p>
        </>
      )}
    </div>
  )
}
