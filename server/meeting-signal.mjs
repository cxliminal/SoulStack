// A quiet microphone may miss an entire utterance even when both ASR
// decoders can read it. Only amplify the detector input, on a miss. Keep
// the recording, ASR waveform, speaker embeddings and timestamps untouched.
function quietSpeech(samples, detect) {
  if (samples.length < 2560) return []
  let energy = 0
  for (const x of samples) energy += x * x
  const rms = Math.sqrt(energy / samples.length)
  if (rms < 0.0002 || rms >= 0.018) return []
  const gain = Math.min(12, 0.036 / rms)
  const louder = samples.map((x) => Math.min(1, Math.max(-1, x * gain)))
  const prior = detect(louder, true)
  const seconds = samples.length / 16000
  // A very soft voice can yield just its first syllable on the second
  // pass. Try a higher gain only for sustained, low-level recordings.
  // Require enough headroom for transients. Keep every earlier detection.
  if (seconds < 1 || rms >= 0.003 || prior.length > 1) return prior
  const first = prior[0]
  const heard = first ? first.end - first.start : 0
  if (heard >= 0.5 * seconds) return prior
  let peak = 0
  for (const x of samples) peak = Math.max(peak, Math.abs(x))
  const boost = Math.min(48, 0.05 / rms, 0.95 / peak)
  if (boost < 1.5 * gain || peak < 2 * rms) return prior
  const better = detect(
    samples.map((x) => x * boost),
    true,
  )
  if (better.length !== 1) return prior
  const [{ start, end }] = better
  if (end - start < Math.max(seconds * 0.8, heard + 0.5)) return prior
  if (first && (start > first.start || end < first.end)) return prior
  return better
}

export function meetingSpeechRanges(samples, detect) {
  const first = detect(samples, true)
  return first.length ? first : quietSpeech(samples, detect)
}

// The speaker segmenter can recover distant voices in a meeting. Inspect
// only intervals it and the regular detector both missed. This also covers
// single-speaker inputs where there is no independent speaker segmentation.
export function recoverQuietGaps(samples, ranges, detect) {
  if (!ranges.length) return ranges
  const spans = []
  let pos = 0
  let tailRecovered = false
  function append(range, recovered) {
    const prev = spans.at(-1)
    // Restore a cut-off onset or ending in the same decoding window. Never
    // erase a pre-existing boundary between two unmodified spans.
    if (prev && (tailRecovered || recovered) && range.start - prev.end < 0.12 && range.end - prev.start <= 18)
      spans[spans.length - 1] = { start: prev.start, end: range.end }
    else spans.push(range)
    tailRecovered = recovered
  }
  const checkGap = (to) => {
    const from = Math.round(pos * 16000)
    const end = Math.round(to * 16000)
    if (end - from < 16000 * 0.85) return
    for (const hit of quietSpeech(samples.subarray(from, end), detect)) {
      const start = Math.max(pos, from / 16000 + hit.start)
      const limit = Math.min(to, from / 16000 + hit.end)
      if (limit - start >= 0.24) append({ start, end: limit }, true)
    }
  }
  for (const range of ranges) {
    checkGap(range.start)
    append(range, false)
    pos = range.end
  }
  checkGap(samples.length / 16000)
  return spans
}

// In reverberant rooms Silero can bridge several pauses and cut at its
// duration limit. Look for a stable, quieter floor with speech on BOTH
// sides inside a single span. A merely distant voice still fluctuates.
// Split at the midpoint, retaining every sample and every speaker boundary.
export function splitRoomPauses(pieces, samples, detector = samples) {
  const result = []
  for (const piece of pieces) {
    let start = piece.start
    const offset = Math.round(start * 16000)
    const frames = Math.floor((Math.round(piece.end * 16000) - offset) / 320)
    if (frames < 80) {
      result.push(piece)
      continue
    }
    const power = new Float64Array(frames)
    for (let i = 0; i < frames; i++) {
      const at = offset + i * 320
      for (let j = at; j < at + 320; j++) power[i] += samples[j] ** 2
      power[i] /= 320
    }
    const gaps = []
    for (let i = 0; i + 30 <= frames; i++) {
      let low = Infinity,
        high = 0
      for (let j = i; j < i + 30; j++) {
        low = Math.min(low, power[j])
        high = Math.max(high, power[j])
        if (high > 0.012 ** 2 || high > 2.5 * Math.max(0.00018 ** 2, low)) break
      }
      if (high > 0.012 ** 2 || high > 2.5 * Math.max(0.00018 ** 2, low)) continue
      const previous = gaps.at(-1)
      if (previous && previous.end >= i) {
        previous.end = i + 30
        previous.peak = Math.max(previous.peak, high)
      } else gaps.push({ start: i, end: i + 30, peak: high })
    }
    // Locate silence on the full waveform. Confirm both adjacent voices
    // on the same input as VAD. Otherwise even a verified playback tail
    // can be isolated, amplified and decoded as a new microphone sentence.
    const average = (a, b) => {
      if (detector === samples) return power.subarray(a, b).reduce((sum, value) => sum + value, 0) / (b - a)
      let energy = 0
      for (let i = offset + a * 320; i < offset + b * 320; i++) energy += detector[i] ** 2
      return energy / ((b - a) * 320)
    }
    for (const gap of gaps) {
      if (gap.start < 16 || frames - gap.end < 16) continue
      const before = average(Math.max(0, gap.start - 36), gap.start)
      const after = average(gap.end, Math.min(frames, gap.end + 36))
      if (Math.min(before, after) < Math.max(0.0005 ** 2, 3 * gap.peak)) continue
      const end = (offset + 160 * (gap.start + gap.end)) / 16000
      if (end - start < 0.6 || piece.end - end < 0.6) continue
      result.push({ start, end })
      start = end
    }
    result.push({ start, end: piece.end })
  }
  return result
}

