import {closingInputs} from './closingInputs.js'
import {leaveDays} from '../shared/halfDay.js'
import {activeRosterOn} from './organization.js'
// Payroll and attendance close together. Issue/acknowledgement messages remain usable after close.
import {createHash,randomUUID}from'node:crypto'
import {now,ensure,day}from'./db.js'
import {monthBounds,term,scope}from'./access.js'
import {attendanceStatus}from'./attendance.js'
import {fen,yuan}from'../shared/pay.js'
import {workTypes}from'../shared/workflow.js'
const admin=user=>ensure(user.role==='admin','月结仅限管理员',403)
const signature=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const totalBy=(rows,key)=>rows.reduce((n,r)=>n+r[key],0)
function monthly(db,month,user,checking=false){
 const [start,end]=monthBounds(month),stamp=now(),today=stamp.slice(0,10)
 const [employeeColumn,employeeArgs]=scope(user,'id'),[predicate,args]=scope(user)
 const [where,values]=scope(user,'r.employeeId')
 const admin=user.role==='admin'
 const shifts=new Map(db.all('SELECT * FROM shifts ORDER BY id').map(x=>[x.id,x]))
 const staff=db.all('SELECT id,code,name,status,department,position,hireDate,exitDate,version FROM employees WHERE '+employeeColumn+' ORDER BY code',...employeeArgs)
 const payroll=admin?db.all(`SELECT p.*,pr.id AS proposal,m.revision AS replyVersion,m.receipt,m.department AS postedDepartment,m.empCode AS postedCode,m.empName AS postedName FROM payroll p LEFT JOIN pay_meta m ON p.id=m.id LEFT JOIN pay_proposals pr ON pr.id=p.id WHERE month=? AND p.status<>'已作废' ORDER BY p.id`,month):[]
 const requests=db.all(`SELECT r.id,r.type,r.status,r.employeeId,r.startDate,r.endDate,r.hours,f.effect,f.version FROM requests r LEFT JOIN request_flow f ON r.id=f.id WHERE r.startDate<? AND r.endDate>=? AND ${where} ORDER BY r.id`,end,start,...values)
 const raw=db.all('SELECT * FROM attendance WHERE date>=? AND date<? AND '+predicate+' ORDER BY date,rowid',start,end,...args)
 const departments=new Map(db.all("SELECT id,name FROM departments").map(x=>[x.name,x.id]))
 const byEmp=new Map()
 const monthLast=day(end,-1)
 const observedTo=monthLast<today?monthLast:today
 const historic=admin&&monthLast<today?new Map(activeRosterOn(db,monthLast).people.map(x=>[x.id,x])):null
 let estimated=0
 for(const e of staff){
  const prior=historic?.get(e.id)
  const gone=e.exitDate|| (e.status==='离职'?'unknown':'')
  const hired=e.hireDate<end
  const covers=hired&&(!gone||gone!=='unknown'&&gone>=start)
  const active=+(e.hireDate<=observedTo&&(!gone||gone!=='unknown'&&gone>observedTo))
  if(historic&&active&&!prior)estimated++
  byEmp.set(e.id,{id:e.id,name:e.name,code:prior?.code||e.code,department:prior?.department||e.department,departmentId:prior?.departmentId||departments.get(prior?.department||e.department),eligible:covers,
   source:prior?'任职历史':historic?'当前档案参考':'当前部门',
   head:active,trial:+(active&&(prior?.status||e.status)==='试用'),new:+e.hireDate.startsWith(month),exits:+!!e.exitDate?.startsWith(month),
   recorded:0,scheduled:0,present:0,minutes:0,early:0,late:0,missing:0,anomalies:0,leave:0,rest:0,
   overtime100:0,promo:0,pending:0,paid:0,unsettled:0,draft:0,netFen:0,flags:[]})
 }
 const running=[]
 for(const att of raw){
   const r=byEmp.get(att.employeeId)
   if(!r)continue
   const a=attendanceStatus(att,shifts.get(att.shiftId),stamp)
   r.recorded++
   r.leave+=leaveDays(a)
   if(a.status==='请假')continue
   if(a.status==='休息'){r.rest++;continue}
   r.minutes+=a.workMinutes
   if(a.date<=observedTo){r.scheduled++;if(a.inTime)r.present++}
   if(a.flags.length)r.anomalies++
   if(a.flags.includes('早退'))r.early++
   if(a.flags.includes('迟到'))r.late++
   if(a.flags.includes('缺卡'))r.missing++
   if(month<today.slice(0,7)&&!a.flags.includes('缺卡')&&(!a.inTime||!a.outTime))running.push(r.code)
 }
 const pending=[]
 for(const req of requests){
   const r=byEmp.get(req.employeeId)
   if(!r)continue
   if((req.status==='待审批'&&(workTypes.includes(req.type)||req.startDate<end))||['待生效','需复核'].includes(req.effect)){
     r.pending++
     pending.push({id:req.id,employeeId:r.id,name:r.name,code:r.code,type:req.type,start:req.startDate,state:req.effect||req.status})
   }
   if(req.status==='已通过'&&req.startDate.startsWith(month)&&!['待生效','需复核','已取消'].includes(req.effect)){
     if(req.type==='晋升')r.promo++
     if(req.type==='加班')r.overtime100+=Math.round(req.hours*100)
   }
 }
 let drafts=0,questions=0,issues=0
 for(const p of payroll){
   const r=byEmp.get(p.employeeId)
   if(!r)continue
   if(p.proposal)r.flags.push('工资待更正')
   if(p.status==='草稿'){drafts++;r.draft=1;r.payId=p.id;r.flags.push('工资草稿');continue}
   r.paid=1;r.netFen=fen(p.total);r.receipt=p.receipt||'待确认';r.payId=p.id
   if(p.postedCode)r.publishedAs={code:p.postedCode,name:p.postedName,department:p.postedDepartment}
   if(r.receipt!=='已确认')r.unsettled=1
   if(r.receipt==='有疑问'){questions++;r.flags.push('工资有疑问')}
   if(!r.netFen)r.flags.push('工资为零')
   if(!r.eligible||r.netFen!==fen(p.base)+fen(p.bonus)-fen(p.deduction)){
     issues++;r.flags.push(!r.eligible?'工资月份与在职日期冲突':'金额不符')
   }
 }
 const extra=admin&&checking?closingInputs(db,month,start,end,byEmp):null
 const people=Array.from(byEmp.values()).filter(r=>r.variancePending||r.piece||r.benefit||r.eligible||r.recorded||r.pending||r.paid||r.draft||r.overtime100||r.new||r.exits)
 for(const r of people){
  if(r.pending)r.flags.push('待办未结')
  if(r.eligible&&!r.recorded)r.flags.push('无考勤记录')
  if(r.anomalies)r.flags.push('异常 '+r.anomalies+' 人日')
  if(admin&&r.eligible&&!r.paid&&!r.draft)r.flags.push('缺工资单')
  if(admin&&r.unsettled&&r.receipt!=='有疑问')r.flags.push(r.receipt)
 }
 const totals=Object.fromEntries(['head','trial','new','exits','recorded','present','scheduled','minutes','early','late','missing','anomalies','leave','rest','overtime100','promo','pending','paid','unsettled','draft','netFen'].map(key=>[key,totalBy(people,key)]))
 if(extra)Object.assign(totals,extra.totals)
 const blockers=extra?.blockers||[],warnings=extra?.warnings||[]
 const reason=(list,condition,text)=>{if(condition)list.push(text)}
 reason(blockers,month>=today.slice(0,7),'只能结算已结束的月份')
 reason(blockers,!raw.length&&!payroll.length,'没有可结算的考勤或工资单')
 reason(blockers,running.length,running.length+' 条班次尚未结束，请在跨日班次结束后再试')
 reason(blockers,pending.length,pending.length+' 项申请尚未办结或生效')
 reason(blockers,drafts,drafts+' 张工资单仍是草稿')
 const proposals=payroll.filter(p=>p.proposal).length
 reason(blockers,proposals,proposals+' 张工资更正待复核')
 reason(blockers,questions,questions+' 张工资单有员工疑问待处理')
 reason(blockers,issues,issues+' 张工资单的金额或在职日期不一致')
 const noPayroll=people.filter(r=>r.eligible&&!r.draft&&!r.paid).length
 const noRecords=people.filter(r=>r.eligible&&!r.recorded).length
 reason(warnings,totals.anomalies,totals.anomalies+' 个异常出勤人日，含缺卡 '+totals.missing+' 人日')
 reason(warnings,noPayroll,noPayroll+' 人没有工资单')
 reason(warnings,noRecords,noRecords+' 人没有考勤记录')
 reason(warnings,totals.unsettled,totals.unsettled+' 张工资单尚未确认，锁定后仍可反馈')
 const zero=people.filter(r=>r.paid&&!r.netFen).length
 reason(warnings,zero,zero+' 张工资单合计为零')
 reason(warnings,estimated,estimated+' 人无该月末的历史任职记录，部门及试用状态暂按当前档案归集')
 const snapshot={month,totals,people,pending,blockers,warnings,observedTo,estimated}
 if(checking)snapshot.fingerprint=signature([staff,extra?.evidence,raw.map(x=>[x.id,x.version]),requests,payroll,Array.from(shifts.values()),totals,blockers,warnings,people])
 return snapshot
}
function preview(db,user,month){
 admin(user)
 monthBounds(month)
 const row=db.one('SELECT * FROM month_closures WHERE month=?',month)
 const locked=!!row?.locked
 const data=locked?JSON.parse(row.snapshot):monthly(db,month,user,true)
 const token=signature([month,user.employeeId,row?.version||0,locked,data.fingerprint])
 delete data.fingerprint
 const history=db.all('SELECT ev.actor,ev.action,ev.reason,ev.createdAt,ev.summary,s.id AS archiveId,s.version FROM closure_events ev LEFT JOIN closure_archives s ON s.id=ev.id WHERE ev.month=? ORDER BY ev.rowid DESC',month).map(x=>({...x,summary:JSON.parse(x.summary)}))
 return {...data,token,locked,changedAt:row?.changedAt,actor:row?.actor,reason:row?.reason,history,version:row?.version||0}
}
function change(db,user,body){
 admin(user)
 const {month,token,lock}=body
 const reason=term(body.reason,500)
 ensure(reason,'请写明核对结果或重新开放原因')
 ensure(typeof lock==='boolean','请选择结算动作')
 const current=preview(db,user,month)
 ensure(token===current.token&&current.locked!==lock,'月结状态或数据已变化，请重新核对后操作',409)
 if(lock){
   ensure(!current.blockers.length,current.blockers.join('，'),409)
   ensure(!current.warnings.length||body.acknowledge===true,'请确认已核对所有提醒')
 }
 const {history,token:discard,actor,reason:oldReason,changedAt,version,locked,...snapshot}=current
 const stamp=now(),action=lock?'月结锁定':'重新开放'
 db.run(`INSERT INTO month_closures(month,locked,actor,reason,changedAt,version,snapshot) VALUES(?,?,?,?,?,?,?)
 ON CONFLICT(month) DO UPDATE SET locked=excluded.locked,actor=excluded.actor,reason=excluded.reason,changedAt=excluded.changedAt,version=excluded.version,snapshot=excluded.snapshot`,
   month,+lock,user.name,reason,stamp,version+1,JSON.stringify(snapshot))
 const eventId=randomUUID()
 db.put('closure_events',{id:eventId,month,action,actor:user.name,reason,createdAt:stamp,summary:JSON.stringify(snapshot.totals)})
 if(lock)db.put('closure_archives',{id:eventId,month,version:version+1,snapshot:JSON.stringify(snapshot)})
 db.log(user.username,action,month+' · '+reason)
 return {locked:lock,version:version+1}
}
function archived(db,user,query){
 admin(user)
 const entry=db.byId('closure_archives',term(query.id,80))
 ensure(entry&&entry.month===query.month,'结算档案不存在',404)
 const {fingerprint,...snapshot}=JSON.parse(entry.snapshot)
 return {...snapshot,version:entry.version}
}
function allowExport(db,user,body){
 admin(user)
 const {month,mode,ids,id,token}=body
 const labels={current:'月结核对单',archive:'结算快照',diff:'月结差异'}
 ensure(Object.hasOwn(labels,mode)&&typeof mode==='string','无效的月结导出类型')
 ensure(Array.isArray(ids)&&ids.length>0&&ids.length<=10000&&ids.every(x=>typeof x==='string')&&new Set(ids).size===ids.length,'请先选择有效的核对清单')
 const visible=new Set()
 if(mode!=='archive'){
   const current=preview(db,user,month)
   ensure(token===current.token,'当月数据已变化，请重新检查后再导出',409)
   for(const e of current.people)visible.add(e.id)
 }
 let revision=''
 if(mode!=='current'){
   const history=archived(db,user,{id,month})
   revision=' · 第 '+history.version+' 次操作'
   for(const e of history.people)visible.add(e.id)
 }
 ensure(ids.every(x=>visible.has(x)),'导出范围与所选月份不一致',409)
 db.log(user.username,'导出'+labels[mode],month+revision+' · '+ids.length+' 条 · 含工资、考勤及关联结算')
 return {count:ids.length}
}
export function mountClosing(app,db,auth){
 app.post('/api/closing/export',auth,(req,res)=>res.json(db.transaction(()=>allowExport(db,req.user,req.body))))
 app.get('/api/closing/archive',auth,(req,res)=>res.json(archived(db,req.user,req.query)))
 app.get('/api/closing',auth,(req,res)=>res.json(preview(db,req.user,req.query.month)))
 app.post('/api/closing',auth,(req,res)=>res.json({ok:true,...db.transaction(()=>change(db,req.user,req.body))}))
}
export function monthlyReport(db,user,month,options={}){
 ensure(user.role!=='staff','无查看权限',403)
 const closed=db.one('SELECT snapshot,changedAt FROM month_closures WHERE month=? AND locked=1',month)
 const data=closed?JSON.parse(closed.snapshot):monthly(db,month,user)
 const visible=user.role==='manager'?new Set(db.all('SELECT id FROM employees WHERE department=?',user.department).map(x=>x.id)):null
 const unit=visible&&db.one('SELECT id FROM departments WHERE name=?',user.department)?.id
 // Old snapshots have only a name. A reused name is not sufficient evidence of access.
 const known=new Map()
 if(data.people.some(x=>!x.departmentId)){
  for(const x of db.all('SELECT name,departmentId FROM organization_events UNION SELECT name,id FROM departments')){
    if(!known.has(x.name))known.set(x.name,new Set())
    known.get(x.name).add(x.departmentId)
  }
 }
 const people=data.people.filter(x=>{
    if(!visible)return true
    if(!unit||!visible.has(x.id))return false
    if(x.departmentId)return x.departmentId===unit
    const matches=known.get(x.department)
    return matches?.size===1&&matches.has(unit)
 })
 const rows=new Map(),names=new Map()
 const keys=['head','trial','new','exits','recorded','present','scheduled','minutes','early','late','missing','anomalies','leave','rest','overtime100','promo']
 if(user.role==='admin')keys.push('netFen','paid')
 for(const e of people){
  const matches=known.get(e.department)
  const departmentId=e.departmentId||(matches?.size===1?[...matches][0]:null)
  const key=departmentId||'unresolved:'+e.department
  if(!rows.has(key))rows.set(key,{id:e.department,...(options.byUnit?{departmentId,estimated:0}:{}),...Object.fromEntries(keys.map(k=>[k,0]))})
  if(!names.has(key))names.set(key,new Set())
  names.get(key).add(e.department)
  const row=rows.get(key)
  if(options.byUnit&&e.head&&e.source==='当前档案参考')row.estimated++
  for(const k of keys)row[k]+=e[k]||0
 }
 // A department may have both a historical and a present name within one
 // report. Never merge namesakes, and retain historical snapshot labels where unique.
 const current=new Map(db.all('SELECT id,name FROM departments').map(d=>[d.id,d.name]))
 const used=new Set()
 const ordered=Array.from(rows.keys()).sort((a,b)=>Number(names.get(b).has(current.get(b)))-Number(names.get(a).has(current.get(a))))
 for(const key of ordered){
  const row=rows.get(key),aliases=[...names.get(key)],nowName=current.get(key)
  if(aliases.length>1&&nowName)row.id=nowName
  const conflicts=aliases.filter(alias=>alias!==row.id&&[...names.values()].some(group=>group!==names.get(key)&&group.has(alias)))
  if(used.has(row.id)&&nowName&&row.id!==nowName)row.id=nowName+'（原'+row.id+'）'
  else if(conflicts.length)row.id+='（原'+conflicts.join('、')+'）'
  const base=row.id
  let n=1
  while(used.has(row.id))row.id=base+'（历史分组 '+(++n)+'）'
  used.add(row.id)
 }
 return {rows:Array.from(rows.values()).sort((a,b)=>b.head-a.head),observedTo:data.observedTo,estimated:user.role==='admin'?data.estimated:undefined,lockedAt:closed?.changedAt}
}
