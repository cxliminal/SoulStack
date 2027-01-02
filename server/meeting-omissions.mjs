import { measuredQuantities } from '../shared/speech-numbers.mjs'
import { changesDecision, droppedQualifier, sensitive } from './meeting-proof.mjs'
import { wordTimes } from './meeting-alignment.mjs'
import { closeReading, readingKey } from './meeting-mandarin.mjs'

const flat = (s) => s.replace(/[\p{P}\s]/gu, '')

// Two voices can follow one another inside a single decoder window.
// Locate one complete missing turn at the start or between unique anchors.
// Keep every word outside it, even if another decoder prefers a synonym.
function missingTurn(text, contextual, fast) {
  if (!fast || !contextual || !/^[\u3400-\u9fff\s。，、；：？！,.!?]+$/u.test(text + contextual)) return
  const tokens = (s) => Array.from(s.matchAll(/\p{Script=Han}/gu))
  const original = tokens(text),
    longer = tokens(contextual)
  const extra = longer.length - original.length
  if (extra < 5 || extra > 36 || original.length < 8 || longer.length > 260) return
  const plain = (list) => list.map((m) => m[0]).join('')
  const a = plain(original),
    b = plain(longer)
  const c = fast.replace(/[\p{P}\s]/gu, '')

  // A full question immediately before an answer can disappear from the
  // longer acoustic pass. The other two readings must agree at the onset
  // and through the join. The answer itself must match character for character.
  if (b.endsWith(a) && extra >= 6 && extra <= 32) {
    const middle = b.slice(0, extra)
    const opening = contextual.slice(0, longer[extra].index)
    if (
      /^[^。！？.!?]+[?？]\s*$/u.test(opening) &&
      c.startsWith(middle + a.slice(0, 4)) &&
      !sensitive.test(middle) &&
      !changesDecision(a, b) &&
      !a.includes(middle) &&
      new Set(middle).size >= 4 &&
      measuredQuantities(text).join('|') === measuredQuantities(contextual).join('|')
    )
      return { middle, start: 0, end: extra / longer.length, text: contextual }
    return
  }
  let selected
  for (let i = 3; i + 3 <= original.length; i++) {
    const left = a.slice(i - 3, i)
    const right = a.slice(i, i + 3)
    const sequence = left + right
    if (a.indexOf(sequence) !== a.lastIndexOf(sequence) || b.includes(sequence)) continue
    const start = b.indexOf(left) + left.length
    const end = b.indexOf(right)
    if (
      start < left.length ||
      start - left.length !== b.lastIndexOf(left) ||
      end !== b.lastIndexOf(right) ||
      end - start < 6 ||
      end - start > 32 ||
      Math.abs(start - i) > 3 ||
      Math.abs(longer.length - end - original.length + i) > 3
    )
      continue
    const middle = b.slice(start, end)
    if (
      sensitive.test(middle) ||
      changesDecision(a, a.replace(sequence, left + middle + right)) ||
      new Set(middle).size < 4 ||
      a.includes(middle)
    )
      continue
    const exact = c.indexOf(middle)
    if (exact >= 0 && (exact !== c.lastIndexOf(middle) || droppedQualifier(c.slice(0, exact)))) continue
    let heard = false
    for (let j = 0; j + 5 <= middle.length; j++) {
      const token = middle.slice(j, j + 5)
      if (c.includes(token) && !a.includes(token)) heard = true
    }
    if (!heard) continue
    const at = original[i].index
    const before = original[i - 1].index + original[i - 1][0].length
    const from = longer[start - 1].index + longer[start - 1][0].length
    const through = longer[end].index
    // Only a complete turn can be inserted. A clause inside a larger
    // sentence might separate a quantity from its unit, or a prohibition
    // from the action it applies to.
    const turn = contextual.slice(from, through)
    if (!/^\s*[。！？.!?].+[。！？.!?]\s*$/u.test(turn) || sensitive.test(left.at(-1))) continue
    const recovered = text.slice(0, before) + turn + text.slice(at)
    if (measuredQuantities(text).join('|') !== measuredQuantities(recovered).join('|')) continue
    if (selected) return
    selected = {
      middle,
      start: start / longer.length,
      end: end / longer.length,
      text: recovered,
    }
  }
  return selected
}

// SenseVoice may render a 儿 or a repeated syllable differently.
// Only move the boundary onto an exact three-character onset.
function directEnd(direct, words) {
  const at = direct.lastIndexOf(words.slice(0, 3))
  const start =
    at >= 0 && Math.abs(direct.length - at - words.length) <= 2
      ? at
      : Math.max(0, direct.length - words.length)
  if (droppedQualifier(direct.slice(0, start))) return ''
  return direct.slice(start)
}

