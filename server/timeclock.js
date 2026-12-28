// External clocks submit directed punches only. Both stages reuse the same HR
// validations and immutable attendance history as the browser importer.
import {randomUUID,createHash} from 'node:crypto'
import {capture} from './attendanceImport.js'
import {saveEntry,validateNeighbors} from './attendance.js'
import {day,ensure,now} from './db.js'
const lifetime=10*60*1000
const operation='/api/v1/punches'
const digest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex')

export function timeclockSchema(db,exec){
 exec(`CREATE TABLE IF NOT EXISTS device_previews(
  id TEXT PRIMARY KEY,keyId TEXT NOT NULL,owner TEXT NOT NULL,digest TEXT NOT NULL,source TEXT NOT NULL,expires INTEGER NOT NULL);
 CREATE INDEX IF NOT EXISTS device_previews_expire ON device_previews(expires);
 CREATE TABLE IF NOT EXISTS device_receipts(
  keyId TEXT NOT NULL,nonce TEXT NOT NULL,digest TEXT NOT NULL,receipt TEXT NOT NULL,expires TEXT NOT NULL,
  PRIMARY KEY(keyId,nonce)) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS device_receipts_expire ON device_receipts(expires);`)
}
function normalize(body,stamp,commit){
 const keys=commit?['punches','previewId']:['punches']
 ensure(body&&typeof body==='object'&&!Array.isArray(body)&&Object.keys(body).every(k=>keys.includes(k)),'只接受打卡事件及对应的预检编号')
 ensure(Array.isArray(body.punches)&&body.punches.length>0&&body.punches.length<=1000,'每批须为 1 至 1000 条定向打卡')
 if(commit)ensure(typeof body.previewId==='string'&&/^[0-9a-f-]{36}$/.test(body.previewId),'缺少有效预检编号')
 return body.punches.map((p,i)=>{
  const line='第 '+(i+1)+' 条记录'
  ensure(p&&Object.keys(p).length===3&&typeof p.code==='string'&&p.code.trim()===p.code&&p.code.length>0&&p.code.length<=80&&!/[\x00-\x1f]/.test(p.code),line+'须为工号、打卡时间及方向')
  ensure(['IN','OUT'].includes(p.kind),line+'请用 IN 或 OUT 指明方向')
  ensure(typeof p.stamp==='string'&&/^(19|20|21)\d\d-(0[1-9]|1[0-2])-([0-2]\d|3[01])[ T]([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(p.stamp),line+'须按北京时间传 YYYY-MM-DD HH:mm:ss')
  const date=p.stamp.slice(0,10)
  ensure(Number.isFinite(Date.parse(date))&&day(date,0)===date,line+'打卡日期无效')
  const at=p.stamp.replace('T',' ')+(p.stamp.length===16?':00':'')
  ensure(at<=stamp,line+'不能为将来时间')
  return {code:p.code,stamp:at,kind:p.kind}
 })
}
function ingest(db,req,commit){
 const who=req.integration
 ensure(req.user.role==='admin'&&who.scopes.includes('attendance:import'),'缺少考勤机写入权限',403)
 ensure(!Object.keys(req.query).length,'打卡数据须在请求正文中提供')
 const time=Date.now(),stamp=now(),rows=normalize(req.body,stamp,commit)
 const nonce=req.get('Idempotency-Key')
 const previewId=req.body.previewId
 const keyId=who.id,owner=req.user.employeeId
 const user={...req.user,username:req.user.username+' · '+who.prefix,name:req.user.name+' · '+who.prefix}
 const fingerprint=digest([owner,rows])
 const requestDigest=digest([previewId,fingerprint])
 db.run('DELETE FROM device_previews WHERE expires<=?',time)
 db.run('DELETE FROM device_receipts WHERE expires<?',stamp.slice(0,10))
 let pending
 if(commit){
   ensure(typeof nonce==='string'&&/^[a-zA-Z0-9._-]{8,100}$/.test(nonce),'请提供有效的 Idempotency-Key')
   const old=db.one('SELECT * FROM device_receipts WHERE keyId=? AND nonce=?',keyId,nonce)
   if(old){
    ensure(old.digest===requestDigest,'此幂等键已用于不同的打卡批次',409)
    return {status:200,data:JSON.parse(old.receipt)}
   }
   pending=db.one('SELECT * FROM device_previews WHERE id=? AND keyId=? AND owner=?',previewId,keyId,owner)
   ensure(pending&&pending.digest===fingerprint,'预检已失效、被使用或打卡内容已变更，请重新预检',409)
 }
 const result=capture(db,user,{mode:'events',rows,previewToken:pending?.source},commit,saveEntry,validateNeighbors)
 const {count,duplicates,unchanged}=result
 if(!commit){
  const errors=result.errors.map(e=>({index:e.line-1,message:e.message}))
  const valid=!result.errorCount&&count>0
  const id=valid?randomUUID():null
  const until=time+lifetime
  if(valid)db.put('device_previews',{id,keyId,owner,digest:fingerprint,source:result.previewToken,expires:until})
  db.log(user.username,'接口预检打卡',rows.length+' 条 · 有效变更 '+count+' 人日 · 错误 '+result.errorCount+' 处')
  return {status:200,data:{count,duplicates,unchanged,errors,errorCount:result.errorCount,previewId:id,expiresAt:valid?new Date(until).toISOString():null}}
 }
 ensure(!result.replayed,'该组打卡已由其他批次提交，请重新预检',409)
 const receipt={previewId,count,duplicates,unchanged,recordedAt:stamp}
 db.run('INSERT INTO device_receipts(keyId,nonce,digest,receipt,expires) VALUES(?,?,?,?,?)',keyId,nonce,requestDigest,JSON.stringify(receipt),who.expires)
 db.run('DELETE FROM device_previews WHERE id=?',previewId)
 db.log(user.username,'接口提交打卡',previewId+' · '+count+' 人日')
 return {status:201,data:receipt}
}
export function mountTimeclocks(app,db){
 for(const commit of [false,true])app.post(operation+(commit?'':'/preview'),(req,res)=>{
  const {status,data}=db.transaction(()=>ingest(db,req,commit))
  res.status(status).json({data})
 })
}
