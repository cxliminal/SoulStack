import React, { forwardRef, useEffect, useImperativeHandle, useRef } from 'react'
import { EditorState, Compartment } from '@codemirror/state'
import { EditorView, keymap, lineNumbers, highlightActiveLine, highlightActiveLineGutter, placeholder as cmPlaceholder } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { sql, PostgreSQL, MySQL, MSSQL, SQLite } from '@codemirror/lang-sql'
import { autocompletion, completionKeymap, closeBrackets, closeBracketsKeymap } from '@codemirror/autocomplete'
import { bracketMatching, defaultHighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { searchKeymap, highlightSelectionMatches } from '@codemirror/search'
import { format as formatSql } from 'sql-formatter'
import { DB_ENGINES } from '../shared/dbstudio.mjs'
import { statementAtOffset } from '../shared/dbstudio-sql.mjs'

function dialectFor(engine) {
  if (engine === 'mysql') return MySQL
  if (engine === 'mssql') return MSSQL
  if (engine === 'sqlite') return SQLite
  return PostgreSQL
}

function buildCmSchema(schemaMeta) {
  if (!schemaMeta) return {}
  const map = {}
  const activeSchema = schemaMeta.activeSchema || ''
  for (const obj of [...(schemaMeta.tables || []), ...(schemaMeta.views || [])]) {
    const cols = (obj.columns || []).map((c) => c.name)
    map[obj.name] = cols
    if (obj.schema) {
      map[`${obj.schema}.${obj.name}`] = cols
    } else if (activeSchema) {
      map[`${activeSchema}.${obj.name}`] = cols
    }
  }
  return map
}

const studioEditorTheme = EditorView.theme({
  '&': {
    height: '100%',
    fontSize: '13.5px',
    fontFamily: "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Monaco, Consolas, monospace",
    backgroundColor: '#ffffff',
    color: '#252739',
  },
  '.cm-scroller': {
    overflow: 'auto',
    lineHeight: '1.6',
    padding: '8px 0',
  },
  '.cm-gutters': {
    backgroundColor: '#fafafe',
    color: '#9a9cb0',
    borderRight: '1px solid #ececf4',
    minWidth: '40px',
  },
  '.cm-activeLineGutter': {
    backgroundColor: '#efedff',
    color: '#6653df',
    fontWeight: '600',
  },
  '.cm-activeLine': {
    backgroundColor: '#f7f6ff',
  },
  '.cm-cursor': {
    borderLeftColor: '#6653df',
    borderLeftWidth: '2px',
  },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground': {
    backgroundColor: '#dcd6ff',
  },
  '.cm-tooltip.cm-tooltip-autocomplete': {
    border: '1px solid #dfdff0',
    borderRadius: '10px',
    boxShadow: '0 8px 24px rgba(37, 39, 57, 0.12)',
    overflow: 'hidden',
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: '12.5px',
  },
  '.cm-tooltip-autocomplete ul li[aria-selected]': {
    backgroundColor: '#6653df',
    color: '#ffffff',
  },
})

