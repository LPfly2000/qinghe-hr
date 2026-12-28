import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { fixture } from '../tests/fixture.mjs'
import { snapshot } from './backup.js'
import { rehearse } from './storage.js'
import { verifyMaterialFiles } from './materialIntegrity.js'
import { limits } from '../shared/materials.js'
import sharp from 'sharp'
import { PDFDocument, PDFName, PDFString } from 'pdf-lib'
const image = sharp({ create: { width: 180, height: 130, channels: 3, background: '#008877' } })
const png = await image.png().toBuffer(),
  jpg = await image.jpeg().toBuffer()
const pdf = async (active = false, useObjectStreams = true) => {
  const doc = await PDFDocument.create()
  doc.addPage().drawText('Synthetic test, example only')
  if (active)
    doc.catalog.set(PDFName.of('OpenAction'), doc.context.obj({ S: 'JavaScript', JS: PDFString.of('') }))
  return Buffer.from(await doc.save({ useObjectStreams }))
}
const base = (bytes = png, ext = 'png') => ({
  name: '原文件.' + ext,
  mime: ext === 'pdf' ? 'application/pdf' : 'image/' + (ext === 'jpg' ? 'jpeg' : ext),
  base64: bytes.toString('base64'),
})
const view = (u, id, status) => u('materials/detail?id=' + id, undefined, status)
const act = (u, id, version, op, extra = {}, status) =>
  u('materials/act', { id, version, op, note: '核对示例', ...extra }, status)
