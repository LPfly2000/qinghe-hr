import { calculatePiece, pieceUnits, pieceStates, displayQuantity } from '../shared/piecework.js'
import { closed } from '../shared/catalog.js'
import { randomUUID, createHash } from 'node:crypto'
import { day, ensure, now } from './db.js'
import { monthBounds, pageBounds, term, visibleEmployee } from './access.js'
import { assertMonthOpen } from './migrations.js'
import { checkWithinEmployment } from './employment.js'
import { notice } from './flows.js'
import { appEvent } from './appQuery.js'
import { fen, yuan } from '../shared/pay.js'
export function pieceworkSchema(db, exec) {
  exec(`
 CREATE TABLE IF NOT EXISTS piece_operations(
   id TEXT PRIMARY KEY,project TEXT NOT NULL,process TEXT NOT NULL,unit TEXT NOT NULL,
   opKey TEXT NOT NULL UNIQUE,departmentId TEXT NOT NULL DEFAULT '',archived INTEGER NOT NULL DEFAULT 0,version INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS piece_rates(
   id TEXT PRIMARY KEY,operationId TEXT NOT NULL REFERENCES piece_operations(id),effective TEXT NOT NULL,
   cents INTEGER NOT NULL,actor TEXT NOT NULL,createdAt TEXT NOT NULL,reason TEXT NOT NULL,
   UNIQUE(operationId,effective));
 CREATE TABLE IF NOT EXISTS piece_work(
   id TEXT PRIMARY KEY REFERENCES extensions(id),operationId TEXT NOT NULL REFERENCES piece_operations(id),
   rateId TEXT NOT NULL REFERENCES piece_rates(id),workerId TEXT NOT NULL REFERENCES employees(id),
   reference TEXT NOT NULL,refKey TEXT NOT NULL,day TEXT NOT NULL,quantity INTEGER NOT NULL,
   rejected INTEGER NOT NULL,defect TEXT NOT NULL,total INTEGER NOT NULL,submitter TEXT NOT NULL,
   reviewer TEXT NOT NULL DEFAULT '',reviewedAt TEXT NOT NULL DEFAULT '',comment TEXT NOT NULL DEFAULT '',
   UNIQUE(workerId,refKey));
 CREATE INDEX IF NOT EXISTS piece_by_day ON piece_work(day,workerId);
 CREATE INDEX IF NOT EXISTS piece_by_operation ON piece_work(operationId,day);
 CREATE TABLE IF NOT EXISTS piece_events(
   id TEXT PRIMARY KEY,target TEXT NOT NULL,version INTEGER NOT NULL,actorId TEXT NOT NULL,
   actor TEXT NOT NULL,action TEXT NOT NULL,createdAt TEXT NOT NULL,note TEXT NOT NULL,
   before TEXT,after TEXT NOT NULL,UNIQUE(target,version));
 CREATE TABLE IF NOT EXISTS piece_postings(
   id TEXT PRIMARY KEY,workerId TEXT NOT NULL REFERENCES employees(id),month TEXT NOT NULL,
   slipId TEXT NOT NULL REFERENCES payroll(id),batchId TEXT NOT NULL REFERENCES pay_imports(id),
   createdAt TEXT NOT NULL,actor TEXT NOT NULL,cents INTEGER NOT NULL,records TEXT NOT NULL,
   UNIQUE(workerId,month));
 `)
  for (const table of ['piece_rates', 'piece_events', 'piece_postings']) {
    const extra =
      table === 'piece_rates'
        ? 'operationId=NEW.operationId AND effective=NEW.effective'
        : table === 'piece_events'
          ? 'target=NEW.target AND version=NEW.version'
          : 'workerId=NEW.workerId AND month=NEW.month'
    exec(`CREATE TRIGGER IF NOT EXISTS immutable_${table}_update BEFORE UPDATE ON ${table}
    BEGIN SELECT RAISE(ABORT,'报工历史不可修改'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_${table}_delete BEFORE DELETE ON ${table}
    BEGIN SELECT RAISE(ABORT,'报工历史不可删除'); END;
    CREATE TRIGGER IF NOT EXISTS immutable_${table}_insert BEFORE INSERT ON ${table}
    WHEN EXISTS(SELECT 1 FROM ${table} WHERE id=NEW.id OR (${extra}))
    BEGIN SELECT RAISE(ABORT,'报工历史不可替换'); END;`)
  }
}
export function mountPiecework(app, db, auth) {
  if (db.demo) db.transaction(() => demoOperations(db))
  for (const [path, fn] of Object.entries({ options, list, item: detail })) {
    app.get('/api/piecework/' + path, auth, (req, res) => res.json(fn(db, req.user, req.query)))
  }
  for (const [path, fn] of Object.entries({ operation, submit, decide, batchApprove, export: exportRows })) {
    app.post('/api/piecework/' + path, auth, (req, res) =>
      res.json({ ok: true, ...db.transaction(() => fn(db, req.user, req.body)) }),
    )
  }
}
const allow = (value) => ensure(value, '无权处理此报工', 403)
const check = (value, message = '该记录已更新，请重新打开核对') => ensure(value, message, 409)
const required = (value, label, limit = 120) => {
  const s = term(value, limit)
  ensure(s, '请填写' + label)
  return s
}
const today = () => now().slice(0, 10)
function date(value) {
  ensure(
    typeof value === 'string' &&
      /^20\d\d-\d\d-\d\d$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      day(value, 0) === value,
    '请选择有效日期',
  )
  return value
}
function employment(db, e, date) {
  checkWithinEmployment(db, e.id, date)
  check(
    e.hireDate <= date && (!e.exitDate || date <= e.exitDate) && (e.status !== '离职' || e.exitDate),
    '报工日期不在员工任职期间内',
  )
}
const posted = (db, id, date) =>
  db.one('SELECT * FROM piece_postings WHERE workerId=? AND month=?', id, date.slice(0, 7))
