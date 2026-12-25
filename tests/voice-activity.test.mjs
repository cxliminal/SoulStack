import { speechInput, speechOutput } from '../client/voice-session.mjs'
import { parseSayVoices } from '../server/voice.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { runInNewContext } from 'node:vm'
import {
  VoiceActivity,
  shouldInterrupt,
  turnSilence,
  voiceDirective,
  joinPcm,
} from '../shared/voice-activity.mjs'
import {
  readText,
  localChapters,
  meetingText,
  meetingDocument,
  talkStats,
  subtitles,
} from '../shared/meeting-reading.mjs'
import { upcomingMeetings } from '../shared/meeting-reminders.mjs'
import { recordingCut } from '../shared/speech.mjs'
import { validateWav } from '../server/voice.mjs'
import { encodeWav16k } from '../shared/voice.mjs'

test('工作线程降混、44.1/48 kHz 分数重采样和 20 ms 音频时钟', async () => {
  const script = await readFile(new URL('../public/pcm-worklet.js', import.meta.url), 'utf8')
  for (const sampleRate of [44100, 48000, 96000]) {
    const frames = []
    let processor
    runInNewContext(script, {
      sampleRate,
      AudioWorkletProcessor: class {
        port = { postMessage: (data) => frames.push(data) }
      },
      registerProcessor: (name, Type) => {
        assert.equal(name, 'soulstack-pcm')
        processor = new Type()
      },
    })
    for (let start = 0; start < sampleRate; start += 128) {
      const frame = new Float32Array(Math.min(128, sampleRate - start)).fill(0.5)
      processor.process([[frame, new Float32Array(frame.length)]])
    }
    assert.equal(frames.length, 50)
    assert.ok(
      frames.every(
        (f) => f.pcm.length === 320 && Math.abs(f.rms - 0.25) < 0.00001 && f.pcm.every((v) => v === 8192),
      ),
    )
  }
})

test('按声音而非界面时间判停，保留句首与短停顿，稳定底噪不会使句子挂起', () => {
  for (const [ambient, voice] of [
    [0, 0.00097],
    [0.01, 0.045],
  ]) {
    const gate = new VoiceActivity()
    const events = []
    const push = (rms, n) => {
      for (let i = 0; i < n; i++) {
        const event = gate.push(
          { pcm: new Int16Array(320).fill(Math.round(rms * 32767)), rms: rms * (1 + Math.sin(i) * 0.04) },
          { silence: 800 },
        )
        if (event) events.push(event)
      }
    }
    push(ambient, 30)
    assert.equal(events.filter((e) => e.event === 'final').length, 0)
    for (let i = 0; i < 4; i++) {
      push(voice, 6)
      push(voice * 0.46, 4)
    }
    push(ambient, 14)
    assert.equal(events.at(-1)?.event, 'partial')
    gate.partial = '然后'
    push(ambient, 30)
    assert.equal(events.filter((e) => e.event === 'final').length, 0)
    push(voice, 9)
    gate.partial = '可以了吗？'
    push(ambient, 42)
    const finals = events.filter((e) => e.event === 'final')
    assert.equal(finals.length, 1)
    assert.equal(finals[0].duration, finals[0].samples.length / 16)
    assert.ok(finals[0].duration > 2000)
    assert.equal(finals[0].expired, false)
    assert.ok(finals[0].quiet < 800)
    assert.equal(gate.active, false)
  }
  assert.deepEqual([...joinPcm([Int16Array.of(1, 2), Int16Array.of(3, 4)], 3)], [2, 3, 4])
})

test('插话需有新内容，忽略嗯声和扬声器回放，普通语句不会匹配本机命令', () => {
  assert.ok(shouldInterrupt('等一下！', '明天上午开会。'))
  assert.ok(!shouldInterrupt('嗯……'))
  assert.ok(!shouldInterrupt('明天上午开会', '明天上午开会。'))
  assert.ok(!shouldInterrupt('明天上午开会请王老师负责整理会议纪要', '明天上午开会请汪老师负责整理会议纪要'))
  assert.equal(voiceDirective('请等一下。'), 'hold')
  assert.equal(voiceDirective('请说慢一点'), 'slower')
  assert.equal(voiceDirective('请继续说'), 'continue')
  assert.equal(voiceDirective('请记一下，等一下开会。'), '')
  assert.equal(voiceDirective('同意'), '')
  assert.ok(turnSilence('因为') > turnSilence('明天下午'))
  assert.ok(turnSilence('好吗？') < turnSilence('明天下午'))
  assert.ok(turnSilence('讲完了。') < turnSilence('明天下午'))
  assert.ok(turnSilence('等一下') < turnSilence('明天下午'))
  assert.ok(turnSilence('因为。') > turnSilence('明天下午'))
  assert.ok(turnSilence('等一下。') < turnSilence('请记录明天的会议。'))
  assert.ok(turnSilence('让我想想。') > 2000)
  const gate = new VoiceActivity()
  const previewAt = []
  for (let t = -600; t < 580; t += 20) {
    const rms = t < 0 ? 0 : 0.12 + 0.05 * Math.sin(t)
    const frame = gate.push({ pcm: new Int16Array(320), rms }, { interrupt: true })
    if (frame?.event === 'partial') previewAt.push(t + 20)
  }
  assert.ok(previewAt.length >= 2 && previewAt[1] <= 500)
})

