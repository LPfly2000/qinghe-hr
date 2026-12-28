import { randomUUID } from 'node:crypto'
import { day, ensure, now } from './db.js'
import { pageBounds, term } from './access.js'
import { notice } from './flows.js'

// One series is a living policy, one id is a specific edition. Optimistic version numbers
// are separate from edition numbers. A receipt can only ever refer to one immutable edition.
export function policySchema(db, exec) {
  exec(`
 CREATE TABLE IF NOT EXISTS policy_versions(
   id TEXT PRIMARY KEY, series INTEGER NOT NULL, edition INTEGER NOT NULL, version INTEGER NOT NULL DEFAULT 1,
   title TEXT NOT NULL, category TEXT NOT NULL, content TEXT NOT NULL, summary TEXT NOT NULL,
   scopes TEXT NOT NULL CHECK(json_valid(scopes) AND json_type(scopes)='array'),
   effectiveOn TEXT NOT NULL,expiresOn TEXT,
   status TEXT NOT NULL CHECK(status IN ('草稿','已发布','已撤回','已作废')),
   author TEXT NOT NULL,createdAt TEXT NOT NULL,editor TEXT NOT NULL,updatedAt TEXT NOT NULL,
   publisher TEXT,publishedAt TEXT,notifiedAt TEXT,withdrawnAt TEXT,withdrawnBy TEXT,reason TEXT,
   UNIQUE(series,edition));
 CREATE UNIQUE INDEX IF NOT EXISTS policy_single_draft ON policy_versions(series) WHERE status='草稿';
 CREATE INDEX IF NOT EXISTS policy_effective ON policy_versions(status,effectiveOn,expiresOn);
 CREATE INDEX IF NOT EXISTS policy_pending_send ON policy_versions(effectiveOn) WHERE status='已发布' AND notifiedAt IS NULL;
 CREATE TABLE IF NOT EXISTS policy_receipts(
   policyId TEXT NOT NULL REFERENCES policy_versions(id),employeeId TEXT NOT NULL REFERENCES employees(id),
   name TEXT NOT NULL,code TEXT NOT NULL,department TEXT NOT NULL,acknowledgedAt TEXT NOT NULL,
   PRIMARY KEY(policyId,employeeId)) WITHOUT ROWID;
 CREATE INDEX IF NOT EXISTS policy_receipt_employee ON policy_receipts(employeeId,policyId);
 CREATE TABLE IF NOT EXISTS policy_deliveries(
   policyId TEXT NOT NULL REFERENCES policy_versions(id),employeeId TEXT NOT NULL REFERENCES employees(id),
   kind TEXT NOT NULL CHECK(kind IN ('发布','提醒')),sentOn TEXT NOT NULL,actor TEXT NOT NULL,sentAt TEXT NOT NULL,
   PRIMARY KEY(policyId,employeeId,kind,sentOn)) WITHOUT ROWID;
 CREATE TABLE IF NOT EXISTS policy_events(
   id TEXT PRIMARY KEY,policyId TEXT NOT NULL REFERENCES policy_versions(id),actor TEXT NOT NULL,
   actorId TEXT,action TEXT NOT NULL,note TEXT NOT NULL,createdAt TEXT NOT NULL);
 CREATE INDEX IF NOT EXISTS policy_events_doc ON policy_events(policyId,createdAt);
 CREATE TRIGGER IF NOT EXISTS policy_locked BEFORE UPDATE OF title,category,content,summary,scopes,effectiveOn,expiresOn,
   editor,updatedAt,publisher,publishedAt ON policy_versions WHEN OLD.status<>'草稿'
   BEGIN SELECT RAISE(ABORT,'已发布制度内容不可更改'); END;
 CREATE TRIGGER IF NOT EXISTS policy_number_locked BEFORE UPDATE OF id,series,edition,author,createdAt ON policy_versions
   BEGIN SELECT RAISE(ABORT,'制度编号和创建信息不可更改'); END;
 CREATE TRIGGER IF NOT EXISTS policy_status_locked BEFORE UPDATE OF status ON policy_versions WHEN
   NOT ((OLD.status='草稿' AND NEW.status IN ('已作废','已发布')) OR (OLD.status='已发布' AND NEW.status='已撤回'))
   BEGIN SELECT RAISE(ABORT,'制度状态不可回退'); END;
 CREATE TRIGGER IF NOT EXISTS policy_withdrawal_locked BEFORE UPDATE ON policy_versions WHEN OLD.status IN ('已撤回','已作废')
   BEGIN SELECT RAISE(ABORT,'历史版本不可更改'); END;
 CREATE TRIGGER IF NOT EXISTS policy_no_delete BEFORE DELETE ON policy_versions
   BEGIN SELECT RAISE(ABORT,'制度历史不可删除'); END;
 CREATE TRIGGER IF NOT EXISTS policy_no_replace BEFORE INSERT ON policy_versions WHEN
   EXISTS(SELECT 1 FROM policy_versions WHERE id=NEW.id OR (series=NEW.series AND edition=NEW.edition)
     OR (series=NEW.series AND status='草稿' AND NEW.status='草稿'))
   BEGIN SELECT RAISE(ABORT,'制度版本不可覆盖'); END;
 `)
  for (const [table, match] of [
    ['policy_receipts', 'policyId=NEW.policyId AND employeeId=NEW.employeeId'],
    [
      'policy_deliveries',
      'policyId=NEW.policyId AND employeeId=NEW.employeeId AND kind=NEW.kind AND sentOn=NEW.sentOn',
    ],
    ['policy_events', 'id=NEW.id'],
  ])
    exec(`
 CREATE TRIGGER IF NOT EXISTS ${table}_locked BEFORE UPDATE ON ${table} BEGIN SELECT RAISE(ABORT,'制度历史不可修改'); END;
 CREATE TRIGGER IF NOT EXISTS ${table}_no_delete BEFORE DELETE ON ${table} BEGIN SELECT RAISE(ABORT,'制度历史不可删除'); END;
 CREATE TRIGGER IF NOT EXISTS ${table}_no_replace BEFORE INSERT ON ${table}
   WHEN EXISTS(SELECT 1 FROM ${table} WHERE ${match}) BEGIN SELECT RAISE(ABORT,'制度历史不可覆盖'); END;
 `)
  if (db.demo && !db.one('SELECT 1 FROM policy_versions') && db.byId('employees', 'e1')) seed(db)
}
const today = () => now().slice(0, 10)
const admin = (user) => ensure(user.role === 'admin', '仅管理员可维护制度和查看确认名单', 403)
function text(value, max, required = true) {
  const s = term(value, max)
  ensure(!required || s, '请填写完整内容')
  return s
}
function date(value) {
  ensure(
    typeof value === 'string' &&
      /^20\d{2}-\d{2}-\d{2}$/.test(value) &&
      Number.isFinite(Date.parse(value)) &&
      day(value, 0) === value,
    '请填写有效的日期',
  )
  return value
}
function targets(db, audience, ids) {
  ensure(audience === 'company' || audience === 'departments', '请选择发布范围')
  if (audience === 'company') {
    ensure(ids == null || (Array.isArray(ids) && !ids.length), '全公司范围不应指定部门')
    return []
  }
  ensure(
    Array.isArray(ids) &&
      ids.length >= 1 &&
      ids.length <= 500 &&
      ids.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 80) &&
      new Set(ids).size === ids.length,
    '请选择有效的部门',
  )
  const departments = db.all(
    'SELECT id,name FROM departments WHERE id IN (SELECT value FROM json_each(?)) ORDER BY rowid',
    JSON.stringify(ids),
  )
  ensure(departments.length === ids.length, '所选部门已变化，请重新选择', 409)
  return departments
}
function audit(db, user, document, action, note = '') {
  const actor = user?.name || '系统'
  db.put('policy_events', {
    id: randomUUID(),
    policyId: document.id,
    actor,
    actorId: user?.employeeId || null,
    action,
    note,
    createdAt: now(),
  })
  db.log(
    user?.username || '系统',
    '制度 · ' + action,
    '编号 ' + document.series + ' 第 ' + document.edition + ' 版 · ' + document.id,
  )
}
function seed(db) {
  const stamp = now(),
    effectiveOn = stamp.slice(0, 10)
  const production = db.one("SELECT id,name FROM departments WHERE name='生产部'")
  const examples = [
    [
      '考勤与补卡办理',
      '考勤休假',
      '漏打卡后的补卡申请、考勤核对和请假流程',
      '一、漏打卡如何补办\n忘记打卡或发现缺卡时，在工作台选择“补卡申请”，填写实际出勤日期、打卡时间和原因，提交后在审批中心查看进度。\n二、核对记录\n补卡获批后，到考勤管理查看对应日期的记录。如有疑问，请通过员工服务联系服务台。\n三、请假申请\n计划请假时，选择“请假申请”，填写假种、起止日期和事由，核对排班和额度后提交。',
    ],
    [
      '费用报销办理指引',
      '财务报销',
      '报销入口、票据核对与进度查询',
      '一、发起报销\n进入员工服务，选择“报销”，填写费用用途、金额和发生日期。提交前核对发票抬头与实际金额。\n二、票据交接\n请保留原始票据，在交接时向财务同事说明对应的申请名称，避免重复报销。\n三、进度查询\n进入员工服务的“业务记录”查看报销进度和处理回复。',
    ],
    [
      '员工资料核对与更正',
      '人事服务',
      '核对个人信息，更新联系方式，申请在职证明',
      '一、联系方式\n手机号变更后，打开员工服务中的“更正手机号”，填写新号码并核对后提交。\n二、档案核对\n发现姓名、岗位或所属部门有误时，选择“其他资料有误”，说明具体差异，由人事核实。\n三、在职证明\n在员工服务中选择“在职证明”，说明用途和希望领取的日期，再通过“我的工单”查询进展。',
    ],
    [
      '班组交接记录规范',
      '岗位协作',
      '生产部交接班记录及异常事项的跟进',
      '一、交接班记录\n交班人记录在制工单、尚未解决的问题、跟进人和计划完成时间。接班人逐项核对。\n二、异常跟进\n对未解决的异常，双方核对处理进度，明确下一步跟进人，再完成交班记录。',
      production,
    ],
    [
      '内部培训反馈收集',
      '培训发展',
      '研讨中的培训改进建议，尚未发布',
      '培训结束后，记录一项可复用的方法和一个待解决的问题，交给课程负责人汇总。',
      null,
      true,
    ],
  ]
  examples.forEach(([title, category, summary, content, unit, draft], i) => {
    if (i === 3 && !unit) return
    const released = draft ? null : stamp
    const item = {
      id: 'demo-policy-' + (i + 1),
      series: i + 1,
      edition: 1,
      title,
      category,
      summary,
      content,
      scopes: JSON.stringify(unit ? [unit] : []),
      effectiveOn,
      status: draft ? '草稿' : '已发布',
      author: '演示管理员',
      createdAt: stamp,
      editor: '演示管理员',
      updatedAt: stamp,
      publisher: draft ? null : '演示管理员',
      publishedAt: released,
      notifiedAt: released,
    }
    db.put('policy_versions', item)
    db.put('policy_events', {
      id: randomUUID(),
      policyId: item.id,
      actor: '演示管理员',
      action: draft ? '建立草稿' : '发布制度',
      note: '演示数据',
      createdAt: stamp,
    })
  })
}

