import React, { useState } from 'react'
import { RefreshCw, ClipboardCheck } from 'lucide-react'
import { Modal, RemoteStatus } from './ui'
import { WorkspaceTable, Tag } from './Table'
import { useRemote } from './remote'
import { addDays } from './shared'
import './qualifications.css'

export function EligibilitySummary({ value: x }) {
  if (!x?.total) return null
  return (
    <div className="eq-preview">
      <strong>
        排班资格 · {x.affected ? x.people + ' 人、' + x.affected + ' 人次需核对' : '已设要求中未发现缺口'}
      </strong>
      {x.unconfigured > 0 && <span>{x.unconfigured} 人次未设岗位要求，需自行确认。</span>}
      {x.affected > 0 && (
        <details>
          <summary>查看资格提醒（{x.items.length} 项）</summary>
          {x.items.map((r) => (
            <p key={r.evidence}>
              {r.name} {r.code}　{r.title} · {r.reason} · {r.days.length} 人次
              <br />
              {r.days.join('、')}
            </p>
          ))}
        </details>
      )}
      <span>仅检查本次新增或调整的今后工作班次，正式上岗前须核对原证与实际任务。</span>
    </div>
  )
}

function Followup({ row, start, end, api, close, notify, reload, d }) {
  const [note, write] = useState(''),
    [busy, setBusy] = useState(false),
    [error, fail] = useState('')
  const editable = !row.note && row.employeeId !== d.user.employeeId
  async function submit() {
    setBusy(true)
    fail('')
    try {
      await api('schedule/qualification', { start, end, evidence: row.evidence, note })
      close()
      reload()
      notify('已登记跟进意见，资格提醒仍保留')
    } catch (err) {
      fail(err.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title="核对班次资格"
      className="eq-detail"
      close={close}
      busy={busy}
      error={error}
      actions={
        editable ? (
          <button className="act primary" type="button" disabled={busy || !note.trim()} onClick={submit}>
            登记跟进
          </button>
        ) : null
      }
    >
      <div className="wide eq-identity">
        <strong>
          {row.name} · {row.code}
        </strong>
        <span>
          {row.department} · {row.position}
        </span>
      </div>
      <div className="wide eq-preview">
        <strong>
          {row.title} · {row.reason}
        </strong>
        {row.due && <span>复审截止 {row.due}</span>}
        <span>需核对的开班日（{row.days.length} 天）</span>
        <span>{row.days.join('、')}</span>
      </div>
      {row.note ? (
        <div className="wide eq-note">
          <strong>
            已登记跟进 · {row.note.owner} · {row.note.createdAt}
          </strong>
          <p>{row.note.note}</p>
        </div>
      ) : editable ? (
        <label className="wide">
          跟进意见
          <textarea
            value={note}
            rows={3}
            maxLength={500}
            onChange={(e) => write(e.target.value)}
            placeholder="记录补训、复审、换班或调整工作内容的计划，不填写证件号码"
          />
        </label>
      ) : (
        <div className="wide">本人记录请其他主管或管理员复核。</div>
      )}
      {!!row.history?.length && (
        <details className="wide eq-note">
          <summary>其他班表的跟进意见（{row.history.length} 条，仅供参考）</summary>
          {row.history.map((h) => (
            <p key={h.evidence}>
              {h.begin} 至 {h.finish} · {h.owner} · {h.createdAt}
              <br />
              {h.note}
            </p>
          ))}
        </details>
      )}
      <span className="wide hint">
        记录仅适用于本次班次与凭据组合，不授予上岗资格。跨日、换区间或依据变化后，核对范围可能改变。
      </span>
    </Modal>
  )
}

export default function Qualifications({ d, api, go, notify, date }) {
  const seed = date < d.today ? d.today : date
  const [start, setStart] = useState(seed),
    [end, setEnd] = useState(addDays(seed, 30))
  const [search, setSearch] = useState(''),
    [kind, setKind] = useState(''),
    [filter, setFilter] = useState(''),
    [selected, select] = useState(null)
  const valid = start && end && start >= d.today && end >= start && addDays(start, 61) >= end
  const req = useRemote(
    valid ? 'schedule/qualification?' + new URLSearchParams({ start, end }) : null,
    d.revision,
  )
  const result = req.result
  const items = result?.items || []
  const q = search.trim().toLowerCase()
  const rows = items
    .filter(
      (r) =>
        (!kind || r.kind === kind) &&
        (!filter || filter === (r.note ? '已跟进' : '待跟进')) &&
        [r.name, r.code, r.title, r.department, r.position, r.reason].join(' ').toLowerCase().includes(q),
    )
    .map((x) => ({ ...x, id: x.evidence }))
  const period = (days) => {
    setStart(d.today)
    setEnd(addDays(d.today, days - 1))
  }
  const cols = [
    [
      '员工',
      (r) => r.name,
      (name, r) => (
        <span className="eq-identity">
          <strong>{name}</strong>
          <small>
            {r.code} · {r.position}
          </small>
        </span>
      ),
    ],
    [
      '岗位要求',
      (r) => r.title,
      (v, r) => (
        <span className="eq-identity">
          {v}
          <small>
            {r.kind}
            {r.due ? ' · 复审截止 ' + r.due : ''}
          </small>
        </span>
      ),
    ],
    ['需核对原因', 'reason'],
    ['首个开班日', 'begin'],
    ['班次数', (r) => r.days.length],
    ['跟进', (r) => (r.note ? '已跟进' : '待跟进'), (v) => <Tag>{v}</Tag>],
  ]
  return (
    <div className="eq-board">
      <div className="eq-toolbar">
        <label>
          开班日期从
          <input type="date" value={start} min={d.today} onChange={(e) => setStart(e.target.value)} />
        </label>
        <label>
          开班日期至
          <input
            type="date"
            value={end}
            min={start || d.today}
            max={start ? addDays(start, 61) : undefined}
            onChange={(e) => setEnd(e.target.value)}
          />
        </label>
        <button className="act" onClick={() => period(7)}>
          未来 7 天
        </button>
        <button className="act" onClick={() => period(31)}>
          未来 31 天
        </button>
        <button className="act" disabled={!valid || req.loading} onClick={req.retry}>
          <RefreshCw />
          重新核对
        </button>
      </div>
      {!valid ? (
        <p className="err" role="alert">
          请从今天起选择 1 到 62 天。
        </p>
      ) : (
        <RemoteStatus request={req}>
          {result && (
            <>
              <div className="eq-dashboard">
                {[
                  ['工作班次', result.total + ' 人次'],
                  ['未设要求', result.unconfigured + ' 人次'],
                  ['需核对', result.people + ' 人 · ' + result.affected + ' 人次'],
                  ['待跟进', items.filter((r) => !r.note).length + ' 项'],
                ].map(([k, v]) => (
                  <div key={k}>
                    <span>{k}</span>
                    <strong>{v}</strong>
                  </div>
                ))}
              </div>
              <div className="eq-scope">
                <p>
                  按现岗位检查已排班次。夜班查到次日，休息和整班请假不计入。同一班次缺多项资格，人数和人次去重。登记意见后提醒仍保留。
                </p>
                <button className="link" onClick={() => go('人才发展', '岗位资格')}>
                  <ClipboardCheck size={15} /> 查看岗位要求
                </button>
              </div>
              <div className="eq-toolbar eq-search">
                <input
                  type="search"
                  aria-label="搜索班次资格"
                  placeholder="搜索姓名、工号、岗位或要求"
                  maxLength={100}
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
                <select aria-label="要求类型" value={kind} onChange={(e) => setKind(e.target.value)}>
                  <option value="">全部类型</option>
                  <option>课程</option>
                  <option>证照</option>
                  <option>任职</option>
                </select>
                <select aria-label="资格跟进状态" value={filter} onChange={(e) => setFilter(e.target.value)}>
                  <option value="">全部跟进状态</option>
                  <option>待跟进</option>
                  <option>已跟进</option>
                </select>
                <button
                  className="link"
                  onClick={() => {
                    setSearch('')
                    setKind('')
                    setFilter('')
                  }}
                >
                  清除筛选
                </button>
              </div>
              <WorkspaceTable
                key={[start, end, search, kind, filter].join('|')}
                {...{ rows, cols }}
                caption="班次资格缺口"
                empty={
                  !result.total
                    ? '所选日期还没有工作班次。可先到周排班或周期排班安排人员。'
                    : items.length
                      ? '没有匹配的资格提醒，请调整筛选。'
                      : '已设要求中未发现缺口。未设要求的岗位仍需人工确认。'
                }
                action={(r) => (
                  <div className="rowActions">
                    <button onClick={() => select(r)}>{r.note ? '查看意见' : '核对跟进'}</button>
                    <button onClick={() => go('人才发展', { mode: '岗位资格', employeeId: r.employeeId })}>
                      岗位资格
                    </button>
                  </div>
                )}
              />
              <p className="eq-caption">
                统计范围为所选日期内可见的全部班次。筛选仅作用于提醒列表。以实际任务和原证为准，本页不认定可上岗，不改变打卡、报工和薪酬。
              </p>
            </>
          )}
        </RemoteStatus>
      )}
      {selected && (
        <Followup
          {...{ row: selected, start, end, api, d, notify, close: () => select(null), reload: req.retry }}
        />
      )}
    </div>
  )
}
