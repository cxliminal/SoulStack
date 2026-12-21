import { StateEffect, StateField } from '@codemirror/state'
import { Decoration, EditorView, ViewPlugin, WidgetType, showTooltip } from '@codemirror/view'
import { closeCompletion, startCompletion } from '@codemirror/autocomplete'
import { syntaxTree } from '@codemirror/language'
import { parseNote, wikiParts, localLink } from '../shared/note-document.mjs'
import { resolveLink } from '../shared/note-links.mjs'
import { isEmbeddable, parseTable, paragraphMove, webURL } from './note-writing-data.mjs'

export const refreshPreview = StateEffect.define()
export const targetLine = StateEffect.define()
export const jumpHighlight = StateField.define({
  create: () => Decoration.none,
  update(value, tr) {
    for (const effect of tr.effects)
      if (effect.is(targetLine))
        return Decoration.set([Decoration.line({ class: 'nt-live-target' }).range(effect.value)])
    return tr.docChanged || tr.selection ? Decoration.none : value
  },
  provide: (field) => EditorView.decorations.from(field),
})

function button(label, text, action) {
  const el = document.createElement('button')
  el.type = 'button'
  el.setAttribute('aria-label', label)
  el.title = label
  el.textContent = text
  el.onmousedown = (e) => e.preventDefault()
  el.onclick = (e) => {
    e.preventDefault()
    e.stopPropagation()
    action()
  }
  return el
}
export function selectionTools(get, format) {
  return showTooltip.compute(['selection'], (state) => {
    const { from, to, head, empty } = state.selection.main
    if (empty || state.selection.ranges.length !== 1) return null
    return {
      pos: head,
      end: head,
      above: true,
      arrow: false,
      create(view) {
        const dom = document.createElement('div')
        dom.className = 'nt-selection-tools'
        dom.setAttribute('role', 'toolbar')
        dom.setAttribute('aria-label', '选中文字操作')
        for (const [key, short, label] of [
          ['bold', 'B', '加粗'],
          ['italic', 'I', '斜体'],
          ['strike', 'S', '删除线'],
          ['highlight', '高亮', '高亮'],
          ['link', '双链', '链接笔记'],
        ]) {
          dom.append(button('选区' + label, short, () => format(view, key)))
        }
        if (get().onExtract)
          dom.append(
            button('选段独立成篇', '拆为新篇', () => {
              const sel = view.state.selection.main
              if (!sel.empty) get().onExtract?.(view.state.sliceDoc(sel.from, sel.to), sel.from, sel.to)
            }),
          )
        return { dom }
      },
    }
  })
}

class TaskMarker extends WidgetType {
  constructor(line, checked, label, get) {
    super()
    Object.assign(this, { line, checked, label, get })
  }
  eq(item) {
    return this.line === item.line && this.label === item.label && this.checked === item.checked
  }
  toDOM(view) {
    const el = document.createElement('input')
    el.type = 'checkbox'
    el.className = 'nt-live-check'
    el.checked = this.checked
    el.setAttribute('aria-label', '勾选 ' + (this.label || '清单项'))
    el.onclick = () => {
      const props = this.get()
      if (props.onLinkedCheck?.({ line: this.line })) {
        el.checked = this.checked
        return
      }
      const row = view.state.doc.line(this.line)
      const task = parseNote(view.state.sliceDoc()).tasks.find((t) => t.line === this.line)
      if (!task) {
        el.checked = this.checked
        return
      }
      const pos = task.position
      if (pos >= row.from && pos < row.to)
        view.dispatch({
          changes: { from: pos, to: pos + 1, insert: task.checked ? ' ' : 'x' },
          userEvent: 'input',
        })
    }
    return el
  }
}

