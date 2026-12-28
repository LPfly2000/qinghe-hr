import React, { useState, useRef } from 'react'
import { useNativeDialog } from './ui'
import {
  UserRoundPlus,
  Plus,
  Download,
  Columns3,
  List,
  Search,
  BriefcaseBusiness,
  Clock3,
  CalendarClock,
  ArrowUpRight,
  Check,
  FileCheck2,
  X,
  ListFilter,
  UserRoundCheck,
  CalendarDays,
  Pencil,
  ChevronRight,
} from 'lucide-react'
import { download, addDays } from './shared'
import './recruiting.css'

const stages = ['初筛', '面试', '录用', '已入职', '淘汰']
const visibleStage = (c) => (c.employeeId ? '已入职' : c.stage)
const isActive = (c) => !c.employeeId && c.stage !== '淘汰'
const nextDate = (c) => (c.stage === '录用' ? c.expectedDate : c.followDate)
const due = (c, today) => Boolean(isActive(c) && nextDate(c) && nextDate(c) <= today)
const stamp = (s) => s?.replace('T', ' ') || '—'
const shortDate = (s) => s?.slice(5).replace('T', ' ') || ''
const classOf = (c) => 'rc-step-' + stages.indexOf(visibleStage(c))
const available = (job) => job.state === '招聘中' && job.filled < job.slots
const jobLabel = (j) =>
  j.position + ' · ' + j.department + (available(j) ? '' : ' · ' + (j.filled >= j.slots ? '已招满' : j.state))
const includes = (q, ...xs) => xs.join(' ').toLowerCase().includes(q.trim().toLowerCase())
const indexes = new WeakMap()
function currentEmployee(d, c) {
  if (!c.employeeId) return null
  if (!indexes.has(d.employees)) indexes.set(d.employees, new Map(d.employees.map((x) => [x.id, x])))
  return indexes.get(d.employees).get(c.employeeId)
}
function hire(data, c, open) {
  open('employees', {
    name: c.name,
    phone: c.phone,
    department: c.department,
    position: c.position,
    hireDate: c.expectedDate || data.today,
    candidateId: c.id,
    candidateVersion: c.version,
  })
}
function CandidateAction({ c, data, open, go, pending, last }) {
  if (c.employeeId) {
    const employee = currentEmployee(data, c)
    return employee ? (
      <button onClick={() => open('employees', employee)}>查看档案</button>
    ) : (
      <button onClick={() => go('员工档案')}>查看档案</button>
    )
  }
  if (c.stage === '录用') return <button onClick={() => hire(data, c, open)}>建档</button>
  if (c.stage === '淘汰') return null
  if (!pending && last?.result === '通过')
    return (
      <button onClick={() => open('candidates', { ...c, stage: '录用', panel: 'offer' })}>确认录用</button>
    )
  return (
    <button onClick={() => open('candidates', { ...c, panel: 'interview' })}>
      {pending ? '面试反馈' : '安排面试'}
    </button>
  )
}
function exportCandidates(rows, appointments, d) {
  download('招聘进度-' + d.today, [
    [
      '候选人',
      '应聘部门',
      '岗位',
      '阶段',
      '跟进人',
      '来源',
      '待办日期',
      '最近面试',
      '面试官',
      '面试结果',
      '入职工号',
    ],
    ...rows.map((c) => {
      const i = appointments.get(c.id)?.[0]
      return [
        c.name,
        c.department,
        c.position,
        visibleStage(c),
        c.owner || '',
        c.source || '',
        isActive(c) ? nextDate(c) : '',
        i ? stamp(i.starts) : '',
        i?.interviewer || '',
        i?.result || '',
        currentEmployee(d, c)?.code || '',
      ]
    }),
  ])
}
function JobCard({ job, open }) {
  return (
    <article className="rc-job">
      <header>
        <span>{job.department}</span>
        <span className={available(job) ? 'rc-recruiting' : ''}>
          {job.filled >= job.slots ? '已招满' : job.state}
        </span>
      </header>
      <h3>{job.position}</h3>
      <p>
        {job.owner} · 目标到岗 {job.deadline}
      </p>
      <div className="rc-capacity">
        <span>
          {job.planId?'已建档':'已入职'}{' '}
          <b>
            {job.filled} / {job.slots}
          </b>
        </span>
        <span>{job.total} 名候选人</span>
      </div>
      {job.planId&&<button type="button" className="link" onClick={()=>open('record',{app:'plan',targetId:job.planId})}>用人需求 · 待建档 {job.offers} · 到岗 {job.arrived}</button>}
      <progress max={job.slots} value={job.filled} aria-label={job.position + '到岗进度'} />
      <footer>
        <button onClick={() => open('candidates', { panel: 'opening', opening: job })}>
          <Pencil />
          编辑岗位
        </button>
        {available(job) && (
          <button
            onClick={() =>
              open('candidates', {
                openingId: job.id,
                department: job.department,
                position: job.position,
                owner: job.owner,
              })
            }
          >
            <Plus />
            添加候选人
          </button>
        )}
      </footer>
    </article>
  )
}

