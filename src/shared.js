import Papa from 'papaparse'
export const pages = {
  员工档案: 'employees',
  组织架构: 'departments',
  招聘管理: 'candidates',
  考勤管理: 'attendance',
  排班管理: 'shifts',
  审批中心: 'requests',
  绩效考核: 'reviews',
  晋升管理: 'requests',
  薪酬管理: 'payroll',
  账号管理: 'account',
  操作日志: 'logs',
}
export const titles = {
  employees: '员工',
  departments: '部门',
  candidates: '候选人',
  attendance: '考勤',
  shifts: '班次',
  requests: '申请',
  reviews: '考核目标',
  payroll: '工资单',
  account: '账号',
  password: '修改密码',
  punch: '上下班打卡',
  schedule: '批量排班',
  import: '批量导入员工',
}
export const roles = { admin: '管理员', manager: '部门主管', staff: '员工' }
export {addDays,summary,person} from '../shared/metrics.js'
export const money = (x) =>
  '¥' + Number(x).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export const reqTypes = ['请假', '加班', '补卡', '晋升', '转正', '调岗', '离职']
export const shift = (d, id) => d.shifts.find((x) => x.id === id) || {}
export const csvFields = {
  code: '工号',
  name: '姓名',
  department: '部门',
  position: '岗位',
  level: '职级',
  status: '状态',
  hireDate: '入职日期',
  contractEnd: '合同到期日',
  phone: '手机',
  salary: '基本工资',
  shiftId: '班次',
}
export function download(name, rows) {
  const url = URL.createObjectURL(
    new Blob(['\ufeff', Papa.unparse(rows, { escapeFormulae: true })], { type: 'text/csv;charset=utf-8' }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = name + '.csv'
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
