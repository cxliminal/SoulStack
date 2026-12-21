// Use an unconnected oscillator and Chrome's real MediaRecorder. No microphone
// permission, external speech service, or system notification is involved.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { one, tx } from '../server/db.mjs'
import { manageMeeting } from '../server/meetings.mjs'
import { fixture } from '../tests/fixture.mjs'

process.env.SOULSTACK_DEFAULT_WORKSPACE_DIR = ''
const root = await mkdtemp(join(tmpdir(), 'soulstack-capture-browser-'))
process.env.SOULSTACK_MEETING_AUDIO_DIR = root
const { pool, close } = await fixture()
let browser, server
const errors = []
try {
  const { meeting } = await tx(pool, (db) =>
    manageMeeting(db, {
      op: 'create',
      changes: { title: '录制中断与恢复', consentConfirmed: true, status: 'recording' },
    }),
  )
  server = appFor(pool, {
    listModels: async () => [],
    permissions: async () => ({ status: 'denied' }),
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  const studio = base + '/#meetings/' + meeting.id
  browser = await chromium.launch({ channel: 'chrome', args: ['--autoplay-policy=no-user-gesture-required'] })
  const context = await browser.newContext({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai' })
  await context.addInitScript(() => {
    window.SpeechRecognition = undefined
    window.webkitSpeechRecognition = undefined
    window.audioStreams = []
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext()
      const source = ctx.createOscillator()
      const destination = ctx.createMediaStreamDestination()
      source.connect(destination)
      source.start()
      await ctx.resume()
      const stream = destination.stream
      window.audioStreams.push(stream)
      return stream
    }
  })
  const page = await context.newPage()
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(7500)
  const open = () => page.getByRole('button', { name: '开启麦克风与实时转写' })
  const end = () => page.getByRole('button', { name: '停止并保存录音' })
  const read = () =>
    one(
      pool,
      'SELECT status,"durationSeconds", (SELECT count(*)::int FROM meeting_audios) AS count FROM meetings WHERE id=$1',
      [meeting.id],
    )
  const wait = async (predicate) => {
    const start = Date.now()
    while (Date.now() - start < 7000) {
      const item = await read()
      if (predicate(item)) return item
      await new Promise((r) => setTimeout(r, 80))
    }
    assert.fail('未达到预期录制状态 ' + JSON.stringify(await read()))
  }
  const journalSize = () =>
    page.evaluate(async () => {
      const db = await new Promise((resolve, reject) => {
        const open = indexedDB.open('soulstack-recording-buffer')
        open.onsuccess = () => resolve(open.result)
        open.onerror = () => reject(open.error)
      })
      const count = await new Promise((resolve) => {
        const req = db.transaction('chunks').objectStore('chunks').count()
        req.onsuccess = () => resolve(req.result)
      })
      db.close()
      return count
    })
  await page.goto(studio)
  await open().click()
  const pause = page.getByRole('button', { name: '暂停', exact: true })
  await pause.waitFor()
  await page.waitForTimeout(1200)
  await pause.click()
  const paused = await wait((r) => r.status === 'paused')
  assert.ok(paused.durationSeconds > 0)
  const frozen = await page.locator('.meeting-timer').textContent()
  await page.waitForTimeout(1100)
  assert.equal(await page.locator('.meeting-timer').textContent(), frozen)
  await page.getByRole('button', { name: '继续录制' }).click()
  await wait((r) => r.status === 'recording')
  const other = await context.newPage()
  await other.goto(studio)
  await other.getByRole('button', { name: '开启麦克风与实时转写' }).click()
  await other.getByText(/该会议已在另一页面/).waitFor({ timeout: 5000 })
  assert.equal(await other.evaluate(() => window.audioStreams.length), 0)
  await other.close()
  assert.ok((await journalSize()) > 0)
  await page.goto(base + '/#tasks')
  const saved = await wait((r) => r.count === 1 && r.status === 'paused')
  await page.waitForFunction(() => window.audioStreams.every((s) => !s.active))
  assert.ok(saved.durationSeconds >= paused.durationSeconds)
  console.log('✓ 暂停不累计，另一个标签页无法重复开启，切页后已停麦并保存')
  await page.goto(studio)
  await open().click()
  await pause.waitFor()
  await page.waitForTimeout(1200)
  const audioPattern = '**/api/meetings/*/audio?*'
  await page.route(
    audioPattern,
    (route) => route.fulfill({ status: 503, json: { error: '模拟本机服务暂不可用' } }),
    { times: 1 },
  )
  await end().click()
  await page
    .locator('.meeting-rec-bar')
    .getByText(/录音尚未提交/)
    .waitFor()
  assert.equal((await read()).count, 1)
  assert.ok((await journalSize()) > 0)
  await page.reload()
  const recovered = await wait((r) => r.count === 2 && r.status === 'completed')
  assert.ok(recovered.durationSeconds > saved.durationSeconds)
  await page.getByText('已恢复并保存本机暂存的录音', { exact: true }).first().waitFor()
  assert.equal(await journalSize(), 0)
  assert.equal((await readdir(root)).length, 2)
  assert.equal(await page.evaluate(() => window.audioStreams.length), 0)
  const audios = (await pool.query('SELECT * FROM meeting_audios ORDER BY "offsetMs" ASC')).rows
  assert.equal(audios[1].offsetMs, saved.durationSeconds * 1000)
  assert.ok(audios.every((a) => a.captureId && Number(a.sizeBytes) > 0))
  await page.reload()
  await page.locator('.meeting-audio-player').waitFor()
  assert.equal((await read()).count, 2)
  assert.deepEqual(errors, [])
  console.log('✓ 上传中断后刷新自动恢复，续录时间轴衔接，清除暂存，重复打开不会重复写入')
  const extra = await tx(pool, (db) =>
    manageMeeting(db, {
      op: 'create',
      changes: { title: '录音过程中刷新', consentConfirmed: true, status: 'recording' },
    }),
  )
  const extraId = extra.meeting.id
  await page.goto(base + '/#meetings/' + extraId)
  await page.getByText('录音过程中刷新', { exact: true }).first().waitFor()
  await page.evaluate(() => {
    window.connectionAttempts = 0
    window.SpeechRecognition = class {
      start() {
        window.connectionAttempts++
        this.timer = setTimeout(() => {
          this.onerror?.({ error: 'network' })
          this.onend?.()
        }, 15)
      }
      stop() {
        clearTimeout(this.timer)
      }
    }
  })
  await open().click()
  await pause.waitFor()
  await page.waitForTimeout(2600)
  assert.ok((await journalSize()) >= 2)
  const attempts = await page.evaluate(() => window.connectionAttempts)
  assert.ok(attempts >= 2 && attempts <= 4, '转写连接尝试次数 ' + attempts)
  page.once('dialog', (dialog) => dialog.accept())
  await page.reload()
  await page.getByText('已恢复并保存本机暂存的录音', { exact: true }).first().waitFor()
  const interrupted = await one(
    pool,
    `SELECT m.status,m."durationSeconds",a."sizeBytes" FROM meetings m JOIN meeting_audios a ON m.id=a."meetingId" WHERE m.id=$1`,
    [extraId],
  )
  assert.equal(interrupted.status, 'paused')
  assert.ok(interrupted.durationSeconds >= 2 && Number(interrupted.sizeBytes) > 0)
  assert.equal(await journalSize(), 0)
  assert.equal(await page.evaluate(() => window.audioStreams.length), 0)
  assert.deepEqual(errors, [])
  console.log('✓ 转写服务断线时限制重连，录制中刷新可恢复完整分段，不自动重开麦克风')
} catch (error) {
  console.error(errors)
  for (const page of browser?.contexts()[0]?.pages() || [])
    console.error(
      (
        await page
          .locator('main')
          .innerText({ timeout: 500 })
          .catch(() => '')
      ).slice(0, 600),
    )
  throw error
} finally {
  await browser?.close()
  if (server) await server[Symbol.asyncDispose]()
  await close()
  await rm(root, { recursive: true, force: true })
}