async function setup(t, opt) {
  const f = await fixture(t, opt)
  const { db, root } = f
  const roles = await f.roles()
  const body = (employeeId = 'e12', file = base()) => ({
    employeeId,
    employeeVersion: db.byId('employees', employeeId).version,
    kind: '入职材料',
    title: '虚构样件-资料987',
    ...file,
  })
  const up = async (u = roles.s, b = body(), code) => (await u('materials/upload', b, code)).id
  async function connect(name) {
    const headers = { 'content-type': 'application/json', origin: root }
    const res = await fetch(root + '/api/login', {
      method: 'POST',
      headers,
      body: JSON.stringify({ username: name, password: 'Qinghe2026!' }),
    })
    assert.equal(res.status, 200)
    headers.cookie = res.headers.get('set-cookie').split(';')[0]
    headers['X-QH-Context'] = res.headers.get('x-qh-context')
    return async (id, revisionId, version = 1, code = 200) => {
      const r = await fetch(root + '/api/materials/download', {
        method: 'POST',
        headers,
        body: JSON.stringify({ id, revisionId, version }),
      })
      assert.equal(r.status, code)
      if (code === 200) {
        assert.match(
          r.headers.get('content-disposition'),
          /^attachment; filename="qh-[a-f0-9-]+-v\d+\.(pdf|png|jpg)"$/,
        )
        assert.match(r.headers.get('cache-control'), /no-store/)
        assert.equal(r.headers.get('content-type'), 'application/octet-stream')
        assert.equal(r.headers.get('x-content-type-options'), 'nosniff')
        assert.match(r.headers.get('content-security-policy'), /sandbox/)
        return Buffer.from(await r.arrayBuffer())
      }
      return r.json()
    }
  }
  return { ...f, ...roles, body, up, connect }
}
test('本人提交、HR 核对、退回重提、版本隔离、归档及收悉，下载逐字节一致', async (t) => {
  const { s, a, m, db, up, body, connect } = await setup(t)
  const id = await up()
  const first = await view(a, id)
  assert.equal(first.row.state, '待核对')
  const key = first.revisions[0].id
  await act(a, id, 1, 'archive', {}, 409)
  await act(s, id, 1, 'archive', {}, 403)
  await act(a, id, 1, 'return', { note: '' }, 400)
  await act(a, id, 1, 'return')
  const retry = {
    id,
    version: 2,
    employeeId: 'e12',
    employeeVersion: body().employeeVersion,
    ...base(jpg, 'jpg'),
  }
  await up(s, { ...retry, version: 1 }, 409)
  assert.equal(await up(s, retry), id)
  const next = await view(s, id)
  assert.equal(next.row.currentRev, 2)
  assert.equal(next.revisions.length, 2)
  const grab = await connect('admin')
  assert.deepEqual(await grab(id, key, 3), png)
  await act(a, id, 3, 'archive', {}, 409)
  assert.deepEqual(await grab(id, next.revisions[0].id, 3), jpg)
  await act(a, id, 3, 'archive')
  await act(s, id, 4, 'ack')
  await act(s, id, 5, 'ack', {}, 409)
  assert.ok((await view(a, id)).row.ack)
  assert.equal((await m('materials')).total, 0)
  assert.equal(db.one('SELECT count(*) n FROM material_events').n, 7)
})
test('同部门主管不能查看或下载，员工不能跨人、跨编号，通用状态和列表不含内容、原名、摘要', async (t) => {
  const { s, m, a, up, db, body, connect } = await setup(t)
  const id = await up()
  const other = await up(a, body('e11'))
  await view(m, id, 403)
  await view(s, other, 403)
  await up(s, body('e11'), 403)
  await m('materials?employeeId=e12', undefined, 403)
  await m('materials?state=全部', undefined, 400)
  const key = (await view(a, id)).revisions[0].id
  const otherKey = (await view(a, other)).revisions[0].id
  await (
    await connect('manager')
  )(id, key, 1, 403)
  await (
    await connect('staff')
  )(id, otherKey, 1, 403)
  await s('materials/download', undefined, 404)
  const idsha = db.byId('material_versions', key).digest
  for (const v of [
    await s('materials'),
    await view(s, id),
    await a('state'),
    await a.page('人事材料'),
    await a.page('工作台'),
    db.all('SELECT * FROM logs'),
    db.all("SELECT * FROM notices WHERE kind='material'"),
  ]) {
    const s = JSON.stringify(v)
    for (const raw of [base().base64, idsha, '原文件.png']) assert.equal(s.includes(raw), false)
  }
  assert.equal((await a('materials?state=待核对&q=987')).total, 1)
  assert.equal((await s('materials')).company, undefined)
})
test('HR 直接归档、本人不可自批、普通与压缩 PDF 都能读取，校验拒绝活动内容', async (t) => {
  const { db, up, a, body, s, connect } = await setup(t)
  await up(a, body('e1'), 409)
  for (const compressed of [true, false]) {
    const data = await pdf(false, compressed)
    const id = await up(a, body('e12', base(data, 'pdf')))
    const info = await view(s, id)
    assert.equal(info.row.state, '已归档')
    assert.deepEqual(await (await connect('staff'))(id, info.revisions[0].id), data)
    await up(a, body('e12', base(await pdf(true, compressed), 'pdf')), 400)
  }
  assert.equal(db.one('SELECT count(*) n FROM material_files').n, 2)
})
test('伪造内容、路径、超限、截断以及追加字节均被拒绝，不遗留文件', async (t) => {
  const { s, up, body, db } = await setup(t)
  const b = body()
  for (const bad of [
    { name: '../../secret.png' },
    { name: '双后缀.pdf.png' },
    { name: 'a.svg' },
    { mime: 'text/html' },
    { mime: 'application/pdf' },
    { base64: b.base64 + ' ' },
    { base64: '' },
    { base64: Buffer.alloc(limits.file + 1).toString('base64') },
    { state: '已归档' },
  ])
    await up(s, { ...b, ...bad }, 400)
  for (const file of [
    base(Buffer.from('%PDF-1.7\n%%EOF'), 'pdf'),
    base(jpg),
    base(png, 'jpg'),
    base(png.subarray(0, -10)),
    base(Buffer.concat([jpg, Buffer.from('more')]), 'jpg'),
    base(Buffer.concat([png, png])),
    base(
      await sharp({ create: { width: 8193, height: 1, channels: 3, background: 'blue' } })
        .png()
        .toBuffer(),
    ),
  ])
    await up(s, body('e12', file), 400)
  assert.equal(db.one('SELECT count(*) n FROM material_files').n, 0)
})
test('并发重复上传唯一，撤回与归档互斥，非本人方能作废和清理', async (t) => {
  const { up, s, a, db, body, connect } = await setup(t)
  const [one, two] = await Promise.all([
    s('materials/upload', body(), null),
    s('materials/upload', body(), null),
  ])
  assert.deepEqual([one.status, two.status].sort(), [200, 409])
  const id = (one.status === 200 ? one : two).value.id
  const key = (await view(s, id)).revisions[0].id
  await up(s, body(), 409)
  await act(s, id, 1, 'withdraw')
  await act(a, id, 1, 'archive', {}, 409)
  await act(a, id, 2, 'purge', {}, 409)
  await act(a, id, 2, 'void')
  await (
    await connect('staff')
  )(id, key, 3, 403)
  await act(a, id, 3, 'purge', { suffix: id.slice(-8) }, 400)
  await act(s, id, 3, 'purge', { suffix: id.slice(-8), confirmed: true }, 403)
  await act(a, id, 3, 'purge', { suffix: id.slice(-8), confirmed: true })
  await (
    await connect('admin')
  )(id, key, 4, 403)
  assert.equal((await s('materials')).personal.bytes, 0)
  assert.equal((await view(a, id)).row.state, '已清理')
  assert.equal(db.one('SELECT count(*) n FROM material_versions').n, 1)
  assert.throws(() => db.run('DELETE FROM material_events'), /不可删除/)
  assert.throws(() => db.run('UPDATE material_versions SET rev=4'), /不可修改/)
})
test('文件校验返回前重新验证会话和员工状态，拒绝已过期页面', async (t) => {
  const { db, up, s, body } = await setup(t)
  const original = body()
  db.run("UPDATE employees SET position='组员' WHERE id='e12'")
  await up(s, original, 409)
  const one = db.one
  let intercepted = false
  db.one = (sql, ...args) => {
    if (!intercepted && sql.includes('SELECT a.username,a.employeeId,a.role,e.name FROM accounts')) {
      intercepted = true
      db.run("UPDATE accounts SET disabled=1 WHERE username='staff'")
    }
    return one(sql, ...args)
  }
  await up(s, body(), 401)
  assert.equal(intercepted, true)
  assert.equal(db.one('SELECT count(*) n FROM material_files').n, 0)
})
test('临时文件库在线备份、恢复演练和文件数量与内容校验，已清理文件不进入新备份', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'qh-files-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'source.sqlite'),
    backup = join(dir, 'qh-20261227101010-' + '0'.repeat(32) + '.sqlite')
  const { up, db, s, a, body } = await setup(t, { file })
  const id = await up()
  await act(a, id, 1, 'return')
  await up(s, {
    id,
    version: 2,
    employeeId: 'e12',
    employeeVersion: body().employeeVersion,
    ...base(jpg, 'jpg'),
  })
  await snapshot(file, backup)
  const hash = createHash('sha256').update(readFileSync(backup)).digest('hex')
  const restored = await rehearse(backup, hash)
  const copy = new DatabaseSync(restored)
  try {
    verifyMaterialFiles(copy)
    const rows = copy
      .prepare('SELECT f.content FROM material_files f JOIN material_versions v ON v.id=f.id ORDER BY v.rev')
      .all()
    assert.deepEqual(
      rows.map((x) => Buffer.from(x.content)),
      [png, jpg],
    )
    copy.exec('DROP TRIGGER keep_material_files_content; DROP TRIGGER material_blob_retention')
    copy.exec('UPDATE material_files SET content=zeroblob(length(content))')
    assert.throws(() => verifyMaterialFiles(copy), /完整性/)
    copy.exec('DELETE FROM material_files')
    assert.throws(() => verifyMaterialFiles(copy), /完整性/)
  } finally {
    copy.close()
  }
  assert.throws(() => db.run('DELETE FROM material_files'), /未获清理/)
  await act(a, id, 3, 'void')
  await act(a, id, 4, 'purge', { suffix: id.slice(-8), confirmed: true })
  const clean = join(dir, 'clean.sqlite')
  await snapshot(file, clean)
  const fresh = new DatabaseSync(clean, { readOnly: true })
  try {
    verifyMaterialFiles(fresh)
    assert.equal(fresh.prepare('SELECT count(*) n FROM material_files').get().n, 0)
    assert.equal(fresh.prepare('SELECT count(*) n FROM material_versions').get().n, 2)
  } finally {
    fresh.close()
  }
})
// Capacity is derived only from the revision ledger. Simulate a full drive with
// metadata, without allocating 256 MiB or placing large test files on disk.
function reserve(db, employeeId, count, size) {
  const id = 'capacity-' + employeeId
  db.put('person_materials', {
    id,
    employeeId,
    title: '容量样件',
    kind: '入职材料',
    state: '已归档',
    currentRev: count,
    source: '人事归档',
    createdAt: '2026-01-01',
    updatedAt: '2026-01-01',
  })
  for (let rev = 1; rev <= count; rev++)
    db.put('material_versions', {
      id: id + '-' + rev,
      materialId: id,
      rev,
      ext: 'png',
      size,
      digest: 'a'.repeat(64),
      createdAt: '2026-01-01',
    })
}
test('版本账本统计容量，个人件数、个人字节、企业字节达到上限即拦截', async (t) => {
  const { db, body, a, s, up } = await setup(t)
  reserve(db, 'e12', 12, limits.file)
  assert.equal((await s('materials')).personal.bytes, limits.person)
  await up(s, body(), 409)
  reserve(db, 'e11', 200, 100)
  await up(a, body('e11'), 409)
  for (let n = 13; n <= 32; n++) reserve(db, 'e' + n, 12, limits.file)
  reserve(db, 'e33', 4, limits.file - 5000)
  assert.equal((await a('materials')).company.bytes, limits.company)
  await up(a, body('e10'), 409)
  assert.equal(db.one('SELECT count(*) n FROM material_files').n, 0)
})
test('员工角色改为主管仍限本人，管理权限撤销立即失去下载能力，新管理员可以接手', async (t) => {
  const { s, m, db, up, connect } = await setup(t)
  const id = await up()
  const current = (await view(s, id)).revisions[0]
  const former = await connect('admin')
  const replacement = await connect('manager')
  await replacement(id, current.id, 1, 403)
  db.run("UPDATE accounts SET role='manager' WHERE username='admin'")
  db.run("UPDATE accounts SET role='admin' WHERE username='manager'")
  await former(id, current.id, 1, 403)
  assert.deepEqual(await replacement(id, current.id), png)
  await act(m, id, 1, 'archive')
  assert.equal((await view(s, id)).row.state, '已归档')
})
test('登录身份头丢失时拒绝附件写操作，过期版本不能继续下载', async (t) => {
  const { s, body, up, connect } = await setup(t)
  await s('materials/upload', body(), 401, { 'X-QH-Context': '', origin: '' })
  const id = await up()
  const info = await view(s, id)
  await act(s, id, 1, 'withdraw')
  await (
    await connect('staff')
  )(id, info.revisions[0].id, 1, 409)
})
