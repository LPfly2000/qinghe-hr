import { randomUUID, createHash } from 'node:crypto'
import { ensure, now, day } from './db.js'
import { notice } from './flows.js'
import { appEvent } from './appQuery.js'
import { reopenAssetHandover } from './lifecycle.js'

import { scheduledExit } from './employment.js'
import { pageBounds, term } from './access.js'

export function assetSchema(db, exec) {
  exec(`CREATE TABLE IF NOT EXISTS asset_register(
 code TEXT PRIMARY KEY,title TEXT NOT NULL,category TEXT NOT NULL,latestId TEXT UNIQUE NOT NULL REFERENCES extensions(id),createdAt TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS asset_assignments(
 id TEXT PRIMARY KEY REFERENCES extensions(id),code TEXT NOT NULL REFERENCES asset_register(code),
 location TEXT NOT NULL,issuedAt TEXT,confirmedAt TEXT,closedAt TEXT,endKind TEXT,lastReminded TEXT);
 CREATE INDEX IF NOT EXISTS asset_assignments_by_code ON asset_assignments(code);
 CREATE TABLE IF NOT EXISTS asset_events(
 id TEXT PRIMARY KEY,recordId TEXT NOT NULL REFERENCES extensions(id),version INTEGER NOT NULL,
 stamp TEXT NOT NULL,action TEXT NOT NULL,actor TEXT NOT NULL,actorId TEXT NOT NULL,
 holder TEXT NOT NULL,place TEXT NOT NULL,due TEXT NOT NULL,note TEXT NOT NULL,
 UNIQUE(recordId,version));
 CREATE INDEX IF NOT EXISTS asset_events_by_record ON asset_events(recordId);
 CREATE TRIGGER IF NOT EXISTS preserve_asset_events_u BEFORE UPDATE ON asset_events BEGIN SELECT RAISE(ABORT,'资产流水不可更改'); END;
 CREATE TRIGGER IF NOT EXISTS preserve_asset_events_d BEFORE DELETE ON asset_events BEGIN SELECT RAISE(ABORT,'资产流水不可删除'); END;
 CREATE TRIGGER IF NOT EXISTS preserve_asset_events_i BEFORE INSERT ON asset_events WHEN EXISTS(SELECT 1 FROM asset_events WHERE id=NEW.id OR (recordId=NEW.recordId AND version=NEW.version)) BEGIN SELECT RAISE(ABORT,'资产流水不可覆盖'); END;`)
}

const today = () => now().slice(0, 10)
const categories = ['办公设备', '生产工具', '门禁及钥匙', '工装防护', '其他']
const active = new Set(['待发放', '领用中'])
const allow = (condition) => ensure(condition, '无权办理该资产', 403)
const check = (condition, message) => ensure(condition, message, 409)
const text = (v, label, max = 120, required = true) => {
  if (!required && v == null) return ''
  ensure(
    typeof v === 'string' && !v.includes('\0') && (!required || v.trim()) && v.trim().length <= max,
    '请检查' + label + '，最多 ' + max + ' 字',
  )
  return v.trim()
}
const normalize = (v) =>
  v
    .normalize('NFKC')
    .toUpperCase()
    .replace(/[‐‑‒–—−]/g, '-')
