// Quick actions in lists, calendars and the inspector act on one occurrence.
// The full editor can opt in to series-wide changes with its original version.
export function scopeTaskEdit(record, op, changes) {
  if (
    record.kind !== 'task' ||
    !record.seriesId ||
    !record.seriesActive ||
    record.status !== 'active' ||
    !['update', 'cancel'].includes(op)
  )
    return changes
  return {
    ...changes,
    repeatScope: changes.status === 'completed' ? 'once' : (changes.repeatScope ?? 'once'),
    seriesVersion: changes.seriesVersion ?? record.seriesVersion,
  }
}
