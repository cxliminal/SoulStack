// Downmix to 16 kHz in the audio thread. Average each resampling interval,
// carrying fractional samples across render quanta (including 44.1 kHz).
// Transfer 20 ms at a time so responsiveness is independent of display FPS.
class SoulStackPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super()
    this.step = sampleRate / 16000
    this.remaining = this.step
    this.accumulator = 0
    this.packet = new Int16Array(320)
    this.index = 0
    this.energy = 0
    this.peak = 0
  }

  process(inputs) {
    const channels = inputs[0]
    if (!channels?.length) return true
    for (let i = 0; i < channels[0].length; i++) {
      let value = 0
      for (let c = 0; c < channels.length; c++) value += channels[c][i]
      value /= channels.length
      let available = 1
      while (available > 1e-8) {
        const part = Math.min(available, this.remaining)
        this.accumulator += value * part
        this.remaining -= part
        available -= part
        if (this.remaining > 1e-8) continue
        const s = Math.min(1, Math.max(-1, this.accumulator / this.step))
        this.energy += s * s
        this.peak = Math.max(this.peak, Math.abs(s))
        this.packet[this.index++] = Math.round(s < 0 ? s * 32768 : s * 32767)
        this.remaining = this.step
        this.accumulator = 0
        if (this.index === this.packet.length) {
          const pcm = this.packet
          this.port.postMessage({ pcm, rms: Math.sqrt(this.energy / pcm.length), peak: this.peak }, [
            pcm.buffer,
          ])
          this.packet = new Int16Array(320)
          this.index = this.energy = this.peak = 0
        }
      }
    }
    return true
  }
}
registerProcessor('soulstack-pcm', SoulStackPcmProcessor)
