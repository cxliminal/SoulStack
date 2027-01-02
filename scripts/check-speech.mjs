// Real on-device ASR through the browser. The only audio is synthetic or
// explicitly supplied test fixtures, with no output routed to the speakers.
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFile, mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { promisify } from 'node:util'
import { execFile } from 'node:child_process'
import { unzipSync, strFromU8 } from 'fflate'
import { launchChrome } from './ui-browser.mjs'
import { fixture } from '../tests/fixture.mjs'
import { appFor } from '../server/app.mjs'
import { speechStatus } from '../server/speech-models.mjs'
import { mediaTools } from '../server/media/tools.mjs'

assert.ok((await speechStatus()).ready, '运行 npm run speech:setup 或指定 SOULSTACK_SPEECH_DIR')
process.env.SOULSTACK_DEFAULT_WORKSPACE_DIR = ''
const root = await mkdtemp(join(tmpdir(), 'soulstack-speech-e2e-'))
process.env.SOULSTACK_MEETING_AUDIO_DIR = join(root, 'audio')
const fixtures = process.env.SOULSTACK_TEST_FIXTURES || root
const { pool, close } = await fixture()
const errors = [],
  chat = [],
  roles = [],
  images = []
const app = appFor(pool, {
  clientRoot: process.env.SS_TEST_DIST || undefined,
  listModels: async () => [],
  voiceList: async () => [],
  permissions: async () => ({ status: 'denied' }),
  voicePermissions: async () => ({ status: 'unknown' }),
  model: async (input) => {
    chat.push(input.text)
    images.push((input.attachments || []).map((x) => [x.path, x.mode]))
    return { summary: '已收到这轮对话，我会继续听。', actions: [] }
  },
  meetingModel: async ({ segments }) => ({
    overview: '周会安排',
    chapters: [{ title: '开会时间', text: '核对时间', segmentIds: [segments[0].id] }],
  }),
  speechAgent: async (schema, prompt, input) => {
    roles.push(input.role || 'ask')
    return input.role
      ? { text: 'Good morning.', direction: 'toTarget' }
      : {
          answer: '参会时间已提到。',
          references: [{ id: input.segments[0].id, quote: input.segments[0].text.slice(0, 8) }],
        }
  },
})
let browser, server, page
try {
  if (root === fixtures) {
    const ffmpeg = join((await mediaTools()).ffmpegDir, 'ffmpeg')
    for (const [file, text] of [
      ['story', '明天下午三点，提醒我参加项目会议。请王老师负责整理会议纪要。'],
      ['pause', '等一下。'],
    ]) {
      await promisify(execFile)('/usr/bin/say', ['-v', 'Tingting', '-o', join(root, file + '.aiff'), text])
      await promisify(execFile)(ffmpeg, [
        '-v',
        'error',
        '-i',
        join(root, file + '.aiff'),
        '-af',
        'apad=pad_dur=1.2',
        '-ac',
        '1',
        '-ar',
        '16000',
        join(root, file + '.wav'),
      ])
    }
  }
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const base = 'http://127.0.0.1:' + server.address().port
  browser = await launchChrome({
    args: [
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--use-fake-device-for-media-stream',
    ],
  })
  const context = await browser.newContext({
    viewport: { width: 1440, height: 910 },
    locale: 'zh-CN',
    timezoneId: 'Asia/Shanghai',
    acceptDownloads: true,
  })
  await context.addInitScript(() => {
    window.testTracks = []
    window.SpeechRecognition = window.webkitSpeechRecognition = undefined
    navigator.mediaDevices.getUserMedia = async () => {
      const ctx = new AudioContext()
      const dest = ctx.createMediaStreamDestination()
      await ctx.resume()
      window.testTracks.push(...dest.stream.getTracks())
      window.playTest = async (encoded) => {
        const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
        const source = ctx.createBufferSource()
        source.buffer = await ctx.decodeAudioData(bytes.buffer)
        source.connect(dest)
        source.start(ctx.currentTime + 0.08)
        // Estimate the acoustic boundaries, ignoring the silence padded
        // onto our synthetic fixtures. The clock belongs to this browser.
        const began = performance.now() + 80
        const waveform = source.buffer.getChannelData(0)
        const audible = (x) => Math.abs(x) > 0.01
        return {
          first: began + (1000 * waveform.findIndex(audible)) / source.buffer.sampleRate,
          last: began + (1000 * waveform.findLastIndex(audible)) / source.buffer.sampleRate,
        }
      }
      return dest.stream
    }
    window.speechLog = []
    window.utteranceTime = 150
    Object.defineProperty(window, 'speechSynthesis', {
      value: {
        speak(u) {
          window.speechLog.push(u.text)
          window.speechTimer = setTimeout(() => u.onend?.(), window.utteranceTime)
        },
        cancel() {
          clearTimeout(window.speechTimer)
        },
      },
      configurable: true,
    })
    window.SpeechSynthesisUtterance = class {
      constructor(text) {
        this.text = text
      }
    }
  })
  page = await context.newPage()
  page.setDefaultTimeout(14000)
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('response', (r) => {
    if (r.status() >= 400) errors.push(r.status() + ' ' + r.url().split('/api/').at(-1))
  })
  const btn = (name) => page.getByRole('button', { name, exact: true })
  const play = async (name) =>
    page.evaluate(
      (input) => window.playTest(input),
      (await readFile(join(fixtures, name + '.wav'))).toString('base64'),
    )
  const shot = async (name) => {
    if (['result', 'answer', 'speakers', 'import'].includes(name)) {
      await page.waitForFunction(() => !document.querySelector('.toast .toast-text'))
      await page.waitForTimeout(380)
    }
    return page.screenshot({ path: '.local/speech-' + name + '.png', animations: 'disabled' })
  }
  const noMic = () => page.evaluate(() => window.testTracks.every((track) => track.readyState === 'ended'))
  const post = (path, data) =>
    page.evaluate(
      async ([path, data]) => {
        const response = await fetch('/api/' + path, {
          method: 'POST',
          headers: { 'X-Soul-Stack': 'local', 'Content-Type': 'application/json' },
          body: JSON.stringify(data),
        })
        if (!response.ok) throw Error(await response.text())
        return response.json()
      },
      [path, data],
    )
  // Processing real audio can outlast an ordinary interaction, especially
  // on a cold model. Surface failed or cancelled jobs without waiting for the cap.
  const waitForTranscription = async (expected = 'done') => {
    const job = page.locator(
      '[data-job-status="' + expected + '"], [data-job-status="failed"], [data-job-status="cancelled"]',
    )
    await job.waitFor({ timeout: 120_000 })
    assert.equal(await job.getAttribute('data-job-status'), expected, await job.innerText())
  }
  const fileDownload = async (format) => {
    await btn('导出会议').click()
    await page.getByLabel('文件格式').selectOption(format)
    const got = page.waitForEvent('download')
    await btn('下载文件').click()
    return readFile(await (await got).path())
  }
  await page.goto(base + '/#meetings')
  await btn('导入会议').click()
  const dialog = page.locator('[data-page-surface]')
  const speakerCount = dialog.getByRole('combobox', { name: '区分说话人', exact: true })
  await dialog.locator('input[type=file]').setInputFiles(join(fixtures, 'story.wav'))
  assert.ok(await dialog.getByLabel('仅在本机处理这场会议').isChecked())
  await dialog.getByLabel('仅在本机处理这场会议').uncheck()
  await dialog.getByLabel(/自动生成纪要和待审提案/).check()
  await dialog.getByLabel('会议主题').fill('项目会议 · 语音实测')
  await dialog.getByLabel('会议地点（可选）').fill('青竹会议室')
  await speakerCount.selectOption('1')
  await dialog.locator('.meeting-advanced summary').click()
  await dialog.getByLabel('术语纠错').fill('王老师=王老师（测试）')
  assert.ok(
    await dialog
      .locator('.meeting-drop')
      .evaluate(
        (el) =>
          el.clientHeight >= 90 &&
          el.scrollHeight <= el.clientHeight + 1 &&
          el.getBoundingClientRect().bottom <= el.nextElementSibling.getBoundingClientRect().top,
      ),
  )
  await dialog.getByText('story.wav', { exact: true }).scrollIntoViewIfNeeded()
  await shot('import')
  await btn('导入会议文件').click()
  await waitForTranscription()
  await page.getByText('周会安排', { exact: true }).first().waitFor()
  await page.locator('.segment-text').filter({ hasText: '项目会议' }).first().waitFor()
  assert.match(await page.locator('.transcript-list').innerText(), /王老师（测试）/)
  assert.equal(roles.length, 0)
  await page.getByLabel('文字版本').selectOption('original')
  assert.doesNotMatch(await page.locator('.transcript-list').innerText(), /王老师（测试）/)
  await page.getByLabel('文字版本').selectOption('edited')
  await page.getByLabel('播放速度').selectOption('1.5')
  await page.locator('.meeting-audio-player').evaluate((a) => {
    a.muted = true
  })
  await page.locator('.meeting-playback-tools').getByText('标记').click()
  await page.locator('.meeting-mark').first().waitFor()
  await btn('重新生成总结').click()
  await page.getByText('周会安排', { exact: true }).first().waitFor()
  await shot('result')
  await btn('章节与发言').click()
  await page.locator('.meeting-chapter').first().click()
  await page.locator('.segment-row.is-highlighted').waitFor()
  await btn('问会议').click()
  await page.getByLabel('向会议提问').fill('什么时候开会？')
  await btn('发送会议问题').click()
  await page.locator('.meeting-ref').first().click()
  await shot('answer')
  assert.deepEqual(roles, ['ask'])
  const srt = await fileDownload('srt')
  assert.match(srt.toString(), /00:00:\d\d,\d{3} --> 00:00:/)
  const docx = await fileDownload('docx')
  assert.match(strFromU8(unzipSync(docx)['word/document.xml']), /项目会议/)
  assert.match(strFromU8(unzipSync(docx)['word/document.xml']), /青竹会议室/)
  assert.match((await fileDownload('md')).toString(), /## 会议纪要/)
  await btn('转写设置').click()
  await dialog.getByLabel('识别语言').selectOption('zh')
  await speakerCount.selectOption('2')
  await btn('保存设置').click()
  await btn('转写设置').click()
  assert.equal(await dialog.getByLabel('识别语言').inputValue(), 'zh')
  assert.equal(await speakerCount.inputValue(), '2')
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  await btn('重新转写').click()
  await waitForTranscription('review')
  await btn('比对新稿').click()
  await btn('舍弃新稿').click()
  await page.locator('[data-job-status="discarded"]').waitFor()
  await btn('会议列表').click()
  await page.getByLabel('搜索会议').fill('青竹')
  await page
    .locator('.meeting-card')
    .getByText(/青竹会议室/)
    .waitFor()
  await page.getByLabel('搜索会议').fill('王老师')
  await page.locator('.meeting-match').first().click()
  await page.locator('.segment-row.is-highlighted').waitFor()
  console.log(
    '✓ 真实语音导入、术语校正与原稿、重跑预览、章节与问答回看、SRT / Word / Markdown 导出、跨会议检索',
  )
  if (process.env.SOULSTACK_TEST_FIXTURES) {
    await page.goto(base + '/#meetings')
    await btn('导入会议').click()
    await dialog.locator('input[type=file]').setInputFiles(join(fixtures, 'four.wav'))
    await dialog.getByLabel('会议主题').fill('四人发言 · 公开演示录音')
    await btn('导入会议文件').click()
    await waitForTranscription()
    await btn('章节与发言').click()
    await page.locator('.meeting-chapter-speaker').nth(3).waitFor()
    const rows = page.locator('.segment-row')
    const labels = await rows.locator('.segment-speaker').allTextContents()
    assert.equal(new Set(labels).size, 4)
    assert.equal(labels[0], labels.at(-1))
    assert.equal(labels.at(-2), labels[3])
    await shot('speakers')
    await page.locator('.meeting-audio-player').evaluate((a) => {
      a.muted = true
    })
    await rows.last().locator('.ts-btn').click()
    await page.waitForFunction(() => document.querySelector('.meeting-audio-player').currentTime > 51)
    await page.locator('.meeting-audio-player').evaluate((a) => a.pause())
    await page.locator('.meeting-chapter-speaker').first().click()
    await page.waitForFunction(() => document.querySelectorAll('.segment-speaker').length < 9)
    assert.equal(new Set(await rows.locator('.segment-speaker').allTextContents()).size, 1)
    console.log('✓ 四人样例的发言分组、回访同一发言人、逐句跳播到 52 秒、按人筛选')
  }
  if (process.env.SOULSTACK_REVIEW_FIXTURE) {
    await page.goto(base + '/#meetings')
    await btn('导入会议').click()
    await dialog.locator('input[type=file]').setInputFiles(process.env.SOULSTACK_REVIEW_FIXTURE)
    await dialog.getByLabel('会议语言').selectOption('zh')
    await dialog.getByLabel('会议主题').fill('产品周会 · 复盘安排')
    await btn('导入会议文件').click()
    await waitForTranscription()
    const segment = page.locator('.segment-row').filter({ hasText: '数字待复核' }).last()
    await segment.getByRole('button', { name: /校对发言/ }).click()
    await page
      .locator('.meeting-alternative')
      .getByText(/上午10点/)
      .waitFor()
    await page.waitForFunction(() => !document.querySelector('.toast .toast-text'))
    await btn('填入另一种读法').scrollIntoViewIfNeeded()
    await shot('review')
    const currentDraft = page.getByLabel('编辑发言文本')
    const previousText = await currentDraft.inputValue()
    await btn('只听这句').click()
    const audio = page.getByLabel('单句原音')
    await audio.waitFor()
    await page.waitForFunction(() => document.querySelector('.sentence-review audio')?.duration > 0)
    await page.getByLabel('循环', { exact: true }).check()
    assert.equal(
      await audio.evaluate((a) => {
        a.pause()
        return a.loop && a.duration < 6
      }),
      true,
    )
    await btn('用另一模型重听中文').click()
    await page
      .locator('.sentence-review')
      .getByText(/重听参考/)
      .waitFor()
    assert.equal(await currentDraft.inputValue(), previousText)
    await btn('填入重听文字').click()
    assert.notEqual(await currentDraft.inputValue(), previousText)
    await btn('还原已保存内容').click()
    assert.equal(await currentDraft.inputValue(), previousText)
    await btn('填入另一种读法').click()
    await btn('保存校对').click()
    await page.locator('.segment-text').filter({ hasText: '上午10点' }).waitFor()
    console.log('✓ 中文双模型独立复核，0 点与 10 点保留差异，用户点选校对后生效')
  }
  const mp4 = join(root, '项目进度.mp4')
  await promisify(execFile)(join((await mediaTools()).ffmpegDir, 'ffmpeg'), [
    '-nostdin',
    '-loglevel',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=c=black:s=80x60:r=2',
    '-i',
    join(fixtures, 'story.wav'),
    '-c:v',
    'mpeg4',
    '-c:a',
    'aac',
    '-shortest',
    mp4,
  ])
  await page.goto(base + '/#meetings')
  await btn('导入会议').click()
  await dialog.locator('input[type=file]').setInputFiles(mp4)
  await btn('导入会议文件').click()
  await waitForTranscription()
  assert.match(await page.locator('.transcript-list').innerText(), /参加项目会议/)
  assert.equal(await page.getByText('下载原音频').getAttribute('download'), '项目进度.mp4')
  assert.equal(await page.locator('.meeting-audio-player').count(), 1)
  await btn('兼容播放').click()
  await btn('切回原音').waitFor()
  await page.waitForFunction(() => {
    const a = document.querySelector('.meeting-audio-player')
    return a.duration > 5 && a.src.includes('listen=1')
  })
  await page.locator('.meeting-audio-player').evaluate((a) => {
    a.muted = true
    a.currentTime = 2
  })
  await page.waitForFunction(
    () => Math.abs(document.querySelector('.meeting-audio-player').currentTime - 2) < 0.1,
  )
  await btn('切回原音').click()
  console.log('✓ 中文名 MP4 仅转写音轨、兼容播放可定位，下载仍使用原始文件名')
  await page.goto(base + '/#meetings')
  await btn('开始会议录音').click()
  assert.ok(await dialog.getByLabel('仅在本机处理这场会议').isChecked())
  assert.equal(await dialog.getByLabel(/自动生成纪要和待审提案/).count(), 0)
  await dialog.getByLabel('会议主题').fill('本机字幕验证')
  await dialog.locator('.consent-box input').check()
  await btn('进入会议并准备录音').click()
  await page.locator('.meeting-live-lines').waitFor()
  await play('story')
  // The sample lasts about 8 seconds. Give the first local recognition
  // request its normal 45-second budget even with a cold speech worker.
  await page
    .locator('.meeting-live-list')
    .getByText(/提醒我/)
    .first()
    .waitFor({ timeout: 55_000 })
  await page.getByLabel('录音随记').fill('上线时间')
  await btn('标记重点').click()
  await page.locator('.meeting-mark').first().waitFor()
  await shot('recording')
  await page.getByLabel('录音随记').fill('尚未提交')
  await btn('收起录音').click()
  await page.locator('.media-dock').waitFor()
  assert.equal(await noMic(), false)
  await btn('展开返回').click()
  await page.locator('.meeting-live-lines').waitFor()
  assert.equal(await page.getByLabel('录音随记').inputValue(), '尚未提交')
  assert.equal(await page.evaluate(() => window.testTracks.length), 1)
  await page.waitForTimeout(3500)
  await btn('暂停').click()
  await btn('继续录制').click()
  await btn('停止并保存录音').click()
  await waitForTranscription()
  assert.ok(await noMic())
  assert.match(await page.locator('.transcript-list').innerText(), /项目会议/)
  assert.equal(await btn('打开会议对话').count(), 0)
  assert.equal(await btn('问会议').count(), 0)
  assert.equal(await page.locator('[data-meeting-proposal]').count(), 0)
  console.log('✓ Web Audio 测试语音通过实时字幕、标记、暂停和续录、停止释放音轨、本机保存后完整转写、未触发 Agent')
  // Inject the same PCM packets WebKit would receive from the Mac tap.
  // No real system permission or screen content is used by this check.
  await page.evaluate(() => {
    window.tapLog = []
    window.tapDeny = true
    window.webkit = {
      messageHandlers: {
        soulMeetingAudio: {
          postMessage: async (msg) => {
            window.tapLog.push(msg)
            if (msg.action === 'start' && window.tapDeny) throw Error('模拟未获系统声音权限')
          },
        },
      },
    }
  })
  await btn('会议列表').click()
  await btn('开始会议录音').click()
  await dialog.getByLabel('会议主题').fill('系统音频验证')
  await dialog.getByLabel('录音来源').selectOption('system')
  await dialog.locator('.consent-box input').check()
  await btn('进入会议并准备录音').click()
  await page.getByText('模拟未获系统声音权限').first().waitFor()
  await page.evaluate(() => {
    window.tapDeny = false
  })
  await btn('选择音源并开始录音').click()
  await page.locator('.meeting-live-lines').waitFor()
  // Hold the pause write open. Resuming must not wait for the network.
  const stalled = Promise.withResolvers(),
    release = Promise.withResolvers()
  const delayStatus = async (route) => {
    const request = route.request()
    if (request.method() === 'POST' && request.postDataJSON()?.changes?.status === 'paused') {
      stalled.resolve()
      await release.promise
    }
    await route.continue()
  }
  await page.route('**/api/meetings', delayStatus)
  try {
    await btn('暂停').click()
    await Promise.race([
      stalled.promise,
      page.waitForTimeout(3000).then(() => {
        throw Error('暂停未保存')
      }),
    ])
    await btn('继续录制').click()
    await page.waitForFunction(() => window.tapLog.at(-1)?.action === 'resume', {}, { timeout: 4000 })
  } finally {
    release.resolve()
    await page.unrouteAll({ behavior: 'wait' })
  }
  const sendRemote = async () =>
    page.evaluate(
      async (encoded) => {
        const ctx = new AudioContext({ sampleRate: 16000 })
        const bytes = Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))
        const sound = await ctx.decodeAudioData(bytes.buffer)
        const samples = sound.getChannelData(0)
        const id = window.tapLog.at(-1).id
        for (let i = 0; i < samples.length; i += 960) {
          const view = new Uint8Array(samples.slice(i, i + 960).buffer)
          window.dispatchEvent(
            new CustomEvent('soulstack:meeting-audio', {
              detail: { id, pcm: btoa(String.fromCharCode(...view)), rate: 16000 },
            }),
          )
          await new Promise((r) => setTimeout(r, 60))
        }
        await ctx.close()
      },
      (await readFile(join(fixtures, 'pause.wav'))).toString('base64'),
    )
  await page.goto(base + '/#tasks')
  await page.locator('.media-dock').waitFor()
  await sendRemote()
  await page.waitForFunction(() =>
    document.querySelector('.meeting-live-list')?.textContent.includes('等一下'),
  )
  assert.equal(await page.evaluate(() => window.tapLog.at(-1)?.action), 'resume')
  await btn('展开返回').click()
  await page
    .locator('.meeting-live-list')
    .getByText(/等一下/)
    .first()
    .waitFor()
  await btn('停止并保存录音').click()
  await waitForTranscription()
  assert.equal(await page.evaluate(() => window.testTracks.length), 1)
  const tapLog = await page.evaluate(() => window.tapLog)
  assert.deepEqual(
    tapLog.map((m) => m.action),
    ['start', 'stop', 'start', 'pause', 'resume', 'stop'],
  )
  assert.notEqual(tapLog[0].id, tapLog[2].id)
  assert.equal(new Set(tapLog.slice(2).map((m) => m.id)).size, 1)
  assert.match(await page.locator('.transcript-list').innerText(), /等一下/)
  console.log('✓ 模拟 Mac 系统音频桥接的授权失败与重试、暂停、恢复和释放，未申请麦克风')
  await btn('会议列表').click()
  await btn('开始会议录音').click()
  await dialog.getByLabel('会议主题').fill('两端同时说话')
  await dialog.getByLabel('录音来源').selectOption('both')
  await speakerCount.selectOption('2')
  await dialog.locator('.consent-box input').check()
  await btn('进入会议并准备录音').click()
  await page.locator('.meeting-live-lines').waitFor()
  await play('story')
  await page.goto(base + '/#projects')
  await page.locator('.media-dock').waitFor()
  await sendRemote()
  await page.waitForTimeout(5500)
  assert.equal(await noMic(), false)
  await btn('展开返回').click()
  await btn('停止并保存录音').click()
  await waitForTranscription()
  const channel = page.getByLabel('回听声道')
  await channel.waitFor()
  const local = page.locator('.segment-row').filter({ hasText: '麦克风' }).first()
  const other = page.locator('.segment-row').filter({ hasText: '系统声音' }).first()
  assert.match(await local.innerText(), /项目会议/)
  assert.match(await other.innerText(), /等一下/)
  assert.notEqual(
    await local.locator('.segment-speaker').innerText(),
    await other.locator('.segment-speaker').innerText(),
  )
  await channel.selectOption('mic')
  await channel.selectOption('system')
  await channel.selectOption('mix')
  await channel.selectOption('stereo')
  await shot('two-inputs')
  assert.ok(await noMic())
  console.log('✓ 麦克风与系统音轨同时说话，双声道保留各自原话、声源和不同标签，回听声道可切换')
  await post('voice/config', { version: 1, sttEngine: 'local', ttsEngine: 'browser', silenceMs: 800 })
  await page.goto(base + '/#voice')
  await btn('语音设置').click()
  await btn('试麦 6 秒').click()
  await page.locator('.mic-check .speech-level').waitFor()
  await play('pause')
  await page
    .locator('.mic-check')
    .getByText(/等一下/)
    .waitFor({ timeout: 12000 })
  assert.ok(await noMic())
  assert.equal(chat.length, 0)
  await page.setViewportSize({ width: 1120, height: 680 })
  await page.locator('.mic-check').scrollIntoViewIfNeeded()
  const saveRect = await btn('保存语音设置').boundingBox()
  assert.ok(saveRect && saveRect.y >= 0 && saveRect.y + saveRect.height <= 680)
  await page.setViewportSize({ width: 1440, height: 910 })
  await shot('mic-check')
  // A permission prompt can outlive the form. Cancelling must release the
  // audio lock immediately and also stop any tracks that arrive late.
  await page.evaluate(() => {
    const original = navigator.mediaDevices.getUserMedia
    navigator.mediaDevices.getUserMedia = async (...args) => {
      navigator.mediaDevices.getUserMedia = original
      await new Promise((resolve) => {
        window.allowMic = resolve
      })
      return original.call(navigator.mediaDevices, ...args)
    }
  })
  await btn('试麦 6 秒').click()
  await page.waitForFunction(() => !!window.allowMic)
  await btn('取消试麦').click()
  await btn('试麦 6 秒').click()
  await page.locator('.mic-check .speech-level').waitFor()
  await btn('取消试麦').click()
  assert.ok(await noMic())
  const previousTrackCount = await page.evaluate(() => {
    window.allowMic()
    return window.testTracks.length
  })
  await page.waitForFunction(
    (n) => window.testTracks.length > n && window.testTracks.every((t) => t.readyState === 'ended'),
    previousTrackCount,
  )
  assert.equal(chat.length, 0)
  console.log('✓ 试麦在本机返回识别文本，未提交对话，结束、取消和延迟授权均释放音轨')
  await btn('保存语音设置').click()
  // A suspended device can yield a valid stream but never start rendering.
  // Delay just the app's input context, leaving the signal generator intact.
  await page.evaluate(() => {
    const real = navigator.mediaDevices.getUserMedia
    navigator.mediaDevices.getUserMedia = async function (...args) {
      navigator.mediaDevices.getUserMedia = real
      const stream = await real.apply(this, args)
      const original = AudioContext.prototype.resume
      AudioContext.prototype.resume = function () {
        AudioContext.prototype.resume = original
        return new Promise((resolve) => {
          window.lateRender = resolve
        })
      }
      return stream
    }
  })
  await btn('开始语音通话').click()
  await page.getByText(/正在连接语音/).waitFor()
  await page.getByText(/音频设备未能启动/).waitFor()
  assert.ok(await noMic())
  await btn('重新连接').click()
  await page.locator('.voice-orb.state-listening').waitFor()
  await page.evaluate(() => window.lateRender())
  assert.equal(await noMic(), false)
  assert.equal(chat.length, 0)
  console.log('✓ 麦克风授权后音频设备无响应时释放音轨，点重新连接恢复，迟到回调无影响')
  await page.evaluate(() => {
    window.utteranceTime = 15000
  })
  await play('story')
  await page
    .locator('.voice-caption.user')
    .getByText(/提醒我/)
    .waitFor()
  await shot('listening')
  await page.locator('.voice-orb.state-speaking').waitFor()
  await play('pause')
  await page.locator('.voice-orb.state-listening').waitFor({ timeout: 4500 })
  await page.getByText(/已暂停播报/).waitFor({ timeout: 4500 })
  assert.equal(chat.length, 1)
  assert.match(chat[0], /会议/)
  await btn('收起通话').click()
  await page.locator('.media-dock').waitFor()
  assert.equal(await noMic(), false)
  await btn('展开返回').click()
  await page.locator('.voice-orb.state-listening').waitFor()
  await btn('静音').click()
  assert.ok(await noMic())
  await btn('挂断').click()
  await btn('双向传译').click()
  const input = page.getByLabel('语音口述纠错或安静环境输入')
  await input.fill('早上好')
  await input.press('Enter')
  await page.locator('.voice-caption.ai').getByText('Good morning.').waitFor()
  assert.ok(roles.includes('interpret'))
  assert.equal(chat.length, 1)
  await shot('interpreter')
  await page.reload()
  await btn('添加通话画面').waitFor()
  await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 480
    canvas.height = 270
    const c = canvas.getContext('2d')
    c.fillStyle = '#b1eeda'
    c.fillRect(0, 0, 480, 270)
    c.fillStyle = '#11362a'
    c.font = '24px sans-serif'
    c.fillText('SoulStack · 画面测试', 96, 132)
    window.frameExample = canvas.toDataURL('image/jpeg').split(',')[1]
    window.screenCalls = []
    window.webkit = {
      messageHandlers: {
        soulVoiceFrame: {
          postMessage: async (msg) => {
            window.screenCalls.push(msg)
            return msg.action === 'cancel' ? null : window.frameExample
          },
        },
      },
    }
    const audioInput = navigator.mediaDevices.getUserMedia
    navigator.mediaDevices.getUserMedia = async (options) => {
      if (!options.video) return audioInput(options)
      if (!options.video || options.audio) throw Error('不允许额外的音频')
      const stream = canvas.captureStream(5)
      window.videoTracks = stream.getTracks()
      const redraw = setInterval(() => {
        if (!stream.active) return clearInterval(redraw)
        c.fillRect(2, 2, 4, 4)
        stream.getVideoTracks()[0]?.requestFrame()
      }, 80)
      return stream
    }
  })
  const addFrame = () => btn('添加通话画面').click()
  await addFrame()
  await btn('相机').click()
  await btn('拍下这张').click()
  await dialog.getByAltText('本地预览，尚未发送').waitFor()
  assert.equal(await page.evaluate(() => window.videoTracks.every((t) => t.readyState === 'ended')), true)
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  assert.equal(await btn('移除通话画面').count(), 0)
  const prepareFrame = async () => {
    await addFrame()
    await btn('选择窗口或屏幕').click()
    await dialog.getByAltText('本地预览，尚未发送').waitFor()
    await btn('下一轮带上这张图').click()
    await btn('移除通话画面').waitFor()
  }
  await prepareFrame()
  await btn('移除通话画面').click()
  await prepareFrame()
  await btn('新通话').click()
  assert.equal(await btn('移除通话画面').count(), 0)
  await prepareFrame()
  assert.equal(chat.length, 1)
  await input.fill('请描述这张图')
  await input.press('Enter')
  await page
    .locator('.voice-turn-user')
    .getByText('请描述这张图')
    .or(page.getByText('请描述这张图', { exact: true }))
    .first()
    .waitFor()
  await page.locator('.voice-orb.state-idle').waitFor()
  assert.deepEqual(images[1], [['语音画面.jpg', 'image']])
  assert.equal(await btn('移除通话画面').count(), 0)
  await input.fill('接下来单独聊聊安排')
  await input.press('Enter')
  await page.locator('.voice-orb.state-idle').waitFor()
  await page.getByText('接下来单独聊聊安排', { exact: true }).first().waitFor()
  assert.deepEqual(images[2], [])
  console.log('✓ 模拟相机拍照后释放、取消预览、移除图片、换线程清空，确认画面仅发送一轮')
  await btn('开始语音通话').click()
  await page.locator('.voice-orb.state-listening').waitFor()
  const preview = async (type) => {
    await btn('视频通话').click()
    await btn(type).click()
    await dialog.getByAltText('尚未共享的实时预览').waitFor()
    assert.ok(await noMic())
  }
  await preview('预览相机')
  await dialog.getByRole('button', { name: '取消', exact: true }).click()
  assert.ok(await page.evaluate(() => window.videoTracks.every((t) => t.readyState === 'ended')))
  await preview('预览相机')
  await btn('开始随发言共享').click()
  await btn('停止共享').waitFor()
  assert.equal(chat.length, 3)
  assert.equal(await btn('收起通话').count(), 0)
  await shot('video')
  for (const n of [1, 2]) {
    await input.fill('查看相机画面 ' + n)
    await input.press('Enter')
    await page
      .getByText('查看相机画面' + n, { exact: true })
      .first()
      .waitFor()
    await page.locator('.voice-orb.state-listening').waitFor()
    assert.deepEqual(images[2 + n], [['语音画面.jpg', 'image']])
  }
  await btn('静音').click()
  assert.equal(await btn('停止共享').count(), 0)
  assert.ok(await page.evaluate(() => window.videoTracks.every((t) => t.readyState === 'ended')))
  await btn('已静音').click()
  await preview('预览窗口或屏幕')
  await btn('开始随发言共享').click()
  await page.waitForFunction(() => window.screenCalls.some((x) => x.action === 'frame'))
  await btn('停止共享').click()
  const calls = await page.evaluate(() =>
    window.screenCalls.filter((m) => m.id === window.screenCalls.find((x) => x.action === 'preview').id),
  )
  assert.equal(calls.at(-1).action, 'cancel')
  await input.fill('现在只有声音')
  await input.press('Enter')
  await page.getByText('现在只有声音', { exact: true }).first().waitFor()
  await page.locator('.voice-orb.state-listening').waitFor()
  assert.deepEqual(images[5], [])
  await preview('预览相机')
  await btn('开始随发言共享').click()
  await btn('挂断').click()
  assert.ok(await page.evaluate(() => window.videoTracks.every((t) => t.readyState === 'ended')))
  assert.ok(await noMic())
  console.log('✓ 视频通话模拟相机、窗口选择和取消，确认后随每轮更新，静音、主动停止与挂断均释放')
  const beforeNumeric = chat.length
  await page.route('**/api/voice/transcribe?**', (route) =>
    route.fulfill({ json: { text: '上午0点再见。', alternativeText: '上午10点再见。' } }),
  )
  await btn('开始语音通话').click()
  await page.locator('.voice-orb.state-listening').waitFor()
  await btn('收起通话').click()
  await page.locator('.media-dock').waitFor()
  await play('pause')
  await page.locator('.media-dock').getByText('数字待确认').waitFor()
  assert.equal(await btn('取消静音').isDisabled(), true)
  await btn('展开返回').click()
  await btn('上午10点再见。').waitFor()
  assert.ok(await noMic())
  assert.equal(chat.length, beforeNumeric)
  await btn('上午10点再见。').click()
  assert.equal(await input.inputValue(), '上午10点再见。')
  assert.equal(chat.length, beforeNumeric)
  await input.press('Enter')
  await page.getByText('上午10点再见。', { exact: true }).first().waitFor()
  await page.locator('.voice-orb.state-listening').waitFor()
  assert.equal(chat.at(-1), '上午10点再见。')
  await btn('挂断').click()
  console.log('✓ 通话模拟数字分歧，停麦、编辑，不自动发送，确认后只发选中的读法')
  if (Number(process.env.SOULSTACK_CALL_TIMING) > 0) {
    await page.unroute('**/api/voice/transcribe?**')
    await post('voice/config', { sttEngine: 'local', ttsEngine: 'macos', silenceMs: 1400, bargeIn: true })
    await page.reload()
    await btn('开始语音通话').waitFor()
    await measureCallTime(
      page,
      btn,
      play,
      chat,
      Math.min(30, Math.floor(Number(process.env.SOULSTACK_CALL_TIMING))),
    )
    assert.ok(await noMic())
  }
  assert.deepEqual(errors, [])
  console.log(
    '✓ 本机通话实时预览、自然停句、插话“等一下”停播且不发给 Agent、静音释放输入、双向传译使用只读通道',
  )
} catch (error) {
  if (page) {
    console.error(errors)
    console.error(
      (
        await page
          .locator('main')
          .first()
          .innerText({ timeout: 500 })
          .catch(() => '')
      ).slice(0, 550),
    )
    await page.screenshot({ path: '.local/speech-error.png' }).catch(() => {})
  }
  throw error
} finally {
  await browser?.close()
  await app.locals.closeAgents()
  if (server) await server[Symbol.asyncDispose]()
  await close()
  await rm(root, { recursive: true, force: true })
}

