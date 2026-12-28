import {randomUUID} from 'node:crypto'
import {ensure,now,day} from './db.js'
import {term,pageBounds,visibleEmployee} from './access.js'
import {notice} from './flows.js'
import {journeys,isJourney,isFinished} from '../shared/lifecycle.js'

export function lifecycleSchema(db,exec){
 exec(`CREATE TABLE IF NOT EXISTS task_plans(
 id TEXT PRIMARY KEY,employeeId TEXT NOT NULL REFERENCES employees(id),app TEXT NOT NULL,origin TEXT NOT NULL,
 anchor TEXT NOT NULL,sourceId TEXT,createdAt TEXT NOT NULL);
 CREATE UNIQUE INDEX IF NOT EXISTS task_plan_source ON task_plans(sourceId) WHERE sourceId IS NOT NULL;
 CREATE INDEX IF NOT EXISTS task_plans_person ON task_plans(employeeId,app);
 CREATE TABLE IF NOT EXISTS task_assignments(
 id TEXT PRIMARY KEY REFERENCES extensions(id),planId TEXT REFERENCES task_plans(id),
 ownerId TEXT REFERENCES employees(id),submittedBy TEXT REFERENCES employees(id),assignment TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS task_owner ON task_assignments(ownerId);
 CREATE INDEX IF NOT EXISTS tasks_by_plan ON task_assignments(planId);
 CREATE TABLE IF NOT EXISTS task_events(
 id TEXT PRIMARY KEY,taskId TEXT NOT NULL REFERENCES extensions(id),action TEXT NOT NULL,note TEXT NOT NULL,
 actor TEXT NOT NULL,actorId TEXT,createdAt TEXT NOT NULL,version INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS task_history ON task_events(taskId,createdAt);
 CREATE UNIQUE INDEX IF NOT EXISTS task_daily_nudge ON task_events(taskId,substr(createdAt,1,10)) WHERE action='催办';
 CREATE TRIGGER IF NOT EXISTS protect_task_events_u BEFORE UPDATE ON task_events BEGIN SELECT RAISE(ABORT,'任务历史不可更改');END;
 CREATE TRIGGER IF NOT EXISTS protect_task_events_d BEFORE DELETE ON task_events BEGIN SELECT RAISE(ABORT,'任务历史不可更改');END;
 CREATE TRIGGER IF NOT EXISTS protect_task_events_i BEFORE INSERT ON task_events WHEN EXISTS(SELECT 1 FROM task_events WHERE id=NEW.id) BEGIN SELECT RAISE(ABORT,'任务历史不可替换');END;
 CREATE TABLE IF NOT EXISTS task_templates(id TEXT PRIMARY KEY,tasks TEXT NOT NULL,version INTEGER NOT NULL,updatedAt TEXT NOT NULL);`)
}
const today=()=>now().slice(0,10)
const note=(value,n=800)=>{
 const s=term(value,n)
 ensure(s,'请补充办理说明')
 return s
}
function checkDate(s){
 ensure(typeof s==='string'&&/^(19|20|21)\d\d-\d\d-\d\d$/.test(s)&&Number.isFinite(Date.parse(s))&&day(s,0)===s,'请核对日期')
 return s
}
const admin=user=>ensure(user.role==='admin','仅管理员可办理',403)
function template(db,key){
 ensure(isJourney(key),'任务类型无效')
 const own=db.byId('task_templates',key)
 return {tasks:own?JSON.parse(own.tasks):journeys[key].tasks,version:own?.version||0}
}
function checkTemplate(tasks){
 ensure(Array.isArray(tasks)&&tasks.length&&tasks.length<=15,'清单需包含 1 至 15 项任务')
 const names=new Set()
 return tasks.map(item=>{
  ensure(Array.isArray(item)&&(item.length===4||item.length===5),'任务内容有误')
  const [raw,description,offset,role]=item,title=note(raw,80)
  ensure(!names.has(title),'清单内任务名称不能重复')
  names.add(title)
  ensure(Number.isInteger(offset)&&Math.abs(offset)<=365,'日期偏移必须是 −365 至 365 的整数')
  ensure(['人事','部门'].includes(role),'请指定人事或部门负责人')
  ensure(item[4]===undefined||item[4]===''||item[4]==='asset','无效关联事项')
  return [title,note(description,500),offset,role,item[4]||'']
 })
}
function updateTemplate(db,user,row){
 admin(user)
 const v=template(db,row.app)
 ensure(row.version===v.version,'模板已变化，请重新打开核对',409)
 const tasks=checkTemplate(row.tasks)
 db.put('task_templates',{id:row.app,version:v.version+1,tasks:JSON.stringify(tasks),updatedAt:now()})
 db.log(user.username,'调整办事清单',journeys[row.app].label+' · 第 '+(v.version+1)+' 版，共 '+tasks.length+' 项')
 return {version:v.version+1}
}
const activeQuery=`SELECT e.id,e.name,e.code,e.department,a.role FROM employees e JOIN accounts a ON e.id=a.employeeId WHERE a.disabled=0 AND e.status<>'离职' AND e.hireDate<=?`
function members(db){
 return db.all(activeQuery+' ORDER BY e.code',today())
}
function managers(available,e){
 return available.filter(x=>x.id!==e.id&&(x.role==='admin'||(x.role==='manager'&&x.department===e.department)))
}
function canManage(user,e){
 return user.employeeId!==e.id&&(user.role==='admin'||(user.role==='manager'&&user.department===e.department))
}
function recipient(available,e,role){
 const all=managers(available,e)
 const hr=all.find(x=>x.role==='admin')
 const leader=all.find(x=>x.role==='manager'&&x.id===e.supervisorId)||all.find(x=>x.role==='manager')
 return (role==='部门'?leader||hr:hr)?.id||null
}
function event(db,user,row,action,memo){
 db.put('task_events',{id:randomUUID(),taskId:row.id,actorId:user.employeeId||null,actor:user.name,createdAt:now(),action,note:memo,version:row.version})
 db.log(user.username,'任务 · '+action,journeys[row.app].label+' · '+row.id)
}
function alert(db,id,row,action){
 if(!id)return
 notice(db,id,'lifecycle',row.id,journeys[row.app].label+' · '+action,row.title+' · 截止 '+row.due)
}
function link(db,user,row,plan,role,available,e,gate=''){
 const ownerId=recipient(available,e,role)
 db.put('task_assignments',{id:row.id,planId:plan.id,ownerId,assignment:role,gate})
 const assignee=available.find(x=>x.id===ownerId)
 event(db,user,row,'建立任务',plan.origin+' · '+(assignee?.name||'待分派')+' · 截止 '+row.due)
 alert(db,ownerId,row,'待办理')
 if(e.status!=='离职'&&e.id!==ownerId&&e.id!==user.employeeId)alert(db,e.id,row,'新增任务')
}
function create(db,user,e,app,anchor,origin,tasks,sourceId=null,existing=null){
 checkDate(anchor)
 ensure(isJourney(app),'任务类型无效')
 if(sourceId&&db.one('SELECT 1 FROM task_plans WHERE sourceId=?',sourceId))return {count:0}
 const available=members(db)
 const plan={id:randomUUID(),employeeId:e.id,app,anchor,origin,createdAt:now(),sourceId}
 db.put('task_plans',plan)
 const ids=[]
 for(const [index,[title,detail,offset,role,gate]]of tasks.entries()){
  const row=existing?.[index]||{id:randomUUID(),employeeId:e.id,app,title,due:checkDate(day(anchor,offset)),status:journeys[app].start,payload:JSON.stringify({detail}),version:1,updated:now()}
  if(!existing)db.put('extensions',row)
  link(db,user,row,plan,role,available,e,gate)
  ids.push(row.id)
 }
 return {count:ids.length,ids}
}
// Existing recruitment always creates its three hand-off items in the same transaction.
// Link the exact created IDs. Never double-write when enabling the new workflow.
export function attachHire(db,user,e,candidateId,created){
 const tasks=created.map((row,i)=>[row.title,'',0,i===0?'人事':'部门'])
 create(db,user,e,'onboard',e.hireDate,'录用建档',tasks,'hire:'+candidateId,created)
}
export function manualOnboard(db,user,e){
 ensure(e.status!=='离职','离职人员不可开始入职清单')
 return create(db,user,e,'onboard',e.hireDate,'手工建档',template(db,'onboard').tasks)
}
export function planExit(db,user,e,date,requestId){
 const source=requestId?'exit:'+requestId:null
 if(source&&db.one('SELECT 1 FROM task_plans WHERE sourceId=?',source))return
 const handover=db.one(`SELECT p.id FROM task_plans p JOIN task_assignments a ON p.id=a.planId JOIN extensions x ON x.id=a.id
 WHERE p.app='handover' AND p.employeeId=? AND p.anchor=? AND p.sourceId IS NULL AND x.status<>'已取消' LIMIT 1`,e.id,date)
 if(handover){
   if(source)db.run('UPDATE task_plans SET sourceId=? WHERE id=?',source,handover.id)
   return
 }
 const tasks=template(db,'handover').tasks
 create(db,user,e,'handover',date,source?'离职审批':'离职生效',tasks,source)
}
export function revokeExit(db,user,requestId,reason){
 const rows=db.all(`SELECT x.* FROM extensions x JOIN task_assignments a ON x.id=a.id JOIN task_plans p ON p.id=a.planId WHERE p.sourceId=? AND x.status NOT IN ('已结清','已取消')`,'exit:'+requestId)
 for(const row of rows)cancelTask(db,user,row,reason)
}
function cancelTask(db,user,row,reason){
 const meta=db.byId('task_assignments',row.id)
 db.run("UPDATE extensions SET status='已取消',version=version+1,updated=? WHERE id=?",now(),row.id)
 row.version++
 event(db,user,row,'取消任务',reason)
 alert(db,meta?.ownerId,row,'已取消')
}
// The departing person's session is disabled separately. Never hold it open because another
// participant still has work to do. Keep completed reports intact and transfer pending work.
export function departTasks(db,user,e,date,requestId){
 planExit(db,user,e,date,requestId)
 for(const row of db.all("SELECT * FROM extensions WHERE employeeId=? AND app IN ('onboard','trial') AND status NOT IN ('已完成','已取消')",e.id)){
  cancelTask(db,user,row,'离职生效')
 }
 transferOwner(db,user,e.id,'负责人离职')
}
export function transferOwner(db,user,id,reason){
 const affected=db.all(`SELECT x.* FROM extensions x JOIN task_assignments a ON a.id=x.id WHERE a.ownerId=? AND x.status NOT IN ('已完成','已结清','已取消')`,id)
 if(!affected.length)return
 const all=members(db).filter(x=>x.id!==id)
 for(const row of affected){
  const subject=db.byId('employees',row.employeeId)
  const next=recipient(all,subject,'部门')||recipient(all,subject,'人事')
  db.run('UPDATE task_assignments SET ownerId=? WHERE id=?',next,row.id)
  db.run('UPDATE extensions SET version=version+1,updated=? WHERE id=?',now(),row.id)
  row.version++
  event(db,user,row,'转派',reason+' · '+(all.find(x=>x.id===next)?.name||'待重新分派'))
  alert(db,next,row,'需要接手')
 }
}
// A former supervisor should not retain task access merely through a previous automatic
// assignment. Explicit handoffs can be re-established in the new reporting structure.
export function realignTasks(db,user,e,old){
 if(!old||e.status==='离职')return
 realignDates(db,user,e,old)
 if(e.department===old.department)return
 transferOwner(db,user,e.id,'负责人调岗')
 const owned=db.all(`SELECT x.* FROM extensions x JOIN task_assignments a ON a.id=x.id JOIN employees o ON o.id=a.ownerId
 JOIN accounts z ON z.employeeId=o.id WHERE x.employeeId=? AND o.department<>? AND z.role<>'admin' AND x.status NOT IN ('已完成','已结清','已取消')`,e.id,e.department)
 if(!owned.length)return
 const all=members(db)
 for(const row of owned){
  const next=recipient(all,e,'部门')
  db.run('UPDATE task_assignments SET ownerId=? WHERE id=?',next,row.id)
  db.run('UPDATE extensions SET version=version+1,updated=? WHERE id=?',now(),row.id)
  row.version++
  event(db,user,row,'转派','员工调岗 · '+(all.find(x=>x.id===next)?.name||'待重新分派'))
  alert(db,next,row,'需要接手')
 }
}
function launch(db,user,b){
 ensure(isJourney(b.app),'请选择任务清单')
 const e=visibleEmployee(db,user,b.employeeId)
 ensure(canManage(user,e),'不能为本人或不可见员工建立清单',403)
 ensure(e.version===b.employeeVersion,'档案已变更，请重新打开',409)
 const app=b.app
 ensure(e.status!=='离职'||app==='handover','离职人员不可发起此类任务')
 ensure(app!=='trial'||e.status==='试用','仅试用员工可办理试用任务')
 const anchor=checkDate(b.anchor)
 ensure(anchor>=e.hireDate,'办理日期不得早于入职日期')
 const t=template(db,app)
 ensure(b.version===t.version,'任务清单配置已变更，请重新打开',409)
 const tasks=checkTemplate(b.tasks)
 ensure(!db.one(`SELECT x.id FROM extensions x JOIN task_assignments a ON a.id=x.id JOIN task_plans p ON a.planId=p.id
 WHERE x.app=? AND x.employeeId=? AND p.anchor=? AND x.status<>'已取消'`,app,e.id,anchor),'该员工此日已有清单，请先检查原任务',409)
 return create(db,user,e,app,anchor,'发起清单',tasks)
}
const join=` FROM extensions x JOIN employees e ON x.employeeId=e.id
 LEFT JOIN task_assignments a ON x.id=a.id LEFT JOIN task_plans p ON p.id=a.planId
 LEFT JOIN employees o ON a.ownerId=o.id `
