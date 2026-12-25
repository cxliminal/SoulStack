import { speechTargets, practiceLanguages } from '../shared/speech.mjs'
import { VoiceActivity, shouldInterrupt } from '../shared/voice-activity.mjs'
import { normalizeVoiceTranscript } from '../shared/voice.mjs'
import { transcribeSamples } from './local-speech.mjs'

// One speculative request at a time. Partial transcripts may adjust endpointing
// or silence playback, but never reach chat or authorize an action.
export class ListeningTurn {
  gate = new VoiceActivity()
  preview = null
  finishing = false
  reset() {
    this.gate.reset()
    this.preview?.abort()
    this.preview = null
    this.finishing = false
  }
  async probe(frame, { language, echo, onInterrupt, onCaption }) {
    if (this.preview) return
    const controller = (this.preview = new AbortController())
    try {
      const text = normalizeVoiceTranscript(
        await transcribeSamples(frame.samples, { language, signal: controller.signal }),
      )
      if (this.gate.generation !== frame.generation || !text || controller.signal.aborted) return
      if (frame.interrupt) {
        if (!shouldInterrupt(text, echo())) return
        this.gate.interrupt = false
        onInterrupt()
      }
      this.gate.partial = text
      onCaption(text)
    } catch {
      // A failed preview never discards the full audio for the final pass.
    } finally {
      if (this.preview === controller) this.preview = null
    }
  }
  feed(packet, options) {
    if (this.finishing) return
    const frame = this.gate.push(packet, options)
    if (!frame) return
    if (frame.event === 'partial') void this.probe(frame, options)
    if (frame.event === 'final') this.finishing = true
    return frame
  }
}
export const VOICE_SCENES = [
  ['chat', '自由对话', '可查询工作台、记笔记和安排待办，操作沿用你的审批设置。'],
  ['interpret', '双向传译', '中文与目标语言互译，每说完一句就翻译一句。'],
  ['practice', '口语陪练', '用目标语言对话，每轮练习一个表达。'],
  ['interview', '模拟面试', '先告诉我应聘的岗位，我会逐题提问和追问。'],
]

export function speechInput(config, { scene, target }) {
  if (config.sttEngine !== 'local') return config.language
  if (scene === 'interpret') return 'zh-en'
  if (scene === 'practice') return practiceLanguages[target] || 'zh-en'
  return config.language
}

export function speechOutput(config, role, target, direction, voices) {
  const { ttsVoice: voice, ttsEngine: engine, language, ttsRate: rate } = config
  if (!['interpret', 'practice'].includes(role) || engine === 'off') return { voice, engine, language, rate }
  // Written Japanese kanji or Cantonese can look identical to Mandarin.
  // Use the interpreter's explicit direction instead of inferring from script.
  const dest = direction === 'toMandarin' ? 'zh-CN' : speechTargets[target] || language
  const options = voices.filter((v) => v.locale === dest.replace('-', '_'))
  const preferred =
    options.find((v) => v.id === voice) ||
    options.find((v) => ['Samantha', 'Tingting', 'Kyoko', 'Yuna', 'Sinji'].includes(v.shortName)) ||
    options[0]
  return { voice: preferred?.id || voice, engine: preferred ? engine : 'browser', language: dest, rate }
}
