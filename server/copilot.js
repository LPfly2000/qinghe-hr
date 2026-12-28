// Employee self-service tools have no write operations. The UI is allowed to open
// an ordinary form; the standard API revalidates identity, dates, balances and routes.
import {day,ensure,now} from './db.js'
import {term,monthBounds} from './access.js'
import {leaveOptions,getSettings} from './flows.js'
import {requestList} from './lists.js'
import {dateWindow} from './dispatchIntent.js'
import {dayPattern} from '../shared/dispatchDates.js'
import {attendanceStatus} from './attendance.js'
import {leaveCalendar} from './leave.js'
import {monthlyReport} from './closing.js'
import {assistantSummary} from './assistants.js'
import {ask as askPolicy} from './policies.js'
import {scheduledExit} from './employment.js'
import {intent,times,draftFields} from './intent.js'
import {describeHalf,leaveDays} from '../shared/halfDay.js'
import {displayRequestStatus} from '../shared/workflow.js'

const link=(label,page,filter='')=>({label,page,filter})
const form=(label,key,row)=>({label,key,row})
const service=link('去员工服务台','员工服务')
const reply=(title,text,rows=[],actions=[])=>({title,text,rows,actions})
const pair=(label,value)=>({label,value:String(value)})
const minutes=n=>Math.floor(n/60)+' 小时 '+n%60+' 分钟'
const myself=(db,user)=>db.one('SELECT id,hireDate,shiftId FROM employees WHERE id=?',user.employeeId)
const typeOf=r=>r.leaveKind||r.type
function leave({db,user,today}){
 const balances=leaveOptions(db,user,user.employeeId).filter(x=>x.due>=today)
 const rules=getSettings(db).quotaKinds.join('、')
 return reply('我的假期余额',balances.length?'已扣除待审批占用，按到期日排列。请假时请选择能覆盖全部日期的额度。':'没有查到仍在有效期内的假期账户。'+(rules?rules+'需要有效额度。':'')+'如有疑问，请联系管理员。',
  balances.slice(0,8).map(x=>pair(x.title+' · 至 '+x.due,'可用 '+x.available+' 天，已用 '+x.used+' 天，在途 '+x.pending+' 天')),
  [link('核对假期账户','业务应用',{app:'leave',employeeId:user.employeeId}),form('我要请假','requests',{employeeId:user.employeeId,type:'请假',leaveKind:''})])
}
function schedule({db,user,q,today,stamp}){
 const {date,days,monthOnly}=times(q,today)
 ensure(days.length<=1&&!monthOnly,'一次查询一个开班日，请写明日期或星期')
 return {...scheduleForDay(db,user,date,stamp),period:{startDate:date,endDate:date}}
}
function scheduleForDay(db,user,date,stamp){
 const e=myself(db,user),exit=scheduledExit(db,e.id)
 if(date<e.hireDate||exit&&date>exit)return reply(date+' · 个人排班','所查日期不在当前任职范围内。')
 const row=db.one('SELECT * FROM attendance WHERE employeeId=? AND date=?',e.id,date)
 const s=db.byId('shifts',row?.shiftId||e.shiftId)
 const action=link('核对当日考勤','考勤管理',{date,employeeId:e.id})
 const interval=s.start+' 至 '+(s.end<s.start?'次日 ':'')+s.end
 if(!row)return reply(date+' · 尚未排班','当天没有正式排班，未排班不等于休息。打卡和请假按档案默认班次试算。',[pair('默认班次',s.name+' · '+interval)],[action])
 if(row.status==='休息'||row.status==='请假')return reply(date+' · '+row.status,'该开班日无需打卡。跨午夜的班次归入上一开班日。',[],[action])
 const a=attendanceStatus(row,s,stamp)
 const clock=side=>(a[side+'Day']?'次日 ':'')+(a[side+'Time']||'未打卡')
 return reply(date+' · '+s.name,describeHalf(s,row.leavePart)||interval+'，计划休息 '+s.breakMinutes+' 分钟。',
  [pair('当前记录',a.flags.length?a.flags.join('、'):a.status),pair('上班卡',clock('in')),pair('下班卡',clock('out'))],[action])
}
function attendancePeriod(q,today) {
 const tokens=q.match(dayPattern)||[]
 if(tokens.length>1 || tokens.some(t=>/^[上本这](周|星期)$|^(?:最近|近|过去)/.test(t))) {
   ensure(!/上上|下下|周末|星期末|星期中|周中/.test(q),'请写明要查的开班日或完整周次')
   const range=dateWindow({},q,today)
   ensure(range.startDate,range.answer)
   return {start:range.startDate,end:range.endDate}
 }
 const {month,date,days}=times(q.replace('现在','今天'),today)
 ensure(days.length<=1,'请一次查询一个开班日、连续区间或月份')
 const hint='实际考勤只能查到今天。未来安排可问“后天我上什么班”。'
 ensure(date<=today&&month<=today.slice(0,7),hint)
 if(days.length)return {start:date,end:date}
 const [start,next]=monthBounds(month)
 return {start,end:month===today.slice(0,7)?today:day(next,-1),month}
}
function attendance({db,user,q,today,stamp}){
 const {start,end,month}=attendancePeriod(q,today)
 const daily=!month&&start===end
 const label=month||(daily?start:start+' 至 '+end)
 const shifts=new Map(db.all('SELECT * FROM shifts').map(s=>[s.id,s]))
 const rows=db.all('SELECT * FROM attendance WHERE employeeId=? AND date>=? AND date<=? ORDER BY date DESC',user.employeeId,start,end)
    .map(row=>attendanceStatus(row,shifts.get(row.shiftId),stamp))
 const flagged=rows.filter(r=>r.flags.length)
 const late=flagged.filter(r=>r.flags.includes('迟到')).length
 const early=flagged.filter(r=>r.flags.includes('早退')).length
 const missed=flagged.filter(r=>r.flags.includes('缺卡')).length
 const duration=minutes(rows.reduce((n,r)=>n+r.workMinutes,0))
 const row=rows[0]
 const clock=side=>row[side+'Time']?(row[side+'Day']?'次日 ':'')+row[side+'Time']:'暂无记录'
 let text='所查期间未找到打卡或排班记录，不能据此判断出勤。'
 if(row){
   if(daily){
     text='按开班日查询，'+(row.flags.join('、')||row.status)+'。'
     if(!['休息','请假'].includes(row.status))text+='上班卡'+clock('in')+'，下班卡'+clock('out')+'。'
   }else text='按开班日统计，查到 '+rows.length+' 天记录，已记录工时 '+duration+'，异常 '+flagged.length+' 天。同一天可能有多项异常。'
 }
 const action=[]
 if(daily||month){
   action.push(link(daily?'查看当日考勤':'查看我的月明细','考勤管理',{date:start,mode:daily?'每日明细':'月度汇总',detail:!daily,employeeId:user.employeeId}))
 }else{
   for(let date=start;date<=end;date=monthBounds(date.slice(0,7))[1]){
     action.push(link('查看 '+date.slice(0,7)+' 考勤','考勤管理',{date,mode:'月度汇总',detail:true,employeeId:user.employeeId}))
   }
 }
 return {...reply(label+' · 我的考勤',text,rows.length?[pair('已记录工时',duration),pair('已批请假',rows.reduce((n,r)=>n+leaveDays(r),0)+' 天'),
   pair('异常 '+flagged.length+' 天','迟到 '+late+' 次，早退 '+early+' 次，缺卡 '+missed+' 天'),...flagged.slice(0,3).map(r=>pair(r.date,r.flags.join('、')))]:[],action),
   period:{startDate:start,endDate:end}}
}
function queue({db,user,tool}){
 const mine=tool==='applications',queue=mine?'我发起的':'待我审批'
 const {items,total}=requestList(db,user,{queue,pageSize:'5'})
 return reply(mine?'我的申请进度':'待我审批',total?'共 '+total+' 项，'+(mine?'先列最近发起的 5 项。':'优先列出等待较久的 5 项，请进入原单核对。'):'当前没有符合条件的申请。',
   items.map(r=>pair(r.startDate+' · '+typeOf(r),displayRequestStatus(r))),[link('查看'+queue+'申请','审批中心',{queue})])
}
function payslip({db,user,q,today}){
 const {month,days}=times(q,today)
 ensure(!days.length,'本项按月汇总，请提供一个月份，例如“上个月”或“2026-10”')
 const item=db.one(`SELECT p.id,m.receipt FROM payroll p LEFT JOIN pay_meta m ON p.id=m.id
   WHERE p.employeeId=? AND p.month=? AND p.status='已发布'`,user.employeeId,month)
 return reply(month+' · 我的工资条',item?'已发布 · '+(item.receipt||'待确认')+'。金额与明细仅在工资条中显示。发布状态不能证明资金已到账。':'尚未看到该月已发布的本人工资条。实际发放安排请向企业核实。',
  [],item?[form('查看本人工资条','payroll',{id:item.id})]:[service])
}
function headcount({db,user,q,today}){
 const {month,days}=times(q,today)
 ensure(!days.length,'本项按月汇总，请提供一个月份，例如“上个月”或“2026-10”')
 ensure(month<=today.slice(0,7),'未来人数尚不能确定，请查询本月或历史月份')
 const scope=user.role==='admin'?'全公司':user.department
 const summary=monthlyReport(db,user,month)
 const numbers=k=>summary.rows.reduce((n,r)=>n+(r[k]||0),0)
 return reply(scope+' · '+month,'统计至 '+summary.observedTo+(summary.lockedAt?'，取已锁定的月结快照。':'，数据可能随业务变动。')+(user.role==='manager'?'只汇总当前有权查看的部门成员。':'')+
   (summary.estimated?summary.estimated+' 人缺少历史任职记录，按当前档案参考。':''),
   [pair('在岗人数',numbers('head')+' 人'),pair('其中试用',numbers('trial')+' 人'),pair('当月入职',numbers('new')+' 人'),pair('当月离职',numbers('exits')+' 人')],
   [link('核对报表口径','人力报表',{month})])
}
function policy({db,user,q}){
 const found=askPolicy(db,user,{question:q})
 const citations=found.results.slice(0,3)
 return reply('现行制度原文',citations.length?'以下摘自你有权查阅的现行版本。请打开对应制度，核对适用范围和完整条款。':found.hint,
   citations.map(r=>pair(r.title+' · 第 '+r.edition+' 版 · 第 '+r.line+' 行',(r.before?'…':'')+r.text+(r.after?'…':''))),
   [...citations.map(r=>link('查看《'+r.title+'》','制度中心',{id:r.id})),service])
}
function todo({db,user}){
 const {insights}=assistantSummary(db,user)
 const groups=insights.filter(x=>x.pending).sort((a,b)=>b.pending-a.pending)
 return reply('我尚未核实的事项',groups.length?'列出未处理的提醒。不同核查项可能指向同一人或同一事项。':'当前没有待核实的提醒，暂缓或已核实的内容仍可回看。',
   groups.slice(0,8).map(x=>pair(x.name,x.pending+' 条')),groups.slice(0,3).map(x=>link('打开'+x.name,'智能助手',x.name)))
}
function draft({db,user,q,today}){
 const r=draftFields(q,today)
 ensure(r.type!=='补卡'||r.startDate<=today,'补卡日期不能晚于今天。未来安排可查询排班。')
 const e=myself(db,user),exit=scheduledExit(db,e.id)
 ensure(r.startDate>=e.hireDate&&(!exit||(r.endDate||r.startDate)<=exit),'日期超出当前任职范围，请核对')
 const until=r.endDate||r.startDate
 ensure(!db.one('SELECT 1 FROM month_closures WHERE locked=1 AND month BETWEEN ? AND ?',r.startDate.slice(0,7),until.slice(0,7)),'所选月份已锁定，请先联系人事核实')
 const base=[pair('开班日',r.startDate===until?r.startDate:r.startDate+' 至 '+until)]
 let intro='仅为你本人准备填写信息。打开表单后核对日期、补充事由并提交，当前未创建申请。'
 if(r.type==='请假'){
  const result=leaveCalendar(db,e,r.startDate,until,r.leavePart)
  if(!result.days||result.conflicts.length){
   return reply('需先核对排班',result.days?'打卡或已有假期与所选时段冲突。':'所选日期均已排休，无需请假。',base,[link('查看当日考勤','考勤管理',{date:result.conflicts[0]||r.startDate,employeeId:e.id})])
  }
  if(result.segment){
   const shift=db.byId('shifts',result.segment.shiftId)
   if(/上午|下午/.test(q))ensure(shift.start<'12:00'&&shift.end>'12:00'&&shift.start<shift.end,'该班次不适合按上午或下午描述，请改用前半班或后半班')
   base.push(pair('实际时段',result.segment.label))
  }
  base.push(pair('排班试算',result.days+' 天 · '+minutes(result.minutes)+(result.off.length?'，跳过 '+result.off.length+' 个休息日':'')))
  if(result.defaultDays)base.push(pair('使用默认班次',result.defaultDays+' 天未排班'))
  if(r.leaveKind&&getSettings(db).quotaKinds.includes(r.leaveKind)){
    base.push(pair('额度',r.leaveKind+'须选择有效账户，由你在表单中核对'))
    r.leaveKind=''
  }else base.push(pair('假种',r.leaveKind||'请在表单中选择'))
 }else if(r.type==='加班')base.push(pair('时长',r.hours?r.hours+' 小时':'请在表单中填写'))
 return reply('起草'+r.type+'申请',intro,base,[form('打开'+r.type+'表单','requests',{...r,employeeId:e.id})])
}

