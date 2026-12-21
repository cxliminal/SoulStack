import { noteSections, parseNote, propertiesOf, stripComments } from './note-document.mjs'

// Mask the complete document before slicing, including multi-line comments
// that may start outside the requested paragraph.
export function visibleLines(markdown) {
  const { end } = propertiesOf(markdown)
  return (markdown.slice(0, end).replace(/[^\r\n]/g, '') + stripComments(markdown.slice(end))).split(/\r?\n/)
}
function crop(value, limit, term = '') {
  const text = value?.trim() || ''
  const from = Math.max(0, text.indexOf(term) - Math.floor(limit / 3))
  return (
    (from ? '…' : '') +
    text.slice(from, from + limit) +
    (from + limit < text.length ? '…' : '')
  ).toWellFormed()
}
export function quoteContext(markdown, points) {
  const lines = visibleLines(markdown)
  return points.map(({ line, target }) => ({
    line,
    previous: crop(lines[line - 2], 88),
    sentence: crop(lines[line - 1], 220, target),
    next: crop(lines[line], 88),
  }))
}

export function quoteAt(markdown, line, id) {
  if (!Number.isInteger(line) || line < 1 || !/^[a-zA-Z0-9-]+$/.test(id)) return null
  const parsed = parseNote(markdown)
  const visible = visibleLines(markdown)
  const raw = markdown.split(/\r?\n/)
  if (!visible[line - 1]?.trim()) return null
  const heading = parsed.headings.find((h) => h.line === line)
  if (heading) {
    if (
      /[#|\[\]]/.test(heading.title) ||
      parsed.headings.filter((h) => h.title.toLowerCase() === heading.title.toLowerCase()).length !== 1
    )
      return null
    const section = noteSections(markdown, heading.title)
    if (section?.line !== line) return null
    return {
      line,
      anchor: heading.title,
      text: visible
        .slice(line - 1, line - 1 + section.markdown.split('\n').length)
        .join('\n')
        .trim(),
      heading: true,
    }
  }
  let end = line
  while (
    end < raw.length &&
    raw[end].trim() &&
    !/^\s*#/.test(raw[end]) &&
    !/\s*\^[a-zA-Z0-9-]+\s*$/.test(raw[end - 1])
  )
    end++
  const block = parsed.blocks.find((b) => b.line === end)
  const anchor = '^' + (block?.id || id)
  let next = markdown
  if (!block) {
    // A standalone block marker leaves existing text, task labels, trailing
    // whitespace and mixed line endings intact.
    let where = -1
    for (let i = 0; i < end; i++) {
      where = markdown.indexOf('\n', where + 1)
      if (where < 0) {
        where = markdown.length
        break
      }
    }
    if (markdown[where - 1] === '\r') where--
    next =
      markdown.slice(0, where) + (markdown.includes('\r\n') ? '\r\n' : '\n') + anchor + markdown.slice(where)
  }
  const section = noteSections(next, anchor)
  if (
    !section ||
    section.line > line ||
    section.line + section.markdown.split('\n').length - 1 !== (block ? end : end + 1)
  )
    return null
  const text = visible
    .slice(section.line - 1, end)
    .join('\n')
    .trimEnd()
  const body = block && text.endsWith(anchor) ? text.slice(0, -anchor.length).trim() : text.trim()
  if (!body) return null
  return { line: section.line, anchor, text: body, ...(!block ? { next } : {}) }
}
export function quoteMarkdown(note, part, type) {
  if (type === 'snapshot') {
    // Escaping prevents live embeds or to-dos inside the frozen quote.
    const frozen = part.text.replace(/[\\`*_[\]<>!#|~^]/g, '\\$&').replace(/^/gm, '> ')
    return frozen + '\n\n[原文快照 · v' + note.version + '](#notes/' + note.id + '/L' + part.line + ')'
  }
  if (part.next) throw new Error('请先为原文创建段落标记。')
  return (type === 'embed' ? '!' : '') + '[[/' + note.path + '#' + part.anchor + ']]'
}
