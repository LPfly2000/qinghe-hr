import React, { useEffect, useRef, useState } from 'react'
import { Bookmark, Columns3, Download, RefreshCw, ChevronDown } from 'lucide-react'
import { api } from './client'
import { useRemote } from './remote'
import { download } from './shared'
import { Summary, Chart, basis, fields, format, series, defaultColumns } from './WorkforceChart'
import { Views, Method, Columns } from './WorkforceViews'

const monthOf = (end, offset) =>
  new Date(Date.UTC(Number(end.slice(0, 4)), Number(end.slice(5)) - 1 + offset, 1)).toISOString().slice(0, 7)
export function Segment({ items, label, value, set }) {
  return (
    <div className="wf-segment" role="group" aria-label={label}>
      {items.map(([k, name]) => (
        <button key={k} aria-pressed={value === k} onClick={() => set(k)}>
          {name}
        </button>
      ))}
    </div>
  )
}
export function initialSettings(data) {
  const admin = data.user.role === 'admin'
  return {
    span: 6,
    departmentId: admin ? '' : data.departments.find((d) => d.name === data.user.department)?.id,
    metric: 'head',
    columns: defaultColumns(admin),
  }
}

// Keep at most 24 historical, aggregate months in this mounted view. Never persist results.
function useMonths({ months, scope, revision, today, nonce }) {
  const [state, setState] = useState({})
  const memo = useRef()
  // A live update must not dismiss an export conflict while the user is reading
  // it. Retry, changing dates, or changing scope explicitly opens a new snapshot.
  const selection = JSON.stringify([months, scope, today, nonce])
  const key = state.error && selection === state.selection ? state.key : JSON.stringify([selection, revision])
  useEffect(() => {
    const ctrl = new AbortController()
    const read = (path) => api('workforce/' + path, undefined, { signal: ctrl.signal })
    let items = {}
    async function readMonths() {
      try {
        const check = await read('check')
        if (ctrl.signal.aborted) return
        if (check.scope !== scope || check.today !== today)
          throw Object.assign(Error('当前日期或管理范围已变化，请刷新数据'), { status: 409 })
        if (memo.current?.revision !== check.revision)
          memo.current = { revision: check.revision, data: new Map() }
        const cache = memo.current.data
        const update = () => setState({ key, items: { ...items }, revision: check.revision })
        for (const month of months) if (cache.has(month)) items[month] = cache.get(month)
        update()
        for (const month of [...months].reverse()) {
          if (items[month]) continue
          const row = await read('month?' + new URLSearchParams({ month, revision: check.revision }))
          if (ctrl.signal.aborted) return
          if (row.revision !== check.revision || month !== row.month)
            throw Object.assign(Error('读取的月份或版本已变化，请刷新数据'), { status: 409 })
          items[month] = row
          if (!row.live) {
            if (cache.size >= 24) cache.delete(cache.keys().next().value)
            cache.set(month, row)
          }
          update()
        }
      } catch (e) {
        if (ctrl.signal.aborted) return
        if ([401, 403, 409].includes(e.status)) {
          items = {}
          memo.current = null
        }
        setState({ key, selection, items, error: e.message })
      }
    }
    const timer = setTimeout(readMonths, 60)
    return () => {
      clearTimeout(timer)
      ctrl.abort()
    }
  }, [key])
  function invalidate(message) {
    memo.current = null
    setState({ key, selection, items: {}, error: message })
  }
  return { ...(state.key === key ? state : { key, items: {} }), invalidate }
}

