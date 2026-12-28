import React, { useLayoutEffect, useRef, useState } from 'react'
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  LockKeyhole,
  RotateCw,
  ShieldCheck,
  ShieldUser,
  UserRound,
  UsersRound,
  WifiOff,
} from 'lucide-react'
import { api as clientApi, loginNotice } from '../client'
import Art from './Art'
import './visual.css'

const models = [
  ['staff', '员工', UserRound, '打卡、请假，查看自己的申请进度'],
  ['manager', '部门主管', UsersRound, '处理部门内待我审批的假勤申请'],
  ['admin', '管理员', ShieldUser],
]

function Field({ label, icon: Icon, inputRef, children, ...props }) {
  return (
    <div className="mv-auth-field">
      <label htmlFor={props.id}>{label}</label>
      <div>
        <Icon size={19} aria-hidden="true" />
        <input
          ref={inputRef}
          aria-label={label}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          {...props}
        />
        {children}
      </div>
    </div>
  )
}

export default function MobileLogin({ api = clientApi, refresh, info, error, retry, install }) {
  const [activate, setActivate] = useState(false)
  const [user, setUser] = useState('')
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const [code, setCode] = useState('')
  const [shown, show] = useState(false)
  const [caps, setCaps] = useState(false)
  const [busy, wait] = useState('')
  const [message, fail] = useState(loginNotice)
  const [created, done] = useState(false)
  const [help, explain] = useState(false)
  const name = useRef(),
    secret = useRef(),
    activation = useRef(),
    again = useRef(),
    focus = useRef()
  const working = useRef(false)
  const trial = !!info?.trial
  const demo = trial || !!info?.demo
  const enabled = !!info && !info.drill && !trial
  useLayoutEffect(() => {
    if (busy || !focus.current) return
    const next = focus.current
    focus.current = null
    next.current?.focus()
  }, [busy, activate])
  function clearSecrets() {
    setCode('')
    setRepeat('')
    setPassword('')
    show(false)
    setCaps(false)
  }
  function switchForm() {
    setActivate(!activate)
    clearSecrets()
    fail('')
    done(false)
    explain(false)
    focus.current = !user.trim() ? name : activate ? secret : activation
  }
  async function submit(role) {
    if (working.current || busy || !info) return
    if (trial && !['staff', 'manager'].includes(role)) return
    if (role && !demo) return
    if (!role && !user.trim()) {
      fail('请输入登录账号')
      name.current?.focus()
      return
    }
    if (activate && enabled) {
      if (!code.trim()) {
        fail('请输入一次性激活码')
        activation.current?.focus()
        return
      }
      if (password !== repeat) {
        fail('两次输入的密码不一致')
        again.current?.focus()
        return
      }
    }
    working.current = true
    wait(role || 'form')
    fail('')
    done(false)
    try {
      if (activate && enabled && !role) {
        await api('activate', { username: user.trim(), activationCode: code.trim(), password })
        switchForm()
        done(true)
      } else {
        await api(
          'login',
          role ? { username: role, password: 'Qinghe2026!' } : { username: user.trim(), password },
        )
        clearSecrets()
        await refresh()
      }
    } catch (e) {
      fail(e.message || '连接失败，请检查网络后重试。')
      if (!role && !activate && e.status === 401) {
        setPassword('')
        focus.current = secret
      }
    } finally {
      working.current = false
      wait('')
      show(false)
      setCaps(false)
    }
  }

  const detect = (e) => setCaps(e.getModifierState?.('CapsLock'))
  return (
    <main className={'mv-login' + (activate ? ' mv-activating' : '') + (trial ? ' mv-trial' : '')}>
      <div className="mv-login-art">
        <Art />
        <div className="mv-login-toolbar">
          <div className="mv-wordmark">
            <img src="/icon.svg" width="34" height="34" alt="" />
            <span>青禾人事</span>
          </div>
          {install && info && !trial && !activate && (
            <button type="button" onClick={install} disabled={!!busy}>
              <Download size={16} aria-hidden="true" />
              添加到桌面
            </button>
          )}
        </div>
        <p>员工移动工作台</p>
      </div>
      <section className="mv-login-sheet">
        <h1>{trial ? '选择体验身份' : activate ? '激活员工账号' : '欢迎回来'}</h1>
        <p className="mv-login-intro" id="mv-login-intro">
          {trial
            ? '同网演示，仅使用模拟数据'
            : info?.drill
              ? '恢复演练 · 修改仅保存在演练副本'
              : activate
                ? '用管理员发的账号和激活码开通。密码至少 8 位，不能与激活码相同。'
                : '登录你的企业工作台'}
        </p>
        {error && (
          <div className="mv-login-error" role="alert">
            <WifiOff size={18} />
            <span>{error}</span>
            {retry && (
              <button type="button" onClick={retry}>
                <RotateCw size={15} />
                重试
              </button>
            )}
          </div>
        )}
        {!info && !error && (
          <p role="status" className="mv-loading">
            正在连接企业服务…
          </p>
        )}
        {info && !trial && (
          <form
            method="post"
            onSubmit={(ev) => {
              ev.preventDefault()
              submit()
            }}
          >
            <Field
              label="账号"
              id="mv-account"
              icon={UserRound}
              inputRef={name}
              placeholder="登录账号"
              maxLength={32}
              autoComplete="username"
              enterKeyHint="next"
              value={user}
              disabled={!!busy}
              onChange={(e) => {
                setUser(e.target.value)
                fail('')
                done(false)
              }}
            />
            {activate && enabled && (
              <Field
                label="一次性激活码"
                id="mv-code"
                icon={KeyRound}
                inputRef={activation}
                type="password"
                autoComplete="one-time-code"
                enterKeyHint="next"
                maxLength={64}
                placeholder="QH- 开头的激活码"
                value={code}
                disabled={!!busy}
                onChange={(e) => {
                  setCode(e.target.value)
                  fail('')
                }}
              />
            )}
            <Field
              label={activate ? '设置密码' : '密码'}
              id="mv-password"
              inputRef={secret}
              icon={LockKeyhole}
              type={shown ? 'text' : 'password'}
              placeholder={activate ? '至少 8 位' : '登录密码'}
              aria-describedby={activate ? 'mv-login-intro' : undefined}
              autoComplete={activate ? 'new-password' : 'current-password'}
              enterKeyHint={activate ? 'next' : 'go'}
              disabled={!!busy}
              maxLength={128}
              minLength={activate ? 8 : undefined}
              value={password}
              onChange={(e) => {
                setPassword(e.target.value)
                fail('')
              }}
              onKeyDown={detect}
              onKeyUp={detect}
              onBlur={() => setCaps(false)}
            >
              <button
                type="button"
                className="mv-reveal"
                disabled={!!busy}
                aria-label={shown ? '隐藏密码' : '显示密码'}
                aria-pressed={shown}
                onClick={() => show(!shown)}
              >
                {shown ? <EyeOff size={19} /> : <Eye size={19} />}
              </button>
            </Field>
            {caps && (
              <p role="status" className="mv-caps">
                大写锁定已打开
              </p>
            )}
            {activate && enabled && (
              <Field
                label="确认密码"
                id="mv-repeat"
                icon={LockKeyhole}
                inputRef={again}
                type="password"
                autoComplete="new-password"
                enterKeyHint="go"
                value={repeat}
                disabled={!!busy}
                maxLength={128}
                minLength={8}
                placeholder="再次输入新密码"
                onChange={(e) => {
                  setRepeat(e.target.value)
                  fail('')
                }}
              />
            )}
            {message && (
              <div className="mv-login-error" role="alert">
                {message}
              </div>
            )}
            {created && (
              <div role="status" className="mv-login-ok">
                <CheckCircle2 size={17} />
                账号已激活，请使用新密码登录。
              </div>
            )}
            <button className="mv-login-action" disabled={!!busy} type="submit">
              {activate ? (busy ? '正在激活…' : '激活账号') : busy === 'form' ? '正在登录…' : '登录'}
              <ArrowRight aria-hidden="true" size={19} />
            </button>
          </form>
        )}
        {trial && message && (
          <div className="mv-login-error" role="alert">
            {message}
          </div>
        )}
        {enabled && (
          <div className="mv-login-links">
            <button type="button" onClick={switchForm} disabled={!!busy}>
              {activate ? '返回登录' : '激活员工账号'}
            </button>
            <button
              type="button"
              aria-expanded={help}
              aria-controls="mv-login-help"
              onClick={() => explain(!help)}
            >
              登录帮助
              <ChevronDown size={15} />
            </button>
          </div>
        )}
        {enabled && (
          <div className="mv-help" id="mv-login-help" hidden={!help}>
            <p>
              <b>已有初始密码</b>　使用管理员分配的账号和密码直接登录。
            </p>
            <p>
              <b>收到邀请</b>　先激活员工账号，再用设置的新密码登录。激活码过期或遗失，请管理员重新签发。
            </p>
            <p>
              <b>忘记账号或密码</b>　请企业管理员协助核对账号或重置密码。
            </p>
          </div>
        )}
        {demo && !activate && !info.drill && (
          <section className="mv-try">
            {!trial && <h2>快速体验</h2>}
            <div>
              {models
                .filter(([role]) => !trial || role !== 'admin')
                .map(([role, label, Icon, description]) =>
                  trial ? (
                    <div className="mv-trial-role" key={role}>
                      <span className="mv-role-icon">
                        <Icon size={23} aria-hidden="true" />
                      </span>
                      <div>
                        <button
                          type="button"
                          aria-describedby={'mv-role-' + role}
                          disabled={!!busy}
                          onClick={() => submit(role)}
                        >
                          {busy === role ? '登录中…' : label}
                        </button>
                        <small id={'mv-role-' + role}>{description}</small>
                      </div>
                      <ArrowRight size={20} aria-hidden="true" />
                    </div>
                  ) : (
                    <button type="button" key={role} disabled={!!busy} onClick={() => submit(role)}>
                      <span className="mv-role-icon">
                        <Icon size={19} aria-hidden="true" />
                      </span>
                      <span>{busy === role ? '登录中…' : label}</span>
                    </button>
                  ),
                )}
            </div>
          </section>
        )}
        {info && !info.drill && (
          <small className="mv-login-note">
            <ShieldCheck size={16} />
            {trial
              ? '请勿输入真实个人信息'
              : demo
                ? '演示环境 · 请勿录入真实个人信息'
                : '企业内部系统 · 请使用已分配的账号'}
          </small>
        )}
      </section>
    </main>
  )
}
