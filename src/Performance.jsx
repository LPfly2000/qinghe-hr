import React, { useState, useEffect, useRef } from 'react'
import { useNativeDialog } from './ui'
import { Search, Plus, Download, X, LockKeyhole, History, Flag } from 'lucide-react'
import { WorkspaceTable, Tag, exportRows } from './Table'
import { addDays, person, summary } from './shared'
import './performance.css'
import { CycleEditor } from './PerformanceCycle'

const groupKey = (r) => JSON.stringify([r.employeeId, r.period])
const editor = (d, r) => d.user.role !== 'staff' && d.user.employeeId !== r.employeeId
const state = (r) => (r.locked ? '已冻结' : r.score == null ? '待评分' : r.response || '待确认')
export default function Performance({ data: d, open, api, notify, selectRange, initialFilter }) {
  const [query, Q] = useState(initialFilter?.q || ''),
    [status, S] = useState(typeof initialFilter === 'string' ? initialFilter : ''),
    [dep, D] = useState(''),
    [meta, set] = useState(null),
    [error, fail] = useState('')
  const periods = d.periods || [...new Set(d.reviews.map((r) => r.period))]
  const range = d.range || ''
  const selected = range ? [range] : d.recent || periods.slice(0, 2)
  useEffect(() => {
    let active = true
    fail('')
    set(null)
    const params = new URLSearchParams({ a: selected[0] || '', b: selected[1] || '' })
    api('performance/overview?' + params).then(
      (x) => {
        if (active) set(x)
      },
      (e) => {
        if (active) fail(e.message)
      },
    )
    return () => {
      active = false
    }
  }, [d])
  const pending = new Map((meta?.attention || []).map((x) => [x.period, x]))
  for (const { period, count } of meta?.draftPeriods || [])
    pending.set(period, { period, appeals: 0, tasks: 0, ...pending.get(period), drafts: count })
  const outstanding = [...pending.values()].filter((x) => !selected.includes(x.period))
  const people = new Map(d.employees.map((e) => [e.id, e]))
  const locks = new Set(meta?.locks.map(groupKey)),
    tasks = new Map(meta?.tasks.map((t) => [t.reviewId, t]))
  const drafts = new Set(meta?.drafts || [])
  const rows = d.reviews.map((r) => ({
    ...r,
    person: people.get(r.employeeId),
    locked: locks.has(groupKey(r)),
    task: tasks.get(r.id),
    draft: drafts.has(r.id),
  }))
  const matches = (r, s) =>
    !s ||
    state(r) === s ||
    (s === '我的暂存' && r.draft) ||
    (s === '待跟进' && r.task) ||
    (s === '逾期' && r.task?.due < d.today)
  const base = rows.filter(
    (r) =>
      (!initialFilter?.employeeId ||
        query !== initialFilter.q ||
        r.employeeId === initialFilter.employeeId) &&
      (!dep || r.person?.department === dep) &&
      [r.person?.name, r.person?.code, r.goal, r.period].some((v) =>
        v?.toLowerCase().includes(query.trim().toLowerCase()),
      ),
  )
  const filtered = base.filter((r) => matches(r, status))
  const name = (r) => r.person?.name + ' · ' + r.person?.code
  const exportCols = [
    ['员工姓名', (r) => r.person?.name],
    ['工号', (r) => r.person?.code],
    ['部门', (r) => r.person?.department],
    ['周期', 'period'],
    ['目标', 'goal'],
    ['权重', 'weight'],
    ['自评', 'selfScore'],
    ['评分', 'score'],
    ['周期汇总', (r) => summary(d, r.employeeId, r.period)],
    ['状态', state],
    ['反馈', 'feedback'],
    ['跟进状态', (r) => r.task?.status],
    ['跟进日期', (r) => r.task?.due],
  ]
  const cols = [
    ['员工', name],
    ['周期', 'period'],
    ['考核目标', 'goal'],
    ['权重', (r) => r.weight + '%'],
    ['自评', 'selfScore'],
    ['得分', 'score'],
    ['周期汇总', (r) => summary(d, r.employeeId, r.period)],
    ['状态', state, (v) => <Tag>{v}</Tag>],
    [
      '成长跟进',
      (r) => (r.task ? (r.task.due < d.today ? '逾期 · ' : '') + r.task.status + ' ' + r.task.due : '—'),
    ],
  ]
  const statuses = [
    ...(d.user.role === 'staff' ? [] : ['我的暂存']),
    '待评分',
    '待确认',
    '申请复核',
    '待重新确认',
    '已确认',
    '已冻结',
    '待跟进',
    '逾期',
  ]
  return (
    <section className="work perf">
      <div className="workhead">
        <div>
          <h1>绩效考核</h1>
          <p>
            {d.user.role === 'staff'
              ? '逐项目标自评，查看已发布的评分并确认或申请复核。'
              : '周期评分可先私下暂存。单项编辑保存后员工立即可见。'}
          </p>
        </div>
        <div className="buttons">
          <button
            className="act"
            disabled={!filtered.length || !meta}
            onClick={() => exportRows('考核明细', filtered, exportCols)}
          >
            <Download />
            导出
          </button>
          {d.user.role !== 'staff' && (
            <>
              <button className="act" onClick={() => open('reviews', { cycleMode: 'launch' })}>
                发起绩效周期
              </button>
              <button
                className="act primary"
                onClick={() => open('reviews', { period: range || d.today.slice(0, 7) })}
              >
                <Plus />
                新增考核目标
              </button>
            </>
          )}
        </div>
      </div>
      <div className="paper pf-metrics">
        {['', '待评分', '申请复核', '待跟进', '已冻结'].map((s) => (
          <button key={s} aria-pressed={status === s} onClick={() => S(s)}>
            {s || '全部目标'}
            <b>{base.filter((r) => matches(r, s)).length}</b>
          </button>
        ))}
      </div>
      <div className="paper">
        <div className="tools">
          <label className="query">
            <Search />
            <input
              aria-label="搜索当前列表"
              placeholder="搜索当前列表"
              value={query}
              onChange={(e) => Q(e.target.value)}
            />
          </label>
          <select
            aria-label="分类筛选"
            value={range}
            onChange={(e) => {
              S('')
              selectRange(e.target.value)
            }}
          >
            <option value="">最近两个周期</option>
            {periods.map((p) => (
              <option key={p}>{p}</option>
            ))}
          </select>
          {d.user.role === 'admin' && (
            <select aria-label="部门筛选" value={dep} onChange={(e) => D(e.target.value)}>
              <option value="">全部部门</option>
              {d.departments.map((x) => (
                <option key={x.id}>{x.name}</option>
              ))}
            </select>
          )}
          <select aria-label="考核状态" value={status} onChange={(e) => S(e.target.value)}>
            <option value="">全部状态</option>
            {statuses.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          <button
            className="link"
            onClick={() => {
              D('')
              S('')
              Q('')
              selectRange('')
            }}
          >
            重置
          </button>
        </div>
        {!!outstanding.length && (
          <div className="pf-more">
            <label>
              其他周期有未结事项
              <select
                aria-label="历史未结事项"
                value=""
                onChange={(e) => {
                  if (e.target.value) {
                    S('')
                    D('')
                    Q('')
                    selectRange(e.target.value)
                  }
                }}
              >
                <option value="">选择周期（{outstanding.length}）</option>
                {outstanding.map((x) => (
                  <option key={x.period} value={x.period}>
                    {x.period} · {x.appeals} 项复核 · {x.tasks} 项跟进
                    {x.drafts ? ' · ' + x.drafts + ' 项暂存' : ''}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        <div className="pf-caption">
          {selected.length ? '当前周期 · ' + selected.join('、') : '暂无考核周期'}　 ·
          按目标计数，导出包含筛选后的所有页。
        </div>
        {error ? (
          <div className="empty" role="alert">
            {error}，请刷新后重试
          </div>
        ) : !meta ? (
          <div className="empty" role="status">
            正在核对结果与跟进记录…
          </div>
        ) : (
          <WorkspaceTable
            key={JSON.stringify([query, dep, range, status])}
            rows={filtered}
            cols={cols}
            action={(r) => (
              <div className="rowActions">
                {!r.locked && r.employeeId === d.user.employeeId && r.response !== '申请复核' && (
                  <button onClick={() => open('self', r)}>{r.score == null ? '自评' : '回应'}</button>
                )}
                {!r.locked && r.score == null && editor(d, r) && r.person?.status !== '离职' && (
                  <button onClick={() => open('reviews', { id: r.id, cycleMode: 'score' })}>
                    {r.draft ? '继续暂存' : '周期评分'}
                  </button>
                )}
                {!r.locked && editor(d, r) && <button onClick={() => open('reviews', r)}>编辑</button>}
                <button onClick={() => open('reviews', { ...r, view: true })}>详情</button>
                {r.score != null && (
                  <button
                    onClick={() =>
                      open('requests', {
                        type: '晋升',
                        employeeId: r.employeeId,
                        reason: r.period + ' · ' + r.goal,
                        suggestedPeriod: r.locked ? r.period : undefined,
                      })
                    }
                  >
                    提名
                  </button>
                )}
              </div>
            )}
          />
        )}
      </div>
    </section>
  )
}

function Timeline({ events }) {
  return (
    <details className="wide pf-history">
      <summary>
        <History size={15} /> 变更与复核记录（{events.length}）
      </summary>
      {!events.length && <p>尚无升级后的操作记录。</p>}
      {events.map(({ action, actor, note, createdAt, before, after }, i) => (
        <section key={i}>
          <b>
            {action} · {actor}
          </b>
          <small>{createdAt}</small>
          {before?.goal && (
            <p>
              原记录　{before.goal} · {before.weight}% · {before.score ?? '未评'}
              <br />
              {before.feedback} {before.response} {before.reply}
            </p>
          )}
          {after.goal && (
            <p>
              本次记录　{after.goal} · {after.weight}% · {after.score ?? '未评'}
              <br />
              {after.feedback} {after.response} {after.reply}
            </p>
          )}
          {after.selfScore != null && (
            <p>
              自评 {after.selfScore} 分 · {after.selfNote}
            </p>
          )}
          {after.rows && (
            <p>
              当时汇总 {after.total} 分 ·{' '}
              {after.rows.map((x) => x.goal + ' ' + x.score + ' 分 × ' + x.weight + '%').join('，')}
            </p>
          )}
          {after.plan && (
            <p>
              {after.plan} · {after.due} · {after.status}
              <br />
              {after.evidence} {after.comment}
            </p>
          )}
          {note && note !== after.reply && <p>{note}</p>}
        </section>
      ))}
    </details>
  )
}

export function PerformanceEditor(props) {
  return props.modal.row.cycleMode ? <CycleEditor {...props} /> : <SingleEditor {...props} />
}
function SingleEditor({ modal, data: d, close, api, refresh, notify }) {
  const base = modal.row,
    existing = !!base.id,
    self = modal.key === 'self'
  const [form, set] = useState({
    period: d.today.slice(0, 7),
    weight: 100,
    ...base,
    response: base.response === '申请复核' ? '申请复核' : '已确认',
    reply: self ? '' : base.reply,
  })
  const [details, load] = useState(null),
    [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [lookup, find] = useState(''),
    [mode, change] = useState('')
  const dialog = useRef(null)
  useNativeDialog(dialog)
  useEffect(() => {
    let alive = true
    if (existing)
      api('performance/detail?id=' + encodeURIComponent(base.id)).then(
        (x) => {
          if (!alive) return
          if (x.row.version !== base.version) {
            fail('该目标已更新，请关闭后重新打开')
            return
          }
          load(x)
        },
        (e) => {
          if (alive) fail(e.message)
        },
      )
    return () => {
      alive = false
    }
  }, [])
  const current = details?.row || base,
    c = details?.cycle
  const me = current.employeeId === d.user.employeeId,
    canEdit = editor(d, current)
  const detail =
    existing && (base.view || c?.locked || (!self && !canEdit) || (self && current.response === '申请复核'))
  const title =
    mode ||
    (detail
      ? '考核详情'
      : self
        ? base.score == null
          ? '员工自评'
          : '回应评分'
        : existing
          ? '编辑考核目标'
          : '新增考核目标')
  const employee = person(d, current.employeeId)
  const people = d.employees.filter(
    (e) =>
      e.status !== '离职' &&
      editor(d, { employeeId: e.id }) &&
      (e.code + e.name + e.department).toLowerCase().includes(lookup.trim().toLowerCase()),
  )
  const task = details?.tasks.find((t) => t.status !== '已完成')
  const setMode = (m) => {
    fail('')
    set((f) => ({ ...f, due: addDays(d.today, 14), reason: '', plan: '', comment: '', evidence: '' }))
    change(m)
  }
  const write = (key, value) => {
    fail('')
    set((f) => ({ ...f, [key]: value }))
  }
  function field(k, label, type = 'text', required = false, min = 0, max = 100) {
    const attrs = { value: form[k] ?? '', required, onChange: (e) => write(k, e.target.value) }
    return (
      <label className={type === 'area' ? 'wide' : ''}>
        <span>
          {label}
          {required && <em> *</em>}
        </span>
        {Array.isArray(type) ? (
          <select {...attrs}>
            {type.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        ) : type === 'area' ? (
          <textarea {...attrs} rows="3" maxLength={2000} />
        ) : type === 'number' ? (
          <input {...attrs} type="number" min={min} max={max} step=".01" />
        ) : (
          <input {...attrs} type={type} min={type === 'date' ? d.today : undefined} />
        )}
      </label>
    )
  }
  const ready = !existing || !!details
  async function save(e) {
    e.preventDefault()
    if (busy || !ready || (detail && !mode)) return
    wait(true)
    fail('')
    try {
      if (mode === '冻结结果' || mode === '解冻结果') {
        await api('performance/freeze', {
          id: base.id,
          token: c.token,
          locked: !c.locked,
          reason: form.reason,
        })
      } else if (mode) {
        await api('performance/task', {
          id: base.id,
          action: mode,
          version: task?.version ?? base.version,
          taskId: task?.id,
          due: form.due,
          plan: form.plan,
          evidence: form.evidence,
          comment: form.comment,
        })
      } else if (self) {
        await api('self', {
          id: base.id,
          version: base.version,
          selfScore: form.selfScore,
          selfNote: form.selfNote,
          response: form.response,
          reply: form.reply,
        })
      } else {
        const { id, version, employeeId, period, goal, weight, score, feedback, resolution } = form
        await api('save', {
          key: 'reviews',
          row: { id, version, employeeId, period, goal, weight, score, feedback, resolution },
        })
      }
      close()
      const message = mode ? mode + '已记录' : !existing ? '目标已保存 · ' + form.period : '已保存'
      notify(message)
      try {
        await refresh()
      } catch {
        notify('已保存，刷新失败，请重新加载')
      }
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  const resolution = details?.events.find((x) => x.action === '复核处理')
  return (
    <dialog
      className="editor pf-editor"
      aria-label={title}
      ref={dialog}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <form onSubmit={save}>
        <header>
          <h2>{title}</h2>
          <button type="button" aria-label="关闭" onClick={close} disabled={busy}>
            <X size={19} />
          </button>
        </header>
        <div className="fields">
          {existing && (
            <div className="wide pf-intro">
              <b>
                {employee.name} · {employee.code}
              </b>
              　{base.period}
              <p>
                {base.goal} · 权重 {base.weight}%
              </p>
            </div>
          )}
          {!ready ? (
            !error && <p className="wide">正在加载最新考核记录…</p>
          ) : mode ? (
            <>
              {mode === '安排跟进' ? (
                <>
                  {field('plan', '行动计划', 'area', true)}
                  {field('due', '跟进日期', 'date', true)}
                </>
              ) : mode === '提交反馈' ? (
                <>
                  <div className="hint wide">
                    {task.plan} {task.comment}
                  </div>
                  {field('evidence', '完成情况与证明', 'area', true)}
                </>
              ) : ['验收通过', '退回补充'].includes(mode) ? (
                <>
                  <div className="hint wide">{task.evidence}</div>
                  {field('comment', '验收意见', 'area', true)}
                </>
              ) : (
                <>
                  <div className="hint wide">
                    本操作影响 {employee.name} 在 {base.period} 的全部 {c.count} 个目标。
                    {c.locked ? '解冻后可更正，变更历史和原结论将保留。' : '冻结后无法直接修改评分或回应。'}
                    当前综合得分 {c.total} 分。
                    {!c.locked &&
                      c.rows.some((x) => !x.response) &&
                      '仍有目标尚未收到首次回应，请先确认已完成沟通。'}
                  </div>
                  {field('reason', '处理原因', 'area', true)}
                </>
              )}
            </>
          ) : detail ? (
            <>
              <section className="wide pf-cycle">
                <b>
                  {c.locked ? '已冻结' : '本期结果'} · {c.total ? c.total + ' 分' : '尚未完成'}
                </b>
                {c.rows.map((x) => (
                  <p key={x.id}>
                    {x.goal} · {x.weight}% × {x.score ?? '未评分'} {x.response}
                  </p>
                ))}
                {c.strict && <p>本期须先完成自评，全部确认后才可冻结。</p>}
                {c.blocker && <p>{c.blocker}</p>}
                {d.user.role === 'admin' && !me && (
                  <button
                    type="button"
                    className="act"
                    disabled={!!c.blocker && !c.locked}
                    onClick={() => setMode(c.locked ? '解冻结果' : '冻结结果')}
                  >
                    <LockKeyhole />
                    {c.locked ? '解冻结果' : '冻结结果'}
                  </button>
                )}
              </section>
              <div className="wide read">
                自评 {base.selfScore ?? '—'}　{base.selfNote}
                <br />
                评分 {base.score ?? '—'}　{base.feedback}
                <br />
                {base.response}　{base.reply}
              </div>
              <section className="wide pf-cycle">
                <b>
                  <Flag size={14} /> 成长跟进
                </b>
                {details.tasks.length === 0 && <p>暂无行动计划</p>}
                {details.tasks.map((t) => (
                  <p key={t.id}>
                    {t.due} · {t.status}　{t.plan}
                    <br />
                    {t.evidence} {t.comment}
                  </p>
                ))}
                {!me && canEdit && !task && base.score != null && employee.status !== '离职' && (
                  <button className="act" type="button" onClick={() => setMode('安排跟进')}>
                    安排跟进
                  </button>
                )}
                {task?.status === '待反馈' && me && (
                  <button className="act" type="button" onClick={() => setMode('提交反馈')}>
                    提交反馈
                  </button>
                )}
                {task?.status === '待验收' && !me && canEdit && (
                  <div className="buttons">
                    {['验收通过', '退回补充'].map((a) => (
                      <button type="button" key={a} className="act" onClick={() => setMode(a)}>
                        {a}
                      </button>
                    ))}
                  </div>
                )}
              </section>
            </>
          ) : self ? (
            base.score == null ? (
              <>
                {field('selfScore', '自评分（0–100）', 'number', true)}
                {field('selfNote', '完成情况与依据', 'area', true)}
              </>
            ) : (
              <>
                <div className="wide hint">
                  评分 {base.score} 分　{base.feedback}
                  <br />
                  {base.response} {base.reply}
                </div>
                {resolution && (
                  <div className="wide read">
                    最近复核结论 · {resolution.actor}
                    <br />
                    {resolution.note}
                  </div>
                )}
                {field('response', '我的回应', ['已确认', '申请复核'], true)}
                {field('reply', '回应说明', 'area', form.response === '申请复核')}
              </>
            )
          ) : (
            <>
              {!existing && (
                <>
                  <input
                    className="wide"
                    aria-label="查找人员"
                    placeholder="按姓名、工号或部门缩小下方选项"
                    value={lookup}
                    onChange={(e) => {
                      find(e.target.value)
                      write('employeeId', '')
                    }}
                  />
                  <label className="wide">
                    员工
                    <select
                      required
                      value={form.employeeId || ''}
                      onChange={(e) => write('employeeId', e.target.value)}
                    >
                      <option value="">请选择</option>
                      {people.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name} · {x.code} · {x.department}
                        </option>
                      ))}
                    </select>
                  </label>
                  {field('period', '考核周期', 'text', true)}
                </>
              )}
              {field('weight', '权重（%）', 'number', true, 1)}
              {(!existing || (base.selfScore == null && base.score == null)) &&
                field('goal', '考核目标', 'area', true)}
              {base.selfScore != null && (
                <div className="wide hint">
                  自评 {base.selfScore} 分　{base.selfNote}
                </div>
              )}
              {base.response && (
                <div className="wide read">
                  {base.response}　{base.reply}
                </div>
              )}
              {field('score', '得分（0–100）', 'number', base.score != null)}
              {field('feedback', '评价与改进建议', 'area')}
              {base.response === '申请复核' &&
                field(
                  'resolution',
                  '复核结论（维持原评分时必填）',
                  'area',
                  Number(form.score) === base.score,
                )}
              <div className="wide hint">
                {c?.strict && base.selfScore == null
                  ? '本期应先自评，当前仅可维护目标或在周期评分中暂存。'
                  : '单项评分和反馈保存后员工即可查看，修改目标会清除对应暂存。'}
                {base.response === '申请复核' ? '调整评分后将邀请员工重新确认。' : '暂不评分可留空。'}
              </div>
            </>
          )}
          {details && !mode && <Timeline events={details.events} />}
        </div>
        {error && (
          <div className="err" role="alert">
            {error}
          </div>
        )}
        <footer>
          <button
            type="button"
            className="act"
            disabled={busy}
            onClick={() => (mode ? setMode('') : close())}
          >
            {mode ? '返回' : detail ? '关闭详情' : '取消'}
          </button>
          {(!detail || mode) && (
            <button className="act primary" type="submit" disabled={busy || !ready}>
              {busy ? '保存中…' : '保存'}
            </button>
          )}
        </footer>
      </form>
    </dialog>
  )
}
