import { linkCandidates, noteKey, relativePath, resolveLink, titleOf } from './note-catalog.mjs'
import { parseNote } from './note-document.mjs'

export * from './note-catalog.mjs'
export { localLink } from './note-document.mjs'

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
