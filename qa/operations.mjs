// Black-box CLI handoff. All listeners, accounts, files and secrets are disposable.
// Never run the Finder launchers directly: they target fixed local ports.
import test from 'node:test'
import sharp from 'sharp'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { createHash, randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  realpathSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
} from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const root = resolve(import.meta.dirname, '..')
const digest = (path) => createHash('sha256').update(readFileSync(path)).digest('hex')
const password = () => '临时-' + randomUUID()
const health = (file) => {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    assert.equal(db.prepare('PRAGMA integrity_check').get().integrity_check, 'ok')
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), [])
    const count = (sql) => db.prepare('SELECT COUNT(*) n FROM ' + sql).get().n
    return {
      sessions: count('sessions'),
      keys: count('integration_keys WHERE revoked=0'),
      invitations: count('account_invites WHERE digest IS NOT NULL'),
      employees: count('employees'),
      steps: count('schema_migrations'),
    }
  } finally {
    db.close()
  }
}
function provision(t) {
  assert.equal(process.env.QH_STAGE, '1', '仅在 QH_STAGE=1 的隔离验收中运行')
  const stage = join(root, '.sandbox/stage')
  assert.ok(existsSync(join(stage, 'index.html')), '需先完成阶段构建')
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'qh-operations-')))
  const project = join(dir, '青禾 交付副本'),
    store = join(dir, '独立 数据'),
    backups = join(dir, '在线 备份')
  const processes = new Set()
  t.after(async () => {
    try {
      await Promise.all([...processes].map((x) => x.stop()))
    } finally {
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
    }
  })
  mkdirSync(project)
  mkdirSync(store, { mode: 0o700 })
  for (const f of ['package.json', 'package-lock.json', 'server', 'shared', 'scripts'])
    cpSync(join(root, f), join(project, f), {
      recursive: true,
      filter: (p) => !/\.(db|sqlite)(-.*)?$/.test(p),
    })
  symlinkSync(join(root, 'node_modules'), join(project, 'node_modules'), 'dir')
  mkdirSync(join(project, '.sandbox'))
  symlinkSync(stage, join(project, '.sandbox/stage'), 'dir')
  const defaults = {
    HOME: dir,
    PATH: process.env.PATH,
    TMPDIR: dir,
    LANG: 'en_US.UTF-8',
    PORT: '0',
    QH_DEMO: '0',
    QH_STAGE: '1',
    QH_BACKUP_DIR: backups,
    npm_config_offline: 'true',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
    npm_config_update_notifier: 'false',
  }
  const alias = join(dir, 'current')
  symlinkSync(project, alias, 'dir')
  const cmd = (script, args = [], env = {}, ok = true, base = project) => {
    const result = spawnSync(process.execPath, [join(base, 'server', script + '.js'), ...args], {
      cwd: dir,
      env: { ...defaults, ...env },
      encoding: 'utf8',
      timeout: 30000,
    })
    assert.ifError(result.error)
    assert.equal(result.signal, null)
    assert.equal(result.status === 0, ok, script + ' 退出状态不符 ' + result.status)
    return result
  }
  async function start(file, options = {}, shouldStart = true, base = project) {
    const child = spawn(process.execPath, [join(base, 'server/index.js')], {
      cwd: dir,
      env: { ...defaults, QH_DB: file, ...options },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const done = once(child, 'close')
    let stdout = '',
      stderr = ''
    const instance = {
      async stop() {
        if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM')
        const force = setTimeout(() => child.kill('SIGKILL'), 7000)
        try {
          await done
        } finally {
          clearTimeout(force)
          processes.delete(instance)
        }
      },
    }
    processes.add(instance)
    const url = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('临时实例启动超时')), 30000)
      const finish = (value) => {
        clearTimeout(timer)
        resolve(value)
      }
      child.stdout.setEncoding('utf8').on('data', (part) => {
        stdout += part
        const match = stdout.match(/http:\/\/127\.0\.0\.1:(\d+)\s/)
        if (match) finish(match[0].trim())
      })
      child.stderr.setEncoding('utf8').on('data', (part) => {
        stderr += part
      })
      done.then(() => finish(''), reject)
    })
    if (!shouldStart) {
      assert.ok(!url && child.exitCode > 0, '应拒绝启动的实例实际启动了')
      await instance.stop()
      return stderr
    }
    assert.ok(url, '临时实例未启动')
    assert.notEqual(new URL(url).port, '4173')
    assert.notEqual(new URL(url).port, '4174')
    if (options.QH_ADMIN_PASSWORD) assert.ok(!(stdout + stderr).includes(options.QH_ADMIN_PASSWORD))
    const session = (cookie = '') => {
      let context = ''
      const call = async (path, body, expected = 200, headers = {}) => {
        const response = await fetch(url + '/api/' + path, {
          method: body ? 'POST' : 'GET',
          headers: {
            cookie,
            origin: url,
            'Content-Type': 'application/json',
            'X-QH-Context': context,
            ...headers,
          },
          body: body ? JSON.stringify(body) : undefined,
          redirect: 'error',
          signal: AbortSignal.timeout(30000),
        })
        if (response.headers.get('content-type') === 'application/octet-stream') {
          assert.equal(response.status, expected)
          return Buffer.from(await response.arrayBuffer())
        }
        const data = await response.json()
        assert.equal(response.status, expected, path + ' 响应 ' + response.status + ' ' + (data.error || ''))
        cookie = response.headers.get('set-cookie')?.split(';')[0] || cookie
        context = response.headers.get('x-qh-context') || context
        return data
      }
      call.cookie = () => cookie
      return call
    }
    const login = async (password, username = 'admin') => {
      const call = session()
      await call('login', { username, password })
      return call
    }
    return { ...instance, url, login, session }
  }
  return { dir, store, backups, project, alias, cmd, start, defaults }
}

