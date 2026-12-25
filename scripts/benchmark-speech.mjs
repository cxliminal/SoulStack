// Repeatable local signal checks. This is a synthetic regression set and
// cannot estimate real-world recognition or speaker diarization error rates.
import { execFileSync } from 'node:child_process'
import { mkdtempDisposableSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mediaTools } from '../server/media/tools.mjs'
import { speechStatus } from '../server/speech-models.mjs'
import { createSpeechWorker, transcribeLocal } from '../server/speech-runtime.mjs'
import { encodeWav16k } from '../shared/voice.mjs'
import { VoiceActivity } from '../shared/voice-activity.mjs'

if (!(await speechStatus()).ready) throw Error('请先运行 npm run speech:setup')
const { ffmpegDir } = await mediaTools()
if (!ffmpegDir) throw Error('请先安装 FFmpeg')
const ffmpeg = join(ffmpegDir, 'ffmpeg')
using workspace = mkdtempDisposableSync(join(tmpdir(), 'soulstack-speech-'))
const worker = createSpeechWorker()

function generate(voice, text) {
  const path = join(workspace.path, voice + '.aiff')
  execFileSync('/usr/bin/say', ['-v', voice, '-o', path, text])
  const bytes = execFileSync(ffmpeg, [
    '-v',
    'error',
    '-i',
    path,
    '-af',
    'adelay=350:all=1,apad=pad_dur=2',
    '-ac',
    '1',
    '-ar',
    '16000',
    '-f',
    's16le',
    'pipe:1',
  ])
  return new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2)
}
function rms(data) {
  return Math.sqrt(data.reduce((sum, n) => sum + n * n, 0) / data.length)
}
function perturb(pcm, level, snr) {
  let seed = 932
  function noise() {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return (seed / 2 ** 32 - 0.5) * Math.sqrt(12)
  }
  const scale = rms(pcm) / 10 ** (snr / 20)
  return Int16Array.from(pcm, (n) =>
    Math.round(Math.max(-32768, Math.min(32767, (n + noise() * scale) * 10 ** (level / 20)))),
  )
}
function framesOf(pcm) {
  const gate = new VoiceActivity(),
    frames = []
  for (let i = 0; i < pcm.length; i += 320) {
    const chunk = pcm.subarray(i, i + 320)
    const result = gate.push({ pcm: chunk, rms: rms(chunk) / 32768 }, { preview: false })
    if (result?.event === 'final') frames.push(result)
  }
  return frames
}
function normalize(text) {
  return text
    .toLowerCase()
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}]/gu, '')
}
function distance(ref, hyp) {
  let a = Array.from({ length: hyp.length + 1 }, (_, i) => i)
  for (let i = 0; i < ref.length; i++) {
    const b = [i + 1]
    for (let j = 0; j < hyp.length; j++)
      b[j + 1] = Math.min(b[j] + 1, a[j + 1] + 1, a[j] + Number(ref[i] !== hyp[j]))
    a = b
  }
  return a.at(-1)
}
// Check attribution at voiced instants with known sources. A mere count of
// speaker IDs would also pass if the model swapped people halfway through.
async function speakerTrial() {
  const { review } = await speechStatus()
  const duo = ['Tingting', 'Eddy (Chinese (China mainland))']
  const available = execFileSync('/usr/bin/say', ['-v', '?'], { encoding: 'utf8' })
  if (!available.includes(duo[1])) return console.log('双人测试跳过，系统未安装中文 Eddy。')
  const script = [
    [0, '今天先讨论新版的测试安排，大家有什么建议？'],
    [1, '周三可以开始内部测试，周四提交第一份报告。'],
    [1, '另外我想再问一下，这次谁来负责验收？'],
    [0, '这部分我来负责，请把报告直接发给我。'],
    [1, '好的，测试中有新的问题，我会及时通知大家。'],
    [0, '那我们下周一上午十点，再约时间复盘。'],
  ].map(([who, line]) => {
    const wave = generate(duo[who], line)
    let start = wave.findIndex((n) => Math.abs(n) > 140)
    let end = wave.findLastIndex((n) => Math.abs(n) > 140) + 1
    if (start === -1 || end <= start) throw Error('合成样本无有效声音')
    return { who, wave: wave.slice(Math.max(0, start - 200), end + 200) }
  })
  for (const [name, gap] of [
    ['清晰轮流', 0.48],
    ['连续抢话', -0.88],
  ]) {
    let time = 8000
    const spans = script.map(({ who, wave }) => {
      const start = time,
        end = start + wave.length
      time = end + Math.round(gap * 16000)
      return { who, wave, start, end }
    })
    const samples = new Int16Array(spans.at(-1).end + 16000)
    for (const { start, wave } of spans) wave.forEach((n, i) => (samples[start + i] += n * 0.48))
    const input = join(workspace.path, 'duo.wav')
    writeFileSync(input, Buffer.from(encodeWav16k(samples)))
    const { segments } = await worker.run({ input, ffmpeg, options: { speakers: 0, language: 'zh', review } })
    const midpoints = spans.map(({ start, end }) => {
      const mid = (start + end) / 32
      return segments.find((x) => x.startMs <= mid && x.endMs >= mid)?.speaker ?? -1
    })
    const found = Array.from(new Set(midpoints.filter((n) => n >= 0)))
    let correct = 0
    for (const a of [...found, null]) {
      for (const b of [...found, null]) {
        if (a === b) continue
        correct = Math.max(correct, spans.filter(({ who }, i) => [a, b][who] === midpoints[i]).length)
      }
    }
    const compared = segments.filter((x) => x.reviewReason)
    console.log(
      '双人' + name,
      '正确归组中点',
      correct + '/' + spans.length,
      '分组顺序',
      midpoints.join(','),
      '提示核对',
      compared.length + '/' + segments.length,
      '数字复核',
      review ? segments.filter((s) => s.alternativeText).length + '处差异' : '未安装',
    )
    if (process.env.SPEECH_BENCH_VERBOSE)
      console.log(
        segments.map((x) => [x.speaker, x.startMs, x.endMs, x.text, x.alternativeText, x.reviewReason]),
      )
  }
}
const examples = [
  [
    'Tingting',
    '明天下午三点提醒我参加项目会议，请王老师负责整理会议纪要。',
    '明天下午3点提醒我参加项目会议，请王老师负责整理会议纪要。',
  ],
  ['Tingting', '开发组星期五之前交付新版，测试组下周一反馈结果。'],
  ['Tingting', '等一下。'],
  ['Samantha', 'Please send the project report to the team before lunch.'],
].map(([voice, text, expected = text]) => ({ pcm: generate(voice, text), ref: normalize(expected) }))

