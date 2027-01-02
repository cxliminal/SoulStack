// Local QA for a single, human-annotated meeting. Does not read or write
// the user's workspace, save transcripts, or call an Agent. See docs/voice-meetings.md.
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { mediaTools } from '../server/media/tools.mjs'
import { speechStatus } from '../server/speech-models.mjs'
import { createSpeechWorker } from '../server/speech-runtime.mjs'

const percent = (n, total) => +((100 * n) / total).toFixed(2)

// One-to-one assignment with unused clusters allowed on both sides.
function bestAssignment(matrix, size) {
  if (size > 16) throw Error('评测最多支持 16 位参考说话人')
  let matches = new Map([[0, 0]])
  for (const row of matrix) {
    const next = new Map(matches)
    for (const [used, total] of matches) {
      for (const [i, weight] of row.entries()) {
        const bit = 1 << i
        if (!weight || used & bit) continue
        const key = used | bit
        next.set(key, Math.max(next.get(key) || 0, total + weight))
      }
    }
    matches = next
  }
  return Math.max(...matches.values())
}

function speakerLabels(rttm) {
  const sources = new Set(),
    values = []
  for (const line of rttm.trim().split(/\r?\n/)) {
    const [type, file, channel, start, length, , , speaker] = line.trim().split(/\s+/)
    if (type !== 'SPEAKER') continue
    if (!speaker || !(+length > 0) || !Number.isFinite(+start)) throw Error('RTTM 格式不正确')
    sources.add(file + '/' + channel)
    values.push({ start: +start, end: +start + +length, speaker })
  }
  if (sources.size !== 1) throw Error('请提供单个音频的 RTTM 参考标注')
  return values
}

// Every anonymous speaker is matched at most once across the recording.
// Start with all deletions and insertions. Each pairing saves exactly
// |reference| + |hypothesis| - distance. Unpaired tracks keep their full
// cost. All unassigned rows form one anonymous hypothesis track.
export function scoreSpeakerText({ durationMs, segments }, grid, rttm) {
  const times = speakerLabels(rttm).map(({ start, end, speaker }) => ({
    start: start * 1000,
    end: Math.min(durationMs, end * 1000),
    speaker,
  }))
  const groups = (rows) => {
    const tracks = new Map()
    for (const row of rows.toSorted((a, b) => a.startMs - b.startMs)) {
      if (row.startMs >= durationMs) continue
      const chars = characters(row.text)
      if (!chars.length) continue
      const id = row.speaker ?? -1
      const track = tracks.get(id) || []
      for (const ch of chars) track.push(ch)
      tracks.set(id, track)
    }
    return [...tracks.values()]
  }
  const turns = referenceTurns(grid)
  for (const turn of turns) {
    if (turn.startMs >= durationMs || !characters(turn.text).length) continue
    const end = Math.min(durationMs, turn.endMs)
    // A cropped TextGrid can omit the original speaker tier. Only use
    // exact RTTM endpoints to within a millisecond of rounding. Never
    // guess from speaker order, predicted words or partial overlaps.
    const matches = new Set(
      times
        .filter((t) => Math.abs(t.start - turn.startMs) <= 1 && Math.abs(t.end - end) <= 1)
        .map((t) => t.speaker),
    )
    if (matches.size !== 1) return null
    turn.speaker = matches.values().next().value
  }
  const gold = groups(turns)
  const heard = groups(segments)
  const count = (tracks) => tracks.reduce((n, track) => n + track.length, 0)
  const n = count(gold)
  if (!n) return null
  const savings = heard.map((a) => gold.map((b) => a.length + b.length - distance(a, b)))
  const errors = n + count(heard) - bestAssignment(savings, gold.length)
  return { speakerTextErrors: errors, cpCER: percent(errors, n) }
}

