import { day, ensure } from './db.js'
import { term, monthBounds, scope } from './access.js'
import { intent, times } from './intent.js'
import { asksPolicy, attendanceWords } from '../shared/attendanceLanguage.js'
import { calendarPhrase, dayPattern } from '../shared/dispatchDates.js'

const dateHint = '请指明开班日期或月份，例如“昨天”“本月”或“2026-06-01 至 2026-06-10”。'
const clarify = (clarify, answer) => ({ clarify, answer })
const validDate = (value) =>
  typeof value === 'string' &&
  /^(19|20|21)\d\d-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value)) &&
  day(value, 0) === value
function period(token, today) {
  if (/^[上本这](?:周|星期)$/.test(token)) {
    const start = day(today, -((new Date(today).getUTCDay() + 6) % 7))
    return token.startsWith('上')
      ? { startDate: day(start, -7), endDate: day(start, -1) }
      : { startDate: start, endDate: today }
  }
  const recent = /^(?:最近|近|过去)(.+)天$/.exec(token)
  if (recent) {
    const n = Number(recent[1]) || { 一: 1, 两: 2, 三: 3, 七: 7, 十: 10, 三十: 30 }[recent[1]]
    if (!n || n > 62) return clarify('range', '请查询近 1 至 62 天，含今天。')
    return { startDate: day(today, 1 - n), endDate: today }
  }
}
export function dateWindow(input, question, today) {
  let startDate = input.startDate,
    endDate = input.endDate
  if (input.date != null && (startDate != null || endDate != null))
    return clarify('date', '请在单日和起止日期中选择一种查询方式。')
  if (startDate == null && endDate == null) {
    let raw = question
    if (input.date != null) {
      const supplied = term(input.date, 40)
      const names = { today: '今天', yesterday: '昨天', month: '本月', lastMonth: '上月' }
      raw = Object.hasOwn(names, supplied) ? names[supplied] : supplied
      if (!calendarPhrase(raw)) return clarify('date', dateHint)
    }
    const tokens = raw.match(dayPattern) || []
    if (tokens.length === 0 || tokens.length > 2) return clarify('date', dateHint)
    const window = tokens.map((t) => period(t, today)).find(Boolean)
    if (window)
      return tokens.length === 1 ? window : clarify('range', '请单独查询一个周期，或写出连续的起止日期。')
    if (tokens.length === 2 && !/期(?:至|到|~|—|-)期/.test(raw.replace(dayPattern, '期')))
      return clarify('range', '两个日期之间请写“至”或“到”，不连续的日期请分别查询。')
    try {
      const { days, month, monthOnly } = times(tokens.join('至').replace('现在', '今天'), today)
      if (monthOnly) {
        const [first, next] = monthBounds(month)
        startDate = first
        endDate = month === today.slice(0, 7) ? today : day(next, -1)
      } else {
        if (days.length !== tokens.length) return clarify('date', dateHint)
        startDate = days[0]
        endDate = days[1] || startDate
      }
    } catch (error) {
      if (error.status !== 400) throw error
      return clarify('date', dateHint)
    }
  }
  if (!validDate(startDate) || !validDate(endDate)) return clarify('date', dateHint)
  if (endDate > today || startDate > endDate || day(startDate, 61) < endDate)
    return clarify('range', '请按时间先后查询不晚于今天的连续日期，每次最多 62 天。')
  return { startDate, endDate }
}
const missing =
  /(?:(?:上班|下班)(?:时|的时候)?)?(?:缺|漏|未|没(?:有)?|忘(?:记)?|少)了?(?:打|刷)?(?:上班|下班)?卡/g
const issue = /考勤(?:有|出现)?异常|打卡异常|异常(?:打卡|考勤)|迟到|早退|缺卡|漏卡/
const skip = /加薪|工资|扣款|奖惩|辞退|删除|排名|罚款|批准|驳回|自动审批|自动补|代打卡/
const everyone = /全(?:部员工|公司|企业|员|体员工|厂|司)|所有(?:员工|人|同事)|我司|(?:我们)?公司/g
const team = /我(?:们|的)?(?:团队|部门|小组|组)|本(?:部门|组)|团队|部门(?:内)?|组内/g
const mine = /本人|自己|我的?|(?<!几|少|多)个人/g
const fillers =
  /请问|请|查(?:询|看)?(?:一下|下|一查)?|检查|看(?:看|一下|一看|下)?|列出|显示|列一下|筛选|统计|找出|处理|管理|通知|催办|提醒|联系|跟进|核实|核对|分析|汇总|清单|名单|具体|明细|记录|情况|怎么样|如何|咋样|打卡时间|打卡了没|状态|正常|异常|考勤|打卡|出勤|工时|漏卡|缺卡|迟到|早退|补卡|补签|人员|员工|同事|的人|工号|姓名|有哪些人|有哪些|有没有人|有没有|哪几位|几个员工|几个人|几个|多少个人|多少人|多少次|多少条|多少|哪些人|哪些|几次|几天|几人|几位|几条|是谁|谁|还没|是否|有|问题|一下|了|的|都|人吗|吗|呢|吧|啊|要|想|需要|给|[，、。,:：！!？?]/g
