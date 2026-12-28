import {createHash,randomUUID} from 'node:crypto'
import {ensure,day,now} from './db.js'
import {scope,term} from './access.js'
import {allowedRecords,appList} from './extensions.js'
import {canSeeAttribute} from './attributes.js'
import {sources,audiences,cohorts,watchName,windowText} from '../shared/watches.js'
import {allApps,canSee,isClosed} from '../shared/catalog.js'

export function watchSchema(db,exec){
 exec(`CREATE TABLE IF NOT EXISTS watch_rules(
   id TEXT PRIMARY KEY,owner TEXT NOT NULL REFERENCES employees(id),role TEXT NOT NULL,ownerUnit TEXT,
   name TEXT NOT NULL,audience TEXT NOT NULL,spec TEXT NOT NULL,version INTEGER NOT NULL,enabled INTEGER NOT NULL,stamp TEXT NOT NULL);
   CREATE INDEX IF NOT EXISTS watch_person ON watch_rules(owner,audience);
   CREATE TABLE IF NOT EXISTS watch_history(
   id TEXT PRIMARY KEY,ruleId TEXT NOT NULL REFERENCES watch_rules(id),version INTEGER NOT NULL,
   actor TEXT NOT NULL,stamp TEXT NOT NULL,action TEXT NOT NULL,spec TEXT NOT NULL,UNIQUE(ruleId,version));
   CREATE TRIGGER IF NOT EXISTS watch_history_lock_update BEFORE UPDATE ON watch_history BEGIN SELECT RAISE(ABORT,'历史版本不可改写'); END;
   CREATE TRIGGER IF NOT EXISTS watch_history_lock_delete BEFORE DELETE ON watch_history WHEN OLD.version>(SELECT version-40 FROM watch_rules WHERE id=OLD.ruleId) BEGIN SELECT RAISE(ABORT,'保留的历史版本不可删除'); END;
   CREATE TRIGGER IF NOT EXISTS watch_history_lock_insert BEFORE INSERT ON watch_history WHEN EXISTS(SELECT 1 FROM watch_history WHERE id=NEW.id OR (ruleId=NEW.ruleId AND version=NEW.version)) BEGIN SELECT RAISE(ABORT,'历史版本不可覆盖'); END;`)
}
const hash=data=>createHash('sha256').update(JSON.stringify(data)).digest('hex')
const admin=u=>u.role==='admin'
const norm=s=>s.normalize('NFKC').toLowerCase()
function text(v,max){
 const s=term(v,max)
 ensure(!/[\x00-\x1f\x7f]/.test(s),'请使用单行内容')
 return s
}
function context(db,u){
 const customApps=appList(db,u)
 const apps=allApps({customApps}).filter(a=>!a.archived&&canSee(a,u.role))
 const fields=db.all("SELECT id,label,section,visibility,version FROM attr_definitions WHERE kind='date' AND archived=0 AND (? OR visibility<>'hr') ORDER BY section,rowid",+admin(u))
 const units=db.all('SELECT id,name FROM departments ORDER BY rowid')
 return {customApps,apps,fields,units,unit:units.find(d=>d.name===u.department)?.id}
}
function owns(row,u,c){
 if(row.audience!=='mine')return admin(u)
 return row.owner===u.employeeId&&row.role===u.role&&(u.role!=='manager'||row.ownerUnit===c.unit)
}
const visible=(row,u,c)=>row.audience==='mine'?owns(row,u,c):row.audience==='company'||u.role!=='staff'
function unpack(row){
 return {id:row.id,version:row.version,...JSON.parse(row.spec),enabled:!!row.enabled,updated:row.stamp}
}
function locate(db,user,c,id,version){
 const old=db.byId('watch_rules',text(id,80))
 ensure(old&&owns(old,user,c),'规则不可见或不可管理',404)
 if(version!==undefined)ensure(old.version===version,'规则已经调整，请刷新核对',409)
 return old
}
function sourceInfo(c,r){
 let origin=sources[r.source]
 const unit=r.unitId&&c.units.find(x=>x.id===r.unitId)
 if(r.unitId&&!unit)return {blocked:'目标部门不存在'}
 let version=1,definition
 if(r.source==='field'){
   const field=c.fields.find(x=>x.id===r.fieldId)
   if(!field||r.audience!=='mine'&&field.visibility==='hr')return {blocked:'日期字段已归档或不可共享'}
   origin=field.section+' / '+field.label
   version=field.version
   definition=field
 }else if(r.source==='record'){
   const app=c.apps.find(x=>x.id===r.appId)
   if(!app||r.audience!=='mine'&&app.access==='private')return {blocked:'应用已归档或不可共享'}
   if(r.stage&&!app.stages.includes(r.stage))return {blocked:'原办理阶段已不存在'}
   origin=app.name+' · '+(r.stage||'未完结')
   version=app.version||1
   definition=app
 }
 const description=[origin,windowText(r),unit?.name,r.status,r.position&&'岗位含“'+r.position+'”'].filter(Boolean).join(' · ')
 return {definition,origin,unit,description,sourceVersion:version}
}
function available(c,r){
 const info=sourceInfo(c,r)
 if(info.blocked)return info.blocked
 if(info.sourceVersion!==r.sourceVersion)return '关联配置已更新，需重新预览'
 return ''
}
function normalize(db,u,c,input){
 ensure(input&&typeof input==='object'&&!Array.isArray(input),'请提供规则')
 const allowed=['id','version','name','audience','source','mode','fieldId','appId','stage','status','unitId','position','tip','before','after']
 ensure(Object.keys(input).every(k=>allowed.includes(k)),'规则含未知配置')
 const old=input.id?locate(db,u,c,input.id,input.version):null
 if(old)ensure(Number.isInteger(input.version)&&old.version===input.version,'规则版本已更新',409)
 const {source,audience,mode}=input
 ensure(Object.hasOwn(sources,source)&&Object.hasOwn(audiences,audience)&&typeof audience==='string'&&typeof source==='string','请选择日期和适用范围')
 ensure(audience==='mine'||admin(u),'只有管理员可以发布企业规则',403)
 if(old)ensure((old.audience==='mine')===(audience==='mine'),'个人与企业规则请分开建立')
 const name=text(input.name,24),tip=text(input.tip,120)
 ensure(name&&name!=='跟进'&&!name.includes('·'),'名称应为 1 至 24 字，不能使用中间点或单独命名为跟进')
 ensure(['date','empty'].includes(mode)&&!(mode==='empty'&&!['field','contractEnd','probationEnd'].includes(source)),'此日期不支持缺失检查')
 const before=input.before,after=input.after
 ensure([before,after].every(Number.isInteger)&&before>=0&&before<=180&&after>=0&&after<=90,'提前天数限 0 至 180，回看天数限 0 至 90')
 const unitId=text(input.unitId,80),status=text(input.status,8),position=text(input.position,40)
 ensure(source!=='probationEnd'||!status||status==='试用','试用期结束日仅核查试用人员')
 ensure(!unitId||admin(u),'仅管理员可以额外限定部门',403)
 ensure(Object.hasOwn(cohorts,status)&&(!status||source==='hireDate'||status!=='待入职'),'请选择有效的人员状态')
 const r={name,tip,source,audience,unitId,status,position,mode,before:mode==='date'?before:0,after:mode==='date'?after:0,
  fieldId:source==='field'?text(input.fieldId,80):'',appId:source==='record'?text(input.appId,80):'',stage:source==='record'?text(input.stage,64):''}
 const info=sourceInfo(c,r)
 ensure(!info.blocked,info.blocked||'请检查依据')
 const population=db.all("SELECT * FROM watch_rules WHERE audience<>'mine' OR owner=?",u.employeeId)
  .filter(x=>x.id!==old?.id&&(x.audience==='mine')===(r.audience==='mine')&&owns(x,u,c))
 ensure(!population.some(x=>norm(x.name)===norm(name)),'已有同名规则，请换个名称或编辑原规则',409)
 const mine=r.audience==='mine'
 ensure(population.filter(x=>x.enabled).length<(mine?10:24),mine?'最多启用 10 条个人规则':'最多启用 24 条企业规则')
 ensure(population.length<(mine?60:160),'规则总数达到上限，请编辑已有规则')
 return {old,r:{...r,sourceVersion:info.sourceVersion},info}
}