// No boundary collar. Count all active speakers, including simultaneous
// ones. Unknown hypothesis labels count as missed coverage in speech.
export function scoreSpeakers({ durationMs, segments }, rttm) {
  const duration = durationMs / 1000
  const references = new Set(),
    predictions = new Set(),
    points = new Map()
  function add(ids, group, start, end, id) {
    if (start >= duration || end <= 0 || end <= start) return
    ids.add(id)
    for (const [at, delta] of [
      [Math.max(start, 0), 1],
      [Math.min(end, duration), -1],
    ]) {
      if (!points.has(at)) points.set(at, [])
      points.get(at).push({ group, id, delta })
    }
  }
  for (const { start, end, speaker } of speakerLabels(rttm)) add(references, 'ref', start, end, speaker)
  if (!references.size) throw Error('请提供单个音频的 RTTM 参考标注')
  for (const part of segments) {
    if (part.speaker >= 0) add(predictions, 'hyp', part.startMs / 1000, part.endMs / 1000, part.speaker)
  }
  const index = new Map([...references].map((id, i) => [id, i]))
  const matrix = new Map([...predictions].map((id) => [id, new Float64Array(references.size)]))
  const active = { ref: new Map(), hyp: new Map() }
  let last = 0,
    speech = 0,
    overlap = 0,
    missed = 0,
    extra = 0
  for (const at of [...points.keys()].sort((a, b) => a - b)) {
    const dt = at - last
    const { ref, hyp } = active
    speech += ref.size * dt
    if (ref.size > 1) overlap += dt
    missed += Math.max(0, ref.size - hyp.size) * dt
    extra += Math.max(0, hyp.size - ref.size) * dt
    for (const id of hyp.keys()) {
      for (const r of ref.keys()) matrix.get(id)[index.get(r)] += dt
    }
    for (const { group, id, delta } of points.get(at)) {
      const n = (active[group].get(id) || 0) + delta
      if (n) active[group].set(id, n)
      else active[group].delete(id)
    }
    last = at
  }
  const matched = bestAssignment(matrix.values(), references.size)
  return {
    referenceSpeakers: references.size,
    groups: predictions.size,
    referenceSeconds: +speech.toFixed(2),
    overlapSeconds: +overlap.toFixed(2),
    missedPercent: percent(missed, speech),
    extraPercent: percent(extra, speech),
    confusedPercent: percent(Math.max(0, speech - missed - matched), speech),
    der: percent(speech - matched + extra, speech),
  }
}

function distance(a, b) {
  const row = Uint32Array.from({ length: b.length + 1 }, (_, i) => i)
  for (const ch of a) {
    let diag = row[0]
    row[0]++
    for (let i = 1; i < row.length; i++) {
      const prev = row[i]
      row[i] = ch === b[i - 1] ? diag : 1 + Math.min(diag, prev, row[i - 1])
      diag = prev
    }
  }
  return row[b.length]
}