try {
  const sample = async (pcm) =>
    (await transcribeLocal(worker, { buffer: Buffer.from(encodeWav16k(pcm)), language: 'zh-CN' })).text
  for (const [mode, level, snr] of [
    ['原始', 0, Infinity],
    ['低音量', -36, Infinity],
    ['噪声', 0, 12],
  ]) {
    let length = 0,
      miss = 0,
      callMiss = 0
    const start = Date.now()
    for (const { pcm, ref } of examples) {
      const data = perturb(pcm, level, snr)
      const text = await sample(data)
      const frames = framesOf(data)
      const spoken = (await Promise.all(frames.map((f) => sample(f.samples)))).join('')
      length += ref.length
      miss += distance(ref, normalize(text))
      callMiss += distance(ref, normalize(spoken))
      console.log(mode, text, spoken === text ? '✓' : '通话 ' + (spoken || '未触发'))
    }
    console.log(
      mode,
      '参考字符',
      length,
      '整段差异',
      miss,
      '通话差异',
      callMiss,
      '耗时',
      Date.now() - start,
      'ms',
    )
  }
  const quiet = perturb(examples[0].pcm, -36, Infinity)
  const input = join(workspace.path, 'quiet.wav')
  writeFileSync(input, Buffer.from(encodeWav16k(quiet)))
  const result = await worker.run({ input, ffmpeg, options: { speakers: 0, language: 'zh-en' } })
  console.log(
    '低音量会议',
    result.segments.map((s) => [s.text, s.speaker, s.reviewReason]),
  )
  const signal = examples[0].pcm
  const noise = perturb(signal, 0, 12)
  for (let i = 0; i < noise.length; i++) noise[i] -= signal[i]
  console.log('纯噪声', (await sample(noise)) || '无误触发')
  await speakerTrial()
  if (process.argv[2]) {
    const d = await worker.run({
      input: process.argv[2],
      ffmpeg,
      options: { speakers: 0, language: 'zh-en' },
    })
    console.log(
      '多人录音',
      d.durationMs,
      'ms',
      d.segments.length,
      '段',
      new Set(d.segments.map((s) => s.speaker).filter((i) => i >= 0)).size,
      '组',
      d.segments.filter((s) => s.reviewReason).length,
      '段待核对',
    )
  }
} finally {
  worker.close()
}
