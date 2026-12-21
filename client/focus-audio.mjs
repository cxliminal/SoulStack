// Only this window's explicit selection / Start gesture can own the soundtrack.
// Polling a session from another window must never start a second player.
import { soundsPaused, subscribeSounds } from './sounds.mjs'
import { preferences, canPlay, nextTrack } from '../shared/focus-library.mjs'

const key = 'soulstack.focus-audio.v1'
function saved() {
  try {
    return preferences(JSON.parse(localStorage.getItem(key)))
  } catch {
    return preferences()
  }
}
const listeners = new Set()
let state = {
  prefs: saved(),
  preview: false,
  owner: false,
  recording: soundsPaused(),
  error: '',
  loading: false,
}
export const snapshot = () => state
export function subscribe(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function publish(changes) {
  state = { ...state, ...changes }
  for (const notify of listeners) notify()
}
function save(changes) {
  const prefs = preferences({ ...state.prefs, ...changes })
  try {
    localStorage.setItem(key, JSON.stringify(prefs))
  } catch {
    /* in-memory settings */
  }
  publish({ prefs })
}

let session, previewTimer, previewUntil, deadlineTimer, channel, engine
const kinds = ['music', 'ambience']
function fade(param, value, seconds = 0.035) {
  const now = engine.context.currentTime
  param.cancelScheduledValues(now)
  param.setTargetAtTime(value, now, seconds)
}
function volumes() {
  if (!engine) return
  for (const kind of kinds) {
    // Leave headroom even with two full-volume tracks.
    fade(engine[kind].gain.gain, (state.prefs[kind + 'Volume'] / 100) * 0.55)
  }
}
function fail(message) {
  publish({ error: message, loading: false })
}
function openAudio() {
  if (engine) return
  const AudioEngine = window.AudioContext || window.webkitAudioContext
  const context = new AudioEngine()
  const master = context.createGain()
  master.gain.value = 0
  master.connect(context.destination)
  engine = { context, master }
  for (const kind of kinds) {
    const gain = context.createGain()
    gain.gain.value = 0
    gain.connect(master)
    engine[kind] = { gain }
  }
  volumes()
}

// Call synchronously from click/submit, before awaiting the timer API.
export function prepareAudio() {
  if (!state.prefs.enabled) return
  try {
    openAudio()
    const current = engine
    current.context.resume().catch(() => {
      if (engine === current) fail('暂时无法开启音频，请重试')
    })
  } catch {
    fail('当前设备无法播放声音')
  }
}
export function resumeAudioDevice() {
  if (state.owner && engine?.context.state !== 'running') prepareAudio()
}
function takeControl() {
  if (!channel && window.BroadcastChannel) {
    channel = new BroadcastChannel(key)
    channel.onmessage = () => {
      if (!state.owner) return
      publish({ owner: false, preview: false })
      shutDown()
    }
  }
  if (!state.owner) channel?.postMessage('playing')
  publish({ owner: true, error: '' })
}

function stopScene() {
  const lane = engine.ambience
  lane.worker?.terminate()
  lane.worker = null
  if (lane.source) {
    const { source, envelope } = lane
    fade(envelope.gain, 0)
    source.stop(engine.context.currentTime + 0.2)
    source.onended = () => envelope.disconnect()
    lane.source = null
  }
  lane.id = null
  if (state.loading) publish({ loading: false })
}

function scene(id) {
  const { ambience: lane, context } = engine
  if (lane.id === id) return
  stopScene()
  if (!id) return
  const worker = new Worker(new URL('./focus-ambience.worker.mjs', import.meta.url), { type: 'module' })
  lane.id = id
  lane.worker = worker
  publish({ loading: true })
  worker.onerror = () => {
    if (lane.worker !== worker) return
    stopScene()
    fail('环境声生成失败，请重试')
  }
  worker.onmessage = ({ data: { channels, length, rate } }) => {
    if (lane.worker !== worker) return
    worker.terminate()
    lane.worker = null
    const buffer = context.createBuffer(2, length, rate)
    channels.forEach((samples, index) => buffer.copyToChannel(samples.subarray(0, length), index))
    const source = context.createBufferSource()
    source.buffer = buffer
    source.loop = true
    const envelope = context.createGain()
    envelope.gain.value = 0
    source.connect(envelope).connect(lane.gain)
    lane.source = source
    lane.envelope = envelope
    source.start()
    fade(envelope.gain, 1, 0.16)
    publish({ loading: false })
  }
  worker.postMessage(id)
}

function stopSong() {
  const lane = engine.music
  clearTimeout(lane.transition)
  if (!lane.audio) return
  lane.audio.onended = lane.audio.onerror = null
  lane.audio.pause()
  lane.audio.removeAttribute('src')
  lane.audio.load()
  lane.source.disconnect()
  lane.envelope.disconnect()
  lane.audio = lane.id = null
}

// Stream even long concert recordings. Reuse one element so changing tracks
// doesn't accumulate decoded buffers or require a gesture for every song.
function song(id) {
  const { music: lane, context } = engine
  if (!id) return stopSong()
  if (!lane.audio) {
    const audio = new Audio()
    lane.source = context.createMediaElementSource(audio)
    lane.envelope = context.createGain()
    lane.source.connect(lane.envelope).connect(lane.gain)
    audio.onplaying = () => {
      if (lane.audio === audio) fade(lane.envelope.gain, 1, 0.04)
    }
    lane.audio = audio
    audio.onended = () => {
      if (!shouldPlay()) return
      save({ music: nextTrack(state.prefs) })
      song(state.prefs.music)
    }
    audio.onerror = () => {
      if (lane.audio === audio) fail('这首音乐无法播放，请重试或切换曲目')
    }
  }
  const { audio } = lane
  audio.loop = state.prefs.mode === 'repeat'
  clearTimeout(lane.transition)
  if (lane.id !== id && !audio.paused && !audio.ended && !audio.error) {
    fade(lane.envelope.gain, 0, 0.02)
    lane.transition = setTimeout(() => {
      if (!shouldPlay() || state.prefs.music !== id) return
      audio.pause()
      song(id)
    }, 100)
    return
  }
  if (lane.id !== id || audio.error) {
    lane.envelope.gain.cancelScheduledValues(context.currentTime)
    lane.envelope.gain.setValueAtTime(0, context.currentTime)
    lane.id = id
    audio.src = '/focus-audio/' + id + '.m4a'
  } else if (!audio.paused) fade(lane.envelope.gain, 1, 0.04)
  if (audio.paused || audio.ended)
    audio.play().catch((err) => {
      if (lane.id === id && err.name !== 'AbortError' && shouldPlay()) fail('音乐未能播放，请重试')
    })
}

function shouldPlay() {
  return (
    state.owner &&
    !state.recording &&
    state.prefs.enabled &&
    (state.preview ? Date.now() < previewUntil : canPlay(state.prefs, session))
  )
}
function sync() {
  clearTimeout(deadlineTimer)
  if (!engine) return
  const { context, master } = engine
  if (!shouldPlay()) {
    master.gain.cancelScheduledValues(context.currentTime)
    master.gain.setValueAtTime(0, context.currentTime)
    clearTimeout(engine.music.transition)
    engine.music.audio?.pause()
    stopScene()
    return
  }
  const end = state.preview ? previewUntil : Date.parse(session?.phaseEndsAt)
  fade(master.gain, 1, 0.08)
  // Web Audio silences the output at the deadline even if a background
  // webview throttles its JS timers or server polling is delayed.
  if (Number.isFinite(end)) {
    const ms = Math.max(0, end - Date.now())
    const t = context.currentTime + ms / 1000
    master.gain.setTargetAtTime(0, Math.max(context.currentTime, t - 0.55), 0.09)
    master.gain.setValueAtTime(0, t)
    deadlineTimer = setTimeout(sync, ms + 10)
  }
  try {
    song(state.prefs.music)
  } catch {
    fail('音乐播放失败，请重试')
  }
  try {
    scene(state.prefs.ambience)
  } catch {
    fail('当前设备无法生成环境声')
  }
}
function shutDown() {
  clearTimeout(previewTimer)
  clearTimeout(deadlineTimer)
  if (!engine) return
  stopScene()
  stopSong()
  engine.context.close().catch(() => {})
  engine = null
}
export function followSession(next, startedHere = false) {
  const changed = next?.id !== session?.id
  session = next
  if (!next && state.preview) return
  if (startedHere || (changed && state.preview)) {
    clearTimeout(previewTimer)
    publish({ preview: false })
    if (startedHere && state.prefs.enabled) {
      takeControl()
      if (!engine) prepareAudio()
    } else publish({ owner: false })
  } else if (changed) publish({ owner: false, error: '' })
  if (!state.owner) return shutDown()
  sync()
}
export function stopPreview() {
  if (!state.preview) return
  publish({ preview: false, owner: false, error: '' })
  shutDown()
}
export function listen(changes = {}) {
  save({ ...changes, enabled: true })
  takeControl()
  prepareAudio()
  if (!session) {
    clearTimeout(previewTimer)
    previewUntil = Date.now() + 25000
    previewTimer = setTimeout(stopPreview, 25000)
    publish({ preview: true })
  }
  sync()
}
export function updateAudio(changes) {
  save(changes)
  if (!state.prefs.enabled) {
    publish({ preview: false, owner: false, error: '' })
    return shutDown()
  }
  volumes()
  if (!('musicVolume' in changes || 'ambienceVolume' in changes)) sync()
}
subscribeSounds(() => {
  if (soundsPaused() === state.recording) return
  publish({ recording: soundsPaused() })
  sync()
})
window.addEventListener('pagehide', () => {
  publish({ preview: false, owner: false })
  shutDown()
})
window.addEventListener('storage', (event) => {
  if (event.key === key && !state.owner) publish({ prefs: saved() })
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopPreview()
  else sync()
})
