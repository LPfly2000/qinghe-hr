import React from 'react'
import {
  Banknote,
  ChevronRight,
  EyeOff,
  Eye,
  LockKeyhole,
  Target,
  MessageSquareText,
  Check,
  FileCheck2,
  CalendarClock,
} from 'lucide-react'

export function statusOf(r, pay) {
  if (pay) return r.receipt || '待确认'
  if (r.locked) return '已冻结'
  if (r.score == null) return r.selfScore == null ? '待自评' : '已自评'
  return r.response || '待确认'
}
function Status({ row, pay }) {
  const label = statusOf(row, pay)
  const tone = ['已确认', '已自评'].includes(label)
    ? 'good'
    : label === '已冻结'
      ? 'muted'
      : ['申请复核', '有疑问'].includes(label)
        ? 'bad'
        : 'wait'
  return <span className={'mc-tag ' + tone}>{label}</span>
}
export function PersonalRow({ pay, row, open, offline }) {
  const Icon = pay ? Banknote : Target
  const when = pay ? row.month : row.period
  return (
    <button
      className="mc-card mc-record mp-row"
      type="button"
      disabled={offline}
      onClick={() => open(row.id)}
    >
      <span className="mc-mainrow">
        <i>
          <Icon />
        </i>
        <span className="mc-title">
          <strong>{pay ? when + ' 工资单' : row.goal}</strong>
          <small>
            {pay
              ? '第 ' + row.issue + ' 版' + (row.issuedAt ? ' · ' + row.issuedAt.slice(0, 10) + ' 发布' : '')
              : when + ' · 权重 ' + row.weight + '%'}
          </small>
        </span>
        <Status row={row} pay={pay} />
      </span>
      <span className="mc-subrow">
        {pay ? (
          <>
            <span aria-hidden="true">••••••</span>
            <span>查看工资单</span>
          </>
        ) : (
          <>
            <span>
              自评 {row.selfScore ?? '—'}　评分 {row.score ?? '—'}
            </span>
            <span>
              {row.canSelf && !Number.isFinite(row.selfScore)
                ? '填写自评'
                : row.canConfirm
                  ? '核对评分'
                  : '查看详情'}
            </span>
          </>
        )}
        <ChevronRight size={16} />
      </span>
    </button>
  )
}
export function PaySummary({ row, revealed, show, offline }) {
  return (
    <section className="mc-card mp-pay-summary">
      <div className="mc-row">
        <h3>{row.month} 工资单</h3>
        <Status row={row} pay />
      </div>
      <p>
        第 {row.issue} 版{row.issuedAt ? ' · 发布于 ' + row.issuedAt.slice(0, 16) : ' · 历史工资单'}
      </p>
      {!revealed && (
        <div className="mp-covered">
          <LockKeyhole size={22} />
          <strong aria-label="工资金额已隐藏">••••••</strong>
          <p>请在私密环境中查看，切到后台后会重新隐藏。</p>
        </div>
      )}
      <button type="button" disabled={offline && !revealed} onClick={() => show(!revealed)}>
        {revealed ? (
          <>
            <EyeOff />
            隐藏工资详情
          </>
        ) : (
          <>
            <Eye />
            查看工资详情
          </>
        )}
      </button>
    </section>
  )
}
const cash = (n) =>
  Number.isFinite(n)
    ? '¥' + n.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : '—'
function Amount({ label, amount, side }) {
  return (
    <div className="mc-row mp-amount">
      <span>{label}</span>
      <strong>
        {side === 'minus' ? '− ' : side === 'plus' ? '+ ' : ''}
        {cash(amount)}
      </strong>
    </div>
  )
}
export function Payroll({ info, begin, offline }) {
  const { slip, published, question, answer, receipt } = info
  const pending = receipt === '有疑问'
  return (
    <>
      <section className="mc-card">
        <div className="mp-total">
          <span>实发合计（元）</span>
          <strong>{cash(published.total)}</strong>
        </div>
        <Amount label="基本工资" amount={slip.base} />
        {slip.components.map((item, i) => (
          <Amount key={i} {...item} />
        ))}
        {slip.bonus !== 0 && <Amount label="其他增发" amount={slip.bonus} side="plus" />}
        {slip.deduction !== 0 && <Amount label="其他扣减" amount={slip.deduction} side="minus" />}
        <div className="mc-line">
          <p>
            增发共 {cash(published.bonus)}　扣减共 {cash(published.deduction)}
          </p>
          {info.issuer && <p>发布人　{info.issuer}</p>}
        </div>
      </section>
      <section className="mc-card">
        <h3>我的回执</h3>
        {question && <p>我的疑问　{question}</p>}
        {answer && <p>人事答复　{answer}</p>}
        <p>
          {pending
            ? '疑问已提交，等待人事回复。可撤回疑问并确认收悉本版。'
            : '确认只记录已收悉本版工资单，不代表款项到账。确认后仍可反馈疑问。'}
        </p>
        <div className="mc-actions">
          {!pending && (
            <button type="button" disabled={offline} onClick={() => begin('有疑问')}>
              <MessageSquareText />
              反馈疑问
            </button>
          )}
          {receipt !== '已确认' && (
            <button
              type="button"
              disabled={offline}
              className={pending ? '' : 'mc-primary'}
              onClick={() => begin('已确认')}
            >
              <Check />
              {pending ? '撤回疑问并确认' : '确认收悉'}
            </button>
          )}
        </div>
      </section>
    </>
  )
}

