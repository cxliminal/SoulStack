// Downmix to 16 kHz in the audio thread. Average each resampling interval,
// carrying fractional samples across render quanta (including 44.1 kHz).
// Transfer 20 ms at a time so responsiveness is independent of display FPS.
// Speech may be mixed with high-frequency system audio. A box average
// alone aliases that energy into the words. This windowed-sinc decimator
// has 1.25 ms group delay, exact integer clocking, and no per-sample
// allocations. Only compute the fractional phases used by the input.
class MeetingResampler {
  constructor(rate) {
    this.rate = rate
    const half = Math.ceil(rate / 800)
    const taps = 2 * half + 1
    const cutoff = (2 * 7200) / rate
    const phases = rate % 16000 === 0 ? 1 : 160
    this.bank = []
    for (let p = 0; p < phases; p++) {
      const weights = new Float32Array(taps)
      let sum = 0
      for (let i = 0; i < taps; i++) {
        const t = Math.PI * (i - half - p / phases)
        const window = 0.5 - 0.5 * Math.cos((Math.PI * i) / half)
        weights[i] = window * (t === 0 ? cutoff : Math.sin(t * cutoff) / t)
        sum += weights[i]
      }
      for (let i = 0; i < taps; i++) weights[i] /= sum
      this.bank.push(weights)
    }
    this.samples = new Float32Array(2 * taps)
    this.pos = 0
    this.phase = 0
  }

  push(value) {
    const taps = this.samples.length / 2
    if (!this.pos) this.pos = taps
    const pos = --this.pos
    this.samples[pos] = this.samples[pos + taps] = value
    this.phase += 16000
    if (this.phase < this.rate) return
    this.phase -= this.rate
    const weights = this.bank[Math.floor((this.phase * this.bank.length) / 16000)]
    let out = 0
    for (let i = 0; i < taps; i++) out += this.samples[pos + i] * weights[i]
    return out
  }
}

class PcmChannel {
  constructor(meeting) {
    if (meeting && sampleRate > 16000) this.filter = new MeetingResampler(sampleRate)
    this.packet = new Int16Array(320)
    this.accumulator = 0
    this.energy = 0
    this.peak = 0
  }

  append(i, value) {
    const s = Math.min(1, Math.max(-1, value))
    this.energy += s * s
    this.peak = Math.max(this.peak, Math.abs(s))
    this.packet[i] = Math.round(s < 0 ? s * 32768 : s * 32767)
  }

  finish() {
    const pcm = this.packet
    const frame = { pcm, rms: Math.sqrt(this.energy / pcm.length), peak: this.peak }
    this.packet = new Int16Array(320)
    this.energy = this.peak = 0
    return frame
  }
}

class SoulStackPcmProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super()
    const { meeting, separateInputs } = options?.processorOptions || {}
    this.timed = !!meeting
    this.input = new PcmChannel(meeting)
    if (meeting && separateInputs) this.system = new PcmChannel(meeting)
    this.step = sampleRate / 16000
    this.remaining = this.step
    this.index = 0
  }

  process(inputs) {
    const channels = inputs[0]
    if (!channels?.length) return true
    const { input, system } = this
    for (let i = 0; i < channels[0].length; i++) {
      let value = channels[0][i]
      const other = system ? (channels[1]?.[i] ?? 0) : 0
      if (!system && channels.length > 1) {
        for (let c = 1; c < channels.length; c++) value += channels[c][i]
        value /= channels.length
      }
      if (input.filter) {
        const filtered = input.filter.push(value)
        const playback = system?.filter.push(other)
        if (filtered !== undefined) this.append(filtered, playback, i)
        continue
      }
      let available = 1
      while (available > 1e-8) {
        const part = Math.min(available, this.remaining)
        input.accumulator += value * part
        if (system) system.accumulator += other * part
        this.remaining -= part
        available -= part
        if (this.remaining > 1e-8) continue
        this.append(input.accumulator / this.step, system && system.accumulator / this.step, i)
        input.accumulator = 0
        if (system) system.accumulator = 0
        this.remaining = this.step
      }
    }
    return true
  }

  append(value, playback, index) {
    this.input.append(this.index, value)
    if (this.system) this.system.append(this.index, playback)
    if (++this.index !== 320) return
    this.index = 0
    const frame = this.input.finish()
    const buffers = [frame.pcm.buffer]
    // One clock and one port. A busy UI cannot deliver a burst of just
    // one input and overflow the live echo canceller's reference window.
    if (this.timed) frame.audioTime = currentTime + (index + 1) / sampleRate
    if (this.system) {
      frame.system = this.system.finish()
      buffers.push(frame.system.pcm.buffer)
    }
    this.port.postMessage(frame, buffers)
  }
}
registerProcessor('soulstack-pcm', SoulStackPcmProcessor)
