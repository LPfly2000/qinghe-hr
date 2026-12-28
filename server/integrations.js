import {canIssueRecords,checkRecordGrant,mountRecordCreate,setupRecordReceipts} from './integrationRecords.js'
import {setupLimits,limitFields,limitJoins,accessLimit,saveLimit,effectiveApps} from './integrationAccess.js'
import {mountTimeclocks} from './timeclock.js'
import { externalAttributes } from './attributes.js'
import {
  setupEvents,
  subscribe,
  eventScopes,
  mountEventRoutes,
  subscriptionInfo,
} from './integrationEvents.js'
import { randomBytes, randomUUID, createHash } from 'node:crypto'
import { day, ensure, now } from './db.js'
import { attendanceStatus, actions } from './service.js'
import { appList, allowedRecords, decodeRecord } from './extensions.js'
import { allApps, canSee } from '../shared/catalog.js'
import { leaveCalendar } from './leave.js'
import { scope, visibleEmployee } from './access.js'
import { withdraw, cancel, getSettings, balanceFor } from './flows.js'
import { canWithdraw, kinds } from '../shared/workflow.js'

export const syncResources = [
  'departments',
  'employees',
  'shifts',
  'attendance',
  'attendanceDetails',
  'requests',
  'workflows',
  'leaveAccounts',
]
const attendanceResources = ['attendance', 'attendanceDetails']
const resources = [
  'attributes',
  'workflows',
  'leaveAccounts',
  'attendanceDetails',
  'departments',
  'employees',
  'shifts',
  'attendance',
  'requests',
  'reviews',
  'payroll',
  'records',
  'apps',
]
export const scopes = new Set([
  ...eventScopes,
  ...resources.map((x) => x + ':read'),
  'attendance:import',
  'records:create',
  'requests:write',
  'requests:withdraw',
  'requests:cancelLeave',
  'changes:read',
  'leaveCalendar:read',
])
export const attendanceAliases = {
  code: [
    '工号',
    '员工编号',
    '员工工号',
    '人员编号',
    '考勤号码',
    '职工号',
    'employeeid',
    'code',
    'empno',
    'userid',
    'pin',
  ],
  date: ['归属日期', '归属日', '日期', '考勤日期', '出勤日期', 'date', 'workdate'],
  inTime: ['上班时间', '签到时间', '上班', '签到', '上班打卡时间', 'intime', 'clockin', 'checkin'],
  outTime: ['下班时间', '签退时间', '下班', '签退', '下班打卡时间', 'outtime', 'clockout', 'checkout'],
  shift: ['班次', '班次名称', '工作班次', 'shift'],
  stamp: [
    '打卡时间',
    '考勤时间',
    '记录时间',
    '刷卡时间',
    '签到日期时间',
    '时间戳',
    'timestamp',
    'datetime',
    'checktime',
  ],
  kind: [
    '打卡类型',
    '考勤类型',
    '方向',
    '进出方向',
    '上下班',
    '签到类型',
    '考勤状态',
    'checktype',
    'type',
    'kind',
    'direction',
  ],
}

const pick = (row, fields) =>
  Object.fromEntries(
    fields
      .split(',')
      .filter((k) => Object.hasOwn(row, k))
      .map((k) => [k, row[k]]),
  )
const publicFields = {
  departments: 'id,name,head,version',
  employees: 'id,code,name,department,position,level,status,hireDate,contractEnd,shiftId,version',
  shifts: 'id,version,name,start,end,breakMinutes,firstMinutes',
  requests:
    'id,employeeId,startDate,reason,type,endDate,hours,inTime,outTime,targetDepartment,targetPosition,targetLevel,status,comment,createdAt,approver',
  reviews: 'id,version,employeeId,period,goal,weight,score,feedback,selfScore,selfNote,response,reply',
  payroll: 'id,version,employeeId,month,base,bonus,deduction,total,status',
  attendance: 'id,version,employeeId,date,shiftId,inTime,outTime,status,hours',
  workflows:
    'id,employeeId,type,startDate,endDate,status,route,stage,effect,effectiveAt,updatedAt,version,days,leavePart',
  leaveAccounts: 'id,version,employeeId,title,due',
  records: 'id,version,employeeId,app,title,due,status,detail,updated,reply',
  apps: 'id,name,group,access,title,detail,stages,extra,lead,tip,archived,version,fieldRules',
}
publicFields.attendanceDetails =
  publicFields.attendance + ',inDay,outDay,actualBreakMinutes,workMinutes,flags,lateMinutes,earlyMinutes,leavePart'

