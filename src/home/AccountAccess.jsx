import React, { useState } from 'react'
import { CircleHelp, ShieldAlert } from 'lucide-react'
import { roles } from '../shared'
import { Modal } from '../ui'
import './accountAccess.css'

// The account list, editor and elevated-access confirmation all use the same wording.
const access = {
  admin: {
    summary: '全公司 · 含薪资和材料',
    title: '管理员 · 全公司',
    detail: '可管理全员薪资、全部人事材料和账号权限，操作数据备份，签发与撤销接口密钥。',
    note: '仅授予确有需要的负责人。本人申请、工资和名下材料仍需他人复核。',
  },
  manager: {
    summary: '同部门 · 薪资和材料限本人',
    title: '部门主管 · 同部门',
    detail: '可查看同部门员工档案，管理考勤、排班和绩效，按流程审批。范围覆盖同部门，不限于直属下属。',
    note: '无权查看他人薪资和人事材料。调部门后管理范围随之变化。',
  },
  staff: {
    summary: '本人 · 已分发内容',
    title: '员工 · 本人',
    detail: '可查本人档案、人事材料和已发布的工资单，办理个人申请，使用向本人开放的制度、调研和员工服务。',
    note: '无权管理其他员工或分配账号权限。',
  },
}

export const accessSummary = (role) => access[role]?.summary || '请核对账号权限'

export function grantConfirmation(row, employee, { previous, enable = false, create = false } = {}) {
  const role = enable ? previous : row.role
  const operation = enable ? '启用账号' : create ? '新增账号' : '调整账号'
  const who = [employee?.name, employee?.code, employee?.department].filter(Boolean).join(' · ')
  const change = !enable && previous && previous !== role
  const lines = [
    '确认' + operation + ' ' + row.username + '？',
    who,
    (change ? roles[previous] + ' → ' : '') + access[role].title,
    access[role].detail,
    access[role].note,
  ]
  if (enable) lines.push('已撤销的接口密钥不会恢复。若需接入其他应用，请管理员重新签发。')
  if (!enable && !create) {
    if (row.disabled) lines.push('此账号仍将保持停用。')
    if (previous === 'admin') lines.push('该账号签发的待激活邀请将失效。')
    lines.push('该账号所有登录会话和接口密钥将立即失效。')
  }
  return lines.filter(Boolean).join('\n')
}

function RoleCard({ role, previous, department, disabled, own, id, editing, dirty }) {
  const meta = access[role]
  const elevated = role === 'admin'
  const changing = previous && previous !== role
  return (
    <div
      className={'wide qh-account-scope' + (elevated ? ' is-admin' : '')}
      id={id}
      role={editing ? 'status' : undefined}
      aria-atomic={editing ? true : undefined}
    >
      <strong>
        {elevated && <ShieldAlert size={16} aria-hidden="true" />}
        {changing ? roles[previous] + ' → ' : ''}
        {meta.title}
        {role === 'manager' && department ? '（' + department + '）' : ''}
      </strong>
      <p>{meta.detail}</p>
      <p>{meta.note}</p>
      {editing &&
        (own ? (
          <p>本人账号仅可查看。修改密码请使用个人菜单。</p>
        ) : (
          previous && (
            <p className="qh-account-impact">
              {disabled ? '当前已停用。保存后仍需另行启用。' : ''}
              {dirty ? '请先保存修改，再切换账号状态。' : ''}
              修改角色或重置密码会使该账号的登录会话与接口密钥失效。
            </p>
          )
        ))}
    </div>
  )
}

export function AccountScope(props) {
  return <RoleCard {...props} editing />
}

export function AccessGuide() {
  const [show, toggle] = useState(false)
  return (
    <>
      <button
        type="button"
        className="link qh-account-help"
        aria-haspopup="dialog"
        onClick={() => toggle(true)}
      >
        <CircleHelp size={15} aria-hidden="true" /> 权限说明
      </button>
      {show && (
        <Modal title="账号权限说明" close={() => toggle(false)} className="qh-account-guide">
          <p className="wide">
            邀请激活默认为员工。需要更多权限时，请在账号列表选择“管理”，核对员工和部门后再调整角色。
          </p>
          {['staff', 'manager', 'admin'].map((role) => (
            <RoleCard role={role} key={role} />
          ))}
        </Modal>
      )}
    </>
  )
}

export function NoAccountPeople({ open, invitation = false }) {
  return (
    <div className="wide qh-account-empty">
      <strong>{invitation ? '暂时没有可邀请的员工' : '当前没有可新增账号的员工'}</strong>
      <p>
        每位员工只能有一个账号。已有账号或需要重新启用时，请在账号列表中选择“管理”。
        {invitation && '待入职的员工需等到入职当天再邀请。'}
      </p>
      <p>还没建档的新同事，可先添加员工或导入花名册，再回到这里开通账号。</p>
      <div className="buttons">
        <button type="button" className="act primary" onClick={() => open('employees')}>
          添加同事
        </button>
        <button type="button" className="act" onClick={() => open('import')}>
          导入花名册
        </button>
      </div>
    </div>
  )
}
