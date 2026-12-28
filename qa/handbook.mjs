import { expect } from '@playwright/test'
import { journey, nav, click, screen } from './browser-fixture.mjs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { existsSync } from 'node:fs'
import assert from 'node:assert/strict'
import { chapters } from '../shared/handbook.js'
const axe = process.argv.includes('--axe')
async function verify(p, name) {
  await screen(p, name)
  if (axe) {
    if (!(await p.evaluate(() => !!window.axe)))
      await p.addScriptTag({ path: process.env.QH_AXE_PATH || resolve('node_modules/axe-core/axe.min.js') })
    const issues = await p.evaluate(async () => {
      const r = await window.axe.run(document, {
        runOnly: ['wcag2a', 'wcag2aa', 'wcag21aa', 'best-practice'],
      })
      return r.violations.map((v) => [
        v.id,
        v.nodes.slice(0, 3).map((x) => x.target),
        v.nodes[0].failureSummary,
      ])
    })
    assert.deepEqual(issues, [], name + ' ' + JSON.stringify(issues).slice(0, 1200))
  }
}
await journey('使用手册上下文跳转、离线检索、截图浏览与全章节布局', async ({ view, root }) => {
  const a = await view('管理员')
  await nav(a, '排班管理')
  await click(a, '个人菜单')
  const pending = a.context().waitForEvent('page')
  await click(a, '使用手册')
  const p = await pending
  p.setDefaultTimeout(5200)
  await expect(p.locator('article h1').first()).toContainText('考勤')
  assert.equal(await p.evaluate(() => window.opener), null)
  const errors = []
  p.on('pageerror', (e) => errors.push(e.message))
  p.on('response', (r) => {
    if (r.status() >= 400) errors.push(r.url())
  })
  await screen(p, '手册在线排班')
  const base = pathToFileURL(resolve('.sandbox/stage/handbook/index.html')).href
  await p.goto(base)
  await expect(p.locator('#chapters a')).toHaveCount(chapters.length)
  await verify(p, '离线使用手册')
  const counts = await p.evaluate(() => {
    const entries = [...document.querySelectorAll('template')].map((t) => t.content)
    const images = new Set(
      entries.flatMap((t) => [...t.querySelectorAll('a.shot')].map((x) => x.getAttribute('href'))),
    )
    return [...images]
  })
  assert.ok(counts.length >= 70)
  const downloadable = await p.evaluate(() =>
    [...document.querySelectorAll('template')].some((t) =>
      t.content.querySelector('a[href="../sdk-readme.md"][download]'),
    ),
  )
  assert.ok(downloadable && existsSync(resolve('.sandbox/stage/sdk-readme.md')))
  for (const link of counts)
    assert.ok(existsSync(resolve('.sandbox/stage/handbook', decodeURIComponent(link))))
  await p.getByLabel('搜索手册').fill('半班假 夜班')
  await expect(p.locator('#chapters')).toContainText('审批、催办与半班假')
  await p.getByLabel('搜索手册').fill('前半班')
  await p.locator('#chapters a').filter({ hasText: '审批、催办与半班假' }).click()
  await expect(p.locator('article mark').first()).toHaveText('前半班')
  await verify(p, '手册全文检索')
  await p.getByLabel('搜索手册').fill('')
  await p.setViewportSize({ width: 320, height: 720 })
  for (const [, key] of chapters) {
    await p.evaluate((id) => {
      location.hash = encodeURIComponent(id)
    }, key)
    await p.waitForFunction(
      (id) =>
        document.title.startsWith(document.querySelector('template[data-id="' + id + '"]').dataset.title),
      key,
    )
    const dim = await p.evaluate(() => ({
      width: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      article: document.querySelector('article').childElementCount,
    }))
    assert.ok(dim.width < 2 && dim.article > 1, key + ' ' + JSON.stringify(dim))
  }
  await click(p, '目录与搜索')
  await p.getByLabel('搜索手册').fill('图册')
  await p.locator('#chapters a').filter({ hasText: '界面图册' }).click()
  await p.locator('a.shot').first().click()
  await p.waitForFunction(() => document.querySelector('dialog img').naturalWidth > 0)
  await verify(p, '手机手册看图')
  await click(p, '关闭')
  await verify(p, '手机使用手册')
  await p.goto(root + '/handbook/index.html#' + encodeURIComponent('预览/README'))
  await p.locator('a.shot').first().click()
  await p.waitForFunction(() => document.querySelector('dialog img').naturalWidth > 0)
  assert.deepEqual(errors, [])
  await p.close()
  console.log(chapters.length + ' 章，已核验 ' + counts.length + ' 张截图的路径')
})
