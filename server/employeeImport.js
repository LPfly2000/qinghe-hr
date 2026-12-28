import { createHmac, randomBytes } from 'node:crypto'
import { ensure, day, now } from './db.js'
import { actions } from './service.js'

const labels = {
  code: '工号',
  name: '姓名',
  department: '部门',
  position: '岗位',
  level: '职级',
  status: '状态',
  hireDate: '入职日期',
  contractEnd: '合同到期日',
  probationEnd: '试用到期日',
  phone: '手机',
  salary: '基本工资',
  shift: '班次',
  supervisorCode: '上级工号',
  username: '登录账号',
}
const editable = ['contractEnd', 'probationEnd', 'phone', 'supervisorCode']
const fields = Object.keys(labels)
const key = (s) =>
  String(s || '')
    .normalize('NFC')
    .toUpperCase()
const isObject = (v) => v && typeof v === 'object' && !Array.isArray(v)
const compact = (s) => s.replace(/[\s()-]/g, '')
const masked = (k, v) => (!v ? '空' : k === 'phone' ? '尾号 ' + v.slice(-4) : v)
function date(value) {
  const match = /^(19\d\d|20\d\d|21\d\d)[./年-](\d{1,2})[./月-](\d{1,2})日?$/.exec(value)
  if (!match) return ''
  const normalized = [match[1], match[2].padStart(2, '0'), match[3].padStart(2, '0')].join('-')
  return Number.isFinite(Date.parse(normalized)) && day(normalized, 0) === normalized ? normalized : ''
}
function indexBy(items, field) {
  const map = new Map()
  for (const x of items) {
    const id = key(x[field])
    if (!id) continue
    if (!map.has(id)) map.set(id, [])
    map.get(id).push(x)
  }
  return map
}
function parseBatch(body) {
  const { mode = 'create', rows, columns = [], defaults = {}, createDepartments = false } = body
  ensure(
    Object.keys(body).every((k) =>
      ['mode', 'rows', 'columns', 'defaults', 'createDepartments', 'token'].includes(k),
    ),
    '导入参数无效',
  )
  ensure(mode === 'create' || mode === 'update', '请选择新增或更新')
  ensure(Array.isArray(rows) && rows.length && rows.length <= 500, '每批仅支持 1 至 500 行数据')
  ensure(
    typeof createDepartments === 'boolean' && (!createDepartments || mode === 'create'),
    '仅新增模式可建立部门',
  )
  ensure(
    isObject(defaults) &&
      Object.entries(defaults).every(
        ([k, v]) =>
          ['department', 'shift', 'hireDate', 'status'].includes(k) &&
          typeof v === 'string' &&
          v.length <= 80,
      ),
    '默认值无效',
  )
  ensure(
    Array.isArray(columns) &&
      new Set(columns).size === columns.length &&
      columns.every((k) => editable.includes(k)),
    '包含不允许批量更新的列',
  )
  if (mode === 'update')
    ensure(columns.length && !Object.keys(defaults).length, '请勾选要更新的列，更新时不能使用默认值')
  const lines = new Set()
  const items = rows.map((raw, i) => {
    ensure(isObject(raw), '导入数据应按行提交')
    ensure(
      Object.keys(raw).every((k) => fields.includes(k) || ['line', 'width', 'expected'].includes(k)),
      '存在未支持的字段，请勿导入密码、权限或内部编号',
    )
    if (mode === 'update')
      ensure(
        Object.keys(raw).every(
          (k) => !fields.includes(k) || ['code', 'name', 'username', ...columns].includes(k),
        ),
        '更新内容包含未勾选列或受保护字段',
      )
    const line = raw.line ?? i + 2
    ensure(
      Number.isSafeInteger(line) && line >= 2 && line <= 2000000 && !lines.has(line),
      '来源行号无效或重复',
    )
    lines.add(line)
    const errors = [],
      warnings = [],
      changes = [],
      data = {}
    if (raw.width !== undefined || raw.expected !== undefined) {
      ensure(Number.isSafeInteger(raw.width) && Number.isSafeInteger(raw.expected), '列数格式无效')
      if (raw.width !== raw.expected)
        errors.push('本行 ' + raw.width + ' 列，表头 ' + raw.expected + ' 列。请核对分隔符和引号')
    }
    for (const k of fields) {
      const cell = raw[k] ?? ''
      ensure(
        typeof cell === 'string' || (k === 'salary' && Number.isFinite(cell)),
        '第 ' + line + ' 行的' + labels[k] + '格式不正确',
      )
      data[k] = String(cell).trim()
      if (
        /[\u0000-\u001f\u007f]/.test(data[k]) ||
        data[k].length > (k === 'phone' ? 32 : k === 'code' || k === 'supervisorCode' ? 40 : 80)
      )
        errors.push(labels[k] + '过长或含换行、控制字符')
      if (/^[=@]/.test(data[k]) || (/^[+-]/.test(data[k]) && !['phone', 'salary'].includes(k)))
        errors.push(labels[k] + '疑似公式，请转换为普通文本')
    }
    return { line, data, errors, warnings, changes, dep: null }
  })
  return { mode, defaults, columns, createDepartments, items }
}

