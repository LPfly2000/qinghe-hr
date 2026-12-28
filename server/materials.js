import { mountMobileMaterialTickets } from './mobileMaterialTickets.js'
import { createHash, randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { ensure, now } from './db.js'
import { notice } from './flows.js'
import { limits, kinds, statuses, fileKind, filename } from '../shared/materials.js'
import { pageBounds, term } from './access.js'

export function materialSchema(db, exec) {
  exec(`CREATE TABLE IF NOT EXISTS person_materials(
 id TEXT PRIMARY KEY,employeeId TEXT NOT NULL REFERENCES employees(id),kind TEXT NOT NULL,title TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('待核对','已归档','已退回','已撤回','已作废','已清理')),
 currentRev INTEGER NOT NULL CHECK(currentRev>0),version INTEGER NOT NULL DEFAULT 1,source TEXT NOT NULL,
 createdAt TEXT NOT NULL,updatedAt TEXT NOT NULL,ack TEXT);
 CREATE INDEX IF NOT EXISTS material_owner ON person_materials(employeeId,state,updatedAt);
 CREATE INDEX IF NOT EXISTS material_queue ON person_materials(state,updatedAt);
 CREATE TABLE IF NOT EXISTS material_versions(
 id TEXT PRIMARY KEY,materialId TEXT NOT NULL REFERENCES person_materials(id),rev INTEGER NOT NULL CHECK(rev>0),
 ext TEXT NOT NULL CHECK(ext IN ('pdf','png','jpg')),size INTEGER NOT NULL CHECK(size>0 AND size<=1048576),
 digest TEXT NOT NULL,createdAt TEXT NOT NULL,UNIQUE(materialId,rev));
 CREATE TABLE IF NOT EXISTS material_files(
 id TEXT PRIMARY KEY REFERENCES material_versions(id),content BLOB NOT NULL CHECK(typeof(content)='blob' AND length(content) BETWEEN 1 AND 1048576));
 CREATE TABLE IF NOT EXISTS material_events(
 id TEXT PRIMARY KEY,materialId TEXT NOT NULL REFERENCES person_materials(id),rev INTEGER NOT NULL,action TEXT NOT NULL,
 actorId TEXT NOT NULL REFERENCES employees(id),actor TEXT NOT NULL,note TEXT NOT NULL,createdAt TEXT NOT NULL,
 FOREIGN KEY (materialId,rev) REFERENCES material_versions(materialId,rev));
 CREATE INDEX IF NOT EXISTS material_history ON material_events(materialId,rev,actorId,action);
 CREATE TRIGGER IF NOT EXISTS material_identity BEFORE UPDATE OF id,employeeId,kind,title,createdAt,source ON person_materials
 BEGIN SELECT RAISE(ABORT,'材料归属及登记内容不可修改'); END;
 CREATE TRIGGER IF NOT EXISTS material_closed BEFORE UPDATE ON person_materials
 WHEN OLD.state='已清理' OR NEW.version<>OLD.version+1 OR (OLD.ack IS NOT NULL AND NEW.ack IS NOT OLD.ack)
 OR NOT ((OLD.state='待核对' AND NEW.state IN ('已退回','已撤回','已归档'))
 OR (OLD.state IN ('已退回','已撤回') AND NEW.state='待核对' AND NEW.currentRev=OLD.currentRev+1)
 OR (OLD.state='已归档' AND NEW.state='已归档' AND OLD.ack IS NULL AND NEW.ack IS NOT NULL)
 OR (OLD.state<>'已作废' AND NEW.state='已作废') OR (OLD.state='已作废' AND NEW.state='已清理'))
 BEGIN SELECT RAISE(ABORT,'材料状态不可回退'); END;
 CREATE TRIGGER IF NOT EXISTS material_blob_retention BEFORE DELETE ON material_files
 WHEN NOT EXISTS(SELECT 1 FROM material_versions v JOIN person_materials m ON m.id=v.materialId WHERE v.id=OLD.id AND m.state='已清理')
 BEGIN SELECT RAISE(ABORT,'未获清理确认'); END;
 CREATE TRIGGER IF NOT EXISTS material_blob_link BEFORE INSERT ON material_files
 WHEN NOT EXISTS(SELECT 1 FROM material_versions v JOIN person_materials m ON m.id=v.materialId WHERE v.id=NEW.id AND m.state<>'已清理' AND v.size=length(NEW.content))
 BEGIN SELECT RAISE(ABORT,'文件与材料记录不一致'); END;`)
  for (const table of ['person_materials', 'material_versions', 'material_files', 'material_events']) {
    const alt = table === 'material_versions' ? ' OR (materialId=NEW.materialId AND rev=NEW.rev)' : ''
    exec(`CREATE TRIGGER IF NOT EXISTS keep_${table}_insert BEFORE INSERT ON ${table} WHEN EXISTS(SELECT 1 FROM ${table} WHERE id=NEW.id${alt})
   BEGIN SELECT RAISE(ABORT,'人事材料不可替换'); END;`)
    if (table !== 'material_files')
      exec(`CREATE TRIGGER IF NOT EXISTS keep_${table}_history BEFORE DELETE ON ${table}
   BEGIN SELECT RAISE(ABORT,'人事材料记录不可删除'); END;`)
    if (table !== 'person_materials')
      exec(`CREATE TRIGGER IF NOT EXISTS keep_${table}_content BEFORE UPDATE ON ${table}
   BEGIN SELECT RAISE(ABORT,'人事材料记录不可修改'); END;`)
  }
}
const today = () => now().slice(0, 10)
const allow = (ok) => ensure(ok, '无权查看或处理本材料', 403)
const check = (ok, msg) => ensure(ok, msg, 409)
const digest = (data) => createHash('sha256').update(data).digest('hex')
const exact = (b, keys) =>
  ensure(
    Object.keys(b).every((k) => keys.includes(k)),
    '请核对请求字段',
  )
function text(v, label, max = 80, optional = false) {
  ensure(
    typeof v === 'string' &&
      v.length <= max &&
      (optional || v.trim()) &&
      !/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/u.test(v),
    '请填写' + label + '（最多 ' + max + ' 字）',
  )
  return v.trim()
}
const info = '请使用单一扩展名、类型匹配且不超过 1 MiB 的 PDF、JPG 或 PNG'
function read(b) {
  const ext = fileKind(b.name, b.mime)
  ensure(
    ext &&
      typeof b.base64 === 'string' &&
      b.base64.length > 0 &&
      b.base64.length <= Math.ceil(limits.file / 3) * 4,
    info,
  )
  const data = Buffer.from(b.base64, 'base64')
  ensure(data.length && data.length <= limits.file && data.toString('base64') === b.base64, info)
  return { data, ext, size: data.length, digest: digest(data) }
}
let running = 0
async function validate({ ext, data }) {
  ensure(running < 2, '正在检查其他文件，请稍后重试', 429)
  running++
  try {
    const result = await new Promise((resolve) => {
      const child = spawn(
        process.execPath,
        ['--max-old-space-size=96', fileURLToPath(new URL('./materialInspect.js', import.meta.url)), ext],
        {
          stdio: ['pipe', 'ignore', 'ignore'],
          env: {},
          windowsHide: true,
          timeout: 6000,
          killSignal: 'SIGKILL',
        },
      )
      child.once('error', () => resolve(false))
      child.once('close', (code) => resolve(code === 0))
      child.stdin.on('error', () => {})
      child.stdin.end(data)
    })
    ensure(
      result,
      '文件内容与类型不符、损坏或包含不支持的功能。请使用静态图片或无链接、表单及加密的普通 PDF。',
    )
  } finally {
    running--
  }
}
function live(db, req) {
  const u = db.one(
    `SELECT a.username,a.employeeId,a.role,e.name FROM accounts a JOIN sessions s ON s.username=a.username JOIN employees e ON e.id=a.employeeId
 WHERE s.token=? AND s.expires>? AND a.disabled=0 AND e.status<>'离职' AND e.hireDate<=?`,
    req.token,
    Date.now(),
    today(),
  )
  ensure(
    u && u.username === req.user.username && u.role === req.user.role && u.employeeId === req.user.employeeId,
    '登录权限已变化，请重新登录',
    401,
  )
  return u
}
const source = `SELECT m.*,e.name,e.code,e.department,e.status,e.version employeeVersion,v.ext,v.size FROM person_materials m JOIN employees e ON m.employeeId=e.id
 JOIN material_versions v ON v.materialId=m.id AND v.rev=m.currentRev`
function get(db, u, id, version) {
  const m = db.one(source + ' WHERE m.id=?', text(id, '材料编号'))
  allow(m && (u.role === 'admin' || m.employeeId === u.employeeId))
  if (version !== undefined) check(version === m.version, '材料已更新，请重新核对')
  return m
}
function usage(db, employeeId) {
  return db.one(
    `SELECT COALESCE(sum(v.size),0) bytes,count(*) files FROM material_versions v
 JOIN person_materials m ON m.id=v.materialId WHERE m.state<>'已清理' AND (? IS NULL OR m.employeeId=?)`,
    employeeId ?? null,
    employeeId ?? null,
  )
}
function list(db, u, q) {
  exact(q, ['employeeId', 'q', 'state', 'kind', 'page', 'pageSize'])
  const { page, limit, offset } = pageBounds(q)
  const admin = u.role === 'admin'
  const target = q.employeeId ? text(q.employeeId, '员工编号') : admin ? null : u.employeeId
  allow(admin || target === u.employeeId)
  const where = [],
    args = []
  if (target) {
    where.push('m.employeeId=?')
    args.push(target)
  }
  if (q.kind) {
    ensure(kinds.includes(q.kind), '类别无效')
    where.push('m.kind=?')
    args.push(q.kind)
  }
  if (q.state) {
    ensure(statuses.includes(q.state), '状态无效')
    where.push('m.state=?')
    args.push(q.state)
  }
  const search = term(q.q, 80)
  if (search) {
    where.push("instr(lower(e.name||' '||e.code||' '||m.title),lower(?))>0")
    args.push(search)
  }
  const sql = source + (where.length ? ' WHERE ' + where.join(' AND ') : '')
  const total = db.one('SELECT count(*) n FROM (' + sql + ')', ...args).n
  const rows = db.all(
    sql + ' ORDER BY m.updatedAt DESC,m.rowid DESC LIMIT ? OFFSET ?',
    ...args,
    limit,
    offset,
  )
  return {
    rows,
    total,
    page,
    limit,
    personal: usage(db, target || u.employeeId),
    company: admin ? usage(db) : undefined,
  }
}
function detail(db, u, q) {
  exact(q, ['id'])
  const m = get(db, u, q.id)
  const revisions = db.all(
    'SELECT id,rev,ext,size,createdAt FROM material_versions WHERE materialId=? ORDER BY rev DESC',
    m.id,
  )
  const events = db.all(
    'SELECT rev,action,actor,note,createdAt FROM material_events WHERE materialId=? ORDER BY rowid DESC',
    m.id,
  )
  const downloaded = !!db.one(
    "SELECT 1 FROM material_events WHERE materialId=? AND actorId=? AND rev=? AND action='下载文件'",
    m.id,
    u.employeeId,
    m.currentRev,
  )
  return { row: m, revisions, events, downloaded, personal: usage(db, m.employeeId) }
}
function event(db, u, m, action, note = '', rev = m.currentRev) {
  db.put('material_events', {
    id: randomUUID(),
    materialId: m.id,
    rev,
    action,
    actorId: u.employeeId,
    actor: u.name,
    note,
    createdAt: now(),
  })
  db.log(u.username, '人事材料 · ' + action, m.id + ' · V' + rev)
}
function reviewers(db, id) {
  return db.all(
    "SELECT e.id FROM accounts a JOIN employees e ON a.employeeId=e.id WHERE a.role='admin' AND a.disabled=0 AND e.status<>'离职' AND e.hireDate<=? AND e.id<>?",
    today(),
    id,
  )
}
function target(db, u, b, file) {
  ensure(Number.isInteger(b.employeeVersion), '请刷新员工档案')
  const e = db.byId('employees', text(b.employeeId, '员工编号'))
  allow(e && (u.role === 'admin' || e.id === u.employeeId))
  const own = e.id === u.employeeId
  check(e.version === b.employeeVersion, '员工档案已变化，请刷新后重新核对')
  if (own) check(reviewers(db, e.id).length, '暂无其他在岗管理员可以核对本人材料，请先补充审核账号')
  let m
  if (b.id != null) {
    allow(own)
    ensure(Number.isInteger(b.version), '缺少材料版本')
    m = get(db, u, b.id, b.version)
    allow(m.employeeId === e.id && m.source === '本人提交')
    check(['已退回', '已撤回'].includes(m.state), '本材料不可补交')
  } else {
    ensure(kinds.includes(b.kind), '请选择材料类别')
    text(b.title, '材料标题', 60)
  }
  check(
    !db.one(
      `SELECT 1 FROM material_versions v JOIN person_materials m ON v.materialId=m.id WHERE m.employeeId=? AND m.state<>'已清理' AND v.digest=?`,
      e.id,
      file.digest,
    ),
    '此员工已提交过相同文件，请核对历史版本',
  )
  for (const [id, bytes, count, label] of [
    [e.id, limits.person, limits.perPerson, '个人'],
    [null, limits.company, limits.files, '企业'],
  ]) {
    const used = usage(db, id)
    check(
      used.bytes + file.size <= bytes && used.files < count,
      label + '材料空间或件数已满，请联系管理员核实',
    )
  }
  return { e, own, m }
}
function upload(db, u, b, file) {
  const { e, own, m: old } = target(db, u, b, file)
  const stamp = now(),
    id = old?.id || randomUUID(),
    currentRev = (old?.currentRev || 0) + 1
  if (old)
    db.run(
      "UPDATE person_materials SET state='待核对',version=version+1,currentRev=?,updatedAt=? WHERE id=?",
      currentRev,
      stamp,
      id,
    )
  else
    db.put('person_materials', {
      id,
      employeeId: e.id,
      kind: b.kind,
      title: b.title.trim(),
      state: own ? '待核对' : '已归档',
      currentRev,
      source: own ? '本人提交' : '人事归档',
      updatedAt: stamp,
      createdAt: stamp,
    })
  const key = randomUUID()
  db.put('material_versions', {
    id: key,
    materialId: id,
    rev: currentRev,
    size: file.size,
    ext: file.ext,
    digest: file.digest,
    createdAt: stamp,
  })
  db.run('INSERT INTO material_files(id,content) VALUES(?,?)', key, file.data)
  const m = { id, currentRev }
  event(db, u, m, old ? '补交材料' : own ? '本人提交' : '人事归档', b.note?.trim())
  if (own)
    for (const a of reviewers(db, e.id))
      notice(db, a.id, 'material', id, '有人事材料待核对', '请在材料列表核对提交内容。')
  else notice(db, e.id, 'material', id, '人事材料已归档', '请查看材料并确认收悉。')
  return { id }
}
const allowed = {
  archive: ['待核对'],
  return: ['待核对'],
  withdraw: ['待核对'],
  ack: ['已归档'],
  void: ['已归档', '已退回', '已撤回', '待核对'],
  purge: ['已作废'],
}
const transitions = {
  archive: ['已归档', '核对归档'],
  return: ['已退回', '退回补充'],
  withdraw: ['已撤回', '撤回材料'],
  ack: ['已归档', '确认收悉'],
  void: ['已作废', '作废材料'],
  purge: ['已清理', '清理文件'],
}
function act(db, u, b) {
  exact(b, ['id', 'version', 'op', 'note', ...(b.op === 'purge' ? ['suffix', 'confirmed'] : [])])
  ensure(
    Number.isInteger(b.version) && typeof b.op === 'string' && Object.hasOwn(allowed, b.op),
    '操作或版本无效',
  )
  const m = get(db, u, b.id, b.version),
    own = m.employeeId === u.employeeId
  const op = b.op
  allow(['withdraw', 'ack'].includes(op) ? own : !own && u.role === 'admin')
  check(allowed[op].includes(m.state), '当前状态不支持此操作')
  const note = text(b.note ?? '', '处理说明', 240, ['withdraw', 'ack'].includes(op))
  if (op === 'archive')
    check(
      db.one(
        "SELECT 1 FROM material_events WHERE materialId=? AND actorId=? AND rev=? AND action='下载文件'",
        m.id,
        u.employeeId,
        m.currentRev,
      ),
      '请先下载本版并核对内容',
    )
  if (op === 'ack') check(!m.ack, '已经确认收悉')
  if (op === 'purge')
    ensure(b.confirmed === true && b.suffix === m.id.slice(-8), '请核实保留要求并填写材料编号末八位')
  const [state, label] = transitions[op]
  db.run(
    'UPDATE person_materials SET state=?,version=version+1,updatedAt=?,ack=? WHERE id=?',
    state,
    now(),
    op === 'ack' ? now() : m.ack,
    m.id,
  )
  if (op === 'purge') {
    const result = db.run(
      'DELETE FROM material_files WHERE id IN(SELECT id FROM material_versions WHERE materialId=?)',
      m.id,
    )
    check(result.changes === m.currentRev, '历史版本数量不符，请暂停并检查库完整性')
  }
  event(db, u, m, label, note)
  if (!own) notice(db, m.employeeId, 'material', m.id, '人事材料已更新', '请在材料列表查看办理结果。')
  return { ok: true }
}
import {captureAccess} from './accessAudit.js'
function fileVersion(db, u, b, personal = false) {
  exact(b, ['id', 'revisionId', 'version'])
  ensure(Number.isInteger(b.version), '缺少材料版本')
  const m = get(db, u, b.id, b.version)
  if (personal) allow(m.employeeId === u.employeeId)
  allow(
    m.state !== '已清理' && (m.state !== '已作废' || (u.role === 'admin' && m.employeeId !== u.employeeId)),
  )
  const v = db.one(
    'SELECT * FROM material_versions WHERE id=? AND materialId=?',
    text(b.revisionId, '文件编号'),
    m.id,
  )
  allow(v)
  return { m, v }
}
function sendFile(db, u, b, personal = false) {
  const { m, v } = fileVersion(db, u, b, personal)
  const bytes = db.one('SELECT content FROM material_files WHERE id=?', v.id)?.content
  check(bytes && bytes.length === v.size && digest(bytes) === v.digest, '文件校验不通过，请管理员检查备份')
  captureAccess(db,u,'人事材料文件',[m.employeeId],{channel:'导出'})
  event(db, u, m, '下载文件', '', v.rev)
  return { v, bytes: Buffer.from(bytes) }
}
function attachment(res, v, bytes) {
  res
    .set({
      'Content-Type': 'application/octet-stream',
      'Content-Disposition': 'attachment; filename="' + filename(v) + '"',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cross-Origin-Resource-Policy': 'same-origin',
      'Cache-Control': 'private, no-store',
    })
    .send(bytes)
}
export function mountMaterials(app, db, auth, options) {
  mountMobileMaterialTickets(app, auth, options, {
    inspect: (user, b) => fileVersion(db, user, b, true).v,
    send: (user, b, res) => {
      const { v, bytes } = db.transaction(() => sendFile(db, user, b, true))
      attachment(res, v, bytes)
    },
  })
  app.use('/api/materials', (req, res, next) => {
    if (req.method === 'POST') ensure(req.get('x-qh-context'), '请从当前登录页面办理材料', 401)
    next()
  })
  app.get('/api/materials', auth, (req, res) => {
    const result=list(db,req.user,req.query)
    if(req.method!=='HEAD')captureAccess(db,req.user,'人事材料列表',result.rows.map(x=>x.employeeId))
    res.json(result)
  })
  app.get('/api/materials/detail', auth, (req, res) => {
    const result=detail(db,req.user,req.query)
    if(req.method!=='HEAD')captureAccess(db,req.user,'人事材料详情',[result.row.employeeId])
    res.json(result)
  })
  app.post('/api/materials/upload', auth, async (req, res) => {
    const b = req.body
    exact(b, [
      'employeeId',
      'employeeVersion',
      'name',
      'mime',
      'base64',
      'note',
      ...(b.id != null ? ['id', 'version'] : ['kind', 'title']),
    ])
    text(b.note ?? '', '备注', 240, true)
    const file = read(b)
    target(db, req.user, b, file)
    await validate(file)
    if (res.destroyed) return
    res.json(db.transaction(() => upload(db, live(db, req), b, file)))
  })
  app.post('/api/materials/act', auth, (req, res) =>
    res.json(db.transaction(() => act(db, req.user, req.body))),
  )
  app.post('/api/materials/download', auth, (req, res) => {
    const { v, bytes } = db.transaction(() => sendFile(db, req.user, req.body))
    attachment(res, v, bytes)
  })
}
