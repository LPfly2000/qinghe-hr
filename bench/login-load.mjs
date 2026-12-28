// Both the temporary database and disposable staff logins are local to this benchmark.
import {fork} from 'node:child_process'
import {once} from 'node:events'
import {monitorEventLoopDelay} from 'node:perf_hooks'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
const n=48,lanes=12
if(process.send){
 const {createApp}=await import('../server/index.js')
 const {connect}=await import('../server/db.js')
 const db=connect(join(process.argv[2],'load.sqlite'),true)
 const people=db.all("SELECT id FROM employees WHERE id NOT IN ('e1','e11','e12') LIMIT ?",n)
 db.transaction(()=>people.forEach(({id},i)=>db.run("INSERT INTO accounts(username,employeeId,role,hash) SELECT ?,?,'staff',hash FROM accounts WHERE username='staff'",'clock-'+i,id)))
 const server=createApp(db).listen(0,'127.0.0.1')
 await once(server,'listening')
 const loop=monitorEventLoopDelay({resolution:10})
 loop.enable()
 process.send({port:server.address().port})
 process.once('message',()=>{
  loop.disable()
  process.send({eventLoopDelayMaxMs:Math.round(loop.max/1e5)/10,rssMiB:Math.round(process.memoryUsage().rss/1048576)})
  server.close(()=>{db.close();process.disconnect()})
 })
}else{
 const dir=mkdtempSync(join(tmpdir(),'qh-logins-'))
 const child=fork(new URL(import.meta.url),[dir],{execArgv:[]})
 const exited=once(child,'exit')
 try{
  const [{port}]=await once(child,'message')
  const base='http://127.0.0.1:'+port+'/api/'
  const login=async username=>{
    const r=await fetch(base+'login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({username,password:'Qinghe2026!'})})
    assert.equal(r.status,200);await r.json()
    return r.headers.get('set-cookie').split(';')[0]
  }
  const cookie=await login('admin')
  const check=async()=>{
   const res=await fetch(base+'check?page='+encodeURIComponent('工作台'),{headers:{cookie}})
   assert.equal(res.status,200)
   const out=await res.json()
   assert.equal(out.identity.role,'admin')
   return out.revision
  }
  const before=await check()
  const durations=[],reads=[]
  const start=performance.now()
  let last=0
  const started=Promise.all(Array.from({length:lanes},async()=>{
   while(last<n){
    const i=last++,t=performance.now()
    await login('clock-'+i)
    durations.push(performance.now()-t)
   }
  }))
  let versions=new Set([before])
  while(durations.length<n){
    const t=performance.now()
    versions.add(await check())
    reads.push(performance.now()-t)
    await delay(12)
  }
  await started
  versions.add(await check())
  const elapsedMs=Math.round(performance.now()-start)
  child.send('finish')
  const [stats]=await once(child,'message')
  function timing(list){
   list.sort((a,b)=>a-b)
   const at=k=>Math.round(list[Math.ceil(list.length*k)-1]*10)/10
   return {requests:list.length,p50:at(.5),p95:at(.95),max:at(1)}
  }
  console.log(JSON.stringify({node:process.version,lanes,elapsedMs,loginMs:timing(durations),activeUserCheckMs:timing(reads),homeVersions:versions.size,...stats}))
 }finally{
   if(child.connected)child.kill()
   await exited
   rmSync(dir,{recursive:true,force:true})
 }
}
