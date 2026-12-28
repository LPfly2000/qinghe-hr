import { isSensitive } from '../shared/chatPrivacy.js'
import { createHash, randomUUID } from 'node:crypto'
import { ensure, now, day } from './db.js'
import { calendarPhrase } from '../shared/dispatchDates.js'
import { nextTopics } from '../shared/chatTopics.js'
import { personnelTypes, workTypes } from '../shared/workflow.js'

const retentionDays = 30,
  limit = 50,
  turnLimit = 60
const ttl = retentionDays * 86400000

export function conversationSchema(db, exec) {
  exec(`CREATE TABLE IF NOT EXISTS chat_threads(
    id TEXT PRIMARY KEY,username TEXT NOT NULL REFERENCES accounts(username) ON DELETE CASCADE ON UPDATE CASCADE,
    employeeId TEXT NOT NULL,role TEXT NOT NULL,department TEXT NOT NULL,
    title TEXT NOT NULL,version INTEGER NOT NULL,updatedAt TEXT NOT NULL,touched INTEGER NOT NULL,
    count INTEGER NOT NULL,context TEXT);
  CREATE INDEX IF NOT EXISTS chat_owner ON chat_threads(username,touched DESC);
  CREATE INDEX IF NOT EXISTS chat_employee_idx ON chat_threads(employeeId);
  CREATE INDEX IF NOT EXISTS chat_expiry ON chat_threads(touched);
  CREATE TABLE IF NOT EXISTS chat_turns(
    threadId TEXT NOT NULL REFERENCES chat_threads(id) ON DELETE CASCADE,
    seq INTEGER NOT NULL,q TEXT NOT NULL,answer TEXT NOT NULL,at TEXT NOT NULL,
    PRIMARY KEY(threadId,seq)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS chat_receipts(
    key TEXT PRIMARY KEY,digest TEXT NOT NULL,threadId TEXT NOT NULL,accepted INTEGER NOT NULL) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS chat_receipt_expiry ON chat_receipts(accepted);
  CREATE INDEX IF NOT EXISTS chat_receipt_thread ON chat_receipts(threadId);
  CREATE TRIGGER IF NOT EXISTS chat_forget AFTER DELETE ON chat_threads
    BEGIN UPDATE chat_receipts SET digest='',threadId='' WHERE threadId=OLD.id; END;
  CREATE TRIGGER IF NOT EXISTS chat_account AFTER UPDATE OF role,username,employeeId,disabled ON accounts
    WHEN OLD.role<>NEW.role OR OLD.username<>NEW.username OR OLD.employeeId<>NEW.employeeId OR NEW.disabled=1
    BEGIN DELETE FROM chat_threads WHERE username IN (OLD.username, NEW.username); END;
  CREATE TRIGGER IF NOT EXISTS chat_employee AFTER UPDATE OF department,status ON employees
    WHEN OLD.department<>NEW.department OR NEW.status='离职'
    BEGIN DELETE FROM chat_threads WHERE employeeId=OLD.id; END;`)
}

// Receipts outlive a deleted thread to prevent delayed first-turn retries from
// re-creating it. Only a one-way key fingerprint and expiry remain after deletion.
export function purgeConversations(db) {
  const cutoff = Date.now() - ttl
  db.run('DELETE FROM chat_threads WHERE touched<=?', cutoff)
  db.run('DELETE FROM chat_receipts WHERE accepted<=?', cutoff)
}