// Optional test of real local recognition + system TTS in a muted tab. The
// Agent is a fixture, so this is not an end-to-end cloud latency estimate.
async function measureCallTime(page, btn, play, chat, count) {
  await page.evaluate(() => {
    const NativeAudio = window.Audio
    window.Audio = class extends NativeAudio {
      constructor(src) {
        super(src)
        this.muted = true
        this.addEventListener(
          'playing',
          () => {
            window.ttsPlaying = performance.now()
          },
          { once: true },
        )
      }
      pause() {
        // Resetting src immediately after pause() can discard the queued
        // "pause" event. Inspect the actual media state synchronously.
        const playing = !this.paused && !this.ended
        super.pause()
        if (playing && this.paused) window.ttsPaused = performance.now()
      }
    }
    const request = window.fetch
    window.fetch = async (...args) => {
      const result = await request(...args)
      const url = result.url
      if (url.includes('/api/voice/transcribe?') && !url.includes('partial=1'))
        window.finalASR = performance.now()
      return result
    }
  })
  const timings = { finalText: [], playback: [], stop: [] }
  const before = chat.length
  await btn('开始语音通话').click()
  await page.locator('.voice-orb.state-listening').waitFor()
  for (let i = 0; i < count; i++) {
    await page.waitForTimeout(600)
    const question = await play('story')
    await page.waitForFunction((end) => window.ttsPlaying > end, question.last, { timeout: 18000 })
    const [text, playing] = await page.evaluate(() => [window.finalASR, window.ttsPlaying])
    const interrupt = await play('pause')
    if (process.env.SOULSTACK_CALL_PROFILE === '1')
      console.log(
        await page.evaluate(
          (end) =>
            performance
              .getEntriesByType('resource')
              .filter(
                (x) => x.startTime >= end && x.responseEnd <= window.ttsPlaying && x.name.includes('/api/'),
              )
              .map((x) => [new URL(x.name).pathname, Math.round(x.startTime - end), Math.round(x.duration)]),
          question.last,
        ),
      )
    await page.waitForFunction((start) => window.ttsPaused > start, interrupt.first, { timeout: 4500 })
    const paused = await page.evaluate(() => window.ttsPaused)
    await page.getByText(/已暂停播报/).waitFor({ timeout: 4500 })
    assert.equal(chat.length, before + i + 1)
    assert.ok(text > question.last && text <= playing)
    timings.finalText.push(Math.round(text - question.last))
    timings.playback.push(Math.round(playing - question.last))
    timings.stop.push(Math.round(paused - interrupt.first))
    console.log('通话耗时 ms', i + 1, timings.finalText.at(-1), timings.playback.at(-1), timings.stop.at(-1))
  }
  await btn('挂断').click()
  for (const [name, ms] of Object.entries(timings)) {
    const sorted = ms.toSorted((a, b) => a - b)
    const p = (q) => sorted[Math.ceil(q * sorted.length) - 1]
    console.log('本机计时（模拟 Agent）', name, { n: ms.length, p50: p(0.5), p95: p(0.95) })
  }
}
