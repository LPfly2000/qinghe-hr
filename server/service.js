import {scheduledExit,checkServiceDates} from './employment.js'
import {manualOnboard,transferOwner} from './lifecycle.js'
import {validateDepartmentEdit} from './organization.js'
import {drafts,writePay,recordRate}from './payroll.js'
import { saveReview, reviewResponse, editableReview } from './performance.js'
import {protectRoutes} from './reviewCoverage.js'
import { notifyRoleLoss,ensureReviewerCoverage,submitted,recordEmployment,terminate,decide,flowSql,notice,getSettings } from './flows.js'
import {syncPlanDate} from './planning.js'
import { assertCandidateCanEdit,registerHire } from './recruiting.js'
import { assertMonthOpen } from './migrations.js'
import { attendanceStatus, commitSchedule, punchAt, saveEntry, validateNeighbors } from './attendance.js'
export { attendanceStatus } from './attendance.js'
import { randomUUID } from 'node:crypto'
import { ensure, now, day, shiftLength, passwordHash, verify } from './db.js'

const labels = {
  employees: '员工',
  departments: '部门',
  shifts: '班次',
  attendance: '考勤',
  reviews: '考核目标',
  requests: '申请',
  payroll: '工资单',
  candidates: '候选人',
}
const regular = ['请假', '加班', '补卡']
const personnel = ['晋升', '转正', '调岗', '离职']
const allow = (condition) => ensure(condition, '没有操作权限', 403)
function text(value, label, max = 80, required = false) {
  ensure(value == null || typeof value === 'string', label + '格式不正确')
  const result = value?.trim() || ''
  ensure(!required || result, '请填写' + label)
  ensure(result.length <= max && !result.includes('\0'), label + '长度或格式不正确')
  return result
}
const required = (value, label, max) => text(value, label, max, true)
const choice = (value, label, list) => {
  ensure(list.includes(value), label + '无效')
  return value
}
function number(value, label, min = 0, max = 1e9) {
  ensure(
    typeof value === 'number' || (typeof value === 'string' && /^[+-]?\d+(\.\d+)?$/.test(value.trim())),
    '请填写有效的' + label,
  )
  const n = Number(value)
  ensure(
    n >= min && n <= max && n === Math.round(n * 100) / 100,
    label + '需介于 ' + min + ' 和 ' + max + ' 之间，最多两位小数',
  )
  return n
}
function date(value, label = '日期') {
  ensure(
    typeof value === 'string' &&
      /^(19|20|21)\d\d-\d\d-\d\d$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      day(value, 0) === value,
    label + '无效',
  )
  return value
}
function time(value, mandatory = false) {
  if (!mandatory && (value == null || value === '')) return ''
  ensure(typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value), '时间格式应为 HH:mm')
  return value
}
function range(start, end, max) {
  date(start, '开始日期')
  date(end, '结束日期')
  const count = (Date.parse(end) - Date.parse(start)) / 86400000 + 1
  ensure(count > 0 && count <= max, '日期范围需为 1 至 ' + max + ' 天')
  return Array.from({ length: count }, (_, i) => day(start, i))
}
function matching(db, table, id) {
  ensure(required(id, '编号') === id, '编号格式无效')
  const row = db.byId(table, id)
  ensure(row, '未找到' + labels[table], 404)
  return row
}
function scoped(db, user, id) {
  const employee = matching(db, 'employees', id)
  allow(
    user.role === 'admin' ||
      user.employeeId === id ||
      (user.role === 'manager' && user.department === employee.department),
  )
  return employee
}
function departmentOf(db, name) {
  const dep = required(name, '部门')
  ensure(db.one('SELECT id FROM departments WHERE name=?', dep), '请先创建部门「' + dep + '」')
  return dep
}
const shiftOf = (db, id) => matching(db, 'shifts', id)
const entry = (db, id, date) => db.one('SELECT * FROM attendance WHERE employeeId=? AND date=?', id, date)
export function state(db, user, month) {
  const { role, employeeId, department } = user
  const stamp = now(),
    admin = role === 'admin'
  const employees = admin
    ? db.all('SELECT * FROM employees ORDER BY rowid DESC')
    : role === 'manager'
      ? db.all('SELECT * FROM employees WHERE department=? ORDER BY rowid DESC', department)
      : db.all('SELECT * FROM employees WHERE id=?', employeeId)
  if (!admin) for (const e of employees) delete e.salary
  const visible = (table, order) => {
    const clauses = [],
      args = []
    if (!admin) {
      clauses.push(
        role === 'manager' ? 'employeeId IN (SELECT id FROM employees WHERE department=?)' : 'employeeId=?',
      )
      args.push(role === 'manager' ? department : employeeId)
    }
    if (table === 'attendance' && month !== undefined) {
      const first = date(required(month, '月份', 7) + '-01', '月份')
      const next = day(first, 32).slice(0, 7) + '-01'
      clauses.push('((date BETWEEN ? AND ?) OR (date BETWEEN ? AND ?))')
      args.push(day(first, -7), day(next, 6), day(stamp.slice(0, 10), -30), day(stamp.slice(0, 10), 7))
    }
    if(table==='requests')return db.all(flowSql+(clauses.length?' WHERE '+clauses.join(' AND '):'')+' ORDER BY r.createdAt DESC,r.rowid DESC',...args)
    return db.all(
      `SELECT * FROM ${table} ${clauses.length ? 'WHERE ' + clauses.join(' AND ') : ''} ORDER BY ${order}`,
      ...args,
    )
  }
  const shifts = db.all('SELECT * FROM shifts')
  const shiftMap = new Map(shifts.map((s) => [s.id, s]))
  return {
    user,
    today: stamp.slice(0, 10),
    demo: db.demo,
    settings:getSettings(db,user),lockedMonths:db.all('SELECT month FROM month_closures WHERE locked=1').map(r=>r.month),
    employees,
    shifts,
    departments: db.all('SELECT * FROM departments'),
    attendance: visible('attendance', 'date DESC,rowid DESC').map((r) =>
      attendanceStatus(r, shiftMap.get(r.shiftId), stamp),
    ),
    requests: visible('requests', 'createdAt DESC,rowid DESC').map((r) => ({
      ...r,
      targetDepartment: r.targetDepartment || '',
    })),
    reviews: visible('reviews', 'rowid DESC'),
    payroll: admin
      ? db.all('SELECT * FROM payroll ORDER BY month DESC,rowid DESC')
      : db.all(
          "SELECT * FROM payroll WHERE employeeId=? AND status='已发布' ORDER BY month DESC",
          employeeId,
        ),
    candidates: admin ? db.all('SELECT * FROM candidates ORDER BY rowid DESC') : [],
    logs: admin ? db.all('SELECT * FROM logs ORDER BY rowid DESC LIMIT 1000') : [],
    accounts: admin
      ? db
          .all('SELECT username,employeeId,role,disabled,version FROM accounts')
          .map((r) => ({ ...r, disabled: !!r.disabled }))
      : [],
  }
}