// Intent interpretation only narrows a database scope. Unknown dates or names
// never become a broad list by accident; the reply asks for clarification.
export function dispatchFilters(db, user, b, today) {
  const question = term(b.question, 200).normalize('NFKC').replace(/\s+/g, '')
  let text = question.replace(/(上个?月|本月|这个?月)份/g, '$1').replace(missing, '缺卡')
  if (
    asksPolicy(text) ||
    skip.test(text) ||
    (/补(?:卡|签)/.test(text) && (/\d+:\d+|\d+点|\d+时/.test(text) || !issue.test(text)))
  )
    return { fallback: true }
  const overview = !issue.test(text) && !b.flag && !b.date && !b.startDate
  if (overview && (!attendanceWords.test(text) || !['attendance', 'headcount'].includes(intent(text))))
    return { fallback: true }
  const original = text
  text = text
    .replace(dayPattern, '\u0001')
    .replace(/(?:从)?\u0001(?:至|到|~|—|-)\u0001/g, '')
    .replaceAll('\u0001', '')
    .replace(/帮我|替我|告诉我|给我|为我|让我|请问/g, '')
    .replace(
      /(?:并|然后|再)?(?:提醒|通知|联系)(?:他们|她们|本人|大家|相关人员|员工|同事|他|她)?(?:去|尽快|及时)?(?:补卡|核对|处理)?/g,
      '',
    )
  const namedScope = []
  for (const [pattern, kind] of [
    [everyone, 'company'],
    [team, 'team'],
    [mine, 'mine'],
  ]) {
    if (text.match(pattern)) namedScope.push(kind)
    text = text.replace(pattern, '')
  }
  const allowed =
    user.role === 'admin'
      ? ['company', 'team', 'mine']
      : user.role === 'manager'
        ? ['team', 'mine']
        : ['mine']
  ensure(
    namedScope.every((s) => allowed.includes(s)),
    '只能查询本人或权限范围内的考勤记录',
    403,
  )
  if (namedScope.length > 1 && !b.scope) return clarify('scope', '请选择一个范围，例如“本人”或“本部门”。')
  if (b.scope && namedScope.length === 1 && namedScope[0] !== b.scope)
    return clarify('scope', '所选范围与问题不一致，请重新指定查询范围。')
  // Unqualified personal summaries go to the separate read-only tool,
  // including for managers. Never silently substitute the user's own rows
  // for an explicit department, company or named employee.
  const collective = /谁|大家|哪些|人员|员工|同事|几个人|多少人|几人|名单/.test(text)
  const personal =
    !b.scope &&
    !b.q &&
    !collective &&
    !text.replace(fillers, '') &&
    (!namedScope.length || namedScope[0] === 'mine')
  if (overview && personal) return { fallback: true }
  const window = dateWindow(b, original, today)
  if (!window.startDate) return window
  const implicitSelf = personal && /忘(?:记)?了?(?:打|刷)?(?:上班|下班)?卡/.test(question)
  const target = b.scope ?? namedScope[0] ?? (implicitSelf ? 'mine' : allowed[0])
  ensure(allowed.includes(target), '无权查询这个考勤范围', 403)
  const flags = ['缺卡', '迟到', '早退'].filter((x) => text.includes(x))
  if (flags.length > 1 && !b.flag)
    return clarify('flag', '请一次选择缺卡、迟到、早退中的一项，或查询全部考勤异常。')
  const flag = b.flag ?? flags[0] ?? '异常'
  ensure(['缺卡', '迟到', '早退', '异常'].includes(flag), '请选择考勤异常类型')
  const sides = (question.match(missing) || []).join('')
  const bothSides = sides.includes('上班') && sides.includes('下班')
  const side =
    b.side ??
    (flag === '缺卡' && !bothSides
      ? sides.includes('上班')
        ? 'in'
        : sides.includes('下班')
          ? 'out'
          : null
      : null)
  if (!b.flag && !b.side && bothSides)
    return clarify('flag', '请分别查缺上班卡、缺下班卡，或直接查全部缺卡。')
  ensure(side == null || (flag === '缺卡' && ['in', 'out'].includes(side)), '请确认缺卡类型')
  const scoped = { ...user, role: target === 'company' ? 'admin' : target === 'team' ? 'manager' : 'staff' }
  const [where, args] = scope(scoped, 'id')
  let q = term(b.q, 80)
  if (
    q &&
    db.all(
      'SELECT 1 FROM employees WHERE (' + where + ') AND (name=? OR code=? COLLATE NOCASE) LIMIT 2',
      ...args,
      q,
      q,
    ).length > 1
  )
    return clarify('person', '找到多个对应的员工，请改用唯一工号。')
  if (!q) {
    const residue = text.replace(fillers, '')
    if (residue) {
      const people = db.all('SELECT name,code FROM employees WHERE ' + where, ...args)
      const matches = people.filter((e) =>
        [e.name, e.code].some(
          (label) =>
            label &&
            text.toLowerCase().includes(label.toLowerCase()) &&
            text.toLowerCase().replace(label.toLowerCase(), '').replace(fillers, '') === '',
        ),
      )
      if (matches.length !== 1)
        return clarify('person', '未能唯一识别查询对象。请核对姓名或工号，或直接指定本人、本部门等查询范围。')
      q = matches[0].code
    }
  }
  return { filters: { scope: target, ...window, flag, q, ...(side ? { side } : {}) }, scoped }
}