// SenseVoice can tag a long stretch of conversation as BGM, even when it
// returned a transcript. Only reconsider that tag for a confirmed meeting
// phrase. The independent decoder and the two shorter checks hear the
// unmodified audio without a glossary. No words are joined across cuts.
function corroborates(a, b, minimum = 0.6) {
  if (!a || !b || Math.min(a.length, b.length) < 4 || Math.max(a.length, b.length) > 360) return false
  const row = new Uint16Array(b.length + 1)
  for (const ch of a) {
    let diagonal = 0
    for (let j = 0; j < b.length; j++) {
      const old = row[j + 1]
      row[j + 1] = ch === b[j] ? diagonal + 1 : Math.max(row[j], old)
      diagonal = old
    }
  }
  return row.at(-1) >= Math.max(4, a.length * minimum, b.length * minimum)
}

export function confirmBackgroundSpeech(samples, text, detect, recognize, verify) {
  const duration = samples.length / 16000
  const han = (s) => (s.match(/\p{Script=Han}/gu) || []).join('')
  const original = han(text)
  if (duration < 3 || original.length < 10 || new Set(original).size < 7 || original.length > duration * 13)
    return ''
  try {
    // Never boost the signal here. If the ordinary gate only sees part of
    // the phrase, require both stronger acoustic evidence on the meeting
    // gate and two distinct halves tagged as speech (not just one).
    const coverage = (meeting) => detect(samples, meeting).reduce((n, r) => n + r.end - r.start, 0) / duration
    const voiced = coverage(false)
    const partial = voiced < 0.55
    if (partial && (voiced < 1 / 3 || duration < 6 || coverage(true) < 0.6)) return ''
    const proof = verify(samples)
    const heard = han(proof)
    if (!corroborates(original, heard)) return ''
    const half = samples.length >> 1
    let matched = false
    const parts = []
    for (const tail of [true, false]) {
      const part = tail ? samples.subarray(half) : samples.subarray(0, half)
      const short = recognize(part)
      if (!short.speech) continue
      const words = han(short.text)
      if (words.length < Math.max(6, original.length * 0.22)) continue
      const section = (s) => (tail ? s.slice(-words.length) : s.slice(0, words.length))
      if (!corroborates(words, section(original), partial ? 0.8 : 0.6)) continue
      parts.unshift(words)
      if (!corroborates(words, section(heard))) continue
      if (!partial) return proof
      matched = true
    }
    // The split readings are used exclusively as supporting evidence.
    if (matched && parts.length === 2 && parts[0] !== parts[1] && corroborates(parts.join(''), heard))
      return proof
  } catch {
    // A failed optional check leaves the original non-speech veto intact.
  }
  return ''
}

