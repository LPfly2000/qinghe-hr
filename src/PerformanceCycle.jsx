import React, { useState, useEffect } from 'react'
import { Modal } from './ui'
import { useRemote } from './remote'
import { Plus, Trash2 } from 'lucide-react'
import './PerformanceCycle.css'

export function Evidence({ item: p }) {
  return (
    <details className="pc-proof">
      <summary>
        {p.period} · {p.total} 分 · {p.rows.length} 项目标
      </summary>
      <small>
        冻结于 {p.frozenAt || '历史周期'} · 版本 {p.revision}
      </small>
      {p.rows.map((r) => (
        <section key={r.id}>
          <b>
            {r.goal} · {r.weight}%
          </b>
          <p>
            主管 {r.score} 分　{r.feedback || '未附评价'}
          </p>
          <p>
            {r.selfScore == null ? '未提交自评' : '自评 ' + r.selfScore + ' 分　' + r.selfNote} ·{' '}
            {r.response || '未回应'}
          </p>
        </section>
      ))}
      {p.tasks.map((t, i) => (
        <section key={i}>
          <b>成长任务 · {t.plan}</b>
          <p>反馈　{t.evidence}</p>
          <p>验收　{t.comment}</p>
        </section>
      ))}
    </details>
  )
}
const post = (x) => [x.department, x.position, x.level].filter(Boolean).join(' · ')
function Nomination({ data: n, editable, ack, onAck }) {
  if (!n) return null
  return (
    <>
      {n.profile && (
        <div className="pm-original">
          <b>
            {n.self ? '本人提交' : '提名时留存'} · {n.actor}
          </b>
          <p>{n.createdAt}</p>
          <p>提名时　{post(n.profile)}</p>
          <p>
            拟任　{n.profile.targetPosition || n.profile.position} · {n.profile.targetLevel} ·{' '}
            {n.profile.startDate}
          </p>
          {n.source && (
            <details>
              <summary>员工推荐原文</summary>
              <p>
                {n.source.createdAt} · {n.source.targetPosition} · {n.source.targetLevel} ·{' '}
                {n.source.startDate}
              </p>
              <p>{n.source.reason}</p>
            </details>
          )}
          {n.evidence.length > 0 && <p>提名时引用 {n.evidence.length} 个周期，审批时须填写评审意见。</p>}
          {n.evidence.map((x) => (
            <Evidence item={x} key={x.period} />
          ))}
          {n.changed.map((x) => (
            <p key={x.period} className="pc-warn">
              {x.period}{' '}
              {x.total == null ? '已解冻，暂无有效冻结结果' : '材料已更新，现为 ' + x.total + ' 分'}
              。上方为历史材料。
            </p>
          ))}
          {editable && n.ack && (
            <label className="check">
              <input
                type="checkbox"
                checked={ack === n.ack}
                onChange={(e) => onAck(e.target.checked ? n.ack : null)}
              />
              已重新核对变动的提名材料，确认后方可通过
            </label>
          )}
        </div>
      )}
      {n.actual && (
        <div className="pm-original">
          <b>晋升已生效 · {n.actual.date}</b>
          <p>
            {post(n.actual.before)} → {post(n.actual.after)}
          </p>
          <small>档案更新时间　{n.actual.time}</small>
        </div>
      )}
    </>
  )
}
export function PromotionEvidence({
  employeeId,
  requestId,
  editable = false,
  value = [],
  onChange,
  ack,
  onAck,
  onReviewState,
  locked = [],
  suggested,
  revision = '',
}) {
  const query = new URLSearchParams({ employeeId, ...(requestId ? { requestId } : {}) })
  const { result, error, retry } = useRemote(employeeId ? 'performance/promotion?' + query : null, revision)
  useEffect(() => {
    if (onReviewState)
      onReviewState({
        ready: !!result && !result.nomination?.restricted,
        requiresComment: !!result?.nomination?.evidence?.length,
      })
  }, [result, onReviewState])
  if (!employeeId) return null
  if (error)
    return (
      <div className="wide hint" role="alert">
        {error}{' '}
        <button type="button" className="link" onClick={retry}>
          重试
        </button>
      </div>
    )
  if (!result)
    return (
      <div role="status" className="wide hint">
        正在核对绩效材料…
      </div>
    )
  const { periods, histories, recent, nomination } = result
  if (nomination?.restricted)
    return (
      <p className="wide hint">
        提名后部门发生变化，原评审材料仅由本人和管理员核对。待审批的旧申请须驳回或由提交人撤回后重提。
      </p>
    )
  const preferred = periods.find((x) => x.period === suggested)
  const stale = value.filter((v) => !periods.some((p) => p.token === v.token))
  return (
    <section className="wide pc-material">
      <Nomination data={nomination} editable={editable} ack={ack} onAck={onAck} />
      {histories.map((h) => (
        <div className="pc-prior" key={h.id}>
          <b>
            评审时留存 · {h.stage === 'manager' ? '主管初审' : h.stage === 'either' ? '审批' : '管理员终审'} ·{' '}
            {h.approved ? '通过' : '驳回'}
          </b>
          <p>
            {h.actor} · {h.createdAt}
          </p>
          <p>{h.comment}</p>
          {h.changed?.length > 0 && (
            <p className="pc-warn">已复查提名材料变化 · {h.changed.map((x) => x.period).join('、')}</p>
          )}
          {h.evidence.map((p) => (
            <React.Fragment key={p.period}>
              <Evidence item={p} />
              {!periods.some((x) => x.token === p.token) && (
                <p className="pc-warn">本期材料已变化或解冻，此处保留当时版本。</p>
              )}
            </React.Fragment>
          ))}
        </div>
      ))}
      <b>绩效依据 · {periods.length} 个已冻结周期</b>
      {recent?.length > 0 && (
        <p>
          近期绩效　
          {recent.map((p) => p.period + ' · ' + (p.total == null ? '未完成' : p.total + ' 分')).join('　')}
        </p>
      )}
      {!!stale.length && (
        <p className="pc-warn">
          已选材料版本发生变化。
          {locked.length ? (
            '请关闭核实，员工材料需原样保留。'
          ) : (
            <button
              type="button"
              className="link"
              onClick={() => onChange(value.filter((x) => !stale.includes(x)))}
            >
              清除过期引用
            </button>
          )}
        </p>
      )}
      {editable && preferred && !value.some((v) => v.token === preferred.token) && (
        <button
          type="button"
          disabled={value.length >= 5}
          className="link"
          onClick={() => onChange([...value, { period: preferred.period, token: preferred.token }])}
        >
          引用发起周期 · {preferred.period}
        </button>
      )}
      {!periods.length ? (
        <p>当前没有可引用的冻结结果，可按实际工作表现填写说明。</p>
      ) : (
        <>
          {editable && (
            <p>
              {requestId
                ? '可勾选最多 5 个周期作为本次评审依据，所选材料和意见将随决定留存，本人可见。'
                : '可引用至多 5 个周期，按提交时的版本保存。本人、同部门主管和管理员可查看。'}
              {locked.length > 0 && '员工原选材料不可移除。'}
            </p>
          )}
          <div className="pc-scroll">
            {periods.map((p) => {
              const checked = value.some((v) => v.token === p.token)
              return (
                <div key={p.period} className="pc-choice">
                  {editable && (
                    <input
                      type="checkbox"
                      aria-label={'引用 ' + p.period}
                      checked={checked}
                      disabled={locked.some((v) => v.token === p.token) || (!checked && value.length >= 5)}
                      onChange={() =>
                        onChange(
                          checked
                            ? value.filter((v) => v.token !== p.token)
                            : [...value, { period: p.period, token: p.token }],
                        )
                      }
                    />
                  )}
                  <Evidence item={p} />
                </div>
              )
            })}
          </div>
          {editable && value.length > 0 && (
            <p>
              已选 {value.length} 个周期{requestId ? '，请填写评审意见与依据。' : '。'}
            </p>
          )}
        </>
      )}
    </section>
  )
}