test('O01 实际进程启动与重启，企业初始账号、演示隔离和前端发布资源完整性', async (t) => {
  const { project, store, start } = provision(t)
  const file = join(store, '企业.sqlite')
  const secret = password()
  await start(file, {}, false)
  assert.equal(existsSync(file), false)
  const company = await start(file, { QH_ADMIN_PASSWORD: secret })
  const demo = await start(join(store, '演示.sqlite'), { QH_DEMO: '1' })
  assert.equal((await company.session()('info')).demo, false)
  assert.equal((await demo.session()('info')).demo, true)
  const admin = await company.login(secret)
  const state = await admin('state')
  assert.deepEqual([state.employees.length, state.departments.length, state.shifts.length], [1, 1, 1])
  assert.equal(state.employees[0].code, '001')
  assert.equal(state.employees[0].name, '管理员')
  const sample = await demo.login('Qinghe2026!')
  assert.equal((await sample('state')).employees.length, 126)
  assert.notEqual(admin.cookie().split('=')[0], sample.cookie().split('=')[0])
  await company.session(sample.cookie())('state', undefined, 401)
  const page = await fetch(company.url)
  assert.equal(page.status, 200)
  const html = await page.text()
  assert.match(html, /青禾人事/)
  const assets = Array.from(html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g), (m) => m[1])
  assert.ok(assets.some((a) => a.endsWith('.js')) && assets.some((a) => a.endsWith('.css')))
  for (const asset of [
    ...assets,
    '/openapi.json',
    '/qinghe-sdk.tgz',
    '/qinghe.py',
    '/erp.py',
    '/example.py',
    '/events.py',
    '/integration-guide.md',
  ]) {
    const response = await fetch(company.url + asset)
    assert.equal(response.status, 200)
    const actual = createHash('sha256')
      .update(new Uint8Array(await response.arrayBuffer()))
      .digest('hex')
    assert.equal(actual, digest(join(project, '.sandbox/stage', asset)))
  }
  await admin('save', { key: 'departments', row: { name: '企业试用部', head: '负责人' } })
  await company.stop()
  await demo.stop()
  await start(file, { QH_DEMO: '1' }, false)
  const resumed = await start(file)
  const current = await resumed.login(secret)
  assert.ok((await current('state')).departments.some((x) => x.name === '企业试用部'))
  assert.equal((await current('state')).employees.length, 1)
  await resumed.stop()
  assert.ok(!existsSync(join(project, 'data')))
  assert.ok(health(file).steps > 0)
})

