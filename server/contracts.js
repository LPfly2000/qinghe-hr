// Keep the generic record projection compatible. Archive locations and administrative
// notes live outside extensions, which also feeds /state, the SDK and assistants.
import { randomUUID } from 'node:crypto'
import { day, ensure, now } from './db.js'
import { notice, recordEmployment } from './flows.js'

export function contractSchema(db, exec) {
  exec(`
  CREATE TABLE IF NOT EXISTS contract_files(
    id TEXT PRIMARY KEY REFERENCES extensions(id),
    number TEXT NOT NULL UNIQUE COLLATE NOCASE, archive TEXT NOT NULL,
    previousId TEXT REFERENCES contract_files(id),
    verifiedAt TEXT NOT NULL,verifiedBy TEXT NOT NULL,ended TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS contract_previous ON contract_files(previousId);
  CREATE TABLE IF NOT EXISTS contract_profiles(
    id TEXT PRIMARY KEY REFERENCES employees(id), contractEnd TEXT NOT NULL
  );
  CREATE TRIGGER IF NOT EXISTS protect_contract_profile BEFORE UPDATE OF contractEnd ON employees
    WHEN EXISTS (SELECT 1 FROM contract_profiles WHERE id=OLD.id AND contractEnd IS NOT NEW.contractEnd)
    BEGIN SELECT RAISE(ABORT,'QH_CONTRACT_MANAGED'); END;
  CREATE TABLE IF NOT EXISTS contract_events(
    id TEXT PRIMARY KEY, contractId TEXT NOT NULL REFERENCES extensions(id),
    version INTEGER NOT NULL, actor TEXT NOT NULL, actorId TEXT,
    action TEXT NOT NULL, reason TEXT NOT NULL, supplement TEXT NOT NULL,
    before TEXT, after TEXT NOT NULL, createdAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS contract_history ON contract_events(contractId,action,version);
  CREATE UNIQUE INDEX IF NOT EXISTS contract_reads ON contract_events(contractId,version) WHERE action='确认阅读';
  CREATE UNIQUE INDEX IF NOT EXISTS contract_prompts ON contract_events(contractId,substr(createdAt,1,10)) WHERE action='到期提醒';
  CREATE TRIGGER IF NOT EXISTS contract_events_update BEFORE UPDATE ON contract_events
    BEGIN SELECT RAISE(ABORT,'合同历史不可更改'); END;
  CREATE TRIGGER IF NOT EXISTS contract_events_delete BEFORE DELETE ON contract_events
    BEGIN SELECT RAISE(ABORT,'合同历史不可删除'); END;
  CREATE TRIGGER IF NOT EXISTS contract_events_replace BEFORE INSERT ON contract_events
    WHEN EXISTS(SELECT 1 FROM contract_events WHERE id=NEW.id OR (contractId=NEW.contractId AND action=NEW.action AND
      ((action='确认阅读' AND version=NEW.version) OR (action='到期提醒' AND substr(createdAt,1,10)=substr(NEW.createdAt,1,10)))))
    BEGIN SELECT RAISE(ABORT,'合同历史不可替换'); END;
  `)
}

