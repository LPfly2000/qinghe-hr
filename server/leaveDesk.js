import { createHash, randomUUID } from 'node:crypto'
import { ensure, now, day } from './db.js'
import { term, pageBounds } from './access.js'
import { validateLeaveUpdate, notice } from './flows.js'
import { grantEvent, validateGrant } from './leave.js'
import { appEvent } from './appQuery.js'
import { plannedExits } from './employment.js'
import { leaveParts } from '../shared/halfDay.js'

export function leaveDeskSchema(db, exec) {
  exec(`
 CREATE TABLE IF NOT EXISTS leave_desk_checks (
  id TEXT PRIMARY KEY, actorId TEXT NOT NULL, expires INTEGER NOT NULL, proof TEXT NOT NULL);
 CREATE TABLE IF NOT EXISTS leave_desk_batches (
  id TEXT PRIMARY KEY, actorId TEXT NOT NULL, actor TEXT NOT NULL, createdAt TEXT NOT NULL, action TEXT NOT NULL,
  signature TEXT NOT NULL, reason TEXT NOT NULL, count INTEGER NOT NULL, units INTEGER NOT NULL);
 CREATE TABLE IF NOT EXISTS leave_desk_items (
  id TEXT PRIMARY KEY, batchId TEXT NOT NULL REFERENCES leave_desk_batches(id), employeeId TEXT NOT NULL REFERENCES employees(id),
  action TEXT NOT NULL, sourceId TEXT REFERENCES extensions(id), targetId TEXT NOT NULL REFERENCES extensions(id),
  moveId TEXT REFERENCES leave_desk_items(id), units INTEGER NOT NULL, oldTitle TEXT, oldDue TEXT,
  title TEXT NOT NULL, due TEXT NOT NULL, snapshot TEXT NOT NULL);
 CREATE UNIQUE INDEX IF NOT EXISTS leave_desk_destination ON leave_desk_items(targetId) WHERE action='结转';
 CREATE UNIQUE INDEX IF NOT EXISTS leave_desk_undo ON leave_desk_items(moveId) WHERE action='撤销结转';
 CREATE INDEX IF NOT EXISTS leave_desk_historic ON leave_desk_items(employeeId,oldTitle,oldDue) WHERE action='续期';
 CREATE INDEX IF NOT EXISTS leave_desk_src ON leave_desk_items(sourceId);
 CREATE INDEX IF NOT EXISTS leave_desk_dst ON leave_desk_items(targetId);
 CREATE INDEX IF NOT EXISTS leave_desk_batches_lookup ON leave_desk_items(batchId);
 CREATE INDEX IF NOT EXISTS leave_request_lookup ON request_flow(leaveId);
 `)
  for (const table of ['leave_desk_batches', 'leave_desk_items']) {
    exec(`CREATE TRIGGER IF NOT EXISTS keep_${table}_u BEFORE UPDATE ON ${table}
       BEGIN SELECT RAISE(ABORT,'额度历史不可修改'); END;
     CREATE TRIGGER IF NOT EXISTS keep_${table}_d BEFORE DELETE ON ${table}
       BEGIN SELECT RAISE(ABORT,'额度历史不可删除'); END;
     CREATE TRIGGER IF NOT EXISTS keep_${table}_i BEFORE INSERT ON ${table}
       WHEN EXISTS(SELECT 1 FROM ${table} WHERE id=NEW.id ${table === 'leave_desk_items' ? " OR (action='结转' AND NEW.action='结转' AND targetId=NEW.targetId) OR (action='撤销结转' AND NEW.action='撤销结转' AND moveId=NEW.moveId)" : ''})
       BEGIN SELECT RAISE(ABORT,'额度历史不可替换'); END;`)
  }
}
const check = (ok, msg = '数据已变化，请重新预览') => ensure(ok, msg, 409)
const admin = (u) => ensure(u.role === 'admin', '仅管理员可办理假期额度', 403)
const text = (v, name, max) => {
  const val = term(v, max)
  ensure(val, '请填写' + name)
  return val
}
const digest = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex')
const units = (n) => Math.round(n * 100)
const days = (n) => n / 100
const expiry = (due) => {
  const v = text(due, '到期日', 10)
  ensure(
    /^20\d\d-\d\d-\d\d$/.test(v) &&
      Number.isFinite(Date.parse(v)) &&
      day(v, 0) === v &&
      v >= now().slice(0, 10),
    '到期日必须为今天起至 2099 年间的有效日期',
  )
  return v
}
const dueKey = (owner, title, due) => JSON.stringify([owner, title, due])

