import {captureAccess} from './accessAudit.js'
import {ensure,now} from './db.js'
import {scope} from './access.js'
import {directoryFields} from '../shared/exportFields.js'
import {annotatePay} from './payroll.js'

// Re-resolve a selected set under current access rights. A stale record fails the whole export.
function requested(rows,max){
 ensure(Array.isArray(rows)&&rows.length&&rows.length<=max
 &&rows.every(x=>x&&typeof x.id==='string'&&x.id.length>0&&x.id.length<=80&&Number.isSafeInteger(x.version))
 &&new Set(rows.map(x=>x.id)).size===rows.length,'导出清单无效或重复，请重新选择')
 return JSON.stringify(rows.map(x=>x.id))
}
function directory(db,u,{rows,fields}){
 const ids=requested(rows,5000)
 ensure(Array.isArray(fields)&&fields.length&&new Set(fields).size===fields.length&&fields.every(f=>typeof f==='string'&&Object.hasOwn(directoryFields,f)),'请选择有效的导出字段')
 ensure(!fields.includes('salary')||u.role==='admin','仅管理员可以导出基本工资',403)
 const [where,args]=scope(u,'e.id')
 const [boss,bargs]=scope(u,'b.id')
 // Exclude names and codes of supervisors outside the authorized directory.
 const sources={supervisorName:'b.name',supervisorCode:'b.code',shift:'s.name'}
 const parts=fields.map(x=>(Object.hasOwn(sources,x)?sources[x]:'e.'+x)+' AS '+x)
 const data=db.all(`SELECT e.id,e.version,${parts.join(',')} FROM employees e
   LEFT JOIN shifts s ON e.shiftId=s.id
   LEFT JOIN employees b ON e.supervisorId=b.id AND ${boss}
   WHERE ${where} AND e.id IN (SELECT value FROM json_each(?))`,...bargs,...args,ids)
 ensure(data.length===rows.length,'导出范围已变化或无权查看所选人员，请刷新后重试',403)
 const byId=new Map(data.map(r=>[r.id,r]))
 const items=rows.map(r=>{
  const row=byId.get(r.id)
  ensure(row.version===r.version,'员工资料在导出前已更新，请刷新名单后重试',409)
  return fields.map(f=>row[f]??'')
 })
 const header=fields.map(f=>directoryFields[f])
 captureAccess(db,u,fields.includes('salary')?'档案含基本工资':'员工档案',data.map(x=>x.id),{channel:'导出'})
 db.log(u.username,'导出员工档案',rows.length+' 人 · '+header.join('、'))
 return {header,items}
}
function payroll(db,u,{rows}){
 const ids=requested(rows,15000)
 const data=db.all('SELECT * FROM payroll WHERE id IN (SELECT value FROM json_each(?))'+(u.role==='admin'?'':" AND employeeId=? AND status='已发布'"),ids,...(u.role==='admin'?[]:[u.employeeId]))
 ensure(data.length===rows.length,'工资单已不可见，请刷新后核对',403)
 annotatePay(db,data,u)
 const byId=new Map(data.map(x=>[x.id,x]))
 const people=new Map(db.all('SELECT id,version FROM employees WHERE id IN (SELECT employeeId FROM payroll WHERE id IN (SELECT value FROM json_each(?)))',ids).map(x=>[x.id,x.version]))
 for(const r of rows){
    const x=byId.get(r.id)
    ensure(x.version===r.version&&x.issue===r.issue&&x.receipt===r.receipt&&people.get(x.employeeId)===r.employeeVersion,'工资、回执或人员信息已变化，请刷新后重新核对',409)
 }
 const periods=[...new Set(data.map(x=>x.month))].sort()
 captureAccess(db,u,'工资明细',data.map(x=>x.employeeId),{channel:'导出',period:periods.length>2?[periods[0],periods.at(-1)].join(' 至 '):periods.join('、')})
 db.log(u.username,'导出工资单',periods.join('、')+' · '+rows.length+' 份 · 含工资金额和回执状态')
 return {count:data.length}
}
function accounts(db,u,{rows,today}){
 ensure(u.role==='admin','仅管理员可导出登录账号',403)
 ensure(today===now().slice(0,10),'已跨日，请刷新后再导出',409)
 const keys=requested(rows,5000)
 const actual=db.all(`SELECT e.id,e.version employeeVersion,a.version FROM accounts a JOIN employees e ON a.employeeId=e.id WHERE e.id IN (SELECT value FROM json_each(?))`,keys)
 const matches=new Map(actual.map(x=>[x.id,x]))
 ensure(rows.every(x=>{const current=matches.get(x.id);return current&&current.version===x.version&&current.employeeVersion===x.employeeVersion}),'账号或档案已变化，请刷新后再导出',409)
 captureAccess(db,u,'账号名单',rows.map(r=>r.id),{channel:'导出'})
 db.log(u.username,'导出登录账号',rows.length+' 条 · 含登录名、部门和角色')
 return {count:rows.length}
}
export function mountExports(app,db,auth){
 for(const [name,handler] of Object.entries({directory,payroll,accounts})){
   app.post('/api/exports/'+name,auth,(req,res)=>res.json(db.transaction(()=>handler(db,req.user,req.body))))
 }
}
