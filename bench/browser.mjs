import { chromium } from '@playwright/test'
import assert from 'node:assert/strict'
export async function measure(base, session) {
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const errors = []
    for (let i = 0; i < 3; i++) {
      const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
      const [name, value] = session.split('=')
      await page.context().addCookies([{ name, value, url: base }])
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('response', (r) => {
        if (r.url().includes('/api/') && r.status() >= 400) errors.push(r.status() + ' ' + r.url())
      })
      await page.addInitScript(() => {
        window.longs = []
        new PerformanceObserver((list) => {
          for (const e of list.getEntries()) window.longs.push(e.duration)
        }).observe({ entryTypes: ['longtask'] })
      })
      for (const label of ['工作台', '考勤管理', '绩效考核', '薪酬管理']) {
        const ready =
          process.env.QH_STAGE === '1'
            ? page.waitForResponse(
                (r) =>
                  new URL(r.url()).pathname === '/api/workspace' &&
                  new URL(r.url()).searchParams.get('page') === label,
              )
            : null
        const start = performance.now()
        if (label === '工作台') {
          await page.goto(base)
          await page.locator('nav').first().waitFor()
        } else {
          await page.locator('nav').getByText(label).first().click()
          await page.locator('.work h1').getByText(label, { exact: true }).waitFor()
        }
        if (ready) await (await ready).finished()
        await page.evaluate(
          () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => done(true)))),
        )
        const elapsed = Math.round(performance.now() - start)
        const tab = await page.evaluate(() => ({
          dom: document.querySelectorAll('*').length,
          heapMB: Math.round(performance.memory.usedJSHeapSize / 1e6),
          longest: Math.max(0, ...window.longs.splice(0)),
          resources: performance
            .getEntriesByType('resource')
            .filter((x) => x.name.includes('/api/'))
            .map((x) => [
              new URL(x.name).pathname,
              x.decodedBodySize,
              x.encodedBodySize,
              Math.round(x.duration),
            ]),
        }))
        await page.evaluate(() => performance.clearResourceTimings())
        console.log(JSON.stringify({ browser: browser.version(), i, label, elapsed, ...tab }))
      }
      await page.context().close()
    }
    assert.deepEqual(errors, [])
  } finally {
    await browser.close()
  }
}
