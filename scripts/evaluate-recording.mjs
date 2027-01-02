// Compare a local recording with a UTF-8 transcript without TextGrid, RTTM,
// workspace writes or printing speech. Only the explicit glossary is passed
// to recognition. The reference stays in the scoring process.
import { readFile, stat } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { parseArgs } from 'node:util'
import { mediaTools } from '../server/media/tools.mjs'
import { speechStatus } from '../server/speech-models.mjs'
import { createSpeechWorker } from '../server/speech-runtime.mjs'
import { vocabulary } from '../server/speech-reading.mjs'
import { pcmFrames, replayCaptions } from './evaluate-captions.mjs'
import { scoreWords } from './evaluate-aishell4.mjs'
import { characters, scoreCharacters } from './evaluate-meeting.mjs'

function termPattern(terms) {
  const words = vocabulary(terms)
  if (!words) return null
  const patterns = words
    .normalize('NFKC')
    .split('、')
    .sort((a, b) => b.length - a.length)
    .map((word) => {
      const left = /^[a-z0-9]/iu.test(word) ? '(?<![a-z0-9])' : ''
      const right = /[a-z0-9]$/iu.test(word) ? '(?![a-z0-9])' : ''
      return left + RegExp.escape(word) + right
    })
  return new RegExp(patterns.join('|'), 'giu')
}

export function recordingScore(reference, segments, terms = '') {
  const expected = reference.replace(/[\r\n]+/gu, '，')
  const actual = segments
    .toSorted((a, b) => a.startMs - b.startMs)
    .map((s) => s.text)
    .join('，')
  return {
    ...scoreCharacters(expected, actual),
    ...scoreWords(expected.toLowerCase(), actual.toLowerCase(), termPattern(terms)),
  }
}

// Count the supplied text independently of ASR output. A poor transcript
// or a long pause should never conceal a bad result. Fast speech, jargon
// and overlap can be legitimate, so keep the score and flag only extremes.
export function referenceWarnings(reference, durationMs) {
  const letters = characters(reference)
  const seconds = Math.max(2, durationMs / 1000)
  if (
    letters.length > 32 * seconds ||
    letters.filter((c) => /\p{Script=Han}/u.test(c)).length > 13 * seconds
  ) {
    return ['参考稿相对于录音时长明显偏长，请先核对两者是否覆盖同一时间段。']
  }
  return []
}

class InputError extends Error {}
const usage = '用法 npm run --silent speech:recording -- 录音文件 参考稿.txt [--terms 词表.txt] [--pace]'

async function localFile(file, kind) {
  const info = await stat(file).catch(() => null)
  if (!info?.isFile()) throw new InputError('请检查本机' + kind + '文件。')
  return info
}

async function readText(file, kind) {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await readFile(file)).trim()
    if (!text.includes('\0') && characters(text).length) return text
  } catch {
    // Do not pass OS errors, file paths or untrusted text to the terminal.
  }
  throw new InputError('请为' + kind + '提供有文字的 UTF-8 纯文本文件。')
}

async function evaluate() {
  let args
  try {
    args = parseArgs({
      allowPositionals: true,
      options: { terms: { type: 'string' }, pace: { type: 'boolean' } },
    })
  } catch {
    throw new InputError(usage)
  }
  if (args.positionals.length !== 2 || args.values.terms === '') throw new InputError(usage)
  const [input, label] = args.positionals.map((f) => resolve(f))
  const { terms: glossary, pace = false } = args.values
  await localFile(input, '录音')
  const info = await localFile(label, '参考稿')
  const reference = await readText(label, '参考稿')
  if (
    /^(?:File type\s*=\s*"ooTextFile[^"]*"\s*Object class\s*=\s*"TextGrid"|WEBVTT\b|(?:\d+\s+)?(?:\d+:)?\d\d:\d\d[.,]\d{3}\s+-->)/u.test(
      reference,
    )
  ) {
    throw new InputError('请提供与录音同一时间段的纯文本参考稿，去除时间戳和标注格式。')
  }
  let terms = ''
  if (glossary) {
    const source = await localFile(glossary, '词表')
    if (source.dev === info.dev && source.ino === info.ino) throw new InputError('请勿把参考稿当作词表。')
    terms = await readText(glossary, '词表')
    if (terms === reference) throw new InputError('请勿把参考稿当作词表。')
    if (terms.length > 2400) throw new InputError('会议词表最多 2400 个字符。')
  }

  const [{ ffmpegDir }, status] = await Promise.all([mediaTools(), speechStatus()])
  if (!status.ready || !ffmpegDir) throw new InputError('请先安装本机识别模型和 FFmpeg。')
  const ffmpeg = join(ffmpegDir, 'ffmpeg')
  const { review, precision, events, fireRed } = status
  const options = { language: 'zh-en', speakers: 0, terms, review, precision, events, fireRed }
  const worker = createSpeechWorker()
  try {
    const captions = await replayCaptions(pcmFrames(input, ffmpeg), worker, options, pace)
    const began = performance.now()
    const final = await worker.run({
      input,
      ffmpeg,
      options: { ...options, speakerReview: status.speakerReview },
    })
    const elapsedMs = Math.round(performance.now() - began)
    return {
      engine: status.engine,
      durationMs: captions.durationMs,
      referenceWarnings: referenceWarnings(reference, captions.durationMs),
      live: { ...recordingScore(reference, captions.segments, terms), ...captions.metrics },
      saved: {
        ...recordingScore(reference, final.segments, terms),
        elapsedMs,
        recognition: final.recognition,
      },
    }
  } finally {
    worker.close()
  }
}

if (import.meta.main) {
  try {
    console.log(JSON.stringify(await evaluate(), null, 2))
  } catch (error) {
    console.error(error instanceof InputError ? error.message : '本机评测失败，请检查录音格式和本地模型。')
    process.exitCode = 1
  }
}
