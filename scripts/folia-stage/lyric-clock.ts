import {
  MIN_CHAR_FADE_MS,
  CAPPELLA_WIDTH_LOOKAHEAD_SECONDS,
} from './src/components/visualizer/cappella/cappellaConstants'
import { getCharacterCountAtTime } from './src/components/visualizer/cappella/cappellaReveal'
import { resolveGlowWordRenderProfile } from './src/components/visualizer/glowWordTiming'
import { buildLineGraphemeTimeline } from './src/utils/lyrics/graphemeTiming'
import { isInterludeLine } from './src/utils/lyrics/parserCore'
import type { Line, VisualizerMode } from './src/types'

// Cappella uses the duration of each syllable for its CSS ease-out fade.
// Half opacity occurs about 34% into that curve. Allow an extra frame for
// mounting, and a little longer when the whole message bubble enters.
function bubbleClock(lines: Line[], rate: number) {
  const starts = [0]
  const cues = [0]
  for (const line of lines) {
    if (isInterludeLine(line)) continue
    let first = true
    for (const { char, startTime: cue, endTime } of buildLineGraphemeTimeline(line)) {
      const previous = cues[cues.length - 1]
      if (!char.trim() || !Number.isFinite(cue) || cue <= previous) continue
      const fade = Math.max(endTime - cue, MIN_CHAR_FADE_MS / 1000)
      const lead = Math.min(CAPPELLA_WIDTH_LOOKAHEAD_SECONDS, (first ? 0.07 : 0.02) + 0.34 * fade) * rate
      // Retain separation between fast adjacent syllables, even across messages.
      starts.push(cue - Math.min(lead, (cue - previous) * 0.8))
      cues.push(cue)
      first = false
    }
  }
  // Interpolate from the media position every frame. Different fade lengths
  // must never move the clock backwards or accumulate drift after a seek.
  const end = cues[cues.length - 1] + 0.3
  starts.push(end)
  cues.push(end)
  return (time: number) => {
    const i = getCharacterCountAtTime(starts, time)
    if (!i || i === starts.length) return time
    const fraction = (time - starts[i - 1]) / (starts[i] - starts[i - 1])
    return cues[i - 1] + fraction * (cues[i] - cues[i - 1])
  }
}

// Prepare the line container before the first syllable. Keep the unmodified
// timestamps for the renderer, list and seek targets. Other modes already
// draw upcoming lines themselves and need only the host's next-frame sample.
export function lyricSchedule(lines: Line[], mode: VisualizerMode, rate: number) {
  const base = { mode, rate, display: lines, entrances: lines, clock: (time: number) => time }
  if (!(rate > 0)) return base
  if (mode === 'cappella') return { ...base, clock: bubbleClock(lines, rate) }
  const glow = mode === 'partita' || mode === 'classic'
  // Tilt's first segment, Claddagh's spring rotation and Cadenza's first word.
  const leadTimes: Partial<Record<VisualizerMode, number>> = {
    tilt: 0.25 * rate,
    claddagh: 0.34 * rate,
    cadenza: 0.18,
  }
  const lead = leadTimes[mode] ?? 0
  if (!glow && !lead) return base
  const display = glow ? lines.slice() : lines
  const entrances = lines.map((line, index) => {
    if (isInterludeLine(line)) return line
    const previous = lines[index - 1]
    const last = previous?.words.at(-1)?.startTime ?? previous?.startTime ?? 0
    const room = Math.max(0, line.startTime - last)
    let advance = lead
    if (glow) {
      const { wordLookahead, lineTransitionMode, renderHints } = resolveGlowWordRenderProfile(line)!
      // Normal lines add a second blur over the first glyph.
      const normal = lineTransitionMode === 'normal'
      advance = (wordLookahead + (normal ? 0.02 : 0)) * rate
      // If the fade won't fit after the final syllable, use the native fast fade.
      if (normal && renderHints && room < wordLookahead * rate)
        display[index] = { ...line, renderHints: { ...renderHints, lineTransitionMode: 'fast' } }
    }
    return { ...line, startTime: line.startTime - Math.min(advance, room) }
  })
  return { ...base, display, entrances }
}
