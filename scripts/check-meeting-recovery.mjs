// Use an unconnected oscillator and Chrome's real MediaRecorder. No microphone
// permission, external speech service, or system notification is involved.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { launchChrome } from './ui-browser.mjs'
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
    clientRoot: process.env.SS_TEST_DIST || undefined,
    listModels: async () => [],
    permissions: async () => ({ status: 'denied' }),
  }).listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = `http://127.0.0.1:${server.address().port}`
  const studio = base + '/#meetings/' + meeting.id
  browser = await launchChrome({ args: ['--autoplay-policy=no-user-gesture-required'] })
  const context = await browser.newContext({ locale: 'zh-CN', timezoneId: 'Asia/Shanghai' })
  await context.addInitScript(() => {
    window.connectionAttempts = 0
    window.SpeechRecognition = class {
      start() {
        window.connectionAttempts++
      }
      stop() {}
    }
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
  await page.locator('.recording-status').filter({ hasText: '待录音' }).waitFor()
  await open().click()
  await page.locator('.recording-status').filter({ hasText: '录音中' }).waitFor()
  const pause = page.getByRole('button', { name: '暂停', exact: true })
  await pause.waitFor()
  await page.waitForTimeout(1200)
  await pause.click()
  await page.locator('.recording-status').filter({ hasText: '已暂停' }).waitFor()
  const paused = await wait((r) => r.status === 'paused')
  assert.equal(await page.evaluate(() => window.connectionAttempts), 0, '未经同意不能自动启用浏览器识别')
  assert.ok(paused.durationSeconds > 0)
  const frozen = await page.locator('.meeting-timer').textContent()
  await page.waitForTimeout(1100)
  assert.equal(await page.locator('.meeting-timer').textContent(), frozen)
  await page.getByRole('button', { name: '继续录制' }).click()
  await wait((r) => r.status === 'recording')
  const other = await context.newPage()
  other.on('pageerror', (e) => errors.push(e.message))
  await other.goto(studio)
  // Time cross-window synchronization from the moment the second studio
  // is mounted. Its initial workspace fetch and lazy import are separate.
  await other.locator('.meeting-rec-status').waitFor({ timeout: 7500 })
  await other.getByText(/其他窗口正在录音/).waitFor({ timeout: 5000 })
  assert.ok(await other.getByRole('button', { name: '请在原窗口操作' }).isDisabled())
  assert.ok(await other.getByRole('button', { name: '停止并保存录音' }).isDisabled())
  await pause.click()
  await other.getByText(/其他窗口已暂停/).waitFor()
  // The other window receives the recorder state before the serialized
  // database updates finish. Follow this resume through navigation.
  const resumed = page.waitForResponse((response) => {
    const req = response.request()
    if (req.method() !== 'POST' || response.url() !== base + '/api/meetings') return false
    const change = req.postDataJSON()
    return change.id === meeting.id && change.changes?.status === 'recording'
  })
  await page.getByRole('button', { name: '继续录制' }).click()
  await other.getByText(/其他窗口正在录音/).waitFor()
  assert.equal(await other.evaluate(() => window.audioStreams.length), 0)
  await other.close()
  assert.ok((await journalSize()) > 0)
  await page.goto(base + '/#tasks')
  await page.locator('main.page-tasks').waitFor()
  assert.equal((await resumed).status(), 200)
  assert.equal(await page.evaluate(() => window.audioStreams.length === 1 && window.audioStreams[0].active), true, '离开会议进入待办后要保留原麦克风')
  assert.equal((await read()).status, 'recording')
  const dock = page.locator('.media-dock')
  const dockAction = (name) => dock.getByRole('button', { name, exact: true })
  await dock.getByText(/录音中/).waitFor()
  const before = await journalSize()
  await page.waitForTimeout(1300)
  assert.ok((await journalSize()) > before, '收起后持续暂存音频')
  await dockAction('暂停').click()
  await wait((r) => r.status === 'paused')
  await page.goto(base + '/#notes')
  await dock.getByText(/已暂停/).waitFor()
  assert.equal((await read()).count, 0)
  await dockAction('继续').click()
  await wait((r) => r.status === 'recording')
  await dockAction('展开返回').click()
  await pause.waitFor()
  await page.goto(base + '/#meetings')
  await dock.getByText(/录音中/).waitFor()
  await page.goto(studio)
  await pause.waitFor()
  await page.goto(base + '/#projects')
  await dock.getByText(/录音中/).waitFor()
  assert.equal(await page.evaluate(() => window.audioStreams.length), 1)
  assert.equal((await read()).count, 0, '多次切换不应把录音分成多个文件')
  // A genuine device interruption must still pause and persist this take.
  await page.evaluate(() => window.audioStreams[0].getAudioTracks()[0].dispatchEvent(new Event('ended')))
  await dock.waitFor({ state: 'detached' })
  const saved = await wait((r) => r.count === 1 && r.status === 'paused')
  await page.waitForFunction(() => window.audioStreams.every((s) => !s.active))
  assert.ok(saved.durationSeconds >= paused.durationSeconds)
  console.log('✓ 切换模块连续录音，悬浮暂停和继续、返回再离开、跨窗口互斥，仅断开音源后自动暂停保存')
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
      changes: {
        title: '录音过程中刷新',
        consentConfirmed: true,
        status: 'recording',
        speechOptions: { webCaption: true, autoTranscribe: false },
      },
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
  assert.equal(attempts, 0, '旧会议也不能触发可能联网的浏览器识别')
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
  console.log('✓ 无本机模型时保持离线，录制中刷新可恢复完整分段，不自动重开麦克风')

  // The OS permission sheet may outlive the studio route. A pending session
  // must be visible, cancellable by the OS, and still finish exactly once.
  await page.evaluate(() => {
    const open = navigator.mediaDevices.getUserMedia
    navigator.mediaDevices.getUserMedia = async (...args) => {
      await new Promise((resolve) => { window.grantAudio = resolve })
      return open(...args)
    }
  })
  await open().click()
  await page.waitForFunction(() => !!window.grantAudio)
  await page.goto(base + '/#tasks')
  await dock.getByText('正在准备录音').waitFor()
  await page.evaluate(() => window.grantAudio())
  await dock.getByText(/录音中/).waitFor()
  await page.waitForTimeout(1250)
  await dockAction('结束').click()
  await dock.waitFor({state:'detached'})
  assert.ok(await page.locator('main.page-tasks').isVisible())
  const finished = await one(pool, `SELECT status, (SELECT count(*)::int FROM meeting_audios WHERE "meetingId"=$1) AS count FROM meetings WHERE id=$1`,[extraId])
  assert.equal(finished.status, 'completed')
  assert.equal(finished.count,2)
  assert.equal(await journalSize(),0)
  assert.ok(await page.evaluate(()=>window.audioStreams.length===1&& !window.audioStreams[0].active))
  assert.deepEqual(errors, [])
  console.log('✓ 请求权限时切到待办，小窗开始、结束并只保存一次，不跳走也不遗留音轨')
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
