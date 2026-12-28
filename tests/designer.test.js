import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from './fixture.mjs'
const preset={name:'防护工装',title:'工装品类',access:'service',stages:'待处理/已发放',extra:[
 {label:'尺寸',type:'choice',options:['S','M','L']},
 {label:'金额',type:'money',required:false},
 {label:'件数',type:'count',required:true},
]}
const issue=(id,due)=>({employeeId:'e12',app:id,appVersion:1,title:'长袖衫',due,field0:'L',field2:1})
const history=(a,id,version)=>a('designer?'+new URLSearchParams({app:id,...(version?{version}:{})}))
test('自建应用单选、选填与数字字段名单，导出列表按人归属筛选，原值历史可用',async t=>{
 const f=await fixture(t),{a,m,s}=await f.roles()
 await a('designer',{...preset,extra:[{...preset.extra[0],options:['M','M']}]},400)
 await a('designer',{...preset,extra:[{...preset.extra[0],options:['M']}]},400)
 const {id}=await a('designer',preset)
 const r=issue(id,f.today)
 await s('record',{...r,field0:'其他'},400)
 await s('record',{...r,field2:0},400)
 await s('record',{...r,field1:'--'},400)
 await s('record',r)
 await s('record',{...r,field1:0})
 const list=await s('list/apps?app='+id+'&employeeId=e12')
 assert.equal(list.total,2)
 assert.equal(list.items[0].field1,0)
 assert.equal('field1'in list.items[1],false)
 assert.equal((await m('list/apps?app='+id)).total,0)
 await s('designer?app='+id,undefined,403)
 const h=await history(a,id)
 assert.equal(h.definition.extra[0][2],'text')
 assert.deepEqual(h.definition.fieldRules.field0.options,['S','M','L'])
 assert.equal(h.definition.fieldRules.field1.required,false)
 assert.equal(h.history[0].action,'创建应用')
})
test('应用版本追加字段与中间状态，拒绝重定义历史权限、顺序、遗失旧选项、旧窗口误提交',async t=>{
 const f=await fixture(t),{a,s}=await f.roles()
 const {id}=await a('designer',preset)
 const row=issue(id,f.today)
 await s('record',row)
 const app={...preset,id,version:1,mode:'configure',tip:'核实防护级别'}
 for(const patch of [{access:'team'},{name:'别名'},{title:'品类'},{stages:'已发放/待处理'}, {extra:[]},
  {extra:[{...preset.extra[0],options:['M','L']},...preset.extra.slice(1)]}])await a('designer',{...app,...patch},400)
 const newExtra=[{...preset.extra[0],options:['S','M','L','XL']},...preset.extra.slice(1),{label:'领取日期',type:'date',required:false}]
 const diff={...app,stages:'待处理/制作中/已发放',extra:newExtra}
 const updates=await a('designer',diff)
 assert.equal(updates.version,2)
 await a('designer',diff,409)
 await s('record',row,409)
 await a('designer',{id,archived:true,version:1},409)
 const h=await history(a,id)
 assert.equal(h.history.length,2)
 assert.ok(h.history[0].changed.includes('中间状态'))
 assert.equal((await history(a,id,1)).definition.extra.length,3)
 assert.equal(h.definition.extra.length,4)
 const record=(await a('list/apps?app='+id)).items[0]
 assert.equal(record.field0,'L')
 await a('record',{...record,appVersion:2,status:'制作中',field3:'2025-02-30'},400)
 await a('record',{...record,appVersion:2,status:'制作中',field3:f.today})
 const after=await s('record?id='+record.id)
 assert.equal(after.record.status,'制作中')
 assert.ok(after.history[0].changed.includes('领取日期'))
 assert.ok(!JSON.stringify(after.history).includes('长袖衫'))
 await s('record',{...row,field0:'XL',appVersion:2})
 await a('designer',{id,version:2,archived:true})
 await s('record?id='+record.id,undefined,404)
 await s('list/apps?app='+id,undefined,404)
 const old=(await history(a,id)).definition
 assert.equal(old.version,3)
 assert.equal(old.archived,true)
 await a('designer',{...app,version:3},409)
 assert.throws(()=>f.db.run('DELETE FROM app_versions'),/不能删除/)
})
test('业务应用多页导出检索保持一致，逾期统计排除已完结，每日到期不算逾期',async t=>{
 const f=await fixture(t),{a,s}=await f.roles()
 const {id}=await a('designer',preset)
 const row=issue(id,f.today)
 for(let i=0;i<27;i++)await s('record',{...row,due:i<20?'2020-03-15':f.today,detail:'分组'+i})
 const query=b=>'list/apps?'+new URLSearchParams({app:id,...b})
 const p1=await a(query({})),p2=await a(query({page:2}))
 assert.equal(new Set([...p1.items,...p2.items].map(x=>x.id)).size,27)
 const match=(await a(query({q:'分组16'}))).items[0]
 await a('record',{...match,status:'已发放'})
 assert.equal((await s(query({due:'已完结'}))).total,1)
 assert.equal((await s(query({due:'逾期'}))).total,19)
 const hub=await s.page('业务应用',{compact:1})
 assert.equal(hub.records.length,0)
 assert.deepEqual(hub.appStats[id],{count:27,open:26,overdue:19})
})
