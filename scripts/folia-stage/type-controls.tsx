import React, { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { Theme, VisualizerMode } from './src/types'
import { getVisualizerRegistryEntry } from './src/components/visualizer/registry'
import VisPlaygroundSettingsPanel from './src/components/visualizer/window/VisPlaygroundSettingsPanel'
import FontPicker from './src/components/visualizer/window/FontPicker'
import { clearFace, importFont, patchType, useFaces, useTypography, type TypeLayer } from './typography'

// The build selects the common and subtitle branches of this upstream panel.
// The desktop-only tab, draft and sample props do not exist in that view.
type PanelProps = React.ComponentProps<typeof VisPlaygroundSettingsPanel>
const Groups = VisPlaygroundSettingsPanel as React.ComponentType<Partial<PanelProps>>
const scales = [0.9, 1, 1.1, 1.25].map((value) => ({ label: Math.round(value * 100) + '%', value }))

export type TextDisplay = { scale: number; opacity: number; subtitles: boolean }
export type DisplayControls = TextDisplay & { change: (patch: Partial<TextDisplay>) => void }

export default function TypeControls({
  layer,
  mode,
  theme,
  display,
}: {
  layer: TypeLayer
  mode: VisualizerMode
  theme: Theme
  display: DisplayControls
}) {
  const { t } = useTranslation()
  const [picker, setPicker] = useState(false)
  const { common, subtitle } = useTypography()
  const faces = useFaces()
  const form = layer === 'common' ? common : subtitle
  const last = useRef(form.weight ?? 400)
  useEffect(() => {
    if (form.weight != null) last.current = form.weight
  }, [form.weight])
  useEffect(() => {
    if (!picker) return
    const close = (event: KeyboardEvent) => {
      if (event.code !== 'Escape') return
      event.preventDefault()
      setPicker(false)
    }
    window.addEventListener('keydown', close, true)
    return () => window.removeEventListener('keydown', close, true)
  }, [picker])
  const fonts = [
    { value: 'sans', label: t('options.fontSans') },
    { value: 'serif', label: t('options.fontSerif') },
    { value: 'mono', label: t('options.fontMono') },
  ] as const
  const choices = (target: TypeLayer) => [
    ...fonts,
    { value: 'custom' as const, label: faces[target]?.label ?? t('options.customFont') },
  ]
  const weights = [
    { value: 300, label: t('options.fontWeightThin') },
    { value: 400, label: t('options.fontWeightRegular') },
    { value: 700, label: t('options.fontWeightBold') },
  ]
  const clear = () => {
    clearFace(layer)
    patchType(layer, { fallbacks: [] })
  }
  if (picker)
    return (
      <div className="native-font">
        <FontPicker
          family={faces[layer]?.font.family ?? null}
          label={faces[layer]?.label ?? ''}
          fallbackFamilies={form.fallbacks}
          onFallbackFamiliesChange={(fallbacks) => patchType(layer, { fallbacks })}
          fontStyle={form.style ?? 'sans'}
          onChoose={() => {}}
          onClear={clear}
          onClose={() => setPicker(false)}
          onUpload={(file) => importFont(layer, file)}
        />
      </div>
    )
  return (
    <>
      {layer === 'subtitle' && !display.subtitles && (
        <button
          className="native-notice rounded-xl"
          type="button"
          onClick={() => display.change({ subtitles: true })}
        >
          辅助字幕已关闭，点此开启
        </button>
      )}
      <Groups
        t={t}
        activeSection={layer}
        visualizerEntry={getVisualizerRegistryEntry(mode)}
        fontStyleValue={faces.common ? 'custom' : (common.style ?? theme.fontStyle)}
        fontStyleOptions={choices('common')}
        customFontFamily={faces.common?.font.family ?? null}
        currentFontLabel={faces[layer]?.label ?? ''}
        onFontStyleChange={(style) => {
          if (style === 'custom') return setPicker(true)
          clearFace('common')
          patchType('common', { style, fallbacks: [] })
        }}
        fontScale={Math.max(0.85, Math.min(1.4, display.scale))}
        onFontScaleChange={(scale) => display.change({ scale })}
        fontScaleOptions={scales}
        fontWeight={common.weight}
        fontWeightOptions={weights}
        onFontWeightChange={(weight) => patchType('common', { weight })}
        onFontWeightFollowChange={(follow) => patchType('common', { weight: follow ? null : last.current })}
        visualizerOpacity={Math.max(0.2, display.opacity)}
        onVisualizerOpacityChange={(opacity) => display.change({ opacity })}
        subtitleContentMode={subtitle.content}
        onSubtitleContentModeChange={(content) => patchType('subtitle', { content })}
        subtitleOverlayLayout={subtitle.layout}
        onSubtitleOverlayLayoutChange={(layout) => patchType('subtitle', { layout })}
        subtitleOverlayOpacity={subtitle.opacity}
        onSubtitleOverlayOpacityChange={(opacity) => patchType('subtitle', { opacity })}
        subtitleOverlayBackground={subtitle.background}
        onToggleSubtitleOverlayBackground={(background) => patchType('subtitle', { background })}
        subtitleUpcomingLyricsBlur={subtitle.blur}
        onToggleSubtitleUpcomingLyricsBlur={(blur) => patchType('subtitle', { blur })}
        hideTranslationSubtitle={subtitle.hidden}
        onToggleHideTranslationSubtitle={(hidden) => patchType('subtitle', { hidden })}
        showHarmonySubtitle={subtitle.harmony}
        onToggleShowHarmonySubtitle={(harmony) => patchType('subtitle', { harmony })}
        harmonySubtitleBackground={subtitle.harmonyBackground}
        onToggleHarmonySubtitleBackground={(harmonyBackground) =>
          patchType('subtitle', { harmonyBackground })
        }
        subtitleFontInheritsLyrics={subtitle.inherit}
        onSubtitleFontInheritsLyricsChange={(inherit) => patchType('subtitle', { inherit })}
        subtitleFontStyle={subtitle.style ?? 'sans'}
        subtitleFontStyleOptions={choices('subtitle')}
        onSubtitleFontStyleChange={(style) => patchType('subtitle', { style })}
        subtitleFontFamily={faces.subtitle?.font.family ?? null}
        onSubtitleFontFamilyChange={clear}
        onOpenSubtitleFontPicker={() => setPicker(true)}
        subtitleFontWeight={subtitle.weight}
        onSubtitleFontWeightChange={(weight) => patchType('subtitle', { weight })}
        onSubtitleFontWeightFollowChange={(follow) =>
          patchType('subtitle', { weight: follow ? null : last.current })
        }
        subtitleFontScale={subtitle.scale}
        onSubtitleFontScaleChange={(scale) => patchType('subtitle', { scale })}
      />
    </>
  )
}