function inspect(db, user, body) {
  const { mode, defaults, columns, createDepartments, items } = parseBatch(body)
  const creating = mode === 'create',
    today = now().slice(0, 10)
  const employees = db.all(
    'SELECT id,code,name,status,department,phone,supervisorId,version,hireDate,contractEnd,probationEnd FROM employees ORDER BY id',
  )
  const byCode = indexBy(employees, 'code'),
    byId = new Map(employees.map((x) => [x.id, x]))
  const byLine = indexBy(
    items.map((x) => ({ ...x.data, line: x.line })),
    'code',
  )
  const accounts = db.all('SELECT username,employeeId,disabled FROM accounts ORDER BY username')
  const byLogin = new Map(accounts.map((x) => [key(x.username), x]))
  const loginOwner = new Map(accounts.map((x) => [x.employeeId, x]))
  const repeatedLogin = indexBy(
    items.map((x) => ({ ...x.data, line: x.line })),
    'username',
  )
  const departments = new Map(db.all('SELECT id,name,version FROM departments').map((x) => [x.name, x]))
  if (defaults.department)
    ensure(departments.has(defaults.department), '默认部门必须选择已有部门，请刷新重试', 409)
  const shifts = db.all('SELECT id,name,version FROM shifts ORDER BY rowid')
  const byShift = new Map(shifts.map((x) => [x.name, x]))
  const additions = new Set(),
    pending = new Set(
      db.all("SELECT employeeId FROM phone_changes WHERE status='待核对'").map((x) => x.employeeId),
    )
  const phoneCount = new Map()
  const replacing = new Set(
    !creating && columns.includes('phone')
      ? items.filter((x) => x.data.phone).map((x) => key(x.data.code))
      : [],
  )
  for (const e of [...employees.filter((e) => !replacing.has(key(e.code))), ...items.map((x) => x.data)]) {
    if (!e.phone) continue
    const n = phoneKey(e.phone)
    if (!phoneCount.has(n)) phoneCount.set(n, new Set())
    phoneCount.get(n).add(key(e.code))
  }
  const staged = new Map()
  const facts = []
  for (const item of items) {
    const { data: v, errors, warnings, changes } = item
    const code = key(v.code)
    const existing = byCode.get(code) || [],
      old = existing[0]
    const duplicates = byLine.get(code) || []
    item.old = old
    if (!v.code) errors.push('缺少工号')
    if (!v.name) errors.push('缺少姓名')
    if (duplicates.length > 1)
      errors.push(
        '工号在文件中重复，涉及第 ' +
          duplicates
            .slice(0, 5)
            .map((x) => x.line)
            .join('、') +
          ' 行' +
          (duplicates.length > 5 ? '等' : ''),
      )
    if (existing.length > 1) errors.push('已有档案存在近似工号，请先人工核对')
    if (creating && old)
      errors.push('工号已存在' + (old.status === '离职' ? '（已离职）' : '') + '，新增不会覆盖旧档案')
    if (!creating) {
      if (!old) errors.push('未找到该工号的现有档案')
      else {
        if (v.name !== old.name) errors.push('姓名与现有工号不一致，请核实人员')
        if (old.status === '离职') errors.push('已离职档案不可批量更新')
        if (old.hireDate > today) errors.push('待入职档案不可批量更新，请在员工档案中核对')
      }
    }
    if (code && duplicates.length === 1) staged.set(code, item)
    const login = byLogin.get(key(v.username)),
      owner = loginOwner.get(old?.id)
    if (v.username) {
      if (!/^[a-zA-Z0-9._-]{3,32}$/.test(v.username))
        errors.push('登录账号须为 3 至 32 位英文、数字、点、下划线或短横线')
      if ((repeatedLogin.get(key(v.username)) || []).length > 1) errors.push('登录账号在文件中重复')
      if (login && (creating || login.employeeId !== old?.id)) errors.push('登录账号已被其他档案使用')
      else if (owner && key(owner.username) !== key(v.username)) errors.push('账号与现有档案的绑定不符')
      else if (!login) warnings.push('此账号尚未开通，导入不会开户')
      else if (login.disabled) warnings.push('绑定账号当前已停用')
    }
    if (creating) {
      const fallback = {
        department: defaults.department?.trim() || '',
        status: defaults.status || '正式',
        hireDate: defaults.hireDate || today,
        shift: defaults.shift || shifts[0]?.name || '',
      }
      const used = []
      for (const k of Object.keys(fallback))
        if (!v[k] && fallback[k]) {
          v[k] = fallback[k]
          used.push(labels[k])
        }
      if (used.length) warnings.push('采用默认值：' + used.join('、'))
      if (!v.department) errors.push('缺少部门')
      else if (!departments.has(v.department)) {
        if (!createDepartments) errors.push('部门不存在，请先建部门或确认按名称新增')
        else {
          additions.add(v.department)
          warnings.push('将新增部门：' + v.department)
        }
      }
      if (!v.position) errors.push('缺少岗位')
      if (!byShift.has(v.shift)) errors.push('班次名称未匹配，请使用系统已有班次')
      if (['在职', '正式员工', '已转正'].includes(v.status)) v.status = '正式'
      if (['试用期', '试用员工'].includes(v.status)) v.status = '试用'
      if (!['正式', '试用'].includes(v.status)) errors.push('仅可新增正式或试用员工')
      if (!v.salary) {
        v.salary = '0'
        warnings.push('基本工资默认 0，发薪前请核对')
      }
      if (!/^\d+(\.\d{1,2})?$/.test(v.salary) || Number(v.salary) > 1e9)
        errors.push('基本工资须为 0 至 10 亿，最多两位小数')
    }
    for (const k of ['hireDate', 'probationEnd', 'contractEnd']) {
      if (!v[k]) continue
      const formatted = date(v[k])
      if (!formatted) errors.push(labels[k] + '不是有效日期')
      else v[k] = formatted
    }
    const hire = creating ? v.hireDate : old?.hireDate
    const contract = v.contractEnd || (!creating && old?.contractEnd),
      probation = v.probationEnd || (!creating && old?.probationEnd)
    if (hire && date(hire)) {
      if (hire > today) warnings.push('入职日尚未到达')
      if (contract && date(contract) && contract < hire) errors.push('合同到期日早于入职日期')
      if (probation && date(probation) && probation < hire) errors.push('试用到期日早于入职日期')
    }
    if (contract && date(contract) && contract < today) warnings.push('合同已到期，请核对')
    if (probation && contract && date(probation) && date(contract) && probation > contract)
      errors.push('试用截止晚于合同到期，请核对')
    if (creating && v.status === '试用' && !probation) warnings.push('试用员工未填写试用到期日')
    if (v.phone) {
      const phone = compact(v.phone)
      if (!/^\+?\d{6,20}$/.test(phone))
        errors.push('联系电话格式无效，请使用 6 至 20 位数字，可含国际区号、空格和连字符')
      else if (!/^1[3-9]\d{9}$/.test(phone)) warnings.push('非常见大陆手机号，请核对国际号码或座机')
      if (phoneCount.get(phoneKey(v.phone))?.size > 1) warnings.push('该联系电话出现在多个工号中，请核实')
      if (!creating && old && old.phone !== v.phone && pending.has(old.id))
        errors.push('该员工有待核对的手机更正，请先处理')
    }
    if (!creating && old) {
      if (!columns.some((k) => !!v[k])) warnings.push('所选字段均为空，原值保留')
      for (const k of columns) {
        const before = k === 'supervisorCode' ? byId.get(old.supervisorId)?.code : old[k]
        if (v[k] && (k === 'supervisorCode' ? key(v[k]) !== key(before) : v[k] !== before))
          changes.push({ key: k, label: labels[k], before: masked(k, before), after: masked(k, v[k]) })
      }
      if (!changes.length && !warnings.length) warnings.push('与现有值相同，无需更新')
    }
    item.write = creating || changes.length > 0
    facts.push([
      item.line,
      v,
      old?.id,
      old?.version,
      login,
      owner,
      departments.get(v.department),
      byShift.get(v.shift),
    ])
  }
  // Follow the proposed graph through unchanged employees as well as new or updated rows.
  // Saving parents before children also permits a safe reversal of an existing reporting line.
  const order = [],
    visited = new Set()
  for (const item of items) {
    if (visited.has(item)) continue
    const path = [],
      seen = new Set()
    let current = item
    let node = key(item.data.code)
    while (node) {
      if (seen.has(node)) {
        for (const entry of path) entry.errors.push('上级关系形成循环，请检查本人及上级工号')
        break
      }
      seen.add(node)
      const existing = byCode.get(node) || []
      if (current) {
        if (visited.has(current)) break
        path.push(current)
      }
      const requested = current?.data.supervisorCode
      const parent = requested || (!creating || !current ? byId.get(existing[0]?.supervisorId)?.code : '')
      if (!parent) break
      const ref = key(parent)
      const stagedSupervisor = staged.get(ref)
      const system = byCode.get(ref) || []
      if (
        (byLine.get(ref) || []).length > 1 ||
        system.length > 1 ||
        (!system.length && (!creating || !stagedSupervisor)) ||
        system[0]?.status === '离职'
      ) {
        path.at(-1).errors.push('上级工号未找到、已离职或存在重复')
        break
      }
      if (requested) {
        const managerStart =
          creating && stagedSupervisor ? stagedSupervisor.data.hireDate : system[0]?.hireDate
        const memberStart = creating ? current.data.hireDate : current.old?.hireDate
        if (managerStart > today && managerStart > memberStart)
          current.errors.push('上级尚未入职且入职日晚于员工，无法建立当前汇报关系')
      }
      if (system[0]) facts.push(['上级', system[0].id, system[0].version])
      if (stagedSupervisor) path.at(-1).dep = stagedSupervisor
      node = ref
      current = stagedSupervisor
    }
    for (const entry of path.reverse()) {
      visited.add(entry)
      order.push(entry)
    }
  }
  const ids = new Map(employees.map((e) => [key(e.code), e.id]))
  return { mode, creating, today, defaults, columns, items, order, additions, byShift, ids, facts }
}

