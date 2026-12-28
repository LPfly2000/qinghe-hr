export type Role = 'admin' | 'manager' | 'staff'
export type EventResource =
  'departments' | 'employees' | 'attendance' | 'workflows' | 'reviews' | 'training' | 'payroll'
export declare const eventResources: readonly EventResource[]
export type EventType =
  | `${Exclude<EventResource, 'payroll'>}.${'created' | 'updated' | 'deleted'}`
  | `payroll.${'published' | 'corrected' | 'voided'}`
export interface BusinessEvent {
  seq: number
  createdAt: string
  type: EventType
  resourceId: string
  version: number
}
export interface EventPage {
  data: BusinessEvent[]
  nextAfter: number
  hasMore: boolean
  receipt: string | null
}
export type EventQuery = { pageSize?: number } & (
  { after?: number; recover?: false } | { after?: never; recover: true }
)
export type Scope =
  | `events:${EventResource}`
  | `${Resource}:read`
  | 'attendance:import'
  | 'records:create'
  | 'requests:write'
  | 'requests:withdraw'
  | 'requests:cancelLeave'
  | 'changes:read'
  | 'leaveCalendar:read'
export interface DevicePunch { code:string; stamp:string; kind:'IN'|'OUT' }
export interface PunchCounts { count:number; duplicates:number; unchanged:number }
export interface PunchReview extends PunchCounts {
  previewId:string|null
  expiresAt:string|null
  errorCount:number
  errors:Array<{index:number; message:string}>
}
export interface PunchReceipt extends PunchCounts { previewId:string; recordedAt:string }
export interface Identity {
  name: string
  username: string
  role: Role
  scopes: Scope[]
  appIds?: string[]
  expires: string
}
export interface Department {
  version: number
  id: string
  name: string
  head: string
}
export interface Employee {
  version: number
  id: string
  code: string
  name: string
  department: string
  position: string
  level: string
  status: '正式' | '试用' | '离职'
  hireDate: string
  contractEnd: string
  shiftId: string
}
export interface Shift {
  version: number
  id: string
  name: string
  start: string
  end: string
  breakMinutes: number
  firstMinutes: number | null
}
export interface Attendance {
  version: number
  id: string
  employeeId: string
  date: string
  shiftId: string
  inTime: string
  outTime: string
  status: '正常' | '迟到' | '早退' | '缺卡' | '请假' | '休息' | '待打卡' | '出勤中'
  hours: number
}
export interface AttendanceDetail extends Attendance {
  leavePart: 'first' | 'last' | null
  inDay: 0 | 1
  outDay: 0 | 1
  actualBreakMinutes: number | null
  workMinutes: number
  flags: ('迟到' | '早退' | '缺卡')[]
  lateMinutes: number
  earlyMinutes: number
}
export type LeaveKind = '事假' | '年假' | '婚假' | '病假' | '产假' | '陪产假' | '调休' | '其他'
export type LeavePart = 'full' | 'first' | 'last'
export interface LeavePeriod {
  leavePart?: LeavePart
  employeeId: string
  startDate: string
  endDate: string
}
export interface LeaveCalendar {
  leavePart?: 'first' | 'last'
  segment?: {
    label: string
    shiftId: string
    start: number
    end: number
    leaveStart: number
    leaveEnd: number
    pauseStart: number
    pauseEnd: number
  }
  days: number
  minutes: number
  off: string[]
  defaultDays: number
  conflicts: string[]
  token: string
}
export interface LeavePolicy {
  kinds: LeaveKind[]
  quotaKinds: LeaveKind[]
}
export interface AttendanceFormats {
  timeZone: 'Asia/Shanghai'
  aliases: Record<'code' | 'date' | 'inTime' | 'outTime' | 'shift' | 'stamp' | 'kind', string[]>
}
export interface LeaveAccount {
  version: number
  id: string
  employeeId: string
  title: string
  due: string
  allocation: number
  used: number
  pending: number
  available: number
}
export interface Workflow extends Pick<
  HRRequest,
  'id' | 'employeeId' | 'type' | 'status' | 'startDate' | 'endDate'
