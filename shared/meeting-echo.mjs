import { correlations } from './meeting-correlation.mjs'

// Remove a verified copy of system playback from the microphone for ASR.
// Only used for captures that have two known independent inputs. No text
// comparison, no muting by volume and no change to either stored track.
// The native system stream arrives in ~60 ms packets and starts with
// playout headroom. An echo can reach the microphone before
// its reference. Search both directions without delaying capture.

const block = 16 * 160,
  // A main-thread stall can force the native bridge to re-anchor its
  // playout clock. Search across a second delay without shifting either track.
  ahead = 16 * 800,
  history = 16 * 320
function energy(x) {
  let xx = 0
  for (let i = 0; i < x.length; i++) xx += x[i] * x[i]
  return xx
}
// Locate the delay at 4 kHz, then refine it at 16 kHz. Differencing
// adjacent sums reduces the influence of low-frequency room noise.
function band(x) {
  const b = new Float32Array(x.length >> 2)
  for (let n = 1; n < b.length; n++) {
    const i = n * 4
    b[n] = x[i + 1] + x[i + 2] + x[i + 3] + x[i] - 0.32 * (x[i - 4] + x[i - 3] + x[i - 2] + x[i - 1])
  }
  return b
}
function find(signal, ref, a, b, scores) {
  const power = energy(signal)
  let best = 0,
    off = 0,
    gain = 0
  if (!power) return null
  // Use the FFT for the full delay search only. A narrow refinement
  // or a reflection still uses the direct dot products at each offset.
  const dots = scores && correlations(signal, ref)
  let xx = 0
  for (let offset = a; offset <= b; offset++) {
    let xy = 0
    if (dots) {
      // Refresh the full norm periodically to limit subtraction error.
      if (offset === a || !(offset % 64)) xx = energy(ref.subarray(offset, offset + signal.length))
      else xx += ref[signal.length + offset - 1] ** 2 - ref[offset - 1] ** 2
      // A sub-LSB reference cannot explain the microphone at allowed gains.
      if (xx < 1) continue
      xy = dots[offset]
    } else {
      xx = 0
      for (let n = 0; n < signal.length; n++) {
        const x = ref[n + offset]
        xy += signal[n] * x
        xx += x * x
      }
    }
    if (scores) scores[offset] = xx ? (xy * xy) / xx : 0
    if (xx && xy * xy > best * xx) {
      best = (xy * xy) / xx
      off = offset
      gain = xy / xx
    }
  }
  return { at: off, score: best / power, gain }
}
function subtract(y, x, c) {
  for (let i = 0; i < y.length; i++) y[i] -= x[i + c.at] * c.gain
}
// Regularized least squares for the direct path and a few reflections.
// At most 17 coefficients. No unbounded adaptive filter on the UI thread.
function fit(x, y, offsets, moments) {
  const n = offsets.length
  // Each pass adds one reflection. All earlier inner products are
  // unchanged. Keep a triangular matrix only for this microphone block.
  for (let j = moments.length; j < n; j++) {
    const a = offsets[j]
    const row = new Float64Array(j + 2)
    let v = 0
    for (let k = 0; k < x.length; k++) v += x[k] * y[k + a]
    row[j + 1] = v
    for (let i = 0; i <= j; i++) {
      let val = 0
      const b = offsets[i]
      for (let k = 0; k < x.length; k++) val += y[k + a] * y[k + b]
      row[i] = i === j ? val * 1.0001 + 1e-9 : val
    }
    moments.push(row)
  }
  const values = Array.from({ length: n }, () => new Float64Array(n + 1))
  for (let j = 0; j < n; j++) {
    const row = moments[j]
    values[j][n] = row[j + 1]
    for (let i = 0; i <= j; i++) values[i][j] = values[j][i] = row[i]
  }
  for (let i = 0; i < n; i++) {
    const pivot = values[i][i]
    for (let j = i; j <= n; j++) values[i][j] /= pivot
    for (let k = 0; k < n; k++)
      if (k !== i) {
        const c = values[k][i]
        for (let j = i; j <= n; j++) values[k][j] -= c * values[i][j]
      }
  }
  return offsets.map((at, i) => ({ at, gain: values[i][n] }))
}
function residual(mic, ref, taps) {
  const y = Float32Array.from(mic)
  for (const c of taps) subtract(y, ref, c)
  return y
}
function estimate(mic, system, prior) {
  const power = energy(mic)
  if (power < mic.length * 64) return
  // Even the strongest permitted path (gain 2) must explain 69% of
  // mic energy. Skip a full search if the entire reference cannot.
  if (energy(system) < Math.max(system.length * 64, (power * 0.69) / 4)) return
  const m = band(mic),
    f = band(system)
  // Keep the other peaks in this pass. Searching the full window a
  // second time on a busy main thread can itself delay the next packet.
  const scores = new Float64Array(f.length - m.length + 1)
  const coarse = find(m, f, 2, f.length - m.length - 2, scores)
  if (!coarse || coarse.score < 0.2) return
  // A pure tone or repeated waveform cannot establish a unique delay.
  if (!prior || Math.abs(prior.center - coarse.at * 4) > 8) {
    const threshold = scores[coarse.at] * 0.84
    for (let i = 2; i + 2 < scores.length; i++) {
      if (Math.abs(i - coarse.at) >= 8 && scores[i] > threshold) return
    }
  }
  const z = coarse.at * 4
  const match = find(mic, system, z - 4, z + 4)
  if (!match || match.score < 0.69 || Math.abs(match.gain) > 2) return
  const offsets = Array.from({ length: 9 }, (_, i) => match.at + i - 4)
  const moments = []
  let taps, y, ratio
  const pad = coarse.at
  const left = Math.max(1, pad - 900)
  const right = Math.min(f.length - m.length - 1, pad + 4)
  for (let pass = 0; pass < 9; pass++) {
    taps = fit(mic, system, offsets, moments)
    y = residual(mic, system, taps)
    ratio = energy(y) / power
    if (ratio < 0.00007) break
    const t = band(y)
    const near = find(t, f, left, right)
    if (!near || near.score < 0.021) break
    const i = near.at * 4
    const next = find(y, system, i - 4, i + 4)
    if (!next || next.score < 0.025 || offsets.includes(next.at)) break
    offsets.push(next.at)
  }
  return { taps, center: match.at, ratio, score: match.score }
}
// The hardware clocks can diverge by several samples during simultaneous
// speech. Keep the calibrated filter fixed. Allow a small delay adjustment
// only when it clearly explains more of the microphone waveform.
function followDelay(mic, ref, taps, previous, age, power) {
  const reach = Math.min(8, 1 + Math.ceil(age * 0.35))
  if (taps.some(({ at }) => at < reach || at + reach + mic.length > ref.length)) return previous
  const echo = new Float32Array(mic.length + 2 * reach)
  // Negative predicted playback. The coefficients can't be learned from
  // this block because it might contain an independent local voice.
  for (const { at, gain } of taps) subtract(echo, ref, { at: at - reach, gain })
  let best = energy(previous)
  let delay = reach
  for (let j = 0; j <= 2 * reach; j++) {
    let sum = 0
    for (let i = 0; i < mic.length; i++) sum += (mic[i] + echo[i + j]) ** 2
    if (sum < best) {
      best = sum
      delay = j
    }
  }
  const next = Float32Array.from(mic)
  for (let i = 0; i < next.length; i++) next[i] += echo[i + delay]
  // Interpolate a fractional sample on either side of the best delay.
  let improvement = 0,
    slope = 0,
    step = 0
  for (const sign of [-1, 1]) {
    if (delay + sign < 0 || delay + sign > 2 * reach) continue
    let dot = 0,
      norm = 0
    for (let i = 0; i < next.length; i++) {
      const d = echo[i + delay + sign] - echo[i + delay]
      dot -= d * next[i]
      norm += d * d
    }
    if (dot <= 0 || !norm) continue
    const weight = Math.min(1, dot / norm)
    const saved = 2 * weight * dot - weight * weight * norm
    if (saved > improvement) {
      slope = weight
      step = sign
      improvement = saved
    }
  }
  if (best - improvement >= Math.min(power * 0.96, energy(previous) * 0.95)) return previous
  for (let i = 0; i < next.length; i++) next[i] += slope * (echo[i + delay + step] - echo[i + delay])
  return next
}

