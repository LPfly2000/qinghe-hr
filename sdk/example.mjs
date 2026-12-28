// 只读联调，不创建申请，且不改变任何同步游标。
import { QingheClient } from './index.js'
const api = new QingheClient({ baseUrl: process.env.QH_BASE_URL, token: process.env.QH_TOKEN })
const identity = await api.me()
console.log('绑定角色', identity.role, '到期日', identity.expires)
if (identity.scopes.includes('employees:read')) {
  const ids = new Set()
  for await (const r of api.iterate('employees')) ids.add(r.id)
  console.log('可见员工人数', ids.size)
}
if (identity.scopes.includes('workflows:read')) {
  let pending = 0
  for await (const r of api.iterate('workflows')) if (r.status === '待审批') pending++
  console.log('待审批申请数', pending)
}
const { QH_EMPLOYEE_ID: employeeId, QH_START_DATE: startDate, QH_END_DATE: endDate } = process.env
if (identity.scopes.includes('leaveCalendar:read') && employeeId && startDate && endDate) {
  const preview = await api.leaveCalendar({ employeeId, startDate, endDate })
  console.log(
    '扣假天数',
    preview.days,
    '分钟',
    preview.minutes,
    '排休日数',
    preview.off.length,
    '冲突日数',
    preview.conflicts.length,
  )
  // 核对日期、分钟与冲突，再由用户确认后将 preview.token 作为 calendarToken 提交。
}
if (identity.scopes.includes('attributes:read') && employeeId) {
  console.log('可读取的扩展字段数', (await api.list('attributes', { employeeId })).total)
}
