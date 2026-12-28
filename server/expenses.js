import { randomUUID, createHash } from 'node:crypto'
import { ensure, now, day } from './db.js'
import { scheduledExit } from './employment.js'
import { appEvent } from './appQuery.js'
import { notice } from './flows.js'
import { pageBounds, term } from './access.js'
import {
  amount,
  cents,
  normalizeRef,
  proofs,
  categories,
  methods,
  statuses,
  maxTotal,
  maxLines,
} from '../shared/expenses.js'

export function expenseSchema(db, exec) {
  exec(`CREATE TABLE IF NOT EXISTS expense_reports(
 serial INTEGER PRIMARY KEY AUTOINCREMENT,id TEXT UNIQUE NOT NULL REFERENCES extensions(id),
 employeeId TEXT NOT NULL REFERENCES employees(id),submitted TEXT NOT NULL,total INTEGER NOT NULL CHECK(total>=0),
 reviewBy TEXT NOT NULL DEFAULT '',reviewAt TEXT NOT NULL DEFAULT '',itemized INTEGER NOT NULL DEFAULT 0);
 CREATE TABLE IF NOT EXISTS expense_lines(
 reportId TEXT NOT NULL REFERENCES expense_reports(id),line INTEGER NOT NULL,
 category TEXT NOT NULL,spent TEXT NOT NULL,cents INTEGER NOT NULL CHECK(cents>0),
 proof TEXT NOT NULL,receipt TEXT NOT NULL,reserved TEXT UNIQUE,note TEXT NOT NULL,
 PRIMARY KEY(reportId,line));
 CREATE TABLE IF NOT EXISTS expense_events(
 id TEXT PRIMARY KEY,reportId TEXT NOT NULL REFERENCES expense_reports(id),version INTEGER NOT NULL,action TEXT NOT NULL,
 actorId TEXT NOT NULL REFERENCES employees(id),actor TEXT NOT NULL,createdAt TEXT NOT NULL,note TEXT NOT NULL,
 before TEXT,after TEXT NOT NULL,UNIQUE(reportId,version));
 CREATE TABLE IF NOT EXISTS expense_payments(
 id TEXT PRIMARY KEY,reportId TEXT NOT NULL REFERENCES expense_reports(id),version INTEGER NOT NULL,
 reference TEXT NOT NULL,refKey TEXT UNIQUE NOT NULL,method TEXT NOT NULL,paidOn TEXT NOT NULL,
 cents INTEGER NOT NULL CHECK(cents>0),actorId TEXT NOT NULL REFERENCES employees(id),actor TEXT NOT NULL,
 correction INTEGER NOT NULL CHECK(correction IN (0,1)),createdAt TEXT NOT NULL,reason TEXT NOT NULL,
 UNIQUE(reportId,version));
 CREATE UNIQUE INDEX IF NOT EXISTS expense_paid_once ON expense_payments(reportId) WHERE correction=0;
 CREATE TABLE IF NOT EXISTS expense_exports(
 id TEXT PRIMARY KEY,actorId TEXT NOT NULL REFERENCES employees(id),createdAt TEXT NOT NULL,
 reportCount INTEGER NOT NULL,lineCount INTEGER NOT NULL,versions TEXT NOT NULL,digest TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS expense_claim_owner ON expense_reports(employeeId,id);
 CREATE INDEX IF NOT EXISTS expense_claim_date ON expense_reports(submitted,employeeId);
 CREATE INDEX IF NOT EXISTS expense_payment_date ON expense_payments(paidOn,reportId);
 CREATE INDEX IF NOT EXISTS expense_by_category ON expense_lines(category,reportId);
 `)
  for (const table of ['expense_events', 'expense_payments', 'expense_exports']) {
    const alternate = table === 'expense_exports' ? '' : ' OR (reportId=NEW.reportId AND version=NEW.version)'
    const pay =
      table === 'expense_payments'
        ? ' OR refKey=NEW.refKey OR (NEW.correction=0 AND correction=0 AND reportId=NEW.reportId)'
        : ''
    exec(`CREATE TRIGGER IF NOT EXISTS keep_${table}_u BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT,'报销历史不可修改'); END;
   CREATE TRIGGER IF NOT EXISTS keep_${table}_d BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT,'报销历史不可删除'); END;
   CREATE TRIGGER IF NOT EXISTS keep_${table}_i BEFORE INSERT ON ${table} WHEN EXISTS(SELECT 1 FROM ${table} WHERE id=NEW.id${alternate}${pay}) BEGIN SELECT RAISE(ABORT,'报销历史不可替换'); END;`)
  }
}
const allow = (x) => ensure(x, '无权处理此报销单', 403)
const check = (x, message) => ensure(x, message, 409)
const today = () => now().slice(0, 10)
const names = ['id', 'version']
function keys(b, allowed) {
  ensure(
    b && typeof b === 'object' && !Array.isArray(b) && Object.keys(b).every((k) => allowed.includes(k)),
    '含有不支持的字段，请重新打开核对',
  )
}
function text(v, label, max = 500, optional = false) {
  ensure(
    typeof v === 'string' && v.length <= max && (optional || v.trim()) && !v.includes('\0'),
    '请填写' + label + '（最多 ' + max + ' 字）',
  )
  return v.trim()
}
function date(x) {
  ensure(
    typeof x === 'string' &&
      /^20\d\d-\d\d-\d\d$/.test(x) &&
      Number.isFinite(Date.parse(x)) &&
      day(x, 0) === x,
    '请填写有效日期',
  )
  return x
}
function reference(s, label) {
  const v = text(s, label, 80)
  ensure(normalizeRef(v) && !/[\n\r\t]/.test(v), label + '仅支持 4 至 64 位汉字、字母或数字，可含常用分隔符')
  return v
}
const joins = ` FROM extensions x JOIN employees e ON e.id=x.employeeId
 LEFT JOIN expense_reports f ON f.id=x.id
 LEFT JOIN expense_payments p ON p.reportId=x.id AND p.version=(SELECT MAX(version) FROM expense_payments WHERE reportId=x.id)
 WHERE x.app='cost'`