const employeeFilter = new Set([
  'attributes',
  'workflows',
  'leaveAccounts',
  'attendanceDetails',
  'attendance',
  'requests',
  'reviews',
  'payroll',
  'records',
])
const hash = (value) => createHash('sha256').update(value).digest('hex')
const allowed = (role, scope) =>
  scopes.has(scope) &&
  (role === 'admin' || !['events:payroll', 'payroll:read', 'requests:cancelLeave', 'attendance:import'].includes(scope))
const admin = (req, res, next) => {
  ensure(req.user.role === 'admin', '仅管理员可管理开放接口密钥', 403)
  next()
}
import {captureInterface} from './accessAudit.js'
function setup(db) {
  db.transaction(() => {
    db.run(`CREATE TABLE IF NOT EXISTS integration_keys (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, username TEXT NOT NULL REFERENCES accounts(username),
      digest TEXT UNIQUE NOT NULL, prefix TEXT NOT NULL, scopes TEXT NOT NULL,
      expires TEXT NOT NULL, createdAt TEXT NOT NULL, lastUsed TEXT NOT NULL DEFAULT '',
      revoked INTEGER NOT NULL DEFAULT 0
    )`)
    db.run(`CREATE TABLE IF NOT EXISTS integration_requests (
      keyId TEXT NOT NULL REFERENCES integration_keys(id), nonce TEXT NOT NULL,
      fingerprint TEXT NOT NULL, requestId TEXT NOT NULL REFERENCES requests(id),
      PRIMARY KEY (keyId,nonce)
    )`)
    db.run(`CREATE TABLE IF NOT EXISTS integration_sync (
      channel TEXT PRIMARY KEY, keyId TEXT NOT NULL REFERENCES integration_keys(id), resource TEXT NOT NULL,
      month TEXT NOT NULL,cursor TEXT NOT NULL,position TEXT NOT NULL, previous TEXT,undo TEXT,updatedAt INTEGER NOT NULL,
      UNIQUE(keyId,resource,month)
    )`)
    db.run(`CREATE TABLE IF NOT EXISTS integration_hashes (
      channel TEXT NOT NULL REFERENCES integration_sync(channel) ON DELETE CASCADE,
      id TEXT NOT NULL, digest TEXT NOT NULL, PRIMARY KEY(channel,id)
    ) WITHOUT ROWID`)
    db.run('CREATE INDEX IF NOT EXISTS sync_expiry ON integration_sync(updatedAt)')
    db.run('CREATE INDEX IF NOT EXISTS extension_owner ON extensions(employeeId,app)')
    setupLimits(db)
    setupRecordReceipts(db)
    setupEvents(db)
    // Re-enabling an employee's interactive account must not re-enable any
    // client credentials that were active before suspension.
    db.run(`CREATE TRIGGER IF NOT EXISTS integration_disable_revoke AFTER UPDATE OF disabled ON accounts
     WHEN NEW.disabled=1 BEGIN
       UPDATE integration_keys SET revoked=1 WHERE revoked=0 AND username=NEW.username;
     END`)
    db.run(`CREATE TRIGGER IF NOT EXISTS integration_disable_sync AFTER UPDATE OF revoked ON integration_keys
     WHEN NEW.revoked=1 BEGIN DELETE FROM integration_sync WHERE keyId=NEW.id; END`)
    const revoked=db.run('UPDATE integration_keys SET revoked=1 WHERE revoked=0 AND username IN (SELECT username FROM accounts WHERE disabled=1)').changes
    if(revoked)db.log('system','清理停用账号接口授权',String(revoked)+' 项')
  })
}

