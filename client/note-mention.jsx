import React, { useEffect, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { NotebookPen } from 'lucide-react'
import { api } from './common'
import './note-mention.css'

// Only look up authorized titles after the user opens a wiki link. This list
// is deliberately separate from the owner's (potentially private) catalog.
export function useNoteMention(input, value, setValue, disabled) {
  const [offset, setOffset] = useState(null)
  const [options, setOptions] = useState(null)
  const [selected, select] = useState(0)
  const [position, place] = useState(null)
  const before = value.slice(0, offset ?? value.length)
  const query = disabled || offset === null ? undefined : before.match(/\[\[([^\[\]\n|#]{0,220})$/)?.[1]
  useEffect(() => {
    if (query === undefined) {
      setOptions(null)
      return
    }
    const cancel = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const { items } = await api('notes/references?q=' + encodeURIComponent(query), null, {
          signal: cancel.signal,
        })
        if (!cancel.signal.aborted) {
          select(0)
          setOptions({ query, items })
        }
      } catch {
        if (!cancel.signal.aborted) setOptions(null)
      }
    }, 90)
    return () => {
      clearTimeout(timer)
      cancel.abort()
    }
  }, [query])
  const items = options?.query === query ? options?.items?.slice(0, 7) : null
  useLayoutEffect(() => {
    if (!items?.length) return
    const locate = () => {
      if (!input.current) return
      const box = input.current.getBoundingClientRect()
      const above = box.top > innerHeight - box.bottom
      const width = Math.min(368, innerWidth - 24)
      place({
        left: Math.max(12, Math.min(box.left, innerWidth - width - 12)),
        width,
        maxHeight: Math.min(300, Math.max(75, (above ? box.top : innerHeight - box.bottom) - 28)),
        ...(above ? { bottom: innerHeight - box.top + 9 } : { top: box.bottom + 9 }),
      })
    }
    locate()
    window.addEventListener('resize', locate)
    return () => window.removeEventListener('resize', locate)
  }, [items?.length, input, value])
  useLayoutEffect(() => {
    if (items?.length)
      document.getElementById('note-choice-' + selected)?.scrollIntoView({ block: 'nearest' })
  }, [selected])
  const choose = (entry) => {
    const title = entry.path
    const after = value.slice(offset).replace(/^\]\]/, '')
    const next = before.slice(0, before.length - query.length) + title + ']]'
    setValue(next + after)
    setOptions(null)
    setOffset(null)
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(next.length, next.length)
    })
  }
  function handle(e) {
    if (
      e.nativeEvent.isComposing ||
      e.keyCode === 229 ||
      !items?.length ||
      e.shiftKey ||
      e.altKey ||
      e.ctrlKey ||
      e.metaKey
    )
      return false
    if (e.key === 'Escape') {
      setOptions(null)
      setOffset(null)
    } else if (e.key === 'Enter' || e.key === 'Tab') choose(items[selected] || items[0])
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp')
      select((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length)
    else return false
    e.preventDefault()
    return true
  }
  const sync = (e) =>
    setOffset(
      e.currentTarget.selectionStart === e.currentTarget.selectionEnd ? e.currentTarget.selectionStart : null,
    )
  const picker =
    items?.length && position
      ? createPortal(
          <div
            role="listbox"
            aria-label="引用已授权笔记"
            id="note-choices"
            className="note-choices"
            style={position}
          >
            {items.map((entry, i) => (
              <button
                key={entry.id}
                id={'note-choice-' + i}
                role="option"
                aria-selected={selected === i}
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(entry)}
              >
                <NotebookPen size={14} />
                <span>{entry.path}</span>
              </button>
            ))}
          </div>,
          document.body,
        )
      : null
  return {
    picker,
    handle,
    attrs: {
      onSelect: sync,
      onInput: sync,
      onFocus: sync,
      onBlur: () => setOffset(null),
      ...(picker
        ? {
            'aria-controls': 'note-choices',
            'aria-autocomplete': 'list',
            'aria-activedescendant': 'note-choice-' + selected,
          }
        : {}),
    },
  }
}
