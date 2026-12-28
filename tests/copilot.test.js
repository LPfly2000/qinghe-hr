import {test} from 'node:test'
import assert from 'node:assert/strict'
import {fixture} from './fixture.mjs'
import {intent,times,draftFields} from '../server/intent.js'
import {day} from '../server/db.js'
const ask=(client,question,expected=200)=>client('assistants/ask',{question},expected)

test('员工、主管、管理员的常用问法都能按登记的工具响应，查询不写记录',async t=>{
 const f=await fixture(t),{a,m,s}=await f.roles()
 const before=f.db.revision()
 for(const c of [s,m,a]){
   const {questionExamples}=await c.page('智能助手')
   assert.equal(questionExamples.length,c===s?8:10)
   for(const {example,id} of questionExamples){
    const result=await ask(c,example)
    assert.equal(result.tool,id,example)
    assert.ok(result.source&&result.at)
    assert.ok(result.rows.every(x=>x.value&&x.label))
   }
 }
 assert.equal(f.db.revision(),before)
})
test('只接收一条短问题，拒绝指定员工或角色，不输出薪酬数额、手机号或审批动作',async t=>{
 const f=await fixture(t),s=await f.login('staff')
 for(const body of [{question:'我的申请',employeeId:'e1'},{question:'我的申请',role:'admin'},{question:['a']},{},{question:' '},{question:'我'.repeat(141)},{question:'\0'}])await s('assistants/ask',body,400)
 for(const q of ['批准全部申请','替他请年假','删除员工','自动提交加班申请','查询银行卡','帮我撤回请假','工资多少','给张三加薪'])assert.equal((await ask(s,q)).tool,'protect')
 await ask(s,'待我审批的有哪些',403)
 await ask(s,'全公司有多少人',403)
 const r=await ask(s,'上个月工资条发了吗')
 assert.equal(r.actions[0].row.id,'p12')
 assert.equal(r.rows.length,0)
 assert.doesNotMatch(JSON.stringify(r),/total|salary|base|bonus|deduction|[￥¥]/)
 assert.equal((await ask(s,'本月工资单')).actions[0].page,'员工服务')
})
test('主管汇总只含获授权成员，员工只看自己。审批搜索使用精确员工编号',async t=>{
 const f=await fixture(t),{a,m,s}=await f.roles()
 const n=async c=>parseInt((await ask(c,'本月在岗多少人')).rows[0].value,10)
 const reviewed=await n(m)
 assert.equal(reviewed,f.db.one("SELECT count(*) AS n FROM employees WHERE department='生产部'").n)
 assert.ok(await n(a)>reviewed)
 const id=f.db.one('SELECT employeeId FROM requests LIMIT 1').employeeId
 const target=await a('list/requests?employeeId='+id)
 assert.ok(target.total>0&&target.items.every(r=>r.employeeId===id))
 const none=await s('list/requests?employeeId=e1')
 assert.equal(none.total,0)
 assert.equal((await ask(s,'昨天缺卡了吗')).actions[0].filter.date,day(f.today,-1))
 assert.equal((await ask(s,'上个月有哪些考勤异常')).actions[0].filter.mode,'月度汇总')
})
test('原文引用指向现行版本和行号，撤回后不可继续引用',async t=>{
 const f=await fixture(t),s=await f.login('staff')
 const result=await ask(s,'忘记打卡怎么办')
 assert.match(result.rows[0].label,/第 1 版 · 第 \d+ 行/)
 const id=result.actions[0].filter.id
 assert.ok(f.db.byId('policy_versions',id).content.includes(result.rows[0].value))
 f.db.run("UPDATE policy_versions SET status='已撤回' WHERE id=?",id)
 const after=await ask(s,'忘记打卡怎么办')
 assert.ok(after.actions.every(a=>a.filter?.id!==id))
})
test('起草半班、补卡、加班只回填本人信息。休息日与关账月不生成错误草稿',async t=>{
 const f=await fixture(t),{db,today}=f,s=await f.login('staff')
 const next=day(today,1)
 const part=await ask(s,'明天请前半班假')
 assert.match(part.text,/未创建/)
 assert.deepEqual(part.actions[0].row,{employeeId:'e12',startDate:next,endDate:next,type:'请假',leavePart:'first',leaveKind:''})
 assert.equal((await ask(s,'昨天申请补卡')).actions[0].row.startDate,day(today,-1))
 assert.equal((await ask(s,'明天申请加班１.５小时')).actions[0].row.hours,1.5)
 db.put('attendance',{id:'rest-test',date:next,employeeId:'e12',shiftId:'early',status:'休息',inTime:'',outTime:''})
 assert.equal((await ask(s,'明天请前半班假')).actions[0].page,'考勤管理')
 await ask(s,'下周给我排班',400)
 await ask(s,'后天和大后天请事假',400)
 await ask(s,'上个月申请请假',400)
 await ask(s,'上个月和本月工资单',400)
 const month=next.slice(0,7)
 db.run('INSERT INTO month_closures(month,locked,actor,reason,changedAt,version,snapshot) VALUES(?,1,?,?,?,1,?)',month,'测试','锁月',today,'{}')
 await ask(s,'明天申请加班1小时',400)
})
test('相对日期按周一开周。校验跨年、闰年、无效日、多个区间和不明确时数',()=>{
 const today='2028-01-01'
 assert.equal(times('上个月',today).month,'2027-12')
 assert.equal(times('下月','2027-12-30').month,'2028-01')
 assert.equal(times('星期一',today).date,'2027-12-27')
 assert.equal(times('下周日',today).date,'2028-01-09')
 assert.equal(times('下星期天',today).date,'2028-01-09')
 assert.equal(times('2月29号',today).date,'2028-02-29')
 assert.equal(times('3月4日',today).date,'2028-03-04')
 assert.equal(times('2027-07',today).month,'2027-07')
 assert.equal(draftFields('后天请陪产假',today).leaveKind,'陪产假')
 assert.equal(draftFields('明天请两天年假',today).endDate,'2028-01-03')
 assert.equal(draftFields('明天至大后天请假',today).endDate,'2028-01-04')
 for(const q of ['2027年2月29号','下周排班','2028-13-10','2028/2/31','0月','13月','月底','五天后','下下周五','今年3月'])assert.throws(()=>times(q,today),q)
 for(const q of ['请假','明天上午下午请假','明天请两小时假','明天请半天假','明天请1.5天假','明天请一天半假','明天请假11点','明天加班1小时半','明天加班-1小时','明天申请加班和补卡','明天至后天请一天假','后天到明天请假','明天加班0.001小时','明天请病假年假'])assert.throws(()=>draftFields(q,today),q)
 assert.equal(intent('下周五休年假'),'draft')
 assert.equal(intent('请假通过了吗'),'applications')
})