const project=`SELECT x.id,x.app,x.employeeId,x.title,x.due,x.status,x.version,x.updated,
 e.name,e.code,e.department,e.status AS employment,
 a.ownerId,a.submittedBy,a.assignment,a.gate,p.origin,p.anchor,p.id AS planId,o.name AS owner,o.code AS ownerCode`
function scopeFor(user){
 if(user.role==='admin')return {where:'1',args:[]}
 if(user.role==='manager')return {where:'(e.department=? OR a.ownerId=?)',args:[user.department,user.employeeId]}
 return {where:'(x.employeeId=? OR a.ownerId=?)',args:[user.employeeId,user.employeeId]}
}
function options(user,r){
 const mine=user.employeeId===r.employeeId
 const owner=user.employeeId===r.ownerId
 const verify=canManage(user,{id:r.employeeId,department:r.department})
 if(isFinished(r))return []
 const items=[]
 if(!r.submittedBy&&(mine||owner))items.push('提交交接')
 if(verify){
  if(r.submittedBy&&r.submittedBy!==user.employeeId){
   items.push('验收通过','退回补充')
  }
  if(!r.submittedBy)items.push('线下核验')
  if(r.ownerId&&r.ownerId!==user.employeeId)items.push('催办')
  items.push('转派','调整期限','取消任务')
 }
 return items
}
function one(db,user,id,full=true){
 const {where,args}=scopeFor(user)
 const r=db.one(project+',x.payload'+join+" WHERE x.id=? AND x.app IN ('onboard','trial','handover') AND "+where,term(id,80),...args)
 ensure(r,'任务不可用或已转交给其他人员',404)
 r.detail=JSON.parse(r.payload).detail||''
 delete r.payload
 r.actions=options(user,r)
 if(!full)return r
 if(r.gate==='asset')r.assetCount=db.one("SELECT count(*) n FROM extensions WHERE app='asset' AND status='领用中' AND employeeId=?",r.employeeId).n
 r.events=db.all('SELECT action,note,createdAt,actor,version FROM task_events WHERE taskId=? ORDER BY rowid DESC LIMIT 100',r.id)
 r.owners=r.actions.includes('转派')?members(db).filter(p=>p.id!==r.employeeId&&(user.role==='admin'||p.department===user.department)):[]
 return r
}
export function lifecycleList(db,user,q){
 const app=term(q.app,20),search=term(q.q),filter=term(q.filter,16),employeeId=term(q.employeeId,80)
 ensure(!app||isJourney(app),'清单无效')
 const {where,args}=scopeFor(user)
 const todayStr=today()
 const parts=[where,"x.app IN ('onboard','trial','handover')"]
 if(employeeId){parts.push('x.employeeId=?');args.push(employeeId)}
 if(app){parts.push('x.app=?');args.push(app)}
 if(search){parts.push("instr(lower(e.name||' '||e.code||' '||x.title||' '||e.department||' '||COALESCE(o.name,'')||' '||COALESCE(o.code,'')),lower(?))>0");args.push(search)}
 const open="x.status NOT IN ('已完成','已结清','已取消')"
 const filters={
  '全部':['1'],'待办':[open],'逾期':[open+' AND x.due<?',todayStr],
  '待验收':[open+' AND a.submittedBy IS NOT NULL'],
  '我负责':[open+' AND a.ownerId=?',user.employeeId],
  '与我有关':['(x.employeeId=? OR a.ownerId=?)',user.employeeId,user.employeeId],
  '待分派':[open+' AND a.ownerId IS NULL'],
  '已完成':["x.status IN ('已完成','已结清')"],'已取消':["x.status='已取消'"]
 }
 const key=filter||'全部'
 ensure(Object.hasOwn(filters,key),'筛选条件无效')
 const whereAll=' WHERE '+parts.join(' AND ')
 const w=whereAll+' AND '+filters[key][0],bind=[...args,...filters[key].slice(1)]
 const summary=db.one('SELECT COUNT(*) AS total,COUNT(*) FILTER(WHERE '+open+') AS todo,COUNT(*) FILTER(WHERE '+open+' AND x.due<?) AS overdue,COUNT(*) FILTER(WHERE '+open+' AND a.submittedBy IS NOT NULL) AS review,COUNT(*) FILTER(WHERE '+open+' AND a.ownerId=?) AS assigned,COUNT(*) FILTER(WHERE '+open+' AND a.ownerId IS NULL) AS unassigned'+join+whereAll,todayStr,user.employeeId,...args)
 const {offset,page,limit}=pageBounds(q,500)
 const total=db.one('SELECT COUNT(*) AS n'+join+w,...bind).n
 const items=db.all(project+join+w+' ORDER BY ('+open+') DESC,x.due,x.rowid DESC LIMIT ? OFFSET ?',...bind,limit,offset)
 return {summary,items,total,page,pageSize:limit,revision:db.revision()}
}
function act(db,user,b){
 const r=one(db,user,b.id,false)
 ensure(b.version===r.version,'任务已变化，请关闭后重新打开',409)
 const action=b.action
 ensure(r.actions.includes(action),'没有权限或当前不能进行此操作',403)
 const old=[r.employeeId,r.ownerId]
 const rule=journeys[r.app]
 let memo=action==='催办'?'请核对并处理':note(b.note)
 const subject=db.byId('employees',r.employeeId)
 const all=members(db)
 const recipients=new Set(old)
 const relevant=managers(all,subject)
 if(action==='催办'){
   ensure(!db.one("SELECT 1 FROM task_events WHERE taskId=? AND action='催办' AND createdAt>=?",r.id,today()),'今天已提醒负责人，请勿重复发送',409)
   alert(db,r.ownerId,r,'催办')
   event(db,user,r,action,memo)
   return {id:r.id}
 }
 if(action==='转派'){
   const target=all.find(x=>x.id===b.ownerId)
   ensure(target&&target.id!==subject.id&&target.id!==r.ownerId&&(user.role==='admin'||target.department===user.department),'请指定其他可用接手人')
   memo=(r.owner||'待分派')+' → '+target.name+' · '+memo
   r.ownerId=target.id
   recipients.add(target.id)
 }else if(action==='调整期限'){
   const due=checkDate(b.due)
   ensure(due!==r.due,'请调整截止日期')
   memo=r.due+' → '+due+' · '+memo
   r.due=due
 }else if(action==='提交交接'){
   const reviewers=relevant.filter(a=>a.id!==user.employeeId)
   ensure(reviewers.length,'没有可回避本人的验收人。请联系其他管理员或部门主管办理。',409)
   for(const a of reviewers)recipients.add(a.id)
   r.submittedBy=user.employeeId
   r.status=rule.review
 }else if(action==='验收通过'||action==='线下核验'){
   if(r.gate==='asset'){
     const count=db.one("SELECT COUNT(*) n FROM extensions WHERE employeeId=? AND app='asset' AND status='领用中'",r.employeeId).n
     ensure(!count,'仍有 '+count+' 项领用中资产。请先联系管理员核对资产领用台账',409)
   }
   r.status=rule.done
 }else if(action==='退回补充'){
   recipients.add(r.submittedBy)
   r.submittedBy=null
   r.status=rule.start
 }else if(action==='取消任务')r.status='已取消'
 db.put('task_assignments',{id:r.id,planId:r.planId,ownerId:r.ownerId,submittedBy:r.submittedBy,assignment:r.assignment||'人事'})
 db.run('UPDATE extensions SET status=?,due=?,version=version+1,updated=? WHERE id=?',r.status,r.due,now(),r.id)
 r.version++
 event(db,user,r,action,memo)
 for(const id of recipients)if(id&&id!==user.employeeId)alert(db,id,r,action)
 return {id:r.id,status:r.status,version:r.version}
}
// Once a task is assigned, the old free-form editor cannot bypass the receiving workflow.
// A legacy manager can still attest to an offline completion on the original onboarding checklist.
export function handleTracked(db,user,b){
 if(!b.id||!isJourney(b.app)||!db.byId('task_assignments',term(b.id,80)))return null
 const r=one(db,user,b.id,false)
 ensure(b.version===r.version,'任务已变化，请重新打开',409)
 ensure(r.app==='onboard'&&r.app===b.app&&r.employeeId===b.employeeId&&b.status==='已完成'&&b.title===r.title&&b.due===r.due&&r.detail===b.detail,'请到任务详情办理交接、验收或转派',409)
 return act(db,user,{...b,action:'线下核验',note:'原版入职清单确认完成'})
}
export function employeeTasks(db,user,id){
 const {summary,items}=lifecycleList(db,user,{employeeId:id,pageSize:'8',filter:'待办'})
 return {summary,items}
}
export function mountLifecycle(app,db,auth){
 app.get('/api/lifecycle',auth,(req,res)=>res.json(lifecycleList(db,req.user,req.query)))
 app.get('/api/lifecycle/item',auth,(req,res)=>res.json(one(db,req.user,req.query.id)))
 app.get('/api/lifecycle/template',auth,(req,res)=>{
   ensure(req.user.role!=='staff','仅管理人员可读取清单模板',403)
   res.json(template(db,req.query.app))
 })
 for(const [path,fn]of Object.entries({launch,template:updateTemplate,act})){
  app.post('/api/lifecycle/'+path,auth,(req,res)=>res.json({ok:true,...db.transaction(()=>fn(db,req.user,req.body))}))
 }
}

