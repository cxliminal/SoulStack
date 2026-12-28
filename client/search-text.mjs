import { normalizeSearch, parseSearch } from '../shared/search.mjs'

export function searchWords(query) {
  const { terms, tags } = parseSearch(query)
  return [...new Set([...terms, ...tags])].filter(Boolean).sort((a, b) => b.length - a.length)
}

// Search the same normalized text as the index, but render the original
// graphemes, including full-width punctuation, whitespace and combining marks.
const segments = typeof Intl.Segmenter === 'function' && new Intl.Segmenter('zh', { granularity: 'grapheme' })

export function highlightedParts(text, words) {
  const source = String(text ?? '')
  if (!words.length || !source) return [{ text: source }]
  const normalized = normalizeSearch(source)
  const hits = words.filter((word) => normalized.includes(word))
  if (!hits.length) return [{ text: source }]
  let searchable = source.toLowerCase()
  let starts
  let ends
  if (normalized !== searchable || searchable.length !== source.length) {
    searchable = ''
    starts = []
    ends = []
    let index = 0
    for (const item of segments ? segments.segment(source) : source) {
      const part = item.segment ?? item
      let value = part.normalize('NFKC').toLowerCase().replace(/\s+/gu, ' ')
      if (value === ' ' && searchable.endsWith(' ')) value = ''
      for (let i = 0; i < value.length; i++) {
        starts.push(index)
        ends.push(index + part.length)
      }
      searchable += value
      index += part.length
    }
  }

  const parts = []
  let offset = 0
  for (let pos = 0; pos < searchable.length;) {
    const word = hits.find((candidate) => searchable.startsWith(candidate, pos))
    if (!word) {
      pos++
      continue
    }
    const start = starts ? starts[pos] : pos
    pos += word.length
    const end = ends ? ends[pos - 1] : pos
    if (start < offset) continue
    if (start > offset) parts.push({ text: source.slice(offset, start) })
    parts.push({ text: source.slice(start, end), mark: true })
    offset = end
  }
  if (offset < source.length) parts.push({ text: source.slice(offset) })
  return parts
}
