import React,{Suspense} from 'react'
import {deferred as lazy,deferred as named} from './defer'
const Payroll = named(()=>import('./Payroll'),'PayrollEditor')
const Performance = named(()=>import('./Performance'),'PerformanceEditor')
const Attendance = named(()=>import('./AttendanceEditor'),'AttendanceEditor')
const LifeTask=named(()=>import('./Lifecycle'),'TaskEditor')
const Benefit=named(()=>import('./Benefits'),'BenefitEditor')
const Plan=named(()=>import('./Planning'),'PlanEditor')
const Asset=named(()=>import('./Assets'),'AssetEditor')
const Piece=named(()=>import('./Piecework'),'PieceworkEditor')
const Expense=named(()=>import('./Expenses'),'ExpenseEditor')
const Contract=named(()=>import('./Contracts'),'ContractEditor')
const Standard = lazy(()=>import('./StandardEditor'))
const editors = {
 invitations:named(()=>import('./Enrollment'),'Invitations'),sessions:named(()=>import('./Enrollment'),'Sessions'),
 designer:lazy(()=>import('./AppDesigner')),
 lifeTask:LifeTask,lifePlan:named(()=>import('./Lifecycle'),'PlanEditor'),
 import:lazy(()=>import('./EmployeeImport')),
 payroll:Payroll,drafts:Payroll,payBatch:Payroll,
 leaveGrant:lazy(()=>import('./LeaveGrant')),
 requests:named(()=>import('./Requests'),'RequestEditor'),
 reviews:Performance,self:Performance,candidates:named(()=>import('./Recruiting'),'RecruitingEditor'),
 punch:Attendance,attendance:Attendance,shifts:Attendance,schedule:Attendance
}
function choose(key,row){
 if(key==='record'&&row?.id&&['onboard','handover','trial'].includes(row.app))return LifeTask
 if(key==='record'&&row?.app==='benefit')return Benefit
 if(key==='record'&&row?.app==='plan')return Plan
 if(key==='record'&&row?.app==='asset')return Asset
 if(key==='record'&&row?.app==='contract')return Contract
 if(key==='record'&&row?.app==='cost')return Expense
 if(key==='piecework'||key==='record'&&row?.app==='piece')return Piece
 return editors[key]||Standard
}
export default function Editor(props){
 const Component=choose(props.modal.key,props.modal.row)
 return <Suspense fallback={<div className="notice" role="status">正在打开表单…</div>}><Component {...props}/></Suspense>
}

export const prepareEditor=(key,row)=>choose(key,row).preload()
