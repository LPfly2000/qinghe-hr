import assert from 'node:assert/strict'
import {test} from 'node:test'
import {fixture} from './fixture.mjs'
import {day} from '../server/db.js'
import {QingheClient} from '../sdk/index.js'
async function setup(t){
 const f=await fixture(t)
 const a=await f.login()
 async function issue(username='admin',appIds,scopes=['records:read','apps:read'],status=200){
  const r=await a('keys',{name:'接入核对',username,scopes,expires:day(f.today,3),appIds},status)
  if(status===200)return new QingheClient({baseUrl:f.root,token:r.token})
 }
 return {...f,issue,a}
}
const denied=e=>e.status===403
test('应用白名单约束目录、记录、指定筛选、总数与后增应用，旧调用仍能按原范围联调',async t=>{
 const {issue,a}=await setup(t)
 const only=await issue('admin',['learning'])
 assert.deepEqual((await only.me()).appIds,['learning'])
 const app=await only.list('apps')
 assert.equal(app.total,1)
 assert.equal(app.data[0].id,'learning')
 const rows=await only.list('records',{pageSize:1})
 assert.ok(rows.total===1&&rows.data.every(r=>r.app==='learning'))
 await assert.rejects(only.list('records',{app:'asset'}),denied)
 const legacy=await issue()
 assert.ok((await legacy.list('records')).total>rows.total)
 const {id}=await a('designer',{name:'新辅料',title:'品种',access:'personal',stages:'待完成/已完成',extra:[]})
 assert.ok((await legacy.list('apps')).data.some(x=>x.id===id))
 assert.equal((await only.list('apps')).total,1)
 const custom=await issue('admin',[id])
 await a('designer',{id,archived:true,version:1})
 assert.deepEqual((await custom.me()).appIds,[])
 assert.equal((await custom.list('apps')).total,0)
 await issue('admin',[id],undefined,403)
})
test('拒绝重复、空名单、无关授权与绑定人不可见的应用，失败无孤立密钥',async t=>{
 const {issue,db}=await setup(t)
 for(const ids of [[],['asset','asset'],'asset',null])await issue('admin',ids,undefined,400)
 await issue('admin',['learning'],['employees:read'],400)
 for(const name of ['manager','staff'])await issue(name,['relation'],undefined,403)
 assert.equal(db.one('SELECT count(*) n FROM integration_keys').n,0)
 assert.equal(db.one('SELECT count(*) n FROM integration_limits').n,0)
})
test('账号升职不放大令牌权限。主管随部门改名保留，新调部门后需重新签发',async t=>{
 const {issue,db,a}=await setup(t)
 const emp=await issue('staff',undefined,['employees:read'])
 assert.equal((await emp.list('employees')).total,1)
 db.run("UPDATE accounts SET role='admin' WHERE username='staff'")
 assert.equal((await emp.me()).role,'staff')
 assert.equal((await emp.list('employees')).total,1)
 const lead=await issue('manager',undefined,['employees:read'])
 const before=await lead.list('employees')
 db.run("UPDATE departments SET name='制造部' WHERE id='d2'")
 assert.equal((await lead.list('employees')).total,before.total)
 db.run("UPDATE employees SET department='研发部' WHERE id='e11'")
 await assert.rejects(lead.list('employees'),denied)
 assert.deepEqual((await lead.me()).scopes,[])
 assert.ok((await a('keys')).keys.find(k=>k.username==='manager').rangeBlocked)
 const newLead=await issue('manager',undefined,['employees:read'])
 assert.ok((await newLead.list('employees')).data.every(e=>e.department==='研发部'))
})
