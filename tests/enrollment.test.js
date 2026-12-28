import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import {fixture} from './fixture.mjs'
import {snapshot} from '../server/backup.js'
import {day} from '../server/db.js'

const path='accounts/invitations'
const payload=(employeeIds=['e2','e3'],validHours=24)=>({employeeIds,validHours})
const issue=async(a,args)=>{
 const {token}=await a(path+'/preview',args)
 return a(path+'/issue',{...args,token})
}
const password='NewEmployee-QH+618'
const code=({username,activationCode})=>({username,activationCode,password})
function activate(f,body,status=200) {
 return fetch(f.root+'/api/activate',{method:'POST',headers:{'Content-Type':'application/json',origin:f.root},body:JSON.stringify(body)}).then(async res=>{
   const out=await res.json()
   assert.equal(res.status,status,out.error)
   assert.ok(!res.headers.get('set-cookie'))
   return out
 })
}
test('账号批量预览跳过已有、离职、待入职员工，结果单次展示，激活后只获得员工角色',async t=>{
 const f=await fixture(t),{a,s,m}=await f.roles(),{db}=f
 db.run("UPDATE employees SET status='离职' WHERE id='e5'")
 db.run("UPDATE employees SET hireDate=? WHERE id='e6'",day(f.today,1))
 const args=payload(['e1','e2','e3','e5','e6'])
 for(const c of [s,m]){
   await c(path,undefined,403)
   await c(path+'/preview',args,403)
   await c(path+'/issue',args,403)
   await c(path+'/revoke',{id:'none'},403)
 }
 for(const arg of [payload([],24),payload(['e1','e1']),payload(['e2'],1000)])await a(path+'/preview',arg,400)
 const preview=await a(path+'/preview',args)
 assert.equal(preview.selected.length,2)
 assert.equal(preview.skipped.length,3)
 await a(path+'/issue',{...args,token:preview.token,validHours:72},409)
 const {invitations,batch}=await a(path+'/issue',{...args,token:preview.token})
 await a(path+'/issue',{...args,token:preview.token},409)
 assert.equal(new Set(invitations.map(x=>x.activationCode)).size,2)
 const [one,two]=invitations
 const history=await a(path)
 assert.ok(!('digest' in history.rows[0]))
 assert.equal(history.rows.length,2)
 for(const rows of [history,db.all('SELECT * FROM account_invites'),db.all('SELECT * FROM logs')]){
   assert.ok(!JSON.stringify(rows).includes(one.activationCode))
 }
 const credentials=code(one)
 await activate(f,{...credentials,role:'admin'},400)
 await activate(f,{...credentials,password:one.activationCode},400)
 await activate(f,{...credentials,username:two.username},400)
 await activate(f,{...credentials,password:'a'},400)
 assert.equal(db.one('SELECT COUNT(*) n FROM accounts').n,3)
 await activate(f,credentials)
 await activate(f,credentials,400)
 assert.equal(db.one('SELECT role FROM accounts WHERE username=?',one.username).role,'staff')
 const user=await f.login(one.username,password)
 const home=await user.page('工作台')
 assert.equal(home.user.employeeId,one.employeeId)
 assert.equal(home.employees.length,1)
 await user.page('账号管理',{},403)
 assert.equal((await a(path+'/revoke',{batch})).count,1)
 await activate(f,code(two),400)
 await a(path+'/revoke',{id:one.id},409)
 assert.ok(db.all("SELECT * FROM account_invites").every(x=>x.digest===null))
})
test('同批并发只生成一次，撤回、过期、员工身份变更及签发者更改密码后均不能激活',async t=>{
 const f=await fixture(t),a=await f.login(),{db}=f
 const args=payload(['e2','e3','e4','e5','e6','e7','e8'])
 const {token}=await a(path+'/preview',args)
 const results=await Promise.all([1,2].map(()=>a(path+'/issue',{...args,token},null)))
 assert.deepEqual(results.map(x=>x.status).sort(),[200,409])
 const [one,two,three,four,five,six,seven]=results.find(x=>x.status===200).value.invitations
 db.run('UPDATE account_invites SET expires=0 WHERE id=?',one.id)
 await a(path+'/revoke',{id:two.id})
 db.run("UPDATE employees SET status='离职' WHERE id=?",three.employeeId)
 db.run("UPDATE employees SET name='更正姓名' WHERE id=?",four.employeeId)
 await a('account',{username:'new-employee',password,role:'staff',employeeId:five.employeeId})
 for (const x of [one,two,three,four,five])await activate(f,code(x),400)
 const statuses=await Promise.all([1,2].map(async()=> (await fetch(f.root+'/api/activate',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(code(six))})).status))
 assert.deepEqual(statuses.sort(),[200,400])
 await a('password',{oldPassword:'Qinghe2026!',password})
 await activate(f,code(seven),400)
})
test('只读当前账号设备标识，别人和本机均不能被定向退出，注销其他端后原会话失效',async t=>{
 const f=await fixture(t),{a,s}=await f.roles()
 const b=await f.login('staff')
 const {rows}=await s('sessions')
 assert.equal(rows.length,2)
 assert.equal(rows[0].current,1)
 assert.ok(rows.every(x=>x.sid&&!('token' in x)&&!('context' in x)))
 await s('sessions/close',{sid:rows[0].sid},409)
 await a('sessions/close',{sid:rows[1].sid},409)
 await s('sessions/close',{sid:rows[1].sid})
 await b.page('工作台',{},401)
 await s.page('工作台')
 const c=await f.login('staff'),d=await f.login('staff')
 assert.equal((await s('sessions/close',{others:true})).count,2)
 await c.page('工作台',{},401)
 await d.page('工作台',{},401)
 assert.equal((await s('sessions')).rows.length,1)
 assert.equal((await a('sessions')).rows.length,1)
})
test('备份副本无可用激活码和会话，原库仍可激活，同一人再次邀请时旧码无效',async t=>{
 const dir=mkdtempSync(join(tmpdir(),'qh-invites-'))
 t.after(()=>rmSync(dir,{recursive:true,force:true}))
 const file=join(dir,'source.sqlite'),saved=join(dir,'backup.sqlite')
 const f=await fixture(t,{file}),a=await f.login()
 const prev=(await issue(a,payload(['e2']))).invitations[0]
 await a(path+'/revoke',{id:prev.id})
 const next=(await issue(a,payload(['e2']))).invitations[0]
 assert.notEqual(prev.activationCode,next.activationCode)
 await snapshot(file,saved)
 const copy=new DatabaseSync(saved,{readOnly:true})
 try{
   assert.equal(copy.prepare('SELECT count(*) n FROM sessions').get().n,0)
   assert.equal(copy.prepare('SELECT count(digest) n FROM account_invites').get().n,0)
 } finally {copy.close()}
 await activate(f,code(prev),400)
 await activate(f,code(next))
})
test('企业启用清单按实际在职口径区分未邀请、待激活和已停用账号，只提供给管理员',async t=>{
 const f=await fixture(t),{a,s,m}=await f.roles()
 const stats=async c=>(await c.page('工作台')).stats.startup
 const original=await stats(a)
 assert.equal(original.activeAccounts,3)
 assert.equal(original.activeAdmins,1)
 assert.equal(original.activeManagers,1)
 assert.equal(original.pendingInvites,0)
 assert.equal(original.eligibleInvites,original.active-3)
 for(const u of [s,m])assert.equal(await stats(u),undefined)
 await issue(a,payload(['e2','e3']))
 const next=await stats(a)
 assert.equal(next.pendingInvites,2)
 assert.equal(next.eligibleInvites,original.eligibleInvites-2)
 await a('disable',{username:'staff',disabled:true})
 const off=await stats(a)
 assert.equal(off.activeAccounts,original.activeAccounts-1)
 assert.equal(off.eligibleInvites,next.eligibleInvites)
 f.db.run("UPDATE employees SET hireDate=? WHERE id='e3'",day(f.today,1))
 const changed=await stats(a)
 assert.equal(changed.pendingInvites,1)
 assert.equal(changed.active,original.active-1)
 assert.equal(changed.eligibleInvites,next.eligibleInvites)
})
