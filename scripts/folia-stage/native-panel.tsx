import React, { useEffect, useRef } from 'react'
import i18n from 'i18next'
import zh from './src/i18n/locales/zh-CN'
import { ChevronLeft, RotateCcw, X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { SettingsKitThemeContext, settingsTokens } from './src/components/modal/settings/kit/kitTheme'
import { getVisualizerRegistryEntry, getVisualizerModeLabel } from './src/components/visualizer/registry'
import {
  getVisualizerBackgroundRegistryEntry,
  getVisualizerBackgroundModeLabel,
} from './src/components/visualizer/backgrounds/registry'
import { backgroundTuningActions, getVisualizerTuning } from './src/components/visualizer/tuningRegistry'
import { useStatusMessage, dismissStatusMessage } from './src/stores/useStatusMessageStore'
import { useVisualizerAssetStore } from './src/stores/useVisualizerAssetStore'
import type { VisualizerBackgroundConfig } from './src/components/visualizer/backgrounds/definition'
import type { Theme, VisualizerMode } from './src/types'
import BeatEffectsGroup from './src/components/visualizer/BeatEffectsGroup'
import { commonActions, useTunings } from './tunings'
import TypeControls, { type DisplayControls } from './type-controls'
import { resetType, type TypeLayer } from './typography'

const handwriting = '按笔顺写出正在唱的汉字和假名，使用本地 AnimCJK 笔顺数据'
i18n.addResourceBundle('zh-CN', 'translation', {
  ui: zh.ui,
  notifications: zh.notifications,
  status: zh.status,
  theme: zh.theme,
  options: {
    ...zh.options,
    chooseSystemFont: '导入字体',
    uploadCustomFontDesc: '支持 WOFF、WOFF2、OTF 和 TTF。每个文件上限 32 MB，仅保存在这台设备。',
    beatEffectsNeedSmartBeat: '请在样式设置中开启智能动感。仅支持本机导入的音视频。',
    beatEffectsOpenSmartBeat: '智能动感',
    handwritingHint: handwriting,
    fumeHandwritingHint: handwriting,
  },
})

function Status() {
  const message = useStatusMessage()
  useEffect(() => {
    if (!message) return
    const timer = setTimeout(() => dismissStatusMessage(message), 3600)
    return () => clearTimeout(timer)
  }, [message])
  return message?.text ? (
    <p role="status" className="native-notice">
      {message.text}
    </p>
  ) : null
}

export default function NativePanel({
  mode,
  background,
  isDaylight,
  theme,
  layer,
  display,
  close,
}: {
  mode: VisualizerMode
  background: VisualizerBackgroundConfig
  isDaylight: boolean
  theme: Theme
  layer: 'style' | 'background' | TypeLayer
  display: DisplayControls
  close: (back?: boolean, beat?: boolean) => void
}) {
  const { t } = useTranslation()
  const settings = useTunings()
  const loading = useVisualizerAssetStore((state) => state.isLoadingMonetBackgroundImage)
  const entry = getVisualizerRegistryEntry(mode)
  const config = getVisualizerTuning(mode)
  const backdrop = background.mode!
  const bgEntry = getVisualizerBackgroundRegistryEntry(backdrop)
  const panel = useRef<HTMLElement>(null)
  useEffect(() => {
    panel.current?.focus({ preventScroll: true })
  }, [layer])
  const shared = {
    t,
    isDaylight,
    theme,
    controlCardBg: 'bg-[var(--st-card)]',
    rangeInputClass: 'w-full',
  }
  const style = {
    ...shared,
    settings,
    tuning: config && settings[config.settingsKey],
    onTuningChange: config && settings[config.settingsSetterKey],
    onClosePanel: () => close(),
  }
  const actions = {
    common: commonActions,
    ...backgroundTuningActions(settings),
    customImage: {
      isLoading: loading,
      onUpload: settings.handleUploadMonetBackgroundImage,
      onClear: settings.handleClearMonetBackgroundImage,
    },
  }
  const bg = { ...shared, actions, config: background }
  const isStyle = layer === 'style'
  const typography = layer === 'common' || layer === 'subtitle'
  const label = typography
    ? layer === 'common'
      ? '文字'
      : '字幕'
    : isStyle
      ? getVisualizerModeLabel(mode, t)
      : getVisualizerBackgroundModeLabel(backdrop, t) + '背景'
  const reset = typography
    ? () => {
        resetType(layer)
        display.change(layer === 'common' ? { scale: 1, opacity: 1 } : { subtitles: true })
      }
    : isStyle
      ? config?.settingsResetterKey && settings[config.settingsResetterKey]
      : bgEntry.resetSettings && (() => bgEntry.resetSettings?.(actions))
  const controls = typography
    ? null
    : isStyle
      ? entry.renderQuickControls?.(style)
      : bgEntry.renderQuickControls?.(bg)
  return (
    <SettingsKitThemeContext.Provider value={{ theme, isDaylight }}>
      <aside
        ref={panel}
        className="native-panel st-window"
        style={settingsTokens(isDaylight, theme)}
        data-day={isDaylight}
        data-layer={layer}
        aria-label={label + '参数'}
        tabIndex={-1}
      >
        <header>
          <button type="button" aria-label="返回样式" onClick={() => close(true)}>
            <ChevronLeft size={19} />
          </button>
          <strong>{label}</strong>
          {reset && (
            <button type="button" title="恢复此页默认参数" aria-label="恢复默认参数" onClick={() => reset()}>
              <RotateCcw size={16} />
            </button>
          )}
          <button type="button" aria-label="关闭参数" onClick={() => close()}>
            <X size={18} />
          </button>
        </header>
        <div className="native-scroll">
          {controls && <div className="native-controls">{controls}</div>}
          <div className="native-groups">
            {typography ? (
              <TypeControls key={layer} mode={mode} theme={theme} layer={layer} display={display} />
            ) : (
              <>
                {isStyle ? entry.renderSettingsPanel?.(style) : bgEntry.renderSettingsPanel?.(bg)}
                <BeatEffectsGroup
                  t={t}
                  effects={isStyle ? entry.beatEffects : bgEntry.beatEffects}
                  onOpenSmartBeat={() => close(true, true)}
                />
              </>
            )}
          </div>
        </div>
        <Status />
      </aside>
    </SettingsKitThemeContext.Provider>
  )
}
