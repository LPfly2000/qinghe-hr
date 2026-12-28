import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync } from 'node:fs'
import { dependenciesReady, distReady } from './build-info.mjs'
import { installation, validateInitial } from '../server/installation.js'
const command = process.argv[2]
function npm(...args) {
  execFileSync('npm', args, {
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'production', QH_STAGE: '0' },
  })
}
try {
  if (command === 'prepare') {
    if (!dependenciesReady()) {
      if (existsSync('node_modules') && lstatSync('node_modules').isSymbolicLink())
        throw Error('依赖目录为链接且版本不匹配，请先在独立目录运行 npm ci --include=dev')
      console.log('正在按锁文件安装依赖，首次启动可能需要联网。')
      npm('ci', '--include=dev', '--no-audit', '--no-fund', '--prefer-offline')
    }
    if (!dependenciesReady()) throw Error('依赖版本不匹配，请在新目录安装。')
    if (!distReady()) {
      console.log('前端、接口或 SDK 有变更，正在重新构建与校验。')
      npm('run', 'build')
    }
    if (!distReady()) throw Error('资源校验未通过，请检查构建输出。')
  } else if (command === 'company') {
    console.log(installation('data/company.sqlite', false))
  } else if (command === 'password') {
    validateInitial(process.env.QH_ADMIN_PASSWORD)
  } else throw Error('未指定准备步骤')
} catch (error) {
  console.error('启动准备失败。' + error.message)
  process.exitCode = 1
}
