// Run against a production build copied into a disposable workspace.
// Only a fresh test database is used. No external AI or workspace requests.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { arch, cpus, platform, release, totalmem } from 'node:os'
import { chromium } from 'playwright-core'
import { fixture } from '../tests/fixture.mjs'
import { one, tx } from '../server/db.mjs'
import { manageNotes } from '../server/notes.mjs'
import { appFor } from '../server/app.mjs'

assert.ok(process.env.SOUL_HOME, '请指定独立的测试 SOUL_HOME。')
const { pool, close } = await fixture()
const samples = 30
const warmups = 3
const viewport = { width: 1440, height: 900 }
const content = Array.from(
  { length: 1650 },
  (_, i) => '## 观察 ' + i + '\n产品访谈记录，核对移动设备首次启动、数据迁移与检索体验。\n',
).join('\n')
async function prepare() {
  await pool.query(`WITH pages AS (
    SELECT i,'记录/专题'||(i%40)||'/调研'||lpad(i::text,5,'0') AS path,
    '项目调研第'||i||'期，复盘本周工作。' || E'\n' ||
    repeat('背景、调研方法、项目进展、评估指标及下一步安排。',8) ||
    '验收节点'||lpad((i%500)::text,3,'0')||'。' AS body FROM generate_series(1,9999) i
  )
  INSERT INTO note_pages(path,"pathKey",markdown,snippet,"searchText",tags,"updatedAt")
    SELECT path,path,body,left(body,90),path||' '||body,ARRAY['专题'||(i%40)],now()-i*interval '1 second' FROM pages`)
  await pool.query(`WITH files AS (SELECT '附件/录音文字稿'||i||'.txt' AS path FROM generate_series(1,100) i)
  INSERT INTO note_assets(path,"pathKey",content)
    SELECT path,path,convert_to(repeat('访谈摘要。',256),'UTF8') FROM files`)
  const { note } = await tx(pool, (db) =>
    manageNotes(db, { op: 'create', path: '长文', markdown: content, agentAllowed: false }),
  )
  await pool.query('ANALYZE note_pages')
  return note
}
const errors = []
const app = appFor(pool, {
  permissions: async () => ({ status: 'granted' }),
  model: async () => {
    throw Error('压测不调用模型')
  },
  agentModel: async () => {
    throw Error('压测不调用 Agent')
  },
})
let browser, server
try {
  const long = await prepare()
  const sample = await one(
    pool,
    `SELECT count(*)::int AS notes,(SELECT count(*)::int FROM note_assets) AS attachments FROM note_pages`,
  )
  assert.deepEqual(sample, { notes: 10000, attachments: 100 })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const url = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport, locale: 'zh-CN' })
  page.setDefaultTimeout(15000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.route('**/*', (route) =>
    route
      .request()
      .url()
      .startsWith(url + '/')
      ? route.continue()
      : route.abort(),
  )
  // Measure inside the browser, from input dispatch to the frame following the
  // first matching visible paint. Avoid including Playwright IPC / actionability.
  await page.addInitScript(() => {
    let started
    const listener = (e) => {
      const kind =
        e.type === 'input' && e.target.matches('.nt-search input')
          ? 'search'
          : e.type === 'keydown' && e.metaKey && e.key.toLowerCase() === 'o'
            ? 'open'
            : e.type === 'click' && e.target.closest('.nt-library .nt-primary')
              ? 'create'
              : ''
      if (!kind || kind !== window.measureKind) return
      const term = kind === 'search' ? e.target.value : ''
      started = performance.now()
      function sample() {
        const element =
          kind === 'open'
            ? document.querySelector('.nt-picker button')
            : kind === 'create'
              ? document.querySelector('.nt-pending') &&
                document.querySelector('.nt-document .cm-content:focus')
              : Array.from(document.querySelectorAll('.nt-list .nt-item')).find((el) =>
                  el.textContent.includes(term),
                )
        if (element?.getClientRects().length) {
          requestAnimationFrame(() => {
            window.measured = performance.now() - started
            window.measureKind = ''
          })
        } else requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    }
    for (const key of ['input', 'click', 'keydown']) document.addEventListener(key, listener, true)
  })
  await page.goto(url + '/#notes/' + long.id)
  await page.locator('.nt-document .cm-content').first().waitFor()
  await page.locator('.nt-library').getByRole('button', { name: '列表', exact: true }).click()
  await page.locator('.nt-list .nt-item').first().waitFor()
  const timings = { create: [], open: [], search: [] }
  async function measure(kind, action, iteration) {
    await page.evaluate((kind) => {
      window.measured = null
      window.measureKind = kind
    }, kind)
    await action()
    await page.waitForFunction(() => window.measured != null)
    const ms = await page.evaluate(() => window.measured)
    if (iteration >= 0) timings[kind].push(ms)
  }
  for (let i = -warmups; i < samples; i++) {
    await measure('open', () => page.keyboard.press('Meta+o'), i)
    await page.keyboard.press('Escape')
    await page.locator('.nt-picker').waitFor({ state: 'hidden' })
    const term = '验收节点' + String(100 + i).padStart(3, '0')
    await measure('search', () => page.locator('.nt-search input').fill(term), i)
    await page.locator('.nt-search input').fill('')
    await page.locator('.nt-list .nt-item').filter({ hasText: '长文' }).first().waitFor()
    await measure('create', () => page.locator('.nt-library .nt-primary').first().click(), i)
    await page.locator('.nt-list .nt-item').filter({ hasText: '长文' }).first().click()
    await page.locator('.nt-title h2').filter({ hasText: '长文' }).first().waitFor()
    if (i >= 0 && (i + 1) % 10 === 0) console.error('测量完成', i + 1, '/', samples)
  }
  assert.deepEqual(errors, [])
  const goals = { create: 300, open: 200, search: 500 }
  const durations = {}
  for (const [key, list] of Object.entries(timings)) {
    assert.equal(list.length, samples)
    const sorted = [...list].sort((a, b) => a - b)
    const p = (n) => Number(sorted[Math.ceil(samples * n) - 1].toFixed(1))
    durations[key] = { p50: p(0.5), p95: p(0.95), max: p(1), target: goals[key], met: p(0.95) <= goals[key] }
  }
  console.log(
    JSON.stringify(
      {
        platform: platform() + ' ' + release() + ' ' + arch(),
        cpu: cpus()[0].model,
        memoryGiB: Math.round(totalmem() / 2 ** 30),
        node: process.version,
        chrome: browser.version(),
        viewport,
        ...sample,
        longNoteBytes: Buffer.byteLength(content),
        warmups,
        samples,
        durations,
      },
      null,
      2,
    ),
  )
} finally {
  await browser?.close()
  if (server) await new Promise((resolve) => server.close(resolve))
  await close()
}
