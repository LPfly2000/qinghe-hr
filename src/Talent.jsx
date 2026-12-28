import React, { useState, useEffect, useRef } from 'react'
import { useNativeDialog } from './ui'
import {
  BookOpen,
  GraduationCap,
  ClipboardCheck,
  BadgeCheck,
  CalendarClock,
  Plus,
  Search,
  Download,
  X,
  ArrowRight,
  RefreshCw,
} from 'lucide-react'
import { WorkspaceTable, exportRows } from './Table'
import { addDays } from './shared'
import './talent.css'

const tabs = ['学习任务', '课程库', '成长计划', '岗位资格', '证照提醒', '学习台账']
const finished = (r) => ['已结业', '已取消'].includes(r.status)
const urgent = (r) => ['待复审', '复审逾期'].includes(r.review)
const search = (query, ...values) =>
  values.some((x) =>
    String(x || '')
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  )
const distinct = (rows, key) =>
  [...new Set(rows.map((x) => x[key]).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'zh-CN'))
const display = (e) => (e ? e.name + ' · ' + e.code : '—')
function Badge({ value }) {
  const kind = ['已结业', '有效', '已达成'].includes(value)
    ? 'green'
    : ['需补训', '复审逾期', '缺证', '需改进'].includes(value)
      ? 'red'
      : ['待复审', '待验收', '复审中', '待取证'].includes(value)
        ? 'orange'
        : ['已取消', '已注销', '未分派'].includes(value)
          ? 'gray'
          : 'blue'
  return <span className={'pill ' + kind}>{value}</span>
}
const badge = (v) => <Badge value={v} />
const label = (r) =>
  r.courseId ? r.status : { 已结业: '已达成', 学习中: '进行中', 需补训: '需改进' }[r.status] || r.status
