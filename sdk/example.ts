import { QingheClient, QingheError, type NewRequest, type ClientOptions } from '@qinghe/hr-sdk'

// 在服务端从配置或密钥库读取 options。样例不在加载时产生写入。
export async function monthlyHours(options: ClientOptions, month: string) {
  const api = new QingheClient(options)
  const totals = new Map<string, number>()
  for await (const row of api.iterate('attendance', { month, pageSize: 100 })) {
    const hours = (totals.get(row.employeeId) ?? 0) + row.hours
    totals.set(row.employeeId, Math.round(hours * 100) / 100)
  }
  return totals
}

export async function submit(options: ClientOptions, row: NewRequest, businessKey: string) {
  const api = new QingheClient(options)
  try {
    const receipt = await api.createRequest(row, businessKey)
    return receipt.data.id
  } catch (error) {
    if (error instanceof QingheError && error.status === 409) {
      throw new Error('提交冲突，请先核对原业务单号和申请内容。', { cause: error })
    }
    throw error
  }
}

// 每页在下游同一事务中处理覆盖、删除和游标保存，失败后从已保存的游标继续。
export async function syncAttendance(
  options: ClientOptions,
  month: string,
  cursor: string | undefined,
  commit: (
    page: import('@qinghe/hr-sdk').Changes<import('@qinghe/hr-sdk').AttendanceDetail>,
  ) => Promise<void>,
) {
  const api = new QingheClient(options)
  for await (const page of api.changePages('attendanceDetails', { month, cursor, pageSize: 200 }))
    await commit(page)
}

export async function confirmedLeave(
  api: QingheClient,
  period: import('@qinghe/hr-sdk').LeavePeriod,
  leaveId: string,
  reason: string,
  preview: import('@qinghe/hr-sdk').LeaveCalendar,
  key: string,
) {
  if (preview.conflicts.length || !preview.days) throw new Error('请先处理日期冲突或排休')
  return api.createRequest({ ...period, leaveId, reason, type: '请假', calendarToken: preview.token }, key)
}

// persist 必须在本地事务提交后才返回。失败时不要确认，下次重试同一页。
export async function consume(
  options: ClientOptions,
  persist: (rows: import('@qinghe/hr-sdk').BusinessEvent[]) => Promise<void>,
) {
  const api = new QingheClient(options)
  const page = await api.events('workflows')
  if (page.receipt) {
    await persist(page.data)
    await api.ackEvents('workflows', page.receipt)
  }
  return page.hasMore
}

export async function externalFlags(options: ClientOptions, employeeId: string) {
  const api = new QingheClient(options)
  const flags = new Map<string, boolean>()
  for await (const item of api.iterate('attributes', { employeeId })) {
    if (item.kind === 'boolean') flags.set(item.fieldId, item.value)
  }
  return flags
}

// 接入方须在提交前核对预检结果。保持原事件顺序与业务幂等键不变。
export async function checkClock(options: ClientOptions, punches: import('@qinghe/hr-sdk').DevicePunch[]) {
  const client = new QingheClient(options)
  const summary = await client.previewPunches(punches)
  if (!summary.previewId || summary.errorCount) return { summary }
  const previewId = summary.previewId
  return { summary, commit: (key:string) => client.submitPunches(punches,previewId,key) }
}

// 映射版本需经接入方确认。重试时沿用原始 row 与 key，不自动切换表单版本。
export async function submitERP(
  options: ClientOptions,
  row: import('@qinghe/hr-sdk').CustomRecordInput,
  key: string,
) {
  const client = new QingheClient(options)
  const receipt = await client.createRecord(row, key)
  const { data: [current] } = await client.list('records', {
    app: row.app,
    recordId: receipt.data.id,
  })
  return { receipt, current: current ?? null }
}
