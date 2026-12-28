import React, { useState } from 'react'
import Papa from 'papaparse'
import { ArrowLeft, ChevronRight, Download, FileCheck2, Plus, Search } from 'lucide-react'
import { useRemote } from './remote'
import { Tag, WorkspaceTable } from './Table'
import { RemoteStatus } from './ui'
import { addDays, download } from './shared'
import { leaveParts } from '../shared/halfDay.js'
import './leave-desk.css'

const root = 'leave-desk/'
const moves = ['结转', '撤销结转', '补转']
const titles = {
  发放: '按人发放额度',
  续期: '延长账户有效期',
  结转: '结转剩余额度',
  撤销结转: '撤销误办结转',
  补转: '补转销假退回额度',
}
const instructions = {
  发放: '为选中员工建立新账户。可统一填写授予天数，也可逐人填写或上传模板。个别天数优先，空白沿用统一天数。每人 0.5 至 366 天，按半天递增。',
  续期: '只延长原到期日，账户、授予天数和原请假记录保持不变。新日期须晚于每个账户的原到期日。',
  结转: '将每个原账户的账面剩余完整转入一个新账户。确认后立即停止使用原账户，只能从新账户申请。已用天数保留在原账户，待批申请须先处理。',
  撤销结转:
    '恢复原账户并停用转入账户。仅适用于转入后未产生请假申请、补转、续期或其他变更的账户。不会自动延长原有效期。',
  补转: '将结转后因销假退回的天数补入这笔结转链的最终有效账户，不修改原审批。若最终账户已过期，请先续期。',
}
const total = (rows, key) => rows.reduce((n, r) => n + Math.round((r[key] || 0) * 100), 0) / 100
const duration = (n) => (n == null ? '—' : n + ' 天')
const amountKey = (action) =>
  ({ 发放: '发放', 续期: '续期账户剩余', 结转: '转出', 撤销结转: '撤销转入', 补转: '补转' })[action]
const request = (open, row) =>
  open('requests', { employeeId: row.employeeId, type: '请假', leaveId: row.id, leaveVersion: row.version })
const canUse = (row, today) => row.status === '有效' && row.due >= today && row.current >= 0.5
const sameDay = (due, today, through) => due >= today && due <= through
const status = (r, today) =>
  r.reversed ? '撤销转入' : r.status === '有效' && r.due < today ? '已过期' : r.status