function Select({ label, value, onChange, options, all, required = false }) {
  return (
    <select
      aria-label={label}
      required={required}
      value={value || ''}
      onChange={(e) => onChange(e.target.value)}
    >
      <option value="">{all || '请选择'}</option>
      {options.map((x) =>
        typeof x === 'string' ? (
          <option key={x}>{x}</option>
        ) : (
          <option key={x.id} value={x.id}>
            {x.label || x.title}
          </option>
        ),
      )}
    </select>
  )
}
function Modal({ title, close, save, children, action, busy, error, disabled = false }) {
  const ref = useRef()
  useNativeDialog(ref)
  return (
    <dialog
      className="editor tl-dialog"
      ref={ref}
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          if (action && !busy && !disabled) save()
        }}
      >
        <header>
          <h2>{title}</h2>
          <button type="button" aria-label="关闭" disabled={busy} onClick={close}>
            <X size={18} />
          </button>
        </header>
        <div className="fields">{children}</div>
        {error && (
          <p role="alert" className="err">
            {error}
          </p>
        )}
        <footer>
          <button className="act" type="button" onClick={close} disabled={busy}>
            {action ? '取消' : '关闭'}
          </button>
          {action && (
            <button className="act primary" disabled={busy || disabled}>
              {busy ? '处理中…' : action}
            </button>
          )}
        </footer>
      </form>
    </dialog>
  )
}
function TaskDialog({ id, api, d, done, close, today }) {
  const [info, set] = useState(null),
    [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [note, edit] = useState(''),
    [decision, choose] = useState(''),
    [due, change] = useState(addDays(today, 7)),
    [revision, reload] = useState(0)
  useEffect(() => {
    let active = true
    api('talent/task?id=' + encodeURIComponent(id)).then(
      (x) => {
        if (active) {
          set(x)
          fail('')
          choose('')
          edit('')
        }
      },
      (e) => {
        if (active) fail(e.message)
      },
    )
    return () => {
      active = false
    }
  }, [id, revision])
  const t = info?.task
  if (!t)
    return (
      <Modal {...{ close, error }} title="查看任务">
        {!error ? (
          '读取中…'
        ) : (
          <button type="button" className="act" onClick={() => reload(revision + 1)}>
            重新读取
          </button>
        )}
      </Modal>
    )
  const owner = d.employees.find((x) => x.id === t.employeeId),
    mine = t.employeeId === d.user.employeeId,
    manage = d.user.role !== 'staff' && !mine
  const action =
    decision ||
    (mine && t.status === '待学习'
      ? '开始学习'
      : mine && ['学习中', '需补训'].includes(t.status)
        ? '提交成果'
        : '')
  const textAction = !t.courseId && action === '退回补训' ? '退回改进' : action
  async function save() {
    fail('')
    wait(true)
    try {
      await api('talent/action', { id, version: t.version, note, due, action })
      await done(textAction + '成功')
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      {...{ save, close, busy, error }}
      title={t.courseId ? '学习任务' : '个人成长计划'}
      action={textAction}
    >
      <section className="tl-summary wide">
        <div>
          <h3>{t.title}</h3>
          {badge(label(t))}
        </div>
        <p>
          {display(owner)} · 截止 {t.due}
          {t.courseId ? ' · ' + t.duration + ' 学时' : ''}
        </p>
      </section>
      <div className="tl-copy wide">
        <strong>{t.courseId ? '学习内容' : '行动计划'}</strong>
        <p>{t.content}</p>
        <strong>验收标准</strong>
        <p>{t.criteria}</p>
      </div>
      <div className="tl-events wide">
        <strong>学习记录</strong>
        {info.events.map((ev, i) => (
          <article key={i}>
            <div>
              <b>{!t.courseId && ev.action === '退回补训' ? '退回改进' : ev.action}</b> · {ev.actor}
              <small>{ev.createdAt}</small>
            </div>
            <p>{ev.note}</p>
          </article>
        ))}
      </div>
      {manage && !finished(t) && (
        <div className="buttons wide">
          {t.status === '待验收' && owner?.status !== '离职' && (
            <>
              <button
                type="button"
                className="act"
                aria-pressed={action === '验收通过'}
                onClick={() => choose('验收通过')}
              >
                通过验收
              </button>
              <button
                type="button"
                className="act"
                aria-pressed={action === '退回补训'}
                onClick={() => choose('退回补训')}
              >
                {t.courseId ? '要求补训' : '要求改进'}
              </button>
            </>
          )}
          <button
            type="button"
            className="act"
            aria-pressed={action === '取消任务'}
            onClick={() => choose('取消任务')}
          >
            取消此任务
          </button>
        </div>
      )}
      {action && action !== '开始学习' && (
        <label className="wide">
          {action === '提交成果'
            ? '成果与学习回执'
            : action === '取消任务'
              ? '取消原因'
              : action === '退回补训'
                ? t.courseId
                  ? '补训要求'
                  : '改进要求'
                : '验收意见'}
          <textarea
            required
            rows={4}
            value={note}
            onChange={(e) => edit(e.target.value)}
            maxLength={action === '提交成果' ? 4000 : 2000}
            placeholder={
              action === '提交成果' ? '对照验收标准说明完成结果，避免填写敏感信息。' : '请填写具体说明'
            }
          />
        </label>
      )}
      {action === '退回补训' && (
        <label className="wide">
          新的截止日期
          <input required type="date" value={due} min={today} onChange={(e) => change(e.target.value)} />
        </label>
      )}
      {error && (
        <button className="act wide" type="button" onClick={() => reload(revision + 1)}>
          重新读取最新任务
        </button>
      )}
    </Modal>
  )
}
function Builder({ mode, row, meta, d, api, close, done }) {
  const [form, set] = useState(() => ({
      due: addDays(meta.today, 14),
      duration: 1,
      employeeId: d.user.employeeId,
      kind: '课程',
      ...row,
    })),
    [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [preview, show] = useState(null)
  const previewRef = useRef()
  useEffect(() => {
    if (preview) previewRef.current?.scrollIntoView({ block: 'nearest' })
  }, [preview])
  const [team, restrict] = useState(''),
    [post, limit] = useState(''),
    [query, Q] = useState(''),
    [selected, pick] = useState(row?.employeeId ? [row.employeeId] : [])
  const course = mode === 'course',
    assign = mode === 'assign',
    rule = mode === 'requirement',
    goal = mode === 'goal'
  const courseOptions = meta.courses.filter((c) => !c.archived)
  const members = d.employees.filter((e) => e.status !== '离职')
  const people = new Map(members.map((e) => [e.id, e]))
  const blocked = new Map(meta.eligibility.map((e) => [e.employeeId, e.reason]))
  members.sort(
    (a, b) => Number(!!blocked.get(a.id)) - Number(!!blocked.get(b.id)) || a.code.localeCompare(b.code),
  )
  const filtered = members.filter(
    (e) =>
      (!team || e.department === team) && (!post || post === e.position) && search(query, e.name, e.code),
  )
  const title = assign
    ? '分派课程'
    : course
      ? row?.id
        ? '编辑课程'
        : '新增课程'
      : rule
        ? '岗位要求'
        : '新建成长计划'
  const action = assign ? (preview ? '确认分派' : '预览分派') : rule ? '新增要求' : '保存'
  const patch = (x) => {
    set({ ...form, ...x })
    show(null)
    fail('')
  }
  const change = (ids, checked) => {
    pick(checked ? [...new Set([...selected, ...ids])] : selected.filter((x) => !ids.includes(x)))
    show(null)
    fail('')
  }
  const field = (key, name, count = 80, rows = 0) => (
    <label className="wide">
      {name}
      {rows ? (
        <textarea
          required
          rows={rows}
          value={form[key] || ''}
          maxLength={count}
          onChange={(e) => patch({ [key]: e.target.value })}
        />
      ) : (
        <input
          required
          value={form[key] || ''}
          maxLength={count}
          onChange={(e) => patch({ [key]: e.target.value })}
        />
      )}
    </label>
  )
  async function save() {
    wait(true)
    fail('')
    try {
      const body = assign
        ? {
            employeeIds: selected,
            courseId: form.courseId,
            due: form.due,
            repeat: !!form.repeat,
            token: preview?.token,
          }
        : course
          ? { ...form, duration: Number(form.duration) }
          : form
      const result = await api('talent/' + (assign && !preview ? 'preview' : mode), body)
      if (assign && !preview) {
        show(result)
        return
      }
      await done(assign ? '已分派 ' + result.count + ' 人' : title + '已保存', mode)
    } catch (e) {
      fail(e.message)
      if (assign) show(null)
    } finally {
      wait(false)
    }
  }
  async function remove(rule) {
    if (!confirm('移除「' + rule.position + ' · ' + rule.title + '」的岗位要求？原有学习记录将保留。'))
      return
    wait(true)
    try {
      await api('talent/requirement', { id: rule.id, version: rule.version, remove: true })
      await done('已移除岗位要求', mode)
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      {...{ title, close, busy, error, save, action }}
      disabled={assign && (!selected.length || preview?.employeeIds.length === 0)}
    >
      {goal && (
        <label className="wide">
          计划执行人
          <Select
            required
            label="计划执行人"
            options={members.map((e) => ({
              id: e.id,
              label: display(e) + (blocked.get(e.id) ? ' · ' + blocked.get(e.id) : ''),
            }))}
            value={form.employeeId}
            onChange={(employeeId) => patch({ employeeId })}
          />
        </label>
      )}
      {goal && blocked.get(form.employeeId) && (
        <p className="hint wide">{blocked.get(form.employeeId)}，请联系管理员配置员工或验收人账号。</p>
      )}
      {(course || goal) && (
        <>
          {field('title', course ? '课程名称' : '成长目标')}
          {course && (
            <label>
              学时
              <input
                type="number"
                required
                min="0.25"
                step="0.25"
                max="200"
                value={form.duration}
                onChange={(e) => patch({ duration: e.target.value })}
              />
            </label>
          )}
          {field('content', course ? '学习内容' : '行动计划', course ? 8000 : 2000, 5)}
          {field('criteria', '验收标准', 2000, 3)}
          {course && row?.id && (
            <p className="hint wide">编辑只会影响后续分派，已分派的课程保留原内容与验收要求。</p>
          )}
        </>
      )}
      {rule && (
        <>
          <label>
            适用岗位
            <Select
              label="适用岗位"
              required
              options={distinct(members, 'position')}
              value={form.position}
              onChange={(position) => patch({ position })}
            />
          </label>
          <label>
            要求类型
            <Select
              label="要求类型"
              required
              options={['课程', '证照']}
              value={form.kind}
              onChange={(kind) => patch({ kind })}
            />
          </label>
          {form.kind === '证照' && field('title', '证照名称（与台账完全一致）')}
        </>
      )}
      {(assign || (rule && form.kind === '课程')) && (
        <label className="wide">
          选择课程
          <Select
            label="选择课程"
            required
            options={courseOptions}
            value={form.courseId}
            onChange={(courseId) => patch({ courseId })}
          />
        </label>
      )}
      {rule && (
        <div className="wide tl-rules">
          <strong>已配置的岗位要求</strong>
          {!meta.rules.length && <p>暂未配置</p>}
          {meta.rules.map((r) => (
            <div key={r.id}>
              <span>
                {r.position} · {r.kind} · {r.title}
              </span>
              <button type="button" className="link" disabled={busy} onClick={() => remove(r)}>
                移除
              </button>
            </div>
          ))}
        </div>
      )}
      {(assign || goal) && (
        <label>
          截止日期
          <input
            type="date"
            required
            min={meta.today}
            value={form.due}
            onChange={(e) => patch({ due: e.target.value })}
          />
        </label>
      )}
      {assign && (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={!!form.repeat}
              onChange={(e) => patch({ repeat: e.target.checked })}
            />
            允许已结业员工复训
          </label>
          <div className="wide tl-select">
            <Select
              label="筛选部门"
              options={distinct(members, 'department')}
              value={team}
              onChange={restrict}
              all="全部部门"
            />
            <Select
              label="筛选岗位"
              options={distinct(members, 'position')}
              value={post}
              onChange={limit}
              all="全部岗位"
            />
            <input
              aria-label="搜索分派人员"
              placeholder="姓名或工号"
              value={query}
              onChange={(e) => Q(e.target.value)}
            />
          </div>
          <div className="wide tl-selection">
            <strong>已选 {selected.length} 人</strong>
            <button
              type="button"
              className="link"
              onClick={() =>
                change(
                  filtered.map((x) => x.id),
                  true,
                )
              }
            >
              全选筛选结果（{filtered.length}）
            </button>
            <button type="button" className="link" onClick={() => change(selected, false)}>
              清空
            </button>
          </div>
          <div className="wide tl-members" aria-label="分派对象">
            {filtered.map((e) => (
              <label key={e.id} className="check">
                <input
                  type="checkbox"
                  checked={selected.includes(e.id)}
                  onChange={(event) => change([e.id], event.target.checked)}
                />
                <span>
                  {display(e)}
                  <small>
                    {e.department} · {e.position}
                  </small>
                </span>
                <small>{blocked.get(e.id)}</small>
              </label>
            ))}
            {!filtered.length && <p>没有匹配人员</p>}
          </div>
          {preview && (
            <section ref={previewRef} className="wide tl-preview" role="status">
              <strong>
                可分派 {preview.employeeIds.length} 人，跳过 {preview.skipped.length} 人
              </strong>
              <p>{preview.employeeIds.map((id) => display(people.get(id))).join('、')}</p>
              {preview.skipped.map((x) => (
                <p key={x.employeeId}>
                  {display(people.get(x.employeeId))} · {x.reason}
                </p>
              ))}
            </section>
          )}
        </>
      )}
    </Modal>
  )
}
export default function Talent({ data: d, api, go, notify, refresh, initialFilter, open }) {
  const [meta, set] = useState(null),
    [error, fail] = useState(''),
    [tab, select] = useState('学习任务'),
    [modal, show] = useState(null),
    [query, Q] = useState(''),
    [status, S] = useState(''),
    [team, T] = useState(''),
    [post, P] = useState(''),
    [mine, M] = useState(false),
    [rev, reload] = useState(0)
  const initial = useRef(null)
  const manage = d.user.role !== 'staff',
    admin = d.user.role === 'admin'
  function switchTo(name, filter = '') {
    select(name)
    S(filter)
    Q('')
    T('')
    P('')
    M(false)
  }
  useEffect(() => {
    let active = true
    api('talent').then(
      (x) => {
        if (!active) return
        set(x)
        fail('')
        show((prev) => (prev?.mode === 'task' && !x.tasks.some((t) => t.id === prev.id) ? null : prev))
        if (initialFilter && initial.current !== initialFilter) {
          initial.current = initialFilter
          const item = x.tasks.find(
            (t) => t.id === (initialFilter.target || initialFilter.id || initialFilter),
          )
          if (item) {
            switchTo(item.courseId ? '学习任务' : '成长计划')
            show({ mode: 'task', id: item.id })
          } else if (typeof initialFilter === 'string' && initialFilter.startsWith('license:')) {
            switchTo('证照提醒')
            const record = x.licenses.find((r) => r.id === initialFilter.slice(8))
            if (record) Q(record.title)
            else fail('当前账号无法查看此证照')
          } else if(initialFilter.mode==='岗位资格'&&initialFilter.employeeId){
            const employee=d.employees.find(e=>e.id===initialFilter.employeeId)
            switchTo('岗位资格')
            if(employee)Q(employee.code)
            else fail('当前账号无法查看此员工的岗位资格')
          } else if (tabs.includes(initialFilter)) switchTo(initialFilter)
          else fail('任务不存在或已不在当前权限范围内')
        }
      },
      (e) => {
        if (active) fail(e.message)
      },
    )
    return () => {
      active = false
    }
  }, [d, rev, initialFilter])
  const close = () => show(null)
  async function done(message, mode) {
    close()
    notify(message)
    if (mode)
      switchTo({ course: '课程库', requirement: '岗位资格', assign: '学习任务', goal: '成长计划' }[mode])
    try {
      await refresh()
    } catch (e) {
      reload((v) => v + 1)
      fail(e.message)
    }
  }
  async function archive(r) {
    if (!confirm((r.archived ? '恢复' : '归档') + '「' + r.title + '」？原有学习任务将保留。')) return
    try {
      await api('talent/course', { id: r.id, version: r.version, archived: !r.archived })
      await done(r.archived ? '已恢复课程' : '已归档课程')
    } catch (e) {
      fail(e.message)
    }
  }
  const header = (
    <div className="workhead">
      <div>
        <h1>人才发展</h1>
        <p>{admin ? '全公司' : manage ? d.user.department : '我的学习'} · 培训、个人成长与岗位资格</p>
      </div>
      <div className="buttons">
        <button className="act" aria-label="刷新人才发展" onClick={() => reload(rev + 1)}>
          <RefreshCw />
        </button>
        {(tab === '证照提醒' || tab === '学习台账') && (
          <button
            className="act"
            onClick={() => go('业务应用', tab === '证照提醒' ? 'license' : 'learning')}
          >
            打开台账
          </button>
        )}
        {admin && tab === '岗位资格' && (
          <button className="act" onClick={() => show({ mode: 'requirement' })}>
            岗位要求
          </button>
        )}
        {admin && tab === '课程库' && (
          <button className="act" onClick={() => show({ mode: 'course' })}>
            <Plus />
            新增课程
          </button>
        )}
        <button className={'act ' + (!manage ? 'primary' : '')} onClick={() => show({ mode: 'goal' })}>
          <Plus />
          新建成长计划
        </button>
        {manage && (
          <button
            className="act primary"
            onClick={() =>
              show({
                mode: meta?.courses.some((r) => !r.archived) ? 'assign' : admin ? 'course' : 'assign',
              })
            }
            disabled={!meta || (!admin && !meta.courses.length)}
          >
            <GraduationCap />
            {meta && !meta.courses.some((r) => !r.archived) && admin ? '创建首门课程' : '分派课程'}
          </button>
        )}
      </div>
    </div>
  )
  const problem = error && (
    <p className="err" role="alert">
      {error}
    </p>
  )
  if (!meta)
    return (
      <section className="work tl-page">
        {header}
        {problem || '正在读取学习任务…'}
      </section>
    )
  const { tasks, licenses, legacy, courses, rules, matrix, today } = meta
  const employees = new Map(d.employees.map((e) => [e.id, e])),
    requirements = new Map(rules.map((r) => [r.id, r]))
  const owner = (r) => employees.get(r.employeeId)
  const my = (r) => r.employeeId === d.user.employeeId
  const activeLearning = (r) => r.courseId && !finished(r)
  const overdue = (r) => !finished(r) && r.due < today && r.status !== '待验收'
  const summaries = [
    ['在学课程', tasks.filter(activeLearning).length, '学习任务', '进行中的课程', BookOpen],
    ['待验收', tasks.filter((t) => t.status === '待验收').length, '学习任务', '所有待验收', ClipboardCheck],
    [
      '待补训或改进',
      tasks.filter((t) => t.status === '需补训').length,
      '学习任务',
      '所有待补训',
      GraduationCap,
    ],
    ['证照临期或逾期', licenses.filter(urgent).length, '证照提醒', '复审提醒', CalendarClock],
  ]
  const courseTab = tab === '课程库',
    matrixTab = tab === '岗位资格',
    licenseTab = tab === '证照提醒',
    legacyTab = tab === '学习台账',
    goals = tab === '成长计划'
  const currentStatus = (r) =>
    matrixTab
      ? r.status
      : licenseTab
        ? r.review
        : legacyTab
          ? r.status
          : courseTab
            ? r.archived
              ? '已归档'
              : '可用'
            : label(r)
  const combined = ['所有待验收', '所有待补训'].includes(status)
  const rows = matrixTab
    ? matrix.map((x) => ({
        ...x,
        ...requirements.get(x.requirementId),
        id: x.employeeId + '-' + x.requirementId,
      }))
    : licenseTab
      ? licenses
      : legacyTab
        ? legacy
        : courseTab
          ? courses
          : tasks.filter((x) => combined || (goals ? !x.courseId : !!x.courseId))
  const matches = (r) => {
    if (!status) return true
    if (status === '进行中的课程') return activeLearning(r)
    if (status === '所有待验收') return r.status === '待验收'
    if (status === '所有待补训') return r.status === '需补训'
    if (status === '复审提醒') return urgent(r)
    if (status === '有缺口') return !r.met
    if (status === '已逾期') return overdue(r)
    return currentStatus(r) === status
  }
  const filtered = rows.filter(
    (r) =>
      matches(r) &&
      (!mine || my(r)) &&
      (!team || owner(r)?.department === team) &&
      (!post || owner(r)?.position === post) &&
      search(
        query,
        r.title,
        owner(r)?.name,
        owner(r)?.code,
        owner(r)?.position,
        courseTab ? r.content : '',
      ),
  )
  if (!courseTab)
    filtered.sort(
      (a, b) => Number(finished(a)) - Number(finished(b)) || String(a.due || '').localeCompare(b.due || ''),
    )
  const statusOptions = matrixTab
    ? ['有缺口']
    : licenseTab
      ? ['复审提醒']
      : courseTab || legacyTab
        ? []
        : goals
          ? ['已逾期']
          : ['进行中的课程', '所有待验收', '所有待补训', '已逾期']
  const statuses = [...new Set([...statusOptions, ...rows.map(currentStatus), status].filter(Boolean))]
  const peopleCols = [
    ['员工', (r) => display(owner(r))],
    ['岗位', (r) => owner(r)?.position],
  ]
  const stateCol = ['状态', currentStatus, badge]
  const cols = matrixTab
    ? [
        ...peopleCols,
        ['资格要求', 'title'],
        ['类型', 'kind'],
        stateCol,
        ['达到要求', (r) => (r.met ? '是' : '否')],
      ]
    : licenseTab
      ? [['证照名称', 'title'], ...peopleCols, ['复审截止日', 'due'], stateCol]
      : legacyTab
        ? [['课程名称', 'title'], ...peopleCols, ['学时', 'duration'], ['日期', 'due'], stateCol]
        : [
            [goals ? '成长目标' : combined ? '课程或成长目标' : '课程名称', 'title'],
            ...peopleCols,
            ...(goals ? [] : [['学时', (r) => (r.courseId ? r.duration : '—')]]),
            ['截止日期', (r) => r.due + (overdue(r) ? ' · 已逾期' : '')],
            stateCol,
          ]
  async function remind(r) {
    if (!confirm('向 ' + display(owner(r)) + ' 发送「' + r.title + '」复审站内提醒？')) return
    try {
      const result = await api('talent/remind', { id: r.id, version: r.version })
      await done(result.sent ? '已发送复审提醒' : '今天已经提醒过该员工')
    } catch (e) {
      fail(e.message)
    }
  }
  const action = (r) => {
    if (legacyTab || licenseTab)
      return (
        <div className="rowActions">
          <button className="link" onClick={() => open('record', { id: r.id })}>
            查看台账
          </button>
          {licenseTab && manage && !my(r) && urgent(r) && (
            <button className="link" disabled={!r.canRemind || r.reminded} onClick={() => remind(r)}>
              {r.reminded ? '今日已提醒' : r.canRemind ? '提醒复审' : '账号未启用'}
            </button>
          )}
        </div>
      )
    if (matrixTab) {
      if (r.courseId)
        return r.recordId ? (
          <button className="link" onClick={() => show({ mode: 'task', id: r.recordId })}>
            查看任务
          </button>
        ) : manage ? (
          <button
            className="link"
            onClick={() =>
              show({ mode: 'assign', row: { employeeId: r.employeeId, courseId: r.courseId } })
            }
          >
            分派
          </button>
        ) : (
          '待分派'
        )
      return !r.recordId && manage && !my(r) ? (
        <button
          className="link"
          onClick={() => open('record', { app: 'license', employeeId: r.employeeId, title: r.title })}
        >
          登记证照
        </button>
      ) : (
        <button
          className="link"
          onClick={() => (r.recordId ? open('record', { id: r.recordId }) : go('业务应用', 'license'))}
        >
          证照台账
        </button>
      )
    }
    const text = finished(r)
      ? '查看记录'
      : my(r)
        ? r.status === '待学习'
          ? '开始学习'
          : r.status === '待验收'
            ? '查看进度'
            : '提交成果'
        : r.status === '待验收'
          ? '验收'
          : '查看详情'
    return (
      <button className="link" onClick={() => show({ mode: 'task', id: r.id })}>
        {text}
      </button>
    )
  }
  const filters = (
    <div className="tl-controls">
      <label className="tl-search">
        <Search size={16} />
        <input
          placeholder={courseTab ? '课程名称、内容' : '姓名、工号、岗位或名称'}
          aria-label="搜索人才发展"
          value={query}
          onChange={(e) => Q(e.target.value)}
        />
      </label>
      {manage && !courseTab && (
        <Select
          label="按部门筛选"
          options={distinct(d.employees, 'department')}
          all="全部部门"
          value={team}
          onChange={T}
        />
      )}
      {matrixTab && (
        <Select
          label="按岗位筛选"
          options={distinct(d.employees, 'position')}
          all="全部岗位"
          value={post}
          onChange={P}
        />
      )}
      <Select label="按状态筛选" all="全部状态" options={statuses} value={status} onChange={S} />
      {manage && !courseTab && (
        <label className="tl-mine">
          <input type="checkbox" checked={mine} onChange={(e) => M(e.target.checked)} />
          仅看本人
        </label>
      )}
      {!courseTab && (
        <button className="act" disabled={!filtered.length} onClick={() => exportRows(tab, filtered, cols)}>
          <Download />
          导出
        </button>
      )}
    </div>
  )
  const earned = filtered.filter((r) => r.status === '已结业' && r.courseId)
  const note = matrixTab
    ? '按当前岗位匹配要求，课程以本系统验收记录为准。证照按最新同名台账与复审期限核对，实际资格以原证为准。'
    : licenseTab
      ? '有效证照在复审截止日前 30 天提醒。到期后标记为复审逾期，实际有效性以证件为准。'
      : legacyTab
        ? '来自业务应用的培训台账。历史记录供查询，不计入课程验收与岗位达标。'
        : combined
          ? '当前同时显示课程和成长计划。'
          : goals
            ? '用具体行动和验收标准跟进个人目标。学习成果由其他主管或管理员人工验收。'
            : ''
  return (
    <section className="work tl-page">
      {header}
      {problem}
      <div className="paper tl-metrics">
        {summaries.map(([title, value, section, filter, Icon]) => (
          <button
            key={title}
            onClick={() => switchTo(section, filter)}
            aria-pressed={section === tab && status === filter}
          >
            <span>
              <Icon size={20} />
            </span>
            <div>
              {title}
              <b>{value}</b>
            </div>
            <ArrowRight size={15} />
          </button>
        ))}
      </div>
      <div className="paper">
        <div className="tl-tabs">
          {tabs.map((name) => (
            <button key={name} aria-pressed={tab === name} onClick={() => switchTo(name)}>
              {name}
            </button>
          ))}
        </div>
        {filters}
        {note && <p className="tl-note">{note}</p>}
        {courseTab ? (
          <div className="tl-grid">
            {filtered.map((c) => (
              <article key={c.id} className="tl-card">
                <div>
                  <BookOpen size={19} />
                  <small>{c.duration} 学时</small>
                  {badge(currentStatus(c))}
                </div>
                <h3>{c.title}</h3>
                <p>{c.content}</p>
                <details>
                  <summary>学习内容与验收标准</summary>
                  <p>{c.content}</p>
                  <strong>验收标准</strong>
                  <p>{c.criteria}</p>
                </details>
                <footer>
                  {admin && (
                    <>
                      {!c.archived && (
                        <button className="link" onClick={() => show({ mode: 'course', row: c })}>
                          编辑
                        </button>
                      )}
                      <button className="link" onClick={() => archive(c)}>
                        {c.archived ? '恢复' : '归档'}
                      </button>
                    </>
                  )}
                  {manage && !c.archived && (
                    <button
                      className="act"
                      onClick={() => show({ mode: 'assign', row: { courseId: c.id } })}
                    >
                      分派
                    </button>
                  )}
                </footer>
              </article>
            ))}
            {!filtered.length && <p className="empty">暂无匹配课程</p>}
          </div>
        ) : (
          <>
            {tab === '学习任务' && !combined && (
              <div className="tl-count">
                <GraduationCap size={18} />
                当前结果已结业 {earned.length} 项 · 累计{' '}
                {earned.reduce((total, r) => total + r.duration, 0)} 学时
              </div>
            )}
            {matrixTab && (
              <div className="tl-count">
                <BadgeCheck size={18} />
                已达标 {filtered.filter((x) => x.met).length} / {filtered.length} 项 · {rules.length}{' '}
                条岗位要求
              </div>
            )}
            <WorkspaceTable
              key={[tab, query, team, status, post, mine].join('|')}
              rows={filtered}
              cols={cols}
              action={action}
            />
          </>
        )}
      </div>
      {modal &&
        (modal.mode === 'task' ? (
          <TaskDialog {...{ d, api, done, close, today, id: modal.id }} />
        ) : (
          <Builder {...{ d, api, done, close, meta, ...modal }} />
        ))}
    </section>
  )
}