export default function Recruiting({ data: d, open, go,initialFilter }) {
  const [expanded, expand] = useState(false)
  const [mode, modeTo] = useState('看板'),
    [search, Q] = useState(''),
    [department, D] = useState(''),
    [stage, S] = useState(''),
    [jobId, J] = useState(initialFilter?.openingId||''),
    [limit, L] = useState(16)
  if (d.user.role !== 'admin') return <section className="hint">仅管理员可查看招聘资料。</section>
  const candidates = d.candidates || [],
    jobs = d.openings || [],
    chosen=jobs.find(j=>j.id===jobId),
    interviews = d.interviews || []
  const appointments = new Map()
  for (const item of interviews) {
    if (!appointments.has(item.candidateId)) appointments.set(item.candidateId, [])
    appointments.get(item.candidateId).push(item)
  }
  const next = new Map(interviews.filter((x) => x.result === '已预约').map((x) => [x.candidateId, x]))
  const waiting = candidates.filter((c) => due(c, d.today))
  const metrics = [
    ['在招岗位', jobs.filter(available).length, BriefcaseBusiness, '岗位计划', '招聘中'],
    ['今日及逾期待办', waiting.length, Clock3, '列表', '待跟进'],
    ['已约面试', next.size, CalendarClock, '列表', '已预约'],
    ['录用待入职', candidates.filter((c) => visibleStage(c) === '录用').length, FileCheck2, '列表', '录用'],
    ['已入职', candidates.filter((c) => c.employeeId).length, UserRoundCheck, '列表', '已入职'],
  ]
  const positions = mode === '岗位计划'
  const reset = () => {
    Q('')
    D('')
    S('')
    J('')
    L(16)
  }
  function view(name, filter = '') {
    reset()
    modeTo(name)
    S(filter)
  }
  const filtered = candidates.filter((c) => {
    const i = next.get(c.id)
    if ((stage === '已预约' && !i) || (stage === '待跟进' && !due(c, d.today))) return false
    if (stages.includes(stage) && visibleStage(c) !== stage) return false
    return (
      (!department || c.department === department) &&
      (!jobId || c.openingId === jobId) &&
      includes(
        search,
        c.name,
        c.phone,
        c.department,
        c.position,
        c.owner,
        c.source,
        i?.interviewer,
        currentEmployee(d, c)?.code,
      )
    )
  })
  filtered.sort(
    (a, b) =>
      Number(due(b, d.today)) - Number(due(a, d.today)) ||
      (next.get(a.id)?.starts || nextDate(a) || '9999').localeCompare(
        next.get(b.id)?.starts || nextDate(b) || '9999',
      ),
  )
  const filteredJobs = jobs.filter(
    (j) =>
      (!department || j.department === department) &&
      (!stage ||
        (stage === '招聘中' ? available(j) : stage === '已招满' ? j.slots <= j.filled : j.state === stage)) &&
      includes(search, j.owner, j.department, j.position, j.state),
  )
  const exportRows =
    mode === '看板' && stage !== '淘汰' ? filtered.filter((c) => c.stage !== '淘汰') : filtered
  const filterCount = [department, stage, jobId].filter(Boolean).length
  const columns = stage && stages.includes(stage) ? [stage] : stages.filter((s) => s !== '淘汰')
  function info(c) {
    const interview = next.get(c.id)
    if (c.employeeId)
      return (
        <span>
          <Check />
          工号 {currentEmployee(d, c)?.code || '已分配'}
        </span>
      )
    if (interview)
      return (
        <span>
          <CalendarClock />
          {shortDate(interview.starts)} · {interview.interviewer}
        </span>
      )
    if (c.stage === '淘汰') return <span>流程已结束</span>
    const result = appointments.get(c.id)?.[0]?.result
    if (result && c.stage === '面试')
      return (
        <span>
          面试{result}
          {c.followDate ? ' · ' + shortDate(c.followDate) + ' 跟进' : ''}
        </span>
      )
    if (nextDate(c))
      return (
        <span>
          <CalendarDays />
          {shortDate(nextDate(c))} {c.stage === '录用' ? '预计入职' : '跟进'}
        </span>
      )
    return <span>{c.stage === '录用' ? '待办理入职' : c.stage === '面试' ? '待跟进面试' : '未安排跟进'}</span>
  }
  function card(c) {
    const history = appointments.get(c.id) || []
    return (
      <article key={c.id} className={'rc-card ' + classOf(c)}>
        <button className="rc-detail" onClick={() => open('candidates', c)}>
          <b>{c.name}</b>
          <ArrowUpRight />
          <small>
            {c.position} · {c.department}
          </small>
        </button>
        <div className={'rc-next ' + (due(c, d.today) ? 'rc-due' : '')}>{info(c)}</div>
        <footer>
          <span>
            {c.owner || '未分配'}
            {history.length ? ' · ' + history.length + ' 场' : ''}
          </span>
          <CandidateAction
            {...{ c, data: d, open, go, pending: next.get(c.id), last: appointments.get(c.id)?.[0] }}
          />
        </footer>
      </article>
    )
  }
  const listTotal = positions ? filteredJobs.length : filtered.length
  return (
    <section className="work recruiting">
      <div className="workhead">
        <div>
          <h1>招聘管理</h1>
          <p>跟进岗位、面试和录用，建档后自动分配入职任务</p>
        </div>
        <div className="buttons">
          {!positions && (
            <button
              className="act"
              disabled={!exportRows.length}
              onClick={() => exportCandidates(exportRows, appointments, d)}
            >
              <Download />
              导出
            </button>
          )}
          <button className="act" onClick={() => open('candidates', { panel: 'opening' })}>
            <Plus />
            新增岗位
          </button>
          <button className="act primary" disabled={!!chosen&&!available(chosen)} onClick={() => open('candidates',chosen?{department:chosen.department,position:chosen.position,openingId:chosen.id,owner:chosen.owner}:{})}>
            <UserRoundPlus />
            新增候选人
          </button>
        </div>
      </div>
      {chosen?.planId&&<div className="hint">
        <button className="link" onClick={()=>open('record',{app:'plan',targetId:chosen.planId})}>查看关联需求</button>　{chosen.department} · {chosen.position}　{chosen.state}　计划 {chosen.slots} 人，待建档 {chosen.offers} 人，预入职 {chosen.filled-chosen.arrived} 人，已到岗 {chosen.arrived} 人。{!available(chosen)&&'当前岗位不能新增候选人。'}
      </div>}
      <div className="rc-metrics paper">
        {metrics.map(([name, count, Icon, target, filter]) => (
          <button
            key={name}
            aria-pressed={mode === target && stage === filter}
            onClick={() => view(target, filter)}
          >
            <Icon />
            <span>{name}</span>
            <b>{count}</b>
          </button>
        ))}
      </div>
      <div className={'rc-bar ' + (expanded ? 'rc-expanded' : '')}>
        <div className="rc-tabs">
          {[
            ['看板', Columns3],
            ['列表', List],
            ['岗位计划', BriefcaseBusiness],
          ].map(([name, Icon]) => (
            <button
              key={name}
              aria-pressed={mode === name}
              onClick={() => {
                if (positions || name === '岗位计划') view(name)
                else {
                  modeTo(name)
                  L(16)
                }
              }}
            >
              <Icon />
              {name}
            </button>
          ))}
        </div>
        <label className="query">
          <Search />
          <input
            type="search"
            value={search}
            onChange={(e) => Q(e.target.value)}
            placeholder={positions ? '搜索岗位或负责人' : '搜索当前列表'}
          />
        </label>
        <button className="act rc-toggle" aria-expanded={expanded} onClick={() => expand(!expanded)}>
          <ListFilter />
          {expanded ? '收起' : '筛选'}
          {filterCount ? ' · ' + filterCount : ''}
        </button>
        <select
          aria-label="部门筛选"
          value={department}
          onChange={(e) => {
            D(e.target.value)
            J('')
          }}
        >
          <option value="">全部部门</option>
          {d.departments.map((x) => (
            <option key={x.id}>{x.name}</option>
          ))}
        </select>
        {positions && (
          <select aria-label="岗位状态筛选" value={stage} onChange={(e) => S(e.target.value)}>
            <option value="">全部状态</option>
            {['招聘中', '已招满', '已暂停', '已关闭'].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        )}
        {!positions && (
          <>
            <select aria-label="岗位筛选" value={jobId} onChange={(e) => J(e.target.value)}>
              <option value="">全部岗位</option>
              {jobs
                .filter((x) => !department || x.department === department)
                .map((x) => (
                  <option value={x.id} key={x.id}>
                    {jobLabel(x)}
                  </option>
                ))}
            </select>
            <select aria-label="阶段筛选" value={stage} onChange={(e) => S(e.target.value)}>
              <option value="">全部阶段</option>
              {[...stages, '待跟进', '已预约'].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </>
        )}
        <button className="link" onClick={reset}>
          重置
        </button>
      </div>
      {positions ? (
        <div className="rc-jobs">
          {filteredJobs.slice(0, limit).map((job) => (
            <JobCard key={job.id} {...{ job, open }} />
          ))}
        </div>
      ) : mode === '看板' ? (
        <>
          <div className="rc-board">
            {columns.map((name) => {
              const group = filtered.filter((c) => visibleStage(c) === name)
              return (
                <section className={'rc-column rc-step-' + stages.indexOf(name)} key={name}>
                  <h2>
                    <i />
                    {name}
                    <span>{group.length}</span>
                  </h2>
                  {group.slice(0, limit).map(card)}
                  {!group.length && <p className="rc-empty">暂无{name}记录</p>}
                  {group.length > limit && (
                    <button className="rc-more" onClick={() => L(limit + 16)}>
                      继续查看 · 余 {group.length - limit} 人
                    </button>
                  )}
                </section>
              )
            })}
          </div>
          {!stage && (
            <button
              className="rc-more"
              onClick={() => {
                S('淘汰')
                modeTo('列表')
              }}
            >
              查看已淘汰候选人（{filtered.filter((c) => c.stage === '淘汰').length}）<ChevronRight />
            </button>
          )}
        </>
      ) : (
        <div className="paper rc-list">
          {filtered.slice(0, limit).map((c) => (
            <article key={c.id} className={classOf(c)}>
              <button className="rc-detail" onClick={() => open('candidates', c)}>
                <b>{c.name}</b>
                <ArrowUpRight />
                <small>
                  {c.position} · {c.department}
                </small>
              </button>
              <span className="rc-pill">{visibleStage(c)}</span>
              <span className={'rc-next ' + (due(c, d.today) ? 'rc-due' : '')}>{info(c)}</span>
              <small>
                {c.owner || '未分配'} · {c.source || '未填来源'}
              </small>
              <div className="rc-actions">
                <button onClick={() => open('candidates', c)}>详情</button>
                <CandidateAction
                  {...{ c, data: d, open, go, pending: next.get(c.id), last: appointments.get(c.id)?.[0] }}
                />
              </div>
            </article>
          ))}
        </div>
      )}
      {mode !== '看板' && listTotal > limit && (
        <button className="rc-more" onClick={() => L(limit + 16)}>
          加载更多（剩余 {listTotal - limit}）
        </button>
      )}
      {!listTotal && mode !== '看板' && (
        <div className="empty">暂无{positions ? '招聘岗位' : '候选人'}，可调整筛选或在右上方新增。</div>
      )}
    </section>
  )
}

function historyOf(d, c) {
  return (d.interviews || []).filter((i) => i.candidateId === c.id)
}
function init(d, row) {
  if (row.panel === 'opening')
    return (
      row.opening || {
        department: d.departments[0]?.name || '',
        slots: 1,
        owner: d.user.name,
        deadline: addDays(d.today, 30),
        state: '招聘中',
      }
    )
  if (row.panel === 'interview') {
    const booked = historyOf(d, row).find((i) => i.result === '已预约')
    return {
      candidateId: row.id,
      version: row.version,
      starts: d.today + 'T10:00',
      duration: 45,
      interviewer: '',
      location: '',
      result: '已预约',
      ...booked,
      followDate: addDays(d.today, 1),
    }
  }
  return {
    department: d.departments[0]?.name || '',
    stage: '初筛',
    owner: d.user.name,
    followDate: addDays(d.today, 1),
    ...row,
  }
}
export function RecruitingEditor(props) {
  return <RecruitmentForm key={props.modal.row.panel || 'detail'} {...props} />
}
function RecruitmentForm({ data: d, modal, open, notify, refresh, api, close }) {
  const { row } = modal
  const [changed, mark] = useState(false)
  const [r, set] = useState(() => init(d, row)),
    [error, show] = useState(''),
    [busy, wait] = useState(false)
  const ref = useRef()
  const openings = d.openings || []
  const job = row.panel === 'opening',
    appointment = row.panel === 'interview'
  const hired = !!row.employeeId && !job && !appointment
  const existing = !!r.id,
    history = historyOf(d, row),
    booked = history.find((i) => i.result === '已预约')
  const title = job
    ? existing
      ? '编辑岗位'
      : '新增岗位'
    : appointment
      ? existing
        ? '面试跟进'
        : '安排面试'
      : hired
        ? '入职详情'
        : row.panel === 'offer'
          ? '确认录用'
          : existing
            ? '候选人详情'
            : '新增候选人'
  const selectedJob = openings.find((o) => o.id === r.openingId)
  useNativeDialog(ref)
  function update(key, value) {
    const patch = { [key]: value }
    if (key === 'openingId') {
      const job = openings.find((x) => x.id === value)
      if (job) Object.assign(patch, { department: job.department, position: job.position, owner: job.owner })
    }
    mark(true)
    set({ ...r, ...patch })
    show('')
  }
  function field(key, label, type = 'text', options = {}) {
    const { required = false, wide = false, disabled = false, ...rest } = options
    const attrs = {
      value: r[key] ?? '',
      onChange: (e) => update(key, e.target.value),
      required,
      disabled: hired || disabled || busy,
      ...rest,
    }
    return (
      <label key={key} className={wide ? 'wide' : ''}>
        <span>
          {label}
          {required && !attrs.disabled && <em> *</em>}
        </span>
        {Array.isArray(type) ? (
          <select {...attrs}>
            {type.map((x) => {
              const [v, title] = Array.isArray(x) ? x : [x, x]
              return (
                <option value={v} key={v}>
                  {title}
                </option>
              )
            })}
          </select>
        ) : type === 'area' ? (
          <textarea {...attrs} rows="3" maxLength={2000} />
        ) : (
          <input {...attrs} type={type} />
        )}
      </label>
    )
  }
  async function submit(e) {
    e.preventDefault()
    if (hired || busy) return
    wait(true)
    show('')
    try {
      const path = job ? 'opening' : appointment ? 'interview' : 'candidate'
      await api('recruiting/' + path, r)
      close()
      try {
        await refresh()
        notify(
          job
            ? '岗位已保存'
            : appointment && r.result === '已预约'
              ? '已登记面试时间，请另行通知双方'
              : appointment
                ? '面试结果已保存'
                : '候选人已保存',
        )
      } catch {
        notify('保存成功，列表同步失败，请刷新核对')
      }
    } catch (err) {
      show(err.message)
    } finally {
      wait(false)
    }
  }
  const required = { required: true },
    departments = d.departments.map((x) => x.name)
  const done = appointment && r.result !== '已预约'
  const guide = booked ? booked.guide : openings.find((job) => job.id === row.openingId)?.guide
  const managed=job&&!!row.opening?.planId
  const bound = managed||job && row.opening?.total > 0
  const nextRound =
    existing &&
    !appointment &&
    !job &&
    !hired &&
    !booked &&
    (row.stage === '面试' || row.panel === 'offer') &&
    history[0]?.result === '通过'

  function dismiss() {
    if (!busy && (!changed || window.confirm('有未保存的更改，确定关闭吗？'))) close()
  }
  const historyBlock = history.length > 0 && (
    <div className="wide rc-timeline">
      <h3>面试记录 · {history.length} 场</h3>
      {history.map((i) => (
        <section className="rc-round" key={i.id}>
          <strong>
            {stamp(i.starts)} · {i.result}
          </strong>
          <p>
            {i.interviewer} · {i.duration} 分钟 · {i.location}
          </p>
          {i.feedback && <p>{i.feedback}</p>}
          <Guide read guide={i.guide} answers={i.answers} />
        </section>
      ))}
    </div>
  )
  return (
    <dialog
      ref={ref}
      className="editor rc-editor"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        dismiss()
      }}
    >
      <form onSubmit={submit}>
        <header>
          <h2>{title}</h2>
          <button type="button" aria-label="关闭" disabled={busy} onClick={dismiss}>
            <X />
          </button>
        </header>
        <div className="fields">
          {job ? (
            <>
              {field('department', '用人部门', departments, { ...required, disabled: bound })}
              {field('position', '招聘岗位', 'text', { ...required, disabled: bound, maxLength: 80 })}
              {field('slots', '招聘人数', 'number', { ...required, min: 1, max: 500,disabled:managed })}
              {field('owner', '招聘负责人', 'text', {...required,disabled:managed})}
              {field('deadline', '目标到岗日', 'date', {...required,disabled:managed})}
              {field('state', '岗位状态', managed&&row.opening.state!=='已关闭'?['招聘中','已暂停']:['招聘中', '已暂停', '已关闭'], {...required,disabled:managed&&row.opening.state==='已关闭'})}
              {field('description', '岗位要求与工作内容', 'area', { wide: true })}
              <GuideBuilder items={r.guide} onChange={(value) => update('guide', value)} />
              {managed&&<div className='wide hint'>名额、负责人和目标日请在关联用人需求中调整。暂停期间仍保留编制，取消需求后关闭岗位。</div>}
              {bound&&!managed && (
                <div className="wide hint">
                  岗位已关联候选人，部门和岗位名不可修改。暂停、关闭或招满后，不再接收新申请或办理入职。
                </div>
              )}
            </>
          ) : appointment ? (
            <>
              <div className="wide hint">
                {row.name} · {row.department} · {row.position}
                <br />
                使用北京时间，预约只写入系统，请另行通知面试双方。
              </div>
              {existing &&
                field(
                  'result',
                  '办理方式',
                  [
                    ['已预约', '保留预约或改期'],
                    ['通过', '通过'],
                    ['待定', '待定'],
                    ['未通过', '未通过并淘汰'],
                    ['未到场', '未到场'],
                    ['取消', '取消面试'],
                  ],
                  { wide: true, ...required },
                )}
              {field('starts', '面试时间', 'datetime-local', { ...required, disabled: done })}
              {field('duration', '时长（分钟）', 'number', { ...required, min: 5, max: 480, disabled: done })}
              {field('interviewer', '面试官', 'text', { ...required, disabled: done, maxLength: 80 })}
              {field('location', '面试地点或方式', 'text', { ...required, disabled: done, maxLength: 200 })}
              {!['取消', '未到场'].includes(r.result) && (
                <Guide
                  guide={guide}
                  answers={r.answers}
                  edit={done}
                  change={(value) => update('answers', value)}
                />
              )}
              {done &&
                field('feedback', '面试反馈或原因', 'area', {
                  wide: true,
                  required: !['未到场', '取消'].includes(r.result),
                })}
              {done && r.result !== '未通过' && field('followDate', '下次跟进日', 'date', { wide: true })}
              {r.result === '通过' && (
                <div className="wide hint">通过本轮面试后可安排下一轮，也可从候选人详情中确认录用。</div>
              )}
            </>
          ) : (
            <>
              {hired && (
                <div className="wide hint">
                  已入职 · 工号 {currentEmployee(d, row)?.code || '已分配'}　{row.hiredAt}
                  <br />
                  到「业务应用 → 入职任务」查看交接进度。
                </div>
              )}
              {field('name', '候选人姓名', 'text', { ...required, maxLength: 80 })}
              {field('phone', '手机', 'tel', { maxLength: 32 })}
              {field(
                'openingId',
                '招聘计划',
                [
                  ['', '手动填写岗位'],
                  ...openings
                    .filter((x) => available(x) || x.id === r.openingId)
                    .map((j) => [j.id, jobLabel(j)]),
                ],
                { wide: true, disabled: !!booked||!!(row.id&&row.stage!=='淘汰'&&openings.find(o=>o.id===row.openingId)?.planId) },
              )}
              {selectedJob?.planId&&<p className="wide hint">关联需求 · 计划 {selectedJob.slots} 人，已建档 {selectedJob.filled} 人，待建档 {selectedJob.offers} 人。{selectedJob.filled+selectedJob.offers>=selectedJob.slots?'当前无新增录用名额。':'录用前将核对部门编制。'}</p>}
              {field('department', '应聘部门', departments, {
                ...required,
                disabled: !!selectedJob || !!booked,
              })}
              {field('position', '应聘岗位', 'text', {
                ...required,
                disabled: !!selectedJob || !!booked,
                maxLength: 80,
              })}
              {field('owner', '跟进人', 'text', { maxLength: 80 })}
              {field('source', '简历来源', 'text', { maxLength: 80, placeholder: '内推、招聘网站等' })}
              {field('stage', '招聘阶段', ['初筛', '面试', '录用', '淘汰'], {
                ...required,
                disabled: !!booked,
              })}
              {r.stage === '录用'
                ? field('expectedDate', '预计入职日', 'date')
                : r.stage !== '淘汰' && field('followDate', '下次跟进日', 'date', { disabled: !!booked })}
              {booked && (
                <div className="wide hint">有待处理的面试，请在看板中点击「面试反馈」后再变更阶段。</div>
              )}
              {r.stage === '录用' && !hired && (
                <div className="wide hint">
                  保存后从「录用」办理建档。成功建档后会生成 3 项入职任务，请核对部门、岗位与入职日。
                </div>
              )}
              {field('note', '跟进记录', 'area', { wide: true })}
              {historyBlock}
            </>
          )}
        </div>
        {error && (
          <div role="alert" className="err">
            {error}
          </div>
        )}
        <footer>
          <button type="button" className="act" disabled={busy} onClick={dismiss}>
            {hired ? '关闭' : '取消'}
          </button>
          {nextRound && (
            <button
              type="button"
              className="act"
              disabled={busy}
              onClick={() => {
                if (!changed || window.confirm('放弃未保存内容并安排下一轮面试？')) {
                  open('candidates', { ...row, stage: '面试', panel: 'interview' })
                }
              }}
            >
              下一轮面试
            </button>
          )}
          {!hired && (
            <button className="act primary" disabled={busy}>
              {busy ? '保存中…' : '保存'}
            </button>
          )}
        </footer>
      </form>
    </dialog>
  )
}

