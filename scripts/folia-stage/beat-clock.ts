// The equivalent of useBeatFxTrack on Folia's web surface. The parent can
// send previously computed events or analyse its local file outside the frame.
import { useLayoutEffect } from 'react'
import {
  liveBeatEffectStrength,
  liveBeatEffects,
  type BeatClockSettings,
} from './src/components/visualizer/beatClockTargets'
import {
  resolveBeatEffectSetting,
  beatEffectPartId,
  resolveBeatEffectPartStrength,
} from './src/services/beatFx/beatEffects'
import {
  beginBeatFxTrack,
  setBeatFxEvents,
  setBeatFxIntensities,
  setBeatFxLiveEffects,
  stopBeatFx,
  tickBeatFx,
} from './src/services/beatFx/beatFxLive'
import { rememberVocalEnvelope, type VocalEnvelope } from './src/services/analysis/vocalEnvelope'
import type { DrumHits } from './src/services/analysis/drumHitPicking'
import type { BeatFxEvent } from './src/services/beatFx/clock'
import { setDrumHits, useVisualizerSettingsStore } from './beat-settings'

let key = ''
let active = false
export function beginTrack(sequence: number) {
  key = String(sequence)
  setDrumHits(key, null)
  stopBeatFx()
  beginBeatFxTrack(key)
}
export function receiveAnalysis(result: {
  events?: BeatFxEvent[]
  trackScale?: number
  hits?: DrumHits | null
  envelope?: VocalEnvelope
}) {
  if (result.events) setBeatFxEvents(key, result.events, 'beat_this', undefined, result.trackScale)
  if (result.envelope) {
    setDrumHits(key, result.hits ?? null)
    void rememberVocalEnvelope(key, result.envelope)
  }
}
export function syncBeats(currentTime: number, paused: boolean, latency = 0) {
  if (active)
    tickBeatFx(
      { currentTime, paused, ended: false } as HTMLMediaElement,
      { outputLatency: latency } as AudioContext,
    )
}

export function useBeatClock(config: Omit<BeatClockSettings, 'smartBeat'>, reduced: boolean) {
  const smartBeat = useVisualizerSettingsStore((state) => state.smartBeat)
  const settings = { ...config, smartBeat }
  const effects = reduced ? [] : liveBeatEffects(settings)
  const beats = effects.some((effect) => effect.source === 'beats')
  const stems = effects.some((effect) => effect.source === 'stems' || effect.source === 'drums')
  const strength = beats ? liveBeatEffectStrength(settings, 'beats') : 0
  const strengths: Record<string, number> = {}
  for (const effect of effects) {
    const setting = resolveBeatEffectSetting(smartBeat, effect.id)
    strengths[effect.id] = setting.strength
    for (const part of effect.parts ?? [])
      strengths[beatEffectPartId(effect.id, part.key)] = resolveBeatEffectPartStrength(setting, part.key)
  }
  useLayoutEffect(() => {
    setBeatFxIntensities(strength, strength)
    setBeatFxLiveEffects(strengths)
    if (active && !effects.length) {
      stopBeatFx()
      beginBeatFxTrack(key)
    }
    active = effects.length > 0
  })
  return { beats, stems }
}
