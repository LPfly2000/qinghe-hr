import React, { useState } from 'react'
import { createPortal } from 'react-dom'
import { ShieldCheck } from 'lucide-react'
import { useRemote } from './remote'
import { Modal, RemoteStatus } from './ui'

export default function SessionPolicy({ api, notify, initial=false }) {
  const [opened, show] = useState(initial)
  return (
    <>
      <button className="act" type="button" onClick={() => show(true)}>
        <ShieldCheck />
        登录策略
      </button>
      {opened && createPortal(<Settings {...{ api, notify, close: () => show(false) }} />, document.body)}
    </>
  )
}
function Settings({ api, notify, close }) {
  const req = useRemote('session-policy')
  const [draft, edit] = useState(null),
    [impact, preview] = useState(null),
    [ack, confirm] = useState(false)
  const [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [stale, setStale] = useState(false)
  const current = req.result,
    v = draft || current
  const changed = current && (v.idleMinutes !== current.idleMinutes || v.maxDevices !== current.maxDevices)
  function update(values) {
    edit({ ...v, ...values })
    confirm(false)
    preview(null)
    fail('')
  }
  async function submit() {
    if (busy || !v || !changed) return
    wait(true)
    fail('')
    const { version, idleMinutes, maxDevices } = v
    try {
      if (!impact) return preview(await api('session-policy/preview', { version, idleMinutes, maxDevices }))
      const { proof, issuedAt } = impact
      const done = await api('session-policy', {
        version,
        idleMinutes,
        maxDevices,
        proof,
        issuedAt,
        confirmed: ack,
      })
      close()
      notify('登录策略已生效，退出 ' + done.removed + ' 个旧会话')
    } catch (e) {
      if (e.status === 409) {
        setStale(true)
        preview(null)
        confirm(false)
      }
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      {...{ close, busy, error }}
      title="登录策略"
      actions={
        stale ? (
          <button
            type="button"
            className="act primary"
            onClick={() => {
              edit(null)
              fail('')
              setStale(false)
              req.retry()
            }}
          >
            读取最新策略
          </button>
        ) : (
          <button
            className="act primary"
            type="button"
            disabled={!changed || busy || (!!impact && !ack)}
            onClick={submit}
          >
            {impact ? '应用登录策略' : '预检影响'}
          </button>
        )
      }
    >
      <RemoteStatus request={req}>
        {v && (
          <>
            <p className="wide hint">
              浏览器登录最长 8
              小时。没有点击、打字或滚动操作时，到达空闲时限将自动退出，未保存内容会丢失。系统会在到期前 1
              分钟提醒。
            </p>
            <label>
              空闲退出时间
              <select
                value={v.idleMinutes}
                onChange={(e) => update({ idleMinutes: Number(e.target.value) })}
                disabled={busy || stale}
              >
                {[5, 10, 15, 30, 60, 120, 240].map((n) => (
                  <option key={n} value={n}>
                    {n} 分钟
                  </option>
                ))}
              </select>
            </label>
            <label>
              同时登录上限
              <select
                value={v.maxDevices}
                onChange={(e) => update({ maxDevices: Number(e.target.value) })}
                disabled={busy || stale}
              >
                {[0, 1, 2, 3, 5, 10].map((n) => (
                  <option key={n} value={n}>
                    {n ? n + ' 个会话' : '不限制'}
                  </option>
                ))}
              </select>
            </label>
            <div className="wide hint">
              上限按每个账号的浏览器会话计算。同一浏览器中共享登录的标签页合为一个会话。超过上限时退出最早登录的会话。接口密钥不受此设置影响。
            </div>
            {current?.updatedAt && (
              <span className="wide">
                上次修改　{current.actor} · {current.updatedAt}
              </span>
            )}
            {impact && (
              <>
                <div role="status" className="wide hint">
                  当前共 {impact.active} 个有效会话。立即生效将退出 {impact.removed} 个旧会话，涉及{' '}
                  {impact.accounts} 个账号。其中 {impact.idle} 个空闲超时、{impact.removed - impact.idle}{' '}
                  个超过数量上限。本次保留你的当前会话。
                </div>
                <label className="wide check">
                  <input type="checkbox" checked={ack} onChange={(e) => confirm(e.target.checked)} />
                  已核对影响，确认应用到所有账号
                </label>
              </>
            )}
          </>
        )}
      </RemoteStatus>
    </Modal>
  )
}
