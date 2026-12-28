import {captureAccess} from './accessAudit.js'
// The work queue and private review notes are only for payroll administrators.
// A separate function builds the employee's two already-published statements.
import {createHash,randomUUID} from 'node:crypto'
import {ensure,day,now} from './db.js'
import {monthBounds,term} from './access.js'
import {assertMonthOpen} from './migrations.js'
import {fen,payLabel} from '../shared/pay.js'
import {plannedExits} from './employment.js'
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
const admin=user=>ensure(user.role==='admin','仅管理员可进行工资变动核对',403)
export function varianceSchema(db,exec){
 exec(`CREATE TABLE IF NOT EXISTS pay_variance_notes(
 id TEXT PRIMARY KEY,month TEXT NOT NULL,employeeId TEXT NOT NULL REFERENCES employees(id),
 outcome TEXT NOT NULL CHECK(outcome IN ('待跟进','已核对')), basis TEXT NOT NULL, reason TEXT NOT NULL,
 actor TEXT NOT NULL, actorId TEXT NOT NULL REFERENCES employees(id), createdAt TEXT NOT NULL,
 oldFen INTEGER, newFen INTEGER);
 CREATE INDEX IF NOT EXISTS variance_note_month ON pay_variance_notes(month,employeeId);
 CREATE TRIGGER IF NOT EXISTS variance_no_update BEFORE UPDATE ON pay_variance_notes
 BEGIN SELECT RAISE(ABORT,'变动核对记录不可更改'); END;
 CREATE TRIGGER IF NOT EXISTS variance_no_delete BEFORE DELETE ON pay_variance_notes
 BEGIN SELECT RAISE(ABORT,'变动核对记录不可删除'); END;
 CREATE TRIGGER IF NOT EXISTS variance_no_replace BEFORE INSERT ON pay_variance_notes
 WHEN EXISTS(SELECT 1 FROM pay_variance_notes WHERE id=NEW.id) BEGIN SELECT RAISE(ABORT,'变动核对记录不可替换'); END;`)
}

const selectPay=`SELECT p.id,p.employeeId,p.month,p.base,p.bonus,p.deduction,p.total,p.status,p.version,
 m.components,m.issue,pr.id AS hasProposal FROM payroll p
 LEFT JOIN pay_meta m ON p.id=m.id LEFT JOIN pay_proposals pr ON p.id=pr.id`