async function populate(client) {
  const { today } = await client('state')
  const staff = []
  for (const code of ['OPS-101', 'OPS-102']) {
    const { id } = await client('save', {
      key: 'employees',
      row: {
        code,
        name: '验收员工' + code.slice(-1),
        hireDate: today,
        department: '管理部',
        position: '核对员',
        salary: 4200,
        shiftId: 'day',
      },
    })
    staff.push(id)
  }
  await client('save', {
    key: 'payroll',
    row: {
      employeeId: staff[0],
      month: today.slice(0, 7),
      status: '草稿',
      base: 4200,
      components: [
        { label: '奖金', amount: 25.01, side: 'plus' },
        { label: '个人社保', amount: 22.5, side: 'minus' },
      ],
    },
  })
  const body = { employeeIds: staff, validHours: 24 }
  const inv = 'accounts/invitations/'
  const { token } = await client(inv + 'preview', body)
  const { invitations } = await client(inv + 'issue', { ...body, token })
  assert.equal(invitations.length, 2)
  const expires = new Date(Date.parse(today) + 7 * 86400000).toISOString().slice(0, 10)
  const issued = await client('keys', {
    name: '验收专用',
    username: 'admin',
    scopes: ['employees:read'],
    expires,
  })
  return { invitations, key: issued.token, ids: staff }
}
async function checkSnapshotState(admin) {
  const state = await admin('state')
  assert.equal(state.employees.length, 3)
  assert.equal(state.payroll.length, 1)
  assert.equal(state.payroll[0].total, 4202.51)
  assert.equal(state.payroll[0].status, '草稿')
  const invites = (await admin('accounts/invitations')).rows
  assert.equal(invites.filter((x) => x.result === '副本撤销').length, 1)
  assert.equal(invites.filter((x) => x.result === '已激活').length, 1)
}
test('O02 企业在线备份、CLI 备份、演练与另机恢复，单据凭证和源库分离', async (t) => {
  const { store, backups, start, cmd } = provision(t)
  const file = join(store, '企业试点.sqlite')
  const secret = password(),
    staffPassword = password()
  const live = await start(file, { QH_ADMIN_PASSWORD: secret })
  const admin = await live.login(secret)
  const { invitations, key, ids } = await populate(admin)
  const authorization = { Authorization: 'Bearer ' + key }
  const activate = ({ username, activationCode }) => ({ username, activationCode, password: staffPassword })
  await live.session()('activate', activate(invitations[0]))
  const staff = await live.login(staffPassword, invitations[0].username)
  await staff('storage', undefined, 403)
  const picture = await sharp({ create: { width: 168, height: 136, channels: 3, background: '#008877' } })
    .png()
    .toBuffer()
  const material = await staff('materials/upload', {
    employeeId: ids[0],
    employeeVersion: (await staff('state')).employees.find((x) => x.id === ids[0]).version,
    kind: '入职材料',
    title: '验收示例',
    name: '虚构.png',
    mime: 'image/png',
    base64: picture.toString('base64'),
  })
  async function compareFile(user) {
    const { row, revisions } = await user('materials/detail?id=' + material.id)
    assert.equal(row.state, '待核对')
    assert.equal(revisions.length, 1)
    const bytes = await user('materials/download', {
      id: material.id,
      revisionId: revisions[0].id,
      version: 1,
    })
    assert.ok(picture.equals(bytes), '恢复的入职文件与备份前原件应一致')
  }
  const req = await staff('save', {
    key: 'requests',
    row: {
      employeeId: ids[0],
      type: '加班',
      startDate: (await staff('state')).today,
      hours: 1.25,
      reason: '交付数据核对',
    },
  })
  await admin('storage/check', {})
  const created = await admin('storage/snapshot', {})
  await admin('storage/verify', { name: created.name })
  const manifest = await admin('storage/manifest', {})
  assert.equal(manifest.mode, 'company')
  assert.equal(manifest.copies.length, 1)
  const [proof] = manifest.copies
  const [scope] = readdirSync(backups)
  const snapshot = join(backups, scope, proof.name)
  assert.equal(statSync(snapshot).size, proof.size)
  assert.equal(statSync(snapshot).mode & 0o777, 0o600)
  assert.equal(statSync(join(backups, scope)).mode & 0o777, 0o700)
  assert.equal(digest(snapshot), proof.sha256)
  const expected = health(snapshot)
  assert.deepEqual([expected.keys, expected.sessions, expected.invitations, expected.employees], [0, 0, 0, 3])
  const extra = join(store, '额外备份.sqlite')
  cmd('backup', [extra], { QH_DB: file })
  const originalDigest = digest(extra)
  assert.deepEqual(health(extra), expected)
  cmd('backup', [extra], { QH_DB: file }, false)
  assert.equal(digest(extra), originalDigest)
  assert.equal((await admin('storage/manifest', {})).copies.length, 1)
  await admin('decide', { id: req.id, approve: true, comment: '原库单独处理' })
  assert.equal((await live.session()('v1/employees', undefined, 200, authorization)).total, 3)
  assert.equal((await admin('accounts/invitations')).rows.filter((x) => x.result === '待激活').length, 1)
  assert.equal((await admin('request?id=' + req.id)).request.status, '已通过')

  const badChecksum = (proof.sha256.startsWith('0') ? '1' : '0') + proof.sha256.slice(1)
  cmd('storage', ['rehearse', snapshot, badChecksum], {}, false)
  assert.deepEqual(readdirSync(join(backups, scope)), [proof.name])
  const { stdout } = cmd('storage', ['rehearse', snapshot, proof.sha256])
  const folders = readdirSync(join(backups, scope)).filter((n) => n.startsWith('drill-'))
  assert.equal(folders.length, 1)
  const drill = join(backups, scope, folders[0], 'restored.sqlite')
  assert.ok(stdout.includes(drill))
  assert.equal(digest(snapshot), proof.sha256)
  await start(snapshot, { QH_DRILL: '1' }, false)
  const drillServer = await start(drill, { QH_DRILL: '1' })
  assert.deepEqual(await drillServer.session()('info'), { demo: false, drill: true })
  const checked = await drillServer.login(secret)
  await checkSnapshotState(checked)
  await compareFile(checked)
  assert.equal((await checked('request?id=' + req.id)).request.status, '待审批')
  assert.notEqual(checked.cookie().split('=')[0], admin.cookie().split('=')[0])
  await checked('storage/snapshot', {}, 403)
  await checked('storage/manifest', {}, 409)
  await checked('keys', {}, 403)
  await drillServer.session()('v1/employees', undefined, 403, authorization)
  await drillServer.stop()
  const moved = await start(drill)
  assert.equal((await moved.session()('info')).drill, true)
  await moved.stop()
  const drillCopy = join(store, '禁止将演练库当备份.sqlite')
  cmd('backup', [drillCopy], { QH_DB: drill }, false)
  assert.equal(existsSync(drillCopy), false)

  const restored = join(store, '恢复后独立企业.sqlite')
  copyFileSync(snapshot, restored, constants.COPYFILE_EXCL)
  assert.equal(digest(restored), proof.sha256)
  const copy = await start(restored)
  assert.deepEqual(await copy.session()('info'), { demo: false })
  await copy.session(admin.cookie())('state', undefined, 401)
  await copy.session()('v1/employees', undefined, 401, authorization)
  await copy.session()('activate', activate(invitations[1]), 400)
  const recovered = await copy.login(secret)
  await checkSnapshotState(recovered)
  assert.equal((await recovered('request?id=' + req.id)).request.status, '待审批')
  const recoveredStaff = await copy.login(staffPassword, invitations[0].username)
  await recoveredStaff('storage', undefined, 403)
  await compareFile(recoveredStaff)
  assert.equal((await recoveredStaff('state')).payroll.length, 0)
  await copy.stop()
  assert.equal((await staff('request?id=' + req.id)).request.status, '已通过')
  await live.session()('activate', activate(invitations[1]))
  assert.equal((await live.session()('v1/employees', undefined, 200, authorization)).total, 3)
  await live.session()('login', { username: invitations[1].username, password: staffPassword })
  await live.stop()
  assert.equal(digest(snapshot), proof.sha256)
  assert.equal(health(restored).steps, expected.steps)
})

