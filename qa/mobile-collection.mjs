// QH_STAGE=1 npm run build && QH_STAGE=1 node qa/mobile-collection.mjs
// In-memory SQLite, random loopback port, isolated Chrome profile, synthetic camera input.
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { chromium, expect } from '@playwright/test'
import sharp from 'sharp'
import { PDFDocument } from 'pdf-lib'
import { fixture } from '../tests/fixture.mjs'
process.env.QH_STAGE = '1'
const f = await fixture()
let browser, p
try {
  const { a, m } = await f.roles()
  const { id: op } = await a('piecework/operation', {
    action: 'create',
    project: '组件 A32',
    process: '测试与组装',
    unit: '件',
    price: '3.25',
    effective: f.today,
    reason: '项目初始报价',
  })
  browser = await chromium.launch({ channel: 'chrome' })
  p = await browser.newPage({
    viewport: { width: 360, height: 780 },
    hasTouch: true,
    isMobile: true,
    serviceWorkers: 'block',
  })
  p.setDefaultTimeout(5000)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('response', (r) => {
    if (r.status() >= 500) errors.push(r.url())
  })
  p.on('dialog', (d) => d.accept())
  const login = await p.request.post(f.root + '/api/login', {
    headers: { origin: f.root },
    data: { username: 'staff', password: 'Qinghe2026!' },
  })
  assert.equal(login.status(), 200)
  const mc = p.locator('.mc')
  const btn = (name) => mc.getByRole('button', { name, exact: true })
  const click = (name) => btn(name).click()
  const label = (name) => mc.getByLabel(name, { exact: true })
  const row = (name) => mc.locator('.mc-record').filter({ hasText: name })
  const status = (state) => expect(mc.locator('.mc-tag').first()).toHaveText(state)
  const check = async (name) => {
    assert.ok(
      await p.evaluate(
        () => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1,
      ),
      name + ' 页面过宽',
    )
    if (process.env.QH_SHOTS) await p.screenshot({ path: '.sandbox/' + name + '.png', fullPage: true })
  }
  const route = async (key, width) => {
    await p.setViewportSize({ width, height: 780 })
    await p.goto(f.root + '/mobile/#' + key)
    await expect(mc).toBeVisible()
  }
  await route('materials', 360)
  await click('提交材料')
  await label('材料标题').fill('实习培训记录')
  await label('材料文件').setInputFiles({
    name: 'large.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.alloc(1048577),
  })
  await expect(mc).toContainText('PDF 不能超过')
  await expect(btn('确认提交材料')).toBeDisabled()
  const photo = await sharp(randomBytes(960 * 720 * 3), { raw: { width: 960, height: 720, channels: 3 } })
    .png()
    .toBuffer()
  assert.ok(photo.length > 1048576)
  await label('相机拍照').setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer: photo })
  await expect(mc.getByAltText('待提交图片预览')).toBeVisible()
  await expect(mc).toContainText('已在本机压缩')
  await check('preview')
  await click('确认提交材料')
  await status('待核对')
  const material = () => f.db.one('select * from person_materials where title=?', '实习培训记录')
  assert.equal(material().employeeId, 'e12')
  const file = p.waitForEvent('download')
  await click('下载第 1 版')
  assert.match((await file).suggestedFilename(), /\.jpg$/i)
  await click('撤回材料')
  await click('确认撤回材料')
  await status('已撤回')
  await click('补交新版本')
  const png = await sharp({ create: { width: 500, height: 360, channels: 3, background: '#333' } })
    .png()
    .toBuffer()
  await label('材料文件').setInputFiles({ name: 'new.png', mimeType: 'image/png', buffer: png })
  await click('确认补交')
  await status('待核对')
  assert.equal(material().currentRev, 2)
  await check('materials')
  await click('我的记录')
  await expect(row('实习培训记录')).toContainText('第 2 版')
  await row('实习培训记录').click()
  await click('撤回材料')
  await mc.getByLabel('撤回说明').fill('此时后台退回')
  const before = material()
  await m('materials/detail?id=' + before.id, undefined, 403)
  await p.route(
    '**/api/materials/act',
    async (r) => {
      await a('materials/act', { id: before.id, version: before.version, op: 'return', note: '请补培训日期' })
      await r.continue()
    },
    { times: 1 },
  )
  await click('确认撤回材料')
  await expect(mc).toContainText('这条记录已更新为“已退回”')
  await expect(mc.getByLabel('撤回说明')).toHaveValue('此时后台退回')
  await expect(btn('确认撤回材料')).toBeDisabled()
  assert.equal(material().version, before.version + 1)
  await click('返回最新详情')
  await expect(mc).toContainText('请补培训日期')
  await click('我的记录')
  await label('按状态筛选').selectOption('已归档')
  await expect(row('实习培训记录')).toHaveCount(0)
  await label('按状态筛选').selectOption('已退回')
  await expect(row('实习培训记录')).toBeVisible()
  await row('实习培训记录').click()
  await click('补交新版本')
  const pdf = await PDFDocument.create()
  pdf.addPage().drawText('Synthetic training sample')
  const pdfBytes = Buffer.from(await pdf.save({ useObjectStreams: false }))
  await label('材料文件').setInputFiles({ name: 'sample.pdf', mimeType: 'application/pdf', buffer: pdfBytes })
  await expect(mc).toContainText('PDF 仅核对文件名和大小')
  await expect(mc.locator('iframe,object,embed')).toHaveCount(0)
  await click('确认补交')
  await status('待核对')
  const rev = material()
  assert.equal(rev.currentRev, 3)
  const hr = await browser.newContext()
  try {
    const sign = await hr.request.post(f.root + '/api/login', {
      headers: { origin: f.root },
      data: { username: 'admin', password: 'Qinghe2026!' },
    })
    assert.equal(sign.status(), 200)
    const { revisions } = await a('materials/detail?id=' + rev.id)
    const file = await hr.request.post(f.root + '/api/materials/download', {
      headers: { origin: f.root, 'x-qh-context': sign.headers()['x-qh-context'] },
      data: { id: rev.id, version: rev.version, revisionId: revisions[0].id },
    })
    assert.equal(file.status(), 200)
    assert.deepEqual(await file.body(), pdfBytes)
  } finally {
    await hr.close()
  }
  await a('materials/act', { id: rev.id, version: rev.version, op: 'archive', note: '已核对样本' })
  await click('我的记录')
  await row('实习培训记录').click()
  await click('确认收悉')
  await expect(mc).toContainText('不代表签字')
  await click('确认收悉')
  await status('已收悉')
  assert.ok(material().ack)
  await click('我的记录')
  await route('expenses', 320)
  await click('新建报销')
  await label('费用事由').fill('客户现场交通费')
  await label('金额（元）').fill('12.30')
  await label('凭证号').fill('TX-001')
  await click('再添一项')
  await label('金额（元）').nth(1).fill('0.04')
  await label('凭证号').nth(1).fill('tx-001')
  await expect(btn('提交报销')).toBeDisabled()
  await expect(mc).toContainText('与第 1 项重复')
  await label('凭证号').nth(1).fill('TX-002')
  await expect(btn('提交报销')).toBeEnabled()
  await check('expense')
  await p.context().setOffline(true)
  await expect(btn('提交报销')).toBeDisabled()
  await p.context().setOffline(false)
  await expect(btn('提交报销')).toBeEnabled()
  await expect(label('金额（元）').nth(1)).toHaveValue('0.04')
  // The server commits but the response never reaches the handset.
  await p.route(
    '**/api/expenses/submit',
    async (r) => {
      const res = await r.fetch()
      assert.equal(res.status(), 200)
      await r.abort('failed')
    },
    { times: 1 },
  )
  await click('提交报销')
  await expect(mc).toContainText('提交结果未知')
  await expect(btn('提交报销')).toBeDisabled()
  await click('返回我的记录核对')
  await expect(row('客户现场交通费')).toContainText('待核实')
  const expense = () =>
    f.db.one(
      'select x.id,x.version,r.total from extensions x join expense_reports r on x.id=r.id where r.employeeId=? and x.title=?',
      'e12',
      '客户现场交通费',
    )
  assert.equal(expense().total, 1234)
  const token = ({ id, version }) => ({ id, version })
  await a('expenses/return', { ...token(expense()), note: '请改金额' })
  await click('刷新我的记录')
  await expect(row('客户现场交通费')).toContainText('已退回')
  await row('客户现场交通费').click()
  await click('修改重提')
  await label('金额（元）').first().fill('12.31')
  await click('确认重提')
  await status('待核实')
  assert.equal(expense().total, 1235)
  await a('expenses/approve', { ...token(expense()), confirmed: true, note: '凭证已核实' })
  await click('我的记录')
  await expect(row('客户现场交通费')).toContainText('待支付')
  await check('expenses')
  await a('expenses/pay', {
    ...token(expense()),
    confirmed: true,
    method: '银行转账',
    reference: 'MOCK-TRANSFER-01',
    paidOn: f.today,
    amount: '12.35',
  })
  await row('客户现场交通费').click()
  await status('已支付')
  await expect(mc).toContainText('自行核对实际到账')
  await expect(mc).not.toContainText('MOCK-TRANSFER-01')
  assert.equal(f.db.one('select count(*) n from expense_payments where reportId=?', expense().id).n, 1)
  await click('我的记录')
  await route('piecework', 390)
  await click('新增报工')
  await label('工单编号').fill('MOBILE-001')
  await mc.getByLabel('选择工序').selectOption(op)
  await label('完成数量（件）').fill('12')
  await label('不合格数').fill('2')
  await label('不合格原因').fill('划痕')
  await check('report')
  await click('提交报工')
  await status('待核对')
  const piece = () =>
    f.db.one(
      'select x.id,x.version,w.total from extensions x join piece_work w on x.id=w.id where w.workerId=? and w.reference=?',
      'e12',
      'MOBILE-001',
    )
  assert.equal(piece().total, 3250)
  await m('piecework/decide', { ...token(piece()), action: 'return', comment: '复核数量' })
  await click('我的记录')
  await row('MOBILE-001').click()
  await click('修改重提')
  await label('完成数量（件）').fill('13')
  await click('重新提交')
  await status('待核对')
  assert.equal(piece().total, 3575)
  await check('piecework')
  await click('作废报工')
  await label('作废原因').fill('该工单已合并')
  await click('确认作废报工')
  await status('已作废')
  await click('我的记录')
  await click('新增报工')
  await label('工单编号').fill('KEEP-DRAFT')
  let discarded = false
  p.removeAllListeners('dialog')
  p.on('dialog', (d) => (discarded ? d.accept() : d.dismiss()))
  const back = () => p.getByRole('button', { name: '返回', exact: true }).click()
  await back()
  await expect(label('工单编号')).toHaveValue('KEEP-DRAFT')
  discarded = true
  await back()
  await expect(btn('新增报工')).toBeVisible()
  const adminLogin = await p.request.post(f.root + '/api/login', {
    headers: { origin: f.root },
    data: { username: 'admin', password: 'Qinghe2026!' },
  })
  assert.equal(adminLogin.status(), 200)
  await p.reload()
  for (const [key, other] of [
    ['expenses', '客户现场交通费'],
    ['piecework', 'MOBILE-001'],
    ['materials', '实习培训记录'],
  ]) {
    await route(key, 375)
    await expect(mc.locator('.mc-filter')).toContainText(/共 [0-9]+ 条/)
    await expect(mc).not.toContainText(other)
    await expect(mc).not.toContainText('QH0012')
  }
  assert.deepEqual(errors, [])
  console.log(
    'PASS 手机材料拍照选择、冲突保留、PDF 下载及收悉，报销离线、断连核对、退回重提与付款登记，计件报工复点、重提与作废，SQLite 及 320/360/390px 布局',
  )
} catch (e) {
  if (p && !p.isClosed()) console.error((await p.locator('body').innerText()).slice(0, 900))
  throw e
} finally {
  await browser?.close()
  await f.close()
}
