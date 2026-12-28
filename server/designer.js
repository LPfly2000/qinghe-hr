import {labelConflict} from '../shared/appLabels.js'
import {randomUUID} from 'node:crypto'
import {ensure,now} from './db.js'
import {term} from './access.js'
import {catalog,accessLabels} from '../shared/catalog.js'
import {appEvent} from './appQuery.js'

export function designerSchema(db,exec){
 exec(`CREATE TABLE IF NOT EXISTS app_versions(
    app TEXT NOT NULL,version INTEGER NOT NULL,actor TEXT NOT NULL,action TEXT NOT NULL,stamp TEXT NOT NULL,spec TEXT NOT NULL,archived INTEGER NOT NULL,
    PRIMARY KEY(app,version)) WITHOUT ROWID;
  CREATE TRIGGER IF NOT EXISTS app_versions_no_update BEFORE UPDATE ON app_versions BEGIN SELECT RAISE(ABORT,'应用版本不能改写');END;
  CREATE TRIGGER IF NOT EXISTS app_versions_no_delete BEFORE DELETE ON app_versions BEGIN SELECT RAISE(ABORT,'应用版本不能删除');END;
  CREATE TRIGGER IF NOT EXISTS app_versions_no_replace BEFORE INSERT ON app_versions WHEN EXISTS(SELECT 1 FROM app_versions WHERE app=NEW.app AND version=NEW.version)
    BEGIN SELECT RAISE(ABORT,'应用版本不能替换');END;`)
}
function label(v,max,name){
 const x=term(v,max)
 ensure(x&&!/[\r\n\t]/.test(x),'请填写有效的'+name)
 return x
}
const admin=user=>ensure(user.role==='admin','仅管理员可设置应用',403)
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b)
function compile(b,defs,current){
 const name=label(b.name,24,'应用名称')
 ensure(!catalog.concat(defs).some(x=>x.name===name&&x.id!==current?.id),'该应用名已存在')
 ensure(current||defs.length<100,'自建应用最多 100 个')
 ensure(typeof b.access==='string'&&Object.hasOwn(accessLabels,b.access),'访问范围无效')
 const stages=label(b.stages,160,'状态列表').split(/[，,、/]/).map(s=>label(s,16,'状态'))
 ensure(stages.length>=2&&stages.length<=8&&new Set(stages).size===stages.length,'请设置 2 至 8 个不重复的状态')
 ensure(Array.isArray(b.extra)&&b.extra.length<=12,'自建字段最多 12 个')
 const fieldRules={}
 const extra=b.extra.map((f,i)=>{
    ensure(f&&['text','choice','date','number','money','count'].includes(f.type),'字段类型无效')
    ensure(f.required===undefined||typeof f.required==='boolean','必填标记无效')
    const key='field'+i
    const title=label(f.label,24,'字段名称')
    const rule=fieldRules[key]={required:f.required??true}
    if(f.type==='choice'){
      ensure(Array.isArray(f.options)&&f.options.length>=2&&f.options.length<=30,'请为'+title+'提供 2 至 30 个选项')
      const options=f.options.map(x=>label(x,36,title+'的选项'))
      ensure(options.every(x=>!/[，,、/]/.test(x))&&new Set(options).size===options.length,'选项不能重复或带分隔符')
      rule.options=options
    }
    return [key,title,f.type==='choice'?'text':f.type]
 })
 const title=label(b.title,24,'主字段名称')
 const lead=Number(b.lead??7)
 ensure(Number.isInteger(lead)&&lead>=0&&lead<=365,'提醒提前量应为 0 至 365 天的整数')
 const tip=term(b.tip,160),detail=label(b.detail||'办理说明',120,'说明栏标题')
 const issue=labelConflict(title,detail,extra.map(x=>x[1]),current)
 ensure(!issue,issue)
 const changed=[]
 if(current){
  ensure(current.name===name&&current.title===title&&current.access===b.access,'已发布名称与访问范围不能改写，可复制成新应用')
  ensure(stages[0]===current.stages[0]&&stages.at(-1)===current.stages.at(-1)&&same(stages.filter(s=>current.stages.includes(s)),current.stages),'历史状态不可删除、重排或改变首尾，只可插入中间状态')
  ensure(same(current.extra,extra.slice(0,current.extra.length)),'历史字段不可删除、调序、重命名或改变类型')
  for(const [key,text] of current.extra){
   const before=current.fieldRules?.[key]||{required:true}
   const next=fieldRules[key]
   ensure(!!before.options===!!next.options&&!before.options?.some(x=>!next.options.includes(x)),'已有选项不能删除或转成文本，可以在原有选项上追加')
   if(!same(before,next))changed.push('规则 · '+text)
  }
  for(const x of extra.slice(current.extra.length))changed.push('新增 · '+x[1])
  if(!same(stages,current.stages))changed.push('中间状态')
  if(tip!==(current.tip||'')||lead!==(current.lead??7))changed.push('提醒规则')
  if(detail!==current.detail)changed.push('说明栏')
  ensure(changed.length,'尚未修改配置')
 }
 const spec={id:current?.id||'custom-'+randomUUID(),version:current?(current.version||1)+1:1,
   name,access:b.access,group:'自建应用',title,detail,stages,extra,fieldRules,lead,tip}
 return {spec,changed}
}
function validateRestoration(db,def){
 if(def.access!=='service')return
 const blocked=db.one(`SELECT 1 FROM extensions x WHERE x.app=? AND x.status<>?
     AND NOT EXISTS (SELECT 1 FROM accounts a JOIN employees e ON e.id=a.employeeId
       WHERE a.employeeId<>x.employeeId AND a.disabled=0 AND a.role='admin' AND e.status<>'离职' AND e.hireDate<=?) LIMIT 1`,def.id,def.stages.at(-1),now().slice(0,10))
 ensure(!blocked,'待处理记录缺少其他在职管理员，请先补充受理人再恢复应用',409)
}
function publish(db,user,b,defs){
 admin(user)
 const current=b.id?defs.find(x=>x.id===b.id):null
 if(b.id)ensure(current,'应用不存在',404)
 let action,archived=false,out
 if(current&&b.mode!=='configure'){
   ensure(typeof b.archived==='boolean','请核对应用')
   if(b.version!==undefined)ensure(b.version===(current.version||1),'应用已由其他人修改，请刷新',409)
   ensure(b.archived!==current.archived,'应用状态已更新，请刷新',409)
   archived=b.archived
   if(!archived)validateRestoration(db,current)
   const {archived:prior,...spec}=current
   out={spec:{...spec,version:(current.version||1)+1},changed:[]}
   action=archived?'归档应用':'恢复应用'
 }else{
   if(current){
     ensure(!current.archived,'请先恢复该应用',409)
     ensure(b.version===(current.version||1),'配置已变更，请重新打开设置',409)
   }
   out=compile(b,defs,current)
   action=current?'调整应用':'创建应用'
 }
 const {spec,changed}=out
 const saved=JSON.stringify(spec)
 db.put('app_definitions',{id:spec.id,spec:saved,archived:+archived})
 db.run('INSERT INTO app_versions(app,version,actor,action,stamp,spec,archived) VALUES(?,?,?,?,?,?,?)',spec.id,spec.version,user.name,action,now(),saved,+archived)
 appEvent(db,user,spec.id,spec.id,spec.version,action,changed)
 db.log(user.username,action,spec.name+' · 第 '+spec.version+' 版 · '+(changed.join('、')||accessLabels[spec.access]))
 return {ok:true,id:spec.id,version:spec.version}
}
export function mountDesigner(app,db,auth,definitions){
 // An upgrade records only the observed schema as a baseline. No historical changes are inferred.
 db.run(`INSERT INTO app_versions(app,version,actor,action,stamp,spec,archived)
   SELECT id,COALESCE(json_extract(spec,'$.version'),1),'系统','升级时配置',?,spec,archived FROM app_definitions d
   WHERE NOT EXISTS(SELECT 1 FROM app_versions WHERE app=d.id)`,now())
 app.post('/api/designer',auth,(req,res)=>{
   admin(req.user)
   res.json(db.transaction(()=>publish(db,req.user,req.body,definitions(db))))
 })
 app.get('/api/designer',auth,(req,res)=>{
  admin(req.user)
  const id=term(req.query.app,80)
  const def=definitions(db).find(x=>x.id===id)
  ensure(def,'应用不存在',404)
  const history=db.all(`SELECT v.version,v.actor,v.action,v.stamp,e.changed FROM app_versions v
   LEFT JOIN app_events e ON e.app=v.app AND e.target=v.app AND e.version=v.version WHERE v.app=?
   ORDER BY v.version DESC LIMIT 50`,id).map(x=>({...x,changed:JSON.parse(x.changed||'[]')}))
  const requested=Number(req.query.version??def.version??1)
  ensure(Number.isInteger(requested)&&requested>0,'版本无效')
  const record=db.one('SELECT version,spec,archived FROM app_versions WHERE app=? AND version=?',id,requested)
  ensure(record,'未找到该版本',404)
  res.json({definition:{...JSON.parse(record.spec),version:record.version,archived:!!record.archived},history})
 })
}
