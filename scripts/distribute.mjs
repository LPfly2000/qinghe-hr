import { handbook } from './handbook.mjs'
import { execFileSync } from 'node:child_process'
import { copyFileSync, readFileSync, renameSync } from 'node:fs'
import assert from 'node:assert/strict'
import parser from '@apidevtools/swagger-parser'
import { recordScopes } from '../server/integrationRecords.js'
import { scopes, syncResources, attendanceAliases } from '../server/integrations.js'
import { eventResources } from '../server/integrationEvents.js'
import { eventResources as sdkEvents, listFilters, syncResources as sdkResources } from '../sdk/index.js'

const out = process.env.QH_STAGE === '1' ? '.sandbox/stage' : 'dist'
const spec = JSON.parse(readFileSync('docs/openapi.json'))
await parser.validate('docs/openapi.json')
const checkSet = (a, b, label) => assert.deepEqual([...a].sort(), [...b].sort(), label + ' 与 OpenAPI 不一致')
assert.equal(spec.info.version, JSON.parse(readFileSync('sdk/package.json')).version)
checkSet(scopes, spec.components.schemas.Access.properties.scopes.items.enum, '签发权限')
checkSet(
  syncResources,
  spec.paths['/changes'].get.parameters.find((p) => p.name === 'resource').schema.enum,
  '同步资源',
)
checkSet(syncResources, sdkResources, 'JS SDK 同步资源')
checkSet(
  Object.keys(listFilters),
  Object.entries(spec.paths)
    .filter(([, r]) => r.get?.parameters?.some((p) => p.name === 'page'))
    .map(([p]) => p.slice(1)),
  'JS SDK 资源',
)
for (const [resource, filters] of Object.entries(listFilters)) {
  const { get } = spec.paths['/' + resource]
  checkSet(
    ['page', 'pageSize', ...filters],
    get.parameters.map((p) => p.name),
    resource + ' 的查询参数',
  )
  assert.deepEqual(get['x-required-scopes'], [resource + ':read'])
}
checkSet(eventResources, sdkEvents, 'SDK 事件主题')
checkSet(
  eventResources,
  spec.paths['/events'].get.parameters.find((p) => p.name === 'resource').schema.enum,
  '事件读取',
)
checkSet(eventResources, spec.components.schemas.EventAck.properties.resource.enum, '事件确认')
assert.ok(spec.paths['/events/ack'].post.responses[409])
for (const route of [spec.paths['/events'].get, spec.paths['/events/ack'].post]) {
  assert.deepEqual(
    route['x-scopes-by-resource'],
    Object.fromEntries(eventResources.map((r) => [r, 'events:' + r])),
  )
}
for (const path of ['/punches', '/punches/preview'])
  assert.deepEqual(spec.paths[path].post['x-required-scopes'], ['attendance:import'])
assert.deepEqual(spec.paths['/records'].post['x-required-scopes'], recordScopes)
const writes = Object.entries(spec.paths).filter(
  ([path, r]) => r.post && !['/events/ack', '/punches/preview'].includes(path),
)
checkSet(
  writes.map(([path]) => path),
  ['/requests', '/requests/withdraw', '/requests/cancelLeave', '/punches', '/records'],
  '写入接口',
)
for (const [, r] of writes) {
  assert.ok(r.post.parameters.some((p) => p.name === 'Idempotency-Key' && p.required && p.in === 'header'))
  assert.ok(r.post.responses[200] && r.post.responses[201] && r.post.responses[409])
}
checkSet(
  Object.keys(attendanceAliases),
  spec.components.schemas.AttendanceFormats.properties.aliases.required,
  '考勤机列名',
)
// The CSV importer is a browser-only module. Keep the documented aliases in step
// without executing bundled JSX or evaluating source text during the build.
const importer = readFileSync('src/AttendanceImport.jsx', 'utf8')
  .split('const aliases = ')[1]
  ?.split('function normalize')[0]
const actual = Object.fromEntries(
  [...importer.matchAll(/(\w+):\s*\[([^\]]+)\]/g)].map(([, key, items]) => [
    key,
    [...items.matchAll(/['"]([^'"]+)['"]/g)].map((m) => m[1]),
  ]),
)
assert.deepEqual(actual, attendanceAliases, '考勤机导入别名与外部接口不一致')
const form = readFileSync('src/Integrations.jsx', 'utf8')
for (const scope of scopes) assert.ok(form.includes("'" + scope + "'"), '密钥管理页面缺少权限 ' + scope)

for (const [src, name] of [
  ['docs/openapi.json', 'openapi.json'],
  ['docs/开放接口.md', 'integration-guide.md'],
  ['sdk/README.md', 'sdk-readme.md'],
  ['sdk/qinghe.py', 'qinghe.py'],
  ['sdk/example.py', 'example.py'],
  ['sdk/events.py', 'events.py'],
  ['sdk/erp.py', 'erp.py'],
])
  copyFileSync(src, out + '/' + name)
const [archive] = JSON.parse(
  execFileSync('npm', ['pack', './sdk', '--pack-destination', out, '--ignore-scripts', '--json'], {
    encoding: 'utf8',
  }),
)
renameSync(out + '/' + archive.filename, out + '/qinghe-sdk.tgz')
console.log('OpenAPI 契约校验完成，JS、TS 和 Python SDK 已分发')
handbook(out)
if (out === 'dist') {
  const { finishBuild } = await import('./build-info.mjs')
  finishBuild()
}
