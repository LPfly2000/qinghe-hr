import { randomUUID, createHash } from 'node:crypto'
import { ensure, now, day } from './db.js'
import { monthBounds, term, visibleEmployee } from './access.js'
import { assertMonthOpen } from './migrations.js'
import { notice } from './flows.js'
import { appEvent } from './appQuery.js'
import { fen, yuan, payLabel } from '../shared/pay.js'

import { plannedExits } from './employment.js'
import {
  normalize,
  normalizeRates,
  calculateBenefit,
  billing,
  memberActions,
  billActions,
  rateFor,
} from '../shared/benefits.js'

export function benefitSchema(db, exec) {
  exec(`
 CREATE TABLE IF NOT EXISTS benefit_plans(
   id TEXT PRIMARY KEY,name TEXT NOT NULL,planKey TEXT NOT NULL UNIQUE,location TEXT NOT NULL,
   archived INTEGER NOT NULL DEFAULT 0,version INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS benefit_rates(
   id TEXT PRIMARY KEY,planId TEXT NOT NULL REFERENCES benefit_plans(id),effective TEXT NOT NULL,
   items TEXT NOT NULL,actor TEXT NOT NULL,createdAt TEXT NOT NULL,reason TEXT NOT NULL,
   UNIQUE(planId,effective));
 CREATE TABLE IF NOT EXISTS benefit_members(
   id TEXT PRIMARY KEY,employeeId TEXT NOT NULL REFERENCES employees(id),month TEXT NOT NULL,kind TEXT NOT NULL,
   planId TEXT REFERENCES benefit_plans(id),socialBase INTEGER NOT NULL,fundBase INTEGER NOT NULL,
   actor TEXT NOT NULL,createdAt TEXT NOT NULL,reason TEXT NOT NULL,batchId TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS benefit_members_lookup ON benefit_members(employeeId,month);
 CREATE TABLE IF NOT EXISTS benefit_bills(
   id TEXT PRIMARY KEY,employeeId TEXT NOT NULL REFERENCES employees(id),month TEXT NOT NULL,planId TEXT NOT NULL REFERENCES benefit_plans(id),
   memberId TEXT NOT NULL REFERENCES benefit_members(id),rateId TEXT NOT NULL REFERENCES benefit_rates(id),items TEXT NOT NULL,
   own INTEGER NOT NULL,company INTEGER NOT NULL,status TEXT NOT NULL,version INTEGER NOT NULL,
   actor TEXT NOT NULL,updated TEXT NOT NULL,published TEXT,reason TEXT NOT NULL,batchId TEXT NOT NULL,
   UNIQUE(employeeId,month));
 CREATE INDEX IF NOT EXISTS benefit_bills_month ON benefit_bills(month,status);
 CREATE TABLE IF NOT EXISTS benefit_events(
   id TEXT PRIMARY KEY,target TEXT NOT NULL,employeeId TEXT,action TEXT NOT NULL,actorId TEXT NOT NULL,actor TEXT NOT NULL,
   createdAt TEXT NOT NULL,reason TEXT NOT NULL,before TEXT,after TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS benefit_events_target ON benefit_events(target,createdAt);
 CREATE INDEX IF NOT EXISTS benefit_events_worker ON benefit_events(employeeId,createdAt);
 CREATE TABLE IF NOT EXISTS benefit_reviews(
   id TEXT PRIMARY KEY,billId TEXT NOT NULL REFERENCES benefit_bills(id),comparison TEXT NOT NULL,
   outcome TEXT NOT NULL,note TEXT NOT NULL,actor TEXT NOT NULL,createdAt TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS benefit_reviews_bill ON benefit_reviews(billId);
 CREATE TABLE IF NOT EXISTS benefit_checks(
   id TEXT PRIMARY KEY,actorId TEXT NOT NULL,signature TEXT NOT NULL,expires INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS benefit_batches(
   id TEXT PRIMARY KEY,actorId TEXT NOT NULL,actor TEXT NOT NULL,month TEXT NOT NULL,action TEXT NOT NULL,
   reason TEXT NOT NULL,createdAt TEXT NOT NULL,signature TEXT NOT NULL,summary TEXT NOT NULL);
 `)
  for (const table of [
    'benefit_rates',
    'benefit_members',
    'benefit_events',
    'benefit_reviews',
    'benefit_batches',
  ]) {
    const extra = table === 'benefit_rates' ? 'OR (planId=NEW.planId AND effective=NEW.effective)' : ''
    exec(`CREATE TRIGGER IF NOT EXISTS keep_${table}_u BEFORE UPDATE ON ${table}
       BEGIN SELECT RAISE(ABORT,'福利历史不可修改'); END;
     CREATE TRIGGER IF NOT EXISTS keep_${table}_d BEFORE DELETE ON ${table}
       BEGIN SELECT RAISE(ABORT,'福利历史不可删除'); END;
     CREATE TRIGGER IF NOT EXISTS keep_${table}_i BEFORE INSERT ON ${table}
       WHEN EXISTS(SELECT 1 FROM ${table} WHERE id=NEW.id ${extra})
       BEGIN SELECT RAISE(ABORT,'福利历史不可替换'); END;`)
  }
}
const admin = (u) => ensure(u.role === 'admin', '仅管理员可维护社保与福利', 403)
const check = (v, m = '记录已变化，请重新核对') => ensure(v, m, 409)
const required = (value, label, limit = 120) => {
  const v = term(value, limit)
  ensure(v, '请填写' + label)
  return v
}
const digest = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex')
function audit(db, user, target, action, reason, old, row, employeeId = null) {
  db.put('benefit_events', {
    id: randomUUID(),
    target,
    employeeId,
    action,
    reason,
    actorId: user.employeeId,
    actor: user.name,
    createdAt: now(),
    before: old ? JSON.stringify(old) : null,
    after: JSON.stringify(row),
  })
  db.log(user.username, '社保与福利 · ' + action, target)
}
export function legacyBenefit(db, user, r) {
  admin(user)
  check(r.appVersion === undefined || r.appVersion === 1, '福利应用已更新，请重新打开核对')
  const employee = visibleEmployee(db, user, r.employeeId)
  const old = r.id ? db.byId('extensions', term(r.id, 80)) : null
  if (r.id) {
    ensure(old?.app === 'benefit' && old.employeeId === employee.id, '记录不存在或不允许变更归属', 403)
    check(!db.byId('benefit_bills', old.id), '月度明细须在社保与福利中处理')
    check(r.version === old.version)
    assertMonthOpen(db, old.due)
  }
  const due = term(r.due, 10)
  ensure(
    /^20\d\d-\d\d-\d\d$/.test(due) && Number.isFinite(Date.parse(due)) && day(due, 0) === due,
    '请填写有效日期',
  )
  assertMonthOpen(db, due)
  const amount = yuan(fen(r.amount))
  ensure(amount <= 1e8, '金额不能超过 1 亿元')
  ensure(['待办理', '已办理', '已停止'].includes(r.status), '请检查办理状态')
  const row = {
    id: old?.id || randomUUID(),
    app: 'benefit',
    employeeId: employee.id,
    title: required(r.title, '福利项目'),
    due,
    status: r.status,
    payload: JSON.stringify({ amount, detail: term(r.detail, 2000) }),
    version: (old?.version || 0) + 1,
    updated: now(),
  }
  db.put('extensions', row)
  audit(db, user, row.id, old ? '修改旧台账' : '新增旧台账', '', old, row, employee.id)
  appEvent(db, user, 'benefit', row.id, row.version, old ? '修改旧台账' : '新增旧台账', ['状态', '金额'])
  if (employee.id !== user.employeeId)
    notice(db, employee.id, 'record', row.id, '社保与福利 · ' + r.status, '一条旧台账记录已更新')
  return { ok: true, id: row.id }
}
export function mountBenefits(app, db, auth) {
  for (const [path, fn] of Object.entries({
    board,
    published,
    item: details,
    history: enrollmentHistory,
    annual,
  })) {
    app.get('/api/benefits/' + path, auth, (req, res) => res.json(fn(db, req.user, req.query)))
  }
  for (const [path, fn] of Object.entries({ plan, preview, commit, export: exportBenefits })) {
    app.post('/api/benefits/' + path, auth, (req, res) => {
      admin(req.user)
      res.json({ ok: true, ...db.transaction(() => fn(db, req.user, req.body, req.token)) })
    })
  }
}