// Each registration pairs a single operation with its own clearance and source.
// Never accept a role, employee id, destination, SQL or form command from a caller.
export const copilotTools=Object.freeze({
 leave:{example:'我的假期还剩几天',source:'本人有效假期账户和审批占用',run:leave},
 schedule:{example:'我明天上什么班',source:'本人考勤、排班及档案默认班次',run:schedule},
 attendance:{example:'我本月有哪些考勤异常',source:'本人考勤月明细',run:attendance},
 applications:{example:'我的申请进度',source:'审批中心 · 我发起的',run:queue},
 draft:{example:'明天请前半班假',source:'本人排班与申请规则',run:draft},
 policy:{example:'忘记打卡怎么办',source:'制度中心 · 对我生效',run:policy},
 review:{example:'待我审批的有哪些',source:'审批中心 · 待我审批',leader:true,run:queue},
 headcount:{example:'本月在岗多少人',source:'人力报表 · 当月汇总',leader:true,run:headcount},
 payslip:{example:'上个月工资条发了吗',source:'本人已发布工资条',run:payslip},
 todo:{example:'还有哪些待核实事项',source:'智能助手 · 个人核查清单',run:todo},
 protect:{source:'操作范围',run:()=>reply('请到对应业务页面核对','这里可以查本人的常用记录、制度和有权限的汇总信息，或起草一份申请。涉及人员评价、金额、审批和变更的事项需在原页面核实办理。',[],[service])}
})
export function examples(user){
 return Object.entries(copilotTools).filter(([,tool])=>tool.example&&(!tool.leader||user.role!=='staff')).map(([id,t])=>({id,example:t.example}))
}
export function answer(db,user,input) {
 ensure(input&&typeof input==='object'&&Object.keys(input).length===1&&typeof input.question==='string','只接收一条问题文本')
 const q=term(input.question,140)
 ensure(q,'请输入问题')
 const tool=intent(q)
 const entry=copilotTools[tool]
 const stamp=now()
 ensure(!entry.leader||user.role==='admin'||user.role==='manager','当前身份只能查询本人记录。请试试“我的申请进度”或“我的假期还剩几天”。',403)
 const result=entry.run({db,user,tool,q:q.normalize('NFKC').replace(/\s+/g,''),stamp,today:stamp.slice(0,10)})
 return {...result,tool,source:entry.source,at:stamp}
}
export function mountCopilot(app,db,auth){
 app.post('/api/assistants/ask',auth,(req,res)=>res.json(answer(db,req.user,req.body)))
}
