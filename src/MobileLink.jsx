import React, { useEffect, useState } from 'react'
import { QRCodeSVG } from 'qrcode.react'
import {
  ArrowUpRight,
  Smartphone,
  Link,
  Wifi,
  Copy,
  Check,
  ShieldCheck,
  RefreshCw,
  Power,
  CheckCircle2,
} from 'lucide-react'
import { api } from './client'
import { Modal } from './ui'
import './mobileLink.css'

export default function MobileLink({ close }) {
  const [state, set] = useState(null),
    [address, pick] = useState(''),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  const [copied, copy] = useState(''),
    [time, tick] = useState(Date.now)
  const active = state?.trial,
    url = state?.url || active?.url
  const remaining = Math.max(0, Math.ceil(((state?.until || 0) - time) / 1000))
  function read(next) {
    set({ ...next, until: next.trial ? Date.now() + next.trial.remaining * 1000 : 0 })
    pick(
      (last) =>
        next.addresses?.find((x) => x.address === last)?.address || next.addresses?.[0]?.address || '',
    )
    tick(Date.now())
  }
  useEffect(() => {
    if (busy) return
    const ctrl = new AbortController()
    function check() {
      api('mobile/link', undefined, { signal: ctrl.signal })
        .then((value) => {
          if (!ctrl.signal.aborted) {
            read(value)
            fail('')
          }
        })
        .catch((err) => {
          if (!ctrl.signal.aborted) fail(err.message)
        })
    }
    check()
    let interval, clock
    if (active) {
      interval = setInterval(check, 3500)
      clock = setInterval(() => tick(Date.now()), 1000)
    }
    return () => {
      ctrl.abort()
      clearInterval(interval)
      clearInterval(clock)
    }
  }, [Boolean(active), busy])
  async function run(action) {
    if (busy) return
    wait(true)
    fail('')
    copy('')
    try {
      read(await api('mobile/link', action ? { action, address } : undefined))
    } catch (error) {
      fail(error.message)
    } finally {
      wait(false)
    }
  }
  async function share() {
    try {
      await navigator.clipboard.writeText(url)
      copy(url)
    } catch {
      fail('浏览器不允许自动复制。请手动复制二维码下方的地址。')
    }
  }
  return (
    <Modal {...{ close, busy, error }} title="连接手机端" closeLabel="完成" className="qh-mobile-dialog">
      <div className="wide md-link">
        <section className="md-link-top">
          <span>
            <Smartphone size={26} />
          </span>
          <div>
            <h3>青禾人事 · 手机端</h3>
            <p>打卡、交申请、报销和拍照交材料。两端共用账号和数据，按各自权限办理。</p>
          </div>
        </section>
        {!state && !error && <p role="status">正在检查手机入口…</p>}
        {state?.mode === 'demo' && !active && (
          <>
            <a
              className="md-link-help"
              target="_blank"
              rel="noreferrer"
              href={
                'http://' +
                (location.hostname === '127.0.0.1' ? 'localhost' : '127.0.0.1') +
                ':' +
                location.port +
                '/mobile/'
              }
            >
              在电脑另开手机预览，单独登录员工 <ArrowUpRight size={15} />
            </a>
            <h3>
              <Wifi />
              手机和电脑连同一个 Wi-Fi
            </h3>
            {state.addresses.length ? (
              <label className="md-link-pick">
                这台电脑的局域网地址
                <select value={address} disabled={busy} onChange={(e) => pick(e.target.value)}>
                  {state.addresses.map((row) => (
                    <option key={row.address} value={row.address}>
                      {row.address} · {row.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <p>未检测到可用的局域网地址。请连接 Wi-Fi 后重新检查。</p>
            )}
            <p>
              仅在可信网络上体验。开启后，临时地址允许一台手机配对，30 分钟后自动关闭。演示库通过 HTTP
              传输，只能使用虚构数据和样件。
            </p>
            <button
              type="button"
              className="act primary"
              disabled={busy || !address}
              onClick={() => run('open')}
            >
              <Smartphone />
              开启同网演示
            </button>
          </>
        )}
        {active && (
          <div className="md-link-count" role="status">
            <span>
              {active.paired ? (
                <>
                  <CheckCircle2 size={18} />
                  手机已配对
                </>
              ) : (
                <>
                  <Wifi size={18} />
                  等待扫码
                </>
              )}
            </span>
            <time>
              {Math.floor(remaining / 60)} 分 {String(remaining % 60).padStart(2, '0')} 秒后关闭
            </time>
          </div>
        )}
        {url && (
          <div className="md-link-code">
            <QRCodeSVG value={url} level="M" marginSize={4} size={218} title="青禾人事手机入口二维码" />
            <strong>{active ? '扫码后选择员工或主管体验' : '扫码登录企业手机端'}</strong>
            <p>
              {active
                ? '请使用系统相机或浏览器扫码，配对链接限用一次。切勿转发。'
                : '请使用本人账号登录。可从手机浏览器添加到主屏幕。'}
            </p>
            <div>
              <Link size={15} />
              <input aria-label="手机入口地址" value={url} readOnly onFocus={(ev) => ev.target.select()} />
              <button type="button" onClick={share}>
                {copied === url ? (
                  <>
                    <Check size={16} />
                    已复制
                  </>
                ) : (
                  <>
                    <Copy size={16} />
                    复制
                  </>
                )}
              </button>
            </div>
          </div>
        )}
        {active && (
          <>
            <p>
              {active.paired
                ? '手机提交后，在工作台查看“审批中心”或对应业务。要换一台手机，请先关闭再开启。'
                : '若无法连接，请检查 Wi-Fi 的设备隔离设置和电脑防火墙。'}
              关闭弹窗可继续办理，请保持服务运行。需要停止时可再次打开手机端入口。
            </p>
            <button className="act" type="button" disabled={busy} onClick={() => run('stop')}>
              <Power />
              关闭同网演示
            </button>
          </>
        )}
        {state?.mode === 'local' && (
          <>
            <h3>
              <ShieldCheck />
              企业库仅在本机运行
            </h3>
            <p>请由管理员先配置企业 HTTPS 域名、安全 Cookie 和手机入口。完成后这里会显示可扫码的登录地址。</p>
            <a
              className="md-link-help"
              target="_blank"
              rel="noreferrer"
              href="/handbook/index.html#手机与工作台联动"
            >
              部署与扫码说明 <ArrowUpRight size={15} />
            </a>
          </>
        )}
        {state?.mode === 'restricted' && (
          <p>请让管理员在本机的演示工作台开启同网演示。手机端仍须单独选择演示身份。</p>
        )}
        {state?.mode === 'drill' && <p>恢复演练使用独立副本，不能开启同网演示。</p>}
        <div className="md-link-end">
          <a href="/mobile/" target="_blank" rel="noreferrer">
            用当前账号打开手机端 <ArrowUpRight size={15} />
          </a>
          <button type="button" disabled={busy} onClick={() => run()}>
            <RefreshCw size={14} />
            重新检查
          </button>
        </div>
      </div>
    </Modal>
  )
}
