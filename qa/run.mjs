// Use an isolated zip snapshot or build a temporary source copy. Never start the daily app.
import { mkdtempSync, existsSync, symlinkSync, cpSync, rmSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'

const project = resolve(import.meta.dirname, '..')
const input = resolve(process.argv[2] || join(project, '..', '青禾人事-v1.0.zip'))
const scratch = mkdtempSync(join(tmpdir(), 'qinghe-journeys-'))
const root = join(scratch, 'qinghe-hr')
function run(command, args, cwd) {
  const result = spawnSync(command, args, { cwd, stdio: 'inherit' })
  if (result.error) throw result.error
  return result.status ?? 1
}
try {
  const build = statSync(input).isDirectory()
  if (build) {
    for (const file of [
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
    ]) {
      const path = join(input, file)
      if (existsSync(path))
        cpSync(path, join(root, file), { recursive: true, filter: (path) => !path.endsWith('/node_modules') })
    }
  } else if (run('unzip', ['-q', input, '-d', scratch], scratch)) throw Error('基线解压失败')
  if (!existsSync(join(root, 'server/index.js'))) throw Error('找不到青禾服务源文件')
  symlinkSync(join(project, 'node_modules'), join(root, 'node_modules'), 'dir')
  if (build && run('npm', ['run', 'build'], root)) throw Error('临时目录构建失败')
  process.exitCode = run(
    process.execPath,
    [join(import.meta.dirname, 'journeys.mjs'), root, process.argv[3] || ''],
    root,
  )
} finally {
  // scratch is a freshly created private directory, the dependency symlink is not traversed.
  rmSync(scratch, { recursive: true })
}
