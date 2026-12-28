// This interpreter can only choose a read, a preflight or an editable form.
// There is deliberately no mapping from arbitrary text to a business write.
import { followupDate } from '../../shared/dispatchDates.js'
import { listRequests, requestFilters } from './requestTools.js'
export const scopeLabels = { company: '全公司', team: '本部门', mine: '本人' }
export const kindPage = { 请假: 'leave', 补卡: 'correction', 加班: 'overtime' }
const flags = ['异常', '缺卡', '迟到', '早退']
// Freeze resolved shift dates, not the result. A read tomorrow must still
// recheck the original day under the viewer's current identity and permissions.
export function resolvedRead(result, fallback) {
  const { startDate, endDate } = result?.period || {}
  if (!startDate || !endDate) return fallback
  if (result.tool === 'schedule') return startDate + '我上什么班'
  if (result.tool === 'attendance')
    return (startDate === endDate ? startDate : startDate + '至' + endDate) + '我的考勤'
  return fallback
}
const protect =
  /代打卡|帮他|帮她|代替|自动通过|批量通过|全部通过|都通过|直接通过|直接(?:改|提交|通过)|替.*打卡|删除|自动打卡|批量补卡|自动补卡/
const routes = [
  [
    /^(?:我要|帮我|打开|填写|提交|发起|去|办理)*(?:报销|费用报销|报销申请|差旅报销)$/,
    'expenses',
    '费用报销',
    '业务应用',
    { app: 'cost' },
  ],
  [
    /^(?:我要|帮我|打开|提交|去|上传)*(?:提交材料|人事材料|材料|拍照交材料)$/,
    'materials',
    '人事材料',
    '人事材料',
  ],
  [
    /^(?:我要|帮我|打开|提交|去|填)*(?:计件报工|报工|生产报工)$/,
    'piecework',
    '计件报工',
    '业务应用',
    { app: 'piece' },
  ],
  [/^(?:我要|帮我|打开|提交|去|办理)*(?:绩效自评|自评|我的绩效)$/, 'performance', '绩效自评', '绩效考核'],
  [/^(?:我要|查看|打开|我的|填写)*(?:调研|调查问卷|员工调研)$/, 'surveys', '员工调研', '员工调研'],
  [
    /^(?:我要|查看|打开|我的|填写)*(?:工单|人事服务|找人事|在职证明|申请在职证明)$/,
    'support',
    '人事服务',
    '员工服务',
  ],
  [/^(?:我要|查看|打开|填写)*(?:企业表单|自定义表单)$/, 'apps', '企业表单', '业务应用'],
]
const asSelection = (r) => ({ id: r.id, date: r.date, version: r.version, employeeId: r.employeeId })
export async function prepareNotice(api, rows, query) {
  const items = rows.filter((r) => r.canNotify).map(asSelection)
  if (!items.length)
    return {
      mode: 'text',
      answer: '本次选择中没有可提醒的记录。已提醒、已有补卡申请、尚未结束的班次等不会重复通知。',
      again: query,
    }
  const result = await api('dispatch/preview', { items })
  return {
    mode: 'preview',
    query,
    selection: items,
    result,
    answer:
      '已核对 ' +
      items.length +
      ' 条记录。可发送 ' +
      result.eligible +
      ' 条站内提醒，跳过 ' +
      result.skipped +
      ' 条。请逐条核对人员和内容。',
  }
}

export async function findIssues(api, params) {
  const query = { pageSize: 8, ...params }
  const result = await api('dispatch/query', query)
  if (result.fallback) return null
  if (result.clarify) return { mode: 'clarify', query, field: result.clarify, answer: result.answer }
  const stable = { question: '考勤异常', ...result.filters, page: result.page, pageSize: result.pageSize }
  return { mode: 'issues', query: stable, answer: result.answer, result }
}
const clean = (text) =>
  text
    .normalize('NFKC')
    .trim()
    .replace(/[\s，。?？！!]/g, '')