// A premature stop can sound like the end of a sentence. Look for a
// complete sentence after the same boundary in the contextual reading.
// Neither a longer guess nor a pause by itself is evidence of speech.
function ending(text, first, fast) {
  const head = flat(text),
    direct = flat(fast)
  if (head.length < 8 || direct.length < head.length + 5 || flat(first).length < head.length + 5) return
  let candidate
  for (const match of first.matchAll(/[。！？]\s*/gu)) {
    const cut = match.index + match[0].length
    const before = flat(first.slice(0, cut))
    if (
      Math.abs(head.length - before.length) > 3 ||
      (before !== head &&
        (!before.endsWith(head.slice(-3)) || !closeReading(head, before, Math.floor(head.length * 0.25))))
    )
      continue
    const tail = first.slice(cut),
      words = flat(tail)
    if (
      words.length < 5 ||
      words.length > 50 ||
      new Set(words).size < 4 ||
      head.includes(words) ||
      words.startsWith(head.slice(-3)) ||
      !/[。！？]\s*$/u.test(tail) ||
      sensitive.test(words) ||
      changesDecision(text, text + tail) ||
      measuredQuantities(tail).length
    )
      continue
    const suffix = directEnd(direct, words)
    if (
      sensitive.test(suffix) ||
      changesDecision('', suffix) ||
      !closeReading(words, suffix, Math.floor(words.length * 0.35))
    )
      continue
    if (candidate) return
    candidate = { tail, words }
  }
  return candidate
}

// Occasionally an entire answer is absent. Keep the first sentence as
// heard. Find a single later boundary supported by BOTH full readings and
// verify it with two fresh passes on only the remaining audio.
function safePassage(s) {
  return (
    /^[\u3400-\u9fff\s。，、；：？！,.!?]+$/u.test(s) &&
    !/[零〇幺二两三四五六七八九十百千万亿兆半第]/u.test(flat(s)) &&
    !changesDecision('', flat(s)) &&
    measuredQuantities(s).length === 0
  )
}

function agreement(heard, context, quick, clip) {
  if (heard.includes('一一') || ![heard, context, quick, clip].every(safePassage)) return false
  // A disagreement about polarity or a quantity is more important than
  // similarity over the entire sentence. Require the words after a
  // negation as well, to avoid moving it from one verb to another.
  const signs = (s) => Array.from(s.matchAll(/(?=([不没非否无未别勿].{0,2}))/gu), (m) => m[1])
  const all = signs(heard)
  if (
    [context, quick].some((s) => signs(s).join('|') !== all.join('|')) ||
    signs(clip).some((s) => !all.includes(s))
  )
    return false
  for (const one of heard.match(/一.?/gu) || []) {
    if (one.length !== 2 || !context.includes(one) || !quick.includes(one)) return false
  }
  // The shorter acoustic reading must independently confirm an
  // unambiguous run of words also heard by both full passes.
  for (let i = 0; i + 10 <= heard.length; i++) {
    const span = heard.slice(i, i + 10)
    if (new Set(span).size >= 6 && [context, quick, clip].every((s) => s.includes(span))) return true
  }
  return false
}

async function longerEnding(text, first, fast, pcm, listen, at) {
  const head = flat(text),
    direct = flat(fast)
  if (
    pcm.length - at * 16 < 80000 ||
    head.length < 8 ||
    !/[。！？]\s*$/u.test(text) ||
    flat(first).length < head.length + 24 ||
    direct.length < head.length + 20
  )
    return
  const cuts = []
  for (const stop of first.matchAll(/[。！？]\s*/gu)) {
    const index = stop.index + stop[0].length
    const before = flat(first.slice(0, index))
    const context = flat(first.slice(index))
    if (
      Math.abs(before.length - head.length) <= Math.max(4, head.length * 0.3) &&
      context.length >= 24 &&
      context.length <= 110 &&
      safePassage(context)
    )
      cuts.push(context)
  }
  if (cuts.length !== 1) return
  const samples = pcm.slice(at * 16)
  const clip = flat((await listen(samples)) || '')
  if (clip.length < 16 || !safePassage(clip)) return
  const answer = (await listen(samples, true)) || ''
  const heard = flat(answer)
  if (
    heard.length < 24 ||
    !/[。！？]\s*$/u.test(answer) ||
    heard.startsWith(head.slice(-3)) ||
    head.includes(heard.slice(0, 8)) ||
    !closeReading(heard, cuts[0], Math.floor(heard.length * 0.2))
  )
    return
  const quick = directEnd(direct, heard)
  if (!closeReading(heard, quick, Math.floor(heard.length * 0.28)) || !agreement(heard, cuts[0], quick, clip))
    return
  return text + answer
}

