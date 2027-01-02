// A two-character tone check on real speech, separately from conversational
// CER. The scorer alone receives reference material and target positions.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { mediaTools } from '../server/media/tools.mjs'
import { speechDir, speechStatus } from '../server/speech-models.mjs'
import { precisionDir } from '../server/speech-precision-pack.mjs'
import { createSpeechWorker } from '../server/speech-runtime.mjs'
import { pcmFrames, replayCaptions } from './evaluate-captions.mjs'
import { readingResult } from './meeting-name-probes.mjs'
import { alignedPair, scoreCharacters } from './evaluate-meeting.mjs'

const sets = {
  clean: '52c3714bbce9ea2ee9fdfb2fe1a4bdebed1f5b1f6442805fe89615a93756d7d9',
  5: '088b452e213ad47de7797f7d36a46a60d6b1cc4cab041e52c6759798507d070a',
}

const additional = {
  names: 'f2ba2e32aae6fc771d51600b360ef5711c3dbef6800d097a31499c2ac7c4d46d',
  levels: '1f0327f0206636969fc2a2e2f4e1c029b340245b01f9b2c498c1a1f26b39a926',
}

async function prepare(root, dir, paired, mode) {
  const runtime = precisionDir(speechDir())
  const { stdout } = await promisify(execFile)(join(runtime, 'python/bin/python3.13'), [
    '-I',
    '-B',
    '-S',
    fileURLToPath(new URL('./meeting-readings.py', import.meta.url)),
    runtime,
    root,
    dir,
    ...(mode || paired ? [mode || paired] : []),
  ])
  const rows = JSON.parse(stdout)
  for (const [name, expected] of Object.entries(mode ? { [mode]: additional[mode] } : sets)) {
    const hash = createHash('sha256')
    for (const { key, phrase } of rows) {
      hash.update(key + ' ' + phrase + '\n')
      hash.update(await readFile(join(dir, name + '-' + key + '.wav')))
    }
    if (hash.digest('hex') !== expected) throw Error('录音和标注与固定样本不符，请核对数据版本。')
  }
  return rows
}

function measure() {
  const summary = { pairs: 0, correct: 0, exact: 0, referenceChars: 0, errors: 0, numericWarnings: 0 }
  return {
    summary,
    record({ phrase, start }, { segments }) {
      const text = segments.map((t) => t.text).join('')
      const { errors, referenceChars } = scoreCharacters(phrase, text)
      summary.pairs++
      summary.referenceChars += referenceChars
      summary.errors += errors
      summary.exact += Number(!errors)
      summary.correct += Number(alignedPair(phrase, text, start))
      summary.numericWarnings += Number(
        segments.some((t) => /数字|数量|时间|编号/u.test(t.reviewReason || '')),
      )
    },
  }
}

function extraMeasure(mode) {
  const summary = { clips: 0, referenceChars: 0, errors: 0, empty: 0 }
  return {
    summary,
    record(row, data) {
      const text = data.segments.map((r) => r.text).join('')
      const { errors, referenceChars } = scoreCharacters(row.phrase, text)
      summary.clips++
      summary.referenceChars += referenceChars
      summary.errors += errors
      if (mode === 'names') {
        for (const [key, count] of Object.entries(readingResult(row, data)))
          summary[key] = (summary[key] || 0) + count
      } else summary.empty += Number(!text.trim())
    },
  }
}

const [source, ...args] = process.argv.slice(2)
const modes = args.filter((arg) => arg !== '--verify')
const mode = modes[0]?.startsWith('--names') ? 'names' : modes[0] === '--levels' ? 'levels' : ''
if (
  !source || modes.length > 1 || new Set(args).size !== args.length ||
  (args.includes('--verify') && modes.length && !mode) ||
  modes.some((s) => !['--clean', '--noisy', '--duplex', '--names', '--names-plain', '--levels'].includes(s))
)
  throw Error('用法 npm run speech:readings -- data_aishell [--clean|--noisy|--duplex|--names|--names-plain|--levels] [--verify]')
const [status, { ffmpegDir }] = await Promise.all([speechStatus(), mediaTools()])
if (!status.ready || !status.precision || !ffmpegDir) throw Error('需要本机高精度包和 FFmpeg。')
const dir = await mkdtemp(join(tmpdir(), 'soulstack-readings-'))
const paired = args.includes('--duplex')
let keep = false
const worker = paired || args.includes('--verify') ? null : createSpeechWorker()
try {
  const clips = paired ? join(dir, 'clips') : dir
  if (paired) await mkdir(clips)
  const rows = await prepare(resolve(source), clips, paired ? dir : null, mode)
  if (paired) {
    const hash = createHash('sha256')
    for (const stem of ['duplex', 'fold', 'kitchen', 'drift', 'quietmix', 'quietdry']) {
      hash.update(await readFile(join(dir, stem + '.wav')))
      hash.update(await readFile(join(dir, stem + '.TextGrid')))
    }
    if (hash.digest('hex') !== '9a5215ae32a72bc3ca3acaff1578b86996ccccec3962cd00127ede59b64bf0d6')
      throw Error('双路样本校验失败。')
    await rm(clips, { recursive: true, force: true })
    keep = true
    console.log(dir)
  } else if (!worker) console.log(JSON.stringify({ verified: rows.length * (mode ? 1 : 2) }))
  else {
    const ffmpeg = join(ffmpegDir, 'ffmpeg')
    const options = {
      language: 'zh-en',
      speakers: 1,
      terms: '',
      review: status.review,
      precision: true,
      events: status.events,
      fireRed: status.fireRed,
    }
    for (const set of mode ? [mode] : ['clean', '5']) {
      if ((args.includes('--clean') && set !== 'clean') || (args.includes('--noisy') && set === 'clean'))
        continue
      const live = mode ? extraMeasure(mode) : measure(),
        saved = mode ? extraMeasure(mode) : measure()
      for (const row of rows) {
        const input = join(dir, set + '-' + row.key + '.wav')
        const settings = args.includes('--names') ? { ...options, terms: row.terms.join('\n') } : options
        live.record(row, await replayCaptions(pcmFrames(input, ffmpeg), worker, settings))
        saved.record(row, await worker.run({ input, ffmpeg, options: settings }))
      }
      console.log(JSON.stringify({
        set: args.includes('--names-plain') ? 'names-plain' : set,
        engine: status.engine,
        live: live.summary,
        saved: saved.summary,
      }))
    }
  }
} finally {
  worker?.close()
  if (!keep) await rm(dir, { recursive: true, force: true })
}