test('O03 运维脚本通过发布目录软链接运行，成功须有实际文件，无参数须明确失败', async (t) => {
  const { alias, store, start, cmd } = provision(t)
  const file = join(store, '软链接运行.sqlite'),
    copy = join(store, '软链接备份.sqlite')
  const secret = password()
  const server = await start(file, { QH_ADMIN_PASSWORD: secret }, true, alias)
  const user = await server.login(secret)
  assert.equal((await user('state')).employees.length, 1)
  cmd('backup', [], { QH_DB: file }, false, alias)
  cmd('storage', ['rehearse'], {}, false, alias)
  cmd('backup', [copy], { QH_DB: file }, true, alias)
  assert.ok(existsSync(copy))
  assert.equal(health(copy).employees, 1)
  await server.stop()
})

test('O04 交付清单、依赖锁定、Mac 入口语法和本地安装说明引用', () => {
  const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
  const lock = JSON.parse(readFileSync(join(root, 'package-lock.json'), 'utf8')).packages['']
  for (const key of ['name', 'version', 'dependencies', 'devDependencies'])
    assert.deepEqual(lock[key], pkg[key])
  for (const file of ['启动青禾演示.command', '初始化企业库.command', '启动手机联动演示.command', '启动企业手机服务.command']) {
    const path = join(root, file)
    assert.ok(statSync(path).isFile())
    if (process.platform === 'darwin') {
      assert.ok(statSync(path).mode & 0o100, file + ' 缺少执行权限')
      const r = spawnSync('/bin/zsh', ['-f', '-n', path], { timeout: 5000, encoding: 'utf8' })
      assert.equal(r.status, 0, file + ' 语法错误')
    }
  }
  for (const file of ['README.md', 'docs/首次启用.md', 'docs/存储运维.md']) {
    const path = join(root, file)
    const docs = readFileSync(path, 'utf8')
    for (const [, href] of docs.matchAll(/\]\(([^()\n]+)\)/gu)) {
      if (/^(?:[a-z]+:|#)/i.test(href)) continue
      const name = decodeURIComponent(href.split('#')[0])
      assert.ok(existsSync(resolve(path, '..', name)), file + ' 引用不存在 ' + name)
    }
  }
})

test('O05 企业首次启用的只读预检与空文件恢复，密码校验失败不改库', async (t) => {
  const { project, defaults, start } = provision(t)
  const dir = join(project, 'data'),
    file = join(dir, 'company.sqlite')
  const setup = (name, secret, ok = true) => {
    const result = spawnSync(process.execPath, ['scripts/setup.mjs', name], {
      cwd: project,
      env: { ...defaults, QH_ADMIN_PASSWORD: secret },
      encoding: 'utf8',
      timeout: 10000,
    })
    assert.ifError(result.error)
    assert.equal(result.signal, null)
    assert.equal(result.status === 0, ok, name + ' 预检退出状态不符')
    if (secret) assert.equal((result.stdout + result.stderr).includes(secret), false)
    return result.stdout.trim()
  }
  assert.equal(setup('company'), 'new')
  assert.equal(existsSync(file), false)
  mkdirSync(dir)
  const foreign = new DatabaseSync(file)
  foreign.exec('CREATE TABLE customers(id INTEGER PRIMARY KEY); INSERT INTO customers VALUES(1)')
  foreign.close()
  const before = digest(file)
  setup('company', undefined, false)
  await start(file, { QH_ADMIN_PASSWORD: password() }, false)
  assert.equal(digest(file), before)
  rmSync(file)
  const db = new DatabaseSync(file)
  db.exec('PRAGMA journal_mode=WAL')
  db.close()
  assert.ok(statSync(file).size > 0)
  const blank = digest(file)
  assert.equal(setup('company'), 'new')
  for (const secret of ['Qinghe2026!', 'a'.repeat(129), '   abcdefg    ']) {
    setup('password', secret, false)
    await start(file, { QH_ADMIN_PASSWORD: secret }, false)
    assert.equal(digest(file), blank)
  }
  const secret = password()
  setup('password', secret)
  assert.equal(digest(file), blank)
  const app = await start(file, { QH_ADMIN_PASSWORD: secret })
  await app.login(secret)
  assert.equal(setup('company'), 'existing')
  await app.stop()
  assert.equal(health(file).employees, 1)
  assert.equal(setup('company'), 'existing')
})

test('O06 发布清单应能发现缺包、缺页与源码更新，仅在临时副本内生成清单', (t) => {
  const { project, defaults } = provision(t)
  for (const f of ['src', 'public', 'mobile', 'sdk', 'index.html', 'vite.config.js', 'docs'])
    cpSync(join(root, f), join(project, f), { recursive: true, filter: (p) => !p.endsWith('/node_modules') })
  const dist = join(project, 'dist')
  cpSync(join(root, '.sandbox/stage'), dist, { recursive: true })
  const check = (expected, init = false) => {
    const result = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        "import {finishBuild,distReady} from './scripts/build-info.mjs';" +
          (init ? 'finishBuild();' : '') +
          'console.log(distReady())',
      ],
      { cwd: project, env: { ...defaults, QH_STAGE: '0' }, encoding: 'utf8', timeout: 15000 },
    )
    assert.ifError(result.error)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), String(expected))
  }
  check(true, true)
  for (const asset of [
    'index.html',
    'mobile/index.html',
    'mobile/worker.js',
    'mobile/manifest.webmanifest',
    'erp.py',
    'qinghe-sdk.tgz',
    'handbook/index.html',
    'handbook/reader.js',
    'handbook/images/工作台.png',
    'sdk-readme.md',
  ]) {
    rmSync(join(dist, asset))
    check(false)
    copyFileSync(join(root, '.sandbox/stage', asset), join(dist, asset))
  }
  check(true)
  const source = join(project, 'docs', '人事材料.md')
  rmSync(source)
  check(false)
  copyFileSync(join(root, 'README.md'), source)
  check(false)
  copyFileSync(join(root, 'docs', '人事材料.md'), source)
  check(true)
  copyFileSync(join(root, 'index.html'), join(project, 'src', 'delivery-test.txt'))
  check(false)
})
