// Read-only hand-off through the same scoped routes as any external client.
// No administrator cookie or direct database access. Output is unencrypted.
import { createHash } from 'node:crypto'
import {
  closeSync,
  createReadStream,
  existsSync,
  fsyncSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, isAbsolute, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { QingheClient, QingheError, listFilters } from './index.js'

const known = Object.keys(listFilters)
const sha = () => createHash('sha256')
const digest = (s) => sha().update(s).digest('hex')
const isSha = (s) => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
const validMonth = (v) => /^(19|20|21)\d\d-(0[1-9]|1[0-2])$/.test(v)
class TransferError extends Error {}
function need(ok, message = '交接资料与核验清单不符，请勿接收') {
  if (!ok) throw new TransferError(message)
}
const usage = `用法（请从 SDK 目录执行）
  node transfer.mjs preview 资源名列表 月份或-
  node transfer.mjs export 资源名列表 月份或- 预览校验值 专用私有父目录绝对路径
  node transfer.mjs verify 交接目录绝对路径 清单校验值
可选资源用半角逗号分隔。\n${known.join(',')}
attendance、attendanceDetails、payroll 必须指定 YYYY-MM。其他资源不按月份裁剪。
网络读取使用环境变量 QH_BASE_URL 和 QH_TOKEN。输出含明文授权数据，仅限受保护目录。`
function options(names, month) {
  const resources = names.split(',')
  need(
    resources.every((k) => known.includes(k)) && resources.length === new Set(resources).size,
    '请逐一指定有效资源名，不可重复',
  )
  const monthly = resources.some((k) => listFilters[k].includes('month'))
  need(
    monthly ? validMonth(month) : month === '-',
    monthly ? '考勤或工资须指定 YYYY-MM' : '所选资源没有月份筛选，请用 - 占位',
  )
  return resources
}
function privateDir(path, writing = false) {
  need(
    typeof process.getuid === 'function' && isAbsolute(path) && existsSync(path),
    '请指定现有的专用私有目录绝对路径',
  )
  need(!path.split(sep).some((x) => x === '.' || x === '..'), '请用无相对层级的绝对路径')
  const info = lstatSync(path.replace(/\/+$/, '') || sep)
  need(
    info.isDirectory() && info.uid === process.getuid() && !(info.mode & 0o077),
    '目录须由当前用户持有，权限 700，不能为链接',
  )
  const safe = realpathSync(path)
  const checked = lstatSync(safe)
  need(checked.dev === info.dev && checked.ino === info.ino, '请先核对目录位置')
  const sdk = dirname(fileURLToPath(import.meta.url))
  const project = existsSync(join(sdk, '../server/index.js')) ? dirname(sdk) : sdk
  const rel = relative(realpathSync(project), safe)
  if (writing)
    need(rel === '..' || rel.startsWith('..' + sep) || isAbsolute(rel), '输出位置请放在项目和 SDK 之外')
  return safe
}
async function get(request) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await request()
    } catch (error) {
      if (
        !(error instanceof QingheError) ||
        error.status !== 429 ||
        attempt >= 2 ||
        !(error.retryAfterSeconds > 0 && error.retryAfterSeconds <= 60)
      )
        throw error
      console.error('达到接口频率上限，按服务端提示等待后重试。')
      await wait(error.retryAfterSeconds * 1000)
    }
  }
}
async function collect(client, resource, period, destination) {
  const month = listFilters[resource].includes('month') ? period : null
  const name = resource + '.ndjson',
    hash = sha(),
    seen = new Set()
  const fd = destination ? openSync(join(destination, name), 'wx', 0o600) : null
  let bytes = 0,
    rows = 0,
    target = null
  try {
    for (let page = 1; ; page++) {
      const { total, data, pageSize } = await get(() =>
        client.list(resource, { page, pageSize: 200, ...(month ? { month } : {}) }),
      )
      target ??= total
      need(
        target === total && data.length === Math.min(pageSize, total - rows),
        '分页数量发生变化或数据不完整，请重新预览',
      )
      for (const record of data) {
        const ids = resource === 'attributes' ? [record?.employeeId, record?.fieldId] : [record?.id]
        const key = JSON.stringify(ids)
        need(
          ids.every((x) => typeof x === 'string' && x.length > 0) && !seen.has(key),
          '记录缺少编号或重复，请重新预览',
        )
        seen.add(key)
        const line = Buffer.from(JSON.stringify(record) + '\n')
        bytes += line.length
        rows++
        hash.update(line)
        if (fd !== null) writeFileSync(fd, line)
      }
      if (rows === target) break
    }
    if (fd !== null) fsyncSync(fd)
    return { resource, month, rows, bytes, sha256: hash.digest('hex') }
  } finally {
    if (fd !== null) closeSync(fd)
  }
}
function privateFile(path) {
  const info = lstatSync(path)
  need(info.isFile() && info.nlink === 1 && info.uid === process.getuid() && !(info.mode & 0o077))
  return info.size
}
async function verify(directory, expected) {
  const safe = privateDir(directory)
  need(isSha(expected))
  const manifest = join(safe, 'manifest.json')
  need(privateFile(manifest) <= 65536)
  const raw = readFileSync(manifest)
  need(digest(raw) === expected)
  const { files, format } = JSON.parse(raw.toString('utf8'))
  need(
    format === 'qinghe-scoped-export/1' &&
      Array.isArray(files) &&
      files.length > 0 &&
      files.length <= known.length,
  )
  need(
    readdirSync(safe).length === files.length + 1 &&
      new Set(files.map((f) => f.resource)).size === files.length,
  )
  for (const { resource, month, rows, bytes, sha256 } of files) {
    need(
      known.includes(resource) &&
        (listFilters[resource].includes('month') ? validMonth(month) : month === null),
    )
    const path = join(safe, resource + '.ndjson')
    need(privateFile(path) === bytes)
    const hash = sha()
    let lines = 0,
      size = 0
    for await (const chunk of createReadStream(path)) {
      hash.update(chunk)
      size += chunk.length
      for (const b of chunk) if (b === 10) lines++
    }
    need(size === bytes && lines === rows && hash.digest('hex') === sha256)
  }
  return { verified: true, files: files.length, rows: files.reduce((n, x) => n + x.rows, 0) }
}
async function run(args) {
  if (args.length === 0 || args[0] === '--help') {
    console.log(usage)
    return
  }
  const [mode, names, month, plan, parent] = args
  if (mode === 'verify' && args.length === 3) return verify(names, month)
  const write = mode === 'export'
  need(write ? args.length === 5 && isSha(plan) : mode === 'preview' && args.length === 3, usage)
  const resources = options(names, month)
  const baseUrl = process.env.QH_BASE_URL,
    token = process.env.QH_TOKEN
  need(baseUrl && token, '请通过 QH_BASE_URL 和 QH_TOKEN 设置服务根地址和只读令牌')
  const client = new QingheClient({ baseUrl, token })
  const home = write ? privateDir(parent, true) : null
  const profile = await get(() => client.me())
  need(
    ['admin', 'manager', 'staff'].includes(profile.role) && Array.isArray(profile.scopes),
    '无法核对账号范围',
  )
  need(
    resources.every((k) => profile.scopes.includes(k + ':read')),
    '所选资源超出令牌授权，请缩小本次范围',
  )
  need(
    profile.scopes.every((k) => k.endsWith(':read')),
    '请为交接单独签发只读令牌，移除写入、事件和导入等权限',
  )
  const started = new Date().toISOString()
  const dir = write ? mkdtempSync(join(home, 'qinghe-')) : null
  let complete = false
  try {
    const files = []
    for (const key of resources) files.push(await collect(client, key, month, dir))
    const identity = JSON.stringify(profile)
    need(
      JSON.stringify(await get(() => client.me())) === identity,
      '交接期间授权范围发生变化，请复核后重新预览',
    )
    const preview = digest(JSON.stringify([new URL(baseUrl).href, identity, files]))
    const summary = { role: profile.role, files: files.map(({ sha256, ...f }) => f) }
    if (!write) return { ...summary, preview }
    need(preview === plan, '当前授权、参数或数据与预览不一致，已取消本批，请重新预览')
    const content =
      JSON.stringify(
        {
          format: 'qinghe-scoped-export/1',
          started,
          finished: new Date().toISOString(),
          role: profile.role,
          files,
        },
        null,
        2,
      ) + '\n'
    writeFileSync(join(dir, 'manifest.json'), content, { flag: 'wx', mode: 0o600, flush: true })
    const manifest = digest(content)
    await verify(dir, manifest)
    complete = true
    return { ...summary, directory: dir, manifest }
  } finally {
    if (dir && !complete) rmSync(dir, { recursive: true, force: true })
  }
}
try {
  const result = await run(process.argv.slice(2))
  if (result) console.log(JSON.stringify(result, null, 2))
} catch (e) {
  if (e instanceof TransferError) console.error(e.message)
  else if (e instanceof QingheError)
    console.error('接口读取未完成，状态码 ' + e.status + '。请核对权限、服务地址和调用频率。')
  else console.error('未能完成交接，请检查文件、空间、权限和连接。不要使用未核验目录。')
  process.exitCode = 1
}
