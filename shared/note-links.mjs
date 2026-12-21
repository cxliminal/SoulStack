import { parseNote } from './note-document.mjs'
export { localLink } from './note-document.mjs'

export const noteKey = (path) => path.trim().normalize('NFKC').toLowerCase().replace(/\.md$/i, '')
export const titleOf = (path) => path.split('/').at(-1)
export const folderOf = (path) => path.slice(0, Math.max(0, path.lastIndexOf('/')))

export function inFilter(p, filter) {
  if (p.deletedAt) return filter.kind === 'trash'
  if (filter.kind === 'advanced')
    return (
      !p.archived &&
      (!filter.folder || p.path.startsWith(filter.folder + '/')) &&
      (!filter.tag || p.tags.some((tag) => tag === filter.tag || tag.startsWith(filter.tag + '/'))) &&
      (!filter.days || +new Date(p.updatedAt) >= Date.now() - filter.days * 86400000) &&
      (!filter.tasks || p.openTasks > 0) &&
      (!filter.attachments ||
        p.links.some((l) =>
          /\.(?:png|apng|jpg|jpeg|gif|webp|svg|heic|pdf|mp3|mp4|m4a|mov|wav|ogg|opus|webm|docx?|pptx?|xlsx?|txt|csv|avif|bmp|tiff?|flac)$/i.test(
            l.target,
          ),
        ))
    )
  if (filter.kind === 'archive') return !!p.archived
  if (p.archived && filter.kind === 'all') return false
  if (filter.kind === 'inbox')
    return !p.archived && (!folderOf(p.path) || /^(速记|对话|会议|待办|摘录)\//.test(p.path))
  if (filter.kind === 'folder') return p.path.startsWith(filter.name + '/')
  if (filter.kind === 'tag')
    return p.tags.some((tag) => tag === filter.name || tag.startsWith(filter.name + '/'))
  if (filter.kind === 'tasks') return p.openTasks > 0
  if (filter.kind === 'pinned') return p.pinned
  if (filter.kind === 'private') return !p.agentAllowed || p.sensitive
  return filter.kind !== 'trash'
}

export function validVaultPath(path) {
  if (typeof path !== 'string' || !path || path.length > 640 || !path.isWellFormed()) return false
  // Full-width Chinese punctuation is valid filename text. Keep guarding
  // separators, dot segments and the ASCII characters reserved by filesystems.
  const normalized = path.replace(/[：？]/g, '。').normalize('NFKC')
  if (normalized.split('/').length !== path.split('/').length) return false
  return normalized
    .split('/')
    .every(
      (part) =>
        part.trim() === part &&
        part.length > 0 &&
        part.length <= 200 &&
        !part.startsWith('.') &&
        !part.endsWith('.') &&
        !/[:\\\0-\x1f\x7f*?"<>|]/.test(part),
    )
}
export function notePath(value) {
  if (typeof value !== 'string') return null
  const path = value.normalize('NFC').trim().replace(/\.md$/i, '').trim()
  return validVaultPath(path) &&
    !/[#\[\]^]/.test(path.normalize('NFKC')) &&
    !/\.md$/i.test(path.normalize('NFKC'))
    ? path
    : null
}
export function targetPath(origin, target, syntax = 'wiki') {
  const relative =
    target.startsWith('./') || target.startsWith('../') || (syntax === 'markdown' && !target.startsWith('/'))
  const parts = relative ? folderOf(origin).split('/').filter(Boolean) : []
  for (const part of target.replace(/^\//, '').split('/')) {
    if (part === '..') {
      if (!parts.length) return null
      parts.pop()
    } else if (part !== '.') parts.push(part)
  }
  return notePath(parts.join('/'))
}

export function noteIndex(pages) {
  const byPath = new Map(),
    byName = new Map(),
    byId = new Map()
  for (const item of pages) {
    if (item.deletedAt) continue
    byId.set(item.id, item)
    byPath.set(noteKey(item.path), item)
    const key = noteKey(titleOf(item.path))
    if (!byName.has(key)) byName.set(key, [])
    byName.get(key).push(item)
  }
  return { byPath, byName, byId }
}

export function linkCandidates(index, origin, target, syntax = 'wiki') {
  if (!target) return [index.byPath.get(noteKey(origin))].filter(Boolean)
  const path = targetPath(origin, target, syntax)
  if (!path) return []
  if (syntax === 'markdown' || target.startsWith('/') || /^\.{1,2}\//.test(target)) {
    return [index.byPath.get(noteKey(path))].filter(Boolean)
  }
  const key = noteKey(path)
  if (!key.includes('/') && folderOf(origin)) {
    const sibling = index.byPath.get(noteKey(folderOf(origin) + '/' + path))
    if (sibling) return [sibling]
  }
  const direct = index.byPath.get(key)
  if (direct) return [direct]
  const same = index.byName.get(noteKey(titleOf(path))) || []
  return key.includes('/') ? same.filter((f) => noteKey(f.path).endsWith('/' + key)) : same
}
export function resolveLink(index, origin, target, syntax = 'wiki') {
  const matches = linkCandidates(index, origin, target, syntax)
  return matches.length === 1 ? matches[0] : null
}
export function relativePath(origin, destination) {
  const source = folderOf(origin).split('/').filter(Boolean),
    parts = destination.split('/')
  while (source.length && parts[0] === source[0]) {
    source.shift()
    parts.shift()
  }
  return '../'.repeat(source.length) + parts.join('/')
}

export function rewriteLinks(markdown, sourceId, before, after, choices = {}) {
  const old = before.byId.get(sourceId)
  const current = after.byId.get(sourceId)
  if (!old || !current) return markdown
  let result = '',
    from = 0
  for (const l of parseNote(markdown).links) {
    const matches = linkCandidates(before, old.path, l.target, l.syntax)
    const target = matches.length === 1 ? matches[0] : matches.find((p) => p.id === choices[l.from])
    const next = after.byId.get(target?.id)
    if (!next || !l.target) continue
    const resolved = resolveLink(after, current.path, l.target, l.syntax)
    if (
      resolved?.id === next.id &&
      (target.path === next.path ||
        (noteKey(l.target) !== noteKey(target.path) && titleOf(target.path) === titleOf(next.path)))
    )
      continue
    let replacement
    if (l.syntax === 'wiki') {
      let path = next.path
      if (resolveLink(after, current.path, path)?.id !== next.id) path = '/' + path
      if (/\.md$/i.test(l.target)) path += '.md'
      const suffix = l.raw.slice(l.embed ? 3 : 2, -2).match(/(?:#|\\?\|).*$/)?.[0] || ''
      replacement = (l.embed ? '!' : '') + '[[' + path + suffix + ']]'
    } else {
      const path = relativePath(current.path, next.path) + (next.asset ? '' : '.md')
      const encoded = path.replace(/[ %()]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase())
      replacement = l.raw.replace(/(\]\()(<[^>]+>|[^\s)]+)/, (_, prefix, href) => {
        const wrapped = href.startsWith('<')
        const original = wrapped ? href.slice(1, -1) : href
        const hash = original.indexOf('#')
        const destination = encoded + (hash >= 0 ? original.slice(hash) : '')
        return prefix + (wrapped ? '<' + destination + '>' : destination)
      })
    }
    result += markdown.slice(from, l.from) + replacement
    from = l.to
  }
  return result + markdown.slice(from)
}

// Keep the original document in the index: extracting paragraphs does not
// move the entire file, and a link back to its other sections must stay valid.
export function transferLinks(markdown, source, destination, index, choices = {}) {
  const virtual = Symbol('selection')
  const view = (path) => ({
    ...index,
    byId: { get: (id) => (id === virtual ? { path } : index.byId.get(id)) },
  })
  const unresolved = []
  for (const link of parseNote(markdown).links) {
    const matches = linkCandidates(index, source, link.target, link.syntax)
    if (matches.length > 1 && !matches.some((p) => p.id === choices[link.from]))
      unresolved.push({ link, matches })
  }
  return { markdown: rewriteLinks(markdown, virtual, view(source), view(destination), choices), unresolved }
}
