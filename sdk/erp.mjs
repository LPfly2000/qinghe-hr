import { readFile } from 'node:fs/promises'
import { QingheClient } from './index.js'

// The ERP adapter supplies a reviewed field mapping and persists the original
// input with its key. Never update appVersion automatically while retrying.
const { QH_BASE_URL: baseUrl, QH_TOKEN: token } = process.env
const client = new QingheClient({ baseUrl, token })
const { appIds, scopes } = await client.me()
if (appIds?.length !== 1 || !scopes.includes('records:create')) throw Error('需要单应用建单密钥')
const {
  data: [def],
} = await client.list('apps')
if (!def || def.id !== appIds[0]) throw Error('请核对应用授权')
const [, , mode, file] = process.argv
if (!mode) {
  console.log(
    JSON.stringify({ app: def.id, appVersion: def.version, fields: def.extra, rules: def.fieldRules }),
  )
} else if (mode === '--submit' && file) {
  const { key, row } = JSON.parse((await readFile(file, 'utf8')).replace(/^\uFEFF/, ''))
  if (row.app !== def.id) throw Error('请核对目标应用')
  const { data, replayed } = await client.createRecord(row, key)
  const {
    data: [record],
  } = await client.list('records', { app: def.id, recordId: data.id })
  if (!record) throw Error('已收到建单回执，当前无法读取原单，请核对权限')
  console.log(JSON.stringify({ id: data.id, replayed, status: record.status, version: record.version }))
} else throw Error('省略参数仅列出定义。确认建单请传 --submit 文件名')
