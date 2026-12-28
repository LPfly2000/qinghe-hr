// Shared by retrieval, exception queries and conversation recall. Distinguish
// “我的考勤怎么样” from “考勤怎么算 / 怎么补” and explicit policy lookups.
export const attendanceWords = /考勤|出勤|工时|打卡(?:情况|记录|明细|时间|了吗|了没|吗)/
export function asksPolicy(text) {
  if (/制度|规定|政策|规则|流程|标准|手册|报销范围/.test(text)) return true
  if (!attendanceWords.test(text)) return /怎么|如何/.test(text)
  return /怎么|如何/.test(text.replace(/(?:怎么样|如何)(?=[呢呀啊吗吧，。！!？?\s]*$)/, ''))
}
