import { parseDocument } from 'yaml'

// Parsing supplies locations for the editor, backlinks, search and the Agent.
// The Markdown source itself is never regenerated from the parsed form.
export function propertiesOf(markdown) {
  const front = markdown.match(/^\uFEFF?---[ \t]*\r?\n([\s\S]*?)^(?:---|\.\.\.)[ \t]*(?:\r?\n|$)/m)
  if (!front || front.index !== 0) return { end: 0, fields: {} }
  const end = front[0].length
  if (end > 32768) return { end, fields: {} }
  try {
    const doc = parseDocument(front[1], { schema: 'failsafe', resolveKnownTags: false, logLevel: 'silent' })
    if (doc.errors.length) return { end, fields: {} }
    const fields = doc.toJS({ maxAliasCount: 0 })
    return { end, fields: fields && typeof fields === 'object' && !Array.isArray(fields) ? fields : {} }
  } catch {
    return { end, fields: {} }
  }
}

function mask(s) {
  return s.replace(/[^\r\n]/g, ' ')
}
function visibleSource(source, commentsOnly = false, keepColumns = false) {
  let fence = null,
    comment = false
  const hide = (s) => (commentsOnly ? s : mask(s))
  return source.replace(/[^\n]+/g, (line) => {
    if (fence) {
      if (fence.test(line)) fence = null
      return hide(line)
    }
    const start = !comment && line.match(/^ {0,3}(`{3,}|~{3,})/)
    if (start) {
      fence = new RegExp('^ {0,3}' + start[1][0] + '{' + start[1].length + ',}\\s*$')
      return hide(line)
    }
    if (!comment && /^(?: {4}|\t)\S/.test(line) && !/^\s+[-*+]\s/.test(line)) return hide(line)
    if (!comment && !/[`%\\]/.test(line)) return line
    let result = '',
      from = 0
    for (let i = 0; i < line.length; i++) {
      if (comment) {
        const end = line.indexOf('%%', i)
        const to = end < 0 ? line.length : end + 2
        result += commentsOnly && !keepColumns ? '' : mask(line.slice(i, to))
        from = to
        i = to - 1
        comment = end < 0
        continue
      }
      if (line[i] === '\\') {
        result += line.slice(from, i) + hide(line.slice(i, i + 2))
        i++
        from = i + 1
      } else if (line[i] === '`') {
        let stop = i + 1
        while (line[stop] === '`') stop++
        const closing = line.indexOf(line.slice(i, stop), stop)
        if (closing < 0) {
          i = stop - 1
          continue
        }
        const to = closing + stop - i
        result += line.slice(from, i) + hide(line.slice(i, to))
        from = to
        i = to - 1
      } else if (line.startsWith('%%', i)) {
        result += line.slice(from, i) + (commentsOnly && !keepColumns ? '' : '  ')
        comment = true
        i++
        from = i + 1
      }
    }
    return result + line.slice(from)
  })
}

export function stripComments(source, keepColumns = false) {
  return visibleSource(source, true, keepColumns)
}
export function tagList(raw) {
  const values = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[，,\s]+/) : []
  return values
    .filter((t) => typeof t === 'string')
    .map((t) => t.trim().replace(/^#/, ''))
    .filter((t) => /^[\p{L}\p{N}\p{M}_/-]{1,120}$/u.test(t) && /[^\p{N}]/u.test(t))
}
export function localLink(raw) {
  let value
  try {
    value = decodeURIComponent(raw.trim())
  } catch {
    return null
  }
  if (/^([a-z][\w+.-]*:|\/\/)|[\\\u0000-\u001f]/i.test(value)) return null
  const i = value.indexOf('#')
  return { target: i < 0 ? value : value.slice(0, i), anchor: i < 0 ? '' : value.slice(i + 1) }
}
export function wikiParts(raw) {
  const embed = raw.startsWith('!')
  const inner = raw.slice(embed ? 3 : 2, -2).replaceAll('\\|', '|')
  const pipe = inner.indexOf('|')
  const full = pipe < 0 ? inner : inner.slice(0, pipe)
  const hash = full.indexOf('#')
  return {
    target: (hash < 0 ? full : full.slice(0, hash)).trim(),
    anchor: hash < 0 ? '' : full.slice(hash + 1).trim(),
    alias: pipe < 0 ? '' : inner.slice(pipe + 1).trim(),
    embed,
  }
}
export const wikiPattern = /!?\[\[([^\[\]\r\n]{1,1024})\]\]/
const documentLinks =
  /!?\[\[[^\[\]\n\r]{1,1024}\]\]|!?\[([^\[\]\n\r]{0,512})\]\((<[^<>\r\n]{1,1024}>|[^\s)]{1,1024})(?:[ \t]+["'][^"'\n\r]*["'])?\)/g