// Learn only from two consecutive, strongly related blocks at the same
// delay, or an almost exact digital copy. In double talk, subtract only
// the already known playback path. Never fit a path to the other speaker.
function echoPath(emit) {
  const recent = []
  let prior,
    previous,
    age = 0
  function apply(start, mic, ref) {
    const power = energy(mic)
    const predicted = prior && residual(mic, ref, prior.taps)
    const ratio = predicted ? energy(predicted) / (power + 1e-20) : Infinity
    if (
      prior &&
      power &&
      ratio < Math.min(0.016, Math.max(0.00005, prior.ratio * 1.25)) &&
      (ratio < 0.00005 || start % (block * 6))
    ) {
      age = 0
      previous = { center: prior.center }
      emit(start, predicted, prior.center - history)
      return
    }
    const current = estimate(mic, ref, prior)
    const agrees = current && previous && Math.abs(current.center - previous.center) <= 4
    const tracks = prior && current && Math.abs(prior.center - current.center) <= 4
    if (current && (agrees || tracks || current.score >= 0.996) && current.ratio < 0.04) {
      // Confirmation can arrive several blocks after the first audible
      // word. Recheck up to 1280 ms of earlier samples using the same path.
      for (const past of recent) {
        if (start - past.start > 8 * block) continue
        const local =
          past.match && past.match.ratio < 0.04 && Math.abs(current.center - past.match.center) <= 4
        const back = residual(past.mic, past.ref, local ? past.match.taps : current.taps)
        if (energy(back) < past.limit) emit(past.start, back)
      }
      recent.length = 0
      if (
        !prior ||
        Math.abs(prior.center - current.center) > 3 ||
        current.ratio < prior.ratio * 0.8 ||
        ((agrees || tracks) && current.ratio < 0.018 && ratio > 1.5 * current.ratio + 0.001) ||
        (ratio > 0.04 && age > 4)
      )
        prior = current
      age = 0
    }
    previous = current
    if (++age > 128) prior = null
    if (!power) return
    let cleaned = prior && residual(mic, ref, prior.taps)
    if (prior && age > 1 && ratio > 0.008) cleaned = followDelay(mic, ref, prior.taps, cleaned, age, power)
    const left = cleaned ? energy(cleaned) : power
    if (left < power * 0.9999) emit(start, cleaned, left < power * 0.04 ? prior.center - history : undefined)
    if (left > power * 0.012) {
      const limit = Math.min(power * 0.48, left * 0.6)
      recent.push({ start, mic, ref, match: current, limit })
      if (recent.length > 8) recent.shift()
    }
  }
  // The newest frames do not yet have a full search window. Reuse
  // only the previously verified path, only where ALL taps exist. This
  // operation cannot train the filter or change the next full block.
  function project(samples, ref) {
    if (!prior) return
    // Reserve eight real samples for the largest followDelay adjustment.
    const until = Math.min(samples.length, ref.length - 8 - Math.max(...prior.taps.map((v) => v.at)))
    for (let start = 0; start + 320 <= until; start += block) {
      const mic = samples.subarray(start, Math.min(until, start + block))
      const local = ref.subarray(start)
      let cleaned = residual(mic, local, prior.taps)
      const power = energy(mic)
      if (power && energy(cleaned) > power * 0.008)
        cleaned = followDelay(mic, local, prior.taps, cleaned, age + start / block + 1, power)
      if (energy(cleaned) < power * 0.9999) copyPcm(samples, start, cleaned)
    }
  }
  function delay() {
    return prior && age < 16 ? Math.max(0, prior.center - history) : 0
  }
  return { apply, project, delay }
}

