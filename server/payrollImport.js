import {captureAccess} from './accessAudit.js'
import {mountPayPlans} from './payPlans.js'
import { mountPiecePayroll } from './piecework.js'
import { createHash, randomUUID } from 'node:crypto'
import { day, ensure, now } from './db.js'
import { monthBounds, term } from './access.js'
import { getSettings } from './flows.js'
import { assertMonthOpen } from './migrations.js'
import {
  computePay,
  editablePay,
  fen,
  yuan,
  payLabel,
  paySide,
  isPaySummary,
  payImportHeaders,
} from '../shared/pay.js'

export function payrollImportSchema(db, exec) {
  exec(`
    CREATE TABLE IF NOT EXISTS pay_import_checks(
      id TEXT PRIMARY KEY,actorId TEXT NOT NULL,username TEXT NOT NULL,month TEXT NOT NULL,
      sheetHash TEXT NOT NULL,planHash TEXT NOT NULL,expires INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pay_imports(
      id TEXT PRIMARY KEY,actorId TEXT NOT NULL,username TEXT NOT NULL,actor TEXT NOT NULL,
      month TEXT NOT NULL,createdAt TEXT NOT NULL,sheetHash TEXT NOT NULL,
      reason TEXT NOT NULL,summary TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS pay_imports_month ON pay_imports(month,createdAt);
    CREATE TRIGGER IF NOT EXISTS pay_imports_update BEFORE UPDATE ON pay_imports
      BEGIN SELECT RAISE(ABORT,'工资导入记录不可修改'); END;
    CREATE TRIGGER IF NOT EXISTS pay_imports_delete BEFORE DELETE ON pay_imports
      BEGIN SELECT RAISE(ABORT,'工资导入记录不可删除'); END;
    CREATE TRIGGER IF NOT EXISTS pay_imports_reuse BEFORE INSERT ON pay_imports
      WHEN EXISTS(SELECT 1 FROM pay_imports WHERE id=NEW.id)
      BEGIN SELECT RAISE(ABORT,'工资导入记录不可替换'); END;
  `)
}

export function mountPayrollImport(app, db, auth, hooks) {
  mountPayPlans(app,db,auth,{...hooks,preview,commit,context,receiptSummary,columns})
  mountPiecePayroll(app, db, auth, { ...hooks, preview, commit, context, receiptSummary })
  const root = '/api/payroll/import/'
  function hr(user) {
    ensure(user.role === 'admin', '仅管理员可导入和核对工资变量', 403)
  }
  app.get(root + 'batch', auth, (req, res) => {
    hr(req.user)
    res.json(batchView(db, req.user, req.query.id, req.method!=='HEAD'))
  })
  app.get(root + 'history', auth, (req, res) => {
    hr(req.user)
    const { month } = req.query
    monthBounds(month)
    const history = db.all(
      'SELECT id,actor,createdAt,reason,summary FROM pay_imports WHERE month=? ORDER BY rowid DESC LIMIT 50',
      month,
    )
    res.json({ history: history.map((x) => ({ ...x, summary: receiptSummary(x.summary) })) })
  })
  for (const [path, fn] of Object.entries({ template, preview, commit })) {
    app.post(root + path, auth, (req, res) => {
      hr(req.user)
      monthBounds(req.body.month)
      const out = db.transaction(() => fn(db, req.user, req.body, hooks, req.token))
      res.json({ ok: true, ...out })
    })
  }
}

const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const source = '导入工资变量'
const aliases = new Map([
  ['员工工号', '工号'],
  ['员工姓名', '姓名'],
  ['月份', '工资月份'],
  ['计薪月份', '工资月份'],
])
const canonical = (text) => aliases.get(text) || payLabel(text)
const fields = new Set(['工号', '工资月份', '姓名', '部门'])
const codeKey = (code) => code.trim().toLowerCase()

