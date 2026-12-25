import { ensureSyntaxTree, language, syntaxTree } from '@codemirror/language'
import { markdownLanguage } from '@codemirror/lang-markdown'

const markers = { bold: '**', italic: '*', strike: '~~', highlight: '==', code: '`' }
export const inlineMarks = new Set(Object.keys(markers))
const styles = { StrongEmphasis: 'bold', Emphasis: 'italic', Strikethrough: 'strike', InlineCode: 'code' }

const frontmatterCache = new WeakMap()

// Text is immutable. Reuse the boundary while the user navigates or selects.
export function frontmatterEnd(doc) {
  if (frontmatterCache.has(doc)) return frontmatterCache.get(doc)
  let end = 0
  if (doc.lines > 1 && /^\uFEFF?---[ \t]*$/.test(doc.line(1).text)) {
    let offset = doc.line(1).length + 1
    for (const line of doc.iterLines(2)) {
      offset += line.length + 1
      if (/^(---|\.\.\.)[ \t]*$/.test(line)) {
        end = Math.min(offset, doc.length)
        break
      }
    }
  }
  frontmatterCache.set(doc, end)
  return end
}

function emptyMark(doc, pos) {
  for (const [key, mark] of Object.entries(markers)) {
    const from = pos - mark.length,
      to = pos + mark.length
    if (
      from >= 0 &&
      to <= doc.length &&
      doc.sliceString(from, to) === mark + mark &&
      doc.sliceString(Math.max(0, from - 1), from) !== mark[0] &&
      doc.sliceString(to, to + 1) !== mark[0]
    )
      return { key, from, to, start: pos, end: pos }
  }
}