const personCell = (person) => (
  <div className="ld-cell">
    <strong>{person.name}</strong>
    <small>
      {person.code} · {person.department}
    </small>
  </div>
)
const note = (text, hint) => (
  <div className="ld-cell">
    {text}
    {hint && <small>{hint}</small>}
  </div>
)
function Find({ label, value, set, placeholder }) {
  return (
    <label className="query">
      <Search size={15} />
      <input
        type="search"
        aria-label={label}
        value={value}
        onChange={(e) => set(e.target.value)}
        placeholder={placeholder}
      />
    </label>
  )
}
function Heading({ title, body, back, children, busy, detail = false }) {
  return (
    <div className={'workhead ld-top' + (detail ? ' ld-detail-heading' : '')}>
      <div>
        <h1>{title}</h1>
        {body && <p>{body}</p>}
      </div>
      <div className="buttons">
        <button className="act" disabled={busy} onClick={back}>
          <ArrowLeft />
          返回
        </button>
        {children}
      </div>
    </div>
  )
}
function Figures({ values }) {
  return (
    <div className="ld-figures">
      {values.map(([key, n]) => (
        <div key={key}>
          {key}
          <strong>{n}</strong>
        </div>
      ))}
    </div>
  )
}
function Tabs({ items, current, set }) {
  return (
    <div role="group" aria-label="假期余额视图" className="ld-tabs">
      {items.map((v) => (
        <button key={v} className="act" aria-pressed={v === current} onClick={() => set(v)}>
          {v}
        </button>
      ))}
    </div>
  )
}
function paged(result, setPage) {
  const { page, total, pageSize } = result
  return { page, total, pageSize, setPage }
}
function matches(row, q) {
  return [row.name, row.code, row.department, row.title, row.due, row.status]
    .join(' ')
    .toLowerCase()
    .includes(q.trim().toLowerCase())
}
const periods = [
  '30 日内到期',
  '有待批占用',
  '待补转',
  '逾期',
  '本周',
  '未完结',
  '已完结',
  '有效',
  '已结转',
  '已失效',
]
function periodFilter(r, period, today) {
  const live = r.status === '有效'
  if (period === '30 日内到期') return live && sameDay(r.due, today, addDays(today, 29))
  if (period === '本周') return live && sameDay(r.due, today, addDays(today, 6))
  if (period === '逾期') return live && r.due < today
  if (period === '未完结') return live
  if (period === '已完结') return !live
  if (period === '待补转') return r.released > 0
  if (period === '有待批占用') return r.pending > 0
  if (period === '有效') return live && r.due >= today
  return !period || r.status === period
}
function selectable(r, action) {
  if (action === '发放') return r.status !== '离职'
  if (action === '撤销结转') return !!r.target
  if (action === '补转') return r.released > 0
  return r.status === '有效'
}
function Roster({ source, admin, open, start, inspect, exportFile, busy, filter, update, provision }) {
  const { q, period, department, only, selected } = filter
  const action = provision ? '发放' : filter.action
  const { employees, today } = source
  const staff = new Map(employees.map((e) => [e.id, e]))
  const grants = source.rows.map((r) => {
    const e = staff.get(r.employeeId)
    return { ...r, name: e.name, code: e.code, department: e.department }
  })
  const list = provision ? employees.filter((e) => e.status !== '离职') : grants
  const rows = list.filter(
    (x) =>
      (!filter.target || filter.target === (provision ? x.id : x.employeeId)) &&
      (!department || department === x.department) &&
      matches(x, q) &&
      (provision || periodFilter(x, period, today)) &&
      (!only || selectable(x, action)),
  )
  const valid = rows.filter((x) => selectable(x, action))
  const selectedSet = new Set(selected)
  const chosen = valid.filter((x) => selectedSet.has(x.id))
  const change = (patch) => update({ ...filter, ...patch, selected: [] })
  const pick = (ids) => update({ ...filter, selected: ids })
  const all = !!valid.length && valid.length === chosen.length
  const selection = [
    '选择',
    'id',
    (id, r) => (
      <input
        type="checkbox"
        aria-label={'选择 ' + [r.code, r.title, r.due].filter(Boolean).join(' ')}
        checked={selectedSet.has(id) && selectable(r, action)}
        disabled={!selectable(r, action)}
        onChange={(e) => pick(e.target.checked ? [...selected, id] : selected.filter((x) => x !== id))}
      />
    ),
  ]
  const byPerson = ['员工', (r) => r, personCell]
  const cols = provision
    ? [selection, byPerson, ['入职日', 'hireDate'], ['员工状态', 'status'], ['离职日', 'exitDate']]
    : [
        ...(admin ? [selection, byPerson] : []),
        [
          '额度名称',
          'title',
          (v, r) =>
            note(
              v,
              r.released > 0 ? (
                <b className="ld-warn">销假待补转 {duration(r.released)}</b>
              ) : r.origin ? (
                '由结转生成'
              ) : r.target ? (
                '已转出 ' + duration(r.transferred)
              ) : (
                ''
              ),
            ),
        ],
        ['到期日', 'due', (v, r) => note(v, <Tag>{status(r, today)}</Tag>)],
        ['授予', 'allocation', duration],
        ['已用', 'used', duration],
        ['待批占用', 'pending', duration],
        [
          '有效期内剩余',
          'current',
          (v, r) => note(<b>{duration(v)}</b>, v !== r.available ? '账面 ' + duration(r.available) : ''),
        ],
      ]
  const count = new Set(rows.map((x) => x.employeeId)).size
  const number = (n) => n + ' 个'
  const metrics = [
    [admin ? '筛选人数' : '本人账户', admin ? count + ' 人' : number(rows.length)],
    ['有效期内剩余', duration(total(rows, 'current'))],
    ['待审批占用', duration(total(rows, 'pending'))],
    ['30 日内到期', number(rows.filter((r) => periodFilter(r, '30 日内到期', today)).length)],
  ]
  const currentEmployee = staff.get(filter.target)
  return (
    <>
      {filter.target && (
        <div className="ld-alert ld-flex">
          <span>
            已定位　{currentEmployee ? currentEmployee.code + ' · ' + currentEmployee.name : '指定人员'}
          </span>
          <button className="link" onClick={() => change({ target: '' })}>
            清除人员筛选
          </button>
        </div>
      )}
      <section className="paper">
        <div className="tools ld-filters">
          <Find
            label={provision ? '搜索发放员工' : '搜索假期账户'}
            value={q}
            set={(v) => change({ q: v })}
            placeholder={admin ? '工号、姓名、部门或额度' : '额度名称、到期日或状态'}
          />
          {admin && (
            <select
              aria-label="选择部门"
              value={department}
              onChange={(e) => change({ department: e.target.value })}
            >
              <option value="">全部部门</option>
              {[...new Set(employees.map((x) => x.department))]
                .filter(Boolean)
                .sort()
                .map((v) => (
                  <option key={v}>{v}</option>
                ))}
            </select>
          )}
          {!provision && (
            <select
              aria-label="账户状态筛选"
              value={period}
              onChange={(e) => change({ period: e.target.value })}
            >
              <option value="">全部账户</option>
              {periods.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          )}
          {admin && !provision && (
            <>
              <button
                className="act"
                disabled={busy || !rows.length}
                onClick={() => exportFile(rows.map((x) => x.id))}
              >
                <Download />
                导出名单
              </button>
              <button
                className="act"
                disabled={busy || !rows.some((x) => x.requests)}
                onClick={() =>
                  exportFile(
                    rows.map((x) => x.id),
                    'requests',
                  )
                }
              >
                导出请假明细
              </button>
            </>
          )}
        </div>
        {!provision ? (
          <Figures values={metrics} />
        ) : (
          <p className="ld-intro">
            选择员工后，统一或逐人填写天数。同一员工、同名、同到期日的账户会提示冲突。
          </p>
        )}
        {admin && (
          <div className="ld-pick">
            {!provision && (
              <select
                aria-label="批量办理"
                value={action}
                onChange={(e) => change({ action: e.target.value })}
              >
                {['续期', '结转', '补转', '撤销结转'].map((op) => (
                  <option value={op} key={op}>
                    {titles[op]}
                  </option>
                ))}
              </select>
            )}
            {!provision && (
              <label>
                <input type="checkbox" checked={only} onChange={(e) => change({ only: e.target.checked })} />
                只看可选
              </label>
            )}
            <label>
              <input
                type="checkbox"
                disabled={!valid.length || valid.length > 500}
                checked={all}
                onChange={(e) => pick(e.target.checked ? valid.map((x) => x.id) : [])}
              />
              全选可选项（{valid.length}）
            </label>
            <button
              className="act primary"
              disabled={!chosen.length || chosen.length > 500}
              onClick={() => start({ action, rows: chosen })}
            >
              {action} {chosen.length} {provision ? '人' : '条'}
              <ChevronRight />
            </button>
            {valid.length > 500 && <small>每批最多 500 条，请先筛选或逐条选择。</small>}
          </div>
        )}
        <WorkspaceTable
          key={provision ? 'grant' : action}
          caption={provision ? '发放人员名单' : '假期账户'}
          cols={cols}
          rows={rows}
          empty={
            provision
              ? '没有匹配的在职员工'
              : !source.rows.length && admin
                ? '暂无额度。可按人发放或新增单条记录。'
                : '没有匹配的假期账户'
          }
          action={
            provision
              ? null
              : (r) => (
                  <div className="rowActions">
                    <button onClick={() => inspect(r.id)}>明细</button>
                    {r.employeeId === source.viewer && canUse(r, today) && (
                      <button onClick={() => request(open, r)}>请假</button>
                    )}
                  </div>
                )
          }
        />
        {!provision && (
          <p className="ld-foot">
            {admin ? '导出包含筛选结果的所有页。' : ''}
            账面剩余为授予减已用、待批占用。有效期内剩余不计入到期日早于今天、已结转和已失效的账户。请假须覆盖整段申请日期。
          </p>
        )}
      </section>
    </>
  )
}
function Ledger({ id, source, d, back, inspect, open, admin, start }) {
  const [tab, select] = useState('请假明细')
  const [page, turn] = useState(1)
  const mode = { 请假明细: 'requests', 额度变更: 'history', 批次记录: 'moves' }[tab]
  const req = useRemote(root + 'detail?' + new URLSearchParams({ id, mode, page, pageSize: 12 }), d.revision)
  if (!req.result)
    return (
      <>
        <Heading title="假期账户" back={back} />
        <RemoteStatus request={req} />
      </>
    )
  const { item: r, links, rows, description } = req.result
  const owner = source.employees.find((x) => x.id === r.employeeId)
  const own = d.user.employeeId === r.employeeId
  const title = owner ? owner.name + ' · ' + r.title : r.title
  const meta = [owner?.code, r.due + ' 到期（含）', status(r, source.today)].filter(Boolean).join(' · ')
  const edit = admin && !r.target && !r.origin && !r.reversed && r.status !== '已结转'
  const linked = r.origin || r.target || r.reversed
  const info =
    mode === 'requests'
      ? '按申请时保存的天数和明确排休日核对。已撤回、已驳回及已撤销的申请不占用额度。'
      : mode === 'history'
        ? '按经办时间倒序。额度变更保留原值，已用和待批天数以关联申请为准。'
        : '列出按人发放、续期及结转批次。历史单笔登记与旧版批量发放记录请看额度变更。'
  const change = (old, value) => (old != null && old !== value ? old + ' → ' + value : value)
  const cols =
    mode === 'requests'
      ? [
          ['申请日期', (x) => (x.startDate === x.endDate ? x.startDate : x.startDate + ' 至 ' + x.endDate)],
          [
            '时段',
            'leavePart',
            (v, x) =>
              note(leaveParts[v || 'full'], x.segment || (x.minutes != null ? x.minutes + ' 分钟' : '')),
          ],
          [
            '排除的休息日',
            'off',
            (v) =>
              v ? (
                v.length ? (
                  <details className="ld-cell">
                    <summary>{v.length} 天</summary>
                    {v.join('、')}
                  </details>
                ) : (
                  '无'
                )
              ) : (
                '无原始快照'
              ),
          ],
          ['申请天数', 'days', duration],
          ['审批状态', 'status', (v) => <Tag>{v}</Tag>],
          [
            '当前占用',
            (x) =>
              x.status === '待审批'
                ? '待批 ' + duration(x.days)
                : x.status === '已通过'
                  ? '已用 ' + duration(x.days)
                  : '不占用',
          ],
        ]
      : mode === 'history'
        ? [
            ['发生时间', 'createdAt'],
            ['办理人', 'actor'],
            ['操作', 'action'],
            ['额度名称', (x) => change(x.before?.title, x.after.title)],
            ['授予天数', (x) => change(x.before?.balance, x.after.balance)],
            ['到期日', (x) => change(x.before?.due, x.after.due)],
            ['状态', (x) => change(x.before?.status, x.after.status)],
            ['办理依据', (x) => x.after.detail || '—', (v) => <span className="ld-cell">{v}</span>],
          ]
        : [
            ['发生时间', 'createdAt'],
            ['办理人', 'actor'],
            ['操作', 'action'],
            ['原账户', 'oldTitle', (v, x) => (v ? note(v, x.oldDue) : '—')],
            ['相关账户', 'title', (v, x) => note(v, x.due)],
            [
              '涉及天数',
              (x) => (x.action === '续期' ? duration(x.units / 100) + '（原剩余）' : duration(x.units / 100)),
            ],
            ['办理依据', 'reason', (v) => <span className="ld-cell">{v}</span>],
          ]
  return (
    <>
      <Heading detail {...{ title, body: meta, back }}>
        {edit && (
          <button className="act" onClick={() => open('record', { app: 'leave', id })}>
            修改原记录
          </button>
        )}
        {own && canUse(r, source.today) && (
          <button className="act primary" onClick={() => request(open, r)}>
            用此额度请假
          </button>
        )}
      </Heading>
      <section className="paper ld-block">
        <Figures
          values={[
            ['授予天数', duration(r.allocation)],
            ['已用', duration(r.used)],
            ['待审批占用', duration(r.pending)],
            ['账面剩余', duration(r.available)],
            ['有效期内剩余', duration(r.current)],
          ]}
        />
        <p>办理依据　{description || '—'}</p>
        {linked && (
          <div className="ld-context">
            {r.reversed && <p>这次转入已撤销，额度退回原账户。此记录仅供查阅。</p>}
            {r.origin && <p>此账户由结转生成。</p>}
            {r.target && (
              <p>累计转出 {duration(r.transferred)}。原申请仍在本账户记录，账面剩余不能重复使用。</p>
            )}
            {r.released > 0 && (
              <p className="ld-warn">销假退回 {duration(r.released)}，待管理员复核后补转。</p>
            )}
            <div className="buttons">
              {links.map((x) => (
                <button key={x.id} className="link" onClick={() => inspect(x.id)}>
                  {r.target === x.id ? '转入' : '来源'}账户 · {x.title} · {x.due}
                </button>
              ))}
            </div>
          </div>
        )}
        {r.status === '已结转' && !r.target && (
          <p className="ld-warn">该账户历史标记为已结转，未保存转入关联，请核实原始办理凭据。</p>
        )}
        {admin && (
          <div className="buttons">
            {['续期', '结转', '补转', '撤销结转']
              .filter((op) => selectable(r, op))
              .map((op) => (
                <button
                  className="act"
                  key={op}
                  onClick={() =>
                    start({
                      action: op,
                      rows: [{ ...r, name: owner.name, code: owner.code, department: owner.department }],
                    })
                  }
                >
                  {titles[op]}
                </button>
              ))}
          </div>
        )}
      </section>
      <Tabs
        items={['请假明细', '额度变更', '批次记录']}
        current={tab}
        set={(v) => {
          turn(1)
          select(v)
        }}
      />
      <section className="paper">
        <p className="ld-intro">{info}</p>
        <WorkspaceTable
          caption={tab}
          rows={rows}
          cols={cols}
          pagination={paged(req.result, turn)}
          action={
            mode !== 'requests'
              ? null
              : (x) => (
                  <div className="rowActions">
                    <button onClick={() => open('requests', { id: x.id })}>原申请</button>
                  </div>
                )
          }
        />
      </section>
    </>
  )
}
function Movements({ data, inspect, back }) {
  const [page, turn] = useState(1)
  const [id, setId] = useState('')
  const req = useRemote(root + 'history?' + new URLSearchParams({ id, page, pageSize: 10 }), data.revision)
  const result = req.result,
    batch = result?.batch
  if (id)
    return (
      <>
        <Heading
          title={batch ? titles[batch.action] + ' · ' + batch.count + ' 条' : '批次明细'}
          back={() => setId('')}
          body={batch && batch.createdAt + ' · ' + batch.actor}
        />
        <RemoteStatus request={req}>
          {batch && (
            <section className="paper">
              <p className="ld-intro">
                批次编号　{batch.id}
                <br />
                办理依据　{batch.reason}
                <br />
                {amountKey(batch.action)}合计　{duration(batch.units / 100)}
                。表中为办理时快照，点击账户核对现状。
              </p>
              <WorkspaceTable
                caption="批次明细"
                rows={result.rows}
                cols={previewColumns(batch.action, false)}
                action={(r) => (
                  <div className="rowActions">
                    <button onClick={() => inspect(r.targetId)}>账户</button>
                  </div>
                )}
              />
            </section>
          )}
        </RemoteStatus>
      </>
    )
  return (
    <>
      <Heading title="办理批次" body="查询按人发放、续期及结转时的原始名单与说明。" back={back} />
      <RemoteStatus request={req}>
        {result && (
          <section className="paper">
            <WorkspaceTable
              caption="办理批次"
              rows={result.rows}
              pagination={paged(result, turn)}
              cols={[
                ['办理时间', 'createdAt'],
                ['操作', 'action'],
                ['经办人', 'actor'],
                ['条数', 'count'],
                ['涉及天数', (x) => duration(x.units / 100) + (x.action === '续期' ? '（原剩余）' : '')],
                ['办理依据', 'reason', (v) => <div className="ld-cell">{v}</div>],
              ]}
              action={(r) => (
                <div className="rowActions">
                  <button onClick={() => setId(r.id)}>查看批次</button>
                </div>
              )}
            />
          </section>
        )}
      </RemoteStatus>
    </>
  )
}
function previewColumns(action, preview = true) {
  return [
    ['员工', (r) => r, personCell],
    ...(action === '发放'
      ? []
      : [
          ['原账户', 'source', (v) => (v ? note(v.title, v.due) : '—')],
          [
            '原账面剩余',
            'source',
            (v) =>
              v
                ? note(duration(v.available), '已用 ' + duration(v.used) + ' · 待批 ' + duration(v.pending))
                : '—',
          ],
        ]),
    ['办理账户', 'title', (v, x) => (v ? note(v, x.due) : '—')],
    [amountKey(action) + '天数', 'amount', duration],
    ...(preview
      ? [
          [
            '核对提示',
            (v) => v,
            (r) =>
              r.error ? (
                <div className="ld-cell ld-error">{r.error}</div>
              ) : r.hints?.length ? (
                <div className="ld-cell ld-warn">{r.hints.join('、')}</div>
              ) : (
                '通过'
              ),
          ],
        ]
      : []),
  ]
}
const headers = ['工号', '姓名', '授予天数']
async function readAmounts(file, rows) {
  if (!file.size || file.size > 512000 || !file.name.toLowerCase().endsWith('.csv'))
    throw Error('请选择不超过 500 KB 的 UTF-8 CSV 文件')
  let content
  try {
    content = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
  } catch {
    throw Error('请另存为 UTF-8 格式后再试')
  }
  const { data, errors, meta } = Papa.parse(content, { delimiter: ',', preview: 504 })
  if (errors.length || meta.truncated) throw Error('格式不正确或超过 500 行')
  while (data.at(-1)?.length === 1 && data.at(-1)?.[0] === '') data.pop()
  if (data.length > 501 || data[0]?.length !== 3 || !headers.every((v, i) => data[0][i].trim() === v))
    throw Error('请按模板表头和顺序填写，最多 500 人')
  const byCode = new Map(rows.map((r) => [r.code.toLowerCase(), r]))
  const seen = new Set(),
    amounts = {}
  for (const [i, x] of data.slice(1).entries()) {
    const [code, name, value] = x.map((v) => v.trim())
    const r = byCode.get(code.toLowerCase())
    const at = '第 ' + (i + 2) + ' 行'
    if (x.length !== 3 || !r || r.name !== name) throw Error(at + '工号与姓名不符或不在名单中')
    if (seen.has(r.id)) throw Error(at + '工号重复')
    seen.add(r.id)
    if (!value) continue
    if (!/^\d{1,3}(\.[05]0?)?$/.test(value) || Number(value) < 0.5 || Number(value) > 366)
      throw Error(at + '天数应为 0.5 至 366 天，按半天递增')
    amounts[r.id] = value
  }
  if (!Object.keys(amounts).length) throw Error('没有填写授予天数')
  return amounts
}
function Batch({ scope, today, api, back, done }) {
  const { action } = scope
  const grant = action === '发放',
    dated = ['发放', '续期', '结转'].includes(action),
    transfer = moves.includes(action)
  const [rows, store] = useState(scope.rows)
  const [form, set] = useState({ title: '', due: '', amount: '' })
  const [values, edit] = useState({}),
    [check, show] = useState(null)
  const [reason, setReason] = useState(''),
    [ack, accept] = useState(false),
    [extra, agree] = useState(false)
  const [busy, wait] = useState(false),
    [error, report] = useState(''),
    [dirty, mark] = useState(false)
  const [q, search] = useState(''),
    [only, toggle] = useState(false)
  const alertRef = React.useRef(null)
  React.useEffect(() => {
    if (error) alertRef.current?.scrollIntoView({ block: 'center' })
  }, [error])
  const changes = () => {
    accept(false)
    agree(false)
    mark(true)
    report('')
  }
  const bind = (key) => ({
    value: form[key],
    disabled: busy,
    onChange: (e) => {
      set({ ...form, [key]: e.target.value })
      changes()
    },
  })
  const result = check?.summary
  const payload = {
    ...form,
    action,
    ids: rows.map((r) => r.id),
    amounts: grant
      ? rows.filter((x) => values[x.id]).map((x) => ({ employeeId: x.id, amount: values[x.id] }))
      : [],
  }
  const removeErrors = () => {
    const dropped = new Set(check.rows.filter((x) => x.error).map((x) => x.id))
    store(rows.filter((x) => !dropped.has(x.id)))
    show(null)
    toggle(false)
    search('')
    changes()
  }
  async function upload(e) {
    const file = e.target.files[0]
    e.target.value = ''
    if (!file || busy) return
    wait(true)
    changes()
    try {
      edit(await readAmounts(file, rows))
    } catch (err) {
      report(err.message + '。未导入，之前填写的天数保留。')
    } finally {
      wait(false)
    }
  }
  async function prepare() {
    if (busy) return
    wait(true)
    changes()
    try {
      const response = await api(root + 'preview', payload)
      show(response)
      mark(false)
      search('')
      toggle(false)
    } catch (e) {
      report(e.message)
    } finally {
      wait(false)
    }
  }
  async function submit() {
    if (!ack || !check?.token || busy || dirty || !reason.trim() || (transfer && !extra)) return
    wait(true)
    report('')
    try {
      const saved = await api(root + 'commit', {
        ...payload,
        token: check.token,
        acknowledge: ack,
        confirmTransfer: extra,
        reason,
      })
      await done({ action, ...saved })
    } catch (e) {
      report(e.message)
      if (e.status === 409) mark(true)
    } finally {
      wait(false)
    }
  }
  const columns = check
    ? previewColumns(action)
    : [
        ['员工', (x) => x, personCell],
        ...(grant
          ? [['入职日期', 'hireDate']]
          : [
              ['原账户', 'title', (v, x) => note(v, x.due)],
              ['授予', 'allocation', duration],
              ['已用', 'used', duration],
              ['待审批', 'pending', duration],
              ['账面剩余', 'available', duration],
            ]),
      ]
  if (grant)
    columns.splice(1, 0, [
      '个别天数',
      'id',
      (id, r) => (
        <input
          className="ld-days"
          type="text"
          inputMode="decimal"
          aria-label={r.code + ' 个别天数'}
          placeholder="统一天数"
          maxLength={8}
          disabled={busy}
          value={values[id] ?? ''}
          onChange={(e) => {
            edit({ ...values, [id]: e.target.value })
            changes()
          }}
        />
      ),
    ])
  const candidates = check?.rows || rows
  const listed = candidates.filter((r) => matches(r, q) && (!only || r.error))
  const blocked = busy || (grant && !form.title.trim()) || (dated && !form.due)
  return (
    <>
      <Heading
        title={titles[action]}
        body={'已选 ' + rows.length + ' 条 · 整批预检后确认办理'}
        {...{ back, busy }}
      />
      <section className="paper ld-block">
        <p>{instructions[action]}</p>
        <div className="ld-fields">
          {(grant || action === '结转') && (
            <label>
              {grant ? '额度名称' : '转入账户名称（留空沿用原名）'}
              <input
                type="text"
                maxLength={80}
                placeholder={grant ? '例如 年度补充假' : '例如 年度结转假'}
                {...bind('title')}
              />
            </label>
          )}
          {dated && (
            <label>
              {grant ? '到期日（含）' : '新到期日（含）'}
              <input type="date" min={today} max="2099-12-31" {...bind('due')} />
            </label>
          )}
          {grant && (
            <label>
              统一天数
              <input
                type="text"
                inputMode="decimal"
                maxLength={8}
                placeholder="按半天递增"
                {...bind('amount')}
              />
            </label>
          )}
        </div>
        {grant && (
          <details className="ld-import">
            <summary>用 CSV 填写个别天数</summary>
            <p>
              按当前名单下载 UTF-8 模板。上传成功会替换已填的个别天数。未上传的员工和空白天数均沿用统一天数。
            </p>
            <div className="buttons">
              <button
                className="act"
                disabled={busy}
                onClick={() => download('假期发放模板', [headers, ...rows.map((r) => [r.code, r.name, ''])])}
              >
                <Download />
                下载模板
              </button>
              <input type="file" aria-label="上传额度模板" accept=".csv" disabled={busy} onChange={upload} />
            </div>
          </details>
        )}
        <div className="buttons">
          <button className="act primary" onClick={prepare} disabled={blocked}>
            <FileCheck2 />
            {check ? '重新预检' : '开始预检'}
          </button>
          {!!payload.amounts.length && (
            <button
              className="link"
              disabled={busy}
              onClick={() => {
                edit({})
                changes()
              }}
            >
              清除 {payload.amounts.length} 人的个别值
            </button>
          )}
        </div>
      </section>
      {error && (
        <div className="ld-alert ld-error" role="alert" ref={alertRef}>
          {error}
        </div>
      )}
      <section className="paper">
        {check && (
          <>
            <div className="ld-intro">
              <h2>{dirty ? '上次预检' : '预检结果'}</h2>
              {dirty ? (
                <p className="ld-warn">条件有变化，请重新预检。</p>
              ) : result.errors ? (
                <p className="ld-error">存在冲突，整批不会写入。请修正或从本批移出冲突记录，再重新预检。</p>
              ) : (
                <p>预检通过，请核对全部 {result.count} 条记录，10 分钟内确认办理。</p>
              )}
            </div>
            <Figures
              values={[
                ['无冲突', result.count + ' 条'],
                ['需修正', result.errors + ' 条'],
                ['需留意', result.hints + ' 条'],
                [amountKey(action) + '合计', duration(result.total)],
              ]}
            />
          </>
        )}
        <div className="tools">
          <Find label="搜索核对名单" value={q} set={search} placeholder="工号、姓名或部门" />
          {!!result?.errors && (
            <label className="ld-choice">
              <input type="checkbox" checked={only} onChange={(e) => toggle(e.target.checked)} />
              只看冲突
            </label>
          )}
          {!!result?.errors && result.count > 0 && (
            <button className="link" disabled={busy || dirty} onClick={removeErrors}>
              移出 {result.errors} 条冲突记录
            </button>
          )}
        </div>
        <WorkspaceTable caption="核对名单" rows={listed} cols={columns} />
        <p className="ld-foot">搜索和分页只影响展示，提交范围是整批核对名单。</p>
      </section>
      {dirty && check && (
        <div className="ld-alert ld-flex">
          明细有变化，当前结果已失效。
          <button className="act" disabled={blocked} onClick={prepare}>
            更新预检结果
          </button>
        </div>
      )}
      {check?.token && !dirty && (
        <section className="paper ld-block ld-confirm">
          <h2>确认办理</h2>
          <label>
            办理依据（本人可见）
            <textarea
              value={reason}
              disabled={busy}
              maxLength={500}
              onChange={(e) => setReason(e.target.value)}
              placeholder="请填写适用于整批人员的说明，不含他人隐私。"
              rows={2}
            />
          </label>
          {transfer && (
            <label className="ld-choice ld-warn">
              <input
                type="checkbox"
                checked={extra}
                disabled={busy}
                onChange={(e) => agree(e.target.checked)}
              />
              {action === '结转'
                ? '确认立即关闭原账户，全额转入新账户'
                : action === '撤销结转'
                  ? '确认停用新账户，恢复原账户及原到期日'
                  : '已确认退回的天数未通过其他方式补发'}
            </label>
          )}
          <label className="ld-choice">
            <input type="checkbox" disabled={busy} checked={ack} onChange={(e) => accept(e.target.checked)} />
            已核对全部 {result.count} 条记录及有效期
          </label>
          <button
            className="act primary"
            disabled={busy || !reason.trim() || !ack || (transfer && !extra)}
            onClick={submit}
          >
            确认{action} {result.count} 条
          </button>
        </section>
      )}
    </>
  )
}

const baseFilter = () => ({
  q: '',
  period: '',
  department: '',
  only: false,
  action: '续期',
  selected: [],
  target: '',
})
function DeskContent({ source, remote, open, api, refresh, notify, initialFilter, back, data: d }) {
  const admin = d.user.role === 'admin'
  const [tab, setTab] = useState('额度台账')
  const [filter, update] = useState(() => ({
    ...baseFilter(),
    target: initialFilter?.employeeId || '',
    q: initialFilter?.q || '',
    period: initialFilter?.due || '',
  }))
  const [batch, setBatch] = useState(null),
    [target, view] = useState(initialFilter?.accountId || ''),
    [receipt, mark] = useState(null),
    [busy, wait] = useState(false)
  const provision = tab === '按人发放'
  const toTop = () => window.scrollTo(0, 0)
  function change(v) {
    setTab(v)
    update({ ...baseFilter(), target: filter.target })
    mark(null)
    toTop()
  }
  function start(x) {
    setBatch(x)
    mark(null)
    toTop()
  }
  function inspect(id) {
    view(id)
    toTop()
  }
  async function done(r) {
    setBatch(null)
    mark(r)
    setTab('额度台账')
    view('')
    update({ ...baseFilter(), target: filter.target })
    toTop()
    try {
      await refresh()
    } catch {
      notify('办理成功，请刷新后查看最新额度')
    }
  }
  async function exportFile(ids, mode = 'accounts') {
    if (busy) return
    wait(true)
    try {
      const out = await api(root + 'export', { ids, mode })
      download((mode === 'requests' ? '请假占用明细-' : '假期账户-') + d.today, out.rows)
      notify('已导出 ' + (out.rows.length - 1) + ' 条记录，请妥善保管')
    } catch (e) {
      notify(e.message)
    } finally {
      wait(false)
    }
  }
  if (admin && batch)
    return (
      <Batch
        scope={batch}
        today={d.today}
        api={api}
        done={done}
        back={() => {
          setBatch(null)
          toTop()
        }}
      />
    )
  if (!source)
    return (
      <>
        <Heading title="假期余额" back={back} />
        <RemoteStatus request={remote} />
      </>
    )
  if (target)
    return (
      <Ledger
        key={target}
        id={target}
        {...{ source, d, admin, open, inspect, start }}
        back={() => inspect('')}
      />
    )
  if (admin && tab === '办理批次')
    return <Movements data={d} inspect={inspect} back={() => change('额度台账')} />
  return (
    <>
      <Heading
        title="假期余额"
        body={admin ? '按人发放、延长有效期，核对已用天数与结转去向。' : '查看本人额度和已关联的请假记录。'}
        back={back}
      >
        {admin ? (
          <>
            <button
              className="act"
              onClick={() => open('record', { app: 'leave', employeeId: filter.target || d.user.employeeId })}
            >
              <Plus />
              新增记录
            </button>
            <button
              className="act"
              title="同一天数批量发放，预览后跳过冲突"
              onClick={() => open('leaveGrant')}
            >
              批量发放
            </button>
          </>
        ) : (
          <button
            className="act primary"
            onClick={() => open('requests', { employeeId: d.user.employeeId, type: '请假' })}
          >
            <Plus />
            发起请假
          </button>
        )}
      </Heading>
      {admin && <Tabs items={['额度台账', '按人发放', '办理批次']} current={tab} set={change} />}
      {receipt && (
        <div role="status" className="ld-ready">
          <details>
            <summary>
              已完成{receipt.action} · {receipt.count} 条，{amountKey(receipt.action)}合计{' '}
              {duration(receipt.total)}　查看批次号
            </summary>
            {receipt.id}
          </details>
        </div>
      )}
      <Roster {...{ source, admin, open, start, inspect, exportFile, busy, filter, update, provision }} />
    </>
  )
}

export default function LeaveDesk(props) {
  const { data: d } = props
  const req = useRemote(root + 'board', d.revision)
  return (
    <section className="work ld">
      <DeskContent
        {...props}
        remote={req}
        source={req.result ? { ...req.result, viewer: d.user.employeeId } : null}
      />
    </section>
  )
}
