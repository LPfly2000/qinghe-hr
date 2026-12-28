import React, { useState, useEffect, useId, useRef } from 'react'
import {
  X,
  Cable,
  GraduationCap,
  ListChecks,
  Database,
  BookOpenText,
  ChartBarIncreasing,
  FolderOpen,
  ListFilter,
  HandHeart,
  ArrowUp,
  ArrowDown,
  ChevronUp,
  Settings2,
  CalendarCheck,
  Inbox,
  PanelsTopLeft,
  LayoutDashboard,
  UsersRound,
  Network,
  BriefcaseBusiness,
  CalendarClock,
  CalendarDays,
  ClipboardCheck,
  ChartNoAxesCombined,
  TrendingUp,
  Wallet,
  ScrollText,
  Search,
  Bell,
  Menu,
  ChevronDown,
  ChevronRight,
  LogOut,
  KeyRound,
  Building2,
  PanelLeft,
  ShieldUser,
  ContactRound,
  Sparkles,
  Blocks,
} from 'lucide-react'
import {pageChapter} from '../shared/handbook'
import {Smartphone} from 'lucide-react'
import MobileLink from './MobileLink'
import { permits } from '../shared/pages'
import { Logo } from './home/Brand'
import Dashboard from './home/Dashboard'
import { prefName, readPref, setPref, useSharedPref, useShortcutPrefs } from './home/preferences'
import { actionCatalog, buildOverview } from './home/model'
import Discovery from './home/Discovery.jsx'
import './shell.css'
import './home/dashboard.css'
import './home/startup.css'
import './home/picker.css'

export { Logo, Landscape, Turbine } from './home/Brand'

const NAV = [
  [
    '',
    [
      ['工作台', LayoutDashboard],
      ['消息中心', Inbox],
      ['员工服务', HandHeart],
      ['制度中心', BookOpenText],
      ['员工调研', ChartBarIncreasing],
      ['智能助手', Sparkles],
      ['业务应用', Blocks],
      ['人力报表', PanelsTopLeft],
    ],
  ],
  [
    '组织人事',
    [
      ['员工档案', UsersRound],
      ['档案字段', ListFilter],
      ['人事材料', FolderOpen],
      ['组织架构', Network],
      ['招聘管理', BriefcaseBusiness],
    ],
  ],
  [
    '考勤与审批',
    [
      ['考勤管理', CalendarClock],
      ['排班管理', CalendarDays],
      ['审批中心', ClipboardCheck],
    ],
  ],
  [
    '人才与薪酬',
    [
      ['绩效考核', ChartNoAxesCombined],
      ['晋升管理', TrendingUp],
      ['人才发展', GraduationCap],
      ['薪酬管理', Wallet],
      ['月结管理', CalendarCheck],
    ],
  ],
  [
    '系统设置',
    [
      ['企业设置', Settings2],
      ['账号管理', ShieldUser],
      ['开放接口', Cable],
      ['数据管理', Database],
      ['操作日志', ScrollText],
    ],
  ],
]
const ROLES = { admin: '管理员', manager: '部门主管', staff: '员工' }

