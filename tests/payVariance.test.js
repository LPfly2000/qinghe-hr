import {test} from 'node:test'
import assert from 'node:assert/strict'
import {day} from '../server/db.js'
import {comparePays} from '../server/payVariance.js'
import {computePay,paySide,payLabel} from '../shared/pay.js'
import {fixture} from './fixture.mjs'
const path='payroll/variance'
const list=(a,month,status)=>a(path+'?month='+month,undefined,status)
const item=async(a,month,id='e12')=>(await a(path+'?'+new URLSearchParams({month,employeeId:id}))).item
const prepare=(month,x,outcome='待跟进')=>({month,employeeId:x.id,revision:x.revision,outcome,reason:'核对备注，仅内部可见'})
const mark=(a,month,x,outcome,status)=>a(path+'/note',prepare(month,x,outcome),status)
const setup=async t=>{
 const f=await fixture(t),{a,m,s}=await f.roles()
 const month=f.today.slice(0,7),prior=day(month+'-01',-1).slice(0,7)
 return {...f,a,s,m,month,prior}
}
test('逐分计算变化，增减相抵也显示；同义扣款方向、重复命名和不可见分隔均受约束',()=>{
 const before={total:1000,base:1000,bonus:0,deduction:0,components:'[]'}
 const after={...before,bonus:22.5,deduction:22.5,components:JSON.stringify([{label:'加班费',amount:22.50,side:'plus'},{label:'个税',amount:22.5,side:'minus'}])}
 const d=comparePays(before,after)
 assert.ok(d.sameTotal)
 assert.equal(d.gap,0)
 assert.equal(d.delta,0)
 assert.deepEqual(d.lines.map(x=>[x.label,x.change]),[['加班费',2250],['个人所得税',-2250]])
 assert.equal(paySide('实扣社保'),'minus')
 assert.equal(payLabel('个人 社保'),'社保个人部分')
 for(const label of ['个人社保','实扣公积金','实扣个税','公积金个人部分','个\u200b税']){
   assert.throws(()=>computePay({base:500,components:[{label,side:'plus',amount:10}]}),/扣减/)
   assert.throws(()=>computePay({base:500,components:[label,payLabel(label)].map(label=>({label,side:'minus',amount:5}))}),/重复/)
 }
 const weird=comparePays(before,{...after,total:1001})
 assert.equal(weird.gap,100)
})
test('逐人跟进阻止漏核工资发布，解决后复核迹可查；原凭据不会覆盖他人处理',async t=>{
 const {a,m,s,month,db,login}=await setup(t)
 const me=await item(a,month)
 const body=prepare(month,me)
 for(const role of [m,s]){
   await list(role,month,403)
   await role(path+'/note',body,403)
   await role(path+'/export',{month,ids:['e12']},403)
 }
 const b=await login()
 const reports=await Promise.all([a(path+'/note',body,null),b(path+'/note',body,null)])
 assert.deepEqual(reports.map(r=>r.status).sort(),[200,409])
 const next=await item(a,month)
 assert.equal(next.status,'待跟进')
 assert.equal(next.history.length,1)
 assert.equal((await a('closing?month='+month)).blockers.some(x=>x.includes('工资变动')),true)
 const {slip}=await a('payroll/item?id=p12d')
 await a.save('payroll',{...slip,status:'已发布'},409)
 await a('payroll/preview',{ids:[slip.id]},409)
 await mark(a,month,me,'已核对',409)
 await mark(a,month,next,'已核对')
 const ready=await item(a,month)
 assert.equal(ready.status,'已核对')
 const preview=await a('payroll/preview',{ids:[slip.id]})
 await a('payroll/publish',{ids:[slip.id],token:preview.token,reason:'差异经复核'})
 assert.equal((await item(a,month)).status,'已核对')
 const own=await s('payroll/item?id=p12d')
 assert.equal(own.comparison.before,me.before)
 assert.equal(own.comparison.after,me.after)
 assert.ok(!JSON.stringify(own).includes('核对备注'))
 assert.equal((await item(a,month)).history.length,2)
 assert.throws(()=>db.run('DELETE FROM pay_variance_notes'),/不可删除/)
 assert.throws(()=>db.run("UPDATE pay_variance_notes SET actor=''"),/不可更改/)
})
test('更改单项触发复核，即使合计不变；导出须核对版本和本人身份',async t=>{
 const {a,month,db}=await setup(t)
 const original=await item(a,month)
 await mark(a,month,original,'已核对')
 const batch=await list(a,month)
 const args={month,ids:['e12'],token:batch.token}
 await a(path+'/export',args)
 await a(path+'/export',{...args,ids:['e12','e12']},409)
 await a(path+'/export',{...args,ids:['unknown']},409)
 const {slip}=await a('payroll/item?id=p12d')
 await a.save('payroll',{...slip,bonus:111.11,deduction:111.11})
 await a(path+'/export',args,409)
 const updated=await item(a,month)
 assert.equal(updated.status,'需复核')
 assert.equal(updated.after,original.after)
 assert.equal(db.one("SELECT count(*) n FROM logs WHERE action='导出工资变动核对表'").n,1)
})
test('已发布基准只取上期、缺少工资名单可见，待跟进阻止关账而不影响员工确认，锁月后核对只读',async t=>{
 const {a,s,prior}=await setup(t)
 const first=await item(a,prior)
 assert.equal(first.before,null)
 assert.ok(first.flags.includes('上月无已发单'))
 const mine=await s('payroll/item?id=p12')
 assert.equal(mine.comparison,null)
 await mark(a,prior,first)
 const query=()=>a('closing?month='+prior)
 const locked=await query()
 const seal=(summary,status=200)=>a('closing',{month:prior,token:summary.token,acknowledge:true,lock:true,reason:'盘点'},status)
 await seal(locked,409)
 await mark(a,prior,await item(a,prior),'已核对')
 await seal(await query())
 await mark(a,prior,await item(a,prior),'待跟进',409)
 const month=day(prior+'-01',65).slice(0,7)
 const missing=await item(a,month)
 assert.ok(missing.flags.includes('本月无单'))
 assert.equal(missing.before,null,'上个工资月尚未发布的草稿不得折算为基准')
})
test('历史工资曾混用别名，福利对账汇总全部扣减并标记异常，不重写原单',async t=>{
 const {a,db,month}=await setup(t)
 const {id:planId}=await a('benefits/plan',{action:'create',name:'模拟福利',location:'测试',effective:month,items:[{kind:'社保',label:'模拟',ownRate:'1.5',companyRate:'2'}],reason:'示例'})
 for(const action of ['增员','登记','公开']){
   const body={month,employeeIds:['e12'],action,...(action==='增员'?{planId,socialBase:1500,fundBase:0}:{})}
   const p=await a('benefits/preview',body)
   await a('benefits/commit',{...body,token:p.token,confirmRisk:true,acknowledge:true,reason:'逐项核实'})
 }
 const {slip}=await a('payroll/item?id=p12d')
 await a.save('payroll',{...slip,components:[{label:'社保个人部分',side:'minus',amount:22.5}]})
 const check=async()=> (await a('benefits/board?month='+month)).roster.find(r=>r.id==='e12').comparison
 assert.equal((await check()).status,'一致')
 // Simulate a historical v1 record pre-dating canonical labels.
 const legacy=[{label:'个人社保',side:'minus',amount:22.5},{label:'社保个人部分',side:'minus',amount:22.5}]
 db.run("UPDATE pay_meta SET components=? WHERE id='p12d'",JSON.stringify(legacy))
 db.run("UPDATE payroll SET deduction=45,total=base+bonus-45 WHERE id='p12d'")
 const result=await check()
 assert.equal(result.status,'重复扣项')
 assert.equal(result.lines[0].deducted,4500)
 assert.equal(result.lines[0].delta,2250)
 assert.equal(db.one("SELECT components FROM pay_meta WHERE id='p12d'").components,JSON.stringify(legacy))
})
