import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from './fixture.mjs'
import {anniversary} from '../server/watches.js'
import {day} from '../server/db.js'
const base='assistants/rules'
const list=(user,agent,status=200,opts={})=>user('list/insights?'+new URLSearchParams({agent,pageSize:500,...opts}),undefined,status)
const history=(user,id,status=200)=>user(base+'/history?id='+id,undefined,status)
const preview=(user,rule,status=200)=>user(base+'/preview',{rule},status)
async function add(user,rule){
 const {preview:proof}=await preview(user,rule)
 return user(base,{rule,preview:proof})
}
const standard={name:'核对到期合同',source:'contractEnd',mode:'date',audience:'company',before:30,after:0}
test('自建提醒按查看人实时定界，调岗后移除旧证据，转部门的主管不沿用私人规则',async t=>{
 const f=await fixture(t),{a,m,s}=await f.roles()
 const rule=await add(a,standard)
 const key=rule.name
 const items=(await list(m,key)).items
 assert.ok((await list(a,key)).total>items.length&&items.length>0)
 assert.equal((await list(s,key)).total,0)
 await history(m,rule.id,404)
 await history(s,rule.id,404)
 assert.equal((await m(base)).rules.length,0)
 const privateRule=await add(m,{...standard,audience:'mine'})
 await list(a,privateRule.name,404)
 await list(s,privateRule.name,404)
 await m(base+'/pause',{id:rule.id,version:1},404)
 await preview(m,standard,403)
 const old=items[0]
 f.db.run("UPDATE employees SET department='财务部',version=version+1 WHERE code=?",old.code)
 assert.equal((await list(m,key)).total,items.length-1)
 await m('assistants/item?'+new URLSearchParams({agent:key,id:old.id}),undefined,409)
 f.db.run("UPDATE employees SET department='财务部',version=version+1 WHERE id='e11'")
 const lead=await f.login('manager')
 await list(lead,privateRule.name,404)
 await history(lead,privateRule.id,404)
 assert.equal((await list(lead,key)).items.some(x=>x.code===old.code),true)
})
test('启用前二次核对，禁止旧名单或被改写的配置，保留最近 40 次操作并保护版本',async t=>{
 const f=await fixture(t),{a}=await f.roles()
 const {preview:proof,examples}=await preview(a,standard)
 await a(base,{rule:{...standard,tip:'改变发布内容'},preview:proof},409)
 f.db.run("UPDATE employees SET contractEnd='',version=version+1 WHERE code=?",examples[0].code)
 await a(base,{rule:standard,preview:proof},409)
 let {id,name,version}=await add(a,standard)
 const item=(await list(a,name)).items[0]
 await a('assistants/mark',{id:item.id,version:item.version,agent:name,status:'已核实',note:'旧版标记'})
 assert.equal((await list(a,name)).summary.checked,1)
 await a(base+'/pause',{id,version:version+1},409)
 for(let i=0;i<21;i++){
  const stopped=await a(base+'/pause',{id,version})
  await list(a,name,404)
  await preview(a,{id,version,...standard},409)
  const active=await add(a,{id,version:stopped.version,...standard})
  version=active.version
 }
 assert.equal((await list(a,name)).summary.checked,0)
 const stored=(await history(a,id)).items
 assert.equal(stored.length,40)
 assert.equal(stored[0].version,43)
 assert.equal(stored.at(-1).version,4)
 assert.throws(()=>f.db.run('DELETE FROM watch_history'),/不可删除/)
 assert.throws(()=>f.db.run("UPDATE watch_history SET actor=''"),/不可改写/)
})
test('扩展日期字段缺失与到期互斥，权限收紧和归档立刻停用，不遗留旧记录数据',async t=>{
 const f=await fixture(t),{a,m,s}=await f.roles()
 const config={section:'职工服务',label:'复审日期',kind:'date',visibility:'self',required:false}
 const {id:fieldId}=await a('attributes/configure',config)
 const rule={...standard,source:'field',fieldId}
 const missing=await add(a,{...rule,mode:'empty',name:'未填复审日期'})
 const due=await add(a,rule)
 assert.equal((await list(m,missing.name)).total,1)
 assert.equal((await list(s,missing.name)).total,1)
 const version=(await a('attributes?employeeId=e12')).version
 await a('attributes/update',{employeeId:'e12',values:{[fieldId]:day(f.today,30)},version})
 assert.equal((await list(s,missing.name)).total,0)
 assert.equal((await list(m,due.name)).total,0)
 const [item]=(await list(s,due.name)).items
 assert.ok(item&&item.code==='QH0012')
 const path='assistants/item?'+new URLSearchParams({agent:due.name,id:item.id})
 assert.equal((await s(path)).row.employeeId,'e12')
 await a('attributes/configure',{...config,id:fieldId,version:1,visibility:'hr'})
 await s(path,undefined,404)
 await list(a,due.name,404)
 await preview(a,rule,400)
 assert.ok((await a(base)).rules.every(r=>r.blocked))
 const personal=await add(a,{...rule,audience:'mine'})
 assert.equal((await list(a,personal.name)).total,1)
 await a('attributes/archive',{id:fieldId,archived:true,version:2})
 await list(a,personal.name,404)
 assert.ok(!(await s(base)).fields.some(x=>x.id===fieldId))
})
test('自建应用未完结和指定阶段区分，归档不显示旧核查，私人应用不得对外发布',async t=>{
 const f=await fixture(t),{a,m,s}=await f.roles()
 const def={name:'工服需求',title:'工装需求',access:'service',stages:'待办理/已领用',extra:[]}
 const {id:appId}=await a('designer',def)
 await s('record',{employeeId:'e12',app:appId,appVersion:1,title:'保暖工作服',due:f.today})
 const rule={...standard,source:'record',appId}
 const active=await add(a,rule)
 const closed=await add(a,{...rule,name:'已领用工服',stage:'已领用'})
 assert.equal((await list(m,active.name)).total,0)
 assert.equal((await list(s,active.name)).total,1)
 const [row]=(await a('list/apps?app='+appId)).items
 await a('record',{...row,status:'已领用',appVersion:1})
 assert.equal((await list(s,active.name)).total,0)
 assert.equal((await list(s,closed.name)).total,1)
 await a('designer',{id:appId,version:1,archived:true})
 await list(s,active.name,404)
 await list(a,closed.name,404)
 await preview(a,{...rule,appId:'relation'},400)
})
test('规则限制按部门标识、岗位关键词、日期范围和人员状态组合，拒绝无效指定',async t=>{
 const f=await fixture(t),{a,m,s}=await f.roles()
 const rule={...standard,name:'Org A',unitId:'d2',audience:'leaders',position:'装配',status:'正式'}
 f.db.run("UPDATE employees SET contractEnd=? WHERE id='e12'",f.today)
 const {name}=await add(a,rule)
 assert.ok((await list(m,name)).items.some(x=>x.code==='QH0012'))
 await list(s,name,404)
 await preview(a,{...rule,name:'ＯｒＧ Ａ'},409)
 await preview(m,{...rule,audience:'mine'},403)
 for(const alt of [{source:'anniversary',mode:'empty'},{source:'probationEnd'},{after:-1},{before:181},{before:1.2},{source:'toString'},{other:'陌生键'},{status:'离职'},{audience:'user'},{unitId:'无'}])
  await preview(a,{...rule,name:'另一条',...alt},400)
})
test('入职周年从次年起，跨年和闰日的首尾日期都包含',()=>{
 assert.equal(anniversary('2025-02-12','2025-01-01','2025-03-21'),'')
 assert.equal(anniversary('2024-02-29','2025-02-28','2025-02-28'),'2025-02-28')
 assert.equal(anniversary('2024-02-29','2028-02-28','2028-02-28'),'')
 assert.equal(anniversary('2024-02-29','2028-02-29','2028-02-29'),'2028-02-29')
 assert.equal(anniversary('2025-01-01','2025-12-28','2026-01-01'),'2026-01-01')
})
