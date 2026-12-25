import React, { useEffect, useRef, useState } from 'react'
import { NotebookPen, Search } from 'lucide-react'
import { api, Busy } from './common'
import { useAnchoredPopover } from './anchored-popover'

// The same opt-in catalog as [[ completions. No titles are requested until the
// user opens the picker, and selecting a note only edits the local draft.
export function ChatNotePicker({ onPick }) {
  const anchor = useRef(null)
  const popup = useRef(null)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  const [result, setResult] = useState(null)
  const [selected, setSelected] = useState(0)
  const items = result?.items || []
  function dismiss(restore = true) {
    setOpen(false)
    setQuery('')
    setResult(null)
    if (restore) anchor.current?.focus({ preventScroll: true })
  }
  useAnchoredPopover({ open, anchor, popup, dismiss, initialFocus: 'input', sheet: true })
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    const timer = setTimeout(
      async () => {
        try {
          const data = await api('notes/references?q=' + encodeURIComponent(query), null, {
            signal: controller.signal,
          })
          if (!controller.signal.aborted) {
            setSelected(0)
            setResult(data)
            popup.current?.querySelector('[role=listbox]')?.scrollTo(0, 0)
          }
        } catch (err) {
          if (!controller.signal.aborted) setResult({ error: err.message })
        }
      },
      query ? 100 : 0,
    )
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [open, query])
  function choose(item) {
    dismiss(false)
    onPick('[[' + item.path + ']]')
  }
  function keys(e) {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter') {
      e.preventDefault()
      if (items[selected]) choose(items[selected])
    } else if (items.length && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
      e.preventDefault()
      const next = (selected + (e.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
      setSelected(next)
      popup.current?.querySelectorAll('[role=option]')[next]?.scrollIntoView({ block: 'nearest' })
    }
  }
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="start-notes"
        title="引用笔记"
        aria-label="引用笔记"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => (open ? dismiss() : setOpen(true))}
      >
        <NotebookPen size={18} />
        <span>引用笔记</span>
      </button>
      {open && (
        <div
          ref={popup}
          className="start-note-popup"
          popover="auto"
          role="dialog"
          aria-label="引用笔记"
          onBlur={(e) => {
            if (
              e.relatedTarget &&
              !e.currentTarget.contains(e.relatedTarget) &&
              e.relatedTarget !== anchor.current
            )
              dismiss(false)
          }}
        >
          <label>
            <Search size={16} />
            <input
              placeholder="搜索已授权的笔记"
              aria-label="搜索已授权的笔记"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setResult(null)
              }}
              onKeyDown={keys}
              role="combobox"
              aria-controls="start-notes-list"
              aria-expanded="true"
              aria-activedescendant={items[selected] ? 'start-note-' + selected : undefined}
              maxLength={220}
              autoComplete="off"
            />
          </label>
          <div id="start-notes-list" role="listbox" aria-label="已授权的笔记">
            {items.map((item, i) => (
              <button
                type="button"
                tabIndex={-1}
                key={item.id}
                id={'start-note-' + i}
                role="option"
                aria-selected={i === selected}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(item)}
              >
                <NotebookPen size={15} />
                <span className="truncate">{item.path}</span>
              </button>
            ))}
          </div>
          {!items.length && (
            <div role="status">
              {!result ? (
                <Busy />
              ) : (
                result.error || (query ? '没有匹配的笔记' : '在笔记中允许助手查阅后，就能在这里引用。')
              )}
            </div>
          )}
        </div>
      )}
    </>
  )
}
