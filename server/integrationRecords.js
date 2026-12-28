import { createHash } from 'node:crypto'
import { ensure, now } from './db.js'
import { visibleEmployee } from './access.js'
import { saveGenericRecord } from './extensions.js'
import { canManage, canSee } from '../shared/catalog.js'

export const recordScopes = ['apps:read', 'records:read', 'records:create']

export function setupRecordReceipts(db) {
  // Survive key rotation and sanitized backups. No raw ERP key or form values.
  db.run(`CREATE TABLE IF NOT EXISTS integration_record_receipts(
    nonceHash TEXT PRIMARY KEY, bodyHash TEXT NOT NULL, recordId TEXT NOT NULL UNIQUE REFERENCES extensions(id)
  )`)
}

function writableDefinition(db, role, ids) {
  if (!Array.isArray(ids) || ids.length !== 1 || typeof ids[0] !== 'string' || !ids[0].startsWith('custom-'))
    return
  const row = db.one('SELECT spec FROM app_definitions WHERE id=? AND archived=0', ids[0])
  if (!row) return
  const def = JSON.parse(row.spec)
  if (def.id === ids[0] && canSee(def, role) && (canManage(def, role) || def.access === 'service')) return def
}

export function canIssueRecords(db, role, ids) {
  return !!writableDefinition(db, role, ids)
}

export function checkRecordGrant(db, account, scopes, ids) {
  if (!scopes.includes('records:create')) return
  ensure(
    scopes.length === recordScopes.length && recordScopes.every((s) => scopes.includes(s)),
    '建单密钥只允许应用目录、业务记录和新建记录三项权限',
  )
  ensure(Array.isArray(ids) && ids.length === 1, '建单密钥仅可绑定一个自建应用')
  ensure(canIssueRecords(db, account.role, ids), '请指定绑定账号可新增记录的自建应用', 403)
}

const digest = (v) => createHash('sha256').update(JSON.stringify(v)).digest('hex')

function create(db, req) {
  const { integration: key, user, body: r } = req
  ensure(
    recordScopes.every((s) => key.scopes.includes(s)),
    '密钥未授权自建应用建单',
    403,
  )
  ensure(
    r && typeof r === 'object' && !Array.isArray(r) && !Object.keys(req.query).length,
    '请提交一条记录，不支持查询参数',
  )
  const def = writableDefinition(db, user.role, key.appIds)
  ensure(def && r.app === def.id, '应用未授权、已归档或不可写', 403)
  const nonce = req.get('Idempotency-Key')
  ensure(typeof nonce === 'string' && /^[a-zA-Z0-9._-]{8,100}$/.test(nonce), '请提供有效的 Idempotency-Key')
  ensure(Number.isSafeInteger(r.appVersion) && r.appVersion > 0, '请指定应用版本')
  ensure(canManage(def, user.role) || r.employeeId === user.employeeId, '仅可为本人提交服务申请', 403)
  const emp = visibleEmployee(db, user, r.employeeId)
  ensure(emp.status !== '离职' && emp.hireDate <= now().slice(0, 10), '仅可为已入职且未离职的人员建单', 409)

  // Recheck current access before looking up receipts. A retry may outlive
  // the original form version. It never rewrites the current record.
  ensure(
    Object.keys(r).length <= 18 &&
      Object.values(r).every((v) => typeof v === 'string' || typeof v === 'number'),
    '仅支持扁平表单，未填写的可选字段请省略',
  )
  const nonceHash = digest([def.id, user.employeeId, nonce])
  const bodyHash = digest(
    Object.keys(r)
      .sort()
      .map((k) => [k, r[k]]),
  )
  const prior = db.one(
    'SELECT bodyHash,recordId FROM integration_record_receipts WHERE nonceHash=?',
    nonceHash,
  )
  let id = prior?.recordId
  if (prior) {
    ensure(prior.bodyHash === bodyHash, '该幂等键已用于其他内容，请核对原单', 409)
    ensure(
      db.one('SELECT 1 FROM extensions WHERE id=? AND app=? AND employeeId=?', id, def.id, emp.id),
      '原单已不可见，请人工核对',
      409,
    )
  } else {
    ensure(r.appVersion === (def.version || 1), '应用配置已变化，请重新读取应用目录并核对字段', 409)
    const fields = new Map(def.extra.map(([k, , type]) => [k, type]))
    const common = ['app', 'employeeId', 'appVersion', 'title', 'due', 'detail']
    for (const [k, v] of Object.entries(r)) {
      ensure(common.includes(k) || fields.has(k), '存在未授权或未定义字段')
      if (k === 'appVersion') continue
      if (['money', 'number', 'count'].includes(fields.get(k))) {
        ensure(typeof v === 'number' && Number.isFinite(v), '数值字段请传 JSON 数字')
      } else {
        ensure(typeof v === 'string' && !v.includes('\0'), '文本或日期字段格式错误')
      }
    }
    const saved = saveGenericRecord(db, user, { ...r, status: def.stages[0] }, def)
    id = saved.id
    db.run(
      'INSERT INTO integration_record_receipts(nonceHash,bodyHash,recordId) VALUES(?,?,?)',
      nonceHash,
      bodyHash,
      id,
    )
  }
  db.log(
    user.username + ' · ' + key.prefix,
    prior ? '接口重放建单回执' : '接口新建业务记录',
    def.id + ' · v' + r.appVersion + ' · ' + id,
  )
  return { data: { id, app: def.id, appVersion: r.appVersion }, replayed: !!prior }
}

export function mountRecordCreate(app, db) {
  app.post('/api/v1/records', (req, res) => {
    const { data, replayed } = db.transaction(() => create(db, req))
    res.status(replayed ? 200 : 201).json({ data })
  })
}
