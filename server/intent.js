// A small, local grammar. Ambiguous days and unsupported operations never execute.
import {day,ensure} from './db.js'
import {asksPolicy,attendanceWords} from '../shared/attendanceLanguage.js'
import {kinds} from '../shared/workflow.js'
const namedDates={'大后天':3,'后天':2,'明天':1,'明日':1,'今天':0,'今日':0,'昨天':-1,'昨日':-1,'前天':-2,'大前天':-3}
const numeric={'一':1,'两':2,'二':2,'三':3,'四':4,'五':5,'六':6,'七':7,'八':8,'九':9,'十':10}
const weekDay='一二三四五六日'
const pad=n=>String(n).padStart(2,'0')
const daysPattern=/大后天|大前天|后天|明天|明日|今天|今日|昨天|昨日|前天|[上下本这]?(?:周|星期)[一二三四五六日天]|(?<!\d)\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}(?!\d)[日号]?|(?<![\d年])\d{1,2}月\d{1,2}(?!\d)[日号]?/g
const monthPattern=/上个?月|下个?月|本月|这个?月|(?<!\d)(?:\d{4}年)?\d{1,2}月|(?<!\d)\d{4}-\d{2}(?!\d)/g
const vague=/明早|明晚|明上午|明下午|明儿|今晚|昨晚|今早|后日|上上|下下|[上这本下]个?(?:周|星期)|周末|周中|礼拜|月底|月初|节日|春节|国庆|元旦|清明|中秋|端午|[去本明后今]年|季度|最近|过去|近[零一二两三四五六七八九十0-9]|年初|年底|\d+[号年月日]|\d+[./-]\d+/
const clarify='请写明日期，例如“明天”“下周五”或“2027-03-12”'
function parseDay(token,today){
 if(Object.hasOwn(namedDates,token))return day(today,namedDates[token])
 if(/周|星期/.test(token)){
   const shift=token.startsWith('下')?7:token.startsWith('上')?-7:0
   const idx=(new Date(today).getUTCDay()+6)%7
   return day(today,shift+weekDay.indexOf(token.at(-1).replace('天','日'))-idx)
 }
 const parts=token.replace(/[日号]$/,'').split(/[年月/.-]/)
 const date=[parts.length===3?parts[0]:today.slice(0,4),pad(parts.at(-2)),pad(parts.at(-1))].join('-')
 ensure(/^(19|20|21)\d\d-/.test(date)&&Number.isFinite(Date.parse(date))&&day(date,0)===date,'日期不存在，请核对后再试，例如“2027年3月12日请一天假”')
 return date
}
function parseDuration(q) {
 const m=[...q.matchAll(/([0-9]+(?:\.[0-9]+)?|[一两二三四五六七八九十]+)天/g)]
 if(!m.length)return
 const n=numeric[m[0][1]]||Number(m[0][1])
 ensure(m.length===1&&Number.isSafeInteger(n)&&n>=1&&n<=366,'请用阿拉伯数字注明整天的日历天数，或明确前半班、后半班')
 return n
}
export function times(q,today){
 const tokens=q.match(daysPattern)||[]
 const days=tokens.map(t=>parseDay(t,today))
 const date=days[0]||today
 const left=q.replace(daysPattern,' ')
 const months=left.match(monthPattern)||[]
 const rest=left.replace(monthPattern,' ').replace(/[0-9]+(?:\.[0-9]+)?(?:个?小时|天)/g,'')
 ensure(!vague.test(rest)&&!/上上|下下|\d+天[前后]|[一两二三四五六七八九十]+天[前后]/.test(q),clarify)
 ensure(months.length<=1&&!(days.length&&months.length),'请只查询一个月份或具体日期')
 let month=date.slice(0,7)
 if(months.length){
   const target=months[0]
   if(/上个?月/.test(target))month=day(today.slice(0,8)+'01',-1).slice(0,7)
   else if(/下个?月/.test(target))month=day(today.slice(0,8)+'01',32).slice(0,7)
   else {
    const explicit=/(?:(\d{4})年)?(\d{1,2})月|(\d{4})-(\d{2})/.exec(target)
    if(explicit){
     const year=explicit[1]||explicit[3]||today.slice(0,4)
     const number=Number(explicit[2]||explicit[4])
     ensure(number>0&&number<=12&&year>='1900'&&year<='2199','月份无效，请核对年月')
     month=year+'-'+pad(number)
    }
   }
 }
 return {days,date,month,monthOnly:months.length>0}
}