const total = "COALESCE(f.total,CAST(round(json_extract(x.payload,'$.amount')*100) AS INTEGER),0)"
const select = `SELECT x.id,x.employeeId,x.version,x.status,x.title,x.updated,x.due,e.name,e.code,e.department,e.status employeeStatus,
 f.serial,f.submitted,f.reviewAt,f.reviewBy,COALESCE(f.itemized,0) itemized,${total} total,
 json_extract(x.payload,'$.reply') reply,json_extract(x.payload,'$.detail') detail,
 p.paidOn,p.method,(SELECT actor FROM expense_payments paid WHERE paid.reportId=x.id AND paid.correction=0) payer,p.reference`
const no = (r) => (r.serial ? 'BX' + String(r.serial).padStart(8, '0') : '旧版-' + r.id.slice(0, 8))
const publicRow = (r, admin) => {
  const { reference, ...fields } = r
  return { ...fields, number: no(r), ...(admin && reference ? { reference } : {}) }
}
function lines(db, id) {
  return db.all(
    'SELECT line,category,spent,cents,proof,receipt,note FROM expense_lines WHERE reportId=? ORDER BY line',
    id,
  )
}
function get(db, user, id) {
  const r = db.one(select + joins + ' AND x.id=?', text(id, '单据编号', 80))
  allow(r && (user.role === 'admin' || r.employeeId === user.employeeId))
  return r
}
function current(db, user, b) {
  const r = get(db, user, b.id)
  check(r.version === b.version, '报销单已变化，请关闭后刷新')
  return r
}
function detail(db, user, id) {
  const r = get(db, user, id),
    admin = user.role === 'admin'
  const events = db
    .all(
      'SELECT version,action,actor,createdAt,note,before,after FROM expense_events WHERE reportId=? ORDER BY version DESC',
      id,
    )
    .map((ev) => ({ ...ev, before: JSON.parse(ev.before), after: JSON.parse(ev.after) }))
  const payments = admin
    ? db.all(
        'SELECT version,reference,method,paidOn,cents,actor,correction,createdAt,reason FROM expense_payments WHERE reportId=? ORDER BY version DESC',
        id,
      )
    : []
  // Same employee, date and amount is a clue for a human reviewer, never a rejection.
  const matches =
    r.itemized && ['待核实', '待支付'].includes(r.status)
      ? db
          .all(
            `SELECT l.line, o.line otherLine,f.serial,o.spent,o.cents
     FROM expense_reports f JOIN expense_lines o ON o.reportId=f.id
     JOIN expense_lines l ON l.reportId=? AND l.spent=o.spent AND l.cents=o.cents
     WHERE f.employeeId=? AND o.reserved IS NOT NULL
       AND (o.reportId<>l.reportId OR o.line<l.line)
     ORDER BY l.line, f.serial DESC, o.line LIMIT 6`,
            r.id,
            r.employeeId,
          )
          .map(({ serial, ...x }) => ({ ...x, number: no({ serial }) }))
      : []
  return { row: publicRow(r, admin), items: lines(db, id), events, payments, matches }
}
function lookup(db, user, b) {
  keys(b, ['kind', 'reference'])
  ensure(['凭证号', '支付流水号'].includes(b.kind), '请选择查找类型')
  const byPayment = b.kind === '支付流水号'
  allow(!byPayment || user.role === 'admin')
  const key = normalizeRef(reference(b.reference, b.kind))
  const match = byPayment
    ? db.one('SELECT reportId FROM expense_payments WHERE refKey=?', key)
    : db.one('SELECT reportId FROM expense_lines WHERE reserved=?', key)
  const row = match && db.one(select + joins + ' AND x.id=?', match.reportId)
  if (!row || (user.role !== 'admin' && row.employeeId !== user.employeeId)) return { found: false }
  return {
    found: true,
    id: row.id,
    version: row.version,
    historical: byPayment && normalizeRef(row.reference) !== key,
  }
}
function admins(db, owner) {
  return db.all(
    `SELECT a.employeeId FROM accounts a JOIN employees e ON e.id=a.employeeId WHERE a.role='admin'
 AND a.disabled=0 AND e.id<>? AND e.status<>'离职' AND e.hireDate<=?`,
    owner,
    today(),
  )
}
function copy(r, items) {
  if (!r) return null
  const { status, version, title, total, detail, reply, due } = r
  return { status, version, title, total, detail, reply, due, items }
}
function commit(db, user, old, r, action, note = '', items = null) {
  const stamp = now(),
    id = r.id
  const before = old ? copy(old, lines(db, id)) : null
  const { employeeId, title, due, status } = r
  const version = (old?.version || 0) + 1
  const payload = JSON.stringify({ detail: r.detail || '', amount: r.total / 100, reply: r.reply || '' })
  db.put('extensions', { id, app: 'cost', employeeId, title, due, status, payload, version, updated: stamp })
  const submitted = items ? stamp : r.submitted || ''
  if (old?.serial) {
    db.run(
      'UPDATE expense_reports SET submitted=?,total=?,itemized=?,reviewBy=?,reviewAt=? WHERE id=? AND employeeId=?',
      submitted,
      r.total,
      items ? 1 : r.itemized || 0,
      r.reviewBy || '',
      r.reviewAt || '',
      id,
      employeeId,
    )
  } else {
    db.run(
      'INSERT INTO expense_reports(id,employeeId,submitted,total,itemized,reviewBy,reviewAt) VALUES(?,?,?,?,?,?,?)',
      id,
      employeeId,
      submitted,
      r.total,
      items ? 1 : 0,
      r.reviewBy || '',
      r.reviewAt || '',
    )
  }
  if (items) {
    db.run('DELETE FROM expense_lines WHERE reportId=?', id)
    for (const [i, x] of items.entries()) {
      db.run(
        'INSERT INTO expense_lines(reportId,line,category,spent,cents,proof,receipt,reserved,note) VALUES(?,?,?,?,?,?,?,?,?)',
        id,
        i + 1,
        x.category,
        x.spent,
        x.cents,
        x.proof,
        x.receipt,
        normalizeRef(x.receipt),
        x.note,
      )
    }
  } else if (['已退回', '已撤回'].includes(status)) {
    db.run('UPDATE expense_lines SET reserved=NULL WHERE reportId=?', id)
  }
  const row = get(db, user, id)
  db.run(
    'INSERT INTO expense_events(id,reportId,version,action,actorId,actor,createdAt,note,before,after) VALUES(?,?,?,?,?,?,?,?,?,?)',
    randomUUID(),
    id,
    version,
    action,
    user.employeeId,
    user.name,
    stamp,
    note,
    JSON.stringify(before),
    JSON.stringify(copy(row, lines(db, id))),
  )
  appEvent(db, user, 'cost', id, version, action, [old ? old.status + ' → ' + status : status])
  db.log(user.username, action + ' · 费用报销', no(row) + ' · v' + version)
  if (user.employeeId !== employeeId)
    notice(
      db,
      employeeId,
      'record',
      id,
      '费用报销 · ' + action,
      no(row) + ' · ' + status + '，请查看处理记录。',
    )
  else if (status === '待核实')
    for (const x of admins(db, employeeId))
      notice(db, x.employeeId, 'record', id, '收到费用报销', no(row) + ' · 请核对原始凭证。')
  return { ok: true, id, number: no(row), version, status, total: row.total }
}
function parseLines(db, items, employee) {
  ensure(
    Array.isArray(items) && items.length >= 1 && items.length <= maxLines,
    '请填写 1 至 ' + maxLines + ' 项费用',
  )
  const seen = new Set()
  return items.map((item, i) => {
    keys(item, ['category', 'spent', 'amount', 'proof', 'receipt', 'note'])
    const { category, proof } = item,
      prefix = '第 ' + (i + 1) + ' 项'
    ensure(categories.includes(category) && proofs.includes(proof), prefix + '请选择类别和凭证类型')
    const spent = date(item.spent)
    ensure(spent <= today() && spent >= employee.hireDate, prefix + '发生日期须在入职日至今天之间')
    const value = typeof item.amount === 'string' ? cents(item.amount) : null
    ensure(value !== null, prefix + '请填写大于零、精确到分的金额')
    const receipt = reference(item.receipt, prefix + '凭证号'),
      key = normalizeRef(receipt)
    ensure(!seen.has(key), prefix + '与本单其他凭证号重复')
    seen.add(key)
    check(
      !db.one('SELECT 1 FROM expense_lines WHERE reserved=?', key),
      prefix + '凭证号已被使用，请核实后再提交',
    )
    const note = text(item.note ?? '', prefix + '费用说明', 300, proof !== '内部凭证' && category !== '其他')
    return { category, spent, cents: value, proof, receipt, note }
  })
}
function submit(db, user, b) {
  keys(b, [...names, 'title', 'detail', 'items'])
  const old = b.id ? current(db, user, b) : null
  if (old) {
    allow(old.employeeId === user.employeeId)
    check(
      ['已退回', '已撤回'].includes(old.status) || (!old.itemized && old.status === '待核实'),
      '仅退回或撤回的申请可重新填写',
    )
  } else ensure(b.id == null && b.version == null, '请核对单据编号')
  const employee = db.byId('employees', user.employeeId)
  check(admins(db, employee.id).length, '没有其他在职管理员可复核，请先配置处理人')
  const items = parseLines(db, b.items, employee)
  const total = items.reduce((sum, x) => sum + x.cents, 0)
  ensure(total <= maxTotal, '申请金额超过单据上限')
  return commit(
    db,
    user,
    old,
    {
      id: old?.id || randomUUID(),
      employeeId: employee.id,
      title: text(b.title, '费用事由', 120),
      detail: text(b.detail ?? '', '补充说明', 2000, true),
      due: day(today(), 7),
      status: '待核实',
      total,
    },
    old ? '重新提交' : '提交报销',
    '',
    items,
  )
}
function returnReport(db, user, r, note) {
  allow(user.role === 'admin' && user.employeeId !== r.employeeId)
  check(['待核实', '待支付'].includes(r.status), '只允许退回待核实或待支付的报销')
  const reason = text(note, '退回原因')
  return commit(
    db,
    user,
    r,
    { ...r, status: '已退回', reply: reason, reviewBy: '', reviewAt: '' },
    '退回修改',
    reason,
  )
}
function processClaim(db, user, action, b) {
  if (action === 'submit') return submit(db, user, b)
  const r = current(db, user, b)
  if (action === 'withdraw') {
    keys(b, [...names, 'note'])
    allow(user.employeeId === r.employeeId)
    check(r.status === '待核实', '仅待核实的申请允许本人撤回')
    const note = text(b.note ?? '', '撤回说明', 500, true)
    return commit(db, user, r, { ...r, status: '已撤回', reply: '' }, '撤回申请', note)
  }
  allow(user.role === 'admin' && user.employeeId !== r.employeeId)
  if (action === 'return') {
    keys(b, [...names, 'note'])
    return returnReport(db, user, r, b.note)
  }
  check(r.itemized, '旧记录未核对凭证，请退回申请人补齐明细')
  if (action === 'reopen') {
    keys(b, [...names, 'note'])
    check(r.status === '待支付', '只允许在登记支付前撤销复核')
    const note = text(b.note, '撤销复核原因')
    return commit(
      db,
      user,
      r,
      { ...r, status: '待核实', reviewBy: '', reviewAt: '', reply: note },
      '撤销复核',
      note,
    )
  }
  const items = lines(db, r.id)
  check(items.length && items.reduce((n, x) => n + x.cents, 0) === r.total, '报销明细与总额不一致')
  ensure(b.confirmed === true, '请先核实并确认')
  if (action==='approve'||action==='pay') {
    const employee=db.byId('employees',r.employeeId)
    const last=employee.exitDate||scheduledExit(db,employee.id)||today()
    check(items.every(x=>x.spent>=employee.hireDate&&x.spent<=last),'明细发生日期超出任职区间，请先核对员工档案和费用日期')
  }
  if (action === 'approve') {
    keys(b, [...names, 'note', 'confirmed'])
    check(r.status === '待核实', '当前状态不能复核')
    const note = text(b.note ?? '', '复核意见', 500, true)
    return commit(
      db,
      user,
      r,
      { ...r, status: '待支付', reviewBy: user.name, reviewAt: now(), reply: note },
      '复核通过',
      note,
    )
  }
  const correction = action === 'correct'
  keys(b, [
    ...names,
    'confirmed',
    'reference',
    ...(correction ? ['original', 'reason'] : ['paidOn', 'amount', 'method']),
  ])
  check(
    correction ? r.status === '已支付' && r.reference : r.status === '待支付' && r.reviewAt && !r.reference,
    '当前状态不允许登记或更正支付',
  )
  let method = r.method,
    paidOn = r.paidOn,
    reason = ''
  if (correction) {
    check(b.original === r.reference, '当前流水号不匹配，请重新核对')
    reason = text(b.reason, '流水更正原因')
  } else {
    method = b.method
    ensure(methods.includes(method), '请选择实际支付方式')
    paidOn = date(b.paidOn)
    ensure(paidOn >= r.reviewAt.slice(0, 10) && paidOn <= today(), '支付日期须在复核通过日至今天之间')
    ensure(typeof b.amount === 'string' && cents(b.amount) === r.total, '实付金额应与已核准总额一致')
  }
  const ref = reference(b.reference, '支付流水或凭证号'),
    refKey = normalizeRef(ref)
  check(
    !db.one('SELECT 1 FROM expense_payments WHERE refKey=?', refKey),
    '此流水或凭证号已登记，请勿重复入账',
  )
  db.put('expense_payments', {
    id: randomUUID(),
    reportId: r.id,
    version: r.version + 1,
    reference: ref,
    refKey,
    method,
    paidOn,
    cents: r.total,
    actorId: user.employeeId,
    actor: user.name,
    correction: +correction,
    createdAt: now(),
    reason,
  })
  return commit(db, user, r, { ...r, status: '已支付' }, correction ? '更正支付流水' : '登记线下支付')
}
export function legacyExpense(db, user, b) {
  const employeeId = text(b.employeeId, '报销员工', 80)
  if (b.id) {
    allow(user.role === 'admin' && user.employeeId !== employeeId)
    const r = current(db, user, b)
    allow(r.employeeId === employeeId)
    check(!r.itemized && b.status === '已退回', '请在费用报销应用中办理，旧接口不能更改处理状态')
    return returnReport(db, user, r, b.reply)
  }
  allow(user.employeeId === employeeId || user.role === 'admin')
  const emp = db.byId('employees', employeeId)
  allow(emp && emp.status !== '离职')
  if (user.role === 'admin') check((!b.status || b.status === '待核实') && !b.reply, '旧接口只接受待核实申请')
  if (user.employeeId === employeeId) check(admins(db, employeeId).length, '没有其他在职管理员可复核')
  const total = cents(b.amount)
  ensure(total, '请填写精确到分的报销金额')
  return commit(
    db,
    user,
    null,
    {
      id: randomUUID(),
      employeeId,
      title: text(b.title, '费用事由', 120),
      due: date(b.due),
      status: '待核实',
      total,
      detail: text(b.detail ?? '', '费用说明', 2000, true),
      reply: '',
    },
    '登记旧版申请',
  )
}