// Expose only prose to the local unlinked-mentions search. Keep newline
// positions intact so a match can be opened at the right line.
export function noteProse(markdown) {
  const { end } = propertiesOf(markdown)
  return (mask(markdown.slice(0, end)) + visibleSource(markdown.slice(end)))
    .replace(documentLinks, mask)
    .replace(/(?:https?:\/\/|mailto:|www\.)[^\s<>]+/gi, mask)
}
export function parseNote(markdown) {
  const { end, fields } = propertiesOf(markdown)
  const text = mask(markdown.slice(0, end)) + visibleSource(markdown.slice(end))
  const aliases = fields.aliases ?? fields.alias
  const names = (typeof aliases === 'string' ? aliases.split(/[,，]/) : Array.isArray(aliases) ? aliases : [])
    .filter((s) => typeof s === 'string' && s.trim())
    .map((s) => s.trim().slice(0, 256))
  const tags = new Set(tagList(fields.tags ?? fields.tag))
  const headings = [],
    tasks = [],
    links = [],
    blocks = []
  let offset = 0,
    line = 0,
    snippet = ''
  for (const raw of text.split('\n')) {
    line++
    const value = raw.replace(/\r$/, '')
    const original = markdown.slice(offset, offset + value.length)
    const heading = value.match(/^ {0,3}(#{1,6})[ \t]+/)
    if (heading) {
      const title = stripComments(original.slice(heading[0].length))
        .trimEnd()
        .replace(/[ \t]+#+$/, '')
        .trim()
        .slice(0, 400)
      if (title) headings.push({ line, level: heading[1].length, title })
    }
    const task = value.match(/^\s*(?:>\s*)*(?:[-*+]|\d+[.)])\s+\[([xX ])\](?:[ \t]|$)/)
    if (task) {
      const position = value.indexOf('[') + 1
      const text = stripComments(original.slice(position + 2)).trim()
      tasks.push({ checked: task[1] !== ' ', line, text, position: offset + position })
    }
    const block = value.match(/(?:^|\s)\^([A-Za-z0-9-]+)\s*$/)
    if (block) blocks.push({ id: block[1], line })
    if (!heading && !snippet && value.trim()) snippet = value.trim().slice(0, 160).toWellFormed()
    const withoutLinks = value.replace(documentLinks, (whole, alias, href, at) => {
      const source = original.slice(at, at + whole.length)
      let link
      if (href === undefined) link = { ...wikiParts(source), syntax: 'wiki' }
      else {
        const local = localLink(href.replace(/^<|>$/g, ''))
        if (!local) return mask(whole)
        link = { ...local, alias, embed: whole.startsWith('!'), syntax: 'markdown' }
      }
      if (link.target || link.anchor)
        links.push({ ...link, line, from: offset + at, to: offset + at + whole.length, raw: source })
      return mask(whole)
    })
    for (const m of withoutLinks.matchAll(/(?:^|[\s，。、【（(>])#([\p{L}\p{M}\p{N}_/-]{1,120})/gu)) {
      if (/[^\p{N}]/u.test(m[1])) tags.add(m[1])
    }
    offset += raw.length + 1
  }
  return {
    tags: [...tags],
    aliases: [...new Set(names)],
    headings,
    tasks,
    links,
    blocks,
    snippet,
    frontmatterEnd: end,
  }
}

export function noteSections(source, anchor) {
  if (!anchor) return { line: 1, markdown: source }
  const parsed = parseNote(source)
  const lines = source.split(/\r?\n/)
  if (anchor[0] === '^') {
    const block = parsed.blocks.find((b) => b.id === anchor.slice(1))
    if (!block) return null
    let line = block.line
    if (lines[line - 1].trim() === anchor && line > 1) {
      while (line > 1 && !lines[line - 2].trim()) line--
      while (line > 1 && lines[line - 2].trim() && !/^#/.test(lines[line - 2])) line--
    }
    return { line, markdown: lines.slice(line - 1, block.line).join('\n') }
  }
  const heading = parsed.headings.find((h) => h.title.toLowerCase() === anchor.toLowerCase())
  if (!heading) return null
  const next = parsed.headings.find((h) => h.line > heading.line && h.level <= heading.level)
  return {
    line: heading.line,
    markdown: lines
      .slice(heading.line - 1, next ? next.line - 1 : undefined)
      .join('\n')
      .trimEnd(),
  }
}
