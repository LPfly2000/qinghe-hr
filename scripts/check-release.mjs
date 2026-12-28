// Exercises the built release as a separate company and a fresh SDK consumer.
// Only loopback, generated credentials and private temporary databases are used.
// All subprocesses receive an explicit fresh environment. No live QH_DB or QH_TOKEN.
import { spawn, execFile } from 'node:child_process'
import { once } from 'node:events'
import { request as httpRequest } from 'node:http'
import { cpSync, symlinkSync } from 'node:fs'
import { mkdtempSync, writeFileSync, rmSync, mkdirSync, readFileSync, existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { promisify } from 'node:util'
import { randomUUID, createHash } from 'node:crypto'
import { chromium, expect } from '@playwright/test'
import { chapters } from '../shared/handbook.js'
import assert from 'node:assert/strict'
const project = resolve(import.meta.dirname, '..')
assert.ok(existsSync(join(project, 'dist/release.json')), '请先在解压目录运行 node scripts/setup.mjs prepare')
process.umask(0o077)
const scratch = mkdtempSync(join(tmpdir(), '青禾 验收-'))
const home = join(scratch, 'private')
mkdirSync(home, { mode: 0o700 })
const run = promisify(execFile)
const env = {
  PATH: process.env.PATH,
  HOME: scratch,
  LANG: 'en_US.UTF-8',
  PYTHONDONTWRITEBYTECODE: '1',
  NO_PROXY: '127.0.0.1,localhost',
}
async function call(cmd, args, extra = {}) {
  try {
    return await run(cmd, args, {
      cwd: scratch,
      env: { ...env, ...extra },
      timeout: 40000,
      maxBuffer: 1024 * 1024,
    })
  } catch (error) {
    throw Error(
      '交付验证的外部程序未成功 ' + cmd + ' ' + (args[0] || '') + ' · ' + (error.code ?? '请检查依赖'),
    )
  }
}
async function start(demo, pw) {
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: project,
    env: {
      ...env,
      PORT: '0',
      QH_DB: join(home, demo ? 'sample.sqlite' : 'blank.sqlite'),
      QH_DEMO: String(Number(demo)),
      ...(pw ? { QH_ADMIN_PASSWORD: pw } : {}),
    },
  })
  const shutdown = async () => {
    if (child.exitCode !== null || child.signalCode !== null) return
    const done = once(child, 'exit')
    child.kill('SIGTERM')
    await done
  }
  child.stderr.on('data', () => {})
  try {
    let url = ''
    const bootTimeout = setTimeout(() => child.kill('SIGTERM'), 20000)
    bootTimeout.unref()
    for await (const chunk of child.stdout) {
      url = chunk.toString().match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
      if (url) break
    }
    clearTimeout(bootTimeout)
    assert.ok(url)
    const info = await (await fetch(url + '/api/info')).json()
    assert.equal(info.demo, demo)
    return { url, shutdown }
  } catch (e) {
    await shutdown()
    throw e
  }
}
// Launch both mobile entry scripts against a disposable installation.
// The linked launcher's database is relative to its own script directory.
// Never run it inside the user's project or symlink its scripts or data.
async function checkEntrypoints(port) {
  const root = join(scratch, 'mobile')
  mkdirSync(root)
  for (const item of [
    'scripts',
    'server',
    'shared',
    'src',
    'public',
    'sdk',
    'mobile',
    'docs',
    'dist',
    'index.html',
    'vite.config.js',
    'package.json',
    'package-lock.json',
  ]) {
    cpSync(join(project, item), join(root, item), {
      recursive: true,
      filter: (p) => !p.endsWith('/node_modules') && !p.endsWith('/__pycache__'),
    })
  }
  symlinkSync(join(project, 'node_modules'), join(root, 'node_modules'), 'dir')
  const site = 'https://hr.test'
  const company = { QH_SITE_ORIGIN: site, PORT: port, QH_DB: join(home, 'blank.sqlite') }
  for (const invalid of [
    { QH_SITE_ORIGIN: 'http://hr.test' },
    { QH_DB: join(root, 'absent.sqlite') },
    { QH_DB: join(home, 'sample.sqlite') },
    { QH_DEMO: '1' },
  ]) {
    await assert.rejects(
      run(process.execPath, ['scripts/serve-company.mjs'], {
        cwd: root,
        env: { ...env, ...company, ...invalid },
        timeout: 6000,
      }),
      (e) => e.code === 1 && e.stderr.includes('企业入口未启动'),
    )
  }
  assert(!existsSync(join(root, 'absent.sqlite')))
  for (const linked of [true, false]) {
    const child = spawn(process.execPath, ['scripts/serve-' + (linked ? 'linked' : 'company') + '.mjs'], {
      cwd: root,
      env: { ...env, ...company, ...(linked ? { PORT: '0', QH_DEMO: '0' } : {}) },
    })
    let logs = ''
    const fail = setTimeout(() => child.kill('SIGTERM'), 20000)
    child.stdout.on('data', (data) => {
      logs += data
    })
    child.stderr.resume()
    try {
      for (let i = 0; i < 160 && child.exitCode === null && !logs.includes('手机入口'); i++)
        await new Promise((resolve) => setTimeout(resolve, 80))
      assert.ok(logs.includes('手机入口'), '新入口启动失败')
      if (linked) {
        const local = logs.match(/http:\/\/127\.0\.0\.1:\d+/)[0]
        assert.deepEqual(await (await fetch(local + '/api/info')).json(), { demo: true, linked: true })
        assert.ok(existsSync(join(root, 'data', 'linked-demo.sqlite')))
        assert.equal((await fetch(local + '/mobile/')).status, 200)
        assert.equal((await fetch(local + '/')).status, 200)
      } else {
        assert.ok(logs.includes(site + '/mobile/'))
        assert.equal((await fetch('http://127.0.0.1:' + port + '/api/info')).status, 403)
        const info = await new Promise((resolve, reject) => {
          const req = httpRequest(
            {
              host: '127.0.0.1',
              port,
              path: '/api/info',
              headers: { host: 'hr.test', 'X-Forwarded-Proto': 'https' },
            },
            (res) => {
              let data = ''
              res.on('data', (chunk) => {
                data += chunk
              })
              res.on('end', () => resolve({ status: res.statusCode, data }))
            },
          )
          req.on('error', reject)
          req.end()
        })
        assert.equal(info.status, 200)
        assert.deepEqual(JSON.parse(info.data), { demo: false })
      }
    } finally {
      clearTimeout(fail)
      if (child.exitCode === null && child.signalCode === null) {
        const exit = once(child, 'exit')
        child.kill('SIGTERM')
        await exit
      }
    }
  }
  console.log('通过 · 联动入口使用独立样例库，企业入口拒绝缺库、演示库、错误域名与未经代理的请求')
}
async function checkSDK(url) {
  const sha = (x) => createHash('sha256').update(x).digest('hex')
  for (const file of [
    'openapi.json',
    'integration-guide.md',
    'sdk-readme.md',
    'qinghe-sdk.tgz',
    'qinghe.py',
    'example.py',
    'erp.py',
    'events.py',
  ]) {
    const answer = await fetch(url + '/' + file)
    assert.equal(answer.status, 200)
    const bytes = Buffer.from(await answer.arrayBuffer())
    assert.equal(sha(bytes), sha(readFileSync(join(project, 'dist', file))))
    writeFileSync(join(scratch, file), bytes)
  }
  const version = JSON.parse(readFileSync(join(scratch, 'openapi.json'))).info.version
  assert.equal(version, '1.6.0')
  let cookie = '',
    ctx = ''
  async function post(path, data) {
    const r = await fetch(url + '/api/' + path, {
      method: 'POST',
      headers: { origin: url, cookie, 'X-QH-Context': ctx, 'content-type': 'application/json' },
      body: JSON.stringify(data),
    })
    assert.ok(r.ok, 'request ' + path + ' ' + r.status)
    cookie = r.headers.get('set-cookie')?.split(';')[0] || cookie
    ctx = r.headers.get('x-qh-context') || ctx
    return r.json()
  }
  await post('login', { username: 'admin', password: 'Qinghe2026!' })
  const expires = new Date(Date.now() + 5 * 86400000).toISOString().slice(0, 10)
  const { token } = await post('keys', {
    name: '外部试验',
    username: 'manager',
    expires,
    scopes: ['employees:read', 'departments:read'],
  })
  const keys = { QH_BASE_URL: url, QH_TOKEN: token }
  writeFileSync(
    join(scratch, 'package.json'),
    '{"name":"remote-sample","version":"1.0.0","type":"module","private":true}',
  )
  await call('npm', [
    'install',
    '--offline',
    '--no-fund',
    '--no-audit',
    '--ignore-scripts',
    './qinghe-sdk.tgz',
  ])
  const client =
    "import {QingheClient} from '@qinghe/hr-sdk'\nconst client=new QingheClient({baseUrl:process.env.QH_BASE_URL,token:process.env.QH_TOKEN})\nconst me=await client.me();const response=await client.list('employees',{pageSize:2});console.log(me.role,response.total)"
  writeFileSync(join(scratch, 'report.mjs'), client)
  const js = await call(process.execPath, ['report.mjs'], keys)
  assert.match(js.stdout, /manager [1-9]\d*/)
  writeFileSync(
    join(scratch, 'report.ts'),
    "import {QingheClient} from '@qinghe/hr-sdk';declare const baseUrl:string,token:string;const c=new QingheClient({baseUrl,token});const n:number=(await c.list('employees')).total",
  )
  await call(process.execPath, [
    join(project, 'node_modules/typescript/bin/tsc'),
    '--target',
    'ES2022',
    '--module',
    'NodeNext',
    '--moduleResolution',
    'NodeNext',
    '--strict',
    '--noEmit',
    'report.ts',
  ])
  const py = await call(
    'python3',
    [
      '-c',
      "from qinghe import QingheClient;import os;c=QingheClient(os.environ['QH_BASE_URL'],os.environ['QH_TOKEN']);print(c.me()['role'],c.list('employees')['total'])",
    ],
    keys,
  )
  assert.equal(js.stdout.trim(), py.stdout.trim())
  const cli = 'node_modules/@qinghe/hr-sdk/transfer.mjs'
  const invoke = async (args, settings = keys) =>
    JSON.parse((await call(process.execPath, [cli, ...args], settings)).stdout)
  const { preview } = await invoke(['preview', 'departments,employees', '-'])
  const { directory, manifest, files } = await invoke(['export', 'departments,employees', '-', preview, home])
  const verified = await invoke(['verify', directory, manifest], {})
  assert.equal(verified.verified, true)
  assert.equal(verified.files, 2)
  assert.equal(Number(js.stdout.split(' ')[1]), files.find((x) => x.resource === 'employees').rows)
  console.log(
    '通过 · 8 项分发文件与构建产物逐字节一致，外部新项目离线 npm 安装、严格 TypeScript 编译、JS 和 Python 人数相同，跨项目读、写文件和离线核验一致',
  )
}
const button = (page, name) => page.getByRole('button', { name, exact: true }).first()
async function pageRun(browser, url, role, width, pw) {
  const p = await browser.newPage({
    viewport: { width, height: width < 600 ? 795 : 900 },
    hasTouch: width < 600,
    isMobile: width < 600,
  })
  p.setDefaultTimeout(12000)
  const errors = [],
    before = [],
    after = []
  let submitted = false
  p.on('pageerror', (e) => errors.push(e.name))
  p.on('request', (r) => {
    if (new URL(r.url()).pathname === '/api/login') submitted = true
  })
  p.on('response', (r) => {
    const path = new URL(r.url()).pathname
    if (r.status() >= 400) {
      if (!submitted && r.status() === 401 && path === '/api/workspace' && r.request().method() === 'GET')
        before.push(r.request())
      else errors.push(r.status() + ' ' + path)
    }
    if (submitted && path === '/api/workspace' && r.ok()) after.push(r.request())
  })
  await p.goto(url)
  if (pw) {
    await p.getByLabel('账号', { exact: true }).fill('admin')
    await p.getByLabel('密码', { exact: true }).fill(pw)
    await button(p, '登录').click()
  } else await button(p, role).click()
  await p.locator('nav').first().waitFor({ state: 'attached' })
  await expect(p.locator('.qh-home')).toBeVisible({ timeout: 12000 })
  assert.equal(
    await p.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1),
    true,
  )
  if (!pw && role === '管理员') {
    await p.locator('nav').getByText('人事材料', { exact: true }).click()
    await expect(p.locator('.work h1')).toHaveText('人事材料')
    await button(p, '估算容量').click()
    await expect(p.locator('.mt-forecast')).toBeVisible()
    await button(p, '个人菜单').click()
    const later = p.context().waitForEvent('page')
    await button(p, '使用手册').click()
    const guide = await later
    await expect(guide.locator('article h1').first()).toContainText('人事材料')
    await expect(guide.locator('article')).toContainText('524.28')
    await guide.goto(pathToFileURL(join(project, 'dist/handbook/index.html')).href)
    await expect(guide.locator('#chapters a')).toHaveCount(chapters.length)
    await guide.locator('#chapters a').filter({ hasText: '连续对话' }).first().click()
    await expect(guide.locator('article')).toContainText('清除本次记忆')
    await expect(guide.locator('article a.shot').filter({ hasText: '对话记忆' }).first()).toBeVisible()
    await guide.locator('#chapters a').filter({ hasText: '手机入口与企业部署' }).first().click()
    await expect(guide.locator('article')).toContainText('开启同网演示')
    await guide.getByLabel('搜索手册').fill('只读批量交接')
    await expect(guide.locator('#chapters')).toContainText('开放接口')
    await guide.close()
  }
  assert.deepEqual(errors, [])
  assert.equal(before.length, 1)
  assert.equal(await before[0].headerValue('cookie'), null)
  assert.ok(after.length >= 1)
  assert.ok(Boolean(await after[0].headerValue('cookie')))
  await p.context().close()
  console.log(
    '通过 · ' +
      (pw ? '无样例企业' : '演示') +
      ' · ' +
      role +
      ' ' +
      width +
      'px 仅一次登录前无 Cookie 的 401，登录后带 Cookie 正常加载，无横向溢出',
  )
}
let app, browser
try {
  const pw = 'Single-' + randomUUID()
  app = await start(true)
  await checkSDK(app.url)
  browser = await chromium.launch({ channel: 'chrome' })
  for (const [role, w] of [
    ['管理员', 1366],
    ['部门主管', 768],
    ['员工', 360],
  ])
    await pageRun(browser, app.url, role, w)
  await app.shutdown()
  app = await start(false, pw)
  await pageRun(browser, app.url, '管理员', 1280, pw)
  await app.shutdown()
  app = await start(false)
  await pageRun(browser, app.url, '管理员', 360, pw)
  await app.shutdown()
  await checkEntrypoints(new URL(app.url).port)
  console.log('通过 · 实际解压的生产构建，独立双库、企业重启免初始化、在线帮助与离线手册')
} finally {
  if (browser) await browser.close()
  if (app) await app.shutdown()
  rmSync(scratch, { recursive: true, force: true, maxRetries: 3 })
}
