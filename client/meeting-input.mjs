import { acquireAudioSession } from './meeting-capture.mjs'
import { VoiceActivity } from '../shared/voice-activity.mjs'
import { correctSpeech } from '../shared/speech.mjs'
import { transcribeSamples } from './local-speech.mjs'

export function nativeAudio() {
  return window.webkit?.messageHandlers?.soulMeetingAudio
}

export function systemAudioPossible() {
  return !!nativeAudio() || !!navigator.mediaDevices?.getDisplayMedia
}

// System audio in the Mac app comes from an audio-only Core Audio tap. A
// browser needs an explicit screen/tab picker. Video never enters the mixer.
export async function captureSources({ source = 'mic', device = '', onLost, onWarning, signal }) {
  const stopList = [await acquireAudioSession()]
  const pauseList = []
  let closed = false
  const cleanup = () => {
    if (closed) return
    closed = true
    signal?.removeEventListener('abort', cleanup)
    for (const fn of stopList.reverse()) {
      try {
        fn()
      } catch {}
    }
  }
  const retain = (stream) => {
    // Permission prompts may finish after leaving the page. A late stream
    // must be stopped here, even if cleanup already ran while waiting.
    if (closed) {
      for (const track of stream.getTracks()) track.stop()
      throw new DOMException('用户已取消音频采集。', 'AbortError')
    }
    stopList.push(() => stream.getTracks().forEach((track) => track.stop()))
    for (const track of stream.getAudioTracks()) {
      track.addEventListener(
        'ended',
        () => {
          if (!closed) onLost?.()
        },
        { once: true },
      )
      pauseList.push((paused) => {
        track.enabled = !paused
      })
    }
    return stream
  }
  try {
    signal?.addEventListener('abort', cleanup, { once: true })
    signal?.throwIfAborted()
    const browser = source !== 'mic' && !nativeAudio()
    let display
    if (browser) {
      if (!systemAudioPossible()) throw Error('当前环境不支持系统音源，请改用麦克风或导入录音。')
      display = retain(await navigator.mediaDevices.getDisplayMedia({ audio: true, video: true }))
      for (const track of display.getVideoTracks()) track.stop()
      if (!display.getAudioTracks().length) throw Error('没有共享音频，请选择带声音的标签页并勾选共享音频。')
    }
    const mic =
      source === 'system'
        ? null
        : retain(
            await navigator.mediaDevices.getUserMedia({
              audio: {
                echoCancellation: true,
                noiseSuppression: true,
                autoGainControl: true,
                ...(device && { deviceId: { exact: device } }),
              },
            }),
          )
    const pause = (value) => {
      for (const fn of pauseList) fn(value)
    }
    if (source === 'mic') return { stream: mic, cleanup, pause }
    const ctx = new (window.AudioContext || window.webkitAudioContext)()
    stopList.push(() => ctx.close().catch(() => {}))
    await ctx.resume()
    signal?.throwIfAborted()
    const bus = ctx.createGain()
    const dest = ctx.createMediaStreamDestination()
    const limiter = ctx.createDynamicsCompressor()
    limiter.threshold.value = -10
    limiter.ratio.value = 5
    // Leave microphone and remote speech on independent channels. This
    // preserves both sentences when people on the call speak over each other.
    const separateInputs = source === 'both'
    if (separateInputs) {
      const lanes = ctx.createChannelMerger(2)
      ctx.createMediaStreamSource(mic).connect(lanes, 0, 0)
      bus.connect(lanes, 0, 1)
      lanes.connect(limiter)
    } else bus.connect(limiter)
    limiter.connect(dest)
    if (display) ctx.createMediaStreamSource(display).connect(bus)
    else {
      const hook = nativeAudio()
      const id = crypto.randomUUID()
      let cursor = 0
      let paused = false
      let lastPacket = Date.now()
      const chunks = new Set()
      const receive = ({ detail }) => {
        if (closed || paused || detail.id !== id) return
        const bytes = Uint8Array.from(atob(detail.pcm), (char) => char.charCodeAt(0))
        const input = new Float32Array(bytes.buffer)
        const buffer = ctx.createBuffer(1, input.length, detail.rate)
        buffer.copyToChannel(input, 0)
        const node = ctx.createBufferSource()
        chunks.add(node)
        node.onended = () => {
          chunks.delete(node)
          node.disconnect()
        }
        node.buffer = buffer
        node.connect(bus)
        if (cursor < ctx.currentTime || cursor > ctx.currentTime + 0.7) cursor = ctx.currentTime + 0.1
        node.start(cursor)
        cursor += buffer.duration
        lastPacket = Date.now()
      }
      const clear = () => {
        chunks.forEach((chunk) => {
          try {
            chunk.stop()
          } catch {}
        })
        chunks.clear()
        cursor = 0
      }
      pauseList.push((value) => {
        paused = value
        clear()
        lastPacket = Date.now()
        void hook.postMessage({ action: value ? 'pause' : 'resume', id }).catch(() => {
          if (!closed) onLost?.()
        })
      })
      window.addEventListener('soulstack:meeting-audio', receive)
      const monitor = setInterval(() => {
        if (!paused && Date.now() - lastPacket > 6000) {
          onWarning?.('还没有收到系统声音，请确认其他应用正在播放并检查系统音频权限。')
          lastPacket = Date.now()
        }
      }, 3000)
      stopList.push(() => {
        clearInterval(monitor)
        window.removeEventListener('soulstack:meeting-audio', receive)
        clear()
        void hook.postMessage({ action: 'stop', id }).catch(() => {})
      })
      await hook.postMessage({ action: 'start', id })
      signal?.throwIfAborted()
    }
    return { stream: retain(dest.stream), cleanup, pause, separateInputs }
  } catch (error) {
    cleanup()
    throw error
  }
}