function amounts(pay){
 if(!pay)return null
 const parts=new Map()
 const add=(kind,side,label,cents)=>{
   const k=JSON.stringify([kind,side,label])
   const line=parts.get(k)||{kind,label,side,cents:0}
   line.cents+=cents
   parts.set(k,line)
 }
 add('base','plus','基本工资',fen(pay.base))
 let plus=fen(pay.bonus),minus=fen(pay.deduction)
 for(const x of JSON.parse(pay.components||'[]')){
   const value=fen(x.amount)
   if(x.side==='minus')minus-=value
   else plus-=value
   add('item',x.side,payLabel(x.label),value)
 }
 if(plus)add('balance','plus','增发（其他）',plus)
 if(minus)add('balance','minus','扣减（其他）',minus)
 return {parts,total:fen(pay.total),base:fen(pay.base),bonus:fen(pay.bonus),deduction:fen(pay.deduction)}
}
export function comparePays(a,b){
 const was=amounts(a),current=amounts(b)
 const all=new Set([...(was?.parts.keys()||[]),...(current?.parts.keys()||[])])
 const rows=[]
 for(const key of all){
    const old=was?.parts.get(key),next=current?.parts.get(key)
    const {label,side}=old||next
    const change=((next?.cents??0)-(old?.cents??0))*(side==='minus'?-1:1)
    if(change||!old||!next)rows.push({label,side,before:old?.cents??null,after:next?.cents??null,change})
 }
 const delta=(current?.total??0)-(was?.total??0)
 const gap=delta-rows.reduce((sum,line)=>sum+line.change,0)
 const sameTotal=!!a&&!!b&&delta===0&&rows.length>0
 return {before:was?.total??null,after:current?.total??null,delta,sameTotal,gap,lines:rows}
}
// Never disclose a draft, void, pending proposal, reviewer note or another
// employee's data when viewing one's own payslip.
export function previousStatement(db,p){
 if(p.status!=='已发布')return null
 const prior=day(p.month+'-01',-1).slice(0,7)
 const prev=db.one(selectPay+" WHERE p.employeeId=? AND p.month=? AND p.status='已发布'",p.employeeId,prior)
 if(!prev)return null
 const current=db.one(selectPay+" WHERE p.id=? AND p.status='已发布'",p.id)
 if(!current)return null
 return {month:prior,...comparePays(prev,current)}
}
export function latestNotes(db,month){
 return new Map(db.all(`SELECT * FROM pay_variance_notes WHERE rowid IN (
   SELECT MAX(rowid) FROM pay_variance_notes WHERE month=? GROUP BY employeeId) ORDER BY employeeId`,month).map(x=>[x.employeeId,x]))
}
export function unresolved(db,p){
 return db.one('SELECT outcome FROM pay_variance_notes WHERE month=? AND employeeId=? ORDER BY rowid DESC LIMIT 1',p.month,p.employeeId)?.outcome==='待跟进'
}
function read(db,u,month,who='',withBasis=false){
 admin(u)
 const [start,end]=monthBounds(month)
 const prior=day(start,-1).slice(0,7)
 const locked=!!db.one('SELECT 1 FROM month_closures WHERE month=? AND locked=1',month)
 const sql=who?' AND p.employeeId=?':''
 const people=db.all('SELECT id,name,code,department,hireDate,exitDate,status FROM employees '+(who?'WHERE id=? ':'')+'ORDER BY code',...(who?[who]:[]))
 const slips=db.all(selectPay+" WHERE ((p.month=? AND p.status<>'已作废') OR (p.month=? AND p.status='已发布'))"+sql,month,prior,...(who?[who]:[]))
 const was=new Map(),current=new Map()
 for(const slip of slips)(slip.month===month?current:was).set(slip.employeeId,slip)
 const notes=latestNotes(db,month),exits=plannedExits(db)
 const rows=[]
 for(const e of people){
   const id=e.id,b=was.get(id),c=current.get(id),last=notes.get(id)
   const endDate=e.exitDate||exits.get(id)||''
   const eligible=e.hireDate<end&&(!endDate?e.status!=='离职':endDate>=start)
   if(!b&&!c&&!eligible&&!last)continue
   const {lines,...money}=comparePays(b,c)
   const flags=[]
   if(!c&&eligible)flags.push('本月无单')
   if(b&&!c&&!eligible)flags.push('不在本月计薪期')
   if(!b&&c)flags.push('上月无已发单')
   if(c&&!eligible)flags.push('任职期不符')
   if(e.hireDate.startsWith(month))flags.push('当月入职')
   if(endDate.startsWith(month))flags.push('当月离职')
   if(c?.hasProposal)flags.push('更正待复核')
   if(b&&c&&b.base!==c.base)flags.push('基本工资变化')
   if(money.sameTotal)flags.push('同额异项')
   if(c&&money.after===0)flags.push('实发为零')
   if(money.gap)flags.push('明细未平')
   const amountBasis=x=>x?[x.id,x.base,x.bonus,x.deduction,x.total,JSON.parse(x.components||'[]').map(c=>[c.label,c.side,c.amount])]:null
   const basis=digest([month,e,endDate,amountBasis(b),amountBasis(c)])
   const outdated=!!last&&last.basis!==basis
   const status=last?.outcome==='待跟进'?'待跟进':outdated?'需复核':last?.outcome||'未标记'
   const revision=digest([u.employeeId,basis,last?.id,b?.version,c?.version,c?.status,c?.hasProposal,locked])
   const row={id,name:e.name,code:e.code,department:e.department,eligible,...money,
      status,outdated,payStatus:c?.status||'无工资单',payId:c?.id||'',flags,changedItems:lines.length,revision}
   if(who){
     if(withBasis)row.basis=basis
     row.lines=lines
     row.history=db.all(`SELECT outcome,reason,actor,createdAt,oldFen,newFen FROM pay_variance_notes
       WHERE month=? AND employeeId=? ORDER BY rowid DESC LIMIT 50`,month,id)
   }
   rows.push(row)
 }
 if(who){
   ensure(rows.length===1,'没有可核对的人员记录，请刷新列表',404)
   return {month,prior,locked,item:rows[0]}
 }
 return {month,prior,locked,rows,token:digest([u.employeeId,month,locked,rows])}
}
function note(db,u,b){
 admin(u)
 const {month,outcome}=b,who=term(b.employeeId,80),reason=term(b.reason,300)
 ensure(who&&reason&&['待跟进','已核对'].includes(outcome),'请选择处理结果并填写核对说明')
 const {item}=read(db,u,month,who,true)
 assertMonthOpen(db,month)
 ensure(item.revision===b.revision,'金额、人员或处理记录已变化，请重新查看差异',409)
 ensure(outcome!=='已核对'||!item.gap,'明细未平，请核实历史数据后处理',409)
 const id=randomUUID()
 // Never accept amounts or evidence from the browser.
 const data=item.basis
 db.put('pay_variance_notes',{id,month,employeeId:who,outcome,basis:data,reason,actor:u.name,actorId:u.employeeId,createdAt:now(),oldFen:item.before,newFen:item.after})
 db.log(u.username,'工资变动'+outcome,month+' · '+who+' · '+id)
 return {ok:true,id,outcome}
}
function approveExport(db,u,b){
 const {month,ids,token}=b
 const result=read(db,u,month)
 ensure(token===result.token,'工资清单已变化，请更新后再导出',409)
 const allowed=new Set(result.rows.map(x=>x.id))
 ensure(Array.isArray(ids)&&ids.length&&new Set(ids).size===ids.length&&ids.every(x=>allowed.has(x)),'导出范围不一致，请重新筛选',409)
 captureAccess(db,u,'工资变动核对',ids,{channel:'导出',period:month})
 db.log(u.username,'导出工资变动核对表',month+' · '+ids.length+' 人')
 return {ok:true,count:ids.length}
}
export function mountVariance(app,db,auth){
 const root='/api/payroll/variance'
 app.get(root,auth,(req,res)=>{
   const r=read(db,req.user,req.query.month,term(req.query.employeeId,80))
   if(req.method!=='HEAD')captureAccess(db,req.user,'工资变动核对',r.item?[r.item.id]:r.rows.map(x=>x.id),{period:r.month})
   res.json(r)
 })
 for(const [route,fn]of Object.entries({note,export:approveExport})){
   app.post(root+'/'+route,auth,(req,res)=>res.json(db.transaction(()=>fn(db,req.user,req.body))))
 }
}