// A newer edition supersedes its predecessor as of its effective day. A scheduled release
// cancelled before that day never supersedes it. A later withdrawal/expiry never revives an old text.
const register = `WITH context(today,department,employee) AS (VALUES(?,?,?)),
 documents AS (
 SELECT v.id,v.series,v.edition,v.version,v.title,v.category,v.summary,v.scopes,v.effectiveOn,v.expiresOn,v.updatedAt,v.publishedAt,
 CASE WHEN v.status<>'已发布' THEN v.status
      WHEN v.effectiveOn>ctx.today THEN '待生效'
      WHEN EXISTS(SELECT 1 FROM policy_versions later WHERE later.series=v.series AND later.edition>v.edition
        AND later.publishedAt IS NOT NULL AND later.effectiveOn<=ctx.today
        AND (later.withdrawnAt IS NULL OR substr(later.withdrawnAt,1,10)>=later.effectiveOn)) THEN '已替代'
      WHEN v.expiresOn<ctx.today THEN '已过期'
      ELSE '生效中' END AS state,
 (v.scopes='[]' OR EXISTS(SELECT 1 FROM json_each(v.scopes) s
    JOIN departments d ON d.id=json_extract(s.value,'$.id') WHERE d.name=ctx.department)) AS mine,
 r.acknowledgedAt
 FROM policy_versions v CROSS JOIN context ctx LEFT JOIN policy_receipts r ON r.policyId=v.id AND r.employeeId=ctx.employee) `