function issue(db, user, { name, username, scopes: requested, expires, appIds }) {
  ensure(
    typeof name === 'string' && name.trim() && name.trim().length <= 48 && !/[\x00-\x1f]/.test(name),
    '请输入 1 至 48 字的应用名称',
  )
  ensure(typeof username === 'string' && username.length <= 32, '请选择绑定账号')
  const account = db.one(
    `SELECT a.username,a.role,a.employeeId,(SELECT id FROM departments d WHERE d.name=e.department) AS departmentId FROM accounts a JOIN employees e ON a.employeeId=e.id WHERE a.username=? AND a.disabled=0 AND e.status<>'离职' AND e.hireDate<=?`,
    username,
    now().slice(0, 10),
  )
  ensure(account, '绑定账号不存在或不可用')
  ensure(
    Array.isArray(requested) &&
      requested.length &&
      requested.length <= scopes.size &&
      new Set(requested).size === requested.length &&
      requested.every((x) => scopes.has(x)),
    '权限范围为空、重复或无效',
  )
  ensure(
    requested.every((x) => allowed(account.role, x)),
    '仅管理员账号可授权薪酬、销假或考勤机写入接口',
    403,
  )
  if (requested.some((s) => ['requests:withdraw', 'requests:cancelLeave'].includes(s)))
    ensure(requested.includes('workflows:read'), '撤回和销假必须同时授权读取审批进度')
  if (requested.includes('changes:read'))
    ensure(
      syncResources.some((r) => requested.includes(r + ':read')),
      '请至少选择一种可同步资源',
    )
  const createdAt = now(),
    today = createdAt.slice(0, 10)
  ensure(
    typeof expires === 'string' &&
      /^\d{4}-\d{2}-\d{2}$/.test(expires) &&
      Number.isFinite(Date.parse(expires)) &&
      day(expires, 0) === expires &&
      expires > today &&
      expires <= day(today, 365),
    '有效期应在明天至 365 天后之间',
  )
  const token = 'qh_' + randomBytes(32).toString('base64url')
  const prefix = token.slice(0, 11)
  const id = randomUUID()
  db.put('integration_keys', {
    id,
    name: name.trim(),
    username: account.username,
    digest: hash(token),
    prefix,
    scopes: JSON.stringify(requested),
    expires,
    createdAt,
  })
  checkRecordGrant(db,account,requested,appIds)
  saveLimit(db,id,account,requested,appIds)
  subscribe(db, id, requested)
  db.log(
    user.username,
    '创建接口密钥',
    [name.trim(), prefix, account.username, requested.join('、'), expires,...(appIds?['限 '+appIds.length+' 个应用']:[])].join(' · '),
  )
  return { ok: true, token }
}

// An API token is never a session. Re-evaluate its principal and permissions for each request.
function bearer(db) {
  const buckets = new Map()
  return (req, res, next) => {
    const token = /^Bearer (qh_[A-Za-z0-9_-]{43})$/i.exec(req.get('authorization') || '')?.[1]
    ensure(token, '请提供接口密钥', 401)
    const stamp = now()
    const k = db.one(
      `SELECT k.id,k.name,k.prefix,k.scopes,k.expires,k.lastUsed,${limitFields}a.username,a.role,a.employeeId,e.department,e.name AS employeeName
      FROM integration_keys k JOIN accounts a ON a.username=k.username JOIN employees e ON a.employeeId=e.id
      ${limitJoins} WHERE k.digest=? AND k.revoked=0 AND k.expires>=? AND a.disabled=0 AND e.status<>'离职' AND e.hireDate<=?`,
      hash(token),
      stamp.slice(0, 10),
      stamp.slice(0, 10),
    )
    ensure(k, '接口密钥无效、已过期或已停用', 401)
    const time = Date.now()
    if (buckets.size > 1000) for (const [id, b] of buckets) if (b.until <= time) buckets.delete(id)
    const b = buckets.get(k.id)
    if (!b || b.until <= time) buckets.set(k.id, { count: 1, until: time + 60000 })
    else {
      if (b.count >= 120) {
        res.set('Retry-After', String(Math.ceil((b.until - time) / 1000)))
        ensure(false, '接口调用过于频繁，请稍后重试', 429)
      }
      b.count++
    }
    if (k.lastUsed !== stamp) db.run('UPDATE integration_keys SET lastUsed=? WHERE id=?', stamp, k.id)
    const limit=accessLimit(k)
    k.role=limit.role
    req.integration = {
      appIds:limit.appIds,
      id: k.id,
      name: k.name,
      prefix: k.prefix,
      expires: k.expires,
      scopes: limit.blocked?[]:JSON.parse(k.scopes).filter((s) =>
        allowed(k.role, s) && (s!=='records:create'||canIssueRecords(db,k.role,limit.appIds))),
    }
    if (req.integration.scopes.some((s) => eventScopes.includes(s))) {
      const active = db.all(
        `SELECT s.resource FROM integration_subscriptions s JOIN departments d ON s.deptId=d.id
        WHERE keyId=? AND s.employeeId=? AND s.role=? AND d.name=? AND s.expires>=?`,
        k.id,
        k.employeeId,
        k.role,
        k.department,
        stamp.slice(0, 10),
      )
      req.integration.scopes = req.integration.scopes.filter(
        (s) => !eventScopes.includes(s) || active.some((row) => s === 'events:' + row.resource),
      )
    }
    req.user = {
      username: k.username,
      name: k.employeeName,
      role: k.role,
      employeeId: k.employeeId,
      department: k.department,
    }
    next()
  }
}

