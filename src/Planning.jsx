import React, { useState } from 'react'
import { Plus, ArrowLeft, Search } from 'lucide-react'
import { Modal, RemoteStatus } from './ui'
import { Tag, WorkspaceTable } from './Table'
import { useRemote } from './remote'
import { addDays } from './shared'
import './planning.css'
const states = ['待评估', '招募中', '已到岗', '已取消']
const price = (v) =>
  '¥' + Number(v).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const sum = (xs, key) => xs.reduce((a, x) => a + x[key], 0)
function Capacity({ unit: u }) {
  if (!u) return null
  return (
    <div className="hp-cap wide">
      {['核定编制', '直属在职', '预入职', '招聘预留', '可用编制'].map((s, i) => (
        <span key={s}>
          {s}
          <b>{[u.capacity, u.active, u.future, u.reserved, u.available][i] ?? '未核定'}</b>
        </span>
      ))}
    </div>
  )
}
const report = (r, u) =>
  !r.managed
    ? '旧版台账'
    : r.status === '招募中' && u?.available < 0
      ? '超编，暂停录用'
      : r.status === '待评估' && u?.available != null && r.slots > u.available
        ? '编制不足'
        : r.jobState === '已暂停'
          ? '已暂停'
          : r.status === '招募中' && r.remaining === 0
            ? '等待到岗'
            : ''
