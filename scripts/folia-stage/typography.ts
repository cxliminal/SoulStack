// The page keeps Folia's typography state, with storage delegated to the host.
import { create } from 'zustand'
import type { SubtitleContentMode, SubtitleOverlayLayout, Theme } from './src/types'
import {
  parseSubtitleOverlayLayout,
  DEFAULT_SUBTITLE_OVERLAY_LAYOUT,
} from './src/utils/lyrics/subtitleOverlayLayout'
import { normalizeFontFamilyStack } from './src/utils/fontStacks'
import { getFromCache, removeFromCache, saveToCache } from './assets'
import { setStatusMessage } from './src/stores/useStatusMessageStore'

export type TypeLayer = 'common' | 'subtitle'
interface Lettering {
  style: Theme['fontStyle'] | null
  weight: number | null
  fallbacks: string[]
}
interface Subtitle extends Lettering {
  inherit: boolean
  scale: number
  hidden: boolean
  content: SubtitleContentMode
  layout: SubtitleOverlayLayout
  opacity: number
  background: boolean
  blur: boolean
  harmony: boolean
  harmonyBackground: boolean
}
interface Typography {
  common: Lettering
  subtitle: Subtitle
}

const weight = (v: unknown) =>
  typeof v === 'number' && Number.isFinite(v) ? Math.min(900, Math.max(100, Math.round(v))) : null
const lettering = (v?: Lettering): Lettering => ({
  style: v?.style === 'sans' || v?.style === 'mono' || v?.style === 'serif' ? v.style : null,
  weight: weight(v?.weight),
  fallbacks: Array.isArray(v?.fallbacks)
    ? normalizeFontFamilyStack(
        v.fallbacks.filter((name) => typeof name === 'string' && name.length <= 128).slice(0, 32),
      )
    : [],
})
function subtitles(v?: Subtitle): Subtitle {
  return {
    ...lettering(v),
    inherit: v?.inherit !== false,
    scale: Number.isFinite(v?.scale) ? Math.min(1.4, Math.max(0.85, v!.scale)) : 1,
    hidden: v?.hidden === true,
    content:
      v?.content === 'romanization' || v?.content === 'both' || v?.content === 'none'
        ? v.content
        : 'translation',
    layout: parseSubtitleOverlayLayout(v?.layout) ?? DEFAULT_SUBTITLE_OVERLAY_LAYOUT,
    opacity: Number.isFinite(v?.opacity) ? Math.max(0.2, Math.min(1, v!.opacity)) : 0.6,
    background: v?.background !== false,
    blur: v?.blur !== false,
    harmony: v?.harmony !== false,
    harmonyBackground: v?.harmonyBackground !== false,
  }
}

export const useTypography = create<Typography>(() => ({ common: lettering(), subtitle: subtitles() }))
type Face = { label: string; font: FontFace }
export const useFaces = create<Record<TypeLayer, Face | null>>(() => ({ common: null, subtitle: null }))
let persist: (v: Typography) => void
export function patchType<T extends TypeLayer>(key: T, patch: Partial<Typography[T]>) {
  const changed = { ...useTypography.getState()[key], ...patch }
  useTypography.setState(
    key === 'common' ? { common: lettering(changed) } : { subtitle: subtitles(changed as Subtitle) },
  )
  persist(useTypography.getState())
}

const faceKey = (target: TypeLayer) => (target === 'common' ? 'lyrics_custom_font' : 'subtitle_custom_font')
const generation = { common: 0, subtitle: 0 }
interface FontRecord {
  name: string
  bytes: ArrayBuffer
}

function install(target: TypeLayer, face: Face | null) {
  const previous = useFaces.getState()[target]
  if (previous) document.fonts.delete(previous.font)
  if (face) document.fonts.add(face.font)
  useFaces.setState({ [target]: face })
}
async function loadFont(target: TypeLayer, record: FontRecord, id: number) {
  // Unique names also invalidate layout measurements held by canvas styles.
  const font = new FontFace('FoliaLocal_' + target + '_' + id, record.bytes)
  await font.load()
  return { font, label: record.name }
}
export function restoreTypography(saved: Typography | undefined, save: typeof persist) {
  persist = save
  useTypography.setState({ common: lettering(saved?.common), subtitle: subtitles(saved?.subtitle) })
  for (const target of ['common', 'subtitle'] as const) {
    const id = ++generation[target]
    void getFromCache(faceKey(target))
      .then(async (record) => {
        if (!record || id !== generation[target]) return
        const loaded = await loadFont(target, record as FontRecord, id)
        if (id === generation[target]) install(target, loaded)
      })
      .catch(() => {
        setStatusMessage({ type: 'error', text: '自定义字体无法读取，已使用内置字体。' })
      })
  }
}

export async function importFont(target: TypeLayer, file: File) {
  if (!/\.(?:woff2?|otf|ttf)$/i.test(file.name) || !file.size || file.size > 32 * 1024 * 1024)
    return { ok: false, error: '请选择 32 MB 以内的 WOFF、WOFF2、OTF 或 TTF 字体。' }
  const id = ++generation[target]
  let loaded, record
  try {
    record = { name: file.name.slice(0, 255), bytes: await file.arrayBuffer() }
    loaded = await loadFont(target, record, id)
  } catch {
    return { ok: false, error: '设备无法打开这份字体，请换一个文件。' }
  }
  if (id !== generation[target]) return { ok: false, error: '已切换字体。' }
  try {
    await saveToCache(faceKey(target), record)
  } catch {
    return { ok: false, error: '字体未能保存，请检查设备存储空间。' }
  }
  if (id === generation[target]) install(target, loaded)
  return { ok: true }
}

export function clearFace(target: TypeLayer) {
  generation[target]++
  install(target, null)
  // The asset bridge displays storage errors.
  void removeFromCache(faceKey(target)).catch(() => {})
}
export function resetType(target: TypeLayer) {
  clearFace(target)
  useTypography.setState(target === 'common' ? { common: lettering() } : { subtitle: subtitles() })
  persist(useTypography.getState())
}