// Nothing in a stored context authorizes a read or an action. The drawer must
// re-run the original read against the current session before displaying results.
const uuid = (value) => typeof value === 'string' && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(value)
const fields = (v, allowed) => {
  ensure(
    v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).every((k) => allowed.includes(k)),
    '只保存问答和查询条件，不能保存操作凭证、表单或业务记录',
  )
}
function text(v, size, optional = false) {
  ensure(
    typeof v === 'string' &&
      v.length <= size * 2 &&
      (optional || v.trim()) &&
      Array.from(v).length <= size &&
      v.isWellFormed() &&
      !/[\p{Cc}\p{Cf}]/u.test(v.replace(/[\n\r\t]/g, '')),
    '请填写' + size + '字以内的普通文本',
  )
  ensure(!isSensitive(v), '疑似包含手机号、身份证号、登录或交易凭证，未保存本轮对话。请移除敏感内容后重试')
  return v.trim()
}
function contextOf(value, user) {
  if (value == null) return null
  if (value.tool === 'read') {
    fields(value, ['tool', 'question'])
    return { tool: 'read', question: text(value.question, 140) }
  }
  fields(value, ['tool', 'query'])
  const { tool, query: q } = value
  ensure(tool === 'requests' || tool === 'attendance', '暂不支持保存这类上下文')
  const common = ['scope', 'page']
  fields(
    q,
    common.concat(
      tool === 'requests'
        ? ['status', 'type']
        : ['question', 'date', 'startDate', 'endDate', 'flag', 'side', 'q', 'pageSize', 'handling'],
    ),
  )
  const choose = (key, allowed) =>
    ensure(q[key] === undefined || allowed.includes(q[key]), '查询条件无效，请重新选择')
  for (const key of ['page', 'pageSize'])
    if (q[key] !== undefined)
      ensure(
        Number.isInteger(q[key]) && q[key] >= 1 && q[key] <= (key === 'page' ? 1000000 : 50),
        '查询页码或每页条数无效',
      )
  if (tool === 'requests') {
    const mine = q.scope === 'mine'
    ensure(mine || q.scope === 'review', '请选择本人申请或待我审批')
    ensure(mine || user.role !== 'staff', '员工仅可保存我的申请，请改查我的申请', 403)
    choose('status', mine ? ['', '待审批', '已通过', '已驳回', '已撤回', '已撤销'] : ['', '待审批'])
    choose('type', ['', ...workTypes, ...(mine ? personnelTypes : [])])
  } else {
    ensure(Object.keys(q).length > 0, '请提供考勤查询条件')
    choose('scope', ['company', 'team', 'mine'])
    ensure(
      !q.scope ||
        q.scope === 'mine' ||
        user.role === 'admin' ||
        (user.role === 'manager' && q.scope === 'team'),
      '无权保存该考勤范围',
      403,
    )
    choose('flag', ['异常', '缺卡', '早退', '迟到'])
    choose('side', ['in', 'out'])
    choose('handling', ['all', 'eligible', 'pending', 'sent', 'apply'])
    if (q.question !== undefined) text(q.question, 140, true)
    if (q.q !== undefined) text(q.q, 80, true)
    if (q.date !== undefined) {
      const value = text(q.date, 40)
      ensure(
        ['today', 'yesterday', 'month', 'lastMonth'].includes(value) || calendarPhrase(value),
        '考勤日期无效',
      )
    }
    if (q.startDate !== undefined || q.endDate !== undefined) {
      for (const d of [q.startDate, q.endDate])
        ensure(
          typeof d === 'string' &&
            /^(19|20|21)\d\d-\d\d-\d\d$/.test(d) &&
            Number.isFinite(Date.parse(d)) &&
            day(d, 0) === d,
          '考勤起止日期无效',
        )
      ensure(q.date === undefined && q.startDate <= q.endDate, '请核对日期范围')
    }
  }
  return { tool, query: q }
}

const projection = 'id,title,version,updatedAt,count'
const owner = 'username=? AND employeeId=? AND role=? AND department=?'
const identity = (u) => [u.username, u.employeeId, u.role, u.department]
function memory(json) {
  const state = JSON.parse(json)
  // The first stored format contained only a single read.
  return state?.topics ? state : { latest: state, topics: nextTopics([], state) }
}
function find(db, user, id, detail = false) {
  ensure(uuid(id), '请选择对话')
  const row = db.one(
    'SELECT ' + projection + (detail ? ',context' : '') + ' FROM chat_threads WHERE id=? AND ' + owner,
    id,
    ...identity(user),
  )
  ensure(row, '对话不存在或已清理', 404)
  if (detail) {
    const state = memory(row.context)
    row.context = state.latest
    row.topics = state.topics
    row.turns = db.all('SELECT q,answer,at FROM chat_turns WHERE threadId=? ORDER BY seq', id)
  }
  return row
}
const outdated = '对话已在其他窗口更新，请重新打开后再试'
const keyOrder = (_, value) =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(
        Object.keys(value)
          .sort()
          .map((k) => [k, value[k]]),
      )
    : value