function copyPcm(destination, start, values, scale = 1) {
  const width = Math.min(destination.length - start, values.length)
  for (let i = 0; i < width; i++) {
    const value = Math.max(-32768, Math.min(32767, values[i]))
    destination[start + i] = scale === 1 ? Math.round(value) : value / scale
  }
}

// A lossy stereo codec leaves a quiet, distorted copy of the same words
// even when a stable path subtracts most of the playback. Only lower
// that residual on confirmed blocks. Recover gain immediately for a
// near-end voice and leave the original capture untouched.
function softenDetector(samples, mic, start, scale) {
  const width = Math.min(samples.length, mic.length - start)
  let input = 0,
    left = 0
  for (let i = 0; i < width; i++) {
    input += (mic[start + i] * scale) ** 2
    left += samples[i] ** 2
  }
  if (left >= input * 0.16) return false
  const n = 320
  const gains = []
  for (let i = 0; i < width; i += n) {
    let x = 0,
      y = 0
    for (let k = i; k < Math.min(i + n, width); k++) {
      x += (mic[start + k] * scale) ** 2
      y += samples[k] ** 2
    }
    gains.push(Math.min(1, 0.003 + Math.max(0, y / Math.max(1, x) - 0.035) / 0.1))
  }
  for (let i = 0; i < gains.length; i++) {
    const a = gains[i - 1] ?? gains[i],
      b = gains[i],
      c = gains[i + 1] ?? gains[i]
    for (let j = 0; j < n && i * n + j < width; j++) {
      const prev = Math.max(0, 0.5 - j / n)
      const next = Math.max(0, j / n - 0.5)
      samples[i * n + j] *= b + (a - b) * prev + (c - b) * next
    }
  }
  return true
}