function audit(db, user, id, version, action, note, before, after, record = true) {
  db.put('piece_events', {
    id: randomUUID(),
    target: id,
    version,
    actorId: user.employeeId,
    actor: user.name,
    action,
    createdAt: now(),
    note,
    before: before ? JSON.stringify(before) : null,
    after: JSON.stringify(after),
  })
  if (record) appEvent(db, user, 'piece', id, version, action, ['状态', '数量与单价'])
  db.log(user.username, '计件记录 · ' + action, id + ' · 第 ' + version + ' 版')
}
function saveProjection(db, user, old, patch, payload, action, note = '', extra = null, prior = null) {
  const row = {
    id: old?.id || patch.id || randomUUID(),
    app: 'piece',
    employeeId: patch.employeeId,
    title: patch.title,
    due: patch.due,
    status: patch.status,
    payload: JSON.stringify(payload),
    version: (old?.version || 0) + 1,
    updated: now(),
  }
  db.put('extensions', row)
  audit(db, user, row.id, row.version, action, note, old ? { row: old, extra: prior } : null, { row, extra })
  return row
}
export function legacyPiece(db, user, r) {
  allow(user.role === 'admin')
  const e = visibleEmployee(db, user, r.employeeId)
  const old = r.id ? db.byId('extensions', term(r.id, 80)) : null
  if (r.id) {
    allow(old?.app === 'piece' && old.employeeId === e.id)
    check(!db.byId('piece_work', old.id), '工序报工须在计件记录中办理')
    check(old.version === r.version)
    assertMonthOpen(db, old.due)
  }
  const title = required(r.title, '产品与工序'),
    due = date(r.due),
    status = r.status || '待核对'
  const detail = term(r.detail, 2000)
  const units = Number(r.units),
    price = yuan(fen(r.price, '单价'))
  ensure(
    ['number', 'string'].includes(typeof r.units) &&
      Number.isInteger(units) &&
      units > 0 &&
      units <= 1e8 &&
      price <= 1e8 &&
      Number.isSafeInteger(units * fen(price)),
    '请检查合格数量和单价',
  )
  assertMonthOpen(db, due)
  ensure(['待核对', '已核对', '已结算'].includes(status), '无效的计件状态')
  if (!old) ensure(status === '待核对', '新建记录必须先提交核对')
  if (old?.status === '已结算') check(false, '已结算的旧记录不能改写')
  if (old?.status === '已核对') ensure(status === '已结算', '已核对的旧记录只可登记外部结算')
  if (status !== '待核对') {
    allow(e.id !== user.employeeId)
    ensure(status === '已核对' ? old?.status === '待核对' : old?.status === '已核对', '请按顺序核对和处理')
    const raw = JSON.parse(old.payload)
    check(
      old.title === title && due === old.due && raw.units === units && raw.price === price,
      '变更内容须在待核对状态先保存，再单独核对',
    )
    ensure(due <= today(), '未来日期不能核对')
    employment(db, e, due)
    if (status === '已结算') ensure(detail && detail !== raw.detail, '请在说明中补充外部结算凭证')
  }
  check(!posted(db, e.id, due), '本月已导入工资，请在工资单单独核实')
  const row = saveProjection(
    db,
    user,
    old,
    { employeeId: e.id, title, due, status },
    { units, price, detail },
    '旧台账 · ' + status,
  )
  if (e.id !== user.employeeId)
    notice(db, e.id, 'record', row.id, '计件记录 · ' + status, '一条原计件台账记录已更新')
  return { ok: true, id: row.id }
}

