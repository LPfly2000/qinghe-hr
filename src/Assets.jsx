import React, { useState } from 'react'
import {
  ArrowLeft,
  ArrowRightLeft,
  Bell,
  Box,
  CheckCircle2,
  ClipboardCheck,
  Clock3,
  Download,
  FileQuestion,
  History,
  MapPin,
  Package,
  PackageCheck,
  Plus,
  RotateCcw,
  SlidersHorizontal,
  Warehouse,
  X,
} from 'lucide-react'
import { WorkspaceTable } from './Table'
import { ListDates, ListSearch, Modal, RemoteStatus } from './ui'
import { useList, useRemote } from './remote'
import { addDays, download, person } from './shared'
import './assets.css'

const categories = ['办公设备', '生产工具', '门禁及钥匙', '工装防护', '其他']
const states = ['待发放', '领用中', '已归还', '已报损', '已转交', '已取消']
const stages = {
  ticket: '反馈问题',
  issue: '新增资产',
  view: '领用详情',
  bind: '补录编号',
  release: '正式发放',
  cancel: '取消预留',
  adjust: '调整期限或地点',
  transfer: '转交',
  return: '归还入库',
  reissue: '再次发放',
  loss: '报损核销',
  receive: '确认接收',
  remind: '发送提醒',
}
const isOpen = (r) => r.status === '待发放' || r.status === '领用中'
const canReceive = (d, r) =>
  r.employeeId === d.user.employeeId && r.assetNo && r.status === '领用中' && !r.confirmedAt
const receipt = (r) =>
  r.confirmedAt ? '已签收' : r.status !== '领用中' ? '' : r.assetNo ? '待签收' : '需先补号'
