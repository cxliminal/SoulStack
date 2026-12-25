import { useSyncExternalStore } from 'react'

// A persistent meeting row may exist before consent prompts complete or
// after a tab crashes. Only a live recorder may light up the recording dot.
// This channel is presentation only. Web Locks still arbitrate capture.
const listeners = new Set()
let here = null,
  remote = null,
  heartbeat,
  expiry
let channel
try {
  if (typeof window !== 'undefined') channel = new BroadcastChannel('soulstack-recording-status')
} catch {}
const snapshot = () => here || remote
const emit = () => listeners.forEach((f) => f())
const announce = () => {
  if (here) channel?.postMessage({ id: here.id, state: here.state })
}
const sync = () => {
  if (!here) channel?.postMessage({ query: true })
}

if (channel) {
  channel.onmessage = ({ data }) => {
    if (data?.query) return announce()
    if (here || typeof data?.id !== 'string') return
    if (data.state === 'ended' && remote?.id !== data.id) return
    clearTimeout(expiry)
    if (data.state === 'recording' || data.state === 'paused') {
      expiry = setTimeout(() => {
        remote = null
        emit()
        sync()
      }, 30000)
      if (remote?.id === data.id && remote.state === data.state) return
      remote = { id: data.id, state: data.state, elsewhere: true }
    } else remote = null
    emit()
  }
  window.addEventListener('pageshow', sync)
  window.addEventListener('focus', sync)
}
function subscribe(f) {
  listeners.add(f)
  if (listeners.size === 1) sync()
  return () => listeners.delete(f)
}
export function useRecordingActivity() {
  return useSyncExternalStore(subscribe, snapshot)
}
export function reportRecorder(id, state) {
  if (state === 'inactive' && here?.id !== id) return
  clearInterval(heartbeat)
  clearTimeout(expiry)
  remote = null
  if (state === 'inactive') {
    here = null
    channel?.postMessage({ id, state: 'ended' })
  } else {
    here = { id, state, elsewhere: false }
    announce()
    if (channel) heartbeat = setInterval(announce, 6000)
  }
  emit()
}

export function captureState(meeting, current) {
  if (!meeting || meeting.deletedAt || !['paused', 'recording'].includes(meeting.status))
    return meeting?.status
  if (current?.id === meeting.id) return current.state
  return meeting.status === 'recording' ? 'ready' : 'paused'
}
