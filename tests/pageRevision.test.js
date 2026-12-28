import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {DatabaseSync} from 'node:sqlite'
import {fixture} from './fixture.mjs'
import {day} from '../server/db.js'
import {QingheClient} from '../sdk/index.js'
test('登录、只读集成同步和日志写入不刷新业务视图，实际更新会同时使工作台和报表失效',async t=>{
 const f=await fixture(t)
 const a=await f.login()
 const issued=await a('keys',{name:'人事数据只读',username:'admin',scopes:['employees:read','changes:read'],expires:day(f.today,3)})
 const sdk=new QingheClient({baseUrl:f.root,token:issued.token})
 const active=await a.page('工作台')
 const version=(await a.page('操作日志')).revision
 const report=(await a('workforce/check')).revision
 await f.login('manager')
 await sdk.list('employees')
 await sdk.changes('employees')
 assert.notEqual((await a.page('操作日志')).revision,version)
 assert.equal((await a('check')).revision,active.revision)
 assert.equal((await a('workforce/check')).revision,report)
 f.db.run("UPDATE employees SET position='调整岗位' WHERE id='e12'")
 assert.notEqual((await a('check')).revision,active.revision)
 assert.notEqual((await a('workforce/check')).revision,report)
})
test('磁盘库由独立运维连接修改或重启服务时失效旧工作台版本',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'qh-version-')),file=join(dir,'test.sqlite')
 let f
 try{
  f=await fixture(null,{file})
  const first=f.db.pageRevision()
  const external=new DatabaseSync(file)
  try{external.exec("UPDATE employees SET position='生产助理' WHERE id='e12'")}finally{external.close()}
  assert.notEqual(first,f.db.pageRevision())
  const second=f.db.pageRevision()
  await f.close()
  f=await fixture(null,{file})
  assert.notEqual(first,f.db.pageRevision())
  assert.notEqual(second,f.db.pageRevision())
 }finally{
  await f?.close()
  rmSync(dir,{recursive:true,force:true})
 }
})
test('密码核对期间账号被停用，不允许签发旧会话',async t=>{
 const f=await fixture(t)
 // Simulate a real administrative status change in the gap before login is committed.
 const one=f.db.one
 let changed=false
 f.db.one=(sql,...args)=>{
   const value=one(sql,...args)
   if(!changed&&sql.includes('SELECT a.username,a.employeeId,a.hash,a.version FROM accounts')){
    changed=true
    f.db.run("UPDATE accounts SET disabled=1 WHERE username='staff'")
   }
   return value
 }
 await assert.rejects(f.login('staff'),/401/)
 assert.equal(changed,true)
 assert.equal(one("SELECT count(*) n FROM sessions WHERE username='staff'").n,0)
})
