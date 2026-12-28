import {randomUUID} from 'node:crypto'
import {catalog,canSee,isClosed} from '../shared/catalog.js'
import {ensure,now,day} from './db.js'
import {term,pageBounds} from './access.js'
import {appList,allowedRecords,decodeRecord} from './extensions.js'
import {balanceFor} from './flows.js'

export function appAuditSchema(db,exec){
 exec(`CREATE TABLE IF NOT EXISTS app_events(
  id TEXT PRIMARY KEY,app TEXT NOT NULL,target TEXT NOT NULL,action TEXT NOT NULL,
  actor TEXT NOT NULL,createdAt TEXT NOT NULL,version INTEGER NOT NULL,changed TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS app_events_record ON app_events(target,app);
 CREATE TRIGGER IF NOT EXISTS keep_app_event_u BEFORE UPDATE ON app_events BEGIN SELECT RAISE(ABORT,'业务历史不可改写');END;
 CREATE TRIGGER IF NOT EXISTS keep_app_event_d BEFORE DELETE ON app_events BEGIN SELECT RAISE(ABORT,'业务历史不可删除');END;
 CREATE TRIGGER IF NOT EXISTS keep_app_event_i BEFORE INSERT ON app_events WHEN EXISTS(SELECT 1 FROM app_events WHERE id=NEW.id) BEGIN SELECT RAISE(ABORT,'业务历史不可替换');END;`)
}
export function appEvent(db,user,app,target,version,action,changed=[]){
 db.put('app_events',{id:randomUUID(),app,target,version,action,actor:user.name,createdAt:now(),changed:JSON.stringify(changed)})
}
export function eventHistory(db,app,id){
 return db.all('SELECT action,actor,createdAt,version,changed FROM app_events WHERE target=? AND app=? ORDER BY rowid DESC LIMIT 100',id,app).map(x=>({...x,changed:JSON.parse(x.changed)}))
}
export function recordEvent(db,user,def,row,prior){
 const old=prior&&decodeRecord(prior)
 const current=decodeRecord(row)
 const changed=old?[['title',def.title],['due','日期'],['status','状态'],['detail','办理说明'],['reply','回复'],...def.extra].filter(([key])=>current[key]!==old[key]).map(([key,label])=>key==='status'?old.status+' → '+current.status:label):[]
 appEvent(db,user,def.id,row.id,row.version,old?'更新记录':'新建记录',changed)
}
export function appSummary(db,user,custom,today){
 const {where,args}=allowedRecords(db,user,custom)
 const groups=db.all('SELECT app,status,COUNT(*) AS n,SUM(CASE WHEN length(due)>0 AND due<? THEN 1 ELSE 0 END) AS overdue FROM extensions'+where+' GROUP BY app,status',today,...args)
 const result=Object.create(null)
 for(const g of groups){
  const stats=result[g.app]??={count:0,open:0,overdue:0}
  stats.count+=g.n
  if(!isClosed({customApps:custom},g)){
    stats.open+=g.n
    stats.overdue+=g.overdue
  }
 }
 return result
}
export function appRecords(db,user,q){
 const app=term(q.app,100),search=term(q.q),status=term(q.status,48)
 const custom=appList(db,user)
 const def=catalog.concat(custom).find(x=>x.id===app&&canSee(x,user.role))
 ensure(def,'应用已不可用',404)
 const {where,args}=allowedRecords(db,user,custom,{app,status})
 const {offset,page,limit}=pageBounds(q,500)
 const period=term(q.due)
 const employeeId=term(q.employeeId)
 const conditions=['1']
 const today=now().slice(0,10)
 if(period){
   ensure(['逾期','本周','未完结','已完结'].includes(period),'日期筛选无效')
   const closed=def.stages.filter(status=>isClosed({customApps:custom},{app,status}))
   conditions.push('x.status '+(period==='已完结'?'':'NOT ')+'IN (SELECT value FROM json_each(?))')
   args.push(JSON.stringify(closed))
   if(period==='逾期'){conditions.push('x.due<?');args.push(today)}
   if(period==='本周'){conditions.push('x.due BETWEEN ? AND ?');args.push(today,day(today,6))}
 }
 if(employeeId){conditions.push('x.employeeId=?');args.push(employeeId)}
 if(search){
  conditions.push("instr(lower(e.code||' '||e.name||' '||e.department||' '||x.title||' '||x.status||' '||x.due||' '||x.payload),lower(?))>0")
  args.push(search)
 }
 const sql=' FROM (SELECT rowid AS seq,* FROM extensions'+where+') x JOIN employees e ON e.id=x.employeeId WHERE '+conditions.join(' AND ')
 const total=db.one('SELECT COUNT(*) AS n'+sql,...args).n
 const rows=db.all('SELECT x.*'+sql+' ORDER BY x.updated DESC,x.seq DESC LIMIT ? OFFSET ?',...args,limit,offset)
 const items=rows.map(({seq,...row})=>({...decodeRecord(row),...(app==='leave'?balanceFor(db,row):{})}))
 return {total,items,page,pageSize:limit}
}
