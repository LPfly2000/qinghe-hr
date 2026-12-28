import { androidApp, browserOnly } from './runtime'
import { useCallback, useEffect, useRef, useState } from 'react'

export const titles = {
  today: '今日',
  chat: '问青禾',
  services: '办事',
  progress: '进度',
  me: '我的',
  punch: '上下班打卡',
  attendance: '考勤记录',
  schedule: '我的排班',
  leave: '请假申请',
  overtime: '加班申请',
  correction: '补卡申请',
  approvals: '待我审批',
  request: '申请详情',
  notices: '消息中心',
  profile: '个人档案',
  pay: '我的工资',
  balances: '假期余额',
  materials: '人事材料',
  expenses: '费用报销',
  piecework: '计件报工',
  install: '添加到桌面',
  support: '人事服务',
  policies: '制度签阅',
  surveys: '员工调研',
  performance: '绩效自评',
  apps: '企业表单',
  devices: '登录设备',
  password: '修改密码',
}
function initial() {
  const key = location.hash.slice(1)
  if (androidApp && browserOnly(key)) return 'today'
  return Object.hasOwn(titles, key) && key !== 'request' ? key : 'today'
}
const hash = (page) => location.pathname + (page === 'today' ? '' : '#' + page)
export function useNavigation() {
  const [entry, setEntry] = useState(() => ({ page: initial(), params: {}, stamp: 0 }))
  const here = useRef(entry),
    routes = useRef(new Map()),
    count = useRef(0),
    handler = useRef(null)
  const dirty = useRef(false)
  const setDirty = useCallback((value) => {
    dirty.current = !!value
  }, [])
  const setBackHandler = useCallback((next) => {
    handler.current = next
  }, [])
  const guard = () => !dirty.current || window.confirm('还有未提交的内容，确定放弃并离开吗？')
  function display(next) {
    dirty.current = false
    handler.current = null
    here.current = next
    setEntry(next)
    routes.current.set(next.stamp, next)
    if (routes.current.size > 60) routes.current.delete(routes.current.keys().next().value)
    window.scrollTo(0, 0)
  }
  function navigate(page, params = {}, replace = false) {
    if (androidApp && browserOnly(page)) return
    if (!guard()) return
    if (page === 'desktop') {
      location.assign('/')
      return
    }
    if (!Object.hasOwn(titles, page)) return
    const next = { page, params, stamp: ++count.current }
    const write = replace ? 'replaceState' : 'pushState'
    history[write]({ mobile: next.stamp }, '', hash(page))
    display(next)
  }
  function back() {
    if (!guard()) return
    if (handler.current && handler.current() !== false) return
    dirty.current = false
    if (here.current.stamp && routes.current.size > 1) history.back()
    else navigate('today', {}, true)
  }
  function reset() {
    routes.current.clear()
    dirty.current = false
    count.current = 0
    history.replaceState({ mobile: 0 }, '', hash('today'))
    display({ page: 'today', params: {}, stamp: 0 })
  }
  useEffect(() => {
    const first = here.current
    // Routes contain only the screen name. IDs and drafts never enter browser
    // history, permanent storage or the referrer of a shared link.
    routes.current.set(first.stamp, first)
    history.replaceState({ mobile: first.stamp }, '', hash(first.page))
    const pop = (ev) => {
      if (location.hash === '#mobile-content') {
        document.querySelector('#mobile-content')?.focus()
        history.replaceState({ mobile: here.current.stamp }, '', hash(here.current.page))
        return
      }
      const allowed = guard()
      if (!allowed || (handler.current && handler.current() !== false)) {
        history.pushState({ mobile: here.current.stamp }, '', hash(here.current.page))
        return
      }
      const restore = routes.current.get(ev.state?.mobile)
      if (restore && hash(restore.page) === location.pathname + location.hash) display(restore)
      else navigate(initial(), {}, true)
    }
    const warn = (event) => {
      if (dirty.current) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    window.addEventListener('popstate', pop)
    window.addEventListener('beforeunload', warn)
    return () => {
      window.removeEventListener('popstate', pop)
      window.removeEventListener('beforeunload', warn)
    }
  }, [])
  return {
    ...entry,
    currentRoute: () => here.current.stamp,
    go: navigate,
    replace: (to, p) => navigate(to, p, true),
    back,
    setDirty,
    setBackHandler,
    reset,
  }
}