const canonical = (s) => s.normalize('NFKC').trim().replace(/\s+/g, ' ').toUpperCase()
const fingerprint = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex')
function operation(db, user, body) {
  allow(user.role === 'admin')
  const old = body.id ? db.byId('piece_operations', term(body.id, 80)) : null
  const stamp = now()
  if (body.id) check(old && old.version === body.version)
  const note = required(body.reason, '操作说明', 300)
  const current = old ? { ...old, version: old.version + 1 } : null
  if (body.action === 'archive') {
    check(old && typeof body.archived === 'boolean' && !!old.archived !== body.archived)
    current.archived = +body.archived
    db.put('piece_operations', current)
    audit(
      db,
      user,
      old.id,
      current.version,
      body.archived ? '停用工序' : '恢复工序',
      note,
      old,
      current,
      false,
    )
    return { id: old.id }
  }
  ensure((body.action === 'rate' && old) || (body.action === 'create' && !old), '请检查工序操作')
  const cents = fen(body.price, '单价'),
    effective = date(body.effective)
  ensure(cents > 0 && cents <= 1e8, '单价须大于 0 且不超过 100 万元')
  assertMonthOpen(db, effective)
  let row = current
  if (!old) {
    const project = required(body.project, '项目名称', 48)
    const process = required(body.process, '工序名称', 48)
    const unit = body.unit,
      departmentId = term(body.departmentId, 80)
    ensure(pieceUnits.includes(unit), '请选择计价单位')
    ensure(!departmentId || db.byId('departments', departmentId), '指定部门不存在')
    const opKey = JSON.stringify([canonical(project), canonical(process), departmentId])
    check(
      !db.one('SELECT 1 FROM piece_operations WHERE opKey=?', opKey),
      '同一范围的项目、工序已存在，请追加单价或恢复原工序',
    )
    row = { id: randomUUID(), version: 1, project, process, unit, departmentId, opKey, archived: 0 }
  } else {
    check(!old.archived, '停用工序不能新增单价')
    const last = db.one('SELECT MAX(effective) latest FROM piece_rates WHERE operationId=?', old.id)
    check(effective > last.latest, '新单价须晚于最后一版生效日期')
    check(
      !db.one(
        "SELECT 1 FROM piece_work w JOIN extensions x ON x.id=w.id WHERE w.operationId=? AND w.day>=? AND x.status NOT IN ('已退回','已作废')",
        old.id,
        effective,
      ),
      '该日期后已有有效报工，不能追溯改单价',
    )
  }
  const rate = {
    id: randomUUID(),
    operationId: row.id,
    effective,
    cents,
    actor: user.name,
    createdAt: stamp,
    reason: note,
  }
  db.put('piece_operations', row)
  db.put('piece_rates', rate)
  audit(db, user, row.id, row.version, old ? '调整单价' : '建立工序', note, old, { ...row, rate }, false)
  return { id: row.id, rateId: rate.id }
}
function options(db, user, q) {
  const admin = user.role === 'admin'
  const e = visibleEmployee(db, user, term(q.employeeId, 80) || user.employeeId)
  const all = q.manage === '1'
  if (all) allow(admin)
  const ops = db.all(
    `SELECT o.id,o.project,o.process,o.unit,o.departmentId,o.version,o.archived,d.name department
 FROM piece_operations o LEFT JOIN departments d ON d.id=o.departmentId
 WHERE ? OR (o.archived=0 AND (o.departmentId='' OR d.name=?)) ORDER BY o.project,o.process`,
    +all,
    e.department,
  )
  const map = new Map(ops.map((o) => [o.id, { ...o, rates: [] }]))
  for (const r of db.all(
    'SELECT id,operationId,effective,cents' +
      (all ? ',actor,createdAt,reason' : '') +
      ' FROM piece_rates WHERE operationId IN (SELECT value FROM json_each(?)) ORDER BY effective DESC',
    JSON.stringify(ops.map((o) => o.id)),
  ))
    map.get(r.operationId).rates.push(r)
  return { operations: [...map.values()] }
}
const join = ` FROM extensions x JOIN employees e ON e.id=x.employeeId
 LEFT JOIN piece_work w ON w.id=x.id
 LEFT JOIN piece_operations o ON o.id=w.operationId
 LEFT JOIN piece_rates r ON r.id=w.rateId `
const fields = `x.id,x.employeeId,x.title,x.due,x.status,x.version,x.updated,
 e.code,e.name,e.department,w.reference,w.quantity,w.rejected,w.total,w.operationId,o.unit,o.project,o.process,
 r.cents,r.effective,w.submitter,e.version workerVersion`
