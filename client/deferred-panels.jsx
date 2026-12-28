import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import './deferred-panels.css'

// A failed optional download must leave the underlying editor and its draft mounted.
// Each open can try again. A late result unblocks only the panel still on screen.
function deferredPanel(title, load) {
  let ready
  return function DeferredPanel({ onClose, ...props }) {
    const [{ Content, failed }, set] = useState(() => ({ Content: ready }))
    useEffect(() => {
      if (Content) return
      let active = true
      load().then(
        (component) => {
          ready = component
          if (active) set({ Content: component })
        },
        () => active && set({ failed: true }),
      )
      return () => {
        active = false
      }
    }, [Content])

    if (Content) return <Content {...props} onClose={onClose} />
    return <PendingPanel title={title} failed={failed} onClose={onClose} />
  }
}

function PendingPanel({ title, failed, onClose }) {
  const ref = useRef(null)
  useLayoutEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    return () => dialog.close()
  }, [])
  return createPortal(
    <dialog
      ref={ref}
      className="pending-panel"
      aria-label={title}
      onCancel={onClose}
      onKeyDown={(event) => {
        if (event.key === 'Escape') event.stopPropagation()
      }}
    >
      <span role={failed ? 'alert' : 'status'}>
        {failed
          ? navigator.onLine
            ? title + '暂时无法打开，请保存当前内容后刷新。'
            : '当前离线，尚未缓存' + title + '。'
          : '正在打开' + title + '…'}
      </span>
      <button type="button" className="outline" onClick={onClose}>
        {failed ? '关闭' : '取消'}
      </button>
    </dialog>,
    document.body,
  )
}

export const AttachmentPreview = deferredPanel(
  '附件预览',
  async () => (await import('./attachment-preview')).default,
)

const Panel = deferredPanel('排程面板', async () => (await import('./calendar-planning')).PlanningPanel)

export function PlanningPanel({ panel, show, ...props }) {
  return <Panel panel={panel} show={show} onClose={() => show(panel.back || null)} {...props} />
}