test('WAV 跳过奇数字节元数据和尾部自定义块，只传递 PCM 帧', () => {
  const pcm = Int16Array.from({ length: 16000 }, (_, i) => i - 8000)
  const wav = Buffer.from(encodeWav16k(pcm))
  const junk = Buffer.from('4a554e4b0300000061626300', 'hex')
  const extra = Buffer.concat([wav.subarray(0, 36), junk, wav.subarray(36), junk])
  extra.writeUint32LE(extra.length - 8, 4)
  const { data, durationSec } = validateWav(extra, true)
  assert.equal(durationSec, 1)
  assert.deepEqual(data, Buffer.from(pcm.buffer))
})

test('同一段文字可按识别原稿、核对稿或精简稿阅读，章节和字幕时间来自录音', () => {
  const a = {
    id: 'a',
    speakerId: 'p1',
    speakerName: '李老师',
    startMs: 125,
    endMs: 4200,
    text: '嗯，结果是 10.5。',
    originalText: '唔，结果是 10.5。',
  }
  const b = { id: 'b', speakerId: 'p2', speakerName: '小陈', startMs: 5200, endMs: 7350, text: '今天完成。' }
  const detail = {
    meeting: {
      title: '周会',
      notes: '例行',
      durationSeconds: 10,
      markers: [{ time: 5000, text: '交付时间' }],
    },
    segments: [a, b],
    speakers: [{ id: 'p1' }, { id: 'p2' }, { id: 'p3' }],
  }
  assert.equal(readText(a, 'clean'), '结果是 10.5。')
  assert.equal(readText(a, 'original'), a.originalText)
  assert.equal(readText(a), '嗯，结果是 10.5。')
  assert.deepEqual(
    talkStats(detail).map((s) => s.id),
    ['p1', 'p2'],
  )
  assert.equal(localChapters(detail)[1].title, '交付时间')
  const rows = meetingText(meetingDocument(detail, { scope: 'summary' }), true)
  assert.match(rows, /交付时间/)
  assert.doesNotMatch(rows, /今天完成/)
  const srt = subtitles([a, b])
  assert.match(srt, /00:00:00,125 --> 00:00:04,200\n李老师：嗯/)
  assert.match(
    subtitles([a, b], { mode: 'original', vtt: true, speakers: false }),
    /^WEBVTT\n\n1\n00:00:00.125 --> 00:00:04.200\n唔/,
  )
})

test('独立的录音提示只看有具体时间的未结束会议，优先用预约时段', () => {
  const now = Date.parse('2026-12-23T12:00:00+08:00')
  const task = {
    id: 't',
    title: '项目周会',
    kind: 'task',
    status: 'active',
    planDate: '2026-12-23',
    planTime: '12:05',
  }
  const check = (patch = {}, extra = {}) =>
    upcomingMeetings({ records: [{ ...task, ...patch }], ...extra }, now)
  assert.equal(check().length, 1)
  for (const change of [
    { title: '整理文档' },
    { status: 'completed' },
    { deletedAt: 'today' },
    { planTime: null },
    { autoRemind: false },
    { planTime: '12:06' },
  ])
    assert.equal(check(change).length, 0)
  assert.equal(check({}, { meetings: [{ taskId: 't' }] }).length, 0)
  assert.equal(check({}, { timeBlocks: [{ taskId: 't', start: '11:50', end: '11:59' }] }).length, 0)
  assert.equal(
    check({ planTime: null }, { timeBlocks: [{ taskId: 't', start: '11:57', end: '12:30' }] })[0].started,
    true,
  )
})

test('分段优先选句间空白，满是语音时选尾部最低能量处', () => {
  const rate = 1000
  const signal = new Float32Array(180 * rate).fill(0.18)
  const gap = recordingCut(
    signal,
    [
      { start: 0, end: 160 },
      { start: 161, end: 180 },
    ],
    rate,
  )
  assert.ok(gap > 160000 && gap < 161000)
  signal.fill(0.0001, 164000, 164240)
  const quiet = recordingCut(signal, [{ start: 0, end: 180 }], rate)
  assert.ok(quiet >= 164000 && quiet <= 164240)
})

test('双向传译允许输入语言来回切换，播报跟随本轮方向，陪练限定目标语', () => {
  const voices = parseSayVoices(
    'Kyoko ja_JP # はい\nTingting zh_CN # 你好\nYuna ko_KR # 안녕\nSinji zh_HK # 你好\nSamantha en_US # Hello',
  )
  const config = {
    sttEngine: 'local',
    ttsEngine: 'macos',
    language: 'en-US',
    ttsVoice: 'Tingting',
    ttsRate: 180,
  }
  for (const [target, lang, chosen] of [
    ['日语', 'ja', 'Kyoko'],
    ['韩语', 'ko', 'Yuna'],
    ['英语', 'en', 'Samantha'],
    ['粤语', 'yue', 'Sinji'],
  ]) {
    assert.equal(speechInput(config, { scene: 'interpret', target }), 'zh-en')
    assert.equal(speechInput(config, { scene: 'practice', target }), lang)
    assert.equal(speechOutput(config, 'interpret', target, 'toMandarin', voices).voice, 'Tingting')
    assert.equal(speechOutput(config, 'interpret', target, 'toTarget', voices).voice, chosen)
  }
  assert.equal(speechOutput(config, 'practice', '日语', undefined, []).engine, 'browser')
})
