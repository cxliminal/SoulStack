import { WidgetType } from '@codemirror/view'

class BlockToken extends WidgetType {
  constructor(kind, label, pos) {
    super()
    Object.assign(this, { kind, label, pos })
  }
  eq(other) {
    return this.kind === other.kind && this.label === other.label && this.pos === other.pos
  }
  toDOM(view) {
    const el = document.createElement('span')
    el.className = 'nt-live-' + this.kind
    el.textContent = this.label
    el.title = '点击编辑 Markdown 标记'
    el.onmousedown = (e) => {
      if (e.button !== 0 || e.shiftKey) return
      e.preventDefault()
      view.dispatch({ selection: { anchor: this.pos } })
      view.focus()
    }
    return el
  }
}

function calloutTone(kind) {
  if (/^(tip|hint|success|check|done|important)$/.test(kind)) return 'green'
  if (/^(warning|caution|attention|question|help|faq)$/.test(kind)) return 'amber'
  if (/^(danger|error|bug|failure|fail|missing)$/.test(kind)) return 'red'
  if (/^(example|abstract|summary|tldr)$/.test(kind)) return 'purple'
  return 'blue'
}

// Decorations only change the editor view. Keep the source, selections and
// ordinary Markdown editing commands in the same coordinate system.
export function createLiveBlocks({ view, line, replace, skip, frontmatterEnd = 0 }) {
  const { doc, selection } = view.state
  const editing = (from, to) =>
    view.hasFocus &&
    selection.ranges.some((r) => (r.head >= from && r.head <= to) || (r.anchor >= from && r.anchor <= to))
  const lines = (from, to, visible, name) => {
    const start = Math.max(visible.from, from, frontmatterEnd)
    const end = Math.min(visible.to, to)
    if (start > end) return
    const last = doc.lineAt(end).number
    for (let n = doc.lineAt(start).number; n <= last; n++) line(doc.line(n).from, name)
  }
  return (node, visible) => {
    const { name, from, to } = node
    if (from < frontmatterEnd) return to > frontmatterEnd
    if (name === 'FencedCode' || name === 'CodeBlock' || name === 'HTMLBlock') {
      skip(from, to)
      lines(from, to, visible, 'pre')
      if (name !== 'FencedCode') return false
      const opener = doc.lineAt(from)
      const last = node.node.lastChild
      if (opener.to >= visible.from && !editing(from, opener.to)) {
        const info = node.node.firstChild?.nextSibling
        const label =
          info?.name === 'CodeInfo'
            ? doc.sliceString(info.from, Math.min(info.to, info.from + 48)).trim()
            : ''
        line(from, 'fence-start')
        replace(from, opener.to, new BlockToken('language', label || '代码', from))
      }
      if (
        last?.name === 'CodeMark' &&
        last.from > opener.to &&
        last.from <= visible.to &&
        !editing(last.from, last.to)
      ) {
        line(last.from, 'fence-end')
        replace(last.from, last.to)
      }
      // Quoted fences contain structural QuoteMark children. The parser
      // keeps the literal content in CodeText nodes, including any other '>'.
      return node.node.parent?.name === 'Blockquote'
    }
    if (/^(ATX|Setext)Heading[1-6]$/.test(name)) {
      const label = 'heading nt-live-h' + name.at(-1)
      if (name.startsWith('ATX')) line(from, label)
      else lines(from, doc.lineAt(to).from - 1, visible, label)
      return true
    }
    if (name === 'HeaderMark') {
      const row = doc.lineAt(from)
      if (editing(from, to)) return false
      if (node.node.parent?.name.startsWith('Setext')) {
        line(from, 'setext-rule')
        replace(from, to)
      } else {
        const initial = node.node.parent?.from === from
        const space = initial && /[ \t]/.test(row.text[to - row.from]) ? 1 : 0
        replace(from, to + space)
      }
      return false
    }
    if (name === 'HorizontalRule') {
      if (!editing(from, to)) replace(from, to, new BlockToken('divider', '', from))
      return false
    }
    if (name === 'Blockquote') {
      const row = doc.lineAt(from)
      const header = row.text.slice(from - row.from).match(/^>[ \t]*\[!([\w-]+)\][+-]?/)
      if (!header || row.text[from - row.from + header[0].length] === '(') {
        lines(from, to, visible, 'quote')
        return true
      }
      const kind = header[1].toLowerCase()
      const start = from + header[0].indexOf('[')
      const end = from + header[0].length
      lines(from, to, visible, 'quote nt-live-callout nt-live-' + calloutTone(kind))
      if (to <= visible.to) line(to, 'callout-end')
      if (row.to < visible.from) return true
      line(from, 'callout-title')
      if (!editing(start, end))
        replace(start, end, new BlockToken('callout-badge', kind.toUpperCase(), start))
      return true
    }
    if (name === 'QuoteMark') {
      if (!editing(from, to)) {
        const row = doc.lineAt(from)
        replace(from, to + (row.text[to - row.from] === ' ' ? 1 : 0))
      }
      return false
    }
    if (name === 'ListMark') {
      if (node.node.nextSibling?.name === 'Task' || editing(from, to)) return false
      const symbol = doc.sliceString(from, to)
      const numbered = /^\d/.test(symbol)
      const label = numbered ? symbol : from === doc.lineAt(from).from ? '•' : '◦'
      replace(from, to, new BlockToken(numbered ? 'list-number' : 'bullet', label, from))
      return false
    }
  }
}