function saveEmployee(db, user, row, id, old) {
  const code = required(row.code, '工号', 40)
  ensure(
    !db.one('SELECT id FROM employees WHERE code=? AND id<>?', code, id),
    '工号 ' + code + ' 已存在',
    409,
  )
  const name = required(row.name, '姓名'),
    department = departmentOf(db, row.department)
  const position = required(row.position, '岗位'),
    level = text(row.level, '职级')
  const status = choice(row.status || '正式', '员工状态', ['正式', '试用', '离职'])
  const hireDate = date(row.hireDate || now().slice(0, 10), '入职日期')
  const contractEnd = row.contractEnd ? date(row.contractEnd, '合同到期日') : ''
  ensure(!contractEnd || contractEnd >= hireDate, '合同到期日早于入职日期')
  const salary = number(row.salary === '' ? 0 : (row.salary ?? 0), '基本工资')
  const phone = text(row.phone, '联系电话', 32)
  const shiftId = shiftOf(db, row.shiftId || db.one('SELECT id FROM shifts ORDER BY rowid LIMIT 1').id).id

  if(row.candidateId)ensure(!old,'只能由录用信息新建员工档案')
  const exitDate=status==='离职'?(old?.exitDate||now().slice(0,10)):''
  if(exitDate)ensure(hireDate<=exitDate,'入职日期不能晚于离职日期')
  const probationEnd=row.probationEnd?date(row.probationEnd,'试用到期日'):''
  ensure(!probationEnd||probationEnd>=hireDate,'试用到期日不得早于入职')
  const supervisorId=row.supervisorId?required(row.supervisorId,'直属上级'):null
  if(supervisorId){
    let parent=supervisorId
    const seen=new Set([id])
    while(parent){
      ensure(!seen.has(parent),'不能将本人或本人下属设为上级')
      seen.add(parent)
      const supervisor=matching(db,'employees',parent)
      ensure(supervisor.status!=='离职','请选择在职上级')
      ensure(supervisor.hireDate<=now().slice(0,10)||supervisor.hireDate<=hireDate,'该上级尚未入职且入职时间晚于员工，请重新选择',409)
      parent=supervisor.supervisorId
    }
  }
  if(old&&old.hireDate<hireDate){
   checkServiceDates(db,id,hireDate)
   if(hireDate>now().slice(0,10)){
     ensure(!db.one('SELECT 1 FROM organization_units WHERE headId=?',id),'该员工仍担任部门负责人，请先调整组织架构',409)
     ensure(!db.one("SELECT 1 FROM employees WHERE supervisorId=? AND status<>'离职' AND hireDate<?",id,hireDate),'存在已由此人管理的员工，请先交接汇报关系',409)
   }
   ensure(!db.one("SELECT 1 FROM requests WHERE employeeId=? AND status IN ('待审批','已通过') AND startDate<?",id,hireDate),'已有生效或待审批的申请早于新入职日期，请先核实',409)
   ensure(hireDate<=now().slice(0,10)||!db.one('SELECT 1 FROM accounts WHERE employeeId=? AND disabled=0',id),'账号已启用，不能将入职日期移至未来，请先核实员工状态',409)
   ensure(!db.one('SELECT 1 FROM payroll WHERE employeeId=? AND month<? AND status<>\'已作废\'',id,hireDate.slice(0,7)),'已有工资所属月份早于新入职日期，请先核实',409)
   ensure(!db.one('SELECT 1 FROM attendance WHERE employeeId=? AND date<?',id,hireDate),'已有考勤早于新入职日期，请先核实',409)
  }
  if(old&&old.department!==department&&status!=='离职')protectRoutes(db,{id,department})
  if(status==='离职' && old?.status!=='离职'){ensure(old,'新增档案请先选择正式或试用');terminate(db,user,id)}

  db.put('employees', {
    id,
    code,
    name,
    department,
    position,
    level,
    status,
    hireDate,
    contractEnd,
    phone,
    salary,
    shiftId,exitDate,probationEnd,supervisorId,
  })
  recordRate(db,user,db.byId('employees',id),old,row.salaryReason)
  recordEmployment(db,user,id,old,old?'编辑档案':'入职建档',null,old?now().slice(0,10):hireDate)
  if(old&&old.hireDate!==hireDate)syncPlanDate(db,user,id)
  if(row.candidateId)registerHire(db,user,id,row.candidateId,row.candidateVersion)
  else if(!old&&row.onboard===true)manualOnboard(db,user,db.byId('employees',id))
  return name + ' · ' + code
}

