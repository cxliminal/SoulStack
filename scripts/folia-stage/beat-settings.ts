import { create } from 'zustand'
import { DEFAULT_LYRIC_RENDER_QUALITY } from './src/utils/lyricRenderQuality'
import { DEFAULT_SMART_BEAT_SETTINGS, type SmartBeatMode } from './src/types'
import { resolveSmartBeatSettings, type SmartBeatPatch } from './src/services/beatFx/smartBeatSettings'
import type { DrumHits } from './src/services/analysis/drumHitPicking'

let persist: (value: object) => void
type RendererSettings = {
  lyricRenderQuality: typeof DEFAULT_LYRIC_RENDER_QUALITY
  visualizerFrameRate: 'off'
  smartBeat: typeof DEFAULT_SMART_BEAT_SETTINGS
  handleSetSmartBeat: (patch: SmartBeatPatch) => void
}
export const useVisualizerSettingsStore = create<RendererSettings>((set, get) => ({
  lyricRenderQuality: DEFAULT_LYRIC_RENDER_QUALITY,
  visualizerFrameRate: 'off',
  smartBeat: DEFAULT_SMART_BEAT_SETTINGS,
  handleSetSmartBeat(patch: SmartBeatPatch) {
    const smartBeat = resolveSmartBeatSettings(patch, get().smartBeat)
    set({ smartBeat })
    persist({ effects: smartBeat.effects })
  },
}))

export function restoreBeatSettings(value: SmartBeatPatch | undefined, save: typeof persist) {
  persist = save
  useVisualizerSettingsStore.setState({
    smartBeat: resolveSmartBeatSettings({ mode: 'off', effects: value?.effects }),
  })
}

// The host owns opt-in. Per-effect settings can never cause a model download.
export function setBeatMode(mode: SmartBeatMode) {
  const { smartBeat } = useVisualizerSettingsStore.getState()
  if (mode !== smartBeat.mode)
    useVisualizerSettingsStore.setState({ smartBeat: resolveSmartBeatSettings({ mode }, smartBeat) })
}

let current: { key: string; hits: DrumHits | null } | undefined
export const setDrumHits = (key: string, hits: DrumHits | null) => {
  current = { key, hits }
}
export const getDrumHits = (key: string | null) => (current && current.key === key ? current.hits : null)
