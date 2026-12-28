import {createHash,randomUUID} from 'node:crypto'
import {ensure,now} from './db.js'
import {term,monthBounds} from './access.js'
import {benefitState} from './benefits.js'
import {attendanceStatus} from './attendance.js'
import {paySources} from '../shared/payPlans.js'
import {fen,yuan,payLabel} from '../shared/pay.js'
import {assertMonthOpen} from './migrations.js'

const digest=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex')
const admin=u=>ensure(u.role==='admin','仅管理员可维护及试算薪酬方案',403)
export function payPlanSchema(db,exec){
 exec(`CREATE TABLE IF NOT EXISTS pay_plans(
 id TEXT PRIMARY KEY,name TEXT NOT NULL,searchKey TEXT NOT NULL UNIQUE,version INTEGER NOT NULL,
 archived INTEGER NOT NULL,actor TEXT NOT NULL,stamp TEXT NOT NULL,lines TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS pay_plan_history(
 id TEXT PRIMARY KEY,planId TEXT NOT NULL REFERENCES pay_plans(id),version INTEGER NOT NULL,
 actor TEXT NOT NULL,stamp TEXT NOT NULL,reason TEXT NOT NULL,snapshot TEXT NOT NULL,UNIQUE(planId,version));
 CREATE TABLE IF NOT EXISTS pay_plan_runs(
 id TEXT PRIMARY KEY REFERENCES pay_imports(id),planId TEXT NOT NULL REFERENCES pay_plans(id),
 month TEXT NOT NULL,actorId TEXT NOT NULL,requestHash TEXT NOT NULL,evidence TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS payroll_runs_month ON pay_plan_runs(month);
 CREATE TABLE IF NOT EXISTS pay_plan_sources(
 runId TEXT NOT NULL REFERENCES pay_plan_runs(id),employeeId TEXT NOT NULL REFERENCES employees(id),
 month TEXT NOT NULL,label TEXT NOT NULL,sourceHash TEXT NOT NULL,rule TEXT NOT NULL,amount INTEGER NOT NULL,PRIMARY KEY(runId,employeeId,label));
 CREATE INDEX IF NOT EXISTS payroll_plan_source ON pay_plan_sources(employeeId,month);`)
 for(const table of ['pay_plan_history','pay_plan_runs','pay_plan_sources']){
   const key=table==='pay_plan_sources'?'runId=NEW.runId AND employeeId=NEW.employeeId AND label=NEW.label':table==='pay_plan_history'?'id=NEW.id OR (planId=NEW.planId AND version=NEW.version)':'id=NEW.id'
   exec(`CREATE TRIGGER IF NOT EXISTS ${table}_update BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT,'试算历史不可修改'); END;
   CREATE TRIGGER IF NOT EXISTS ${table}_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT,'试算历史不可删除'); END;
   CREATE TRIGGER IF NOT EXISTS ${table}_reuse BEFORE INSERT ON ${table} WHEN EXISTS(SELECT 1 FROM ${table} WHERE ${key}) BEGIN SELECT RAISE(ABORT,'试算历史不可覆盖'); END;`)
 }
}
const view=({searchKey,lines,archived,...x})=>({...x,archived:!!archived,lines:JSON.parse(lines)})
const text=(s,n)=>term(s,n).normalize('NFKC').trim()
function label(s,n){
 const v=text(s,n)
 ensure(v&&v.length<=n&&!/^[+@=-]|[\x00-\x1f\x7f\u200b-\u200f\ufeff:]/.test(v),'请核对名称，不能以符号开头或包含换行、冒号')
 return v
}
function configure(db,u,b,hooks){
 const id=b.id?term(b.id,80):randomUUID()
 const old=db.byId('pay_plans',id)
 if(b.id)ensure(old&&old.version===b.version,'方案已变化，请刷新核对',409)
 const archive=b.archived
 ensure(archive===undefined||old&&typeof archive==='boolean'&&!!old.archived!==archive,'操作不适用于当前版本',409)
 ensure(archive!==undefined||!old?.archived,'请先恢复该方案',409)
 if(!old)ensure(db.one('SELECT COUNT(*) n FROM pay_plans').n<120,'最多维护 120 份方案，请调整已有方案')
 const reason=term(b.reason,200)
 ensure(reason,'请填写配置依据')
 const name=archive===undefined?label(b.name,32):old.name
 const searchKey=name.replace(/\s/g,'').toLowerCase()
 ensure(!db.one('SELECT 1 FROM pay_plans WHERE searchKey=? AND id<>?',searchKey,id),'已存在同名方案，请调整名称',409)
 let lines
 if(archive!==undefined)lines=JSON.parse(old.lines)
 else{
   ensure(Array.isArray(b.lines)&&b.lines.length&&b.lines.length<=12,'每份方案配置 1 至 12 个项目')
   const seen=new Set()
   lines=b.lines.map(item=>{
    ensure(item&&typeof item==='object'&&typeof item.source==='string'&&Object.hasOwn(paySources,item.source)
       &&Object.keys(item).every(k=>['label','source','price'].includes(k)),'请选择允许的数据来源')
    const {source}=item,src=paySources[source]
    const title=label(item.label,32),key=title.replace(/\s/g,'').toLowerCase()
    ensure(payLabel(title)===title,'工资方案请直接使用标准名称「'+payLabel(title)+'」')
    ensure(!seen.has(key),'同一项目只能计算一次')
    seen.add(key)
    if(src.side==='minus'){
      ensure(title===src.label&&item.price==null,'福利项目须使用原名与账单金额')
      return {label:title,source}
    }
    ensure(!['计件工资','津贴','个人社保','个税','实扣个税','实扣社保','实扣公积金','个人所得税','社保个人部分','个人公积金'].includes(key),'请通过对应模块核对计件、税费或福利项目。自定义津贴请注明具体名称')
    const amount=fen(item.price,'单价')
    ensure(amount>0,'单价须大于零')
    return {source,label:title,price:yuan(amount)}
   })
   // Validate against the same reserved column names and signs as payroll imports.
   hooks.columns([headers(lines),['X','2000-01',...lines.map(()=>'0')]])
 }
 const record={id,name,searchKey,version:(old?.version||0)+1,archived:+!!archive,actor:u.name,stamp:now(),lines:JSON.stringify(lines)}
 db.put('pay_plans',record)
 db.put('pay_plan_history',{id:randomUUID(),planId:id,version:record.version,actor:record.actor,stamp:record.stamp,reason,snapshot:JSON.stringify(view(record))})
 db.log(u.username,(archive===undefined?old?'调整':'新增':archive?'停用':'恢复')+'试算方案',id+' · 第 '+record.version+' 版')
 return view(record)
}
const headers=lines=>['工号','工资月份',...lines.map(x=>(paySources[x.source].side==='minus'?'扣减:':'增发:')+x.label)]
function roster(db,u,month,hooks){
 const {list,oldById,protection}=hooks.context(db,u,{month},hooks)
 return list.map(e=>({id:e.id,name:e.name,code:e.code,department:e.department,blocked:protection(oldById.get(e.id))}))
}
function facts(db,month,ids,types){
 const [start,end]=monthBounds(month)
 const at=now(),map=new Map(ids.map(id=>[id,{dates:[],extra:[],care:[],days:0,nights:0,hours:0,overtime:0,pending:0,missing:0,anomalies:0,bills:{}}]))
 const filter=JSON.stringify(ids)
 if(types.some(x=>['days','nights','hours'].includes(x))){
  const shifts=new Map(db.all('SELECT * FROM shifts').map(x=>[x.id,x]))
  for(const a of db.all(`SELECT * FROM attendance WHERE employeeId IN (SELECT value FROM json_each(?))
   AND date>=? AND date<? ORDER BY date,id`,filter,start,end)){
    const f=map.get(a.employeeId),s=shifts.get(a.shiftId),r=attendanceStatus(a,s,at)
    f.dates.push([r.date,a.id,a.version,s.id,s.version])
    if(r.flags?.length)f.anomalies++
    if(r.flags.includes('缺卡'))f.missing++
    if(r.workMinutes>0&&r.inTime&&r.outTime){
      f.days+=r.leavePart?1:2
      f.hours+=r.workMinutes
      if(s.end<s.start)f.nights+=r.leavePart?1:2
    }
  }
 }
 if(types.some(x=>['days','nights','hours','overtime'].includes(x))){
  for(const r of db.all(`SELECT r.id,r.type,r.employeeId,r.status,r.hours,r.startDate,f.version,f.effect FROM requests r LEFT JOIN request_flow f ON r.id=f.id WHERE r.employeeId IN (SELECT value FROM json_each(?))
   AND r.endDate>=? AND r.startDate<? AND r.type IN ('请假','加班','补卡') AND r.status IN ('待审批','已通过') ORDER BY r.id`,filter,start,end)){
   const f=map.get(r.employeeId)
   if(r.status==='待审批')f.pending++
   if(r.type==='加班'&&r.status==='已通过'&&r.effect!=='已取消')f.overtime+=Math.round(r.hours*100)
   f.extra.push([r.id,r.type,r.status,r.startDate,r.hours,r.version,r.effect])
  }
 }
 if(types.some(x=>x==='social'||x==='fund')){
   const data=benefitState(db,month).data
   for(const [id,f] of map){
     const x=data.get(id)
     if(!x)continue
     f.care.push([x.member?.id,x.bill?.id,x.bill?.version,x.rate?.id,x.row.status,x.row.stale])
     if(x.bill?.status==='已公开'&&!x.row.stale&&x.row.eligible){
       for(const {kind,own} of x.bill.items){
        const key=kind==='社保'?'social':kind==='公积金'?'fund':null
        if(key)f.bills[key]=(f.bills[key]??0)+own
       }
     }
   }
 }
 return map
}
export function quantify(f,line){
 const source=line.source
 if(paySources[source].side==='minus'){
  const amount=f.bills[source]
  return {quantity:1,cents:amount??null,sourceHash:digest([source,f.care,amount]),...(amount==null?{error:line.label+'缺少有效的已公开账单或分项'}:{})}
 }
 const n=source==='fixed'?1:f[source]
 const denominator=source==='hours'?60:source==='overtime'?100:source==='fixed'?1:2
 const cents=Number((BigInt(n)*BigInt(fen(line.price))+BigInt(denominator/2|0))/BigInt(denominator))
 ensure(Number.isSafeInteger(cents)&&cents<=1e11,'项目金额超出范围，请核对企业单价')
 const sourceHash=digest([source,n,source==='fixed'?null:source==='overtime'?f.extra:[f.dates,f.extra.filter(x=>x[1]!=='加班')]])
 return {quantity:+(n/denominator).toFixed(4),cents,sourceHash,...(source==='hours'?{minutes:n}:{})}
}
function prepare(db,u,b,hooks){
 const {month,version,employeeIds:ids}=b
 const row=db.byId('pay_plans',term(b.planId,80))
 ensure(row&&row.version===version&&!row.archived,'试算方案已调整或停用，请重新选择',409)
 ensure(Array.isArray(ids)&&ids.length&&ids.length<=500&&ids.every(x=>typeof x==='string'&&x&&x.length<=80)&&ids.length===new Set(ids).size,'请选择 1 至 500 名不同的员工')
 const rosterById=new Map(roster(db,u,month,hooks).map(e=>[e.id,e]))
 ensure(ids.every(id=>rosterById.has(id)),'名单包含不符合当月任职条件的人员，请重新选择',409)
 const plan=view(row),types=plan.lines.map(x=>x.source)
 const index=facts(db,month,ids,types)
 const time=types.some(x=>['days','nights','hours'].includes(x))
 const sheet=[headers(plan.lines)]
 const details=ids.map(id=>{
   const e=rosterById.get(id),f=index.get(id)
   const notes=[],errors=[]
   if(e.blocked)errors.push(e.blocked)
   if(time&&!f.dates.length)notes.push('未找到考勤记录，出勤量按 0 计算')
   if(time&&f.anomalies)notes.push('考勤异常 '+f.anomalies+' 天，含缺卡 '+f.missing+' 天')
   if(f.pending)notes.push(f.pending+' 项假勤未审批')
   if(month>=now().slice(0,7)&&(time||types.includes('overtime')))notes.push('月份未结束，出勤或加班尚可能变化')
   const outputs=plan.lines.map(line=>{
      const out=quantify(f,line)
      if(out.error)errors.push(out.error)
      return out
   })
   sheet.push([e.code,month,...outputs.map(v=>v.cents===null?'':yuan(v.cents).toFixed(2))])
   return {id,name:e.name,code:e.code,department:e.department,outputs,notes,errors}
 })
 // A punch can move while leaving the month's total unchanged. Only this
 // server-created map may force an evidence-only update on the import path.
 const latest=db.all(`SELECT s.employeeId,s.label,s.sourceHash,s.rule,s.amount,r.planId
    FROM pay_plan_sources s JOIN pay_plan_runs r ON s.runId=r.id WHERE s.rowid IN
    (SELECT MAX(rowid) FROM pay_plan_sources WHERE month=? AND employeeId IN (SELECT value FROM json_each(?))
    GROUP BY employeeId,label)`,month,JSON.stringify(ids))
 const sources=new Map(latest.map(x=>[JSON.stringify([x.employeeId,x.label]),x]))
 const refreshSources=new Map(),retireSources=new Map()
 const selected=new Map(details.map(d=>[d.id,d]))
 const usedLabels=new Set(plan.lines.map(x=>x.label))
 for(const prev of latest){
    if(usedLabels.has(prev.label))continue
    const rule=JSON.parse(prev.rule)
    if(rule.retired)continue
    const r=selected.get(prev.employeeId)
    if(prev.planId!==plan.id){
      if(plan.lines.some(l=>l.source===rule.source&&l.price===rule.price&&rule.source!=='fixed')){
        r.notes.push('另一个方案中有同一来源、同一单价的「'+prev.label+'」，请核实是否重复计薪')
      }
      continue
    }
    const existing=retireSources.get(r.id)||[]
    const old={label:prev.label,amount:prev.amount,side:paySources[rule.source].side||'plus'}
    existing.push(old)
    retireSources.set(r.id,existing)
    r.notes.push('本方案旧项目「'+prev.label+'」'+yuan(prev.amount).toFixed(2)+' 元已改名或移除，确认后将从草稿移除该项')
    r.removed=existing
 }

 for(const r of details){
   const labels=plan.lines.filter((line,i)=>{
     const prev=sources.get(JSON.stringify([r.id,line.label]))
     return !prev||prev.sourceHash!==r.outputs[i].sourceHash||prev.rule!==JSON.stringify(line)||prev.amount!==r.outputs[i].cents||prev.planId!==plan.id
   }).map(x=>x.label)
   if(labels.length)refreshSources.set(r.id,labels)
 }
 const signature=digest([plan,month,details,[...refreshSources]])
 return {sheet,details,plan,signature,refreshSources,retireSources}
}
function calculate(db,u,b,hooks,session){
 const {month}=b
 const {sheet,details,plan,signature,refreshSources,retireSources}=prepare(db,u,b,hooks)
 const errors=details.filter(d=>d.errors.length).length
 if(errors)return {month,plan,rows:details,summary:{errors,count:0}}
 const result=hooks.preview(db,u,{month,sheet},{...hooks,refreshSources,retireSources},digest(['pay-plans',session,signature]))
 const {token,expires,summary,dualPay,priorMonth}=result
 const rows=details.map((r,i)=>{
   const computed=result.results[i]
   return {...r,...computed,notes:[...r.notes,...computed.warnings.filter(Boolean)]}
 })
 return {month,plan,rows,token,expires,summary,priorMonth,dualPay}
}
function commit(db,u,b,hooks,session){
 const {month,version,employeeIds,planId,acknowledge,replace}=b
 const token=term(b.token,64)
 const reason=term(b.reason,180)
 ensure(reason&&token&&acknowledge===true,'请先核对方案、项目金额及异常，并填写说明')
 const requestHash=digest([month,planId,version,employeeIds,reason,!!replace])
 const used=db.byId('pay_plan_runs',token)
 if(used){
  ensure(used.actorId===u.employeeId&&requestHash===used.requestHash,'该批次已处理，提交范围或身份不同',409)
  return {id:used.id,month,replayed:true,summary:hooks.receiptSummary(db.byId('pay_imports',used.id).summary)}
 }
 assertMonthOpen(db,month)
 const {sheet,details,plan,signature,refreshSources,retireSources}=prepare(db,u,b,hooks)
 ensure(!details.some(d=>d.errors.length),'试算依据或人员已变化，请重新试算',409)
 const data=hooks.commit(db,u,{month,token,sheet,acknowledge,replace,reason:plan.name+' 第 '+version+' 版 · '+reason},{...hooks,refreshSources,retireSources},digest(['pay-plans',session,signature]))
 const receipt=JSON.parse(db.byId('pay_imports',data.id).summary)
 const posted=new Set(receipt.refs.map(x=>x[3]-2))
 const saved=details.filter((_,i)=>posted.has(i))
 for(const detail of saved){
   if(refreshSources.has(detail.id))detail.notes.push('本次关联依据 · '+refreshSources.get(detail.id).join('、'))
 }
 ensure(!data.replayed&&saved.length===receipt.count,'未能核实写入明细，请重新试算',409)
 db.put('pay_plan_runs',{id:data.id,planId:plan.id,month,actorId:u.employeeId,requestHash,
  evidence:JSON.stringify({plan,rows:saved.map(({id,code,name,department,outputs,notes,removed})=>({id,code,name,department,outputs,notes,removed}))})})
 for(const r of saved)for(const [index,x] of r.outputs.entries()){
   const line=plan.lines[index]
   db.run('INSERT INTO pay_plan_sources(runId,employeeId,month,label,sourceHash,rule,amount) VALUES(?,?,?,?,?,?,?)',
     data.id,r.id,month,line.label,x.sourceHash,JSON.stringify(line),x.cents)
 }
 // Keep an explicit immutable retirement record. It supersedes the old
 // evidence without changing any older batch or associating a renamed item twice.
 for(const r of saved)for(const x of r.removed||[]){
   db.run('INSERT INTO pay_plan_sources(runId,employeeId,month,label,sourceHash,rule,amount) VALUES(?,?,?,?,?,?,0)',
     data.id,r.id,month,x.label,digest(['retired',data.id,x]),JSON.stringify({retired:true,label:x.label}))
 }
 db.log(u.username,'试算写入工资草稿',month+' · '+saved.length+' 人 · '+data.id)
 return data
}
// A late punch can change the basis of a saved draft without changing its
// payroll version. Compare each latest applied component to the live sources.
export function trialChanges(db,month,people){
 const ids=[...people.keys()]
 const rows=db.all(`SELECT t.employeeId,t.label,t.sourceHash,t.rule,t.amount,m.components FROM pay_plan_sources t
 LEFT JOIN payroll p ON p.employeeId=t.employeeId AND p.month=t.month LEFT JOIN pay_meta m ON m.id=p.id
 WHERE t.rowid IN (SELECT MAX(rowid) FROM pay_plan_sources WHERE month=? AND employeeId IN (SELECT value FROM json_each(?)) GROUP BY employeeId,label) ORDER BY t.rowid`,month,JSON.stringify(ids)).filter(x=>!JSON.parse(x.rule).retired)
 if(!rows.length)return []
 const wanted=[...new Set(rows.map(x=>x.employeeId))]
 const types=[...new Set(rows.map(x=>JSON.parse(x.rule).source))]
 const index=facts(db,month,wanted,types)
 const evidence=[]
 for(const item of rows){
  const row=people.get(item.employeeId)
  const line=JSON.parse(item.rule)
  const current=(JSON.parse(item.components||'[]')).find(x=>x.label===item.label)
  let out
  try{out=quantify(index.get(item.employeeId),line)}
  catch(e){if(!e.status)throw e;out={error:e.message}}
  const amount=current?fen(current.amount):null
  const changed=out.sourceHash!==item.sourceHash
  const replaced=current?.side!==(paySources[line.source].side||'plus')||amount!==item.amount
  if(changed||replaced){
   const note=item.label+' · '+(changed?'试算依据已变化':'项目已调整')+(out.error?'，'+out.error:'，重算 '+yuan(out.cents).toFixed(2)+' 元')
   row.flags.push(note)
   row.trialChanges=(row.trialChanges||0)+1
  }
  evidence.push([item.employeeId,item.label,item.sourceHash,out.sourceHash,current?.side,amount])
 }
 return evidence
}
export function mountPayPlans(app,db,auth,hooks){
 const base='/api/payroll/plans'
 app.get(base,auth,(req,res)=>{
  admin(req.user)
  res.json({items:db.all('SELECT * FROM pay_plans ORDER BY archived,rowid DESC').map(view)})
 })
 app.get(base+'/roster',auth,(req,res)=>{
  admin(req.user)
  const month=req.query.month
  monthBounds(month)
  const locked=!!db.one('SELECT 1 FROM month_closures WHERE month=? AND locked=1',month)
  const runs=db.all('SELECT p.id,p.actor,p.createdAt,p.reason,p.summary FROM pay_imports p JOIN pay_plan_runs t ON p.id=t.id WHERE p.month=? ORDER BY p.rowid DESC LIMIT 100',month)
  res.json({locked,items:locked?[]:roster(db,req.user,month,hooks),runs:runs.map(({summary,...r})=>({...r,count:JSON.parse(summary).count}))})
 })
 app.get(base+'/history',auth,(req,res)=>{
   admin(req.user)
   const items=db.all('SELECT snapshot,reason FROM pay_plan_history WHERE planId=? ORDER BY version DESC LIMIT 40',term(req.query.id,80))
   res.json({items:items.map(x=>({...JSON.parse(x.snapshot),reason:x.reason}))})
 })
 app.get(base+'/run',auth,(req,res)=>{
  admin(req.user)
  const r=db.byId('pay_plan_runs',term(req.query.id,80))
  ensure(r,'试算留档不存在',404)
  res.json({id:r.id,month:r.month,...JSON.parse(r.evidence)})
 })
 for(const [path,fn]of Object.entries({configure,preview:calculate,commit})){
   app.post(base+'/'+path,auth,(req,res)=>{
    admin(req.user)
    if(path!=='configure')monthBounds(req.body.month)
    res.json(db.transaction(()=>fn(db,req.user,req.body,hooks,req.token)))
   })
 }
}