function request(db, row, employee, id) {
  ensure(employee.status !== '离职', '离职员工不能发起申请')
  const employeeId = employee.id,
    type = choice(row.type, '申请类型', [...regular, ...personnel])
  const reason = required(row.reason, '申请事由', 2000)
  const startDate = date(row.startDate),
    endDate = type === '请假' ? date(row.endDate || startDate) : startDate
  const dates = range(startDate, endDate, 366)
  const hours =
    type === '加班' ? number(row.hours, '加班时长', 0.01, 24) : type === '请假' ? dates.length * 8 : 0
  const targetPosition = type === '晋升' || type === '调岗' ? text(row.targetPosition, '目标岗位') : ''
  const targetLevel =
    type === '晋升'
      ? required(row.targetLevel, '目标职级')
      : type === '调岗'
        ? text(row.targetLevel, '目标职级')
        : ''
  const targetDepartment = type === '调岗' ? departmentOf(db, row.targetDepartment) : null
  const inTime = type === '补卡' ? time(row.inTime) : '',
    outTime = type === '补卡' ? time(row.outTime) : ''
  if (type === '补卡') ensure(inTime || outTime, '请填写至少一个补卡时间')
  if (type === '转正') ensure(employee.status === '试用', '仅试用员工可申请转正')
  db.put('requests', {
    id,
    employeeId,
    type,
    reason,
    startDate,
    endDate,
    hours,
    targetPosition,
    targetLevel,
    targetDepartment,
    inTime,
    outTime,
    status: '待审批',
    comment: '',
    createdAt: now(),
    approver: '',
  })
  return employee.name + ' · ' + type
}

