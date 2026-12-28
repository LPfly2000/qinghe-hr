import { DatabaseSync } from 'node:sqlite'
import { randomBytes, scrypt, scryptSync, timingSafeEqual, randomUUID } from 'node:crypto'
import { promisify } from 'node:util'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { migrate } from './migrations.js'
import { seed } from './seed.js'
import { installation, validateInitial } from './installation.js'

export function ensure(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status })
}
export function passwordHash(password, salt = randomBytes(16).toString('hex')) {
  ensure(
    typeof password === 'string' &&
      password.length >= 8 &&
      password.length <= 128 &&
      password.trim().length >= 8,
    '密码需为 8 至 128 位',
  )
  return salt + ':' + scryptSync(password, salt, 64).toString('hex')
}
const derive = promisify(scrypt)
export async function verifyAsync(password, hash) {
  if (typeof password !== 'string' || password.length > 128 || password.trim().length < 8) return false
  const [salt, encoded] = hash.split(':')
  const stored = Buffer.from(encoded || '', 'hex')
  const actual = await derive(password, salt, 64)
  return stored.length === actual.length && timingSafeEqual(stored, actual)
}
export function verify(password, hash) {
  if (typeof password !== 'string' || password.trim().length < 8 || password.length > 128) return false
  return timingSafeEqual(Buffer.from(passwordHash(password, hash.split(':')[0])), Buffer.from(hash))
}

const shanghai = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})
export const now = () => shanghai.format(new Date())
export const day = (date, delta) => new Date(Date.parse(date) + delta * 86400000).toISOString().slice(0, 10)
export const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(-2))
export const shiftLength = (s) => (minutes(s.end) - minutes(s.start) + 1440) % 1440

// SQL identifiers are selected from known schema fields. Values always use bound parameters.
const schema = `
CREATE TABLE meta (demo INTEGER NOT NULL);
CREATE TABLE departments (id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, head TEXT);
CREATE TABLE shifts (id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, start TEXT, end TEXT, breakMinutes INTEGER);
CREATE TABLE employees (
 id TEXT PRIMARY KEY, code TEXT UNIQUE COLLATE NOCASE NOT NULL, name TEXT NOT NULL,
 department TEXT NOT NULL REFERENCES departments(name) ON UPDATE CASCADE,
 position TEXT, level TEXT, status TEXT, hireDate TEXT, contractEnd TEXT, phone TEXT,
 salary REAL, shiftId TEXT NOT NULL REFERENCES shifts(id)
);
CREATE TABLE accounts (
 username TEXT PRIMARY KEY COLLATE NOCASE, employeeId TEXT NOT NULL UNIQUE REFERENCES employees(id),
 role TEXT NOT NULL CHECK(role IN ('admin','manager','staff')), hash TEXT NOT NULL, disabled INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE sessions (
 token TEXT PRIMARY KEY, username TEXT NOT NULL REFERENCES accounts(username), expires INTEGER NOT NULL
);
CREATE TABLE attendance (
 id TEXT PRIMARY KEY, employeeId TEXT NOT NULL REFERENCES employees(id), date TEXT NOT NULL,
 shiftId TEXT NOT NULL REFERENCES shifts(id), inTime TEXT, outTime TEXT, status TEXT,
 UNIQUE(employeeId,date)
);
CREATE TABLE requests (
 id TEXT PRIMARY KEY, employeeId TEXT NOT NULL REFERENCES employees(id), type TEXT, startDate TEXT, endDate TEXT,
 reason TEXT, hours REAL, targetPosition TEXT, targetLevel TEXT, targetDepartment TEXT REFERENCES departments(name) ON UPDATE CASCADE,
 inTime TEXT, outTime TEXT, status TEXT, comment TEXT, createdAt TEXT, approver TEXT
);
CREATE TABLE reviews (
 id TEXT PRIMARY KEY, employeeId TEXT NOT NULL REFERENCES employees(id), period TEXT, goal TEXT, weight REAL, score REAL, feedback TEXT
);
CREATE TABLE payroll (
 id TEXT PRIMARY KEY, employeeId TEXT NOT NULL REFERENCES employees(id), month TEXT, base REAL, bonus REAL,
 deduction REAL, total REAL, status TEXT, UNIQUE(employeeId,month)
);
CREATE TABLE candidates (
 id TEXT PRIMARY KEY, name TEXT, phone TEXT, position TEXT, department TEXT REFERENCES departments(name) ON UPDATE CASCADE, stage TEXT, note TEXT
);
CREATE TABLE logs (id TEXT PRIMARY KEY, actor TEXT, action TEXT, detail TEXT, createdAt TEXT);
CREATE INDEX requests_owner ON requests(employeeId,status);
CREATE INDEX reviews_owner ON reviews(employeeId,period);
`