const today = () => now().slice(0, 10)
const allow = (ok) => ensure(ok, '无权操作该合同', 403)
const check = (ok, message) => ensure(ok, message, 409)
const system = { name: '系统', username: '系统' }
function text(raw, label, max = 500, optional = false) {
  ensure(
    typeof raw === 'string' && raw.length <= max && (optional || raw.trim()) && !raw.includes('\0'),
    '请填写' + label + '（最多 ' + max + ' 字）',
  )
  return raw.trim()
}
function date(s) {
  ensure(
    typeof s === 'string' &&
      /^20\d\d-\d\d-\d\d$/.test(s) &&
      Number.isFinite(Date.parse(s)) &&
      day(s, 0) === s,
    '请填写有效日期（2000 至 2099 年）',
  )
  return s
}
function fields(body, allowed) {
  ensure(
    body &&
      typeof body === 'object' &&
      !Array.isArray(body) &&
      Object.keys(body).every((k) => allowed.includes(k)),
    '存在无效字段，请刷新后重试',
  )
}
function description(b) {
  const signed = date(b.signed),
    due = date(b.due)
  ensure(signed <= due, '起始日晚于到期日')
  return {
    title: text(b.title, '合同名称', 120),
    signed,
    due,
    detail: text(b.detail ?? '', '摘要', 2000, true),
  }
}
function filing(db, b, id) {
  const number = text(b.number, '合同编号', 64).normalize('NFKC').toUpperCase()
  ensure(
    /^[A-Z0-9\p{Script=Han}][A-Z0-9\p{Script=Han}_().-]{0,63}$/u.test(number),
    '合同编号请使用汉字、字母、数字、点、括号、横线或下划线',
  )
  check(
    !db.one('SELECT 1 FROM contract_files WHERE number=? AND id<>?', number, id),
    '合同编号已使用，请核对',
  )
  const archive = text(b.archive, '归档柜位或档案索引', 120, true)
  ensure(!/[\\/:\r\n<>]/.test(archive), '仅填写内部档案索引，不可填写链接或文件路径')
  return { number, archive }
}
const base = `SELECT x.id,x.employeeId,x.title,x.due,x.status,x.version,x.updated,
 json_extract(x.payload,'$.signed') signed,f.number,f.previousId,f.verifiedAt,f.ended,
 e.name,e.code,e.department,e.status empStatus,e.hireDate,e.contractEnd,e.version empVersion,
 (SELECT createdAt FROM contract_events WHERE contractId=x.id AND action='确认阅读' AND version=x.version LIMIT 1) readAt,
 (SELECT MAX(createdAt) FROM contract_events WHERE contractId=x.id AND action='到期提醒') remindedAt,
 (SELECT c.id FROM contract_files c JOIN extensions z ON z.id=c.id WHERE c.previousId=x.id AND z.status<>'已作废' LIMIT 1) nextId`
