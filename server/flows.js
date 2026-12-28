import {mountApprovalDesk,reminderInfo} from './approvalDesk.js'
import {history as approvalHistory,saveVersion,validateRules,routing,trialAmount} from './approvalRules.js'
import {checkExitRecords,checkWithinEmployment,scheduledExit,stopAccess} from './employment.js'
import {catalog,isClosed} from '../shared/catalog.js'
import {captureNomination} from './performancePromotion.js'
import {reviewGaps,protectRoutes} from './reviewCoverage.js'
import {recordPromotion} from './performance.js'
import {assertNoSwap,expireSwapsAfter} from './rotation.js'
import {remindExitContracts} from './contracts.js'
import {leaveCalendar} from './leave.js'
// All mutating functions below are called inside a transaction. No browser-provided identity is trusted.
import {departTasks,planExit,revokeExit,realignTasks,transferOwner} from './lifecycle.js'
import { scope, visibleEmployee } from './access.js'
import {allowedRecords} from './extensions.js'
import {randomUUID} from 'node:crypto'
import {ensure,now,day} from './db.js'
import {attendanceStatus,approveAttendance,removeFutureSchedules,saveEntry,validateNeighbors} from './attendance.js'
import {assertMonthOpen} from './migrations.js'
import {canReview,canWithdraw,defaultRoutes,routeNames,stageNames,personnelTypes,workTypes,kinds} from '../shared/workflow.js'
const today=()=>now().slice(0,10)
const allow=x=>ensure(x,'没有当前操作权限',403)
function clean(x,required=false,limit=2000){
 ensure(x==null||typeof x==='string','请填写有效文字')
 const v=x?.trim()||''
 ensure(v.length<=limit&&!v.includes('\0'),'文字过长或含有无效字符')
 if(required)ensure(v,'请填写处理原因')
 return v
}
export const profile=e=>({department:e.department,position:e.position,level:e.level,status:e.status,hireDate:e.hireDate})
// Use a stable unit identifier for comparison while keeping the original label in the file.
const capturePost=(db,e)=>JSON.stringify({...profile(e),departmentId:db.one('SELECT id FROM departments WHERE name=?',e.department)?.id})
function samePost(db,e,encoded){
 if(!encoded)return true
 const saved=JSON.parse(encoded)
 if(saved.departmentId && saved.departmentId!==db.one('SELECT id FROM departments WHERE name=?',e.department)?.id)return false
 return Object.entries(profile(e)).every(([k,v])=>k==='department'&&saved.departmentId||saved[k]===v)
}
function checkPersonnelDate(db,r){
 const changes=db.all('SELECT before,after,effectiveDate FROM employee_changes WHERE employeeId=? AND effectiveDate>? AND before IS NOT NULL ORDER BY effectiveDate DESC',r.employeeId,r.startDate)
 for(const change of changes){
   const prev=JSON.parse(change.before),current=JSON.parse(change.after)
   const changed=['department','position','level','status'].some(field=>prev[field]!==current[field])
   ensure(!changed,'生效日早于 '+change.effectiveDate+' 的任职变动，不能覆盖后续岗位，请先核对生效日期',409)
 }
}
export function notice(db,employeeId,kind,target,title,body){
 if(employeeId)db.put('notices',{id:randomUUID(),employeeId,kind,target,title,body,createdAt:now()})
}
// Recheck the source record at read time. The stored notification is a receipt
// of delivery, not a grant of continuing access after a transfer or role change.
// Project before searching and paging, so counts cannot match a hidden title.
export function noticeProjection(db,user){
 const [allowed,params]=scope(user,'src.employeeId')
 const records=allowedRecords(db,user)
 const args=[]
 // Only caller-independent SQL literals are interpolated. Values, including
 // department and employee identifiers, are always bound in expression order.
 function outside(table,condition=allowed,values=params) {
   args.push(...values)
   return `NOT EXISTS(SELECT 1 FROM ${table} src WHERE src.id=m.target AND (${condition}))`
 }
 function privateItem(table) {
   return user.role==='admin'?outside(table,'1',[]):outside(table,'src.employeeId=?',[user.employeeId])
 }
 const from=`FROM (
   SELECT n.rowid AS ordinal,n.id,n.employeeId,n.createdAt,n.seenAt,
     CASE WHEN hidden THEN 'transferred' ELSE n.kind END AS kind,
     CASE WHEN hidden THEN '' ELSE n.target END AS target,
     CASE WHEN hidden THEN '原事项已移交' ELSE n.title END AS title,
     CASE WHEN hidden THEN '当前无权查看此事项，如需核对请联系人事。' ELSE n.body END AS body
   FROM (
     SELECT rowid,*,CASE kind
       WHEN 'requests' THEN ${outside('requests')}
       WHEN 'reviews' THEN ${outside('reviews')}
       WHEN 'payroll' THEN ${privateItem('payroll')}
       WHEN 'material' THEN ${privateItem('person_materials')}
       WHEN 'piecework' THEN ${outside('extensions')}
       WHEN 'training' THEN m.target NOT LIKE 'license:%' AND ${outside('talent_tasks')}
       WHEN 'lifecycle' THEN ${outside('extensions',allowed+' OR src.id IN (SELECT id FROM task_assignments WHERE ownerId=?)',[...params,user.employeeId])}
       WHEN 'record' THEN ${outside('extensions','src.employeeId=m.employeeId',[])}
         AND NOT EXISTS(SELECT 1 FROM extensions ${records.where} AND id=m.target)
       ELSE 0 END AS hidden
     FROM notices m WHERE employeeId=?
   ) n
 )`
 args.push(...records.args,user.employeeId)
 return {from,args,select:'SELECT id,employeeId,kind,target,title,body,createdAt,seenAt '+from}
}
function inform(db,r,title,body){
 for(const id of new Set([r.employeeId,r.submitterId].filter(Boolean))){
  notice(db,id,'requests',r.id,title,body)
 }
}
function event(db,r,user,action,comment=''){
 db.put('request_events',{id:randomUUID(),requestId:r.id,action,actorId:user.employeeId||null,actor:user.name,role:user.role,comment,createdAt:now()})
 db.log(user.username,action+' · '+r.type,r.id+' · '+r.startDate)
}
export function recordEmployment(db,user,id,old,action,requestId=null,effectiveDate=today()){
 const employee=db.byId('employees',id)
 realignTasks(db,user,employee,old)
 const fields=e=>JSON.stringify({...profile(e),code:e.code,contractEnd:e.contractEnd,probationEnd:e.probationEnd,exitDate:e.exitDate,shiftId:e.shiftId,supervisorId:e.supervisorId})
 const before=old?fields(old):null,after=fields(employee)
 if(after===before)return
 db.put('employee_changes',{id:randomUUID(),employeeId:id,action,requestId,actor:user.name,before,after,effectiveDate,createdAt:now()})
}
// Refuse to strand records outside employment. This check is shared by direct edits,
// immediate approval and deferred execution, inside the transaction doing the exit.
export function ensureReviewerCoverage(db,id){
 const admins=db.all("SELECT a.employeeId FROM accounts a JOIN employees e ON e.id=a.employeeId WHERE a.role='admin' AND a.disabled=0 AND e.status<>'离职' AND a.employeeId<>? AND e.hireDate<=?",id,today())
 const account=db.one("SELECT role,disabled FROM accounts WHERE employeeId=?",id)
 if(account?.role!=='admin'||account.disabled)return
 ensure(admins.some(a=>!scheduledExit(db,a.employeeId)),'至少保留一名在职且无待生效离职的管理员',409)
 if(admins.length===1){
  const owner=admins[0].employeeId
  ensure(!db.one("SELECT 1 FROM pay_meta m JOIN payroll p ON m.id=p.id WHERE p.employeeId=? AND p.status='已发布' AND m.receipt='有疑问'",owner),'仍有需要其他管理员处理的工资疑问，请先答复或增加管理员',409)
  ensure(!db.one("SELECT 1 FROM phone_changes WHERE employeeId=? AND status='待核对'",owner),'仍需另一位管理员办理手机号更正，请先处理或撤回',409)
  const customApps=db.all("SELECT spec FROM app_definitions WHERE archived=0").map(x=>JSON.parse(x.spec))
  const services=catalog.concat(customApps).filter(x=>x.access==='service').map(x=>x.id)
  const active=db.all('SELECT app,status FROM extensions WHERE employeeId=? AND app IN (SELECT value FROM json_each(?))',owner,JSON.stringify(services))
  ensure(!active.some(x=>!isClosed({customApps},x)),'仍有需要其他管理员受理的服务事项，请先办结或补充在职管理员',409)
 }
 ensure(!getSettings(db).dualPay||admins.length>=2,'已启用双人核薪，需先补足其他在职管理员',409)
 ensure(!db.one("SELECT 1 FROM pay_proposals WHERE authorId=?",id),'该管理员有未处理的薪资更正提案，请先复核或撤回',409)
 const tasks=db.all("SELECT p.employeeId,q.authorId FROM pay_proposals q JOIN payroll p ON p.id=q.id")
 ensure(tasks.every(x=>admins.some(a=>a.employeeId!==x.employeeId&&a.employeeId!==x.authorId)),'仍有薪资更正需要该管理员复核，请先处理',409)
}
export function notifyRoleLoss(db,id){
 const gaps=reviewGaps(db,{id,role:'staff'})
 if(!gaps.length)return
 const admins=db.all("SELECT employeeId FROM accounts WHERE disabled=0 AND role='admin' AND employeeId<>?",id)
 for(const a of admins)notice(db,a.employeeId,'requests',gaps[0].id,'有 '+gaps.length+' 项申请需要补充审批人','账号停用或离职影响审批，请在智能助手的审批人核查看详情')
}
export function terminate(db,user,id,exceptId=null,exitDate=today()){
 ensure(id!==user.employeeId,'不能将自己设置为离职')
 ensureReviewerCoverage(db,id)
 checkExitRecords(db,id,exitDate)
 notifyRoleLoss(db,id)
 stopAccess(db,id)
 db.run('UPDATE employees SET supervisorId=NULL WHERE supervisorId=?',id)
 removeFutureSchedules(db,user,id,exitDate)
 departTasks(db,user,db.byId('employees',id),exitDate,exceptId)
 remindExitContracts(db,id)
 const pending=db.all(flowSql+" WHERE r.employeeId=? AND (r.status='待审批' OR f.effect IN ('待生效','需复核'))",id)
 for(const r of pending){
  if(r.id===exceptId)continue
  if(r.type==='离职')revokeExit(db,user,r.id,'已离职，其他离职计划取消')
  db.run("UPDATE requests SET status='已撤销',comment=? WHERE id=?",'离职生效，未完成事项已关闭',r.id)
  db.run("UPDATE request_flow SET stage='done',effect='已取消',updatedAt=? WHERE id=?",now(),r.id)
  event(db,r,user,'离职关闭')
 }
}
export function getSettings(db,viewer){
 const raw=db.byId('business_settings','company')
 const config=raw?JSON.parse(raw.value):{}
 return {rules:!viewer||viewer.role==='admin'?config.rules||[]:undefined,dualPay:!!config.dualPay,company:config.company||(db.demo?'青禾精密科技':'我的企业'),routes:{...defaultRoutes,...config.routes},quotaKinds:config.quotaKinds||['年假','调休'],version:raw?.version||0,updatedAt:raw?.updatedAt||null}
}
function updateSettings(db,user,{version,company,routes,quotaKinds,dualPay,rules}){
 allow(user.role==='admin')
 const current=getSettings(db)
 ensure(current.version===version,'配置已变更，请刷新后再保存',409)
 const counted=quotaKinds??current.quotaKinds
 ensure(Array.isArray(counted)&&counted.length<=kinds.length&&counted.every(k=>kinds.includes(k)),'请选择有效假种')
 ensure(dualPay==null||typeof dualPay==='boolean','工资复核开关无效')
 if(dualPay&&!current.dualPay)ensure(db.one("SELECT COUNT(*) n FROM accounts a JOIN employees e ON a.employeeId=e.id WHERE a.role='admin' AND a.disabled=0 AND e.hireDate<=? AND e.status<>'离职'",today()).n>=2,'启用双人核薪前请先开通另一名管理员',409)
 if(current.dualPay&&dualPay===false)ensure(!db.one('SELECT 1 FROM pay_proposals'),'请先处理待复核的薪资更正提案，再关闭双人核薪',409)
 const next={rules:validateRules(db,rules===undefined?current.rules:rules),dualPay:dualPay??current.dualPay,company:clean(company,true,50),routes:{},quotaKinds:[...new Set(counted)]}
 for(const type of Object.keys(defaultRoutes)){
  const mode=routes?.[type]
  ensure(typeof mode==='string'&&Object.hasOwn(routeNames,mode)&&(mode!=='either'||workTypes.includes(type)),type+' 审批方式无效')
  next.routes[type]=mode
 }
 db.put('business_settings',{id:'company',value:JSON.stringify(next),actor:user.username,version:version+1,updatedAt:now()})
 saveVersion(db,next,version+1,user.username)
 db.log(user.username,'更新企业与审批设置','版本 '+(version+1)+' · 条件审批 '+next.rules.length+' 条'+(current.dualPay!==next.dualPay?(next.dualPay?' · 启用双人核薪':' · 关闭双人核薪'):''))
}
export const flowSql=`SELECT r.*,f.submitterId,f.submitterName,f.route,f.routeNote,f.stage,f.firstReviewerId,f.effect,f.effectiveAt,f.issue,f.leaveId,f.leaveKind,f.leavePart,f.days,f.updatedAt,f.version FROM requests r LEFT JOIN request_flow f ON f.id=r.id`
function scopedRequest(db,user,id){
 ensure(typeof id==='string'&&id,'请选择申请')
 const r=db.one(flowSql+' WHERE r.id=?',id)
 ensure(r,'申请不存在',404)
 const e=db.byId('employees',r.employeeId)
 allow(user.role==='admin'||r.employeeId===user.employeeId||user.role==='manager'&&e.department===user.department)
 return {r,e}
}
// The grant in extensions.payload is the original amount. Usable balances derive from requests;
// no read-modify-write races and no duplicate debit on retried decisions.
export function balanceFor(db,record){
 const allocation=Number(JSON.parse(record.payload).balance)
 const {used,pending}=db.one(`SELECT COALESCE(SUM(CASE WHEN r.status='已通过' THEN f.days ELSE 0 END),0) AS used,
 COALESCE(SUM(CASE WHEN r.status='待审批' THEN f.days ELSE 0 END),0) AS pending FROM request_flow f JOIN requests r ON r.id=f.id WHERE f.leaveId=?`,record.id)
 return {allocation,used,pending,available:Math.round((allocation-used-pending)*100)/100}
}
export function validateLeaveUpdate(db,old,row){
 if(row.app!=='leave'||!old)return
 const {used,pending}=balanceFor(db,old)
 if(!used&&!pending)return
 ensure(JSON.parse(row.payload).balance>=used+pending,'额度不可低于已使用和待审批天数之和',409)
 ensure(old.title===row.title,'已有假期流水，不能改变额度的假种名称',409)
 const last=db.one("SELECT MAX(r.endDate) AS until FROM requests r JOIN request_flow f ON f.id=r.id WHERE f.leaveId=? AND r.status IN ('待审批','已通过')",old.id)
 ensure(row.due>=last.until,'有效期不可早于已关联的假期',409)
 ensure(!pending||row.status==='有效','存在待审批请假，暂不能停用该额度',409)
}
export function leaveOptions(db,user,id){
 const e=db.byId('employees',clean(id,true,80))
 // Balance is private: managers may only see their own balance.
 allow(e&&(e.id===user.employeeId||user.role==='admin'))
 return db.all("SELECT * FROM extensions WHERE employeeId=? AND app='leave' AND status='有效' ORDER BY due",e.id).map(row=>({id:row.id,version:row.version,title:row.title,due:row.due,...balanceFor(db,row)}))
}
function checkLeave(db,user,r,row,days){
 if(!row.leaveId){
   const leaveKind=clean(row.leaveKind||'事假',true,50)
   ensure(kinds.includes(leaveKind),'无效假种')
   ensure(!getSettings(db).quotaKinds.includes(leaveKind),'该假种需扣减额度，请选择有效的'+leaveKind+'账户。缺少额度请联系管理员。',409)
   return {leaveKind,leaveId:null}
 }
 const record=leaveOptions(db,user,r.employeeId).find(x=>x.id===row.leaveId)
 ensure(record&&record.due>=r.endDate,'请使用有效期覆盖请假日期的假期余额',409)
 if(row.leaveVersion!==undefined)ensure(record.version===row.leaveVersion,'假期账户已变更，请重新选择假种和额度',409)
 ensure(record.available>=days,'假期余额不足，扣除待审批后可用 '+record.available+' 天',409)
 return {leaveKind:record.title,leaveId:record.id}
}
function checkMonth(db,r){
 if(!workTypes.includes(r.type))return
 ensure(!db.one("SELECT 1 FROM month_closures WHERE locked=1 AND month BETWEEN ? AND ?",r.startDate.slice(0,7),r.endDate.slice(0,7)),'申请日期包含已锁定月份，请先核对月结',409)
}
function reviewers(db,e,r){
 const users=db.all(`SELECT a.employeeId,a.role,e.department FROM accounts a JOIN employees e ON e.id=a.employeeId WHERE a.disabled=0 AND e.status<>'离职' AND e.hireDate<=? AND (a.role='admin' OR (a.role='manager' AND e.department=?))`,today(),e.department)
 return users.filter(u=>canReview(u,r))
}
function fullRoute(db,e,r){
 const stages=(r.route==='double'&&r.stage==='manager')?['manager','hr']:[r.stage]
 const counts=stages.map(stage=>({stage,count:reviewers(db,e,{...r,stage}).length}))
 const blocked=counts.find(x=>x.count===0)
 return {route:r.route,stages:counts,message:blocked?stageNames[blocked.stage]+'没有符合条件的审批人。本人和代发人需回避，请由本人提交或联系管理员补齐审批账号。':''}
}
function notifyApprovers(db,e,r){
 for(const a of reviewers(db,e,r)){
   notice(db,a.employeeId,'requests',r.id,e.name+'的'+r.type+'待审批',[e.code,r.startDate,stageNames[r.stage]].join(' · '))
 }
}
function preview(db,user,params){
 const e=visibleEmployee(db,user,params.employeeId)
 const type=params.type
 ensure(typeof type==='string'&&Object.hasOwn(defaultRoutes,type),'请选择申请类型')
 const choice=routing(db,getSettings(db),e,type,trialAmount(params))
 const {route}=choice
 const r={employeeId:e.id,status:'待审批',route,stage:route==='double'?'manager':route,submitterId:user.employeeId}
 return {...choice,...fullRoute(db,e,r)}
}
// A whole leave day cannot also pay overtime. Explicitly rostered rest days between
// two leave days are excluded, so a weekend overtime request can still be handled.
function checkHours(db,r,off=[]){
 if(r.type==='加班'){
  ensure(!db.one("SELECT 1 FROM attendance WHERE employeeId=? AND date=? AND (status='请假' OR leavePart IS NOT NULL)",r.employeeId,r.startDate),'当日已有批假，请先核实并销假',409)
  const leaves=db.all("SELECT f.calendar FROM requests t LEFT JOIN request_flow f ON f.id=t.id WHERE t.employeeId=? AND t.type='请假' AND t.status='待审批' AND t.startDate<=? AND t.endDate>=?",r.employeeId,r.startDate,r.startDate)
  ensure(leaves.every(l=>l.calendar&&JSON.parse(l.calendar).off.includes(r.startDate)),'当日有请假待审批，请先处理',409)
 }
 if(r.type==='请假'){
  const overtime=db.all("SELECT startDate FROM requests WHERE employeeId=? AND type='加班' AND status IN ('待审批','已通过') AND startDate BETWEEN ? AND ?",r.employeeId,r.startDate,r.endDate).find(x=>!off.includes(x.startDate))
  ensure(!overtime,overtime?.startDate+' 已有加班申请，请先核对或撤销',409)
 }
}
// The original request's frozen exclusion dates still apply after a roster change.
// A newly worked day in a previous leave's gap can be requested independently.
function checkLeaveOverlap(db,r,off){
 const prior=db.all(`SELECT p.startDate,p.endDate,f.calendar FROM requests p LEFT JOIN request_flow f ON f.id=p.id
    WHERE p.employeeId=? AND p.type='请假' AND p.status IN ('待审批','已通过') AND p.id<>? AND p.endDate>=? AND p.startDate<=?`,
   r.employeeId,r.id,r.startDate,r.endDate)
 for(const item of prior){
  const excluded=new Set([...off,...(item.calendar?JSON.parse(item.calendar).off:[])])
  const start=item.startDate>r.startDate?item.startDate:r.startDate
  for(let x=start;x<=r.endDate&&x<=item.endDate;x=day(x,1)){
    ensure(excluded.has(x),x+' 已有重叠的请假申请')
  }
 }
}
function checkOvertime(db,r,submit){
 const before=db.all(`SELECT reason,status FROM requests WHERE employeeId=? AND type='加班' AND startDate=? AND id<>? AND hours=? AND status IN ('待审批','已通过')`,r.employeeId,r.startDate,r.id,r.hours)
 const norm=s=>(s||'').normalize('NFKC').replace(/\s+/g,'').toLowerCase()
 ensure(!before.some(x=>(submit||x.status==='已通过')&&norm(x.reason)===norm(r.reason)),'同一天已有相同时长和事由的加班申请，请核实原单。若为不同班次，请写明具体时段。',409)
}
export function submitted(db,user,row,e,id){
 const r=db.byId('requests',id)
 ensure(r.startDate>=e.hireDate,'事项日期不能早于入职日期')
 checkMonth(db,r)
 if(r.type==='离职')ensure(!scheduledExit(db,e.id),'已有生效中的离职计划，请先联系管理员核实',409)
 else checkWithinEmployment(db,e.id,r.endDate)
 if(workTypes.includes(r.type))assertNoSwap(db,r.employeeId,r.startDate,r.endDate)
 if(r.type==='加班'){
  checkOvertime(db,r,true)
  const sum=db.one("SELECT COALESCE(SUM(hours),0) AS total FROM requests WHERE type='加班' AND employeeId=? AND startDate=? AND status IN ('已通过','待审批')",e.id,r.startDate)
  ensure(sum.total<=24.0001,'同日累计加班已超过 24 小时，请核对待审批记录')
 }
 if(personnelTypes.includes(r.type)){
  checkPersonnelDate(db,r)
  ensure(!db.one(`SELECT 1 FROM requests t LEFT JOIN request_flow f ON f.id=t.id WHERE t.employeeId=? AND t.type=? AND t.id<>? AND t.startDate=? AND t.reason=? AND (t.status='待审批' OR f.effect IN ('待生效','需复核'))`,e.id,r.type,id,r.startDate,r.reason),'已有同类待办或待生效事项，请先处理原申请',409)
 }
 const calendar=r.type==='请假'?leaveCalendar(db,e,r.startDate,r.endDate,row.leavePart):null
 const days=calendar?.days??null
 checkHours(db,r,calendar?.off)
 if(calendar){
   ensure(days>0,'所选日期均为已排休息日，无需申请请假')
   checkLeaveOverlap(db,r,calendar.off)
   if(calendar.leavePart){
     ensure(row.calendarToken,'请先确认半班假期的时段与应到时间',409)
     ensure(!calendar.conflicts.length,'半班假期与已有考勤冲突，请先核对打卡时间',409)
   }
   calendar.confirmed=!!row.calendarToken
   if(row.calendarToken)ensure(row.calendarToken===calendar.token,'排班已变化，请重新核对扣假天数',409)
   db.run('UPDATE requests SET hours=? WHERE id=?',Math.round(calendar.minutes*100/60)/100,id)
 }
 const value=calendar?.days??(r.type==='加班'?r.hours:0)
 const {route,routeNote,routeToken}=routing(db,getSettings(db),e,r.type,value)
 if(row.routeToken!==undefined)ensure(row.routeToken===routeToken,'审批条件或部门已变动，请刷新后核对审批路径',409)
 const data={id,submitterId:user.employeeId,submitterName:user.name,route,routeNote,stage:route==='double'?'manager':route,profile:capturePost(db,e),days,updatedAt:now()}
 if(days)Object.assign(data,checkLeave(db,user,r,row,days),{calendar:JSON.stringify(calendar),leavePart:calendar.leavePart||null})
 const pending={...r,...data}
 const check=fullRoute(db,e,pending)
 ensure(!check.message,check.message,409)
 db.put('request_flow',data)
 if(r.type==='晋升')captureNomination(db,user,row,e,id)
 notifyApprovers(db,e,pending)
 event(db,r,user,user.employeeId===r.employeeId?'提交申请':'代为提交',routeNote)
 return {id}
}
function checked(db,user,id,version){
 const {e,r}=scopedRequest(db,user,id)
 if(version!=null)ensure(r.version===version,'申请已更新，请刷新后操作',409)
 return {e,r}
}
function applyPersonnel(db,user,e,r,actual){
 const old={...e}
 if(r.type==='转正'){
  ensure(e.status==='试用','仅试用员工可转正',409)
  e.status='正式'
 }
 if(r.type==='离职'){
  terminate(db,user,e.id,r.id,r.startDate)
  e.status='离职'
  e.exitDate=r.startDate
 }
 if(r.type==='调岗'){
   protectRoutes(db,{id:e.id,department:r.targetDepartment})
   e.department=r.targetDepartment
 }
 if(r.targetPosition)e.position=r.targetPosition
 if(r.targetLevel)e.level=r.targetLevel
 db.put('employees',e)
 recordEmployment(db,user,e.id,old,r.type,r.id,r.startDate)
 db.run("UPDATE request_flow SET effect='已生效',effectiveAt=?,updatedAt=?,issue=NULL WHERE id=?",actual,actual,r.id)
}
export function decide(db,user,{id,approve,comment,version,evidence,nominationAck}){
 const {e,r}=checked(db,user,id,version)
 ensure(r.status==='待审批','申请已处理，请刷新',409)
 ensure(typeof approve==='boolean','请选择审批结果')
 ensure(e.id!==user.employeeId&&r.submitterId!==user.employeeId,'不能审批本人或自己代发的申请',403)
 allow(canReview(user,r))
 if(r.type==='晋升')recordPromotion(db,user,r,{approve,comment,evidence,nominationAck})
 const note=clean(comment)||(approve?'':'未提供意见')
 const stamp=now()
 if(approve){
  ensure(e.status!=='离职','员工已离职',409)
  if(personnelTypes.includes(r.type))checkPersonnelDate(db,r)
  const detail=db.byId('request_flow',r.id)
  ensure(!personnelTypes.includes(r.type)||samePost(db,e,detail?.profile),'申请后岗位、部门或状态已变化，请驳回后重新发起',409)
  ensure(r.startDate>=e.hireDate,'当前档案入职日晚于事项日期，请核对',409)
  checkMonth(db,r)
  if(r.type==='离职'){
    ensure(!scheduledExit(db,e.id),'已有已批离职计划，请先核实',409)
    if(r.stage!=='manager'){ensureReviewerCoverage(db,e.id);checkExitRecords(db,e.id,r.startDate)}
  }else checkWithinEmployment(db,e.id,r.endDate)
  if(r.type==='加班')checkOvertime(db,r,false)
  if(r.stage==='manager'){
   ensure(reviewers(db,e,{...r,stage:'hr',firstReviewerId:user.employeeId}).length,'暂无合规的终审人，请联系管理员补足终审后再初审',409)
   db.run("UPDATE request_flow SET firstReviewerId=?,stage='hr',updatedAt=? WHERE id=?",user.employeeId,stamp,id)
   notifyApprovers(db,e,{...r,stage:'hr',firstReviewerId:user.employeeId})
   event(db,r,user,'初审通过',note)
   inform(db,r,r.type+'初审通过','等待管理员终审')
   return {stage:'hr'}
  }
  if(r.type==='请假'&&detail?.calendar){
    const before=JSON.parse(detail.calendar),actual=leaveCalendar(db,e,r.startDate,r.endDate,before.leavePart)
    ensure(actual.token===before.token,'提交后排班已变化，请核对扣假日期和时数，驳回后重提',409)
    // A legacy client with no day preview cannot consent to a changed count.
    ensure(!actual.off.length||before.confirmed,'申请含排休日期，请在新版请假页面核对并重新提交',409)
    r.skipDates=new Set(actual.off)
  }
  checkHours(db,r,[...(r.skipDates||[])])
  if(r.type==='请假'||r.type==='补卡')approveAttendance(db,user,e,r)
  if(personnelTypes.includes(r.type)){
    if(r.startDate>today()){
      if(r.type==='离职'){
        planExit(db,user,e,r.startDate,r.id)
        expireSwapsAfter(db,e.id,r.startDate)
      }
      db.run("UPDATE request_flow SET effect='待生效',profile=? WHERE id=?",capturePost(db,e),id)
    }else applyPersonnel(db,user,e,r,stamp)
  }else db.run("UPDATE request_flow SET effect='已生效',effectiveAt=? WHERE id=?",stamp,id)
 }
 const status=approve?'已通过':'已驳回'
 db.run('UPDATE requests SET status=?,comment=?,approver=? WHERE id=?',status,note,user.name,id)
 db.run("UPDATE request_flow SET stage='done',updatedAt=? WHERE id=?",stamp,id)
 event(db,r,user,status,note)
 const future=approve&&personnelTypes.includes(r.type)&&r.startDate>today()
 inform(db,r,r.type+status,future?'计划于 '+r.startDate+' 生效':note||r.startDate)
 return {stage:'done',status,effect:future?'待生效':approve?'已生效':''}
}
export function withdraw(db,user,{id,version,reason}){
 const {r}=checked(db,user,id,version)
 allow(canWithdraw(user,r))
 const note=clean(reason)||'提交人撤回'
 db.run("UPDATE requests SET status='已撤回',comment=? WHERE id=?",note,id)
 db.run("UPDATE request_flow SET stage='done',updatedAt=? WHERE id=?",now(),id)
 event(db,r,user,'已撤回',note)
 inform(db,r,r.type+'已撤回',note)
}
export function cancel(db,user,{id,version,reason}){
 allow(user.role==='admin')
 const {r,e}=checked(db,user,id,version)
 ensure(r.employeeId!==user.employeeId,'本人事项须由其他管理员处理',403)
 const note=clean(reason,true)
 if(r.status==='已通过'&&r.type==='加班'){
  checkMonth(db,r)
 }else if(r.status==='已通过'&&r.type==='请假'){
  checkMonth(db,r)
  const items=db.all("SELECT * FROM attendance_history WHERE requestId=? AND action='请假审批'",id)
  ensure(items.length>0&&items.length===(r.leavePart?1:r.days),'缺少完整原始考勤，暂无法自动销假',409)
  for(const item of items){
    const record=db.one('SELECT * FROM attendance WHERE employeeId=? AND date=?',e.id,item.date)
    const after=JSON.parse(item.after)
    let before=JSON.parse(item.before)
    if(r.leavePart){
      ensure(record?.id===after.id&&record.leaveRequest===id&&record.leavePart===r.leavePart&&record.shiftId===after.shiftId,'销假前考勤已变化，请人工核对',409)
      // A half-day can have real punches after approval. Never revert those punches.
      if(record.version!==after.version)before=record
      // Keep the rest actually deducted from completed punches. Restoring a full
      // schedule must not impose a second, out-of-window meal break.
      if(record.inTime&&record.outTime&&record.actualBreakMinutes===null){
        const actual=attendanceStatus(record,db.byId('shifts',record.shiftId),now())
        before={...record,actualBreakMinutes:actual.plannedBreak}
      }
    }else ensure(record&&record.version===after.version&&record.id===after.id&&record.status==='请假','销假前考勤已变化，请人工核对',409)
    if(before)validateNeighbors(db,before)
    saveEntry(db,user,record,before, '销假恢复',note,id)
  }
 }else{
  ensure(['待生效','需复核'].includes(r.effect)||r.status==='待审批'&&!!fullRoute(db,e,r).message,'只能取消待生效人事事项或没有审批人的申请',409)
 }
 if(r.type==='离职')revokeExit(db,user,id,note)
 db.run("UPDATE requests SET status='已撤销',comment=? WHERE id=?",note,id)
 db.run("UPDATE request_flow SET stage='done',effect='已取消',updatedAt=? WHERE id=?",now(),id)
 event(db,r,user,'已撤销',note)
 inform(db,r,r.type+'已撤销',note)
}
const scheduler={name:'到期生效任务',username:'system',role:'system'}
export function applyDue(db,stamp=now()){
 const date=stamp.slice(0,10)
 const due=db.all(`SELECT f.id FROM request_flow f JOIN requests r ON r.id=f.id WHERE f.effect='待生效' AND r.startDate<=? AND r.status='已通过' ORDER BY r.startDate,f.updatedAt`,date)
 for(const {id} of due){
   try{
    db.transaction(()=>{
     const f=db.byId('request_flow',id)
     if(f.effect!=='待生效')return
     const r=db.byId('requests',id),e=db.byId('employees',r.employeeId)
     ensure(e.status!=='离职'&&samePost(db,e,f.profile),'档案发生变动，需由管理员复核后撤销并重新发起',409)
     checkPersonnelDate(db,r)
     applyPersonnel(db,scheduler,e,r,stamp)
     event(db,r,scheduler,'按期生效')
     inform(db,{...r,...f},r.type+'已生效',r.startDate)
    })
   }catch(error){
    if(!error.status&&error.message!=='QH_LOCKED_MONTH')throw error
    db.transaction(()=>{
     db.run("UPDATE request_flow SET effect='需复核',issue=?,updatedAt=? WHERE id=? AND effect='待生效'",error.status?error.message:'关联月份已锁定，请先核对',stamp,id)
     const r=db.byId('requests',id)
     if(r.type==='离职'){
       notifyRoleLoss(db,r.employeeId)
       stopAccess(db,r.employeeId)
       transferOwner(db,scheduler,r.employeeId,'计划离职待复核，负责人已停用')
       event(db,r,scheduler,'到期暂停访问','离职待复核，账号已停用，密钥已撤销。复核后由管理员单独决定是否重新启用账号。')
     }
     for(const a of db.all("SELECT employeeId FROM accounts WHERE role='admin' AND disabled=0")){
       notice(db,a.employeeId,'requests',r.id,r.type+'生效受阻',r.type==='离职'?'已暂停当事人访问，请复核原始申请':'请核对档案变更并处理')
     }
     event(db,r,scheduler,'生效受阻',error.status?error.message:'关联月份已锁定')
    })
   }
 }
}
export function details(db,user,id){
 const {e,r}=scopedRequest(db,user,id)
 const flow=db.byId('request_flow',id)
 const events=db.all('SELECT action,actor,role,comment,createdAt FROM request_events WHERE requestId=? ORDER BY rowid',id)
 const missing=r.status==='待审批'&&!!fullRoute(db,e,r).message
 return {request:r,events,reminder:reminderInfo(db,user,r),calendar:flow?.calendar?JSON.parse(flow.calendar):null,before:flow?.profile?JSON.parse(flow.profile):null,missing,canDecide:canReview(user,r),canWithdraw:canWithdraw(user,r),
    canCancel:user.role==='admin'&&user.employeeId!==r.employeeId&&(missing||['待生效','需复核'].includes(r.effect)||['加班','请假'].includes(r.type)&&r.effect==='已生效'&&r.status==='已通过')}
}
export function mountFlows(app,db,auth){
 mountApprovalDesk(app,db,auth,{scopedRequest,reviewers,notice,event,decide})
 app.get('/api/approval/versions',auth,(req,res)=>res.json(approvalHistory(db,req.user)))
 app.get('/api/route-preview',auth,(req,res)=>res.json(preview(db,req.user,req.query)))
 app.get('/api/request',auth,(req,res)=>res.json(details(db,req.user,req.query.id)))
 app.get('/api/balances',auth,(req,res)=>res.json({balances:leaveOptions(db,req.user,req.query.employeeId||req.user.employeeId)}))
 app.get('/api/notices',auth,(req,res)=>{
   const {select,args}=noticeProjection(db,req.user)
   res.json({items:db.all(select+' ORDER BY ordinal DESC LIMIT 100',...args)})
 })
 app.post('/api/read',auth,(req,res)=>{
  const {id,all}=req.body
  db.readNotices(req.user.employeeId,now(),all===true?null:clean(id,true,80))
  res.json({ok:true})
 })
 for(const [path,handler]of Object.entries({settings:updateSettings,withdraw,cancel}))app.post('/api/'+path,auth,(req,res)=>{
   db.transaction(()=>handler(db,req.user,req.body))
   res.json({ok:true})
 })
}
