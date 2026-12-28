import React, { forwardRef, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { Compartment, EditorState, Transaction, Prec } from '@codemirror/state'
import { EditorView, keymap, placeholder, drawSelection, dropCursor } from '@codemirror/view'
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentLess,
  indentMore,
  moveLineUp,
  moveLineDown,
  copyLineDown,
} from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import {
  syntaxHighlighting,
  defaultHighlightStyle,
  syntaxTree,
  foldGutter,
  foldKeymap,
  foldedRanges,
  foldEffect,
} from '@codemirror/language'
import { searchKeymap, openSearchPanel, highlightSelectionMatches } from '@codemirror/search'
import {
  autocompletion,
  startCompletion,
  acceptCompletion,
  completionStatus,
  pickedCompletion,
  closeCompletion,
} from '@codemirror/autocomplete'
import { parseNote, wikiPattern, wikiParts } from '../shared/note-document.mjs'
import { titleOf, resolveLink } from '../shared/note-catalog.mjs'

import {
  formatCell,
  focusedCell,
  sourceCellSelection,
  tableCellAt,
  restoreTableCell,
} from './note-live-table.mjs'
import { inlineFormat, activeFormats, inlineMarks } from './note-formatting.mjs'
import { WritingDialog } from './note-writing-panels'
import { pastedMarkdown, parseTable, webURL, excerptSource } from './note-writing-data.mjs'
import {
  livePreview,
  selectionTools,
  refreshPreview,
  targetLine,
  jumpHighlight,
} from './note-writing-live.mjs'
import './note-writing.css'
import './note-live-blocks.css'
import './note-live-table.css'

const prefixes = {
  heading: '## ',
  h1: '# ',
  h3: '### ',
  bullet: '- ',
  list: '- ',
  number: '1. ',
  check: '- [ ] ',
  quote: '> ',
  paragraph: '',
}
const commands = [
  ['heading', '二级标题', 'H2'],
  ['h1', '一级标题', 'H1'],
  ['h3', '三级标题', 'H3'],
  ['paragraph', '正文', '清除段落格式'],
  ['check', '清单', '待勾选'],
  ['bullet', '无序列表', '项目符号'],
  ['number', '有序列表', '数字'],
  ['quote', '引用', ''],
  ['callout', '提示框', ''],
  ['excerpt', '网页摘录', '标题、网址和日期'],
  ['divider', '分隔线', ''],
  ['codeBlock', '代码块', ''],
  ['table', '表格', '插入或编辑'],
  ['image', '图片或附件', ''],
  ['link', '双链', '关联笔记'],
  ['mention', '关联项目、待办、联系人…', '@'],
  ['task', '转为待办', '本行清单'],
  ['up', '上移段落', '⌥ ↑'],
  ['down', '下移段落', '⌥ ↓'],
  ['duplicate', '复制段落', '⌘ ⇧ D'],
  ['indent', '增加缩进', 'Tab'],
  ['dedent', '减少缩进', '⇧ Tab'],
]

function insert(view, text) {
  view.dispatch(view.state.replaceSelection(text), { scrollIntoView: true, userEvent: 'input' })
  view.focus()
}