function provenance(row, admin, unitName) {
  if (!row.raw) return row.unknown ? '未找到对应记录，部分历史部门仅计入全公司' : '未找到对应记录'
  return [
    row.current ? '未完月，入离职含当月登记计划' : '',
    row.name && row.name !== unitName ? '归集部门名为' + row.name : '',
    !admin ? '仅含当前可见人员' : '',
    row.estimated ? '按档案估算 ' + row.estimated + ' 人' : '',
    row.unknown ? '部分历史部门仅计入全公司' : '',
    !row.raw.recorded ? '无考勤记录' : '',
    admin && !row.raw.paid ? '无已发工资单' : '',
  ]
    .filter(Boolean)
    .join('，')
}
function exportTrend(rows, keys, admin, unitName) {
  const labels = keys.map((k) => fields[k][0] + '（' + fields[k][1] + '）')
  const includeRate = keys.includes('rate') && (!keys.includes('present') || !keys.includes('scheduled'))
  const main = [
    '月份',
    '当前范围',
    '归集部门名',
    ...labels,
    ...(includeRate ? ['到岗依据（签到 / 应到人日）'] : []),
    '归集依据',
    '人数截止日',
    '锁定时间',
    '数据说明',
  ]
  const values = rows.map((row) => [
    row.month,
    unitName,
    row.name || '',
    ...keys.map((k) => format(row.raw, k, true)),
    ...(includeRate
      ? [row.raw?.scheduled ? '签到 ' + row.raw.present + ' / 应到 ' + row.raw.scheduled : '']
      : []),
    basis(row, admin),
    row.observedTo || '',
    row.lockedAt || '',
    provenance(row, admin, unitName),
  ])
  download('人力经营趋势_' + rows[0].month + '_' + rows.at(-1).month, [main, ...values])
}
function Details({ rows, keys, admin, unitName, edit, inspect }) {
  return (
    <section className="paper wf-detail">
      <div className="wf-head">
        <div>
          <h2>逐月明细</h2>
          <p>选择月份核对口径。“—”表示无对应记录或缺少计算条件。</p>
        </div>
        <button className="act" onClick={edit}>
          <Columns3 />
          选择列
        </button>
      </div>
      <div className="wf-cards">
        {[...rows].reverse().map((row, i) => (
          <details key={row.month} open={i === 0}>
            <summary>
              <span>{row.month}</span>
              <span>
                {fields[keys[0]][0]} {row.waiting ? '…' : format(row.raw, keys[0])}
              </span>
              <ChevronDown size={16} />
            </summary>
            <dl>
              {keys.map((k) => (
                <div key={k}>
                  <dt>
                    {fields[k][0]}（{fields[k][1]}）
                  </dt>
                  <dd>{row.waiting ? '…' : format(row.raw, k)}</dd>
                </div>
              ))}
            </dl>
            <div>
              <p>
                {basis(row, admin)}
                {row.current && ' · 截至 ' + row.observedTo?.slice(5)}
                {!!row.estimated && ' · 估算 ' + row.estimated + ' 人'}
              </p>
              <button className="link" disabled={row.waiting} onClick={() => inspect(rows.length - 1 - i)}>
                核对口径
              </button>
            </div>
          </details>
        ))}
      </div>
      <div className="scrolltable wf-table" tabIndex={0} role="region" aria-label="逐月人力指标">
        <table>
          <thead>
            <tr>
              <th scope="col">月份</th>
              {keys.map((k) => (
                <th scope="col" key={k}>
                  {fields[k][0]}
                  <small>（{fields[k][1]}）</small>
                </th>
              ))}
              <th scope="col">归集依据</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={row.month}>
                <th scope="row">
                  <button className="link" onClick={() => inspect(i)} disabled={row.waiting}>
                    {row.month}
                  </button>
                </th>
                {keys.map((k) => (
                  <td key={k}>{row.waiting ? '…' : format(row.raw, k)}</td>
                ))}
                <td>
                  {basis(row, admin)}
                  {row.current && ' · 截至 ' + row.observedTo?.slice(5)}
                  {!!row.estimated && ' · 估算 ' + row.estimated + ' 人'}
                  {!!row.name && row.name !== unitName && ' · ' + row.name}
                  {!row.raw && !row.waiting && ' · 无记录'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}
export default function Workforce({ data, settings, setSettings, end, setEnd, notify, openMonth, refresh }) {
  const { user, today, revision } = data
  const { metric, span, departmentId, columns } = settings
  const admin = user.role === 'admin'
  const scope = admin ? '' : data.departments.find((d) => d.name === user.department)?.id
  const unit = admin ? departmentId : scope
  const unitName = unit ? data.departments.find((d) => d.id === unit)?.name || '部门已变更' : '全公司'
  const months = Array.from({ length: span }, (_, i) => monthOf(end, i + 1 - span))
  const current = today.slice(0, 7)
  const [draft, setDraft] = useState(end)
  useEffect(() => setDraft(end), [end])
  const [nonce, reload] = useState(0),
    [chosen, setChosen] = useState(''),
    [dialog, show] = useState('')
  const [exporting, setExporting] = useState(false)
  const exportingRef = useRef()
  const result = useMonths({ months, scope, revision, today, nonce })
  const views = useRemote(dialog === 'views' ? 'workforce/views' : null, revision)
  const rows = series(months, result.items, unit, admin)
  const index = months.includes(chosen) ? months.indexOf(chosen) : months.length - 1
  const loaded = Object.keys(result.items).length
  const ready = loaded === span && !result.error
  const estimated = rows.filter((r) => r.estimated > 0).length
  const unknown = rows.some((r) => r.unknown)
  const locked = rows.filter((r) => r.lockedAt).length
  const missing = rows.filter((r) => !r.waiting && !r.raw).length
  const close = () => show('')
  const open = () => {
    close()
    openMonth(rows[index].month)
  }
  function update(patch) {
    if ('span' in patch || 'departmentId' in patch) setChosen('')
    setSettings((p) => ({ ...p, ...patch }))
  }
  function chooseDate(value) {
    if (!/^(19|20|21)\d\d-(0[1-9]|1[0-2])$/.test(value) || value > current || value < '1900-12') {
      return
    }
    setChosen('')
    setEnd(value)
  }
  function restart() {
    reload((n) => n + 1)
    refresh().catch((e) => notify(e.message))
  }
  useEffect(() => {
    setExporting(false)
    return () => exportingRef.current?.abort()
  }, [result.key, unit, columns])
  useEffect(() => {
    if (rows[index].waiting && dialog === 'method') close()
  }, [rows[index].waiting, dialog])
  async function exportNow() {
    if (!ready || exporting || draft !== end) return
    setExporting(true)
    const ctrl = new AbortController()
    exportingRef.current = ctrl
    try {
      // Missing-punch flags can change when a shift ends even if the database is untouched.
      for (const prior of Object.values(result.items).filter((x) => x.live)) {
        const path =
          'workforce/month?' + new URLSearchParams({ month: prior.month, revision: result.revision })
        const fresh = await api(path, undefined, { signal: ctrl.signal })
        if (JSON.stringify(fresh.rows) !== JSON.stringify(prior.rows))
          throw Error('班次状态已变化，请重新加载趋势后再导出')
      }
      await api('workforce/check?revision=' + result.revision, undefined, { signal: ctrl.signal })
      if (!ctrl.signal.aborted) {
        exportTrend(rows, columns, admin, unitName)
        notify('已导出 ' + rows.length + ' 个月的趋势明细')
      }
    } catch (e) {
      if (!ctrl.signal.aborted) {
        result.invalidate(e.message)
        notify('未导出文件，请重新核对报表')
      }
    } finally {
      if (!ctrl.signal.aborted) setExporting(false)
    }
  }
  return (
    <div className="wf-trends">
      <div className="wf-toolbar">
        <div className="wf-filters">
          <label>
            结束月
            <input
              type="month"
              value={draft}
              aria-invalid={draft !== end}
              min="1900-12"
              max={current}
              placeholder="年-月"
              onChange={(e) => {
                setDraft(e.target.value)
                chooseDate(e.target.value)
              }}
              onBlur={() => {
                if (draft !== end) {
                  setDraft(end)
                  notify('请选择 1900 年 12 月至本月之间的结束月')
                }
              }}
            />
          </label>
          <Segment
            label="趋势跨度"
            items={[3, 6, 12].map((i) => [i, i + ' 个月'])}
            value={span}
            set={(span) => update({ span })}
          />
          {admin ? (
            <label>
              部门
              <select value={departmentId} onChange={(e) => update({ departmentId: e.target.value })}>
                <option value="">全公司</option>
                {data.departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <strong>{unitName}</strong>
          )}
        </div>
        <div className="buttons">
          <button className="act" onClick={() => show('views')}>
            <Bookmark />
            我的视图
          </button>
          <button
            className="act primary"
            disabled={!ready || exporting || missing === span || draft !== end}
            onClick={exportNow}
          >
            <Download />
            {exporting ? '核对版本…' : '导出趋势'}
          </button>
        </div>
      </div>
      <div className="wf-status">
        <span role="status">
          {months[0]} 至 {end}
          {' · '}
          {ready
            ? locked
              ? locked + ' 个月已锁定'
              : '尚无锁月快照'
            : (result.error ? '已暂停' : '正在读取') + ' ' + loaded + ' / ' + span + ' 个月'}
        </span>
        {ready && (
          <button className="link" onClick={restart}>
            <RefreshCw size={14} />
            刷新数据
          </button>
        )}
      </div>
      {result.error && (
        <div className="wf-error" role="alert">
          {result.error}
          <button className="act" onClick={restart}>
            重新加载
          </button>
        </div>
      )}
      <Summary {...{ rows, ready, metric, admin }} choose={(metric) => update({ metric })} />
      <Chart
        {...{ admin, rows, metric, index }}
        setMetric={(metric) => update({ metric })}
        setIndex={(i) => setChosen(months[i])}
        inspect={() => show('method')}
        openMonth={open}
      />
      <div className="wf-note">
        {end === current && (
          <p>本月在职和应到统计截至 {today}，入离职与已批申请按整月统计，可能含未到岗人员。</p>
        )}
        {ready && estimated > 0 && (
          <p>
            {estimated}{' '}
            个月存在月末任职记录缺失，部分人员按归集时档案估算部门和试用状态。可在逐月明细查看人数。
          </p>
        )}
        {unknown && <p>部分历史记录缺少可靠部门编号，仅计入全公司，按部门查看时不纳入。</p>}
        {ready && missing > 0 && (
          <p>
            {missing === span
              ? '此范围内没有匹配的记录，可调整结束月或查看范围。'
              : missing + ' 个月无对应记录，区间统计仅包含可用月份。'}
          </p>
        )}
      </div>
      <Details
        {...{ rows, admin, unitName }}
        keys={columns}
        edit={() => show('columns')}
        inspect={(i) => {
          setChosen(months[i])
          show('method')
        }}
      />
      {dialog === 'method' && !rows[index].waiting && (
        <Method
          {...{ admin, unitName, close }}
          row={rows[index]}
          openMonth={open}
          breakdown={!unit ? result.items[rows[index].month]?.rows : null}
          departments={data.departments}
          metric={metric}
          selectUnit={(departmentId) => {
            close()
            setSettings((p) => ({ ...p, departmentId }))
          }}
        />
      )}
      {dialog === 'columns' && (
        <Columns
          {...{ admin, close }}
          selected={columns}
          apply={(columns) => {
            update({ columns })
            close()
          }}
        />
      )}
      {dialog === 'views' && (
        <Views
          {...{ settings, close }}
          request={views}
          departments={data.departments}
          apply={(item) => {
            if (
              item.options.departmentId &&
              !data.departments.some((d) => d.id === item.options.departmentId)
            ) {
              notify('视图中的部门已变更，请重新选择')
              return
            }
            update(item.options)
            reload((n) => n + 1)
            close()
            notify('已套用“' + item.name + '”')
          }}
          saved={(message) => {
            close()
            notify(message)
            restart()
          }}
        />
      )}
    </div>
  )
}
