import React, { useState } from 'react'
import { ArrowLeft, Download, RefreshCw, ShieldCheck } from 'lucide-react'
import { useRemote } from './remote'
import { Modal, RemoteStatus } from './ui'
import { WorkspaceTable, Tag, exportRows } from './Table'
import { roles } from './shared'
import { accessSummary } from './home/AccountAccess'
import './account-review.css'
const states = ['未核对', '待整改', '范围变化', '已到期', '已核对', '不可登录']
const csv = [
  ['登录名', 'username'],
  ['工号', 'code'],
  ['姓名', 'name'],
  ['部门', 'department'],
  ['角色', (r) => roles[r.role]],
  ['可登录', (r) => (r.active ? '是' : '否')],
  ['基础档案人数', 'people'],
  ['关联密钥', 'keyCount'],
  ['核对提示', (r) => r.risks.join('、')],
  ['最近密码登录', 'lastLogin'],
  ['核对状态', 'status'],
  ['上次核对人', 'reviewer'],
  ['上次核对时间', 'reviewedAt'],
  ['复查日期', 'expires'],
]
const human = (r) => r.name + ' · ' + r.code
function Detail({ name, close, d, api, notify, refresh, go, open }) {
  const req = useRemote('account-review/item?username=' + encodeURIComponent(name))
  const r = req.result
  const [reason, explain] = useState(''),
    [result, pick] = useState(''),
    [days, setDays] = useState(90),
    [ok, tick] = useState(false)
  const [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [query, search] = useState('')
  const mine = d.user.username === name
  const change = r?.active && !mine
  function reset() {
    tick(false)
    explain('')
    pick('')
    fail('')
    req.retry()
  }
  async function save() {
    wait(true)
    try {
      await api('account-review', { username: name, token: r.token, reason, result, days, confirmed: ok })
      close()
      refresh()
      notify('已登记核对意见，账号权限保持原状')
    } catch (e) {
      fail(e.message)
      tick(false)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title="核对账号权限"
      className="az-dialog"
      close={close}
      busy={busy}
      error={error}
      actions={
        change && (
          <button
            type="button"
            className="act primary"
            disabled={!ok || !result || !reason.trim() || busy || !!error}
            onClick={save}
          >
            登记结果
          </button>
        )
      }
    >
      <div className="wide">
        <RemoteStatus request={req}>
          {r && (
            <div className="az-layout">
              <div className="az-pair">
                <strong>
                  {human(r)} · {r.username}
                </strong>
                <Tag>{r.status}</Tag>
              </div>
              <div>
                {r.department} · {roles[r.role]} · {r.active ? accessSummary(r.role) : '当前不可登录'}
                <br />
                最近密码登录　{r.lastLogin || '暂无记录'}
              </div>
              {r.risks.length > 0 && <div className="az-focus">{r.risks.join('　·　')}</div>}
              {r.active && (
                <>
                  <details>
                    <summary>基础档案范围 · {r.people} 人</summary>
                    <p>含范围内的离职和待入职档案。单项权限由具体业务进一步收窄。</p>
                    <input
                      type="search"
                      placeholder="查工号、姓名、部门"
                      aria-label="查权限覆盖人员"
                      value={query}
                      onChange={(e) => search(e.target.value)}
                    />
                    <WorkspaceTable
                      caption="基础档案可见名单"
                      per={6}
                      rows={r.roster.filter((x) =>
                        (human(x) + x.department).toLowerCase().includes(query.trim().toLowerCase()),
                      )}
                      cols={[
                        ['工号', 'code'],
                        ['姓名', 'name'],
                        ['部门', 'department'],
                      ]}
                    />
                  </details>
                  <details>
                    <summary>
                      业务应用 · {r.catalog.length} 个，扩展字段 · {r.fields.length} 项
                    </summary>
                    <p>
                      这里只列开放目录和字段范围，明细仍受具体业务、本人回避与审批节点控制。归档应用未列入。
                    </p>
                    <ul>
                      {r.catalog.map((x) => (
                        <li key={x.id}>
                          {x.name} ·{' '}
                          {x.manage
                            ? r.role === 'admin'
                              ? '全公司管理'
                              : '部门管理'
                            : x.access === 'service'
                              ? '本人申请'
                              : '本人查看'}
                        </li>
                      ))}
                    </ul>
                    {!!r.fields.length && (
                      <>
                        <strong>可见扩展字段</strong>
                        <ul>
                          {r.fields.map((f) => (
                            <li key={f.id}>
                              {f.section} / {f.label} ·{' '}
                              {r.role === 'admin'
                                ? '全公司'
                                : r.role === 'manager' && f.visibility === 'department'
                                  ? '同部门'
                                  : '本人'}
                            </li>
                          ))}
                        </ul>
                      </>
                    )}
                  </details>
                </>
              )}
              <details>
                <summary>未到期且未撤销的密钥 · {r.keyCount} 枚</summary>
                <p>可能因角色或调岗受限。请到开放接口查看实际权限与撤销选项。</p>
                {r.keys.map((k) => (
                  <p key={k.prefix}>
                    {k.name} · {k.prefix} · 至 {k.expires}
                    <br />
                    {k.scopes.join('、')}
                  </p>
                ))}
                {!!r.keyCount && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      close()
                      go('开放接口', { username: name })
                    }}
                  >
                    核查此账号密钥
                  </button>
                )}
              </details>
              {!!r.history.length && (
                <details>
                  <summary>
                    上次由 {r.reviewer} 核对 · {r.reviewedAt?.slice(0, 10)}
                  </summary>
                  {r.history.map((h, i) => (
                    <p key={i}>
                      <strong>
                        {h.result} · {h.actor}
                      </strong>
                      　{h.createdAt}
                      <br />
                      {roles[h.role]} · {h.department} · {h.people} 人 · {h.keyCount} 枚密钥
                      <br />
                      {h.reason}　复查日 {h.expires}
                    </p>
                  ))}
                  <p>仅列最近 10 次核对。</p>
                </details>
              )}
              {change ? (
                <>
                  <div className="az-pair az-choices">
                    <label>
                      核对结果
                      <select
                        value={result}
                        onChange={(e) => {
                          pick(e.target.value)
                          tick(false)
                        }}
                      >
                        <option value="">请选择</option>
                        <option>已核对</option>
                        <option>待整改</option>
                      </select>
                    </label>
                    <label>
                      下次复查
                      <select value={days} onChange={(e) => setDays(Number(e.target.value))}>
                        {[30, 90, 180, 365].map((n) => (
                          <option key={n} value={n}>
                            {n} 天后
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>
                  <label>
                    核对说明
                    <textarea
                      rows={3}
                      maxLength={300}
                      value={reason}
                      onChange={(e) => explain(e.target.value)}
                      placeholder="填写授权理由或整改负责人，勿粘贴密钥及个人资料"
                    />
                  </label>
                  <label className="az-check">
                    <input type="checkbox" checked={ok} onChange={(e) => tick(e.target.checked)} />
                    已核实岗位需要和访问范围
                  </label>
                  <div className="az-note">登记不会修改权限。需调整时，请另行管理账号或撤销密钥。</div>
                </>
              ) : (
                <div className="az-note">
                  {mine ? '本人权限须由其他管理员独立核对。' : '当前不可登录，仅供核查历史。'}
                </div>
              )}
              {error && (
                <button className="link" type="button" onClick={reset}>
                  重新读取并核对
                </button>
              )}
              {!mine && (
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    const account = d.accounts.find((x) => x.username === name)
                    if (!account || account.version !== r.version) {
                      fail('账号已更新，请重新打开账号管理')
                      return
                    }
                    close()
                    open('account', account)
                  }}
                >
                  转到账号管理
                </button>
              )}
            </div>
          )}
        </RemoteStatus>
      </div>
    </Modal>
  )
}
export default function AccountReview({ data: d, open, api, notify, go, back }) {
  const [role, select] = useState(''),
    [status, setStatus] = useState(''),
    [q, search] = useState(''),
    [name, view] = useState(''),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  const req = useRemote('account-review', d.revision)
  const r = req.result,
    all = r?.items || []
  const rows = all.filter(
    (x) =>
      (!role || role === x.role) &&
      (!status ||
        (status === '需核对'
          ? x.active && x.status !== '已核对'
          : status === '有关联密钥'
            ? x.keyCount > 0
            : status === x.status)) &&
      [x.name, x.code, x.username, x.department].join(' ').toLowerCase().includes(q.trim().toLowerCase()),
  )
  async function download() {
    wait(true)
    fail('')
    try {
      const { items } = await api('account-review/export', {
        stamp: r.stamp,
        names: rows.map((x) => x.username),
      })
      exportRows('账号权限核对_' + r.date, items, csv)
      notify('已导出 ' + items.length + ' 个账号的核对清单')
    } catch (e) {
      fail(e.message)
      req.retry()
    } finally {
      wait(false)
    }
  }
  return (
    <section className="work az-review">
      <div className="workhead">
        <div>
          <h1>权限核对</h1>
          <p>逐个检查账号可见的基础档案、业务应用和密钥，记录独立复核意见。</p>
        </div>
        <div className="buttons">
          <button className="act" onClick={back}>
            <ArrowLeft />
            账号管理
          </button>
          <button
            className="act"
            disabled={req.loading}
            onClick={() => {
              fail('')
              req.retry()
            }}
          >
            <RefreshCw />
            刷新
          </button>
          <button className="act primary" disabled={!rows.length || busy} onClick={download}>
            <Download />
            导出清单
          </button>
        </div>
      </div>
      {error && (
        <div className="az-focus" role="alert">
          {error}
        </div>
      )}
      <RemoteStatus request={req}>
        {r && (
          <>
            <div className="metricrow az-metric">
              {[
                ['需核对', all.filter((x) => x.active && x.status !== '已核对').length],
                ['待整改', all.filter((x) => x.status === '待整改').length],
                ['范围变化', all.filter((x) => x.status === '范围变化').length],
                ['有关联密钥', all.filter((x) => x.keyCount > 0).length],
              ].map(([k, count]) => (
                <button
                  key={k}
                  className={status === k ? 'chosen' : ''}
                  aria-pressed={status === k}
                  onClick={() => {
                    search('')
                    select('')
                    setStatus(status === k ? '' : k)
                  }}
                >
                  {k}
                  <b>{count}</b>
                </button>
              ))}
            </div>
            <div className="paper">
              <div className="tools">
                <input
                  type="search"
                  aria-label="查账号或部门"
                  placeholder="姓名、工号、账号或部门"
                  value={q}
                  onChange={(e) => search(e.target.value)}
                />
                <select aria-label="核对角色" value={role} onChange={(e) => select(e.target.value)}>
                  <option value="">全部角色</option>
                  {Object.entries(roles).map(([k, label]) => (
                    <option key={k} value={k}>
                      {label}
                    </option>
                  ))}
                </select>
                <select aria-label="核对状态" value={status} onChange={(e) => setStatus(e.target.value)}>
                  <option value="">全部状态</option>
                  {['需核对', '有关联密钥', ...states].map((x) => (
                    <option key={x}>{x}</option>
                  ))}
                </select>
                <button
                  className="link"
                  onClick={() => {
                    select('')
                    search('')
                    setStatus('')
                  }}
                >
                  重置
                </button>
              </div>
              <WorkspaceTable
                caption="账号权限核对清单"
                rows={rows}
                cols={[
                  [
                    '账号',
                    human,
                    (v, x) => (
                      <span className="az-cell">
                        {v}
                        <small>
                          {x.username} · {x.department}
                        </small>
                      </span>
                    ),
                  ],
                  ['角色', (x) => roles[x.role]],
                  ['基础档案', (x) => x.people + ' 人'],
                  ['关联密钥', 'keyCount'],
                  ['留意事项', (x) => x.risks.join('、') || '—', (x) => <span className="az-cell">{x}</span>],
                  [
                    '核对状态',
                    'status',
                    (v, x) => (
                      <span className="az-cell">
                        <Tag>{v}</Tag>
                        {x.expires && <small>复查 {x.expires}</small>}
                      </span>
                    ),
                  ],
                ]}
                action={(x) => (
                  <button className="link" onClick={() => view(x.username)}>
                    {x.active && x.employeeId !== d.user.employeeId ? '核对' : '查看'}
                  </button>
                )}
              />
            </div>
            <div className="az-explain">
              <ShieldCheck size={18} />
              <div>
                核对结果只记录当时的授权。账号、部门、基础档案名单、字段和应用可见范围或关联密钥变化后，请重新核对。到期不会自动收回权限。最近密码登录只反映已有登录日志。
              </div>
            </div>
          </>
        )}
      </RemoteStatus>
      {name && <Detail {...{ name, d, api, notify, go, open }} refresh={req.retry} close={() => view('')} />}
    </section>
  )
}
