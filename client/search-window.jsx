import React, { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import { useVisitState } from './visit-state'
import './search-window.css'

const SearchResults = lazy(() =>
  import('./search-results').catch(() => ({
    default: () => (
      <div className="search-empty" role="alert">
        搜索暂时无法加载。请检查本机服务，保存草稿后刷新页面。
      </div>
    ),
  })),
)

// The dialog and its input must be ready for the first keystroke, even while
// the search index and results UI are still loading.
export function SearchWindow({ memory, onClose, children }) {
  const windowRef = useRef(null)
  const input = useRef(null)
  const results = useRef(null)
  const backdrop = useRef(false)
  const [query, setQuery] = useVisitState(memory, 'query', '')
  const [activeId, setActiveId] = useState(null)

  useLayoutEffect(() => {
    const panel = windowRef.current
    const before = document.activeElement
    panel.showModal()
    input.current.focus({ preventScroll: true })
    return () => {
      panel.close()
      if (before?.isConnected && document.activeElement === document.body) {
        before.focus({ preventScroll: true })
      }
    }
  }, [])

  function change(value) {
    setQuery(value)
    results.current?.reset()
    input.current.focus({ preventScroll: true })
  }

  function handleKey(event) {
    event.stopPropagation()
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault()
      input.current.focus({ preventScroll: true })
      input.current.select()
      return
    }
    results.current?.handleKey(event)
  }

  return (
    <dialog
      ref={windowRef}
      className="search-window"
      aria-label="全局搜索"
      onCancel={(event) => {
        event.preventDefault()
        onClose()
      }}
      onPointerDown={(event) => {
        backdrop.current = event.target === event.currentTarget
      }}
      onClick={(event) => {
        if (backdrop.current && event.target === event.currentTarget) onClose()
      }}
      onKeyDown={handleKey}
      onKeyUp={(event) => event.stopPropagation()}
    >
      <div className="search-frame">
        <div className="search-entry">
          <Search size={23} />
          <input
            ref={input}
            maxLength={500}
            value={query}
            onChange={(event) => change(event.target.value)}
            placeholder="搜索记录，输入 > 快捷操作"
            aria-label="全局搜索输入框"
            role="combobox"
            aria-expanded={activeId !== null}
            aria-controls={activeId ? 'search-results' : undefined}
            aria-activedescendant={activeId || undefined}
            autoComplete="off"
          />
          {query && (
            <button type="button" className="search-clear" onClick={() => change('')} aria-label="清空搜索词">
              清空
            </button>
          )}
          <button
            type="button"
            className="search-close"
            aria-label="关闭搜索"
            title="关闭搜索 (Esc)"
            onClick={onClose}
          >
            <X size={18} />
          </button>
        </div>
        <Suspense
          fallback={
            <div className="search-empty" role="status">
              正在加载搜索…
            </div>
          }
        >
          <SearchResults
            ref={results}
            input={input}
            memory={memory}
            query={query}
            fill={change}
            onActive={setActiveId}
            onClose={onClose}
          >
            {children}
          </SearchResults>
        </Suspense>
      </div>
    </dialog>
  )
}
