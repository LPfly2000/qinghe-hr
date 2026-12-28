import { androidApp, browserOnly } from './runtime'
import React, { useState, useRef } from 'react'
import {
  AlarmClock,
  Bell,
  BriefcaseBusiness,
  CalendarRange,
  CalendarDays,
  ChevronRight,
  ChartNoAxesCombined,
  ClipboardList,
  ClipboardCheck,
  ClipboardPenLine,
  Clock3,
  ContactRound,
  FileCheck2,
  FolderOpen,
  Headphones,
  KeyRound,
  LayoutGrid,
  ListChecks,
  Monitor,
  Palmtree,
  ReceiptText,
  Search,
  SearchX,
  Smartphone,
  ScanLine,
  Wallet,
  X,
} from 'lucide-react'
import { Badge } from './MobileShell'

// These are destination IDs, not API paths. The same registry powers Today and find-as-you-type.
const entries = {
  leave: ['请假申请', Palmtree, 'teal', '休假 请年假 病假 事假 婚假 产假 陪产假 调休 半天 半班 假条'],
  correction: [
    '补卡申请',
    ClipboardPenLine,
    'orange',
    '补打卡 补签 漏打卡 迟到 考勤异常 忘记打卡 缺卡 修正 签到 签退',
  ],
  overtime: ['加班申请', AlarmClock, 'violet', '延时 加点 工时'],
  schedule: ['我的排班', CalendarRange, 'blue', '班次 班表 排班表 轮班 值班 下周 白班 夜班 晚班 日历'],
  attendance: ['考勤记录', CalendarDays, 'blue', '出勤 历史 月度 考勤统计 打卡记录 异常 工时 早退 迟到'],
  pay: ['我的工资', Wallet, 'violet', '工资条 工资单 工资疑问 收入 明细 实发 薪酬 薪资 发薪 确认工资'],
  expenses: ['费用报销', ReceiptText, 'orange', '发票 费用 差旅 报账 支出 交通费 餐费'],
  materials: ['人事材料', FolderOpen, 'teal', '提交资料 我的文件 证明 合同 证件 收悉 补交 签收 归档'],
  punch: ['考勤打卡', ScanLine, 'violet', '上下班 上班卡 下班卡 签到 签退 考勤机'],
  balances: [
    '假期余额',
    BriefcaseBusiness,
    'blue',
    '剩余年假 年假余额 假期额度 请假天数 休假余额 调休余额 可用额度 还剩多少天',
  ],
  progress: ['我的申请', ClipboardList, 'teal', '审批进度 申请记录 审批记录 进展 撤回 撤销 结果'],
  approvals: ['待我审批', ClipboardCheck, 'violet', '待办 审核 待审 部门审批 主管 审批队列'],
  profile: [
    '我的档案',
    ContactRound,
    'blue',
    '个人 信息 资料 员工档案 个人档案 工号 岗位 部门 入职 个人资料 手机号更正 联系方式',
  ],
  piecework: ['计件报工', Clock3, 'teal', '个人报工 工时 计件 项目 报产 产量'],
  performance: ['绩效自评', ChartNoAxesCombined, 'violet', '考核 目标 打分 评分 评价 考评'],
  policies: ['制度签阅', FileCheck2, 'teal', '公司政策 规章 手册 制度查询 已读 确认阅读 规定'],
  surveys: ['员工调研', ListChecks, 'blue', '满意度 问卷 意见 反馈 调查 填写'],
  support: [
    '人事服务',
    Headphones,
    'orange',
    '咨询 服务台 提问 工单 帮助 联系人事 人力 问题 申请证明 在职证明 社保福利 合同咨询',
  ],
  apps: ['企业表单', LayoutGrid, 'violet', '自建表单 自定义 业务应用 填单 填报 登记 自助'],
  notices: ['消息中心', Bell, 'orange', '提醒 通知 未读 已读 待办 消息列表'],
  devices: [
    '登录设备',
    Smartphone,
    'blue',
    '设备管理 在线设备 登录历史 当前登录 退出其他设备 会话管理 共享电脑',
  ],
  password: ['修改密码', KeyRound, 'violet', '更改密码 更换密码 密码设置 账号安全 改密'],
  install: ['添加到桌面', Smartphone, 'teal', '安装 添加到主屏幕 手机应用 app 桌面图标'],
  desktop: ['打开完整版', Monitor, 'violet', '电脑 网页 桌面版 浏览器 工作台 后台 管理端 完整版系统'],
}

