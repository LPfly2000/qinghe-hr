import { createHash } from 'node:crypto'
import { ensure,now } from './db.js'
import { defaultRoutes, routeNames, workTypes } from '../shared/workflow.js'
import { approvalUnits,findRule,ruleText,shadowedBy } from '../shared/approvalRules.js'

export function approvalRulesSchema(db,exec){
 exec(`CREATE TABLE IF NOT EXISTS approval_history(
  version INTEGER PRIMARY KEY, actor TEXT NOT NULL, changedAt TEXT NOT NULL, spec TEXT NOT NULL);
 CREATE TRIGGER IF NOT EXISTS approval_append_only BEFORE UPDATE ON approval_history
   BEGIN SELECT RAISE(ABORT,'审批配置只能追加版本'); END;
 CREATE TRIGGER IF NOT EXISTS approval_no_delete BEFORE DELETE ON approval_history
   BEGIN SELECT RAISE(ABORT,'审批配置不可删除'); END;
 CREATE TRIGGER IF NOT EXISTS approval_no_reuse BEFORE INSERT ON approval_history
   WHEN EXISTS(SELECT 1 FROM approval_history WHERE version=NEW.version)
   BEGIN SELECT RAISE(ABORT,'审批配置版本已存在'); END;`)
 if(!db.all('PRAGMA table_info(request_flow)').some(x=>x.name==='routeNote'))exec('ALTER TABLE request_flow ADD COLUMN routeNote TEXT')
 if(db.one('SELECT 1 FROM approval_history LIMIT 1'))return
 const old=db.byId('business_settings','company')
 saveVersion(db,old ? JSON.parse(old.value) : {},old?.version || 0,old?.actor || '系统默认',old?.updatedAt)
}

export function saveVersion(db,config,version,actor,stamp=now()){
 const labels={}
 const list=config.rules||[]
 for(const rule of list) if(rule.departmentId)
    labels[rule.departmentId]=db.byId('departments',rule.departmentId)?.name||''
 const spec=JSON.stringify({routes:{...defaultRoutes,...config.routes},rules:list,labels})
 db.run('INSERT INTO approval_history VALUES(?,?,?,?)',version,actor,stamp,spec)
}
export function history(db,user){
 ensure(user.role==='admin','仅限管理员查看审批配置',403)
 return {items:db.all('SELECT * FROM approval_history ORDER BY version DESC LIMIT 40')
    .map(({spec,...item})=>({...item,...JSON.parse(spec)}))}
}
export function validateRules(db,input){
 ensure(Array.isArray(input)&&input.length<=24,'最多设置 24 条条件审批规则')
 const rules=input.map((row,i)=>{
  const label='条件 '+(i+1)+' · '
  ensure(row&&typeof row==='object'&&Object.keys(row).every(k=>['type','departmentId','minimum','route'].includes(k)),label+'规则字段无效')
  const {type,departmentId,minimum,route}=row
  ensure(typeof type==='string'&&Object.hasOwn(defaultRoutes,type),label+'事项无效')
  ensure(typeof departmentId==='string'&&(!departmentId||db.byId('departments',departmentId)),label+'请检查部门')
  ensure(typeof route==='string'&&Object.hasOwn(routeNames,route)&&(workTypes.includes(type)||route!=='either'),label+'审批路径无效')
  ensure(typeof minimum==='number'&&Number.isFinite(minimum)&&minimum>=0,label+'请核对时长')
  if(type==='请假')ensure(Number.isInteger(minimum*2)&&minimum<=366,label+'请假天数按半天递增，最多 366 天')
  else if(type==='加班')ensure(minimum<=24&&Math.round(minimum*100)/100===minimum,label+'加班最多 24 小时，最多两位小数')
  else ensure(!minimum,label+'只有请假和加班可以设置时长')
  ensure(departmentId||minimum>0,label+'请指定部门或时长。适用于全公司的通用规则请在审批路径中设置')
  return {type,departmentId,minimum,route}
 })
 for(let i=1;i<rules.length;i++){
  const at=shadowedBy(rules,i)
  ensure(at<0,'条件 '+(i+1)+' 已被第 '+(at+1)+' 条完全覆盖，请调整顺序或门槛')
 }
 return rules
}
export function routing(db,config,e,type,value=0) {
 const dept=db.one('SELECT id FROM departments WHERE name=?',e.department)?.id
 const index=findRule(config.rules,type,dept,value)
 const match=config.rules[index]
 const route=match?.route||config.routes[type]
 const note='第 '+config.version+' 版 · '+(match?'条件 '+(index+1)+' · '+ruleText(match,e.department):type+'默认路径 · '+routeNames[route])
 // The token is for stale-form detection only. The server chooses the route on every submission.
 const routeToken=createHash('sha256').update(JSON.stringify([e.id,type,dept,config.version,value,index,route])).digest('hex')
 return {route,routeToken,routeNote:note,matched:index>=0}
}
export function trialAmount(params){
 const type=params.type
 if(!Object.hasOwn(approvalUnits,type)||!params.amount)return 0
 ensure(typeof params.amount==='string'&&/^\d{1,3}(\.\d{1,2})?$/.test(params.amount),'审批试算时长无效')
 const value=Number(params.amount)
 ensure(type==='请假'?Number.isInteger(2*value)&&value<=366:value<=24,'请核对审批试算时长')
 return value
}
