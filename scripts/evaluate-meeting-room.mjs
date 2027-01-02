// Room tone is scored by the number of clips with any transcript. For
// actual speech, also report empty, correct and erroneous clips separately.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { mediaTools } from '../server/media/tools.mjs'
import { createSpeechWorker } from '../server/speech-runtime.mjs'
import { speechDir, speechStatus } from '../server/speech-models.mjs'
import { precisionDir } from '../server/speech-precision-pack.mjs'
import { pcmFrames, replayCaptions } from './evaluate-captions.mjs'
import { characters, scoreCharacters } from './evaluate-meeting.mjs'
import { probeTerms } from './evaluate-meeting-probes.mjs'

const exec = promisify(execFile)

export function roomCounts(rows) {
  const clips = rows.length
  const replies = rows.filter((r) => r.truth)
  if (!clips || (replies.length && replies.length !== clips)) throw Error('请分开测试环境声和短答。')
  const transcribed = rows.filter((r) => characters(r.text).length > 0).length
  if (!replies.length) return { clips, transcribed }
  const scores = replies.map((r) => scoreCharacters(r.truth, r.text))
  const exact = scores.filter((s) => s.errors === 0).length
  const errors = scores.reduce((s, r) => s + r.errors, 0)
  const referenceChars = scores.reduce((s, r) => s + r.referenceChars, 0)
  return {
    clips,
    transcribed,
    empty: clips - transcribed,
    exact,
    errors,
    referenceChars,
    cer: +((100 * errors) / referenceChars).toFixed(2),
  }
}

function summary(rows) {
  const groups = Object.entries(Object.groupBy(rows, (r) => r.group))
  return { ...roomCounts(rows), groups: Object.fromEntries(groups.map(([k, v]) => [k, roomCounts(v)])) }
}

async function field(src, dir, ffmpeg) {
  const list = JSON.parse(await readFile(new URL('../docs/meeting-field.json', import.meta.url)))
  if (new Set(list.map((r) => r.sha256)).size !== 100 || list.length !== 100)
    throw Error('环境声测试清单无效。')
  const items = []
  for (const { filename, group, sha256 } of list) {
    if (!/^\d+-\d+-[A-Z]-\d+\.wav$/.test(filename)) throw Error('请检查 ESC-10 文件名。')
    const source = join(src, filename)
    if (
      createHash('sha256')
        .update(await readFile(source))
        .digest('hex') !== sha256
    )
      throw Error('录音与环境声清单不符 ' + filename)
    const key = 'field' + String(items.length).padStart(2, '0')
    await exec(ffmpeg, [
      '-v',
      'error',
      '-nostdin',
      '-i',
      source,
      '-ac',
      '1',
      '-af',
      'adelay=450:all=1,apad=pad_dur=0.85',
      '-ar',
      '16000',
      join(dir, key + '.wav'),
    ])
    items.push({ key, group })
  }
  return items
}

async function evaluate() {
  const args = process.argv.slice(2)
  const fast = args.includes('--fast')
  const verify = args.includes('--verify')
  const [suite, src, extra] = args.filter((a) => !['--verify', '--fast'].includes(a))
  if (extra || !['noise', 'replies', 'field'].includes(suite) || !!src !== (suite === 'field'))
    throw Error(
      '用法 node scripts/evaluate-meeting-room.mjs noise|replies|field [ESC-50/audio] [--fast] [--verify]',
    )
  const [{ ffmpegDir }, status] = await Promise.all([mediaTools(), speechStatus()])
  if (!ffmpegDir || !status.ready) throw Error('需要可用的本机语音模型和 FFmpeg。')
  const ffmpeg = join(ffmpegDir, 'ffmpeg')
  const dir = await mkdtemp(join(tmpdir(), 'soulstack-room-'))
  const worker = verify ? null : createSpeechWorker()
  try {
    let items
    if (suite === 'field') items = await field(src, dir, ffmpeg)
    else {
      if (!status.precision) throw Error('生成录音需要本机高精度包中的 Python 环境。')
      const root = precisionDir(speechDir())
      const script = fileURLToPath(new URL('./meeting-room.py', import.meta.url))
      const { stdout } = await exec(join(root, 'python/bin/python3.13'), [
        '-I',
        '-B',
        '-S',
        script,
        root,
        dir,
        ffmpeg,
        suite,
      ])
      items = JSON.parse(stdout)
    }
    if (verify) return console.log(JSON.stringify({ suite, verified: items.length }))
    const options = {
      language: 'zh-en',
      speakers: 0,
      terms: suite === 'noise' && !fast ? probeTerms : '',
      review: status.review && !fast,
      precision: status.precision && !fast,
      events: status.events,
      fireRed: status.fireRed && !fast,
    }
    const live = [],
      saved = []
    for (const { key, group, truth } of items) {
      const input = join(dir, key + '.wav')
      const score = ({ segments }) => ({ group, truth, text: segments.map((s) => s.text).join(' ') })
      live.push(score(await replayCaptions(pcmFrames(input, ffmpeg), worker, options)))
      saved.push(score(await worker.run({ input, ffmpeg, options })))
    }
    console.log(JSON.stringify({ suite, fast, options, live: summary(live), saved: summary(saved) }, null, 2))
  } finally {
    worker?.close()
    await rm(dir, { recursive: true, force: true })
  }
}

if (import.meta.main) await evaluate()