// Saved audio is normalized float PCM. A block is bounded by the existing
// recording window. Only allocate the replacement on a confirmed match.
export function prepareMicrophone(mic, system) {
  if (mic.length !== system.length || mic.length < block) return { samples: mic, detector: mic }
  const scale = mic instanceof Float32Array ? 32768 : 1
  let next, detector
  const { apply } = echoPath((start, samples) => {
    next ??= mic.slice()
    copyPcm(next, start, samples, scale)
    // Reduce residual playback only for locating speech. Feed the full
    // residual to ASR, so a quieter interjection keeps its natural level.
    if (softenDetector(samples, mic, start, scale)) detector ??= next.slice()
    if (detector) copyPcm(detector, start, samples, scale)
  })
  for (let start = 0; start < mic.length; start += block) {
    const input = new Float32Array(block)
    const ref = new Float32Array(history + block + ahead)
    for (let i = 0; i < block && start + i < mic.length; i++) input[i] = mic[start + i] * scale
    const from = start - history
    const first = Math.max(0, -from)
    const last = Math.min(ref.length, system.length - from)
    for (let i = first; i < last; i++) ref[i] = system[from + i] * scale
    apply(start, input, ref)
  }
  return { samples: next || mic, detector: detector || next || mic }
}

// A quiet interjection may be masked by playback in the broadband meter.
// Check for a burst of energy at frequencies that the reference can't
// explain. Run this extra check only on likely echoes. It can only KEEP
// speech. Reuse one 20 ms window to bound the worklet's main-thread cost.
const hann = Float32Array.from({ length: 80 }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / 79))
const tones = Float64Array.from({ length: 32 }, (_, i) => 2 * Math.cos((2 * Math.PI * (i + 2)) / 80))
function independentVoice(input, residual, floor) {
  const near = new Float32Array(80)
  const far = new Float32Array(80)
  const ring = new Float64Array(4)
  // Squared Hann weights sum to 29.625. Four samples per sub-band sample.
  const noise = (floor / 320) * 29.625 * 4
  let sum = 0
  for (let frame = 0; (frame + 1) * 320 <= input.length; frame++) {
    for (let i = 0; i < 80; i++) {
      const j = 320 * frame + 4 * i
      const y = residual[j] + residual[j + 1] + residual[j + 2] + residual[j + 3]
      const x = input[j] + input[j + 1] + input[j + 2] + input[j + 3]
      near[i] = y * hann[i]
      far[i] = (x - y) * hann[i]
    }
    // Goertzel bins on 4 kHz samples, from 100 through 1650 Hz.
    let first = 0,
      second = 0
    for (const coeff of tones) {
      let a = 0,
        b = 0,
        c = 0,
        d = 0
      for (let j = 0; j < 80; j++) {
        const y = near[j] + coeff * a - b
        const x = far[j] + coeff * c - d
        b = a
        a = y
        d = c
        c = x
      }
      const left = a * a + b * b - coeff * a * b
      const removed = c * c + d * d - coeff * c * d
      const strength = left / (noise + removed * 0.0005)
      if (strength > first) {
        second = first
        first = strength
      } else second = Math.max(second, strength)
    }
    // Pool the two strongest bins over 80 ms, including brief stops
    // between syllables. Discard neither the prefix nor the quiet tail.
    const at = frame % 4
    const value = Math.sqrt(first + second)
    sum += value - ring[at]
    ring[at] = value
    if (sum > 4 * 12) return true
  }
  return false
}

