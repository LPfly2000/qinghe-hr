import { DatabaseSync } from 'node:sqlite'
import { existsSync, statSync } from 'node:fs'

// Inspect before opening a write connection. An earlier failed initialization
// may have left a valid SQLite header without an application schema.
export function installation(path, demo) {
  if (path === ':memory:' || !existsSync(path) || statSync(path).size === 0) return 'new'
  const db = new DatabaseSync(path, { readOnly: true })
  try {
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()
    if (!tables.length) return 'new'
    if (!tables.some((t) => t.name === 'meta'))
      throw Error('已有数据库不属于青禾人事，请核对路径。未写入文件。')
    const mode = db.prepare('SELECT demo FROM meta').all()
    if (mode.length !== 1 || mode[0].demo !== Number(demo))
      throw Error('数据库与运行模式不符，请检查 QH_DB 和 QH_DEMO')
    for (const key of ['accounts', 'departments', 'employees', 'attendance', 'requests', 'payroll']) {
      if (!tables.some((t) => t.name === key)) throw Error('企业数据库缺少基础表，请先核对备份与数据库版本。')
    }
    return 'existing'
  } finally {
    db.close()
  }
}
export function validateInitial(password) {
  if (
    typeof password !== 'string' ||
    password.trim().length < 8 ||
    password.length > 128 ||
    password.trim() === 'Qinghe2026!'
  )
    throw Error(
      '请设置 QH_ADMIN_PASSWORD 为独立的管理员密码。需 8 至 128 位，去掉两端空格后至少 8 位，不能使用演示密码。',
    )
}
