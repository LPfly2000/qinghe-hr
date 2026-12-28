import { verifyMaterialFiles } from './materialIntegrity.js'
import { backup, DatabaseSync } from 'node:sqlite'
import { isEntrypoint } from './entry.js'
import { closeSync, openSync, unlinkSync } from 'node:fs'
import { resolve } from 'node:path'

// The source can continue serving requests. Refuse to overwrite any previous snapshot.
export async function snapshot(source, target) {
  const original = new DatabaseSync(source, { readOnly: true })
  try {
    if (original.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='qh_drill'").get())
      throw new Error('不能将演练库制作成正式备份')
    const file = openSync(target, 'wx', 0o600)
    closeSync(file)
    try {
      await backup(original, target)
      const copy = new DatabaseSync(target)
      try {
        copy.exec('PRAGMA journal_mode=DELETE; PRAGMA secure_delete=ON; DELETE FROM sessions;')
        if (
          copy.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='integration_keys'").get()
        )
          copy.exec('UPDATE integration_keys SET revoked=1')
        if (copy.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='account_invites'").get())
          copy.exec("UPDATE account_invites SET digest=NULL,result='副本撤销' WHERE digest IS NOT NULL")
        // Operational backups retain the signed-off HR records, not personal
        // conversation histories or their transient deduplication receipts.
        for (const table of ['integration_hashes', 'integration_sync', 'chat_turns', 'chat_threads', 'chat_receipts']) {
          if (copy.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table))
            copy.exec('DELETE FROM ' + table)
        }
        if (
          copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
          copy.prepare('PRAGMA foreign_key_check').get()
        ) {
          throw new Error('备份完整性检查失败')
        }
        verifyMaterialFiles(copy)
      } finally {
        copy.close()
      }
    } catch (error) {
      unlinkSync(target)
      throw error
    }
  } finally {
    original.close()
  }
}

if (isEntrypoint(import.meta)) {
  process.umask(0o077)
  const src =
    process.env.QH_DB ||
    resolve(import.meta.dirname, '../data', process.env.QH_DEMO === '0' ? 'company.sqlite' : 'demo.sqlite')
  const destination = process.argv[2]
  if (!destination) throw new Error('用法：node server/backup.js <新备份文件路径>')
  await snapshot(src, resolve(destination))
  console.log('已完成备份与完整性检查，登录会话已移除，副本接口密钥已撤销。请将备份存放在受保护的位置。')
}