> {
  version: number
  route: 'double' | 'either' | 'hr'
  stage: 'manager' | 'hr' | 'done' | 'either'
  effect: '' | '待生效' | '需复核' | '已生效' | '已取消' | '历史已批'
  effectiveAt: string | null
  days: number | null
  leavePart: 'first' | 'last' | null
  updatedAt: string
  canWithdraw: boolean
}
export type NewRequest = {
  employeeId: string
  reason: string
  startDate: string
} & (
  | ({ type: '请假'; endDate?: string } & ({ leavePart?: 'full'; calendarToken?: string } | { leavePart: 'first' | 'last'; calendarToken: string }) & (
      | { leaveKind?: LeaveKind; leaveId?: never; leaveVersion?: never }
      | { leaveId: string; leaveKind?: never; leaveVersion?: number }
    ))
  | { type: '加班'; hours: number }
  | { type: '补卡'; inTime: string; outTime?: string }
  | { type: '补卡'; inTime?: string; outTime: string }
  | { type: '晋升'; targetLevel: string; targetPosition?: string }
  | { type: '调岗'; targetDepartment: string; targetPosition?: string; targetLevel?: string }
  | { type: '转正' | '离职' }
)
export interface HRRequest {
  id: string
  employeeId: string
  type: NewRequest['type']
  reason: string
  startDate: string
  endDate: string
  hours: number
  targetPosition: string
  targetLevel: string
  targetDepartment: string
  inTime: string
  outTime: string
  status: '待审批' | '已通过' | '已驳回' | '已撤回' | '已撤销'
  comment: string
  createdAt: string
  approver: string
}
export interface Review {
  version: number
  id: string
  employeeId: string
  period: string
  goal: string
  weight: number
  score: number | null
  feedback: string
  selfScore: number | null
  selfNote: string | null
  response: string | null
  reply: string | null
}
export interface Payroll {
  version: number
  id: string
  employeeId: string
  month: string
  base: number
  bonus: number
  deduction: number
  total: number
  status: '草稿' | '已发布'
}
export interface AppRecord {
  id: string
  employeeId: string
  app: string
  title: string
  due: string
  status: string
  version: number
  updated: string
  detail: string
  reply?: string
  [field: string]: unknown
}
export type CustomRecordInput = {
  app: `custom-${string}`
  appVersion: number
  employeeId: string
  title: string
  due: string
  detail?: string
} & Partial<Record<`field${0|1|2|3|4|5|6|7|8|9|10|11}`, string|number>>
export interface CustomRecordReceipt {
  data: { id: string; app: string; appVersion: number }
  replayed: boolean
}
export interface AppDefinition {
  version?: number
  fieldRules?: Partial<Record<`field${number}`, { required: boolean; options?: string[] }>>
  id: string
  name: string
  group: string
  access: 'team' | 'private' | 'service' | 'personal'
  title: string
  detail: string
  stages: string[]
  extra: Array<[string, string, 'date' | 'text' | 'count' | 'money' | 'number']>
  lead?: number
  tip?: string
  archived?: boolean
}
export type ProfileAttribute = {
  employeeId: string
  fieldId: string
  section: string
  label: string
  version: number
  fieldVersion: number
  retired: boolean
} & (
  | { kind: 'boolean'; value: boolean }
  | { kind: 'number'; value: number }
  | { kind: 'date' | 'text' | 'choice'; value: string }
)
export interface ResourceMap {
  attributes: ProfileAttribute
  departments: Department
  employees: Employee
  shifts: Shift
  attendance: Attendance
  attendanceDetails: AttendanceDetail
  workflows: Workflow
  leaveAccounts: LeaveAccount
  requests: HRRequest
  reviews: Review
  payroll: Payroll
  records: AppRecord
  apps: AppDefinition
}
export type Resource = keyof ResourceMap
export type Query<R extends Resource> = { page?: number; pageSize?: number } & (R extends
  'attendance' | 'attendanceDetails'
  ? { month: string; employeeId?: string }
  : R extends 'payroll'
    ? { month?: string; employeeId?: string }
    : R extends 'records'
      ? { app?: string; employeeId?: string; recordId?: string }
      : R extends 'workflows'
        ? { requestId?: string; employeeId?: string }
        : R extends 'reviews' | 'requests' | 'leaveAccounts' | 'attributes'
          ? { employeeId?: string }
          : {})
