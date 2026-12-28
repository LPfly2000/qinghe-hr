import assert from 'node:assert/strict'
import {test} from 'node:test'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {readFileSync} from 'node:fs'
import Ajv from 'ajv/dist/2020.js'
import {fixture} from './fixture.mjs'
import {day} from '../server/db.js'
import {QingheClient} from '../sdk/index.js'
const scope='attendance:import'
async function setup(t){
 const f=await fixture(t),a=await f.login()
 const grant=async(username='admin',scopes=[scope],status=200)=>{
   const r=await a('keys',{name:'厂区 A · 模拟设备',username,scopes,expires:day(f.today,2)},status)
   if(status!==200)return r
   return {token:r.token,client:new QingheClient({baseUrl:f.root,token:r.token})}
 }
 const c=await grant()
 const punch=(kind='IN',time='08:05:12',code='QH0012',offset=-41)=>({kind,stamp:day(f.today,offset)+' '+time,code})
 const list=[punch(),punch('OUT','17:06:09')]
 const rows=()=>f.db.all('SELECT * FROM attendance WHERE employeeId=? AND date=?','e12',day(f.today,-41))
 return {...f,...c,rows,grant,punch,list,a}
}
const rejected=(promise,status=409)=>assert.rejects(promise,e=>e.status===status)
const key='plant-A.2026.001'
test('设备令牌只准导入打卡，部门主管不得签发。预检无考勤落库，正式提交按分入账且只处理一次',async t=>{
 const {db,client,grant,list,rows}=await setup(t)
 await grant('manager',[scope],403)
 await grant('staff',[scope],403)
 await rejected(client.list('employees'),403)
 const read=await grant('admin',['attendanceDetails:read'])
 await rejected(read.client.previewPunches(list),403)
 const before=db.one('SELECT COUNT(*) n FROM attendance_history').n
 const preview=await client.previewPunches([...list,list[0]])
 assert.equal(preview.duplicates,1);assert.equal(preview.count,1)
 assert.equal(rows().length,0)
 assert.equal(db.one('SELECT COUNT(*) n FROM attendance_history').n,before)
 assert.doesNotMatch(JSON.stringify(preview),/林晓雨|QH0012|08:05:/)
 const data=[...list,list[0]]
 const [first,second]=await Promise.all([client.submitPunches(data,preview.previewId,key),client.submitPunches(data,preview.previewId,key)])
 assert.notEqual(first.replayed,second.replayed)
 assert.deepEqual(first.data,second.data)
 assert.equal(rows().length,1)
 assert.equal(rows()[0].inTime,'08:05')
 assert.equal(rows()[0].outTime,'17:06')
 assert.equal(db.one('SELECT COUNT(*) n FROM attendance_history').n,before+1)
 const after=await client.previewPunches(list)
 assert.equal(after.previewId,null);assert.equal(after.unchanged,1)
 await rejected(client.submitPunches(data,preview.previewId,key+'x'))
})
test('预检绑定密钥、事件顺序、有效期和考勤版本，任一行冲突时整批回滚',async t=>{
 const {client,grant,db,list,rows,punch}=await setup(t)
 const b=await grant()
 const more=[...list,punch('IN','08:00:00','QH0013')]
 const p=await client.previewPunches(more)
 assert.ok(p.previewId)
 await rejected(b.client.submitPunches(more,p.previewId,key))
 await rejected(client.submitPunches(more.toReversed(),p.previewId,key))
 db.run('UPDATE device_previews SET expires=? WHERE id=?',Date.now(),p.previewId)
 await rejected(client.submitPunches(more,p.previewId,key))
 const p1=await client.previewPunches(more)
 const conflict=await b.client.previewPunches([more[2]])
 await b.client.submitPunches([more[2]],conflict.previewId,key)
 await rejected(client.submitPunches(more,p1.previewId,key))
 assert.equal(rows().length,0)
 const ready=await client.previewPunches(more)
 await client.submitPunches(more,ready.previewId,key)
 await rejected(client.submitPunches(list,ready.previewId,key))
})
test('未知工号、休息、锁月、重复异值和将来时间不会被静默写入，方向按次日下班归夜班',async t=>{
 const {client,db,today,punch,list,rows}=await setup(t)
 const date=day(today,-41)
 await rejected(client.previewPunches([punch('IN','09:12','QH0012',1)]),400)
 await rejected(client.previewPunches([{...punch(),stamp:'2025-02-29 08:04'}]),400)
 await assert.rejects(client.previewPunches([{...punch(),geo:'其他'}]),TypeError)
 const invalid=await client.previewPunches([...list,punch('IN','07:40'),punch('IN','08:00','INVALID')])
 assert.equal(invalid.errorCount,2)
 assert.deepEqual(invalid.errors.map(x=>x.index),[3,4])
 assert.equal(invalid.previewId,null);assert.equal(rows().length,0)
 const e=db.one("SELECT code,id FROM employees WHERE shiftId='night' AND status='正式' LIMIT 1")
 const night=[punch('IN','20:01',e.code),punch('OUT','05:06',e.code,-40)]
 const p=await client.previewPunches(night)
 assert.equal(p.count,1)
 await client.submitPunches(night,p.previewId,key)
 const line=db.one('SELECT * FROM attendance WHERE employeeId=? AND date=?',e.id,date)
 assert.equal(line.outDay,1)
 assert.equal(line.outTime,'05:06')
 const changed=await client.previewPunches([punch('IN','20:04',e.code)])
 assert.equal(changed.errorCount,1)
 db.put('attendance',{id:'test-rest',employeeId:'e12',date,shiftId:'early',inTime:'',outTime:'',status:'休息'})
 assert.ok((await client.previewPunches(list)).errors[0].message.includes('休息'))
 db.run('INSERT INTO month_closures(month,locked,actor,reason,changedAt,version,snapshot) VALUES(?,1,?,?,?,1,?)',date.slice(0,7),'测试','锁月',today,'{}')
 assert.ok((await client.previewPunches(list)).errors[0].message.includes('月结'))
})
test('OpenAPI 逐项校验与 Python 客户端向独立进程测试库提交，重复取同一回执',async t=>{
 const {root,token,list,client,rows}=await setup(t)
 const spec=JSON.parse(readFileSync('docs/openapi.json'))
 const ajv=new Ajv({strict:false,validateFormats:false})
 function check(schema,data){
   const verify=ajv.compile({components:spec.components,...schema})
   assert.ok(verify(data),JSON.stringify(verify.errors))
 }
 const {stdout}=await promisify(execFile)(process.env.PYTHON||'python3',['-B','-c',`
import os,json
from qinghe import QingheClient
c=QingheClient(os.environ['ROOT'],os.environ['QH_TOKEN'])
items=json.loads(os.environ['LINES'])
p=c.preview_punches(items)
s=c.submit_punches(items,p['previewId'],'node-python-001')
again=c.submit_punches(items,p['previewId'],'node-python-001')
assert not s['replayed'] and again['replayed'] and s['data']==again['data']
print(json.dumps([p,s['data']]))
`],{cwd:'sdk',env:{...process.env,ROOT:root,QH_TOKEN:token,LINES:JSON.stringify(list)}})
 const [p,s]=JSON.parse(stdout)
 for(const [path,result,input] of [['/punches/preview',p,{punches:list}],['/punches',s,{punches:list,previewId:p.previewId}]]){
   const action=spec.paths[path].post
   check(action.requestBody.content['application/json'].schema,input)
   check(action.responses[200].content['application/json'].schema,{data:result})
 }
 assert.equal((await client.submitPunches(list,p.previewId,'node-python-001')).replayed,true)
 assert.equal(rows().length,1)
})