function Column({ title, note, danger }) {
  return (
    <div className="hp-title">
      {title}
      <small className={danger ? 'hp-risk' : ''}>{note}</small>
    </div>
  )
}
export default function Planning({ data: d, back, open, go, initialFilter }) {
  const [dept, choose] = useState(initialFilter?.departmentId || ''),
    [q, search] = useState(initialFilter?.q || ''),
    [status, pick] = useState(initialFilter?.status || ''),
    [mode, filter] = useState(initialFilter?.due || ''),
    [who, person] = useState(initialFilter?.employeeId || '')
  const request = useRemote(d.user.role === 'admin' ? 'planning' : null, d.revision)
  if (d.user.role !== 'admin') return <section className="work">仅管理员可查看编制与用人需求</section>
  const { units = [], rows = [] } = request.result || {}
  const byId = new Map(units.map((x) => [x.id, x]))
  const affected = units.filter((x) => x.available < 0 && x.reserved > 0 && (!dept || x.id === dept))
  const base = rows.filter((x) => {
    if ((dept && dept !== x.departmentId) || (who && who !== x.employeeId)) return false
    if (mode === '旧版' && x.managed) return false
    if (mode === '逾期' && (x.due >= d.today || states.slice(2).includes(x.status))) return false
    if (mode === '未完结' && states.slice(2).includes(x.status)) return false
    if (
      mode === '本周' &&
      (x.due < d.today || x.due > addDays(d.today, 6) || states.slice(2).includes(x.status))
    )
      return false
    if (mode === '风险' && !report(x, byId.get(x.departmentId))) return false
    return [x.title, x.department, x.position, x.owner, x.code]
      .join(' ')
      .toLowerCase()
      .includes(q.trim().toLowerCase())
  })
  const shown = base.filter((x) => !status || x.status === status)
  const unit = byId.get(dept)
  const current = shown.filter((x) => x.managed && x.status === '招募中')
  const monthly = current.reduce((v, x) => v + Math.round(x.budget * 100), 0) / 100
  const show = (x, mode = 'view') =>
    open('record', { app: 'plan', targetId: x?.id, expectedVersion: x?.version, mode, departmentId: dept })
  const reset = () => {
    choose('')
    search('')
    pick('')
    filter('')
    person('')
  }
  const cols = [
    [
      '岗位需求',
      'title',
      (v, r) => (
        <Column
          title={r.position || v}
          note={[r.department, r.kind || '旧版', r.owner].filter(Boolean).join(' · ')}
        />
      ),
    ],
    ['计划 / 月预算', 'slots', (v, r) => <Column title={v + ' 人'} note={price(r.budget)} />],
    [
      '到岗进度',
      'arrived',
      (v, r) =>
        r.managed ? (
          <Column
            title={v + ' / ' + r.slots + ' 人'}
            note={r.openingId ? '待建档 ' + r.offers + ' · 预入职 ' + (r.hired - v) : '尚未关联岗位'}
          />
        ) : (
          '—'
        ),
    ],
    ['剩余可录用', 'remaining', (v, r) => (r.openingId ? v + ' 人' : '—')],
    [
      '目标日',
      'due',
      (v, r) => (
        <Column title={v} note={v < d.today && !states.slice(2).includes(r.status) ? '已逾期' : ''} danger />
      ),
    ],
    [
      '状态',
      'status',
      (v, r) => <Column title={<Tag>{v}</Tag>} note={report(r, byId.get(r.departmentId))} danger />,
    ],
  ]
  return (
    <section className="work hp-page">
      <div className="workhead">
        <div>
          <h1>编制与用人需求</h1>
          <p>核对部门编制和月预算，从评估跟进到实际入职。</p>
        </div>
        <div className="buttons">
          <button className="act" onClick={back}>
            <ArrowLeft />
            业务应用
          </button>
          <button className="act" onClick={() => go('组织架构')}>
            组织架构
          </button>
          <button
            className="act primary"
            onClick={() => {
              show(null, 'save')
              pick('')
              search('')
              filter('')
              person('')
            }}
          >
            <Plus />
            新建需求
          </button>
        </div>
      </div>
      {affected.length > 0 && (
        <div className="hp-banner hp-risk" role="status">
          {affected.map((u) => u.name + ' 超出 ' + -u.available + ' 人').join('、')}
          。关联计划暂停录用和建档，请核实编制或调整需求。
        </div>
      )}
      <div className="hp-overview paper" role="group" aria-label="需求状态">
        {['', ...states].map((s) => {
          const xs = base.filter((x) => !s || x.status === s)
          return (
            <button key={s} aria-pressed={status === s} onClick={() => pick(s)}>
              {s || '全部需求'}
              <b>{request.loading ? '—' : xs.length} 份</b>
              <small>计划 {sum(xs, 'slots')} 人</small>
            </button>
          )
        })}
      </div>
      <section className="paper">
        <div className="tools">
          <label className="query">
            <Search />
            <input
              type="search"
              value={q}
              aria-label="搜索岗位或负责人"
              placeholder="岗位、负责人或工号"
              onChange={(e) => search(e.target.value)}
            />
          </label>
          <select aria-label="部门范围" value={dept} onChange={(e) => choose(e.target.value)}>
            <option value="">全部部门</option>
            {units.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </select>
          <select aria-label="跟进范围" value={mode} onChange={(e) => filter(e.target.value)}>
            <option value="">全部范围</option>
            {['未完结', '逾期', '本周', '风险', '旧版'].map((v) => (
              <option key={v} value={v}>
                {v === '本周' ? '7 天内到期' : v === '风险' ? '需关注' : v}
              </option>
            ))}
          </select>
          {who && <span>负责人 · {d.employees.find((e) => e.id === who)?.name}</span>}
          <button className="link" onClick={reset}>
            重置筛选
          </button>
        </div>
        <Capacity unit={unit} />
        {current.length > 0 && (
          <div className="hp-note">
            <strong>筛选内在招计划月预算 {price(monthly)}</strong>　待建档 {sum(current, 'offers')} 人 ·
            预入职 {sum(current, 'hired') - sum(current, 'arrived')} 人 · 还可录用 {sum(current, 'remaining')}{' '}
            人
          </div>
        )}
        <div className="hp-note">
          {unit ? '可用编制扣除在职、预入职和关联招聘预留。' : '选择部门可核对实时可用编制。'}
          待评估及旧版需求不预留名额，未核定编制不限制部门总量。
        </div>
        <RemoteStatus request={request}>
          <WorkspaceTable
            cols={cols}
            rows={shown}
            caption="编制需求明细"
            empty={rows.length ? '暂无匹配的需求' : '还没有用人需求，点击「新建需求」开始评估。'}
            action={(x) => (
              <div className="rowActions">
                <button onClick={() => show(x)}>详情</button>
                {x.status === '待评估' && x.managed && (
                  <button onClick={() => show(x, 'start')}>发起招聘</button>
                )}
                {!x.managed && states.slice(0, 2).includes(x.status) && (
                  <button onClick={() => show(x, 'save')}>接管</button>
                )}
                {x.openingId && (
                  <button onClick={() => go('招聘管理', { openingId: x.openingId })}>候选人</button>
                )}
              </div>
            )}
          />
        </RemoteStatus>
      </section>
    </section>
  )
}
export function PlanEditor(props) {
  return <PlanDialog {...props} />
}
function PlanDialog(props) {
  const b = props.modal.row
  const id = b.targetId || b.id
  const resource = useRemote('planning/detail' + (id ? '?id=' + encodeURIComponent(id) : ''))
  const version = b.expectedVersion ?? b.version
  if (!resource.result || (version != null && resource.result.row?.version !== version))
    return (
      <Modal title="用人需求" close={props.close}>
        <div className="wide">
          <RemoteStatus request={resource}>
            <p role="alert">需求已有更新。请关闭后刷新，重新核对。</p>
          </RemoteStatus>
        </div>
      </Modal>
    )
  return <Editor {...props} info={resource.result} initial={b.mode || (id ? 'view' : 'save')} />
}
function Editor({ info, initial, data: d, api, go, close, refresh, notify, modal }) {
  const { units, row: r, pipeline, events, evaluation, existing } = info
  const [mode, setMode] = useState(initial),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  const original = {
    departmentId: r?.departmentId || modal.row.departmentId || '',
    employeeId: r?.employeeId || d.user.employeeId,
    position: r?.position || '',
    kind: r?.kind || '新增',
    slots: r?.slots ?? 1,
    budget: r?.budget ?? '',
    detail: r?.detail || '',
    due: r?.due || addDays(d.today, 30),
    reason: '',
    confirmed: false,
    title: r?.title || '',
    status: r?.status || '待评估',
  }
  const [b, set] = useState(original)
  const [ownerQuery, findOwner] = useState('')
  const unit = units.find((x) => x.id === b.departmentId)
  const active = r?.status === '招募中',
    draft = r?.status === '待评估'
  const editing = mode === 'save' || mode === 'change'
  const change = mode === 'change'
  const title = {
    view: '需求详情',
    legacy: '维护旧版台账',
    save: r ? (r.managed ? '编辑需求' : '接管旧版需求') : '新建用人需求',
    start: '发起招聘',
    change: '调整用人计划',
    cancel: '取消剩余需求',
  }
  const ok = {
    legacy: '保存旧版台账',
    save: r && !r.managed ? '接管并待评估' : '保存需求',
    start: existing ? '确认关联岗位' : '创建招聘岗位',
    change: '确认调整',
    cancel: '确认取消需求',
  }
  const employees = d.employees.filter((x) => x.status !== '离职' && x.hireDate <= d.today)
  const props = (k) => ({ required: true, value: b[k], onChange: (e) => set({ ...b, [k]: e.target.value }) })
  const next = (action) => {
    setMode(action)
    set(original)
    findOwner('')
    fail('')
  }
  const planned = Number(b.slots)
  const delta = planned - (change ? r.slots : 0)
  const over = unit?.available != null && delta > 0 && unit.available < delta
  const canAttach =
    !existing ||
    (!existing.linked &&
      existing.position === r.position &&
      existing.slots === r.slots &&
      existing.state === '招聘中' &&
      !existing.hired &&
      existing.offers <= r.slots)
  const ownerOk = employees.some((x) => x.id === b.employeeId)
  const disabled =
    (mode === 'start' && (!ownerOk || over || !canAttach)) ||
    (change && (over || planned < r.hired + r.offers))
  async function save() {
    if (busy || disabled || mode === 'view') return
    const token = r ? { id: r.id, version: r.version } : {}
    const { departmentId, employeeId, position, kind, slots, budget, due, detail, reason, confirmed } = b
    const panel = { employeeId, slots, budget, due }
    const payload = {
      save: { ...panel, departmentId, position, kind, detail },
      legacy: { ...panel, app: 'plan', title: b.title, status: b.status, detail },
      start: {
        reason,
        confirmed,
        ...(existing ? { openingId: existing.id, openingVersion: existing.version } : {}),
      },
      change: { ...panel, reason },
      cancel: { reason },
    }
    wait(true)
    fail('')
    try {
      await api(mode === 'legacy' ? 'record' : 'planning/' + mode, { ...token, ...payload[mode] })
      close()
      notify(
        {
          legacy: '已更新旧版台账，未变动编制或岗位',
          save: '已保存，请在待评估中核对并发起招聘',
          start: '已关联招聘岗位，可在候选人中推进录用',
          change: '用人需求和岗位已同步调整',
          cancel: '剩余需求已取消，历史到岗记录保留',
        }[mode],
      )
      try {
        await refresh()
      } catch {
        notify('已办理，请刷新核对')
      }
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  const buttons =
    mode === 'view' ? null : (
      <>
        {r && (
          <button type="button" className="act" disabled={busy} onClick={() => next('view')}>
            返回
          </button>
        )}
        <button className="act primary" disabled={disabled || busy} type="submit">
          {busy ? '正在办理…' : ok[mode]}
        </button>
      </>
    )
  return (
    <Modal
      title={title[mode]}
      key={mode}
      className="hp-dialog"
      {...{ close, error, busy }}
      onSubmit={mode === 'view' ? undefined : save}
      actions={buttons}
    >
      {mode === 'legacy' ? (
        <>
          <p className="wide hp-caption">
            原台账保留手工状态，不预留编制，也不生成招聘岗位。负责人 {r.owner} · {r.code}
          </p>
          <label className="wide">
            部门与岗位
            <input {...props('title')} maxLength={120} />
          </label>
          <label>
            计划人数
            <input {...props('slots')} type="number" min={1} max={100000000} />
          </label>
          <label>
            月预算（元）
            <input {...props('budget')} type="number" min={0} step="0.01" max={100000000} />
          </label>
          <label>
            目标到岗日
            <input {...props('due')} type="date" />
          </label>
          <label>
            原登记状态
            <select {...props('status')}>
              {states.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label className="wide">
            原登记说明
            <textarea {...props('detail')} required={false} rows={3} maxLength={2000} />
          </label>
        </>
      ) : editing ? (
        <>
          {!change && (
            <>
              {r && !r.managed && (
                <div className="wide hp-info">
                  <b>
                    {r.title} · {r.status}
                  </b>
                  <p>接管后回到待评估。不会根据名称自动绑定岗位，需另行核实再发起招聘。</p>
                </div>
              )}
              <label>
                用人部门
                <select {...props('departmentId')} disabled={!!r?.departmentId}>
                  <option value="">选择部门</option>
                  {units.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                需求类型
                <select {...props('kind')}>
                  <option>新增</option>
                  <option>替补</option>
                </select>
              </label>
            </>
          )}
          {change && (
            <div className="wide hp-info">
              <b>
                {r.department} · {r.position}
              </b>
              <p>
                已录用待建档 {r.offers} 人，已建档 {r.hired} 人，计划不能少于 {r.offers + r.hired}{' '}
                人。调整会同步到招聘岗位。
              </p>
            </div>
          )}
          <Capacity unit={unit} />
          {!change && (
            <label className="wide">
              计划岗位
              <input {...props('position')} maxLength={80} placeholder="例如 设备维护工程师" />
            </label>
          )}
          <label>
            计划人数
            <input {...props('slots')} type="number" min={1} step={1} max={500} />
          </label>
          <label>
            月总预算（元）
            <input
              {...props('budget')}
              type="number"
              inputMode="decimal"
              min={0}
              step="0.01"
              max={100000000}
            />
          </label>
          {employees.length > 30 && (
            <label className="wide">
              查找可选负责人
              <input
                type="search"
                placeholder="输入姓名或工号，再从下方选择"
                value={ownerQuery}
                onChange={(e) => findOwner(e.target.value)}
              />
            </label>
          )}
          <label>
            需求负责人
            <select {...props('employeeId')}>
              <option value="">选择负责人</option>
              {employees
                .filter(
                  (x) =>
                    x.id === b.employeeId ||
                    [x.name, x.code].join(' ').toLowerCase().includes(ownerQuery.trim().toLowerCase()),
                )
                .map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name} · {x.code}
                  </option>
                ))}
            </select>
          </label>
          <label>
            目标到岗日
            <input {...props('due')} type="date" />
          </label>
          {!change && (
            <label className="wide">
              需求理由与任职要求
              <textarea
                {...props('detail')}
                maxLength={2000}
                rows={3}
                placeholder="新建岗位将采用此说明。请勿填写个人敏感信息。"
              />
            </label>
          )}
          <p className="wide hp-caption">
            预算为该批岗位合计月预算，仅供评估。{!change && '保存后不占用编制，发起招聘时统一核对。'}
          </p>
          {over && (
            <div className="wide hp-risk">
              编制不足，{change ? '请先核实编制再扩招。' : '仍可保存待评估需求，暂不能启动招聘。'}
            </div>
          )}
          {unit?.capacity == null && unit && (
            <p className="wide hp-caption">部门编制未核定，仍限制本需求的录用人数。</p>
          )}
        </>
      ) : (
        <>
          <div className="wide hp-info">
            <div className="hp-bar">
              <b>{r.position || r.title}</b>
              <Tag>{r.status}</Tag>
            </div>
            <p>
              {r.department || '未关联部门'} · {r.kind || '旧版台账'} · {r.owner}（{r.code}）
            </p>
            <p>
              目标 {r.due}　计划 {r.slots} 人　月预算 {price(r.budget)}
            </p>
            {r.openingId && (
              <>
                <progress value={r.arrived} max={r.slots} aria-label="实际到岗进度" />
                <p>
                  {r.jobState} · 候选人 {r.candidates}　待建档 {r.offers}　预入职 {r.hired - r.arrived}　到岗{' '}
                  {r.arrived}
                </p>
                <b>剩余可录用 {r.remaining} 人</b>
              </>
            )}
            {r.detail && <p>{r.detail}</p>}
          </div>
          <Capacity unit={unit} />
          {r.managed && (
            <p className="wide hp-caption">
              {unit.capacity == null
                ? '部门未核定编制，只校验岗位名额。'
                : '可用编制 = 核定编制 − 在职 − 预入职 − 关联计划尚未建档的名额。'}
              到岗以档案入职日期为准，后续离职不补回原需求。
            </p>
          )}
          {r.managed && report(r, unit) && (
            <div className="wide hp-risk">
              {report(r, unit)}
              {unit?.available < 0 ? '。请核对编制或缩减在招计划。' : ''}
            </div>
          )}
          {!r.managed && (
            <p className="wide hp-caption">旧版未计入招聘预留和到岗统计，原始状态按旧台账保留。</p>
          )}
          {!ownerOk && (active || draft) && (
            <div className="wide hp-risk">负责人已离职或尚未入职，请先更换。</div>
          )}
        </>
      )}
      {mode === 'view' && (
        <>
          <div className="wide hp-actions">
            {draft && r.managed && (
              <button type="button" className="act primary" onClick={() => next('start')}>
                发起招聘
              </button>
            )}
            {r.openingId && (
              <button
                type="button"
                className="act primary"
                onClick={() => go('招聘管理', { openingId: r.openingId })}
              >
                查看候选人
              </button>
            )}
            {!r.managed && (
              <button type="button" className="act" onClick={() => next('legacy')}>
                维护旧版台账
              </button>
            )}
            {(draft || (active && !r.managed)) && (
              <button type="button" className="act" onClick={() => next('save')}>
                {r.managed ? '编辑需求' : '接管旧版需求'}
              </button>
            )}
            {active && r.managed && (
              <button type="button" className="act" onClick={() => next('change')}>
                调整计划
              </button>
            )}
            {(active || draft) && (
              <button type="button" className="act" onClick={() => next('cancel')}>
                取消需求
              </button>
            )}
          </div>
          {evaluation?.actor && (
            <div className="wide hp-section">
              <b>评估意见</b>
              <p>{evaluation.reason}</p>
              <small>
                {evaluation.actor} · {evaluation.when}
              </small>
            </div>
          )}
          {!!pipeline.length && (
            <div className="wide hp-section">
              <b>录用与到岗</b>
              {pipeline.map((x, i) => (
                <p key={i}>
                  {x.name}　{x.code || '待建档'}　
                  {x.arrived ? '到岗 ' + x.arrived : x.hireDate ? '预入职 ' + x.hireDate : ''}
                  {x.status === '离职' ? ' · 已离职' : ''}
                </p>
              ))}
            </div>
          )}
          <details className="wide hp-section">
            <summary>需求变更记录 · 最近 {events.length} 次</summary>
            {events.map((x, i) => (
              <section key={i}>
                <b>
                  {x.action} · v{x.version}
                </b>
                <p>{x.changed.join(' · ')}</p>
                <small>
                  {x.createdAt} · {x.actor}
                </small>
              </section>
            ))}
          </details>
        </>
      )}
      {mode === 'start' && (
        <>
          {existing ? (
            <div className="wide hp-info">
              <b>已找到同部门同名岗位</b>
              <p>
                {existing.position} · {existing.state} · {existing.slots} 人 · {existing.owner} ·{' '}
                {existing.deadline}
              </p>
              <p>
                已有 {existing.candidates} 名候选人，录用待建档 {existing.offers} 人，已建档 {existing.hired}{' '}
                人。
              </p>
              {canAttach ? (
                <p>确认后沿用岗位及候选人，按本需求更新岗位负责人和目标日，保留原岗位说明。</p>
              ) : (
                <div className="hp-risk">
                  请核对原岗位。须招聘中、未关联、无人建档、岗位名与人数一致且录用未超额。
                </div>
              )}
            </div>
          ) : (
            <p className="wide hp-caption">通过后创建同名招聘岗位，预留 {r.slots} 人；暂停招聘仍保留名额。</p>
          )}
        </>
      )}
      {['change', 'start', 'cancel'].includes(mode) && (
        <label className="wide">
          {mode === 'change' ? '变更原因' : mode === 'start' ? '评估意见' : '取消原因'}
          <textarea rows={2} maxLength={500} {...props('reason')} />
        </label>
      )}
      {mode === 'start' && (
        <label className="wide check">
          <input
            type="checkbox"
            required
            checked={b.confirmed}
            onChange={(e) => set({ ...b, confirmed: e.target.checked })}
          />
          已核对部门编制、预算和招聘条件
        </label>
      )}
      {mode === 'cancel' && (
        <p className="wide hp-caption">
          取消后关闭关联岗位，保留已到岗记录。仍有面试预约、待建档录用或预入职时须先处理。
        </p>
      )}
    </Modal>
  )
}
