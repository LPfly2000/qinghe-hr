import { createHash } from 'node:crypto'
const digest = (data) => createHash('sha256').update(data).digest('hex')
const check = (x) => {
  if (!x) throw Error('人事材料完整性检查未通过')
}
export function verifyMaterialFiles(db) {
  const tables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('person_materials','material_versions','material_files','material_events')",
    )
    .all()
  if (!tables.length) {
    if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='schema_migrations'").get())
      check(!db.prepare('SELECT 1 FROM schema_migrations WHERE version=39').get())
    return
  }
  check(tables.length === 4)
  check(
    !db
      .prepare(
        `SELECT 1 FROM person_materials m WHERE m.currentRev<>(SELECT count(*) FROM material_versions v WHERE v.materialId=m.id)
 OR NOT EXISTS(SELECT 1 FROM material_versions v WHERE v.materialId=m.id AND v.rev=m.currentRev)
 OR NOT EXISTS(SELECT 1 FROM material_events e WHERE e.materialId=m.id AND e.rev=m.currentRev) LIMIT 1`,
      )
      .get(),
  )
  check(
    !db
      .prepare(
        `SELECT 1 FROM material_files f LEFT JOIN material_versions v ON v.id=f.id WHERE v.id IS NULL LIMIT 1`,
      )
      .get(),
  )
  // Check one bounded payload at a time. A purged version keeps metadata but no blob.
  const query =
    db.prepare(`SELECT v.id,v.rev,v.size,v.digest,v.ext,m.state,m.currentRev,length(f.content) bytes,typeof(f.content) kind
 FROM material_versions v LEFT JOIN person_materials m ON m.id=v.materialId LEFT JOIN material_files f ON f.id=v.id`)
  const content = db.prepare('SELECT content FROM material_files WHERE id=?')
  for (const x of query.iterate()) {
    check(
      x.state &&
        x.rev >= 1 &&
        x.rev <= x.currentRev &&
        x.size > 0 &&
        x.size <= 1048576 &&
        /^[a-f0-9]{64}$/.test(x.digest) &&
        ['pdf', 'jpg', 'png'].includes(x.ext),
    )
    if (x.state === '已清理') {
      check(x.bytes === null)
      continue
    }
    check(x.bytes === x.size && x.kind === 'blob')
    check(digest(content.get(x.id).content) === x.digest)
  }
}