function number(v) {
  const code = normalize(text(v, '资产编号', 48)).replace(/\s+/g, '')
  ensure(
    /^[\p{Script=Han}A-Z0-9][\p{Script=Han}A-Z0-9._\/-]{0,47}$/u.test(code),
    '资产编号限汉字、字母、数字和 . _ / -，以汉字、字母或数字开头',
  )
  return code
}
function due(v) {
  ensure(
    typeof v === 'string' &&
      /^(19|20|21)\d\d-\d\d-\d\d$/.test(v) &&
      Number.isFinite(Date.parse(v)) &&
      day(v, 0) === v,
    '请填写正确的归还期限',
  )
  return v
}
function employee(db, id) {
  const e = db.byId('employees', text(id, '员工', 80))
  ensure(e, '员工不存在', 404)
  return e
}
function available(db, e, deadline, reserve = false) {
  check(e.status !== '离职', '员工已离职，只可办理名下原有资产的收回或核销')
  check(reserve || e.hireDate <= today(), '尚未入职，只能预留，入职后才可发放')
  check(deadline >= e.hireDate, '归还期限不能早于入职日期')
  const exit = scheduledExit(db, e.id)
  check(!exit || (exit > today() && deadline <= exit), '员工有离职计划，归还期限应在离职日或之前')
}
const location = (b) => text(b.location, '存放地点', 80)
const comment = (b) => text(b.note, '办理说明', 500, false)
const details = (b) => text(b.detail, '规格与说明', 2000, false)
const key = (b, choices) => {
  ensure(b && typeof b === 'object' && !Array.isArray(b), '请检查资产表单')
  ensure(
    Object.keys(b).every((k) => choices.includes(k)),
    '请核对本次办理项目，不可改写其他字段',
  )
}
const current = (db, id) =>
  db.one("SELECT * FROM extensions WHERE id=? AND app='asset'", text(id, '领用记录', 80))
const assignment = (db, id) =>
  db.one(
    'SELECT a.*,r.latestId,r.category FROM asset_assignments a JOIN asset_register r ON a.code=r.code WHERE a.id=?',
    id,
  )
const versioned = (r, b) => check(r.version === b.version, '资产已更新，请重新打开核对去向与版本')
function load(db, user, b) {
  const r = current(db, b.id)
  ensure(r && (user.role === 'admin' || user.employeeId === r.employeeId), '找不到可见的领用记录', 404)
  versioned(r, b)
  const a = assignment(db, r.id)
  check(!a || a.latestId === r.id, '资产已有后续流转，不能更改历史领用单')
  return { r, a, e: employee(db, r.employeeId) }
}

