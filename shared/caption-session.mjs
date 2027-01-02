import { liveEcho } from './meeting-echo.mjs'
import { VoiceActivity, meetingGate, createMeetingFilter } from './voice-activity.mjs'
import { correctSpeech } from './speech.mjs'

const minimumStream = 16000 * 1.6

// One queue per take. Live capture and paced offline evaluation feed this
// same scheduler. The recorder never waits on the recognizer to save audio.
export function createCaptionSession({
  language,
  terms,
  precision = false,
  separateInputs = false,
  onPartial,
  onLine,
  onWarning,
  elapsed,
  transcribeSamples,
}) {
  const controller = new AbortController()
  const signal = controller.signal
  let paused = false
  let draining = false
  let pending = 0
  let samplesQueued = 0
  let lastWarning = -Infinity
  let queue = Promise.resolve()
  const awaiting = new Map()
  let echo = separateInputs && liveEcho(meetingGate.maximum)
  const previewStep = separateInputs ? minimumStream : 16000 * 0.88
  const gateOptions = separateInputs
    ? { ...meetingGate, highpass: false, quietSilence: 0 }
    : precision
      ? { ...meetingGate, previewMs: 460 }
      : meetingGate
  const lanes = (separateInputs ? ['mic', 'system'] : [null]).map((channel) => ({
    channel,
    highpass: separateInputs ? createMeetingFilter() : null,
    gate: new VoiceActivity(),
    preview: null,
    candidate: null,
    textGeneration: null,
    text: '',
    stream: null,
    lastRefined: 0,
  }))
  const warn = () => {
    if (!signal.aborted && !draining && Date.now() - lastWarning > 15000) {
      lastWarning = Date.now()
      onWarning('本机字幕处理较慢，原声继续录制，结束后会从原音重新转写。')
    }
  }

  function enqueue(lane, frame, queuedMs = 0) {
    const early = lane.candidate
    lane.candidate = null
    const probe = lane.preview
    lane.preview = null
    const stream = lane.stream
    lane.stream = null
    lane.lastRefined = 0
    if (frame?.event !== 'final') {
      if (lane.text) partial(lane, '')
      return
    }
    const playback = lane.channel === 'mic' && echo.complete(frame)
    if (playback === true) {
      if (lane.text) partial(lane, '')
      return
    }
    // Nearby voices in one 160 ms echo block can trigger VAD at different
    // times. Compensate only the excess over that uncertainty.
    const lead = lane.channel === 'system' ? Math.max(0, echo.playbackLead(frame) - 160) : 0
    const startMs = Math.max(
      0,
      Math.round(elapsed() - queuedMs - frame.duration - (frame.carryMs || 0) - lead),
    )
    // Bound queued PCM to 2.88 MB. Under pressure, use the short local pass
    // for the backlog first, instead of dropping the fifth and later phrases.
    if (samplesQueued + frame.samples.length > 90 * 16000) {
      if (lane.text) partial(lane, '')
      return warn()
    }
    // Keep the last preview legible until this turn has a replacement.
    // A new turn can already have a preview, even with identical text.
    // A preview already being decoded can fill its original slot while
    // the final is in the queue. Only use cumulative, single-input PCM
    // that fits before the real cut. A pause or final removes the slot.
    const slot = {}
    if (probe && !separateInputs && probe.length <= frame.samples.length) probe.slot = slot
    if (lane.text || probe?.slot) {
      awaiting.set(slot, lane.text)
      lane.text = ''
      lane.textGeneration = null
    }
    samplesQueued += frame.samples.length
    pending++
    queue = queue
      .then(async () => {
        if (playback && (await playback)) return
        if (signal.aborted) return
        const quick = pending > 4
        if (quick) warn()
        const reuse = early && early.samples === frame.samples ? await early.decoding : null
        if (signal.aborted) return
        const result =
          reuse ??
          (await transcribeSamples(frame.samples, {
            language,
            caption: true,
            signal,
            final: !quick,
            details: true,
            stream: quick ? null : stream,
            terms,
          }))
        const text = typeof result === 'string' ? result : result.text
        if (signal.aborted || !text) return
        // Both signals describe the same prefix. Never add them twice.
        const hint = result?.leadingMs
        const voice =
          lane.channel && Number.isInteger(hint) && hint > 0 && hint <= 520 && hint < frame.duration
        onLine({
          startMs: startMs + Math.max(frame.leadingMs || 0, voice ? hint : 0),
          endMs: startMs + frame.duration,
          text: correctSpeech(text, terms),
          id: crypto.randomUUID(),
          ...(result.reviewReason && { reviewReason: result.reviewReason }),
          ...(lane.channel && { inputChannel: lane.channel }),
        })
      })
      .catch(warn)
      .finally(() => {
        if (awaiting.delete(slot) && !signal.aborted && !paused && !draining) render()
        pending--
        samplesQueued -= frame.samples.length
      })
  }

  function partial(lane, text) {
    lane.text = text
    lane.textGeneration = text ? lane.gate.generation : null
    render()
  }

  function render() {
    onPartial([...awaiting.values(), ...lanes.map((l) => l.text)].filter(Boolean).join(' · '))
  }

  async function probe(lane, frame) {
    if (lane.preview || pending > 1) return
    // Send the first short preview quickly. On one input only, shorten
    // the interval once a speaker has been talking for five seconds.
    // Each request includes every sample since the start of the turn.
    const refine =
      precision && lane.textGeneration === frame.generation && frame.samples.length >= minimumStream
    if (refine) {
      // Near the cap a full-window preview can still be decoding when
      // the final arrives, and the final may roll back to an earlier pause.
      if (
        frame.samples.length + minimumStream > meetingGate.maximum * 16 ||
        frame.samples.length - lane.lastRefined <
          (frame.samples.length < 5 * 16000 ? minimumStream : previewStep)
      )
        return
      lane.stream ??= crypto.randomUUID()
      lane.lastRefined = frame.samples.length
    }
    const request = { length: frame.samples.length, slot: null }
    if (lane.channel === 'mic' && echo.correct(frame)) {
      if (lane.text) partial(lane, '')
      return
    }
    lane.preview = request
    try {
      const text = await transcribeSamples(frame.samples, {
        language,
        caption: true,
        signal,
        terms,
        stream: refine ? lane.stream : null,
      })
      if (draining || signal.aborted || paused || !text) return
      if (lane.preview === request && lane.gate.generation === frame.generation) {
        partial(lane, correctSpeech(text, terms))
      } else if (awaiting.has(request.slot)) {
        awaiting.set(request.slot, correctSpeech(text, terms))
        render()
      }
    } catch {
      warn()
    } finally {
      if (lane.preview === request) lane.preview = null
    }
  }

  function flush() {
    for (const lane of lanes) {
      enqueue(lane, lane.gate.finish())
      lane.text = ''
      lane.textGeneration = null
    }
    if (echo) echo.drain()
    awaiting.clear()
    onPartial('')
  }

  return {
    push(data, index = 0, queuedMs = 0) {
      if (draining || signal.aborted || paused) return
      const lane = lanes[index]
      if (echo) {
        // Keep independent high-pass state and the original frame clock.
        // The voice detector sees the unmodified input even in double talk.
        data = lane.highpass(data.pcm)
        echo.push(index, data.pcm)
      }
      const result = lane.gate.push(data, gateOptions)
      if (result?.event === 'candidate' && !pending && !lane.candidate && !lane.preview) {
        // Start at the ordinary endpoint, but never publish this result
        // unless the gate returns the identical, unextended PCM object.
        const decoding = transcribeSamples(result.samples, {
          language,
          terms,
          signal,
          caption: true,
          details: true,
          final: true,
          stream: lane.stream,
        }).catch(() => null)
        lane.candidate = { samples: result.samples, decoding }
      }
      if (result?.event === 'partial') void probe(lane, result)
      if (result?.event === 'final' || result?.event === 'empty') {
        enqueue(lane, result, queuedMs)
      }
    },
    pause(value) {
      if (draining || signal.aborted || paused === value) return
      paused = value
      if (paused) {
        flush()
        if (echo) {
          echo = liveEcho(meetingGate.maximum)
          for (const lane of lanes) lane.highpass = createMeetingFilter()
        }
      }
    },
    finish() {
      if (!draining && !signal.aborted) {
        draining = true
        flush()
      }
      return queue
    },
    stop() {
      if (signal.aborted) return
      awaiting.clear()
      controller.abort()
      if (echo) echo.drain()
    },
  }
}