const joins = ` FROM extensions x JOIN employees e ON e.id=x.employeeId LEFT JOIN contract_files f ON f.id=x.id WHERE x.app='contract'`
function get(db, id, user = system) {
  const row = db.one(
    base + ",json_extract(x.payload,'$.detail') detail,f.archive,f.verifiedBy" + joins + ' AND x.id=?',
    text(id, '记录标识', 80),
  )
  if (user !== system && user.role !== 'admin') allow(row && row.employeeId === user.employeeId)
  ensure(row, '合同记录不存在', 404)
  return row
}
function editable(user, employeeId) {
  allow(user.role === 'admin' && user.employeeId !== employeeId)
}
function current(db, user, b) {
  const r = get(db, b.id, user)
  check(r.version === b.version, '合同已更新，请关闭后刷新')
  return r
}
function snapshot(r) {
  const {
    id,
    title,
    number,
    signed,
    due,
    detail,
    status,
    version,
    archive,
    verifiedAt,
    verifiedBy,
    ended,
    previousId,
  } = r
  return {
    id,
    title,
    number,
    signed,
    due,
    detail,
    status,
    version,
    archive,
    verifiedAt,
    verifiedBy,
    ended,
    previousId,
  }
}
function event(db, user, action, prev, row, reason = '', supplement = '', stamp = now()) {
  db.run(
    'INSERT INTO contract_events(id,contractId,version,actor,actorId,action,reason,supplement,before,after,createdAt) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    randomUUID(),
    row.id,
    row.version,
    user.name,
    user.employeeId ?? null,
    action,
    reason,
    supplement,
    prev ? JSON.stringify(snapshot(prev)) : null,
    JSON.stringify(snapshot(row)),
    stamp,
  )
  db.log(user.username, action + ' · 合同台账', row.code + ' · v' + row.version + ' · ' + row.id)
}
function save(db, user, prev, row, action, reason = '', supplement = '', stamp = now()) {
  const {
    id,
    employeeId,
    title,
    due,
    status,
    signed,
    detail,
    number,
    archive,
    previousId,
    verifiedAt,
    verifiedBy,
    ended,
  } = row
  db.put('extensions', {
    id,
    app: 'contract',
    employeeId,
    title,
    due,
    status,
    payload: JSON.stringify({ detail, signed }),
    version: (prev?.version ?? 0) + 1,
    updated: stamp,
  })
  if (number)
    db.put('contract_files', {
      id,
      number,
      archive,
      previousId: previousId || null,
      verifiedAt: verifiedAt || '',
      verifiedBy: verifiedBy || '',
      ended: ended || '',
    })
  const saved = get(db, id)
  event(db, user, action, prev, saved, reason, supplement, stamp)
  if (user.employeeId !== employeeId)
    notice(db, employeeId, 'record', id, '合同台账 · ' + action, '当前状态为' + status + '，可查看最新摘要。')
  return saved
}
const live = ['待签署', '待生效', '履行中', '需复核']
function tellAdmins(db, r, title) {
  for (const { employeeId } of db.all(
    `SELECT a.employeeId FROM accounts a JOIN employees e ON e.id=a.employeeId
 WHERE a.role='admin' AND a.disabled=0 AND e.status<>'离职' AND e.hireDate<=? AND e.id<>?`,
    today(),
    r.employeeId,
  )) {
    notice(
      db,
      employeeId,
      'record',
      r.id,
      title,
      r.code + ' ' + r.name + ' · ' + r.status + '，请核对合同台账。',
    )
  }
}
export function remindExitContracts(db, id) {
  const open = db.all(base + joins + ' AND x.employeeId=?', id).filter((r) => live.includes(r.status))
  for (const r of open) tellAdmins(db, r, '离职交接 · 合同待核对')
  return open.length
}
// Every direct /record call is a legacy registration. It cannot assign lifecycle
// states or change data after the employee is managed by the new ledger.
export function legacyContract(db, user, b) {
  allow(user.role === 'admin')
  const employeeId = text(b.employeeId, '员工', 80)
  editable(user, employeeId)
  const e = db.byId('employees', employeeId)
  allow(e)
  const prev = b.id ? current(db, user, b) : null
  if (prev) allow(prev.employeeId === employeeId)
  const info = description(b)
  check(
    !prev?.number &&
      !db.one(
        `SELECT 1 FROM extensions x JOIN contract_files f ON f.id=x.id WHERE x.employeeId=?`,
        employeeId,
      ),
    '该员工已启用合同台账，请在合同台账中维护',
  )
  check(e.status !== '离职', '离职员工请在合同台账中核对')
  check(
    b.status === '待签署' && (!prev || prev.status === '待签署'),
    '旧入口仅可登记待签署记录，其他操作请使用合同台账',
  )
  const r = save(
    db,
    user,
    prev,
    { id: prev?.id || randomUUID(), employeeId, ...info, status: b.status },
    prev ? '修订旧版登记' : '新增旧版登记',
  )
  return { ok: true, id: r.id, version: r.version }
}
function syncProfile(db, user, id, on = today()) {
  const e = db.byId('employees', id)
  const r = db.one(
    `SELECT x.due,x.status FROM extensions x JOIN contract_files f ON f.id=x.id
 WHERE x.employeeId=? AND f.verifiedAt<>'' AND x.status IN ('履行中','已到期','已续签','已终止')
 ORDER BY json_extract(x.payload,'$.signed') DESC LIMIT 1`,
    id,
  )
  if (!r) {
    // A future agreement never overwrites the manually imported current date.
    if (
      !db.one(
        "SELECT 1 FROM extensions x JOIN contract_files f ON f.id=x.id WHERE x.employeeId=? AND x.status='待生效'",
        id,
      )
    ) {
      db.run('DELETE FROM contract_profiles WHERE id=?', id)
      return
    }
  }
  const contractEnd = r ? (r.status === '已终止' ? '' : r.due) : e.contractEnd || ''
  db.put('contract_profiles', { id, contractEnd })
  if (contractEnd !== e.contractEnd) {
    db.run('UPDATE employees SET contractEnd=? WHERE id=?', contractEnd, id)
    recordEmployment(db, user, id, e, '合同台账同步', null, on)
  }
}
function start(db, user, r, stamp) {
  if (r.previousId) {
    const prev = get(db, r.previousId)
    if (prev.status !== '已续签')
      save(db, user, prev, { ...prev, status: '已续签' }, '续签衔接', '', '', stamp)
  }
}
export function applyContracts(db, stamp = now()) {
  const on = stamp.slice(0, 10)
  return db.transaction(() => {
    if (!db.one("SELECT name FROM sqlite_master WHERE type='table' AND name='extensions'")) return 0
    const changes = db.all(
      `SELECT x.id FROM extensions x JOIN contract_files f ON f.id=x.id
    WHERE x.app='contract' AND f.verifiedAt<>'' AND ((x.status='履行中' AND x.due<?) OR
    (x.status='待生效' AND json_extract(x.payload,'$.signed')<=?)) ORDER BY json_extract(x.payload,'$.signed') DESC`,
      on,
      on,
    )
    const owners = new Set()
    for (const { id } of changes) {
      const r = get(db, id)
      if (!['待生效', '履行中'].includes(r.status)) continue
      const blocked = r.status === '待生效' && (r.empStatus === '离职' || r.hireDate > r.signed)
      const status = blocked ? '需复核' : r.due < on ? '已到期' : '履行中'
      const action = blocked ? '生效受阻' : status === '履行中' ? '按期生效' : '合同到期'
      const updated = save(
        db,
        system,
        r,
        { ...r, status },
        action,
        blocked ? '员工已离职或入职日期已变更' : '',
        '',
        stamp,
      )
      if (blocked) tellAdmins(db, updated, '合同自动生效受阻')
      else if (r.status === '待生效') start(db, system, r, stamp)
      owners.add(r.employeeId)
    }
    for (const id of owners) syncProfile(db, system, id, on)
    return changes.length
  })
}

