import {plannedExits} from './employment.js'
import {leaveDays} from '../shared/halfDay.js'
import {insightList,assistantSummary} from './assistants.js'
import {appRecords,appSummary,eventHistory} from './appQuery.js'
import {employeeTasks,lifecycleList} from './lifecycle.js'
import {monthlyReport} from './closing.js'
import {payRates,annotatePay} from './payroll.js'
import {grantTrace} from './leave.js'
import {requestList,logsList,noticeList} from './lists.js'
// The browser fetches page-specific projections. Only deliberately selected fields are returned.
// /api/state remains for local compatibility, external applications use /api/v1.
import {gzip} from 'node:zlib'
import {promisify} from 'node:util'
import {ensure,day,now} from './db.js'
import {scope,visibleEmployee,term,monthBounds} from './access.js'
import {appList,allowedRecords,decodeRecord} from './extensions.js'
import {getOpenings,extendRecruiting} from './recruiting.js'
import {flowSql,getSettings,balanceFor,noticeProjection} from './flows.js'
import {canReview} from '../shared/workflow.js'
import {examples} from './copilot.js'
import {projectAttendance,dayColumns} from './attendanceProjection.js'
import {attendanceStatus} from './attendance.js'
import {permits} from '../shared/pages.js'
import {isClosed} from '../shared/catalog.js'
import {captureWorkspace,captureAccess} from './accessAudit.js'
const compress=promisify(gzip)
const cache=new WeakMap()
function cached(db,key,stamp,load){
 const tag=stamp.slice(0,16)+'-'+db.pageRevision()
 let c=cache.get(db)
 if(c?.tag!==tag){c={tag,values:new Map()};cache.set(db,c)}
 if(!c.values.has(key)){
  if(c.values.size>=48)c.values.delete(c.values.keys().next().value)
  c.values.set(key,load())
 }
 return c.values.get(key)
}
const viewKey=user=>user.role==='admin'?'admin':user.role==='manager'?'manager:'+user.department:'staff:'+user.employeeId
function metrics(rows){
 const scheduled=rows.filter(r=>r.status!=='请假'&&r.status!=='休息')
 const present=scheduled.filter(r=>r.inTime).length
 return {scheduled:scheduled.length,present,rate:scheduled.length?Math.round(1000*present/scheduled.length)/10:null,
   leave:rows.reduce((n,x)=>n+leaveDays(x),0),hours:Math.round(scheduled.reduce((s,r)=>s+r.workMinutes,0)/6)/10,
   anomaly:scheduled.filter(r=>r.flags.length).length,
   late:scheduled.filter(r=>r.flags.includes('迟到')).length,early:scheduled.filter(r=>r.flags.includes('早退')).length,missing:scheduled.filter(r=>r.flags.includes('缺卡')).length}
}
function recent(db,user,shifts,stamp,home){
 const [predicate,args]=scope(user),today=stamp.slice(0,10)
 const current=cached(db,'today:'+viewKey(user),stamp,()=>{
  const rows=db.all('SELECT * FROM attendance WHERE date=? AND '+predicate,today,...args)
  return metrics(rows.map(r=>attendanceStatus(r,shifts.get(r.shiftId),stamp)))
 })
 if(!home)return {today:current}
 const personal=user.role==='staff'
 const trend=cached(db,'trend:'+viewKey(user),stamp,()=>{
  if(personal){
    const rows=db.all('SELECT * FROM attendance WHERE employeeId=? AND date BETWEEN ? AND ?',user.employeeId,day(today,-30),today).map(x=>attendanceStatus(x,shifts.get(x.shiftId),stamp))
    return {month:metrics(rows.filter(r=>r.date.startsWith(today.slice(0,7)))),trend:Object.fromEntries(rows.map(r=>[r.date,{...metrics([r]),status:r.status}]))}
  }
  const rows=db.all(`SELECT date,COUNT(*) AS n,SUM(status NOT IN ('休息','请假')) AS scheduled,
  SUM(inTime<>'' AND status NOT IN ('休息','请假')) AS present FROM attendance WHERE date BETWEEN ? AND ? AND ${predicate} GROUP BY date`,day(today,-29),today,...args)
  return {trend:Object.fromEntries(rows.map(r=>[r.date,{...r,rate:r.scheduled?Math.round(1000*r.present/r.scheduled)/10:null}]))}
 })
 return {today:current,...trend}
}
export function projectedRequests(db,user,filter='',args=[],tail=''){
 const [predicate,values]=scope(user,'r.employeeId')
 return db.all(flowSql+' WHERE '+predicate+filter+' ORDER BY r.createdAt DESC,r.rowid DESC '+tail,...values,...args).map(r=>({...r,targetDepartment:r.targetDepartment||''}))
}
export function attendanceRows(db,user,stamp,shifts,start,end){
 const [where,args]=scope(user)
 return db.all('SELECT * FROM attendance WHERE date>=? AND date<? AND '+where+' ORDER BY date DESC,rowid DESC',start,end,...args).map(r=>attendanceStatus(r,shifts.get(r.shiftId),stamp))
}
function inviteCounts(db,today){
 const exits=plannedExits(db)
 const rows=db.all(`SELECT e.id,i.id invitation FROM employees e LEFT JOIN accounts a ON a.employeeId=e.id
   LEFT JOIN account_invites i ON e.id=i.employeeId AND i.digest IS NOT NULL AND i.expires>?
   WHERE a.username IS NULL AND e.status<>'离职' AND e.hireDate<=?`,Date.now(),today)
 let eligibleInvites=0,pendingInvites=0
 for(const row of rows){
   if(exits.has(row.id)&&exits.get(row.id)<=today)continue
   if(row.invitation)pendingInvites++
   else eligibleInvites++
 }
 return {eligibleInvites,pendingInvites}
}
function summary(db,d,stamp,home){
 const user=d.user,admin=user.role==='admin',personal=user.role==='staff'
 const [where,args]=scope(user)
 return cached(db,'summary:'+user.employeeId+':'+db.inboxRevision(user.employeeId)+(home?':home':''),stamp,()=>{
   const pending=db.all(`SELECT r.id,r.employeeId,r.type,r.createdAt,r.status,r.startDate,f.route,f.submitterId,f.stage,f.firstReviewerId FROM requests r LEFT JOIN request_flow f ON f.id=r.id WHERE r.status='待审批' AND ${where} ORDER BY r.createdAt ASC,r.rowid ASC`,...args)
   const mine=pending.filter(r=>canReview(user,r)),regular=mine.filter(r=>['请假','补卡','加班'].includes(r.type))
   // Only expose the oldest four authorized summaries for each type. Details are read on demand.
   const queueByType=home&&!personal?Object.create(null):undefined
   if(queueByType)for(const {id,employeeId,type,createdAt,startDate,stage,route} of mine){
     const group=queueByType[type]??={count:0,items:[]}
     group.count++
     if(group.items.length<4)group.items.push({id,employeeId,type,createdAt,startDate,stage,route})
   }
   const next=personal?db.all('SELECT r.id,r.employeeId,r.type,r.createdAt,r.status,r.startDate,f.effect,f.stage,f.route FROM requests r LEFT JOIN request_flow f ON r.id=f.id WHERE r.employeeId=? ORDER BY r.createdAt DESC,r.rowid DESC LIMIT 4',user.employeeId):mine.slice(0,4)
   const waiting=db.one('SELECT COUNT(*) n FROM reviews WHERE score IS NULL AND '+where,...args).n
   const interviews=admin?db.one("SELECT COUNT(*) n FROM candidates WHERE stage='面试'").n:0
   const unread=db.one('SELECT COUNT(*) n FROM notices WHERE employeeId=? AND seenAt IS NULL',user.employeeId).n
   const due=allowedRecords(db,user,d.customApps,{due:day(d.today,Math.max(7,...d.customApps.map(a=>a.lead||0)))})
   const open=db.all('SELECT app,status,due,count(*) AS n FROM extensions'+due.where+' GROUP BY app,status,due',...due.args)
   const defs=new Map(d.customApps.map(a=>[a.id,{...a,until:day(d.today,a.lead??7)}]))
   const week=day(d.today,7)
   const follow=open.filter(r=>!isClosed(d,r)&&!defs.get(r.app)?.archived&&r.due<=(defs.get(r.app)?.until||week)).reduce((n,x)=>n+x.n,0)
   const attendance=recent(db,user,new Map(d.shifts.map(s=>[s.id,s])),stamp,home)
   const startup=admin&&home?{
    ...inviteCounts(db,d.today),
    active:d.employees.filter(e=>e.status!=='离职'&&e.hireDate<=d.today).length,
    ...db.one(`SELECT COUNT(DISTINCT a.employeeId) activeAccounts,
       COUNT(DISTINCT CASE WHEN a.role='admin' THEN a.employeeId END) activeAdmins,
       COUNT(DISTINCT CASE WHEN a.role='manager' THEN a.employeeId END) activeManagers
       FROM accounts a JOIN employees e ON e.id=a.employeeId
       WHERE a.disabled=0 AND e.status<>'离职' AND e.hireDate<=?`,d.today),
    activeScheduled:db.one(`SELECT COUNT(DISTINCT t.employeeId) n FROM attendance t
       JOIN employees e ON e.id=t.employeeId
       WHERE t.date BETWEEN ? AND ? AND e.status<>'离职' AND e.hireDate<=?`,d.today,week,d.today).n,
    accounts:db.one("SELECT COUNT(*) n FROM accounts WHERE disabled=0").n,
    staffAccounts:db.one("SELECT COUNT(*) n FROM accounts WHERE disabled=0 AND role='staff'").n,
    scheduledEmployees:db.one("SELECT COUNT(DISTINCT employeeId) n FROM attendance WHERE date>=?",d.today).n,
    departments:d.departments.length
   }:undefined
   return {queue:next,queueByType,startup,pendingCount:pending.length,reviewCount:mine.length,workCount:regular.length,waiting,interviews,unread,follow,...attendance}
 })
}
function staffList(db,user,page){
 const [where,args]=scope(user,'id')
 const columns=['id','code','name','department','position','level','status','hireDate','contractEnd','probationEnd','exitDate','shiftId','supervisorId','version']
 if(page==='员工档案')columns.push('phone')
 if(user.role==='admin'&&page==='薪酬管理')columns.push('salary')
 return db.all('SELECT '+columns.join(',')+' FROM employees WHERE '+where+' ORDER BY rowid DESC',...args)
}
function periodScope(db,d,page,filter){
 const payroll=page==='薪酬管理',admin=d.user.role==='admin'
 let [where,args]=scope(d.user)
 if(payroll&&!admin){where="employeeId=? AND status='已发布'";args=[d.user.employeeId]}
 const table=payroll?'payroll':'reviews',field=payroll?'month':'period'
 const keys=db.all(`SELECT ${field} AS period,MAX(rowid) AS latest FROM ${table} WHERE ${where} GROUP BY ${field} ORDER BY ${payroll?'month DESC':'latest DESC'}`,...args).map(r=>r.period)
 d.periods=keys
 d.range=filter&&keys.includes(filter)?filter:''
 const recent=keys.slice(0,payroll?3:2)
 d.recent=recent
 const selected=d.range?[d.range]:recent
 if(!selected.length)return
 d[table]=db.all(`SELECT * FROM ${table} WHERE ${where} AND ${field} IN (SELECT value FROM json_each(?)) ORDER BY ${payroll?'month DESC,':''}rowid DESC`,...args,JSON.stringify(selected))
}
function compactAttendance(d,items){
 if(!items.length)return
 const fields=dayColumns
 d.attendanceColumns=fields
 d.attendance=items.map(r=>fields.map(k=>r[k]))
}
export function workspace(db,user,query){
 const stamp=now(),today=stamp.slice(0,10),page=query.page||'工作台',month=query.month||today.slice(0,7)
 ensure(typeof page==='string'&&permits(user.role,page),'无权访问此页面',403)
 const [start,end]=monthBounds(month),[where,args]=scope(user)
 const admin=user.role==='admin'
 const d={page,user,today,loadedMonth:month,demo:db.demo,drill:!!db.drill,settings:getSettings(db,user),
  employees:staffList(db,user,page),departments:db.all('SELECT * FROM departments ORDER BY rowid'),shifts:db.all('SELECT * FROM shifts ORDER BY rowid'),
  attendance:[],requests:[],payroll:[],reviews:[],accounts:[],logs:[],records:[],candidates:[],openings:[],interviews:[],
  customApps:appList(db,user),lockedMonths:db.all('SELECT month FROM month_closures WHERE locked=1').map(x=>x.month),
  revision:db.pageRevision(page,user.employeeId)}
 if(page==='组织架构'&&user.role==='manager')d.departments=d.departments.filter(x=>x.name===user.department)
 d.stats=summary(db,d,stamp,page==='工作台')
 const shifts=new Map(d.shifts.map(s=>[s.id,s]))
 if(page==='工作台')d.requests=d.stats.queue
 if(['考勤管理','排班管理'].includes(page)){
   if(query.compact==='1')projectAttendance(db,d,stamp,query.range)
   if(query.compact!=='1'||d.range===undefined){
     const rows=attendanceRows(db,user,stamp,shifts,day(start,-7),day(end,7))
     compactAttendance(d,rows)
   }
 }
 if(page==='人力报表')d.report=monthlyReport(db,user,month)
 if(['审批中心','晋升管理'].includes(page)){
    d.list=requestList(db,user,{type:page==='晋升管理'?'晋升':''})
    d.requests=d.list.items
 }
 if(page==='绩效考核'||page==='薪酬管理')periodScope(db,d,page,term(query.range,80))
 if(page==='薪酬管理')annotatePay(db,d.payroll,d.user)
 if(page==='操作日志'){
   d.list=logsList(db,user,{})
   d.logs=d.list.items
   d.logActors=db.all('SELECT DISTINCT actor FROM logs ORDER BY actor LIMIT 600').map(x=>x.actor)
   d.actions=db.all('SELECT DISTINCT action FROM logs ORDER BY action LIMIT 500').map(x=>x.action)
 }
 if(page==='消息中心')d.list=noticeList(db,user,{})
 if(['账号管理','开放接口','企业设置'].includes(page))d.accounts=db.all('SELECT username,employeeId,role,disabled,version FROM accounts').map(x=>({...x,disabled:!!x.disabled}))
 if(admin&&page==='招聘管理'){
   d.candidates=db.all("SELECT * FROM candidates ORDER BY rowid DESC")
   extendRecruiting(db,d)
 }
 if(page==='业务应用'){
  d.appStats=appSummary(db,user,d.customApps,today)
  // Older local clients still consume a small recent-record projection.
  if(query.compact!=='1'){
    const allowed=allowedRecords(db,user,d.customApps)
    d.records=db.all('SELECT * FROM extensions'+allowed.where+' ORDER BY rowid DESC LIMIT 100',...allowed.args).map(decodeRecord)
  }
 }
 if(page==='智能助手')Object.assign(d,assistantSummary(db,user),{questionExamples:examples(user)})
 return d
}
export async function sendProjection(req,res,value){
 const json=JSON.stringify(value)
 // Only compress these read-only data pages. Login and credential issuance are deliberately excluded.
 res.type('json').vary('Accept-Encoding')
 if(json.length>2048&&req.acceptsEncodings('gzip','identity')==='gzip'){
  const buf=await compress(json,{level:1})
  res.set('Content-Encoding','gzip').send(buf)
 }else res.send(json)
}
export function mountWorkspace(app,db,auth){
 for(const [path,fn]of Object.entries({insights:insightList,apps:appRecords,lifecycle:lifecycleList,requests:requestList,logs:logsList,notices:noticeList})){
   app.get('/api/list/'+path,auth,async(req,res)=>sendProjection(req,res,{...fn(db,req.user,req.query),revision:db.pageRevision(path==='logs'?'操作日志':undefined,req.user.employeeId)}))
 }
 app.get('/api/openings',auth,(req,res)=>{
   ensure(req.user.role==='admin','仅管理员可管理招聘',403)
   res.json({openings:getOpenings(db,req.user)})
 })
 app.get('/api/workspace',auth,async(req,res)=>{
   const value=workspace(db,req.user,req.query)
   if(req.method!=='HEAD')captureWorkspace(db,value)
   return sendProjection(req,res,value)
 })
 app.get('/api/message-item',auth,(req,res)=>{
   const {select,args}=noticeProjection(db,req.user)
   const msg=db.one(select+' WHERE id=?',...args,term(req.query.id,80))
   ensure(msg&&['reviews','payroll'].includes(msg.kind),'消息不可用',404)
   const item=db.byId(msg.kind,msg.target)
   ensure(item,'来源记录不存在',404)
   visibleEmployee(db,req.user,item.employeeId)
   if(msg.kind==='payroll')ensure(req.user.role==='admin'||item.employeeId===req.user.employeeId&&item.status==='已发布','无权访问该工资单',403)
   if(req.method!=='HEAD')captureAccess(db,req.user,msg.kind==='payroll'?'工资单详情':'绩效详情',[item.employeeId],{period:item.month||''})
   res.json({item})
 })
 app.get('/api/profile',auth,(req,res)=>{
   const e=visibleEmployee(db,req.user,req.query.id)
   const requests=projectedRequests(db,req.user,' AND r.employeeId=?',[e.id],'LIMIT 50')
   const reviews=db.all('SELECT * FROM reviews WHERE employeeId=? ORDER BY rowid DESC LIMIT 100',e.id)
   const changes=db.all('SELECT * FROM employee_changes WHERE employeeId=? ORDER BY rowid DESC LIMIT 50',e.id).map(r=>({...r,before:JSON.parse(r.before),after:JSON.parse(r.after)}))
   if(req.method!=='HEAD')captureAccess(db,req.user,'个人档案详情',[e.id])
   res.json({employee:e,requests,reviews,changes,rates:payRates(db,req.user,e.id),tasks:employeeTasks(db,req.user,e.id),
   managedContract:!!db.byId('contract_profiles',e.id)})
 })
 app.get('/api/record',auth,(req,res)=>{
  const allowed=allowedRecords(db,req.user)
  const row=db.one('SELECT * FROM extensions '+allowed.where+' AND id=?',...allowed.args,term(req.query.id))
  ensure(row,'记录不存在或当前账号无权查看',404)
  const record=decodeRecord(row)
  res.json({record,history:eventHistory(db,row.app,row.id),balance:row.app==='leave'?balanceFor(db,row):null,trace:row.app==='leave'?grantTrace(db,row.id):null})
 })
}