const groups = [
  [
    '考勤与假期',
    ['punch', 'schedule', 'attendance', 'balances', 'leave', 'correction', 'overtime', 'progress'],
  ],
  ['工资与工作', ['pay', 'expenses', 'piecework', 'performance']],
  ['员工服务', ['materials', 'policies', 'surveys', 'support', 'profile', 'apps', 'notices', 'approvals']],
  ['更多入口', ['install', 'desktop']],
]
export const commonServices = [
  'leave',
  'correction',
  'overtime',
  'schedule',
  'attendance',
  'pay',
  'expenses',
  'materials',
]
function canOpen(id, d) {
  if (androidApp && browserOnly(id)) return false
  if (d?.trial && ['desktop', 'install', 'devices', 'password'].includes(id)) return false
  if (d?.demo && id === 'password') return false
  return id !== 'approvals' || ['manager', 'admin'].includes(d?.user?.role) || d?.counts?.approvals > 0
}
function clean(text) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[，。！?？、,·/]/g, ' ')
    .trim()
}
function match(id, query) {
  const [name, , , aliases] = entries[id]
  const hay = clean(name + ' ' + aliases)
  if (query === name) return 4
  if (name.includes(query)) return 3
  if (hay.includes(query)) return 2
  return query.split(/\s+/).every((word) => hay.includes(word)) ? 1 : 0
}
export function ServiceIcon({ id }) {
  const [, Icon, tone] = entries[id] || entries.progress
  return (
    <span className={'mv-glyph mv-' + tone} aria-hidden="true">
      <Icon size={23} strokeWidth={1.9} />
    </span>
  )
}
function target(id, go, install) {
  if (id === 'install' && install) install()
  else go(id)
}
export function ServiceGrid({ ids, data, go, install }) {
  return (
    <div className="mv-service-grid">
      {ids
        .filter((id) => canOpen(id, data))
        .map((id) => {
          const [name] = entries[id]
          const n = id === 'notices' ? data.counts?.unread : id === 'approvals' ? data.counts?.approvals : 0
          return (
            <button key={id} type="button" onClick={() => target(id, go, install)}>
              <span className="mv-icon-wrap">
                <ServiceIcon id={id} />
                <Badge count={n} />
              </span>
              <span>{name}</span>
            </button>
          )
        })}
    </div>
  )
}
export default function QuickServices({ data, go, install }) {
  const [query, setQuery] = useState('')
  const field = useRef(null)
  const q = clean(query)
  const matches = q
    ? groups
        .flatMap(([, ids]) => ids)
        .concat('devices', 'password')
        .filter((id) => canOpen(id, data) && match(id, q))
        .sort((a, b) => match(b, q) - match(a, q))
    : []
  const clear = () => {
    setQuery('')
    field.current?.focus()
  }
  return (
    <div className="mv-directory">
      <div className="mv-search" role="search">
        <Search aria-hidden="true" size={19} />
        <input
          type="search"
          value={query}
          ref={field}
          aria-label="搜索服务"
          enterKeyHint="search"
          placeholder="搜索服务，如请假、工资、报销"
          maxLength={64}
          autoComplete="off"
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return
            if (e.key === 'Escape' && query) {
              e.preventDefault()
              clear()
            }
            if (e.key === 'Enter') {
              e.preventDefault()
              if (matches.length === 1) target(matches[0], go, install)
              else field.current?.blur()
            }
          }}
        />
        {!!query && (
          <button type="button" aria-label="清空搜索" onClick={clear}>
            <X size={17} />
          </button>
        )}
      </div>
      <span className="mv-sr" role="status">
        {q ? '找到 ' + matches.length + ' 项服务' : ''}
      </span>
      {q ? (
        matches.length ? (
          <section className="mv-group">
            <h2>
              搜索结果 <small>{matches.length} 项</small>
            </h2>
            <div className="mv-paper">
              <ServiceGrid ids={matches} data={data} go={go} install={install} />
            </div>
          </section>
        ) : (
          <section className="mv-empty-search">
            <SearchX size={36} strokeWidth={1.6} />
            <h2>没有找到相关服务</h2>
            <p>试试“假期余额”“工资条”或“工单”</p>
            <button type="button" onClick={() => go('support')}>
              咨询人事 <ChevronRight size={17} />
            </button>
          </section>
        )
      ) : (
        groups
          .filter(([, ids]) => ids.some((id) => canOpen(id, data)))
          .map(([title, ids], i) => (
            <section key={title} className="mv-group">
              <h2>{title}</h2>
              <div className="mv-paper">
                {i === groups.length - 1 ? (
                  <div className="mv-extra-links">
                    {ids.map((id) => (
                      <button type="button" key={id} onClick={() => target(id, go, install)}>
                        <ServiceIcon id={id} />
                        {entries[id][0]}
                        <ChevronRight size={16} aria-hidden="true" />
                      </button>
                    ))}
                  </div>
                ) : (
                  <ServiceGrid ids={ids} data={data} go={go} />
                )}
              </div>
            </section>
          ))
      )}
    </div>
  )
}