export function connect(path, demo, initialPassword) {
  const state = installation(path, demo)
  if (state === 'new' && !demo) validateInitial(initialPassword)
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const sql = new DatabaseSync(path)
  sql.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL;')
  const cache = new Map()
  const prepare = (query) => {
    if (!cache.has(query)) {
      if (cache.size >= 256) cache.delete(cache.keys().next().value)
      cache.set(query, sql.prepare(query))
    }
    return cache.get(query)
  }
  // Login, API read receipts and audit traffic cannot change an HR page.
  // Keep the full revision for operational views. Other connections always
  // invalidate the projection via SQLite's data_version, as does a process restart.
  const generation = randomUUID()
  let businessWrites = 0
  // An employee reading a message changes only their own badge and inbox.
  // Other SQLite connections and server restarts still invalidate all projections.
  const inboxWrites = new Map()
  let inboxEpoch = 0
  const auxiliary =
    /^\s*(?:(?:INSERT(?: OR (?:IGNORE|REPLACE))? INTO|UPDATE|DELETE FROM)\s+(?:logs|sessions|access_people|access_reads|device_previews|device_receipts|chat_(?:threads|turns|receipts)|integration_(?:hashes|sync|subscriptions|topics|events))\b|UPDATE\s+integration_keys\s+SET\s+lastUsed\s*=)/i
  const db = {
    demo,
    inboxRevision: (employeeId) => employeeId == null ? inboxEpoch : inboxWrites.get(employeeId) || 0,
    readNotices(employeeId, seenAt, id) {
      const result = id == null
        ? prepare('UPDATE notices SET seenAt=? WHERE employeeId=? AND seenAt IS NULL').run(seenAt,employeeId)
        : prepare('UPDATE notices SET seenAt=? WHERE id=? AND employeeId=? AND seenAt IS NULL').run(seenAt,id,employeeId)
      if(result.changes) {
        inboxWrites.set(employeeId,(inboxWrites.get(employeeId)||0)+1)
        inboxEpoch++
      }
    },
    pageRevision: (page = '工作台', employeeId) =>
      ['操作日志', '数据管理', '开放接口'].includes(page)
        ? generation + '-' + db.revision()
        : generation + '-' + businessWrites + '-' + prepare('PRAGMA data_version').get().data_version +
          (inboxWrites.has(employeeId) ? '-n' + inboxWrites.get(employeeId) : ''),
    revision: () =>
      String(prepare('SELECT total_changes() AS n').get().n) +
      '-' +
      prepare('PRAGMA data_version').get().data_version,
    all: (query, ...args) => prepare(query).all(...args),
    one: (query, ...args) => prepare(query).get(...args),
    run(query, ...args) {
      const result = prepare(query).run(...args)
      if (result.changes && !auxiliary.test(query)) businessWrites++
      return result
    },
    byId: (table, id) => db.one(`SELECT * FROM ${table} WHERE id=?`, id),
    put(table, row) {
      const keys = Object.keys(row)
      const set = keys
        .filter((k) => k !== 'id')
        .map((k) => k + '=excluded.' + k)
        .join(',')
      db.run(
        `INSERT INTO ${table} (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')}) ON CONFLICT(id) DO UPDATE SET ${set}`,
        ...Object.values(row),
      )
    },
    log(actor, action, detail) {
      db.put('logs', { id: randomUUID(), actor, action, detail, createdAt: now() })
    },
    // A synchronous, database-only rehearsal within an open write transaction.
    probe(fn) {
      const before = businessWrites
      sql.exec('SAVEPOINT qh_preflight')
      try {
        return fn()
      } finally {
        sql.exec('ROLLBACK TO qh_preflight; RELEASE qh_preflight')
        businessWrites = before
      }
    },
    transaction(fn) {
      const before = businessWrites
      sql.exec('BEGIN IMMEDIATE')
      try {
        const result = fn()
        sql.exec('COMMIT')
        return result
      } catch (error) {
        sql.exec('ROLLBACK')
        businessWrites = before
        throw error
      }
    },
    close: () => sql.close(),
  }
  try {
    db.transaction(() => {
      if (!db.one("SELECT name FROM sqlite_master WHERE type='table' AND name='meta'")) {
        ensure(
          state === 'new' && !db.one("SELECT 1 FROM sqlite_master WHERE type='table'"),
          '数据库内容已变化，请核对路径',
        )
        if (!demo) validateInitial(initialPassword)
        sql.exec(schema)
        db.run('INSERT INTO meta VALUES(?)', Number(demo))
        seed(db, demo, initialPassword)
      }
      for (const [col, type] of Object.entries({
        selfScore: 'REAL',
        selfNote: 'TEXT',
        response: 'TEXT',
        reply: 'TEXT',
      })) {
        if (!db.all('PRAGMA table_info(reviews)').some((c) => c.name === col))
          sql.exec('ALTER TABLE reviews ADD COLUMN ' + col + ' ' + type)
      }
      // Mutations from approvals, schedules and clock-ins also invalidate open edit forms.
      for (const table of [
        'employees',
        'departments',
        'shifts',
        'attendance',
        'reviews',
        'payroll',
        'candidates',
      ]) {
        if (!db.all(`PRAGMA table_info(${table})`).some((col) => col.name === 'version')) {
          sql.exec(`ALTER TABLE ${table} ADD COLUMN version INTEGER NOT NULL DEFAULT 1`)
        }
        sql.exec(`CREATE TRIGGER IF NOT EXISTS ${table}_revision AFTER UPDATE ON ${table}
        WHEN NEW.version=OLD.version BEGIN UPDATE ${table} SET version=OLD.version+1 WHERE id=NEW.id; END`)
      }
      sql.exec('CREATE INDEX IF NOT EXISTS attendance_day ON attendance(date)')
      migrate(db, (statement) => sql.exec(statement))
      ensure(
        db.one('SELECT demo FROM meta').demo === Number(demo),
        '数据库与运行模式不符，请检查 QH_DB 和 QH_DEMO',
      )
    })
  } catch (error) {
    sql.close()
    throw error
  }
  return db
}