function project(row, user) {
  const legacy = !row.operationId
  const units = legacy ? row.units : displayQuantity(row.quantity - row.rejected, row.unit)
  const cents = legacy ? fen(row.price) : row.cents
  const total = legacy ? cents * units : row.total
  const { submitter, price, workerVersion, ...publicRow } = row
  return {
    ...publicRow,
    ...(user.role !== 'staff' &&
    !legacy &&
    row.employeeId !== user.employeeId &&
    submitter !== user.employeeId &&
    row.version === 1 &&
    row.status === '待核对' &&
    !row.rejected &&
    total > 0
      ? { workerVersion }
      : {}),
    legacy,
    units,
    price: yuan(cents),
    cents,
    total,
    unit: legacy ? '件' : row.unit,
    quantity: legacy ? row.units : displayQuantity(row.quantity, row.unit),
    canReview:
      !legacy &&
      row.status === '待核对' &&
      user.role !== 'staff' &&
      row.employeeId !== user.employeeId &&
      row.submitter !== user.employeeId,
    canRevise:
      !legacy && row.status === '已退回' && [row.employeeId, row.submitter].includes(user.employeeId),
    canCancel:
      !legacy &&
      ['已退回', '待核对'].includes(row.status) &&
      [row.employeeId, row.submitter].includes(user.employeeId),
    canReopen:
      !legacy && row.status === '已核对' && user.role === 'admin' && row.employeeId !== user.employeeId,
  }
}
function list(db, user, q, exporting = false) {
  ensure(!q.scope || ['mine', 'legacy', 'review', 'verified'].includes(q.scope), '请检查报工筛选范围')
  const { page, limit, offset } = pageBounds(exporting ? {} : q, 100),
    args = [],
    where = ["x.app='piece'"]
  const add = (sql, ...params) => {
    where.push(sql)
    args.push(...params)
  }
  if (user.role === 'staff') add('x.employeeId=?', user.employeeId)
  if (user.role === 'manager')
    add('(x.employeeId=? OR (e.department=? AND w.id IS NOT NULL))', user.employeeId, user.department)
  if (q.month) {
    const [first, next] = monthBounds(q.month)
    add('x.due>=? AND x.due<?', first, next)
  }
  if (q.status) {
    ensure(pieceStates.includes(q.status), '状态无效')
    add('x.status=?', q.status)
  }
  if (q.operationId) add('w.operationId=?', term(q.operationId, 80))
  if (q.employeeId) add('x.employeeId=?', term(q.employeeId, 80))
  if (q.due) {
    ensure(['逾期', '本周', '已完结', '未完结'].includes(q.due), '请检查日期筛选范围')
    add(
      'x.status ' + (q.due === '已完结' ? '' : 'NOT ') + 'IN (SELECT value FROM json_each(?))',
      JSON.stringify(closed.filter(status=>status!=='已退回')),
    )
    if (q.due === '逾期') add('x.due<?', today())
    if (q.due === '本周') add('x.due BETWEEN ? AND ?', today(), day(today(), 6))
  }
  if (q.scope === 'verified') add("w.id IS NOT NULL AND x.status='已核对'")
  if (q.scope === 'mine') add('x.employeeId=?', user.employeeId)
  if (q.scope === 'legacy') add('w.id IS NULL')
  if (q.scope === 'review') {
    allow(user.role !== 'staff')
    add(
      "w.id IS NOT NULL AND x.status='待核对' AND x.employeeId<>? AND w.submitter<>?",
      user.employeeId,
      user.employeeId,
    )
  }
  const text = term(q.q)
  if (text)
    add(
      "instr(upper(e.name||' '||e.code||' '||e.department||' '||x.title||' '||x.due||' '||x.status||' '||x.payload||' '||COALESCE(w.reference,'')),upper(?))>0",
      text,
    )
  const condition = join + ' WHERE ' + where.join(' AND ')
  const stats = db.one(
    `SELECT COUNT(*) total,
 COUNT(*) FILTER(WHERE x.status='待核对') pending,COUNT(*) FILTER(WHERE x.status='已退回') returned,
 COUNT(*) FILTER(WHERE x.status='已核对' AND w.id IS NOT NULL) reviewed,
 COALESCE(SUM(w.total) FILTER(WHERE x.status='已核对'),0) amount,
 COUNT(*) FILTER(WHERE x.status='已入薪') transferred` + condition,
    ...args,
  )
  if (exporting) ensure(stats.total <= 20000, '导出数量较大，请按月份、员工或工序筛选后重试')
  const data = db.all(
    'SELECT ' +
      fields +
      (q.scope === 'review' ? ",json_extract(x.payload,'$.detail') detail" : '') +
      ",json_extract(x.payload,'$.price') price,json_extract(x.payload,'$.units') units" +
      condition +
      ' ORDER BY x.due DESC,x.rowid DESC LIMIT ? OFFSET ?',
    ...args,
    exporting ? stats.total : limit,
    exporting ? 0 : offset,
  )
  return { items: data.map((r) => project(r, user)), stats, page, pageSize: limit, total: stats.total }
}
function read(db, user, id) {
  const raw = db.byId('extensions', term(id, 80))
  ensure(raw?.app === 'piece', '报工不存在', 404)
  const employee = visibleEmployee(db, user, raw.employeeId)
  const work = db.byId('piece_work', raw.id)
  if (!work) allow(user.role === 'admin' || employee.id === user.employeeId)
  return { raw, employee, work }
}
function detail(db, user, q) {
  const { raw, work } = read(db, user, q.id)
  const data = db.one('SELECT ' + fields + join + ' WHERE x.id=?', raw.id)
  const row = project({ ...data, ...JSON.parse(raw.payload) }, user)
  const events = db.all(
    'SELECT action,actor,note,createdAt,version,after FROM piece_events WHERE target=? ORDER BY version DESC',
    row.id,
  )
  const history = events.map(({ after, ...event }) => {
    const snapshot = JSON.parse(after)
    const copy = JSON.parse(snapshot.row.payload)
    return {
      ...event,
      day: snapshot.row.due,
      title: snapshot.row.title,
      defect: snapshot.extra?.defect,
      detail: copy.detail,
      units: copy.units,
      price: copy.price,
      ref: snapshot.extra?.reference,
      quantity: snapshot.extra?.quantity,
      rejected: snapshot.extra?.rejected,
      unit: snapshot.extra?.unit,
    }
  })
  const locked = !!db.one('SELECT 1 FROM month_closures WHERE month=? AND locked=1', row.due.slice(0, 7))
  return {
    row: { ...row, defect: work?.defect || '', comment: work?.comment || '', rateId: work?.rateId },
    history,
    locked,
  }
}
function submit(db, user, b) {
  const prior = b.id ? read(db, user, b.id) : null
  const { raw: old, work: was } = prior || {}
  if (old) {
    check(was && old.status === '已退回' && old.version === b.version, '只能重新提交当前退回的报工')
    allow([was.submitter, old.employeeId].includes(user.employeeId) && old.employeeId === b.employeeId)
    assertMonthOpen(db, old.due)
  }
  const employee = visibleEmployee(db, user, b.employeeId)
  const due = date(b.due)
  ensure(due <= today(), '不能提前填报未来工作')
  employment(db, employee, due)
  assertMonthOpen(db, due)
  check(!posted(db, employee.id, due), '该员工本月已导入工资，不能重复登记，请联系核薪人员')
  const op = db.byId('piece_operations', term(b.operationId, 80))
  check(op && !op.archived, '请重新选择有效工序')
  if (op.departmentId) allow(db.byId('departments', op.departmentId)?.name === employee.department)
  const rate = db.one(
    'SELECT * FROM piece_rates WHERE operationId=? AND effective<=? ORDER BY effective DESC LIMIT 1',
    op.id,
    due,
  )
  check(rate && rate.id === b.rateId, '单价不可用或已变化，请刷新后重新核对')
  const result = calculatePiece(op.unit, b.quantity, b.rejected, rate.cents)
  const defect = term(b.defect, 240)
  ensure(!result.rejected || defect, '请说明不合格原因')
  const reference = canonical(required(b.reference, '工单编号', 64))
  ensure(
    /^[\p{L}\p{N}][\p{L}\p{N}._\-/:]{0,63}$/u.test(reference),
    '请填写有效工单编号，可含字母、数字、汉字和 . - _ / :',
  )
  const id = old?.id || randomUUID()
  check(
    !db.one('SELECT 1 FROM piece_work WHERE workerId=? AND refKey=? AND id<>?', employee.id, reference, id),
    '本人工单编号已使用，分次或多工序请使用不同子单号',
  )
  if (op.unit === '小时') {
    const total = db.one(
      "SELECT COALESCE(SUM(w.quantity),0) n FROM piece_work w JOIN extensions x ON w.id=x.id JOIN piece_operations o ON o.id=w.operationId WHERE w.workerId=? AND w.day=? AND w.id<>? AND o.unit='小时' AND x.status NOT IN ('已退回','已作废')",
      employee.id,
      due,
      id,
    ).n
    ensure(result.quantity + total <= 2400, '当天全部有效计时报工不能超过 24 小时')
  }
  const reviewers = db.all(
    `SELECT a.employeeId FROM accounts a JOIN employees e ON e.id=a.employeeId
   WHERE a.employeeId NOT IN (?,?) AND a.disabled=0 AND e.status<>'离职' AND e.hireDate<=?
   AND (a.role='admin' OR (a.role='manager' AND e.department=?))`,
    employee.id,
    user.employeeId,
    today(),
    employee.department,
  )
  check(reviewers.length, '暂无独立复核人，请由员工本人提交或另行配置主管/管理员')
  const work = {
    id,
    operationId: op.id,
    rateId: rate.id,
    workerId: employee.id,
    reference,
    refKey: reference,
    day: due,
    quantity: result.quantity,
    rejected: result.rejected,
    defect: result.rejected ? defect : '',
    total: result.cents,
    submitter: user.employeeId,
    reviewer: '',
    reviewedAt: '',
    comment: '',
  }
  const row = saveProjection(
    db,
    user,
    old,
    { id, employeeId: employee.id, due, title: op.project + ' · ' + op.process, status: '待核对' },
    { units: result.qualified, price: yuan(rate.cents), detail: term(b.detail, 500) },
    old ? '修改重提' : '提交报工',
    '',
    { ...work, unit: op.unit },
    was,
  )
  db.put('piece_work', work)
  for (const r of reviewers) notice(db, r.employeeId, 'piecework', id, '报工待核对', '请核对工单和完成数量')
  if (employee.id !== user.employeeId)
    notice(db, employee.id, 'piecework', id, '已代录报工', '请核对本次报工')
  return { id: row.id, version: row.version }
}
function decide(db, user, b) {
  const { raw, employee, work } = read(db, user, b.id)
  check(work && raw.version === b.version)
  assertMonthOpen(db, raw.due)
  check(!posted(db, employee.id, raw.due), '已导入工资，不可重复办理')
  const next = { approve: '已核对', return: '已退回', cancel: '已作废', reopen: '已退回' }
  ensure(Object.hasOwn(next, b.action), '无效操作')
  const status = next[b.action]
  if (b.action === 'cancel') {
    allow([work.submitter, employee.id].includes(user.employeeId))
    check(['待核对', '已退回'].includes(raw.status))
  } else if (b.action === 'reopen') {
    allow(user.role === 'admin' && employee.id !== user.employeeId)
    check(raw.status === '已核对')
  } else {
    allow(user.role !== 'staff' && ![employee.id, work.submitter].includes(user.employeeId))
    check(raw.status === '待核对')
    if (b.action === 'approve') employment(db, employee, raw.due)
  }
  const comment = required(b.comment, '核对或处理说明', 400)
  const op = db.byId('piece_operations', work.operationId)
  if (b.action === 'approve') {
    if (op.departmentId)
      check(
        db.byId('departments', op.departmentId)?.name === employee.department,
        '员工部门已变化，需退回后选择适用工序',
      )
    const rate = db.byId('piece_rates', work.rateId)
    const amount = calculatePiece(op.unit, displayQuantity(work.quantity, op.unit), work.rejected, rate.cents)
    check(
      work.total === amount.cents && raw.due === work.day && work.workerId === employee.id,
      '报工原始资料不一致',
    )
  }
  const after = { ...work, reviewer: user.employeeId, reviewedAt: now(), comment }
  const row = saveProjection(
    db,
    user,
    raw,
    { ...raw, status },
    JSON.parse(raw.payload),
    b.action === 'reopen' ? '撤销核对' : status,
    comment,
    { ...after, unit: op.unit },
    work,
  )
  db.put('piece_work', after)
  if (employee.id !== user.employeeId)
    notice(db, employee.id, 'piecework', raw.id, '报工' + status, '请查看核对结果与说明')
  if (work.submitter !== employee.id && work.submitter !== user.employeeId) {
    const manager = db.byId('employees', work.submitter)
    if (
      manager?.department === employee.department ||
      db.one("SELECT 1 FROM accounts WHERE employeeId=? AND role='admin'", work.submitter)
    )
      notice(db, work.submitter, 'piecework', raw.id, '代录报工' + status, '请查看核对结果')
  }
  return { id: row.id, status, version: row.version }
}

