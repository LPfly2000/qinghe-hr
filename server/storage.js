import { verifyMaterialFiles } from './materialIntegrity.js'
import { DatabaseSync } from 'node:sqlite'
import { createHash, randomUUID } from 'node:crypto'
import { Worker, workerData, parentPort } from 'node:worker_threads'
import {
  constants,
  copyFileSync,
  createReadStream,
  chmodSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  linkSync,
  unlinkSync,
  statfsSync,
  readdirSync,
} from 'node:fs'
import { resolve, dirname, basename, join, isAbsolute, relative, sep } from 'node:path'
import { homedir } from 'node:os'
import { isEntrypoint } from './entry.js'
import { ensure, now, day } from './db.js'
import { snapshot } from './backup.js'

const project = resolve(import.meta.dirname, '..')
const pattern = /^qh-[0-9]{14}-[a-f0-9]{32}\.sqlite$/
const kinds = { snapshot: '在线备份', verify: '备份校验', check: '主库检查' }
const tables = {
  employees: '员工档案',
  departments: '部门',
  shifts: '班次',
  attendance: '日考勤',
  attendance_history: '考勤变更',
  requests: '审批申请',
  reviews: '考核目标',
  payroll: '工资单',
  month_closures: '月结记录',
  candidates: '候选人',
  extensions: '应用记录',
  logs: '操作日志',
  access_reads: '资料访问汇总',
  access_people: '访问名单关联',
}
const ok = (v) => {
  if (!v) throw new Error('存储检查未通过')
}
const stat = (p) => lstatSync(p, { throwIfNoEntry: false })
function privateEntry(path, directory = false) {
  const info = stat(path)
  ok(info && (directory ? info.isDirectory() : info.isFile() && info.nlink === 1))
  ok(process.getuid && info.uid === process.getuid() && !(info.mode & 0o077))
  return info
}
function inside(root, path) {
  const rel = relative(root, path)
  return !rel || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
}
function outsideProject(dir) {
  ok(!inside(realpathSync(project), realpathSync(dir)))
}
function privateDir(path, create) {
  if (!stat(path) && create) mkdirSync(path, { mode: 0o700 })
  privateEntry(path, true)
  outsideProject(path)
  return path
}
function location(source, configured, create = false) {
  ok(isAbsolute(configured))
  ok(!['.', '..', ''].includes(basename(configured)))
  const parent = realpathSync(dirname(configured))
  const authority = stat(parent)
  // Parent replacement is safe only for an operator-owned directory or a sticky system temp directory.
  ok(process.getuid && (authority.uid === process.getuid() || authority.uid === 0))
  ok(!(authority.mode & 0o022) || authority.mode & 0o1000)

  outsideProject(parent)
  if (create === 'probe' && !stat(join(parent, basename(configured)))) return { volume: parent }
  const root = privateDir(join(parent, basename(configured)), create === true)
  const key = createHash('sha256').update(source).digest('hex').slice(0, 24)
  if (create === 'probe') {
    if (!stat(join(root, key))) return { volume: root }
    const folder = privateDir(join(root, key), false)
    return { volume: folder, folder }
  }
  return privateDir(join(root, key), create)
}
const free = (p) => {
  const f = statfsSync(p)
  return f.bavail * f.bsize
}
function readonly(file, fn) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=3000; BEGIN')
    return fn((sql) => db.prepare(sql).get(),db)
  } finally {
    db.close()
  }
}
function check(file, copy) {
  readonly(file, (one,db) => {
    ok(one('PRAGMA integrity_check').integrity_check === 'ok' && !one('PRAGMA foreign_key_check'))
    verifyMaterialFiles(db)
    if (copy) {
      ok(!one('SELECT 1 FROM sessions LIMIT 1'))
      if(one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='account_invites'"))
        ok(!one('SELECT 1 FROM account_invites WHERE digest IS NOT NULL LIMIT 1'))
      ok(!one('SELECT 1 FROM integration_keys WHERE revoked<>1 OR revoked IS NULL LIMIT 1'))
      ok(one('PRAGMA journal_mode').journal_mode === 'delete')
      ok(one('SELECT demo FROM meta'))
    }
  })
}
async function digest(file) {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(file, { flags: constants.O_RDONLY | constants.O_NOFOLLOW }))
    hash.update(chunk)
  return hash.digest('hex')
}
function plain(file) {
  for (const suffix of ['-wal', '-shm', '-journal']) ok(!stat(file + suffix))
  return privateEntry(file)
}
function fingerprint(file) {
  const f = lstatSync(file, { bigint: true })
  return createHash('sha256').update([f.dev, f.ino, f.size, f.mtimeNs, f.ctimeNs].join(':')).digest('hex')
}
async function verify(file, expected, size) {
  const before = fingerprint(file)
  const info = plain(file)
  ok(info.size === size && expected === (await digest(file)))
  check(file, true)
  ok(before === fingerprint(file))
  return before
}
async function execute({ source, configured, kind, name, size, checksum }) {
  if (kind === 'check') {
    check(source, false)
    return {}
  }
  const dir = location(source, configured, kind === 'snapshot')
  ok(pattern.test(name))
  const file = join(dir, name)
  if (kind === 'verify') {
    return { signature: await verify(file, checksum, size) }
  }
  ok(kind === 'snapshot')
  // No client-supplied paths. Publish only a completed copy, never overwrite another file.
  ok(readdirSync(dir).filter((f) => pattern.test(f)).length < 30)
  ok(free(dir) > size * 2 + 256 * 1024 * 1024)
  const tmp = join(dir, '.partial-' + randomUUID() + '.sqlite')
  await snapshot(source, tmp)
  let sum, bytes
  try {
    bytes = plain(tmp).size
    check(tmp, true)
    sum = await digest(tmp)
    linkSync(tmp, file)
  } finally {
    unlinkSync(tmp)
  }
  return { size: bytes, checksum: sum, signature: await verify(file, sum, bytes) }
}
if (parentPort && workerData?.task === 'qh-storage') {
  execute(workerData).then(
    (result) => parentPort.postMessage(result),
    () => parentPort.postMessage(null),
  )
}
function run(job) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { ...job, task: 'qh-storage' },
      execArgv: [],
    })
    worker.once('message', (result) => (result ? resolve(result) : reject(new Error('操作未完成'))))
    worker.once('error', reject)
    worker.once('exit', () => reject(new Error('检查进程退出')))
  })
}