// Keep structural prefixes, indentation and trailing spaces outside the marks.
function lineRange(doc, row, selection, tree) {
  const empty = selection.empty
  let from = Math.max(row.from, selection.from)
  let to = Math.min(row.to, selection.to)
  const blockId = row.text.match(/(?:^|[ \t]+)\^[A-Za-z0-9-]+[ \t]*$/)
  if (blockId) {
    if (from >= row.from + blockId.index) return
    to = Math.min(to, row.from + blockId.index)
  }
  if (!empty) {
    const prefix = row.text.match(
      /^(?:[ \t]*>[ \t]*)*(?:\[![\w-]+\][-+]?[ \t]+)?[ \t]*(?:#{1,6}[ \t]+|(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?/,
    )[0]
    from = Math.max(from, row.from + prefix.length)
    if (prefix.includes('#')) {
      const closing = row.text.match(/[ \t]+#+[ \t]*$/)
      if (closing) to = Math.min(to, row.from + closing.index)
    }
    if (from >= to) return
    const value = doc.sliceString(from, to)
    from += value.length - value.trimStart().length
    to -= value.length - value.trimEnd().length
    if (from >= to) return
  }
  const pending = empty && emptyMark(doc, from)
  const spans = [],
    protectedRanges = []
  let blocked = false
  tree.iterate({
    from: row.from,
    to: row.to,
    enter(node) {
      const { name, from: a, to: b } = node
      if (a > row.to || b < row.from) return false
      if (['FencedCode', 'CodeBlock', 'HTMLBlock', 'Table', 'HorizontalRule'].includes(name)) {
        // An empty pair of ** or ~~ may itself parse as a divider or a fence.
        blocked = !(
          pending &&
          pending.from === a &&
          pending.to === row.to &&
          ['HorizontalRule', 'FencedCode'].includes(name)
        )
        return false
      }
      if (['URL', 'Escape', 'HTMLTag', 'Image', 'Link'].includes(name)) {
        const wiki = name === 'Link' && a > row.from && doc.sliceString(a - 1, a + 1) === '[['
        protectedRanges.push({ from: wiki ? a - 1 : a, to: wiki ? b + 1 : b })
        return false
      }
      const key = styles[name]
      if (!key) return
      const { firstChild, lastChild } = node.node
      if (!firstChild || !lastChild || firstChild === lastChild) return
      let start = firstChild.to,
        end = lastChild.from
      if (key === 'code') {
        protectedRanges.push({ from: a, to: b, code: true })
        if (
          (doc.sliceString(start, start + 2) === ' `' || doc.sliceString(end - 2, end) === '` ') &&
          doc.sliceString(start, start + 1) === ' ' &&
          doc.sliceString(end - 1, end) === ' '
        ) {
          start++
          end--
        }
      }
      spans.push({ key, from: a, to: b, start, end })
    },
  })
  if (blocked) return
  if (row.text.includes('==')) {
    for (const match of row.text.matchAll(/==([^=\n]+)==/g)) {
      const a = row.from + match.index,
        b = a + match[0].length
      if (protectedRanges.some((p) => a < p.to && b > p.from && (p.code || a >= p.from || b <= p.to)))
        continue
      spans.push({ key: 'highlight', from: a, to: b, start: a + 2, end: b - 2 })
    }
  }
  const active = new Map()
  // The source selection may include one or both sets of delimiters.
  // Selecting ***text*** should identify both nested formats.
  let left = from,
    right = to
  for (const span of spans.sort((a, b) => a.from - b.from)) {
    if (span.from <= left && span.to >= right && left < span.to && right > span.from) {
      active.set(span.key, span)
      if (!empty) {
        left = Math.max(left, span.start)
        right = Math.min(right, span.end)
      }
    }
  }
  if (pending && !spans.some((s) => (from > s.from && from < s.start) || (from > s.end && from < s.to)))
    active.set(pending.key, pending)
  for (const p of protectedRanges) {
    if (from >= p.to || to <= p.from || (from <= p.from && to >= p.to)) continue
    if (!p.code || !active.has('code')) return
    return { from, to, active: new Map([['code', active.get('code')]]), codeOnly: true }
  }
  return { from, to, active, spans }
}

function* ranges(state) {
  const { doc } = state
  const selection = state.selection.main
  const first = doc.lineAt(selection.from).number
  const last = doc.lineAt(Math.max(selection.from, selection.to - 1)).number
  const front = frontmatterEnd(doc)
  let parsed = syntaxTree(state)
  const upto = doc.line(last).to
  // A long note may be only partly parsed. Never assume the unparsed tail
  // is ordinary prose, since it could be inside a fenced code block.
  if (parsed.length < upto) {
    parsed = state.facet(language)
      ? ensureSyntaxTree(state, upto, 10)
      : markdownLanguage.parser.parse(doc.toString())
    if (!parsed) return
  }
  for (let n = first; n <= last; n++) {
    const row = doc.line(n)
    if (row.from < front) continue
    const range = lineRange(doc, row, selection, parsed)
    if (range) yield range
  }
}

export function activeFormats(state) {
  let common = null
  for (const part of ranges(state)) {
    if (!common) common = new Set(part.active.keys())
    else for (const key of common) if (!part.active.has(key)) common.delete(key)
    if (!common.size) break
  }
  return common ?? new Set()
}

export function inlineFormat(state, key) {
  if (!Object.hasOwn(markers, key) || state.readOnly || state.selection.ranges.length !== 1) return null
  const { doc } = state
  const { from, to, anchor, empty } = state.selection.main
  const parts = [...ranges(state)].filter((part) => {
    if (part.codeOnly) return key === 'code'
    if (part.active.has(key)) return true
    if (
      key === 'highlight' &&
      part.spans.some((s) => s.key === 'code' && s.from < part.to && s.to > part.from)
    )
      return false
    // Don't splice delimiters into a partially selected formatted span.
    return !part.spans.some(
      (s) =>
        s.from < part.to &&
        part.from < s.to &&
        !(s.from >= part.from && s.to <= part.to) &&
        !(s.start <= part.from && s.end >= part.to),
    )
  })
  const remove = parts.every((p) => p.active.has(key))
  const changes = []
  let next
  for (const part of parts) {
    const span = part.active.get(key)
    if (remove) {
      if (changes.length && changes.at(-1).to >= span.to) continue
      changes.push({ from: span.from, to: span.start }, { from: span.end, to: span.to })
    } else if (!span) {
      let left = markers[key],
        right = left
      if (key === 'code' && !empty) {
        const text = doc.sliceString(part.from, part.to)
        for (const m of text.matchAll(/`+/g)) if (m[0].length >= left.length) left = m[0] + '`'
        right = left
        if (text.startsWith('`') || text.endsWith('`')) {
          left += ' '
          right = ' ' + right
        }
      }
      if (empty) {
        next = { anchor: from + left.length }
        changes.push({ from, insert: left + right })
      } else {
        changes.push({ from: part.from, insert: left })
        // Normalize mixed selections such as **one** two to **one two**.
        if (key !== 'code') {
          for (const s of part.spans) {
            if (s.key === key && s.from >= part.from && s.to <= part.to)
              changes.push({ from: s.from, to: s.start }, { from: s.end, to: s.to })
          }
        }
        changes.push({ from: part.to, insert: right })
      }
    }
  }
  if (!changes.length) return null
  const ops = state.changes(changes)
  const start = ops.mapPos(from, 1),
    end = ops.mapPos(to, -1)
  return {
    changes: ops,
    selection: next ?? (anchor === from ? { anchor: start, head: end } : { anchor: end, head: start }),
  }
}
