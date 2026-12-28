import React from 'react'
import { Bell, Check, ChevronRight, RefreshCw, Send } from 'lucide-react'
import { stamp } from '../mobile/Attendance'

export function IssueList({ turn, chosen, choose, query, preview, begin, locked }) {
  const { result: r } = turn
  const { stats, items, page, pageSize, total } = r
  const eligible = items.filter((x) => x.canNotify)
  const priority = (row) =>
    row.canNotify || row.canApply || row.pending.some((x) => x.canDecide) ? 0 : row.pending.length ? 1 : 2
  const visible = [...items].sort((a, b) => priority(a) - priority(b))
  function mark(id) {
    choose((last) => (last.includes(id) ? last.filter((x) => x !== id) : [...last, id]))
  }
  const all = eligible.length && eligible.every((i) => chosen.includes(i.id))
  const change = (patch) => query({ ...turn.query, ...patch })
  return (
    <div className="qda-results">
      {total > 0 && (
        <>
          <div className="qda-overview">
            <span>
              缺卡 <b>{stats.missing}</b>
            </span>
            <span>
              迟到 <b>{stats.late}</b>
            </span>
            <span>
              早退 <b>{stats.early}</b>
            </span>
            <span>
              待批补卡 <b>{stats.pending}</b>
            </span>
          </div>
          <p className="qda-fine">
            同条记录可能有多项异常。{stats.eligible ? '共有 ' + stats.eligible + ' 条可提醒。' : ''}
          </p>
        </>
      )}
      {!!eligible.length && (
        <div className="qda-select">
          <label>
            <input
              type="checkbox"
              checked={!!all}
              onChange={() => choose(all ? [] : eligible.map((x) => x.id))}
            />
            本页可提醒 {eligible.length} 条
          </label>
          <button
            type="button"
            className="qda-primary"
            disabled={locked || !chosen.length}
            onClick={() => preview(items.filter((r) => chosen.includes(r.id)))}
          >
            <Bell size={15} />
            预览提醒{chosen.length ? ' (' + chosen.length + ')' : ''}
          </button>
        </div>
      )}
      {visible.map((row) => (
        <article key={row.id} className="qda-case">
          <header>
            {row.canNotify && (
              <input
                type="checkbox"
                checked={chosen.includes(row.id)}
                aria-label={'选择' + row.name + ' ' + row.date}
                onChange={() => mark(row.id)}
              />
            )}
            <strong>{row.name}</strong>
            <span>{row.code}</span>
            <b>{row.flags.join('、')}</b>
          </header>
          <p>
            {row.date} · {row.department} · {row.shift.name}
          </p>
          <div className="qda-record">
            <span>
              上班 <b>{stamp(row, 'in')}</b>
            </span>
            <span>
              下班 <b>{stamp(row, 'out')}</b>
            </span>
          </div>
          {row.pending.map((item) => (
            <button
              className="qda-link"
              type="button"
              key={item.id}
              disabled={locked}
              onClick={() => begin('request', { id: item.id })}
            >
              {item.canDecide ? '审核补卡申请' : '查看补卡进度'}
              <ChevronRight size={15} />
            </button>
          ))}
          {row.canApply ? (
            <button
              className="qda-link"
              type="button"
              disabled={locked}
              onClick={() => begin('correction', { startDate: row.date })}
            >
              申请补卡 <ChevronRight size={15} />
            </button>
          ) : row.canNotify ? (
            <button type="button" disabled={locked} className="qda-link" onClick={() => preview([row])}>
              提醒本人核对 <ChevronRight size={15} />
            </button>
          ) : (
            !row.pending.length && (
              <small>{row.sentAt ? '已提醒 · ' + row.sentAt.slice(0, 16) : row.blockedReason}</small>
            )
          )}
        </article>
      ))}
      <div className="qda-pages">
        {(page > 1 || total > pageSize) && (
          <>
            <button disabled={locked || page === 1} onClick={() => change({ page: page - 1 })}>
              上一页
            </button>
            <span>
              {page} / {Math.max(page, Math.ceil(total / pageSize))}
            </span>
            <button disabled={locked || page * pageSize >= total} onClick={() => change({ page: page + 1 })}>
              下一页
            </button>
          </>
        )}
        <button type="button" disabled={locked} onClick={() => change({})}>
          <RefreshCw size={14} />
          重新查询
        </button>
      </div>
    </div>
  )
}
export function Preview({ turn, confirm, query, locked }) {
  const { items, eligible } = turn.result
  return (
    <div className="qda-results">
      {items.map((r) => (
        <article key={r.id} className="qda-case">
          <header>
            <strong>{r.name}</strong>
            <span>
              {r.code} · {r.department}
            </span>
          </header>
          {r.canNotify ? (
            <>
              <h4>{r.noticeTitle}</h4>
              <p>{r.noticeBody}</p>
            </>
          ) : (
            <small>跳过 · {r.blockedReason}</small>
          )}
        </article>
      ))}
      <p className="qda-fine">
        只发送青禾站内消息。不会修改打卡时间，也不会发短信或微信。预览 5 分钟内有效。
      </p>
      <div className="qda-buttons">
        <button type="button" disabled={locked} onClick={() => query(turn.query)}>
          取消并重查
        </button>
        {eligible > 0 && (
          <button type="button" className="qda-primary" disabled={locked} onClick={() => confirm(turn)}>
            <Send size={15} />
            确认发送 {eligible} 条提醒
          </button>
        )}
      </div>
    </div>
  )
}