const schema = `CREATE TABLE IF NOT EXISTS storage_runs(
 id TEXT PRIMARY KEY,kind TEXT NOT NULL,name TEXT NOT NULL,actor TEXT NOT NULL,
 createdAt TEXT NOT NULL,success INTEGER NOT NULL,checksum TEXT NOT NULL,size INTEGER NOT NULL)`
function sizeInfo(db) {
  const pages = db.one('PRAGMA page_count').page_count
  const pageSize = db.one('PRAGMA page_size').page_size
  const unused = db.one('PRAGMA freelist_count').freelist_count
  return { pages, pageSize, logical: pages * pageSize, reusable: unused * pageSize }
}
function summary(db, source, configured, busy) {
  const rows = Object.entries(tables)
    .filter(([t]) => db.one("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", t))
    .map(([key, label]) => ({ key, label, count: db.one('SELECT COUNT(*) n FROM ' + key).n }))
  const backups = db.drill
    ? []
    : db.all(
        "SELECT name,actor,createdAt,checksum,size FROM storage_runs WHERE kind='snapshot' AND success=1 ORDER BY rowid DESC LIMIT 30",
      )
  const metrics = sizeInfo(db)
  let folder = null
  const capacity = {
    count: null,
    used: null,
    free: null,
    limit: 30,
    minimum: metrics.logical * 2 + 256 * 1024 * 1024,
  }
  const alerts = []
  if (source && !db.drill) {
    try {
      const probe = location(source, configured, 'probe')
      folder = probe.folder
      capacity.free = free(probe.volume)
      const names = folder ? readdirSync(folder).filter((x) => pattern.test(x)) : []
      capacity.count = names.length
      capacity.used = names.reduce((n, name) => {
        const f = stat(join(folder, name))
        return n + (f?.isFile() ? f.size : 0)
      }, 0)
      if (capacity.count >= 30) alerts.push('目录已达 30 份上限，先核实外部备份并安排轮换。')
      else if (capacity.count >= 25) alerts.push('目录已存 ' + capacity.count + ' 份，请安排外部轮换。')
      if (capacity.free <= capacity.minimum)
        alerts.push('目录可用空间不足，备份需要超过两倍库容量另加 256 MiB。')
      else if (capacity.free < capacity.minimum * 2) alerts.push('目录剩余空间较少，请尽快扩容。')
    } catch {
      alerts.push('无法核对备份目录，请检查挂载和权限。')
    }
  }
  for (const item of backups) {
    item.available = false
    item.trusted = false
    if (folder && pattern.test(item.name)) {
      try {
        const path = join(folder, item.name)
        item.available = plain(path).size === item.size
        item.trusted =
          item.available &&
          db.one('SELECT signature FROM storage_proofs WHERE name=?', item.name)?.signature ===
            fingerprint(path)
      } catch {}
    }
    item.last =
      db.one(
        "SELECT success,createdAt FROM storage_runs WHERE kind='verify' AND name=? ORDER BY rowid DESC LIMIT 1",
        item.name,
      ) || null
    if (item.last && !item.last.success) item.trusted = false
  }
  const best = backups.find((x) => x.trusted)
  const lastTrusted = best?.createdAt || null
  const nextReview = best ? day(lastTrusted.slice(0, 10), 1) + lastTrusted.slice(10) : null
  if (source && !db.drill) {
    if (!best) alerts.push('尚无可核实的在线备份，请创建备份或复核已有文件。')
    else if (now() >= nextReview) alerts.push('上次可核实的备份已超过 24 小时，建议重新备份。')
    if (backups.some((x) => !x.trusted)) alerts.push('存在未复核、已轮换或异常副本，请先核对。')
    const attempt = db.one(
      "SELECT success FROM storage_runs WHERE kind='snapshot' ORDER BY rowid DESC LIMIT 1",
    )
    if (attempt && !attempt.success) alerts.push('最近一次在线备份失败，请检查目录、空间与完整性。')
  }
  const fileSize = (path) => {
    const info = stat(path)
    return info?.isFile() ? info.size : 0
  }
  const storage = source
    ? { physical: fileSize(source), wal: fileSize(source + '-wal'), free: free(dirname(source)) }
    : null
  return {
    busy,
    rows,
    backups,
    storage,
    ...metrics,
    drill: db.drill ? { createdAt: db.drill.createdAt } : null,
    health: { capacity, lastTrusted, nextReview, alerts },
    sqlite: db.one('SELECT sqlite_version() v').v,
    journal: db.one('PRAGMA journal_mode').journal_mode,
    schema: db.one('SELECT MAX(version) v FROM schema_migrations').v,
    lastCheck:
      db.one("SELECT success,createdAt FROM storage_runs WHERE kind='check' ORDER BY rowid DESC LIMIT 1") ||
      null,
    checkedAt: now(),
  }
}
export function mountStorage(app, db, auth) {
  db.drill = drillInfo(db)
  const admin = (req, res, next) => {
    ensure(req.user.role === 'admin', '仅管理员可查看数据管理', 403)
    ensure(!Object.keys(req.query).length, '不接受额外参数')
    next()
  }
  db.run(schema)
  db.run('CREATE TABLE IF NOT EXISTS storage_proofs(name TEXT PRIMARY KEY,signature TEXT NOT NULL)')
  db.run('CREATE INDEX IF NOT EXISTS storage_kind ON storage_runs(kind,name)')
  const source = db.all('PRAGMA database_list').find((row) => row.name === 'main').file
  const original = source && stat(source)
  const configured = process.env.QH_BACKUP_DIR || join(homedir(), '.qinghe-hr-backups')
  const cooldown = { check: 15, verify: 5, snapshot: 60 }
  const nextAt = {}
  let busy = false
  app.get('/api/storage', auth, admin, (req, res) => res.json(summary(db, source, configured, busy)))
  app.post('/api/storage/manifest', auth, admin, (req, res) => {
    ensure(!Object.keys(req.body).length, '参数无效')
    ensure(!db.drill && source, '此实例无法导出备份清单', 409)
    const info = summary(db, source, configured, busy)
    const copies = info.backups
      .filter((x) => x.trusted)
      .map(({ name, size, checksum, createdAt, last }) => ({
        name,
        size,
        sha256: checksum,
        createdAt,
        verifiedAt: last?.createdAt || createdAt,
      }))
    ensure(copies.length, '请先创建或校验可信备份', 409)
    db.log(req.user.username, '导出备份核验清单', copies.length + ' 份')
    res.json({
      format: 'qinghe-backup-v1',
      generatedAt: info.checkedAt,
      timezone: 'Asia/Shanghai',
      mode: db.demo ? 'demo' : 'company',
      copies,
    })
  })
  for (const [kind, label] of Object.entries(kinds)) {
    app.post('/api/storage/' + kind, auth, admin, async (req, res) => {
      ensure(!db.drill || kind === 'check', '恢复演练库仅支持检查，不能访问正式备份', 403)
      ensure(source, '内存模式不支持磁盘维护', 409)
      const current = stat(source)
      ensure(
        current?.isFile() && current.dev === original?.dev && current.ino === original?.ino,
        '主库文件已更换，请联系运维人员核对实例',
        409,
      )
      ensure(Object.keys(req.body).length === (kind === 'verify' ? 1 : 0), '参数无效')
      let name = '',
        metadata = {}
      if (kind === 'verify') {
        name = req.body.name
        ensure(typeof name === 'string' && pattern.test(name), '备份编号无效')
        metadata = db.one(
          "SELECT size,checksum FROM storage_runs WHERE kind='snapshot' AND name=? AND success=1",
          name,
        )
        ensure(metadata, '无此备份', 404)
      }
      if (kind === 'snapshot') {
        name = 'qh-' + now().replace(/\D/g, '') + '-' + randomUUID().replaceAll('-', '') + '.sqlite'
        metadata = { size: sizeInfo(db).logical }
      }
      ensure(!busy, '已有维护任务正在执行', 409)
      const left = Math.ceil((nextAt[kind] - Date.now()) / 1000)
      if (left > 0) {
        res.set('Retry-After', String(left))
        ensure(false, '请在 ' + left + ' 秒后重试', 429)
      }
      nextAt[kind] = Date.now() + cooldown[kind] * 1000
      busy = true
      try {
        const actor = req.user.username
        db.log(actor, label + '开始', name)
        const result = await run({ source, configured, kind, name, ...metadata }).catch(() => null)
        const createdAt = now()
        db.transaction(() => {
          db.put('storage_runs', {
            id: randomUUID(),
            kind,
            name,
            actor,
            createdAt,
            success: result ? 1 : 0,
            checksum: result?.checksum || '',
            size: result?.size || 0,
          })
          if (result?.signature)
            db.run(
              'INSERT INTO storage_proofs(name,signature) VALUES(?,?) ON CONFLICT(name) DO UPDATE SET signature=excluded.signature',
              name,
              result.signature,
            )
          db.log(actor, label + (result ? '通过' : '失败'), name)
        })
        ensure(
          result,
          kind === 'snapshot'
            ? '备份失败，请核对目录权限、磁盘余量、30 份上限与数据库完整性'
            : kind === 'verify'
              ? '备份校验未通过，请勿使用此副本'
              : '检查未通过，请联系运维人员复核',
          409,
        )
        res.json({ ok: true, createdAt, name })
      } finally {
        busy = false
      }
    })
  }
}

