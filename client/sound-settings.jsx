import React, { useSyncExternalStore } from 'react'
import { Bell, CircleCheck, Clock, MousePointer2, Play, Timer, Volume2, VolumeX } from 'lucide-react'
import { LiquidSelection } from './liquid'
import {
  previewSound,
  soundSettings,
  soundSupported,
  soundsPaused,
  subscribeSounds,
  updateSounds,
} from './sounds.mjs'

const groups = [
  ['clicks', '点击反馈', MousePointer2, 'tap'],
  ['actions', '任务与操作', CircleCheck, 'complete'],
  ['focus', '专注计时', Timer, 'start'],
  ['reminders', '到点提醒', Bell, 'reminder'],
]
const clocks = { off: '关闭', hourly: '整点', seconds: '秒针' }

function Switch({ field, name, checked, disabled }) {
  return (
    <button
      type="button"
      className="sound-switch"
      role="switch"
      aria-label={name}
      aria-checked={checked}
      disabled={disabled}
      onClick={() => updateSounds({ [field]: !checked })}
    />
  )
}

function Preview({ name, sound, group, disabled }) {
  return (
    <button
      type="button"
      className="sound-preview"
      aria-label={'试听' + name}
      disabled={disabled}
      onClick={() => previewSound(sound, group)}
    >
      <Play size={12} fill="currentColor" />
      试听
    </button>
  )
}

export function SoundSettings() {
  const sound = useSyncExternalStore(subscribeSounds, soundSettings)
  const paused = useSyncExternalStore(subscribeSounds, soundsPaused)
  const { enabled, volume, clock } = sound
  const canPreview = enabled && volume > 0 && !paused && soundSupported
  const Icon = enabled && volume ? Volume2 : VolumeX
  return (
    <div className="sound-settings" data-silent="">
      <div className="sound-row sound-master">
        <Icon size={18} />
        <strong>网页音效</strong>
        <Switch field="enabled" name="网页音效" checked={enabled} />
      </div>
      <label htmlFor="sound-volume">
        音效音量
        <output htmlFor="sound-volume">{volume}%</output>
      </label>
      <input
        id="sound-volume"
        type="range"
        aria-label="音效音量"
        min="0"
        max="100"
        value={volume}
        aria-valuetext={volume + '%'}
        disabled={!enabled}
        style={{ '--position': volume + '%' }}
        onChange={(e) => updateSounds({ volume: e.target.valueAsNumber })}
      />
      {groups.map(([field, name, Glyph, example]) => (
        <div key={field} className="sound-row">
          <Glyph size={17} />
          <span>{name}</span>
          <Preview name={name} sound={example} group={field} disabled={!canPreview || !sound[field]} />
          <Switch field={field} name={name} checked={sound[field]} disabled={!enabled} />
        </div>
      ))}
      <div className="sound-row">
        <Clock size={17} />
        <span>首页时钟</span>
        <Preview
          name="时钟"
          group="clock"
          sound={clock === 'seconds' ? 'tick' : 'hour'}
          disabled={!canPreview || clock === 'off'}
        />
        <div className="appearance-choices" role="group" aria-label="时钟音效">
          {Object.entries(clocks).map(([id, name]) => (
            <button
              type="button"
              key={id}
              disabled={!enabled}
              aria-pressed={clock === id}
              onClick={() => updateSounds({ clock: id })}
            >
              {clock === id && <LiquidSelection group="clock-sound" />}
              {name}
            </button>
          ))}
        </div>
      </div>
      <p className="sound-hint">
        {!soundSupported && <strong>此浏览器不支持网页音效。</strong>}
        {paused && <strong>录音或通话期间，网页音效已暂停。</strong>}
        时钟只在「今天」前台播放。待办和番茄钟优先使用 macOS 通知，投递失败时网页才会补响。系统通知音量由
        macOS 控制。
      </p>
    </div>
  )
}