// Payroll and employee views intentionally use different projections. In
// particular supervisors see quantities and rates, never a payroll slip.
const component = '计件工资'
export const linkedAmount = (raw) => {
  const item = JSON.parse(raw || '[]').find((c) => c.label === component)
  return item ? fen(item.amount) * (item.side === 'minus' ? -1 : 1) : null
}
export function piecePayReference(db, employeeId, month) {
  const [from, to] = monthBounds(month)
  const records = db.all(
    `SELECT x.title,x.due,x.status,x.payload,w.total,w.reference,o.unit,w.quantity,w.rejected
 FROM extensions x LEFT JOIN piece_work w ON w.id=x.id LEFT JOIN piece_operations o ON o.id=w.operationId
 WHERE x.app='piece' AND x.employeeId=? AND x.due>=? AND x.due<? AND x.status IN ('已核对','已入薪')
 ORDER BY x.due,x.rowid`,
    employeeId,
    from,
    to,
  )
  let value = 0,
    legacy = 0
  const lines = records.map((row) => {
    const { units, price } = JSON.parse(row.payload)
    const cents = row.total ?? fen(price) * units
    value += cents
    ensure(Number.isSafeInteger(value), '计件参考金额超出范围，请核对单价和数量')
    if (row.total == null) legacy++
    return {
      title: row.title,
      due: row.due,
      reference: row.reference,
      unit: row.unit || '件',
      units,
      price,
      cents,
      status: row.status,
      rejected: row.rejected || 0,
    }
  })
  const posting = posted(db, employeeId, month)
  const slip = db.one(
    'SELECT p.status,m.components FROM payroll p LEFT JOIN pay_meta m ON m.id=p.id WHERE p.employeeId=? AND p.month=?',
    employeeId,
    month,
  )
  return {
    pieces: lines.length,
    pieceValue: yuan(value),
    pieceDetail: {
      legacy,
      lines: lines.slice(0, 100),
      posting: posting
        ? {
            batchId: posting.batchId,
            cents: posting.cents,
            createdAt: posting.createdAt,
            slipStatus: slip?.status,
            componentCents: linkedAmount(slip?.components),
          }
        : null,
    },
  }
}

