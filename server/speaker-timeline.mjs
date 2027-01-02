// A long uncorroborated span can be music or an artificial tail at the
// VAD duration limit. Try tighter pause boundaries only on disagreement.
// If stricter VAD found no voices, keep the faint recording for review.
export function selectSpeechRanges(ranges, turns, stricter) {
  if (!turns.length) return ranges
  const supported = (r) => turns.some((t) => Math.min(t.end, r.end) - Math.max(t.start, r.start) >= 0.12)
  if (!ranges.some((r) => r.end - r.start >= 0.46 && !supported(r))) return ranges
  const reviewed = stricter()
  return reviewed.some(supported) ? reviewed : ranges
}

// Use the speaker segmenter as a second source of speech *only* where
// the general VAD left a gap. A long quiet voice can fall below the VAD
// threshold for a complete sentence. Never extend into an unsupported gap.
export function recoverSpeech(ranges, turns, duration) {
  const spans = [...ranges]
  let previous = 0
  for (const range of [...ranges, { start: duration }]) {
    const left = previous
    const right = range.start
    previous = range.end
    if (right - left < 0.46) continue
    for (const turn of turns) {
      if (turn.start >= right) break
      const start = Math.max(left, turn.start)
      const end = Math.min(right, turn.end)
      if (end - start >= 0.26) spans.push({ start, end })
    }
  }
  const merged = []
  for (const { start, end } of spans.sort((a, b) => a.start - b.start || a.end - b.end)) {
    const prior = merged.at(-1)
    if (prior && start - prior.end <= 0.18 && (end - prior.start < 18 || prior.end > start)) {
      prior.end = Math.max(prior.end, end)
    } else merged.push({ start, end })
  }

  // Preserve natural VAD breaks. Bound very long rescued regions where
  // no break was found, without duplicating audio or leaving a tiny tail.
  const result = []
  for (const { start, end } of merged) {
    const count = end - start > 19 ? Math.ceil((end - start) / 17) : 1
    for (let i = 0; i < count; i++)
      result.push({
        start: start + ((end - start) * i) / count,
        end: i === count - 1 ? end : start + ((end - start) * (i + 1)) / count,
      })
  }
  return result
}

// The indices from the diarizer restart in every window. Resolve their
// identities inside this file and input only. Learn from long utterances
// before short greetings can occupy the requested number of seats.
export function groupWindows(profiles, count) {
  const speakers = []
  const labels = new Map()
  const ranked = profiles.filter((p) => p.v).sort((a, b) => b.seconds - a.seconds)
  for (const profile of ranked) {
    const { v, seconds, block, id } = profile
    const scores = speakers
      .map((s, i) => ({
        i,
        score: v.reduce((sum, x, j) => sum + x * s.v[j], 0),
        same: s.blocks.has(block),
      }))
      .sort((a, b) => b.score - a.score)
    const best = scores.find(
      (s) => !s.same || (s.score >= 0.72 && !overlaps(speakers[s.i].blocks.get(block), profile.turns)),
    )
    const atCap = speakers.length >= (count || 32)
    const min = seconds < 3 ? 0.44 : seconds < 7 ? 0.48 : 0.56
    let uncertain = seconds < 1.4
    let speaker = -1
    if (best && (best.score >= min || (atCap && best.score >= 0.41))) {
      speaker = best.i
      const s = speakers[speaker]
      s.blocks.set(block, (s.blocks.get(block) || []).concat(profile.turns))
      uncertain ||= best !== scores[0] || best.score < 0.55 || best.score - (scores[1]?.score || 0) < 0.07
      if (!uncertain) {
        const blend = s.v.map((x, j) => 0.7 * x + 0.3 * v[j])
        const scale = Math.hypot(...blend) || 1
        s.v = blend.map((x) => x / scale)
      }
    } else if (!atCap) {
      speaker = speakers.push({ blocks: new Map([[block, profile.turns]]), v }) - 1
      uncertain ||= (best?.score || 0) > 0.41
    } else uncertain = true
    labels.set(id, { speaker, uncertain })
  }
  return labels
}