function write(db, user, plan, commit) {
  const { creating, items, order, additions, byShift, ids } = plan
  if (!commit) db.run('SAVEPOINT employee_preview')
  try {
    for (const department of additions) {
      const people = items.filter((x) => x.data.department === department)
      if (people.every((x) => x.errors.length)) continue
      try {
        actions.save(db, user, { key: 'departments', row: { name: department, head: '' } })
      } catch (e) {
        if (!e.status || commit) throw e
        for (const x of people) x.errors.push('部门创建失败：' + e.message)
      }
    }
    for (const item of order) {
      const { data: v, old, changes, errors, dep } = item
      if (dep?.errors.length && !errors.length) errors.push('上级所在的第 ' + dep.line + ' 行需先修正')
      if (errors.length || !item.write) continue
      const target = creating
        ? {
            code: v.code,
            name: v.name,
            department: v.department,
            level: v.level,
            position: v.position,
            status: v.status,
            hireDate: v.hireDate,
            contractEnd: v.contractEnd,
            probationEnd: v.probationEnd,
            salary: v.salary,
            phone: v.phone,
            shiftId: byShift.get(v.shift).id,
          }
        : {
            id: old.id,
            version: old.version,
            ...Object.fromEntries(
              changes.filter((c) => c.key !== 'supervisorCode').map((c) => [c.key, v[c.key]]),
            ),
          }
      if (v.supervisorCode) {
        target.supervisorId = ids.get(key(v.supervisorCode))
        ensure(target.supervisorId, '上级档案尚未就绪，请重新预检', 409)
      }
      if (!commit) db.run('SAVEPOINT employee_row')
      try {
        const { id } = actions.save(db, user, { key: 'employees', row: target })
        ids.set(key(v.code), id)
      } catch (error) {
        if(error.message==='QH_CONTRACT_MANAGED'){
          error=Object.assign(new Error('合同到期日由合同台账维护，请在台账核对'),{status:409})
        }
        if (!error.status) throw error
        if (commit) {
          error.message = '第 ' + item.line + ' 行：' + error.message
          throw error
        }
        db.run('ROLLBACK TO employee_row')
        errors.push(error.message)
      } finally {
        if (!commit) db.run('RELEASE employee_row')
      }
    }
  } finally {
    if (!commit) {
      db.run('ROLLBACK TO employee_preview')
      db.run('RELEASE employee_preview')
    }
  }
}
function processBatch(db, user, body, commit, secret) {
  const snapshot = inspect(db, user, body)
  const { items, facts, mode, today, creating, additions } = snapshot
  const rows = items.map(({ line, data: v, errors, warnings, write, changes }) => ({
    line,
    code: v.code,
    name: v.name,
    errors,
    warnings,
    write,
    changes,
    ...(creating
      ? {
          department: v.department,
          status: v.status,
          hireDate: v.hireDate,
          shift: v.shift,
          supervisorCode: v.supervisorCode,
        }
      : {}),
  }))
  const count = rows.filter((r) => r.write).length
  if (commit)
    ensure(typeof body.token === 'string' && /^\d{13}\.[a-f0-9]{64}$/.test(body.token), '请先完成预检', 409)
  const issued = commit ? Number(body.token.split('.')[0]) : Date.now()
  const digest = createHmac('sha256', secret)
    .update(
      JSON.stringify([
        issued,
        user.username,
        user.employeeId,
        today,
        mode,
        body.columns,
        body.defaults,
        body.createDepartments,
        body.rows,
        facts,
        rows,
      ]),
    )
    .digest('hex')
  const token = issued + '.' + digest
  if (commit) {
    ensure(
      Number.isSafeInteger(issued) &&
        Date.now() - issued >= 0 &&
        Date.now() - issued <= 20 * 60000 &&
        token === body.token,
      '预检结果已过期或数据发生变化，请重新预检',
      409,
    )
    ensure(count > 0 && !rows.some((r) => r.errors.length), '存在错误或没有待写入的档案，请重新预检', 409)
  }
  // Use precisely the same employee and department writers and triggers on both passes.
  // Preview is rolled back, and any failed commit rolls back the whole outer transaction.
  write(db, user, snapshot, commit)
  if (commit) {
    db.log(
      user.username,
      creating ? '批量导入员工' : '批量更新员工',
      '写入 ' +
        count +
        ' 人 · 跳过 ' +
        (rows.length - count) +
        ' 人 · 新增部门 ' +
        additions.size +
        ' 个' +
        (creating ? '' : ' · ' + body.columns.map((k) => labels[k]).join('、')),
    )
    return { ok: true, count, departments: additions.size, skipped: rows.length - count }
  }
  const invalid = rows.filter((r) => r.errors.length).length
  return {
    rows,
    invalid,
    warning: rows.filter((r) => r.warnings.length).length,
    count: rows.filter((r) => !r.errors.length && r.write).length,
    departments: [...additions],
    token: !invalid && count ? token : null,
  }
}
export function mountEmployeeImport(app, db, auth) {
  const secret = randomBytes(32)
  app.get('/api/employee-import/quality', auth, (req, res) => {
    ensure(req.user.role === 'admin', '仅管理员可查看员工档案体检', 403)
    res.json(quality(db, true))
  })
  for (const mode of ['preview', 'commit'])
    app.post('/api/employee-import/' + mode, auth, (req, res) => {
      ensure(req.user.role === 'admin', '仅管理员可导入员工档案', 403)
      res.json(db.transaction(() => processBatch(db, req.user, req.body, mode === 'commit', secret)))
    })
}

