import { chapters } from '../shared/handbook.js'
const handbookSources = [
  'scripts/handbook.mjs',
  'scripts/handbook',
  'docs/预览',
  'docs/手机预览',
  'docs/安卓预览',
  ...chapters.filter((x) => !x[1].startsWith('预览')).map((c) => 'docs/' + c[1] + '.md'),
]

import { createHash } from 'node:crypto'
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const read = (path) => JSON.parse(readFileSync(path, 'utf8'))
const pkg = read('package.json')
export function dependenciesReady() {
  const lock = read('package-lock.json').packages
  return Object.keys({ ...pkg.dependencies, ...pkg.devDependencies }).every((name) => {
    const path = 'node_modules/' + name
    try {
      return existsSync(path + '/package.json') && read(path + '/package.json').version === lock[path].version
    } catch {
      return false
    }
  })
}
function digest(paths) {
  const hash = createHash('sha256')
  const add = (p) => {
    if (statSync(p).isDirectory()) {
      for (const name of readdirSync(p).sort()) {
        if (
          name.startsWith('.') ||
          name === 'node_modules' ||
          name === '__pycache__' ||
          (!paths.includes('dist') && /\.(tgz|pyc|zip)$/.test(name))
        )
          continue
        if (name === 'release.json' && p === 'dist') continue
        add(join(p, name))
      }
    } else {
      hash
        .update(p)
        .update('\0')
        .update(createHash('sha256').update(readFileSync(p)).digest())
    }
  }
  paths.forEach(add)
  return hash.digest('hex')
}
const inputs = () =>
  digest([
    'src',
    'public',
    'shared',
    'server',
    'sdk',
    'index.html',
    'mobile/index.html',
    'vite.config.js',
    'package.json',
    'package-lock.json',
    'docs/开放接口.md',
    'docs/openapi.json',
    ...handbookSources,
    'scripts/distribute.mjs',
    'scripts/build-info.mjs',
  ])
function report() {
  return { version: pkg.version, sources: inputs(), assets: digest(['dist']) }
}
export function distReady() {
  if (!existsSync('dist/release.json')) return false
  try {
    return JSON.stringify(read('dist/release.json')) === JSON.stringify(report())
  } catch {
    return false
  }
}
export function finishBuild() {
  writeFileSync('dist/release.json', JSON.stringify(report()) + '\n')
}
