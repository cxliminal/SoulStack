const equalTitle = (a, b) => a.replace(/^(去|要|记得)|\s+/g, '') === b.replace(/^(去|要|记得)|\s+/g, '')
export const sameTask = (a, b) =>
  equalTitle(a.title, b.title) &&
  (a.planTime || null) === (b.planTime || null) &&
  (a.remindAt || null) === (b.remindAt || null) &&
  // Without a reminder time, two explicitly different plan days are distinct slots.
  (!!a.remindAt || !a.planDate || !b.planDate || a.planDate === b.planDate)
export function duplicates(rows, a) {
  return rows
    .filter(
      (r) =>
        !r.deletedAt &&
        r.status === 'active' &&
        r.kind === 'task' &&
        a.kind === 'task' &&
        a.op === 'create' &&
        sameTask(a.changes, r),
    )
    .map(({ id, title, version, kind }) => ({ id, title, version, kind }))
}
