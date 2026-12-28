import React, { useState } from 'react'
import { ArrowUp, Sparkles, MessageCircle, ChevronRight } from 'lucide-react'
import './entry.css'

export default function AgentEntry({ data, mobile = false, startChat }) {
  const [text, setText] = useState('')
  const personal = data.user.role === 'staff'
  const first = personal ? '查我的考勤异常' : '处理考勤异常'
  const ask = (message) => {
    startChat(message)
    setText('')
  }
  const brand = (
    <span className="qda-orb" aria-hidden="true">
      <Sparkles size={19} />
    </span>
  )
  return (
    <>
      {mobile ? (
        <button type="button" className="qda-mini" aria-description="可从对话历史继续办理" onClick={() => ask('')}>
          {brand}
          <span>
            <strong>问青禾</strong>
            <small>{personal ? '查考勤、补卡、请假' : '查异常、提醒员工、审假勤'}</small>
          </span>
          <span className="qda-open">
            <MessageCircle size={16} aria-hidden="true" />
            进入对话
            <ChevronRight size={14} aria-hidden="true" />
          </span>
        </button>
      ) : (
        <section className="qda-bar" aria-label="青禾办事助手">
          <button className="qda-name" type="button" aria-label="问青禾" onClick={() => ask('')}>
            {brand}
            <b>问青禾</b>
          </button>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              ask(text.trim())
            }}
          >
            <input
              value={text}
              autoComplete="off"
              aria-label="和青禾对话"
              maxLength={140}
              placeholder={
                personal ? '想办理什么？试试“我昨天忘了打下班卡”' : '问我或交代一件事，比如“昨天谁漏打卡了？”'
              }
              onChange={(e) => setText(e.target.value)}
            />
            <button type="submit" className="qda-send" aria-label={text.trim() ? '发送问题' : '打开办事对话'}>
              <ArrowUp size={19} />
            </button>
          </form>
          <div className="qda-presets">
            <button type="button" onClick={() => ask(first)}>
              {first}
            </button>
            <button type="button" onClick={() => ask(personal ? '我的假期还剩几天' : '待我审批的有哪些')}>
              {personal ? '查假期余额' : '待我审批'}
            </button>
          </div>
        </section>
      )}
    </>
  )
}