export async function routeDialogue(api, message, previous, chosen = [], role) {
  const question = message.trim().slice(0, 140),
    text = clean(question)
  if (protect.test(text))
    return {
      mode: 'protected',
      answer:
        '这项操作需要本人或有权限的审批人逐项核对。我可以查异常、准备补卡或打开待审原单，不能代打卡或自动批准。',
    }
  if (
    /^(?:你好|嗨|在吗|hello|hi|帮助|你是谁|青禾|你能做什么|你能帮我什么|怎么用|功能介绍|能干什么)[呀啊吗]?$/i.test(
      text,
    )
  ) {
    return {
      mode: 'text',
      answer:
        role === 'staff'
          ? '你好，我是青禾。可以查你的考勤、班次和假期余额，准备补卡、请假与加班申请，还能追踪进度。试试“我昨天缺卡了吗”，然后问“那前天呢”。'
          : '你好，我是青禾。可以核对考勤、提醒员工、查看申请和逐笔处理假勤审批。试试“上周谁没打卡”，然后说“只看能提醒的”。业务办理需你核对确认。',
    }
  }
  if (/^(谢谢你?|多谢|辛苦了|明白了|知道了|好的|收到|懂了)$/.test(text) && previous?.mode !== 'preview')
    return { mode: 'text', answer: '好的。可以接着上次的条件查询，或新建一条对话。' }
  if (
    /^(?:继续|接着上次|刚才查的是什么|我刚才问了什么|上次查到哪了|之前查的是什么|重新核对|刷新结果|继续上次的对话)$/.test(
      text,
    )
  ) {
    if (previous?.query) return findIssues(api, previous.query)
    if (previous?.listQuery) return listRequests(api, previous.listQuery)
    if (previous?.result?.tool && (previous.readQuestion || previous.q)) {
      const readQuestion = previous.readQuestion || previous.q
      const result = await api('assistants/ask', { question: readQuestion })
      return { mode: 'answer', answer: result.text, result, readQuestion: resolvedRead(result, readQuestion) }
    }
    return { mode: 'text', answer: '这条对话还没有可接续的查询。可以从历史对话里选择之前的记录。' }
  }
  if (previous?.mode === 'list') {
    const match =
      /^(?:请|帮我|麻烦)?(?:打开|核对|审核|看|查看)(?:一下)?第?([一二三四五六1-6])(?:个|项|条|份|笔|张)(?:申请|原单|详情|的)?$/.exec(
        text,
      )
    if (match) {
      const n = Number(match[1]) || ' 一二三四五六'.indexOf(match[1])
      const item = previous.result.items[n - 1]
      if (!item) return { ...previous, answer: '本页没有第 ' + n + ' 项申请。请核对列表或查看下一页。' }
      return {
        mode: 'launch',
        page: 'request',
        params: { id: item.id },
        answer: '已找到本页第 ' + n + ' 项申请，打开原单核对。',
      }
    }
  }
  if (previous?.mode === 'answer') {
    const tool = previous.result?.tool
    const date = followupDate(text)
    if (date && (tool === 'schedule' || tool === 'attendance')) {
      const follow = date + (tool === 'attendance' ? '我的考勤' : '我上什么班')
      const result = await api('assistants/ask', { question: follow })
      return { mode: 'answer', answer: result.text, result, readQuestion: resolvedRead(result, follow) }
    }
    if (tool === 'attendance' && previous.result.period) {
      const group = /^(?:那|改成|换成|只看|查|看)?(本部门|全公司)(?:的|呢|异常|考勤异常)*$/.exec(text)
      if (group)
        return findIssues(api, {
          question: '考勤异常',
          ...previous.result.period,
          scope: group[1] === '本部门' ? 'team' : 'company',
        })
      const match =
        /^(?:只看|只查|查看|看|查|筛选)?(?:我的)?(缺卡|上班缺卡|下班缺卡|迟到|早退|异常|考勤异常)(?:的|呢|情况|记录)?$/.exec(
          text,
        )
      if (match)
        return findIssues(api, {
          question: '考勤异常',
          ...previous.result.period,
          scope: 'mine',
          flag: flags.find((f) => match[1].includes(f)),
          side: match[1].startsWith('上班') ? 'in' : match[1].startsWith('下班') ? 'out' : undefined,
        })
    }
  }
  if (
    previous?.mode === 'preview' &&
    /^(确认|发送|发吧|确定|好|可以|好的|确认发送|可以发送|提交)$/.test(text)
  ) {
    return { ...previous, answer: '请用下方的“确认发送”按钮核对本次收件人。文字回复不会发送提醒。' }
  }
  if (previous?.mode === 'preview' && /^(取消|先不发|不发了|返回|返回名单|重新选人|放弃|算了)$/.test(text))
    return findIssues(api, previous.query)
  if (previous?.mode === 'clarify') {
    const query = { ...previous.query }
    const date = followupDate(text)
    if (['date', 'range'].includes(previous.field) && date) {
      delete query.startDate
      delete query.endDate
      return findIssues(api, { ...query, date })
    }
    if (previous.field === 'scope' && Object.values(scopeLabels).includes(text)) {
      return findIssues(api, {
        ...query,
        scope: Object.keys(scopeLabels).find((k) => scopeLabels[k] === text),
      })
    }
    if (previous.field === 'flag' && ['缺上班卡', '缺下班卡'].includes(text))
      return findIssues(api, { ...query, flag: '缺卡', side: text === '缺上班卡' ? 'in' : 'out' })
    if (previous.field === 'flag' && flags.includes(text)) return findIssues(api, { ...query, flag: text })
    if (
      previous.field === 'person' &&
      /^[\u4e00-\u9fffa-zA-Z0-9_-]{2,20}$/.test(text) &&
      !/考勤|异常|迟到|缺卡|早退|申请|休假|请假|工资|待办|余额|审批|打卡|制度|规则|规定|排班|班次/.test(text)
    ) {
      return findIssues(api, { ...query, q: text })
    }
  }
  if (previous?.mode === 'issues') {
    const { result: r, query } = previous
    const who = /^(?:那)?(?:他|她|这个人|这名员工|这位同事)(.*)$/.exec(text)
    if (who && followupDate(who[1])) {
      if (!query.q && query.scope !== 'mine' && r.stats.people !== 1)
        return { ...previous, answer: '请先告诉我你指的是哪位员工。可以说“只看”并加上准确工号或姓名。' }
      const next = { ...query, page: 1, date: followupDate(who[1]), q: query.q || r.items[0]?.code || '' }
      delete next.startDate
      delete next.endDate
      return findIssues(api, next)
    }
    const both = /^(.+?)(缺卡|漏卡|迟到|早退|考勤异常)(?:的|呢|情况)?$/.exec(text)
    if (both && followupDate(both[1])) {
      const next = {
        ...query,
        page: 1,
        date: followupDate(both[1]),
        flag: both[2] === '漏卡' ? '缺卡' : both[2] === '考勤异常' ? '异常' : both[2],
      }
      delete next.startDate
      delete next.endDate
      delete next.side
      return findIssues(api, next)
    }
    if (
      /^(?:帮我|我想|我要|请)?(?:打开|查看|核对|审核|审|处理)(?:这条|他|她|这名员工)?的?补卡(?:申请|原单)?$/.test(
        text,
      )
    ) {
      const pending = r.items.flatMap((row) => row.pending)
      if (pending.length !== 1 || r.stats.pending !== 1)
        return {
          ...previous,
          answer: pending.length
            ? '有多份补卡需要核对，请先选择具体申请。'
            : '本页暂无可以打开的补卡申请。请尝试查询“待我审批的补卡”。',
        }
      return {
        mode: 'launch',
        page: 'request',
        params: { id: pending[0].id },
        answer: '已找到一份补卡申请。请先核对原始打卡记录和事由。',
      }
    }
    const handling =
      /^(?:只看|只查|筛选|查看|查看一下|看|查)?(能提醒|可提醒|待提醒|已提醒|已通知|待审批补卡|补卡待审|待批补卡|可以补卡|可补卡|全部状态)(?:的|呢|员工|人员|记录)*$/.exec(
        text,
      )
    if (handling) {
      const target = handling[1]
      return findIssues(api, {
        ...query,
        page: 1,
        handling:
          target === '全部状态'
            ? 'all'
            : target.startsWith('已')
              ? 'sent'
              : target.includes('提醒')
                ? 'eligible'
                : target.startsWith('可')
                  ? 'apply'
                  : 'pending',
      })
    }
    if (/^(?:那|只看|改成|换成|查|看)?(?:我自己|本人|我的|本部门|全公司)(?:的|呢)?$/.test(text)) {
      const scope = text.includes('本部门') ? 'team' : text.includes('全公司') ? 'company' : 'mine'
      return findIssues(api, { ...query, page: 1, scope, q: '' })
    }
    const direction = /^(?:只看|查|看|只查)?(?:缺|漏|没|未|忘)(?:了)?(?:打)?(上班|下班)卡(?:的|呢)?$/.exec(
      text,
    )
    if (direction)
      return findIssues(api, {
        ...query,
        page: 1,
        flag: '缺卡',
        side: direction[1] === '上班' ? 'in' : 'out',
      })
    const person = /^(?:只看|只查|查一下|筛选)(?:姓名|工号)?([\u4e00-\u9fffa-zA-Z0-9_-]{2,32})$/.exec(text)
    if (
      person &&
      !/考勤|今天|昨天|异常|缺卡|漏卡|早退|迟到|补卡|请假|加班|审批|工资|全部|通知|提醒|已通过|申请|公司|部门|团队|待办|余额|我的|班次|排班|本周|上周|打卡|制度|规则|规定/.test(
        person[1],
      ) &&
      !followupDate(text)
    )
      return findIssues(api, { ...query, page: 1, q: person[1] })
    if (
      /^(?:帮我|请|都|给我|再|全部|去|发个|一起|批量|给他们|给她们|给他|给她)*(?:提醒|通知|发提醒|发通知|发个提醒|发一下提醒)(?:他们|她们|他|她|员工|一下|补卡|去补卡|核对|吧|一下吧|这几个人)*$/.test(
        text,
      )
    ) {
      const eligible = r.items.filter((x) => x.canNotify)
      const rows = chosen.length ? eligible.filter((i) => chosen.includes(i.id)) : eligible
      if (!chosen.length && rows.length > 1 && /(?:他|她)(?!们)/.test(text))
        return { ...previous, answer: '本页有多名可提醒的员工。请勾选需要提醒的人，再点“预览提醒”。' }
      return prepareNotice(api, rows, query)
    }
    const name =
      /^(?:请|帮我|只)?(?:提醒|通知|给)([\u4e00-\u9fffa-zA-Z0-9_-]{2,32}?)(?:发提醒|发通知|一下|核对|补卡|去补卡|吧)*$/.exec(
        text,
      )
    if (name) {
      const matches = r.items.filter(
        (x) => x.name === name[1] || x.code.toLowerCase() === name[1].toLowerCase(),
      )
      if (matches.length !== 1)
        return { ...previous, answer: '本页没有唯一对应的记录。请先按工号查询，或直接勾选要提醒的记录。' }
      const match = matches[0]
      if (!match.canNotify)
        return {
          ...previous,
          answer: match.name + ' · ' + (match.blockedReason || '这条记录暂不可提醒') + '。',
        }
      return prepareNotice(api, matches, query)
    }
    if (/^(?:只看|筛选|改成|只查|看一下|看|查)?(缺卡|漏卡|迟到|早退|全部|异常)(?:的|呢)?$/.test(text)) {
      const next = {
        ...query,
        page: 1,
        flag: flags.slice(1).find((k) => text.includes(k)) || (text.includes('漏卡') ? '缺卡' : '异常'),
      }
      delete next.side
      return findIssues(api, next)
    }
    const date = followupDate(text)
    if (date) {
      const next = { ...query, page: 1, date }
      delete next.startDate
      delete next.endDate
      return findIssues(api, next)
    }
    if (['下一页', '上一页'].includes(text)) {
      const page = Math.max(
        1,
        Math.min(Math.ceil(r.total / r.pageSize), r.page + (text === '下一页' ? 1 : -1)),
      )
      return findIssues(api, { ...query, page })
    }
    if (/^(帮我|我要|申请|去)*(补卡|补签)$/.test(text)) {
      const mine = r.items.filter((x) => x.canApply)
      if (mine.length === 1)
        return {
          mode: 'launch',
          page: 'correction',
          params: { startDate: mine[0].date },
          answer: '已选中 ' + mine[0].date + '，请本人填入真实出勤时间。',
        }
      return {
        ...previous,
        answer: mine.length
          ? '有多个开班日需要核对。请从记录中选择要补卡的日期。'
          : '本页没有可为本人发起的补卡。可以让对应员工核对实际打卡情况。',
      }
    }
  }
  if (/^(?:我要|我想|帮我|请|去|给我)*(?:打卡|打上班卡|打下班卡|上班打卡|下班打卡|签到|签退)$/.test(text)) {
    return {
      mode: 'launch',
      page: 'punch',
      params: {},
      requested: /下班|签退/.test(text) ? 'out' : /上班|签到/.test(text) ? 'in' : '',
      answer: '请核对班次、打卡方向及归属日期。',
    }
  }
  const brief = /^(?:我要|帮我|我要申请|我想|请帮我|申请|发起|办理|去|给我)*(补卡|请假|加班)(?:申请)?$/.exec(
    text,
  )
  if (brief)
    return {
      mode: 'launch',
      page: kindPage[brief[1]],
      params: {},
      answer: '请核对本人信息，填写' + brief[1] + '的日期和实际情况。',
    }
  const dateOnly = followupDate(text)
  if (dateOnly) {
    const period = /至|到|~|—|最近|过去|近.+天|(?:周|星期|月)$|^\d{4}-\d{2}$/.test(dateOnly)
    const future = /明天|明日|后天|下周|下星期/.test(dateOnly)
    const choices = future ? [] : [dateOnly + '我的考勤', dateOnly + '我缺卡了吗']
    if (!period) choices.push(dateOnly + '我上什么班')
    return {
      mode: 'text',
      answer:
        '收到日期“' + dateOnly + '”。你想核对哪项业务？可以选择下方的问题，或先到历史对话里打开之前的查询。',
      suggestions: choices,
    }
  }
  const request = requestFilters(text, previous)
  if (request?.scope === 'review' && role === 'staff')
    return {
      mode: 'protected',
      answer: '当前账号可以跟进自己的申请。请点“我的申请”，或直接告诉我要核对哪一类进度。',
    }
  if (request) return listRequests(api, request)
  const tool = routes.find(([pattern]) => pattern.test(text))
  if (tool) {
    const [, mobile, label, page, filter] = tool
    return {
      mode: 'answer',
      answer: '已找到' + label + '。请进入对应表单填写并核对，当前还没有提交。',
      result: { actions: [{ mobile, page, label: '打开' + label, filter }] },
    }
  }
  const results = await findIssues(api, { question })
  if (results) return results
  const old = await api('assistants/ask', { question })
  if (['applications', 'review'].includes(old.tool)) {
    return listRequests(api, { scope: old.tool === 'review' ? 'review' : 'mine' })
  }
  return {
    mode: old.tool === 'protect' ? 'protected' : 'answer',
    answer: old.text,
    result: old,
    readQuestion: resolvedRead(old),
  }
}
export const actionDestination = {
  审批中心: 'progress',
  考勤管理: 'attendance',
  员工服务: 'support',
  人力报表: 'desktop',
  制度中心: 'policies',
  业务应用: 'balances',
  智能助手: 'desktop',
  排班管理: 'schedule',
}
