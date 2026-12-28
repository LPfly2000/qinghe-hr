import { createHash,randomUUID } from 'node:crypto'
import {ensure,day,shiftLength,now} from './db.js'
import {visibleEmployee,term}from './access.js'
import {notice}from './flows.js'
import {splitShift,describeHalf,inConflict} from '../shared/halfDay.js'
import {offsets} from './attendance.js'

export function halfDaySchema(db,exec){
 function add(table, column, sql) {
  if(!db.all('PRAGMA table_info('+table+')').some(x=>x.name===column))exec('ALTER TABLE '+table+' ADD COLUMN '+column+' '+sql)
 }
 add('shifts','firstMinutes','INTEGER')
 for(const key of ['request_flow','attendance'])add(key,'leavePart',"TEXT CHECK(leavePart IN ('first','last'))")
 add('attendance','leaveRequest','TEXT REFERENCES requests(id)')
 exec('CREATE UNIQUE INDEX IF NOT EXISTS attendance_half_request ON attendance(leaveRequest) WHERE leaveRequest IS NOT NULL')
}

export function leaveSchema(db,exec){
 if(!db.all('PRAGMA table_info(request_flow)').some(x=>x.name==='calendar'))exec('ALTER TABLE request_flow ADD COLUMN calendar TEXT')
 exec(`CREATE TABLE IF NOT EXISTS grant_events(id TEXT PRIMARY KEY,grantId TEXT,owner TEXT,action TEXT,actor TEXT,createdAt TEXT,before TEXT,after TEXT);
 CREATE INDEX IF NOT EXISTS grant_by_id ON grant_events(grantId,createdAt);
 CREATE INDEX IF NOT EXISTS log_action ON logs(action);
 CREATE INDEX IF NOT EXISTS log_actor ON logs(actor);
 CREATE INDEX IF NOT EXISTS notices_order ON notices(employeeId,createdAt DESC);
 CREATE INDEX IF NOT EXISTS request_actor ON request_events(actorId,requestId);
 CREATE INDEX IF NOT EXISTS request_flow_stage ON request_flow(stage,id);`)
}
function date(v){
 ensure(typeof v==='string'&&/^(19|20|21)\d\d-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v))&&day(v,0)===v,'请输入正确的日期')
 return v
}
const digest=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex')
// An explicit rest day is not charged. Unrostered dates use the employee's default shift.
// An approval checks the same distribution of chargeable days and minutes captured at submission.
export function leaveCalendar(db,e,start,end,leavePart='full'){
 ensure(['full','first','last'].includes(leavePart),'请选择整班、前半班或后半班')
 const half=leavePart!=='full'
 ensure(!half||start===end,'半班请假仅支持同一个开班日，跨日班按开班日申请')
 const count=1+(Date.parse(date(end))-Date.parse(date(start)))/86400000
 ensure(count>=1&&count<=366,'请假日期范围应为 1 至 366 天')
 const shifts=new Map(db.all('SELECT * FROM shifts').map(s=>[s.id,s]))
 const actual=new Map(db.all('SELECT * FROM attendance WHERE employeeId=? AND date BETWEEN ? AND ?',e.id,start,end).map(r=>[r.date,r]))
 const off=[],conflicts=[],charged=[]
 let minutes=0,defaultDays=0,segment
 for(let n=0;n<count;n++){
   const key=day(start,n),row=actual.get(key)
   if(row?.status==='休息'){off.push(key);continue}

   if(!row)defaultDays++
   const shift=shifts.get(row?.shiftId||e.shiftId)
   ensure(shift,'请先设置员工班次')
   const duration=shiftLength(shift)-shift.breakMinutes
   ensure(duration>0,'班次无法计算出有效工时，请核对排班')
   if(half){
     const rule=splitShift(shift,leavePart)
     ensure(rule,'该班次无法划分为前后两个时段，请核对班次')
     segment={label:describeHalf(shift,leavePart),shiftId:shift.id,...rule}
     if(row){
       const at=offsets(row,shift)
       if(row.leavePart||row.status==='请假'||inConflict(shift,leavePart,row.inTime?at.inAt:null,row.outTime?at.outAt:null))conflicts.push(key)
     }
     minutes=rule.leaveEnd-rule.leaveStart
     charged.push([key,minutes])
   }else{
     if(row?.inTime||row?.outTime||row?.leavePart||row?.status==='请假')conflicts.push(key)
     charged.push([key,duration])
     minutes+=duration
   }
 }
 const extra=half?{leavePart,segment}:{} // retain existing whole-day confirmation tokens
 const days=charged.length*(half?0.5:1),token=digest({employeeId:e.id,start,end,charged,off,...extra})
 return {days,off,defaultDays,conflicts,minutes,token,...extra}
}
export function validateGrant(db,old,row){
 if(row.app!=='leave')return
 const data=JSON.parse(row.payload)
 ensure(Number.isFinite(data.balance)&&data.balance>=0,'请核对授予假期天数')
 ensure(!db.one("SELECT 1 FROM extensions WHERE app='leave' AND id<>? AND title=? AND employeeId=? AND due=? AND status='有效'",row.id,row.title,row.employeeId,row.due)||row.status!=='有效','该员工已存在同名、同到期日的有效额度，请编辑原账户',409)
 if(old){
   const changed=data.balance!==JSON.parse(old.payload).balance||row.due!==old.due||row.status!==old.status||row.title!==old.title
   if(changed)ensure(data.detail?.trim(),'请填写调整说明，便于核对员工额度')
 }
}
function grantSnapshot(row){
 if(!row)return null
 const {balance,detail}=JSON.parse(row.payload)
 return JSON.stringify({title:row.title,due:row.due,status:row.status,balance,detail})
}
export function grantEvent(db,user,old,row,action){
 if(row.app!=='leave')return
 db.put('grant_events',{id:randomUUID(),grantId:row.id,owner:row.employeeId,action:action||(old?'调整额度':'授予额度'),actor:user.name,createdAt:now(),before:grantSnapshot(old),after:grantSnapshot(row)})
}
export function grantTrace(db,grantId){
 const events=db.all('SELECT * FROM grant_events WHERE grantId=? ORDER BY rowid DESC LIMIT 25',grantId).map(r=>({...r,before:JSON.parse(r.before),after:JSON.parse(r.after)}))
 const requests=db.all('SELECT r.id,r.startDate,r.endDate,r.status,f.days,f.leavePart FROM request_flow f JOIN requests r ON f.id=r.id WHERE f.leaveId=? ORDER BY r.rowid DESC LIMIT 50',grantId)
 return {events,requests}
}
function grant(db,user,body,commit){
 ensure(user.role==='admin','仅管理员可以授予假期额度',403)
 const title=term(body.title,80),detail=term(body.detail,500),due=date(body.due),amount=body.amount
 ensure(title.length&&detail.length,'请填写额度名称与授予依据')
 ensure(due>=now().slice(0,10)&&due.slice(0,2)==='20','到期日不能早于今天，且不得晚于 2099 年')
 ensure(typeof amount==='number'&&Number.isInteger(amount*2)&&amount>=0.5&&amount<=366,'批量授予天数应为 0.5 至 366 天，按半天递增')
 const ids=body.employeeIds
 ensure(Array.isArray(ids)&&ids.length>=1&&ids.length<=500&&ids.every(id=>typeof id==='string'&&id&&id.length<=80)&&new Set(ids).size===ids.length,'请选择 1 至 500 名不重复的员工')
 const rows=db.all(`SELECT e.id,e.name,e.code,e.department,e.version,e.hireDate,e.status,
 (EXISTS(SELECT 1 FROM extensions x WHERE x.employeeId=e.id AND x.app='leave' AND x.status IN ('有效','已结转') AND x.title=? AND x.due=?)
 OR EXISTS(SELECT 1 FROM leave_desk_items m WHERE m.action='续期' AND m.employeeId=e.id AND m.oldTitle=? AND m.oldDue=?)) AS existing
   FROM employees e WHERE e.id IN (SELECT value FROM json_each(?)) ORDER BY e.code`,title,due,title,due,JSON.stringify(ids))
 ensure(rows.length===ids.length,'名单已变化，请重新选择员工',409)
 const skipped=rows.filter(r=>r.existing||r.status==='离职'||r.hireDate>due).map(r=>({...r,reason:r.existing?'已有同名同到期日账户，或原额度已续期、结转':r.status==='离职'?'已离职':'到期时尚未入职'}))
 const eligible=rows.filter(r=>!r.existing&&r.status!=='离职'&&r.hireDate<=due)
 const token=digest({title,detail,due,amount,rows,actor:user.employeeId})
 if(!commit)return{eligible,skipped,token}
 ensure(token===body.token,'授予名单或额度发生变化，请重新预览',409)
 ensure(eligible.length,'无可授予人员，请检查预览结果',409)
 for(const e of eligible){
    const row={id:randomUUID(),app:'leave',employeeId:e.id,title,due,status:'有效',payload:JSON.stringify({detail,balance:amount}),version:1,updated:now()}
    db.put('extensions',row)
    grantEvent(db,user,null,row)
    notice(db,e.id,'record',row.id,'假期额度已发放',title+' · '+amount+' 天 · 有效至 '+due)
 }
 db.log(user.username,'批量发放假期额度',title+' · 到期 '+due+' · 每人 '+amount+' 天 · 新增 '+eligible.length+' 人，跳过 '+skipped.length+' 人')
 return {count:eligible.length,skipped:skipped.length}
}
export function mountLeave(app,db,auth){
 app.get('/api/leave/calendar',auth,(req,res)=>{
    const {employeeId,startDate,endDate}=req.query
    const e=visibleEmployee(db,req.user,employeeId)
    res.json(leaveCalendar(db,e,startDate,endDate,req.query.leavePart))
 })
 for(const mode of ['preview','grant'])app.post('/api/leave/'+mode,auth,(req,res)=>{
    const result=db.transaction(()=>grant(db,req.user,req.body,mode==='grant'))
    res.json({ok:true,...result})
 })
}