function filters(user, q) {
  keys(q, [
    'page',
    'pageSize',
    'q',
    'status',
    'scope',
    'start',
    'end',
    'basis',
    'category',
    'employeeId',
    'due',
    'dept',
  ])
  const admin = user.role === 'admin',
    args = []
  let sql = joins
  function add(predicate, ...values) {
    sql += ' AND (' + predicate + ')'
    args.push(...values)
  }
  if (!admin || q.scope === '我的') add('x.employeeId=?', user.employeeId)
  if (q.scope === '经办') {
    allow(admin)
    add('x.employeeId<>?', user.employeeId)
  }
  ensure(!q.scope || ['我的', '经办'].includes(q.scope), '无效范围')
  if (q.employeeId) add('x.employeeId=?', term(q.employeeId, 80))
  if (q.dept) add('e.department=?', term(q.dept, 100))
  if (q.category) {
    ensure(categories.includes(q.category), '无效费用类别')
    add('EXISTS(SELECT 1 FROM expense_lines l WHERE l.reportId=x.id AND l.category=?)', q.category)
  }
  if (q.due) {
    ensure(['未完结', '已完结', '逾期', '本周'].includes(q.due), '跟进日期筛选无效')
    add(q.due === '已完结' ? "x.status NOT IN ('待核实','待支付')" : "x.status IN ('待核实','待支付')")
    if (q.due === '逾期') add('x.due<?', today())
    if (q.due === '本周') add('x.due BETWEEN ? AND ?', today(), day(today(), 6))
  }
  if (q.q) {
    const search = term(q.q, 100)
    add(
      "instr(lower(x.title||' '||e.name||' '||e.code||' '||CASE WHEN f.serial IS NULL THEN '旧版-'||substr(x.id,1,8) ELSE printf('BX%08d',f.serial) END),lower(?))>0",
      search,
    )
  }
  ensure(!q.basis || ['提交日', '支付日', '发生日'].includes(q.basis), '无效日期类型')
  if (q.start || q.end) {
    const start = q.start ? date(q.start) : '2000-01-01',
      end = q.end ? date(q.end) : '2099-12-31'
    ensure(start <= end, '结束日期早于开始日期')
    if (q.basis === '支付日') add('p.paidOn BETWEEN ? AND ?', start, end)
    else if (q.basis === '发生日')
      add(
        'EXISTS(SELECT 1 FROM expense_lines l WHERE l.reportId=x.id AND l.spent BETWEEN ? AND ?' +
          (q.category ? ' AND l.category=?' : '') +
          ')',
        start,
        end,
        ...(q.category ? [q.category] : []),
      )
    else add('substr(f.submitted,1,10) BETWEEN ? AND ?', start, end)
  }
  ensure(!q.status || statuses.includes(q.status), '无效状态')
  return { sql, args, admin }
}
function list(db, user, q, all = false) {
  let { sql, args, admin } = filters(user, q)
  const summary = db.all(
    'SELECT x.status,COUNT(*) n,SUM(' + total + ') cents' + sql + ' GROUP BY x.status',
    ...args,
  )
  const filtered = summary.filter((x) => !q.status || x.status === q.status)
  const count = filtered.reduce((n, x) => n + x.n, 0)
  if (all) ensure(count > 0 && count <= 500, '请将导出范围缩小到 1 至 500 份报销单')
  if (q.status) {
    sql += ' AND x.status=?'
    args.push(q.status)
  }
  const { page, offset, limit } = all ? { page: 1, offset: 0, limit: 500 } : pageBounds(q)
  const items = db
    .all(select + sql + ' ORDER BY x.updated DESC,x.rowid DESC LIMIT ? OFFSET ?', ...args, limit, offset)
    .map((r) => publicRow(r, admin))
  return { items, page, pageSize: limit, total: count, revision: db.revision(), summary }
}
function exportClaims(db, user, b) {
  allow(user.role === 'admin')
  keys(b, ['filters'])
  const { items } = list(db, user, b.filters, true)
  const id = randomUUID(),
    createdAt = now()
  const rows = []
  for (const x of items) {
    const parts = lines(db, x.id)
    if (!parts.length) parts.push(null)
    ensure(rows.length + parts.length <= 5000, '明细超过 5,000 条，请缩小导出范围')
    for (const item of parts) {
      rows.push([
        id,
        x.number,
        x.id,
        x.version,
        x.code,
        x.name,
        x.department,
        x.title,
        x.status,
        x.submitted || '',
        x.reviewBy || '',
        x.reviewAt || '',
        item?.line || '',
        item?.category || '旧版未分项',
        item?.spent || '',
        item?.proof || '',
        item?.receipt || '',
        item?.note || '',
        amount(item?.cents ?? x.total),
        x.paidOn || '',
        x.method || '',
        x.reference || '',
        x.payer || '',
      ])
    }
  }
  const versions = JSON.stringify(items.map((r) => [r.id, r.version]))
  const digest = createHash('sha256').update(JSON.stringify(rows)).digest('hex')
  db.put('expense_exports', {
    id,
    actorId: user.employeeId,
    createdAt,
    reportCount: items.length,
    lineCount: rows.length,
    versions,
    digest,
  })
  db.log(user.username, '导出费用报销明细', id + ' · ' + items.length + ' 份 · ' + rows.length + ' 行')
  return { id, count: items.length, rows, createdAt }
}
export function mountExpenses(app, db, auth) {
  app.get('/api/list/expenses', auth, (req, res) => res.json(list(db, req.user, req.query)))
  app.get('/api/expenses/detail', auth, (req, res) => res.json(detail(db, req.user, req.query.id)))
  app.post('/api/expenses/lookup', auth, (req, res) => res.json(lookup(db, req.user, req.body)))
  app.post('/api/expenses/export', auth, (req, res) =>
    res.json(db.transaction(() => exportClaims(db, req.user, req.body))),
  )
  for (const action of ['submit', 'withdraw', 'return', 'approve', 'reopen', 'pay', 'correct']) {
    app.post('/api/expenses/' + action, auth, (req, res) =>
      res.json(db.transaction(() => processClaim(db, req.user, action, req.body))),
    )
  }
}
