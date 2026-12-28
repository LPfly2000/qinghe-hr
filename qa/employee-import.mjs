import { chromium, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { existsSync, readFileSync } from 'node:fs'
import { createApp } from '../server/index.js'
import { connect } from '../server/db.js'
assert(
  process.env.QH_STAGE === '1' && existsSync(new URL('../.sandbox/stage/index.html', import.meta.url)),
  '请先运行 QH_STAGE=1 npm run build',
)
const db = connect(':memory:', true),
  server = createApp(db).listen(0, '127.0.0.1')
await once(server, 'listening')
const browser = await chromium.launch({ channel: 'chrome' })
const url = 'http://127.0.0.1:' + server.address().port
const p = await browser.newPage({ viewport: { width: 1360, height: 870 } }),
  dialog = p.locator('dialog:visible')
p.setDefaultTimeout(5000)
const errors = [],
  payloads = []
p.on('pageerror', (e) => errors.push(e.message))
p.on('request', (request) => {
  if (request.method() === 'POST' && request.url().includes('/employee-import/'))
    payloads.push(request.postData())
})
const click = (name, area = dialog) => area.getByRole('button', { name, exact: true }).first().click()
const upload = (buffer) =>
  dialog.locator('input[type=file]').setInputFiles({ name: '员工.csv', mimeType: 'text/csv', buffer })
const fetchDownload = async (name) => {
  const future = p.waitForEvent('download')
  await click(name)
  const file = await future
  const data = readFileSync(await file.path(), 'utf8')
  await file.delete()
  return data
}
async function verifyWidth() {
  const size = await dialog.evaluate((el) => [
    el.clientWidth,
    el.scrollWidth,
    el.querySelector('.ei-scroll').clientWidth,
    el.querySelector('.ei-scroll').scrollWidth,
  ])
  assert.equal(size[0], size[1])
  assert.equal(size[2], size[3])
}
async function confirmBatch(name) {
  await expect(dialog.getByRole('button', { name, exact: true })).toBeDisabled()
  await dialog.getByLabel('已核对').check()
  const wait = p.waitForResponse((r) => r.url().includes('/api/workspace'))
  await click(name)
  await expect(dialog).toHaveCount(0)
  assert.equal((await wait).status(), 200)
}
try {
  await p.goto(url)
  await p.getByText('管理员', { exact: true }).click()
  await p.locator('nav').getByText('员工档案', { exact: true }).first().click()
  await click('档案检查', p)
  await expect(dialog.getByLabel('体检项目')).toBeVisible()
  await click('导入与更新')
  const template = await fetchDownload('下载模板')
  assert.ok(
    template.includes('工号,姓名,部门,岗位') && template.includes('上级工号') && !template.includes('密码'),
  )
  // GB18030, semicolon-separated Chinese headers. Contains a deliberately invalid calendar date.
  const sample = Buffer.from(
    '1LG5pLmkusU7yMvUsdDVw/s71rDOuzvWscr0yc+8trmkusU7sr/DxcP7s8Y7yOuzp8jVxto7ytTTw8batb3G2sjVO7v5sb65pNfKO7XHwrzD3MLrDQowMDA4O9HuuqM7vOzR6dSxO00wMzQ71sq87NfpOzIwMjUvMi8zMDsyMDI1LzUvMTs1MzAwO25ldmVyLXN1Ym1pdA0KbTAzNDvL1cfgO9b3udw7UUgwMDAxO9bKvOzX6TsyMDI1xOox1MIyyNU7Ozg1MDA7bmV2ZXItc3VibWl0',
    'base64',
  )
  assert.match(new TextDecoder('gb18030').decode(sample), /人员姓名/)
  await upload(sample)
  await expect(dialog).toContainText('GB18030')
  await expect(dialog.getByLabel('映射上级工号')).toHaveValue('3')
  await dialog.getByLabel('允许按文件').check()
  await click('开始预检')
  await expect(dialog).toContainText('入职日期不是有效日期')
  const issues = await fetchDownload('下载问题清单')
  assert.ok(
    issues.includes('0008') &&
      !issues.includes('never-submit') &&
      !issues.includes('5300') &&
      !issues.includes('杨海'),
  )
  await click('修正第 2 行')
  await dialog.getByLabel('入职日期', { exact: true }).fill('2025-02-28')
  await click('保存并重检')
  await expect(dialog).toContainText('质检组')
  await confirmBatch('确认导入')
  const employee = (code) => db.one('SELECT * FROM employees WHERE code=?', code)
  assert.equal(employee('0008').supervisorId, employee('m034').id)
  assert.equal(employee('0008').hireDate, '2025-02-28')
  assert.ok(payloads.every((x) => !x.includes('never-submit')))
  await p.setViewportSize({ width: 360, height: 805 })
  await click('导入', p)
  await click('按列更新在职员工')
  await verifyWidth()
  await upload(
    Buffer.from(
      '\ufeff职员标识\t姓名\t合同到期日\t手机\t基本工资\n0008\t杨海\t2030-06-01\t13812345678\t55555',
    ),
  )
  await dialog.getByLabel('映射工号').selectOption('0')
  await dialog.getByLabel('合同到期日', { exact: true }).check()
  await dialog.getByLabel('手机', { exact: true }).check()
  await verifyWidth()
  await click('开始预检')
  await expect(dialog).toContainText('尾号 5678')
  assert.ok(!payloads.at(-1).includes('55555'))
  await verifyWidth()
  db.run("UPDATE employees SET level='P4' WHERE code='0008'")
  await dialog.getByLabel('已核对').check()
  await click('确认更新')
  await expect(dialog.getByRole('alert')).toContainText('重新预检')
  assert.equal(employee('0008').phone, '')
  await click('重新预检')
  await confirmBatch('确认更新')
  assert.equal(employee('0008').phone, '13812345678')
  assert.equal(employee('0008').contractEnd, '2030-06-01')
  assert.equal(employee('0008').salary, 5300)
  assert.equal(employee('0008').level, 'P4')
  await click('导入', p)
  await click('检查现有档案')
  await dialog.getByLabel('搜索档案体检结果').fill('0008')
  await dialog.getByLabel('体检项目').selectOption('noAccount')
  await expect(dialog.locator('.ei-results')).toContainText('杨海')
  await verifyWidth()
  const check = await fetchDownload('导出问题清单')
  assert.ok(check.includes('0008') && !check.includes('杨海') && !check.includes('13812345678'))
  await click('打开档案')
  await expect(dialog).toContainText('员工')
  await expect(dialog.locator('input[value="杨海"]').first()).toBeVisible()
  assert.deepEqual(errors, [])
  console.log(
    '员工导入通过：模板、GB18030 自动识别、上级顺序、新部门、问题清单、逐行修正、UTF-8 制表符、360px 列更新与并发重验',
  )
} catch (e) {
  console.error((await dialog.innerText({ timeout: 500 }).catch(() => '')).slice(-750))
  throw e
} finally {
  await browser.close()
  server.close()
  db.close()
}