function candidates(db, user, month, hooks) {
  const [first, next] = monthBounds(month)
  const locked = !!db.one('SELECT 1 FROM month_closures WHERE month=? AND locked=1', month)
  const context = locked ? null : hooks.context(db, user, { month }, hooks)
  const valid = new Set(context?.list.map((e) => e.id))
  const raw = db.all(
    `SELECT e.id,e.code,e.name,e.department,
   COUNT(w.id) AS records,
   COUNT(*) FILTER(WHERE w.id IS NULL AND x.status='已核对') legacy,
   COUNT(*) FILTER(WHERE w.id IS NOT NULL AND x.status IN ('已退回','待核对')) pending,
   COUNT(*) FILTER(WHERE w.id IS NOT NULL AND x.status='已核对') reviewed,
   COALESCE(SUM(CASE WHEN x.status='已核对' THEN w.total ELSE 0 END),0) cents,
   t.cents posted,t.batchId
   FROM extensions x JOIN employees e ON x.employeeId=e.id LEFT JOIN piece_work w ON w.id=x.id
   LEFT JOIN piece_postings t ON t.workerId=e.id AND t.month=?
   WHERE x.app='piece' AND x.due>=? AND x.due<? AND x.status NOT IN ('已作废','已结算')
   GROUP BY e.id ORDER BY e.code`,
    month,
    first,
    next,
  )
  const rows = raw.map((row) => {
    const old = context?.oldById.get(row.id)
    const block =
      row.posted != null
        ? !old
          ? '已导入工资草稿'
          : old.status === '已作废'
            ? '原工资单已作废，不重复导入'
            : linkedAmount(old.components) !== row.posted
              ? '导入后金额已变化，请核对'
              : '已导入 · 工资单' + old.status
        : locked
          ? '月份已锁定'
          : !row.records
            ? '原台账仅供核对'
            : row.pending
              ? '仍有待核对或退回报工'
              : !row.reviewed || !row.cents
                ? '没有正金额的已核对报工'
                : row.cents > 1e11
                  ? '本月金额超出上限'
                  : !valid.has(row.id)
                    ? '不在有效计薪期间'
                    : context.protection(old) ||
                      (linkedAmount(old?.components) != null ? '已有计件工资项目，请逐项核实' : '')
    return { ...row, block }
  })
  return { month, locked, rows }
}
function payrollBatch(db, user, body, hooks, session, commit) {
  const { month, employeeIds } = body
  monthBounds(month)
  ensure(
    Array.isArray(employeeIds) &&
      employeeIds.length &&
      employeeIds.length <= 500 &&
      employeeIds.every((x) => typeof x === 'string' && x.length <= 80) &&
      new Set(employeeIds).size === employeeIds.length,
    '请勾选 1 至 500 位不同员工',
  )
  const ids = [...employeeIds].sort()
  if (commit) {
    ensure(body.acknowledge === true && body.confirmPiece === true, '请确认工单明细及写入金额')
    const token = term(body.token, 80)
    const used = db.byId('pay_imports', token)
    if (used) {
      const workers = db
        .all('SELECT workerId FROM piece_postings WHERE batchId=?', token)
        .map((x) => x.workerId)
        .sort()
      check(
        used.month === month &&
          used.actorId === user.employeeId &&
          used.username === user.username &&
          used.reason === term(body.reason, 240) &&
          JSON.stringify(ids) === JSON.stringify(workers),
        '批次内容不一致，请重新核对',
      )
      return { id: token, month, summary: hooks.receiptSummary(used.summary), replayed: true }
    }
  }
  assertMonthOpen(db, month)
  const byId = new Map(candidates(db, user, month, hooks).rows.map((x) => [x.id, x]))
  const sheet = [['工号', '工资月份', component]]
  for (const id of ids) {
    const e = byId.get(id)
    check(e && !e.block, e?.block || '未找到全部待入薪员工，请重新选择')
    sheet.push([e.code, month, String(yuan(e.cents))])
  }
  const [from, to] = monthBounds(month)
  const raw = db.all(
    `SELECT x.*,w.total,w.reference,o.unit,w.rejected FROM extensions x JOIN piece_work w ON w.id=x.id
   JOIN piece_operations o ON o.id=w.operationId
   WHERE x.app='piece' AND x.status='已核对' AND x.employeeId IN (SELECT value FROM json_each(?)) AND x.due>=? AND x.due<? ORDER BY x.employeeId,x.due,x.rowid`,
    JSON.stringify(ids),
    from,
    to,
  )
  const groups = new Map(ids.map((id) => [id, []]))
  for (const { id, employeeId, version, total } of raw) groups.get(employeeId).push({ id, version, total })
  const proof = fingerprint({ session, kind: 'piecework', orders: [...groups] })
  const input = { month, sheet, token: body.token, acknowledge: body.acknowledge, reason: body.reason }
  const engine = { ...hooks, piecework: true }
  if (!commit) {
    const view = hooks.preview(db, user, input, engine, proof)
    const lines = raw.slice(0, 100).map((r) => {
      const { price, units } = JSON.parse(r.payload)
      return {
        code: byId.get(r.employeeId).code,
        title: r.title,
        reference: r.reference,
        due: r.due,
        units,
        price,
        unit: r.unit,
        rejected: r.rejected,
        total: r.total,
      }
    })
    view.results.forEach((r, i) => {
      r.employeeId = ids[i]
      r.orderCount = groups.get(ids[i]).length
    })
    return { ...view, month, lines, count: raw.length, amount: raw.reduce((n, v) => n + v.total, 0) }
  }
  const receipt = hooks.commit(db, user, input, engine, proof)
  check(receipt.summary.count === ids.length, '写入人员数不一致，请重新核对')
  for (const workerId of ids) {
    const slip = db.one(
      "SELECT p.id,m.components FROM payroll p JOIN pay_meta m ON p.id=m.id WHERE p.employeeId=? AND p.month=? AND p.status='草稿'",
      workerId,
      month,
    )
    const cents = byId.get(workerId).cents
    check(slip && linkedAmount(slip.components) === cents, '写入金额不一致，已撤销整批提交')
    db.put('piece_postings', {
      id: randomUUID(),
      workerId,
      month,
      slipId: slip.id,
      batchId: receipt.id,
      createdAt: now(),
      actor: user.name,
      cents,
      records: JSON.stringify(groups.get(workerId)),
    })
  }
  for (const current of raw) {
    const { unit, total, reference, rejected, ...old } = current
    const work = db.byId('piece_work', old.id)
    saveProjection(
      db,
      user,
      old,
      { ...old, status: '已入薪' },
      JSON.parse(old.payload),
      '已写入工资草稿',
      '仅表示已写入草稿，不代表已经发放',
      { ...work, unit },
      work,
    )
  }
  db.log(user.username, '批量写入报工工资', receipt.id + ' · ' + ids.length + ' 人 · ' + raw.length + ' 单')
  return receipt
}
export function mountPiecePayroll(app, db, auth, hooks) {
  const path = '/api/piecework/pay'
  app.get(path, auth, (req, res) => {
    allow(req.user.role === 'admin')
    res.json(candidates(db, req.user, req.query.month, hooks))
  })
  for (const action of ['preview', 'commit'])
    app.post(path + '/' + action, auth, (req, res) => {
      allow(req.user.role === 'admin')
      res.json(
        db.transaction(() => payrollBatch(db, req.user, req.body, hooks, req.token, action === 'commit')),
      )
    })
}

