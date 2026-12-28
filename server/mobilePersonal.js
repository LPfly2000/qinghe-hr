import { ensure, now } from './db.js'
import { pageBounds, monthBounds, term } from './access.js'
import { appList, saveGenericRecord } from './extensions.js'
import { appRecords } from './appQuery.js'
import { annotatePay } from './payroll.js'
import { sendProjection } from './workspace.js'

// The mobile employee pages are strictly personal for all roles, including administrators.
function query(params, ...filters) {
  ensure(
    Object.keys(params).every((k) => ['page', 'pageSize', ...filters].includes(k)),
    '仅支持查看本人的记录',
  )
  return pageBounds(params, 50)
}
function pay(db, user, params) {
  const { page, limit, offset } = query(params, 'month', 'id')
  const id = user.employeeId
  const month = term(params.month, 7)
  const selected = Object.hasOwn(params, 'id') ? term(params.id, 80) : null
  if (selected !== null) ensure(selected, '请选择工资单')
  if (month) monthBounds(month)
  const where = " FROM payroll WHERE employeeId=? AND status='已发布'"
  const months = db.all('SELECT month' + where + ' ORDER BY month DESC', id).map((row) => row.month)
  const condition = where + " AND (?='' OR month=?) AND (? IS NULL OR id=?)"
  const filters = [id, month, month, selected, selected]
  const items = db.all(
    'SELECT id,employeeId,month,status,total' + condition + ' ORDER BY month DESC LIMIT ? OFFSET ?',
    ...filters,
    limit,
    offset,
  )
  // The admin annotation would include unpublished corrections and authorship.
  annotatePay(db, items, { ...user, role: 'staff' })
  return {
    items: items.map(({ id, employeeId, month, status, total, receipt, issue, issuedAt }) => ({
      id,
      employeeId,
      month,
      status,
      total,
      receipt,
      issue,
      issuedAt: issuedAt ?? null,
    })),
    months,
    total: db.one('SELECT COUNT(*) n' + condition, ...filters).n,
    page,
    pageSize: limit,
  }
}

function performance(db, user, params) {
  const { page, limit, offset } = query(params, 'period', 'id')
  const period = term(params.period, 80)
  const selected = Object.hasOwn(params, 'id') ? term(params.id, 80) : null
  if (selected !== null) ensure(selected, '请选择考核目标')
  const groups = db.all(
    'SELECT period,count(*) n FROM reviews WHERE employeeId=? GROUP BY period ORDER BY period DESC',
    user.employeeId,
  )
  const total = selected
    ? db.one(
        "SELECT COUNT(*) n FROM reviews WHERE employeeId=? AND id=? AND (?='' OR period=?)",
        user.employeeId,
        selected,
        period,
        period,
      ).n
    : groups.reduce((n, g) => n + (!period || period === g.period ? g.n : 0), 0)
  const rows = db.all(
    `SELECT r.id,r.employeeId,r.period,r.goal,r.weight,r.selfScore,r.score,r.response,r.version,l.locked,a.strict
   FROM reviews r LEFT JOIN review_locks l ON l.period=r.period AND l.employeeId=r.employeeId
   LEFT JOIN performance_assignments a ON a.period=r.period AND a.employeeId=r.employeeId
   WHERE r.employeeId=? AND (?='' OR r.period=?) AND (? IS NULL OR r.id=?) ORDER BY r.period DESC,r.rowid LIMIT ? OFFSET ?`,
    user.employeeId,
    period,
    period,
    selected,
    selected,
    limit,
    offset,
  )
  const items = rows.map((r) => {
    // Mirror /self presentation only. The shared write handler checks lock, owner, score and version again.
    const open = !r.locked && r.response !== '申请复核'
    const scored = r.score != null
    return {
      ...r,
      locked: !!r.locked,
      strict: !!r.strict,
      canSelf: open && !scored,
      canConfirm: open && scored && r.response !== '已确认',
      canAppeal: open && scored,
    }
  })
  return { items, periods: groups.map((g) => g.period), total, page, pageSize: limit }
}

function forms(db, user) {
  return appList(db, user).filter((d) => d.id.startsWith('custom-') && !d.archived && d.access === 'service')
}
function definition(db, user, id) {
  const def = forms(db, user).find((d) => d.id === id)
  ensure(def, '该申请表已不可用', 404)
  return def
}
function apps(db, user, params) {
  const { page, limit, offset } = query(params)
  const available = forms(db, user)
  const items = available
    .slice(offset, offset + limit)
    .map(({ id, name, access, title, detail, tip, stages, version, extra, fieldRules }) => ({
      id,
      name,
      access,
      title,
      detail,
      tip: tip || '',
      stages,
      version: version || 1,
      extra,
      fieldRules: fieldRules || {},
    }))
  const canSubmit = !!db.one(
    `SELECT 1 FROM accounts a JOIN employees e ON a.employeeId=e.id
    WHERE a.role='admin' AND a.disabled=0 AND a.employeeId<>? AND e.hireDate<=? AND e.status<>'离职' LIMIT 1`,
    user.employeeId,
    now().slice(0, 10),
  )
  return { items, total: available.length, canSubmit, page, pageSize: limit }
}
function records(db, user, params) {
  query(params, 'app')
  const def = definition(db, user, term(params.app, 80))
  const result = appRecords(db, user, { ...params, employeeId: user.employeeId })
  // Historical records have an owner, not a reliable creator ID. Include desk-entered
  // records for this person, never match similarly named people by audit text.
  const keys = [
    'id',
    'app',
    'employeeId',
    'title',
    'due',
    'status',
    'updated',
    'detail',
    'reply',
    'version',
    ...def.extra.map(([k]) => k),
  ]
  result.items = result.items.map((row) => Object.fromEntries(keys.map((k) => [k, row[k]])))
  return result
}

export function submitMobileRecord(db, user, row) {
  const def = definition(db, user, row.app)
  ensure(
    Number.isSafeInteger(row.appVersion) && row.appVersion === (def.version || 1),
    '表单已变化，请重新打开核对',
    409,
  )
  const keys = new Set(['app', 'appVersion', 'title', 'due', 'detail', ...def.extra.map(([k]) => k)])
  ensure(
    Object.keys(row).every((k) => keys.has(k)),
    '存在未定义的表单项',
  )
  return saveGenericRecord(db, user, { ...row, employeeId: user.employeeId }, def).id
}

export function mountMobilePersonal(app, db, auth) {
  for (const [name, read] of Object.entries({ pay, performance, apps, records })) {
    app.get('/api/mobile/' + name, auth, (req, res) =>
      sendProjection(req, res, read(db, req.user, req.query)),
    )
  }
}