const context = (user) => [today(), user?.department || '', user?.employeeId || '']
const applicable = "state='生效中' AND mine=1"
const unavailable = '该版本当前不可查阅，请核对生效日期或联系服务台'
function describe(row, user) {
  const scopes = JSON.parse(row.scopes)
  const info = {
    ...row,
    mine: !!row.mine,
    scopeLabel: scopes.length ? scopes.map((x) => x.name).join('、') : '全公司',
  }
  if (user.role !== 'admin') {
    delete info.scopes
    info.scopeLabel = scopes.length ? user.department : '全公司'
  } else info.scopes = scopes
  return info
}
function lookup(db, user, id) {
  const version = db.one(register + 'SELECT * FROM documents WHERE id=?', ...context(user), text(id, 80))
  ensure(version && (user.role === 'admin' || (version.state === '生效中' && version.mine)), unavailable, 404)
  return version
}
function current(db, user, row) {
  const document = lookup(db, user, row.id)
  ensure(document.version === row.version, '此版本已变更，请刷新后再操作', 409)
  return document
}
function list(db, user, query) {
  const { page, limit, offset } = pageBounds(query, 50)
  const view = query.view || 'library'
  const views = {
    library: applicable,
    pending: applicable + ' AND acknowledgedAt IS NULL',
    manage: "state IN ('草稿','生效中','待生效')",
    drafts: "state='草稿'",
    scheduled: "state='待生效'",
    history: "state IN ('已撤回','已作废','已过期','已替代')",
  }
  ensure(typeof view === 'string' && Object.hasOwn(views, view), '无效的查看范围')
  if (view !== 'library' && view !== 'pending') admin(user)
  const q = term(query.q, 80).toLowerCase()
  const args = context(user)
  const summary = db.one(
    register +
      `SELECT count(*) AS library,count(*) FILTER(WHERE acknowledgedAt IS NULL) AS pending
   FROM documents WHERE ${applicable}`,
    ...args,
  )
  if (user.role === 'admin')
    Object.assign(
      summary,
      db.one(
        register +
          `SELECT count(*) FILTER(WHERE ${views.manage}) AS manage,
    count(*) FILTER(WHERE ${views.drafts}) AS drafts,count(*) FILTER(WHERE ${views.scheduled}) AS scheduled,
    count(*) FILTER(WHERE ${views.history}) AS history FROM documents`,
        ...args,
      ),
    )
  const where =
    ' FROM documents WHERE ' +
    views[view] +
    (q ? " AND instr(lower(title||' '||category||' '||summary||' '||printf('%03d',series)),?)>0" : '')
  if (q) args.push(q)
  const total = db.one(register + 'SELECT COUNT(*) AS n' + where, ...args).n
  const rows = db.all(
    register +
      'SELECT *' +
      where +
      ` ORDER BY CASE state WHEN '草稿' THEN 1 WHEN '待生效' THEN 2 ELSE 3 END,
  acknowledgedAt IS NULL DESC,COALESCE(publishedAt,updatedAt) DESC,series,edition DESC LIMIT ? OFFSET ?`,
    ...args,
    limit,
    offset,
  )
  const items = rows.map((v) => describe(v, user))
  if (view === 'manage') {
    const ids = items.filter((item) => item.state === '生效中').map((item) => item.id)
    if (ids.length) {
      const lookup = coverage(db, ids)
      for (const item of items)
        if (item.state === '生效中')
          item.progress = lookup.get(item.id) || { total: 0, confirmed: 0, blocked: 0 }
    }
  }
  return { summary, total, page, pageSize: limit, items }
}
function detail(db, user, id) {
  const item = lookup(db, user, id)
  const extra = db.one('SELECT content,publisher FROM policy_versions WHERE id=?', item.id)
  const result = { item: { ...describe(item, user), ...extra } }
  if (user.role === 'admin') {
    result.history = db.all(
      register +
        'SELECT id,edition,title,state,effectiveOn,publishedAt FROM documents WHERE series=? ORDER BY edition DESC',
      ...context(user),
      item.series,
    )
    result.events = db.all(
      'SELECT action,actor,note,createdAt FROM policy_events WHERE policyId=? ORDER BY rowid DESC LIMIT 60',
      item.id,
    )
    Object.assign(
      result.item,
      db.one(
        'SELECT author,createdAt,editor,withdrawnBy,withdrawnAt,reason FROM policy_versions WHERE id=?',
        item.id,
      ),
    )
  }
  return result
}