function overlaps(a, b) {
  return a.some((t) => b.some((u) => Math.min(t.end, u.end) - Math.max(t.start, u.start) > 0.12))
}

// Avoid chaining similar voices together. The strongest eligible pair
// makes a proposal. Every cross-pair has to be compatible, including
// negative evidence from simultaneous speech in the same window.
function automaticSpeakers(profiles, multipleWindows) {
  // Bound the comparisons for very long recordings and retain the
  // original, incremental grouping there.
  if (profiles.length > 128) return multipleWindows ? groupWindows(profiles, 0) : null
  const people = profiles.toSorted((a, b) => a.id - b.id)
  const n = people.length
  const scores = Array.from({ length: n }, () => new Float32Array(n).fill(-1))
  const pairs = []
  const groups = people.map((_, i) => [i])
  for (const [i, a] of people.entries()) {
    if (!a.v || a.seconds < 1.5) continue
    for (let j = 0; j < i; j++) {
      const b = people[j]
      if (!b.v || b.seconds < 1.5 || (a.block === b.block && overlaps(a.turns, b.turns))) continue
      const score = a.v.reduce((s, t, k) => s + t * b.v[k], 0)
      if (!Number.isFinite(score)) continue
      scores[i][j] = scores[j][i] = score
      if (score >= 0.56) pairs.push({ i, j, score })
    }
  }
  for (const { i, j } of pairs.sort((a, b) => b.score - a.score)) {
    const a = groups[i],
      b = groups[j]
    if (a === b || a.some((x) => b.some((y) => scores[x][y] < 0.42))) continue
    const together = a.concat(b)
    for (const index of together) groups[index] = together
  }
  // Retain the strongest voices if an unusually long meeting reaches
  // the speaker limit. No missing feature can take somebody else's seat.
  const totals = new Map()
  for (const [i, profile] of people.entries()) {
    if (!profile.v && multipleWindows) continue
    const members = groups[i]
    totals.set(members, (totals.get(members) || 0) + profile.seconds)
  }
  const ranked = Array.from(totals.keys()).sort((a, b) => totals.get(b) - totals.get(a))
  const assigned = new Map(ranked.slice(0, multipleWindows ? 32 : n).map((members, i) => [members, i]))
  const labels = new Map()
  for (const [i, profile] of people.entries()) {
    const members = groups[i]
    const speaker = assigned.get(members) ?? -1
    const leader = members.reduce((a, b) => (people[a].seconds >= people[b].seconds ? a : b))
    const best = Math.max(...members.map((k) => scores[i][k]))
    const competing = scores[i].some((v, k) => v >= Math.max(0.42, best - 0.07) && groups[k] !== members)
    // Flag contested assignments without flagging the full monologue
    // that served as the reference for a less certain fragment.
    const uncertain =
      speaker < 0 ||
      (multipleWindows && profile.seconds < 1.4) ||
      (leader !== i && (competing || best < 0.6)) ||
      (multipleWindows && members.length === 1 && competing)
    labels.set(profile.id, { speaker, uncertain })
  }
  return labels
}

// Keep separate captures independent, including coincident local cluster
// numbers on the left microphone and right system-audio channels.
export function assignSpeakers(segments, profiles, count, multipleWindows) {
  const labelMaps = profiles.map((p) => {
    if (!count && p.length) return automaticSpeakers(p, multipleWindows)
    return multipleWindows && count !== 1 ? groupWindows(p, count) : null
  })
  const labels = new Map()
  for (const part of segments) {
    if (part.speaker < 0) continue
    const index = part.inputChannel === 'system' ? 1 : 0
    if (labelMaps[index]) {
      const label = labelMaps[index].get(part.speaker)
      part.speaker = label?.speaker ?? -1
      if (!label || label.uncertain) {
        part.reviewReason = [part.reviewReason, '说话人待核对'].filter(Boolean).join(' · ')
      }
    }
    if (part.speaker < 0) continue
    const key = index + '/' + part.speaker
    if (!labels.has(key)) labels.set(key, labels.size)
    part.speaker = labels.get(key)
  }
}
