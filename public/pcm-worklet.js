// Static AudioWorkletProcessor served from /pcm-worklet.js (100% CSP default-src 'self' compliant).
// Resamples hardware mic input (44.1kHz / 48kHz / 16kHz) into 16kHz mono Int16 PCM + RMS volume.
class SoulStackPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.targetRate = 16000
    this.ratio = sampleRate / this.targetRate
    this.carry = 0
  }

  process(inputs) {
    const channel = inputs[0]?.[0]
    if (!channel || channel.length === 0) return true

    let sumSq = 0
    for (let i = 0; i < channel.length; i++) {
      const s = channel[i]
      sumSq += s * s
    }
    const rms = Math.sqrt(sumSq / channel.length)

    const out = []
    let pos = this.carry
    while (pos < channel.length) {
      const idx = Math.floor(pos)
      const frac = pos - idx
      const s0 = channel[idx]
      const s1 = idx + 1 < channel.length ? channel[idx + 1] : s0
      const sample = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac))
      out.push(sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff))
      pos += this.ratio
    }
    this.carry = pos - channel.length

    if (out.length > 0) {
      const pcm = new Int16Array(out)
      this.port.postMessage({ rms, pcm }, [pcm.buffer])
    } else {
      this.port.postMessage({ rms })
    }
    return true
  }
}

registerProcessor('soulstack-pcm', SoulStackPcmProcessor)
