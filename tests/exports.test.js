import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from './fixture.mjs'
import {directoryPresets} from '../shared/exportFields.js'
test('花名册默认不发薪资，导出前重新验证字段、员工范围、记录版本和操作日志',async t=>{
 const f=await fixture(t);const {a,m,s}=await f.roles()
 const directory=await a.page('员工档案')
 assert.ok(directory.employees.every(e=>!('salary'in e)))
 const employee=directory.employees.find(e=>e.id==='e12')
 const team=[{id:employee.id,version:employee.version}]
 const send=(call,fields,rows=team,status=200)=>call('exports/directory',{fields,rows},status)
 const staff=await send(s,directoryPresets.花名册)
 assert.ok(staff.items.length===1&&staff.items[0].includes(employee.code)&&!staff.header.includes('手机'))
 await send(s,['code','salary'],team,403)
 await send(m,['code','salary'],team,403)
 await send(a,['code','role'],team,400)
 await send(a,['code','code'],team,400)
 await send(a,['code'],[...team,...team],400)
 await send(m,['code'],[...team,{id:'e1',version:1}],403)
 const admin=await send(a,['code','salary'])
 assert.equal(admin.items[0][1],f.db.byId('employees','e12').salary)
 const log=f.db.one("SELECT * FROM logs WHERE action='导出员工档案' ORDER BY rowid DESC LIMIT 1")
 assert.ok(log.detail.includes('基本工资')&&!log.detail.includes(String(admin.items[0][1])))
 f.db.run("UPDATE employees SET phone='18000000000' WHERE id='e12'")
 await send(a,['name','phone'],team,409)
 assert.equal(f.db.one("SELECT COUNT(*) AS n FROM logs WHERE action='导出员工档案'").n,2)
})
test('批量工资文件生成前验证当前工资与员工版本，非管理员仅可导出本人已发布工资',async t=>{
 const f=await fixture(t);const {a,m,s}=await f.roles()
 const data=await a.page('薪酬管理')
 const slip=data.payroll.find(r=>r.employeeId==='e12'&&r.status==='已发布')
 const {id,version,issue,receipt}=slip
 const rows=[{id,version,issue,receipt,employeeVersion:f.db.byId('employees','e12').version}]
 await a('exports/payroll',{rows})
 await s('exports/payroll',{rows})
 await m('exports/payroll',{rows},403)
 const token=(await s('payroll/item?id='+id)).token
 await s('payroll/respond',{id,token,action:'有疑问',note:'请核算'})
 await a('exports/payroll',{rows},409)
 assert.equal(f.db.one("SELECT COUNT(*) AS n FROM logs WHERE action='导出工资单'").n,2)
})