function save(db, user, { key, row }) {
  ensure(typeof key === 'string' && Object.hasOwn(labels, key), '操作类型无效')
  allow(
    user.role === 'admin' ||
      key === 'requests' ||
      (user.role === 'manager' && ['reviews', 'attendance'].includes(key)),
  )
  ensure(row && typeof row === 'object' && !Array.isArray(row), '请填写有效内容')
  const old = row.id ? matching(db, key, row.id) : undefined
  if (old?.employeeId) scoped(db, user, old.employeeId)
  if (old && row.version !== undefined)
    ensure(old.version === row.version, '记录已更新，请关闭窗口并刷新后再操作', 409)
  let id = old?.id || randomUUID()
  if(old && key==='reviews')ensure(row.version===old.version,'考核已更新，请刷新',409)
  row = { ...old, ...row }
  let detail = ''
  if (key === 'employees') {
    detail = saveEmployee(db, user, row, id, old)
  } else if (key === 'departments') {
    const name = required(row.name, '部门名称')
    ensure(!db.one('SELECT id FROM departments WHERE name=? AND id<>?', name, id), '部门名称已存在', 409)
    const head=text(row.head,'部门负责人')
    validateDepartmentEdit(db,old,name,head)
    db.put(key, { id, name, head })
    detail = name
  } else if (key === 'shifts') {
    const name = required(row.name, '班次名称')
    ensure(!db.one('SELECT id FROM shifts WHERE name=? AND id<>?', name, id), '班次名称已存在', 409)
    const start = time(row.start, true),
      end = time(row.end, true),
      breakMinutes = number(row.breakMinutes || 0, '休息分钟', 0, 1439)
    ensure(
      Number.isInteger(breakMinutes) && shiftLength({ start, end }) > breakMinutes,
      '休息分钟需为整数且小于班次时长',
    )
    const firstMinutes=row.firstMinutes===undefined ? old?.firstMinutes??null
      : row.firstMinutes===null||row.firstMinutes==='' ? null
      : number(row.firstMinutes,'前半班工作分钟',1,1439)
    ensure(firstMinutes===null||Number.isInteger(firstMinutes)&&firstMinutes<shiftLength({start,end})-breakMinutes,'前半班分钟必须为正整数，且须为后半班保留工作时间')
    if (old && (old.start !== start || old.end !== end || old.breakMinutes !== breakMinutes || old.firstMinutes!==firstMinutes)) {
      // A published future shift is also a commitment. Changing it in place
      // would bypass conflict, approval, leave and clock checks for every assignee.
      const used=db.one('SELECT 1 FROM attendance WHERE shiftId=? LIMIT 1',id)
      ensure(!used,'该班次已有排班或打卡记录。请新增班次，再预检并调整未来排班',409)
    }
    db.put(key, { id, name, start, end, breakMinutes, firstMinutes })
    detail = name
  } else if (key === 'candidates') {
    assertCandidateCanEdit(db,id,true)
    const name = required(row.name, '姓名'),
      department = departmentOf(db, row.department)
    const phone = text(row.phone, '联系电话', 32),
      position = required(row.position, '应聘岗位')
    const stage = choice(row.stage || '初筛', '招聘阶段', ['初筛', '面试', '录用', '淘汰'])
    db.put(key, { id, name, phone, position, department, stage, note: text(row.note, '备注', 2000) })
    detail = name + ' · ' + stage
  } else {
    const employee = scoped(db, user, row.employeeId)
    const employeeId = employee.id
    ensure(!old || old.employeeId === employeeId, '不支持变更记录所属员工')
    ensure(
      user.role !== 'manager' || employeeId !== user.employeeId || key === 'requests',
      '主管不可修改本人的考勤和绩效，请联系管理员',
      403,
    )
    detail = employee.name
    if (key === 'requests') {
      ensure(!old, '已提交申请不可修改')
      detail = request(db, row, employee, id)
      submitted(db,user,row,employee,id)
    } else if (key === 'attendance') {
      const dateValue = date(row.date)
      assertMonthOpen(db, dateValue)
      ensure(!old || old.date === dateValue, '不支持变更考勤日期')
      ensure(dateValue >= employee.hireDate, '不可录入入职前考勤')
      ensure(employee.status !== '离职' || old, '不能为离职员工新增考勤')
      const shift = shiftOf(db, row.shiftId || employee.shiftId)
      const existing = entry(db, employeeId, dateValue)
      const inTime = time(row.inTime), outTime = time(row.outTime)
      const status = row.status === '休息' ? '休息' : ''
      ensure(!status || (!inTime && !outTime), '休息日请清空打卡时间')
      ensure(existing?.status !== '请假', '请假记录不可覆盖')
      ensure(!existing || old || (
        !existing.inTime && !existing.outTime && existing.status === status && existing.shiftId === shift.id
      ), '当日已有记录，请在原记录上编辑', 409)
      const next = { id: existing?.id || id, employeeId, date: dateValue, shiftId: shift.id, inTime, outTime, status }
      for (const key of ['in','out']) {
        const value = row[key + 'NextDay']
        if (value !== undefined) {
          ensure(typeof value === 'boolean', '请核对跨日标记')
          next[key+'Day'] = Number(value)
        } else if (existing?.shiftId === shift.id && next[key+'Time'] === existing[key+'Time']) {
          next[key+'Day'] = existing[key+'Day']
        }
      }
      if (!existing || existing.shiftId !== shift.id || existing.status !== status) validateNeighbors(db, next)
      if (row.actualBreakMinutes != null && row.actualBreakMinutes !== '') {
        next.actualBreakMinutes = number(row.actualBreakMinutes, '实际休息分钟', 0, 1439)
      }
      const reason = text(row.correctionReason, '更正原因', 500)
      saveEntry(db, user, existing, next, existing ? '人工更正' : '人工录入', reason)
      detail += ' · ' + dateValue + ' ' + shift.name + ' ' + (inTime || '—') + ' 至 ' + (outTime || '—')
    } else if (key === 'reviews') {
      const period = required(row.period, '考核周期')
      const goal = required(row.goal, '考核目标', 1000),
        weight = number(row.weight, '权重', 1, 100)
      const score = row.score == null || row.score === '' ? null : number(row.score, '得分', 0, 100)
      const sum =
        db.one(
          'SELECT SUM(weight) AS total FROM reviews WHERE employeeId=? AND period=? AND id<>?',
          employeeId,
          period,
          id,
        ).total || 0
      ensure(sum + weight <= 100.000001, '当前周期剩余权重为 ' + Math.round((100 - sum) * 100) / 100 + '%')
      const feedback = text(row.feedback, '评价', 2000)
      saveReview(db, user, { row, old, id, employeeId, period, goal, weight, score, feedback })
      detail += ' · ' + period
    } else if (key === 'payroll') {
      const pay=writePay(db,user,employee,id,old,row)
      id=pay.id
      detail+=' · '+pay.month+' · '+pay.status
    }
  }
  db.log(user.username, (old ? '编辑' : '新增') + labels[key], detail)
  return {id}
}

