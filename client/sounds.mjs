import { useLayoutEffect } from 'react'
import { notificationSounds, renderSound, sampleRate } from '../shared/sounds.mjs'

const key = 'soulstack.sounds.v1'
const AudioEngine = globalThis.AudioContext || globalThis.webkitAudioContext
export const soundSupported = Boolean(AudioEngine)
export const defaultSounds = {
  enabled: true,
  volume: 55,
  clicks: true,
  actions: true,
  focus: true,
  reminders: true,
  clock: 'hourly',
}
function readSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(key))
    const next = { ...defaultSounds }
    for (const field of Object.keys(next)) {
      if (typeof next[field] === 'boolean' && typeof saved?.[field] === 'boolean') next[field] = saved[field]
    }
    if (Number.isInteger(saved?.volume) && saved.volume >= 0 && saved.volume <= 100)
      next.volume = saved.volume
    if (['off', 'hourly', 'seconds'].includes(saved?.clock)) next.clock = saved.clock
    return next
  } catch {
    return defaultSounds
  }
}

let settings = readSettings()
const listeners = new Set()
export const soundSettings = () => settings
export function subscribeSounds(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function applySettings(next) {
  settings = next
  if (output) output.gain.setTargetAtTime(next.volume / 100, context.currentTime, 0.008)
  for (const [source, group] of playing) {
    if (!enabled(group)) source.stop()
  }
  for (const listener of listeners) listener()
}

export function updateSounds(changes) {
  applySettings({ ...settings, ...changes })
  try {
    localStorage.setItem(key, JSON.stringify(settings))
  } catch {
    // Private windows can keep these settings in memory.
  }
  unlock()
}

let context, output, pendingTap, startingCue
const buffers = new Map()
const playing = new Map()
let foregroundSince = Date.now()
let deliveries
let captures = 0

// Local capture starts before its server status reaches all open pages.
// A call and a meeting can overlap. Releasing one must not unmute the other.
export const soundsPaused = () => captures > 0
export function useRecordingSilence(active) {
  useLayoutEffect(() => {
    if (!active) return
    captures++
    stopSounds()
    for (const listener of listeners) listener()
    return () => {
      captures--
      for (const listener of listeners) listener()
    }
  }, [active])
}

function enabled(group) {
  return (
    settings.enabled &&
    settings.volume > 0 &&
    (group === 'clock' ? settings.clock !== 'off' : settings[group])
  )
}

// Only a real gesture may start or resume the audio device. Never queue
// sounds from an inactive page to be played on the next user interaction.
function unlock() {
  if (soundsPaused() || !settings.enabled || !settings.volume || document.hidden) return
  try {
    if (!context || context.state === 'closed') {
      if (!soundSupported) return
      context = new AudioEngine()
      output = context.createGain()
      output.gain.value = settings.volume / 100
      output.connect(context.destination)
    }
    if (context.state !== 'running') {
      context
        .resume()
        .then(() => {
          const cue = startingCue
          startingCue = null
          if (cue && performance.now() - cue.at < 250) playSound(cue.name, cue.group)
        })
        .catch(() => {})
    }
  } catch {
    // Audio can be blocked by the browser or unavailable on this device.
  }
}

let lastSound,
  lastTime = -Infinity
export function playSound(name, group = 'actions') {
  if (!name || !enabled(group) || soundsPaused() || document.hidden || !output) return
  const now = performance.now()
  // WebKit and Firefox can take several frames to open the device. Keep
  // only the latest gesture while it starts, never an old timer or alarm.
  if (context.state !== 'running') {
    if (group !== 'clock' && group !== 'reminders') startingCue = { name, group, at: now }
    return
  }
  startingCue = null
  if (lastSound === name && now - lastTime < (name === 'tap' ? 55 : 130)) return
  lastTime = now
  lastSound = name
  try {
    if (!buffers.has(name)) {
      const samples = renderSound(name)
      const buffer = context.createBuffer(1, samples.length, sampleRate)
      buffer.copyToChannel(samples, 0)
      buffers.set(name, buffer)
    }
    const source = context.createBufferSource()
    source.buffer = buffers.get(name)
    source.connect(output)
    source.onended = () => {
      source.disconnect()
      playing.delete(source)
    }
    source.start()
    playing.set(source, group)
  } catch {
    // Feedback must never interrupt a write or a navigation.
  }
}

function stopSounds() {
  cancelTap()
  startingCue = null
  for (const source of playing.keys()) source.stop()
  playing.clear()
}

// The worker already applies per-task routes, channel switches and quiet
// hours. Only a definitive failure of that local delivery needs a web bell.
export function checkReminderSounds(data) {
  const log = data?.notifications?.deliveries
  if (!log) return
  const previous = deliveries
  deliveries = new Set(log.filter((row) => row.provider === 'macos').map((row) => row.eventId))
  if (!previous || !document.hasFocus() || document.hidden) return
  const since = Math.max(foregroundSince, Date.now() - 15000)
  const item = log.find(({ provider, scenario, eventId, status, createdAt }) => {
    if (provider !== 'macos' || status !== 'failed' || previous.has(eventId)) return false
    if (!Object.hasOwn(notificationSounds, scenario) || !(Date.parse(createdAt) >= since)) return false
    if (eventId.startsWith('route-test.') || eventId.startsWith('test.')) return false
    if (scenario === 'focus') return data.focus?.active?.status === 'awaiting_next'
    return data.records.some((r) => r.reminder?.id === eventId && r.status === 'active' && !r.deletedAt)
  })
  if (item) playSound(notificationSounds[item.scenario], 'reminders')
}

export function previewSound(name, group) {
  stopSounds()
  lastSound = null
  playSound(name, group)
}

// A write can outlive the click that began it. Claim that click immediately,
// then play its specific sound only after a successful response.
export function cancelTap() {
  clearTimeout(pendingTap)
}

export function recordSound(record, op, changes) {
  if (op === 'delete' || op === 'purge') return 'remove'
  if (op === 'restore') return 'reopen'
  if (op === 'create') return record.kind === 'learningStage' ? null : 'create'
  if (op === 'complete') return 'complete'
  if (op === 'cancel') return 'cancel'
  if (changes.status && changes.status !== record.status) {
    if (['completed', 'resolved'].includes(changes.status)) return 'complete'
    if (changes.status === 'cancelled') return 'cancel'
    if (changes.status === 'active') return 'reopen'
  }
  if (changes.remindAt && changes.remindAt !== record.remindAt) return 'schedule'
  if (record.remindAt && changes.remindAt === null) return 'remove'
}

function click(event) {
  if (!event.isTrusted || event.button !== 0 || event.metaKey || event.ctrlKey || event.altKey) return
  unlock()
  const target = event.target
  if (!(target instanceof Element)) return
  const control = target.closest(
    'button, a[href], summary, [role="button"], input[type="checkbox"], input[type="radio"]',
  )
  if (!control || target.closest(':disabled, [aria-disabled="true"], [inert], [data-silent]')) return
  clearTimeout(pendingTap)
  pendingTap = setTimeout(() => {
    if (!event.defaultPrevented) playSound('tap', 'clicks')
  }, 0)
}

export function installSounds() {
  function keydown(event) {
    if (event.isTrusted && !event.repeat && ['Enter', ' '].includes(event.key)) unlock()
  }
  function visibility(event) {
    if (document.hidden) stopSounds()
    else if (event.isTrusted) foregroundSince = Date.now()
  }
  function sync(event) {
    if (event.key === key || event.key === null) applySettings(readSettings())
  }
  window.addEventListener('storage', sync)
  window.addEventListener('focus', visibility)
  document.addEventListener('visibilitychange', visibility)
  document.addEventListener('click', click, true)
  document.addEventListener('keydown', keydown, true)
  return () => {
    window.removeEventListener('storage', sync)
    window.removeEventListener('focus', visibility)
    document.removeEventListener('visibilitychange', visibility)
    document.removeEventListener('click', click, true)
    document.removeEventListener('keydown', keydown, true)
    stopSounds()
    deliveries = null
    context?.close().catch(() => {})
    context = output = null
    buffers.clear()
  }
}