// A Feb 29 join date is surfaced on Feb 28 in common years. Dates here are
// internal reminders only, never seniority, entitlement or legal calculations.
export function anniversary(hire,start,end){
 for(let year=+start.slice(0,4);year<=+end.slice(0,4);year++){
   if(year<=+hire.slice(0,4))continue
   const date=year+hire.slice(4)
   const actual=day(date,0)===date?date:year+'-02-28'
   if(actual>=start&&actual<=end)return actual
 }
 return ''
}
function hits(db,u,c,roster,r,info,today){
 const start=day(today,-r.after),end=day(today,r.before)
 const eligible=roster.filter(e=>e.status!=='离职'&&(e.hireDate<=today||r.source==='hireDate')&&(!r.status||(e.hireDate>today?'待入职':e.status)===r.status)
   &&(!info.unit||e.department===info.unit.name)&&(!r.position||norm(e.position||'').includes(norm(r.position))))
 const positions=new Map(eligible.map(e=>[e.id,e]))
 const results=[]
 function add(e,date,key,row,extra=''){
   if(!e||!(r.mode==='empty'?!date:date&&date>=start&&date<=end))return
   const evidence=[info.origin,date||'尚未填写',extra,r.tip].filter(Boolean).join('　')
   results.push({title:e.name+' · '+e.department,evidence,key,row,code:e.code,date,employeeVersion:e.version})
 }
 if(r.source==='record'){
   const allowed=allowedRecords(db,u,c.customApps,{app:r.appId,due:end,status:r.stage})
   const due=db.all('SELECT id,app,employeeId,due,status,title,version FROM extensions'+allowed.where+' AND due>=? ORDER BY due,rowid',...allowed.args,start)
   for(const record of due){
     if(!r.stage&&isClosed(c,record))continue
     add(positions.get(record.employeeId),record.due,'record',record,record.title+' · '+record.status)
   }
 }else if(r.source==='field'){
   const [where,args]=scope(u)
   const map=new Map(db.all('SELECT employeeId,value,version FROM attr_values WHERE fieldId=? AND '+where,r.fieldId,...args).map(v=>[v.employeeId,v]))
   for(const e of eligible){
    if(!canSeeAttribute(u,e.id,info.definition))continue
    const value=map.get(e.id)
    add(e,JSON.parse(value?.value||'null'),'attributes',{employeeId:e.id,version:value?.version||0})
   }
 }else for(const e of eligible){
    if(r.source==='probationEnd'&&e.status!=='试用')continue
    const birthday=r.source==='anniversary'
    const date=birthday?anniversary(e.hireDate,start,end):e[r.source]
    add(e,date,'employees',e,birthday&&date?Number(date.slice(0,4))-Number(e.hireDate.slice(0,4))+' 周年':'')
 }
 return results.sort((a,b)=>(a.date||'').localeCompare(b.date||'')||a.code.localeCompare(b.code))
}