class TableRow extends WidgetType {
  constructor(table, row, from, to, panel) {
    super()
    Object.assign(this, { table, row, from, to, panel })
  }
  eq(item) {
    return (
      this.from === item.from && this.to === item.to && this.table === item.table && this.row === item.row
    )
  }
  toDOM(view) {
    const { table, row, from, to } = this
    const el = document.createElement('span')
    el.className = 'nt-live-row' + (row === 0 ? ' nt-live-hd' : '')
    for (const [column, cell] of table.rows[row].entries()) {
      const b = button(
        '编辑表格 ' + (row === 0 ? '表头' : '第 ' + row + ' 行') + ' 第 ' + (column + 1) + ' 列',
        cell || '\u00a0',
        () => {
          this.panel({ kind: 'table', doc: view.state.doc, from, to, ...table, row, column })
        },
      )
      b.title = cell ? cell + ' · 点击编辑表格' : '点击编辑表格'
      const alignment = table.rules[column] || ''
      if (alignment.endsWith(':')) b.style.textAlign = alignment.startsWith(':') ? 'center' : 'right'
      el.append(b)
    }
    return el
  }
}

class Media extends WidgetType {
  constructor(data, panel) {
    super()
    this.data = data
    this.panel = panel
  }
  eq(item) {
    return JSON.stringify(item.data) === JSON.stringify(this.data)
  }
  toDOM(view) {
    if (this.data.kind === 'attachment') {
      const open = button('预览附件 ' + this.data.entry.path, this.data.alias || this.data.entry.path, () =>
        this.panel({ ...this.data, doc: view.state.doc }),
      )
      open.className = 'nt-live-attachment'
      return open
    }
    const open = button('查看或调整图片 ' + this.data.target, '', () =>
      this.panel({ ...this.data, doc: view.state.doc, kind: 'image' }),
    )
    open.className = 'nt-live-img'
    const image = document.createElement('img')
    image.alt = this.data.caption || this.data.target
    if (this.data.width) image.width = Number(this.data.width)
    image.onload = () => view.requestMeasure()
    image.src = this.data.src
    const name = document.createElement('small')
    name.textContent = this.data.target.split('/').at(-1)
    open.append(image, name)
    return open
  }
}

class QuickAdd extends WidgetType {
  constructor(row, drag) {
    super()
    this.row = row
    this.drag = drag
  }
  eq(item) {
    return this.row === item.row
  }
  toDOM(view) {
    const el = document.createElement('span')
    el.className = 'nt-live-edge'
    const add = button('第 ' + this.row + ' 行段落操作', '', () => {
      view.focus()
      view.dispatch({ selection: { anchor: view.state.doc.line(this.row).from } })
      startCompletion(view)
    })
    add.tabIndex = -1
    const handle = document.createElement('span')
    handle.title = '拖动段落，或按 ⌥↑ / ⌥↓ 移动'
    handle.draggable = true
    handle.ondragstart = (event) => {
      event.stopPropagation()
      event.dataTransfer.setData('text/x-soulstack-paragraph', String(this.row))
      event.dataTransfer.effectAllowed = 'move'
      const {
        state: {
          selection: { main },
          doc,
        },
      } = view
      const first = doc.lineAt(main.from).number,
        last = doc.lineAt(Math.max(main.to - 1, main.from)).number
      const grouped = this.row >= first && this.row <= last
      this.drag.current = { doc, start: grouped ? first : this.row, last: grouped ? last : this.row }
    }
    handle.ondragend = () => {
      this.drag.current = null
    }
    el.append(add, handle)
    return el
  }
}