function Navigation({ nav, route, data, todo, unread, page, drawer, compact, close }) {
  const [hidden, hide] = useState([])
  const [scroll, setScroll] = useState({ up: false, down: false })
  const rail = useRef()
  const side = useRef()
  const heading = nav.find(([, items]) => items.some(([name]) => name === page))?.[0]
  const closed = (group) => !!group && !(compact && !drawer) && hidden.includes(group)
  const flip = (group) => hide((v) => (v.includes(group) ? v.filter((x) => x !== group) : [...v, group]))
  function measure() {
    const r = rail.current
    if (!r) return
    const up = r.scrollTop > 3,
      down = r.scrollHeight - r.clientHeight - r.scrollTop > 3
    setScroll((x) => (x.up === up && x.down === down ? x : { up, down }))
  }
  function shift(up) {
    const el = rail.current
    el.scrollBy({ top: (up ? -1 : 1) * el.clientHeight * 0.78 })
  }
  function jumpToGroup(index) {
    const title = nav[index]?.[0]
    if (title == null) return
    if (closed(title)) hide((current) => current.filter((item) => item !== title))
    requestAnimationFrame(() => {
      const container = rail.current
      const section = container?.children[index]
      if (!section) return
      container.scrollTop += section.getBoundingClientRect().top - container.getBoundingClientRect().top - 6
      section.querySelector('.qh-destination button')?.focus({ preventScroll: true })
      measure()
    })
  }
  function navigate(e) {
    const buttons = [...rail.current.querySelectorAll('button')].filter((b) => b.getClientRects().length)
    const index = buttons.indexOf(e.target)
    if (index < 0) return
    if (e.key === 'PageUp' || e.key === 'PageDown') {
      e.preventDefault()
      const current = e.target.closest('.qh-nav').dataset.group
      const group = nav.findIndex(([name]) => name === current)
      jumpToGroup(Math.max(0, Math.min(nav.length - 1, group + (e.key === 'PageUp' ? -1 : 1))))
      return
    }
    const keys = {
      Home: 0,
      End: buttons.length - 1,
      ArrowDown: Math.min(index + 1, buttons.length - 1),
      ArrowUp: Math.max(0, index - 1),
    }
    if (Object.hasOwn(keys, e.key)) {
      e.preventDefault()
      buttons[keys[e.key]].focus()
    }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const group = e.target.closest('.qh-nav').dataset.group
      if (!group || (compact && !drawer)) return
      if ((e.key === 'ArrowLeft') !== closed(group)) {
        e.preventDefault()
        e.target.closest('.qh-nav').querySelector('.qh-boundary')?.focus()
        flip(group)
      }
    }
  }
  useEffect(() => {
    const el = rail.current
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    for (const child of el.children) observer.observe(child)
    measure()
    return () => observer.disconnect()
  }, [nav.length, hidden, drawer, compact])
  useEffect(() => {
    hide((v) => (v.includes(heading) ? v.filter((x) => x !== heading) : v))
    const frame = requestAnimationFrame(() => {
      const container = rail.current
      if (!container?.isConnected) return
      const selected = container.querySelector('[aria-current]')
      if (drawer) selected?.focus()
      if (selected) {
        const r = container.getBoundingClientRect()
        const b = selected.getBoundingClientRect()
        if (b.top < r.top || b.bottom > r.bottom)
          container.scrollTop += b.top - r.top - (r.height - b.height) / 2
      }
      measure()
    })
    return () => cancelAnimationFrame(frame)
  }, [page, drawer, heading, compact])
  function trap(e) {
    if (!drawer || e.key !== 'Tab') return
    const focusable = [
      ...side.current.querySelectorAll('button:not(:disabled),select:not(:disabled)'),
    ].filter((b) => b.getClientRects().length)
    const start = focusable[0],
      end = focusable.at(-1)
    if (e.shiftKey && e.target === start) {
      e.preventDefault()
      end.focus()
    } else if (!e.shiftKey && e.target === end) {
      e.preventDefault()
      start.focus()
    }
  }
  return (
    <div
      className="qh-side"
      ref={side}
      role={drawer ? 'dialog' : 'complementary'}
      aria-modal={drawer || undefined}
      aria-label="青禾人事导航"
      onKeyDown={trap}
    >
      <div className="qh-sidehead">
        <button className="qh-brand" aria-label="青禾人事工作台" onClick={() => route('工作台')}>
          <Logo />
          <span>青禾人事</span>
        </button>
        <button className="qh-icon qh-mobile" aria-label="关闭导航菜单" onClick={close}>
          <X size={20} />
        </button>
      </div>
      <nav
        ref={rail}
        aria-label="主导航"
        aria-keyshortcuts="PageUp PageDown"
        onKeyDown={navigate}
        onScroll={measure}
      >
        {nav.map(([title, items]) => (
          <div key={title} className="qh-nav" data-group={title}>
            {title && (
              <h3>
                <button
                  aria-expanded={!closed(title)}
                  className={'qh-boundary' + (heading === title ? ' qh-belongs' : '')}
                  onClick={() => flip(title)}
                >
                  {title}
                  <ChevronDown size={13} />
                </button>
              </h3>
            )}
            {!closed(title) &&
              items.map(([name, Icon]) => (
                <div className="qh-destination" key={name}>
                  <button
                    aria-label={name}
                    aria-description={
                      name === '审批中心' && todo
                        ? todo + ' 项待我审批'
                        : name === '消息中心' && unread
                          ? unread + ' 条未读'
                          : undefined
                    }
                    title={name}
                    aria-current={page === name ? 'page' : undefined}
                    onClick={() => route(name)}
                  >
                    <Icon size={18} strokeWidth={1.85} />
                    <span>{name}</span>
                  </button>
                  {name === '审批中心' && todo > 0 && <b aria-hidden="true">{todo > 99 ? '99+' : todo}</b>}
                  {name === '消息中心' && unread > 0 && (
                    <b aria-hidden="true">{unread > 99 ? '99+' : unread}</b>
                  )}
                </div>
              ))}
          </div>
        ))}
      </nav>
      <div className="qh-foot">
        {scroll.up || scroll.down ? (
          <>
            <label className="qh-rail-jump" title="定位导航分组，焦点在导航时也能使用 PageUp 和 PageDown">
              <select
                aria-label="定位导航分组"
                value=""
                onChange={(e) => jumpToGroup(Number(e.target.value))}
              >
                <option value="" disabled>
                  分组跳转
                </option>
                {nav.map(([name], index) => (
                  <option key={name} value={index}>
                    {name || '工作台与服务'}
                  </option>
                ))}
              </select>
              <ChevronDown size={13} />
            </label>
            <div className="qh-rail-tools">
              <button
                title="向上滚动导航"
                aria-label="向上滚动导航"
                disabled={!scroll.up}
                onClick={() => shift(true)}
              >
                <ChevronUp size={16} />
              </button>
              <button
                title="向下滚动导航"
                aria-label="向下滚动导航"
                disabled={!scroll.down}
                onClick={() => shift(false)}
              >
                <ChevronDown size={16} />
              </button>
            </div>
          </>
        ) : (
          <>
            <span title={data.settings.company}>{data.settings.company}</span>
            <Building2 size={16} aria-hidden="true" />
          </>
        )}
      </div>
    </div>
  )
}

