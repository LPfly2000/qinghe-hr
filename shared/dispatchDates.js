// The client may recognize a follow-up as a calendar expression. Only the
// server resolves it, with the same business date used to calculate attendance.
export const dayPattern =
  /(?:大前天|前天|昨日|昨天|今日|今天|明天|明日|大后天|后天|现在|[上下本这]?(?:周|星期)[一二三四五六日天]|[上本这](?:周|星期)|(?:最近|近|过去)(?:一|七|两|三|十|三十|\d{1,3})天|(?:19|20|21)\d{2}[年./-]\d{1,2}[月./-]\d{1,2}[日号]?|\d{1,2}月\d{1,2}[日号]?|(?:19|20|21)\d{2}年\d{1,2}月|(?:19|20|21)\d{2}-\d{2}|上个?月|这个?月|本月|\d{1,2}月)/g

export function calendarPhrase(value) {
  return !value.includes('@') && /^@(?:(?:至|到|~|—|-)@)?$/.test(value.replace(dayPattern, '@'))
}

export function followupDate(text) {
  const value = text
    .replace(/^(?:换成|改成|查|看|就查|就看|那就|那|就|只看|只查|是)(?:一下)?/, '')
    .replace(/(?:的|呢|吧|就行|好了)+$/, '')
    .replace(/^从/, '')
  return calendarPhrase(value) ? value : ''
}