function coverage(db, ids) {
  // One aggregate for the selected editions. Names and receipt times stay in the admin-only roster.
  const figures = db.all(
    `SELECT v.id,count(*) AS total,count(r.employeeId) AS confirmed,
       count(*) FILTER (WHERE r.employeeId IS NULL AND a.username IS NULL) AS blocked
      FROM policy_versions v JOIN employees e ON e.status<>'离职' AND e.hireDate<=?
      LEFT JOIN accounts a ON a.employeeId=e.id AND a.disabled=0
      LEFT JOIN policy_receipts r ON r.policyId=v.id AND r.employeeId=e.id
      WHERE v.id IN (SELECT value FROM json_each(?))
        AND (v.scopes='[]' OR e.department IN (SELECT d.name FROM json_each(v.scopes) s
          JOIN departments d ON d.id=json_extract(s.value,'$.id')))
      GROUP BY v.id`,
    today(),
    JSON.stringify(ids),
  )
  return new Map(figures.map(({ id, ...fields }) => [id, fields]))
}
function activeReaders(db, doc) {
  const scopes = typeof doc.scopes === 'string' ? doc.scopes : JSON.stringify(doc.scopes)
  return db.all(
    `SELECT e.id,e.code,e.name,e.department,(a.username IS NOT NULL) AS enabled,
   r.acknowledgedAt,r.name AS acknowledgedName,r.code AS acknowledgedCode,r.department AS acknowledgedDepartment,
   (SELECT max(sentAt) FROM policy_deliveries WHERE policyId=? AND employeeId=e.id AND kind='提醒') AS remindedAt
   FROM employees e
   LEFT JOIN accounts a ON a.employeeId=e.id AND a.disabled=0
   LEFT JOIN policy_receipts r ON r.policyId=? AND r.employeeId=e.id
   WHERE e.status<>'离职' AND e.hireDate<=?
   AND (?='[]' OR e.department IN (SELECT d.name FROM json_each(?) s JOIN departments d ON d.id=json_extract(s.value,'$.id')))
   ORDER BY r.acknowledgedAt IS NULL DESC,enabled DESC,e.department,e.code`,
    doc.id,
    doc.id,
    today(),
    scopes,
    scopes,
  )
}
function readers(db, user, id, summaryOnly = false) {
  admin(user)
  const doc = lookup(db, user, id)
  const open = ['生效中', '草稿', '待生效'].includes(doc.state)
  if (summaryOnly) {
    const { total, confirmed, blocked } = (open && coverage(db, [doc.id]).get(doc.id)) || {
      total: 0,
      confirmed: 0,
      blocked: 0,
    }
    return { total, confirmed, pending: total - confirmed, blocked, reachable: total - confirmed - blocked }
  }
  const rows = open ? activeReaders(db, doc) : []
  const active = new Set(rows.map((row) => row.id))
  const prior = db.all(
    'SELECT employeeId AS id,code,name,department,acknowledgedAt FROM policy_receipts WHERE policyId=? ORDER BY acknowledgedAt DESC',
    doc.id,
  )
  const archived = prior.filter((row) => !active.has(row.id)).map((row) => ({ ...row, archived: true }))
  const pending = rows.filter((row) => !row.acknowledgedAt)
  const available = pending.filter((row) => row.enabled)
  return {
    total: rows.length,
    confirmed: rows.length - pending.length,
    pending: pending.length,
    reachable: available.length,
    blocked: pending.length - available.length,
    prior: archived.length,
    items: [...rows, ...archived],
  }
}
function validateScope(db, doc) {
  const saved = JSON.parse(doc.scopes)
  const fresh = targets(
    db,
    saved.length ? 'departments' : 'company',
    saved.map((x) => x.id),
  )
  ensure(JSON.stringify(fresh) === doc.scopes, '发布部门已变化，请更新草稿并重新核对范围', 409)
}
function dateRange(body) {
  const from = date(body.effectiveOn)
  const until = body.expiresOn == null || body.expiresOn === '' ? null : date(body.expiresOn)
  ensure(from >= today(), '生效日期不能早于今天，请更新草稿')
  ensure(!until || until >= from, '失效前的最后有效日不能早于生效日期')
  return [from, until]
}
function draft(db, user, body) {
  admin(user)
  const title = text(body.title, 100)
  const category = text(body.category, 30)
  const summary = text(body.summary, 240, false)
  const content = text(body.content, 32000).replace(/\r\n?/g, '\n')
  const scopes = JSON.stringify(targets(db, body.audience, body.departmentIds))
  const [from, until] = dateRange(body)
  const stamp = now()
  ensure(!(body.id && body.sourceId), '不能同时指定草稿与修订来源')
  if (body.id != null) {
    const doc = current(db, user, body)
    ensure(doc.state === '草稿', '已发布的内容须另建修订版', 409)
    db.run(
      `UPDATE policy_versions SET title=?,category=?,summary=?,content=?,scopes=?,effectiveOn=?,expiresOn=?,
       updatedAt=?,editor=?,version=version+1 WHERE id=?`,
      title,
      category,
      summary,
      content,
      scopes,
      from,
      until,
      stamp,
      user.name,
      doc.id,
    )
    audit(db, user, doc, '修改草稿', '第 ' + (doc.version + 1) + ' 次保存')
    return { id: doc.id, version: doc.version + 1, edition: doc.edition, series: doc.series }
  }
  let series,
    edition = 1
  if (body.sourceId != null) {
    const base = current(db, user, { id: body.sourceId, version: body.sourceVersion })
    ensure(!['草稿', '待生效'].includes(base.state), '请先处理已有草稿或待生效版本', 409)
    const latest = db.one('SELECT max(edition) AS n FROM policy_versions WHERE series=?', base.series).n
    ensure(latest === base.edition, '本制度已有更新版本，请从最新版本修订', 409)
    series = base.series
    edition = latest + 1
  } else series = db.one('SELECT COALESCE(MAX(series),0)+1 AS n FROM policy_versions').n
  const doc = {
    id: randomUUID(),
    series,
    edition,
    status: '草稿',
    title,
    category,
    summary,
    content,
    scopes,
    effectiveOn: from,
    expiresOn: until,
    author: user.name,
    createdAt: stamp,
    editor: user.name,
    updatedAt: stamp,
  }
  db.put('policy_versions', doc)
  audit(
    db,
    user,
    doc,
    edition === 1 ? '创建草稿' : '新建修订稿',
    edition === 1 ? '' : '基于第 ' + (edition - 1) + ' 版',
  )
  return { id: doc.id, series, edition, version: 1 }
}
function delivery(db, user, doc, person, kind, stamp) {
  const initial = kind === '发布'
  const sentOn = stamp.slice(0, 10)
  db.run(
    'INSERT INTO policy_deliveries(policyId,employeeId,kind,sentOn,actor,sentAt) VALUES(?,?,?,?,?,?)',
    doc.id,
    person.id,
    kind,
    sentOn,
    user?.username || '系统',
    stamp,
  )
  // No policy title, content or staff names in messages. A recipient may later transfer departments.
  notice(
    db,
    person.id,
    'policy',
    doc.id,
    initial ? '新制度待确认' : '制度阅读提醒',
    '制度编号 ' + doc.series + ' · 第 ' + doc.edition + ' 版，请打开制度中心查阅原文并确认。',
  )
}
function retireNotices(db) {
  // Retire obsolete to-dos without creating any policy receipt.
  db.run(
    register +
      `UPDATE notices SET seenAt=? WHERE kind='policy' AND seenAt IS NULL
     AND target IN (SELECT id FROM documents WHERE state IN ('已替代','已撤回','已过期'))`,
    ...context(),
    now(),
  )
}
function deliverEdition(db, user, doc, roster = activeReaders(db, doc)) {
  const people = roster.filter((x) => x.enabled && !x.acknowledgedAt)
  const stamp = now()
  for (const recipient of people) delivery(db, user, doc, recipient, '发布', stamp)
  db.run('UPDATE policy_versions SET notifiedAt=? WHERE id=?', stamp, doc.id)
  audit(db, user, doc, '生效通知', '已发送 ' + people.length + ' 人')
  return people.length
}
// The first API request of a new Shanghai day triggers this. Viewing or acknowledging
// a policy is always checked against the effective day, independent of this notification job.
export function applyPolicies(db) {
  const due =
    "SELECT 1 FROM policy_versions WHERE status='已发布' AND effectiveOn<=? AND notifiedAt IS NULL LIMIT 1"
  if (
    !db.one(due, today()) &&
    !db.one("SELECT 1 FROM notices WHERE kind='policy' AND seenAt IS NULL LIMIT 1")
  )
    return 0
  return db.transaction(() => {
    retireNotices(db)
    const docs = db.all(
      register +
        `SELECT * FROM documents WHERE state='生效中' AND id IN
     (SELECT id FROM policy_versions WHERE status='已发布' AND notifiedAt IS NULL)`,
      ...context(),
    )
    return docs.reduce((n, doc) => n + deliverEdition(db, null, doc), 0)
  })
}
function publish(db, user, body) {
  admin(user)
  const doc = current(db, user, body)
  ensure(doc.state === '草稿', '请从最新草稿发布', 409)
  ensure(body.confirmed === true, '请核对发布范围并确认')
  dateRange(doc)
  validateScope(db, doc)
  const active = activeReaders(db, doc)
  const stamp = now()
  const future = doc.effectiveOn > stamp.slice(0, 10)
  db.run(
    "UPDATE policy_versions SET status='已发布',publisher=?,publishedAt=?,version=version+1 WHERE id=?",
    user.name,
    stamp,
    doc.id,
  )
  audit(
    db,
    user,
    doc,
    future ? '预约发布' : '发布制度',
    '生效日期 ' + doc.effectiveOn + '，发布时范围内 ' + active.length + ' 人',
  )
  if (!future && doc.edition > 1) retireNotices(db)
  const sent = future ? 0 : deliverEdition(db, user, doc, active)
  return { id: doc.id, version: doc.version + 1, state: future ? '待生效' : '生效中', sent }
}
function withdraw(db, user, body) {
  admin(user)
  const doc = current(db, user, body)
  ensure(['待生效', '生效中', '草稿'].includes(doc.state), '此版本已结束', 409)
  const reason = text(body.reason, 300)
  const state = doc.state === '草稿' ? '已作废' : '已撤回'
  db.run(
    'UPDATE policy_versions SET status=?,withdrawnAt=?,withdrawnBy=?,reason=?,version=version+1 WHERE id=?',
    state,
    now(),
    user.name,
    reason,
    doc.id,
  )
  db.run("UPDATE notices SET seenAt=? WHERE target=? AND kind='policy' AND seenAt IS NULL", now(), doc.id)
  audit(db, user, doc, doc.state === '草稿' ? '作废草稿' : '撤回制度', reason)
  return { id: doc.id, version: doc.version + 1, state }
}
function acknowledge(db, user, body) {
  const doc = current(db, user, body)
  ensure(doc.state === '生效中' && doc.mine, unavailable, 404)
  ensure(body.confirmed === true, '请确认已阅读此版本全文')
  // Acknowledgement always uses the logged-in employee, even if the writer is an administrator.
  ensure(!Object.hasOwn(body, 'employeeId'), '只能本人确认阅读', 403)
  if (doc.acknowledgedAt) return { acknowledgedAt: doc.acknowledgedAt, duplicate: true }
  const stamp = now()
  const employee = db.byId('employees', user.employeeId)
  db.run(
    'INSERT INTO policy_receipts(policyId,employeeId,name,code,department,acknowledgedAt) VALUES(?,?,?,?,?,?)',
    doc.id,
    employee.id,
    employee.name,
    employee.code,
    employee.department,
    stamp,
  )
  db.run(
    "UPDATE notices SET seenAt=? WHERE target=? AND kind='policy' AND employeeId=? AND seenAt IS NULL",
    stamp,
    doc.id,
    user.employeeId,
  )
  db.log(user.username, '制度 · 确认阅读', '编号 ' + doc.series + ' 第 ' + doc.edition + ' 版 · ' + doc.id)
  return { acknowledgedAt: stamp, duplicate: false }
}
function remind(db, user, body) {
  admin(user)
  const doc = current(db, user, body)
  ensure(doc.state === '生效中', '仅可提醒仍在生效的制度', 409)
  const ids = body.employeeIds
  ensure(
    Array.isArray(ids) &&
      ids.length > 0 &&
      ids.length <= 500 &&
      ids.every((x) => typeof x === 'string' && x && x.length <= 80) &&
      new Set(ids).size === ids.length,
    '请选择 1 至 500 位待确认员工',
  )
  const requested = new Set(ids)
  const stamp = now(),
    date = stamp.slice(0, 10)
  const selected = activeReaders(db, doc).filter(
    (person) =>
      requested.has(person.id) &&
      person.enabled &&
      !person.acknowledgedAt &&
      person.remindedAt?.slice(0, 10) !== date,
  )
  for (const person of selected) delivery(db, user, doc, person, '提醒', stamp)
  if (selected.length) audit(db, user, doc, '提醒未确认员工', '已发送 ' + selected.length + ' 人')
  return { sent: selected.length, skipped: ids.length - selected.length }
}

