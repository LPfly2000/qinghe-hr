import {mountVariance,previousStatement,unresolved} from './payVariance.js'
import {closingInputs} from './closingInputs.js'
import {piecePayReference} from './piecework.js'
import {leaveDays} from '../shared/halfDay.js'
import {mountPayrollImport,assertImportBatch} from './payrollImport.js'
import {plannedExits,checkWithinEmployment,scheduledExit} from './employment.js'
import {createHash,randomUUID} from 'node:crypto'
import {ensure,now}from'./db.js'
import {assertMonthOpen}from'./migrations.js'
import {monthBounds,term,visibleEmployee}from'./access.js'
import {attendanceStatus}from'./attendance.js'
import {notice,getSettings}from'./flows.js'
import {fen,yuan,computePay,editablePay}from'../shared/pay.js'

export function paySchema(db,exec){
 exec(`CREATE TABLE IF NOT EXISTS pay_meta(
 id TEXT PRIMARY KEY REFERENCES payroll(id),entryBy TEXT,issuer TEXT,issuedAt TEXT,issue INTEGER,
 empName TEXT,empCode TEXT,department TEXT,components TEXT NOT NULL,receipt TEXT NOT NULL,
 question TEXT,answer TEXT,revision INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS pay_meta_receipt ON pay_meta(receipt);
 CREATE TABLE IF NOT EXISTS pay_events(
 id TEXT PRIMARY KEY,slipId TEXT NOT NULL REFERENCES payroll(id),employeeId TEXT,actor TEXT,actorId TEXT,action TEXT,
 createdAt TEXT,reason TEXT,before TEXT,after TEXT,internal INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS pay_event_slip ON pay_events(slipId,createdAt);
 CREATE TABLE IF NOT EXISTS pay_rates(id TEXT PRIMARY KEY,employeeId TEXT REFERENCES employees(id),effectiveDate TEXT,
   amount INTEGER NOT NULL,actor TEXT,reason TEXT,createdAt TEXT);
 CREATE INDEX IF NOT EXISTS pay_rates_emp ON pay_rates(employeeId,effectiveDate);`)
 for(const table of ['pay_events','pay_rates','closure_events','request_events','employee_changes','grant_events']){
  for(const op of ['UPDATE','DELETE'])exec(`CREATE TRIGGER IF NOT EXISTS immutable_${table}_${op} BEFORE ${op} ON ${table}
    BEGIN SELECT RAISE(ABORT,'审批与账务历史不可更改'); END;`)
  exec(`CREATE TRIGGER IF NOT EXISTS immutable_${table}_insert BEFORE INSERT ON ${table}
      WHEN EXISTS(SELECT 1 FROM ${table} WHERE id=NEW.id)
      BEGIN SELECT RAISE(ABORT,'审批与账务历史不可替换'); END;`)
 }
}
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const hr=user=>ensure(user.role==='admin','仅管理员可处理工资',403)
const explain=(value,label='原因')=>{
 const note=term(value,1000)
 ensure(note,'请填写'+label)
 return note
}
export function recordRate(db,user,row,old,reason){
 if(old&&old.salary===row.salary&&old.hireDate===row.hireDate)return
 const stamp=now()
 if(old&&!db.one('SELECT 1 FROM pay_rates WHERE employeeId=? LIMIT 1',row.id)){
  db.put('pay_rates',{id:randomUUID(),employeeId:row.id,effectiveDate:old.hireDate,amount:fen(old.salary),actor:user.name,reason:'首次变更前的档案值，历史起点待核实',createdAt:stamp})
 }
 db.put('pay_rates',{id:randomUUID(),employeeId:row.id,effectiveDate:old&&stamp.slice(0,10)>row.hireDate?stamp.slice(0,10):row.hireDate,amount:fen(row.salary),actor:user.name,reason:old?term(reason,240)||(old.salary===row.salary?'入职日期调整，沿用原标准':'更新档案基本工资'):'入职建档',createdAt:stamp})
}
export function payRates(db,user,id){
 if(user.role!=='admin')return []
 return db.all('SELECT actor,effectiveDate,amount,reason,createdAt FROM pay_rates WHERE employeeId=? ORDER BY rowid DESC LIMIT 50',id).map(r=>({...r,amount:yuan(r.amount)}))
}
function metadata(db,p){
 return db.byId('pay_meta',p.id)||{id:p.id,components:'[]',entryBy:null,issuer:null,issuedAt:null,issue:p.status==='已发布'?1:0,
   receipt:p.status==='已发布'?'待确认':'',question:'',answer:'',revision:0}
}
export function annotatePay(db,rows,user){
 const proposals=user.role==='admin'?new Set(db.all('SELECT id FROM pay_proposals').map(x=>x.id)):new Set()
 const map=new Map(db.all('SELECT id,entryBy,issue,issuedAt,receipt,empName,empCode,department FROM pay_meta WHERE id IN (SELECT value FROM json_each(?))',JSON.stringify(rows.map(r=>r.id))).map(x=>[x.id,x]))
 for(const r of rows){
  const m=map.get(r.id)
  if(user.role==='admin'){r.pendingCorrection=proposals.has(r.id);r.ownEntry=m?.entryBy===user.employeeId}
  r.receipt=m?.receipt??(r.status==='已发布'?'待确认':'')
  r.issue=m?.issue??(r.status==='已发布'?1:0)
  if(m?.issuedAt){r.issuedAt=m.issuedAt;r.issueName=m.empName;r.issueCode=m.empCode;r.issueDepartment=m.department}
 }
}
function view(p,m){
 return {base:p.base,bonus:p.bonus,deduction:p.deduction,total:p.total,month:p.month,status:p.status,components:JSON.parse(m.components),receipt:m.receipt,issue:m.issue}
}
function audit(db,user,p,action,reason,before,after,internal=false){
 db.put('pay_events',{id:randomUUID(),slipId:p.id,employeeId:p.employeeId,actor:user.name,actorId:user.employeeId,action,
   createdAt:now(),reason,before:JSON.stringify(before),after:JSON.stringify(after),internal:internal?1:0})
 db.log(user.username,action,p.month+' · '+p.id)
}
function allowedPublish(db,user,e,m){
 if(getSettings(db).dualPay){
   ensure(m.entryBy&&user.employeeId!==m.entryBy,'工资需由其他管理员复核发布，请先保存草稿并交由其他管理员发布',403)
   ensure(e.id!==user.employeeId,'不能复核发布本人工资，请交由其他管理员处理',403)
 }
}
function period(db,e,month){
 monthBounds(month)
 checkWithinEmployment(db,e.id,month,true)
 ensure(month>=e.hireDate.slice(0,7),'工资月份不能早于员工入职月份')
 ensure(!e.exitDate||month<=e.exitDate.slice(0,7),'工资月份不能晚于离职月份')
 ensure(e.status!=='离职'||e.exitDate,'历史离职日期未登记，请先核实档案')
}
// Preserve the connection between period-specific evidence and the slip. The
// same ID can be reused after a void, so historical links must stay in place.
function monthBinding(db,p){
 if(unresolved(db,p))return '工资变动待跟进，请先在「变动核对」中核对后再调整月份'
 if(db.one('SELECT 1 FROM piece_postings WHERE slipId=? LIMIT 1',p.id))
   return '已有按月导入的计件工资，不能直接变更月份，请在目标月份重新核对报工'
 if(db.one('SELECT 1 FROM pay_plan_sources WHERE employeeId=? AND month=? LIMIT 1',p.employeeId,p.month))
   return '工资单已关联试算依据，不能直接变更月份，请在目标月份重新试算'
 if(db.one("SELECT 1 FROM pay_events WHERE slipId=? AND action='导入工资变量' LIMIT 1",p.id))
   return '工资单已关联导入批次，不能直接变更月份，请按目标月份重新导入'
 if(db.one('SELECT 1 FROM pay_events WHERE slipId=? AND internal=0 LIMIT 1',p.id))
   return '曾发布工资单不可变更月份，请在目标月份新增'
 return ''
}
export function writePay(db,user,e,id,old,row,{correction=false,reason='',batch=false,draftSource='',authorId=user.employeeId}={}){
 hr(user)
 if(!batch&&!correction){
   if(row.employeeVersion!==undefined)ensure(row.employeeVersion===e.version,'员工资料已更改，请重新打开并核对姓名、工号及金额',409)
   if(row.settingsVersion!==undefined)ensure(row.settingsVersion===getSettings(db).version,'核薪规则已变化，请重新打开并核对',409)
 }
 ensure(!old||old.status!=='已作废','作废单据不能直接修改，请新增工资单',409)
 ensure(!old||old.status!=='已发布'||correction,'已发布工资单不可更改，请使用更正重发')
 const month=row.month,status=correction?'已发布':row.status||'草稿'
 ensure(row.employeeId===e.id&&(!old||old.employeeId===e.id),'工资单归属不可变更')
 ensure(['草稿','已发布'].includes(status),'工资单状态无效')
 period(db,e,month)
 assertMonthOpen(db,month)
 if(old&&old.month!==month){
   assertMonthOpen(db,old.month)
   const locked=monthBinding(db,old)
   ensure(!correction&&!locked,locked||'更正不能变更工资月份',409)
 }
 const reused=!old&&db.one("SELECT id FROM payroll WHERE employeeId=? AND month=? AND status='已作废'",e.id,month)
 if(reused)id=reused.id
 ensure(!db.one('SELECT id FROM payroll WHERE employeeId=? AND month=? AND id<>?',e.id,month,id),'该员工本月工资单已存在',409)
 const m=metadata(db,old||{id,status:'草稿'})
 if(!old&&reused){
   Object.assign(m,{entryBy:null,issuer:null,issuedAt:null,empName:null,empCode:null,department:null,question:'',answer:'',components:'[]',receipt:''})
 }
 const prior=old?view(old,m):null
 const itemized=row.components!==undefined
 const amounts=itemized?row:editablePay({...row,bonus:row.bonus??0,deduction:row.deduction??0},JSON.parse(m.components))
 const {components,...cash}=computePay(amounts)
 const p={id,employeeId:e.id,month,...cash,status}
 const contentChanged=!old||['base','bonus','deduction','total','month'].some(key=>p[key]!==old[key])||JSON.stringify(components)!==m.components
 if(contentChanged||!m.entryBy||status==='草稿')m.entryBy=authorId
 if(correction){
   ensure(old?.status==='已发布'&&contentChanged,'请修改需要更正的金额或明细')
   ensure(user.employeeId!==e.id,'本人的工资须由其他管理员更正',403)
 }
 const stamp=now()
 m.components=JSON.stringify(components)
 m.revision++
 if(status==='已发布'){
   if(!correction){
     allowedPublish(db,user,e,m)
     ensure(!unresolved(db,p),'该员工工资变动待跟进，请先在「变动核对」中处理',409)
   }
   if(!batch&&!correction){
     const review=crossCheck(db,user,month,[e.id])
     const facts=review.people.get(e.id)
     const hasTrial=db.one('SELECT 1 FROM pay_plan_sources WHERE employeeId=? AND month=? LIMIT 1',e.id,month)
     if(row.sourceToken!==undefined||hasTrial||facts.piece||facts.benefit?.own!=null){
       ensure(row.sourceToken===review.proof,'请重新读取核对参考后再发布，关联考勤、报工、试算或福利可能已变化',409)
     }
   }
   m.issue++
   m.empName=e.name;m.empCode=e.code;m.department=e.department
   m.issuedAt=stamp;m.issuer=user.name
   m.receipt=correction?'待重新确认':'待确认';m.question='';m.answer=''
 }
 db.put('payroll',p)
 db.put('pay_meta',m)
 const label=correction?'更正重发工资单':status==='已发布'?(batch?'批量发布工资单':'发布工资单'):draftSource||(old?'修改工资草稿':'生成工资草稿')
 audit(db,user,p,label,reason,prior,view(p,m),status!=='已发布')
 if(status==='已发布')notice(db,e.id,'payroll',id,month+(correction?' 工资单已更正':' 工资单已发布'),correction?'请核对新版本与更正说明':'请查收并核对本月明细')
 return p
}
function read(db,user,id){
 const p=db.byId('payroll',term(id,80))
 ensure(p&&(user.role==='admin'||p.employeeId===user.employeeId&&p.status==='已发布'),'工资单不可用',404)
 const m=metadata(db,p)
 const proposal=user.role==='admin'?db.byId('pay_proposals',p.id)||null:null
 const {version:employeeVersion}=db.one('SELECT version FROM employees WHERE id=?',p.employeeId)
 const settings=getSettings(db)
 const base=digest([user.employeeId,p,m,proposal,employeeVersion,settings.version])
 const proof=user.role==='admin'&&p.status==='已发布'?crossCheck(db,user,p.month,[p.employeeId]):null
 const token=proof?base+'.'+proof.proof:base
 return {p,m,proposal,employeeVersion,settingsVersion:settings.version,dualPay:settings.dualPay,token,base,proof}
}
function requiredCurrent(db,user,body,financial=false){
 const data=read(db,user,body.id)
 ensure(typeof body.token==='string'&&body.token.split('.')[0]===data.base,'工资单、员工档案或核薪设置已变化，请关闭后重新核对',409)
 // Withdrawal, feedback and rejection remain possible if only source records changed.
 if(financial){
   const source=body.row?.sourceToken??body.sourceToken
   ensure(data.token===body.token||body.checkedSource===true&&source&&data.proof?.proof===source,'考勤、报工、试算或福利已变化，请核对下方最新依据',409)
   if(source!==undefined)ensure(source===data.proof?.proof,'核对参考已变化，请重新打开确认',409)
 }
 return data
}
function detail(db,user,id){
 const {p,m,token,proposal,employeeVersion,settingsVersion,dualPay,proof}=read(db,user,id)
 const h=db.all('SELECT action,actor,createdAt,reason,before,after FROM pay_events WHERE slipId=? AND (internal=0 OR ?) ORDER BY rowid DESC LIMIT 100',p.id,+(user.role==='admin'))
 const history=h.map(r=>({...r,reason:r.action==='批量发布工资单'&&user.role!=='admin'?'':r.reason,before:r.action.includes('发布')&&user.role!=='admin'?null:JSON.parse(r.before),after:JSON.parse(r.after)}))
 return {slip:{...editablePay(p,JSON.parse(m.components)),employeeVersion,settingsVersion},dualPay,published:view(p,m),issue:m.issue,receipt:m.receipt,question:m.question,answer:m.answer,issuer:m.issuer,issuedAt:m.issuedAt,
  issueCode:m.empCode,issueName:m.empName,issueDepartment:m.department,
  proposal:proposal?{...proposal,sourceChanged:!proposal.sourceProof||proposal.sourceProof!==proof?.signature,proposed:JSON.parse(proposal.proposed)}:null,
  monthBinding:user.role==='admin'&&p.status==='草稿'?monthBinding(db,p):'',
  comparison:previousStatement(db,p),
  ownEntry:m.entryBy===user.employeeId,token,history}
}
function payReviewers(db,id){
 return db.all("SELECT a.employeeId FROM accounts a JOIN employees e ON a.employeeId=e.id WHERE a.role='admin' AND a.employeeId<>? AND a.disabled=0 AND e.hireDate<=? AND e.status<>'离职'",id,now().slice(0,10))
}
function voidPay(db,user,body){
 hr(user)
 const {p,m,proposal}=requiredCurrent(db,user,body)
 assertMonthOpen(db,p.month)
 ensure(!proposal,'请先处理更正提案',409)
 ensure(p.status==='草稿'||p.status==='已发布','该单据已作废',409)
 const issued=p.status==='已发布'
 if(issued){
  ensure(user.employeeId!==p.employeeId,'本人已发布的工资单只能由其他管理员作废',403)
  ensure(m.receipt!=='有疑问','请先答复员工疑问',409)
  if(getSettings(db).dualPay&&m.entryBy)ensure(m.entryBy!==user.employeeId,'不可作废本人制单的已发布工资单，请联系复核管理员',403)
 }
 const reason=explain(body.reason,'作废原因')
 const before=view(p,m)
 p.status='已作废'
 m.receipt='';m.revision++
 db.put('payroll',p)
 db.put('pay_meta',m)
 audit(db,user,p,issued?'作废已发布工资单':'作废工资草稿',reason,before,view(p,m),!issued)
 if(issued)notice(db,p.employeeId,'payroll_void',p.id,p.month+' 工资单已作废','已从有效工资中移除。'+reason)
 return {id:p.id}
}
function respond(db,user,body){
 const {p,m}=requiredCurrent(db,user,body)
 ensure(p.status==='已发布','草稿不可确认')
 const mine=user.employeeId===p.employeeId
 const action=body.action
 let note=term(body.note,1000)
 const before=view(p,m)
 if(action==='回复'){
   hr(user)
   ensure(!mine,'本人不可处理自己的异议',403)
   ensure(m.receipt==='有疑问','没有待回复的问题',409)
   m.answer=explain(note,'处理意见')
   m.receipt='待重新确认'
   notice(db,p.employeeId,'payroll',p.id,p.month+' 工资疑问已回复','请查看处理意见并核对')
 }else{
   ensure(mine,'仅允许本人核对工资单',403)
   ensure(action==='已确认'||action==='有疑问','请选择确认或反馈疑问')
   if(m.receipt==='有疑问'){
     ensure(action==='已确认','已提交，请等待管理员回复',409)
     note=note||'本人撤回疑问并确认收悉'
     m.question='';m.answer=''
   }
   ensure(!(m.receipt==='已确认'&&action==='已确认'),'已确认，请勿重复提交',409)
   if(action==='有疑问'){
     m.question=explain(note,'疑问说明');m.answer=''
     const responders=payReviewers(db,user.employeeId)
     ensure(responders.length,'暂无其他在职管理员能够处理本人疑问，请先开通另一管理员账号',409)
     for(const x of responders){
       notice(db,x.employeeId,'payroll',p.id,p.month+' 工资单有反馈','请核对员工疑问并回复')
     }
   }
   m.receipt=action
 }
 m.revision++
 const title=action==='已确认'?'本人确认工资单':action==='有疑问'?'反馈工资疑问':'答复工资疑问'
 db.put('pay_meta',m)
 audit(db,user,p,title,note,before,view(p,m))
 return {receipt:m.receipt}
}
function correct(db,user,body){
 hr(user)
 const {p,m,proposal,proof}=requiredCurrent(db,user,body,true)
 ensure(!proposal,'存在待复核的更正，请先核对处理',409)
 ensure(p.status==='已发布','仅已发布工资单可更正')
 assertMonthOpen(db,p.month)
 const reason=explain(body.reason,'更正原因')
 const e=visibleEmployee(db,user,p.employeeId)
 ensure(body.row&&body.row.id===p.id&&body.row.month===p.month&&body.row.employeeId===p.employeeId,'更正时不可改变员工、月份或单号')
 const financials=computePay(body.row)
 const old=view(p,m)
 ensure(['base','bonus','deduction','total'].some(k=>old[k]!==financials[k])||JSON.stringify(financials.components)!==m.components,'请先修改需要更正的项目或金额')
 if(getSettings(db).dualPay){
   const row={id:p.id,authorId:user.employeeId,author:user.name,baseVersion:p.version,reason,sourceProof:proof.signature,proposed:JSON.stringify(financials),createdAt:now()}
   const reviewers=payReviewers(db,p.employeeId).filter(x=>x.employeeId!==user.employeeId)
   ensure(reviewers.length>0,'没有符合条件的复核人，请由工资单本人提出更正或增设管理员',409)
   db.put('pay_proposals',row)
   audit(db,user,p,'提交工资更正',reason,old,financials,true)
   for(const reviewer of reviewers)notice(db,reviewer.employeeId,'payroll',p.id,p.month+' 工资更正待复核','请核对发布前后的明细')
   return {pending:true}
 }
 const row=writePay(db,user,e,p.id,p,body.row,{correction:true,reason})
 return {total:row.total}
}
function reviewCorrection(db,user,body){
 hr(user)
 const {p,m,proposal,proof}=requiredCurrent(db,user,body,body.action==='通过')
 ensure(proposal&&proposal.baseVersion===p.version,'更正提案已失效',409)
 const action=body.action
 ensure(['通过','驳回','撤回'].includes(action),'更正复核操作无效')
 ensure(action==='撤回'?proposal.authorId===user.employeeId:proposal.authorId!==user.employeeId&&p.employeeId!==user.employeeId,'不能复核自己的提案或本人工资',403)
 const comment=explain(body.reason,'处理意见')
 if(action==='通过'){
   ensure(proposal.sourceProof===proof.signature||body.checkedSource===true,'提交更正后依据有变化，请核实最新参考，必要时驳回后重新提出',409)
   const amounts=JSON.parse(proposal.proposed)
   const input=editablePay({...p,...amounts},amounts.components)
   writePay(db,user,visibleEmployee(db,user,p.employeeId),p.id,p,input,{correction:true,authorId:proposal.authorId,reason:proposal.reason+' · 复核说明 '+comment+(proposal.sourceProof===proof.signature?'':'（已核实最新核对依据）')})
 }else audit(db,user,p,action+'工资更正',comment,view(p,m),view(p,m),true)
 db.run('DELETE FROM pay_proposals WHERE id=?',p.id)
 if(action!=='撤回')notice(db,proposal.authorId,'payroll',p.id,'更正复核已'+action,comment)
 return {action}
}
// The proof binds the *selected* employees to the exact sources consulted.
 // A colleague editing unrelated employees cannot invalidate this preview.
