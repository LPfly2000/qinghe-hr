import { androidApp } from './runtime'
import React, { useState } from 'react'
import { Share, EllipsisVertical, Smartphone, CircleCheck, ArrowRight } from 'lucide-react'
let installEvent
if (!androidApp)
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault()
    installEvent = event
  })
if (!androidApp && 'serviceWorker' in navigator && window.isSecureContext && import.meta.env.PROD) {
  window.addEventListener('load', () =>
    navigator.serviceWorker
      .register('/mobile/worker.js', { scope: '/mobile/', updateViaCache: 'none' })
      .catch(() => {}),
  )
}
export default function Install({ back, data }) {
  const [standalone, installed] = useState(
    () => window.matchMedia('(display-mode: standalone)').matches || !!navigator.standalone,
  )
  const [canInstall, can] = useState(Boolean(installEvent))
  async function ask() {
    const prompt = installEvent
    if (!prompt) return
    installEvent = null
    can(false)
    try {
      await prompt.prompt()
      const answer = await prompt.userChoice
      if (answer.outcome === 'accepted') installed(true)
    } catch {}
  }
  return (
    <div className="md-stack">
      <section className="md-card md-install">
        <img src="/mobile/touch.png" width="62" height="62" alt="" />
        <h2>青禾人事</h2>
        <p>{standalone ? '已在独立窗口中打开。' : '添加后，轻触主屏幕图标即可进入企业服务。'}</p>
        {standalone ? (
          <strong>
            <CircleCheck size={17} />
            已打开
          </strong>
        ) : canInstall ? (
          <button type="button" className="md-primary" onClick={ask}>
            添加青禾人事
          </button>
        ) : null}
      </section>
      {!standalone &&
        (!window.isSecureContext || data?.trial ? (
          <div className="md-note">当前是临时体验地址。正式安装请使用企业提供的 HTTPS 手机入口。</div>
        ) : (
          <>
            <section className="md-card">
              <h2>
                <Share /> iPhone 或 iPad
              </h2>
              <p>
                在 Safari 中打开企业手机入口，轻触分享按钮，选择“添加到主屏幕”。如有“作为网页 App
                打开”开关，请保持开启，再轻触“添加”。
              </p>
            </section>
            <section className="md-card">
              <h2>
                <EllipsisVertical /> Android
              </h2>
              <p>在 Chrome 打开本站，轻触右上方菜单，选择“安装应用”或“添加到主屏幕”，再按提示确认。</p>
            </section>
          </>
        ))}
      <div className="md-hint">
        <Smartphone size={17} />
        需要联网才能查看和提交数据。请在自己的设备上安装，公用设备用完请退出登录。
      </div>
      <button type="button" className="md-secondary" onClick={back}>
        返回青禾人事 <ArrowRight size={17} />
      </button>
    </div>
  )
}
