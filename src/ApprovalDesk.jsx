import React, { useState, useRef, useEffect } from 'react'
import { ListChecks, BellRing } from 'lucide-react'
import { Modal, RemoteStatus } from './ui'
import { useRemote } from './remote'
import { person } from './shared'
import { workTypes, stageNames, flowLabel } from '../shared/workflow'
import './approvalDesk.css'

export function Reminder({ info, r, busy, send }) {
  if (!info) return null
  return (
    <div className="wide ad-reminder">
      <span role="status">
        {info.available
          ? '向当前节点的审批人发送站内提醒，每 24 小时一次。'
          : '已发送站内提醒，' + info.next + ' 后可再次提醒。'}
      </span>
      {info.available && (
        <button disabled={busy} type="button" className="act" onClick={send}>
          <BellRing />
          提醒审批人
        </button>
      )}
    </div>
  )
}
export function BatchTrigger(props) {
  const [shown, set] = useState(false)
  return (
    <>
      <button className="act" onClick={() => set(true)}>
        <ListChecks />
        批量审批
      </button>
      {shown && <Batch {...props} close={() => set(false)} />}
    </>
  )
}
function Identity({ e, r }) {
  return (
    <span className="ad-person">
      <strong>{e.name || '待核对'}</strong>
      <span>
        {e.code} · {e.department}
      </span>
      <span>{stageNames[r.stage]}</span>
    </span>
  )
}
function Batch({ data: d, api, refresh, notify, close, filters }) {
  const [type, setType] = useState(workTypes.includes(filters.type) ? filters.type : '加班')
  const [q, setQ] = useState(filters.q || ''),
    [page, setPage] = useState(1),
    [selected, setSelected] = useState([])
  const [state, setState] = useState(null),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('')
  const [note, setNote] = useState(''),
    [ack, setAck] = useState(false),
    [stale, setStale] = useState(false)
  const [department, setDept] = useState(filters.department || '')
  const [start, setStart] = useState(filters.start || ''),
    [end, setEnd] = useState(filters.end || '')
  const query = { type, page, pageSize: 25, q: q.trim(), department, start, end, queue: '待我审批' }
  const bound = person(d, filters.employeeId)
  if (filters.employeeId) query.employeeId = filters.employeeId
  const req = useRemote(
    !state ? 'list/requests?' + new URLSearchParams(query) : null,
    d.revision,
    q ? 140 : 0,
  )
  const { items: rows = [], total = 0 } = req.result || {}
  const stage = selected[0]?.stage,
    count = selected.length
  const anchor = useRef(null)
  useEffect(() => {
    const area = anchor.current?.closest('.fields')
    if (area) area.scrollTop = 0
    if (state) anchor.current?.focus({ preventScroll: true })
  }, [state, page])
  function change(fn, v) {
    setError('')
    setPage(1)
    fn(v)
    setSelected([])
    setStale(false)
    setAck(false)
  }
  function update(r, on) {
    setError('')
    setStale(false)
    setSelected((prev) =>
      on ? [...prev, { id: r.id, version: r.version, stage: r.stage }] : prev.filter((x) => x.id !== r.id),
    )
  }
  const reselect = () => {
    setSelected([])
    setState(null)
    setAck(false)
    setStale(false)
    setError('')
    setPage(1)
    req.retry()
  }
  async function submit() {
    if (busy || !count || stale) return
    setError('')
    setBusy(true)
    try {
      const items = selected.map(({ id, version }) => ({ id, version }))
      if (!state) {
        const result = await api('approval/batch-preview', { items })
        setState(result)
        setAck(false)
        return
      }
      if (!ack || !note.trim()) throw Error('请填写共同意见，并确认已经逐笔核对')
      const done = await api('approval/batch', {
        items,
        confirmed: ack,
        comment: note,
        issuedAt: state.issuedAt,
        token: state.token,
      })
      close()
      try {
        await refresh()
        notify(done.count + ' 单已通过' + (done.next === 'hr' ? '初审，等待管理员终审' : '并生效'))
      } catch {
        notify('已保存审批结果，请刷新核对')
      }
    } catch (err) {
      const changed = [403, 404, 409].includes(err.status)
      setStale(changed)
      setError((changed ? '整批未提交。' : '') + err.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      className="ad-dialog"
      title={state ? '确认批量审批' : '批量审批'}
      close={close}
      busy={busy}
      error={error}
      actions={
        <>
          {state && !stale && (
            <button
              type="button"
              className="act"
              disabled={busy}
              onClick={() => {
                setState(null)
                setError('')
                setAck(false)
              }}
            >
              返回选择
            </button>
          )}
          {stale ? (
            <button type="button" className="act primary" onClick={reselect}>
              刷新重选
            </button>
          ) : (
            <button
              type="button"
              className="act primary"
              disabled={busy || !count || (!!state && (!ack || !note.trim()))}
              onClick={submit}
            >
              {busy ? '核对中…' : state ? '通过 ' + count + ' 单' : '预检 ' + count + ' 单'}
            </button>
          )}
        </>
      }
    >
      <div ref={anchor} tabIndex={-1} className="wide ad-status">
        <strong>
          {state ? type + ' · ' + count + ' 单 · ' + stageNames[stage] : '仅列出待我审批的考勤申请'}
        </strong>
        <span>
          {state
            ? (stage === 'manager' ? '本次仅完成初审，仍需管理员终审。' : '通过后立即生效。') +
              ' 如有一单不符，整批都不提交。'
            : '相同类型、同一节点每次最多 25 单。更改筛选会清空勾选。'}
        </span>
      </div>
      {state ? (
        <>
          <ol className="ad-lines wide">
            {state.rows.map((r, i) => (
              <li key={r.id}>
                <Identity e={r} r={r} />
                <strong>
                  {i + 1}. {flowLabel(r)}
                </strong>
                {r.type === '补卡' && (
                  <span>
                    原打卡　{r.original?.inTime || '未打'} 至 {r.original?.outTime || '未打'}
                  </span>
                )}
                {r.type === '请假' && (
                  <span>
                    扣假 {r.hours} 小时 {r.segment}
                    {r.off.length ? ' · 排除休息日 ' + r.off.join('、') : ''}
                  </span>
                )}
                {!!r.otherHours && <span>同日其他已通过或待批加班合计 {r.otherHours} 小时</span>}
                <span className="ad-reason">{r.reason || '未填写事由'}</span>
                <span>
                  提交人　{r.submitterName || '未登记'}　{r.createdAt?.slice(0, 16)}
                </span>
                {r.earlier && (
                  <span className="ad-reason">
                    初审　{r.earlier.actor}　{r.earlier.comment || '通过'}
                  </span>
                )}
              </li>
            ))}
          </ol>
          <label className="wide">
            共同审批意见（每位申请人均可见）
            <textarea
              value={note}
              maxLength={500}
              disabled={busy}
              onChange={(e) => setNote(e.target.value)}
              rows={2}
              placeholder="填写本批通用意见，请勿写入其他人的隐私"
            />
          </label>
          <label className="check wide">
            <input
              type="checkbox"
              checked={ack}
              disabled={busy || stale}
              onChange={(e) => setAck(e.target.checked)}
            />
            我已逐笔核对上述 {count} 单，确认通过当前审批节点
          </label>
        </>
      ) : (
        <>
          <div className="ad-filters wide">
            <label>
              批量申请类型
              <select
                value={type}
                onChange={(e) => {
                  change(setType, e.target.value)
                  setNote('')
                }}
              >
                {['加班', '补卡', '请假'].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
            </label>
            <label>
              搜索待审批申请
              <input
                type="search"
                value={q}
                onChange={(e) => change(setQ, e.target.value)}
                placeholder="姓名、工号或事由"
              />
            </label>
            {d.user.role === 'admin' && (
              <label>
                部门
                <select value={department} onChange={(e) => change(setDept, e.target.value)}>
                  <option value="">全部部门</option>
                  {d.departments.map((x) => (
                    <option key={x.id}>{x.name}</option>
                  ))}
                </select>
              </label>
            )}
            <details className="wide">
              <summary>
                {start || end ? (start || '不限') + ' 至 ' + (end || '不限') : '按申请日期筛选'}
              </summary>
              <div>
                <label>
                  开始日期
                  <input type="date" value={start} onChange={(e) => change(setStart, e.target.value)} />
                </label>
                <label>
                  结束日期
                  <input type="date" value={end} onChange={(e) => change(setEnd, e.target.value)} />
                </label>
              </div>
            </details>
          </div>
          {filters.employeeId && (
            <span className="wide">
              仅显示 {bound.name} {bound.code} 的申请
            </span>
          )}
          <div className="wide ad-meta">
            <span role="status">
              {req.result ? '共 ' + total + ' 单 · ' : ''}已选 {count} 单 {stage && ' · ' + stageNames[stage]}
            </span>
            {count > 0 && (
              <button
                type="button"
                className="link"
                onClick={() => {
                  setSelected([])
                  setError('')
                  setStale(false)
                }}
              >
                清空选择
              </button>
            )}
          </div>
          <div className="wide ad-lines">
            <RemoteStatus request={req}>
              {rows.length ? (
                rows.map((r) => {
                  const checked = selected.some((x) => x.id === r.id),
                    e = person(d, r.employeeId)
                  const excluded = !checked && (count >= 25 || (stage && stage !== r.stage))
                  return (
                    <label
                      key={r.id}
                      className={
                        'ad-check' + (checked ? ' ad-chosen' : '') + (excluded ? ' ad-excluded' : '')
                      }
                    >
                      <input
                        type="checkbox"
                        disabled={!!excluded || busy}
                        checked={checked}
                        onChange={(evt) => update(r, evt.target.checked)}
                      />
                      <span className="ad-item">
                        <Identity e={e} r={r} />
                        <strong>{flowLabel(r)}</strong>
                        <span className="ad-reason">{r.reason || '未填写事由'}</span>
                        {excluded && (
                          <span>{stage !== r.stage ? '审批节点不同，请另开一批' : '已达到本批上限'}</span>
                        )}
                      </span>
                    </label>
                  )
                })
              ) : (
                <div className="empty">当前没有待您处理的{type}申请</div>
              )}
            </RemoteStatus>
          </div>
          {(total > 25 || page > 1) && (
            <div className="wide ad-meta">
              <button type="button" className="act" disabled={page === 1} onClick={() => setPage(page - 1)}>
                上一页
              </button>
              第 {page} 页
              <button
                type="button"
                className="act"
                disabled={page * 25 >= total}
                onClick={() => setPage(page + 1)}
              >
                下一页
              </button>
            </div>
          )}
        </>
      )}
    </Modal>
  )
}
