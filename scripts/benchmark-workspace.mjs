// node scripts/benchmark-workspace.mjs [--startup] [dist] [other-dist]
// Only serves the selected production build and a synthetic, in-memory API.
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { access, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import express from 'express'
import { chromium } from 'playwright-core'
import { createEmptyWorkspace } from '../client/workspace-data.mjs'
import { clientAssets } from '../server/client-assets.mjs'
import { useCachedWeather } from './browser-weather.mjs'

const dirs = process.argv.slice(2)
const startup = dirs[0] === '--startup'
if (startup) dirs.shift()
if (!dirs.length) dirs.push('dist')
for (const dir of dirs) await access(join(dir, 'index.html'))
const zone = 'Asia/Shanghai'
const now = Date.now()
const today = new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(now)
const state = createEmptyWorkspace(today)
state.records = Array.from({ length: 120 }, (_, i) => ({
  id: randomUUID(),
  kind: 'task',
  title: '确认展品清单 ' + (i + 1),
  status: 'active',
  version: 1,
  planDate: today,
  createdAt: new Date(now - i * 1000).toISOString(),
}))
const draft = 'draft'
const text = 'abcdefghijklmnopqrstuvwxyz'
const samples = new Map(dirs.map((dir) => [dir, []]))
const browser = await chromium.launch({ channel: 'chrome' })

function median(values) {
  const sorted = values.toSorted((a, b) => a - b)
  const mid = sorted.length / 2
  return (sorted[mid - 1] + sorted[mid]) / 2
}

async function measureStartup(page, root) {
  const session = await page.context().newCDPSession(page)
  await session.send('Network.enable')
  await session.send('Network.setCacheDisabled', { cacheDisabled: true })
  await session.send('Network.emulateNetworkConditions', {
    offline: false,
    latency: 40,
    downloadThroughput: 1_250_000,
    uploadThroughput: 625_000,
  })
  // Observe in the page so that polling the automation protocol doesn't
  // contribute to the measurement. Allow a paint after both controls appear.
  await page.addInitScript((count) => {
    function check() {
      const rows = document.querySelectorAll('.day-window .task-row')
      const input = document.querySelector('.capture textarea')
      if (
        rows.length === count &&
        rows[0].getBoundingClientRect().height &&
        input?.getBoundingClientRect().height
      ) {
        requestAnimationFrame(() => performance.mark('workspace-visible'))
      } else requestAnimationFrame(check)
    }
    requestAnimationFrame(check)
  }, state.records.length)
  await page.goto(root + '#today', { waitUntil: 'domcontentloaded' })
  await page.waitForFunction(() => performance.getEntriesByName('workspace-visible').length)
  await page.waitForLoadState('networkidle')
  assert.equal(await page.locator('.day-window .task-row').count(), state.records.length)
  assert.ok(await page.locator('.capture textarea').isVisible())
  const result = await page.evaluate(() => {
    const ready = performance.getEntriesByName('workspace-visible')[0].startTime
    const assets = performance
      .getEntriesByType('resource')
      .filter((r) => r.startTime <= ready && /\.(css|js)$/.test(r.name))
    return {
      visibleMs: Math.round(ready),
      firstContentMs: Math.round(performance.getEntriesByName('first-contentful-paint')[0].startTime),
      files: assets.length,
      encodedBytes: assets.reduce((n, r) => n + r.encodedBodySize, 0),
      decodedBytes: assets.reduce((n, r) => n + r.decodedBodySize, 0),
    }
  })
  assert.ok(result.files && result.encodedBytes && result.firstContentMs)
  return result
}

async function measure(dir) {
  const app = express()
  app.get('/api/state', (req, res) => res.json(state))
  app.get('/api/notifications', (req, res) => res.json({ status: 'granted' }))
  // The original release served raw files. New builds ship gzip sidecars
  // and use the same content negotiation here as the application server.
  const compressed = startup && (await readdir(join(dir, 'assets'))).some((file) => file.endsWith('.js.gz'))
  app.use(compressed ? clientAssets(dir) : express.static(dir))
  const server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const root = 'http://127.0.0.1:' + server.address().port + '/'
  let page
  try {
    page = await browser.newPage({
      viewport: { width: 1366, height: 768 },
      locale: 'zh-CN',
      timezoneId: zone,
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
    })
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('response', (r) => {
      if (/\.(js|css)$/.test(r.url()) && r.status() >= 400) errors.push(r.status() + ' ' + r.url())
    })
    await useCachedWeather(page)
    await page.route('**/*', (route) =>
      route.request().url().startsWith(root) ? route.continue() : route.abort('blockedbyclient'),
    )
    if (startup) {
      samples.get(dir).push(await measureStartup(page, root))
      assert.deepEqual(errors, [])
      return
    }
    await page.goto(root + '#today')
    const input = page.locator('.capture textarea')
    await page.waitForFunction(
      (count) => document.querySelectorAll('.day-window .task-row').length === count,
      state.records.length,
    )
    await input.fill(draft)
    await page.evaluate(() => document.fonts.ready)
    const session = await page.context().newCDPSession(page)
    await session.send('Performance.enable')
    async function scriptTime() {
      const { metrics } = await session.send('Performance.getMetrics')
      return metrics.find(({ name }) => name === 'ScriptDuration').value * 1000
    }
    for (let i = 0; i < 4; i++) {
      await input.fill(draft)
      await page.waitForTimeout(200)
      const start = await scriptTime()
      await input.pressSequentially(text)
      const duration = (await scriptTime()) - start
      assert.equal(await input.inputValue(), draft + text)
      samples.get(dir).push(duration)
    }
    assert.deepEqual(errors, [])
  } finally {
    await page?.close()
    server.closeAllConnections()
    server.close()
  }
}

try {
  // Reverse the second pass to reduce bias from warm caches and system load.
  for (let round = 0; round < (startup ? 4 : 1); round++) {
    for (const dir of [...dirs, ...dirs.toReversed()]) await measure(dir)
  }
  for (const [dir, times] of samples) {
    if (startup) {
      const medians = Object.fromEntries(
        Object.keys(times[0]).map((k) => [k, median(times.map((t) => t[k]))]),
      )
      console.log(JSON.stringify({ dir, medians, samples: times }))
      continue
    }
    console.log(dir, '· 120 项待办，连续输入 26 个字符 · 脚本耗时中位数', median(times).toFixed(2), 'ms')
    console.log('每次输入均已核对', times.map((value) => value.toFixed(2)).join(' / '))
  }
} finally {
  await browser.close()
}