function overlap(db, r) {
  const conflict = db.one(
    `SELECT f.number FROM extensions x JOIN contract_files f ON x.id=f.id
 WHERE x.employeeId=? AND x.id<>? AND f.verifiedAt<>'' AND x.status NOT IN ('已作废','需复核')
 AND json_extract(x.payload,'$.signed')<=? AND COALESCE(NULLIF(f.ended,''),x.due)>=?`,
    r.employeeId,
    r.id,
    r.due,
    r.signed,
  )
  check(!conflict, '与已核验合同 ' + (conflict?.number || '') + ' 的日期重叠，请先核对')
  const legacy = db.one(
    `SELECT 1 FROM extensions x LEFT JOIN contract_files f ON f.id=x.id
 WHERE x.employeeId=? AND x.id<>? AND x.app='contract' AND f.id IS NULL AND x.status='履行中'
 AND json_extract(x.payload,'$.signed')<=? AND x.due>=?`,
    r.employeeId,
    r.id,
    r.due,
    r.signed,
  )
  check(!legacy, '存在日期重叠的旧版履行中记录，请先核对旧记录')
}
function dates(r, emp) {
  check(emp.status !== '离职', '离职员工仅可办理终止、作废或补充说明')
  ensure(emp.hireDate <= r.signed, '合同起始日早于入职日')
  ensure(r.due >= today(), '新登记或修订的合同到期日不得早于今天')
}
function fresh(b, emp) {
  check(b.empVersion === emp.version, '员工档案已变更，请关闭后刷新')
}
const infoKeys = ['title', 'signed', 'due', 'detail', 'number', 'archive']
const token = ['id', 'version']
function register(db, user, b, renew) {
  fields(b, [...infoKeys, 'empVersion', ...(renew ? [...token, 'reason'] : ['employeeId'])])
  const parent = renew ? current(db, user, b) : null
  const employeeId = parent?.employeeId || text(b.employeeId, '员工', 80)
  editable(user, employeeId)
  const emp = db.byId('employees', employeeId)
  allow(emp)
  fresh(b, emp)
  const id = randomUUID()
  const row = {
    id,
    employeeId,
    previousId: parent?.id,
    ...description(b),
    ...filing(db, b, id),
    status: '待签署',
  }
  dates(row, emp)
  let reason = ''
  if (parent) {
    check(
      parent.verifiedAt && ['履行中', '已到期'].includes(parent.status) && !parent.nextId,
      '原合同未核验或已有续签记录',
    )
    ensure(row.signed > parent.due, '续签须在原合同到期后的日期开始')
    reason = text(b.reason ?? '', '间隔原因', 500, row.signed === day(parent.due, 1))
  }
  overlap(db, row)
  return save(db, user, null, row, renew ? '登记续签' : '登记合同', reason)
}
function update(db, user, b, action) {
  const r = current(db, user, b)
  if (action === 'read') {
    fields(b, token)
    allow(user.employeeId === r.employeeId)
    check(!r.readAt, '当前版本已确认阅读')
    event(db, user, '确认阅读', r, r)
    return r
  }
  editable(user, r.employeeId)
  const emp = db.byId('employees', r.employeeId)
  const stamp = now(),
    on = stamp.slice(0, 10)
  const why = () => text(b.reason, '处理原因')
  let result
  if (action === 'supplement') {
    fields(b, [...token, 'supplement'])
    return save(db, user, r, r, '补充说明', '', text(b.supplement, '补充说明', 1000))
  }
  if (action === 'archive') {
    fields(b, [...token, 'number', 'archive', 'empVersion', 'reason', 'verified'])
    fresh(b, emp)
    check(
      !r.number &&
        (['已续签', '已终止', '已到期'].includes(r.status) || (r.status === '履行中' && r.due < on)),
      '仅可归档旧版历史记录',
    )
    ensure(b.verified === true, '请先核对历史资料')
    const status = r.status === '履行中' ? '已到期' : r.status
    // A historic registration is not evidence of the current contract.
    return save(db, user, r, { ...r, ...filing(db, b, r.id), status }, '旧版历史归档', why())
  }
  if (action === 'correct') {
    fields(b, [...token, ...infoKeys, 'empVersion', 'reason', 'verified'])
    fresh(b, emp)
    check(['待签署', '待生效', '履行中'].includes(r.status), '此状态只可补充说明')
    const row = { ...r, ...description(b), ...filing(db, b, r.id) }
    dates(row, emp)
    if (r.previousId) ensure(row.signed > get(db, r.previousId).due, '续签须晚于原合同到期日')
    if (r.nextId) check(row.due === r.due, '已有续签，请先核对后续合同')
    if (r.status !== '待签署') {
      ensure(b.verified === true, '请核对归档依据并确认')
      const stage = row.signed <= on ? '履行中' : '待生效'
      ensure(!r.number || r.status === stage, '更正不能改变生效阶段')
      row.status = stage
      Object.assign(row, { verifiedAt: stamp, verifiedBy: user.name })
    }
    check(!r.number || infoKeys.some((k) => r[k] !== row[k]), '内容未变更')
    overlap(db, row)
    result = save(db, user, r, row, r.number ? '更正合同' : '接管旧版合同', why())
  } else if (action === 'verify') {
    fields(b, [...token, 'empVersion', 'verified'])
    fresh(b, emp)
    check(r.number && r.status === '待签署', '请先登记编号并核对待签署记录')
    ensure(b.verified === true, '请核对编号、日期和归档依据并确认')
    dates(r, emp)
    overlap(db, r)
    const status = r.signed <= on ? '履行中' : '待生效'
    result = save(
      db,
      user,
      r,
      { ...r, status, verifiedAt: stamp, verifiedBy: user.name },
      status === '履行中' ? '核验生效' : '核验待生效',
    )
    if (status === '履行中') start(db, user, r, stamp)
  } else if (action === 'terminate') {
    fields(b, [...token, 'empVersion', 'reason', 'ended'])
    fresh(b, emp)
    check(r.status === '履行中' && !r.nextId, '仅可终止无后续合同的履行中记录')
    const ended = date(b.ended)
    ensure(r.signed <= ended && ended <= r.due && ended <= on, '终止日期须在合同期限内且不得晚于今天')
    result = save(db, user, r, { ...r, status: '已终止', ended }, '终止合同', why())
  } else if (action === 'void') {
    fields(b, [...token, 'empVersion', 'reason'])
    fresh(b, emp)
    check(['待签署', '待生效', '需复核'].includes(r.status) && !r.nextId, '仅未生效且无后续的合同可以作废')
    result = save(db, user, r, { ...r, status: '已作废' }, '作废合同', why())
  } else ensure(false, '未知操作')
  if (result.number) syncProfile(db, user, r.employeeId, on)
  return result
}
function remind(db, user, body) {
  fields(body, ['items', 'days'])
  const { items, days } = body
  ensure(
    [7, 30, 60, 90].includes(days) && Array.isArray(items) && items.length > 0 && items.length <= 500,
    '请选择 1 至 500 条到期记录',
  )
  const stamp = now(),
    on = stamp.slice(0, 10)
  let sent = 0,
    noAccount = 0
  for (const item of items) {
    fields(item, token)
    const r = current(db, user, item)
    editable(user, r.employeeId)
    check(
      r.empStatus !== '离职' &&
        r.status === '履行中' &&
        r.verifiedAt &&
        !r.nextId &&
        r.due >= on &&
        r.due <= day(on, days),
      '仅支持临期、履行中且尚未登记续签的合同，请刷新核对',
    )
    if (r.remindedAt?.startsWith(on)) continue
    notice(
      db,
      r.employeeId,
      'record',
      r.id,
      '合同即将到期',
      '合同 ' + r.number + ' 到期日为 ' + r.due + '，请与人事确认后续安排。',
    )
    event(db, user, '到期提醒', r, r, '', '', stamp)
    sent++
    if (!db.one('SELECT 1 FROM accounts WHERE employeeId=? AND disabled=0', r.employeeId)) noAccount++
  }
  return { sent, skipped: items.length - sent, noAccount }
}
function publicInfo(row) {
  if (!row) return null
  const { archive, verifiedBy, empVersion, contractEnd, ...allowed } = row
  return allowed
}
export function mountContracts(app, db, auth) {
  // extensions is created when the application is mounted, after db migrations.
  db.run(`CREATE TRIGGER IF NOT EXISTS protect_contract_start BEFORE UPDATE OF hireDate ON employees
    WHEN NEW.hireDate>OLD.hireDate AND EXISTS(
      SELECT 1 FROM extensions x JOIN contract_files f ON f.id=x.id WHERE x.app='contract' AND x.employeeId=OLD.id
      AND f.verifiedAt<>'' AND x.status IN ('履行中','待生效') AND json_extract(x.payload,'$.signed')<NEW.hireDate)
    BEGIN SELECT RAISE(ABORT,'QH_CONTRACT_MANAGED'); END`)
  app.get('/api/contracts', auth, (req, res) => {
    const admin = req.user.role === 'admin'
    const rows = admin
      ? db.all(base + joins + ' ORDER BY x.due,x.rowid DESC')
      : db
          .all(base + joins + ' AND x.employeeId=? ORDER BY x.due DESC,x.rowid DESC', req.user.employeeId)
          .map(publicInfo)
    const manual = admin
      ? db
          .all(
            `SELECT e.id FROM employees e WHERE e.status<>'离职' AND NOT EXISTS(
     SELECT 1 FROM extensions x JOIN contract_files f ON f.id=x.id
     WHERE x.employeeId=e.id AND x.app='contract' AND x.status IN ('履行中','已到期') AND f.verifiedAt<>''
   ) ORDER BY NULLIF(e.contractEnd,'') IS NULL,e.contractEnd,e.code`,
          )
          .map((e) => e.id)
      : []
    res.json({ rows, manual })
  })
  app.get('/api/contracts/detail', auth, (req, res) => {
    const user = req.user,
      admin = user.role === 'admin'
    const r = get(db, req.query.id, user)
    const events = db
      .all('SELECT * FROM contract_events WHERE contractId=? ORDER BY rowid DESC', r.id)
      .map((ev) => {
        const before = JSON.parse(ev.before),
          after = JSON.parse(ev.after)
        if (admin) return { ...ev, before, after }
        const { id, action, version, createdAt, supplement } = ev
        return {
          id,
          action,
          version,
          createdAt,
          supplement,
          before: publicInfo(before),
          after: publicInfo(after),
        }
      })
    const related = db.all(base + joins + ' AND x.employeeId=? ORDER BY signed DESC', r.employeeId)
    res.json({ row: admin ? r : publicInfo(r), events, related: admin ? related : related.map(publicInfo) })
  })
  for (const action of [
    'create',
    'renew',
    'archive',
    'correct',
    'verify',
    'terminate',
    'void',
    'supplement',
    'read',
    'remind',
  ]) {
    app.post('/api/contracts/' + action, auth, (req, res) => {
      const { user, body } = req
      if (action !== 'read') allow(user.role === 'admin')
      res.json(
        db.transaction(() => {
          if (action === 'remind') return remind(db, user, body)
          const r = ['create', 'renew'].includes(action)
            ? register(db, user, body, action === 'renew')
            : update(db, user, body, action)
          return { ok: true, id: r.id, version: r.version, status: r.status }
        }),
      )
    })
  }
}
