// A reply arrives by updating a generating turn in place. Its ID alone
// cannot distinguish "saw the question" from "saw the answer".
export function activitySnapshot(threads, conversations, outgoing) {
  const latest = new Map()
  // /state lists turns oldest first. A locally merged response may already
  // have landed here even if the next request for thread metadata failed.
  for (const turn of conversations || []) {
    if (!turn.threadId) continue
    const count = (latest.get(turn.threadId)?.count || 0) + 1
    latest.set(turn.threadId, { count, turn })
  }
  const snapshot = new Map()
  for (const thread of threads) {
    const { id } = thread
    const entry = latest.get(id)
    const turn = entry?.turn
    const status = turn?.status ?? thread.lastStatus
    const running = Boolean(
      outgoing?.has(id) || thread.nativeActive || status === 'generating' || (!turn && thread.running),
    )
    const count = Math.max(entry?.count || 0, thread.turnCount || 0)
    const token = turn?.id || thread.lastTurnId || thread.lastActivityAt
    // Increasing revisions prevent a slower window with a stale /state
    // response from marking an already-read reply as unseen again.
    const revision = count * 2 + Number(status !== 'generating')
    const stamp = count && token ? revision + ':' + token : ''
    snapshot.set(id, {
      stamp,
      running,
      pending: thread.pendingCount || 0,
      failed: !running && status === 'failed',
      scheduled: Boolean(thread.scheduled),
    })
  }
  return snapshot
}

function newer(a, b) {
  return Number.parseInt(a, 10) > (Number.parseInt(b, 10) || 0)
}

export function activityById(snapshot, receipts) {
  const result = new Map()
  for (const [id, { stamp, ...state }] of snapshot) {
    const read = receipts?.[id]
    const unread = read === '!' || Boolean(receipts && stamp && read !== stamp && !newer(read, stamp))
    const active = state.running || state.pending > 0 || state.failed || unread
    result.set(id, { ...state, unread, active })
  }
  return result
}

// Store only turn revisions and IDs, never message content. The first
// snapshot is the baseline. Later snapshots leave unseen turns untouched.
export function markThreads(snapshot, receipts, ids = snapshot.keys(), unread = false) {
  let next = receipts
  if (!next) next = Object.fromEntries([...snapshot].map(([id, state]) => [id, state.stamp]))
  for (const id of ids) {
    if (!snapshot.has(id)) continue
    const stamp = unread ? '!' : snapshot.get(id).stamp
    if (stamp === next[id] || (!unread && newer(next[id], stamp))) continue
    if (next === receipts) next = { ...next }
    next[id] = stamp
  }
  return next
}
