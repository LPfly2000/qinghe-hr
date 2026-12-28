import {ensure,day} from './db.js'
import {term,scope,pageBounds} from './access.js'
import {flowSql,noticeProjection} from './flows.js'
import {defaultRoutes} from '../shared/workflow.js'
const valid=(v,list)=>{const text=term(v,32);ensure(!text||list.includes(text),'筛选分类无效');return text}
function dateValue(v){
 const str=term(v,10)
 ensure(!str||/^\d{4}-\d{2}-\d{2}$/.test(str)&&Number.isFinite(Date.parse(str))&&day(str,0)===str,'筛选日期无效')
 return str
}
function constrain(where,args,clause,...values){where.push(clause);args.push(...values)}
function pageResult(db,base,select,where,args,order,params){
 const {page,limit,offset}=pageBounds(params,500)
 const condition=' WHERE '+where.map(x=>'('+x+')').join(' AND ')
 const total=db.one('SELECT COUNT(*) AS n '+base+condition,...args).n
 const items=db.all(select+condition+' ORDER BY '+order+' LIMIT ? OFFSET ?',...args,limit,offset)
 return {items,total,page,pageSize:limit}
}
export function requestList(db,user,params){
 const [clause,args]=scope(user,'r.employeeId'),where=[clause]
 const eid=term(params.employeeId,80)
 if(eid)constrain(where,args,'r.employeeId=?',eid)
 const queue=valid(params.queue,['待我审批','我发起的','与我相关','待生效','需复核'])
 const status=valid(params.status,['待审批','已通过','已驳回','已撤回','已撤销'])
 const type=valid(params.type,Object.keys(defaultRoutes))
 const start=dateValue(params.start),end=dateValue(params.end),q=term(params.q),dept=term(params.department)
 if(start&&end)ensure(start<=end,'截止日不能早于起始日')
 if(start)constrain(where,args,'r.endDate>=?',start)
 if(end)constrain(where,args,'r.startDate<=?',end)
 if(type)constrain(where,args,'r.type=?',type)
 if(status)constrain(where,args,'r.status=?',status)
 if(dept)constrain(where,args,'e.department=?',dept)
 if(queue==='待我审批'){
   const stages=user.role==='admin'?['either','hr']:user.role==='manager'?['either','manager']:[]
   constrain(where,args,`r.status='待审批' AND r.employeeId<>? AND COALESCE(f.submitterId,'')<>? AND COALESCE(f.firstReviewerId,'')<>?
     AND COALESCE(f.stage,CASE WHEN r.type IN ('请假','加班','补卡') THEN 'either' ELSE 'hr' END) IN (SELECT value FROM json_each(?))`,
     user.employeeId,user.employeeId,user.employeeId,JSON.stringify(stages))
 }else if(queue==='我发起的'&&user.role==='staff'){
   // Staff scope already uses requests_owner for this employee alone.
   constrain(where,args,'COALESCE(f.submitterId,r.employeeId)=?',user.employeeId)
 }else if(queue==='我发起的'){
   // The submitter can file on behalf of another employee. Only legacy requests
   // without an identified submitter fall back to the subject. Keep scope in
   // the outer query so a transfer cannot restore access via the submitter.
   constrain(where,args,`r.id IN (
     SELECT id FROM request_flow WHERE submitterId=?
     UNION ALL
     SELECT old.id FROM requests old LEFT JOIN request_flow flow ON flow.id=old.id
     WHERE old.employeeId=? AND flow.submitterId IS NULL
   )`,user.employeeId,user.employeeId)
 }
 else if(queue==='与我相关')constrain(where,args,'r.employeeId=? OR f.submitterId=? OR f.firstReviewerId=? OR r.id IN (SELECT requestId FROM request_events WHERE actorId=?)',user.employeeId,user.employeeId,user.employeeId,user.employeeId)
 else if(queue)constrain(where,args,'f.effect=?',queue)
 if(q)constrain(where,args,`instr(lower(e.code||' '||e.name||' '||e.department||' '||r.type||' '||r.startDate||' '||r.reason||' '||COALESCE(r.comment,'')||' '||COALESCE(f.leaveKind,'')||' '||COALESCE(f.submitterName,'')),lower(?))>0`,q)
 const more=' JOIN employees e ON e.id=r.employeeId'
 return pageResult(db,'FROM requests r LEFT JOIN request_flow f ON f.id=r.id'+more,flowSql+more,where,args,queue==='待我审批'?'r.createdAt ASC,r.rowid ASC':'r.createdAt DESC,r.rowid DESC',params)
}
export function logsList(db,user,params){
 ensure(user.role==='admin','仅管理员可查阅操作日志',403)
 const where=['1'],args=[]
 const start=dateValue(params.start),end=dateValue(params.end),q=term(params.q),actor=term(params.actor),action=term(params.action)
 if(start&&end)ensure(start<=end,'截止日不能早于起始日')
 if(start)constrain(where,args,'createdAt>=?',start)
 if(end)constrain(where,args,'createdAt<?',day(end,1))
 if(actor)constrain(where,args,'actor=?',actor)
 if(action)constrain(where,args,'action=?',action)
 if(q)constrain(where,args,"instr(lower(actor||' '||action||' '||COALESCE(detail,'')),lower(?))>0",q)
 return pageResult(db,'FROM logs','SELECT * FROM logs',where,args,'createdAt DESC,rowid DESC',params)
}
export function noticeList(db,user,params){
 const {from,select,args}=noticeProjection(db,user),where=['1']
 const q=term(params.q)
 if(params.unread==='1')where.push('seenAt IS NULL')
 if(q)constrain(where,args,"instr(lower(title||' '||body),lower(?))>0",q)
 return pageResult(db,from,select,where,args,'createdAt DESC,ordinal DESC',params)
}