function checkScope(req, scope) {
  ensure(req.integration.scopes.includes(scope), '密钥未授权此接口', 403)
}
function int(value, fallback, max) {
  if (value === undefined) return fallback
  ensure(typeof value === 'string' && /^[1-9]\d*$/.test(value) && Number(value) <= max, '分页参数无效')
  return Number(value)
}
function filters(resource, query) {
  const keys = ['page', 'pageSize']
  if (employeeFilter.has(resource)) keys.push('employeeId')
  if (resource === 'workflows') keys.push('requestId')
  if (['attendance', 'attendanceDetails', 'payroll'].includes(resource)) keys.push('month')
  if (resource === 'records') keys.push('app','recordId')
  ensure(
    Object.keys(query).every((key) => keys.includes(key)),
    '查询参数无效',
  )
  const { employeeId, month, app, requestId, recordId } = query
  for (const value of [employeeId, app, requestId, recordId]) {
    if (value !== undefined)
      ensure(typeof value === 'string' && value.trim() && value.length <= 80, '查询编号无效')
  }
  if (attendanceResources.includes(resource) || month !== undefined) {
    ensure(
      typeof month === 'string' && /^(19|20|21)\d\d-(0[1-9]|1[0-2])$/.test(month),
      '请提供有效的月份 YYYY-MM',
    )
  }
  const page = int(query.page, 1, 1000000000),
    pageSize = int(query.pageSize, 50, 200)
  return { employeeId, month, app, requestId, recordId, page, pageSize, offset: (page - 1) * pageSize }
}

function list(db, req, resource, scan) {
  ensure(resources.includes(resource), '接口不存在', 404)
  checkScope(req, resource + ':read')
  const { page, pageSize, offset, employeeId, month, app, requestId, recordId } = filters(
    resource,
    scan ? (scan.month ? { month: scan.month } : {}) : req.query,
  )
  const user = req.user
  if (resource === 'attributes') return externalAttributes(db, user, { employeeId, page, pageSize, offset })
  const conditions = [],
    args = []
  const filter = (clause, ...values) => {
    conditions.push(clause)
    args.push(...values)
  }
  const where = () => (conditions.length ? ' WHERE ' + conditions.join(' AND ') : '')
  if (resource === 'leaveAccounts') {
    filter("app='leave' AND status='有效'")
    if (user.role !== 'admin') {
      ensure(!employeeId || employeeId === user.employeeId, '仅可查看本人假期额度', 403)
      filter('employeeId=?', user.employeeId)
    } else if (employeeId) filter('employeeId=?', employeeId)
  } else if (resource === 'employees' || (employeeFilter.has(resource) && resource !== 'records')) {
    const [clause, values] = scope(user, resource === 'employees' ? 'id' : 'employeeId')
    filter(clause, ...values)
    if (employeeId) filter('employeeId=?', employeeId)
  }
  if (resource === 'apps' || resource === 'records') {
    const customApps = appList(db, user)
    const selected=req.integration.appIds
    if(selected&&app)ensure(selected.includes(app),'该密钥未授权此应用',403)
    if (resource === 'apps') {
      const rows = allApps({ customApps })
        .filter((a) => !a.archived && canSee(a, user.role) && (!selected||selected.includes(a.id)))
        .map((a) => {
          const record = pick(a, publicFields.apps)
          if(a.id.startsWith('custom-'))record.version ??= 1
          if (record.fieldRules)
            record.fieldRules = Object.fromEntries(
              Object.entries(record.fieldRules)
                .filter(([key]) => /^field[0-9]+$/.test(key))
                .map(([key, v]) => [key, pick(v, 'required,options')]),
            )
          return record
        })
      return { data: rows.slice(offset, offset + pageSize), total: rows.length, page, pageSize }
    }
    const permitted = allowedRecords(db, user, customApps, { employeeId, app, external: true })
    if(recordId){
      permitted.where+=' AND id=?'
      permitted.args.push(recordId)
    }
    if(selected){
      permitted.where+=' AND app IN (SELECT value FROM json_each(?))'
      permitted.args.push(JSON.stringify(selected))
    }
    const from = ' FROM extensions' + permitted.where
    const total = db.one('SELECT COUNT(*) AS n' + from, ...permitted.args).n
    const extra = new Map(allApps({ customApps }).map((a) => [a.id, a.extra.map(([key]) => key)]))
    const data = db
      .all('SELECT *' + from + ' ORDER BY rowid DESC LIMIT ? OFFSET ?', ...permitted.args, pageSize, offset)
      .map(decodeRecord)
      .map((r) => pick(r, [publicFields.records, ...(extra.get(r.app) || [])].join(',')))
    return { data, total, page, pageSize }
  }
  if (requestId) filter('id=?', requestId)
  if (attendanceResources.includes(resource)) filter('date BETWEEN ? AND ?', month + '-01', month + '-31')
  if (resource === 'payroll') filter("status<>'已作废'")
  if (resource === 'payroll' && month) filter('month=?', month)
  // Only fixed identifiers from the resource allowlist enter SQL; values stay parameterized.
  const attendance = attendanceResources.includes(resource)
  const fields = attendance
    ? 'id,version,employeeId,date,shiftId,inTime,outTime,status,inDay,outDay,actualBreakMinutes,leavePart'
    : resource === 'leaveAccounts'
      ? publicFields.leaveAccounts + ',payload'
      : resource === 'workflows'
        ? publicFields.workflows + ',submitterId'
        : publicFields[resource]
  const table = attendance
    ? 'attendance'
    : resource === 'leaveAccounts'
      ? 'extensions'
      : resource === 'workflows'
        ? '(SELECT r.id,r.employeeId,r.type,r.startDate,r.endDate,r.status,f.route,f.stage,f.effect,f.effectiveAt,f.updatedAt,f.version,f.days,f.leavePart,f.submitterId FROM requests r JOIN request_flow f ON f.id=r.id)'
        : resource
  const order = scan
    ? 'id'
    : attendance
      ? 'date DESC,rowid DESC'
      : {
          payroll: 'month DESC,rowid DESC',
          requests: 'createdAt DESC,rowid DESC',
          workflows: 'updatedAt DESC,id',
          leaveAccounts: 'due,id',
          departments: 'rowid',
          shifts: 'rowid',
        }[resource] || 'rowid DESC'
  if (scan) filter('id>?', scan.after)
  const from = ' FROM ' + table + where()
  const total = scan ? null : db.one('SELECT COUNT(*) AS n' + from, ...args).n
  let data = db.all(
    'SELECT ' + fields + from + ' ORDER BY ' + order + ' LIMIT ? OFFSET ?',
    ...args,
    scan?.size ?? pageSize,
    offset,
  )
  if (attendance) {
    const stamp = scan?.stamp ?? now(),
      shifts = new Map(db.all('SELECT * FROM shifts').map((s) => [s.id, s]))
    data = data.map((row) =>
      pick(attendanceStatus(row, shifts.get(row.shiftId), stamp), publicFields[resource]),
    )
  }
  if (resource === 'workflows')
    data = data.map(({ submitterId, ...row }) => ({
      ...row,
      canWithdraw: canWithdraw(user, { ...row, submitterId }),
    }))
  if (resource === 'leaveAccounts')
    data = data.map(({ payload, ...row }) => ({ ...row, ...balanceFor(db, { ...row, payload }) }))
  if (resource === 'requests')
    data = data.map((row) => ({ ...row, targetDepartment: row.targetDepartment || '' }))
  return { data, total, page, pageSize }
}

