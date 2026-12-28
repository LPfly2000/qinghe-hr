import {test} from 'node:test'
import assert from 'node:assert/strict'
import {day} from '../server/db.js'
import {fixture} from './fixture.mjs'
const leave=(minimum=1,departmentId='',route='double')=>({type:'请假',departmentId,minimum,route})
const ot=(minimum=3,departmentId='',route='hr')=>({type:'加班',departmentId,minimum,route})
async function setUp(t) {
 const {db,today,roles}=await fixture(t),{a,m,s}=await roles()
 const date=day(today,78)
 const settings=async()=>(await a.page('企业设置')).settings
 const save=async(rules,status)=>a('settings',{...await settings(),rules},status)
 const dept=db.one("SELECT id FROM departments WHERE name=(SELECT department FROM employees WHERE id='e12')").id
 const other=db.one("SELECT id FROM departments WHERE id<>?",dept).id
 const preview=(type,amount='0',status)=>s('route-preview?'+new URLSearchParams({employeeId:'e12',type,amount}),undefined,status)
 const row=(type,extra={})=>({employeeId:'e12',type,startDate:date,reason:'条件审批',...extra})
 return {a,m,s,db,date,settings,save,dept,other,preview,row}
}
test('按部门和实际扣假量选择路径。排休不计入门槛，旧流程与历史规则不可被新设置改写',async t=>{
 const {a,m,s,db,date,save,dept,other,preview,row}=await setUp(t)
 await save([leave(0.5,other,'hr'),leave(2,dept),leave(1,'','hr')])
 assert.equal((await preview('请假',0.5)).route,'either')
 assert.equal((await preview('请假',1)).route,'hr')
 assert.equal((await preview('请假',2)).route,'double')
 const span=day(date,1)
 await a.save('attendance',{employeeId:'e12',date:span,status:'休息',shiftId:'day'})
 const cal=await s('leave/calendar?'+new URLSearchParams({employeeId:'e12',startDate:date,endDate:span}))
 const {id}=await s.submit(row('请假',{endDate:span,calendarToken:cal.token,route:'either',amount:4}))
 const info=(await s.details(id)).request
 assert.equal(info.route,'hr')
 assert.match(info.routeNote,/条件 3/)
 await save([])
 await m('decide',{id,approve:true},403)
 await a('decide',{id,approve:true})
 assert.equal((await s.details(id)).request.routeNote,info.routeNote)
 const {items}=await a('approval/versions')
 assert.equal(items.length,3)
 assert.deepEqual(items[1].rules.map(x=>x.minimum),[0.5,2,1])
 assert.throws(()=>db.run('DELETE FROM approval_history WHERE version=1'),/不可删除/)
 assert.throws(()=>db.run("UPDATE approval_history SET actor='测试人' WHERE version=0"),/追加版本/)
})
test('审批条件变更或表单假装较短时长，旧预览失效。未使用预览的旧客户端同样由服务端裁定', async t=>{
 const {a,m,s,db,save,preview,row}=await setUp(t)
 const old=await preview('加班',4)
 assert.equal(old.route,'either')
 await save([ot(4,'','double')])
 const wrong=await preview('加班',3.99)
 assert.equal(wrong.route,'either')
 for(const p of [old,wrong])await s.submit(row('加班',{hours:4,routeToken:p.routeToken}),409)
 assert.equal(db.one("SELECT COUNT(*) n FROM requests WHERE reason='条件审批'").n,0)
 const {id}=await s.submit(row('加班',{hours:4,stage:'either',route:'either',routeNote:'欺骗'}))
 const item=(await s.details(id)).request
 assert.equal(item.stage,'manager')
 assert.match(item.routeNote,/4 小时/)
 await a('decide',{id,approve:true},403)
 assert.equal((await m('decide',{id,approve:true})).stage,'hr')
 await m('decide',{id,approve:true},403)
 await a('decide',{id,approve:true})
 assert.equal((await s.details(id)).request.effect,'已生效')
})
test('只读权限与规则编辑版本，拒绝越权、无效部门、死规则、越权路径和无效金额',async t=>{
 const {a,m,s,dept,save,settings,preview}=await setUp(t)
 const prev=await settings()
 const r=leave(0.5,dept)
 await m('settings',{...prev,rules:[r]},403)
 for(const x of [s,m]){
   await x('approval/versions',undefined,403)
   assert.ok(!Object.hasOwn((await x.page('工作台')).settings,'rules'))
 }
 for(const rules of [[leave(1),leave(2,dept)],[leave(0.25)],[ot(24.01)],[leave(1,'bad')],[leave(0)],null,
  [{...r,minimum:0,type:'晋升',route:'either'}],[{...r,type:'调岗'}],[{...r,receiver:'指派'}],Array(25).fill(r)])await save(rules,400)
 for(const [type,n] of [['请假',1.8],['加班',24.01],['加班','NaN']])await preview(type,n,400)
 await save([r,leave(2)])
 await a('settings',{...prev,rules:[]},409)
 assert.equal((await settings()).rules.length,2)
})
test('审批条件随部门稳定编号生效，部门改名后历史显示旧名，新单显示新名',async t=>{
 const {a,s,db,dept,save,preview,row}=await setUp(t)
 await save([ot(0,dept,'double')])
 const old=db.byId('departments',dept)
 const {id}=await s.submit(row('加班',{hours:1}))
 await a.save('departments',{...old,name:'改名后部门'})
 assert.equal((await preview('加班',1)).route,'double')
 assert.ok((await preview('加班',1)).routeNote.includes('改名后部门'))
 assert.ok((await s.details(id)).request.routeNote.includes(old.name))
 assert.equal((await a('approval/versions')).items[0].labels[dept],old.name)
})