export function draftFields(q,today){
 const {days,date,monthOnly}=times(q,today)
 const types=['补卡','加班','请假'].filter(k=>k==='补卡'?/补卡|补签/.test(q):k==='请假'?/假|调休/.test(q):q.includes(k))
 ensure(types.length===1,'一次只能起草一种申请，请分别说明请假、补卡或加班')
 const type=types[0]
 ensure(days.length<=2,'一次只能起草一个连续日期区间')
 ensure(!monthOnly&&days.length>0,clarify)
 ensure(!/[点时]\d|[0-9一二三四五六七八九十]+点|\d:\d|分钟|半小时|小时半|个半|天半/.test(q),'请在表单中填写具体时间，加班时长可写为“1.5 小时”')
 if(type!=='请假'){
   ensure(days.length<=1,'补卡或加班需按一个开班日申请')
   const found=[...q.matchAll(/(-?[0-9]+(?:\.[0-9]+)?|[一两二三四五六七八九十]+)个?小时/g)]
   ensure(found.length<=1&&(!/小时/.test(q)||type==='加班'&&found.length===1),'加班请写明小时数，例如“明天申请加班 2 小时”')
   const hours=found.length&&(numeric[found[0][1]]||Number(found[0][1]))
   if(found.length)ensure(hours>0&&hours<=24&&Math.round(hours*100)/100===hours,'请核对加班时长')
   return {type,startDate:date,...(type==='加班'&&hours?{hours}:{})}
 }
 ensure(!/工作日|出勤日|工作天|上班日|自然日|个班|班次|半月|年休[一两二三四五六七八九十]+日|(?:[一两二三四五六七八九十0-9]+)日|周假|星期假|隔天|每周|双休|连续休|连休|隔日/.test(q.replace(daysPattern,'')),'请直接写起止日期或日历天数。工作日和已排休日期请在请假表单核实')
 const first=/上午|前半班|上半天|前半天|上半日|前半日/.test(q), last=/下午|后半班|下半天|后半天|下半日|后半日/.test(q)
 ensure(!/小时/.test(q)&&!(first&&last)&&(!/半天|半班|半日|半个|半(事|病|年)?假/.test(q)||first||last),'请明确前半班或后半班，整班请直接写日期')
 const leavePart=first?'first':last?'last':'full'
 const count=parseDuration(q)
 const endDate=days[1]||day(date,(count||1)-1)
 ensure(days.length<2||/日期(?:到|至|~|—|-)日期/.test(q.replace(daysPattern,'日期')),'两天之间请写“至”或“到”，不连续的日期请分别申请')
 ensure(date<=endDate&&(!days[1]||!count||endDate===day(date,count-1)),'起止日期与日历天数不一致，请只填写起止日期')
 ensure(leavePart==='full'||date===endDate&&!count,'半班只支持一个开班日')
 const kindsFound=kinds.filter(k=>k!=='其他'&&(k==='产假'?q.replaceAll('陪产假',''):q).includes(k))
 ensure(kindsFound.length<=1,'一次只起草一种假期')
 return {type,startDate:date,endDate,leavePart,leaveKind:kindsFound[0]||''}
}

export function intent(original){
 const q=original.normalize('NFKC').replace(/\s+/g,'')
 if(/(?:同意|批准|通过|驳回|开除|淘汰|辞退|解雇|降薪|扣工资|删除|自动提交|直接提交|签收|发工资给|修改工资|给.+加薪|撤销|销假|撤回)/.test(q)&&!/如何|怎么|制度|流程|是否|有没有|了吗|了没/.test(q))return 'protect'
 if(/身份证|银行卡|手机号|电话号码|工资多少|薪水多少|薪酬明细|收入排名|密码|密钥|替他|帮他|帮她|别人的|同事的|所有人的|全员工资/.test(q))return 'protect'
 if(asksPolicy(q))return 'policy'
 if(/等我审批|待我审批|我.*待审|我.*要审批|我.*要批|待办审批/.test(q))return 'review'
 if(/提交.*了吗|审批进度|申请进度|我的申请|申请记录|批了吗|通过了没|通过了吗|到哪一步|审批到|谁在审|谁审批/.test(q))return 'applications'
 if(/假期余额|还剩|余额|还[有能可].*(假|调休)|有几天.*假|剩余|能休|剩几天|年假.*多少|能请几天/.test(q))return 'leave'
 if(/申请|起草|填单|请.{0,8}假|请假|我要.*假|想休|想请|休(?:年假|调休|病假|事假)|帮我.*(加班|补卡)|帮我.*调休/.test(q)&&/加班|补卡|补签|假|调休/.test(q))return 'draft'
 if(/工资条|工资单|发薪|工资发|薪资发布|工资到/.test(q))return 'payslip'
 if(/人数|多少人|几个人|人力报表|入职人数|团队人力/.test(q))return 'headcount'
 if(attendanceWords.test(q)||/缺卡|迟到|早退/.test(q))return 'attendance'
 if(/班次|排班|上班|下班|打卡|什么班|休息吗|几点上/.test(q))return 'schedule'
 if(/待办|今天做什么|需要处理|工作清单|提醒|合同到期|证照到期|待核查|待核实/.test(q))return 'todo'
 if(/年假|调休|假期/.test(q))return 'leave'
 if(/审批|申请/.test(q))return 'applications'
 return 'policy'
}
