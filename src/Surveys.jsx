import React, { useState } from 'react'
import { ChartNoAxesCombined, Plus, ShieldCheck, Search, UsersRound } from 'lucide-react'
import { Modal, RemoteStatus } from './ui'
import { Tag, WorkspaceTable } from './Table'
import { useRemote } from './remote'
import { prompts, thresholds, templates, privacy, scales } from '../shared/surveys'
import './surveys.css'
const later = (date, n) => new Date(Date.parse(date) + 86400000 * n).toISOString().slice(0, 10)
const columns = [
  [
    '主题',
    'title',
    (v, x) => (
      <div className="sv-title">
        <b>{v}</b>
        <small>
          {x.size} 题 · {x.createdAt.slice(0, 10)} 发布
        </small>
      </div>
    ),
  ],
  ['发布范围', 'scope'],
  ['截止日期', 'deadline'],
  ['调研状态', 'status', (v) => <Tag>{v}</Tag>],
  ['我的参与', (x) => (x.answered ? '已提交' : x.canAnswer ? '待填写' : x.mine ? '未参与' : '未受邀')],
  ['改进进展', (x) => x.followup || '—'],
]
export default function Surveys({ data: d, api, notify, go, refresh, initialFilter }) {
  const admin = d.user.role === 'admin'
  const [modal, show] = useState(initialFilter?.id || '')
  const [tab, pick] = useState('全部'),
    [q, type] = useState('')
  const list = useRemote('surveys', d.revision)
  const rows = list.result?.rows || []
  const count = rows.filter((x) => x.canAnswer).length
  const filtered = rows.filter(
    (x) =>
      (tab === '全部' ||
        (tab === '待填写'
          ? x.canAnswer
          : tab === '跟进中'
            ? ['改进中', '改进逾期'].includes(x.followup)
            : x.status === tab)) &&
      (x.title + ' ' + x.scope).toLowerCase().includes(q.trim().toLowerCase()),
  )
  const ready = async (message) => {
    show('')
    list.retry()
    notify(message)
    try {
      await refresh()
    } catch {
      notify('已保存，请刷新核对')
    }
  }
  const props = { api, ready, admin, today: d.today, close: () => show('') }
  return (
    <section className="work sv-page">
      <div className="workhead">
        <div>
          <h1>员工调研</h1>
          <p>{admin ? '收集团队感受，公布改进安排并跟进落实' : '分享工作体验，了解团队的后续改进'}</p>
        </div>
        {admin && (
          <button className="act primary" onClick={() => show('new')}>
            <Plus />
            发起调研
          </button>
        )}
      </div>
      <div className="paper sv-note">
        <ShieldCheck size={21} />
        <div>
          <b>{count ? '有 ' + count + ' 份调研待填写' : '自愿参加，按题汇总'}</b>
          <p>{privacy}</p>
        </div>
      </div>
      <section className="paper" aria-label="调研查找与筛选">
        <div className="tools">
          <label className="query">
            <Search size={16} />
            <input
              type="search"
              aria-label="查找调研"
              value={q}
              onChange={(e) => type(e.target.value)}
              placeholder="搜索主题或范围"
            />
          </label>
          <select aria-label="调研筛选" value={tab} onChange={(e) => pick(e.target.value)}>
            {['全部', '待填写', '收集中', '已结束', '跟进中', '已归档'].map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </div>
        <RemoteStatus request={list}>
          <WorkspaceTable
            cols={columns}
            rows={filtered}
            caption="调研列表"
            empty={
              rows.length
                ? '暂无符合条件的调研'
                : admin
                  ? '可以发起首次调研，选择工作体验、排班交接或成长支持等主题。'
                  : '暂无调研邀请，收到邀请后可从消息中心直接进入。'
            }
            action={(x) => (
              <div className="rowActions">
                <button onClick={() => show(x.id)}>
                  {x.canAnswer
                    ? admin
                      ? '填写或管理'
                      : '去填写'
                    : x.report && x.status === '收集中'
                      ? '管理'
                      : x.report
                        ? '查看汇总'
                        : '查看'}
                </button>
              </div>
            )}
          />
        </RemoteStatus>
      </section>
      {modal === 'new' ? (
        <Publish {...props} go={go} drill={d.drill} />
      ) : modal ? (
        <Survey key={modal} id={modal} {...props} />
      ) : null}
    </section>
  )
}
function Publish({ api, ready, today, close, go, drill }) {
  const groups = useRemote('surveys/options')
  const [unit, pick] = useState(''),
    [threshold, limit] = useState(5),
    [deadline, setDate] = useState(later(today, 7)),
    [title, name] = useState(''),
    [items, select] = useState(templates[0][1])
  const [busy, wait] = useState(false),
    [err, fail] = useState('')
  const group = groups.result?.groups.find((x) => x.id === unit)
  const enough = group && group.total >= threshold
  async function publish() {
    if (
      !enough ||
      !items.length ||
      !window.confirm(
        '向' +
          group.name +
          '的 ' +
          group.total +
          ' 个账号发布「' +
          title +
          '」？发布后不能更改题目、范围或展示门槛。',
      )
    )
      return
    wait(true)
    try {
      await api('surveys/publish', { title, unit, deadline, threshold, items, token: group.token })
      await ready('已发布，调研邀请已送达站内消息')
    } catch (e) {
      fail(e.message)
      if (e.status === 409) groups.retry()
    } finally {
      wait(false)
    }
  }
  function open(mode) {
    close()
    go('账号管理', mode ? { mode } : '')
  }
  return (
    <Modal
      title="发起调研"
      className="sv-modal"
      close={close}
      busy={busy}
      error={err}
      onSubmit={publish}
      actions={
        <button className="act primary" disabled={!enough || !items.length || busy}>
          确认发布
        </button>
      }
    >
      <label className="wide">
        调研主题
        <input
          required
          maxLength={50}
          value={title}
          placeholder="例如 本月生产班组协作反馈"
          onChange={(e) => name(e.target.value)}
        />
      </label>
      <div className="wide">
        <RemoteStatus request={groups}>
          <div className="sv-pair">
            <label>
              发布范围
              <select value={unit} onChange={(e) => pick(e.target.value)}>
                {groups.result?.groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name} · {g.total} 人
                  </option>
                ))}
              </select>
            </label>
            <label>
              每题展示门槛
              <select value={threshold} onChange={(e) => limit(+e.target.value)}>
                {thresholds.map((n) => (
                  <option key={n} value={n}>
                    至少 {n} 份有效回答
                  </option>
                ))}
              </select>
            </label>
          </div>
          {group && (
            <div className={'sv-summary ' + (enough ? '' : 'sv-warn')}>
              <b>
                <UsersRound size={16} />
                当前可邀请 {group.total} 人{!enough ? '，还差 ' + (threshold - group.total) + ' 人' : ''}
              </b>
              <p>仅含已到岗、在职且已启用登录的账号，含主管与管理员。发布后名单固定。</p>
              {!enough && (
                <>
                  <p>请扩大范围，或在账号管理开通账号。批量邀请须等员工激活后再发布。</p>
                  <div className="sv-actions">
                    <button type="button" className="link" onClick={() => open()}>
                      开通账号
                    </button>
                    {!drill && (
                      <button type="button" className="link" onClick={() => open('邀请员工')}>
                        批量邀请
                      </button>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </RemoteStatus>
      </div>
      <label>
        截止日期
        <input
          type="date"
          min={today}
          max={later(today, 90)}
          required
          value={deadline}
          onChange={(e) => setDate(e.target.value)}
        />
      </label>
      <p className="sv-muted">北京时间当日结束时截止，也可提前结束。收集期间不显示结果。</p>
      <section className="wide">
        <b>选择题目 · 已选 {items.length} / 8</b>
        <p className="sv-muted">选择模板替换题目，也可逐题调整。每题为 5 级认同度，允许选择不便回答。</p>
        <div className="sv-presets">
          {templates.map(([label, ids]) => (
            <button key={label} type="button" aria-pressed={ids === items} onClick={() => select(ids)}>
              {label}
            </button>
          ))}
        </div>
        <div className="sv-bank">
          {Object.entries(prompts).map(([key, [topic, question]]) => (
            <label className="check" key={key}>
              <input
                type="checkbox"
                checked={items.includes(key)}
                disabled={!items.includes(key) && items.length >= 8}
                onChange={(e) => select(e.target.checked ? [...items, key] : items.filter((k) => k !== key))}
              />
              <span>
                <b>{topic}</b>　{question}
              </span>
            </label>
          ))}
        </div>
      </section>
    </Modal>
  )
}
function Survey({ id, api, ready, admin, today, close }) {
  const detail = useRemote('surveys/detail?id=' + encodeURIComponent(id))
  const x = detail.result
  const [values, set] = useState({}),
    [err, fail] = useState(''),
    [busy, wait] = useState(false)
  const [action, plan] = useState(''),
    [due, setDue] = useState(later(today, 14))
  const [note, write] = useState('')
  const [mode, switchTo] = useState('')
  if (!x)
    return (
      <Modal title="调研详情" close={close}>
        <div className="wide">
          <RemoteStatus request={detail} />
        </div>
      </Modal>
    )
  const open = x.status === '收集中'
  const answering = x.canAnswer && mode !== 'manage'
  const creating = mode === 'action'
  const updating = mode === 'progress' || mode === 'done'
  const done = x.items.filter((k) => values[k] !== undefined).length
  const confirm = {
    answer: ['提交后无法修改，确认提交本次回答？', '已提交，感谢你的反馈'],
    close: ['确认立即结束调研？未提交的答卷将无法提交。', '调研已结束'],
    action: ['向原受邀员工公布改进安排？公布后不能修改。', '改进安排已公布'],
    progress: ['向原受邀员工公布进展？已记录的进展不可修改。', '已补充进展'],
    done: ['确认已按公布的安排完成改进？将通知原受邀员工。', '已登记改进完成'],
    archive: ['归档后记录只读，无法再发布改进安排。确认归档？', '已归档'],
  }
  async function send(op) {
    if (busy || !window.confirm(confirm[op][0])) return
    wait(true)
    try {
      const b =
        op === 'answer'
          ? { id, values: x.items.map((k) => values[k]) }
          : { id, version: x.version, ...(op === 'action' ? { action, due } : updating ? { note } : {}) }
      await api('surveys/' + op, b)
      await ready(confirm[op][1])
    } catch (e) {
      fail(e.message)
      if (e.status === 409) {
        detail.retry()
        switchTo('')
      }
    } finally {
      wait(false)
    }
  }
  const button = (label, fn, primary = false, disabled = false) => (
    <button
      type="button"
      className={'act' + (primary ? ' primary' : '')}
      disabled={busy || disabled}
      onClick={fn}
    >
      {label}
    </button>
  )
  const canPlan = x.means?.some((v) => v != null)
  const actions = answering ? (
    <>
      {admin && button('管理调研', () => switchTo('manage'))}
      {button('提交回答', () => send('answer'), true, done < x.size)}
    </>
  ) : admin && x.status !== '已归档' ? (
    open ? (
      <>
        {x.canAnswer && button('返回填写', () => switchTo(''))}
        {button('提前结束', () => send('close'))}
      </>
    ) : creating ? (
      <>
        {button('返回', () => switchTo(''))}
        {button('确认公布', () => send('action'), true, !action.trim() || !due)}
      </>
    ) : updating ? (
      <>
        {button('返回', () => switchTo(''))}
        {button(mode === 'progress' ? '发布进展' : '确认已落实', () => send(mode), true, !note.trim())}
      </>
    ) : x.action && !x.done ? (
      <>
        {button('补充进展', () => {
          write('')
          switchTo('progress')
        })}
        {button(
          '登记落实',
          () => {
            write('')
            switchTo('done')
          },
          true,
        )}
      </>
    ) : (
      <>
        {button('归档', () => send('archive'))}
        {canPlan && !x.action && button('公布改进安排', () => switchTo('action'), true)}
      </>
    )
  ) : null
  return (
    <Modal
      key={mode}
      className="sv-modal"
      title={
        answering
          ? '填写调研'
          : creating
            ? '公布改进安排'
            : updating
              ? mode === 'done'
                ? '登记落实'
                : '补充进展'
              : '调研详情'
      }
      close={close}
      busy={busy}
      error={err}
      actions={actions}
    >
      <div className="wide sv-info">
        <div>
          <b>{x.title}</b>
          <Tag>{x.status}</Tag>
        </div>
        <p>
          {x.scope} · {x.size} 题 ·{' '}
          {x.closed ? '提前结束于 ' + x.closed.slice(0, 16) : x.deadline + ' 当日结束时截止'}
        </p>
        {x.answered && <p>我的回答已提交，无法修改或再次提交。</p>}
      </div>
      {updating ? (
        <>
          <div className="wide sv-summary">
            {x.action} · {x.due} 前完成
          </div>
          <label className="wide">
            {mode === 'done' ? '落实结果' : '当前进展'}
            <textarea
              required
              maxLength={180}
              rows={4}
              value={note}
              onChange={(e) => write(e.target.value)}
              placeholder="原受邀员工均可查看。请勿填写姓名、具体回答或个人信息。"
            />
          </label>
        </>
      ) : creating ? (
        <>
          <label className="wide">
            改进安排
            <textarea
              required
              rows={4}
              maxLength={180}
              value={action}
              placeholder="请写明具体行动和负责团队，勿提及个人信息或猜测答题者身份。"
              onChange={(e) => plan(e.target.value)}
            />
          </label>
          <label>
            计划完成日期
            <input
              type="date"
              min={today}
              max={later(today, 365)}
              required
              value={due}
              onChange={(e) => setDue(e.target.value)}
            />
          </label>
          <p className="sv-muted">原受邀员工均可查看，包括未作答或已调岗的员工。请只公布可共享的安排。</p>
        </>
      ) : answering ? (
        <div className="wide">
          <div className="sv-summary">
            <p>{privacy}</p>
            <p>
              结束后，{x.all ? '仅管理员' : '管理员和受邀部门当前主管'}可见至少 {x.threshold}{' '}
              份有效回答的单题汇总。
            </p>
          </div>
          <div className="sv-progress">
            <b>
              已填写 {done} / {x.size}
            </b>
            <progress aria-label="填写进度" value={done} max={x.size} />
          </div>
          {x.items.map((k, i) => (
            <fieldset className="sv-question" key={k}>
              <legend>
                {i + 1}. {prompts[k][1]}
              </legend>
              <div>
                {[1, 2, 3, 4, 5, 0].map((n) => (
                  <label key={n} className={values[k] === n ? 'chosen' : ''}>
                    <input
                      type="radio"
                      name={k}
                      checked={values[k] === n}
                      onChange={() => set({ ...values, [k]: n })}
                    />
                    {scales[n]}
                  </label>
                ))}
              </div>
            </fieldset>
          ))}
        </div>
      ) : (
        <div className="wide">
          {x.action && (
            <div className="sv-summary">
              <b>
                {x.followup} · {'计划完成日 ' + x.due}
              </b>
              {x.updates.map((u, i) => (
                <p key={i}>
                  <strong>
                    {u.kind} · {u.stamp.slice(0, 16)}
                  </strong>
                  <br />
                  {u.note}
                </p>
              ))}
            </div>
          )}
          {x.report ? (
            <Report x={x} />
          ) : (
            <p className="sv-muted">
              本次调研不展示个人答案。{!x.action && '如有改进安排，公布后可在这里查看。'}
            </p>
          )}
          {x.archived && <p className="sv-muted">归档于 {x.archived}</p>}
        </div>
      )}
    </Modal>
  )
}
function Report({ x }) {
  const open = x.status === '收集中'
  return (
    <section className="sv-results">
      <b>
        <ChartNoAxesCombined size={17} /> {x.total} 人受邀 · 每题至少 {x.threshold} 份有效回答
      </b>
      {open ? (
        <p>结束后查看参与率和各题汇总。收集中不显示分数和人数。</p>
      ) : !x.enough ? (
        <p>参与人数未达门槛，隐藏回答统计和参与率。</p>
      ) : (
        <>
          <p>
            {x.rate != null
              ? '参与率 ' + x.rate + '% · ' + x.received + ' 人提交'
              : '参与率至少 ' + x.minimumRate + '% · 为保护小组，隐藏精确比例'}
          </p>
          <p className="sv-muted">
            每题为 1 至 5 分的平均认同度，排除不便回答。极端均值仅显示范围，样本不足不显示。
          </p>
        </>
      )}
      {x.items.map((k, i) => {
        const n = x.means?.[i]
        return (
          <div className="sv-item" key={k}>
            <span>{prompts[k][1]}</span>
            {!open &&
              (n == null ? (
                <small>样本不足</small>
              ) : (
                <>
                  <span aria-hidden="true" className="sv-track">
                    <i style={{ width: n * 20 + '%' }} />
                  </span>
                  <strong>
                    {n === 1.5 ? '≤ ' : n === 4.5 ? '≥ ' : ''}
                    {n.toFixed(1)}
                  </strong>
                </>
              ))}
          </div>
        )
      })}
    </section>
  )
}
