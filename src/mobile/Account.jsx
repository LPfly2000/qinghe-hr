import { androidApp } from './runtime'
import React, { useEffect, useState } from 'react'
import {
  ArrowRight,
  Bell,
  CalendarCheck2,
  CheckCheck,
  ChevronRight,
  ContactRound,
  Download,
  Headphones,
  KeyRound,
  LogOut,
  Monitor,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  UserRound,
  Wallet,
} from 'lucide-react'
import {
  useRead,
  Read,
  ErrorLine,
  Empty,
  Tag,
  PageBar,
  OptionTabs,
  Facts,
  Field,
  useDirty,
  short,
} from './blocks'
const roles = { staff: '员工', manager: '部门主管', admin: '管理员' }
function PersonalCard({ data }) {
  return (
    <div className="md-card md-profile">
      <span aria-hidden="true">{Array.from(data.user.name).slice(-2).join('')}</span>
      <div>
        <h2>
          {data.user.name} <Tag>{roles[data.user.role]}</Tag>
        </h2>
        <p>
          {data.user.department} · {data.profile.code}
        </p>
        <small>{data.company}</small>
      </div>
    </div>
  )
}
function Me({ data, go, api, notify, offline }) {
  const [busy, wait] = useState(false)
  async function logout() {
    if (busy || !window.confirm('退出此设备上的账号？')) return
    wait(true)
    try {
      await api('logout', {})
    } catch (e) {
      notify(e.message)
      wait(false)
    }
  }
  const menu = (rows) => (
    <section className="md-card md-menu">
      {rows.filter(Boolean).map(([page, title, Icon, n]) => (
        <button type="button" key={page} onClick={() => go(page)}>
          <span>
            <Icon size={18} />
          </span>
          {title}
          {n > 0 && <Tag>{n + ' 条未读'}</Tag>}
          <ChevronRight />
        </button>
      ))}
    </section>
  )
  return (
    <div className="md-stack">
      <PersonalCard data={data} />
      {menu([
        ['profile', '个人档案', ContactRound],
        ['notices', '消息中心', Bell, data.counts.unread],
        ['balances', '假期余额', CalendarCheck2],
        ['pay', '我的工资', Wallet],
        ['support', '人事服务', Headphones],
      ])}
      {!data.trial ? (
        menu([
          ['devices', '登录设备', Smartphone],
          !data.demo && ['password', '修改密码', KeyRound],
          !androidApp && ['install', '添加到桌面', Download],
          !androidApp && ['desktop', '打开完整版', Monitor],
        ])
      ) : (
        <div className="md-note">临时同网演示只使用模拟数据。关闭电脑上的同网演示后，此连接将失效。</div>
      )}
      <button type="button" className="md-negative" disabled={busy} onClick={logout}>
        <LogOut size={18} />
        退出登录
      </button>
      {offline && <p className="md-stamp">网络中断时无法在服务器上撤销登录，请恢复连接后再退出。</p>}
    </div>
  )
}
function Profile({ data, api, offline, setDirty, refresh, go }) {
  const r = data.profile
  const list = useRead(api, 'service/inbox?kind=phone&pageSize=5', data.revision)
  const [phone, set] = useState(''),
    [error, fail] = useState(''),
    [busy, wait] = useState(false)
  useDirty(setDirty, phone)
  async function send(e) {
    e.preventDefault()
    if (
      busy ||
      offline ||
      !/^1[3-9]\d{9}$/.test(phone) ||
      !window.confirm('申请将本人手机号更正为 ' + phone + '？需由人事复核后生效。')
    )
      return
    wait(true)
    fail('')
    try {
      await api('service', { action: 'phone', phone, version: r.version })
      set('')
      list.retry()
      await refresh().catch(() => {})
    } catch (e) {
      fail(e.message)
      list.retry()
    } finally {
      wait(false)
    }
  }
  return (
    <div className="md-stack">
      <PersonalCard data={data} />
      <div className="md-card">
        <h2>
          <UserRound /> 任职信息
        </h2>
        <Facts
          rows={[
            ['岗位', r.position],
            ['职级', r.level],
            ['入职日期', r.hireDate],
            ['状态', r.status],
            ['手机号', r.phone || '未登记'],
          ]}
        />
      </div>
      <Read request={list}>
        {(result) => (
          <>
            {result.rows.some((row) => row.status === '待核对') ? (
              <p className="md-note" role="status">
                手机更正申请已提交，等待人事核对。
              </p>
            ) : result.canSubmit ? (
              <form onSubmit={send} className="md-card md-fields">
                <Field title="申请更正手机号" hint="核对通过后，个人档案将同步修改。">
                  <input
                    type="tel"
                    autoComplete="off"
                    disabled={busy}
                    inputMode="numeric"
                    required
                    maxLength={11}
                    pattern="1[3-9][0-9]{9}"
                    placeholder="填写 11 位大陆手机号"
                    value={phone}
                    onChange={(e) => {
                      set(e.target.value)
                      fail('')
                    }}
                  />
                </Field>
                <ErrorLine text={error} />
                <button
                  className="md-secondary"
                  disabled={offline || busy || phone === r.phone || !/^1[3-9]\d{9}$/.test(phone)}
                >
                  提交更正
                </button>
              </form>
            ) : (
              <p className="md-note">需要其他管理员核对，暂不能提交手机更正。</p>
            )}
            {!!result.rows.length && (
              <section className="md-card">
                <h2>最近的手机号更正</h2>
                {result.rows.map((row) => (
                  <header key={row.id}>
                    <time>{short(row.updated)}</time>
                    <Tag>{row.status}</Tag>
                  </header>
                ))}
              </section>
            )}
          </>
        )}
      </Read>
      <button className="md-secondary" onClick={() => go('support')}>
        其他信息有误，联系人事
      </button>
    </div>
  )
}
const loginTime = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  hourCycle: 'h23',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
})
function Devices({ api, offline }) {
  const [busy, wait] = useState(false),
    [error, fail] = useState('')
  const result = useRead(api, 'sessions')
  async function close(row) {
    if (
      busy ||
      offline ||
      result.loading ||
      !window.confirm(
        row
          ? '让 ' +
              (row.device || '其他设备') +
              ' 的这次登录退出？' +
              (row.issued ? '\n登录时间 ' + row.issued + '（北京时间）' : '')
          : '退出除当前登录之外的所有设备？',
      )
    )
      return
    wait(true)
    fail('')
    try {
      await api('sessions/close', row ? { sid: row.sid } : { others: true })
      result.retry()
    } catch (e) {
      fail(e.message)
      result.retry()
    } finally {
      wait(false)
    }
  }
  return (
    <div className="md-stack">
      <Read request={result}>
        {(r) => (
          <>
            <div className="md-section">
              <h2>已登录设备</h2>
              <span role="status">共 {r.rows.length} 次登录</span>
            </div>
            <p className="md-hint">
              <ShieldCheck />
              空闲 {r.idleMinutes} 分钟自动退出。
              {r.maxDevices ? '最多同时登录 ' + r.maxDevices + ' 台设备。' : ''}
            </p>
            {r.rows.map((row) => (
              <div className="md-card" key={row.sid}>
                <header>
                  <h3>{row.device || '历史登录'}</h3>
                  {row.current ? <Tag>当前设备</Tag> : null}
                </header>
                <p>
                  {row.issued || '时间未知'} 登录 · 北京时间
                  {(row.idleAt || row.expires) && (
                    <>
                      <br />
                      如无操作，{loginTime.format(row.idleAt || row.expires)} 到期
                    </>
                  )}
                </p>
                {!row.current && (
                  <button
                    className="md-negative"
                    disabled={busy || offline || result.loading}
                    onClick={() => close(row)}
                  >
                    退出此设备
                  </button>
                )}
              </div>
            ))}
            <ErrorLine text={error} />
            {r.rows.length > 1 && (
              <button
                className="md-secondary"
                disabled={busy || offline || result.loading}
                onClick={() => close()}
              >
                退出其他所有设备
              </button>
            )}
            <button className="md-link" disabled={busy || offline || result.loading} onClick={result.retry}>
              <RefreshCw size={16} />
              刷新设备列表
            </button>
          </>
        )}
      </Read>
    </div>
  )
}
function Password({ api, offline, setDirty, replace, notify, data }) {
  const admin = data.user.role === 'admin'
  const warning = admin ? '你签发的待激活邀请也会失效，需重新邀请。' : ''
  const [oldPassword, old] = useState(''),
    [password, next] = useState(''),
    [repeat, again] = useState('')
  const [error, fail] = useState(''),
    [busy, wait] = useState(false)
  useDirty(setDirty, oldPassword || password || repeat)
  async function change(e) {
    e.preventDefault()
    if (password !== repeat) {
      fail('两次新密码不一致')
      return
    }
    if (password.trim().length < 8) {
      fail('除首尾空格外，新密码至少需要 8 位。')
      return
    }
    if (password === oldPassword) {
      fail('请设置与原密码不同的新密码。')
      return
    }
    if (busy || offline || !window.confirm('保存新密码并退出其他设备？' + warning)) return
    wait(true)
    fail('')
    try {
      await api('password', { oldPassword, password })
      setDirty(false)
      replace('me')
      notify('密码已更新，其他设备已退出')
    } catch (e) {
      if (!e.status || e.status >= 500 || e.status === 200) {
        old('')
        next('')
        again('')
        fail('改密结果尚未确认。请恢复连接，在其他设备上尝试用新密码登录，确认前不要重复改密。')
      } else fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <form className="md-stack" onSubmit={change}>
      <div className="md-card md-fields">
        {[
          ['原密码', oldPassword, old],
          ['新密码', password, next],
          ['确认新密码', repeat, again],
        ].map(([name, v, set], i) => (
          <Field key={name} title={name}>
            <input
              type="password"
              minLength={8}
              maxLength={128}
              required
              disabled={busy}
              value={v}
              autoComplete={i ? 'new-password' : 'current-password'}
              onChange={(e) => {
                set(e.target.value)
                fail('')
              }}
            />
          </Field>
        ))}
        <p>密码长度 8 至 128 位。修改后保留本次登录，其他登录会话将退出。已有接口密钥不受影响。</p>
        {admin && <p className="md-note">{warning}</p>}
      </div>
      <ErrorLine text={error} />
      <button className="md-primary" disabled={busy || offline}>
        保存新密码
      </button>
    </form>
  )
}
function Notices({ data, api, go, offline, notify, refresh }) {
  const [n, page] = useState(1),
    [filter, change] = useState('all'),
    [busy, wait] = useState(false),
    [error, fail] = useState('')
  const incoming = useRead(
    api,
    'list/notices?pageSize=12&page=' + n + (filter === 'unread' ? '&unread=1' : ''),
    data.revision,
  )
  useEffect(() => {
    if (n > 1 && incoming.value && !incoming.value.items.length) page(n - 1)
  }, [n, incoming.value])
  async function read(row) {
    if (busy || offline) return
    wait(true)
    fail('')
    try {
      if (!row?.seenAt) await api('read', row ? { id: row.id } : { all: true })
      await refresh().catch(() => {})
      if (!row) {
        notify('消息已全部标为已读')
        return
      }
      const { kind, target } = row
      if (kind === 'transferred' && !target) return
      const dest = {
        requests: 'request',
        reviews: 'performance',
        policy: 'policies',
        survey: 'surveys',
        material: 'materials',
        payroll: 'pay',
        payroll_void: 'pay',
        piecework: 'piecework',
        leaveDesk: 'balances',
        schedule: 'schedule',
      }
      if (kind === 'attendanceAlert') {
        const { item } = await api('dispatch/item?id=' + encodeURIComponent(target))
        if (item.employeeId !== data.user.employeeId) throw Error('此提醒不属于当前登录人')
        if (item.canApply) go('correction', { startDate: item.date })
        else if (item.pending?.length) go('request', { id: item.pending[0].id })
        else {
          go('attendance', { date: item.date })
          notify(item.resolved ? '这条考勤已处理' : item.blockedReason || '请核对实际考勤')
        }
      } else if (dest[kind]) go(dest[kind], { id: target })
      else if (kind === 'service') go(/手机|号码/.test(row.title) ? 'profile' : 'support', { id: target })
      else if (kind === 'record') go(/报销|费用/.test(row.title) ? 'expenses' : 'apps')
      else notify('已标为已读。此事项请在电脑工作台查看。')
    } catch (e) {
      fail(e.message)
    } finally {
      wait(false)
    }
  }
  return (
    <div className="md-stack">
      <div className="md-section">
        <h2>{data.counts.unread} 条未读</h2>
        <button
          type="button"
          className="md-link"
          disabled={!data.counts.unread || busy || offline}
          onClick={() => read()}
        >
          <CheckCheck size={17} />
          全部已读
        </button>
      </div>
      <OptionTabs
        label="阅读状态"
        value={filter}
        items={[
          ['all', '全部消息'],
          ['unread', '未读消息'],
        ]}
        onChange={(id) => {
          change(id)
          page(1)
        }}
      />
      <ErrorLine text={error} />
      <Read request={incoming}>
        {(r) => (
          <>
            {!r.items.length && <Empty icon={Bell}>没有{filter === 'unread' ? '未读' : ''}消息。</Empty>}
            {r.items.map((row) =>
              row.kind === 'transferred' && !row.target ? (
                <article
                  key={row.id}
                  className={'md-card md-record md-transferred' + (row.seenAt ? '' : ' md-unread')}
                >
                  <header>
                    <h3>原事项已移交</h3>
                  </header>
                  <p>当前无权查看此事项，如需核对请联系人事。</p>
                  <footer>
                    <time>{short(row.createdAt)}</time>
                    {row.seenAt ? (
                      <span>已读</span>
                    ) : (
                      <button
                        type="button"
                        className="md-link"
                        disabled={busy || offline}
                        onClick={() => read(row)}
                      >
                        标为已读
                      </button>
                    )}
                  </footer>
                </article>
              ) : (
                <button
                  className={'md-card md-record' + (row.seenAt ? '' : ' md-unread')}
                  key={row.id}
                  disabled={busy || offline}
                  onClick={() => read(row)}
                >
                  <header>
                    <h3>{row.title}</h3>
                  </header>
                  <p>{row.body}</p>
                  <footer>
                    <time>{short(row.createdAt)}</time>
                    <ArrowRight size={16} />
                  </footer>
                </button>
              ),
            )}
            <PageBar result={r} set={page} />
          </>
        )}
      </Read>
    </div>
  )
}
export default function Account(props) {
  const { page, data } = props
  const View =
    page === 'notices'
      ? Notices
      : page === 'profile'
        ? Profile
        : page === 'devices' && !data.trial
          ? Devices
          : page === 'password' && !data.demo && !data.trial
            ? Password
            : Me
  return <View {...props} />
}