// Counts for the administrator's rule-based assistant. Never include employee identifiers or contact data.
export function employeeQualitySummary(db, user) {
  if (user?.role !== 'admin') return null
  return quality(db, false).summary
}

const rules = {
  code: ['工号重复', 'error'],
  incomplete: ['基础字段缺失', 'error'],
  department: ['部门未匹配', 'error'],
  shift: ['班次未匹配', 'error'],
  managerChain: ['主管链异常', 'error'],
  dates: ['日期或先后顺序异常', 'error'],
  accountState: ['离职后账号未停用', 'error'],
  phone: ['联系电话格式异常', 'warning'],
  sharedPhone: ['多人使用同一号码', 'warning'],
  expiredContract: ['合同已到期', 'warning'],
  probation: ['试用截止待核对', 'warning'],
  managerMissing: ['未设置直属上级', 'warning'],
  noAccount: ['尚未开通账号', 'warning'],
}
function quality(db, details) {
  const today = now().slice(0, 10)
  const people =
    db.all(`SELECT e.id,e.code,e.name,e.status,e.department,e.position,e.supervisorId,e.phone,e.hireDate,e.contractEnd,
 e.probationEnd,e.exitDate, a.disabled,a.role, d.id AS departmentId,s.id AS validShift
 FROM employees e LEFT JOIN accounts a ON a.employeeId=e.id
 LEFT JOIN departments d ON d.name=e.department LEFT JOIN shifts s ON s.id=e.shiftId ORDER BY e.code`)
  const byId = new Map(people.map((e) => [e.id, e]))
  const codes = indexBy(people, 'code'),
    phones = new Map()
  const groups = Object.entries(rules).map(([key, [label, severity]]) => ({
    key,
    label,
    severity,
    count: 0,
  }))
  const counters = new Map(groups.map((r) => [r.key, r]))
  const rows = []
  const summary = { total: people.length, active: 0, affected: 0, errors: 0, warnings: 0, groups }
  for (const e of people)
    if (e.status !== '离职' && e.hireDate <= today && e.phone) {
      const value = phoneKey(e.phone)
      phones.set(value, (phones.get(value) || 0) + 1)
    }
  for (const e of people) {
    const issues = []
    const add = (k) => {
      issues.push(k)
      counters.get(k).count++
    }
    const active = e.status !== '离职' && e.hireDate <= today
    if (active) summary.active++
    if (codes.get(key(e.code))?.length > 1) add('code')
    if (!e.code?.trim() || !e.name?.trim() || !e.position?.trim()) add('incomplete')
    if (!e.departmentId) add('department')
    if (!e.validShift) add('shift')
    if (
      !date(e.hireDate) ||
      [e.probationEnd, e.contractEnd, e.exitDate].some(
        (value) => value && (!date(value) || value < e.hireDate),
      ) ||
      (e.contractEnd && e.probationEnd > e.contractEnd)
    )
      add('dates')
    if (e.status === '离职' && e.disabled === 0) add('accountState')
    if (active) {
      if (e.supervisorId) {
        let next = e.supervisorId
        const seen = new Set([e.id])
        while (next) {
          const parent = byId.get(next)
          if (!parent || seen.has(next) || parent.status === '离职' || parent.hireDate > today) {
            add('managerChain')
            break
          }
          seen.add(next)
          next = parent.supervisorId
        }
      } else if (e.role !== 'admin') add('managerMissing')
      if (e.phone) {
        if (!/^\+?\d{6,20}$/.test(compact(e.phone))) add('phone')
        if (phones.get(phoneKey(e.phone)) > 1) add('sharedPhone')
      }
      if (e.contractEnd && date(e.contractEnd) && e.contractEnd < today) add('expiredContract')
      if (e.status === '试用' && (!e.probationEnd || e.probationEnd <= today)) add('probation')
      if (e.role === null && e.hireDate <= today) add('noAccount')
    }
    if (!issues.length) continue
    summary.affected++
    if (issues.some((k) => rules[k][1] === 'error')) summary.errors++
    if (issues.some((k) => rules[k][1] === 'warning')) summary.warnings++
    if (details)
      rows.push({
        id: e.id,
        code: e.code,
        name: e.name,
        department: e.department,
        status: e.status,
        issues,
      })
  }
  const score = (r) =>
    r.issues.some((k) => rules[k][1] === 'error')
      ? 2
      : r.issues.some((k) => !['managerMissing', 'noAccount'].includes(k))
        ? 1
        : 0
  rows.sort((a, b) => score(b) - score(a))
  return { summary, rows, today }
}
function phoneKey(value) {
  return compact(value).replace(/^(?:\+86|0086)(?=1\d{10}$)/, '')
}
