import React, { useEffect, useState } from 'react'
import { Modal } from './ui'
import { api, sessionWindow, dismissNearLimit } from './client'

export default function SessionWarning() {
  const [warning, set] = useState(() => sessionWindow()),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  useEffect(() => {
    const refresh = () => {
      set(sessionWindow())
      fail('')
    }
    window.addEventListener('qh-expiring', refresh)
    return () => window.removeEventListener('qh-expiring', refresh)
  }, [])
  useEffect(() => {
    if (!warning) return
    const timer = setInterval(() => set(sessionWindow()), 1000)
    return () => clearInterval(timer)
  }, [Boolean(warning)])
  if (!warning) return null
  async function run(path) {
    if (busy) return
    wait(true)
    try {
      await api(path, {})
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <Modal
      title="登录即将到期"
      busy={busy}
      error={error}
      close={() => {}}
      locked
      actions={
        <>
          <button className="act" type="button" disabled={busy} onClick={() => run('logout')}>
            立即退出
          </button>
          {warning.absolute ? (
            <button className="act primary" data-dialog-focus="" type="button" disabled={busy} onClick={dismissNearLimit}>
              返回保存
            </button>
          ) : (
            <button
              className="act primary"
              data-dialog-focus=""
              type="button"
              disabled={busy}
              onClick={() => run('sessions/continue')}
            >
              继续使用
            </button>
          )}
        </>
      }
    >
      <div className="hint wide">
        <strong>还剩 {warning.seconds} 秒</strong>
        <p>
          {warning.absolute
            ? '登录即将满 8 小时。请立即保存工作，到期后重新登录。'
            : '由于一段时间未操作，即将自动退出。继续使用可保留当前页面和未保存的填写内容。'}
        </p>
      </div>
    </Modal>
  )
}