// The generic editor must not allow an outgoing account to be reopened or a
// linked grant to be manually credited a second time.
export function assertLeaveDeskUpdate(db, old, row) {
  if (row.app !== 'leave') return
  if (old) {
    const linked = db.one(
      `SELECT 1 FROM leave_desk_items m WHERE m.action='结转' AND
   (m.targetId=? OR m.sourceId=? AND NOT EXISTS(SELECT 1 FROM leave_desk_items c WHERE c.moveId=m.id AND c.action='撤销结转'))`,
      old.id,
      old.id,
    )
    check(!linked, '受管结转账户不能直接修改。请到假期余额办理续期、结转或撤销结转')
  }
  check(row.status !== '已结转' || old?.status === '已结转', '请到假期余额办理结转，确保新旧账户关联')
  if (row.status === '有效') {
    check(
      !db.one(
        "SELECT 1 FROM extensions WHERE app='leave' AND employeeId=? AND title=? AND due=? AND status='已结转' AND id<>?",
        row.employeeId,
        row.title,
        row.due,
        row.id,
      ),
      '同名同到期日的额度已结转，请核实原账户',
    )
    check(
      !db.one(
        "SELECT 1 FROM leave_desk_items WHERE action='续期' AND employeeId=? AND oldTitle=? AND oldDue=?",
        row.employeeId,
        row.title,
        row.due,
      ),
      '此额度已续期，请核实续期后的账户',
    )
  }
}

