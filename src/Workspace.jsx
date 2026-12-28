import React,{Suspense} from 'react'
import {deferred as lazy,deferred as named} from './defer'
const Days = named(()=>import('./Attendance'),'Attendance')
const Requests = lazy(()=>import('./Requests'))
const Extensions = lazy(()=>import('./Extensions'))
const Directory = lazy(()=>import('./Directory'))
const pages = {
 '制度中心':lazy(()=>import('./Policies')),
 '员工调研':lazy(()=>import('./Surveys')),
 '人事材料':lazy(()=>import('./Materials')),
 '档案字段':lazy(()=>import('./Attributes')),
 '员工档案':Directory, '账号管理':Directory,
 '考勤管理':Days, '排班管理':Days, '审批中心':Requests, '晋升管理':Requests,
 '业务应用':Extensions, '智能助手':lazy(()=>import('./Assistants')),
 '薪酬管理':lazy(()=>import('./Payroll')), '月结管理':lazy(()=>import('./Closing')),
 '招聘管理':lazy(()=>import('./Recruiting')), '组织架构':lazy(()=>import('./Organization')),
 '人才发展':lazy(()=>import('./Talent')), '员工服务':lazy(()=>import('./EmployeeService')),
 '绩效考核':lazy(()=>import('./Performance')), '数据管理':lazy(()=>import('./Storage')),
 '开放接口':lazy(()=>import('./Integrations')), '人力报表':lazy(()=>import('./Reports')),
 '企业设置':named(()=>import('./Administration'),'Settings'),
 '消息中心':named(()=>import('./Administration'),'Messages'),
 '操作日志':named(()=>import('./Administration'),'Logs'),
}
export default function Workspace(props) {
 const Page=pages[props.page]
 if(!Page)return <div className="work"><h1>暂时无法打开该页面</h1><button className="act" onClick={()=>props.go('工作台')}>返回工作台</button></div>
 return <Suspense fallback={<div className="switching-page" role="status">正在打开{props.page}…</div>}><Page {...props} filter={props.initialFilter}/></Suspense>
}

export const preparePage=page=>pages[page]?.preload?.()