const inputFields = new Map([
  ['请假', ['endDate', 'leaveKind', 'leaveId', 'calendarToken', 'leaveVersion', 'leavePart']],
  ['加班', ['hours']],
  ['补卡', ['inTime', 'outTime']],
  ['晋升', ['targetLevel', 'targetPosition']],
  ['转正', []],
  ['离职', []],
  ['调岗', ['targetDepartment', 'targetLevel', 'targetPosition']],
])

// Keep system-managed fields (including approval status and approver) off the wire.
function submit(db, req, operation) {
  const create = operation === 'write'
  checkScope(req, 'requests:' + operation)
  if (!create) checkScope(req, 'workflows:read')
  const nonce = req.get('Idempotency-Key')
  ensure(typeof nonce === 'string' && /^[a-zA-Z0-9._-]{8,100}$/.test(nonce), '请提供有效的 Idempotency-Key')
  const row = req.body
  ensure(row && typeof row === 'object' && !Array.isArray(row), '请提供 JSON 对象')
  if (!create) {
    ensure(
      Object.keys(row).every((k) => ['id', 'version', 'reason'].includes(k)),
      '操作包含不支持的字段',
    )
    ensure(
      typeof row.id === 'string' &&
        row.id.trim() &&
        row.id.length <= 80 &&
        Number.isSafeInteger(row.version) &&
        row.version > 0,
      '请提供申请编号和有效版本',
    )
    if (operation === 'cancelLeave' || row.reason !== undefined)
      ensure(
        typeof row.reason === 'string' && row.reason.trim() && row.reason.length <= 2000,
        '请填写操作原因',
      )
  } else {
    if (row.calendarToken !== undefined) {
      checkScope(req, 'leaveCalendar:read')
      ensure(
        typeof row.calendarToken === 'string' && /^[a-f0-9]{64}$/.test(row.calendarToken),
        '排班确认摘要格式无效',
      )
    }
    if (row.leaveId !== undefined) checkScope(req, 'leaveAccounts:read')
    if (row.leaveVersion !== undefined)
      ensure(
        row.leaveId && Number.isSafeInteger(row.leaveVersion) && row.leaveVersion > 0,
        '请提供有效的假期账户与版本',
      )
    ensure(!(row.leaveId && row.leaveKind), '额度账户与假种请二选一')
    const extra = inputFields.get(row.type)
    ensure(extra, '申请类型无效')
    const fields = ['type', 'employeeId', 'reason', 'startDate', ...extra]
    for (const [key, value] of Object.entries(row)) {
      ensure(fields.includes(key), '申请包含不支持的字段，请检查申请类型或移除系统字段')
      if (key === 'leaveVersion') continue // checked with leaveId above
      if (key === 'hours') ensure(typeof value === 'number', '加班小时应为数值')
      else
        ensure(
          typeof value === 'string' && value.trim() && value.length <= (key === 'reason' ? 2000 : 80),
          '申请字段为空或格式不正确',
        )
    }
    ensure(row.employeeId, '请提供员工编号')
  }
  const fingerprint = hash(
    (create ? '' : operation + ':') +
      JSON.stringify(
        Object.keys(row)
          .sort()
          .map((key) => [key, row[key]]),
      ),
  )
  const keyId = req.integration.id
  return db.transaction(() => {
    const old = db.one(
      'SELECT requestId,fingerprint FROM integration_requests WHERE keyId=? AND nonce=?',
      keyId,
      nonce,
    )
    if (old) {
      ensure(fingerprint === old.fingerprint, '幂等键已用于不同的请求内容', 409)
      // Dropping a team membership must also remove access to old receipts.
      const [predicate, args] = scope(req.user)
      ensure(
        db.one('SELECT 1 FROM requests WHERE id=? AND ' + predicate, old.requestId, ...args),
        '当前账号已无权查看原申请',
        403,
      )
      db.log(req.user.username + ' · ' + req.integration.prefix, '接口重放', old.requestId)
      return { id: old.requestId, replay: true }
    }
    // Keep authorization and validation exactly aligned with the web application.
    const actor = { ...req.user, username: req.user.username + ' · ' + req.integration.prefix }
    let id = row.id
    if (create) id = actions.save(db, actor, { key: 'requests', row }).id
    else {
      if (operation === 'withdraw') withdraw(db, actor, row)
      else {
        ensure(actor.role === 'admin', '无销假权限', 403)
        ensure(
          db.one("SELECT 1 FROM requests WHERE id=? AND status='已通过' AND type='请假'", row.id),
          '仅支持已通过的请假单',
          409,
        )
        cancel(db, actor, row)
      }
      db.log(actor.username, operation === 'withdraw' ? '接口撤回' : '接口销假', id)
    }
    db.run(
      'INSERT INTO integration_requests(keyId,nonce,fingerprint,requestId) VALUES(?,?,?,?)',
      keyId,
      nonce,
      fingerprint,
      id,
    )
    return { id, replay: false }
  })
}