// If a pending leaver receives equipment after sign-off, the previous attestation is
// retained in history. The outstanding handover must be verified again.
export function reopenAssetHandover(db,user,employeeId){
 const rows=db.all(`SELECT x.id,x.title,x.due,x.app,x.version,a.ownerId
   FROM task_assignments a JOIN extensions x ON x.id=a.id JOIN task_plans p ON p.id=a.planId
   WHERE x.employeeId=? AND x.app='handover' AND a.gate='asset' AND p.anchor>=? AND x.status='已结清'`,employeeId,today())
 for(const row of rows){
  db.run("UPDATE extensions SET status='待交接',version=version+1,updated=? WHERE id=?",now(),row.id)
  db.run("UPDATE task_assignments SET submittedBy=NULL WHERE id=?",row.id)
  row.version++
  event(db,user,row,'重新核验','已验收后又登记了领用中资产，请再次核实归还情况')
  for(const target of new Set([row.ownerId,employeeId]))alert(db,target,row,'资产需重新核验')
 }
}

// Preserve the task's own offset, including a manually revised deadline. Completed
// task dates and evidence remain unchanged. Only plans tied to the prior anchor move.
function realignDates(db,user,e,old){
 for(const [app,field] of [['onboard','hireDate'],['trial','probationEnd']]){
   const from=old[field],to=e[field]
   if(!from||from===to)continue
   const plans=db.all('SELECT id FROM task_plans WHERE employeeId=? AND app=? AND anchor=?',e.id,app,from)
   for(const plan of plans){
     const pending=db.all(`SELECT x.*,a.ownerId FROM task_assignments a JOIN extensions x ON x.id=a.id
      WHERE a.planId=? AND x.status NOT IN ('已完成','已取消')`,plan.id)
     if(!pending.length)continue
     ensure(to,'仍有相关任务，请先处理或取消任务后再清除日期',409)
     const delta=(Date.parse(to)-Date.parse(from))/86400000
     db.run('UPDATE task_plans SET anchor=? WHERE id=?',to,plan.id)
     for(const row of pending){
       const original=row.due
       row.due=checkDate(day(row.due,delta))
       db.run('UPDATE extensions SET due=?,version=version+1,updated=? WHERE id=?',row.due,now(),row.id)
       row.version++
       event(db,user,row,'联动调整期限',(app==='onboard'?'入职日期':'试用到期日')+' '+from+' → '+to+'，任务期限 '+original+' → '+row.due)
       for(const id of new Set([e.id,row.ownerId]))if(id&&id!==user.employeeId)alert(db,id,row,'期限已调整')
     }
   }
 }
}