function format(view, key, info, panel, files) {
  if (view.composing) return false
  if (key === 'find') return openSearchPanel(view)
  const cell = focusedCell(view)
  if (cell) return formatCell(view, cell, key)
  if (key === 'commands') {
    view.focus()
    return startCompletion(view)
  }
  const { from, to } = view.state.selection.main,
    doc = view.state.doc
  if (key === 'excerpt') {
    panel({ kind: 'excerpt', create: true, doc, from, to, text: view.state.sliceDoc(from, to) })
    return true
  }
  if (key === 'image') {
    files.click()
    return true
  }
  if (key === 'mention') {
    info.onMention?.()
    return true
  }
  if (key === 'task') {
    const item = parseNote(view.state.sliceDoc()).tasks.find((t) => t.line === doc.lineAt(from).number)
    if (item) info.onTask?.(item)
    return true
  }
  if (key === 'table') {
    const create = {
      kind: 'table',
      doc,
      from,
      to,
      create: true,
      rows: [
        ['', '', ''],
        ['', '', ''],
        ['', '', ''],
      ],
      rules: ['---', '---', '---'],
    }
    let node = syntaxTree(view.state).resolveInner(from, 1)
    while (node && node.name !== 'Table') node = node.parent
    if (node) {
      const table = parseTable(view.state.sliceDoc(node.from, node.to))
      if (table) panel({ ...table, kind: 'table', doc, from: node.from, to: node.to })
    } else panel(create)
    return true
  }
  const op = {
    duplicate: copyLineDown,
    up: moveLineUp,
    down: moveLineDown,
    indent: indentMore,
    dedent: indentLess,
  }[key]
  if (op) {
    view.focus()
    return op(view)
  }
  if (key === 'divider' || key === 'callout' || key === 'codeBlock') {
    const [open, close] = {
      codeBlock: ['```\n', '\n```\n'],
      callout: ['> [!note] 提醒\n> ', ''],
      divider: ['---\n\n', ''],
    }[key]
    const start = (from !== doc.lineAt(from).from ? '\n\n' : '') + open
    const source = doc.sliceString(from, to)
    view.dispatch({
      changes: { from, to, insert: start + source + close },
      selection: { anchor: from + start.length + source.length },
      scrollIntoView: true,
      userEvent: 'input',
    })
  } else if (Object.hasOwn(prefixes, key)) {
    const first = doc.lineAt(from).number,
      last = doc.lineAt(Math.max(from, to - 1)).number
    const changes = []
    for (let i = first; i <= last; i++) {
      const line = doc.line(i)
      const prefix = key === 'number' ? i - first + 1 + '. ' : prefixes[key]
      const old = /^(\s*)(#{1,6}[ \t]+|>[ \t]+|(?:[-*+]|\d+[.)])[ \t]+(?:\[[ xX]\][ \t]+)?)?/.exec(line.text)
      const at = line.from + old[1].length
      const remove = old[2] === prefix || (key === 'check' && /^[-*+] \[[xX]\] $/.test(old[2]))
      changes.push({ from: at, to: at + (old[2] || '').length, insert: remove ? '' : prefix })
    }
    const ops = view.state.changes(changes)
    view.dispatch({
      changes: ops,
      selection: { anchor: ops.mapPos(from, 1), head: ops.mapPos(to, 1) },
      scrollIntoView: true,
      userEvent: 'input',
    })
  } else if (inlineMarks.has(key)) {
    const spec = inlineFormat(view.state, key)
    if (!spec) return false
    view.dispatch({ ...spec, scrollIntoView: true, userEvent: 'input.format' })
  } else if (key === 'link') {
    const open = '[[',
      close = ']]',
      content = doc.sliceString(from, to)
    const wrapped =
      from >= open.length &&
      doc.sliceString(from - open.length, from) === open &&
      doc.sliceString(to, to + close.length) === close
    const start = wrapped ? from - open.length : from
    const pos = wrapped ? start : from + open.length
    view.dispatch({
      changes: {
        from: start,
        to: wrapped ? to + close.length : to,
        insert: wrapped ? content : open + content + close,
      },
      selection: { anchor: pos, head: pos + content.length },
      scrollIntoView: true,
      userEvent: 'input',
    })
    if (!wrapped && from === to) startCompletion(view)
  } else return false
  view.focus()
  return true
}

function insertMenu(ctx, info, command) {
  const trigger = ctx.matchBefore(/^\s*[\/／][\p{L}\p{M}\p{N}]*$|(?:^|\s)[@＠][\p{L}\p{M}\p{N}]*$/u)
  if (!trigger && !ctx.explicit) return null
  const marker = trigger?.text.trimStart().charAt(0)
  const mention = marker === '@' || marker === '＠'
  if (mention && !info.onMention) return null
  const from = trigger ? trigger.from + trigger.text.indexOf(marker) + 1 : ctx.pos
  const row = ctx.state.doc.lineAt(ctx.pos)
  return {
    from,
    options: commands.flatMap(([key, label, detail], index) => {
      if ((mention && key !== 'mention') || (!info.onMention && key === 'mention')) return []
      if (
        key === 'task' &&
        (!info.onTask || !/^\s*[-*+] \[ \] \S/.test(row.text) || row.text.includes('](#task/'))
      )
        return []
      return [
        {
          label,
          detail,
          boost: 50 - index,
          apply(view, option, start, end) {
            if (trigger)
              view.dispatch({
                changes: { from: start - 1, to: end },
                selection: { anchor: start - 1 },
                annotations: pickedCompletion.of(option),
              })
            closeCompletion(view)
            command(view, key)
          },
        },
      ]
    }),
    validFor: /^[\p{L}\p{M}\p{N}]*$/u,
  }
}

function complete(ctx, info) {
  const match = ctx.matchBefore(/\[\[[^\[\]\n|]*$/)
  const tag = ctx.matchBefore(/(?:^|\s)#[\p{L}\p{M}\p{N}_/-]*$/u)
  if (!match && !tag) return null
  if (tag && !match) {
    const from = tag.from + tag.text.indexOf('#') + 1
    return {
      from,
      options: info.tags.map((label) => ({ label, type: 'keyword' })),
      validFor: /^[\p{L}\p{M}\p{N}_/-]*$/u,
    }
  }
  const from = match.from + 2,
    typed = match.text.slice(2),
    hash = typed.indexOf('#')
  const options = []
  if (hash >= 0) {
    const target = typed.slice(0, hash)
    if (target && resolveLink(info.index, info.path, target)?.id !== info.id) return null
    for (const heading of info.headings)
      options.push({ label: heading.title, detail: '标题', type: 'section' })
    for (const block of info.blocks) options.push({ label: '^' + block.id, detail: '块引用' })
  } else {
    for (const item of info.index.byId.values()) {
      const label = item.path
      const detail = item.asset
        ? '附件'
        : item.id === info.id
          ? '本篇'
          : titleOf(label) === label
            ? '笔记'
            : titleOf(label)
      options.push({ label, detail, type: item.asset ? 'variable' : 'text' })
      for (const alias of item.aliases || [])
        options.push({ label: alias, detail: label, target: label + '|' + alias, type: 'text' })
    }
  }
  function apply(view, option, start, end) {
    const target = option.target || option.label
    const tail = view.state.sliceDoc(end, end + 2)
    const right = tail === ']]' ? 2 : tail.startsWith(']') ? 1 : 0
    view.dispatch({
      changes: { from: start, to: end + right, insert: target + ']]' },
      selection: { anchor: start + target.length + 2 },
      userEvent: 'input.complete',
      scrollIntoView: true,
    })
  }
  return {
    from: hash >= 0 ? from + hash + 1 : from,
    options: options.map((o) => ({ ...o, apply })),
    validFor: /^[^\[\]\n#|]*$/,
  }
}

export const NoteEditor = forwardRef(function NoteEditor(props, ref) {
  const host = useRef(null),
    current = useRef(null),
    callbacks = useRef(props)
  const [panel, setPanel] = useState(null)
  const [upload, setUpload] = useState(null)
  const [excerpt, setExcerpt] = useState(null)
  const file = useRef(null)
  const live = useRef(new Compartment())
  const get = () => callbacks.current
  const command = (view, key) => format(view, key, get(), setPanel, file.current)
  async function sendFiles(files) {
    if (!files.length) return
    const origin = current.current
    setUpload({ files, busy: true })
    let ok
    try {
      ok = (await get().onFiles(files)) !== false
    } catch {
      ok = false
    }
    if (current.current === origin) setUpload(ok ? null : { files, busy: false })
  }
  callbacks.current = props
  useImperativeHandle(
    ref,
    () => ({
      focus() {
        const view = current.current
        if (view && !focusedCell(view)) view.focus()
      },
      cursor() {
        return current.current?.state.selection.main.head ?? 0
      },
      snapshot() {
        const view = current.current
        if (!view) return null
        const { anchor, head } = view.state.selection.main
        const folds = []
        foldedRanges(view.state).between(0, view.state.doc.length, (a, b) => {
          folds.push({ from: a, to: b })
        })
        return { anchor, head, folds, scrollTop: view.scrollDOM.scrollTop }
      },
      restore(saved) {
        const view = current.current
        if (!saved || !view) return
        const size = view.state.doc.length
        const cut = (n) => (Number.isInteger(n) ? Math.max(0, Math.min(size, n)) : 0)
        const effects = []
        for (const range of saved.folds || [])
          if (range.from >= 0 && range.from < range.to && range.to <= size) effects.push(foldEffect.of(range))
        view.dispatch({ selection: { anchor: cut(saved.anchor), head: cut(saved.head) }, effects })
        view.scrollDOM.scrollTop = Number(saved.scrollTop) || 0
        view.requestMeasure()
      },
      selection() {
        const range = current.current?.state.selection.main
        if (!range || range.empty) return null
        return { from: range.from, to: range.to }
      },
      format(key) {
        if (current.current) command(current.current, key)
      },
      insert(text) {
        if (current.current) insert(current.current, text)
      },
      jump(line, focus = true) {
        const view = current.current
        if (!view) return
        const row = view.state.doc.line(Math.min(view.state.doc.lines, Math.max(1, line)))
        view.dispatch({
          selection: { anchor: row.from },
          effects: [targetLine.of(row.from), EditorView.scrollIntoView(row.from, { y: 'center' })],
        })
        if (focus) view.focus()
      },
      measure() {
        current.current?.requestMeasure()
      },
    }),
    [],
  )
  useLayoutEffect(() => {
    function acceptFiles(e) {
      const files = [...((e.clipboardData || e.dataTransfer)?.files || [])]
      if (!files.length) return false
      e.preventDefault()
      sendFiles(files)
      return true
    }
    let lastFormats = ''
    function reportFormats(state) {
      if (!get().onFormats) return
      const formats = activeFormats(state)
      const key = [...formats].sort().join(',')
      if (key === lastFormats) return
      lastFormats = key
      get().onFormats(formats)
    }
    const view = new EditorView({
      parent: host.current,
      state: EditorState.create({
        doc: callbacks.current.value,
        extensions: [
          history(),
          drawSelection(),
          dropCursor(),
          foldGutter(),
          jumpHighlight,
          selectionTools(get, command),
          live.current.of(get().live !== false ? livePreview(get, setPanel) : []),
          EditorView.lineWrapping,
          EditorView.contentAttributes.of({
            'aria-label': '笔记正文',
            'aria-multiline': 'true',
            spellcheck: 'false',
            autocapitalize: 'off',
          }),
          placeholder('开始写，输入 / 插入内容，[[ 关联笔记，# 添加标签…'),
          EditorState.phrases.of({
            Find: '查找',
            Replace: '替换',
            next: '下一个',
            previous: '上一个',
            all: '所有',
            'match case': '区分大小写',
            regexp: '正则表达式',
            'by word': '全词匹配',
            replace: '替换',
            'replace all': '全部替换',
            close: '关闭',
            'No results': '无结果',
          }),
          markdown({ base: markdownLanguage }),
          syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
          autocompletion({
            override: [(ctx) => complete(ctx, get()) || insertMenu(ctx, get(), command)],
            activateOnTypingDelay: 75,
            // Once the list is visible, a quick Tab must accept it before focus can leave the editor.
            interactionDelay: 0,
            icons: false,
            maxRenderedOptions: 40,
          }),
          highlightSelectionMatches(),
          Prec.highest(
            keymap.of([
              {
                key: 'Enter',
                run(view) {
                  const { selection, doc } = view.state
                  const { main } = selection
                  if (
                    view.composing ||
                    completionStatus(view.state) ||
                    !main.empty ||
                    selection.ranges.length !== 1
                  )
                    return false
                  const row = doc.lineAt(main.head)
                  if (row.to !== main.head || !/^\s*(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s*)?$/.test(row.text))
                    return false
                  let node = syntaxTree(view.state).resolveInner(row.from + row.text.search(/\S/) + 1, -1)
                  while (node && node.name !== 'ListItem') node = node.parent
                  if (!node) return false
                  view.dispatch({
                    changes: { from: row.from, to: row.to },
                    selection: { anchor: row.from },
                    userEvent: 'input',
                  })
                  return true
                },
              },
              {
                key: 'Tab',
                run: (v) =>
                  !v.composing &&
                  (completionStatus(v.state) === 'active'
                    ? acceptCompletion(v)
                    : /^\s*(?:[-+*]|\d+[.)])\s/.test(v.state.doc.lineAt(v.state.selection.main.head).text) &&
                      indentMore(v)),
              },
              {
                key: 'Shift-Tab',
                run: (v) =>
                  !v.composing &&
                  /^\s+/.test(v.state.doc.lineAt(v.state.selection.main.head).text) &&
                  indentLess(v),
              },
              { key: 'Mod-Shift-d', run: copyLineDown },
              { key: 'Mod-/', run: (v) => command(v, 'commands') },
              { key: 'Mod-b', run: (v) => command(v, 'bold') },
              { key: 'Mod-i', run: (v) => command(v, 'italic') },
              { key: 'Mod-Shift-h', run: (v) => command(v, 'highlight') },
              { key: 'Mod-Shift-s', run: (v) => command(v, 'strike') },
              { key: 'Mod-Shift-x', run: (v) => command(v, 'check') },
              {
                key: 'Mod-s',
                run: () => {
                  callbacks.current.onSave()
                  return true
                },
              },
            ]),
          ),
          keymap.of([...searchKeymap, ...foldKeymap, ...defaultKeymap, ...historyKeymap]),
          EditorView.updateListener.of((update) => {
            if (update.docChanged) setExcerpt(null)
            if (
              update.selectionSet ||
              update.docChanged ||
              update.focusChanged ||
              syntaxTree(update.startState) !== syntaxTree(update.state)
            )
              reportFormats(update.state)
            if (update.docChanged && !update.transactions.some((t) => t.annotation(Transaction.remote)))
              callbacks.current.onChange(update.state.doc.toString())
          }),
          EditorView.domEventHandlers({
            paste(event, view) {
              if (acceptFiles(event)) return true
              if (!event.clipboardData || get().live === false) return false
              const metadata = excerptSource(event.clipboardData)
              const value =
                pastedMarkdown(event.clipboardData) || (metadata && event.clipboardData.getData('text/plain'))
              if (!value) return false
              const start = view.state.selection.main.from
              event.preventDefault()
              view.dispatch(view.state.replaceSelection(value), {
                userEvent: 'input.paste',
                scrollIntoView: true,
              })
              if (metadata && view.state.selection.ranges.length === 1) {
                const to = view.state.selection.main.head
                setExcerpt({
                  ...metadata,
                  kind: 'excerpt',
                  from: start,
                  to,
                  doc: view.state.doc,
                  text: view.state.sliceDoc(start, to),
                })
              }
              return true
            },
            drop: acceptFiles,
            mousedown(e, view) {
              if (!(e.metaKey || e.ctrlKey)) return false
              const tag = e.target.closest?.('[data-note-tag]')?.dataset.noteTag
              if (tag && get().onTag) {
                e.preventDefault()
                get().onTag(tag)
                return true
              }
              const pos = view.posAtCoords({ x: e.clientX, y: e.clientY })
              if (pos == null) return false
              const row = view.state.doc.lineAt(pos)
              const link = e.target.closest?.('[data-note-link]')
              if (link) {
                const { noteLink, noteEnd, noteHref: href } = link.dataset
                e.preventDefault()
                if (webURL(href)) window.open(href, '_blank', 'noopener,noreferrer')
                else if (
                  /^#(?:focus-settle|task|project|notes|meetings|learning|people|chat)\/[a-z0-9-]+(?:\/[a-z0-9-]+)?$/i.test(
                    href,
                  )
                )
                  location.hash = href
                else {
                  const local = parseNote(view.state.sliceDoc(Number(noteLink), Number(noteEnd))).links[0]
                  if (local) get().onOpen(local)
                }
                return true
              }
              for (const match of row.text.matchAll(new RegExp(wikiPattern.source, 'g'))) {
                if (match.index <= pos - row.from && pos - row.from <= match.index + match[0].length) {
                  e.preventDefault()
                  callbacks.current.onOpen({ ...wikiParts(match[0]), syntax: 'wiki' })
                  return true
                }
              }
              return false
            },
          }),
        ],
      }),
    })
    current.current = view
    reportFormats(view.state)
    return () => {
      view.destroy()
      current.current = null
    }
  }, [])
  useLayoutEffect(() => {
    const view = current.current
    if (!view || view.state.doc.toString() === props.value.replace(/\r\n?/g, '\n')) return
    const pos = Math.min(view.state.selection.main.head, props.value.replace(/\r\n?/g, '\n').length)
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: props.value },
      selection: { anchor: pos },
      annotations: [Transaction.remote.of(true), Transaction.addToHistory.of(false)],
    })
  }, [props.value])
  useLayoutEffect(() => {
    const view = current.current
    if (!view) return
    const enabled = props.live !== false
    if (live.current.get(view.state)?.length > 0 === enabled) return
    const effects = live.current.reconfigure(enabled ? livePreview(get, setPanel) : [])
    if (!enabled) {
      const selection = sourceCellSelection(view)
      get().onCellFormats?.(null)
      view.dispatch({ effects, selection, scrollIntoView: Boolean(selection) })
      return
    }
    const { state } = view
    let table = syntaxTree(state).resolveInner(state.selection.main.from, 1)
    while (table && table.name !== 'Table') table = table.parent
    const cell =
      table && table.to - table.from <= 64000 && parseTable(state.sliceDoc(table.from, table.to))
        ? tableCellAt(state, table)
        : null
    // Keep the editor selection outside the replaced row while the input owns focus.
    view.dispatch({ effects, selection: cell ? { anchor: cell.from } : undefined })
    if (cell) restoreTableCell(view, cell)
  }, [props.live])
  useLayoutEffect(() => {
    current.current?.dispatch({ effects: refreshPreview.of(true) })
  }, [props.index, props.path, props.linkedChecks])
  return (
    <>
      <div ref={host} className="nt-editor" data-live={props.live !== false} />
      <input
        hidden
        multiple
        type="file"
        ref={file}
        onChange={(e) => {
          const files = Array.from(e.target.files)
          e.target.value = ''
          sendFiles(files)
        }}
      />
      {excerpt && !upload && (
        <div className="nt-writing-upload">
          <span>已粘贴</span>
          <button
            type="button"
            onClick={() => {
              setPanel(excerpt)
              setExcerpt(null)
            }}
          >
            添加摘录出处
          </button>
          <button type="button" onClick={() => setExcerpt(null)}>
            忽略
          </button>
        </div>
      )}
      {upload && (
        <div role="status" className="nt-writing-upload">
          {upload.busy ? '正在上传' : '上传未完成'} · {upload.files[0].name}
          {!upload.busy && (
            <>
              <button onClick={() => sendFiles(upload.files)}>重试上传</button>
              <button onClick={() => setUpload(null)}>取消</button>
            </>
          )}
        </div>
      )}
      {panel && (
        <WritingDialog
          panel={panel}
          view={current.current}
          close={() => {
            setPanel(null)
            requestAnimationFrame(() => current.current?.focus())
          }}
        />
      )}
    </>
  )
})
