import assert from 'node:assert/strict'
import { mkdtempSync, existsSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { chromium, expect } from '@playwright/test'
import { fixture } from '../tests/fixture.mjs'
import { QingheClient } from '../sdk/index.js'

assert(
  process.env.QH_STAGE === '1' && existsSync('.sandbox/stage/qinghe-sdk.tgz'),
  '请先运行 QH_STAGE=1 npm run build',
)
const exec = promisify(execFile)
const f = await fixture()
const tmp = mkdtempSync(join(tmpdir(), 'qh-erp-'))
let browser
try {
  const a = await f.login()
  const { id } = await a('designer', {
    name: '园区配送',
    title: '配送单',
    access: 'team',
    stages: '待调度/已完成',
    extra: [
      { label: '配送区', type: 'choice', options: ['东区', '西区'] },
      { label: '箱数', type: 'count' },
    ],
  })
  await a('designer', {
    name: '保密台账',
    title: '业务单',
    access: 'private',
    stages: '待审/通过',
    extra: [],
  })
  browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1320, height: 800 } })
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(6000)
  await page.goto(f.root)
  await page.getByText('管理员', { exact: true }).click()
  await page.locator('nav').getByText('开放接口').first().click()
  await page.getByRole('button', { name: '创建密钥' }).first().click()
  const dialog = page.locator('dialog:visible')
  await dialog.getByLabel('应用名称').fill('ERP 物资调度')
  await dialog.getByLabel('绑定账号').selectOption('manager')
  await page.setViewportSize({ width: 360, height: 740 })
  const preset = dialog.getByRole('button', { name: 'ERP 建单' })
  await preset.click()
  await expect(dialog.getByLabel('读取工资单')).toBeDisabled()
  await expect(dialog.getByText('保密台账', { exact: true })).toHaveCount(0)
  await expect(dialog.getByLabel('园区配送')).toHaveCount(1)
  const create = dialog.getByRole('button', { name: '生成密钥' })
  await expect(create).toBeDisabled()
  await dialog.getByLabel('园区配送').check()
  await dialog.getByLabel('读取应用目录').uncheck()
  await expect(dialog.getByLabel('新建自建应用记录')).not.toBeChecked()
  await preset.click()
  await dialog.getByLabel('园区配送').check()
  assert.ok(await dialog.evaluate((el) => el.scrollWidth === el.clientWidth))
  await create.click()
  const token = await dialog.locator('code').innerText()
  await dialog.getByRole('button', { name: '完成' }).click()
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const client = new QingheClient({ baseUrl: f.root, token })
  assert.deepEqual((await client.me()).appIds, [id])
  assert.deepEqual((await client.me()).scopes, ['apps:read', 'records:read', 'records:create'])
  for (const name of ['qinghe.py', 'erp.py', 'qinghe-sdk.tgz']) {
    const file = await page.request.get(f.root + '/' + name)
    assert.equal(file.status(), 200)
    writeFileSync(join(tmp, name), await file.body())
  }
  await exec('tar', ['-xzf', 'qinghe-sdk.tgz'], { cwd: tmp })
  const env = { ...process.env, QH_BASE_URL: f.root, QH_TOKEN: token, PYTHONDONTWRITEBYTECODE: '1' }
  const invoke = async (python, submit = false) => {
    const args = [python ? 'erp.py' : 'package/erp.mjs', ...(submit ? ['--submit', 'order.json'] : [])]
    const { stdout } = await exec(python ? 'python3' : process.execPath, args, { env, cwd: tmp })
    return JSON.parse(stdout)
  }
  assert.deepEqual(await invoke(true), await invoke(false))
  assert.equal(f.db.one('SELECT COUNT(*) n FROM extensions WHERE app=?', id).n, 0)
  const row = {
    app: id,
    appVersion: 1,
    title: '物料配送',
    employeeId: 'e12',
    due: '2027-01-01',
    field0: '东区',
    field1: 3,
  }
  for (const python of [true, false]) {
    writeFileSync(join(tmp, 'order.json'), JSON.stringify({ key: 'erp-order-' + Number(python), row }))
    const receipt = await invoke(python, true)
    assert.equal(receipt.status, '待调度')
    assert.equal(receipt.replayed, false)
    await a('record', { ...row, id: receipt.id, version: 1, status: '已完成' })
    assert.deepEqual(await invoke(!python, true), {
      id: receipt.id,
      replayed: true,
      status: '已完成',
      version: 2,
    })
  }
  assert.equal(f.db.one('SELECT COUNT(*) n FROM extensions WHERE app=?', id).n, 2)
  assert.deepEqual(errors, [])
  console.log('通过 · 360px 授权与权限联动 · 下载实际发布包 · JS/Python 读取定义、交叉重放和状态查询')
} finally {
  await browser?.close()
  await f.close()
  rmSync(tmp, { recursive: true, force: true })
}
