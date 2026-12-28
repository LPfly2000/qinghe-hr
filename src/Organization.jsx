import React, { useState, useEffect, useRef } from 'react'
import { useNativeDialog } from './ui'
import { Building2, ChevronDown, ChevronRight, Download, Plus, X } from 'lucide-react'
import { download } from './shared'
import './organization.css'

function hierarchy(units) {
  const children = new Map()
  for (const u of units) {
    if (!children.has(u.parentId)) children.set(u.parentId, [])
    children.get(u.parentId).push(u)
  }
  const ordered = []
  function add(parentId, ancestors) {
    for (const u of children.get(parentId) || []) {
      ordered.push({ ...u, ancestors, branch: children.has(u.id) })
      add(u.id, [...ancestors, u.id])
    }
  }
  add(null, [])
  return ordered
}
const gap = (x) =>
  x.gap == null ? '未核定' : x.gap === 0 ? '齐编' : x.gap > 0 ? '缺 ' + x.gap : '超 ' + -x.gap
const head = (x) => (x.headId ? x.head : x.head ? x.head + '（未绑定）' : x.missing ? '无记录' : '未设置')
export default function Organization({ data: d, api, notify, refresh, open, go }) {
  const [date, asOf] = useState(d.today),
    [result, set] = useState(null),
    [error, fail] = useState(''),
    [n, retry] = useState(0)
  const [focus, pick] = useState(''),
    [query, find] = useState(''),
    [folded, fold] = useState([]),
    [edit, form] = useState(null),
    [search, match] = useState('')
  const anchor = useRef(),
    list = useRef()
  const admin = d.user.role === 'admin'
  useEffect(() => {
    const ctrl = new AbortController()
    fail('')
    api('organization?date=' + encodeURIComponent(date), undefined, { signal: ctrl.signal })
      .then((x) => {
        if (!ctrl.signal.aborted) set(x)
      })
      .catch((e) => {
        if (!ctrl.signal.aborted) fail(e.message)
      })
    return () => ctrl.abort()
  }, [date, d.revision, n, api])
  function reset(value) {
    if (!value) return
    asOf(value)
    find('')
    fold([])
    pick('')
    match('')
  }
  function select(id) {
    pick(id)
    match('')
    if (window.matchMedia('(max-width:1120px)').matches)
      requestAnimationFrame(() => anchor.current?.scrollIntoView({ block: 'start' }))
  }
  const ready = result?.date === date && !error
  function header() {
    return (
      <div className="workhead">
        <div>
          <h1>组织架构</h1>
          <p>{admin ? '查看部门层级、人员分布与编制缺口' : '本部门在职人员与岗位分布'}</p>
        </div>
        <div className="buttons">
          {admin && (
            <>
              <input
                type="date"
                aria-label="任职日期"
                value={date}
                max={d.today}
                onChange={(e) => reset(e.target.value)}
              />
              {date !== d.today ? (
                <button className="act" onClick={() => reset(d.today)}>
                  回到今天
                </button>
              ) : (
                <button disabled={!ready} className="act primary" onClick={() => form({})}>
                  <Plus />
                  新增部门
                </button>
              )}
            </>
          )}
          {ready && (
            <button className="act" onClick={exportData}>
              <Download />
              导出
            </button>
          )}
        </div>
      </div>
    )
  }
  if (!ready)
    return (
      <section className="work org">
        {header()}
        {error ? (
          <p role="alert">
            {error}{' '}
            <button className="link" onClick={() => retry((i) => i + 1)}>
              重试
            </button>
          </p>
        ) : (
          '读取组织记录中…'
        )}
      </section>
    )
  const { units, people, openings, plans, history, unknown } = result
  const editable = admin && !history
  const tree = hierarchy(units)
  const byId = (id) => units.find((x) => x.id === id)
  const lowered = query.trim().toLowerCase()
  const visible = tree.filter((x) =>
    lowered
      ? [x.name, x.head, ...x.positions.map((p) => p.name)].join(' ').toLowerCase().includes(lowered)
      : !x.ancestors.some((id) => folded.includes(id)),
  )
  const chosen = visible.find((x) => x.id === focus) || visible[0]
  const current = people.filter((p) => p.department === chosen?.name)
  const jobs = openings.filter((j) => j.department === chosen?.name)
  const linked = plans.filter((p) => p.departmentId === chosen?.id)
  const classified = units.filter((x) => x.capacity != null)
  const sum = (fn) => classified.reduce((n, x) => n + fn(x), 0)
  function exportData() {
    const rows = visible.map((x) => [
      date,
      x.name,
      byId(x.parentId)?.name || '',
      head(x),
      x.count,
      x.trial,
      ...(admin ? [x.capacity ?? '', gap(x)] : []),
      ...(editable ? [x.recruiting] : []),
      x.positions.map((v) => v.name + ' ' + v.count).join('、'),
      history ? '仅含可核实记录，未核实 ' + unknown + ' 人' : '当前档案',
    ])
    download('组织架构-' + date, [
      [
        '任职日期',
        '部门',
        '上级部门',
        '负责人',
        '直属在职',
        '试用',
        ...(admin ? ['编制', '差额'] : []),
        ...(editable ? ['在招剩余'] : []),
        '岗位分布',
        '统计口径',
      ],
      ...rows,
    ])
  }
  async function saved(id) {
    form(null)
    select(id)
    fold([])
    find('')
    retry((i) => i + 1)
    notify('已保存部门')
    try {
      await refresh()
    } catch {
      notify('部门已保存，请刷新页面')
    }
  }
  return (
    <section className="work org">
      {header()}
      {history && (
        <div className="org-reminder">
          <b>截至 {date} · 仅统计可核实任职</b>
          <p>
            缺少任职依据 {unknown}{' '}
            人，未计入结果。历史使用该日及此前的异动记录和启用日快照。姓名显示当前值，旧部门缺失层级时单列。当天多次异动取最后一条。
          </p>
        </div>
      )}
      <div className="org-kpis">
        {[
          [history ? '可核实在职' : '直属在职合计', people.length + ' 人'],
          ['试用中', people.filter((p) => p.status === '试用').length + ' 人'],
          ...(admin
            ? [
                ['编制已核定', classified.length + ' / ' + units.length + ' 部门'],
                [
                  '缺编 / 超编',
                  classified.length
                    ? sum((x) => Math.max(0, x.gap)) + ' / ' + sum((x) => Math.max(0, -x.gap)) + ' 人'
                    : '未核定',
                ],
              ]
            : []),
        ].map(([k, v]) => (
          <div className="paper" key={k}>
            <small>{k}</small>
            <b>{v}</b>
          </div>
        ))}
      </div>
      <div className="org-layout">
        <div ref={list} className="paper org-body">
          <div className="org-tools">
            <input
              value={query}
              onChange={(e) => find(e.target.value)}
              aria-label="筛选部门"
              placeholder="搜索部门、负责人或岗位"
            />
            {admin && (
              <button
                className="link"
                onClick={() => fold(folded.length ? [] : tree.filter((x) => x.branch).map((x) => x.id))}
                disabled={!!lowered}
              >
                {folded.length ? '全部展开' : '收起下级'}
              </button>
            )}
          </div>
          <table>
            <thead>
              <tr>
                <th>部门</th>
                <th>负责人</th>
                <th>在职人数</th>
                {admin && <th>编制</th>}
              </tr>
            </thead>
            <tbody>
              {visible.map((x) => (
                <tr key={x.id} className={chosen === x ? 'org-selected' : ''}>
                  <td data-col="部门">
                    <div
                      className="org-tree"
                      style={{ paddingLeft: lowered ? 0 : Math.min(x.ancestors.length, 5) * 13 }}
                    >
                      {x.branch && !lowered ? (
                        <button
                          aria-expanded={!folded.includes(x.id)}
                          aria-label={'展开或收起' + x.name}
                          onClick={() =>
                            fold(folded.includes(x.id) ? folded.filter((y) => y !== x.id) : [...folded, x.id])
                          }
                        >
                          {folded.includes(x.id) ? <ChevronRight /> : <ChevronDown />}
                        </button>
                      ) : (
                        <Building2 />
                      )}
                      <button onClick={() => select(x.id)}>{x.name}</button>
                    </div>
                  </td>
                  <td data-col="负责人">{head(x)}</td>
                  <td data-col="在职人数">{x.count}</td>
                  {admin && <td data-col="编制">{x.capacity ?? '—'}</td>}
                </tr>
              ))}
            </tbody>
          </table>
          {!visible.length && (
            <p>{tree.length ? '未找到匹配部门' : history ? '没有可核实的历史记录' : '暂无部门'}</p>
          )}
          <p className="org-hint">
            人数按部门直接归属统计，包含试用，不重复累计下级。
            {admin && '空白编制不参与缺口计算。导出包含当前筛选和展开的部门。'}
          </p>
        </div>
        {chosen && (
          <div ref={anchor} className="paper org-body">
            <button
              className="link org-back"
              onClick={() => list.current?.scrollIntoView({ block: 'start' })}
            >
              返回部门列表
            </button>
            <div className="org-tools">
              <div>
                <small>{[...chosen.ancestors.map((id) => byId(id).name), chosen.name].join(' / ')}</small>
                <h2>{chosen.name}</h2>
              </div>
              {editable && (
                <button className="act" onClick={() => form(chosen)}>
                  编辑部门
                </button>
              )}
            </div>
            <p>负责人　{head(chosen)}</p>
            {admin && (
              <p>
                直属 {chosen.count} 人　编制 {chosen.capacity ?? '—'}　<strong>{gap(chosen)}</strong>
              </p>
            )}
            <h3>岗位分布</h3>
            {chosen.positions.map((p) => (
              <div className="org-position" key={p.name}>
                <span>{p.name || '未登记'}</span>
                <meter min="0" max={chosen.count} value={p.count} />
                <b>{p.count} 人</b>
              </div>
            ))}
            {!chosen.count && <p>暂无可统计人员</p>}
            {editable && (
              <>
                <div className="org-tools">
                  <h3>编制需求与招聘</h3>
                  <button className="link" onClick={() => go('招聘管理')}>
                    招聘管理
                  </button>
                </div>
                {linked.map((p) => (
                  <button key={p.id} className="org-item" onClick={() => open('record', { id: p.id })}>
                    {p.title} · {p.status} · {p.slots} 人 <ChevronRight size={15} />
                  </button>
                ))}
                {!linked.length && <p>尚未关联编制需求</p>}
                <button className="link" onClick={() => go('业务应用', {app:'plan',departmentId:chosen.id})}>
                  查看编制与用人需求
                </button>
                <p>预入职 {chosen.future} 人，需求预留 {chosen.held} 人，可用编制 {chosen.available??'未核定'}。</p>
                <p>招聘中剩余 {chosen.recruiting} 人。含独立岗位，不能再从可用编制中扣除。</p>
                {jobs.map((j) => (
                  <div className="org-item" key={j.id}>
                    {j.position}
                    <b>
                      已入职 {j.filled} / {j.slots}
                    </b>
                  </div>
                ))}
              </>
            )}
            <h3>人员明细 · {current.length}</h3>
            {current.length > 0 && (
              <input
                aria-label="查找人员"
                placeholder="姓名、工号或岗位"
                value={search}
                onChange={(e) => match(e.target.value)}
              />
            )}
            <div className="org-members">
              {current
                .filter((m) =>
                  [m.name, m.code, m.position].join(' ').toLowerCase().includes(search.trim().toLowerCase()),
                )
                .map((m) => {
                  const Tag = history ? 'div' : 'button'
                  return (
                    <Tag
                      className="org-item"
                      key={m.id}
                      onClick={history ? undefined : () => open('employees', { id: m.id })}
                    >
                      <span>
                        <b>
                          {m.name} · {m.code}
                        </b>
                        <small>
                          {m.position} · {m.status}
                        </small>
                        <small>
                          {history
                            ? m.effectiveDate + ' · ' + m.source
                            : m.supervisorId
                              ? '直属上级 ' + (people.find((p) => p.id === m.supervisorId)?.name || '未显示')
                              : ''}
                        </small>
                      </span>
                      {!history && <ChevronRight size={16} />}
                    </Tag>
                  )
                })}
            </div>
          </div>
        )}
      </div>
      {edit && <OrgEdit {...{ edit, tree, plans, people, api, saved }} close={() => form(null)} />}
    </section>
  )
}
function OrgEdit({ edit, tree, plans, people, api, close, saved }) {
  const el = useRef()
  const [value, set] = useState({
    name: edit.name || '',
    parentId: edit.parentId || '',
    capacity: edit.capacity ?? '',
    headId: edit.headId || (!edit.headId && edit.head ? 'legacy' : ''),
    plans: plans.filter((p) => p.departmentId === edit.id).map((p) => p.id),
  })
  const [error, fail] = useState(''),
    [busy, wait] = useState(false)
  useNativeDialog(el)
  const change = (field, v) => set({ ...value, [field]: v })
  async function submit(e) {
    e.preventDefault()
    wait(true)
    fail('')
    try {
      const { id } = await api('organization', {
        ...value,
        id: edit.id,
        version: edit.version,
        keepLegacy: value.headId === 'legacy',
        headId: value.headId === 'legacy' ? '' : value.headId,
        capacity: value.capacity === '' ? null : Number(value.capacity),
      })
      await saved(id)
    } catch (err) {
      fail(err.message)
      wait(false)
    }
  }
  return (
    <dialog
      ref={el}
      className="org-dialog"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
      aria-labelledby="org-title"
    >
      <form onSubmit={submit}>
        <div className="org-tools">
          <h2 id="org-title">{edit.id ? '编辑部门' : '新增部门'}</h2>
          <button type="button" onClick={close} aria-label="关闭" disabled={busy}>
            <X />
          </button>
        </div>
        <label>
          部门名称
          <input
            required
            maxLength={80}
            value={value.name}
            onChange={(e) => change('name', e.target.value)}
          />
        </label>
        <label>
          上级部门
          <select value={value.parentId} onChange={(e) => change('parentId', e.target.value)}>
            <option value="">无上级部门</option>
            {tree
              .filter((x) => x.id !== edit.id && !x.ancestors.includes(edit.id))
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
          </select>
        </label>
        {edit.id ? (
          <label>
            部门负责人
            <select value={value.headId} onChange={(e) => change('headId', e.target.value)}>
              <option value="">暂不设置</option>
              {edit.head && !edit.headId && <option value="legacy">保留原文字 · {edit.head}</option>}
              {people
                .filter((p) => p.department === edit.name)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} · {p.code} · {p.position}
                  </option>
                ))}
            </select>
          </label>
        ) : (
          <p>部门建好后请先安排员工，再从本部门在职人员中选择负责人。</p>
        )}
        <label>
          核定编制
          <input
            type="number"
            min={0}
            max={100000}
            step={1}
            placeholder="未核定请留空"
            value={value.capacity}
            onChange={(e) => change('capacity', e.target.value)}
          />
        </label>
        <details>
          <summary>关联编制需求 · 已选 {value.plans.length}</summary>
          {plans
            .filter((p) => !p.departmentId || p.departmentId === edit.id)
            .map((p) => (
              <label key={p.id} className="org-check">
                <input
                  type="checkbox"
                  checked={value.plans.includes(p.id)} disabled={!!p.managed}
                  onChange={(e) =>
                    change(
                      'plans',
                      e.target.checked ? [...value.plans, p.id] : value.plans.filter((x) => x !== p.id),
                    )
                  }
                />
                {p.title} · {p.slots} 人 · {p.status}
              </label>
            ))}
          <p>一项需求只关联一个部门。已接管需求锁定部门，请在业务应用维护。</p>
        </details>
        {error && <p role="alert">{error}</p>}
        <button className="act primary" type="submit" disabled={busy}>
          保存部门
        </button>
      </form>
    </dialog>
  )
}