function crossCheck(db,user,month,ids){
 const [start,end]=monthBounds(month)
 const people=new Map(ids.map(id=>[id,{flags:[]}]))
 const {evidence}=closingInputs(db,month,start,end,people)
 const filter=JSON.stringify(ids)
 const time=db.all('SELECT a.id,a.version,a.employeeId,s.id AS shift,s.version AS rule FROM attendance a JOIN shifts s ON s.id=a.shiftId WHERE a.employeeId IN (SELECT value FROM json_each(?)) AND a.date>=? AND a.date<? ORDER BY a.id',filter,start,end)
 const requests=db.all(`SELECT r.id,r.status,r.startDate,r.endDate,r.hours,f.effect,f.version FROM requests r LEFT JOIN request_flow f ON f.id=r.id WHERE r.employeeId IN (SELECT value FROM json_each(?)) AND r.startDate<? AND r.endDate>=? AND r.type IN ('请假','加班','补卡') ORDER BY r.id`,filter,end,start)
 const signature=digest([month,ids,time,requests,evidence])
 const proof=digest([user.employeeId,signature])
 for(const r of people.values()){
   if(r.piece?.unposted)r.flags.push('待入薪计件 '+yuan(r.piece.unposted).toFixed(2)+' 元')
   if(r.benefit?.match&&r.benefit.match!=='一致')r.flags.push('福利对账 '+r.benefit.match)
 }
 return {proof,people,signature}
}
function selection(db,user,body,commit){
 hr(user)
 const ids=body.ids
 ensure(Array.isArray(ids)&&ids.length>0&&ids.length<=500&&new Set(ids).size===ids.length&&ids.every(id=>typeof id==='string'&&id.length<81),'请勾选 1 至 500 份不同的工资单')
 if(body.importId!==undefined)assertImportBatch(db,user,body.importId,ids)
 const rows=ids.map(id=>read(db,user,id)).sort((a,b)=>a.p.id.localeCompare(b.p.id))
 const month=rows[0].p.month
 assertMonthOpen(db,month)
 const summary={month,count:rows.length,base:0,bonus:0,deduction:0,total:0}
 const selected=[]
 const check=crossCheck(db,user,month,rows.map(r=>r.p.employeeId))
 for(const {p,m,token}of rows){
   ensure(p.month===month,'请按工资月份分别核对和发布')
   ensure(p.status==='草稿','名单包含非草稿，已取消整批操作',409)
   const e=visibleEmployee(db,user,p.employeeId)
   const departure=scheduledExit(db,e.id)
   period(db,e,month)
   allowedPublish(db,user,e,m)
   ensure(!unresolved(db,p),e.code+' 工资变动待跟进，请先在「变动核对」中处理',409)
   ensure(fen(p.base)+fen(p.bonus)-fen(p.deduction)===fen(p.total),'工资合计与明细不符，请先编辑草稿')
   for(const key of ['base','bonus','deduction','total'])summary[key]+=fen(p[key])
   selected.push({id:p.id,code:e.code,name:e.name,department:e.department,total:p.total,base:p.base,employeeVersion:e.version,version:p.version,token,warning:[...check.people.get(e.id).flags,e.hireDate.startsWith(month)?'月内入职':'',e.exitDate?.startsWith(month)?'月内离职':departure?.startsWith(month)?'已批 '+departure+' 离职':'',p.base!==e.salary?'与当前档案工资不同':'',!p.total?'合计为零':''].filter(Boolean).join(' · ')})
 }
 const token=digest([user.username,selected,check.proof,getSettings(db).version,...(body.importId?[body.importId]:[])])
 if(!commit)return{summary,selected,token}
 ensure(body.token===token,'预览后人员、工资或关联考勤、福利、报工发生变化，本批未发布',409)
 const reason=explain(body.reason,'核对说明')
 for(const {p} of rows)writePay(db,user,db.byId('employees',p.employeeId),p.id,p,{...p,status:'已发布'},{batch:true,reason})
 return {count:rows.length,month}
}
function eligible(db,user,{month,department},includeExisting=false){
 hr(user)
 const [start,end]=monthBounds(month)
 assertMonthOpen(db,month)
 const dept=term(department)
 if(dept)ensure(db.one('SELECT 1 FROM departments WHERE name=?',dept),'部门不存在')
 const result=db.all(`SELECT id,code,name,department,hireDate,exitDate,salary,version FROM employees WHERE (status<>'离职' OR NULLIF(exitDate,'') IS NOT NULL) AND (NULLIF(exitDate,'') IS NULL OR exitDate>=?) AND hireDate<? AND (?='' OR department=?) AND (? OR id NOT IN (SELECT employeeId FROM payroll WHERE month=?)) ORDER BY code`,start,end,dept,dept,+includeExisting,month)
 // Use the last recorded rate that was already valid at month end. A corrected start date
 // can precede the date on the original offer. Future-dated pre-hire entries are superseded.
 const rates=new Map(db.all('SELECT employeeId,amount,effectiveDate FROM pay_rates WHERE rowid IN (SELECT MAX(rowid) FROM pay_rates WHERE effectiveDate<? GROUP BY employeeId)',end).map(r=>[r.employeeId,r]))
 const planned=plannedExits(db)
 const list=result.filter(e=>!planned.get(e.id)||planned.get(e.id)>=start).map(e=>{
   const departure=planned.get(e.id)
   const rate=rates.get(e.id)
   return {...e,base:rate?yuan(rate.amount):e.salary,warning:[e.hireDate.startsWith(month)?'月内入职':'',e.exitDate?.startsWith(month)?'月内离职':departure?.startsWith(month)?'已批 '+departure+' 离职':'',!rate?'采用当前基本工资，请核实该月标准':rate.effectiveDate.startsWith(month)?'本月工资标准变更，按末次金额取值':''].filter(Boolean).join(' · ')}
 })
 return {month,department:dept,list,token:digest([user.username,month,dept,list])}
}
export function drafts(db,user,body){
 const {list,month,department,token}=eligible(db,user,body)
 if(body.token!==undefined)ensure(body.token===token,'生成名单已变化，请重新预览',409)
 let sum=0
 for(const e of list){
   const id=randomUUID()
   writePay(db,user,e,id,null,{employeeId:e.id,month,base:e.base,bonus:0,deduction:0,status:'草稿'},{reason:e.warning,draftSource:'批量生成工资草稿'})
   sum+=fen(e.base)
 }
 db.log(user.username,'批量生成工资草稿',month+' · '+(department||'全部部门')+' · '+list.length+' 份')
 return {count:list.length,amount:yuan(sum)}
}
function reference(db,user,{employeeId,month}){
 hr(user)
 const e=visibleEmployee(db,user,employeeId)
 const [start,end]=monthBounds(month)
 const records=db.all('SELECT * FROM attendance WHERE employeeId=? AND date>=? AND date<?',e.id,start,end)
 const shifts=new Map(db.all('SELECT * FROM shifts').map(s=>[s.id,s]))
 const stamp=now()
 const attendance=records.map(r=>attendanceStatus(r,shifts.get(r.shiftId),stamp))
 const requests=db.all(`SELECT status,type,hours FROM requests WHERE employeeId=? AND startDate<? AND endDate>=? AND type IN ('请假','加班','补卡')`,e.id,end,start)
 const review=crossCheck(db,user,month,[employeeId])
 const {flags,benefit}=review.people.get(employeeId)
 return {sourceToken:review.proof,flags,benefit,workedMinutes:attendance.reduce((n,x)=>n+x.workMinutes,0),abnormal:attendance.filter(x=>x.flags.length).length,
  leave:attendance.reduce((n,x)=>n+leaveDays(x),0),ot:Math.round(requests.filter(x=>x.type==='加班'&&x.status==='已通过').reduce((n,x)=>n+x.hours,0)*100)/100,
  pending:requests.filter(x=>x.status==='待审批').length,...piecePayReference(db,e.id,month),joined:e.hireDate.startsWith(month),left:e.exitDate?.startsWith(month)}
}
import {captureAccess} from './accessAudit.js'
export function mountPayroll(app,db,auth){
 mountPayrollImport(app,db,auth,{eligible,writePay,payReviewers})
 mountVariance(app,db,auth)
 app.get('/api/payroll/item',auth,(req,res)=>{
   const result=detail(db,req.user,req.query.id)
   if(req.method!=='HEAD')captureAccess(db,req.user,'工资单详情',[result.slip.employeeId],{period:result.slip.month})
   res.json(result)
 })
 app.get('/api/payroll/drafts',auth,(req,res)=>res.json(eligible(db,req.user,req.query)))
 app.get('/api/payroll/reference',auth,(req,res)=>res.json(reference(db,req.user,req.query)))
 for(const [route,fn]of Object.entries({respond,correct,reviewCorrection,void:voidPay,preview:(d,u,b)=>selection(d,u,b,false),publish:(d,u,b)=>selection(d,u,b,true)})){
  app.post('/api/payroll/'+route,auth,(req,res)=>{
    const result=db.transaction(()=>fn(db,req.user,req.body))
    res.json({ok:true,...result})
  })
 }
}
