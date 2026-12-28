export function normalizeSearch(value) {
  return String(value ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/\s+/gu, ' ')
    .trim()
}

export function parseSearch(query) {
  const terms = new Set()
  const tags = new Set()
  const input = normalizeSearch(query).replace(/[“”]/gu, '"')
  for (const [, quotedTag, phrase, word] of input.matchAll(/#"([^"]*)"|"([^"]*)"|([^\s"]+)/gu)) {
    if (quotedTag?.trim()) tags.add(quotedTag.trim())
    else if (word?.startsWith('#') && word.length > 1) tags.add(word.slice(1))
    else if (phrase || word) terms.add(phrase || word)
  }
  return { terms: [...terms], tags: [...tags] }
}

// Parse once before walking a list. This module is also used by Tasks
// and Projects without pulling in the full workspace index.
function matcher(query, readText, readTags) {
  if (!query?.trim()) return null
  const { terms, tags } = parseSearch(query)
  if (!terms.length && !tags.length) return null
  return (item, labels) => {
    const normalized = tags.length && readTags?.(item, labels)
    if (normalized) {
      if (!tags.every((tag) => normalized.includes(tag))) return false
      if (!terms.length) return true
    }
    const text = readText(item)
    if (!terms.every((term) => text.includes(term))) return false
    // Project numbers and other untagged data can contain literal hashes.
    return !!normalized || tags.every((tag) => text.includes('#' + tag))
  }
}

const textOf = (fields) => normalizeSearch(fields.join(' '))
export function collectionSearch(query) {
  return matcher(query, textOf, (_, labels) => labels?.map(normalizeSearch))
}

// Scope each cache to one immutable snapshot. Only normalize records that pass
// the other filters. A tag-only query never needs to read long descriptions.
function cached(read) {
  const values = new WeakMap()
  return (item) => {
    if (!values.has(item)) values.set(item, read(item))
    return values.get(item)
  }
}

export function createCollectionSearch(fields, tags) {
  const readText = cached((item) => textOf(fields(item)))
  const readTags = tags && cached((item) => tags(item).map(normalizeSearch))
  return (query) => matcher(query, readText, readTags)
}
