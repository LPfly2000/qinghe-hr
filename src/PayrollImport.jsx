import React, { useState, useEffect, useRef } from 'react'
import { ArrowLeft, Download, FileSpreadsheet, Search, CheckCircle2, ChevronRight } from 'lucide-react'
import { useRemote } from './remote'
import { RemoteStatus } from './ui'
import { money, download } from './shared'
import { yuan, payAdditions, payDeductions } from '../shared/pay.js'
import { readPayrollSheet } from './payrollCsv'
import './payroll-import.css'

const path = 'payroll/import/'
const cash = (cents) => (cents == null ? '—' : money(yuan(cents)))
const delta = (cents) => (cents === 0 ? '无变化' : (cents > 0 ? '+' : '−') + cash(Math.abs(cents)))
const fields = { plus: '增发', minus: '扣减' }
function Items({ summary: s }) {
  return (
    <details className="pi-items">
      <summary>各项目金额合计（{s.items.length} 项）</summary>
      {s.items.map((item) => (
        <div key={item.label}>
          <span>
            {fields[item.side]} · {item.label}（{item.count} 人）
          </span>
          <span>
            {cash(item.before)} → <b>{cash(item.after)}</b>
          </span>
          <small>{delta(item.after - item.before)}</small>
        </div>
      ))}
      <p>每项只汇总本次写入人员在文件中填写的金额。未填的原项目保留在工资单中。</p>
    </details>
  )
}
function ReviewBatch({ id, revision, open }) {
  const request = useRemote(path + 'batch?id=' + id, revision)
  const batch = request.result
  return (
    <RemoteStatus request={request}>
      {batch && (
        <div className="pi-review">
          <p>
            以下为导入时的项目和金额，姓名、部门和状态按当前档案显示。只有仍可发布的 {batch.ready.length}{' '}
            份草稿会进入发布核对。
          </p>
          <Results preview={batch} review />
          {batch.ready.length > 0 && (
            <button
              className="act primary"
              onClick={() => open('payBatch', { ids: batch.ready, importId: id })}
            >
              核对发布 {batch.ready.length} 份
            </button>
          )}
        </div>
      )}
    </RemoteStatus>
  )
}
function History({ month, revision, open }) {
  const [selection, select] = useState('')

  const request = useRemote(month ? path + 'history?month=' + month : null, revision)
  if (!month) return null
  return (
    <section className="paper pi-panel">
      <h2>{month} 导入记录</h2>
      <RemoteStatus request={request}>
        {request.result?.history.length === 0 ? (
          <p>本月还没有提交过工资变量。</p>
        ) : (
          <>
            <p>最近 50 批，金额以提交时的草稿为准。后续更改请查看工资单内的变更记录。</p>
            {request.result?.history.map((x) => (
              <details className="pi-history" key={x.id}>
                <summary>
                  {x.createdAt}　{x.actor}　新增 {x.summary.created} · 更新 {x.summary.updated}　
                  <b>{cash(x.summary.total)}</b>
                </summary>
                <p>批次号 {x.id}</p>
                <p>{x.reason}</p>
                <button
                  className="act"
                  aria-expanded={selection === x.id}
                  onClick={() => select(selection === x.id ? '' : x.id)}
                >
                  {selection === x.id ? '收起明细' : '查看批次并复核'}
                </button>
                <Items summary={x.summary} />
                {selection === x.id && <ReviewBatch id={x.id} revision={revision} open={open} />}
              </details>
            ))}
          </>
        )}
      </RemoteStatus>
    </section>
  )
}
function Totals({ preview: { summary: s, priorMonth } }) {
  return (
    <section className="paper pi-panel">
      <h2>预计写入 {s.count} 份草稿</h2>
      <p>
        新增 {s.created} · 更新 {s.updated} · 不变 {s.unchanged} · 空白 {s.skipped} · 待核对 {s.warnings} ·
        错误 {s.errors}
      </p>
      {s.noReviewer > 0 && (
        <p className="pi-warning">
          {s.noReviewer}{' '}
          份草稿暂时没有合适的复核人。请先在“无复核人”筛选中核对，可拆分文件交由其他管理员制单。
        </p>
      )}
      {s.errors > 0 ? (
        <p className="pi-danger" role="alert">
          有 {s.errors} 行错误，整批暂不可提交。请更正文件后重新预检。
        </p>
      ) : (
        s.count === 0 && <p role="status">没有需要写入的项目，现有草稿保持不变。</p>
      )}
      {s.count > 0 && (
        <>
          <div className="pi-stats">
            {[
              ['基本工资', s.base],
              ['增发', s.bonus],
              ['扣减', s.deduction],
              ['预计实发', s.total],
            ].map(([label, n]) => (
              <span key={label}>
                {label}
                <b>{cash(n)}</b>
              </span>
            ))}
          </div>
          <p>
            以上仅统计拟写入的工资单。原草稿实发共 {cash(s.before)}，本次净变化 {delta(s.total - s.before)}
            ，含新增工资单。
          </p>
          <p>
            {s.compared ? (
              <>
                其中 {s.compared} 人可与 {priorMonth} 已发布工资比较，实发从 {cash(s.previous)} 变为{' '}
                {cash(s.comparable)}（{delta(s.comparable - s.previous)}）。
              </>
            ) : (
              '本次人员无上月已发布工资可供比较。'
            )}
          </p>
          <Items summary={s} />
        </>
      )}
    </section>
  )
}
function Changes({ row, review }) {
  const { before, after, previous, errors, warnings, changes } = row
  return (
    <details className="pi-detail">
      <summary>
        <span>
          <b>{row.name || '—'}</b>　{row.code || '无工号'}
          <small>
            第 {row.line} 行 · {row.department || '待核对'}
          </small>
        </span>
        <span className={'pi-state pi-' + row.status}>{row.status}</span>
        <span>
          {after ? (
            <>
              <b>{cash(after.total)}</b>
              <small>{review?'导入时预计实发':before ? '本月变化 ' + delta(after.total - before.total) : '预计实发'}</small>
            </>
          ) : row.status === '空白' ? (
            '跳过'
          ) : (
            '未计入'
          )}
        </span>
        <span>
          {review ? (
            <>{row.current?<><b>{cash(row.current.total)}</b><small>{row.status==='已发布'?'当前已发布':'当前草稿'}</small></>:<span>已作废</span>}</>
          ) : after && previous != null ? (
            <>
              {delta(after.total - previous)}
              <small>较上月已发布</small>
            </>
          ) : (
            '—'
          )}
        </span>
        <ChevronRight aria-hidden size={16} />
        {errors.length > 0 && <span className="pi-danger pi-full">{errors.join(' · ')}</span>}
        {warnings.length > 0 && <span className="pi-warning pi-full">{warnings.join(' · ')}</span>}
      </summary>
      {after ? (
        <div className="pi-impact">
          <p>
            {review&&'导入时 · '}基本工资 {cash(after.base)}　增发 {cash(after.bonus)}　扣减 {cash(after.deduction)}
          </p>
          <p>
            {review?'导入前实发':'本月原实发'} {cash(before?.total)}
            {!review && <>　上月已发布 {cash(previous)}</>}
          </p>
          {changes.map((c) => (
            <div key={c.label}>
              <span>
                {fields[c.side]} · {c.label}
              </span>
              <span>
                {cash(c.before)} → <b>{c.removed?'已移除':cash(c.after)}</b>
              </span>
            </div>
          ))}
          {row.retained?.map((c) => (
            <div key={c.label}>
              <span>
                {fields[c.side]} · {c.label}
              </span>
              <span>保留 {cash(c.amount)}</span>
            </div>
          ))}
        </div>
      ) : (
        <p>
          {errors.length
            ? '请修正原表对应数据行并重新预检。'
            : '未填写任何金额，不生成草稿，不更新已有项目。'}
        </p>
      )}
    </details>
  )
}
function Results({ preview: { results, summary }, month, review = false }) {
  const [filter, setFilter] = useState(summary?.errors ? '错误' : '全部')
  const [q, search] = useState(''),
    [page, setPage] = useState(1)
  const size = 20
  const rows = results.filter(
    (r) =>
      (filter === '全部' ||
        filter === r.status ||
        (filter === '待核对' && r.warnings.length) ||
        (filter === '替换金额' && r.replacing) ||
        (filter === '环比异常' && r.abnormal) ||
        (filter === '无复核人' && r.noReviewer)) &&
      [r.code, r.name, r.department].join(' ').toLowerCase().includes(q.trim().toLowerCase()),
  )
  function exportProblems() {
    const invalid = results.filter((r) => r.errors.length)
    download('工资变量错误-' + month, [
      ['数据行号', '工号', '错误说明'],
      ...invalid.map((r) => [r.line, r.code, r.errors.join('；')]),
    ])
  }
  return (
    <section className="paper pi-panel">
      <div className="pi-toolbar">
        <h2>逐行核对 · {rows.length} 行</h2>
        {summary?.errors > 0 && (
          <button className="act" onClick={exportProblems}>
            <Download />
            下载错误表
          </button>
        )}
      </div>
      <div className="tools">
        <label className="query">
          <Search />
          <input
            type="search"
            aria-label={review ? '检索批次明细' : '搜索工资变量'}
            placeholder="工号、姓名或部门"
            value={q}
            onChange={(e) => {
              search(e.target.value)
              setPage(1)
            }}
          />
        </label>
        <select
          value={filter}
          aria-label={review ? '批次状态筛选' : '预检结果筛选'}
          onChange={(e) => {
            setFilter(e.target.value)
            setPage(1)
          }}
        >
          {(review
            ? ['全部', '可发布', '已变更', '已发布', '已作废', '受限']
            : ['全部', '错误', '待核对', '替换金额', '环比异常', '无复核人', '新增', '更新', '不变', '空白']
          ).map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <span>展开查看项目变化。筛选不影响{review ? '发布' : '提交'}范围。</span>
      </div>
      {rows.slice((page - 1) * size, page * size).map((row) => (
        <Changes row={row} key={row.line} review={review} />
      ))}
      {!rows.length && <p>没有符合条件的行。</p>}
      {rows.length > size && (
        <div className="pi-pages">
          <button className="act" disabled={page === 1} onClick={() => setPage(page - 1)}>
            上一页
          </button>
          <span>
            {page} / {Math.ceil(rows.length / size)}
          </span>
          <button className="act" disabled={page * size >= rows.length} onClick={() => setPage(page + 1)}>
            下一页
          </button>
        </div>
      )}
    </section>
  )
}
function Commit({ preview, busy, submit, locked }) {
  const [reason, setReason] = useState('')
  const [replace, setReplace] = useState(false),
    [acknowledge, setAcknowledge] = useState(false)
  const [expired, setExpired] = useState(false)
  useEffect(() => {
    const timer = setTimeout(() => setExpired(true), Math.max(0, preview.expires - Date.now()))
    return () => clearTimeout(timer)
  }, [preview.expires])
  const { summary: s } = preview
  return (
    <form
      className="paper pi-panel pi-submit"
      onSubmit={(event) => {
        event.preventDefault()
        submit({ reason, replace, acknowledge })
      }}
    >
      <h2>确认整批写入</h2>
      <p>
        {preview.dualPay
          ? '已开启双人核薪，由另一名管理员复核发布。'
          : '导入后请在工资草稿中完成复核与发布。'}
        本次不会通知员工或发起转账。
      </p>
      <label>
        核对说明
        <textarea
          required
          rows={2}
          value={reason}
          disabled={busy}
          maxLength={240}
          placeholder="请简述数据来源及差异核实情况"
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      {s.replacements > 0 && (
        <label className="pay-check pi-warning">
          <input
            type="checkbox"
            checked={replace}
            disabled={busy}
            onChange={(e) => setReplace(e.target.checked)}
          />
          同意替换 {s.replacements} 份草稿中已导入的项目金额
        </label>
      )}
      <label className="pay-check">
        <input
          type="checkbox"
          checked={acknowledge}
          disabled={busy}
          required
          onChange={(e) => setAcknowledge(e.target.checked)}
        />
        已核对全部 {s.count} 份草稿的人员、金额和提示
      </label>
      <div className="pi-toolbar">
        <button
          className="act primary"
          disabled={
            locked || busy || expired || !reason.trim() || !acknowledge || (!!s.replacements && !replace)
          }
        >
          {busy ? '处理中…' : '提交 ' + s.count + ' 份草稿'}
        </button>
        <span className={expired ? 'pi-danger' : ''}>
          {expired ? '预检过期，请重新预检' : '预检有效期 10 分钟'}
        </span>
      </div>
    </form>
  )
}
export default function PayrollImport({ data: d, current, api, back, go, notify, refresh, open }) {
  const [month, setMonth] = useState(current),
    [department, choose] = useState('')
  const [file, setFile] = useState(null),
    [encoding, encode] = useState('utf-8')
  const [busy, wait] = useState(false),
    [error, report] = useState('')
  const [preview, show] = useState(null),
    [receipt, save] = useState(null)
  const [revision, reload] = useState(0)
  const [stale, setStale] = useState(false)
  const input = useRef()
  const locked = d.lockedMonths.includes(month)
  const valid = /^(19|20|21)\d\d-(0[1-9]|1[012])$/.test(month)
  useEffect(() => {
    window.scrollTo(0, 0)
  }, [])
  function clear(clearFile = false) {
    show(null)
    report('')
    save(null)
    setStale(false)
    if (clearFile) {
      setFile(null)
      if (input.current) input.current.value = ''
    }
  }
  async function act(fn) {
    if (busy) return
    wait(true)
    report('')
    try {
      await fn()
    } catch (e) {
      report(e.message)
    } finally {
      wait(false)
    }
  }
  async function template() {
    const { sheet, skipped } = await api(path + 'template', { month, department })
    download('工资变量-' + month, sheet)
    notify('模板含 ' + (sheet.length - 1) + ' 人，已排除 ' + skipped + ' 份受保护工资单')
  }
  async function prepare() {
    clear()
    const sheet = await readPayrollSheet(file, encoding)
    const check = await api(path + 'preview', { month, sheet })
    show({ ...check, sheet })
  }
  async function submit(values) {
    await act(async () => {
      let out
      try {
        out = await api(path + 'commit', { month, sheet: preview.sheet, token: preview.token, ...values })
      } catch (e) {
        if (e.status === 409) setStale(true)
        throw e
      }
      clear(true)
      save(out)
      reload((n) => n + 1)
      window.scrollTo(0, 0)
      try {
        await refresh()
      } catch {
        notify('导入已提交，请刷新查看草稿')
      }
    })
  }
  const issue = error && (
    <div className="pi-error" role="alert">
      {error}
    </div>
  )
  return (
    <section className="work pi">
      <div className="workhead">
        <div>
          <h1>导入工资变量</h1>
          <p>按工号和工资月份导入已核定的金额。仅保存草稿，不自动计税或折算入离职工资。</p>
        </div>
        <button className="act" disabled={busy} onClick={back}>
          <ArrowLeft />
          返回薪酬管理
        </button>
      </div>
      {receipt && (
        <section className="paper pi-panel pi-done" role="status">
          <h2>
            <CheckCircle2 size={18} />
            {receipt.replayed ? '本批次已提交，未重复写入' : '草稿已保存'}
          </h2>
          <p>
            {month} · 新增 {receipt.summary.created} 份，更新 {receipt.summary.updated} 份，预计实发{' '}
            {cash(receipt.summary.total)}。
          </p>
          <p>批次号 {receipt.id}</p>
          <button className="act primary" onClick={() => go('薪酬管理', { range: month, status: '草稿' })}>
            查看本月草稿
          </button>
        </section>
      )}
      <section className="paper pi-panel">
        <div className="pi-tray">
          <div>
            <h2>工资月份与名单</h2>
            <div className="pi-fields">
              <label>
                工资月份
                <input
                  type="month"
                  min="1900-01"
                  max="2199-12"
                  value={month}
                  disabled={busy}
                  onChange={(e) => {
                    setMonth(e.target.value)
                    clear(true)
                  }}
                />
              </label>
              <label>
                模板部门
                <select
                  aria-label="模板部门"
                  value={department}
                  disabled={busy}
                  onChange={(e) => choose(e.target.value)}
                >
                  <option value="">全部部门</option>
                  {d.departments.map((x) => (
                    <option key={x.id}>{x.name}</option>
                  ))}
                </select>
              </label>
            </div>
            <p>部门仅筛选下载名单。模板已排除人工维护、已发布、已作废及来源不明的工资单。</p>
            <button className="act" disabled={busy || locked || !valid} onClick={() => act(template)}>
              <Download />
              下载逐人模板
            </button>
          </div>
          <div>
            <h2>上传 CSV 文件</h2>
            <div className="pi-fields pi-file">
              <label>
                工资变量文件
                <input
                  ref={input}
                  type="file"
                  accept=".csv,.txt,.tsv"
                  disabled={busy || locked || !valid}
                  onChange={(e) => {
                    setFile(e.target.files[0])
                    clear()
                  }}
                />
              </label>
              <label>
                文件编码
                <select
                  aria-label="文件编码"
                  value={encoding}
                  disabled={busy}
                  onChange={(e) => {
                    encode(e.target.value)
                    clear()
                  }}
                >
                  <option value="utf-8">UTF-8</option>
                  <option value="gb18030">GB18030</option>
                </select>
              </label>
            </div>
            <p>金额单位为元，最多两位小数。空白保留，0 清零，同一项目按填写金额替换，不累加。</p>
            <button
              className="act primary"
              disabled={busy || !file || locked || !valid}
              onClick={() => act(prepare)}
            >
              <FileSpreadsheet />
              {preview ? '重新预检' : '开始预检'}
            </button>
          </div>
        </div>
        {locked && (
          <p className="pi-danger" role="alert">
            该月份已锁定，不能导入。请在月结管理中核对。
          </p>
        )}
        <details className="pi-guide">
          <summary>文件格式与自定义工资项目</summary>
          <p>
            支持逗号或制表符分隔的文本，最大 1 MB，每次 1 至 500 人，最多 40
            个项目。工号须按文本保留前导零；工资月份格式为 YYYY-MM。姓名、部门可选，填写时须与档案一致。
          </p>
          <p>
            增发列可用 {payAdditions.join('、')}。扣减列可用 {payDeductions.join('、')}
            。实扣个税对应个人所得税。
          </p>
          <p>
            自定义列如“增发:夜班津贴”“扣减:住宿费”。只填非负数字，不加货币符号和千位逗号。请勿重复填写同一费用。
          </p>
          <p>
            无草稿时优先取月末已登记工资标准，缺失时参考现档；有可更新草稿时保留其基本工资。仅能更新系统批量生成或本入口导入后未手工改动的草稿。双人核薪时仅允许原制单人更新。
          </p>
        </details>
      </section>
      {!preview && issue}
      {preview && (
        <>
          <Totals preview={preview} />
          <Results preview={preview} month={month} />
          {preview.token && <Commit preview={preview} busy={busy} submit={submit} locked={locked || stale} />}
          {issue}
        </>
      )}
      <History key={month} month={valid ? month : ''} revision={revision + '-' + d.revision} open={open} />
    </section>
  )
}