// In a Mandarin sentence, one misspelled English word can cost many
// characters. Count it once in a separate mixed-token score. Chinese-only
// and English-only projections are diagnostics, not additive partitions.
export function scoreCodeSwitch(label, recognized) {
  const tokens = (s) =>
    s
      .normalize('NFKC')
      .toLowerCase()
      .replace(/<[^>]*>/gu, '')
      .match(/[a-z]+(?:['’][a-z]+)*|[\p{L}\p{N}]/gu) || []
  const a = tokens(label)
  const b = tokens(recognized)
  const han = (s) => /^\p{Script=Han}$/u.test(s)
  const english = (s) => /^[a-z]/u.test(s)
  const { referenceChars, errors } = scoreCharacters(label, recognized)
  return {
    referenceChars,
    errors,
    tokens: a.length,
    edits: distance(a, b),
    english: a.filter(english).length,
    englishEdits: distance(a.filter(english), b.filter(english)),
    han: a.filter(han).length,
    hanEdits: distance(a.filter(han), b.filter(han)),
  }
}

export function referenceTurns(textGrid) {
  const format = /xmin\s*=\s*([\d.]+)\s+xmax\s*=\s*([\d.]+)\s+text\s*=\s*"([^\n]+?)"\s*$/gm
  return Array.from(textGrid.matchAll(format), (m) => ({
    startMs: Number(m[1]) * 1000, endMs: Number(m[2]) * 1000, text: m[3],
  }))
}

// Compare the interleaved text in onset order. This is not a per-speaker
// word error rate. A swapped simultaneous utterance still counts as edits.
export function orderedTexts({ durationMs, segments }, textGrid, separator = '') {
  const lines = referenceTurns(textGrid)
  const joinText = (rows) =>
    rows
      .filter((s) => s.startMs < durationMs)
      .sort((a, b) => a.startMs - b.startMs)
      .map((s) => s.text)
      .join(separator)
  return [joinText(lines), joinText(segments)]
}

export function scoreText(data, textGrid) {
  return scoreCharacters(...orderedTexts(data, textGrid))
}

export function characters(text) {
  return Array.from(
    text.normalize('NFKC').replace(/<[^>]*>/g, '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, ''),
  )
}

// Count the target only if the two adjacent characters can stay together
// in a minimum-cost alignment. An identical pair elsewhere doesn't suffice.
export function alignedPair(label, recognized, at) {
  if (!Number.isInteger(at) || at < 0 || at + 2 > label.length) return false
  const a = characters(label),
    b = characters(recognized)
  const i = characters(label.slice(0, at)).length
  if (i + 2 > a.length || characters(label.slice(at, at + 2)).length !== 2) return false
  const cost = distance(a, b)
  for (let j = 0; j + 1 < b.length; j++) {
    if (
      a[i] === b[j] &&
      a[i + 1] === b[j + 1] &&
      distance(a.slice(0, i), b.slice(0, j)) + distance(a.slice(i + 2), b.slice(j + 2)) === cost
    )
      return true
  }
  return false
}

export function scoreCharacters(label, recognized) {
  const reference = characters(label)
  if (!reference.length) throw Error('请提供带文字标注的长格式 TextGrid 文件')
  const result = characters(recognized)
  const errors = distance(reference, result)
  return { referenceChars: reference.length, errors, cer: percent(errors, reference.length) }
}

// Recall at a fixed deadline for each utterance. Previously displayed
// words can only match once at any snapshot. Ignore extra text here, but
// always report insertions in the separate completed-caption CER.
export function visibleByDeadline({ durationMs, changes, observedMs }, grid) {
  const turns = referenceTurns(grid)
    .filter((t) => t.startMs < durationMs && t.endMs > t.startMs)
    .sort((a, b) => a.startMs - b.startMs)
  const results = [0, 1000, 3000].map((delayMs) => ({ delayMs, matched: 0, reference: 0 }))
  const prefix = []
  for (const turn of turns) {
    const current = characters(turn.text)
    if (!current.length) continue
    const before = prefix.length
    prefix.push(...current)
    for (const metric of results) {
      const at = Math.min(turn.endMs, durationMs) + metric.delayMs
      if (at > observedMs) continue
      metric.reference += current.length
      const visible = characters(changes.findLast((s) => s.atMs <= at)?.text || '')
      if (!visible.length) continue
      const row = new Uint32Array(visible.length + 1)
      let earlier = 0
      for (let i = 0; i < prefix.length; i++) {
        if (i === before) earlier = row.at(-1)
        let diagonal = 0
        for (let j = 1; j < row.length; j++) {
          const old = row[j]
          row[j] = prefix[i] === visible[j - 1] ? diagonal + 1 : Math.max(row[j - 1], old)
          diagonal = old
        }
      }
      metric.matched += row.at(-1) - earlier
    }
  }
  return results
}

if (import.meta.main) {
  const [input, stem, count = '0'] = process.argv.slice(2)
  if (!input || !stem || !Number.isInteger(+count) || +count < 0 || +count > 16)
    throw Error('用法 node scripts/evaluate-meeting.mjs 音频路径 参考文件路径（不含扩展名） [说话人数]')
  const [rttm, text, status, { ffmpegDir }] = await Promise.all([
    readFile(stem + '.rttm', 'utf8'),
    readFile(stem + '.TextGrid', 'utf8'),
    speechStatus(),
    mediaTools(),
  ])
  if (!status.ready || !ffmpegDir) throw Error('请先安装本机识别模型和 FFmpeg')
  const worker = createSpeechWorker()
  try {
    const data = await worker.run(
      {
        input: resolve(input),
        ffmpeg: join(ffmpegDir, 'ffmpeg'),
        options: { speakers: +count, language: 'zh-en', review: status.review, precision: status.precision, events: status.events, fireRed: status.fireRed, speakerReview: status.speakerReview },
      },
      { progress: (p) => console.error('已处理', p.seconds, '秒') },
    )
    console.log(
      JSON.stringify(
        {
          durationMs: data.durationMs,
          recognition: data.recognition,
          ...scoreSpeakers(data, rttm),
          ...scoreSpeakerText(data, text, rttm),
          ...scoreText(data, text),
        },
        null,
        2,
      ),
    )
  } finally {
    worker.close()
  }
}