function columns(sheet) {
  ensure(Array.isArray(sheet) && sheet.length > 1 && sheet.length <= 501, '请提供表头及 1 至 500 行工资变量')
  const header = sheet[0]
  ensure(
    Array.isArray(header) && header.length >= 3 && header.length <= 44,
    '需要工号、工资月份和 1 至 40 项工资变量',
  )
  const keys = new Map(),
    items = []
  header.forEach((value, index) => {
    ensure(
      typeof value === 'string' && value.trim() && value.length <= 64,
      '第 ' + (index + 1) + ' 列表头为空或过长',
    )
    const text = value.trim()
    const match = /^(增发|扣减)[:：](.*)$/u.exec(text)
    const label = canonical(match ? match[2].trim() : text)
    ensure(!keys.has(label), '第 ' + (index + 1) + ' 列重复或别名冲突，项目为 ' + label)
    keys.set(label, index)
    if (!match && fields.has(label)) return
    ensure(!isPaySummary(label) && !fields.has(label), '禁止导入或重复计算「' + label + '」')
    const side = match ? (match[1] === '增发' ? 'plus' : 'minus') : paySide(label)
    ensure(side, '无法识别「' + text + '」，请使用标准列名或“增发:名称”“扣减:名称”')
    ensure(!paySide(label) || paySide(label) === side, '项目增减方向与标准不符，项目为 ' + label)
    ensure(
      label &&
        label.length <= 32 &&
        !/^[=+@-]|[:：\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/u.test(label),
      '第 ' + (index + 1) + ' 列的工资项目名称无效',
    )
    items.push({ index, label, side })
  })
  ensure(
    keys.has('工号') && keys.has('工资月份') && items.length > 0 && items.length <= 40,
    '必须包含工号、工资月份和 1 至 40 项工资变量',
  )
  for (const row of sheet.slice(1)) {
    ensure(
      Array.isArray(row) && row.length <= 80 && row.every((v) => typeof v === 'string' && v.length <= 256),
      '请按文本传入单元格，每格不超过 256 字',
    )
  }
  return { keys, items, rows: sheet.slice(1), width: header.length }
}

// A template is a safe list of eligible staff. Only drafts last written by our
// two known system paths are editable. Older records fail closed.
function context(db, user, { month, department }, hooks) {
  const { list } = hooks.eligible(db, user, { month, department }, true)
  const settings = getSettings(db)
  const oldById = new Map(
    db
      .all(
        `SELECT p.*,m.entryBy,m.components,m.issue,m.revision,
    v.id eventId,v.action,v.after,v.actorId,
    EXISTS(SELECT 1 FROM pay_proposals a WHERE a.id=p.id) pending
    FROM payroll p LEFT JOIN pay_meta m ON m.id=p.id
    LEFT JOIN pay_events v ON v.rowid=(SELECT ev.rowid FROM pay_events ev WHERE ev.slipId=p.id ORDER BY ev.rowid DESC LIMIT 1)
    WHERE p.month=?`,
        month,
      )
      .map((row) => [row.employeeId, row]),
  )
  function protection(old) {
    if (!old) return ''
    if (old.status !== '草稿') return old.status + '工资单受保护，请单独处理'
    if (old.issue || old.pending) return '有发布或更正历史，禁止批量变更'
    if (![source, '批量生成工资草稿'].includes(old.action) || !old.actorId || old.actorId !== old.entryBy)
      return '人工草稿或来源未验证，请单独编辑'
    if (settings.dualPay && old.entryBy !== user.employeeId) return '双人核薪已开启，请由原制单人继续导入'
    let after
    try {
      after = JSON.parse(old.after)
    } catch {
      return '草稿历史不可读取，请先核查'
    }
    if (
      !after ||
      ['base', 'bonus', 'deduction', 'total', 'month', 'status'].some((key) => old[key] !== after[key]) ||
      JSON.stringify(after.components) !== old.components
    )
      return '草稿与最后一条变更记录不符，请核查'
    return ''
  }
  return { list, oldById, protection, settings }
}
function template(db, user, body, hooks) {
  const { list, oldById, protection } = context(db, user, body, hooks)
  const people = list.filter((e) => !protection(oldById.get(e.id)))
  ensure(people.length <= 500, '符合条件的人员超过 500 人，请按部门下载')
  const skipped = list.length - people.length
  const sheet = [
    payImportHeaders,
    ...people.map((e) => [
      e.code,
      e.name,
      e.department,
      body.month,
      ...payImportHeaders.slice(4).map(() => ''),
    ]),
  ]
  db.log(user.username, '下载工资变量模板', body.month + ' · ' + people.length + ' 人')
  return { sheet, skipped }
}
const amounts = (pay) => ({
  base: fen(pay.base),
  bonus: fen(pay.bonus),
  deduction: fen(pay.deduction),
  total: fen(pay.total),
})
function summarize(results, items) {
  const totals = {
    count: 0,
    created: 0,
    updated: 0,
    replacements: 0,
    errors: 0,
    warnings: 0,
    noReviewer: 0,
    skipped: 0,
    unchanged: 0,
    before: 0,
    base: 0,
    bonus: 0,
    deduction: 0,
    total: 0,
    compared: 0,
    previous: 0,
    comparable: 0,
  }
  const inputs = new Map(
    items.map(({ label, side }) => [label, { label, side, count: 0, before: 0, after: 0 }]),
  )
  for (const r of results) {
    if (r.errors.length) {
      totals.errors++
      continue
    }
    if (!r.after) {
      totals.skipped++
      continue
    }
    if (r.status === '不变') {
      totals.unchanged++
      continue
    }
    if (r.warnings.length) totals.warnings++
    if (r.noReviewer) totals.noReviewer++
    totals.count++
    if (r.before) totals.updated++
    else totals.created++
    if (r.replacing) totals.replacements++
    totals.before += r.before?.total ?? 0
    for (const [key, value] of Object.entries(r.after)) totals[key] += value
    if (r.previous != null) {
      totals.compared++
      totals.previous += r.previous
      totals.comparable += r.after.total
    }
    for (const { label, before, after } of r.changes) {
      const sum = inputs.get(label)
      sum.count++
      sum.before += before ?? 0
      sum.after += after
    }
  }
  return { ...totals, items: [...inputs.values()].filter((x) => x.count) }
}

function plan(db, user, { month, sheet }, hooks, session) {
  const { keys, items, rows, width } = columns(sheet)
  const { list, oldById, protection, settings } = context(db, user, { month }, hooks)
  const reviewers = settings.dualPay ? hooks.payReviewers(db, user.employeeId) : []
  const priorMonth = day(month + '-01', -1).slice(0, 7)
  const prior = new Map(
    db
      .all("SELECT employeeId,id,version,total FROM payroll WHERE month=? AND status='已发布'", priorMonth)
      .map((x) => [x.employeeId, x]),
  )
  const all = new Map()
  for (const e of db.all('SELECT id,code FROM employees')) {
    const key = codeKey(e.code)
    all.set(key, all.has(key) ? null : e.id)
  }
  const byId = new Map(list.map((e) => [e.id, e]))
  const get = (row, key) => row[keys.get(key)]?.trim() ?? ''
  const occurrences = new Map()
  for (const row of rows) {
    const key = codeKey(get(row, '工号'))
    occurrences.set(key, (occurrences.get(key) || 0) + 1)
  }
  const writes = [],
    witnesses = []
  const results = rows.map((row, index) => {
    const code = get(row, '工号'),
      key = codeKey(code)
    const errors = [],
      warnings = []
    const r = { line: index + 2, code, name: '', status: '错误', warnings, errors }
    if (row.length !== width) errors.push('列数与表头不一致，请核对分隔符及空列')
    if (get(row, '工资月份') !== month) errors.push('工资月份必须为 ' + month)
    if (!code) errors.push('请填写工号')
    else if (!all.has(key)) errors.push('未找到工号')
    else if (!all.get(key)) errors.push('档案工号不唯一')
    if (occurrences.get(key) > 1) errors.push('工号在文件中重复')
    const employee = byId.get(all.get(key))
    if (!employee && all.get(key)) errors.push('该月不在可计薪期间，请核对入离职日期及已批准的离职计划')
    if (employee) {
      r.name = employee.name
      r.department = employee.department
      for (const [label, field] of [
        ['姓名', 'name'],
        ['部门', 'department'],
      ]) {
        if (get(row, label) && get(row, label) !== employee[field]) errors.push(label + '与档案不符')
      }
    }
    const values = []
    for (const { index, label, side } of items) {
      const value = row[index]?.trim()
      if (value) {
        try {
          values.push({ label, side, after: fen(value, label) })
        } catch (err) {
          if (err.status !== 400) throw err
          errors.push(err.message)
        }
      }
    }
    if (errors.length) return r
    if (!values.length) {
      r.status = '空白'
      return r
    }
    const old = oldById.get(employee.id)
    const issue = protection(old)
    if (issue) {
      errors.push(issue)
      return r
    }
    if (
      !hooks.piecework &&
      values.some((x) => x.label === '计件工资') &&
      db.one(
        "SELECT 1 FROM extensions x JOIN piece_work w ON w.id=x.id WHERE x.employeeId=? AND x.due>=? AND x.due<? AND x.status IN ('已核对','已入薪') LIMIT 1",
        employee.id,
        ...monthBounds(month),
      )
    ) {
      errors.push('已有核对过的工序报工，请从计件记录核对入薪，避免重复填写计件工资')
      return r
    }
    const previous = prior.get(employee.id)
    witnesses.push([employee, old, previous])
    try {
      const components = old ? JSON.parse(old.components) : []
      const draft = old
        ? editablePay(old, components)
        : { base: employee.base, bonus: 0, deduction: 0, components }
      // Only trusted trial rules may retire their own previously posted lines.
      // First calculate the non-itemised balance with the complete old set.
      const removed = hooks.retireSources?.get(employee.id) || []
      for (const prior of removed) {
        const index = components.findIndex(x=>x.label===prior.label)
        const line = components[index]
        ensure(line && line.side===prior.side && fen(line.amount)===prior.amount,
          '旧项目「'+prior.label+'」已另行调整，不能自动移除。请先核对当前草稿和试算记录')
        components.splice(index,1)
      }
      r.retained = components
        .filter((x) => !values.some((v) => v.label === x.label))
        .map((x) => ({ ...x, amount: fen(x.amount) }))
      r.before = old ? amounts(old) : null
      r.previous = previous ? fen(previous.total) : null
      r.changes = values.map(({ label, side, after }) => {
        const line = components.find((x) => x.label === label)
        ensure(!line || line.side === side, '项目「' + label + '」与原有增减方向冲突')
        const before = line ? fen(line.amount) : null
        if (line) line.amount = yuan(after)
        else components.push({ label, side, amount: yuan(after) })
        return { label, side, before, after }
      })
      r.after = amounts(computePay(draft))
      r.replacing = !!removed.length || r.changes.some((x) => x.before != null && x.before !== x.after)
      if (old && !removed.length && !r.changes.some((x) => x.before !== x.after)) {
        const changed = hooks.refreshSources?.get(employee.id)
        if (!changed?.length) {
          r.status = '不变'
          return r
        }
        r.refreshEvidence = true
        warnings.push('金额不变，仅更新试算依据 · ' + changed.join('、'))
      }
      if (employee.warning)
        warnings.push(
          !old
            ? employee.warning
            : employee.warning
                .replace('采用当前基本工资，请核实该月标准', '请核实草稿基本工资标准')
                .replace('按末次金额取值', '请核实保留的草稿金额'),
        )
      if (settings.dualPay && !reviewers.some((x) => x.employeeId !== employee.id)) {
        warnings.push('无合适复核人，可拆分制单或另设复核管理员')
        r.noReviewer = true
      }
      if (old && old.base !== employee.base) warnings.push('保留草稿基本工资，与当前月末标准不同')
      if (r.replacing) warnings.push(removed.length ? '需确认旧项目移除范围' : '将替换已导入项目')
      if (!r.after.total) warnings.push('实发为零')
      r.abnormal =
        !!previous && r.previous !== r.after.total && Math.abs(r.after.total - r.previous) * 5 >= r.previous
      if (r.abnormal) warnings.push(r.previous ? '实发较上月变动至少 20%' : '上月实发为零，本月不为零')
      r.status = r.refreshEvidence ? '更新依据' : old ? '更新' : '新增'
      writes.push({
        employee,
        old,
        line: r.line,
        row: {
          employeeId: employee.id,
          month,
          base: draft.base,
          bonus: draft.bonus,
          deduction: draft.deduction,
          components,
          status: '草稿',
        },
      })
    } catch (err) {
      if (err.status !== 400) throw err
      errors.push(err.message)
    }
    return r
  })
  const summary = summarize(results, items)
  const closure = db.one('SELECT version FROM month_closures WHERE month=?', month)
  const planHash = digest([session, settings.version, closure, witnesses, summary, results])
  return { results, summary, writes, planHash, dualPay: settings.dualPay, priorMonth }
}

function preview(db, user, body, hooks, session) {
  const { month, sheet } = body
  const { results, summary, planHash, dualPay, priorMonth } = plan(db, user, body, hooks, session)
  const response = { results, summary, dualPay, priorMonth }
  db.run('DELETE FROM pay_import_checks WHERE expires<=?', Date.now())
  if (!summary.errors && summary.count) {
    const id = randomUUID(),
      expires = Date.now() + 10 * 60 * 1000
    db.run(
      'DELETE FROM pay_import_checks WHERE actorId=? AND rowid NOT IN (SELECT rowid FROM pay_import_checks WHERE actorId=? ORDER BY rowid DESC LIMIT 9)',
      user.employeeId,
      user.employeeId,
    )
    db.put('pay_import_checks', {
      id,
      actorId: user.employeeId,
      username: user.username,
      month,
      sheetHash: digest(sheet),
      planHash,
      expires,
    })
    Object.assign(response, { token: id, expires })
  }
  db.log(
    user.username,
    '预检工资变量',
    month + ' · ' + results.length + ' 行 · 错误 ' + summary.errors + ' 行',
  )
  return response
}
function commit(db, user, body, hooks, session) {
  const { month, sheet } = body
  const id = term(body.token, 64)
  const reason = term(body.reason, 240)
  ensure(id && reason, '请先预检并填写核对说明')
  ensure(body.acknowledge === true, '请逐项核对后勾选确认')
  const used = db.byId('pay_imports', id)
  const record = used || db.byId('pay_import_checks', id)
  ensure(
    record &&
      record.actorId === user.employeeId &&
      record.username === user.username &&
      record.month === month &&
      record.sheetHash === digest(sheet),
    '预检已失效或提交内容改变，请重新预检',
    409,
  )
  if (used) {
    ensure(used.reason === reason, '此批次已提交，请核对导入记录', 409)
    return { id, month, summary: receiptSummary(used.summary), replayed: true }
  }
  assertMonthOpen(db, month)
  ensure(record.expires > Date.now(), '预检超过 10 分钟，请重新核对', 409)
  const { summary, planHash, writes } = plan(db, user, body, hooks, session)
  ensure(
    summary.count && !summary.errors && record.planHash === planHash,
    '人员、工资、月结或核薪规则已变化，未写入任何草稿，请重新预检',
    409,
  )
  ensure(!summary.replacements || body.replace === true, '请确认替换或移除旧工资项目')
  const refs = []
  for (const { employee, old, row, line } of writes) {
    const slip = hooks.writePay(db, user, employee, old?.id || randomUUID(), old, row, {
      draftSource: source,
      reason: '批次 ' + id + ' · ' + reason,
      batch: true,
    })
    const event = db.one(
      'SELECT e.id,p.version FROM pay_events e JOIN payroll p ON p.id=e.slipId WHERE e.slipId=? ORDER BY e.rowid DESC LIMIT 1',
      slip.id,
    )
    refs.push([event.id, employee.version, event.version, line])
  }
  db.put('pay_imports', {
    id,
    actorId: user.employeeId,
    actor: user.name,
    username: user.username,
    month,
    createdAt: now(),
    reason,
    sheetHash: record.sheetHash,
    summary: JSON.stringify({ ...summary, refs }),
  })
  db.run('DELETE FROM pay_import_checks WHERE id=?', id)
  db.log(
    user.username,
    '批量导入工资变量',
    month + ' · ' + id + ' · 新增 ' + summary.created + ' 份 · 更新 ' + summary.updated + ' 份',
  )
  return { id, month, summary, replayed: false }
}

// Receipts contain only event references plus versions. Reuse the immutable
// pay_events snapshots when reviewing a batch, even after a later correction.
function receiptSummary(serialized) {
  const { refs, ...summary } = JSON.parse(serialized)
  return summary
}
function batchView(db, user, importId, track=false) {
  const receipt = db.byId('pay_imports', term(importId, 64))
  ensure(receipt, '导入批次不存在', 404)
  const { refs = [], count } = JSON.parse(receipt.summary)
  ensure(refs.length === count, '原批次未保留逐人索引，请在工资单内复核历史', 409)
  const { month } = receipt
  const locked = !!db.one('SELECT 1 FROM month_closures WHERE month=? AND locked=1', month)
  const dual = getSettings(db).dualPay
  const data = db.all(
    `SELECT j.key idx,v.id eventId,v.before,v.after,v.actorId,p.id,p.employeeId,p.month,p.status,p.version,
      e.name,e.code,e.department,e.version employeeVersion,m.entryBy,p.base,p.bonus,p.deduction,p.total,m.components,m.issue,
      (SELECT id FROM pay_events WHERE slipId=p.id ORDER BY rowid DESC LIMIT 1) latest
      FROM json_each(?) j JOIN pay_events v ON v.id=json_extract(j.value,'$[0]')
      JOIN payroll p ON v.slipId=p.id JOIN employees e ON e.id=p.employeeId
      JOIN pay_meta m ON m.id=p.id WHERE v.action=? AND v.internal=1 ORDER BY j.key`,
    JSON.stringify(refs),
    source,
  )
  ensure(data.length === count, '导入批次明细不完整，请在工资单内核对', 409)
  const results = data.map((x) => {
    const [, employeeVersion, version, line] = refs[x.idx]
    const warnings = []
    let status = '可发布'
    if (x.status !== '草稿') status = x.status
    else if (
      x.latest !== x.eventId ||
      x.version !== version ||
      x.month !== month ||
      x.entryBy !== x.actorId
    ) {
      status = '已变更'
      warnings.push('后续有新操作，请在最新批次或工资单中处理')
    } else if (locked) {
      status = '受限'
      warnings.push('薪酬月份已锁定')
    } else if (dual && (user.employeeId === x.entryBy || user.employeeId === x.employeeId)) {
      status = '受限'
      warnings.push('不能复核本人制单或发给本人的工资单')
    }
    if (x.employeeVersion !== employeeVersion) {
      warnings.push('员工资料已变化，显示当前档案，请单独核对')
      if (status === '可发布') status = '已变更'
    }
    const before = JSON.parse(x.before),
      after = JSON.parse(x.after)
    const historical=amounts(after), current=amounts(x)
    const different=Object.keys(historical).some(k=>current[k]!==historical[k])
    const componentsChanged=JSON.stringify(after.components)!==x.components
    if(x.status==='已作废') warnings.push('这份工资单已作废，导入金额不能用于发放')
    else if(different||componentsChanged){
      warnings.push('当前工资单与导入时的'+(different?'金额':'项目')+'不同，请核对最新明细')
    }else if(x.status==='已发布'&&x.issue>(after.issue||0)+1)warnings.push('此后已重新发布，请核对最新工资单')
    const prior = new Map((before?.components || []).map((c) => [c.label, fen(c.amount)]))
    const labels=new Set(after.components.map(c=>c.label))
    const removed=(before?.components||[]).filter(c=>!labels.has(c.label)).map(c=>({
      label:c.label,side:c.side,before:fen(c.amount),after:0,removed:true
    }))
    if(removed.length)warnings.push('本次移除旧项目 · '+removed.map(c=>c.label).join('、'))
    return {
      line,
      id: x.id,
      code: x.code,
      name: x.name,
      department: x.department,
      status,
      errors: [],
      warnings,
      before: before ? amounts(before) : null,
      after: historical,
      current: x.status==='已作废'?null:current,
      changes: after.components.map((c) => ({
        label: c.label,
        side: c.side,
        before: prior.get(c.label) ?? null,
        after: fen(c.amount),
      })).concat(removed),
    }
  })
  if(track)captureAccess(db,user,'工资导入批次',data.map(x=>x.employeeId),{period:month})
  return { month, results, ready: results.filter((x) => x.status === '可发布').map((x) => x.id) }
}

export function assertImportBatch(db, user, id, ids) {
  const { ready } = batchView(db, user, id)
  const eligible = new Set(ready)
  ensure(
    ready.length === ids.length && ids.every((x) => eligible.has(x)),
    '可发布的批次明细已变化，请返回导入记录重新核对',
    409,
  )
}