// Echo subtraction can leave a quiet but still intelligible copy. Reject
// a turn only when a verified path explains almost the entire signal.
// A short independent burst must still reach ASR at its residual level,
// even if the rest of the turn contains nothing except system playback.
function playbackOnly(input, residual) {
  if (input.length < 6400) return false
  const before = energy(input)
  if (!before || energy(residual) > before * 0.016) return false
  const frames = []
  const n = 320
  for (let i = 0; i < input.length; i += n) frames.push(energy(residual.subarray(i, i + n)))
  const floor = Math.max(n * 100, frames.toSorted((a, b) => a - b)[Math.floor(frames.length * 0.2)])
  let recent = 0
  let burst = 0
  for (let i = 0; i < frames.length; i++) {
    const x = energy(input.subarray(i * n, (i + 1) * n))
    const y = frames[i]
    const independent = y > floor * 3 && y > x * 0.08
    recent = independent ? recent + 1 : Math.max(0, recent - 1)
    burst = y > floor * 12 && (y > x * 0.02 || y > floor * 20) ? burst + 1 : Math.max(0, burst - 1)
    if (recent >= 10 || burst >= 5) return false
  }
  return !independentVoice(input, residual, floor)
}

// A remote voice can start the microphone gate seconds before a local
// interruption. Only adjust the displayed onset of a completed line.
// Check overlapping windows and keep the whole waveform for recognition.
function check(frame, input, samples) {
  if (playbackOnly(input, samples)) return true
  if (frame.event !== 'final') return false
  const step = 16 * 480
  for (let end = step * 2; end + step <= samples.length; end += step) {
    if (!playbackOnly(input.subarray(end - 2 * step, end), samples.subarray(end - 2 * step, end))) break
    frame.leadingMs = (end - step) / 16
  }
  return false
}