// Only quote original paragraphs. The dictionary expands a few common question forms;
// it cannot create answers, grant extra visibility or search draft/expired text.
const synonyms = [
  ['补卡', '忘记打卡', '忘打卡', '忘了打卡', '漏打卡', '缺卡', '补签'],
  ['报销', '费用报销', '费用报账', '报账'],
  ['手机号', '手机号码', '联系电话', '联系方式'],
  ['交接班', '班组交接', '换班交接'],
  ['在职证明', '工作证明'],
  ['入职', '新人报到'],
]
const tokenizer = new Intl.Segmenter('zh-CN', { granularity: 'word' })
const unused = new Set([
  '申请',
  '政策',
  '规定',
  '办理',
  '制度',
  '流程',
  '公司',
  '员工',
  '怎样',
  '需要',
  '哪些',
  '应该',
  '怎么',
  '如何',
  '可以',
  '方法',
  '是否',
  '要求',
  '办法',
  '请问',
  '有关',
  '问题',
  '一个',
  '我们',
  '为什么',
  '帮助',
  '有没有',
  '知道',
  '关于',
  '什么',
  '提交',
  '时候',
  '几天',
  '真的吗',
  '具体',
  '情况',
  '相关',
  '现在',
  '手续',
  '处理',
  '查询',
  '一下',
  '地方',
  '多少',
  '哪里',
  '能否',
])
function questionTerms(question) {
  let input = question
    .toLowerCase()
    .replace(
      /请问|能不能|怎么办|如何|怎么|请教|想知道|有多少|需要什么|还有哪些|请帮我|是什么|有什么|要不要|可不可以|怎样|在哪里|应该|我们公司|什么时候|怎么办理|申请流程/g,
      ' ',
    )
  const groups = []
  for (const alternatives of synonyms) {
    const hits = alternatives.filter((x) => input.includes(x)).sort((a, b) => b.length - a.length)
    if (hits.length) {
      groups.push(alternatives)
      for (const hit of hits) input = input.replaceAll(hit, ' ')
    }
  }
  for (const part of tokenizer.segment(input)) {
    const value = part.segment
    if (!part.isWordLike || unused.has(value) || value.length < 2 || groups.some((g) => g.includes(value)))
      continue
    groups.push([value])
  }
  return groups.slice(0, 12)
}
const contains = (line, group) => group.some((x) => line.includes(x))
function matchParagraph(row, groups) {
  const title = row.title.toLowerCase()
  const titleMatches = groups.map((g) => contains(title, g))
  let best = null
  let lineNo = 0
  for (const match of row.content.matchAll(/[^\n]+|\n/g)) {
    if (match[0] === '\n') {
      lineNo++
      continue
    }
    const raw = match[0],
      line = raw.toLowerCase()
    const relevant = groups.filter((g) => contains(line, g))
    if (!relevant.length) continue
    const coverage = groups.filter((g, i) => titleMatches[i] || relevant.includes(g)).length / groups.length
    if (coverage < 0.6) continue
    const found = relevant.flat().filter((x) => line.includes(x))
    const near = Math.min(...found.map((x) => line.indexOf(x)))
    const weight =
      100 * coverage +
      8 * relevant.length +
      2 * titleMatches.filter(Boolean).length +
      (line.length >= 18 ? 3 : 0)
    if (best && best.weight >= weight) continue
    let start = raw.length > 250 ? Math.max(0, Math.min(near - 70, raw.length - 250)) : 0
    if (start && /[\uDC00-\uDFFF]/.test(raw[start])) start--
    let end = Math.min(start + 250, raw.length)
    if (end < raw.length && /[\uD800-\uDBFF]/.test(raw[end - 1])) end--
    best = {
      id: row.id,
      series: row.series,
      edition: row.edition,
      category: row.category,
      title: row.title,
      effectiveOn: row.effectiveOn,
      line: lineNo + 1,
      offset: match.index + start,
      text: raw.slice(start, end),
      before: start > 0,
      after: end < raw.length,
      weight,
    }
  }
  return best
}
export function ask(db, user, body) {
  const question = text(body.question, 140)
  const groups = questionTerms(question)
  const empty = { results: [], hint: '未找到足够相关的现行原文。请换用具体词语，或联系员工服务台核实。' }
  if (!groups.length) return empty
  const query =
    register +
    `SELECT d.id,d.series,d.edition,d.title,d.category,d.effectiveOn,v.content
    FROM documents d JOIN policy_versions v ON d.id=v.id
    WHERE d.state='生效中' AND d.mine=1
      AND EXISTS(SELECT 1 FROM json_each(?) t WHERE instr(lower(v.content),t.value)>0)
      AND d.id>? ORDER BY d.id LIMIT 20`
  const args = [...context(user), JSON.stringify(groups.flat())]
  let hits = []
  // Bound retained text independently of the number of company documents.
  let last = ''
  for (;;) {
    const batch = db.all(query, ...args, last)
    for (const row of batch) {
      const match = matchParagraph(row, groups)
      if (match) hits.push(match)
    }
    hits = hits
      .sort(
        (a, b) => b.weight - a.weight || b.effectiveOn.localeCompare(a.effectiveOn) || a.series - b.series,
      )
      .slice(0, 4)
    if (batch.length < 20) break
    last = batch.at(-1).id
  }
  return hits.length ? { results: hits.map(({ weight, ...citation }) => citation) } : empty
}

function personalReader(req) {
  const { mine } = req.query
  ensure(mine === undefined || mine === '1', '制度查看范围无效')
  // A personal link never resolves an administrator-only draft or withdrawn edition.
  return mine ? { ...req.user, role: 'staff' } : req.user
}
export function mountPolicies(app, db, auth) {
  app.get('/api/policies', auth, (req, res) => res.json(list(db, personalReader(req), req.query)))
  app.get('/api/policies/detail', auth, (req, res) => res.json(detail(db, personalReader(req), req.query.id)))
  app.get('/api/policies/readers', auth, (req, res) =>
    res.json(readers(db, req.user, req.query.id, req.query.summary === '1')),
  )
  // POST keeps potentially personal questions out of URLs and browser history.
  app.post('/api/policies/ask', auth, (req, res) => res.json(ask(db, req.user, req.body)))
  for (const [path, fn] of Object.entries({ draft, publish, withdraw, acknowledge, remind })) {
    app.post('/api/policies/' + path, auth, (req, res) =>
      res.json(db.transaction(() => fn(db, req.user, req.body))),
    )
  }
}