const presets = [
  ['通用岗位', ['关键任务按期交付', 50], ['工作质量与问题改进', 30], ['协作反馈与知识共享', 20]],
  ['生产班组', ['合格交付与计划完成', 40], ['首检质量与返工改进', 35], ['安全作业与交接记录', 25]],
  ['客户服务', ['问题处理与解决时效', 40], ['客户反馈与服务质量', 40], ['服务记录与经验沉淀', 20]],
].map(([name, ...items], i) => ({
  id: 'default' + i,
  name,
  goals: items.map(([goal, weight]) => ({ goal, weight })),
}))

function Launch({ data: d, api, close, refresh, notify, go }) {
  const { result, error, retry } = useRemote('performance/templates')
  const [period, periodOf] = useState(d.today.slice(0, 4) + ' Q' + Math.ceil(+d.today.slice(5, 7) / 3))
  const [id, select] = useState(presets[0].id),
    [goals, set] = useState(presets[0].goals)
  const [name, title] = useState(''),
    [selected, pick] = useState([]),
    [query, find] = useState(''),
    [dep, dept] = useState('')
  const [busy, wait] = useState(false),
    [err, fail] = useState(''),
    [strict, requireAck] = useState(false)
  const templates = [...presets, ...(result?.items || [])],
    enabled = new Set(result?.active)
  const people = d.employees.filter(
    (x) => x.id !== d.user.employeeId && x.status !== '离职' && x.hireDate <= d.today,
  )
  const visible = people.filter(
    (e) =>
      (!dep || e.department === dep) &&
      (e.code + e.name + e.department).toLowerCase().includes(query.trim().toLowerCase()),
  )
  const missing = selected.filter((id) => !enabled.has(id))
  const matches = visible.filter((e) => !strict || enabled.has(e.id))
  const weight = goals.reduce((n, x) => n + Math.round(Number(x.weight) * 100), 0) / 100
  function edit(i, key, value) {
    fail('')
    set(goals.map((item, j) => (j === i ? { ...item, [key]: value } : item)))
  }
  async function launch() {
    if (!result || busy) return
    fail('')
    if (weight !== 100) return fail('请把权重合计调整为 100%')
    if (!selected.length) return fail('请先选择参与员工')
    if (strict && missing.length) return fail('有 ' + missing.length + ' 人未开通账号，请移出或关闭自评要求')
    if (
      !window.confirm(
        '向 ' +
          selected.length +
          ' 人发起「' +
          period +
          '」考核，每人 ' +
          goals.length +
          ' 项目标。发起后立即通知员工，确认继续？',
      )
    )
      return
    wait(true)
    try {
      const employees = people
        .filter((e) => selected.includes(e.id))
        .map(({ id, version }) => ({ id, version }))
      const x = await api('performance/launch', {
        period,
        goals,
        employees,
        strict,
        templateName: name.trim(),
      })
      close()
      notify(x.period + ' 已发起 · ' + x.count + ' 人，' + x.count * x.goals + ' 项目标')
      try {
        if (go) await go('绩效考核', { range: x.period })
        else await refresh()
      } catch {
        notify('已发起，请刷新后核对目标')
      }
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      className="pc-modal"
      title="发起绩效周期"
      close={close}
      error={err || error}
      busy={busy}
      onSubmit={launch}
      actions={
        <button
          className="act primary"
          disabled={busy || !result || !selected.length || weight !== 100 || (strict && missing.length > 0)}
        >
          {busy ? '正在发起…' : '发起考核（' + selected.length + ' 人）'}
        </button>
      }
    >
      <label>
        考核周期
        <input required maxLength={80} value={period} onChange={(e) => periodOf(e.target.value)} />
      </label>
      <label>
        目标模板
        <select
          value={id}
          onChange={(e) => {
            const key = e.target.value
            select(key)
            set(templates.find((x) => x.id === key).goals)
            title('')
            fail('')
          }}
        >
          {templates.map((x) => (
            <option key={x.id} value={x.id}>
              {x.company === 1 ? '公司 · ' : x.company === 0 ? '个人 · ' : ''}
              {x.name}
            </option>
          ))}
        </select>
      </label>
      {error && (
        <button type="button" className="link" onClick={retry}>
          重新读取模板
        </button>
      )}
      <div className="wide pc-box">
        <div className="pc-line">
          <b>本期目标 · {goals.length} 项</b>
          <span className={weight === 100 ? '' : 'pc-warn'}>权重合计 {weight}%</span>
        </div>
        {goals.map((x, i) => (
          <div className="pc-goal" key={i}>
            <input
              aria-label={'目标 ' + (i + 1)}
              placeholder="填写目标与验收标准"
              value={x.goal}
              required
              maxLength={1000}
              onChange={(e) => edit(i, 'goal', e.target.value)}
            />
            <input
              aria-label={'权重 ' + (i + 1)}
              type="number"
              min="1"
              max="100"
              step=".01"
              value={x.weight}
              required
              onChange={(e) => edit(i, 'weight', e.target.value)}
            />
            <span>%</span>
            <button
              type="button"
              aria-label={'移除目标 ' + (i + 1)}
              disabled={goals.length <= 2}
              onClick={() => set(goals.filter((_, j) => i !== j))}
            >
              <Trash2 size={16} />
            </button>
          </div>
        ))}
        <div className="pc-template">
          <button
            className="act"
            type="button"
            disabled={goals.length >= 12}
            onClick={() => set([...goals, { goal: '', weight: '' }])}
          >
            <Plus />
            添加目标
          </button>
          <input
            aria-label="另存模板名称"
            value={name}
            maxLength={60}
            onChange={(e) => title(e.target.value)}
            placeholder={'选填名称，发起时另存为' + (d.user.role === 'admin' ? '公司' : '个人') + '模板'}
          />
        </div>
      </div>
      <label className="wide check">
        <input type="checkbox" checked={strict} onChange={(e) => requireAck(e.target.checked)} />
        要求先自评再发布，全部确认后才能冻结
      </label>
      <div className="wide pc-box">
        <div className="pc-line">
          <b>参与员工 · 已选 {selected.length} 人</b>
          <button
            type="button"
            className="link"
            disabled={!matches.length}
            onClick={() => pick([...new Set([...selected, ...matches.map((x) => x.id)])])}
          >
            选中筛选结果（{matches.length}）
          </button>
          <button type="button" className="link" disabled={!selected.length} onClick={() => pick([])}>
            清空
          </button>
        </div>
        <div className="pc-template">
          <input
            type="search"
            aria-label="查找参与员工"
            placeholder="按姓名或工号筛选"
            value={query}
            onChange={(e) => find(e.target.value)}
          />
          <select aria-label="参与部门" value={dep} onChange={(e) => dept(e.target.value)}>
            <option value="">全部部门</option>
            {[...new Set(people.map((x) => x.department))].map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </div>
        <div className="pc-people">
          {visible.map((e) => (
            <label className="check" key={e.id}>
              <input
                type="checkbox"
                checked={selected.includes(e.id)}
                disabled={strict && !enabled.has(e.id) && !selected.includes(e.id)}
                onChange={(ev) =>
                  pick(ev.target.checked ? [...selected, e.id] : selected.filter((x) => x !== e.id))
                }
              />
              {e.name} · {e.code} {!enabled.has(e.id) && <small>无账号</small>}
            </label>
          ))}
          {!visible.length && <p>暂无匹配员工</p>}
        </div>
        <p>同一员工同一周期只能批量发起一次。如有重复，整批取消。</p>
        {missing.length > 0 && (
          <p className="pc-warn">
            已选 {missing.length} 人无可用账号，将无法自行登录处理。{' '}
            <button
              className="link"
              type="button"
              onClick={() => pick(selected.filter((x) => enabled.has(x)))}
            >
              移出无账号人员
            </button>
          </p>
        )}
      </div>
    </Modal>
  )
}

function ScoreSheet({ modal, api, close, refresh, notify }) {
  const { result, error, retry } = useRemote('performance/sheet?id=' + encodeURIComponent(modal.row.id))
  const [edits, set] = useState({}),
    [err, fail] = useState(''),
    [busy, wait] = useState(false)
  const rows = result?.rows || []
  const pending = rows.filter((x) => x.score == null)
  const items = pending.map((r) => ({
    id: r.id,
    score: r.draft?.score ?? '',
    feedback: r.draft?.feedback ?? r.feedback ?? '',
    ...edits[r.id],
  }))
  const latest = pending.find((r) => r.draft)?.draft
  const blocked = result?.strict && pending.some((r) => r.selfScore == null)
  const missing = items.filter((x) => x.score === '').length
  const itemMap = new Map(items.map((x) => [x.id, x]))
  const total =
    !missing && result?.weight === 100
      ? rows
          .reduce((sum, r) => sum + (r.weight * Number(r.score ?? itemMap.get(r.id)?.score)) / 100, 0)
          .toFixed(1)
      : null
  function bind(r, key) {
    return {
      value: itemMap.get(r.id)[key],
      onChange: (e) => {
        fail('')
        set({ ...edits, [r.id]: { ...edits[r.id], [key]: e.target.value } })
      },
    }
  }
  async function submit(publish) {
    if (!result || busy || !pending.length) return
    fail('')
    if (
      publish &&
      !window.confirm('向 ' + result.name + ' 发布 ' + pending.length + ' 项评分与评价？员工将立即可见。')
    )
      return
    wait(true)
    try {
      const res = await api('performance/' + (publish ? 'publish' : 'draft'), {
        id: modal.row.id,
        token: result.token,
        items,
      })
      close()
      notify(
        publish
          ? '已发布 ' + res.published + ' 项评分'
          : res.count
            ? '已暂存 ' + res.count + ' 项，仅本人可见'
            : '已清空本人的暂存',
      )
      try {
        await refresh()
      } catch {
        notify('操作已保存，请刷新核对')
      }
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title="周期评分"
      className="pc-modal"
      busy={busy}
      error={err || error}
      close={close}
      actions={
        <>
          <button
            type="button"
            className="act"
            disabled={busy || !pending.length}
            onClick={() => submit(false)}
          >
            暂存草稿
          </button>
          <button
            type="button"
            className="act primary"
            disabled={busy || !pending.length || missing > 0 || blocked || result?.weight !== 100}
            onClick={() => submit(true)}
          >
            发布评分
          </button>
        </>
      }
    >
      {error ? (
        <button type="button" className="link" onClick={retry}>
          重新读取
        </button>
      ) : !result ? (
        <div className="wide hint" role="status">
          正在核对本期评分…
        </div>
      ) : (
        <>
          <div className="wide pc-box">
            <div className="pc-line">
              <b>
                {result.name} · {result.code}
              </b>
              <span>{result.period}</span>
            </div>
            <p>
              仅你能查看暂存内容，有效期 30 天。员工重新自评或目标更新后，对应暂存会清除。发布后员工立即可见。
            </p>
            {latest && <p>本次暂存有效至 {latest.expires}。清空得分和评价再暂存可删除草稿。</p>}
            {blocked && <p className="pc-warn">本期需先完成全部自评。可以先暂存评分。</p>}
            {result.weight !== 100 && (
              <p className="pc-warn">本期权重合计 {result.weight}%，发布前需补齐目标。</p>
            )}
            {!pending.length && <p>本期评分已全部发布。</p>}
          </div>
          {rows.map((r, i) => (
            <div className="wide pc-box" key={r.id}>
              <div className="pc-line">
                <b>
                  {r.goal} · {r.weight}%
                </b>
              </div>
              <p>{r.selfScore != null ? '自评 ' + r.selfScore + ' 分　' + r.selfNote : '尚未自评'}</p>
              {r.score != null ? (
                <p>
                  已发布 {r.score} 分　{r.feedback}
                </p>
              ) : (
                <div className="pc-rating">
                  <label>
                    主管评分 {i + 1}
                    <input
                      type="number"
                      min="0"
                      max="100"
                      step=".01"
                      placeholder="0–100"
                      {...bind(r, 'score')}
                    />
                  </label>
                  <label>
                    评价与建议 {i + 1}
                    <textarea rows={2} maxLength={2000} {...bind(r, 'feedback')} />
                  </label>
                </div>
              )}
            </div>
          ))}
          <p className="wide hint">
            {total
              ? '按目标权重试算　' + total + ' 分'
              : '还需填写 ' + missing + ' 项得分 · 权重合计 ' + result.weight + '%'}
          </p>
        </>
      )}
    </Modal>
  )
}
export function CycleEditor(props) {
  return props.modal.row.cycleMode === 'launch' ? <Launch {...props} /> : <ScoreSheet {...props} />
}
