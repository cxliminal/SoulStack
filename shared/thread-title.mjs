export const DEFAULT_THREAD_TITLE = '新对话'

export function deriveTitle(text = '', hasFiles = false) {
  const clean = String(text || '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!clean) return hasFiles ? '附件对话' : DEFAULT_THREAD_TITLE
  return clean.length > 28 ? clean.slice(0, 28) + '…' : clean
}