// Discard user-specific UI state when an active session changes role or identity.
export default function Shell(props) {
  return <ShellScreen key={prefName(props.data, 'session')} {...props} />
}

function ShellScreen({ data, page: currentPage, destination, go, open, logout, children,refresh,startChat }) {
  const page = destination || currentPage
  const prefs = useShortcutPrefs(data)
  const [popover, setPopover] = useState('')
  const [phone,setPhone]=useState(false)
  const [drawer, setDrawer] = useState(false)
  const [compact, setCompact] = useState(() => readPref(prefName(data, 'compact')) === true)
  const [guidePref, setGuidePref] = useState(() => readPref(prefName(data, 'guide')))
  useSharedPref(data, 'compact', setCompact)
  useSharedPref(data, 'guide', setGuidePref)
  const previousSearch = useRef(null)
  useEffect(() => {
    previousSearch.current = null
  }, [data.user.department])
  const search = useRef(null),
    drawerTrigger = useRef(null),
    resultsId = useId()
  const top = useRef(null)
  const { user, employees } = data
  const admin = user.role === 'admin',
    personal = user.role === 'staff'
  const nav = NAV.map(([group, items]) => [group, items.filter(([name]) => permits(user.role, name))]).filter(
    ([, items]) => items.length,
  )
  const group = nav.find(([, items]) => items.some(([name]) => name === page))?.[0]
  const mine = employees.find((e) => e.id === user.employeeId)
  const { reviewCount: todo, unread } = data.stats
  function close() {
    setDrawer(false)
    setPopover('')
  }
  const route = (name, filter) => {
    close()
    go(name, filter)
  }
  const edit = (key, row) => {
    close()
    open(key, row)
  }
  const startup = admin && data.stats.startup
  // Keep the checklist until the administrator dismisses it or the session ends.
  // A successful second activation must not make the remaining steps vanish mid-setup.
  const [started, rememberStart] = useState(false)
  const beginning =
    !!startup &&
    !data.demo &&
    !data.drill &&
    (startup.active < 2 || startup.activeAccounts < 2 || !startup.activeScheduled)
  useEffect(() => {
    if (beginning && guidePref == null) rememberStart(true)
  }, [beginning, guidePref])
  const guide = !!startup && (guidePref === true || (guidePref !== false && (beginning || started)))
  async function toggleGuide(value) {
    setPref(prefName(data, 'guide'), value)
    setGuidePref(value)
    close()
    if (value) {
      if (page !== '工作台') await go('工作台')
      window.scrollTo(0, 0)
      requestAnimationFrame(() => document.querySelector('.qh-startup h2')?.focus({ preventScroll: true }))
    } else {
      requestAnimationFrame(() => document.querySelector('.qh-stat')?.focus())
    }
  }
  const toggle = (name) => setPopover((current) => (current === name ? '' : name))
  const pages = nav.flatMap(([, items]) => items)
  const catalog =
    page === '工作台' || popover === 'search'
      ? actionCatalog(data, pages, route, edit, () => toggleGuide(true))
      : null
  const { stats, reminders } = buildOverview(data, route, edit)
  useEffect(() => {
    function key(e) {
      if (e.isComposing || document.querySelector('dialog[open]')) return
      if (e.key === 'Escape') {
        const trigger = top.current?.querySelector('[aria-expanded=true]')
        close()
        if (trigger)
          requestAnimationFrame(() => {
            if (
              !top.current?.querySelector('[aria-expanded=true]') &&
              !document.querySelector('dialog[open]')
            )
              trigger.focus({ preventScroll: true })
          })
      }
      if (
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === 'k' &&
        !document.querySelector('[role=dialog],dialog[open]')
      ) {
        e.preventDefault()
        setDrawer(false)
        setPopover('search')
        top.current?.querySelector('.qh-results input')?.focus()
      }
    }
    function outside(e) {
      if (!top.current?.contains(e.target) || !e.target.closest('.qh-anchor')) setPopover('')
    }
    window.addEventListener('keydown', key)
    window.addEventListener('pointerdown', outside)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('pointerdown', outside)
    }
  }, [])
  useEffect(() => {
    close()
  }, [page])
  useEffect(() => {
    if (!drawer) return
    const desktop = window.matchMedia('(min-width:901px)')
    const dismiss = () => {
      if (desktop.matches) setDrawer(false)
    }
    desktop.addEventListener('change', dismiss)
    return () => {
      desktop.removeEventListener('change', dismiss)
      if (!desktop.matches)
        requestAnimationFrame(() => {
          if (!document.querySelector('dialog[open]') && document.activeElement === document.body)
            drawerTrigger.current?.focus()
        })
    }
  }, [drawer])
  return (
    <div className={'qh-shell' + (compact ? ' qh-compact' : '') + (drawer ? ' qh-open' : '')}>
      {!drawer && (
        <a
          className="qh-skip"
          href="#qh-content"
          onClick={(event) => {
            event.preventDefault()
            document.getElementById('qh-content')?.focus({ preventScroll: true })
            window.scrollTo(0, 0)
          }}
        >
          跳到主内容
        </a>
      )}
      {drawer && <button className="qh-curtain" tabIndex={-1} aria-label="关闭导航" onClick={close} />}
      <Navigation {...{ nav, route, data, todo, unread, page, drawer, compact, close }} />
      <div className="qh-main" inert={drawer}>
        <header
          className="qh-top"
          ref={top}
          onBlur={(e) => {
            const next = e.relatedTarget
            if (next && !next.closest?.('.qh-anchor')?.querySelector('[aria-expanded=true]')) setPopover('')
          }}
        >
          <button
            className="qh-icon qh-desktop"
            aria-label={compact ? '展开导航' : '收起导航'}
            onClick={() => {
              setPref(prefName(data, 'compact'), !compact)
              setCompact(!compact)
            }}
          >
            <PanelLeft size={19} />
          </button>
          <button
            className="qh-icon qh-mobile"
            aria-label="打开导航"
            ref={drawerTrigger}
            aria-expanded={drawer}
            onClick={() => {
              setPopover('')
              setDrawer(true)
            }}
          >
            <Menu size={21} />
          </button>
          <div className="qh-crumb">
            {group && (
              <span>
                {group}
                <ChevronRight size={14} />
              </span>
            )}
            <strong>{page}</strong>
            {data.drill && <small className="qh-demo-tag">演练</small>}
            {data.demo && !data.drill && (
              <small className="qh-demo-tag" title="仅使用模拟数据，请勿填写真实信息">
                演示
              </small>
            )}
          </div>
          <div className="qh-anchor">
            <button
              className="qh-search"
              ref={search}
              aria-label="搜索员工或功能"
              aria-keyshortcuts="Meta+k Control+k"
              aria-expanded={popover === 'search'}
              onClick={() => toggle('search')}
            >
              <Search size={17} />
              <span>搜索员工或功能</span>
            </button>
            <kbd aria-hidden="true">{/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl'} K</kbd>
            {popover === 'search' && (
              <Discovery
                {...{ data, pages, catalog, prefs, route, edit }}
                trigger={search}
                previous={previousSearch.current}
                remember={(value) => {
                  previousSearch.current = value
                }}
              />
            )}
          </div>
          <button className="qh-phone-launch" aria-label="连接手机端" title="连接手机端" onClick={()=>{close();setPhone(true)}}>
            <Smartphone size={17}/><span>手机端</span>
          </button>
          <button className="qh-assist" onClick={() => route('智能助手')}>
            <Sparkles size={17} />
            智能助手
          </button>
          <div className="qh-anchor">
            <button
              className="qh-icon"
              aria-label="工作提醒"
              aria-description={unread ? unread + ' 条未读消息' : reminders.length + ' 项工作提醒'}
              title={unread ? '有 ' + unread + ' 条未读消息' : '工作提醒'}
              aria-expanded={popover === 'alerts'}
              onClick={() => toggle('alerts')}
            >
              <Bell size={20} />
              {!unread && !!reminders.length && <i />}
            </button>
            {!!unread && (
              <b className="qh-unread" aria-hidden="true">
                {unread > 99 ? '99+' : unread}
              </b>
            )}
            {popover === 'alerts' && (
              <div className="qh-pop">
                <strong>工作提醒</strong>
                <button onClick={() => route('消息中心')}>
                  <Inbox size={16} />
                  消息中心 <small>{unread ? unread + ' 条未读' : '全部已读'}</small>
                  <ChevronRight size={15} />
                </button>
                {reminders.slice(unread ? 1 : 0).map(([hint, action]) => (
                  <button key={hint} onClick={action}>
                    {hint}
                    <ChevronRight size={15} />
                  </button>
                ))}
                {!reminders.length && <p>暂无提醒</p>}
              </div>
            )}
          </div>
          <div className="qh-anchor qh-account">
            <div className="qh-user">
              <button
                className="qh-user-trigger"
                aria-label="个人菜单"
                title={(user.name || user.username) + ' · ' + ROLES[user.role]}
                aria-describedby={resultsId + '-identity'}
                aria-expanded={popover === 'account'}
                onClick={() => toggle('account')}
              />
              <span className="qh-avatar" aria-hidden="true">
                {(user.name || user.username).slice(-2)}
              </span>
              <span className="qh-uname" id={resultsId + '-identity'}>
                <span title={user.name || user.username}>{user.name || user.username}</span>
                <small>{ROLES[user.role]}</small>
              </span>
              <ChevronDown size={15} />
            </div>
            {popover === 'account' && (
              <div className="qh-pop">
                <strong>
                  {user.username} · {ROLES[user.role]}
                  <span className="qh-identity-company">{data.settings.company}</span>
                </strong>
                {mine && (
                  <button onClick={() => edit('employees', mine)}>
                    <ContactRound size={16} />
                    个人档案
                  </button>
                )}
                {admin && (
                  <button onClick={() => toggleGuide(true)}>
                    <ListChecks size={16} />
                    企业开通清单
                  </button>
                )}
                <button onClick={() => {close();window.open('/handbook/index.html#'+encodeURIComponent(pageChapter(currentPage)),'_blank','noopener,noreferrer')}}>
                  <BookOpenText size={16} />
                  使用手册
                </button>
                <button className="qh-phone-menu" onClick={()=>{close();setPhone(true)}}>
                  <Smartphone size={16}/>连接手机端
                </button>
                <button onClick={() => edit('sessions')}>
                  <ShieldUser size={16} />
                  登录设备
                </button>
                <button onClick={() => edit('password')}>
                  <KeyRound size={16} />
                  修改密码
                </button>
                <button
                  onClick={() => {
                    close()
                    logout()
                  }}
                >
                  <LogOut size={16} />
                  退出登录
                </button>
              </div>
            )}
          </div>
        </header>
        {phone&&<MobileLink close={()=>setPhone(false)}/>}
        {data.drill && (
          <div className="qh-drill-banner" role="status">
            恢复演练 · 独立副本，修改不会同步生产。已关闭外部接口。
          </div>
        )}
        {popover && <div className="qh-dismiss" aria-hidden="true" />}
        <main className="qh-body" id="qh-content" tabIndex={-1} aria-label={page} aria-busy={!!destination}>
          {!destination && page === '工作台' ? (
            <Dashboard
              menuOpen={!!popover}
              startChat={startChat}
              {...{
                data,
                go: route,
                open: edit,
                personal,
                guide,
                toggleGuide,
                prefs,
                stats,
                catalog,
                refresh,
                reminders,
              }}
            />
          ) : (
            children
          )}
        </main>
      </div>
    </div>
  )
}
