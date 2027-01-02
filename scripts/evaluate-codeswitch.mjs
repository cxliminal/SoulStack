// Batch evaluation of the public ASCEND mixed subset. Neither reference
// text nor a list of expected spellings ever enters the recognition worker.
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { mediaTools } from '../server/media/tools.mjs'
import { speechStatus } from '../server/speech-models.mjs'
import { createSpeechWorker } from '../server/speech-runtime.mjs'
import { pcmFrames, replayCaptions } from './evaluate-captions.mjs'
import { orderedTexts, scoreCodeSwitch, referenceTurns } from './evaluate-meeting.mjs'

function summarize(rows) {
  const sum = {}
  for (const score of rows)
    for (const [name, value] of Object.entries(score)) sum[name] = (sum[name] || 0) + value
  const percent = (e, n) => (n ? +((100 * e) / n).toFixed(2) : null)
  return {
    ...sum,
    cer: percent(sum.errors, sum.referenceChars),
    mer: percent(sum.edits, sum.tokens),
    hanCer: percent(sum.hanEdits, sum.han),
    wer: percent(sum.englishEdits, sum.english),
  }
}

const args = process.argv.slice(2)
const labelled = args.includes('--labelled')
const [source, mode, ...extra] = args.filter((a) => a !== '--labelled')
if (!source || (mode && mode !== '--verify') || extra.length)
  throw Error('用法为 npm run speech:codeswitch -- ./test-00000-of-00001.parquet [--labelled] [--verify]')

const temp = await mkdtemp(join(tmpdir(), 'soulstack-codeswitch-'))
let worker
try {
  const script = fileURLToPath(new URL('./meeting-codeswitch.py', import.meta.url))
  const { stdout } = await promisify(execFile)(process.env.PYTHON || 'python3', [
    '-B',
    script,
    resolve(source),
    temp,
    ...(labelled ? ['--labelled'] : []),
  ])
  const { clips, ...summary } = JSON.parse(stdout)
  const stats = { live: [], saved: [] }
  let options, ffmpeg
  if (mode !== '--verify') {
    const [status, { ffmpegDir }] = await Promise.all([speechStatus(), mediaTools()])
    if (!status.ready || !ffmpegDir) throw Error('需要本机语音模型和 FFmpeg。')
    options = {
      language: 'zh-en',
      speakers: 0,
      terms: '',
      review: status.review,
      precision: status.precision,
      events: status.events,
      fireRed: status.fireRed,
    }
    summary.engine = status.engine
    ffmpeg = join(ffmpegDir, 'ffmpeg')
    worker = createSpeechWorker()
  }
  let count = 0
  for (const key of clips) {
    const input = join(temp, key + '.wav')
    const grid = await readFile(join(temp, key + '.TextGrid'), 'utf8')
    const turns = referenceTurns(grid)
    if (labelled && turns.some((r) => /\[unk\]/i.test(r.text))) throw Error('标注完整组中出现未确认内容。')
    count += turns.length
    if (!worker) continue
    const live = await replayCaptions(pcmFrames(input, ffmpeg), worker, options)
    const saved = await worker.run({ input, ffmpeg, options })
    stats.live.push(scoreCodeSwitch(...orderedTexts(live, grid, ' ')))
    stats.saved.push(scoreCodeSwitch(...orderedTexts(saved, grid, ' ')))
  }
  if (!count || count !== summary.utterances || count !== summary.unique) throw Error('转写标注数量不符。')
  if (worker) {
    summary.live = summarize(stats.live)
    summary.saved = summarize(stats.saved)
  }
  console.log(JSON.stringify({ ...summary, files: clips.length }))
} finally {
  worker?.close()
  await rm(temp, { force: true, recursive: true })
}
