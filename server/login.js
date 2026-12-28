import {randomBytes} from 'node:crypto'
import {ensure,now,verifyAsync,passwordHash} from './db.js'
import {readSessionPolicy,purgeSessions,limitDevices} from './sessionPolicy.js'
import {clientDevice} from './accessInvites.js'

// Leave spare worker-pool capacity for gzip/file I/O, especially at shift start.
// Sessions are issued inside a short transaction after checking the account again.
export function mountLogin(app,db,{digest,ttl,cookieName,cookie}){
 const attempts=new Map()
 const fake=passwordHash(randomBytes(32).toString('hex'))
 const waiting=[]
 let active=0
 const capacity=Math.min(3,Math.max(1,(Number(process.env.UV_THREADPOOL_SIZE)||4)-1))
 const available=`SELECT a.username,a.employeeId,a.hash,a.version FROM accounts a JOIN employees e ON a.employeeId=e.id
      WHERE a.username=? AND a.disabled=0 AND e.status<>'离职' AND e.hireDate<=?`
 function release(){
   if(waiting.length)waiting.shift()()
   else active--
 }
 app.post('/api/login',async(req,res)=>{
  const {username,password}=req.body
  if(req.trial)ensure(['manager','staff'].includes(username)&&db.one('SELECT role FROM accounts WHERE username=?',username)?.role===username,'同网演示仅限员工和主管演示账号',403)
  ensure(typeof username==='string'&&username.trim()&&username.length<=32,'请填写正确的账号')
  const key=req.ip+':'+username.trim().toLowerCase()
  const stamp=Date.now()
  for(const [k,v] of attempts)if(!v.pending&&v.until<=stamp)attempts.delete(k)
  const attempt=attempts.get(key)||{count:0,pending:0,until:stamp+10*60000}
  ensure(attempt.count+attempt.pending<10,'尝试次数过多，请在十分钟后重试',429)
  if(waiting.length>=96){res.set('Retry-After','3');ensure(false,'登录人数较多，请稍后重试',429)}
  attempt.pending++
  attempts.set(key,attempt)
  if(attempts.size>2000){
   for(const [k,v] of attempts)if(!v.pending){attempts.delete(k);break}
  }
  if(active>=capacity)await new Promise(resolve=>waiting.push(resolve))
  else active++
  try{
   if(res.destroyed)return
   const account=db.one(available,username.trim(),now().slice(0,10))
   const matched=await verifyAsync(password,account?.hash||fake)
   if(!matched||!account){
    attempt.count++
    ensure(false,'账号或密码错误，或账号已停用',401)
   }
   if(res.destroyed)return
   const secret=randomBytes(32).toString('hex')
   const token=digest((req.trial?.prefix||'')+secret)
   if(req.trial)ensure(req.trial.isLive(),'临时演示已结束',403)
   const context=randomBytes(16).toString('hex')
   const policy=db.transaction(()=>{
    const current=db.one(available,account.username,now().slice(0,10))
    ensure(current&&current.hash===account.hash&&current.employeeId===account.employeeId&&current.version===account.version,
      '账号信息已变化，请重新登录',401)
    const issued=Date.now()
    const policy=readSessionPolicy(db)
    purgeSessions(db,issued,policy)
    db.run('DELETE FROM sessions WHERE token=?',req.token)
    db.run('INSERT INTO sessions(token,username,expires,context,sid,issued,device,lastActivity) VALUES(?,?,?,?,?,?,?,?)',
      token,account.username,Math.min(issued+ttl,req.trial?.expiresAt??Infinity),context,randomBytes(16).toString('hex'),now(),clientDevice(req),issued)
    limitDevices(db,account.username,policy.maxDevices)
    db.log(account.username,'登录','密码登录')
    return policy
   })
   attempt.count=0
   if(req.trial)req.trial.sessions.add(token)
   res.set('X-QH-Context',context)
   const lifetime=Math.max(1,Math.min(ttl,(req.trial?.expiresAt??Infinity)-Date.now()))
   res.set('X-QH-TTL',String(Math.ceil(lifetime/1000)))
   res.set('X-QH-Idle',String(policy.idleMinutes*60))
   res.cookie(cookieName,secret,{...cookie,maxAge:lifetime}).json({ok:true})
  }finally{
    attempt.pending--
    if(!attempt.pending&&!attempt.count)attempts.delete(key)
    release()
  }
 })
}
