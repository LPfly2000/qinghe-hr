import {readSessionPolicy,purgeSessions} from './sessionPolicy.js'
// Enrollment issues an expiring code for one employee. A code is never a login session.
import {createHash,randomBytes,randomUUID} from 'node:crypto'
import {ensure,now,passwordHash} from './db.js'
import {scheduledExit} from './employment.js'

const fingerprint = value => createHash('sha256').update(value).digest('hex')
const validName = /^[a-z][a-z0-9_.-]{2,31}$/i
const invalid = '账号与激活码不匹配、已过期或已失效，请联系管理员'
const admin = user => ensure(user.role==='admin','仅管理员可管理账号邀请',403)
const allowed = (db,user) => {
  admin(user)
  ensure(!db.drill,'恢复演练不能签发账号邀请',403)
}
export function enrollmentSchema(db,exec) {
 for (const col of ['sid','device','issued']) if (!db.all('PRAGMA table_info(sessions)').some(x=>x.name===col))
   exec('ALTER TABLE sessions ADD COLUMN '+col+' TEXT')
 exec(`UPDATE sessions SET sid=lower(hex(randomblob(16))) WHERE sid IS NULL;
 CREATE UNIQUE INDEX IF NOT EXISTS session_public_id ON sessions(sid);
 CREATE INDEX IF NOT EXISTS session_owner ON sessions(username,expires);
 CREATE TABLE IF NOT EXISTS account_invites(
   id TEXT PRIMARY KEY, batch TEXT NOT NULL, employeeId TEXT NOT NULL REFERENCES employees(id),
   username TEXT COLLATE NOCASE NOT NULL, digest TEXT, actor TEXT COLLATE NOCASE NOT NULL,
   issued TEXT NOT NULL, expires INTEGER NOT NULL, result TEXT NOT NULL DEFAULT '待激活');
 CREATE UNIQUE INDEX IF NOT EXISTS invite_login ON account_invites(username) WHERE digest IS NOT NULL;
 CREATE UNIQUE INDEX IF NOT EXISTS invite_employee ON account_invites(employeeId) WHERE digest IS NOT NULL;
 CREATE INDEX IF NOT EXISTS invite_batch ON account_invites(batch);
 CREATE TRIGGER IF NOT EXISTS invite_end_on_hire_edit AFTER UPDATE OF code,name,hireDate,status ON employees
   WHEN OLD.code IS NOT NEW.code OR OLD.name IS NOT NEW.name OR OLD.hireDate IS NOT NEW.hireDate OR NEW.status='离职'
   BEGIN UPDATE account_invites SET result='档案变更',digest=NULL WHERE employeeId=OLD.id AND digest IS NOT NULL; END;
 CREATE TRIGGER IF NOT EXISTS invite_end_on_account AFTER INSERT ON accounts
   BEGIN UPDATE account_invites SET result='另行开户',digest=NULL WHERE (username=NEW.username OR employeeId=NEW.employeeId) AND digest IS NOT NULL; END;
 CREATE TRIGGER IF NOT EXISTS invite_end_on_issuer AFTER UPDATE OF disabled,role,hash ON accounts
   WHEN NEW.disabled=1 OR NEW.role<>'admin' OR NEW.hash IS NOT OLD.hash
   BEGIN UPDATE account_invites SET result='签发账号变更',digest=NULL WHERE actor=OLD.username AND digest IS NOT NULL; END;`)
}
export function expireInvites(db){
 db.run("UPDATE account_invites SET digest=NULL,result='已过期' WHERE digest IS NOT NULL AND expires<=?",Date.now())
}
function propose(db,user,params){
 allowed(db,user)
 const {employeeIds:ids,validHours}=params
 ensure([24,72,168].includes(validHours),'有效期请选择 1、3 或 7 天')
 ensure(Array.isArray(ids)&&ids.length>0&&ids.length<=500&&ids.every(x=>typeof x==='string'&&x&&x.length<=80)&&new Set(ids).size===ids.length,'请选择 1 到 500 名不同的员工')
 expireInvites(db)
 const actual=db.all(`SELECT e.id,e.code,e.name,e.department,e.status,e.version,e.hireDate,
  a.username login,i.id invitation FROM employees e LEFT JOIN accounts a ON e.id=a.employeeId
  LEFT JOIN account_invites i ON e.id=i.employeeId AND i.digest IS NOT NULL
  WHERE e.id IN (SELECT value FROM json_each(?)) ORDER BY e.code`,JSON.stringify(ids))
 ensure(actual.length===ids.length,'员工名单已变更，请刷新核对',409)
 const reserved=new Set(db.all(`SELECT lower(username) AS name FROM accounts UNION SELECT lower(username) FROM account_invites WHERE digest IS NOT NULL`).map(x=>x.name))
 const today=now().slice(0,10)
 const selected=[], skipped=[]
 for(const e of actual){
   const exit=scheduledExit(db,e.id)
   const reason=e.status==='离职'?'已离职':e.hireDate>today?'未到入职日':exit&&exit<=today?'离职待复核':e.login?'已有账号':e.invitation?'已有有效邀请':''
   const ref={employeeId:e.id,code:e.code,name:e.name,department:e.department}
   if(reason){skipped.push({...ref,reason}); continue}
   let username=validName.test(e.code)?e.code:'qh-'+e.code
   if(!validName.test(username)||reserved.has(username.toLowerCase()))username='qh-'+fingerprint(e.id).slice(0,12)
   if(reserved.has(username.toLowerCase())){skipped.push({...ref,reason:'建议登录名已被占用，请单独开户'});continue}
   reserved.add(username.toLowerCase())
   selected.push({...ref,username})
 }
 return {selected,skipped,token:fingerprint(JSON.stringify([user.username,validHours,selected,skipped,actual]))}
}
function issue(db,user,params){
 const {selected,skipped,token}=propose(db,user,params)
 ensure(token===params.token,'名单、账号或有效期已变化，请重新预览',409)
 ensure(selected.length,'没有符合条件的员工',409)
 const batch=randomUUID(),issued=now(),expires=Date.now()+params.validHours*3600000
 const invitations=selected.map(row=>{
   const code='QH-'+randomBytes(18).toString('base64url'),id=randomUUID()
   db.put('account_invites',{id,batch,employeeId:row.employeeId,username:row.username,digest:fingerprint(code),actor:user.username,issued,expires})
   return {...row,id,activationCode:code}
 })
 db.log(user.username,'生成账号邀请',batch+' · 员工 '+invitations.length+' 人 · 有效 '+params.validHours+' 小时')
 return {invitations,batch,expires,skipped:skipped.length}
}
function report(db,user){
 admin(user)
 const rows=db.all(`SELECT i.id,i.employeeId,i.username,i.actor,i.issued,i.expires,i.batch,
   CASE WHEN digest IS NOT NULL AND expires<=? THEN '已过期' ELSE result END result
   FROM account_invites i WHERE (digest IS NOT NULL AND expires>?) OR id IN
   (SELECT id FROM account_invites ORDER BY rowid DESC LIMIT 100)
   ORDER BY (digest IS NOT NULL AND expires>?) DESC,rowid DESC`,Date.now(),Date.now(),Date.now())
 return {rows}
}
function revoke(db,user,{id,batch}){
 admin(user)
 const key=id?'id':'batch'
 ensure(!!id!==!!batch&&typeof(id||batch)==='string'&&(id||batch).length===36,'指定单条邀请或一个批次')
 const count=db.run("UPDATE account_invites SET result='已撤回',digest=NULL WHERE digest IS NOT NULL AND expires>? AND "+key+'=?',Date.now(),id||batch).changes
 ensure(count,'没有可撤回的邀请，员工可能已经激活，请刷新核对',409)
 db.log(user.username,'撤回账号邀请',(id?'单条 ':'批次 ')+(id||batch)+' · '+count+' 人')
 return {count}
}
function activate(db,{username,activationCode,password,...extra}){
 ensure(!db.drill,'演练环境禁止激活账号',403)
 ensure(!Object.keys(extra).length,'激活账号请勿提交其他字段')
 ensure(typeof username==='string'&&validName.test(username)&&typeof activationCode==='string'&&/^QH-[a-zA-Z_0-9-]{24}$/.test(activationCode),invalid)
 const pending=db.one(`SELECT i.id,i.employeeId,i.username,e.hireDate,e.status FROM account_invites i
 JOIN employees e ON e.id=i.employeeId JOIN accounts a ON i.actor=a.username
 JOIN employees issuer ON a.employeeId=issuer.id
 WHERE i.digest=? AND i.username=? AND i.expires>? AND i.result='待激活' AND a.disabled=0
 AND a.role='admin' AND issuer.status<>'离职' AND issuer.hireDate<=?`,fingerprint(activationCode),username,Date.now(),now().slice(0,10))
 const today=now().slice(0,10),exit=pending&&scheduledExit(db,pending.employeeId)
 ensure(pending&&pending.hireDate<=today&&pending.status!=='离职'&&(!exit||exit>today),invalid)
 ensure(!db.one('SELECT 1 FROM accounts WHERE employeeId=? OR username=?',pending.employeeId,username),invalid)
 ensure(password!==activationCode&&password!==pending.username,'请使用与激活码、账号不同的新密码')
 const hash=passwordHash(password)
 ensure(db.run("UPDATE account_invites SET digest=NULL,result='已激活' WHERE digest IS NOT NULL AND id=? AND expires>?",pending.id,Date.now()).changes===1,invalid)
 db.run("INSERT INTO accounts (employeeId,username,hash,role) VALUES(?,?,?,'staff')",pending.employeeId,pending.username,hash)
 db.log(pending.username,'激活员工账号','邀请 '+pending.id)
 return {ok:true}
}
export function clientDevice(req){
 const source=req.get('user-agent')||''
 const browser=/Edg\//.test(source)?'Edge':/Firefox/.test(source)?'Firefox':/Chrome|CriOS/.test(source)?'Chrome':/Safari/.test(source)?'Safari':'其他浏览器'
 const system=/iPad|iPhone/.test(source)?'iOS':/Android/.test(source)?'Android':/Windows/.test(source)?'Windows':/Macintosh/.test(source)?'macOS':/Linux/.test(source)?'Linux':'未知系统'
 return browser+' · '+system
}
export function mountIdentity(app,db,auth){
 const attempts=new Map(),base='/api/accounts/invitations'
 app.get(base,auth,(req,res)=>res.json(report(db,req.user)))
 for(const [suffix,fn] of Object.entries({preview:propose,issue,revoke})){
    app.post(base+'/'+suffix,auth,(req,res)=>res.json(db.transaction(()=>fn(db,req.user,req.body))))
 }
 app.post('/api/activate',(req,res)=>{
    const key=req.ip+':'+(typeof req.body.username==='string'?req.body.username:'').slice(0,32).toLowerCase(),t=Date.now()
    const attempt=attempts.get(key)
    ensure(!attempt||attempt.until<=t||attempt.count<10,'请在十分钟后再尝试激活',429)
    try{
      const result=db.transaction(()=>activate(db,req.body))
      attempts.delete(key)
      res.json(result)
    }catch(error){
      attempts.set(key,attempt&&attempt.until>t?{...attempt,count:attempt.count+1}:{count:1,until:t+600000})
      if(attempts.size>2000)attempts.delete(attempts.keys().next().value)
      throw error
    }
 })
 app.get('/api/sessions',auth,(req,res)=>{
   const {idleMinutes,maxDevices}=readSessionPolicy(db),stamp=Date.now()
   const rows=db.all(`SELECT sid,issued,device,expires,MIN(expires,lastActivity+?) AS idleAt,token=? AS current FROM sessions
     WHERE username=? AND expires>? AND lastActivity>? ORDER BY current DESC,expires DESC`,idleMinutes*60000,req.token,req.user.username,stamp,stamp-idleMinutes*60000)
   res.json({rows,idleMinutes,maxDevices})
 })
 app.post('/api/sessions/close',auth,(req,res)=>{
   const {sid,others}=req.body
   ensure(others===true&&sid===undefined||typeof sid==='string'&&sid.length>0&&sid.length<=64&&others===undefined,'请选择要退出的设备')
   const count=db.transaction(()=>{
    purgeSessions(db)
    const args=[req.user.username,req.token,Date.now()]
    if(!others)args.push(sid)
    const n=db.run('DELETE FROM sessions WHERE username=? AND token<>? AND expires>?'+(others?'':' AND sid=?'),...args).changes
    ensure(n,'登录已失效，请刷新设备列表',409)
    db.log(req.user.username,'退出其他登录设备',n+' 个会话')
    return n
   })
   res.json({count})
 })
}
