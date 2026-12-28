import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { chromium, expect } from '@playwright/test'
import { connect } from '../server/db.js'
import { createApp } from '../server/index.js'
import { QingheClient } from '../sdk/index.js'
import { subscribe, pruneIntegrationEvents } from '../server/integrationEvents.js'

assert(
  process.env.QH_STAGE === '1' && existsSync('.sandbox/stage/index.html'),
  '请先运行 QH_STAGE=1 npm run build',
)
const db = connect(':memory:', true)
const server = createApp(db).listen(0, '127.0.0.1')
await once(server, 'listening')
const baseUrl = 'http://127.0.0.1:' + server.address().port
const browser = await chromium.launch({ channel: 'chrome' })
const dir = mkdtempSync(join(tmpdir(), 'qh-events-'))
try {
  const p = await browser.newPage({ viewport: { width: 1320, height: 800 } })
  p.setDefaultTimeout(6000)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('dialog', (d) => d.accept())
  await p.goto(baseUrl)
  await p.getByText('管理员', { exact: true }).click()
  await p.locator('nav').getByText('开放接口').first().click()
  const click = (name) => p.getByRole('button', { name, exact: true }).first().click()
  await click('创建密钥')
  const dlg = p.locator('dialog:visible')
  await dlg.getByLabel('应用名称').fill('业务事件验收')
  await dlg.getByLabel('绑定账号').selectOption('admin')
  await dlg.getByLabel('订阅工资发布').check()
  await dlg.getByLabel('绑定账号').selectOption('staff')
  await expect(dlg.getByLabel('订阅工资发布')).toBeDisabled()
  await expect(dlg.getByLabel('订阅工资发布')).not.toBeChecked()
  await p.setViewportSize({ width: 360, height: 740 })
  await dlg.getByLabel('订阅员工档案变动').check()
  assert.ok(await dlg.evaluate((e) => e.scrollWidth === e.clientWidth))
  await click('生成密钥')
  const token = await dlg.locator('code').innerText()
  await click('完成')
  assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth))
  await p.setViewportSize({ width: 1320, height: 800 })
  const sdk = new QingheClient({ baseUrl, token })
  assert.deepEqual((await sdk.me()).scopes, ['events:employees'])
  await assert.rejects(sdk.list('employees'), (e) => e.status === 403)
  db.run("UPDATE employees SET position=position||'升级' WHERE id='e12'")
  const page = await sdk.events('employees')
  assert.equal(page.data.length, 1)
  await click('刷新')
  await expect(p.locator('tbody')).toContainText('待确认 1')
  const env = {
    ...process.env,
    QH_BASE_URL: baseUrl,
    QH_TOKEN: token,
    QH_EVENT_TOPIC: 'employees',
    QH_EVENT_DB: join(dir, 'test.sqlite'),
  }
  for (const n of [1, 0]) {
    const { stdout } = await promisify(execFile)(
      process.env.PYTHON || 'python3',
      ['-B', '.sandbox/stage/events.py'],
      { env },
    )
    assert.ok(stdout.includes('本页可见事件数 ' + n))
  }
  await click('刷新')
  await expect(p.locator('tbody')).toContainText('断点 1')
  await click('撤销')
  await expect(p.locator('tbody')).toContainText('已撤销')
  await assert.rejects(sdk.events('employees', { after: 0 }), (e) => e.status === 401)
  assert.deepEqual(errors, [])
  console.log('浏览器桌面和 360px 授权、分发的 Python 示例、确认与撤销通过')
} finally {
  await browser.close()
  await new Promise((resolve) => server.close(resolve))
  db.close()
  rmSync(dir, { recursive: true, force: true })
}

// Same 500-person workload, event subscription off and on. Excludes server audit logs, WAL, free pages.
function measure(enabled) {
  const db = connect(':memory:', false, 'TestOnly-2026!Secret')
  try {
    createApp(db)
    db.transaction(() => {
      const e = db.byId('employees', 'e1')
      for (let i = 2; i <= 500; i++) db.put('employees', { ...e, id: 'e' + i, code: 'QH-' + i })
      const scopes = enabled ? ['events:attendance'] : ['attendance:read']
      db.put('integration_keys', {
        id: 'test',
        name: '测试',
        username: 'admin',
        scopes: JSON.stringify(scopes),
        expires: '2199-12-31',
        createdAt: '2026-01-01',
        digest: 'disabled-test',
        prefix: 'test',
      })
      subscribe(db, 'test', scopes)
    })
    function used() {
      return (
        (db.one('PRAGMA page_count').page_count - db.one('PRAGMA freelist_count').freelist_count) *
        db.one('PRAGMA page_size').page_size
      )
    }
    const start = used()
    const batch = (year) =>
      db.transaction(() =>
        db.run(
          `WITH RECURSIVE days(n) AS(VALUES(1) UNION ALL SELECT n+1 FROM days WHERE n<31)
 INSERT INTO attendance(id,employeeId,date,shiftId,inTime,outTime,status)
 SELECT hex(randomblob(16)),e.id,printf('%d-01-%02d',?,n),'day','09:00','18:00','' FROM employees e CROSS JOIN days`,
          year,
        ),
      )
    batch(2032)
    const usedDelta = used() - start
    const count = () => db.one('SELECT COUNT(*) n FROM integration_events').n
    assert.equal(count(), enabled ? 15500 : 0)
    if (enabled) {
      for (let year = 2033; year <= 2038; year++) batch(year)
      assert.ok(count() >= 100000 && count() < 100256)
      db.transaction(() => pruneIntegrationEvents(db))
      assert.equal(count(), 100000)
      const topic = db.one("SELECT tail,floor FROM integration_topics WHERE resource='attendance'")
      assert.equal(topic.tail, 108500)
      assert.equal(topic.floor, 8500)
      console.log('108500 条写入与回收通过，保留 100000 条')
    }
    return usedDelta
  } finally {
    db.close()
  }
}
const off = measure(false),
  on = measure(true)
console.log(
  JSON.stringify({
    withoutSubscription: off,
    withSubscription: on,
    extraBytes: on - off,
    avgBytes: Math.round((on - off) / 15500),
  }),
)
