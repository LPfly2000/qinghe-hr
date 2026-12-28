// All offsets are minutes relative to the roster date at midnight, even on overnight shifts.
export const leaveParts = { full: '整班', first: '前半班', last: '后半班' }
function at(clock) {
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5))
}
export function timeLabel(n) {
  const digits = i => String(i).padStart(2, '0')
  return (n >= 1440 ? '次日 ' : '') + digits(Math.floor(n / 60) % 24) + ':' + digits(n % 60)
}
export function splitShift(shift, part) {
  const from = at(shift.start), until = at(shift.end)
  const start = from, end = until < start ? until + 1440 : until
  if (!['first', 'last'].includes(part)) return { start, end }
  const pause = Number(shift.breakMinutes)
  const work = end - start - pause
  // An odd minute goes to the second period unless the schedule defines a different split.
  const first = Number(shift.firstMinutes || Math.floor(work / 2))
  if (!Number.isInteger(first) || first <= 0 || first >= work) return null
  const pauseStart = start + first, pauseEnd = pauseStart + pause
  return part === 'first'
    ? { start: pauseEnd, end, leaveStart: start, leaveEnd: pauseStart, pauseStart, pauseEnd }
    : { start, end: pauseStart, leaveStart: pauseEnd, leaveEnd: end, pauseStart, pauseEnd }
}
export function describeHalf(shift, part) {
  const rule = splitShift(shift, part)
  if (!rule || rule.leaveStart === undefined) return ''
  return leaveParts[part]+'请假 '+timeLabel(rule.leaveStart)+' – '+timeLabel(rule.leaveEnd)+' · 应出勤 '+timeLabel(rule.start)+' – '+timeLabel(rule.end)
}
// Only deduct the break that actually falls inside a half shift's clock interval.
export function defaultBreak(shift, part, inAt, outAt) {
  if (!part) return Number(shift.breakMinutes)
  const { pauseStart, pauseEnd } = splitShift(shift, part)
  return Math.max(0, Math.min(outAt, pauseEnd) - Math.max(inAt, pauseStart))
}
export function inConflict(shift, part, inAt, outAt) {
  const rule = splitShift(shift, part)
  if (!rule) return true
  if (part === 'first') return [inAt,outAt].some(t => t != null && t < rule.leaveEnd)
  if (part === 'last') return [inAt,outAt].some(t => t != null && t > rule.leaveStart)
  return false
}

export function leaveDays(record) {
  if(record?.status==='请假') return 1
  return record?.leavePart==='first'||record?.leavePart==='last'?0.5:0
}