type Args<R extends Resource> = R extends 'attendance' | 'attendanceDetails'
  ? [params: Query<R>]
  : [params?: Query<R>]
export interface Page<T> {
  data: T[]
  total: number
  page: number
  pageSize: number
}
export type SyncResource =
  | 'employees'
  | 'departments'
  | 'shifts'
  | 'attendance'
  | 'attendanceDetails'
  | 'workflows'
  | 'requests'
  | 'leaveAccounts'
export declare const syncResources: readonly SyncResource[]
export declare const listFilters: Readonly<Record<Resource, readonly string[]>>
type SyncQuery<R extends SyncResource> = { cursor?: string; pageSize?: number } & (R extends
  'attendance' | 'attendanceDetails'
  ? { month: string }
  : {})
type SyncArgs<R extends SyncResource> = R extends 'attendance' | 'attendanceDetails'
  ? [params: SyncQuery<R>]
  : [params?: SyncQuery<R>]
export interface Changes<T> {
  data: (
    { id: string; operation: 'upsert'; record: T } | { id: string; operation: 'remove'; record: null }
  )[]
  hasMore: boolean
  nextCursor: string
}
export interface WithdrawInput {
  id: string
  version: number
  reason?: string
}
export type CancelLeaveInput = Required<WithdrawInput>
export interface Receipt<S extends '待审批' | '已撤回' | '已撤销' = '待审批'> {
  data: { id: string; status: S }
  replayed: boolean
}
export interface ClientOptions {
  baseUrl: string
  token: string
  timeoutMs?: number
}
export declare class QingheError extends Error {
  constructor(status: number, message: string, retryAfterSeconds?: number)
  readonly retryAfterSeconds?: number
  readonly status: number
}
export declare class QingheClient {
  constructor(options: ClientOptions)
  leaveCalendar(params: LeavePeriod): Promise<LeaveCalendar>
  leavePolicy(): Promise<LeavePolicy>
  previewPunches(punches: readonly DevicePunch[]):Promise<PunchReview>
  submitPunches(punches: readonly DevicePunch[], previewId: string, idempotencyKey: string):Promise<{data:PunchReceipt; replayed:boolean}>
  createRecord(row: CustomRecordInput, idempotencyKey: string): Promise<CustomRecordReceipt>
  attendanceFormats(): Promise<AttendanceFormats>
  changes<R extends SyncResource>(resource: R, ...args: SyncArgs<R>): Promise<Changes<ResourceMap[R]>>
  changePages<R extends SyncResource>(
    resource: R,
    ...args: SyncArgs<R>
  ): AsyncGenerator<Changes<ResourceMap[R]>, void, unknown>
  withdraw(row: WithdrawInput, idempotencyKey: string): Promise<Receipt<'已撤回'>>
  cancelLeave(row: CancelLeaveInput, idempotencyKey: string): Promise<Receipt<'已撤销'>>
  events(resource: EventResource, options?: EventQuery): Promise<EventPage>
  ackEvents(resource: EventResource, receipt: string): Promise<{ checkpoint: number }>
  me(): Promise<Identity>
  list<R extends Resource>(resource: R, ...args: Args<R>): Promise<Page<ResourceMap[R]>>
  iterate<R extends Resource>(resource: R, ...args: Args<R>): AsyncGenerator<ResourceMap[R], void, unknown>
  createRequest(row: NewRequest, idempotencyKey: string): Promise<Receipt>
}