function check(db,u,input){
 const c=context(db,u)
 const {r,old,info}=normalize(db,u,c,input)
 const today=now().slice(0,10)
 const [where,args]=scope(u,'id')
 const roster=db.all('SELECT id,version,name,code,department,position,status,hireDate,contractEnd,probationEnd FROM employees WHERE '+where,...args)
 const found=hits(db,u,c,roster,r,info,today)
 const preview=hash([today,u.employeeId,u.role,c.unit,old?.id,old?.version,r,info.description,found.map(x=>[x.code,x.employeeVersion,x.row.id,x.row.version,x.evidence])])
 const result={preview,count:found.length,description:info.description,examples:found.slice(0,6).map(({title,code,evidence})=>({title,code,evidence}))}
 return {c,r,old,result}
}
function update(db,u,body){
 const {c,r,old,result}=check(db,u,body.rule)
 ensure(result.preview===body.preview,'规则范围或匹配结果已变化，请重新预览',409)
 const id=old?.id||randomUUID(),stamp=now(),version=(old?.version||0)+1
 const action=!old?'新增助手规则':old.enabled?'调整助手规则':'重新启用规则'
 const entry={id,stamp,owner:old?.owner||u.employeeId,role:u.role,ownerUnit:c.unit||null,name:r.name,audience:r.audience,spec:JSON.stringify(r),version,enabled:1}
 db.put('watch_rules',entry)
 remember(db,u,entry,action)
 return {id,version,name:watchName(r)}
}
function remember(db,u,entry,action){
 db.put('watch_history',{id:randomUUID(),ruleId:entry.id,version:entry.version,actor:u.name,stamp:entry.stamp,action,spec:entry.spec})
 db.log(u.username,action,entry.id+' · 第 '+entry.version+' 版 · '+audiences[entry.audience])
 db.run('DELETE FROM watch_history WHERE ruleId=? AND version<=?',entry.id,entry.version-40)
}
function disable(db,u,body){
 const old=locate(db,u,context(db,u),body.id,body.version)
 ensure(old.enabled&&body.version===old.version,'请刷新后核对当前状态',409)
 const entry={...old,enabled:0,version:old.version+1,stamp:now()}
 db.put('watch_rules',entry)
 remember(db,u,entry,'暂停助手规则')
 return {version:entry.version}
}
function rules(db,u,c){
 return db.all("SELECT * FROM watch_rules WHERE audience<>'mine' OR owner=? ORDER BY stamp DESC,rowid DESC",u.employeeId)
 .filter(row=>visible(row,u,c))
}
function manage(db,u){
 const c=context(db,u)
 return {rules:rules(db,u,c).filter(row=>owns(row,u,c)).map(row=>{
    const config=unpack(row)
    const blocked=available(c,config)
    return {...config,blocked,description:blocked||sourceInfo(c,config).description}
   }),
   units:admin(u)?c.units:[],
   apps:c.apps.map(({id,name,access,stages})=>({id,name,access,stages})),
   fields:c.fields.map(({id,section,label,visibility})=>({id,section,label,visibility}))}
}
export function watchAgents(db,d){
 if(!db.one("SELECT 1 FROM watch_rules WHERE enabled=1 AND (audience<>'mine' OR owner=?) LIMIT 1",d.user.employeeId))return []
 const c=context(db,d.user)
 const list=[]
 for(const row of rules(db,d.user,c)){
   if(!row.enabled)continue
   const r=unpack(row)
   if(!admin(d.user)&&r.unitId&&r.unitId!==c.unit||available(c,r))continue
   const info=sourceInfo(c,r)
   const name=watchName(r)
   list.push({name,description:info.description,id:row.id,ruleVersion:row.version,
      run:()=>hits(db,d.user,c,d.employees,r,info,d.today)})
 }
 return list
}
export function mountWatches(app,db,auth){
 const base='/api/assistants/rules'
 app.get(base,auth,(req,res)=>res.json(manage(db,req.user)))
 app.get(base+'/history',auth,(req,res)=>{
  const item=locate(db,req.user,context(db,req.user),req.query.id)
  const list=db.all('SELECT version,actor,stamp,action,spec FROM watch_history WHERE ruleId=? ORDER BY version DESC LIMIT 40',item.id)
  res.json({items:list.map(({spec,...other})=>({...other,rule:JSON.parse(spec)}))})
 })
 app.post(base+'/preview',auth,(req,res)=>res.json(check(db,req.user,req.body.rule).result))
 app.post(base,auth,(req,res)=>res.json(db.transaction(()=>update(db,req.user,req.body))))
 app.post(base+'/pause',auth,(req,res)=>res.json(db.transaction(()=>disable(db,req.user,req.body))))
}