const exportValue = (x) => (typeof x === 'string' && /^[\s\uFEFF]*[=+@-]/.test(x) ? "'" + x : x)
const shortDate = (v) => (v ? v.slice(0, 16).replace('T', ' ') : '—')
const current = (r) => !r.latestId || r.latestId === r.id
const reusable = (r) => r.assetNo && current(r) && ['已归还', '已取消'].includes(r.status)
const links = (d, r) => {
  const modes = []
  if (canReceive(d, r)) modes.push('receive')
  if (d.user.role !== 'admin' && d.user.employeeId === r.employeeId && isOpen(r)) modes.push('ticket')
  if (d.user.role !== 'admin' || !current(r)) return modes
  if (!r.assetNo) modes.push('bind')
  const employed = r.employment !== '离职'
  if (r.status === '待发放') {
    if (r.assetNo && employed) modes.push('release')
    modes.push('cancel')
  }
  if (r.status === '领用中') {
    modes.push('return')
    if (r.assetNo) modes.push('transfer')
  }
  if (isOpen(r) && r.assetNo && employed) modes.push('adjust')
  if (r.status === '领用中') {
    if (
      r.assetNo &&
      employed &&
      d.user.employeeId !== r.employeeId &&
      r.enabled &&
      r.lastReminded !== d.today
    )
      modes.push('remind')
    modes.push('loss')
  }
  if (reusable(r)) modes.push('reissue')
  return modes
}
function Status({ r }) {
  const tone =
    r.status === '已报损'
      ? 'red'
      : r.status === '待发放'
        ? 'yellow'
        : r.status === '领用中'
          ? 'violet'
          : 'gray'
  return (
    <span className="as-stack">
      <span className={'as-badge ' + tone}>{r.status}</span>
      {receipt(r) && <small className={r.confirmedAt ? 'as-ok' : ''}>{receipt(r)}</small>}
    </span>
  )
}
function Deadline({ r, today }) {
  const n = Math.round((Date.parse(r.due) - Date.parse(today)) / 86400000)
  return (
    <span className="as-stack">
      <b>{r.due}</b>
      {isOpen(r) && n <= 6 && (
        <small className={n < 0 ? 'as-danger' : ''}>
          {n < 0 ? '已逾期 ' + -n + ' 天' : n === 0 ? '今天到期' : n + ' 天后到期'}
        </small>
      )}
    </span>
  )
}
function Summary({ list, admin }) {
  const { params: p, summary: s, change } = list
  const metrics = [
    ['held', '领用中', Package],
    ['pending', '待签收', ClipboardCheck],
    ['overdue', '逾期未还', Clock3],
    ...(admin ? [['stock', '在库可发放', Warehouse]] : [['signed', '在用已签收', PackageCheck]]),
    ['missing', '待补编号', FileQuestion],
  ]
  return (
    <div className="as-stats" aria-label="在筛选范围内快速查询">
      {metrics.map(([key, title, Icon]) => (
        <button
          key={key}
          type="button"
          aria-pressed={p.focus === key}
          onClick={() => change({ focus: p.focus === key ? '' : key })}
        >
          <span>
            <Icon size={16} />
            {title}
          </span>
          <strong>{s?.[key] ?? '—'}</strong>
        </button>
      ))}
    </div>
  )
}
export default function Assets({ data: d, open, api, notify, initialFilter, back }) {
  const admin = d.user.role === 'admin'
  const init = initialFilter?.app === 'asset' ? initialFilter : {}
  const preset = {
    q: init.q || '',
    due: init.due || '',
    employeeId: init.employeeId || '',
    scope: admin ? (init.employeeId ? 'history' : 'current') : 'mine',
  }
  const list = useList({ revision: d.revision }, 'assets', { scope: admin ? 'current' : 'mine' }, preset)
  const { params: p, change, items, pagination, summary } = list
  const remind = () =>
    open('record', {
      app: 'asset',
      mode: 'batch',
      filters: Object.fromEntries(Object.entries(p).filter(([k, v]) => v && k !== 'page')),
    })
  const [more, expand] = useState(!!(p.start || p.end || p.dept || p.category))
  const [busy, wait] = useState(false)
  const show = (r, mode = 'view') =>
    open('record', {
      app: 'asset',
      targetId: r?.id,
      expectedVersion: r?.version,
      mode,
      employeeId: mode === 'issue' ? p.employeeId : undefined,
    })
  const select = (name, label, values) => (
    <select aria-label={label} value={p[name] || ''} onChange={(e) => change({ [name]: e.target.value })}>
      <option value="">{label}</option>
      {values.map((x) => (
        <option key={x} value={x}>
          {x === '本周' ? '未来 7 天（含今天）' : x}
        </option>
      ))}
    </select>
  )
  async function csv() {
    if (!list.total || busy || !confirm('导出筛选内的领用单？文件含姓名、工号和资产去向，请妥善保管。'))
      return
    wait(true)
    try {
      const filters = Object.fromEntries(Object.entries(p).filter(([k, v]) => v && k !== 'page'))
      const result = await api('assets/export', filters)
      download('资产领用-' + d.today, [
        [
          '领用单 ID',
          '资产编号',
          '名称',
          '分类',
          '领用人',
          '工号',
          '当前部门',
          '状态',
          '归还期限',
          '地点',
          '发放登记',
          '本人签收',
          '结清登记',
        ],
        ...result.items.map((r) =>
          [
            r.id,
            r.assetNo || '未编号',
            r.title,
            r.category || '',
            r.name,
            r.code,
            r.department,
            r.status,
            r.due,
            r.location || '',
            r.issuedAt || '',
            r.confirmedAt || '',
            r.closedAt || '',
          ].map(exportValue),
        ),
      ])
      notify('已导出 ' + result.total + ' 条领用记录')
    } catch (e) {
      notify(e.message)
    } finally {
      wait(false)
    }
  }
  const cols = [
    [
      '资产',
      'title',
      (v, r) => (
        <span className="as-stack">
          <b>{v}</b>
          <small className={r.assetNo ? 'as-code' : 'as-warn'}>{r.assetNo || '未编号 · 旧台账'}</small>
        </span>
      ),
    ],
    ...(admin
      ? [
          [
            '领用人',
            'name',
            (v, r) => (
              <span className="as-stack">
                <b>
                  {reusable(r) ? '原领用人 · ' : ''}
                  {v} {r.employment === '离职' && <span className="as-danger">已离职</span>}
                </b>
                <small>
                  {r.code} · {r.department}
                </small>
              </span>
            ),
          ],
        ]
      : []),
    [
      '分类与地点',
      'category',
      (v, r) => (
        <span className="as-stack">
          <span>{v || '待核实'}</span>
          {r.location && <small>{r.location}</small>}
        </span>
      ),
    ],
    ['领用状态', 'status', (_, r) => <Status r={r} />],
    ['归还期限', 'due', (_, r) => <Deadline r={r} today={d.today} />],
  ]
  function action(r) {
    const primary = links(d, r)[0]
    return (
      <div className="rowActions as-row">
        <button type="button" className="link" onClick={() => show(r)}>
          查看
        </button>
        {admin && r.assetNo && r.status === '领用中' && primary !== 'transfer' && (
          <button className="link" type="button" onClick={() => show(r, 'transfer')}>
            转交
          </button>
        )}
        {primary && (
          <button type="button" className="link" onClick={() => show(r, primary)}>
            {stages[primary]}
          </button>
        )}
      </div>
    )
  }
  return (
    <section className="work as-page">
      <div className="workhead">
        <div>
          <h1>资产领用</h1>
          <p>
            {admin
              ? '按编号核对实物去向，追踪发放、转交与归还。'
              : '收到实物后确认接收。归还时请联系管理员核对入库。'}
          </p>
        </div>
        <div className="buttons">
          <button className="act" onClick={back}>
            <ArrowLeft />
            业务应用
          </button>
          {admin && (
            <>
              <button className="act" onClick={csv} disabled={busy || !list.total}>
                <Download />
                {busy ? '准备中…' : '导出明细'}
              </button>
              <button className="act primary" onClick={() => show(null, 'issue')}>
                <Plus />
                新增资产
              </button>
            </>
          )}
        </div>
      </div>
      <Summary list={list} admin={admin} />
      <div className="paper">
        {admin && (
          <div className="as-switch" role="group" aria-label="查看范围">
            {[
              ['current', '最新去向'],
              ['history', '全部领用单'],
              ['mine', '我的领用'],
            ].map(([k, title]) => (
              <button
                type="button"
                key={k}
                aria-pressed={p.scope === k}
                onClick={() => change({ scope: k, focus: '', employeeId: '' })}
              >
                {title}
              </button>
            ))}
            {(summary?.unreleased > 0 || p.focus === 'unreleased') && (
              <button
                type="button"
                className="as-danger"
                aria-pressed={p.focus === 'unreleased'}
                onClick={() => change({ focus: p.focus === 'unreleased' ? '' : 'unreleased' })}
              >
                离职预留 {summary?.unreleased || 0}
              </button>
            )}
            {(summary?.departed > 0 || p.focus === 'departed') && (
              <button
                type="button"
                className="as-danger"
                aria-pressed={p.focus === 'departed'}
                onClick={() => change({ focus: p.focus === 'departed' ? '' : 'departed' })}
              >
                离职未还 {summary?.departed || 0}
              </button>
            )}
          </div>
        )}
        <div className="tools">
          <ListSearch
            list={list}
            placeholder={admin ? '搜索编号、名称、员工或地点' : '搜索编号、名称或地点'}
          />
          {select('status', '全部状态', states)}
          {select('due', '归还期限', ['逾期', '本周', '未完结', '已完结'])}
          <button className="act" aria-expanded={more} onClick={() => expand((v) => !v)}>
            <SlidersHorizontal />
            更多筛选
          </button>
          <button className="link" onClick={list.reset}>
            重置筛选
          </button>
        </div>
        {more && (
          <div className="tools as-more">
            {select('category', '全部分类', categories)}
            {admin &&
              select(
                'dept',
                '全部部门',
                d.departments.map((x) => x.name),
              )}
            {admin && (
              <select
                aria-label="精确选择领用人"
                value={p.employeeId || ''}
                onChange={(ev) =>
                  change({ employeeId: ev.target.value, scope: ev.target.value ? 'history' : p.scope })
                }
              >
                <option value="">全部领用人</option>
                {d.employees.map((e) => (
                  <option value={e.id} key={e.id}>
                    {e.name} · {e.code}
                  </option>
                ))}
              </select>
            )}
            <span>归还期限</span>
            <ListDates list={list} />
          </div>
        )}
        <div className="as-caption">
          {p.employeeId && (
            <button className="link" onClick={() => change({ employeeId: '' })}>
              仅 {person(d, p.employeeId).name} <X size={14} />
            </button>
          )}
          {admin && ['pending', 'overdue'].includes(p.focus) && (
            <button className="act" disabled={!list.total} onClick={remind}>
              <Bell />
              批量提醒
            </button>
          )}
          <span>
            {p.due === '逾期' ? '逾期筛选包含超期预留。' : ''}
            {admin && p.scope === 'current'
              ? '每个编号显示最新去向，未编号记录逐单列出。'
              : '按领用单展示，同一编号可能有多次领用。'}
            {admin ? '签收与退还均需核对实物。' : '仅显示本人记录。'}
          </span>
        </div>
        <RemoteStatus request={list}>
          <WorkspaceTable
            rows={items}
            cols={cols}
            pagination={pagination}
            action={action}
            caption="资产领用明细"
            empty={admin ? '暂无匹配资产，请调整筛选或新增资产。' : '当前范围内没有领用单。'}
          />
        </RemoteStatus>
      </div>
    </section>
  )
}
export function AssetEditor(props) {
  const { modal, data: d, close } = props
  const row = modal.row || {}
  const id = row.targetId || row.id
  const [mode, setMode] = useState(id ? row.mode || 'view' : 'issue')
  const [accepted, accept] = useState(row.expectedVersion)
  const request = useRemote(id ? 'assets/detail?id=' + encodeURIComponent(id) : null)
  const r = request.result?.item
  if (id && !r)
    return (
      <Modal title="领用详情" close={close} className="as-dialog">
        <div className="wide">
          <RemoteStatus request={request} />
        </div>
      </Modal>
    )
  if (row.mode === 'batch') return <Reminders {...props} />
  const changed = r && accepted != null && r.version !== accepted
  const view = mode === 'view' || changed || (r && !links(d, r).includes(mode))
  function choose(next) {
    accept(r?.version)
    setMode(next)
  }
  function reload() {
    accept(null)
    setMode('view')
    request.retry()
  }
  if (view)
    return <AssetView {...props} item={r} changed={changed} choose={choose} history={request.result} />
  if (mode === 'ticket') return <AssetConcern {...props} item={r} back={() => choose('view')} />
  return <AssetForm {...props} key={mode} item={r} mode={mode} back={() => choose('view')} reload={reload} />
}
function Identity({ r }) {
  return (
    <div className="wide as-id">
      <Box size={26} aria-hidden="true" />
      <span className="as-stack">
        <b>{r.title}</b>
        <small>
          {r.assetNo || '未编号 · 旧台账'}
          {r.category ? ' · ' + r.category : ''}
        </small>
      </span>
      <Status r={r} />
    </div>
  )
}
function Timeline({ first, admin }) {
  const [page, setPage] = useState(1)
  const request = useRemote(page === 1 ? null : 'assets/detail?id=' + first.item.id + '&page=' + page)
  const data = page === 1 ? first : request.result
  const pages = Math.ceil(first.total / first.pageSize)
  return (
    <section className="wide as-timeline">
      <h3>
        <History size={16} />
        {admin && first.item.assetNo ? '编号流转记录' : '本单办理记录'} · {first.total}
      </h3>
      <RemoteStatus request={request}>
        {!data?.total && <p>旧台账没有历史流水，补号不会推算领用时间。</p>}
        {data && data.total !== first.total ? (
          <p>记录已变化，请重新打开核对。</p>
        ) : (
          <ol>
            {data?.events.map((x) => (
              <li key={x.id}>
                <div>
                  <b>{x.action}</b>
                  <time>{shortDate(x.stamp)}</time>
                </div>
                {admin && (
                  <p>
                    {x.holder}
                    {x.place ? ' · ' + x.place : ''}
                  </p>
                )}
                <small>
                  {admin ? '经办 ' + x.actor + ' · ' : ''}归还期限 {x.due}
                </small>
                {admin && x.note && <p className="as-note">{x.note}</p>}
              </li>
            ))}
          </ol>
        )}
      </RemoteStatus>
      {pages > 1 && (
        <div className="as-buttons">
          <button type="button" className="link" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            上一页
          </button>
          {page} / {pages}
          <button type="button" className="link" disabled={page >= pages} onClick={() => setPage(page + 1)}>
            下一页
          </button>
        </div>
      )}
    </section>
  )
}
function AssetView({ item: r, data: d, choose, changed, history, close, open }) {
  const admin = d.user.role === 'admin'
  const actions = links(d, r)
  return (
    <Modal title="领用详情" className="as-dialog" close={close}>
      {changed && (
        <p role="status" className="wide hint">
          领用单已有更新，请核对以下最新记录后再办理。
        </p>
      )}
      <Identity r={r} />
      <dl className="wide as-facts">
        <div>
          <dt>领用人</dt>
          <dd>
            {r.name} · {r.code}
          </dd>
        </div>
        <div>
          <dt>归还期限</dt>
          <dd>
            <Deadline r={r} today={d.today} />
          </dd>
        </div>
        {r.location && (
          <div>
            <dt>登记地点</dt>
            <dd>{r.location}</dd>
          </div>
        )}
        <div>
          <dt>发放登记</dt>
          <dd>{shortDate(r.issuedAt)}</dd>
        </div>
        <div>
          <dt>本人签收</dt>
          <dd>{shortDate(r.confirmedAt)}</dd>
        </div>
        {r.closedAt && (
          <div>
            <dt>结清登记</dt>
            <dd>{shortDate(r.closedAt)}</dd>
          </div>
        )}
        {r.detail && (
          <div className="wide">
            <dt>规格与领用说明</dt>
            <dd>{r.detail}</dd>
          </div>
        )}
      </dl>
      {!r.assetNo && (
        <p className="wide hint">
          旧记录尚未登记独立编号。
          {admin ? '请核对实物后补号。已领用设备也可直接办理归还或报损。' : '请联系管理员核实编号后再签收。'}
        </p>
      )}
      {admin && r.employment === '离职' && isOpen(r) && (
        <p className="wide as-danger">
          {r.status === '待发放'
            ? '员工已离职，请核实尚未发放后取消预留，释放编号。'
            : '员工已离职，请尽快核对去向。领用中资产未结清时，离职交接不能验收通过。'}
        </p>
      )}
      {admin && r.lastReminded === d.today && r.status === '领用中' && (
        <p className="wide hint">今天已发送提醒。</p>
      )}
      {admin && !r.enabled && r.status === '领用中' && (
        <p className="wide hint">领用人暂无可用账号。管理员不能代为签收，需开通账号后由本人完成。</p>
      )}
      {admin && !current(r) && (
        <button
          type="button"
          className="act wide"
          onClick={() => open('record', { app: 'asset', targetId: r.latestId })}
        >
          <ArrowRightLeft />
          查看最新去向
        </button>
      )}
      {actions.length > 0 && (
        <div className="wide as-buttons">
          {actions.map((k, i) => (
            <button
              key={k}
              type="button"
              className={'act ' + (!i && k !== 'loss' ? 'primary' : k === 'loss' ? 'as-danger' : '')}
              onClick={() => choose(k)}
            >
              {k === 'transfer' && <ArrowRightLeft />}
              {k === 'receive' && <CheckCircle2 />}
              {k === 'return' && <RotateCcw />}
              {k === 'remind' ? (r.confirmedAt ? '提醒归还' : '提醒签收') : stages[k]}
            </button>
          ))}
        </div>
      )}
      <Timeline first={history} admin={admin} />
    </Modal>
  )
}
const ackText = {
  receive: '我已收到实物，并核对了名称、编号和归还期限',
  transfer: '已核实实物交接，原领用单将结清，新领用人需另行签收',
  return: '已核实归还实物，确认收回入库',
  loss: '确认已完成线下报损核验，核销后编号将停用',
  cancel: '确认资产尚未交付，取消本次预留',
  bind: '已核对实物或原始凭据，编号一经绑定不可直接改写',
}
const guidance = {
  issue: '每件实物使用一个独立编号。已有编号请查找原单，从归还记录再次发放。',
  bind: '请核实资产编号、地点和标准名称。再次发放时沿用此名称，请勿包含员工姓名、工号或原始备注。无法推算原发放时间。',
  release: '实物交给领用人后再登记。发放后由领用人本人确认接收。',
  reissue: '保留原编号、名称与分类，新领用单将单独记录签收和归还。',
  transfer: '原领用人无法再查看后续去向。新领用人只能看到新领用单，原说明不会带入。',
  loss: '报损只记录资产去向，不自动扣薪或生成赔偿单。',
  adjust: '仅变更本单的存放地点或归还期限，调整前后的记录均可追溯。',
}
function AssetForm({ data: d, modal, item: r, mode, api, notify, close, refresh, back, reload }) {
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  const [stale, mark] = useState(false)
  const [q, search] = useState('')
  const [confirmed, check] = useState(false)
  const create = mode === 'issue',
    transfer = mode === 'transfer',
    bind = mode === 'bind',
    adjust = mode === 'adjust',
    release = mode === 'release'
  const assign = create || transfer || mode === 'reissue'
  const showDue = assign || adjust || release
  const showNumber = create || bind
  const showLocation = showNumber || showDue || ['return', 'cancel'].includes(mode)
  const noteRequired = (!!ackText[mode] && mode !== 'receive') || adjust
  const [b, set] = useState(() => ({
    employeeId: create ? modal.row.employeeId || '' : '',
    assetNo: '',
    category: r?.category || categories[0],
    title: bind ? '' : r?.title || '',
    location: adjust || release ? r.location || '' : '',
    status: '领用中',
    due: adjust || release ? r.due : addDays(d.today, 30),
    note: '',
    detail: '',
  }))
  const patch = (k) => ({
    value: b[k],
    onChange: (e) => {
      set({ ...b, [k]: e.target.value })
      fail('')
    },
  })
  const people = d.employees.filter((e) => e.status !== '离职' && (!transfer || e.id !== r.employeeId))
  const name = (e) =>
    e.name + ' · ' + e.code + ' · ' + e.department + (e.hireDate > d.today ? '（未到岗）' : '')
  const matches = people.filter((e) => name(e).toLowerCase().includes(q.trim().toLowerCase()))
  const selected = people.find((e) => e.id === b.employeeId)
  const heading = mode === 'remind' ? (r.confirmedAt ? '提醒归还' : '提醒签收') : stages[mode]
  const submitLabel = {
    issue: b.status === '领用中' ? '登记发放' : '确认预留',
    release: '确认发放',
    bind: '确认补号',
    reissue: b.status === '领用中' ? '确认再次发放' : '确认预留',
    adjust: '保存调整',
    transfer: '确认转交',
    return: '确认归还',
    loss: '确认报损',
    cancel: '确认取消预留',
    receive: '确认接收',
    remind: '发送提醒',
  }[mode]
  async function save() {
    if (busy || stale) return
    if (ackText[mode] && !confirmed) {
      fail('请先核对实物并勾选确认')
      return
    }
    const values = r ? { id: r.id, version: r.version } : {}
    if (showNumber) Object.assign(values, { assetNo: b.assetNo, category: b.category })
    if (showNumber) values.title = b.title
    if (assign) {
      if (!selected) {
        fail('请选择领用人')
        return
      }
      if (selected.hireDate > d.today && b.status !== '待发放') {
        fail('员工尚未到岗，请先预留资产')
        return
      }
      Object.assign(values, { employeeId: b.employeeId, employeeVersion: selected.version, detail: b.detail })
      if (!transfer) values.status = b.status
    }
    if (showLocation) values.location = b.location
    if (showDue) values.due = b.due
    if (mode === 'receive') values.confirmed = confirmed
    else if (mode !== 'remind') values.note = b.note
    fail('')
    wait(true)
    try {
      await api('assets/' + mode, values)
      close()
      try {
        await refresh()
        notify(mode === 'receive' ? '已确认接收' : mode === 'remind' ? '提醒已发送' : heading + '已登记')
      } catch {
        notify('办理已保存，请刷新查看最新去向')
      }
    } catch (err) {
      fail(err.message)
      if (assign && err.status === 409 && err.message.includes('领用人档案已更新')) {
        try {
          await refresh()
          set({ ...b, employeeId: '' })
          search('')
          check(false)
          fail('领用人档案已更新，请重新选择员工。其他内容已保留。')
        } catch {
          fail('领用人档案已更新，暂时无法读取新档案，请刷新后重新办理。')
        }
      } else if (r && err.status === 409 && /更新|流转/.test(err.message)) mark(true)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title={heading}
      className="as-dialog"
      close={close}
      busy={busy}
      error={error}
      onSubmit={save}
      actions={
        <>
          {r && !stale && (
            <button type="button" className="act" disabled={busy} onClick={back}>
              返回详情
            </button>
          )}
          {stale ? (
            <button type="button" className="act primary" onClick={reload}>
              刷新记录
            </button>
          ) : (
            <button className="act primary" disabled={busy}>
              {busy ? '正在保存…' : submitLabel}
            </button>
          )}
        </>
      }
    >
      {r && (
        <>
          <Identity r={r} />
          <div className="wide as-holder">
            <span>
              {r.name} · {r.code}
            </span>
            <span>归还期限 {r.due}</span>
            {r.location && (
              <span>
                <MapPin size={14} />
                {r.location}
              </span>
            )}
          </div>
        </>
      )}
      {guidance[mode] && <p className="wide hint">{guidance[mode]}</p>}
      {mode === 'remind' && (
        <p className="wide hint">
          将向领用人发送站内消息，{r.confirmedAt ? '提醒在期限内归还实物。' : '提醒本人收到实物后签收。'}
          同一领用单每天限一次。
        </p>
      )}
      {mode === 'receive' && r.detail && <p className="wide hint">{r.detail}</p>}
      {mode === 'receive' && d.user.role !== 'admin' && (
        <p className="wide as-help">未收到实物或编号不符时，请返回详情选择“反馈问题”，无需先签收。</p>
      )}
      {showNumber && (
        <label className="wide">
          资产名称
          <input {...patch('title')} required maxLength={120} placeholder="例如 手持扫码终端" />
        </label>
      )}
      {showNumber && (
        <>
          <label>
            资产编号
            <input {...patch('assetNo')} required maxLength={48} placeholder="例如 IT-091" />
          </label>
          <label>
            资产分类
            <select {...patch('category')}>
              {categories.map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
        </>
      )}
      {assign && (
        <>
          <label>
            查找员工
            <input
              type="search"
              placeholder="姓名、工号或部门"
              maxLength={80}
              value={q}
              onChange={(e) => {
                search(e.target.value)
                set({ ...b, employeeId: '' })
              }}
            />
          </label>
          <label>
            {transfer ? '新领用人' : '领用人'}
            <select required {...patch('employeeId')}>
              <option value="">{matches.length ? '请选择员工' : '没有匹配的员工'}</option>
              {matches.map((e) => (
                <option key={e.id} value={e.id}>
                  {name(e)}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      {assign && !transfer && (
        <label>
          发放方式
          <select {...patch('status')}>
            <option value="领用中">已交付 · 登记发放</option>
            <option value="待发放">先预留 · 待发放</option>
          </select>
        </label>
      )}
      {showDue && (
        <label>
          归还期限
          <input type="date" {...patch('due')} min={adjust && r.due < d.today ? r.due : d.today} required />
        </label>
      )}
      {showLocation && (
        <label className={assign && !transfer ? 'wide' : ''}>
          {['return', 'cancel'].includes(mode) ? '入库地点' : '存放地点'}
          <input {...patch('location')} required maxLength={80} placeholder="例如 行政仓 A 区" />
        </label>
      )}
      {assign && (
        <label className="wide">
          规格与领用说明（领用人可见）
          <textarea
            {...patch('detail')}
            rows={2}
            maxLength={2000}
            placeholder="可填写配件、外观和使用注意事项"
          />
        </label>
      )}
      {!['receive', 'remind'].includes(mode) && (
        <label className="wide">
          办理说明（仅管理员可见{noteRequired ? '，必填' : ''}）
          <textarea
            {...patch('note')}
            rows={2}
            maxLength={500}
            required={noteRequired}
            placeholder={noteRequired ? '填写核实依据或办理原因' : '内部备注，可不填'}
          />
        </label>
      )}
      {ackText[mode] && (
        <label className="wide as-confirm">
          <input type="checkbox" checked={confirmed} onChange={(e) => check(e.target.checked)} required />
          {ackText[mode]}
        </label>
      )}
    </Modal>
  )
}
function Reminders({ modal, close, refresh, notify, api }) {
  const { filters } = modal.row
  const request = useRemote('assets/reminders?' + new URLSearchParams(filters))
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [stale, setStale] = useState(false)
  const [confirmed, check] = useState(false)
  const plan = request.result
  async function save() {
    if (!plan?.count || !confirmed || busy || stale) return
    setBusy(true)
    try {
      const sent = await api('assets/reminders', { filters, token: plan.token, confirmed })
      close()
      try {
        await refresh()
        notify('已向 ' + sent.people + ' 人发送 ' + sent.count + ' 条提醒')
      } catch {
        notify('提醒已发送，请刷新查看结果')
      }
    } catch (e) {
      fail(e.message)
      if (e.status === 409) setStale(true)
    } finally {
      setBusy(false)
    }
  }
  const again = () => {
    check(false)
    setStale(false)
    fail('')
    request.retry()
  }
  return (
    <Modal
      title="批量提醒"
      className="as-dialog"
      close={close}
      error={error}
      busy={busy}
      onSubmit={save}
      actions={
        stale ? (
          <button className="act primary" type="button" onClick={again}>
            重新核对
          </button>
        ) : (
          <button className="act primary" disabled={busy || !plan?.count || !confirmed}>
            {busy ? '发送中…' : '发送 ' + (plan?.count || 0) + ' 条提醒'}
          </button>
        )
      }
    >
      <div className="wide">
        <RemoteStatus request={request}>
          {plan && (
            <>
              <div className="hint">
                当前筛选范围内{filters.focus === 'pending' ? '待签收' : '逾期未还'}资产共{' '}
                {plan.entries.length} 项。每项发送一条站内消息，同一领用单每天最多一次。
              </div>
              <h3 className="as-batch-title">
                提醒 {plan.people} 人 · 发送 {plan.count} 条 · 跳过 {plan.entries.length - plan.count} 条
              </h3>
              <WorkspaceTable
                rows={plan.entries}
                per={8}
                caption="提醒名单"
                cols={[
                  [
                    '资产',
                    'title',
                    (v, r) => (
                      <span className="as-stack">
                        <b>{v}</b>
                        <small>{r.assetNo || '旧台账'}</small>
                      </span>
                    ),
                  ],
                  [
                    '领用人',
                    'name',
                    (v, r) => (
                      <span className="as-stack">
                        {v}
                        <small>{r.code}</small>
                      </span>
                    ),
                  ],
                  ['归还期限', 'due'],
                  ['本次处理', (r) => (r.reason ? '跳过 · ' + r.reason : r.action)],
                ]}
              />
            </>
          )}
        </RemoteStatus>
      </div>
      {!!plan?.count && (
        <label className="wide as-confirm">
          <input type="checkbox" required checked={confirmed} onChange={(e) => check(e.target.checked)} />
          已核对全部分页中的提醒名单和跳过项
        </label>
      )}
    </Modal>
  )
}
// The service desk owns follow-up, reassignment and replies. A question must never
// mutate possession or act as a receipt, return or extension of the due date.
function AssetConcern({ item: r, close, api, notify, refresh, back }) {
  const [topic, select] = useState(r.confirmedAt ? '申请延期' : '未收到实物')
  const [message, write] = useState('')
  const [error, fail] = useState('')
  const [busy, wait] = useState(false)
  async function submit() {
    if (busy) return
    if (!message.trim()) {
      fail('请填写问题说明')
      return
    }
    wait(true)
    try {
      await api('service', {
        action: 'ticket',
        title: '资产核对 · ' + topic,
        message: ['资产编号 ' + (r.assetNo || '未编号'), '领用单 ' + r.id, message.trim()].join('\n'),
      })
      close()
      try {
        await refresh()
        notify('已提交，可在员工服务的“我的工单”跟进')
      } catch {
        notify('工单已提交，请刷新后查看')
      }
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title="反馈问题"
      className="as-dialog"
      close={close}
      onSubmit={submit}
      error={error}
      busy={busy}
      actions={
        <>
          <button className="act" type="button" disabled={busy} onClick={back}>
            返回详情
          </button>
          <button className="act primary" disabled={busy}>
            提交工单
          </button>
        </>
      }
    >
      <Identity r={r} />
      <p className="wide hint">提交后可在员工服务的“我的工单”跟进。反馈不会自动签收、归还或延长领用期限。</p>
      <label className="wide">
        问题类型
        <select value={topic} onChange={(e) => select(e.target.value)}>
          {!r.confirmedAt && <option>未收到实物</option>}
          <option>编号不符</option>
          <option>申请延期</option>
          <option>预约归还</option>
          <option>其他问题</option>
        </select>
      </label>
      <label className="wide">
        问题说明
        <textarea
          value={message}
          onChange={(e) => write(e.target.value)}
          rows={4}
          required
          maxLength={600}
          placeholder="请写明实际情况，工单会附上资产编号和领用单号。"
        />
      </label>
    </Modal>
  )
}