// Every movement advances the same extensions version used by the original app,
// employee handover and stale browser tabs. The caller holds BEGIN IMMEDIATE.
function write(db, user, r, e, action, info = {}) {
  const stamp = now()
  const row = { ...r, updated: stamp, version: r.version + 1 }
  db.put('extensions', row)
  if (info.first && row.status === '领用中') reopenAssetHandover(db, user, row.employeeId)
  db.run(
    `INSERT INTO asset_events(id,recordId,version,stamp,action,actor,actorId,holder,place,due,note)
     VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
    randomUUID(),
    row.id,
    row.version,
    stamp,
    action,
    user.name,
    user.employeeId,
    e.name + ' · ' + e.code,
    info.place || '',
    row.due,
    info.note || '',
  )
  appEvent(db, user, 'asset', row.id, row.version, action, info.changes || [])
  if (user.employeeId !== e.id && e.status !== '离职')
    notice(
      db,
      e.id,
      'record',
      row.id,
      '资产领用 · ' + action,
      (JSON.parse(row.payload).assetNo || '未编号') + ' · ' + (info.message || '请打开本人领用记录核对。'),
    )
  db.log(user.username, '资产领用 · ' + action, e.code + ' · ' + row.id)
  return { id: row.id, version: row.version, status: row.status }
}
function register(db, r, code, category, place, existing = false, legacy = false) {
  ensure(categories.includes(category), '请选择资产分类')
  if (!existing)
    db.run(
      'INSERT INTO asset_register(code,title,category,latestId,createdAt) VALUES(?,?,?,?,?)',
      code,
      r.title,
      category,
      r.id,
      now(),
    )
  else db.run('UPDATE asset_register SET latestId=? WHERE code=?', r.id, code)
  db.put('asset_assignments', {
    id: r.id,
    code,
    location: place,
    issuedAt: !legacy && r.status === '领用中' ? now() : null,
    confirmedAt: null,
    closedAt: null,
    endKind: legacy && !active.has(r.status) ? r.status : null,
    lastReminded: null,
  })
}
function free(db, code) {
  check(
    !db.one('SELECT 1 FROM asset_register WHERE code=?', code),
    '编号已建档，请按编号找到原资产，归还后从原单重新发放。报损编号不可复用',
  )
}
// An unnumbered import is never treated as a confirmed mapping. A matching reference
// requires manual reconciliation, especially before issuing a new code.
const sameTitle = (a, b) => normalize(a).replace(/\s+/g, '') === normalize(b).replace(/\s+/g, '')
const mentions = (title, code) =>
  normalize(title)
    .split(/[^\p{Script=Han}A-Z0-9._\/-]+/u)
    .includes(code)
function legacyOverlap(db, title, code) {
  const rows = db.all(`SELECT x.title FROM extensions x LEFT JOIN asset_assignments a ON x.id=a.id
  WHERE x.app='asset' AND x.status IN ('待发放','领用中') AND a.id IS NULL`)
  check(
    !rows.some((r) => sameTitle(r.title, title) || (code && mentions(r.title, code))),
    '存在同名或含该编号的无编号记录，请先核实并补号或结清',
  )
}
function issue(db, user, b, source = null) {
  const reserve = b.status === '待发放'
  ensure(b.status === undefined || active.has(b.status), '新领用请选择待发放或领用中')
  const e = employee(db, b.employeeId)
  if (b.employeeVersion !== undefined)
    check(e.version === b.employeeVersion, '领用人档案已更新，请刷新后重新核对员工')
  const deadline = due(b.due)
  check(deadline >= today(), '新发放的归还期限不能早于今天')
  available(db, e, deadline, reserve)
  const code = source?.a.code || number(b.assetNo)
  const title = source?.r.title || text(b.title, '资产名称')
  const category = source?.a.category || b.category
  const place = location(b)
  if (!source) free(db, code)
  if (!source) legacyOverlap(db, title, code)
  const r = {
    id: randomUUID(),
    app: 'asset',
    employeeId: e.id,
    title,
    due: deadline,
    status: reserve ? '待发放' : '领用中',
    version: 0,
    payload: JSON.stringify({ detail: details(b), assetNo: code }),
  }
  const action = reserve ? '预留资产' : source?.transfer ? '转入领用' : source ? '再次发放' : '首次发放'
  const result = write(db, user, r, e, action, {
    first: true,
    place,
    note: comment(b),
    message: reserve ? '已预留，正式发放后再确认接收。' : '请在收到实物后确认接收。',
  })
  register(db, r, code, category, place, !!source)
  return result
}
function update(db, user, b, action) {
  const { r, a, e } = load(db, user, b)
  const issued = r.status === '领用中',
    reserved = r.status === '待发放'
  const info = { place: a?.location || '' }
  if (action === 'receive') {
    key(b, ['id', 'version', 'confirmed'])
    allow(user.employeeId === e.id)
    ensure(b.confirmed === true, '请核对实物后再确认接收')
    check(issued && a && !a.confirmedAt, '仅已发放且未签收的编号资产可确认接收')
    check(e.status !== '离职' && e.hireDate <= today(), '当前员工状态不可确认接收')
    db.run('UPDATE asset_assignments SET confirmedAt=? WHERE id=?', now(), r.id)
    return write(db, user, r, e, '本人签收', info)
  }
  allow(user.role === 'admin')
  if (action === 'bind') {
    key(b, ['id', 'version', 'assetNo', 'category', 'location', 'note', 'title'])
    check(!a, '该记录已有编号')
    const code = number(b.assetNo)
    free(db, code)
    info.place = location(b)
    info.note = text(b.note, '核实说明', 500)
    if (b.title !== undefined) {
      const canonical = text(b.title, '标准资产名称')
      if (canonical !== r.title) {
        info.note += ' · 原台账名称 ' + r.title
        r.title = canonical
        info.changes = ['物品名称', '资产编号']
      }
    }
    register(db, r, code, b.category, info.place, false, true)
    r.payload = JSON.stringify({ ...JSON.parse(r.payload), assetNo: code })
    return write(db, user, r, e, '核实补号', info)
  }
  if (action === 'reissue' || action === 'transfer') {
    key(b, [
      'id',
      'version',
      'employeeId',
      'employeeVersion',
      'due',
      'location',
      'detail',
      'note',
      ...(action === 'reissue' ? ['status'] : []),
    ])
    check(a, '请先为无编号记录核实补号')
    const transfer = action === 'transfer'
    if (transfer) {
      check(issued, '只有领用中的资产可以转交')
      check(b.employeeId !== r.employeeId, '转交须选择另一位员工')
      info.note = text(b.note, '转交说明', 500)
      r.status = '已转交'
      db.run("UPDATE asset_assignments SET closedAt=?,endKind='已转交' WHERE id=?", now(), r.id)
      write(db, user, r, e, '转出结清', info)
    } else {
      check(['已归还', '已取消'].includes(r.status), '须先归还或取消预留，报损编号不能再发放')
    }
    return issue(db, user, b, { r, a, transfer })
  }
  check(issued || reserved, '已结清的领用不能再改写')
  if (action === 'remind') {
    key(b, ['id', 'version'])
    check(a && issued, '仅可提醒已发放的编号资产')
    check(
      user.employeeId !== e.id &&
        e.status !== '离职' &&
        e.hireDate <= today() &&
        db.one('SELECT 1 FROM accounts WHERE disabled=0 AND employeeId=?', e.id),
      '无法提醒本人、离职员工或未启用账号的员工',
    )
    check(a.lastReminded !== today(), '今天已发送提醒')
    db.run('UPDATE asset_assignments SET lastReminded=? WHERE id=?', today(), r.id)
    info.message =
      (a.confirmedAt ? '' : '收到实物请确认接收。') + '归还期限为 ' + r.due + '，请及时交回实物。'
    return write(
      db,
      user,
      r,
      e,
      a.confirmedAt ? '提醒归还' : r.due < today() ? '提醒签收与归还' : '提醒签收',
      info,
    )
  }
  if (action === 'release' || action === 'adjust') {
    key(b, ['id', 'version', 'due', 'location', 'note'])
    check(a, '请先核实补号')
    const release = action === 'release'
    if (release) check(reserved, '仅待发放的预留资产可以发放')
    const deadline = due(b.due)
    if (release || deadline !== r.due) check(deadline >= today(), '新归还期限不能早于今天')
    available(db, e, deadline, !release && reserved)
    info.place = location(b)
    info.note = release ? comment(b) : text(b.note, '调整说明', 500)
    info.first = release
    const changes = []
    if (deadline !== r.due) changes.push('归还期限')
    if (info.place !== a.location) changes.push('存放地点')
    check(release || changes.length, '请修改归还期限或存放地点')
    info.changes = changes
    r.due = deadline
    if (release) r.status = '领用中'
    db.run(
      'UPDATE asset_assignments SET location=?,issuedAt=? WHERE id=?',
      info.place,
      release ? now() : a.issuedAt,
      r.id,
    )
    return write(db, user, r, e, release ? '正式发放' : '调整领用', info)
  }
  key(b, ['id', 'version', 'location', 'note'])
  const states = { return: '已归还', loss: '已报损', cancel: '已取消' }
  ensure(Object.hasOwn(states, action), '请选择办理方式')
  check(action === 'cancel' ? reserved : issued, '本次办理与当前状态不符')
  info.note = text(b.note, '结清说明', 500)
  info.place = action === 'loss' ? info.place : location(b)
  r.status = states[action]
  if (a)
    db.run(
      'UPDATE asset_assignments SET closedAt=?,endKind=?,location=? WHERE id=?',
      now(),
      r.status,
      info.place,
      r.id,
    )
  return write(db, user, r, e, { return: '收回入库', loss: '报损核销', cancel: '取消预留' }[action], info)
}
// Compatibility is restricted to legacy, unnumbered extensions. Explicit assetNo
// on create uses the same numbered issue path and all of its uniqueness checks.
export function legacyAsset(db, user, b) {
  allow(user.role === 'admin')
  const old = b.id ? current(db, b.id) : null
  if (b.id) {
    allow(old && old.employeeId === b.employeeId)
    versioned(old, b)
    check(!assignment(db, old.id), '已编号资产请在资产领用页面办理，不能直接编辑原领用单')
  }
  check(b.appVersion === undefined || b.appVersion === 1, '资产应用已更新，请重新打开')
  key(b, [
    'id',
    'version',
    'app',
    'appVersion',
    'title',
    'employeeId',
    'due',
    'status',
    'detail',
    'updated',
    'assetNo',
    'category',
    'location',
    'note',
  ])
  if (b.assetNo !== undefined) {
    check(!old, '原记录请在资产领用页面核实补号')
    return issue(db, user, b)
  }
  ensure(
    b.category === undefined && b.location === undefined && b.note === undefined,
    '填写资产信息时必须提供资产编号',
  )
  const e = employee(db, b.employeeId)
  const title = text(b.title, '物品及资产编号')
  const deadline = due(b.due)
  const status = b.status
  if (old) {
    check(active.has(old.status), '已结清的历史领用不可重开或修改')
    check(
      old.status === '待发放'
        ? ['待发放', '领用中', '已取消'].includes(status)
        : ['领用中', '已归还', '已报损'].includes(status),
      '请核对领用状态先后顺序',
    )
    check(title === old.title, '请先核实历史物品，不能更改已登记的物品名称')
  } else {
    ensure(active.has(status), '旧版新增仅可预留或发放资产')
    legacyOverlap(db, title)
  }
  if (active.has(status)) {
    available(db, e, deadline, status === '待发放')
    const registered = db.all('SELECT code,title FROM asset_register')
    check(
      !registered.some((r) => sameTitle(r.title, title) || mentions(title, r.code)),
      '存在对应的编号资产，请在资产台账核对原单后办理',
    )
  }
  const r = {
    id: old?.id || randomUUID(),
    app: 'asset',
    employeeId: e.id,
    title,
    due: deadline,
    status,
    version: old?.version || 0,
    payload: JSON.stringify({ detail: details(b) }),
  }
  return write(db, user, r, e, '无编号登记 · ' + status, {
    first: old?.status !== '领用中',
    changes: old ? [old.status + ' → ' + status] : [],
  })
}

const fields = `x.id,x.employeeId,x.title,x.due,x.status,x.version,x.updated,x.payload,
 e.code,e.name,e.department,e.status AS employment,
 a.code AS assetNo,a.location,a.issuedAt,a.confirmedAt,a.closedAt,a.endKind,a.lastReminded,g.category`
const joins = ` FROM extensions x JOIN employees e ON x.employeeId=e.id
 LEFT JOIN asset_assignments a ON x.id=a.id LEFT JOIN asset_register g ON a.code=g.code`
const activeSql = "x.status IN ('待发放','领用中')"
const held = "x.status='领用中'"
const pending = held + ' AND a.code IS NOT NULL AND a.confirmedAt IS NULL'
const stock = "x.status IN ('已归还','已取消') AND g.latestId=x.id"
const departed = held + " AND e.status='离职'"
const metrics = {
  total: '1',
  held,
  pending,
  stock,
  departed,
  unreleased: "x.status='待发放' AND e.status='离职'",
  missing: 'a.id IS NULL',
}
const adminFields = `,g.latestId,EXISTS(SELECT 1 FROM accounts t WHERE t.employeeId=x.employeeId AND t.disabled=0) AS enabled`
function unpack(row, user, full = false) {
  const { payload, ...out } = row
  if (full) out.detail = JSON.parse(payload).detail || ''
  if (user.role !== 'admin') {
    // The original employee must never see a later holder, later location or private notes.
    delete out.lastReminded
    if (!active.has(row.status)) out.location = null
  }
  return out
}
function detail(db, user, q) {
  const admin = user.role === 'admin'
  const row = db.one(
    'SELECT ' +
      fields +
      (admin ? adminFields : '') +
      joins +
      " WHERE x.app='asset' AND x.id=?" +
      (admin ? '' : ' AND x.employeeId=?'),
    text(q.id, '资产记录', 80),
    ...(admin ? [] : [user.employeeId]),
  )
  ensure(row, '找不到可见的领用记录', 404)
  const { page, limit, offset } = pageBounds(q)
  const shared = admin && row.assetNo
  const where = shared ? 'a.code=?' : 'm.recordId=?'
  const arg = shared ? row.assetNo : row.id
  const clause = ' FROM asset_events m LEFT JOIN asset_assignments a ON a.id=m.recordId WHERE ' + where
  const total = db.one('SELECT COUNT(*) n' + clause, arg).n
  const events = db.all(
    'SELECT m.id,m.stamp,m.action,m.due' +
      (admin ? ',m.recordId,m.version,m.holder,m.actor,m.place,m.note' : '') +
      clause +
      ' ORDER BY m.rowid DESC LIMIT ? OFFSET ?',
    arg,
    limit,
    offset,
  )
  return { item: unpack(row, user, true), events, page, pageSize: limit, total }
}
function list(db, user, q, mode = 'list') {
  const exporting = mode === 'export',
    checking = mode === 'reminder'
  const admin = user.role === 'admin'
  key(q, [
    'q',
    'status',
    'category',
    'due',
    'scope',
    'focus',
    'employeeId',
    'dept',
    'page',
    'pageSize',
    'start',
    'end',
  ])
  const conditions = ["x.app='asset'"],
    args = []
  const add = (condition, ...v) => {
    conditions.push('(' + condition + ')')
    args.push(...v)
  }
  const scope = term(q.scope)
  ensure(['', 'current', 'history', 'mine'].includes(scope), '请选择查询范围')
  if (!admin || scope === 'mine') add('x.employeeId=?', user.employeeId)
  if (admin && (!scope || scope === 'current')) add('g.latestId IS NULL OR g.latestId=x.id')
  const id = term(q.employeeId)
  if (id) add('x.employeeId=?', id)
  const dept = term(q.dept)
  if (dept) add('e.department=?', dept)
  const status = term(q.status)
  if (status) add('x.status=?', status)
  const category = term(q.category)
  if (category) add('g.category=?', category)
  const date = today()
  const period = term(q.due)
  if (period) {
    ensure(['逾期', '本周', '已完结', '未完结'].includes(period), '所选期限无效')
    add((period === '已完结' ? 'NOT ' : '') + activeSql)
    if (period === '逾期') add('x.due<?', date)
    if (period === '本周') add('x.due BETWEEN ? AND ?', date, day(date, 6))
  }
  if (q.start) add('x.due>=?', due(q.start))
  if (q.end) add('x.due<=?', due(q.end))
  if (q.start && q.end) ensure(q.start <= q.end, '起始日期晚于截止日期')
  const search = term(q.q)
  if (search) {
    add(
      `instr(lower(x.title||' '||e.code||' '||e.name||' '||e.department||' '||ifnull(g.category,'')||' '||ifnull(CASE WHEN ${admin ? '1' : activeSql} THEN a.location END,'')),lower(?))>0
  OR instr(ifnull(a.code,''),?)>0 OR x.id=?`,
      search,
      normalize(search).replace(/\s+/g, ''),
      search,
    )
  }
  const focus = term(q.focus)
  const cases = {
    ...metrics,
    overdue: held + ' AND x.due<?',
    signed: held + ' AND a.confirmedAt IS NOT NULL',
  }
  if (!admin) {
    delete cases.departed
    delete cases.unreleased
    delete cases.stock
  }
  const statement = () => joins + ' WHERE ' + conditions.join(' AND ')
  const summary = db.one(
    'SELECT ' +
      Object.entries(cases)
        .map(([k, c]) => 'COUNT(*) FILTER (WHERE ' + c + ') AS ' + k)
        .join(',') +
      statement(),
    date,
    ...args,
  )
  if (focus) {
    ensure(Object.hasOwn(cases, focus), '无效筛选项')
    add(cases[focus], ...(focus === 'overdue' ? [date] : []))
  }
  const { page, limit, offset } = pageBounds(q, 500)
  const total = summary[focus || 'total']
  if (checking) check(total <= 500, '单次最多提醒 500 项，请先按部门或日期筛选')
  if (exporting) check(total <= 5000, '单次最多导出 5000 条记录，请缩小范围')
  const order = ` ORDER BY CASE WHEN ${departed} THEN 0 WHEN ${held} AND x.due<? THEN 1 WHEN ${pending} THEN 2 WHEN ${activeSql} THEN 3 ELSE 4 END,
 CASE WHEN ${activeSql} THEN x.due END,x.updated DESC,x.rowid DESC LIMIT ? OFFSET ?`
  const rows = db.all(
    'SELECT ' + fields + (admin ? adminFields : '') + statement() + order,
    ...args,
    date,
    exporting ? 5000 : checking ? 500 : limit,
    exporting || checking ? 0 : offset,
  )
  const items = rows.map((r) => unpack(r, user))
  if (exporting) db.log(user.username, '导出资产领用', scope + ' · ' + items.length + ' 条')
  return { page, pageSize: limit, total, items, summary, revision: db.revision() }
}
// Compute the complete current recipient set on both sides of confirmation.
// A change to assignment, deadline, account or recipient requires a fresh review.
function reminders(db, user, q) {
  allow(user.role === 'admin')
  ensure(q && ['pending', 'overdue'].includes(q.focus), '请先筛选待签收或逾期未还资产')
  const rows = list(db, user, q, 'reminder').items
  const date = today()
  const entries = rows.map((r) => {
    const reason = !r.assetNo
      ? '需先补号'
      : r.employeeId === user.employeeId
        ? '本人领用'
        : r.employment === '离职'
          ? '已离职'
          : !r.enabled
            ? '无可用账号'
            : r.lastReminded === date
              ? '今天已提醒'
              : ''
    return {
      id: r.id,
      version: r.version,
      title: r.title,
      assetNo: r.assetNo,
      name: r.name,
      code: r.code,
      employeeId: r.employeeId,
      department: r.department,
      due: r.due,
      reason,
      action: r.confirmedAt ? '提醒归还' : r.due < date ? '提醒签收与归还' : '提醒签收',
    }
  })
  const ready = entries.filter((x) => !x.reason)
  const token = createHash('sha256')
    .update(JSON.stringify([date, user.employeeId, q.focus, entries]))
    .digest('hex')
  return { entries, token, count: ready.length, people: new Set(ready.map((x) => x.employeeId)).size }
}
export function mountAssets(app, db, auth) {
  app.get('/api/assets/reminders', auth, (req, res) => res.json(reminders(db, req.user, req.query)))
  app.post('/api/assets/reminders', auth, (req, res) =>
    res.json(
      db.transaction(() => {
        allow(req.user.role === 'admin')
        const { filters, token, confirmed } = req.body || {}
        ensure(confirmed === true, '请先核对提醒名单')
        const preview = reminders(db, req.user, filters)
        check(token === preview.token, '领用信息或提醒名单已变化，请重新核对。未发送任何提醒')
        check(preview.count, '没有可提醒的资产')
        for (const item of preview.entries) {
          if (!item.reason) update(db, req.user, { id: item.id, version: item.version }, 'remind')
        }
        return { count: preview.count, people: preview.people }
      }),
    ),
  )

  app.get('/api/list/assets', auth, (req, res) => res.json(list(db, req.user, req.query)))
  app.get('/api/assets/detail', auth, (req, res) => res.json(detail(db, req.user, req.query)))
  app.post('/api/assets/export', auth, (req, res) => {
    allow(req.user.role === 'admin')
    res.json(db.transaction(() => list(db, req.user, req.body, 'export')))
  })
  for (const action of [
    'issue',
    'bind',
    'release',
    'cancel',
    'adjust',
    'transfer',
    'return',
    'reissue',
    'loss',
    'receive',
    'remind',
  ]) {
    app.post('/api/assets/' + action, auth, (req, res) => {
      const b = req.body,
        user = req.user
      if (action !== 'receive') allow(user.role === 'admin')
      ensure(b && typeof b === 'object' && !Array.isArray(b), '请检查资产表单')
      res.json(
        db.transaction(() => {
          if (action === 'issue') {
            key(b, [
              'employeeId',
              'employeeVersion',
              'title',
              'assetNo',
              'category',
              'location',
              'status',
              'due',
              'detail',
              'note',
            ])
            return issue(db, user, b)
          }
          return update(db, user, b, action)
        }),
      )
    })
  }
}
