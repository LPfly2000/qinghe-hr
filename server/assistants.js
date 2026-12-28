// Deterministic checks over authorized facts. Indexes never leave the server.
// A disposition belongs to a single user and a single version of the evidence.
import {createHash} from 'node:crypto'
import {ensure,now,day} from './db.js'
import {term,pageBounds,scope} from './access.js'
import {allowedRecords,appList} from './extensions.js'
import {employeeQualitySummary} from './employeeImport.js'
import {attendanceStatus} from './attendance.js'
import {reviewGaps} from './reviewCoverage.js'
import {watchAgents} from './watches.js'
import {availableAgents} from '../shared/agents.js'
import {canReview,stageNames} from '../shared/workflow.js'
import {person} from '../shared/metrics.js'

export function assistantSchema(db,exec){
 exec(`CREATE TABLE IF NOT EXISTS assistant_marks(
   employeeId TEXT NOT NULL REFERENCES employees(id), fingerprint TEXT NOT NULL, state TEXT NOT NULL,
   untilDay TEXT NOT NULL, note TEXT NOT NULL, updated TEXT NOT NULL, version INTEGER NOT NULL,
   PRIMARY KEY(employeeId,fingerprint)
 ) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS assistant_retention ON assistant_marks(updated);`)
}
export function purgeAssistantMarks(db){
 db.run('DELETE FROM assistant_marks WHERE updated<?',day(now().slice(0,10),-180))
}
const cache=new WeakMap()
const fingerprint=arr=>createHash('sha256').update(JSON.stringify(arr)).digest('hex')
function inputs(db,user,stamp){
 const today=stamp.slice(0,10)
 const admin=user.role==='admin'
 const [where,args]=scope(user),[personScope,personArgs]=scope(user,'id')
 const customApps=appList(db,user)
 const until=day(today,Math.max(30,...customApps.map(a=>a.lead??7)))
 const records=allowedRecords(db,user,customApps,{due:until})
 const shifts=new Map(db.all('SELECT * FROM shifts').map(s=>[s.id,s]))
 const query='SELECT id,code,name,department,position,status,hireDate,version,contractEnd,probationEnd'+(admin?',phone,level,shiftId,salary':'')+' FROM employees WHERE '+personScope
 const d={user,today,customApps,employees:db.all(query,...personArgs),
  records:db.all('SELECT id,app,title,employeeId,due,status,version FROM extensions'+records.where+' ORDER BY due,rowid',...records.args),
  requests:db.all(`SELECT r.id,r.type,r.status,r.employeeId,r.startDate,r.createdAt,f.stage,f.submitterId,f.firstReviewerId,f.version
    FROM requests r LEFT JOIN request_flow f ON r.id=f.id WHERE r.status='待审批' AND `+where+' ORDER BY r.createdAt,r.rowid',...args),
  reviews:db.all('SELECT id,employeeId,period,score,weight,response,version FROM reviews WHERE '+where+' ORDER BY rowid DESC',...args),
  attendance:[]}
 for(const r of d.requests)r.reason=(canReview(user,r)?'待我处理 · ':r.employeeId===user.employeeId?'本人申请 · ':'等待处理 · ')+(stageNames[r.stage]||'审批中')
 // Standard day shifts on time cannot be anomalous. All missing or overnight clocks
 // go through the same offset and shift calculation as attendance detail.
 const rows=db.all(`SELECT a.* FROM attendance a JOIN shifts s ON a.shiftId=s.id
   WHERE a.date BETWEEN ? AND ? AND COALESCE(a.status,'') NOT IN ('休息','请假') AND `+where+`
   AND (a.leavePart IS NOT NULL OR s.end<=s.start OR COALESCE(a.inTime,'')='' OR COALESCE(a.outTime,'')='' OR a.inTime>s.start
     OR a.outTime<s.end OR a.inDay=1 OR a.outDay=1 OR a.outTime<a.inTime)
   ORDER BY a.date DESC,a.rowid DESC`,day(today,-29),today,...args)
 for(const a of rows){
    const row=attendanceStatus(a,shifts.get(a.shiftId),stamp)
    if(row.flags.length)d.attendance.push(row)
 }
 for(const r of d.reviews)if(r.response==='申请复核')r.reply='查看原始反馈和评分依据'
 if(admin){
  d.payroll=db.all("SELECT id,employeeId,month,base,version FROM payroll WHERE month=? AND status<>'已作废'",today.slice(0,7))
  d.candidates=db.all(`SELECT c.id,c.name,c.phone,c.position,c.department,c.stage,c.version,p.expectedDate
   FROM candidates c LEFT JOIN recruitment_profiles p ON p.id=c.id LEFT JOIN recruitment_hires h ON h.id=c.id
   WHERE c.stage='录用' AND h.id IS NULL ORDER BY p.expectedDate,c.rowid`)
 }
 return d
}
function otherChecks(db,d){
 const [where,args]=scope(d.user,'r.employeeId')
 const list=[{
  name:'异动复核',description:'查看已获批、因档案变化等原因暂未生效的异动',
  run:()=>db.all(`SELECT r.id,r.employeeId,r.type,r.startDate,f.version FROM request_flow f JOIN requests r ON r.id=f.id
     WHERE f.effect='需复核' AND r.status='已通过' AND `+where+' ORDER BY r.startDate',...args)
  .map(r=>({title:person(d,r.employeeId).name+' · '+r.type,evidence:r.startDate+' 原计划生效，请在审批详情核对冲突',key:'requests',row:r}))
 }]
 if(d.user.role==='admin'){
  list.push({name:'审批人核查',description:'已提交申请缺少初审、终审或其他合规审批人',
    run:()=>reviewGaps(db).map(r=>({key:'requests',row:r,title:r.name+' · '+r.type,evidence:r.startDate+' 缺少'+r.missing+'，请补充不需回避的审批人或联系发起人'}))})
  list.push({
   name:'工资反馈',description:'查找已发布且仍有员工疑问的工资单，包含以前月份',
   run:()=>db.all(`SELECT p.id,p.employeeId,p.month,p.version,m.revision FROM pay_meta m JOIN payroll p ON m.id=p.id
   WHERE p.status='已发布' AND m.receipt='有疑问' ORDER BY p.month`)
   .map(p=>({title:person(d,p.employeeId).name+' · '+p.month,evidence:'员工反馈疑问，核实工资单明细并答复本人',key:'payroll',row:p}))
  })
 }
 return list
}
function targetFor(key,row,d){
 if(key==='attendance')return {employeeId:row.employeeId,date:row.date}
 if(row.id)return {id:row.id}
 if(key==='payroll')return {...row,employeeVersion:person(d,row.employeeId).version}
 return row
}
function build(db,user,stamp){
 const d=inputs(db,user,stamp)
 const list=[...availableAgents(d),...otherChecks(db,d),...watchAgents(db,d)]
 const marks=new Map(db.all('SELECT fingerprint,state,untilDay,note,updated,version FROM assistant_marks WHERE employeeId=?',user.employeeId).map(({fingerprint,...item})=>[fingerprint,item]))
 const index=new Map()
 for(const agent of list){
   const hits=agent.run(d)
   const items=new Map()
   const summary={name:agent.name,description:agent.description,...(agent.ruleVersion?{customRule:true}:{}),all:hits.length,pending:0,deferred:0,checked:0}
   for(const {key,row,title,evidence} of hits){
     const owner=person(d,row.employeeId||(key==='employees'?row.id:null))
     const id=fingerprint([...(agent.ruleVersion?[agent.id,agent.ruleVersion,owner.version]:[]),agent.name,key,row.id||row.employeeId||row.candidateId,row.version,row.candidateVersion,row.revision,owner.code,title,evidence,
       !row.id&&key==='payroll'?owner.version:null])
     const mark=marks.get(id)
     const status=mark?.state==='已核实'?'已核实':mark?.state==='暂缓'&&mark.untilDay>d.today?'暂缓':'待核实'
     if(items.has(id))continue
     summary[status==='待核实'?'pending':status==='暂缓'?'deferred':'checked']++
     items.set(id,{view:{id,title,code:owner.code||'',evidence,status,version:mark?.version||0,
       note:mark?.note||'',until:mark?.untilDay||'',updated:mark?.updated||''},target:{key,row:targetFor(key,row,d)}})
   }
   summary.all=items.size
   index.set(agent.name,{summary,items})
 }
 return index
}
function results(db,user){
 const stamp=now(),tag=db.pageRevision()+'-'+stamp.slice(0,16)
 let c=cache.get(db)
 if(c?.tag!==tag){c={tag,by:new Map()};cache.set(db,c)}
 const key=JSON.stringify([user.employeeId,user.role,user.department])
 if(!c.by.has(key)){
    if(c.by.size>=12)c.by.delete(c.by.keys().next().value)
    c.by.set(key,build(db,user,stamp))
 }
 return c.by.get(key)
}
export function assistantSummary(db,user){
 return {insights:[...results(db,user).values()].map(x=>x.summary),quality:employeeQualitySummary(db,user)}
}
function group(db,user,q){
 const agent=term(q.agent,70),data=results(db,user).get(agent)
 ensure(data,'助手不可用',404)
 return data
}
export function insightList(db,user,q){
 const {items,summary}=group(db,user,q)
 const status=term(q.status,12)||'待核实'
 ensure(['待核实','暂缓','已核实','全部'].includes(status),'请选择核查进度')
 const {page,limit,offset}=pageBounds(q,500)
 const query=term(q.q).toLowerCase()
 const rows=[]
 let total=0
 for(const {view} of items.values()){
  if(status!=='全部'&&status!==view.status)continue
  if(query&&![view.title,view.evidence,view.code,view.note].some(x=>x.toLowerCase().includes(query)))continue
  if(total>=offset&&rows.length<limit)rows.push(view)
  total++
 }
 return {total,page,pageSize:limit,items:rows,summary}
}
function item(db,user,q){
 const found=group(db,user,q).items.get(term(q.id,64))
 ensure(found,'依据已更新或不再可见，请刷新核查清单',409)
 return found
}
function mark(db,user,b){
 const {view}=item(db,user,b)
 ensure(b.version===view.version,'已在其他窗口处理，请刷新进度',409)
 const state=term(b.status,12)
 ensure(['待核实','暂缓','已核实'].includes(state),'核查进度无效')
 const today=now().slice(0,10)
 const until=state==='暂缓'?term(b.until,10):''
 if(state==='暂缓')ensure(/^20\d\d-\d\d-\d\d$/.test(until)&&Number.isFinite(Date.parse(until))&&day(until,0)===until&&until>today&&until<=day(today,90),'请选择明天至未来 90 天内的日期')
 const note=state==='待核实'?'':term(b.note,300)
 const version=view.version+1
 db.run(`INSERT INTO assistant_marks(employeeId,fingerprint,state,untilDay,note,updated,version) VALUES(?,?,?,?,?,?,?)
 ON CONFLICT(employeeId,fingerprint) DO UPDATE SET state=excluded.state,untilDay=excluded.untilDay,note=excluded.note,updated=excluded.updated,version=excluded.version`,user.employeeId,view.id,state,until,note,now(),version)
 return {status:state,version}
}
export function mountAssistants(app,db,auth){
 app.get('/api/assistants/item',auth,(req,res)=>{
    const {target}=item(db,req.user,req.query)
    // All other editors resolve their own record and role again before opening.
    if(target.key==='reviews')return res.json({key:'reviews',row:db.byId('reviews',target.row.id)})
    res.json(target)
 })
 app.post('/api/assistants/mark',auth,(req,res)=>res.json(db.transaction(()=>mark(db,req.user,req.body))))
}