export function mountIntegrations(app, db, auth) {
  setup(db)
  app.get('/api/keys', auth, admin, (_req, res) => {
    const keys = db.all(
      `SELECT k.id,k.name,k.prefix,k.username,k.scopes,k.expires,k.createdAt,k.lastUsed,k.revoked,a.role,a.employeeId,${limitFields}
       (a.disabled=1 OR e.status='离职') AS disabled,
       (SELECT COUNT(*) FROM integration_sync s WHERE s.keyId=k.id AND s.updatedAt>=?) AS channels
       FROM integration_keys k JOIN accounts a ON a.username=k.username JOIN employees e ON e.id=a.employeeId ${limitJoins} ORDER BY k.rowid DESC`,
      Date.now() - 30 * 86400000,
    )
    const today = now().slice(0, 10)
    const subscriptions = subscriptionInfo(db)
    res.json({
      keys: keys.map((row) => {
        const { role, disabled, employeeId,ownerId,currentUnit,ownerUnit,appIds,...k }=row
        const limit=accessLimit(row)
        const scopes = JSON.parse(k.scopes)
        const topics = subscriptions.get(k.id) || []
        const effectiveScopes =
          disabled || k.expires < today || k.revoked || limit.blocked
            ? []
            : scopes.filter(
                (s) =>
                  allowed(limit.role, s) &&
                  (s!=='records:create'||canIssueRecords(db,limit.role,limit.appIds)) &&
                  (!eventScopes.includes(s) ||
                    topics.some((t) => t.active && s === 'events:' + t.resource)),
              )
        return { ...k, scopes, appIds:limit.appIds,rangeBlocked:limit.blocked,effectiveRole:limit.role,effectiveScopes, topics, disabled: !!disabled, revoked: !!k.revoked }
      }),
    })
  })
  app.post('/api/keys', auth, admin, (req, res) => {
    ensure(!db.drill,'恢复演练库禁止创建外部应用密钥',403)
    ensure(
      Object.keys(req.body).every((k) => ['name', 'username', 'scopes', 'expires','appIds'].includes(k)),
      '签发参数无效',
    )
    res.json(db.transaction(() => issue(db, req.user, req.body)))
  })
  app.post('/api/keys/revoke', auth, admin, (req, res) => {
    const { id } = req.body
    ensure(typeof id === 'string' && id.length <= 80, '密钥编号无效')
    db.transaction(() => {
      const key = db.one('SELECT name,prefix,revoked FROM integration_keys WHERE id=?', id)
      ensure(key, '密钥不存在', 404)
      if (key.revoked) return
      db.run('UPDATE integration_keys SET revoked=1 WHERE id=?', id)
      db.run('DELETE FROM integration_sync WHERE keyId=?', id)
      db.log(req.user.username, '撤销接口密钥', key.name + ' · ' + key.prefix)
    })
    res.json({ ok: true })
  })
  if(db.drill)app.use('/api/v1',(_req,res)=>res.status(403).json({error:'恢复演练库禁止外部调用'}))
  app.use('/api/v1', bearer(db))
  mountRecordCreate(app,db)
  mountEventRoutes(app, db)
  mountTimeclocks(app,db)
  app.get('/api/v1/me', (req, res) => {
    const { name, scopes, expires } = req.integration
    const { username, role } = req.user
    db.log(username + ' · ' + req.integration.prefix, '接口读取', 'me')
    const appIds=req.integration.appIds&&scopes.some(k=>['records:read','apps:read'].includes(k))?effectiveApps(db,req.user,req.integration.appIds):null
    res.json({ data: { name, username, role, scopes, expires,...(appIds?{appIds}:{}) } })
  })
  for (const [name, scope, get] of [
    ['leavePolicy', 'leaveAccounts:read', () => ({ kinds, quotaKinds: getSettings(db).quotaKinds })],
    [
      'attendanceFormats',
      'attendanceDetails:read',
      () => ({ aliases: attendanceAliases, timeZone: 'Asia/Shanghai' }),
    ],
  ]) {
    app.get('/api/v1/' + name, (req, res) => {
      checkScope(req, scope)
      ensure(!Object.keys(req.query).length, '查询参数无效')
      db.log(req.user.username + ' · ' + req.integration.prefix, '接口读取', name)
      res.json({ data: get() })
    })
  }
  app.get('/api/v1/leaveCalendar', (req, res) => {
    checkScope(req, 'leaveCalendar:read')
    ensure(
      Object.keys(req.query).every((k) => ['employeeId', 'startDate', 'endDate', 'leavePart'].includes(k)),
      '查询参数无效',
    )
    const { employeeId, startDate, endDate } = req.query
    const employee = visibleEmployee(db, req.user, employeeId)
    const result = leaveCalendar(db, employee, startDate, endDate, req.query.leavePart)
    db.log(
      req.user.username + ' · ' + req.integration.prefix,
      '接口读取',
      'leaveCalendar · ' + employee.id + ' · ' + startDate + ' 至 ' + endDate,
    )
    captureInterface(db,req,'leaveCalendar',[{employeeId}])
    res.json({ data: pick(result, 'days,minutes,off,defaultDays,conflicts,token,leavePart,segment') })
  })
  // A health probe must not accidentally reset the caller's synchronization state.
  app.head('/api/v1/changes', (_req, res) => res.sendStatus(405))
  app.get('/api/v1/changes', (req, res) => res.json(db.transaction(() => changes(db, req))))
  app.get('/api/v1/:resource', (req, res) => {
    const resource = req.params.resource
    const result = list(db, req, resource)
    captureInterface(db,req,resource,result.data)
    db.log(
      req.user.username + ' · ' + req.integration.prefix,
      '接口读取',
      resource + ' · 第 ' + result.page + ' 页 · ' + result.data.length + ' 条',
    )
    res.json(result)
  })
  for (const [operation, status] of [
    ['write', '待审批'],
    ['withdraw', '已撤回'],
    ['cancelLeave', '已撤销'],
  ]) {
    app.post('/api/v1/requests' + (operation === 'write' ? '' : '/' + operation), (req, res) => {
      const { id, replay } = submit(db, req, operation)
      res.status(replay ? 200 : 201).json({ data: { id, status } })
    })
  }
}