// Constant gain cancels out. A distant voice can have a much lower
// absolute level than a fan or a keyboard and still show activity.
function steadyNoise(samples) {
  const size = 640,
    step = size >> 1
  const frames = []
  let peak = 0
  for (let start = 0; start + size <= samples.length; start += step) {
    let power = 0,
      slope = 0,
      impulse = 0
    for (let i = start; i < start + size; i++) {
      const e = samples[i] ** 2
      power += e
      impulse = Math.max(impulse, e)
      if (i > start) slope += (samples[i] - 0.95 * samples[i - 1]) ** 2
    }
    peak = Math.max(peak, power)
    frames.push({ start, power, slope, impulse })
  }
  if (!peak) return true
  // The ratio of high-frequency energy to total energy changes between
  // consonants and vowels. Keep impulses here, as a voice can be heard
  // through them. Ignore them only when checking for periodicity.
  const active = frames.filter((f) => f.power > peak / 500)
  if (active.length < 3) return false
  if (active.every((f) => f.impulse * size > 45 * f.power)) return true
  const ordered = active.map((f) => f.slope / f.power).sort((a, b) => a - b)
  const skip = Math.floor(ordered.length / 10)
  const levels = active.map((f) => f.power).sort((a, b) => a - b)
  const shape = ordered.at(-1 - skip) / ordered[skip]
  const range = levels.at(-1 - skip) / levels[skip]
  if (shape > 2 || (shape > 1.35 && range * shape > 4)) return false
  // Look for a pitch period (roughly 67–450 Hz at 16 kHz) that survives
  // pre-emphasis. A solitary match can easily occur in filtered noise.
  const last = new Uint8Array(240)
  let next = -1
  for (const { start, power, slope, impulse } of active) {
    if (impulse * size > 45 * power) continue
    if (next !== start) last.fill(0)
    next = start + step
    for (let lag = 35; lag < last.length; lag++) {
      let raw = 0
      for (let i = start + lag; i < start + size; i++) raw += samples[i] * samples[i - lag]
      if (raw > 0.3 * power) {
        let high = 0
        for (let i = start + lag + 1; i < start + size; i++)
          high += (samples[i] - 0.95 * samples[i - 1]) * (samples[i - lag] - 0.95 * samples[i - lag - 1])
        if (high > 0.3 * slope) {
          if (last[lag]) return false
          last[lag] = 1
          continue
        }
      }
      last[lag] = 0
    }
  }
  return true
}

// Pinned AudioSet indices. A short word with uncertain event evidence
// stays in the transcript. No classifiers ever replace it with other text.
function soundEvent(scores) {
  if (!Array.isArray(scores) || scores.length < 2) return
  let speech = 0,
    observed = false
  for (const e of scores) {
    if (!Number.isInteger(e?.index) || e.index < 0 || e.index > 526) return
    if (e.index === 0) observed = true
    if (!Number.isFinite(e.prob) || e.prob < 0 || e.prob > 1) return
    if (e.index <= 15) speech = Math.max(speech, e.prob)
  }
  if (!observed) return
  const { index, prob } = scores[0]
  let family
  if (index >= 47 && index <= 49) family = 'cough'
  else if (index >= 72 && index <= 136) family = 'animal'
  else if (index >= 283 && index <= 299) family = 'outdoors'
  else if (index >= 300 && index <= 353) family = 'vehicle'
  return { index, prob, speech, family }
}

export function nonSpeechEvent(scores, repeat) {
  const first = soundEvent(scores)
  if (!first) return false
  const { index, prob, speech, family } = first
  if (family === 'cough' && prob >= 0.75 && speech < 0.2) return true
  if (
    prob >= 0.25 &&
    speech < 0.03 &&
    ((index >= 283 && index <= 365) || (index >= 404 && index <= 418) || (index >= 513 && index <= 523))
  )
    return true
  // For weaker evidence, change the level or the padding. Both views
  // must confirm the same kind of sound. Silence alone never suffices.
  if (!family || !repeat) return false
  const outside = family === 'outdoors'
  // Vehicle sounds often contain voices. The extra veto is only for a
  // sustained clip in which a vehicle dominates both independent views.
  const low = outside ? 0.15 : family === 'vehicle' ? 0.6 : 0.35
  const voice = outside ? 0.01 : 0.05
  if (prob < low || speech >= voice) return false
  const other = soundEvent(repeat())
  if (other?.family !== family || other.speech >= voice || other.prob < low) return false
  return Math.max(prob, other.prob) >= (outside ? 0.4 : 0.65)
}

const eventWindow = 36000
function eventInput(samples, recheck = false) {
  let gain = 1,
    length = Math.max(eventWindow, samples.length)
  if (recheck) {
    let peak = 0,
      energy = 0
    for (const x of samples) {
      energy += x * x
      peak = Math.max(peak, Math.abs(x))
    }
    const scale = Math.min(48, 0.88 / peak, 0.06 / Math.sqrt(energy / samples.length))
    if (scale >= 2) gain = scale
    else length = Math.max(48000, samples.length + 16000)
  }
  if (length === samples.length && gain === 1) return samples
  const view = new Float32Array(length)
  const start = (length - samples.length) >> 1
  for (let i = 0; i < samples.length; i++) view[start + i] = samples[i] * gain
  return view
}

const skipWord =
  /^(?:no|not|never|none|nope|dont|stop|false|zero|one|two|three|four|five|six|seven|eight|nine|ten|[不没无非未否别勿停零〇幺一二两三四五六七八九十百千万亿])$/iu

