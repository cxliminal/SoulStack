import { EditorState } from '@codemirror/state'
import { activeFormats, inlineFormat } from './note-formatting.mjs'
import { EditorView, WidgetType } from '@codemirror/view'

// Match parseTable's escaped separators. Only replace the requested value,
// preserving whitespace, other cells and the separator/alignment row verbatim.
function cellParts(line) {
  const indent = line.length - line.trimStart().length
  const leading = line[indent] === '|'
  const trailing = /(?<!\\)\|$/.test(line.trimEnd())
  const start = indent + Number(leading)
  const end = Math.max(start, line.trimEnd().length - Number(trailing))
  const cells = line.slice(start, end).split(/(?<!\\)\|/u)
  return { leading, trailing, start, end, cells }
}

function cellStart({ start, cells }, column) {
  const cell = cells[column] ?? ''
  return (
    start +
    cells.slice(0, column).reduce((n, part) => n + part.length + 1, 0) +
    (cell.trim() ? cell.length - cell.trimStart().length : Math.ceil(cell.length / 2))
  )
}

export function editTableCell(line, column, value) {
  const parts = cellParts(line)
  const { leading, trailing, end, cells } = parts
  const text = value
    .trim()
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\*\|/g, (part) => (part.length % 2 ? '\\' + part : part))
  if (column >= cells.length) {
    if (!text) return null
    // GFM allows a short body row. Materialize skipped cells only when edited.
    const insert = ' | '.repeat(column - cells.length + 1) + text + (trailing ? ' ' : '')
    return { from: end, to: end, insert }
  }
  const cell = cells[column]
  const old = cell.trim()
  if (old === text) return null
  const from = cellStart(parts, column)
  const to = from + old.length
  let insert = text
  // Keep a blank edge cell from turning into the table's outer delimiter.
  // A block prefix in the first cell would otherwise end a pipe-less table.
  if (!column && !leading && (!text || /^[-+*>#_<~`\[]|^\d+[.)]/.test(text))) insert = '| ' + insert
  if (column === cells.length - 1 && !trailing && !text) insert += ' |'
  if (line[to] === '|' && (insert.endsWith('\\') || (!old && cell.length))) insert += ' '
  return { from, to, insert }
}

function cellLabel(row, column) {
  return '编辑表格 ' + (row === 0 ? '表头' : '第 ' + row + ' 行') + ' 第 ' + (column + 1) + ' 列'
}

function focusCell(view, from, row, column) {
  const target = view.contentDOM.querySelector(
    `.nt-live-row[data-table="${from}"][data-row="${row}"] input[data-col="${column}"]`,
  )
  if (!target) return null
  target.focus()
  return target
}

function navigate(event, view, widget, column) {
  if (event.isComposing || event.keyCode === 229 || event.ctrlKey || event.metaKey || event.altKey) return
  const { key, shiftKey, target } = event
  const { from, to, table } = widget
  const width = table.rows[0].length
  let x = column,
    y = widget.row
  if (key === 'Tab') {
    x += shiftKey ? -1 : 1
    if (x === width) {
      x = 0
      y++
    }
    if (x < 0) {
      x = width - 1
      y--
    }
  } else if (key === 'Enter') {
    y += shiftKey ? -1 : 1
  } else if (key === 'Escape') {
    y = table.rows.length
  } else return
  event.preventDefault()
  if (y < 0 || y >= table.rows.length) {
    // Return to the editor at a table boundary so further typing can continue.
    const { doc } = view.state
    const edge = doc.lineAt(y < 0 ? from : to)
    const anchor = y < 0 ? Math.max(0, edge.from - 1) : Math.min(doc.length, edge.to + 1)
    view.dispatch({ selection: { anchor }, scrollIntoView: true })
    view.focus()
    return
  }
  const next = focusCell(view, from, y, x)
  if (next) return next.select()
  // An offscreen row may have been virtualized by CodeMirror.
  const doc = view.state.doc
  const pos = doc.line(doc.lineAt(from).number + y + Number(y > 0)).from
  view.dispatch({ effects: EditorView.scrollIntoView(pos) })
  requestAnimationFrame(() => {
    if (view.state.doc === doc && (view.root.activeElement === target || !target.isConnected))
      focusCell(view, from, y, x)?.select()
  })
}

const current = Symbol('tableRow')
// Input offsets omit padding and the backslashes before escaped pipes.
export function focusedCell(view) {
  const input = view.root.activeElement
  return view.contentDOM.contains(input) && input.matches('.nt-live-row input') ? input : null
}

export function sourceCellSelection(view) {
  const input = focusedCell(view)
  if (!input) return
  const { from, row } = input.parentElement[current]
  const { doc } = view.state
  const line = doc.line(doc.lineAt(from).number + row + Number(row > 0))
  const base = row ? line.from : from
  const parts = cellParts(doc.sliceString(base, line.to))
  const col = Number(input.dataset.col)
  if (col >= parts.cells.length) return { anchor: line.to }
  const start = base + cellStart(parts, col)
  const raw = parts.cells[col].trim()
  function pos(index) {
    let i = 0
    while (i < raw.length && index-- > 0) i += raw.startsWith('\\|', i) ? 2 : 1
    return start + i
  }
  return { anchor: pos(input.selectionStart), head: pos(input.selectionEnd) }
}

export function tableCellAt(state, table) {
  const {
    doc,
    selection: { main },
  } = state
  const line = doc.lineAt(main.from)
  const delta = line.number - doc.lineAt(table.from).number
  if (delta === 1 || main.to > Math.min(line.to, table.to)) return
  const base = delta ? line.from : table.from
  const source = doc.sliceString(base, line.to)
  const parts = cellParts(source)
  for (const [i, cell] of parts.cells.entries()) {
    const start = base + cellStart(parts, i)
    if (main.from >= start && main.to <= start + cell.trim().length) {
      const offset = (pos) => doc.sliceString(start, pos).replaceAll('\\|', '|').length
      return {
        from: table.from,
        row: Math.max(0, delta - 1),
        column: i,
        start: offset(main.from),
        end: offset(main.to),
      }
    }
  }
}
export function restoreTableCell(view, cell) {
  focusCell(view, cell.from, cell.row, cell.column)?.setSelectionRange(cell.start, cell.end)
}

function commit(view, el, input, column) {
  if (!el.isConnected) return
  const { from, row } = el[current]
  const { doc } = view.state
  const line = doc.line(doc.lineAt(from).number + row + Number(row > 0))
  // A header in a list can start after a bullet on the same line.
  const base = row ? line.from : from
  const patch = editTableCell(doc.sliceString(base, line.to), column, input.value)
  if (!patch) return
  const focused = view.root.activeElement === input
  const cursor = input.selectionStart
  view.dispatch({
    changes: { from: base + patch.from, to: base + patch.to, insert: patch.insert },
    userEvent: 'input.type',
  })
  if (focused && !input.isConnected) {
    // A reparse may replace the entire line instead of calling updateDOM.
    focusCell(view, from, row, column)?.setSelectionRange(cursor, cursor)
  }
}

function cellState(input) {
  return EditorState.create({
    doc: input.value,
    selection: { anchor: input.selectionStart, head: input.selectionEnd },
  })
}

// A table input owns its own selection. Commands must never act on the
// previous selection in the surrounding CodeMirror document.
export function formatCell(view, input, key) {
  const el = input.parentElement
  const { table, row, panel, from, to } = el[current]
  const column = Number(input.dataset.col)
  if (key === 'table') {
    panel({ kind: 'table', doc: view.state.doc, from, to, ...table, row, column })
    return true
  }
  if (input.readOnly) return false
  const state = cellState(input)
  const spec = inlineFormat(state, key)
  if (!spec) return false
  const next = state.update(spec).state
  input.value = next.doc.toString()
  input.setSelectionRange(next.selection.main.from, next.selection.main.to)
  commit(view, el, input, column)
  el[current].onCellFormats?.(activeFormats(next))
  return true
}

export class TableRow extends WidgetType {
  constructor(table, row, from, to, panel, onCellFormats) {
    super()
    Object.assign(this, { table, row, from, to, panel, onCellFormats })
  }

  eq(item) {
    return (
      this.from === item.from && this.to === item.to && this.table === item.table && this.row === item.row
    )
  }

  // Preserve the focused input (including its selection and IME session)
  // when an edit reparses the table or a note save refreshes decorations.
  updateDOM(el, view, previous) {
    if (
      previous.from !== this.from ||
      previous.row !== this.row ||
      previous.table.rows[0].length !== this.table.rows[0].length
    )
      return false
    this.refresh(el, view)
    return true
  }

  refresh(el, view) {
    el[current] = this
    const { table, row } = this
    for (const [column, cell] of table.rows[row].entries()) {
      const input = el.children[column]
      if (input !== view.root.activeElement && input.value !== cell) input.value = cell
      const alignment = table.rules[column] || ''
      input.style.textAlign = alignment.endsWith(':')
        ? alignment.startsWith(':')
          ? 'center'
          : 'right'
        : 'left'
      input.readOnly = row === 0 && column >= table.rules.length
      input.title = input.readOnly ? '请先调整表格结构以增加列' : cell || cellLabel(row, column)
    }
  }

  toDOM(view) {
    const { row, from, table } = this
    const el = document.createElement('span')
    el.className = 'nt-live-row' + (row === 0 ? ' nt-live-hd' : '')
    el.dataset.table = from
    el.dataset.row = row
    for (let column = 0; column < table.rows[row].length; column++) {
      const input = document.createElement('input')
      input.type = 'text'
      input.autocomplete = 'off'
      input.dataset.col = column
      input.setAttribute('aria-label', cellLabel(row, column))
      const report = () => {
        if (!composing && view.root.activeElement === input)
          el[current].onCellFormats?.(activeFormats(cellState(input)))
      }
      let composing = false
      input.onfocus = input.onselect = input.onclick = input.onkeyup = report
      input.addEventListener('compositionstart', () => {
        composing = true
      })
      input.addEventListener('compositionend', () => {
        composing = false
        commit(view, el, input, column)
      })
      input.oninput = (event) => {
        if (!composing && !event.isComposing) commit(view, el, input, column)
      }
      input.onkeydown = (event) => {
        if (composing || event.isComposing) return
        if ((event.metaKey || event.ctrlKey) && !event.altKey) {
          const styles = event.shiftKey ? { s: 'strike', h: 'highlight' } : { b: 'bold', i: 'italic' }
          const key = styles[event.key.toLowerCase()]
          if (key) {
            event.preventDefault()
            formatCell(view, input, key)
            return
          }
        }
        navigate(event, view, el[current], column)
      }
      input.onblur = () => {
        el[current].onCellFormats?.(null)
        if (!composing && el.isConnected) input.value = el[current].table.rows[row][column]
      }
      el.append(input)
    }
    if (!row) {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = '调整'
      button.title = '调整表格结构 · 增删行列或粘贴表格'
      button.setAttribute('aria-label', '调整表格结构')
      button.onclick = () => {
        const { table, panel, from, to } = el[current]
        panel({ kind: 'table', doc: view.state.doc, from, to, ...table, row: 0, column: 0 })
      }
      el.append(button)
    }
    this.refresh(el, view)
    return el
  }
}
