// Only route explicitly scoped requests. Free-form approval commands never
// become decisions. Opening the original request still checks its current state.
const types = ['请假', '加班', '补卡', '转正', '调岗', '晋升', '离职']
const statuses = ['待审批', '已通过', '已驳回', '已撤回', '已撤销']
const listWords =
  /麻烦|帮我|查看|查询|看看|查一下|看一下|查下|看下|只看|列出|我想看|我想查|筛选|打开|处理|还|最近|一下|我的?|本人|待我审批|等我审批|待审批|待审|审批中|已通过|已驳回|已撤回|已撤销|的|进度|申请|审批|记录|补卡|请假|加班|晋升|转正|调岗|离职|情况|怎么样了|有哪些人|有哪些|多少条|有几条|吗|呢|请|有/g
export function requestFilters(text, previous) {
  if (previous?.mode === 'list') {
    const last = previous.listQuery
    if (['上一页', '下一页'].includes(text)) {
      const pages = Math.ceil(previous.result.total / previous.result.pageSize)
      return { ...last, page: Math.max(1, Math.min(pages, last.page + (text === '下一页' ? 1 : -1))) }
    }
    if (/^(?:刷新|刷新列表|重新核对|重新查询)$/.test(text)) return last
    if (/^(?:查看|只看|改看|改成|改为|只查|换成|查|看)全部(?:申请|类型|状态)?$/.test(text)) {
      return { ...last, page: 1, type: '', status: '' }
    }
    const follow =
      /^(?:查看|只看|改看|改成|改为|只查|换成|查|看)(待审批|已通过|已驳回|已撤回|已撤销)?的?(请假|加班|补卡|转正|调岗|晋升|离职)?(?:的|申请|记录)?$/.exec(
        text,
      )
    if (follow && (follow[1] || follow[2]))
      return { ...last, page: 1, status: follow[1] || last.status, type: follow[2] || last.type }
  }
  if (text.length > 45 || text.replace(listWords, '')) return null
  const review = /待我审批|等我审批|待审(?!批)|^待审批|^(?:处理|查看|查询|列出|看看)待审批/.test(text)
  if (
    !review &&
    !/我的?.*(进度|记录|已通过|已驳回|已撤回|已撤销|待审批|审批中|申请$)|申请进度|审批进度|申请记录/.test(
      text,
    )
  )
    return null
  const selected = types.filter((t) => text.includes(t)),
    state = statuses.filter((s) => text.includes(s))
  if (selected.length > 1 || state.length > 1) return { ambiguous: true }
  return {
    scope: review ? 'review' : 'mine',
    page: 1,
    type: selected[0] || '',
    status: state[0] || (text.includes('审批中') ? '待审批' : ''),
  }
}

export async function listRequests(api, params) {
  const { scope, type = '', status = '', page = 1 } = params
  const review = scope === 'review'
  const filter = { queue: review ? '待我审批' : '我发起的', type, status }
  const action = { page: '审批中心', label: '查看' + filter.queue + '申请', filter }
  if (params.ambiguous)
    return { mode: 'text', answer: '请一次查看一种申请类型和一种状态，例如“我已通过的补卡申请”。' }
  if (review && type && !types.slice(0, 3).includes(type)) {
    return {
      mode: 'answer',
      answer: '人事变动需要在电脑工作台审批中心逐项核对。',
      result: { actions: [{ ...action, mobile: 'desktop' }] },
    }
  }
  if (review && status && status !== '待审批')
    return { mode: 'text', answer: '待我审批只展示当前需要你核对的申请。已办记录请在工作台的审批中心查看。' }
  const listQuery = { scope, type, status, page }
  const result = await api('mobile/requests?' + new URLSearchParams({ ...listQuery, pageSize: 6 }))
  const title = review
    ? '待你审批的' + (type || '假勤') + '申请'
    : '我发起的' + (status ? status + '的' : '') + type + '申请'
  const note =
    review && result.otherApprovals
      ? '另有 ' + result.otherApprovals + ' 项人事审批，请到电脑工作台核对。'
      : ''
  const answer =
    title +
    '共 ' +
    result.total +
    ' 项。' +
    (result.total ? (review ? '优先列出等待较久的申请。' : '按最近提交排序。') : '') +
    note
  return { mode: 'list', review, listQuery, answer, result, actions: [action] }
}