export function roomNoise(samples, transcript, classify, terms = '') {
  const word = transcript.normalize('NFKC').replace(/\p{P}/gu, '').trim()
  if (samples.length < 8000 || !/^(?:\p{L}|[a-z]{2,5})$/iu.test(word) || skipWord.test(word)) return false
  if (
    terms &&
    terms
      .normalize('NFKC')
      .toLowerCase()
      .split(/[\n;；,，、=→>]/u)
      .some((t) => t.replace(/[\p{P}\s]/gu, '') === word.toLowerCase())
  )
    return false
  if (steadyNoise(samples)) return true
  if (!classify) return false
  try {
    // Center brief replies in a little silence to stabilize the event
    // model. Never pad or amplify the actual speech recognition waveform.
    // A short reply can resemble an animal call even in two padded
    // views. Use the additional checks only for a full unpadded window.
    const repeat = samples.length >= eventWindow ? () => classify(eventInput(samples, true)) : null
    return nonSpeechEvent(classify(eventInput(samples)), repeat)
  } catch {
    return false
  }
}

// Pauses can be split in the middle. The full context is useful to the
// decoders, but sorting two inputs by the cut can reverse entire turns.
// After recognition, advance a timestamp only past sustained near-silence.
// Keep 160 ms of pre-roll and leave ambiguous or very short starts alone.
export function dialogueStart(startMs, endMs, detector, detect) {
  const offset = startMs * 16
  const end = Math.min(detector.length, endMs * 16, offset + 3 * 16000)
  const power = (pos) => {
    let energy = 0
    for (let i = pos; i < pos + 320; i++) energy += detector[i] ** 2
    return energy / 320
  }
  let low = Infinity,
    peak = 0
  for (let pos = offset; pos + 4 * 320 <= end; pos += 320) {
    const level = power(pos)
    low = Math.min(low, Math.max(0.00018 ** 2, level))
    peak = Math.max(peak, level)
    if (peak < 0.001 ** 2 && peak < 2.5 * low) continue
    if (pos < offset + 15 * 320 || endMs - pos / 16 < 200) return startMs
    // A falling level, a transient or a varying quiet voice could belong
    // to the start of this turn. Require an actual rise on multiple frames.
    if (level < 2.5 * low || Math.max(power(pos + 320), power(pos + 640), power(pos + 960)) < 2.5 * low)
      return startMs
    return afterRoomTone(pos / 16 - 160, endMs, detector, detect)
  }
  return startMs
}

// The end of a digital gap may just be the return of room noise. Recheck
// that boundary at two gains before moving a subtitle past it. Neither
// the stored track nor the samples passed to the recognizers are cut.
function afterRoomTone(startMs, endMs, detector, detect) {
  if (!detect || endMs - startMs < 650) return startMs
  const input = detector.subarray(startMs * 16, Math.min(endMs, startMs + 3600) * 16)
  let sum = 0,
    peak = 0
  const power = []
  for (let at = 0; at + 320 <= input.length; at += 320) {
    let frame = 0
    for (let i = at; i < at + 320; i++) frame += input[i] ** 2
    sum += frame
    peak = Math.max(peak, frame / 320)
    power.push(frame / 320)
  }
  if (!sum) return startMs
  const ceiling = Math.min(0.003 ** 2, peak * 0.07 ** 2)
  if (power.slice(0, 8).some((value) => value > ceiling)) return startMs
  try {
    const onset = (pcm) => Math.round(1000 * (detect(pcm, true)[0]?.start || 0))
    const first = onset(input)
    if (first < 320 || first > 1400) return startMs
    const gain = Math.min(12, 0.05 / Math.sqrt(sum / input.length))
    if (gain <= 1) return startMs
    const louder = input.map((value) => Math.max(-1, Math.min(1, value * gain)))
    const shift = Math.min(first, onset(louder))
    if (shift < 320 || endMs - startMs - shift < 280) return startMs
    const until = Math.floor((shift - 120) / 20)
    if (power.slice(0, until).some((value) => value > ceiling)) return startMs
    return startMs + shift - 160
  } catch {
    return startMs
  }
}

// VoiceActivity preserves up to 520 ms of pre-roll. The two gates can
// open at different noise levels while a person is talking on the other
// track. Keep at least that much lead before the first detected voice,
// and move only over quiet frames. Never trim samples passed to ASR.
export function captionLead(samples, firstSeconds) {
  const head = Math.round(firstSeconds * 1000)
  if (!Number.isFinite(head) || head <= 520 || head * 16 >= samples.length) return 0
  const until = Math.min(520, head - 520)
  for (let ms = 0; ms < until; ms += 20) {
    let power = 0
    for (let j = ms * 16; j < ms * 16 + 320; j++) power += samples[j] ** 2
    if (power > 320 * 0.001 ** 2) return ms
  }
  return until
}
