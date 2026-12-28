import React, { useLayoutEffect, useRef, useState } from 'react'
import {
  CalendarDays,
  ClipboardCheck,
  Clock3,
  MessageSquare,
  ChevronRight,
  X,
  CalendarRange,
  History,
} from 'lucide-react'
import { topicNames, topicOf } from '../../shared/chatTopics.js'
import { scopeLabels } from './dialogue.js'

const category = { eligible: '可提醒', sent: '已提醒', pending: '待批补卡', apply: '可补卡' }
const icons = {
  attendance: Clock3,
  review: ClipboardCheck,
  mine: History,
  schedule: CalendarDays,
  balance: CalendarRange,
}
function describe({ tool, query: q, question }) {
  if (tool === 'read') return question
  if (tool === 'requests') {
    return [
      q.type || '全部类型',
      q.status || (q.scope === 'review' ? '待审批' : '全部状态'),
      q.page > 1 ? '第 ' + q.page + ' 页' : '',
    ]
      .filter(Boolean)
      .join(' · ')
  }
  const date = q.startDate
    ? [q.startDate, q.endDate !== q.startDate ? q.endDate : ''].filter(Boolean).join(' 至 ')
    : q.date || ''
  if (!q.startDate) return [q.question, date].filter(Boolean).join(' · ') || '待补充范围'
  const flag = q.side ? (q.side === 'in' ? '缺上班卡' : '缺下班卡') : q.flag
  return [
    date,
    scopeLabels[q.scope],
    q.q,
    flag,
    category[q.handling],
    q.page > 1 ? '第 ' + q.page + ' 页' : '',
  ]
    .filter(Boolean)
    .join(' · ')
}

export default function MemoryDialog({ threads, close, ask, clear, locked }) {
  const [confirm, setConfirm] = useState(false),
    [error, warn] = useState(''),
    [busy, wait] = useState(false)
  const dialog = useRef(),
    back = useRef()
  const latest = threads.context.current,
    current = topicOf(latest)
  const entries = latest && !current ? [{ topic: '', context: latest }, ...threads.topics] : threads.topics
  useLayoutEffect(() => {
    const element = dialog.current
    element.showModal()
    return () => element.close()
  }, [])
  useLayoutEffect(() => {
    if (confirm) back.current?.focus()
  }, [confirm])
  async function forget() {
    if (busy || locked) return
    warn('')
    wait(true)
    try {
      await clear()
      close()
    } catch (e) {
      warn(e.message)
      wait(false)
    }
  }
  return (
    <dialog
      ref={dialog}
      className="qda-edit qda-memory"
      aria-labelledby="qda-memory-title"
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <header>
        <h2 id="qda-memory-title">{confirm ? '清除这条对话的记忆？' : '对话记忆'}</h2>
        <button type="button" aria-label="关闭对话记忆" disabled={busy} onClick={close}>
          <X size={19} />
        </button>
      </header>
      {confirm ? (
        <>
          <p>清除后，追问时需要重新说明日期、范围等条件。对话文字和办过的业务都会保留。</p>
          {!threads.temporary && (
            <p>同一账号的其他设备会在同步后更新。如需移除对话文字，请在历史对话中删除整条对话。</p>
          )}
          <footer>
            <button type="button" ref={back} disabled={busy} onClick={() => setConfirm(false)}>
              取消
            </button>
            <button type="button" className="qda-danger" disabled={busy || locked} onClick={forget}>
              确认清除
            </button>
          </footer>
        </>
      ) : (
        <>
          <p>
            {threads.temporary ? '这段记忆只在当前页面保留。' : '只沿用这条对话中的查询条件。'}
            选择话题后会按当前权限重新查，不会发送提醒或提交申请。
          </p>
          {!!entries.length ? (
            <div className="qda-memory-rows">
              {entries.map(({ topic, context }) => {
                const Icon = icons[topic] || MessageSquare
                const name = topicNames[topic] || '最近查询'
                return (
                  <button
                    key={topic}
                    type="button"
                    disabled={locked}
                    title={'重新查询' + name}
                    onClick={() => {
                      close()
                      ask(topic ? '回到' + name : '继续')
                    }}
                  >
                    <span>
                      <Icon size={18} />
                    </span>
                    <span>
                      <strong>{name}</strong>
                      {current === topic && <em>当前</em>}
                      <small>{describe(context)}</small>
                    </span>
                    <ChevronRight size={17} />
                  </button>
                )
              })}
            </div>
          ) : (
            <p className="qda-memory-empty">还没有可沿用的查询条件。试试问「我明天上什么班」。</p>
          )}
          {!!latest && (
            <footer>
              <button
                type="button"
                className="qda-memory-clear"
                disabled={locked}
                onClick={() => setConfirm(true)}
              >
                清除本次记忆
              </button>
            </footer>
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </dialog>
  )
}
