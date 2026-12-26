import { useEffect, useMemo, useState } from 'react'
import { activityById, activitySnapshot, markThreads } from '../shared/thread-activity.mjs'

const key = 'soulstack.thread-activity.v1'
function load() {
  try {
    const stored = JSON.parse(localStorage.getItem(key))
    if (
      stored &&
      typeof stored === 'object' &&
      !Array.isArray(stored) &&
      Object.values(stored).every((value) => typeof value === 'string')
    )
      return stored
  } catch {
    // Private windows can still track activity in memory.
  }
  return null
}

function foreground() {
  return !document.hidden && document.hasFocus()
}

export function useThreadActivity({ threads, activeId, data, outgoing }) {
  const [receipts, setReceipts] = useState(load)
  const [visible, setVisible] = useState(foreground)
  const snapshot = useMemo(
    () => activitySnapshot(threads, data?.conversations, outgoing),
    [threads, data?.conversations, outgoing],
  )
  const byId = useMemo(() => activityById(snapshot, receipts), [snapshot, receipts])

  function mark(ids, unread) {
    // Merge with the latest cross-window state, even if the storage event
    // hasn't reached this window yet.
    const current = load() || receipts
    const next = markThreads(snapshot, current, ids, unread)
    if (next !== current) {
      try {
        localStorage.setItem(key, JSON.stringify(next))
      } catch {
        // Local storage may be full or disabled.
      }
    }
    setReceipts(next)
  }

  useEffect(() => {
    const visibility = () => setVisible(foreground())
    const sync = (event) => {
      if (event.key === key || event.key === null) setReceipts(load())
    }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('focus', visibility)
    window.addEventListener('blur', visibility)
    window.addEventListener('storage', sync)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('focus', visibility)
      window.removeEventListener('blur', visibility)
      window.removeEventListener('storage', sync)
    }
  }, [])

  // The initial shell also has an empty threads array. Treating it as a
  // snapshot marks every old reply unread as soon as /state arrives.
  const ready = data?.revision != null && Array.isArray(data.threads)
  const first = receipts === null
  const stamp = snapshot.get(activeId)?.stamp
  useEffect(() => {
    if (!ready) return
    if (visible && stamp !== undefined) mark([activeId])
    else if (first) mark([])
    // Only auto-read on entry, foregrounding or a new turn. Ordinary
    // polling must not override a manual "mark unread" on the open chat.
  }, [ready, first, activeId, visible, stamp])

  return {
    byId,
    markRead: (id) => mark([id]),
    markUnread: (id) => mark([id], true),
    markAllRead: () => mark(),
  }
}
