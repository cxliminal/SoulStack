import { acquireAudioSession } from './meeting-capture.mjs'
export { localCaptions } from './meeting-captions.mjs'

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
  const retain = (stream, muteTrack = true) => {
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
      if (!muteTrack) continue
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
    let pauseTail
    const pause = (value, onQuiet) => {
      for (const fn of pauseList) fn(value)
      if (!value || !onQuiet) return pauseTail
      // An immediate resume or stop supersedes this pause. The actual
      // inputs are already muted, only the output may need to drain.
      const current = pauseTail
      if (!current) onQuiet()
      else
        current
          .then(() => {
            if (!closed && pauseTail === current) onQuiet()
          })
          .catch(() => {
            if (!closed) onLost?.()
          })
      return current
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
    // The native tap batches about 60 ms before sending. Give its next
    // packet a little slack on the audio clock, and delay the microphone
    // on the same clock to compensate for the packet and playout buffers.
    // Browser captures already arrive as two MediaStreams.
    const packetLead = separateInputs && !display ? 0.16 : 0.1
    const micDelay = separateInputs && !display ? packetLead + 0.04 : 0
    let finishInput
    if (separateInputs) {
      const lanes = ctx.createChannelMerger(2)
      const input = ctx.createMediaStreamSource(mic)
      if (micDelay) {
        const delay = ctx.createDelay(1)
        delay.delayTime.value = micDelay
        input.connect(delay).connect(lanes, 0, 0)
      } else input.connect(lanes, 0, 0)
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
        // A delayed burst can queue more than one second at once. Never
        // restart inside audio already accepted on this timeline.
        // Give the first packet room for jitter. A late batch is already
        // buffered upstream. Start it on the next render quanta instead
        // of adding the whole initial lead to the permanent track skew.
        const now = ctx.currentTime
        if (!cursor) cursor = now + packetLead
        else if (cursor < now) cursor = now + 0.012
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
      const waitForPackets = () => {
        if (closed || (!cursor && !micDelay)) return
        const end = Math.max(cursor, micDelay ? ctx.currentTime + micDelay : 0) + 0.06
        // Keep the pause boundary fixed on quick resume. On a suspended
        // audio clock stop waiting after one interval without progress.
        return new Promise((resolve) => {
          const wait = () => {
            const now = ctx.currentTime
            const ms = Math.ceil((end - now) * 1000)
            if (ms <= 0 || closed) return resolve()
            setTimeout(
              () => {
                if (ms <= 900 || closed || ctx.currentTime <= now) return resolve()
                wait()
              },
              Math.min(ms, 900),
            )
          }
          wait()
        })
      }
      pauseList.push((value) => {
        paused = value
        pauseTail = value ? waitForPackets() : undefined
        const pending = pauseTail
        pending?.then(() => {
          if (pending === pauseTail) clear()
        })
        lastPacket = Date.now()
        try {
          Promise.resolve(hook.postMessage({ action: value ? 'pause' : 'resume', id })).catch(() => {
            if (!closed) onLost?.()
          })
        } catch {
          if (!closed) onLost?.()
        }
      })
      window.addEventListener('soulstack:meeting-audio', receive)
      const monitor = setInterval(() => {
        if (!paused && Date.now() - lastPacket > 6000) {
          onWarning?.('还没有收到系统声音，请确认其他应用正在播放并检查系统音频权限。')
          lastPacket = Date.now()
        }
      }, 3000)
      let stopped = false
      async function releaseInput() {
        if (stopped) return
        stopped = true
        clearInterval(monitor)
        window.removeEventListener('soulstack:meeting-audio', receive)
        // A detached WebKit handler can fail synchronously. Already accepted
        // packets still belong in the recording, even after the bridge closes.
        try {
          await hook.postMessage({ action: 'stop', id })
        } catch {}
      }
      stopList.push(() => {
        void releaseInput()
        clear()
      })
      // Close both sources synchronously. Only PCM received BEFORE stop
      // remains on the Web Audio clock. Let those scheduled frames reach
      // the recorder and caption worklets, with a bound for suspended tabs.
      let tail
      finishInput = () => {
        if (tail) return tail
        for (const track of mic?.getAudioTracks() || []) track.stop()
        void releaseInput()
        tail = paused ? pauseTail : waitForPackets()
        pauseTail = undefined
        return tail
      }
      await hook.postMessage({ action: 'start', id })
      signal?.throwIfAborted()
    }
    return { stream: retain(dest.stream, !!display), cleanup, pause, separateInputs, finishInput }
  } catch (error) {
    cleanup()
    throw error
  }
}