async function confirmEnding(text, first, fast, pcm, listen, at) {
  if (
    !Number.isSafeInteger(at) ||
    at < 1000 ||
    at % 40 ||
    pcm.length - at * 16 < 32000 ||
    !first ||
    !fast ||
    !/[。！？]\s*$/u.test(text) ||
    !/^[\u3400-\u9fff\s。，、；：？！,.!?]+$/u.test(text + first)
  )
    return
  const cue = ending(text, first, fast)
  if (!cue) return longerEnding(text, first, fast, pcm, listen, at)
  const clip = pcm.slice(at * 16)
  const heard = flat((await listen(clip)) || '')
  if (heard === cue.words) return text + cue.tail
  // A slight mismatch on a long ending needs a second, independent
  // reading of that crop. Don't transfer a guess about a name or a number.
  if (
    heard.length >= 12 &&
    /^[\u3400-\u9fff]+$/u.test(heard) &&
    Math.abs(heard.length - cue.words.length) <= 2 &&
    !sensitive.test(heard) &&
    !changesDecision('', heard) &&
    heard.startsWith(cue.words.slice(0, 3)) &&
    heard.endsWith(cue.words.slice(-3)) &&
    closeReading(heard, cue.words, Math.floor(cue.words.length * 0.2)) &&
    flat((await listen(clip, true)) || '') === cue.words
  )
    return text + cue.tail
}

// On a large change in microphone level, both long passes can stop
// at the pause. The fast timestamps only locate the crop. Require exact
// independent words on both the full audio and the unprompted crop.
async function quietEnding({ text, first, fast, wordClock, pcm, verify, listen }) {
  if (!wordClock || !first || !fast || !/[。！？]\s*$/u.test(text)) return
  const head = flat(text),
    direct = flat(fast)
  const n = head.length
  if (
    n < 7 ||
    flat(first) !== head ||
    direct.length < n + 6 ||
    direct.length > n + 42 ||
    !/^[\u3400-\u9fff]+$/u.test(head + direct)
  )
    return
  const anchors = head.slice(-4)
  // The onset can be a homophone. Do not copy the prefix or shift
  // the join in order to make the readings fit.
  if (
    !closeReading(head, direct.slice(0, n), n >= 12 ? 1 : 0) ||
    direct.indexOf(anchors) !== n - 4 ||
    direct.lastIndexOf(anchors) !== n - 4
  )
    return
  const tail = direct.slice(n)
  if (
    new Set(tail).size < 5 ||
    head.includes(tail) ||
    !safePassage(tail) ||
    /^[不没非否无未别勿]|一一/u.test(tail)
  )
    return
  const line = wordTimes({ ...wordClock, originMs: 0 })
  if (!line || line.heard !== readingKey(direct)) return
  const { times } = line
  const next = times[n]
  if (
    next - times[n - 1] < 500 ||
    times.at(-1) > pcm.length / 16 ||
    times.at(-1) - next < 600 ||
    pcm.length / 16 - next < 1000
  )
    return
  const proof = await verify()
  if (!proof || !flat(proof).endsWith(anchors + tail)) return
  const heard = await listen(pcm.slice((next - 300) * 16))
  if (!heard || flat(heard) !== tail) return
  const start = [...fast.matchAll(/\p{Script=Han}/gu)][n]?.index
  if (start == null) return
  const ending = fast.slice(start)
  if (!/^[\u3400-\u9fff\s。，、；：？！,.!?]+$/u.test(ending)) return
  return text + ending
}

// Check the suspected gap against an independent, shorter decode of
// that part of the same waveform. No expected words enter the request.
export async function restoreSpeech(options) {
  const { text, first, fast, pcm, listen, lastWordMs } = options
  const gap = missingTurn(text, first, fast)
  if (!gap) {
    try {
      if (options.wordClock && first && flat(text) === flat(first)) return await quietEnding(options)
      return await confirmEnding(text, first, fast, pcm, listen, lastWordMs)
    } catch {
      return
    }
  }
  const from = Math.max(0, Math.round(pcm.length * gap.start) - 8800)
  const to = Math.min(pcm.length, Math.round(pcm.length * gap.end) + 8800)
  if (to - from >= pcm.length - 8000) return
  try {
    const result = await listen(pcm.slice(from, to))
    const heard = result?.replace(/[\p{P}\s]/gu, '')
    const index = heard?.indexOf(gap.middle) ?? -1
    if (index < 0 || heard.lastIndexOf(gap.middle) !== index || droppedQualifier(heard.slice(0, index)))
      return
    // Near the beginning a short clip can include a hesitation missing
    // from both full-length readings. Don't discard a qualifier or a 'no'.
    if (gap.start === 0 && !/^(?:那个?|就是|[嗯呃啊哎哦]){0,2}$/u.test(heard.slice(0, index))) return
    return gap.text
  } catch {
    // A failed optional confirmation leaves the original result intact.
  }
}