// The in-file marker survives moves and renames. Never infer drill status from a filename.
function readDrill(one) {
  if (!one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qh_drill'")) return null
  const row = one('SELECT id,createdAt FROM qh_drill')
  ok(row && /^[a-f0-9]{32}$/.test(row.id) && typeof row.createdAt === 'string')
  return row
}
export function drillInfo(db) {
  return readDrill((sql) => db.one(sql))
}
export function assertDrillPath(file) {
  try {
    ok(isAbsolute(file))
    privateEntry(file)
    privateEntry(realpathSync(dirname(file)), true)
    outsideProject(dirname(file))
    ok(readonly(file, readDrill))
  } catch {
    throw new Error('演练启动已取消，请指定已标记且隔离的演练副本绝对路径')
  }
}
// Local operators only. Use a separately retained checksum, even if the original server is lost.
export async function rehearse(source, expected) {
  ok(isAbsolute(source) && pattern.test(basename(source)) && /^[0-9a-f]{64}$/.test(expected))
  const parent = realpathSync(dirname(source))
  privateEntry(parent, true)
  outsideProject(parent)
  const bytes = plain(source).size
  await verify(source, expected, bytes)
  ok(free(parent) > bytes * 2 + 256 * 1024 * 1024)
  const dir = mkdtempSync(join(parent, 'drill-'))
  const target = join(dir, 'restored.sqlite')
  copyFileSync(source, target, constants.COPYFILE_EXCL)
  chmodSync(target, 0o600)
  await verify(target, expected, bytes)
  // Only mutate the new copy after validating its original, byte-for-byte digest.
  const db = new DatabaseSync(target)
  try {
    db.exec(
      'PRAGMA trusted_schema=OFF; BEGIN IMMEDIATE; CREATE TABLE qh_drill(id TEXT PRIMARY KEY,createdAt TEXT NOT NULL);',
    )
    db.prepare('INSERT INTO qh_drill VALUES(?,?)').run(randomUUID().replaceAll('-', ''), now())
    db.exec('COMMIT')
  } finally {
    db.close()
  }
  assertDrillPath(target)
  check(target, true)
  return target
}
if (!parentPort && isEntrypoint(import.meta)) {
  if (process.argv[2] !== 'rehearse' || process.argv.length !== 5)
    throw Error('用法：node server/storage.js rehearse <备份绝对路径> <SHA-256>')
  try {
    process.umask(0o077)
    const target = await rehearse(process.argv[3], process.argv[4])
    console.log('独立副本检查通过。仅在隔离实例启动：', target)
  } catch {
    console.error('演练失败，请检查目录、权限、备份文件、磁盘容量与独立保存的校验值。')
    process.exitCode = 1
  }
}
