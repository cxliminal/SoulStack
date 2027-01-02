import { createCaptionSession } from '../shared/caption-session.mjs'
import { transcribeSamples } from './local-speech.mjs'

// Split only channels whose origin is known. A normal stereo microphone
// stays one source. Never downmix two people speaking at the same time.
export async function localCaptions(ctx, src, options) {
  await ctx.audioWorklet.addModule('/pcm-worklet.js?meeting=3')
  const separateInputs = !!options.separateInputs
  const frameSeconds = 0.02
  const boundaries = []
  let worklet, finishing, timer
  let paused = false,
    through = ctx.currentTime ?? 0,
    from = -Infinity
  const session = createCaptionSession({
    ...options,
    transcribeSamples,
    elapsed: () => boundaries[0]?.elapsed ?? options.elapsed(),
    onPartial: (text) => {
      if (!finishing) options.onPartial(text)
    },
  })
  function detach() {
    if (!worklet) return
    worklet.port.onmessage = null
    try {
      src.disconnect(worklet)
      worklet.disconnect()
    } catch {}
    worklet = null
  }

  // A click can overtake worklet messages, even across a quick pause and
  // resume. Order the controls by the audio clock. Keep the recorder's
  // elapsed time at each boundary for line positions (it skips pauses).
  function advance(before) {
    while (boundaries.length && boundaries[0].at < before - 1e-6) {
      const { action, at } = boundaries[0]
      action(at)
      boundaries.shift()
    }
    if (!boundaries.length) {
      clearTimeout(timer)
      timer = null
    }
  }
  function ordered(action) {
    if (!worklet) return action(through)
    boundaries.push({ at: ctx.currentTime ?? through, elapsed: options.elapsed(), action })
    advance(through + frameSeconds)
    // A closing audio context or unplugged device may send no more frames.
    // Start the timeout only after this UI task yields. Otherwise a busy
    // handler can consume the full interval before the port runs even once.
    if (boundaries.length) {
      clearTimeout(timer)
      timer = setTimeout(() => {
        timer = setTimeout(() => advance(Infinity), 150)
      }, 10)
    }
  }
  try {
    worklet = new AudioWorkletNode(ctx, 'soulstack-pcm', {
      numberOfOutputs: 0,
      ...(separateInputs && {
        channelCount: 2,
        channelCountMode: 'explicit',
        channelInterpretation: 'discrete',
      }),
      processorOptions: { meeting: true, separateInputs },
    })
    worklet.port.onmessage = ({ data }) => {
      const now = ctx.currentTime ?? through
      if (!Number.isFinite(data.audioTime) && boundaries.length) return
      through = data.audioTime ?? now
      if (boundaries.length) advance(through)
      if (!worklet) return
      // Drop a frame straddling resume. It contains paused audio.
      if (through - frameSeconds >= from - 1e-6) {
        const end = Math.min(now, boundaries[0]?.at ?? now)
        const queuedMs = Math.max(0, Math.round((end - through) * 1000))
        session.push(data, 0, queuedMs)
        if (separateInputs) session.push(data.system, 1, queuedMs)
      }
      if (boundaries.length) advance(through + frameSeconds)
    }
    src.connect(worklet)
  } catch (error) {
    detach()
    session.stop()
    throw error
  }
  return {
    pause(value) {
      if (!worklet || finishing || paused === value) return
      paused = value
      ordered((at) => {
        if (!value) from = ctx.currentTime == null ? -Infinity : at
        session.pause(value)
      })
    },
    finish() {
      if (finishing) return finishing
      const done = Promise.withResolvers()
      finishing = done.promise
      options.onPartial('')
      ordered(() => {
        detach()
        done.resolve(session.finish())
      })
      return finishing
    },
    stop() {
      detach()
      session.stop()
      advance(Infinity)
    },
  }
}