function punch(db, user, body) {
  return punchAt(db, user, body, now())
}
function schedule(db, user, body) {
  return commitSchedule(db, user, body)
}

function importRows(db, user, { rows }) {
  allow(user.role === 'admin')
  ensure(Array.isArray(rows) && rows.length && rows.length <= 500, '每次可导入 1 至 500 名员工')
  for (const [index, row] of rows.entries()) {
    try {
      ensure(row && typeof row === 'object' && !Array.isArray(row) && !row.id, '导入仅支持新增员工')
      saveEmployee(db, user, row, randomUUID())
    } catch (e) {
      if (e.status) e.message = '第 ' + (index + 2) + ' 行：' + e.message
      throw e
    }
  }
  db.log(user.username, '批量导入', '新增员工 ' + rows.length + ' 人')
  return { count: rows.length }
}
function account(db, user, { employeeId, username, password, role }) {
  allow(user.role === 'admin')
  const e = scoped(db, user, employeeId)
  ensure(e.status !== '离职', '离职员工不能开户')
  ensure(
    typeof username === 'string' && /^[a-z0-9._-]{3,32}$/i.test(username),
    '账号应为 3 至 32 位英文、数字或 . _ -',
  )
  choice(role, '角色', ['admin', 'manager', 'staff'])
  ensure(
    !db.one('SELECT username FROM accounts WHERE username=? OR employeeId=?', username, employeeId),
    '账号已存在或该员工已有账号',
    409,
  )
  db.run(
    'INSERT INTO accounts(username,employeeId,hash,role) VALUES(?,?,?,?)',
    username,
    employeeId,
    passwordHash(password),
    role,
  )
  db.log(user.username, '新增账号', username + ' · ' + e.name)
}
function disable(db, user, { username, disabled,version }) {
  allow(user.role === 'admin')
  ensure(typeof disabled === 'boolean', '账号状态无效')
  const target = db.one('SELECT * FROM accounts WHERE username=?', required(username, '账号'))
  if(version!==undefined)ensure(version===target?.version,'账号已被修改，请刷新确认角色及状态后再操作',409)
  ensure(target, '账号不存在', 404)
  ensure(target.employeeId !== user.employeeId, '不能停用自己的账号')
  ensure(disabled || db.byId('employees', target.employeeId).status !== '离职', '离职员工账号不可启用')
  const exit=scheduledExit(db,target.employeeId)
  ensure(disabled||!exit||exit>now().slice(0,10),'离职申请待复核，需先处理离职申请再启用账号',409)
  if(disabled){ensureReviewerCoverage(db,target.employeeId);notifyRoleLoss(db,target.employeeId)}
  const keys=disabled?db.one('SELECT count(*) n FROM integration_keys WHERE username=? AND revoked=0',target.username).n:0
  db.run('UPDATE accounts SET disabled=? WHERE username=?', +disabled, username)
  if(keys)db.log(user.username,'停用账号撤销接口密钥',target.username+' · '+keys+' 项')
  db.run('DELETE FROM sessions WHERE username=?', target.username)
  if(disabled)transferOwner(db,user,target.employeeId,'负责人账号停用')
  db.log(user.username, disabled ? '停用账号' : '启用账号', target.username)
}
function password(db, user, { oldPassword, password }, token) {
  const { hash } = db.one('SELECT hash FROM accounts WHERE username=?', user.username)
  ensure(verify(oldPassword, hash), '原密码不正确')
  ensure(oldPassword !== password, '请设置与原密码不同的新密码')
  db.run('UPDATE accounts SET hash=? WHERE username=?', passwordHash(password), user.username)
  db.run('DELETE FROM sessions WHERE username=? AND token<>?', user.username, token)
  db.log(user.username, '修改密码', user.name)
}
function self(db, user, { id, version, selfScore, selfNote, response, reply }) {
  const r = matching(db, 'reviews', id)
  allow(r.employeeId === user.employeeId)
  ensure(version === r.version, '考核已更新，请刷新', 409)
  editableReview(db, r.employeeId, r.period)
  ensure(r.response !== '申请复核', '已提交复核申请，请等待处理', 409)
  if (r.score == null) {
    db.run(
      'UPDATE reviews SET selfScore=?,selfNote=? WHERE id=?',
      number(selfScore, '自评分', 0, 100),
      required(selfNote, '自评说明', 2000),
      id,
    )
  } else {
    choice(response, '回应', ['已确认', '申请复核'])
    db.run(
      'UPDATE reviews SET response=?,reply=? WHERE id=?',
      response,
      text(reply, '回应说明', 2000, response === '申请复核'),
      id,
    )
  }
  reviewResponse(db, user, r, r.score == null ? '提交自评' : response)
  db.log(user.username, r.score == null ? '提交自评' : response, r.period + ' · ' + id)
}
function manageAccount(db, user, { username, role, password,version }) {
  allow(user.role === 'admin')
  const target = db.one('SELECT * FROM accounts WHERE username=?', required(username, '账号'))
  if(version!==undefined)ensure(version===target?.version,'账号已被修改，请刷新确认角色及状态后再操作',409)
  ensure(target && target.employeeId !== user.employeeId, '请通过个人菜单管理本人密码，不可更改自身权限')
  choice(role, '角色', ['admin', 'manager', 'staff'])
  if(role!==target.role){
   ensureReviewerCoverage(db,target.employeeId)
   protectRoutes(db,{id:target.employeeId,role})
   if(target.role==='admin'||target.role==='manager')transferOwner(db,user,target.employeeId,'负责人角色变更')
  }
  ensure(role !== target.role || password, '请变更角色或输入重置密码')
  db.run(
    'UPDATE accounts SET role=?,hash=? WHERE username=?',
    role,
    password ? passwordHash(password) : target.hash,
    target.username,
  )
  db.run('DELETE FROM sessions WHERE username=?', target.username)
  db.run('UPDATE integration_keys SET revoked=1 WHERE username=?', target.username)
  db.log(
    user.username,
    '调整账号并撤销接口密钥',
    target.username + ' · ' + target.role + ' → ' + role + (password ? ' · 重设密码' : ''),
  )
}
export const actions = {
  drafts,
  manageAccount,
  self,
  save,
  decide,
  punch,
  schedule,
  import: importRows,
  account,
  disable,
  password,
}
