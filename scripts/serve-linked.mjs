// A stable, separate demo for side-by-side phone and workbench scenarios.
import { resolve } from 'node:path'
import { startServer } from '../server/index.js'
import { distReady } from './build-info.mjs'
process.chdir(resolve(import.meta.dirname, '..'))
if (!distReady()) throw Error('请先运行 node scripts/setup.mjs prepare，准备当前版本的电脑和手机页面。')
for (const name of ['QH_ADMIN_PASSWORD', 'QH_SITE_ORIGIN', 'QH_SECURE_COOKIE', 'QH_STAGE', 'QH_DRILL'])
  delete process.env[name]
const port = Number(process.env.PORT || 4175)
if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('指定的监听端口无效。')
Object.assign(process.env, {
  QH_DEMO: '1',
  QH_LINKED_DEMO: '1',
  QH_DB: resolve('data/linked-demo.sqlite'),
  PORT: String(port),
})
const server = startServer()
server.once('listening', () =>
  console.log(
    '独立演示库 · 请只使用模拟数据。电脑上可用 http://localhost:' +
      server.address().port +
      '/mobile/ 单独登录员工。',
  ),
)
