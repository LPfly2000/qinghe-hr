import { createHash, randomUUID } from 'node:crypto'
import { day, ensure, now } from './db.js'
import { scope, term } from './access.js'
import { captureAccess } from './accessAudit.js'
import { appList } from './extensions.js'
import { allApps, canManage, canSee } from '../shared/catalog.js'

export function accountReviewSchema(db, exec) {
  exec(`CREATE TABLE IF NOT EXISTS account_reviews(
 id TEXT PRIMARY KEY, employeeId TEXT NOT NULL REFERENCES employees(id), username TEXT NOT NULL,role TEXT NOT NULL,
 department TEXT NOT NULL,people INTEGER NOT NULL,keyCount INTEGER NOT NULL,basis TEXT NOT NULL,
 actorId TEXT NOT NULL,actor TEXT NOT NULL,createdAt TEXT NOT NULL,expires TEXT NOT NULL,result TEXT NOT NULL,reason TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS account_reviews_person ON account_reviews(employeeId);
 CREATE INDEX IF NOT EXISTS log_access_login ON logs(actor,createdAt DESC) WHERE action='登录';
 CREATE TRIGGER IF NOT EXISTS account_review_fixed BEFORE UPDATE ON account_reviews BEGIN SELECT RAISE(ABORT,'人员授权核对不可改写'); END;
 CREATE TRIGGER IF NOT EXISTS account_review_kept BEFORE DELETE ON account_reviews BEGIN SELECT RAISE(ABORT,'人员授权核对不可删除'); END;`)
}
const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const allow = (u) => ensure(u.role === 'admin', '仅管理员可核对账号权限', 403)
function snapshot(db, u, selected = '') {
  allow(u)
  const date = now().slice(0, 10)
  const accounts = db.all(
    `SELECT a.username,a.role,a.employeeId,a.disabled,a.version,e.department,e.status,e.code,e.name,e.hireDate,
 (SELECT createdAt FROM logs WHERE actor=a.username AND action='登录' ORDER BY createdAt DESC LIMIT 1) AS lastLogin
 FROM accounts a JOIN employees e ON a.employeeId=e.id WHERE (?='' OR a.username=?) ORDER BY a.rowid`,
    selected,
    selected,
  )
  const users = db.all('SELECT id,department,supervisorId FROM employees ORDER BY id')
  const byUnit = new Map()
  for (const employee of users) {
    if (!byUnit.has(employee.department)) byUnit.set(employee.department, [])
    byUnit.get(employee.department).push(employee)
  }
  const recent = new Map(
    db
      .all(
        `SELECT r.id,r.employeeId,r.result,r.expires,r.basis,r.actor,r.createdAt FROM account_reviews r
 WHERE r.rowid IN(SELECT MAX(rowid) FROM account_reviews GROUP BY employeeId)`,
      )
      .map((r) => [r.employeeId, r]),
  )
  const tokens = new Map()
  for (const k of db.all(
    `SELECT k.id,k.username,k.name,k.prefix,k.expires,k.scopes,l.appIds,l.issuedRole,l.departmentId
 FROM integration_keys k LEFT JOIN integration_limits l ON l.id=k.id WHERE k.revoked=0 AND k.expires>=? ORDER BY k.id`,
    date,
  )) {
    if (!tokens.has(k.username)) tokens.set(k.username, [])
    tokens.get(k.username).push({ ...k, scopes: JSON.parse(k.scopes) })
  }
  const layouts = new Map()
  const apps = allApps({ customApps: appList(db, u) }).filter((a) => !a.archived)
  const fields = db.all(
    'SELECT id,label,section,visibility,external,selfPropose FROM attr_definitions WHERE archived=0 ORDER BY id',
  )
  const groups = new Map()
  function groupFor(a, active) {
    if (!active) return { count: 0, signature: '' }
    const k =
      a.role === 'manager' ? 'unit:' + a.department : a.role === 'admin' ? 'all' : 'self:' + a.employeeId
    if (!groups.has(k)) {
      const rows =
        a.role === 'admin' ? users : a.role === 'manager' ? byUnit.get(a.department) : [{ id: a.employeeId }]
      groups.set(k, { count: rows.length, signature: hash(rows.map((p) => p.id)) })
    }
    return groups.get(k)
  }
  function layoutsFor(role) {
    if (!layouts.has(role)) {
      const catalog = apps
        .filter((a) => canSee(a, role))
        .map((a) => ({ id: a.id, name: a.name, access: a.access, manage: canManage(a, role) }))
      const visible = fields.filter((f) => role === 'admin' || f.visibility !== 'hr')
      const layout = { catalog, fields: visible }
      layouts.set(role, { ...layout, signature: hash(layout) })
    }
    return layouts.get(role)
  }
  const items = accounts.map((a) => {
    const active = !a.disabled && a.status !== '离职' && a.hireDate <= date
    const group = groupFor(a, active)
    const layout = layoutsFor(a.role)
    const keys = tokens.get(a.username) || []
    const last = recent.get(a.employeeId)
    const basis = hash([
      a.username,
      a.employeeId,
      a.role,
      a.version,
      a.name,
      a.code,
      a.role === 'manager'
        ? byUnit
            .get(a.department)
            .filter((x) => x.supervisorId === a.employeeId)
            .map((x) => x.id)
        : null,
      a.department,
      active,
      group.signature,
      layout.signature,
      keys,
    ])
    const risks = []
    const others =
      active && a.role === 'manager'
        ? byUnit.get(a.department).filter((e) => e.supervisorId !== a.employeeId && e.id !== a.employeeId)
            .length
        : 0
    if (active && a.role === 'admin') risks.push('全公司管理权限')
    if (others) risks.push('同部门非直属 ' + others + ' 人')
    if (keys.some((k) => !k.appIds && k.scopes.some((s) => ['apps:read', 'records:read'].includes(s))))
      risks.push('密钥未限定应用')
    if (keys.some((k) => k.scopes.includes('payroll:read'))) risks.push('接口授权读工资')
    if (
      keys.some((k) =>
        k.scopes.some((s) =>
          [
            'requests:write',
            'requests:withdraw',
            'requests:cancelLeave',
            'records:create',
            'attendance:import',
          ].includes(s),
        ),
      )
    )
      risks.push('接口授权写入')
    if (keys.some((k) => k.expires <= day(date, 14))) risks.push('密钥临期')
    if (active && a.lastLogin && a.lastLogin.slice(0, 10) <= day(date, -90)) risks.push('90 天未见密码登录')
    if (!active && keys.length) risks.push('仍有关联密钥')
    const changed = !!last && last.basis !== basis
    const status = !active
      ? '不可登录'
      : !last
        ? '未核对'
        : last.result === '待整改'
          ? '待整改'
          : changed
            ? '范围变化'
            : last.expires <= date
              ? '已到期'
              : '已核对'
    const result = {
      username: a.username,
      employeeId: a.employeeId,
      name: a.name,
      code: a.code,
      department: a.department,
      role: a.role,
      active,
      version: a.version,
      people: group.count,
      risks,
      keyCount: keys.length,
      status,
      lastLogin: a.lastLogin,
      reviewer: last?.actor,
      reviewedAt: last?.createdAt,
      expires: last?.expires,
      changed,
      token: hash([basis, last?.id, u.employeeId, date]),
    }
    if (selected) {
      const [condition, args] = scope(a, 'id')
      const people = active
        ? db.all(
            'SELECT id,code,name,department FROM employees WHERE ' + condition + ' ORDER BY code',
            ...args,
          )
        : []
      ensure(
        people.length === group.count &&
          (!active || hash(people.map((x) => x.id).sort()) === group.signature),
        '人员范围有变化，请刷新后重新核对',
        409,
      )
      const history = db.all(
        'SELECT actor,role,department,people,keyCount,createdAt,expires,result,reason FROM account_reviews WHERE employeeId=? ORDER BY rowid DESC LIMIT 10',
        a.employeeId,
      )
      return {
        ...result,
        basis,
        roster: people,
        history,
        catalog: active ? layout.catalog : [],
        fields: active ? layout.fields : [],
        keys: keys.map((k) => ({
          name: k.name,
          prefix: k.prefix,
          expires: k.expires,
          scopes: k.scopes,
          apps: k.appIds ? JSON.parse(k.appIds).length : null,
        })),
      }
    }
    return result
  })
  return { items, date, stamp: hash(items.map((r) => [r.token, r.name, r.code, r.lastLogin])) }
}
function item(db, u, username) {
  allow(u)
  ensure(username, '请选择账号')
  const data = snapshot(db, u, username).items[0]
  ensure(data, '未找到账号', 404)
  return data
}
function submit(db, u, b) {
  const r = item(db, u, term(b.username, 32))
  ensure(r.employeeId !== u.employeeId, '不能核对本人权限，请另一名管理员办理', 403)
  ensure(b.token === r.token && r.active, '授权、人员范围或核对记录已变化，请重新核实', 409)
  const reason = term(b.reason, 300)
  ensure(
    reason && ['待整改', '已核对'].includes(b.result) && [30, 90, 180, 365].includes(b.days),
    '请填写核对意见、结果和复查周期',
  )
  ensure(b.confirmed === true, '请先核实账号权限和业务需要')
  const stamp = now()
  const record = {
    id: randomUUID(),
    employeeId: r.employeeId,
    username: r.username,
    role: r.role,
    department: r.department,
    people: r.people,
    keyCount: r.keyCount,
    basis: r.basis,
    actorId: u.employeeId,
    actor: u.username,
    createdAt: stamp,
    expires: day(stamp.slice(0, 10), b.days),
    result: b.result,
    reason,
  }
  db.put('account_reviews', record)
  db.log(u.username, '核对账号权限', r.username + ' · ' + record.result + ' · ' + record.expires)
  return { id: record.id, result: record.result }
}
export function mountAccountReview(app, db, auth) {
  const root = '/api/account-review'
  app.get(root, auth, (req, res) => {
    const data = snapshot(db, req.user)
    if (req.method !== 'HEAD')
      captureAccess(
        db,
        req.user,
        '权限核对清单',
        data.items.map((i) => i.employeeId),
      )
    res.json(data)
  })
  app.get(root + '/item', auth, (req, res) => {
    const { basis, ...r } = item(db, req.user, term(req.query.username, 32))
    if (req.method !== 'HEAD') {
      captureAccess(db, req.user, '权限核对详情', [r.employeeId])
      captureAccess(
        db,
        req.user,
        '权限覆盖名单',
        r.roster.map((p) => p.id),
      )
    }
    res.json(r)
  })
  app.post(root, auth, (req, res) => res.json(db.transaction(() => submit(db, req.user, req.body))))
  app.post(root + '/export', auth, (req, res) =>
    res.json(
      db.transaction(() => {
        const r = snapshot(db, req.user)
        const { names, stamp } = req.body
        ensure(stamp === r.stamp, '账号、授权或登录信息已变化，请刷新后再导出', 409)
        ensure(
          Array.isArray(names) &&
            names.length &&
            names.length <= 5000 &&
            new Set(names).size === names.length,
          '请选择不重复的账号',
        )
        const selected = new Set(names),
          rows = r.items.filter((x) => selected.has(x.username))
        ensure(rows.length === names.length, '账号范围已变化，请刷新', 409)
        captureAccess(
          db,
          req.user,
          '账号权限清单',
          rows.map((x) => x.employeeId),
          { channel: '导出' },
        )
        db.log(req.user.username, '导出账号权限核对表', rows.length + ' 个账号')
        return { items: rows }
      }),
    ),
  )
}
