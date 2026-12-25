import { speechTargets } from '../shared/speech.mjs'
import React, { useEffect, useState } from 'react'
import { Download, Mic, RefreshCw, CheckCircle2, AlertTriangle } from 'lucide-react'
import { api, useStack } from './common'
import './speech-tools.css'

export function useSpeechStatus() {
  const [speech, setSpeech] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    api('speech', undefined, { signal: controller.signal })
      .then(setSpeech)
      .catch(() => {})
    const onChange = (event) => setSpeech(event.detail)
    window.addEventListener('soul-speech-update', onChange)
    return () => {
      controller.abort()
      window.removeEventListener('soul-speech-update', onChange)
    }
  }, [])
  return speech
}

export function SpeechStatus({ speech, onChange, meeting = false }) {
  const [pending, setPending] = useState('')
  const { toast } = useStack()
  const downloading = pending === 'precision' || speech?.precisionProgress != null
  const busy = !!pending || downloading || speech?.installing
  useEffect(() => {
    if (!downloading) return
    const controller = new AbortController()
    const tick = setInterval(async () => {
      const result = await api('speech', undefined, { signal:controller.signal }).catch(()=>null)
      if (!result || controller.signal.aborted) return
      window.dispatchEvent(new CustomEvent('soul-speech-update', {detail:result}))
    }, 1800)
    return () => {controller.abort(); clearInterval(tick)}
  }, [downloading])
  async function check(op) {
    setPending(op || 'refresh')
    try {
      const result = await api('speech', op ? { op, ...(op === 'precision-mode' && {enabled:!speech.precision}) } : undefined)
      onChange?.(result)
      window.dispatchEvent(new CustomEvent('soul-speech-update', { detail: result }))
      if (result.ready) toast(result.precision ? '高精度识别已启用' : '本机语音模型已就绪')
    } catch (error) {
      toast(error.message)
    } finally {
      setPending('')
    }
  }
  const good = speech?.ready && (!meeting || speech.decoder)
  return (
    <div className="speech-model-box">
      {good ? <CheckCircle2 size={17} /> : <AlertTriangle size={17} />}
      <div>
        <strong>
          {!speech
            ? '检查本机语音…'
            : good
              ? '本机语音可用'
              : speech.ready
                ? '缺少 FFmpeg 音频解码工具'
                : '尚未安装本机语音模型'}
        </strong>
        <p className="meta">
          {downloading
            ? '正在准备高精度模型，期间可继续使用快速识别。'
            : busy ? '正在准备，请稍候…'
            : good
              ? meeting
                ? '音频在本机识别，说话人按每份录音单独编号。'
                : '本机识别中英混说，通话原音不写入录音库。'
              : speech?.ready
                ? '在扩展中心安装媒体工具后，可重新转写已保存的音频。'
                : speech?.canInstall
                  ? '约 265 MB，仅首次需要联网下载。'
                  : '请检查模型目录后重新检测。'}
        </p>
        {speech?.ready && (
          <div className="precision-settings">
            <strong>{speech.precision ? '高精度 · Qwen3-ASR 1.7B' : '快速 · SenseVoice Small'}</strong>
            {speech.precision && <p className="meta">快速字幕由 SenseVoice 提供，完整发言交给本机 Qwen3-ASR 识别。</p>}
            {downloading ? (
              <div role="status">
                <progress max="100" value={speech.precisionProgress ?? 0} aria-label="高精度模型下载进度"/>
                <span>{speech.precisionProgress ?? 0}%</span>
              </div>
            ) : speech.precisionSupported && speech.canInstall && (
              <>
                {!speech.precisionInstalled && <p className="meta">高精度模式使用 Apple 芯片，适用于语音通话和会议。首次需下载约 2.55 GB，建议预留 6 GB。</p>}
                {speech.precisionError && <p role="alert">{speech.precisionError}</p>}
                <button type="button" className="link" disabled={busy} onClick={()=>check(speech.precisionInstalled?'precision-mode':'precision')}>
                  {speech.precisionInstalled ? (speech.precision ? '切换到快速识别' : '开启高精度识别') : (speech.precisionError ? '继续下载高精度模型' : '安装高精度识别')}
                </button>
              </>
            )}
          </div>
        )}
        {speech?.ready &&
          (speech.review ? (
            <p className="meta">已开启中文数字复核。两次识别结果不同会提示核对。</p>
          ) : (
            speech.canInstall && (
              <button type="button" className="link" disabled={busy} onClick={() => check('review')}>
                安装中文数字复核 · 约 240 MB
              </button>
            )
          ))}
      </div>
      <button
        type="button"
        className="outline"
        disabled={busy}
        onClick={() => check(!speech?.ready && speech?.canInstall ? 'install' : null)}
      >
        {!speech?.ready && speech?.canInstall ? (
          <>
            <Download size={14} />
            安装模型
          </>
        ) : (
          <>
            <RefreshCw size={14} />
            重新检测
          </>
        )}
      </button>
    </div>
  )
}

export function InputDevice({ value, onChange, disabled = false }) {
  const [devices, setDevices] = useState([])
  useEffect(() => {
    let gone = false
    const media = navigator.mediaDevices
    const load = async () => {
      try {
        const list = await media?.enumerateDevices?.()
        if (!gone)
          setDevices(
            (list || []).filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default'),
          )
      } catch {}
    }
    load()
    media?.addEventListener?.('devicechange', load)
    return () => {
      gone = true
      media?.removeEventListener?.('devicechange', load)
    }
  }, [])
  return (
    <label className="speech-input-device">
      <span>
        <Mic size={14} />
        输入设备
      </span>
      <select value={value || ''} onChange={(e) => onChange(e.target.value)} disabled={disabled}>
        <option value="">系统默认麦克风</option>
        {value && !devices.some((d) => d.deviceId === value) && <option value={value}>上次选择的设备</option>}
        {devices.map((d, i) => (
          <option key={d.deviceId} value={d.deviceId}>
            {d.label || '麦克风 ' + (i + 1)}
          </option>
        ))}
      </select>
    </label>
  )
}

export function LevelMeter({ level = 0 }) {
  return (
    <div
      className="speech-level"
      title="麦克风输入音量"
      role="meter"
      aria-label="麦克风输入音量"
      aria-valuenow={Math.round(level * 100)}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      {Array.from({ length: 18 }, (_, i) => (
        <i key={i} className={i < level * 18 ? 'on' : ''} />
      ))}
    </div>
  )
}

export function formatElapsed(seconds) {
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, Math.floor(seconds) % 60]
    .slice(seconds < 3600 ? 1 : 0)
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}

export function CallDuration({ active }) {
  const [seconds, setSeconds] = useState(0)
  useEffect(() => {
    if (!active) return
    const start = Date.now()
    setSeconds(0)
    const t = setInterval(() => setSeconds(Math.floor((Date.now() - start) / 1000)), 500)
    return () => clearInterval(t)
  }, [active])
  if (!active) return null
  return <time className="speech-duration">{formatElapsed(seconds)}</time>
}

export function TranslationLanguage({ value, onChange, disabled }) {
  return (
    <select
      className="speech-language"
      aria-label="目标语言"
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    >
      {Object.keys(speechTargets).map((lang) => (
        <option value={lang} key={lang}>
          {lang}
        </option>
      ))}
    </select>
  )
}
