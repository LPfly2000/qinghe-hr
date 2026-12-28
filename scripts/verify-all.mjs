// Run on a fresh source snapshot. No test may use an installation's database,
// hosted app, backup folder or browser profile. Use "npm run verify:full".
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { resolve, join, basename } from 'node:path'
const project = resolve(import.meta.dirname, '..'),
  original = resolve(process.env.QH_V1_ZIP || join(project, '..', '青禾人事-v1.0.zip')),
  previous = resolve(process.env.QH_V2_ZIP || join(project, '..', '青禾人事-v2.0.zip'))
const scratch = mkdtempSync(join(tmpdir(), 'qinghe-verify-'))
const root = join(scratch, 'qinghe-hr')
const env = Object.fromEntries(
  Object.entries(process.env).filter(
    ([name]) => !/^QH_|^(PORT|HOST|INIT_CWD|DB_PATH|NODE_ENV|DATABASE_URL)$/.test(name),
  ),
)
env.QH_STAGE = '1'
env.QH_AXE_PATH = join(project, 'node_modules', 'axe-core', 'axe.min.js')
env.INIT_CWD = root
env.PYTHONDONTWRITEBYTECODE = '1'
env.NO_COLOR = '1'
const start = Date.now(),
  failures = [],
  npm = process.platform === 'win32' ? 'npm.cmd' : 'npm',
  node = process.execPath
let groups = 0,
  tests = 0
const elapsed = (time) => ((Date.now() - time) / 1000).toFixed(1) + 's'
function task(label, exe, args, overrides = {}) {
  const began = Date.now()
  const childEnv = { ...env, ...overrides }
  if (childEnv.QH_STAGE === null) delete childEnv.QH_STAGE
  const out = spawnSync(exe, args, {
    cwd: root,
    env: childEnv,
    encoding: 'utf8',
    timeout: 300000,
    maxBuffer: 64 * 1024 * 1024,
  })
  groups++
  const log = (out.stdout || '') + '\n' + (out.stderr || '')
  const matches = [...log.matchAll(/^[ℹ#] +(pass|skipped|cancelled|todo|fail) +(\d+)\s*$/gm)]
  const counts = Object.fromEntries(matches.map((m) => [m[1], Number(m[2])]))
  const skipped = counts.skipped || counts.cancelled || counts.todo || counts.fail
  const success = out.status === 0 && !out.error && !skipped && (!args.includes('--test') || counts.pass > 0)
  const summary = counts.pass
    ? counts.pass + ' 项用例'
    : (out.stdout || '')
        .trim()
        .split('\n')
        .filter((x) => /^(通过|PASS|✔|成功|✓|JS、Python|OpenAPI|共计)/.test(x))
        .at(-1)
        ?.slice(0, 100)
  if (success && counts.pass) tests += counts.pass
  console.log([success ? '通过' : '失败', label, elapsed(began), summary].filter(Boolean).join('  '))
  if (!success) {
    failures.push(label)
    const details = log.split(scratch).join('[临时目录]').split(project).join('[项目]')
    console.error(
      '失败详情 · ' +
        label +
        '\n' +
        (out.error?.message || '') +
        (details.length > 8000 ? details.slice(0, 3500) + '\n…\n' + details.slice(-4100) : details),
    )
  }
  return success
}
try {
  for (const file of [
    'README.md',
    'android/README.md',
    '初始化企业库.command',
    '启动青禾演示.command',
    '启动手机联动演示.command',
    '启动企业手机服务.command',
    'deploy',
    'package.json',
    'package-lock.json',
    'index.html',
    'mobile',
    'vite.config.js',
    'scripts',
    'sdk',
    'server',
    'shared',
    'src',
    'docs',
    'public',
    'qa',
    'tests',
    'bench',
    '.prettierrc',
  ]) {
    cpSync(join(project, file), join(root, file), {
      recursive: true,
      filter: (path) =>
        !['.DS_Store', 'node_modules', '__pycache__', '.sandbox', '.git'].includes(basename(path)) &&
        !/\.(tgz|zip|sqlite.*|db|pyc)$/.test(path),
    })
  }
  symlinkSync(join(project, 'node_modules'), join(root, 'node_modules'), 'dir')
  const version = JSON.parse(readFileSync(join(root, 'package.json'))).version
  console.log(
    '青禾人事 ' +
      version +
      ' · ' +
      new Date().toISOString() +
      ' · Node ' +
      process.version +
      ' · ' +
      process.platform +
      ' ' +
      process.arch,
  )
  if (!task('隔离构建与接口契约', npm, ['run', 'build'])) throw Error('构建失败，无法运行浏览器验收')
  task('服务端与业务规则', npm, ['test'])
  task('核心浏览器流程', node, ['tests/browser.mjs'])
  task('SDK 单元测试', npm, ['--prefix', 'sdk', 'test'])
  task('JS、Python 联调', node, ['sdk/smoke.mjs'])
  task('TypeScript 严格类型', node, [
    'node_modules/typescript/bin/tsc',
    '--target',
    'ES2022',
    '--module',
    'NodeNext',
    '--moduleResolution',
    'NodeNext',
    '--strict',
    '--noEmit',
    'sdk/example.ts',
  ])
  if (existsSync(original) || process.env.QH_V1_ZIP)
    task('v1 双库升级、重启与恢复', node, ['qa/upgrade.mjs', original])
  else console.log('未提供旧版发布包。设置 QH_V1_ZIP 可附加六组升级 / 重启 / 恢复检查。')
  if (existsSync(previous) || process.env.QH_V2_ZIP)
    task('v2 双库升级、重启与恢复', node, ['qa/upgrade.mjs', previous])
  else console.log('未提供 2.0 发行包。设置 QH_V2_ZIP 可验证手机端上线前的双库迁移。')
  task('独立用户旅程', node, ['qa/run.mjs', '.'], { QH_STAGE: null })
  const scripts = readdirSync(join(root, 'qa'))
    .filter((f) => f.endsWith('.mjs'))
    .sort()
  const nodeTests = scripts.filter((f) => /^(round\d+(-[a-z]+)?|recruit-lifecycle|.*\.test)\.mjs$/.test(f))
  for (const ui of [false, true]) {
    const refs = nodeTests.filter((f) => f.endsWith('-ui.mjs') === ui).map((f) => 'qa/' + f)
    task(ui ? '独立浏览器回归' : '独立规则与数据回归', node, [
      '--test',
      '--test-concurrency=' + (ui ? 1 : 3),
      ...refs,
    ])
  }
  task('考勤全流程', node, ['tests/attendance-flow.mjs'])
  for (const name of scripts) {
    if (
      nodeTests.includes(name) ||
      ['browser-fixture.mjs', 'journeys.mjs', 'run.mjs', 'upgrade.mjs'].includes(name)
    )
      continue
    const axe = readFileSync(join(root, 'qa', name), 'utf8').includes("'--axe'")
    task('专项 ' + name.replace('.mjs', '') + (axe ? ' + axe' : ''), node, [
      'qa/' + name,
      ...(axe ? ['--axe'] : []),
    ])
  }
  console.log(
    '完成 ' +
      (groups - failures.length) +
      ' / ' +
      groups +
      ' 组，含 ' +
      tests +
      ' 项通过的 node:test 用例，独立脚本流程另计。耗时 ' +
      elapsed(start),
  )
  if (failures.length) {
    console.error('需处理 ' + failures.join('、'))
    process.exitCode = 1
  }
} finally {
  rmSync(scratch, { recursive: true, force: true, maxRetries: 4 })
}