function decorate(view, get, drag, panel) {
  const ranges = []
  const { state } = view
  const { doc, selection } = state
  const tree = syntaxTree(state)
  const info = get()
  const active = (from, to) => view.hasFocus && selection.ranges.some((r) => r.from < to && r.to > from)
  function mark(from, to, name, attributes) {
    if (from < to) ranges.push(Decoration.mark({ class: 'nt-live-' + name, attributes }).range(from, to))
  }
  function replace(from, to, widget) {
    if (from < to) ranges.push(Decoration.replace({ widget }).range(from, to))
  }
  function line(from, name) {
    ranges.push(Decoration.line({ class: 'nt-live-' + name }).range(doc.lineAt(from).from))
  }
  const seen = new Set(),
    protectedRanges = []
  const skip = (from, to) => protectedRanges.push({ from, to })
  const blocks = new Set()
  for (const visible of view.visibleRanges) {
    tree.iterate({
      from: visible.from,
      to: visible.to,
      enter(node) {
        const { name, from, to } = node
        if (name === 'Document') return
        const key = name + from
        if (seen.has(key)) return false
        seen.add(key)
        if (name === 'FencedCode' || name === 'CodeBlock' || name === 'HTMLBlock') {
          skip(from, to)
          for (
            let i = doc.lineAt(Math.max(from, visible.from)).number;
            i <= doc.lineAt(Math.min(to, visible.to)).number;
            i++
          )
            line(doc.line(i).from, 'pre')
          return false
        }
        if (name === 'Table') {
          skip(from, to)
          if (to - from > 64000 || active(from, to)) return false
          const cached = tableCache.get(node.node.tree)
          const raw = state.sliceDoc(from, to)
          const table = cached?.raw === raw ? cached.table : parseTable(raw)
          if (!table) return false
          if (node.node.tree) tableCache.set(node.node.tree, { raw, table })
          const start = doc.lineAt(from).number
          table.rows.forEach((cells, row) => {
            const at = doc.line(start + row + (row ? 1 : 0))
            replace(at.from, at.to, new TableRow(table, row, from, to, panel))
          })
          const rule = doc.line(start + 1)
          line(rule.from, 'table-rule')
          replace(rule.from, rule.to)
          return false
        }
        if (name.startsWith('ATXHeading')) line(from, 'heading nt-live-h' + name.at(-1))
        if (name === 'HeaderMark') {
          const row = doc.lineAt(from)
          if (!view.hasFocus || !selection.ranges.some((r) => r.from <= to && r.to >= from))
            replace(from, Math.min(row.to, to + 1))
        }
        if (name === 'TaskMarker') {
          const row = doc.lineAt(from)
          const checked = info.linkedChecks?.[row.number] ?? state.sliceDoc(from + 1, from + 2) !== ' '
          const indent = row.text.slice(0, from - row.from).match(/(?:[-+*]|\d+[.)])\s+$/)?.[0].length || 0
          replace(
            from - indent,
            to,
            new TaskMarker(row.number, checked, row.text.slice(to - row.from).trim(), get),
          )
          if (checked) mark(to, row.to, 'done')
          return false
        }
        if (name === 'QuoteMark') {
          line(from, 'quote')
          if (!view.hasFocus || selection.main.head !== from) replace(from, to)
        }
        const type = {
          StrongEmphasis: 'bold',
          Emphasis: 'italic',
          Strikethrough: 'strike',
          InlineCode: 'code',
        }[name]
        if (type) {
          mark(from, to, type)
          if (name === 'InlineCode') skip(from, to)
          if (!active(from, to)) {
            const { firstChild, lastChild } = node.node
            if (firstChild && lastChild && firstChild !== lastChild) {
              replace(firstChild.from, firstChild.to)
              replace(lastChild.from, lastChild.to)
            }
          }
        }
        if (name === 'Image' || name === 'Link') {
          const row = doc.lineAt(from)
          if (row.to < to || to - from > 2300) return false
          let left = from,
            right = to
          if (
            name === 'Link' &&
            from > row.from &&
            state.sliceDoc(from - 1, from) === '[' &&
            state.sliceDoc(to, to + 1) === ']'
          ) {
            left--
            right++
          }
          const raw = state.sliceDoc(left, right)
          const wiki = /^!?\[\[/.test(raw) && raw.endsWith(']]')
          const normal = wiki ? null : raw.match(/^!?\[([^\]]*)\]\((<[^>]+>|[^\s)]+)\)$/)
          if (!wiki && !normal) return
          const href = normal?.[2].replace(/^<|>$/g, '')
          const link = wiki
            ? { ...wikiParts(raw), syntax: 'wiki' }
            : { ...localLink(href), alias: normal[1], syntax: 'markdown', embed: name === 'Image' }
          const item =
            link.target && info.index ? resolveLink(info.index, info.path, link.target, link.syntax) : null
          if (item?.asset && link.embed && /\.(?:apng|gif|png|jpe?g|webp)$/i.test(item.path)) {
            if (!active(left, right)) {
              const width = /^\d{1,4}$/.test(link.alias) ? link.alias : ''
              const caption = state.sliceDoc(right, row.to).match(/^ _([^\n]*)_$/)
              replace(
                left,
                right,
                new Media(
                  {
                    from: left,
                    to: right + (caption?.[0].length || 0),
                    entry: { id: item.id, path: item.path },
                    src: '/api/notes/assets/' + encodeURIComponent(item.id),
                    target:
                      resolveLink(info.index, info.path, item.path)?.id === item.id
                        ? item.path
                        : '/' + item.path,
                    width,
                    caption: caption?.[1] || (width ? '' : link.alias),
                  },
                  panel,
                ),
              )
            }
            return false
          }
          if (item?.asset && isEmbeddable(item.path) && !active(left, right)) {
            replace(
              left,
              right,
              new Media(
                {
                  kind: 'attachment',
                  entry: { id: item.id, path: item.path },
                  alias: link.alias,
                  anchor: link.anchor,
                  from: row.to,
                  to: row.to,
                  create: true,
                },
                panel,
              ),
            )
            return false
          }
          const local = Boolean(link.target || link.anchor)
          if (
            !local &&
            !webURL(href) &&
            !/^#(?:task|project|meetings|chat|notes|learning|people)\//.test(href)
          )
            return false
          mark(left, right, 'link', {
            'data-note-link': String(left),
            title:
              (item?.path || link.target || href || '本篇') +
              (item?.snippet ? '\n' + item.snippet : '') +
              '\n⌘ 或 Ctrl 点击打开',
          })
          if (!active(left, right)) {
            const a = wiki
              ? link.alias
                ? raw.indexOf('|') + 1
                : raw.indexOf('[[') + 2
              : raw.indexOf('[') + 1
            const b = wiki ? raw.length - 2 : raw.indexOf(']')
            if (a < b) {
              replace(left, left + a)
              replace(left + b, right)
            }
          }
          return false
        }
      },
    })
    const first = doc.lineAt(visible.from).number
    const last = doc.lineAt(visible.to).number
    for (let n = first; n <= last; n++) {
      if (blocks.has(n)) continue
      blocks.add(n)
      const row = doc.line(n)
      ranges.push(Decoration.widget({ widget: new QuickAdd(n, drag), side: -1 }).range(row.from))
      if (!row.text.includes('==')) continue
      for (const match of row.text.matchAll(/==([^=\n]+)==/g)) {
        const a = row.from + match.index,
          b = a + match[0].length
        if (protectedRanges.some((r) => r.from < b && r.to > a)) continue
        mark(a, b, 'highlight')
        if (!active(a, b)) {
          replace(a, a + 2)
          replace(b - 2, b)
        }
      }
    }
  }
  return Decoration.set(ranges, true)
}
const tableCache = new WeakMap()
export function livePreview(get, panel) {
  const drag = { current: null }
  return [
    ViewPlugin.fromClass(
      class {
        constructor(view) {
          this.decorations = decorate(view, get, drag, panel)
        }
        update(update) {
          if (
            update.docChanged ||
            update.viewportChanged ||
            update.selectionSet ||
            update.focusChanged ||
            syntaxTree(update.startState) !== syntaxTree(update.state) ||
            update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshPreview)))
          ) {
            this.decorations = decorate(update.view, get, drag, panel)
          }
        }
      },
      { decorations: (p) => p.decorations },
    ),
    EditorView.domEventHandlers({
      drop(event, view) {
        if (!drag.current || !event.dataTransfer?.types.includes('text/x-soulstack-paragraph')) return false
        event.preventDefault()
        const { doc, start, last } = drag.current
        drag.current = null
        const pos = view.posAtCoords({ x: event.clientX, y: event.clientY }, false)
        if (pos == null || view.state.doc !== doc) return true
        const n = doc.lineAt(pos).number
        const result = paragraphMove(doc, start, last, n + (n > last ? 1 : 0))
        if (result) view.dispatch({ ...result, userEvent: 'move', scrollIntoView: true })
        return true
      },
    }),
  ]
}
