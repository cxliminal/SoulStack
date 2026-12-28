// No Folia application stores, plug-ins, remote pages or native sidecars run in this window.
export const adapters = {
  'src/components/visualizer/videoLayer/VideoLayer.tsx': 'export default () => null',
  'src/mods/folium/registries/stageLayers.tsx': 'export const FoliumStageLayerSlot = () => null',
  'src/hooks/useReducedMotionFor.ts':
    'export const useReducedMotionFor = () => false; export default useReducedMotionFor',
  'src/components/visualizer/usePlayerChrome.tsx': `
    const noop = () => {}
    const pointer = { move: noop, down: noop, leave: noop, cancel: noop }
    export const usePlayerChrome = () => ({pointer, backButton: null})
    export const withoutPlayerChrome = props => props`,
  'src/hooks/usePlayerBottomBarBottomPx.ts': `
    export const usePlayerSubtitleBottomPx = hidden => hidden ? 22 : 'var(--controls-height)'
    export const usePlayerSubtitleYieldsToDock = () => false`,
  'src/stores/useVisualizerSettingsStore.ts':
    "export { useVisualizerSettingsStore } from '/beat-settings.ts'",
  'src/services/analysis/modelAvailability.ts': `
    // When requested, the host obtains the models. Availability/errors are
    // shown on the host's smart beat switch, outside the sandbox.
    const available = { htdemucs_gpu: true }
    export const modelsPresent = () => available, subscribeModelAvailability = () => () => {}`,
  'src/stores/useAppViewStore.ts': 'export const useAppViewStore = select => select({view:"player"})',
  'src/stores/usePlayerChromeSettingsStore.ts':
    'export const usePlayerChromeSettingsStore = select => select({transparentPlayerBackground: document.body.classList.contains("video"), enablePlayerPageNativeBlur:false})',
  'src/stores/useVideoLayerSettingsStore.ts':
    'export const useVideoLayerSettingsStore = select => select({videoLayerEnabled:false})',
  'src/services/fontStrokes/index.ts': "export * from '/strokes.ts'",
  'src/stores/visualizerSettingsPersistence.ts':
    'export const readStoredTuning = adapter => adapter.defaults',
  'src/services/db.ts': "export { getFromCache, saveToCache, removeFromCache } from '/assets.ts'",
  'src/services/analysis/beatThis.ts': 'export const MEL_BANDS = 128',
  'src/services/analysis/drumHits.ts':
    "export const DRUM_KICK = 0, DRUM_SNARE = 1, DRUM_HAT = 2; export {getDrumHits} from '/beat-settings.ts'",
  'src/i18n/config.ts': "export { default } from 'i18next'",
  'src/components/visualizer/backgrounds/url/UrlBackgroundLayer.tsx': 'export default () => null',
}

// Use Folia's two typography groups with their original controls and state. The host
// already supplies the live picture, navigation, reset button and other tabs.
// Fail at build time if the pinned panel no longer has these boundaries.
export function typographyGroups(code) {
  function section(start, end) {
    const offset = code.indexOf(start)
    const stop = code.indexOf(end, offset + start.length)
    if (offset < 0 || stop < 0) throw new Error('Unknown Folia typography panel: ' + start)
    return code.slice(offset, stop)
  }
  return [
    section('import React', 'import { StudioColumnBody'),
    section('import { percent', 'import { VIS_PLAYGROUND_SECTION_LABEL_KEYS'),
    section('import { FontTiles', 'import type { StyleDraft'),
    section('interface PresetOption', 'const drawBackground'),
    section('const VisPlaygroundSettingsPanel:', '// Mod backgrounds'),
    section('const fontScaleMarks =', '// What the one "default"'),
    'return <>',
    section("{activeSection === 'common' &&", `<Row label={t('options.previewText')}`),
    section(
      "<Row\n                                label={t('options.fontFamily')}",
      '</div>\n            </StudioColumnBody>',
    ).replace(
      '<Value tip={subtitleFontFamily ?? undefined}>{subtitleFontFamily}</Value>',
      '<Value tip={currentFontLabel}>{currentFontLabel}</Value>',
    ),
    '</> }; export default VisPlaygroundSettingsPanel',
  ].join('\n')
}
