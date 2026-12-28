// Serve an already initialized company behind a trusted local TLS proxy.
// This entry never initializes a database, reads a bootstrap password or chooses
// a site from the browser request.
import { resolve, isAbsolute } from 'node:path'
import { startServer } from '../server/index.js'
import { installation } from '../server/installation.js'
import { siteOrigin } from '../server/pairing.js'
import { distReady } from './build-info.mjs'
process.chdir(resolve(import.meta.dirname, '..'))
try {
  for (const k of ['QH_ADMIN_PASSWORD', 'QH_DRILL', 'QH_STAGE', 'QH_LINKED_DEMO']) delete process.env[k]
  const site = siteOrigin(process.env.QH_SITE_ORIGIN?.trim(), false, true)
  if (!site) throw Error('请设置 QH_SITE_ORIGIN 为企业 HTTPS 根地址。')
  if (process.env.QH_DEMO === '1') throw Error('请先退出演示模式。')
  const path = process.env.QH_DB || resolve('data/company.sqlite')
  if (!isAbsolute(path) || installation(path, false) !== 'existing')
    throw Error('请指定已初始化企业库的绝对路径。')
  const port = Number(process.env.PORT || 4174)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('指定的监听端口无效。')
  if (!distReady()) throw Error('请先运行 node scripts/setup.mjs prepare 校验发行文件。')
  Object.assign(process.env, {
    QH_SITE_ORIGIN: site,
    QH_DB: path,
    QH_DEMO: '0',
    QH_SECURE_COOKIE: '1',
    PORT: String(port),
  })
  console.log('仅在本机监听，需由 HTTPS 反向代理将企业站点转发到 127.0.0.1:' + port + '。')
  startServer()
} catch (e) {
  console.error('企业入口未启动。' + e.message)
  process.exitCode = 1
}