// Provisional captions are scoped to this capture. Final speaker IDs and
// corrected timings come from the saved recording, once, after capture.
export async function localCaptions(ctx, src, { language, terms, onPartial, onLine, onWarning, elapsed }) {
  const gate = new VoiceActivity()
  const controller = new AbortController()
  let stopped = false
  let paused = false
  let queue = Promise.resolve()
  let busy = 0
  let preview = false
  let lastWarning = 0
  const warn = () => {
    if (!stopped && Date.now() - lastWarning > 15000) {
      lastWarning = Date.now()
      onWarning('实时字幕暂时跟不上，原声继续录制，结束后可完整转写。')
    }
  }
  function enqueue(frame) {
    if (frame?.event !== 'final') return
    const startMs = Math.max(0, Math.round(elapsed() - frame.duration))
    if (busy >= 4) {
      warn()
      return
    }
    busy++
    queue = queue
      .then(async () => {
        if (stopped) return
        const text = await transcribeSamples(frame.samples, { language, signal: controller.signal, final: true, terms })
        if (stopped || !text) return
        onLine({ startMs, text: correctSpeech(text, terms), id: crypto.randomUUID() })
      })
      .catch(warn)
      .finally(() => {
        busy--
      })
  }
  async function probe(frame) {
    if (preview || busy) return
    preview = true
    try {
      const text = await transcribeSamples(frame.samples, { language, signal: controller.signal })
      if (!stopped && !paused && gate.generation === frame.generation && text)
        onPartial(correctSpeech(text, terms))
    } catch {
      warn()
    } finally {
      preview = false
    }
  }
  await ctx.audioWorklet.addModule('/pcm-worklet.js')
  const worklet = new AudioWorkletNode(ctx, 'soulstack-pcm', { numberOfOutputs: 0 })
  worklet.port.onmessage = ({ data }) => {
    if (stopped || paused) return
    const result = gate.push(data, { silence: 620, maximum: 10500, adaptive: false })
    if (!result) return
    if (result.event === 'partial') void probe(result)
    if (result.event === 'final') {
      enqueue(result)
      onPartial('')
    }
  }
  src.connect(worklet)
  return {
    pause(value) {
      paused = value
      if (value) {
        enqueue(gate.finish())
        onPartial('')
      }
    },
    stop() {
      stopped = true
      controller.abort()
      worklet.port.onmessage = null
      try {
        src.disconnect(worklet)
        worklet.disconnect()
      } catch {}
    },
  }
}
