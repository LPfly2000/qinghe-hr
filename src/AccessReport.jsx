import React, { useState } from 'react'
import { ArrowLeft, Download, RefreshCw } from 'lucide-react'
import { Modal, RemoteStatus } from './ui'
import { WorkspaceTable, exportRows, Tag } from './Table'
import { useRemote } from './remote'
import { roles, addDays } from './shared'
import './access-report.css'
const who = (r) => [r.actorName, r.actor].filter(Boolean).join(' · ')
const columns = [
  ['最近读取', 'lastAt'],
  ['读取账号', who],
  ['角色', (r) => roles[r.role]],
  ['来源', 'channel'],
  ['接口凭据', 'origin'],
  ['资料类型', 'topic'],
  ['涉及月份', 'period'],
  ['首次读取', 'firstAt'],
  ['覆盖人数', 'people'],
  ['请求次数', 'hits'],
  ['累计记录数', 'records'],
]
function Roster({ row, close }) {
  const [page, setPage] = useState(1)
  const req = useRemote('access-report/people?' + new URLSearchParams({ id: row.id, page, pageSize: 10 }))
  const r = req.result
  return (
    <Modal title="涉及员工" className="ar-roster" close={close}>
      <div className="wide">
        <div className="ar-context">
          <strong>
            {row.topic} · {row.channel} · {row.people} 人
          </strong>
          <span>
            {who(row)} · {roles[row.role]} {row.origin}
          </span>
          <span>
            首次 {row.firstAt}　最近 {r?.lastAt || row.lastAt}
          </span>
          <span>共 {r?.hits || row.hits} 次请求，工号、姓名和部门按当前档案显示。</span>
        </div>
        <RemoteStatus request={req}>
          {r && (
            <WorkspaceTable
              rows={r.items}
              cols={[
                ['工号', (p) => p.code || p.id],
                ['姓名', 'name'],
                ['部门', 'department'],
              ]}
              caption="本组请求涉及的员工"
              pagination={{ page, pageSize: r.pageSize, total: r.total, setPage }}
            />
          )}
        </RemoteStatus>
      </div>
    </Modal>
  )
}
export default function AccessReport({ d, api, notify, back }) {
  const base = {
    start: addDays(d.today, -6),
    end: d.today,
    actor: '',
    employeeId: '',
    channel: '',
    topic: '',
  }
  const [filters, setFilters] = useState(base),
    [page, setPage] = useState(1),
    [view, show] = useState(null),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  const { start, end, actor, topic } = filters
  const valid = start && end && end >= start && end <= addDays(start, 92)
  const request = useRemote(
    valid ? 'access-report?' + new URLSearchParams({ ...filters, page, pageSize: 15 }) : null,
    d.revision,
    actor ? 150 : 0,
  )
  const r = request.result,
    s = r?.summary
  const change = (values) => {
    setFilters({ ...filters, ...values })
    setPage(1)
    fail('')
  }
  async function download() {
    wait(true)
    fail('')
    try {
      const { items } = await api('access-report/export', { ...filters, token: r.token })
      exportRows('访问核查_' + start + '_' + end, items, columns)
      notify('已导出 ' + items.length + ' 条汇总，文件中不含被查员工名单')
    } catch (e) {
      fail(e.message)
      request.retry()
    } finally {
      wait(false)
    }
  }
  const control = (key) => ({ value: filters[key], onChange: (e) => change({ [key]: e.target.value }) })
  return (
    <section className="work ar-work">
      <div className="workhead">
        <div>
          <h1>访问核查</h1>
          <p>核对哪些账号收到了涉及某位员工的资料，默认近 7 天，单次最多查 93 天。</p>
        </div>
        <div className="ar-actions">
          <button className="act" onClick={back}>
            <ArrowLeft />
            操作日志
          </button>
          <button
            className="act"
            disabled={!valid || request.loading}
            onClick={() => {
              fail('')
              request.retry()
            }}
          >
            <RefreshCw />
            刷新
          </button>
          <button className="act primary" disabled={busy || !s?.total || s.total > 5000} onClick={download}>
            <Download />
            导出汇总
          </button>
        </div>
      </div>
      <div className="paper">
        <div className="ar-filters">
          <label>
            涉及员工
            <select {...control('employeeId')}>
              <option value="">全部员工</option>
              {d.employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.code} · {e.name} · {e.department}
                </option>
              ))}
            </select>
          </label>
          <label>
            读取方
            <input type="search" placeholder="账号、姓名或接口名" maxLength={80} {...control('actor')} />
          </label>
          <label>
            访问来源
            <select {...control('channel')}>
              <option value="">全部来源</option>
              {['页面', '接口', '导出'].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label>
            资料类型
            <select {...control('topic')}>
              <option value="">全部类型</option>
              {[...new Set([...(r?.topics || []), topic].filter(Boolean))].map((x) => (
                <option key={x}>{x}</option>
              ))}
            </select>
          </label>
          <label>
            起始日期
            <input type="date" {...control('start')} />
          </label>
          <label>
            截至日期
            <input type="date" {...control('end')} />
          </label>
          <button className="link" onClick={() => change(base)}>
            重置
          </button>
        </div>
        {!valid && (
          <p className="empty" role="alert">
            请选择连续 1 至 93 天，结束日期不能早于开始日期。
          </p>
        )}
        {error && (
          <p role="alert" className="ar-alert">
            {error}
          </p>
        )}
        {valid && (
          <RemoteStatus request={request}>
            {s && (
              <>
                <div className="ar-stat" role="status">
                  <span>
                    读取账号 <b>{s.readers}</b>
                  </span>
                  <span>
                    请求 <b>{s.hits}</b> 次
                  </span>
                  <span>
                    其中导出 <b>{s.downloads}</b> 次
                  </span>
                  <span>
                    汇总 <b>{s.total}</b> 条
                  </span>
                </div>
                {s.total > 5000 && <p className="ar-alert">导出上限为 5000 条，请先缩小范围。</p>}
                <WorkspaceTable
                  caption="访问核查结果"
                  rows={r.items}
                  empty="当前范围没有匹配的读取记录"
                  cols={[
                    ['最近读取', 'lastAt'],
                    [
                      '读取方',
                      who,
                      (v, row) => (
                        <span className="ar-twoline">
                          {v}
                          <small>
                            {roles[row.role]} {row.origin}
                          </small>
                        </span>
                      ),
                    ],
                    ['来源', 'channel', (v) => <Tag>{v}</Tag>],
                    [
                      '资料类型',
                      'topic',
                      (v, row) => (
                        <span className="ar-twoline">
                          {v}
                          {row.period && <small>{row.period}</small>}
                        </span>
                      ),
                    ],
                    ['覆盖人数', 'people'],
                    ['请求次数', 'hits'],
                  ]}
                  action={(row) => (
                    <button className="link" onClick={() => show(row)}>
                      查名单
                    </button>
                  )}
                  pagination={{
                    page,
                    pageSize: r.pageSize,
                    total: s.total,
                    setPage: (n) => {
                      setPage(n)
                      window.scrollTo(0, 0)
                    },
                  }}
                />
              </>
            )}
          </RemoteStatus>
        )}
      </div>
      <div className="ar-explain">
        <strong>怎样理解这份记录</strong>
        <p>
          同一天内，相同账号、角色、来源、资料类型、期间和员工范围的请求合并统计。自动刷新也可能产生记录。返回了资料，无法证明有人逐条阅读或保存了文件。
        </p>
        <details>
          <summary>查看覆盖范围和导出说明</summary>
          <p>
            记录启用后主管及管理员获准访问的档案、薪酬、绩效和人事材料主要页面，档案、工资和人事材料导出，以及个人相关开放接口的分页读取和增量更新。员工自查页面、其他报表、事件订阅、同步删除项和失败请求不在此范围内。只筛一名员工时，同组其他人员仍计入覆盖人数。导出当前筛选范围的全部汇总，不含员工明细。
          </p>
        </details>
      </div>
      {view && <Roster row={view} close={() => show(null)} />}
    </section>
  )
}