function FollowUp({ task, begin, today, offline }) {
  const pending = task.status === '待反馈'
  return (
    <section className="mc-card">
      <div className="mc-row">
        <h3>成长跟进</h3>
        <span className={'mc-tag ' + (pending ? '' : 'muted')}>{task.status}</span>
      </div>
      <p className={pending && task.due < today ? 'mc-danger' : ''}>
        <CalendarClock size={15} /> {task.due} 前反馈{pending && task.due < today ? ' · 已逾期' : ''}
      </p>
      <strong>{task.plan}</strong>
      {task.evidence && <p>完成情况　{task.evidence}</p>}
      {task.comment && <p>验收意见　{task.comment}</p>}
      {pending && (
        <button
          type="button"
          className="mc-primary"
          disabled={offline}
          onClick={() => begin('提交反馈', task)}
        >
          填写完成情况
        </button>
      )}
    </section>
  )
}
export function Review({ info, row, begin, today, offline }) {
  const { row: r, cycle, events, tasks } = info
  const scored = r.score != null
  const resolution = events.find((x) => x.action === '复核处理')
  return (
    <>
      <section className="mc-card">
        <div className="mc-row">
          <span>
            {r.period} · 权重 {r.weight}%
          </span>
          <Status row={row} />
        </div>
        <h3 className="mp-goal">{r.goal}</h3>
        <div className="mp-score">
          <div>
            <span>我的自评</span>
            <strong>{r.selfScore ?? '—'}</strong>
          </div>
          <div>
            <span>已发布评分</span>
            <strong>{r.score ?? '—'}</strong>
          </div>
        </div>
        {r.selfNote && <p>自评依据　{r.selfNote}</p>}
        {scored && r.feedback && <p>主管反馈　{r.feedback}</p>}
        {r.reply && <p>我的回应　{r.reply}</p>}
        {resolution && (
          <div className="mc-info mp-resolution">
            最近复核结论 · {resolution.actor}
            <p>{resolution.note}</p>
          </div>
        )}
        {cycle.locked ? (
          <p>本期结果已冻结，评分和回应不可更改。</p>
        ) : r.response === '申请复核' ? (
          <p>已提交复核，处理完成后可再次核对。</p>
        ) : !scored ? (
          <p>
            {r.selfScore != null
              ? '自评已提交，评分发布前可以修改。'
              : cycle.strict
                ? '本期须先自评，评分发布后再逐项核对。'
                : '请结合本期实际成果填写自评。'}
          </p>
        ) : null}
        <div className="mc-actions">
          {row.canSelf && (
            <button type="button" disabled={offline} className="mc-primary" onClick={() => begin('自评')}>
              {r.selfScore == null ? '填写自评' : '修改自评'}
            </button>
          )}
          {row.canAppeal && (
            <button type="button" disabled={offline} onClick={() => begin('申请复核')}>
              申请复核
            </button>
          )}
          {row.canConfirm && (
            <button type="button" disabled={offline} className="mc-primary" onClick={() => begin('已确认')}>
              <FileCheck2 />
              确认评分
            </button>
          )}
        </div>
      </section>
      {tasks.map((t) => (
        <FollowUp key={t.id} task={t} {...{ today, begin, offline }} />
      ))}
      <section className="mc-card">
        <h3>本期概况</h3>
        <p>
          {cycle.count} 项目标 · 总权重 {cycle.weight}%
        </p>
        {cycle.total != null ? (
          <p>
            {cycle.locked ? '本期总分' : '当前加权得分'}　{cycle.total} 分{!cycle.locked ? ' · 尚未冻结' : ''}
          </p>
        ) : (
          <p>所有目标评分发布且权重合计达到 100% 后显示加权得分。</p>
        )}
      </section>
      {!!events.length && (
        <details className="mc-card mp-events">
          <summary>办理记录 · {events.length} 条</summary>
          {events.map((e, i) => (
            <div className="mc-line" key={i}>
              <strong>
                {e.action} · {e.actor}
              </strong>
              <small>{e.createdAt?.slice(0, 16)}</small>
              {e.before?.score != null && e.after?.score != null && e.before.score !== e.after.score && (
                <p>
                  评分 {e.before.score} → {e.after.score}
                </p>
              )}
              {e.note && <p>{e.note}</p>}
            </div>
          ))}
        </details>
      )}
    </>
  )
}
