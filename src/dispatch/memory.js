import { findIssues, resolvedRead } from './dialogue.js'
import { listRequests } from './requestTools.js'
import { followupDate } from '../../shared/dispatchDates.js'
import { requestedTopic } from '../../shared/chatTopics.js'

// Never serialize a business card, attachment, identity, employee list, notice
// preview token or completed form. Re-open by an authenticated read, never replay
// a command or a confirmation, even if the original text was "确认发送".
export function contextOf(item, previous) {
  const query = item.query || item.again
  if (query) return { tool: 'attendance', query }
  if (item.listQuery) return { tool: 'requests', query: item.listQuery }
  if (
    item.mode === 'answer' &&
    ['leave', 'attendance', 'policy', 'schedule', 'todo', 'payslip', 'headcount', 'draft'].includes(
      item.result?.tool,
    )
  ) {
    return { tool: 'read', question: item.readQuestion || item.q }
  }
  return previous || null
}
export { isSensitive } from '../../shared/chatPrivacy.js'
export function safeTurn(item) {
  const answer =
    item.mode === 'preview'
      ? '已准备提醒预览。重新打开时请核对最新名单，再次预览并确认。'
      : item.mode === 'answer' && item.result?.tool === 'payslip'
        ? '已核对本人工资单发布情况。请在工资单页面查看详情。'
        : item.answer
  return {
    q: item.q,
    answer: Array.from(answer || '请打开详情核对。')
      .slice(0, 600)
      .join(''),
  }
}
export function continuesThread(message) {
  const t = message.trim().replace(/[，。？?！!\s]/g, '')
  return (
    !t ||
    !!requestedTopic(t) ||
    !!followupDate(t) ||
    /^(只看|那|他们|她们|通知他们|提醒他们|再看|继续|换成|改成|第[一二三四五六七八\d]|下一页|上一页|刚才|刚刚|之前|还可以|只查|筛选|本人$|本部门$|全公司$)/.test(
      t,
    )
  )
}
export async function restoreRead(api, context) {
  if (!context) return null
  if (context.tool === 'attendance') return findIssues(api, context.query)
  if (context.tool === 'requests') return listRequests(api, context.query)
  if (context.tool === 'read') {
    const result = await api('assistants/ask', { question: context.question })
    return {
      mode: 'answer',
      answer: result.text,
      result,
      q: context.question,
      readQuestion: resolvedRead(result, context.question),
    }
  }
  return null
}
export function businessReceipt(action, payload) {
  if (action === 'submit')
    return {
      q: '确认提交' + payload.type + '申请',
      answer: '申请已提交。可以继续问“我的申请进度”。',
      personal: true,
      type: payload.type,
    }
  if (action === 'withdraw')
    return { q: '确认撤回申请', answer: '本人申请已撤回。可以继续查看申请进度。', personal: true }
  if (action === 'decide')
    return {
      q: payload.approve ? '确认通过本次审核' : '确认驳回申请',
      answer: '本次审核已登记。最终状态及后续审批以原单为准。',
    }
  if (action === 'punch')
    return {
      q: payload.kind === 'out' ? '确认下班打卡' : '确认上班打卡',
      answer: '已登记本次打卡。具体时间以考勤记录为准。',
    }
  return null
}
