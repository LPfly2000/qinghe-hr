// Rehearse upgrades against an authenticated, exact local release. Every data
// file here is generated in a temporary directory and removed, never a live DB.
import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {mkdtempSync,readFileSync,rmSync,symlinkSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join,resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {DatabaseSync} from 'node:sqlite'
import {fixture} from '../tests/fixture.mjs'
import {day,now} from '../server/db.js'
import {snapshot} from '../server/backup.js'
const legacy=resolve(process.argv[2]||process.env.QH_V1_ZIP||'../青禾人事-v1.0.zip')
const checksum=createHash('sha256').update(readFileSync(legacy)).digest('hex')
const previous=checksum==='eebd18beb37091ba24ad8c2c7056756f83ff97af5f372275cd1e5437d1beed0f'
assert.ok(previous || checksum==='4e031fde642dafb51c3c6e2ef0841707e1c3d5f22f35e84cdbca2d687a43a167','需要原始 v1.0 或 v2.0 发布包')
const version=previous?'2.0':'1.0'
const dir=mkdtempSync(join(tmpdir(),'qinghe-migrate-'))
const root=join(dir,'qinghe-hr')
const rules={employees:'id,code,name,department,position,status,phone,hireDate,contractEnd,salary',
 departments:'id,name',accounts:'username,employeeId,role,disabled',
 attendance:'id,employeeId,date,shiftId,inTime,outTime,status',
 payroll:'id,employeeId,month,base,bonus,deduction,total,status',
 reviews:'id,employeeId,period,score,selfScore,feedback',
 candidates:'id,name,department,stage',requests:'id,employeeId,startDate,status,reason,type',
 extensions:'id,app,employeeId,title,due,status,payload'}
function capture(db){
 return Object.fromEntries(Object.entries(rules).map(([table,columns])=>[table,db.all('SELECT '+columns+' FROM '+table+' ORDER BY 1')]))
}
function integrity(db){
 assert.equal(db.one('PRAGMA integrity_check').integrity_check,'ok')
 assert.deepEqual(db.all('PRAGMA foreign_key_check'),[])
}
try{
 execFileSync('unzip',['-q',legacy,'qinghe-hr/package.json','qinghe-hr/server/*','qinghe-hr/shared/*','-d',dir])
 symlinkSync(resolve(import.meta.dirname,'..','node_modules'),join(root,'node_modules'),'dir')
 const {connect}=await import(pathToFileURL(join(root,'server/db.js')))
 const {createApp}=await import(pathToFileURL(join(root,'server/index.js')))
 for(const demo of [true,false]){
  const file=join(dir,demo?'demo.sqlite':'company.sqlite'),backup=file+'.copy'
  const pw=demo?'Qinghe2026!':'Test-'+randomUUID()
  const db=connect(file,demo,pw)
  const server=createApp(db).listen(0,'127.0.0.1')
  await once(server,'listening')
  const origin='http://127.0.0.1:'+server.address().port
  const today=now().slice(0,10)
  let cookie='',identity='',before,appId,credential
  const post=async(route,body)=>{
   const response=await fetch(origin+'/api/'+route,{method:'POST',body:JSON.stringify(body),headers:{cookie,origin,'Content-Type':'application/json',...(identity?{'X-QH-Context':identity}:{})}})
   const out=await response.json()
   identity=response.headers.get('X-QH-Context')||identity
   assert.equal(response.status,200,route+' '+(out.error||''))
   cookie=response.headers.get('set-cookie')?.split(';')[0]||cookie
   return out
  }
  try{
   await post('login',{username:'admin',password:pw})
   await post('designer',{name:'老版工位巡检',title:'工位',stages:'待办理/已完成',access:'team',extra:[{label:'次数',type:'count'}]})
   appId=db.one('SELECT id FROM app_definitions ORDER BY rowid DESC LIMIT 1').id
   await post('record',{app:appId,employeeId:demo?'e12':'e1',status:'待办理',due:today,title:'巡检 A-009',detail:'迁移保留中文与编号',field0:17})
   credential=await post('keys',{name:'原试运行读应用',username:'admin',scopes:['employees:read'],expires:day(today,20)})
   assert.ok(credential.token)
   assert.equal(db.one('SELECT COUNT(*) n FROM sessions').n,1)
   if(previous){assert.ok(identity);assert.equal(db.one('SELECT MAX(version) v FROM schema_migrations').v,45)}
   integrity(db)
   before=capture(db)
  }finally{await new Promise(r=>server.close(r));db.close()}
  await snapshot(file,backup)
  const old=new DatabaseSync(backup,{readOnly:true})
  assert.equal(old.prepare('SELECT count(*) n FROM sessions').get().n,0)
  assert.equal(old.prepare('SELECT count(*) n FROM integration_keys WHERE revoked=0').get().n,0)
  old.close()
  for(const [n,path] of [file,file,backup].entries()){
    const f=await fixture(null,{demo,file:path,password:pw})
    try{
     integrity(f.db)
     const rev=f.db.all('SELECT version FROM schema_migrations ORDER BY version')
     assert.ok(rev.length>=49)
     assert.deepEqual(rev.map(x=>x.version),Array.from({length:rev.length},(_,i)=>i+1))
     const after=capture(f.db)
     for(const key of Object.keys(rules)){
        assert.equal(after[key].length,before[key].length,key+' 行数')
        assert.equal(JSON.stringify(after[key])===JSON.stringify(before[key]),true,key+' 关键字段差异')
     }
     const session=await fetch(f.root+'/api/state',{headers:{cookie,...(identity?{'X-QH-Context':identity}:{})}})
     assert.equal(session.status,previous&&n!==2?200:401,'原账号有效上下文仅在原库有效，备份或无上下文会话失效')
     const k=await fetch(f.root+'/api/v1/employees?pageSize=1',{headers:{Authorization:'Bearer '+credential.token}})
     assert.equal(k.status,n===2?401:200,'旧应用密钥和备份副本的权限不同')
     const a=await f.login()
     const mobile=await a('mobile/home')
     assert.equal(mobile.user.role,'admin')
     assert.equal((await a('chat/threads')).items.length,0)
     const list=await a('list/apps?app='+appId)
     assert.equal(list.items[0].field0,17)
     assert.equal(list.items[0].detail,'迁移保留中文与编号')
     const page=await a.page('工作台')
     assert.equal(page.user.role,'admin')
     assert.equal(page.employees.length,before.employees.length)
     if(demo){
       const s=await f.login('staff')
       assert.equal((await s('list/apps?app='+appId)).total,1)
       await s('payroll/plans',undefined,403)
     }
     if(n===2){
       await a('record',{...list.items[0],appVersion:1,status:'已完成'})
       assert.equal((await a('list/apps?app='+appId)).items[0].status,'已完成')
     }
     integrity(f.db)
     console.log('通过 · 原版 '+version+' · '+(demo?'演示库':'独立企业库')+' · '+['原包升级','再次启动','备份另机恢复模拟'][n]+' · '+rev.length+' 项迁移，'+Object.keys(rules).length+' 类旧表，'+before.employees.length+' 人，'+before.attendance.length+' 人日')
    }finally{await f.close()}
  }
 }
}finally{rmSync(dir,{recursive:true,force:true})}
