import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from './fixture.mjs'
import {day} from '../server/db.js'
import {purgeAssistantMarks} from '../server/assistants.js'
import {attendanceRows} from '../server/workspace.js'
import {now} from '../server/db.js'
import {availableAgents} from '../shared/agents.js'
const list=(call,agent,query={},status=200)=>call('list/insights?'+new URLSearchParams({agent,...query}),undefined,status)
const open=(call,agent,id,status=200)=>call('assistants/item?'+new URLSearchParams({agent,id}),undefined,status)
const mark=(client,agent,item,status,rest={},expected=200)=>client('assistants/mark',{id:item.id,version:item.version,agent,status,...rest},expected)
test('助手按页拉取，概览无需电话、工资、面试、考勤、绩效内容或申请理由，证据重新取权',async t=>{
 const f=await fixture(t)
 const {a,m,s}=await f.roles()
 const e=f.db.byId('employees','e1')
 f.db.run("UPDATE employees SET phone='18811112345' WHERE id=?",e.id)
 for(const client of [a,m,s]){
   const d=await client.page('智能助手')
   assert.ok(d.insights.length>=8)
   for(const name of ['records','requests','attendance','reviews','candidates','interviews','payroll','openings'])assert.equal(d[name].length,0)
   assert.equal(d.employees.some(x=>'salary'in x||'phone'in x),false)
   assert.equal(JSON.stringify(d).includes('18811112345'),false)
   if(client!==a){
     assert.equal(d.quality,null)
     assert.equal(d.insights.some(x=>x.name==='薪酬核对'),false)
     await list(client,'薪酬核对',{},404)
     await client('openings',undefined,403)
   }else assert.ok(d.quality.groups.length>0)
 }
 const agent='考勤核查'
 const a1=await list(a,agent,{pageSize:2})
 const a2=await list(a,agent,{pageSize:2,page:2})
 assert.equal(a1.items.length,2)
 assert.equal(new Set([...a1.items,...a2.items].map(x=>x.id)).size,4)
 assert.ok(a1.total>=4)
 const fromOutside=(await list(a,agent,{q:'QH0001'})).items[0]
 assert.ok(fromOutside&&!fromOutside.row)
 await open(m,agent,fromOutside.id,409)
 await open(s,agent,fromOutside.id,409)
 const own=await open(a,agent,fromOutside.id)
 assert.deepEqual(Object.keys(own.row).sort(),['date','employeeId'])
 await list(s,agent,{pageSize:'0'},400)
 await list(s,agent,{status:'错误'},400)
})
test('核实标记不写业务，不影响其他人，同一员工拒绝过时更新，证据变化再次出现',async t=>{
 const f=await fixture(t)
 const {a,m,s}=await f.roles()
 const agent='档案检查'
 const item=(await list(a,agent,{q:'QH0012'})).items[0]
 const prior=f.db.byId('employees','e12')
 await mark(a,agent,item,'已核实',{note:'个人跟进标记'})
 assert.deepEqual(prior,f.db.byId('employees','e12'))
 await mark(a,agent,item,'暂缓',{until:day(f.today,1)},409)
 const checked=(await list(a,agent,{status:'已核实',q:'个人跟进标记'})).items[0]
 assert.equal(checked.note,'个人跟进标记')
 assert.equal(checked.version,1)
 assert.equal((await list(a,agent,{q:'QH0012'})).total,0)
 await mark(m,agent,item,'已核实',{},404)
 const teamAgent='资质复审', personal=(await list(s,teamAgent)).items[0]
 await mark(s,teamAgent,personal,'已核实',{note:'仅本人看到'})
 assert.equal((await list(m,teamAgent,{status:'全部',q:'仅本人看到'})).total,0)
 assert.equal((await list(a,teamAgent,{status:'全部',q:'仅本人看到'})).total,0)
 assert.ok((await list(a,teamAgent)).items.some(x=>x.id===personal.id))
 f.db.run("UPDATE employees SET level='', version=version+1 WHERE id='e12'")
 const next=(await list(a,agent,{q:'QH0012'})).items[0]
 assert.notEqual(next.id,item.id)
 assert.equal(next.note,'')
 await open(a,agent,item.id,409)
 await mark(a,agent,checked,'待核实',{},409)
 assert.equal((await open(a,agent,next.id)).row.id,'e12')
})
test('暂缓、提前恢复、跨日再次提醒和个人备注清理',async t=>{
 const f=await fixture(t)
 const s=await f.login('staff')
 const agent='资质复审',item=(await list(s,agent)).items[0]
 for(const until of [f.today,'2099-02-30',day(f.today,91)])await mark(s,agent,item,'暂缓',{until},400)
 await mark(s,agent,item,'暂缓',{until:day(f.today,1),note:'等候原件'})
 assert.equal((await list(s,agent)).total,0)
 const next=(await list(s,agent,{status:'暂缓'})).items[0]
 await mark(s,agent,next,'待核实')
 const todo=(await list(s,agent)).items[0]
 assert.equal(todo.note,'')
 await mark(s,agent,todo,'暂缓',{until:day(f.today,2)})
 f.db.run('UPDATE assistant_marks SET untilDay=?',f.today)
 assert.equal((await list(s,agent)).items[0].status,'待核实')
 f.db.run('UPDATE assistant_marks SET updated=?',day(f.today,-181))
 purgeAssistantMarks(f.db)
 assert.equal(f.db.one('SELECT count(1) AS n FROM assistant_marks').n,0)
})
test('对照完整计算，考勤助手快筛不能遗漏迟到、早退、夜班和缺卡',async t=>{
 const f=await fixture(t)
 const {a,m,s}=await f.roles()
 for(const call of [a,m,s]){
   const d=await call.page('智能助手')
   const shifts=new Map(d.shifts.map(x=>[x.id,x]))
   const attendance=attendanceRows(f.db,d.user,now(),shifts,day(f.today,-29),day(f.today,1))
   const requests=(await call('state')).requests
   const expected=availableAgents(d).find(x=>x.name==='考勤核查').run({...d,attendance,requests})
   const page=await list(call,'考勤核查',{pageSize:'500'})
   assert.equal(page.total,expected.length)
   assert.deepEqual(page.items.map(x=>[x.title,x.evidence]),expected.slice(0,500).map(x=>[x.title,x.evidence]))
 }
})
test('自建应用提醒仅对获授权用户展示，归档后旧窗口无法继续读取或标记',async t=>{
 const f=await fixture(t)
 const {a,m,s}=await f.roles()
 await a('designer',{name:'内部执照',access:'private',title:'名称',stages:'待办/完结',extra:[],lead:3})
 const def=(await a.page('业务应用')).customApps.find(x=>x.name==='内部执照')
 await a('record',{app:def.id,title:'核查样本',employeeId:'e12',status:'待办',due:f.today})
 const agent='内部执照 · 跟进'
 const item=(await list(a,agent)).items[0]
 const r=await open(a,agent,item.id)
 assert.equal((await a('record?id='+r.row.id)).record.title,'核查样本')
 for(const client of [s,m])await list(client,agent,{},404)
 await a('designer',{id:def.id,version:def.version,archived:true})
 await list(a,agent,{},404)
 await mark(a,agent,item,'已核实',{},404)
})