const parsed = (x) => x && { ...x, items: Array.isArray(x.items) ? x.items : JSON.parse(x.items) }
const amounts = (x) => x && { own: x.own, company: x.company }
const asMap = (rows, key = 'employeeId') => new Map(rows.map((r) => [r[key], r]))
function assertEffective(db, month) {
  assertMonthOpen(db, month)
  const later = db.one(
    'SELECT month FROM month_closures WHERE locked=1 AND month>? ORDER BY month LIMIT 1',
    month,
  )
  check(!later, '变更将影响后续已锁定月份 ' + later?.month + '，请改用更晚的生效月份')
}
function plan(db, u, b) {
  admin(u)
  const old = b.id ? db.byId('benefit_plans', term(b.id, 80)) : null
  if (b.id) check(old && old.version === b.version)
  const reason = required(b.reason, '方案说明', 300)
  if (b.action === 'archive') {
    check(old && typeof b.archived === 'boolean' && !!old.archived !== b.archived)
    const row = { ...old, archived: +b.archived, version: old.version + 1 }
    db.put('benefit_plans', row)
    audit(db, u, row.id, row.archived ? '停用方案' : '恢复方案', reason, old, row)
    return { id: row.id }
  }
  ensure((b.action === 'create' && !old) || (b.action === 'revise' && old), '请选择方案操作')
  const effective = b.effective
  monthBounds(effective)
  assertEffective(db, effective)
  const items = normalizeRates(b.items)
  let row
  if (!old) {
    const name = required(b.name, '方案名称', 50),
      location = term(b.location, 50)
    const planKey = normalize(name)
    check(
      !db.one('SELECT 1 FROM benefit_plans WHERE planKey=?', planKey),
      '同名方案已存在，请选择新增版本或恢复',
    )
    row = { id: randomUUID(), name, location, planKey, version: 1, archived: 0 }
  } else {
    check(!old.archived, '请先恢复方案')
    check(
      effective > db.one('SELECT MAX(effective) m FROM benefit_rates WHERE planId=?', old.id).m,
      '新版本须晚于最后一版的生效月份',
    )
    check(
      !db.one(
        "SELECT 1 FROM benefit_bills WHERE planId=? AND month>=? AND status='已公开'",
        old.id,
        effective,
      ),
      '生效期间已有公开账单，请选择更晚的月份',
    )
    row = { ...old, version: old.version + 1 }
  }
  const rate = {
    id: randomUUID(),
    planId: row.id,
    effective,
    items: JSON.stringify(items),
    actor: u.name,
    createdAt: now(),
    reason,
  }
  db.put('benefit_plans', row)
  db.put('benefit_rates', rate)
  audit(db, u, row.id, old ? '更新方案版本' : '新增方案', reason, old, { ...row, rate })
  return { id: row.id, version: row.version }
}
function getPlans(db) {
  const plans = db
    .all('SELECT id,name,location,archived,version FROM benefit_plans ORDER BY archived,name')
    .map((x) => ({ ...x, rates: [] }))
  const map = asMap(plans, 'id')
  for (const row of db.all('SELECT * FROM benefit_rates ORDER BY effective DESC'))
    map.get(row.planId).rates.push(parsed(row))
  return map
}
// Legacy snapshots included the payroll feedback counter. Verify an old
// snapshot against the recorded receipt transitions, without rewriting it.
function legacyReviewMatches(db, bill, pay, review, saved, lines) {
  if (
    saved.schema ||
    saved.payStatus !== (pay?.status || '') ||
    JSON.stringify(saved.lines) !== JSON.stringify(lines)
  )
    return false
  const same = (rev) => saved.key === digest([bill.id, bill.version, pay?.id, pay?.version, rev, lines])
  if (same(pay?.revision)) return true
  if (!pay?.revision) return false
  const changes = db.one(
    `SELECT COUNT(*) n FROM pay_events WHERE slipId=? AND createdAt>=?
  AND action IN ('本人确认工资单','反馈工资疑问','答复工资疑问')`,
    pay.id,
    review.createdAt,
  ).n
  for (let n = 1; n <= changes && n <= pay.revision; n++) {
    const previous = pay.revision - n
    // Seeded or pre-metadata slips initially had no pay_meta row.
    if (same(previous) || (!previous && same(null))) return true
  }
  return false
}
function compare(db, bill, pay, review) {
  if (!bill || bill.status === '已取消') return null
  const components = JSON.parse(pay?.components || '[]')
  const lines = []
  for (const [kind, label] of [
    ['社保', '社保个人部分'],
    ['公积金', '个人公积金'],
  ]) {
    const items = bill.items.filter((x) => x.kind === kind)
    const parts = components.filter((x) => payLabel(x.label) === label)
    if (!items.length && !parts.length) continue
    const own = items.length ? items.reduce((n, x) => n + x.own, 0) : null
    const issue = parts.some(x=>x.side!=='minus')?'增减方向异常':parts.length>1?'重复扣项':''
    const deducted = parts.length ? parts.reduce((sum,x)=>sum+(x.side==='minus'?1:-1)*fen(x.amount),0) : null
    const delta = deducted != null && own != null ? deducted - own : null
    lines.push({ kind, label, own, deducted, delta, ...(issue?{issue}:{}) })
  }
  const status = lines.find(x=>x.issue)?.issue || (!lines.length
    ? '无对应项'
    : !pay
      ? '无有效工资单'
      : lines.some((x) => x.delta == null)
        ? '缺少分项'
        : lines.some((x) => x.delta)
          ? '金额不符'
          : '一致')
  const key = digest([bill.id, bill.version, pay?.id, pay?.status, lines])
  const saved = review && JSON.parse(review.comparison)
  const matches = saved && (saved.key === key || legacyReviewMatches(db, bill, pay, review, saved, lines))
  return {
    schema: 2,
    lines,
    key,
    status,
    payStatus: pay?.status || '',
    review: !review ? '未核对' : matches ? review.outcome : '需复核',
  }
}
function state(db, month) {
  const [from, to] = monthBounds(month)
  const prior = day(from, -1).slice(0, 7)
  const lock = db.one('SELECT locked,version FROM month_closures WHERE month=?', month)
  const plans = getPlans(db)
  const employees = db.all(
    'SELECT id,code,name,department,status,hireDate,exitDate,version FROM employees ORDER BY code',
  )
  const members = asMap(
    db.all(
      'SELECT * FROM benefit_members WHERE rowid IN (SELECT MAX(rowid) FROM benefit_members WHERE month<=? GROUP BY employeeId)',
      month,
    ),
  )
  const later = asMap(
    db.all('SELECT employeeId,MIN(month) m FROM benefit_members WHERE month>? GROUP BY employeeId', month),
  )
  const billed = asMap(
    db.all(
      "SELECT employeeId,MAX(month) m FROM benefit_bills WHERE status<>'已取消' AND month>=? GROUP BY employeeId",
      month,
    ),
  )
  const bills = asMap(db.all('SELECT * FROM benefit_bills WHERE month=?', month).map(parsed))
  const previous = asMap(
    db.all(
      "SELECT employeeId,version,own,company,status FROM benefit_bills WHERE month=? AND status<>'已取消'",
      prior,
    ),
  )
  const salaries = asMap(
    db.all(
      "SELECT p.id,p.employeeId,p.status,p.version,m.components,m.revision FROM payroll p LEFT JOIN pay_meta m ON m.id=p.id WHERE p.month=? AND p.status<>'已作废'",
      month,
    ),
  )
  const reviews = asMap(
    db.all(
      'SELECT * FROM benefit_reviews WHERE rowid IN (SELECT MAX(r.rowid) FROM benefit_reviews r JOIN benefit_bills b ON r.billId=b.id WHERE b.month=? GROUP BY r.billId)',
      month,
    ),
    'billId',
  )
  const exits = plannedExits(db)
  const data = new Map()
  for (const e of employees) {
    const member = members.get(e.id),
      bill = bills.get(e.id),
      prev = previous.get(e.id),
      pay = salaries.get(e.id)
    const review = reviews.get(bill?.id)
    const joined = !!member?.planId,
      plan = plans.get(member?.planId),
      rate = rateFor(plan, month)
    const due = exits.get(e.id)
    const exit = [e.exitDate, due].filter(Boolean).sort()[0]
    const eligible = e.hireDate < to && (!exit || exit >= from) && (e.status !== '离职' || !!e.exitDate)
    const active = bill && bill.status !== '已取消'
    const stale = !!active && (bill.memberId !== member?.id || bill.rateId !== rate?.id)
    const comparison = compare(db, bill, pay, review)
    const trend = active
      ? !prev
        ? '上月无账单'
        : prev.own !== bill.own || prev.company !== bill.company
          ? '核定额变化'
          : '合计持平'
      : prev
        ? '本月无账单'
        : ''
    const flags = []
    if (!eligible && joined) flags.push('任职期外仍在保')
    if (eligible && !joined && !member) flags.push('未增员')
    if (e.hireDate.startsWith(month)) flags.push('本月入职')
    if (exit?.startsWith(month)) flags.push('本月离职')
    if (plan?.archived) flags.push('方案已停用')
    if (later.has(e.id)) flags.push(later.get(e.id).m + ' 有后续变更')
    if (joined && !active) flags.push('尚未登记')
    if (stale) flags.push('须重算')
    const row = {
      id: e.id,
      code: e.code,
      name: e.name,
      department: e.department,
      eligible,
      membership: joined ? '在保' : member ? '已停保' : '未增员',
      planId: plan?.id,
      plan: plan?.name,
      socialBase: member?.socialBase,
      fundBase: member?.fundBase,
      effective: member?.month,
      billId: bill?.id,
      status: bill?.status || '未登记',
      stale,
      own: active ? bill.own : null,
      company: active ? bill.company : null,
      previous: amounts(prev),
      comparison,
      flags,
      trend,
      originalPlan: stale ? plans.get(bill.planId)?.name : undefined,
    }
    data.set(e.id, {
      row,
      e,
      member,
      plan,
      rate,
      bill,
      prev,
      pay,
      review,
      later: later.get(e.id)?.m,
      lastBill: billed.get(e.id)?.m,
    })
  }
  return { data, plans, month, prior, lock }
}
function board(db, u, q) {
  admin(u)
  const { data, plans, month, prior, lock } = state(db, q.month)
  const roster = [...data.values()].map((entry) => entry.row)
  return { month, prior, locked: !!lock?.locked, plans: [...plans.values()], roster }
}
function published(db, user, q) {
  const isAdmin = user.role === 'admin'
  const args = []
  const add = []
  if (!isAdmin) {
    args.push(user.employeeId)
    add.push('x.employeeId=?')
  }
  if (isAdmin) add.push('b.id IS NULL')
  if (q.month) {
    const [from, to] = monthBounds(q.month)
    add.push('x.due>=? AND x.due<?')
    args.push(from, to)
  }
  const rows = db.all(
    `SELECT x.id,x.title,x.employeeId,x.due,x.status,x.payload,x.version,e.name,e.code,b.status published
 FROM extensions x JOIN employees e ON e.id=x.employeeId LEFT JOIN benefit_bills b ON b.id=x.id
 WHERE x.app='benefit' AND (b.id IS NULL OR b.status='已公开') AND ` +
      add.join(' AND ') +
      ' ORDER BY x.due DESC,x.rowid DESC',
    ...args,
  )
  return { rows: rows.map(({ payload, ...x }) => ({ ...x, amount: JSON.parse(payload).amount })) }
}
function details(db, u, q) {
  const id = required(q.id, '明细编号', 80)
  const isAdmin = u.role === 'admin'
  const bill = parsed(db.byId('benefit_bills', id))
  if (!bill) {
    const r = db.byId('extensions', id)
    ensure(r?.app === 'benefit' && (isAdmin || r.employeeId === u.employeeId), '记录不可见', 404)
    const { payload, ...row } = r
    return { legacy: { ...row, ...JSON.parse(payload) } }
  }
  ensure(isAdmin || (bill.status === '已公开' && bill.employeeId === u.employeeId), '记录不可见', 404)
  const employee = db.one('SELECT name,code,department FROM employees WHERE id=?', bill.employeeId)
  const plan = db.byId('benefit_plans', bill.planId)
  const pub = {
    month: bill.month,
    own: bill.own,
    company: bill.company,
    published: bill.published,
    status: bill.status,
    items: bill.items.map(({ label, kind, own, company }) => ({ label, kind, own, company })),
  }
  if (!isAdmin) return { bill: pub }
  const member = db.byId('benefit_members', bill.memberId),
    rate = db.byId('benefit_rates', bill.rateId)
  const pay = db.one(
    "SELECT p.id,p.version,p.status,m.revision,m.components FROM payroll p LEFT JOIN pay_meta m ON m.id=p.id WHERE p.month=? AND p.employeeId=? AND p.status<>'已作废'",
    bill.month,
    bill.employeeId,
  )
  const reviews = db
    .all('SELECT * FROM benefit_reviews WHERE billId=? ORDER BY rowid DESC LIMIT 50', id)
    .map((v) => ({ ...v, comparison: JSON.parse(v.comparison) }))
  const history = db
    .all(
      'SELECT action,actor,createdAt,reason,before,after FROM benefit_events WHERE target=? ORDER BY rowid DESC LIMIT 100',
      id,
    )
    .map((x) => ({ ...x, before: parsed(JSON.parse(x.before)), after: parsed(JSON.parse(x.after)) }))
  return {
    bill,
    member,
    employee,
    plan: plan.name,
    effective: rate.effective,
    history,
    reviews,
    comparison: compare(
      db,
      bill,
      pay,
      db.one('SELECT * FROM benefit_reviews WHERE billId=? ORDER BY rowid DESC LIMIT 1', id),
    ),
  }
}
function enrollmentHistory(db, u, q) {
  admin(u)
  const e = visibleEmployee(db, u, q.employeeId)
  const rows = db.all(
    `SELECT m.kind,m.month,m.socialBase,m.fundBase,m.actor,m.createdAt,m.reason,p.name plan
 FROM benefit_members m LEFT JOIN benefit_plans p ON p.id=m.planId WHERE m.employeeId=? ORDER BY m.rowid DESC`,
    e.id,
  )
  return { rows }
}

