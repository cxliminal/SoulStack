/* Bridge Folia's registry to an opaque-origin stage. Each upstream declaration
   owns its defaults, validation, merge, reset, image actions and renderer props. */
import { create } from 'zustand'
import { getStoredVisualizerTunings } from './src/components/visualizer/tuningRegistry'
import type { VisualizerTuningSettings } from './src/components/visualizer/tuningDefinition'

const common = {
  opacity: 0.75,
  useCoverColorBg: false,
  disableGeometricBackground: false,
  disableVignette: false,
}
const definitions = getStoredVisualizerTunings()
type Fields = VisualizerTuningSettings & { common: typeof common } & Record<string, any>
let persist: (key: string, value: object) => void
let automaticOverlap = true

export const useTunings = create<Fields>((set, get) => {
  const fields: Record<string, unknown> = { common }
  for (const { settingsKey, settingsSetterKey, settingsResetterKey, storage, defaults } of definitions) {
    const held = () => get()[settingsKey]
    const hold = (value: object) => {
      set({ [settingsKey]: value })
      persist(
        settingsKey,
        settingsKey === 'partitaTuning' && automaticOverlap ? { ...value, avoidOverlap: null } : value,
      )
    }
    fields[settingsKey] = defaults
    fields[settingsSetterKey] = (patch: object) => {
      if (settingsKey === 'partitaTuning' && 'avoidOverlap' in patch) automaticOverlap = false
      storage.onChange?.(patch)
      hold(storage.merge(held(), patch))
    }
    fields[settingsResetterKey] = () => {
      if (settingsKey === 'partitaTuning') automaticOverlap = false
      hold(storage.reset ? storage.reset(held(), defaults) : defaults)
    }
    Object.assign(fields, storage.actions?.({ held, hold }))
  }
  return fields as Fields
})

function readCommon(raw: Partial<typeof common>) {
  return {
    opacity: Number.isFinite(raw?.opacity) ? Math.min(1, Math.max(0, raw.opacity!)) : common.opacity,
    useCoverColorBg: raw?.useCoverColorBg === true,
    disableGeometricBackground: raw?.disableGeometricBackground === true,
    disableVignette: raw?.disableVignette === true,
  }
}

export const commonActions = {
  onCoverColorChange: (useCoverColorBg: boolean) => editCommon({ useCoverColorBg }),
  onOpacityChange: (opacity: number) => editCommon({ opacity }),
  onDisableGeometricChange: (disableGeometricBackground: boolean) =>
    editCommon({ disableGeometricBackground }),
  onDisableVignetteChange: (disableVignette: boolean) => editCommon({ disableVignette }),
}
function editCommon(patch: Partial<typeof common>) {
  const value = readCommon({ ...useTunings.getState().common, ...patch })
  useTunings.setState({ common: value })
  persist('common', value)
}

export function restoreTunings(saved: Record<string, object>, save: typeof persist) {
  persist = save
  const restored: Record<string, unknown> = {}
  for (const { settingsKey, storage } of definitions) {
    const value = saved?.[settingsKey]
    if (!value || typeof value !== 'object' || settingsKey === 'partitaTuning') continue
    try {
      restored[settingsKey] = storage.read(value)
    } catch {
      /* a setting from another version must not break the other styles */
    }
  }
  useTunings.setState({ ...restored, common: readCommon(saved?.common) })
}

// The compact controls in the host already store this one tuning, including
// its extra "narrow screens only" setting. Both panels edit the same values.
export function setPartita(saved: { avoidOverlap?: boolean | null }, compact: boolean) {
  automaticOverlap = saved.avoidOverlap == null
  const { storage } = definitions.find((def) => def.settingsKey === 'partitaTuning')!
  const value = storage.read({ ...saved, avoidOverlap: saved.avoidOverlap ?? compact })
  const current = useTunings.getState().partitaTuning
  if (Object.keys(value).some((key) => value[key] !== current[key])) {
    useTunings.setState({ partitaTuning: value })
  }
}