// Paired 20 ms capture packets. The detector and first previews never wait
// for the other input. Apply corrections only to copies that leave the gate.
// Pause starts a new timeline, a stalled channel disables subtraction.
export function liveEcho(maximumMs) {
  const size = 320
  const pending = [[], []]
  const back = new Float32Array(history)
  const patches = []
  let through = 0,
    captured = 0,
    disabled = false
  const { apply, project, delay } = echoPath((start, samples, lag) => patches.push({ start, samples, lag }))
  function correct(frame, endSample = captured) {
    const { samples, carryMs = 0, event } = frame
    if (disabled || !samples || !patches.length) return
    const input = samples.slice()
    const start = endSample - carryMs * 16 - samples.length
    for (const patch of patches) {
      const offset = patch.start - start
      if (offset >= samples.length || offset + block <= 0) continue
      copyPcm(samples, Math.max(0, offset), patch.samples.subarray(Math.max(0, -offset)))
    }
    if (start + samples.length <= through) return check(frame, input, samples)
    const ref = new Float32Array(history + pending[1].length * size)
    ref.set(back)
    for (const [i, span] of pending[1].entries()) ref.set(span, history + i * size)
    project(samples.subarray(Math.max(0, through - start)), ref.subarray(Math.max(0, start - through)))
    // A preview may have up to 960 ms of unverified audio. Omit that
    // suffix only for the preview decision. The final checks every sample.
    const end = event === 'partial' ? Math.max(0, through - start) : samples.length
    return check(frame, input.subarray(0, end), samples.subarray(0, end))
  }

  // If an already verified playback path arrives later than the pause
  // that ended a sentence, allow just the missing tail to catch up.
  // This never stalls the recorder, VAD, previews or the other input.
  let waiting
  function drain() {
    waiting?.finish()
  }
  function complete(frame) {
    drain()
    const target = captured - 16 * ((frame.carryMs || 0) + (frame.quiet || 0)) + delay() + 80
    const remaining = target - through - pending[1].length * size
    if (disabled || !delay() || remaining <= 0) return correct(frame)
    const end = captured
    return new Promise((resolve) => {
      const finish = () => {
        if (waiting?.finish !== finish) return
        clearTimeout(timer)
        waiting = null
        resolve(correct(frame, end))
      }
      const timer = setTimeout(finish, Math.min(300, Math.ceil(remaining / 16) + 45))
      waiting = { target, finish }
    })
  }
  return {
    push(index, pcm) {
      if (disabled) return
      if (pcm.length !== size || pending[index].length >= 64) {
        disabled = true
        drain()
        patches.length = pending[0].length = pending[1].length = 0
        return
      }
      if (index === 0) captured += pcm.length
      pending[index].push(pcm)
      while (pending[0].length * size >= block && pending[1].length * size >= block + ahead) {
        const ref = new Float32Array(history + block + ahead)
        const mic = new Float32Array(block)
        ref.set(back)
        for (let i = 0; i < block / size; i++) mic.set(pending[0][i], i * size)
        for (let i = 0; i < (block + ahead) / size; i++) ref.set(pending[1][i], history + i * size)
        apply(through, mic, ref)
        back.set(ref.subarray(block, block + history))
        for (const queue of pending) queue.splice(0, block / size)
        through += block
      }
      if (waiting && through + pending[1].length * size >= waiting.target) drain()
      while (patches.length && patches[0].start + block <= captured - maximumMs * 16) patches.shift()
    },
    correct,
    complete,
    drain,
    // A confirmed copy in the room establishes when remote speech was
    // already audible. Require multiple matches inside this exact line.
    // The live clock can move back to that time. Stored audio, player
    // seek times and unrelated microphone utterances are unaffected.
    playbackLead({ samples, carryMs = 0 }) {
      if (disabled) return 0
      const end = through + pending[1].length * size - carryMs * 16
      const start = end - samples.length
      const shifts = []
      for (const p of patches) {
        if (p.lag == null) continue
        const at = p.start + p.lag
        if (at >= start && at + block <= end) shifts.push(p.lag)
      }
      if (shifts.length < 2) return 0
      shifts.sort((a, b) => a - b)
      const middle = shifts[shifts.length >> 1]
      if (middle <= 0 || shifts.filter((v) => Math.abs(v - middle) < 16).length <= shifts.length / 2) return 0
      return Math.round(middle / 16)
    },
  }
}
