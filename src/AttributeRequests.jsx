import React, { useState } from 'react'
import { Plus, RefreshCw } from 'lucide-react'
import { WorkspaceTable, Tag } from './Table'
import { Modal, RemoteStatus } from './ui'
import { useRemote } from './remote'
import './attribute-requests.css'

const path = 'attributes/proposals'
const show = (value) =>
  value === true ? '是' : value === false ? '否' : value == null ? '未填写' : String(value)
const fieldName = (f) => f.section + ' / ' + f.label
function Visibility({ field: f }) {
  return (
    <p className="wide aq-info">
      核准后，{f.visibility === 'department' ? '本人、所在部门主管和人事' : '本人和人事'}可查看。
      {f.external ? '已获相应授权的外部应用也可以读取。' : ''}
    </p>
  )
}
function Form({ fields, Input, parse, api, close, done }) {
  const [id, choose] = useState(fields.find((x) => !x.pending)?.id)
  const field = fields.find((x) => x.id === id)
  const [raw, change] = useState(String(field.value ?? '')),
    [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [confirm, ack] = useState(false)
  const value = parse(field.kind, raw),
    clearing = value == null && field.value != null
  async function submit() {
    if (busy || field.value === value || (clearing && !confirm)) return
    wait(true)
    try {
      await api(path + '/submit', { fieldId: id, token: field.token, value })
      done('申请已送交其他管理员核对，通过后才会更新档案')
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title="申请更正档案"
      close={close}
      busy={busy}
      error={error}
      onSubmit={submit}
      actions={
        <button
          type="submit"
          className="act primary"
          disabled={
            busy || field.value === value || (field.required && value == null) || (clearing && !confirm)
          }
        >
          提交更正
        </button>
      }
    >
      <label className="wide">
        需要更正的字段
        <select
          value={id}
          onChange={(e) => {
            const f = fields.find((x) => x.id === e.target.value)
            choose(f.id)
            change(String(f.value ?? ''))
            fail('')
            ack(false)
          }}
        >
          {fields.map((f) => (
            <option key={f.id} value={f.id} disabled={f.pending}>
              {fieldName(f)}
              {f.pending ? ' · 待核对' : ''}
            </option>
          ))}
        </select>
      </label>
      <div className="wide aq-base">
        当前值 <strong>{show(field.value)}</strong> {field.retired && '（原选项已停用）'}
      </div>
      <label className="wide">
        申请改为{field.required ? '（必填）' : ''}
        <Input
          key={id}
          field={field}
          value={raw}
          onChange={(x) => {
            change(x)
            fail('')
            ack(false)
          }}
        />
      </label>
      {clearing && !field.required && (
        <label className="wide af-check">
          <input type="checkbox" checked={confirm} onChange={(e) => ack(e.target.checked)} />
          确认申请清空此项资料
        </label>
      )}
      <Visibility field={field} />
      <p className="wide aq-note">请仅填写工作必需的资料。请勿填写身份证、银行卡号或健康信息。</p>
    </Modal>
  )
}
function Details({ id, close, api, done }) {
  const req = useRemote(path + '/item?id=' + encodeURIComponent(id))
  const r = req.result
  const [busy, wait] = useState(false),
    [note, write] = useState(''),
    [error, fail] = useState(''),
    [ack, setAck] = useState(false)
  const pending = r?.status === '待核对'
  async function decide(action) {
    wait(true)
    try {
      const data = await api(path + '/decide', { id, action, token: r.token, decision: note })
      done('资料更正' + data.status)
    } catch (e) {
      fail(e.message)
      req.retry()
      setAck(false)
    } finally {
      wait(false)
    }
  }
  const title = pending && !r.mine ? '核对档案更正' : '更正详情'
  return (
    <Modal
      title={title}
      close={close}
      busy={busy}
      error={error}
      className="aq-detail"
      actions={
        pending ? (
          r.mine ? (
            <button type="button" className="act" disabled={busy} onClick={() => decide('撤回')}>
              撤回申请
            </button>
          ) : (
            <>
              <button
                className="act"
                disabled={busy || !note.trim()}
                onClick={() => decide('退回')}
                type="button"
              >
                退回
              </button>
              <button
                className="act primary"
                disabled={busy || !note.trim() || !ack}
                onClick={() => decide('通过')}
                type="button"
              >
                通过并更新
              </button>
            </>
          )
        ) : null
      }
    >
      <div className="wide">
        <RemoteStatus request={req}>
          {r && (
            <div className="aq-fields">
              <div className="aq-person">
                <strong>
                  {r.name} · {r.code}
                </strong>{' '}
                <Tag>{r.status}</Tag>
              </div>
              <span>
                {r.department} · 提交于 {r.createdAt}
              </span>
              <strong>{r.field}</strong>
              {pending ? (
                <>
                  <div className="aq-before">
                    <div>
                      当前值 <strong>{show(r.current)}</strong>
                    </div>
                    <div>
                      申请改为 <strong>{r.proposed == null ? '清空此项' : show(r.proposed)}</strong>
                    </div>
                  </div>
                  <Visibility field={r} />
                  {r.mine ? (
                    <p className="aq-note">等待另一名管理员核对。在决定前可以撤回，不会改变已有资料。</p>
                  ) : (
                    <>
                      <label>
                        核对意见
                        <textarea
                          rows={3}
                          value={note}
                          onChange={(e) => write(e.target.value)}
                          maxLength={240}
                          placeholder="简述核对依据或退回原因，请勿复制资料内容"
                        />
                      </label>
                      <label className="af-check">
                        <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />
                        已核对申请人与更正内容
                      </label>
                    </>
                  )}
                </>
              ) : (
                <>
                  {r.decision && <div className="aq-base">{r.decision}</div>}
                  <span>
                    {r.reviewer ? r.reviewer + ' · ' : ''}
                    {r.decidedAt}
                  </span>
                  <p className="aq-note">已办结，不保留申请值副本。当前值以档案为准。</p>
                </>
              )}
            </div>
          )}
        </RemoteStatus>
      </div>
    </Modal>
  )
}
export default function AttributeRequests({ d, api, notify, mine, initialId, Input, parse }) {
  const [q, search] = useState(''),
    [status, select] = useState(mine ? '' : '待核对'),
    [page, setPage] = useState(1)
  const [open, view] = useState(initialId || '')
  const req = useRemote(
    path + '?' + new URLSearchParams({ scope: mine ? 'mine' : 'review', status, page, pageSize: 12, q }),
    d.revision,
    q ? 140 : 0,
  )
  const r = req.result
  const done = (msg) => {
    view('')
    notify(msg)
    setPage(1)
    select(mine ? '' : '待核对')
    req.retry()
  }
  const close = () => view('')
  return (
    <>
      <div className="af-body aq-head">
        <div>
          <h2>{mine ? '我的档案更正' : '员工更正申请'}</h2>
          <p className="af-muted">
            {mine
              ? '可逐项申请。通过后更新正式档案，每项只保留一条待核对申请。'
              : '仅核对其他员工提交的资料，核准前请确认身份与变更依据。'}
          </p>
        </div>
        {mine && (
          <button
            className="act primary"
            disabled={!r?.canSubmit || !r?.fields.some((f) => !f.pending)}
            onClick={() => view({ fields: r.fields })}
          >
            <Plus />
            申请更正
          </button>
        )}
      </div>
      {mine && r && (!r.fields.length || !r.canSubmit || r.fields.every((f) => f.pending)) && (
        <p role="status" className="aq-info aq-tip">
          {!r.fields.length
            ? '尚未开放可更正的字段。请联系人事或在员工服务提交资料核对工单。'
            : !r.canSubmit
              ? '当前没有其他在职管理员可核对。已提交的申请可以撤回，或等待新管理员接手。'
              : '已开放字段都在核对中，可查看进度或撤回。'}
        </p>
      )}
      <div className="tools">
        {!mine && (
          <input
            type="search"
            aria-label="查更正申请人"
            placeholder="姓名或工号"
            value={q}
            maxLength={80}
            onChange={(e) => {
              search(e.target.value)
              setPage(1)
            }}
          />
        )}
        <select
          aria-label="更正状态"
          value={status}
          onChange={(e) => {
            select(e.target.value)
            setPage(1)
          }}
        >
          <option value="">全部状态</option>
          {['待核对', '已通过', '已退回', '已撤回', '已失效'].map((x) => (
            <option key={x}>{x}</option>
          ))}
        </select>
        <button
          className="act"
          disabled={req.loading}
          onClick={() => {
            setPage(1)
            req.retry()
          }}
        >
          <RefreshCw />
          刷新
        </button>
      </div>
      <RemoteStatus request={req}>
        {r && (
          <WorkspaceTable
            rows={r.items}
            caption="档案更正记录"
            empty={status === '待核对' ? '当前没有匹配的待核对申请' : '当前没有匹配的更正记录'}
            cols={[
              ...(!mine
                ? [
                    ['申请人', (x) => x.name + ' · ' + x.code],
                    ['部门', 'department'],
                  ]
                : []),
              ['更正字段', 'field'],
              ['提交时间', 'createdAt'],
              ['状态', 'status', (x) => <Tag>{x}</Tag>],
            ]}
            action={(row) => (
              <button className="link" onClick={() => view(row.id)}>
                {!mine && row.status === '待核对' ? '核对' : '查看'}
              </button>
            )}
            pagination={{ page: r.page, pageSize: r.pageSize, total: r.total, setPage }}
          />
        )}
      </RemoteStatus>
      {open && typeof open === 'object' && (
        <Form {...{ fields: open.fields, api, Input, parse, done, close }} />
      )}
      {open && typeof open === 'string' && <Details id={open} {...{ api, done, close }} />}
    </>
  )
}