function inventory(db, u) {
  const all = u.role === 'admin',
    today = now().slice(0, 10)
  const args = all ? [] : [u.employeeId]
  const employees = db.all(
    'SELECT id,code,name,department,status,hireDate,exitDate,version FROM employees ' +
      (all ? '' : 'WHERE id=? ') +
      'ORDER BY code',
    ...args,
  )
  if (all) {
    const planned = plannedExits(db)
    for (const e of employees) e.exitDate = e.exitDate || planned.get(e.id) || null
  }
  const people = new Map(employees.map((e) => [e.id, e]))
  const grants = db.all(
    `SELECT x.id,x.employeeId,x.title,x.due,x.status,x.updated,x.version,
  json_extract(x.payload,'$.balance') allocation,
  COALESCE(SUM(CASE WHEN r.status='已通过' THEN f.days ELSE 0 END),0) used,
  COALESCE(SUM(CASE WHEN r.status='待审批' THEN f.days ELSE 0 END),0) pending,
  COUNT(r.id) AS requests, COALESCE(SUM(f.version),0) AS changes
  FROM extensions x LEFT JOIN request_flow f ON f.leaveId=x.id LEFT JOIN requests r ON r.id=f.id
  WHERE x.app='leave' ${all ? '' : 'AND x.employeeId=?'} GROUP BY x.id ORDER BY x.due,x.rowid`,
    ...args,
  )
  const entries = db.all(
    `SELECT id,employeeId,sourceId,targetId,action,units,moveId,oldTitle,oldDue FROM leave_desk_items
 WHERE action<>'发放' ${all ? '' : 'AND employeeId=?'} ORDER BY rowid`,
    ...args,
  )
  const reversed = new Set(entries.filter((x) => x.action === '撤销结转').map((x) => x.moveId))
  const outgoing = new Map(),
    incoming = new Map(),
    credits = new Map(),
    blocked = new Map()
  for (const x of entries) {
    if (x.action === '结转') {
      if (!reversed.has(x.id)) outgoing.set(x.sourceId, x)
      incoming.set(x.targetId, x)
    }
    if (x.action === '补转') credits.set(x.moveId, (credits.get(x.moveId) || 0) + x.units)
    if (x.action === '续期') blocked.set(dueKey(x.employeeId, x.oldTitle, x.oldDue), '同名同到期日账户已续期')
  }
  const ledger = new Map(grants.map((r) => [r.id, r]))
  for (const r of grants) {
    r.available = days(units(r.allocation) - units(r.used) - units(r.pending))
    r.current = r.status === '有效' && r.due >= today ? r.available : 0
    if (['有效', '已结转'].includes(r.status))
      blocked.set(dueKey(r.employeeId, r.title, r.due), '已有同名同到期日的' + r.status + '账户')
    const move = outgoing.get(r.id),
      before = incoming.get(r.id)
    if (before) {
      if (!reversed.has(before.id)) r.origin = before.sourceId
      else r.reversed = true
    }
    if (move) {
      r.target = move.targetId
      r.transferred = days(move.units + (credits.get(move.id) || 0))
      r.released = days(units(r.available) - units(r.transferred))
    }
  }
  return { today, people, ledger, outgoing, blocked }
}
function board(db, u) {
  const { today, people, ledger } = inventory(db, u)
  return {
    today,
    employees: [...people.values()].map(({ id, name, code, department, status, hireDate, exitDate }) => ({
      id,
      name,
      code,
      department,
      status,
      hireDate,
      exitDate,
    })),
    rows: [...ledger.values()].map(({ changes, ...r }) => r),
  }
}
function detail(db, u, q) {
  const id = text(q.id, '账户编号', 80)
  const grant = db.byId('extensions', id)
  ensure(
    grant?.app === 'leave' && (u.role === 'admin' || u.employeeId === grant.employeeId),
    '账户不存在或不可查看',
    404,
  )
  const { ledger } = inventory(db, u)
  const item = ledger.get(id)
  const { offset, page, limit } = pageBounds(q, 100)
  const mode = term(q.mode, 30) || 'requests'
  let rows, total
  if (mode === 'requests') {
    const where = ' FROM request_flow f JOIN requests r ON r.id=f.id WHERE f.leaveId=? AND r.employeeId=?'
    const args = [id, item.employeeId]
    total = db.one('SELECT COUNT(*) n' + where, ...args).n
    rows = db
      .all(
        'SELECT r.id,r.startDate,r.endDate,r.status,f.days,f.leavePart,f.calendar,f.updatedAt' +
          where +
          ' ORDER BY r.startDate DESC,r.rowid DESC LIMIT ? OFFSET ?',
        ...args,
        limit,
        offset,
      )
      .map(({ calendar, ...row }) => {
        const data = calendar ? JSON.parse(calendar) : null
        return { ...row, off: data?.off, minutes: data?.minutes, segment: data?.segment?.label }
      })
  } else if (mode === 'history') {
    total = db.one('SELECT COUNT(*) n FROM grant_events WHERE grantId=?', id).n
    rows = db
      .all(
        'SELECT id,action,actor,createdAt,before,after FROM grant_events WHERE grantId=? ORDER BY rowid DESC LIMIT ? OFFSET ?',
        id,
        limit,
        offset,
      )
      .map((x) => ({ ...x, before: JSON.parse(x.before), after: JSON.parse(x.after) }))
  } else {
    ensure(mode === 'moves', '请选择明细类别')
    const where =
      ' FROM leave_desk_items i JOIN leave_desk_batches b ON b.id=i.batchId WHERE i.employeeId=? AND (i.sourceId=? OR i.targetId=?)'
    const args = [item.employeeId, id, id]
    total = db.one('SELECT COUNT(*) n' + where, ...args).n
    rows = db.all(
      'SELECT i.id,i.batchId,i.action,i.oldTitle,i.oldDue,i.title,i.due,i.units,i.sourceId,i.targetId,b.actor,b.createdAt,b.reason' +
        where +
        ' ORDER BY i.rowid DESC LIMIT ? OFFSET ?',
      ...args,
      limit,
      offset,
    )
  }
  const links = [item.origin, item.target]
    .map((key) => ledger.get(key))
    .filter((r) => r && r.employeeId === item.employeeId)
  return { item, description: JSON.parse(grant.payload).detail, links, rows, total, page, pageSize: limit }
}
const operations = ['发放', '续期', '结转', '撤销结转', '补转']
const moves = ['结转', '撤销结转', '补转']
function selection(raw) {
  const { action, ids } = raw
  ensure(operations.includes(action), '请选择办理事项')
  ensure(
    Array.isArray(ids) &&
      ids.length &&
      ids.length <= 500 &&
      ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 80) &&
      new Set(ids).size === ids.length,
    '请选择 1 至 500 条不同的记录',
  )
  const due = ['发放', '续期', '结转'].includes(action) ? expiry(raw.due) : null
  const title =
    action === '发放' ? text(raw.title, '额度名称', 80) : action === '结转' ? term(raw.title, 80) : ''
  const amounts = raw.amounts ?? []
  ensure(
    Array.isArray(amounts) &&
      amounts.length <= ids.length &&
      amounts.every((x) => ids.includes(x?.employeeId)) &&
      new Set(amounts.map((x) => x.employeeId)).size === amounts.length,
    '个别天数重复或人员不在所选范围内',
  )
  ensure(action === '发放' || !amounts.length, '只有发放可填写个别天数')
  return { action, ids, title, due, amount: action === '发放' ? (raw.amount ?? '') : null, amounts }
}
function allowance(v) {
  const literal = typeof v === 'number' || typeof v === 'string' ? String(v).trim() : ''
  ensure(
    /^\d{1,3}(\.[05]0?)?$/.test(literal) && Number(literal) >= 0.5 && Number(literal) <= 366,
    '授予天数须在 0.5 至 366 天之间，按半天递增',
  )
  return Number(literal)
}
function rowPreview(context, q, id, amount) {
  const { ledger, people, blocked, outgoing, today } = context
  const { action, due } = q
  const source = action === '发放' ? null : ledger.get(id)
  const person = people.get(action === '发放' ? id : source?.employeeId)
  ensure(person, '未找到所选员工或账户')
  const header = {
    id,
    employeeId: person.id,
    code: person.code,
    name: person.name,
    department: person.department,
    source,
    employeeVersion: person.version,
  }
  try {
    check(
      person.status !== '离职' && (!person.exitDate || person.exitDate >= today),
      '员工已离职，请核实档案',
    )
    const hints = []
    if (person.exitDate) hints.push('预计离职 ' + person.exitDate)
    if (due) check(person.hireDate <= due, '到期前尚未入职')
    if (person.hireDate > today) hints.push('入职日 ' + person.hireDate)
    if (source) check(source.employeeId === person.id, '员工已变化')
    if (['发放', '续期', '结转'].includes(action)) {
      const title = q.title || source.title
      const duplicate = blocked.get(dueKey(person.id, title, due))
      if (source) {
        check(source.status === '有效', '请选择状态为有效的账户')
        check(due > source.due, '新到期日须晚于原到期日')
      }
      check(!duplicate, duplicate)
      const result = { ...header, title, due, hints }
      if (action === '发放') return { ...result, amount: allowance(amount) }
      if (action === '续期') {
        if (source.pending) hints.push('待批占用保持不变')
        return { ...result, amount: source.available }
      }
      check(!source.pending, '有待批占用，审批处理完成后再结转')
      check(source.available > 0, '没有可结转的账面余额')
      if (source.due >= today) hints.push('原账户尚未过期，确认后立即停止申请')
      if (!Number.isInteger(source.available * 2)) hints.push('按原余额精度完整转入')
      return { ...result, amount: source.available }
    }
    const link = outgoing.get(source.id)
    check(link && source.status === '已结转', '需要有系统结转记录的原账户')
    let target = ledger.get(link.targetId)
    check(target && target.employeeId === person.id, '关联账户无效，请核对原始记录')
    if (action === '撤销结转') {
      check(!source.pending, '原账户仍有待审批申请')
      check(
        target.status === '有效' &&
          !target.requests &&
          target.version === 1 &&
          source.transferred === days(link.units),
        '新账户曾被申请、补转或调整，不能直接撤销',
      )
      if (source.due < today) hints.push('原账户到期日已过，恢复后可按实际需要续期')
      if (source.released > 0) hints.push('销假退回的余额随原账户恢复')
      return {
        ...header,
        title: target.title,
        due: target.due,
        amount: days(link.units),
        moveId: link.id,
        target,
        hints,
      }
    }
    check(source.released > 0, '没有新增可补转余额')
    // Cancellations on a closed account never reopen it. Link the released
    // amount to its last live descendant rather than changing prior statements.
    const path = new Set([source.id])
    while (outgoing.has(target.id)) {
      check(!path.has(target.id), '结转关系异常')
      path.add(target.id)
      target = ledger.get(outgoing.get(target.id).targetId)
      check(target && target.employeeId === person.id, '关联账户无效，请核对原始记录')
    }
    check(target.status === '有效' && target.due >= today, '最终账户已过期或停用，请先核实并续期')
    check(units(target.allocation) + units(source.released) <= 1e10, '补转将超过账户授予天数上限')
    if (path.size > 1) hints.push('已沿结转关系定位到最终有效账户')
    return {
      ...header,
      title: target.title,
      due: target.due,
      amount: source.released,
      moveId: link.id,
      target,
      hints,
    }
  } catch (e) {
    if (![400, 409].includes(e.status)) throw e
    return { ...header, error: e.message }
  }
}
function prepare(db, user, q, token) {
  const context = inventory(db, user)
  const amounts = new Map(q.amounts.map((x) => [x.employeeId, x.amount]))
  const rows = q.ids.map((id) => rowPreview(context, q, id, amounts.has(id) ? amounts.get(id) : q.amount))
  const grouped = new Map()
  for (const r of rows)
    if (!r.error) {
      const key = dueKey(r.employeeId, r.title, r.due)
      if (grouped.has(key)) {
        const previous = grouped.get(key)
        previous.error = r.error = '同一员工的目标账户重复，请分批办理并核对账户名称和到期日'
      } else grouped.set(key, r)
    }
  const valid = rows.filter((x) => !x.error)
  const summary = {
    count: valid.length,
    errors: rows.length - valid.length,
    total: days(valid.reduce((sum, x) => sum + units(x.amount), 0)),
    hints: valid.filter((x) => x.hints.length).length,
  }
  return { rows, summary, proof: digest([user.employeeId, token, context.today, q, rows]) }
}
function preview(db, user, raw, token) {
  const q = selection(raw)
  const { rows, summary, proof } = prepare(db, user, q, token)
  db.run('DELETE FROM leave_desk_checks WHERE expires<=?', Date.now())
  if (summary.errors) return { rows, summary }
  const id = randomUUID(),
    expires = Date.now() + 600000
  db.run(
    'DELETE FROM leave_desk_checks WHERE actorId=? AND rowid NOT IN (SELECT rowid FROM leave_desk_checks WHERE actorId=? ORDER BY rowid DESC LIMIT 9)',
    user.employeeId,
    user.employeeId,
  )
  db.put('leave_desk_checks', { id, actorId: user.employeeId, expires, proof })
  return { rows, summary, token: id, expires }
}
function save(db, user, batch, employeeId, id, patch, label) {
  const old = id ? db.byId('extensions', id) : null
  if (id) check(old?.app === 'leave' && old.employeeId === employeeId, '账户归属已变化')
  const balance = patch.balance ?? JSON.parse(old.payload).balance
  const row = {
    id: old?.id || randomUUID(),
    app: 'leave',
    employeeId,
    title: patch.title ?? old.title,
    due: patch.due ?? old.due,
    status: patch.status ?? old?.status ?? '有效',
    payload: JSON.stringify({ balance, detail: batch.reason }),
    version: (old?.version || 0) + 1,
    updated: batch.createdAt,
  }
  validateLeaveUpdate(db, old, row)
  validateGrant(db, old, row)
  db.put('extensions', row)
  grantEvent(db, user, old, row, label)
  appEvent(
    db,
    user,
    'leave',
    row.id,
    row.version,
    label,
    ['额度', '状态', '到期日'].filter((_, i) =>
      i === 0
        ? !old || balance !== JSON.parse(old.payload).balance
        : i === 1
          ? row.status !== old?.status
          : row.due !== old?.due,
    ),
  )
  return row
}
function apply(db, user, batch, r) {
  const { action } = batch
  const { employeeId, source, title, due, amount } = r
  const write = (id, p, label) => save(db, user, batch, employeeId, id, p, label)
  let target
  if (action === '发放') target = write(null, { title, due, balance: amount }, '批量授予')
  if (action === '续期') target = write(source.id, { due }, '续期')
  if (action === '结转') {
    write(source.id, { status: '已结转' }, '余额转出')
    target = write(null, { title, due, balance: amount }, '余额转入')
  }
  if (action === '撤销结转') {
    write(r.target.id, { status: '已失效' }, '撤销转入')
    target = write(source.id, { status: '有效' }, '撤销转出')
  }
  if (action === '补转') {
    target = write(r.target.id, { balance: days(units(r.target.allocation) + units(amount)) }, '销假补转')
    // The source grant is already closed. Record the action in its timeline
    // without modifying its amount, expiry, status, or previous request history.
    const current = db.byId('extensions', source.id)
    grantEvent(db, user, current, current, '已补转 ' + amount + ' 天')
  }
  const item = {
    id: randomUUID(),
    employeeId,
    batchId: batch.id,
    action,
    sourceId: source?.id || null,
    targetId: action === '撤销结转' ? r.target.id : target.id,
    moveId: r.moveId || null,
    units: units(amount),
    oldTitle: source?.title || null,
    oldDue: source?.due || null,
    title,
    due,
    snapshot: JSON.stringify(r),
  }
  db.put('leave_desk_items', item)
  const label = action === '续期' ? '原剩余不变' : action === '撤销结转' ? '已恢复原账户' : amount + ' 天'
  notice(
    db,
    employeeId,
    'leaveDesk',
    target.id,
    '假期额度 · ' + action,
    target.title + ' · ' + label + ' · 到期日 ' + target.due,
  )
}
function commit(db, user, raw, token) {
  const q = selection(raw),
    id = text(raw.token, '预检凭据', 80),
    reason = text(raw.reason, '办理依据', 500)
  ensure(raw.acknowledge === true, '请先核实名单与额度')
  ensure(!moves.includes(q.action) || raw.confirmTransfer === true, '请确认结转关系和账户变化')
  const signature = digest([user.employeeId, token, q, reason])
  const done = db.byId('leave_desk_batches', id)
  if (done) {
    check(done.signature === signature && done.actorId === user.employeeId, '批次已办理，请重新核对')
    return { id, count: done.count, total: days(done.units), replayed: true }
  }
  const pending = db.byId('leave_desk_checks', id)
  check(pending?.actorId === user.employeeId && pending.expires > Date.now(), '预检已失效，请重新核对')
  const { rows, proof, summary } = prepare(db, user, q, token)
  check(
    !summary.errors && pending.proof === proof,
    '员工、额度或假期占用已变化，整批未办理，请刷新后重新预检',
  )
  const batch = {
    id,
    actor: user.name,
    actorId: user.employeeId,
    action: q.action,
    count: summary.count,
    units: units(summary.total),
    createdAt: now(),
    signature,
    reason,
  }
  db.put('leave_desk_batches', batch)
  for (const row of rows) apply(db, user, batch, row)
  db.run('DELETE FROM leave_desk_checks WHERE id=?', id)
  db.log(user.username, '假期余额 · ' + q.action, batch.count + ' 条 · ' + summary.total + ' 天 · ' + id)
  return { id, count: batch.count, total: summary.total, replayed: false }
}
function history(db, u, q) {
  admin(u)
  const id = term(q.id, 80)
  if (id) {
    const batch = db.one(
      'SELECT id,action,actor,createdAt,reason,count,units FROM leave_desk_batches WHERE id=?',
      id,
    )
    ensure(batch, '未找到批次', 404)
    const rows = db
      .all('SELECT snapshot,targetId,sourceId FROM leave_desk_items WHERE batchId=? ORDER BY rowid', id)
      .map(({ snapshot, targetId, sourceId }) => ({ ...JSON.parse(snapshot), targetId, sourceId }))
    return { batch, rows }
  }
  const { offset, limit, page } = pageBounds(q, 100)
  const total = db.one('SELECT COUNT(*) n FROM leave_desk_batches').n
  const rows = db.all(
    'SELECT id,action,actor,createdAt,reason,count,units FROM leave_desk_batches ORDER BY rowid DESC LIMIT ? OFFSET ?',
    limit,
    offset,
  )
  return { rows, total, page, pageSize: limit }
}
function exportAccounts(db, u, raw) {
  const ids = raw.ids
  ensure(
    Array.isArray(ids) &&
      ids.length > 0 &&
      ids.length <= 10000 &&
      ids.every((x) => typeof x === 'string' && x.length <= 80) &&
      new Set(ids).size === ids.length,
    '请筛选 1 至 10000 条不同的账户记录',
  )
  const { ledger, people } = inventory(db, u)
  ensure(!raw.mode || ['accounts', 'requests'].includes(raw.mode), '请选择导出内容')
  if (raw.mode === 'requests') {
    check(
      ids.every((id) => ledger.has(id)),
      '所选账户已变化，请重新筛选',
    )
    const entries = db.all(
      `SELECT f.leaveId,r.id,r.employeeId,f.leaveKind,f.leavePart,f.days,r.status,r.startDate,r.endDate,
    json_extract(f.calendar,'$.off') excluded,json_extract(f.calendar,'$.minutes') minutes
   FROM request_flow f JOIN requests r ON r.id=f.id WHERE f.leaveId IN(SELECT value FROM json_each(?))
   ORDER BY r.startDate DESC,r.rowid DESC LIMIT 10001`,
      JSON.stringify(ids),
    )
    ensure(entries.length, '所选账户没有关联请假申请')
    ensure(entries.length <= 10000, '请缩小范围，每次最多导出 10000 条请假记录')
    const rows = [
      [
        '工号',
        '姓名',
        '部门',
        '当前额度名称',
        '账户到期日',
        '申请时额度名称',
        '申请编号',
        '开始日期',
        '结束日期',
        '申请时段',
        '明确排休日',
        '请假分钟',
        '申请天数',
        '审批状态',
        '已用天数',
        '待审批占用',
      ],
    ]
    for (const entry of entries) {
      const r = ledger.get(entry.leaveId),
        e = people.get(r.employeeId)
      check(entry.employeeId === r.employeeId, '存在申请归属不符，请核实原单')
      rows.push([
        e.code,
        e.name,
        e.department,
        r.title,
        r.due,
        entry.leaveKind || '',
        entry.id,
        entry.startDate,
        entry.endDate,
        leaveParts[entry.leavePart || 'full'],
        entry.excluded ? JSON.parse(entry.excluded).join('、') : '无原始快照',
        entry.minutes ?? '',
        entry.days,
        entry.status,
        entry.status === '已通过' ? entry.days : 0,
        entry.status === '待审批' ? entry.days : 0,
      ])
    }
    db.log(u.username, '导出假期余额 · 请假明细', ids.length + ' 个账户 · ' + entries.length + ' 条申请')
    return { rows }
  }
  const rows = [
    [
      '工号',
      '姓名',
      '部门',
      '额度名称',
      '到期日（含）',
      '状态',
      '授予天数',
      '已用天数',
      '待批占用',
      '账面剩余',
      '有效期内剩余',
      '已转出',
      '销假待补转',
      '转入来源',
      '直接转往',
      '最近办理',
    ],
  ]
  const nameOf = (id) => {
    const r = ledger.get(id)
    return r ? r.title + ' · ' + r.due : ''
  }
  for (const id of ids) {
    const r = ledger.get(id)
    check(r, '所选账户已变化，请重新筛选')
    const e = people.get(r.employeeId)
    rows.push([
      e.code,
      e.name,
      e.department,
      r.title,
      r.due,
      r.status,
      r.allocation,
      r.used,
      r.pending,
      r.available,
      r.current,
      r.transferred ?? '',
      r.released ?? '',
      nameOf(r.origin),
      nameOf(r.target),
      r.updated,
    ])
  }
  db.log(u.username, '导出假期余额', ids.length + ' 条')
  return { rows }
}

export function mountLeaveDesk(app, db, auth) {
  db.run("CREATE INDEX IF NOT EXISTS leave_desk_owner ON extensions(employeeId,title,due) WHERE app='leave'")
  for (const [path, fn] of Object.entries({ board, detail, history })) {
    app.get('/api/leave-desk/' + path, auth, (req, res) => res.json(fn(db, req.user, req.query)))
  }
  for (const [path, fn] of Object.entries({ preview, commit, export: exportAccounts })) {
    app.post('/api/leave-desk/' + path, auth, (req, res) => {
      admin(req.user)
      ensure(req.body && typeof req.body === 'object' && !Array.isArray(req.body), '请检查请求内容')
      res.json({ ok: true, ...db.transaction(() => fn(db, req.user, req.body, req.token)) })
    })
  }
}
