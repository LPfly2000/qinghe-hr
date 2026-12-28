// Isolated server plus browser-style identity-bound clients. Never touches a configured data file.
import { once } from 'node:events'
import assert from 'node:assert/strict'
import { connect,now } from '../server/db.js'
import { createApp } from '../server/index.js'
export async function fixture(t,{file=':memory:',demo=true,password='Example-test-2026!'}={}){
 const db=connect(file,demo,demo?undefined:password),server=createApp(db).listen(0,'127.0.0.1')
 await once(server,'listening')
 const root='http://127.0.0.1:'+server.address().port
 let closed=false
 async function close(){
   if(closed)return
   closed=true
   await new Promise(resolve=>server.close(resolve))
   db.close()
 }
 t?.after(close)
 async function login(username='admin',pw=demo?'Qinghe2026!':password){
   let cookie='',identity=''
   async function call(path,body,expected=200,headers={}){
     const response=await fetch(root+'/api/'+path,{method:body?'POST':'GET',body:body?JSON.stringify(body):undefined,headers:{cookie,origin:root,'Content-Type':'application/json','X-QH-Context':identity,...headers}})
     const value=await response.json()
     if(expected===null)return {status:response.status,value}
     assert.equal(response.status,expected,path+' '+response.status+' '+(value.error||''))
     if(expected>=400) assert.ok(value.error)
     identity=response.headers.get('x-qh-context')||identity
     cookie=response.headers.get('set-cookie')?.split(';')[0]||cookie
     return value
   }
   await call('login',{username,password:pw})
   call.save=(key,row,status)=>call('save',{key,row},status)
   call.page=(page,params={},status)=>call('workspace?'+new URLSearchParams({page,...params}),undefined,status)
   call.submit=(row,status)=>call.save('requests',row,status)
   call.details=(id,status)=>call('request?id='+encodeURIComponent(id),undefined,status)
   return call
 }
 const roles=async()=>{const [a,m,s]=await Promise.all(['admin','manager','staff'].map(u=>login(u)));return{a,m,s}}
 return {db,login,roles,today:now().slice(0,10),root,close}
}
