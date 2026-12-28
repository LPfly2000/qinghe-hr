import React, { useState } from 'react'
import { ChevronRight, ClipboardCheck } from 'lucide-react'
import { Modal, RemoteStatus } from './ui'
import { Tag, WorkspaceTable } from './Table'
import { useRemote } from './remote'
import { Evidence } from './PerformanceCycle'
import './PerformancePromotion.css'

export function PromotionQueue({ data: d, open, api, refresh, notify, initialFilter }) {
  const [id, select] = useState(initialFilter?.intentId || '')
  const [status, filter] = useState('')
  const [q, find] = useState('')
  const [expanded, show] = useState(!!id)
  const request = useRemote('promotions/inbox', d.revision)
  const { rows = [], waiting = 0, own, managerReady } = request.result || {}
  const visible = rows.filter(
    (x) =>
      (!status || x.status === status) &&
      [x.name, x.code, x.targetLevel, x.targetPosition]
        .join(' ')
        .toLowerCase()
        .includes(q.toLowerCase().trim()),
  )
  const cols = [
    ['申请人', (r) => r.name + ' · ' + r.code],
    ['拟任职级与岗位', (r) => [r.targetLevel, r.targetPosition].filter(Boolean).join(' · ')],
    ['拟生效日', 'startDate'],
    ['推荐进度', 'status', (v) => <Tag>{v}</Tag>],
    ['提交时间', (x) => x.createdAt.slice(0, 16)],
  ]
  return (
    <>
      <section className="paper pm-queue" aria-label="推荐申请">
        <button className="pm-toggle" aria-expanded={expanded} onClick={() => show(!expanded)}>
          <ClipboardCheck size={18} />
          <b>推荐申请</b>
          <span>
            {request.loading
              ? '加载中…'
              : request.error
                ? '加载失败'
                : waiting
                  ? '待我处理 ' + waiting + ' 份'
                  : own
                    ? '我的申请待推荐'
                    : rows.length
                      ? '共 ' + rows.length + ' 份'
                      : '暂无记录'}
          </span>
          <ChevronRight size={17} />
        </button>
        {expanded && (
          <div>
            <p className="pm-help">
              {managerReady
                ? '本人提名时可选择「请主管推荐」。'
                : '本人可直接提交晋升申请，代提须有其他人独立审批。'}
              推荐后才进入正式审批。
              {d.user.role !== 'staff' && '同部门主管和管理员均可处理，同部门的新主管可接手。'}
            </p>
            {!!rows.length && (
              <div className="tools">
                <label className="query">
                  <input
                    type="search"
                    aria-label="查找推荐申请"
                    placeholder="姓名、工号或拟任岗位"
                    value={q}
                    onChange={(e) => find(e.target.value)}
                  />
                </label>
                <select aria-label="推荐状态" value={status} onChange={(e) => filter(e.target.value)}>
                  <option value="">全部推荐</option>
                  {['待推荐', '已提名', '已退回', '已撤回', '需重提'].map((v) => (
                    <option key={v}>{v}</option>
                  ))}
                </select>
              </div>
            )}
            <RemoteStatus request={request}>
              <WorkspaceTable
                caption="推荐申请记录"
                rows={visible}
                cols={cols}
                per={6}
                empty="没有匹配的推荐记录"
                action={(r) => (
                  <div className="rowActions">
                    <button onClick={() => select(r.id)}>
                      {r.status === '待推荐' && r.employeeId !== d.user.employeeId ? '办理推荐' : '查看推荐'}
                    </button>
                  </div>
                )}
              />
            </RemoteStatus>
          </div>
        )}
      </section>
      {id && (
        <Intent
          key={id}
          id={id}
          {...{ open, api, refresh, notify }}
          revision={d.revision}
          employeeId={d.user.employeeId}
          close={() => select('')}
        />
      )}
    </>
  )
}
function Intent({ id, open, api, refresh, notify, close, employeeId, revision }) {
  const detail = useRemote('promotions/intent?id=' + encodeURIComponent(id), revision)
  const [mode, setMode] = useState('view'),
    [note, write] = useState(''),
    [busy, wait] = useState(false),
    [err, fail] = useState('')
  if (!detail.result)
    return (
      <Modal title="推荐申请" close={close}>
        <div className="wide">
          <RemoteStatus request={detail} />
        </div>
      </Modal>
    )
  const {
    row: r,
    changed,
    postChanged,
    canReturn,
    canWithdraw,
    canNominate,
    resolution,
    routeBlocked,
    managerReady,
  } = detail.result
  function next(row) {
    close()
    open('requests', row)
  }
  function compose(recommendation) {
    const refs = r.evidence
      .filter((p) => !changed.some((c) => c.period === p.period))
      .map(({ period, token }) => ({ period, token }))
    next({
      type: '晋升',
      employeeId: r.employeeId,
      targetLevel: r.targetLevel,
      targetPosition: r.targetPosition,
      startDate: r.startDate,
      reason: recommendation ? '' : r.reason,
      intentStatement: recommendation ? r.reason : undefined,
      ...(recommendation ? { promotionIntentId: r.id, promotionEvidence: refs } : {}),
    })
  }
  async function submit() {
    if (busy || mode === 'view') return
    wait(true)
    fail('')
    try {
      await api('promotions/' + mode, { id, note })
      close()
      notify(mode === 'return' ? '已退回本人，意见可在推荐记录中查看' : '已撤回推荐申请')
      try {
        await refresh()
      } catch {
        notify('处理成功，请刷新核对进度')
      }
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  const action =
    mode === 'view' ? null : (
      <>
        <button
          className="act"
          disabled={busy}
          type="button"
          onClick={() => {
            setMode('view')
            fail('')
          }}
        >
          返回
        </button>
        <button className="act primary" type="submit" disabled={busy}>
          {mode === 'return' ? '确认退回' : '确认撤回'}
        </button>
      </>
    )
  return (
    <Modal
      key={mode}
      className="pm-dialog"
      title={mode === 'view' ? '推荐申请' : mode === 'return' ? '退回推荐' : '撤回推荐'}
      actions={action}
      close={close}
      busy={busy}
      onSubmit={mode === 'view' ? undefined : submit}
      error={err}
    >
      <div className="wide pc-material">
        <div className="pm-title">
          <strong>
            {r.name} · {r.code}
          </strong>
          <Tag>{r.status}</Tag>
        </div>
        <p>提交于 {r.createdAt}</p>
        <p>原任　{[r.profile.department, r.profile.position, r.profile.level].filter(Boolean).join(' · ')}</p>
        <p>
          拟任　
          {[r.targetPosition || r.profile.position, r.targetLevel, r.startDate].filter(Boolean).join(' · ')}
        </p>
        <b>员工陈述</b>
        <p>{r.reason}</p>
        {r.evidence.map((x) => (
          <Evidence item={x} key={x.period} />
        ))}
        {r.status === '需重提' && <p className="pc-warn">所属部门或任职状态已变化。请按当前岗位重新填写。</p>}
        {r.status === '待推荐' && (
          <>
            {postChanged && <p className="pc-warn">原任职信息有变化，需退回或撤回后重新核对。</p>}
            {!!changed.length && (
              <p className="pc-warn">
                已引用的绩效材料发生变化，请退回或撤回后重提。涉及 {changed.map((v) => v.period).join('、')}
              </p>
            )}
            {routeBlocked && (
              <p className="pc-warn">
                你代提后没有符合回避规则的审批人。可由其他符合条件的主管办理，或退回本人直接申请。
              </p>
            )}
            {canWithdraw && !managerReady && (
              <p className="pc-warn">
                当前没有可代提的主管。可撤回后直接提交正式申请，或联系管理员补充账号。
              </p>
            )}
          </>
        )}
        {resolution && (
          <div className="pm-result">
            <b>
              {resolution.outcome} · {resolution.actor}
            </b>
            <p>{resolution.createdAt}</p>
            <p>{resolution.note}</p>
          </div>
        )}
      </div>
      {mode === 'view' ? (
        <div className="pm-controls wide">
          {canNominate && (
            <button type="button" className="act primary" onClick={() => compose(true)}>
              转为晋升提名
            </button>
          )}
          {canReturn && (
            <button type="button" className="act" onClick={() => setMode('return')}>
              退回补充
            </button>
          )}
          {canWithdraw && (
            <button type="button" className="act" onClick={() => setMode('withdraw')}>
              撤回推荐
            </button>
          )}
          {resolution?.requestId && (
            <button type="button" className="act primary" onClick={() => next({ id: resolution.requestId })}>
              查看晋升记录
            </button>
          )}
          {employeeId === r.employeeId && ['已退回', '已撤回', '需重提'].includes(r.status) && (
            <button type="button" className="act primary" onClick={() => compose(false)}>
              重新填写
            </button>
          )}
        </div>
      ) : (
        <label className="wide">
          {mode === 'return' ? '退回意见（本人可见）' : '撤回说明（选填）'}
          <textarea
            required={mode === 'return'}
            maxLength={1000}
            rows={3}
            value={note}
            onChange={(e) => write(e.target.value)}
          />
        </label>
      )}
    </Modal>
  )
}

export function PromotionMethod({ value, onChange, req }) {
  const { managerReady, own } = req.result || {}
  return (
    <div className="wide pm-method">
      <div role="group" aria-label="提名方式">
        <button type="button" aria-pressed={!value} onClick={() => onChange(false)}>
          直接提交
        </button>
        <button
          type="button"
          aria-pressed={value}
          disabled={!managerReady || !!own}
          onClick={() => onChange(true)}
        >
          请主管推荐
        </button>
      </div>
      <p>
        {own
          ? '已有待推荐申请，请先到晋升管理查看或撤回。'
          : req.loading
            ? '正在核对可用主管…'
            : req.error
              ? '推荐渠道暂不可用，可直接提交。'
              : !managerReady
                ? '暂无可独立处理的代提路径，请直接提交，按审批规则执行。'
                : value
                  ? '由同部门主管和管理员查看材料，转为正式提名后开始审批。本人可在转提名前撤回。'
                  : '直接进入企业审批，也可先请主管核对材料并代为提名。'}
      </p>
    </div>
  )
}
