import { useState } from 'react'
import { useStack } from './common'

export function useApprovals(conversations, pendingOnly) {
  const { pending, deciding } = useStack()
  const [checked, setChecked] = useState(new Set())
  const [report, setReport] = useState(null)
  const [draft, setDraft] = useState(null)
  // Keep explicit IDs, never a "select future items" flag. Waiting approvals
  // already have a decision; they stay visible but cannot be decided again.
  const visible = new Set(conversations.map((turn) => turn.id))
  const available = pending.filter((p) => p.status === 'pending' && visible.has(p.conversationId))
  const selected = available.filter((p) => checked.has(p.id))
  const ids = new Set(selected.map((p) => p.id))
  function toggle(group, on) {
    const next = new Set(ids)
    for (const p of group) {
      if (on) next.add(p.id)
      else next.delete(p.id)
    }
    setChecked(next)
    setReport(null)
  }
  const showSelection = available.length > 0 && (pendingOnly || ids.size > 0)
  return {
    ids,
    available,
    selected,
    toggle,
    report,
    setReport,
    draft,
    setDraft,
    showSelection,
    locked: !!deciding,
  }
}