// Demo rows exist only in explicitly marked demo stores, never a new enterprise.
function demoOperations(db) {
  if (
    !db.demo ||
    db.one('SELECT demo FROM meta')?.demo !== 1 ||
    db.one('SELECT 1 FROM piece_operations LIMIT 1')
  )
    return
  const project = '示例 · 成品包装'
  const effective = today().slice(0, 7) + '-01'
  if (db.one('SELECT 1 FROM month_closures WHERE month=? AND locked=1', effective.slice(0, 7))) return
  for (const [process, unit, cents] of [
    ['成品装箱', '箱', 350],
    ['包装巡检', '小时', 2800],
  ]) {
    const opKey = JSON.stringify([canonical(project), canonical(process), ''])
    const row = { id: randomUUID(), version: 1, project, process, unit, departmentId: '', opKey, archived: 0 }
    db.put('piece_operations', row)
    db.put('piece_rates', {
      id: randomUUID(),
      operationId: row.id,
      effective,
      cents,
      actor: '演示初始化',
      reason: '仅供演示',
      createdAt: now(),
    })
  }
}
function exportRows(db, user, q) {
  const data = list(db, user, q, true)
  const rows = data.items.map((x) => [
    x.code,
    x.name,
    x.department,
    x.due,
    x.reference || '',
    x.project || '',
    x.process || x.title,
    x.unit,
    x.quantity,
    x.rejected || 0,
    x.units,
    yuan(x.cents),
    yuan(x.total),
    x.status,
    x.legacy ? '旧台账' : '工序报工',
    x.id,
    x.version,
  ])
  db.log(user.username, '导出计件记录', rows.length + ' 条 · ' + (q.month || '全部月份'))
  return { rows }
}
function batchApprove(db, user, b) {
  allow(user.role !== 'staff')
  const items = b.items
  ensure(
    Array.isArray(items) &&
      items.length > 0 &&
      items.length <= 15 &&
      new Set(items.map((row) => row?.id)).size === items.length,
    '请在当前页选择 1 至 15 张不同报工单',
  )
  ensure(b.acknowledge === true, '请逐单确认核对结果')
  const comment = required(b.comment, '核对说明', 360)
  for (const row of items) {
    const { raw, work, employee } = read(db, user, row?.id)
    check(
      work &&
        work.rejected === 0 &&
        raw.version === 1 &&
        row.version === 1 &&
        raw.status === '待核对' &&
        row.workerVersion === employee.version &&
        work.total > 0,
      '报工或档案已变化，或含不合格、退回、零金额工单，须重新逐单核对',
    )
    decide(db, user, {
      id: raw.id,
      version: raw.version,
      action: 'approve',
      comment: '批量核对 · ' + comment,
    })
  }
  db.log(user.username, '批量核对报工', items.length + ' 单')
  return { count: items.length }
}