const guideTemplates = {
  通用岗位: [
    { label: '问题处理', question: '举例说明一次任务受阻的经历。你如何定位原因并验证解决方案？' },
    { label: '沟通协作', question: '当两个合作方对交付要求理解不同时，你如何让双方确认范围和期限？' },
    { label: '学习与改进', question: '最近一次按反馈改变工作方法是什么时候？结果如何衡量？' },
  ],
  生产现场: [
    { label: '操作规范', question: '请说明开工前核对工单、工具和作业标准的顺序。发现不一致时如何处理？' },
    { label: '质量追溯', question: '发现一批产品尺寸偏差时，你会怎样记录、隔离和上报？' },
    { label: '交接协作', question: '班末还有未处理异常，如何向下一班说明状态和需要跟进的动作？' },
  ],
}
function GuideBuilder({ items = [], onChange }) {
  function mutate(index, patch) {
    onChange(items.map((item, i) => (i === index ? { ...item, ...patch } : item)))
  }
  return (
    <section className="wide rc-guide">
      <h3>
        面试评价表 <small>选填 · {items.length}/6</small>
      </h3>
      <p>为同岗位设置一致的问题。更改只影响新预约，不改写之前的面试。</p>
      {!items.length && (
        <div className="rc-guide-actions">
          {Object.entries(guideTemplates).map(([label, guide]) => (
            <button key={label} className="act" type="button" onClick={() => onChange(guide)}>
              {label}模板
            </button>
          ))}
        </div>
      )}
      {items.map((item, i) => (
        <section key={i}>
          <header>
            <b>维度 {i + 1}</b>
            <button type="button" className="link" onClick={() => onChange(items.filter((_, n) => n !== i))}>
              移除维度 {i + 1}
            </button>
          </header>
          <input
            aria-label={'评价维度 ' + (i + 1)}
            placeholder="例如，质量追溯"
            maxLength={30}
            required
            value={item.label}
            onChange={(e) => mutate(i, { label: e.target.value })}
          />
          <textarea
            rows="2"
            aria-label={'面试问题 ' + (i + 1)}
            placeholder="围绕岗位要求，填写具体情境和问题"
            maxLength={240}
            required
            value={item.question}
            onChange={(e) => mutate(i, { question: e.target.value })}
          />
        </section>
      ))}
      {items.length < 6 && (
        <button
          className="link"
          type="button"
          onClick={() => onChange([...items, { label: '', question: '' }])}
        >
          ＋ 添加评价维度
        </button>
      )}
    </section>
  )
}

