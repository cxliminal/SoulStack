// A session from an older server has no focusMode and was always full-screen.
export function focusLocksWorkspace(session) {
  return !!session && session.focusMode !== 'relaxed' && !['completed', 'abandoned'].includes(session.status)
}

// A running pomodoro stops accumulating time at the end of the phase,
// even while the computer is asleep or before the background worker wakes up.
export function targetSecondsFor(session, phase = session.phase) {
  if (session.mode !== 'pomodoro') return null
  if (phase === 'focus') return session.focusMinutes * 60
  if (phase === 'short_break') return session.shortBreakMinutes * 60
  return session.longBreakMinutes * 60
}

export function computeDelta(session, nowMs) {
  if (session.status !== 'running' || !session.resumedAt) return 0
  const startMs = Date.parse(session.resumedAt)
  if (!Number.isFinite(startMs) || nowMs <= startMs) return 0
  const raw = Math.floor((nowMs - startMs) / 1000)
  if (session.mode === 'pomodoro') {
    const cap = Math.max(0, targetSecondsFor(session) - session.phaseElapsedSeconds)
    return Math.min(raw, cap)
  }
  return raw
}

export function focusClock(session, nowMs) {
  const delta = computeDelta(session, nowMs)
  const target = targetSecondsFor(session)
  const livePhaseElapsed = session.phaseElapsedSeconds + delta
  const liveFocusElapsed = session.phase === 'focus' ? session.elapsedSeconds + delta : session.elapsedSeconds
  const remainingSeconds = target == null ? null : Math.max(0, target - livePhaseElapsed)
  return {
    liveElapsedSeconds: liveFocusElapsed,
    livePhaseElapsedSeconds: livePhaseElapsed,
    phaseTargetSeconds: target,
    remainingSeconds,
  }
}

// Only a running/paused focus phase is not yet in completedRounds. The
// following break still belongs to that round until the next focus starts.
export function roundInCycle(session) {
  const inProgress = session.phase === 'focus' && ['running', 'paused'].includes(session.status)
  const round = session.completedRounds + Number(inProgress)
  return (Math.max(0, round - 1) % session.roundsPerCycle) + 1
}
