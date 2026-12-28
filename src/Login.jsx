import React, { useState, useEffect, useLayoutEffect, useRef, useId } from 'react'
import {
  ArrowRight,
  UserRound,
  LockKeyhole,
  ShieldCheck,
  Eye,
  EyeOff,
  ShieldUser,
  UsersRound,
  RotateCcw,
} from 'lucide-react'
import { Logo, Turbine } from './home/Brand'
import { api,loginNotice } from './client'
import { Modal } from './ui'
import './login.css'

const roles = [
  ['admin', '管理员', ShieldUser],
  ['manager', '部门主管', UsersRound],
  ['staff', '员工', UserRound],
]
function Meadow() {
  const id = useId(),
    ink = (s) => 'url(#' + id + s + ')'
  const grad = (name, a, b, x = '1', y = '1') => (
    <linearGradient id={id + name} x1="0" x2={x} y1="0" y2={y}>
      <stop stopColor={a} />
      <stop offset="1" stopColor={b} />
    </linearGradient>
  )
  return (
    <svg
      width="100%"
      height="100%"
      preserveAspectRatio="xMidYMax slice"
      viewBox="0 0 520 640"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={id + 'sky'} x1=".35" y1="0" x2=".45" y2="1">
          <stop stopColor="#cbcfff" />
          <stop offset=".55" stopColor="#e7e9ff" />
          <stop offset=".72" stopColor="#fff1e7" />
        </linearGradient>
        {grad('sun', '#ffcf84', '#ffe3ae', '0')}
        {grad('ridge', '#a9abf5', '#e4deff')}
        {grad('violet', '#847cde', '#aaabff')}
        {grad('green', '#b5f3da', '#59bebc')}
        {grad('indigo', '#a292f8', '#534bc5')}
        {grad('front', '#6057cb', '#3f37aa')}
        <clipPath id={id + 'rows'}>
          <path d="M-20 482 Q180 415 560 543 V670H-20Z" />
        </clipPath>
      </defs>
      <path fill={ink('sky')} d="M0 0H520V640H0Z" />
      <circle cx="319" cy="367" r="125" fill="#fff4de" opacity=".22" />
      <circle cx="319" cy="367" r="96" fill="#fff4de" opacity=".46" />
      <circle cx="319" cy="367" r="71" fill={ink('sun')} />
      <g fill="white" opacity=".74">
        <path d="M-25 270q9-4 43-3c5-9 19-9 25-8 7-26 48-28 58-5 23-4 32 2 38 8q32 0 66 8Z" />
        <path d="M248 204q12-5 31-5 14-27 48-8c30-2 36 4 40 8q18 0 34 5Z" />
        <path d="M360 296q22-7 34-8 14-18 30-15c12-10 30-8 36 3q23-2 29 10 12-1 47 10Z" />
        <path d="M185 344q23-4 38-4c10-12 30-11 37-2l35 2 37 4Z" />
      </g>
      <g stroke="#6f73c2" strokeWidth="2.1" fill="none" strokeLinecap="round">
        <path d="M132 325q7-2 12 3 3-7 12-7m9-3q5-2 9 3 4-6 11-6m-11-19q7-2 11 3 3-7 10-7" />
      </g>
      <path fill={ink('ridge')} d="M0 410C81 391 128 350 206 381S346 397 397 365Q452 333 520 309V640H0Z" />
      <path fill="#bebffb" d="M0 383C76 394 146 442 243 404S349 423 405 385Q469 361 520 389V640H0Z" />
      <Turbine x={393} y={289} scale={1.54} angle={22} />
      <Turbine x={461} y={313} scale={0.85} angle={-13} />
      <Turbine x={72} y={350} scale={0.72} angle={-16} />
      <path fill={ink('violet')} d="M0 443C144 437 172 380 321 414Q431 443 520 382V640H0Z" />
      <path fill="#b2a6fb" d="M0 473C131 440 240 426 406 431L520 455V640H0Z" />
      <path fill={ink('green')} d="M0 514Q183 469 315 449Q483 432 520 391V640H0Z" />
      <g fill="none" stroke="#d9ffe8" strokeWidth="1.5" opacity=".8">
        {[0, 8, 19, 32, 49, 69].map((i) => (
          <path key={i} d={`M170 560Q300 ${458 + i} 416 ${445 + i}Q490 ${435 + i} 530 ${401 + i}`} />
        ))}
      </g>
      {[
        [43, 440, 31],
        [61, 437, 49],
        [78, 434, 22],
        [365, 430, 20],
        [377, 429, 33],
        [393, 427, 24],
        [488, 412, 50],
        [514, 396, 72],
      ].map(([x, y, h]) => (
        <g key={x} transform={`translate(${x} ${y}) scale(${h / 40})`}>
          <path d="M0-40C-19-9-11-4 0-6C14-3 16-14 0-40Z" fill="#6261c6" />
          <path d="M0-25V0" strokeWidth="1.8" stroke="#4b50a5" />
        </g>
      ))}
      <path fill="#a291ef" d="M0 466C58 424 214 479 290 471S467 471 520 456V640H0Z" />
      <g clipPath={ink('rows')}>
        <path fill={ink('indigo')} d="M0 418H520V640H0Z" />
        <g fill="none" stroke="#c6c3ff" strokeWidth="1.7" opacity=".75">
          {[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((i) => (
            <path
              key={i}
              d={`M${80 + i * 6} 455 C${198 + i * 7} 476 ${8 + i * 45} 590 ${-320 + i * 86} 667`}
            />
          ))}
        </g>
      </g>
      <path fill="#7162d5" d="M520 489Q438 533 305 544Q130 551 0 608V640H520Z" />
      <path fill={ink('front')} d="M520 526C423 573 334 548 214 585Q135 609 0 620V640H520Z" />
    </svg>
  )
}

function LoginHelp({ close, canActivate, start }) {
  return (
    <Modal
      title="登录帮助"
      close={close}
      closeLabel="返回"
      className="qh-login-help"
      actions={
        canActivate && (
          <button type="button" className="act primary" onClick={start}>
            前往激活
          </button>
        )
      }
    >
      <dl className="wide">
        <dt>第一次登录</dt>
        <dd>
          已有初始密码时直接登录。收到一次性激活码时，选择“激活员工账号”并设置个人密码，再用新密码登录。
        </dd>
        <dt>忘记账号或密码</dt>
        <dd>请联系本企业管理员核对登录账号或重置密码。若你是唯一的管理员，请联系负责维护系统的同事。</dd>
        <dt>激活码无效或已过期</dt>
        <dd>
          核对企业入口和邀请中的账号。已激活的账号可以直接登录。激活码遗失或过期时，请管理员核对邀请并重新发放。
        </dd>
      </dl>
    </Modal>
  )
}

export default function Login({ refresh }) {
  const [help, explain] = useState(false)
  const nameField = useRef()
  const activationField = useRef()
  const repeatField = useRef()
  const pendingFocus = useRef()
  const [drill, setDrill] = useState(false)
  const [activate, setActivate] = useState(false),
    [code, setCode] = useState(''),
    [repeat, setRepeat] = useState(''),
    [done, completed] = useState(false)
  function switchForm() {
    setActivate(!activate)
    setCode('')
    setRepeat('')
    setPass('')
    setError('')
    show(false)
    completed(false)
    setCaps(false)
    pendingFocus.current = !username.trim() ? nameField : activate ? passwordField : activationField
  }
  async function openAccount() {
    if (busy) return
    if (password !== repeat) {
      setError('两次输入的密码不一致')
      repeatField.current?.focus()
      return
    }
    setBusy('activate')
    try {
      await api('activate', { username: username.trim(), activationCode: code.trim(), password })
      switchForm()
      completed(true)
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy('')
    }
  }
  const [demo, setDemo] = useState(null),
    [error, setError] = useState(loginNotice),
    [busy, setBusy] = useState(''),
    [username, setName] = useState(''),
    [password, setPass] = useState('')
  const [reveal, show] = useState(false),
    [caps, setCaps] = useState(false),
    [probe, retry] = useState(0),
    [unreachable, fail] = useState(false)
  const passwordField = useRef()
  const id = useId()
  // Set focus after React switches fields, before the next key or tap can arrive.
  useLayoutEffect(() => {
    if (busy || !pendingFocus.current) return
    const field = pendingFocus.current.current
    pendingFocus.current = null
    field?.focus()
  }, [activate, busy])
  useEffect(() => {
    const ctrl = new AbortController()
    fail(false)
    api('info', undefined, { signal: ctrl.signal })
      .then((x) => {
        setDemo(x.demo)
        setDrill(!!x.drill)
      })
      .catch((e) => {
        if (e.name !== 'AbortError') fail(true)
      })
    return () => ctrl.abort()
  }, [probe])
  async function login(name, pw, isDemo = false) {
    if (busy) return
    setBusy(isDemo ? name : 'manual')
    setError('')
    try {
      await api('login', { username: name.trim(), password: pw })
      await refresh()
    } catch (e) {
      setError(e.message)
      if (!isDemo && e.status === 401) {
        setPass('')
        pendingFocus.current = passwordField
      }
    } finally {
      setBusy('')
      show(false)
      setCaps(false)
    }
  }
  const detect = (e) => setCaps(e.getModifierState('CapsLock'))
  return (
    <main className="qh-login">
      <div className="qh-login-panel">
        <div className="qh-login-visual">
          <Meadow />
          <div className="qh-login-mark">
            <div>
              <Logo size={46} />
              <span>青禾人事</span>
            </div>
            <p>企业人力资源管理系统</p>
          </div>
        </div>
        <section className="qh-sign">
          <h1>{activate ? '激活员工账号' : '欢迎回来'}</h1>
          <p>
            {activate
              ? '使用管理员单独发给你的账号和激活码。'
              : drill
                ? '恢复演练 · 独立副本，修改不会同步生产'
                : '登录你的企业工作台'}
          </p>
          <form
            onSubmit={(ev) => {
              ev.preventDefault()
              if (activate) openAccount()
              else login(username, password)
            }}
          >
            <label htmlFor={id + '-name'}>账号</label>
            <div className="qh-sign-field">
              <UserRound size={18} />
              <input
                ref={nameField}
                id={id + '-name'}
                aria-label="账号"
                autoComplete="username"
                required
                maxLength={32}
                placeholder="登录账号"
                disabled={!!busy}
                value={username}
                onChange={(e) => {
                  setName(e.target.value)
                  setError('')
                }}
              />
            </div>
            {activate && (
              <>
                <label htmlFor={id + '-activation'}>一次性激活码</label>
                <div className="qh-sign-field">
                  <ShieldCheck size={18} />
                  <input
                    ref={activationField}
                    id={id + '-activation'}
                    required
                    type="password"
                    autoComplete="one-time-code"
                    maxLength={64}
                    placeholder="QH- 开头的激活码"
                    value={code}
                    disabled={!!busy}
                    onChange={(ev) => {
                      setCode(ev.target.value)
                      setError('')
                    }}
                  />
                </div>
              </>
            )}
            <label htmlFor={id + '-pass'}>{activate ? '设置密码' : '密码'}</label>
            <div className="qh-sign-field">
              <LockKeyhole size={18} />
              <input
                ref={passwordField}
                id={id + '-pass'}
                aria-label={activate ? '设置密码' : '密码'}
                type={reveal ? 'text' : 'password'}
                autoComplete={activate ? 'new-password' : 'current-password'}
                minLength={activate ? 8 : undefined}
                required
                maxLength={128}
                placeholder={activate ? '至少 8 位，请勿使用激活码' : '登录密码'}
                disabled={!!busy}
                value={password}
                onKeyDown={detect}
                onKeyUp={detect}
                onBlur={() => setCaps(false)}
                onChange={(e) => {
                  setPass(e.target.value)
                  setError('')
                }}
              />
              <button
                type="button"
                disabled={!!busy}
                title={reveal ? '隐藏密码' : '显示密码'}
                aria-label={reveal ? '隐藏密码' : '显示密码'}
                onClick={() => show((v) => !v)}
              >
                {reveal ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
            {activate && (
              <>
                <label htmlFor={id + '-repeat'}>确认密码</label>
                <div className="qh-sign-field">
                  <LockKeyhole size={18} />
                  <input
                    ref={repeatField}
                    id={id + '-repeat'}
                    required
                    type="password"
                    disabled={!!busy}
                    autoComplete="new-password"
                    minLength={8}
                    maxLength={128}
                    placeholder="再次输入刚才的密码"
                    value={repeat}
                    onChange={(ev) => {
                      setRepeat(ev.target.value)
                      setError('')
                    }}
                  />
                </div>
              </>
            )}
            {done && !error && (
              <p role="status" className="qh-enrolled">
                账号已激活，请用刚才设置的密码登录。
              </p>
            )}
            {caps && <small role="status">大写锁定已开启</small>}
            {error && (
              <p className="err" role="alert">
                {error}
              </p>
            )}
            <button className="qh-enter" disabled={!!busy}>
              {activate ? (busy ? '正在激活…' : '激活账号') : busy === 'manual' ? '正在登录…' : '登录'}
              <ArrowRight size={17} />
            </button>
          </form>
          {demo !== null && !drill && (
            <div className="qh-login-tools">
              <button className="qh-switch-login" type="button" disabled={!!busy} onClick={switchForm}>
                {activate ? '返回登录' : '激活员工账号'}
              </button>
              {!demo && (
                <button type="button" disabled={!!busy} aria-haspopup="dialog" onClick={() => explain(true)}>
                  登录帮助
                </button>
              )}
            </div>
          )}
          {help && (
            <LoginHelp
              close={() => explain(false)}
              canActivate={!activate}
              start={() => {
                explain(false)
                switchForm()
              }}
            />
          )}
          {unreachable && (
            <p className="qh-net" role="alert">
              连接服务失败
              <button onClick={() => retry((n) => n + 1)}>
                <RotateCcw size={14} />
                重试
              </button>
            </p>
          )}
          {demo && !activate && (
            <aside className="qh-sign-demo">
              <p>快速体验</p>
              <div>
                {roles.map(([name, role, Icon]) => (
                  <button
                    key={name}
                    disabled={!!busy}
                    aria-label={role}
                    onClick={() => login(name, 'Qinghe2026!', true)}
                  >
                    <Icon size={16} />
                    {busy === name ? '登录中…' : role}
                  </button>
                ))}
              </div>
            </aside>
          )}
          {demo !== null && (
            <small className="qh-sign-note">
              <ShieldCheck size={15} />
              {demo ? '演示环境 · 请勿录入真实个人信息' : '企业内部系统 · 请使用已分配的账号'}
            </small>
          )}
        </section>
      </div>
    </main>
  )
}
