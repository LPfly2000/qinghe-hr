// Keep the most recent read per business topic. Older conditions expire with
// the transcript. No raw result, person list, form, preview or approval is kept.
import { asksPolicy, attendanceWords } from './attendanceLanguage.js'
export const topicNames = {
  attendance: '考勤',
  review: '待审',
  mine: '我的申请',
  schedule: '班次',
  balance: '假期余额',
}
export function topicOf(context) {
  if (context?.tool === 'attendance') return 'attendance'
  if (context?.tool === 'requests') return context.query.scope === 'review' ? 'review' : 'mine'
  if (context?.tool === 'read') {
    if (attendanceWords.test(context.question) && !asksPolicy(context.question)) return 'attendance'
    if (/排班|班次|什么班|几点上|几点下|上班吗|休息吗/.test(context.question)) return 'schedule'
    if (/余额|几天年假|年假还|假期还/.test(context.question)) return 'balance'
  }
  return ''
}

export function nextTopics(topics, context) {
  if (!context) return []
  const topic = topicOf(context)
  const history = topics.filter((x) => x.topic !== topic && x.age < 59).map((x) => ({ ...x, age: x.age + 1 }))
  if (topic) history.unshift({ topic, context, age: 0 })
  return history
}

export function requestedTopic(message) {
  const t = message.normalize('NFKC').replace(/[\s，。？！!?]/g, '')
  const pick =
    /^(?:请|帮我)?(?:回到|回看|恢复|切回|继续|重新看|再看|接着查|再查)(?:刚才|刚刚|上次|之前|前面|最初)?的?(考勤异常|考勤|缺卡名单|异常名单|考勤名单|待审|待我审批|待审申请|我的申请|申请进度|我的排班|班次|排班|假期余额|年假余额)(?:情况|记录|查询|结果|吧|呢)?$/.exec(
      t,
    )
  if (!pick) return ''
  if (/考勤|名单/.test(pick[1])) return 'attendance'
  if (/待/.test(pick[1])) return 'review'
  if (/申请/.test(pick[1])) return 'mine'
  if (/班/.test(pick[1])) return 'schedule'
  return 'balance'
}