export const SqlCodeEditor = forwardRef(function SqlCodeEditor(
  { initialValue, onChange, engine = 'postgres', schemaMeta = null, onRunCurrent, onRunAll, onSaveSnippet, placeholder },
  ref,
) {
  const hostRef = useRef(null)
  const viewRef = useRef(null)
  const langCompartment = useRef(new Compartment())
  const callbacksRef = useRef({ onChange, onRunCurrent, onRunAll, onSaveSnippet, engine })
  callbacksRef.current = { onChange, onRunCurrent, onRunAll, onSaveSnippet, engine }

  const doFormat = () => {
    const view = viewRef.current
    if (!view) return
    const text = view.state.doc.toString()
    if (!text.trim()) return
    try {
      const lang = DB_ENGINES[callbacksRef.current.engine]?.formatterLanguage || 'postgresql'
      const formatted = formatSql(text, { language: lang, tabWidth: 2, keywordCase: 'upper' })
      view.dispatch({ changes: { from: 0, to: text.length, insert: formatted } })
    } catch {
      // Fallback gracefully if partial/incomplete SQL cannot be formatted
    }
  }

  useImperativeHandle(ref, () => ({
    getTargetSql(runAll = false) {
      const view = viewRef.current
      if (!view) return String(initialValue || '')
      const doc = view.state.doc.toString()
      if (runAll) return doc
      const sel = view.state.selection.main
      if (!sel.empty) return view.state.sliceDoc(sel.from, sel.to)
      const stmt = statementAtOffset(doc, sel.head, callbacksRef.current.engine)
      return stmt ? stmt.sql : doc
    },
    format: doFormat,
    insertText(snippet, replace = false) {
      const view = viewRef.current
      if (!view) return
      const doc = view.state.doc.toString()
      if (replace) {
        view.dispatch({ changes: { from: 0, to: doc.length, insert: snippet } })
      } else {
        const pos = view.state.selection.main.head
        const prefix = pos > 0 && !doc.slice(0, pos).endsWith('\n') ? '\n' : ''
        view.dispatch({
          changes: { from: pos, to: pos, insert: prefix + snippet + '\n' },
          selection: { anchor: pos + prefix.length + snippet.length + 1 },
        })
      }
      view.focus()
    },
    focus() {
      viewRef.current?.focus()
    },
  }))

  useEffect(() => {
    if (!hostRef.current) return
    const customKeys = keymap.of([
      {
        key: 'Mod-Enter',
        run: () => {
          callbacksRef.current.onRunCurrent?.()
          return true
        },
      },
      {
        key: 'Mod-Shift-Enter',
        run: () => {
          callbacksRef.current.onRunAll?.()
          return true
        },
      },
      {
        key: 'Mod-Alt-l',
        run: () => {
          doFormat()
          return true
        },
      },
      {
        key: 'Mod-s',
        run: () => {
          callbacksRef.current.onSaveSnippet?.()
          return true
        },
      },
    ])

    // One editor per tab. The console owns local edits. Replaying a React
    // value here on every key can overwrite faster IME/paste transactions.
    const state = EditorState.create({
      doc: String(initialValue || ''),
      extensions: [
        customKeys,
        EditorView.contentAttributes.of({ 'aria-label': 'SQL 编辑器' }),
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        bracketMatching(),
        closeBrackets(),
        highlightSelectionMatches(),
        syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
        autocompletion({ activateOnTyping: true, maxRenderedOptions: 40 }),
        langCompartment.current.of(
          sql({
            dialect: dialectFor(engine),
            schema: buildCmSchema(schemaMeta),
            defaultSchema: schemaMeta?.activeSchema || undefined,
            upperCaseKeywords: true,
          }),
        ),
        keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, indentWithTab]),
        cmPlaceholder(placeholder || '输入 SQL 查询…  ⌘↵ 运行光标处语句 · ⌘⇧↵ 运行全部 · ⌘⌥L 格式化'),
        studioEditorTheme,
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            callbacksRef.current.onChange?.(update.state.doc.toString())
          }
        }),
      ],
    })

    const view = new EditorView({ state, parent: hostRef.current })
    viewRef.current = view
    return () => {
      view.destroy()
      viewRef.current = null
    }
  }, [])

  // Reconfigure dialect & live schema autocomplete dynamically
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    view.dispatch({
      effects: langCompartment.current.reconfigure(
        sql({
          dialect: dialectFor(engine),
          schema: buildCmSchema(schemaMeta),
          defaultSchema: schemaMeta?.activeSchema || undefined,
          upperCaseKeywords: true,
        }),
      ),
    })
  }, [engine, schemaMeta])

  return <div className="dbs-cm-host" ref={hostRef} data-testid="sql-editor" />
})