function write(db, user, b) {
  const who = identity(user)
  fields(b, ['action', 'id', 'version', 'key', 'q', 'answer', 'context', 'title'])
  if (b.action === 'clear') {
    fields(b, ['action'])
    db.run('DELETE FROM chat_threads WHERE ' + owner, ...who)
    return { ok: true }
  }
  ensure(['remove', 'rename', 'append', 'forget'].includes(b.action), '请选择有效的对话操作')
  const append = b.action === 'append'
  const first = append && b.id === undefined
  fields(b, [
    'action',
    'id',
    'version',
    ...(append ? ['key', 'q', 'answer', 'context'] : b.action === 'rename' ? ['title'] : []),
  ])
  ensure(first || uuid(b.id), '请选择对话')
  ensure(Number.isSafeInteger(b.version) && (first ? b.version === 0 : b.version > 0), '请先核对当前对话版本')
  let q, answer, context, digest, key
  if (append) {
    ensure(uuid(b.key), '对话重试编号无效')
    key = createHash('sha256').update(b.key.toLowerCase()).digest('hex')
    q = text(b.q, 140)
    answer = text(b.answer, 600)
    context = contextOf(b.context, user)
    digest = createHash('sha256')
      .update(JSON.stringify([who, b], keyOrder))
      .digest('hex')
    const before = db.one('SELECT digest,threadId FROM chat_receipts WHERE key=?', key)
    if (before) {
      ensure(before.threadId, '原对话已清理，未重新保存', 409)
      ensure(before.digest === digest, '该重试编号已用于其他内容，请重新核对', 409)
      const receipt = db.one(
        'SELECT ' + projection + ' FROM chat_threads WHERE id=? AND ' + owner,
        before.threadId,
        ...who,
      )
      ensure(receipt, '原对话已清理，未重新保存', 409)
      return receipt
    }
  }
  const id = first ? randomUUID() : b.id
  if (!first) ensure(find(db, user, id).version === b.version, outdated, 409)
  if (b.action === 'remove') {
    db.run('DELETE FROM chat_threads WHERE id=?', id)
    return { ok: true }
  }
  const stamp = now()
  // Break ties even when two operations finish within a single millisecond.
  const touched = Math.max(
    Date.now(),
    (db.one('SELECT MAX(touched) AS n FROM chat_threads WHERE username=?', user.username).n || 0) + 1,
  )
  if (b.action === 'forget') {
    // Keep transcript, receipts and title, but invalidate every saved query.
    db.run(
      'UPDATE chat_threads SET context=?,updatedAt=?,touched=?,version=version+1 WHERE id=?',
      JSON.stringify({ latest: null, topics: [] }),
      stamp,
      touched,
      id,
    )
  } else if (!append) {
    db.run(
      'UPDATE chat_threads SET title=?,updatedAt=?,touched=?,version=version+1 WHERE id=?',
      text(b.title, 40),
      stamp,
      touched,
      id,
    )
  } else {
    const old = first ? [] : memory(db.one('SELECT context FROM chat_threads WHERE id=?', id).context).topics
    const state = JSON.stringify({ latest: context, topics: nextTopics(old, context) })
    if (first) {
      const title = Array.from(q.replace(/\s+/g, ' ')).slice(0, 40).join('')
      db.run(
        'INSERT INTO chat_threads (id,username,employeeId,role,department,title,version,updatedAt,touched,count,context) VALUES(?,?,?,?,?,?,1,?,?,1,?)',
        id,
        ...who,
        title,
        stamp,
        touched,
        state,
      )
      db.run(
        'DELETE FROM chat_threads WHERE id IN (SELECT id FROM chat_threads WHERE username=? ORDER BY touched DESC LIMIT -1 OFFSET ?)',
        user.username,
        limit,
      )
    } else {
      db.run(
        'UPDATE chat_threads SET updatedAt=?,touched=?,version=version+1,count=MIN(count+1,?),context=? WHERE id=?',
        stamp,
        touched,
        turnLimit,
        state,
        id,
      )
    }
    db.run(
      'INSERT INTO chat_turns(threadId,seq,q,answer,at) VALUES(?,?,?,?,?)',
      id,
      b.version + 1,
      q,
      answer,
      stamp,
    )
    // Renames also advance the version, so seq is not necessarily contiguous.
    db.run(
      'DELETE FROM chat_turns WHERE threadId=? AND seq IN (SELECT seq FROM chat_turns WHERE threadId=? ORDER BY seq DESC LIMIT -1 OFFSET ?)',
      id,
      id,
      turnLimit,
    )
    db.run(
      'INSERT INTO chat_receipts(key,digest,threadId,accepted) VALUES(?,?,?,?)',
      key,
      digest,
      id,
      Date.now(),
    )
  }
  return find(db, user, id)
}

export function mountConversations(app, db, auth) {
  function fresh(req, res, next) {
    const cutoff = Date.now() - ttl
    if (
      db.one('SELECT 1 FROM chat_threads WHERE touched<=? LIMIT 1', cutoff) ||
      db.one('SELECT 1 FROM chat_receipts WHERE accepted<=? LIMIT 1', cutoff)
    )
      db.transaction(() => purgeConversations(db))
    next()
  }
  app.get('/api/chat/threads', auth, fresh, (req, res) => {
    fields(req.query, [])
    const items = db.all(
      'SELECT ' + projection + ' FROM chat_threads WHERE ' + owner + ' ORDER BY touched DESC LIMIT ?',
      ...identity(req.user),
      limit,
    )
    res.json({ items, retentionDays, limit })
  })
  app.get('/api/chat/thread', auth, fresh, (req, res) => {
    fields(req.query, ['id'])
    res.json(find(db, req.user, req.query.id, true))
  })
  app.post('/api/chat/thread', auth, fresh, (req, res) => {
    fields(req.query, [])
    res.json(db.transaction(() => write(db, req.user, req.body)))
  })
}