function envelope(body) {
  const { employeeIds, month, action } = body
  monthBounds(month)
  ensure([...memberActions, ...billActions].includes(action), '请选择操作')
  ensure(
    Array.isArray(employeeIds) &&
      employeeIds.length &&
      employeeIds.length <= 500 &&
      new Set(employeeIds).size === employeeIds.length &&
      employeeIds.every((id) => typeof id === 'string' && id.length <= 80 && id.trim()),
    '请选择 1 至 500 位不同员工',
  )
  const inputs = body.inputs ?? []
  ensure(
    Array.isArray(inputs) &&
      inputs.length <= employeeIds.length &&
      inputs.every((x) => employeeIds.includes(x?.employeeId)) &&
      asMap(inputs).size === inputs.length,
    '填写人员重复或不在选择中',
  )
  return {
    action,
    month,
    employeeIds,
    inputs,
    planId: term(body.planId, 80),
    socialBase: body.socialBase ?? '',
    fundBase: body.fundBase ?? '',
    outcome: body.outcome ?? '',
  }
}
function itemPreview(db, input, context, x, override) {
  const { action, month } = input
  const { row, plan, member, bill, rate } = x
  const enrolling = memberActions.includes(action)
  const { comparison, previous } = row
  const out = {
    employeeId: row.id,
    name: row.name,
    code: row.code,
    department: row.department,
    before: enrolling
      ? { membership: row.membership, plan: row.plan, socialBase: row.socialBase, fundBase: row.fundBase }
      : bill && bill.status !== '已取消'
        ? amounts(bill)
        : null,
    previous,
    flags: row.flags.filter((f) => !['未增员', '尚未登记'].includes(f)),
  }
  if (enrolling) {
    check(!x.later, '已有后续变更，请从最后一个登记月份起办理')
    check(
      !x.lastBill || (action === '调整' && x.lastBill === month && bill?.status === '待公开'),
      '该月或后续已有有效账单，请先处理草稿或从下月办理',
    )
    check(action === '增员' ? !plan : !!plan, action === '增员' ? '该员工已在保' : '该员工尚未参保')
    if (action === '停保') return { ...out, membership: '已停保', planId: null, socialBase: 0, fundBase: 0 }
    check(row.eligible, '不在任职月份内')
    const target = context.plans.get(input.planId || plan?.id)
    check(target && !target.archived, '请选择启用的方案')
    const pricing = rateFor(target, month)
    check(pricing, '本月无生效的方案版本')
    const value = (key, label) => {
      const raw = override?.[key] ?? input[key]
      if (raw !== '') return fen(raw, label)
      if (plan) return member[key]
      const kind = key === 'socialBase' ? '社保' : '公积金'
      ensure(!pricing.items.some((x) => x.kind === kind && (x.ownRate || x.companyRate)), '请填写' + label)
      return 0
    }
    const socialBase = value('socialBase', '社保基数'),
      fundBase = value('fundBase', '公积金基数')
    check(
      member?.planId !== target.id || socialBase !== member.socialBase || fundBase !== member.fundBase,
      '方案及基数均未变化',
    )
    const estimate = calculateBenefit(pricing.items, socialBase, fundBase)
    if (!estimate.own && !estimate.company) out.flags.push('本月参考金额为零')
    return {
      ...out,
      membership: '在保',
      planId: target.id,
      plan: target.name,
      socialBase,
      fundBase,
      own: estimate.own,
      company: estimate.company,
    }
  }
  if (action === '撤销公开') {
    check(bill?.status === '已公开', '只有已公开的账单可撤销公开')
    // Out-of-term published mistakes must still have a recovery path.
    const projection = db.byId('extensions', bill.id)
    check(
      projection?.app === 'benefit' && projection.employeeId === bill.employeeId,
      '账单公开记录归属异常，请先核对',
    )
    return {
      ...out,
      plan: context.plans.get(bill.planId).name,
      items: bill.items,
      ...amounts(bill),
      comparison,
      projectionVersion: projection.version,
    }
  }
  if (action === '取消草稿') {
    check(bill?.status === '待公开', '仅能取消待公开的草稿')
    return { ...out, plan: row.plan }
  }
  if (action === '对账') {
    check(comparison && !row.stale, '需要有效且未过期的账单')
    ensure(['已核实', '待处理'].includes(input.outcome), '请选择核对结论')
    return { ...out, plan: row.plan, comparison, ...amounts(bill), warning: comparison.status !== '一致' }
  }
  check(row.eligible, '该月不在任职期内，请单独核实参保档案')
  check(plan && rate, '该月未参保或无有效方案')
  if (action === '公开') {
    check(bill?.status === '待公开', '只可公开未发布的草稿')
    check(!row.stale, '方案或基数已变化，请先重算')
    return {
      ...out,
      plan: plan.name,
      items: bill.items,
      ...amounts(bill),
      adjusted: bill.items.some((x) => x.adjusted),
    }
  }
  if (action === '登记') check(!bill || bill.status === '已取消', '本月已有明细，请勿重复登记')
  if (action === '重算') check(bill?.status === '待公开', '仅可重算待公开的草稿')
  if (action === '更正') check(bill?.status === '已公开', '仅可更正已公开的账单')
  // Preserve confirmed overrides when revisiting an existing sheet. A new
  // plan or enrollment intentionally requires a fresh confirmation.
  const useExisting = out.before && !row.stale
  const supplied = override?.items ?? []
  ensure(Array.isArray(supplied), '核定项目无效')
  const existing = useExisting
    ? new Map(
        bill.items.map((v) => [v.label, { label: v.label, own: yuan(v.own), company: yuan(v.company) }]),
      )
    : new Map()
  const overrides = supplied.map((x) => ({ ...existing.get(x?.label), ...x }))
  for (const x of existing.values()) if (!supplied.some((v) => v?.label === x.label)) overrides.push(x)
  const actual = calculateBenefit(rate.items, member.socialBase, member.fundBase, overrides)
  if (useExisting && digest(actual.items) === digest(bill.items)) out.unchanged = true
  if (!actual.own && !actual.company) out.flags.push('核定总额为零')
  return { ...out, plan: plan.name, ...actual }
}
function prepare(db, u, input, session) {
  const { month, action, employeeIds, inputs } = input
  assertMonthOpen(db, month)
  if (memberActions.includes(action)) assertEffective(db, month)
  const context = state(db, month)
  const changes = asMap(inputs)
  const proof = []
  const rows = employeeIds.map((id) => {
    const x = context.data.get(id)
    ensure(x, '员工不存在')
    proof.push([
      x.e.version,
      x.member?.id,
      x.bill?.version,
      x.prev,
      x.rate?.id,
      x.plan?.version,
      x.row.comparison?.key,
      x.review?.id,
      x.later,
      x.lastBill,
      x.row.eligible,
    ])
    try {
      return itemPreview(db, input, context, x, changes.get(id))
    } catch (e) {
      if (![400, 409].includes(e.status)) throw e
      // Keep the line editor available after an invalid manual override.
      let fallback
      if (billing.includes(action) && changes.has(id)) {
        try {
          fallback = itemPreview(db, input, context, x)
        } catch (reason) {
          if (![400, 409].includes(reason.status)) throw reason
        }
      }
      return {
        employeeId: id,
        code: x.row.code,
        name: x.row.name,
        department: x.row.department,
        error: e.message,
        items: fallback?.items,
      }
    }
  })
  const summary = {
    count: 0,
    errors: 0,
    unchanged: 0,
    own: 0,
    company: 0,
    adjusted: 0,
    warning: 0,
    previousOwn: 0,
    previousCompany: 0,
    comparable: 0,
    comparableOwn: 0,
    comparableCompany: 0,
  }
  for (const row of rows) {
    if (row.error) {
      summary.errors++
      continue
    }
    if (row.unchanged) {
      summary.unchanged++
      continue
    }
    summary.count++
    summary.own += row.own ?? 0
    summary.company += row.company ?? 0
    if (row.warning) summary.warning++
    if (row.adjusted) summary.adjusted++
    if (row.previous && row.own != null) {
      summary.comparable++
      summary.previousOwn += row.previous.own
      summary.previousCompany += row.previous.company
      summary.comparableOwn += row.own
      summary.comparableCompany += row.company
    }
  }
  const signature = digest([
    u.employeeId,
    session,
    input,
    rows,
    proof,
    context.lock,
    context.plans.get(input.planId)?.version,
  ])
  return { rows, summary, signature, context }
}
function preview(db, u, b, session) {
  const input = envelope(b)
  const { rows, summary, signature } = prepare(db, u, input, session)
  const result = { rows, summary }
  db.run('DELETE FROM benefit_checks WHERE expires<=?', Date.now())
  if (!summary.errors && summary.count) {
    const id = randomUUID(),
      expires = Date.now() + 600000
    db.run(
      'DELETE FROM benefit_checks WHERE actorId=? AND rowid NOT IN (SELECT rowid FROM benefit_checks WHERE actorId=? ORDER BY rowid DESC LIMIT 9)',
      u.employeeId,
      u.employeeId,
    )
    db.put('benefit_checks', { id, actorId: u.employeeId, signature, expires })
    Object.assign(result, { token: id, expires })
  }
  return result
}
function publish(db, u, bill) {
  const old = db.byId('extensions', bill.id)
  check(!old || (old.employeeId === bill.employeeId && old.app === 'benefit'), '原记录归属不一致')
  const row = {
    id: bill.id,
    app: 'benefit',
    employeeId: bill.employeeId,
    title: bill.month + ' 社保与福利明细',
    due: bill.month + '-01',
    status: '已办理',
    payload: JSON.stringify({
      amount: yuan(bill.own),
      detail: '金额为个人核定部分，点击明细可查个人和单位项目。本记录不代表实际扣款或缴纳。',
    }),
    version: bill.version,
    updated: now(),
  }
  db.put('extensions', row)
  appEvent(db, u, 'benefit', row.id, row.version, old ? '更正月度明细' : '公开月度明细', [
    '个人金额',
    '单位金额',
  ])
  notice(
    db,
    bill.employeeId,
    'record',
    bill.id,
    row.title + (old ? '已更正' : '已公开'),
    '请核对本人月度明细',
  )
}
function withdraw(db, u, bill) {
  // Remove only the read-only projection. Keep the original bill, public copy
  // version, operation history and audit snapshots. No salary changes.
  db.run("DELETE FROM extensions WHERE app='benefit' AND id=? AND employeeId=?", bill.id, bill.employeeId)
  appEvent(db, u, 'benefit', bill.id, bill.version, '撤销公开月度明细', ['已办理 → 已撤销'])
  db.run(
    "UPDATE notices SET kind='benefit',target=?,seenAt=COALESCE(seenAt,?) WHERE employeeId=? AND kind='record' AND target=?",
    bill.month,
    now(),
    bill.employeeId,
    bill.id,
  )
  notice(
    db,
    bill.employeeId,
    'benefit',
    bill.month,
    bill.month + ' 社保与福利明细已撤销',
    '原账单不再有效，如需核对请联系经办人。撤销不会自动调整工资。',
  )
}
function apply(db, u, batch, input, entry, x) {
  const { month, action, reason, createdAt } = batch
  const employeeId = entry.employeeId
  const { member, bill, rate } = x
  if (memberActions.includes(action)) {
    const r = {
      id: randomUUID(),
      employeeId,
      month,
      kind: action,
      planId: entry.planId,
      socialBase: entry.socialBase,
      fundBase: entry.fundBase,
      actor: u.name,
      createdAt,
      reason,
      batchId: batch.id,
    }
    db.put('benefit_members', r)
    audit(db, u, r.id, action, reason, member, r, employeeId)
    return
  }
  if (action === '对账') {
    const record = {
      id: randomUUID(),
      billId: bill.id,
      comparison: JSON.stringify(entry.comparison),
      outcome: input.outcome,
      note: reason,
      actor: u.name,
      createdAt,
    }
    db.put('benefit_reviews', record)
    audit(db, u, record.id, '工资对账', reason, x.review, record, employeeId)
    return
  }
  const status = ['撤销公开', '取消草稿'].includes(action)
    ? '已取消'
    : ['公开', '更正'].includes(action)
      ? '已公开'
      : '待公开'
  const r = {
    id: bill?.id || randomUUID(),
    employeeId,
    month,
    planId: member?.planId,
    memberId: member?.id,
    rateId: rate?.id,
    items: JSON.stringify(entry.items ?? bill.items),
    own: entry.own ?? bill.own,
    company: entry.company ?? bill.company,
    status,
    actor: u.name,
    updated: createdAt,
    published: status === '已公开' ? createdAt : null,
    version: (bill?.version || 0) + 1,
    reason,
    batchId: batch.id,
  }
  if (status === '已取消')
    Object.assign(r, { planId: bill.planId, memberId: bill.memberId, rateId: bill.rateId })
  db.put('benefit_bills', r)
  audit(db, u, r.id, action + '月度明细', reason, bill, r, employeeId)
  if (status === '已公开') publish(db, u, r)
  if (action === '撤销公开') withdraw(db, u, r)
}
function commit(db, u, b, session) {
  const input = envelope(b),
    id = required(b.token, '预检凭据', 80),
    reason = required(b.reason, '核实说明', 400)
  ensure(b.acknowledge === true, '请先逐项核实并勾选确认')
  const signature = digest([session, input, reason])
  const used = db.byId('benefit_batches', id)
  if (used) {
    check(used.actorId === u.employeeId && used.signature === signature, '该批次已办理，请重新核对')
    return { id, summary: JSON.parse(used.summary), replayed: true }
  }
  const pending = db.byId('benefit_checks', id)
  check(pending && pending.actorId === u.employeeId && pending.expires > Date.now(), '预检已过期，请重新核对')
  const plan = prepare(db, u, input, session)
  check(
    !plan.summary.errors && plan.signature === pending.signature,
    '档案、方案、工资或账单已变化，整批未保存，请重新预检',
  )
  ensure(
    !(
      plan.summary.warning ||
      plan.summary.adjusted ||
      ['公开', '更正', '取消草稿', '撤销公开'].includes(input.action)
    ) || b.confirmRisk === true,
    '请明确确认差异、公开或取消操作',
  )
  const batch = {
    id,
    actorId: u.employeeId,
    actor: u.name,
    month: input.month,
    action: input.action,
    reason,
    createdAt: now(),
    signature,
    summary: JSON.stringify(plan.summary),
  }
  db.put('benefit_batches', batch)
  for (const entry of plan.rows)
    if (!entry.unchanged) apply(db, u, batch, input, entry, plan.context.data.get(entry.employeeId))
  db.run('DELETE FROM benefit_checks WHERE id=?', id)
  db.log(
    u.username,
    '批量处理社保与福利',
    input.month + ' · ' + input.action + ' · ' + plan.summary.count + ' 人 · ' + id,
  )
  return { id, summary: plan.summary, replayed: false }
}
function annual(db, user, q) {
  admin(user)
  monthBounds(q.month)
  const year = q.month.slice(0, 4)
  const results = db.all(
    `SELECT month,COUNT(*) count,
 COALESCE(SUM(own),0) own,COALESCE(SUM(company),0) company,
 COUNT(*) FILTER(WHERE status='已公开') published
 FROM benefit_bills WHERE month BETWEEN ? AND ? AND status<>'已取消'
 GROUP BY month ORDER BY month`,
    year + '-01',
    year + '-12',
  )
  const events = db.all(
    `SELECT month,kind,COUNT(*) n FROM benefit_members WHERE month BETWEEN ? AND ? GROUP BY month,kind`,
    year + '-01',
    year + '-12',
  )
  const rows = Array.from({ length: 12 }, (_, i) => {
    const month = year + '-' + String(i + 1).padStart(2, '0')
    const bills = results.find((x) => x.month === month)
    const count = (kind) => events.find((x) => x.month === month && x.kind === kind)?.n || 0
    return {
      month,
      joins: count('增员'),
      changes: count('调整'),
      stops: count('停保'),
      count: 0,
      own: 0,
      company: 0,
      published: 0,
      ...bills,
    }
  })
  return { year, rows }
}
function exportBenefits(db, user, b) {
  const { month, employeeIds, mode } = b
  monthBounds(month)
  let rows
  if (mode === 'annual') {
    const year = annual(db, user, b)
    rows = [
      [
        '月份',
        '增员次数',
        '调整次数',
        '停保次数',
        '登记人数',
        '公开人数',
        '个人合计（元）',
        '单位合计（元）',
        '总计（元）',
      ],
      ...year.rows.map((r) => [
        r.month,
        r.joins,
        r.changes,
        r.stops,
        r.count,
        r.published,
        yuan(r.own),
        yuan(r.company),
        yuan(r.own + r.company),
      ]),
    ]
  } else {
    ensure(['members', 'items', 'compare', 'changes'].includes(mode), '请选择导出内容')
    ensure(
      Array.isArray(employeeIds) &&
        employeeIds.length &&
        employeeIds.length <= 500 &&
        new Set(employeeIds).size === employeeIds.length,
      '请选择 1 至 500 人',
    )
    const { data, plans, prior } = state(db, month)
    const base = ['月份', '工号', '姓名', '部门', '方案']
    const h = {
      members: ['参保状态', '生效月', '社保基数（元）', '公积金基数（元）', '账单状态', '核查提示'],
      changes: [
        '参保状态',
        '账单状态',
        '待重算',
        '较上月',
        '上月月份',
        '上月账单状态',
        '上月个人（元）',
        '本月个人（元）',
        '个人差额（元）',
        '上月单位（元）',
        '本月单位（元）',
        '单位差额（元）',
      ],
      items: [
        '账单状态',
        '类别',
        '项目',
        '基数（元）',
        '个人参考（元）',
        '个人核定（元）',
        '单位参考（元）',
        '单位核定（元）',
        '本月版本',
        '待重算',
      ],
      compare: [
        '账单状态',
        '比对结果',
        '人工核对',
        '核对人',
        '核对时间',
        '工资状态',
        '社保个人（元）',
        '工资社保扣项（元）',
        '社保差额（元）',
        '公积金个人（元）',
        '工资公积金扣项（元）',
        '公积金差额（元）',
      ],
    }
    const money = (v) => (v == null ? '' : yuan(v))
    rows = [[...base, ...h[mode]]]
    for (const id of employeeIds) {
      const x = data.get(id)
      ensure(x, '无效人员')
      const { row, bill, review } = x
      const original = bill && bill.status !== '已取消' && mode !== 'members'
      const start = [
        month,
        row.code,
        row.name,
        row.department,
        original ? plans.get(bill.planId)?.name || '' : row.plan || '',
      ]
      if (mode === 'changes') {
        if (!row.trend && !row.planId) continue
        const difference = ['own', 'company'].flatMap((k) => [
          money(x.prev?.[k]),
          money(row[k]),
          x.prev && row[k] != null ? money(row[k] - x.prev[k]) : '',
        ])
        rows.push([
          ...start,
          row.membership,
          row.status,
          row.stale ? '是' : '否',
          row.trend || '两月无账单',
          prior,
          x.prev?.status || '',
          ...difference,
        ])
      } else if (mode === 'members') {
        rows.push([
          ...start,
          row.membership,
          row.effective || '',
          money(row.socialBase),
          money(row.fundBase),
          row.status,
          row.flags.join('、'),
        ])
      } else if (row.comparison) {
        if (mode === 'items') {
          for (const item of bill.items)
            rows.push([
              ...start,
              row.status,
              item.kind,
              item.label,
              yuan(item.base),
              yuan(item.expectedOwn),
              yuan(item.own),
              yuan(item.expectedCompany),
              yuan(item.company),
              bill.version,
              row.stale ? '是' : '否',
            ])
        } else {
          const compare = row.comparison
          const fields = ['社保', '公积金'].flatMap((kind) => {
            const v = compare.lines.find((x) => x.kind === kind)
            return [money(v?.own), money(v?.deducted), money(v?.delta)]
          })
          rows.push([
            ...start,
            row.status,
            compare.status,
            compare.review,
            review?.actor || '',
            review?.createdAt || '',
            compare.payStatus,
            ...fields,
          ])
        }
      }
    }
  }
  ensure(rows.length > 1, '没有可导出的有效记录')
  db.log(user.username, '导出社保与福利', mode + ' · ' + month + ' · ' + (rows.length - 1) + ' 行')
  return { rows }
}

export function assertBenefitServiceDates(db, id, date, exit = false) {
  const row = db.one(
    `SELECT month,status FROM benefit_bills WHERE employeeId=? AND month${exit ? '>' : '<'}? AND status IN ('待公开','已公开') ORDER BY month LIMIT 1`,
    id,
    date.slice(0, 7),
  )
  if (row)
    ensure(
      false,
      '社保与福利 ' +
        row.month +
        ' ' +
        row.status +
        '账单将超出任职月份，请先核实日期或在月度账单中' +
        (row.status === '已公开' ? '撤销公开' : '取消草稿'),
      409,
    )
}

export { state as benefitState }
