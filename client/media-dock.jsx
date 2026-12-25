import React, { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { ArrowUpRight } from 'lucide-react'
import { go } from './common'
import './media-dock.css'

// Move the same keyed React tree between the page and the dock. Its
// MediaRecorder, audio graph, caption queue and drafts must stay alive.
export function MediaHost({ anchor, mini, children }) {
  const [container] = useState(() => {
    const node = document.createElement('div')
    node.className = 'media-host'
    return node
  })
  useLayoutEffect(() => {
    const target = mini ? document.body : anchor.current
    if (!target) return
    target.appendChild(container)
    return () => container.remove()
  }, [mini, anchor, container])
  return createPortal(children, container)
}

export function MediaDock({ title, caption, paused, route, children }) {
  const [top, setTop] = useState(false)
  return (
    <aside
      aria-label="悬浮音频控制"
      className={'media-dock' + (top ? ' top' : '') + (paused ? ' paused' : '')}
    >
      <button type="button" className="media-restore" aria-label="展开返回" onClick={() => go(route)}>
        <span className="media-dot" />
        <span>
          <strong>{title}</strong>
          <small>{caption}</small>
        </span>
        <ArrowUpRight size={15} />
      </button>
      {children}
      <button
        className="media-position"
        type="button"
        title={top ? '移到底部' : '移到顶部'}
        onClick={() => setTop(!top)}
      >
        {top ? '↓' : '↑'}
      </button>
    </aside>
  )
}
