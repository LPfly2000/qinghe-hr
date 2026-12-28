// 500 different people, a full 31-day month. Generate fixture in SQLite,
// calculate an independent integer-fen oracle in JS, then use production HTTP.
import {fixture} from '../tests/fixture.mjs'
import {mkdtempSync,rmSync,statSync} from 'node:fs'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {randomUUID} from 'node:crypto'
import {fen} from '../shared/pay.js'
import assert from 'node:assert/strict'
const dir=mkdtempSync(join(tmpdir(),'qh-month-load-'))
const file=join(dir,'sample.sqlite')
const plan='payroll/plans'
const timings={}
async function measure(key,fn){
 const start=performance.now()
 const result=await fn()
 timings[key]=Math.round(performance.now()-start)
 return result
}
const secret=randomUUID()
let f
try{
 f=await fixture(null,{file,demo:false,password:secret})
 const {db,today}=f
 const period=Number(today.slice(0,4))-1+'-01'
 const first=period+'-01'
 const ids=Array.from({length:500},(_,i)=>'e'+(i+1))
 db.transaction(()=>{
   db.run('UPDATE employees SET salary=5000.01,hireDate=?',first)
   db.put('shifts',{id:'night',name:'跨日班',start:'20:00',end:'05:00',breakMinutes:60})
   for(let i=2;i<=500;i++)db.put('employees',{id:'e'+i,code:'T'+String(i).padStart(4,'0'),name:'生产员工'+i,department:'管理部',hireDate:first,shiftId:i%2?'day':'night',salary:5000+i/100,status:'正式',contractEnd:'',phone:'',position:'员工',level:'P1'})
   db.run(`WITH RECURSIVE days(i) AS (SELECT 0 UNION ALL SELECT i+1 FROM days WHERE i<30)
    INSERT INTO attendance (id,employeeId,date,shiftId,inTime,outTime,status,outDay)
    SELECT e.id||'-'||days.i, e.id, date(?,'+'||days.i||' days'), e.shiftId,
      CASE WHEN days.i%7>4 THEN '' WHEN e.shiftId='night' THEN '20:00' ELSE '09:00' END,
      CASE WHEN days.i%7>4 THEN '' ELSE printf('%02d:%02d',CASE WHEN e.shiftId='night' THEN 5 ELSE 18 END,(CAST(substr(e.id,2) AS INTEGER)+days.i)%7) END,
      CASE WHEN days.i%7>4 THEN '休息' ELSE '' END,CASE WHEN e.shiftId='night' AND days.i%7<5 THEN 1 ELSE 0 END
      FROM employees e CROSS JOIN days`,first)
 })
 assert.equal(db.one('SELECT COUNT(*) n FROM attendance').n,15500)
 const oracle=new Map()
 for(let i=1;i<=500;i++){
   let minutes=0,days=0
   for(let d=0;d<31;d++)if(d%7<5){minutes+=480+(i+d)%7;days++}
   const cents=500000+i+days*821+(i%2===0?days*1452:0)+Math.floor((minutes*527+30)/60)+2513
   oracle.set('e'+i,{minutes,cents})
 }
 const total=[...oracle.values()].reduce((sum,x)=>sum+x.cents,0)
 const a=await f.login()
 const chosen=await a(plan+'/configure',{name:'500 人整月量测',reason:'班次月度核对示例',lines:[{label:'餐补',source:'days',price:8.21},{label:'跨夜津贴',source:'nights',price:14.52},{label:'工时补贴',source:'hours',price:5.27},{label:'通勤',source:'fixed',price:25.13}]})
 const b={month:period,planId:chosen.id,version:1,employeeIds:ids}
 const preview=await measure('previewMs',()=>a(plan+'/preview',b))
 assert.equal(preview.summary.count,500)
 assert.equal(preview.summary.total,total)
 for(const [i,row]of preview.rows.entries()){
   const probe=oracle.get(ids[i])
   assert.equal(row.outputs[2].minutes,probe.minutes)
   assert.equal(row.after.total,probe.cents)
 }
 const write={...b,token:preview.token,acknowledge:true,reason:'独立逐项核对至分'}
 const saved=await measure('writeMs',()=>a(plan+'/commit',write))
 assert.equal(saved.summary.total,total)
 assert.equal((await a(plan+'/commit',write)).replayed,true)
 const repeat=await measure('repeatMs',()=>a(plan+'/preview',b))
 assert.equal(repeat.summary.unchanged,500)
 assert.ok(!repeat.token)
 const drafts=db.all('SELECT * FROM payroll WHERE month=?',period)
 assert.equal(drafts.length,500)
 assert.equal(db.one('SELECT COUNT(*) n FROM pay_plan_sources').n,2000)
 const input={ids:drafts.map(x=>x.id),importId:saved.id}
 const publish=await measure('checkMs',()=>a('payroll/preview',input))
 assert.equal(publish.summary.total,total)
 {
   const posted=await measure('publishMs',()=>a('payroll/publish',{...input,reason:'发放工资单供员工核对',token:publish.token}))
   assert.equal(posted.count,500)
 }
 const close=await measure('monthMs',()=>a('closing?month='+period))
 assert.equal(close.totals.netFen,total)
 assert.equal(close.totals.paid,500)
 assert.deepEqual(close.blockers,[])
 assert.equal(close.people.length,500)
 for(const r of close.people){
   assert.equal(r.netFen,oracle.get(r.id).cents)
   assert.equal(r.minutes,oracle.get(r.id).minutes)
 }
 const locked=await measure('lockMs',()=>a('closing',{month:period,token:close.token,lock:true,acknowledge:true,reason:'500 人独立对账'}))
 assert.equal(locked.locked,true)
 assert.equal(db.one("SELECT COUNT(*) n FROM payroll WHERE status='已发布'").n,500)
 for(const slip of db.all('SELECT employeeId,total FROM payroll'))assert.equal(fen(slip.total),oracle.get(slip.employeeId).cents)
 await f.close()
 f=await fixture(null,{file,demo:false})
 const again=await (await f.login('admin',secret))('closing?month='+period)
 assert.equal(again.locked,true)
 assert.deepEqual(again.people,close.people)
 assert.equal(f.db.one('PRAGMA integrity_check').integrity_check,'ok')
 assert.deepEqual(f.db.all('PRAGMA foreign_key_check'),[])
 console.log(JSON.stringify({period,employees:500,personDays:15500,components:2000,totalFen:total,persistedBytes:statSync(file).size,...timings}))
 console.log('通过 · 500 人 × 31 天，试算、保存、重试、发布、月结和重启均核对到分')
}finally{await f?.close();rmSync(dir,{recursive:true,force:true})}
