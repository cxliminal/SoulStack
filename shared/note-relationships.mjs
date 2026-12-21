const marker = /\[打开待办\]\(#task\/([0-9a-f-]{36})\)/i

// A pasted link cannot authorize a write. If somebody duplicates a linked
// paragraph, neither checkbox controls the task until the ambiguity is resolved.
export const boundId = (item) => item.text.match(marker)?.[1]
export const checklistTitle = (item) =>
  item.text
    .replace(marker, '')
    .replace(/\s+\^[\w-]+$/, '')
    .trim()

export function taskLines(tasks) {
  const result = new Map()
  for (const item of tasks) {
    const id = boundId(item)
    if (id) result.set(id, result.has(id) ? null : item.line)
  }
  return result
}
