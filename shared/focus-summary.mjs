import { DateTime } from 'luxon'

export function focusDay(session) {
  const when = session.endedAt || session.startedAt
  return when ? DateTime.fromISO(when, { zone: 'Asia/Shanghai' }).toISODate() : null
}

export function focusHistory(focus) {
  return [...(focus?.recent || []), ...(focus?.older || [])]
}

export function formatDuration(minutes) {
  const mins = Math.max(0, Math.round(Number(minutes) || 0))
  if (mins < 60) return `${mins} 分钟`
  const h = Math.floor(mins / 60)
  const m = mins % 60
  return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`
}

export function formatTimer(totalSeconds) {
  const s = Math.max(0, Math.floor(Number(totalSeconds) || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  const pad = (n) => String(n).padStart(2, '0')
  return h > 0 ? `${pad(h)}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`
}

// State includes the older compact rows too, unlike the task detail snapshot.
export function completedFocus(focus) {
  return focusHistory(focus).filter((s) => s.status === 'completed')
}

export function totalFocusSeconds(sessions) {
  return sessions.reduce((sum, s) => sum + (s.elapsedSeconds || 0), 0)
}

export function focusDuration(seconds) {
  return seconds < 60 ? seconds + ' 秒' : formatDuration(seconds / 60)
}