// A cursor identifies one consumer's view, never a promise to deliver every historical event.
// Merge by primary key so an initial 15,500-row month need not be scanned anew for each page.
// Nothing from a cached business record can be replayed after the principal's access changes.
function changes(db, req) {
  checkScope(req, 'changes:read')
  ensure(
    Object.keys(req.query).every((k) => ['resource', 'month', 'pageSize', 'cursor'].includes(k)),
    '查询参数无效',
  )
  const { resource, cursor, month = '' } = req.query
  ensure(syncResources.includes(resource), '请选择可同步的资源')
  checkScope(req, resource + ':read')
  const size = int(req.query.pageSize, 50, 200)
  filters(resource, req.query.month === undefined ? {} : { month })
  const keyId = req.integration.id
  const time = Date.now()
  db.run('DELETE FROM integration_sync WHERE updatedAt<?', time - 30 * 86400000)
  let state = db.one(
    'SELECT * FROM integration_sync WHERE keyId=? AND resource=? AND month=?',
    keyId,
    resource,
    month,
  )
  if (cursor === undefined) {
    if (state) db.run('DELETE FROM integration_sync WHERE channel=?', state.channel)
    db.run(
      'DELETE FROM integration_sync WHERE channel IN (SELECT channel FROM integration_sync WHERE keyId=? ORDER BY updatedAt DESC,rowid DESC LIMIT -1 OFFSET 23)',
      keyId,
    )
    state = { channel: randomUUID(), position: '' }
    db.run(
      "INSERT INTO integration_sync(channel,keyId,resource,month,cursor,position,updatedAt) VALUES(?,?,?,?,'','',?)",
      state.channel,
      keyId,
      resource,
      month,
      time,
    )
  } else {
    ensure(
      typeof cursor === 'string' &&
        cursor.length === 36 &&
        state &&
        (cursor === state.cursor || cursor === state.previous),
      '同步游标已失效或与资源不符，请重新初始化',
      409,
    )
  }
  const channel = state.channel
  function setDigest(id, digest) {
    if (digest)
      db.run(
        'INSERT OR REPLACE INTO integration_hashes(channel,id,digest) VALUES(?,?,?)',
        channel,
        id,
        digest,
      )
    else db.run('DELETE FROM integration_hashes WHERE channel=? AND id=?', channel, id)
  }
  // A retry from the immediately preceding cursor recomputes the page under live ACLs.
  if (cursor && cursor === state.previous) {
    const undo = JSON.parse(state.undo)
    state.position = undo.position
    for (const [id, digest] of undo.entries) setDigest(id, digest)
  }
  const undo = { position: state.position, entries: [] },
    data = []
  const stamp = now()
  let after = state.position,
    hasMore = false
  // Bound synchronous work per call even for unchanged resources. Empty pages can have hasMore.
  for (let batch = 0; batch < 8; batch++) {
    const scan = { month, after, stamp, size: 501 }
    const rows = list(db, req, resource, scan).data
    const known = db.all(
      'SELECT id,digest FROM integration_hashes WHERE channel=? AND id>? ORDER BY id LIMIT 501',
      channel,
      after,
    )
    const current = new Map(rows.map((row) => [row.id, row]))
    const previous = new Map(known.map((row) => [row.id, row.digest]))
    const ids = [...new Set([...current.keys(), ...previous.keys()])].sort()
    hasMore = ids.length > 500
    for (const id of ids.slice(0, 500)) {
      const record = current.get(id) ?? null
      const digest = record ? hash(JSON.stringify(record)) : null
      if (digest !== previous.get(id)) {
        if (data.length === size) {
          hasMore = true
          break
        }
        data.push({ id, operation: record ? 'upsert' : 'remove', record })
        undo.entries.push([id, previous.get(id) ?? null])
        setDigest(id, digest)
      }
      after = id
    }
    if (!hasMore || data.length === size) break
  }
  ensure(
    db.one('SELECT COUNT(*) AS n FROM integration_hashes WHERE channel=?', channel).n <= 25000,
    '资源超出 25000 条同步容量，请使用列表分页读取',
    409,
  )
  const nextCursor = randomUUID()
  db.run(
    'UPDATE integration_sync SET previous=?,undo=?,cursor=?,position=?,updatedAt=? WHERE channel=?',
    cursor ?? null,
    JSON.stringify(undo),
    nextCursor,
    hasMore ? after : '',
    time,
    channel,
  )
  db.log(
    req.user.username + ' · ' + req.integration.prefix,
    '接口同步',
    [resource, month, cursor ? '续传' : '初始化', data.length + ' 条'].filter(Boolean).join(' · '),
  )
  captureInterface(db,req,resource,data.map(item=>item.record).filter(Boolean),true)
  return { data, nextCursor, hasMore }
}