function Guide({ guide = [], answers = [], edit = false, read = false, change }) {
  if (!guide.length) return null
  function modify(i, patch) {
    change(guide.map((_, n) => (n === i ? { ...answers[n], ...patch } : answers[n] || {})))
  }
  return (
    <section className="wide rc-guide">
      <h3>
        结构化面试 <small>{guide.length} 个维度</small>
      </h3>
      {edit && <p>依据面试中的实际回答逐项记录。系统不换算总分，面试结果由人确认。</p>}
      {guide.map((q, i) => (
        <section key={i}>
          <header>
            <b>
              {i + 1}. {q.label}
            </b>
            {read && answers[i]?.rating && <strong>{answers[i].rating}</strong>}
          </header>
          <p>{q.question}</p>
          {edit && (
            <>
              <select
                aria-label={q.label + '评价'}
                value={answers[i]?.rating || ''}
                required
                onChange={(e) => modify(i, { rating: e.target.value })}
              >
                <option value="">请选择评价</option>
                {['未观察', '需提升', '符合', '突出'].map((x) => (
                  <option key={x}>{x}</option>
                ))}
              </select>
              <textarea
                aria-label={q.label + '依据'}
                placeholder="填写回答中的具体事实或未观察原因"
                required
                maxLength={500}
                rows="2"
                value={answers[i]?.evidence || ''}
                onChange={(e) => modify(i, { evidence: e.target.value })}
              />
            </>
          )}
          {read && answers[i]?.evidence && <div>{answers[i].evidence}</div>}
        </section>
      ))}
    </section>
  )
}
