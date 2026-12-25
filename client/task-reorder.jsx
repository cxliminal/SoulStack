import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowDownToLine, ArrowUp, ArrowUpToLine, GripVertical } from 'lucide-react'
import { useAnchoredPopover } from './anchored-popover'
import './task-reorder.css'

// Keep the real rows in place until release. In particular, scrolling while
// dragging should never change the saved order or replace the captured grip.
function beginDrag(event, session, items, move, suppressClick) {
  const grip = event.currentTarget
  const row = grip.closest('[data-task-id],[data-project-row]')
  const pane = row.closest('[data-task-view="list"],[data-project-list]')
  const project = row.hasAttribute('data-project-row')
  const { pointerId, clientX: startX, clientY: startY } = event
  const events = new AbortController()
  const options = { signal: events.signal }
  let x = startX,
    y = startY,
    active = false,
    target,
    frame

  function preview(scroll = true) {
    cancelAnimationFrame(frame)
    const rect = pane.getBoundingClientRect()
    const top = Math.max(0, rect.top)
    const bottom = Math.min(innerHeight, rect.bottom)
    let next
    if (x >= rect.left - 16 && x <= rect.right + 16 && y >= top - 32 && y <= bottom + 32 && bottom > top) {
      const edge = Math.min(48, (bottom - top) / 4)
      const offset = Math.min(y - top - edge, 0) + Math.max(y - bottom + edge, 0)
      if (scroll && offset) {
        const previous = pane.scrollTop
        pane.scrollTop += Math.sign(offset) * Math.min(12, Math.ceil((12 * Math.abs(offset)) / edge))
        if (pane.scrollTop !== previous) frame = requestAnimationFrame(() => preview())
      }
      const hit = document.elementFromPoint(
        rect.left + rect.width / 2,
        Math.max(top + 1, Math.min(bottom - 1, y)),
      )
      next = hit?.closest(project ? '[data-project-row]' : '[data-task-id]')
      if (hit === pane)
        next =
          y < pane.firstElementChild.getBoundingClientRect().top
            ? pane.firstElementChild
            : pane.lastElementChild
      if (next === row || next?.parentElement !== pane) next = null
      if (next && project && next.dataset.pinned !== row.dataset.pinned) next = null
    }
    if (next === target) return
    target?.removeAttribute('data-reorder-drop')
    target = next
    if (target)
      target.dataset.reorderDrop =
        row.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_FOLLOWING ? 'after' : 'before'
  }

  function track(e) {
    if (pointerId !== e.pointerId) return
    x = e.clientX
    y = e.clientY
    if (!active) {
      if (Math.hypot(x - startX, y - startY) < 5) return
      active = true
      suppressClick.current = true
      row.dataset.reordering = ''
    }
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(() => preview())
  }

  function cancel() {
    events.abort()
    session.current = null
    cancelAnimationFrame(frame)
    target?.removeAttribute('data-reorder-drop')
    row.removeAttribute('data-reordering')
    if (grip.hasPointerCapture(pointerId)) grip.releasePointerCapture(pointerId)
  }

  function finish(e) {
    if (pointerId !== e.pointerId) return
    if (active && e.type === 'pointerup') {
      x = e.clientX
      y = e.clientY
      preview(false)
      const id = project ? target?.dataset.projectRow : target?.dataset.taskId
      cancel()
      if (id) move(id)
    } else cancel()
  }

  grip.setPointerCapture(pointerId)
  session.current = { cancel, items }
  grip.addEventListener('pointermove', track, options)
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'])
    grip.addEventListener(type, finish, options)
  window.addEventListener('blur', cancel, options)
  window.addEventListener(
    'keydown',
    (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        suppressClick.current = true
        cancel()
      }
    },
    { ...options, capture: true },
  )
}

function ListGrip({ item, project, index, items, onMove, session }) {
  const anchor = useRef(null)
  const popup = useRef(null)
  const suppressClick = useRef(false)
  const [open, setOpen] = useState(false)
  const last = items.length - 1
  const dismiss = (focus = true) => {
    setOpen(false)
    if (focus) anchor.current?.focus({ preventScroll: true })
  }
  useAnchoredPopover({ open, anchor, popup, dismiss, initialFocus: 'button:enabled' })

  function move(id) {
    dismiss()
    if (id == null || id === item.id) return
    Promise.resolve(onMove(item.id, id)).then(() =>
      requestAnimationFrame(() => anchor.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' })),
    )
  }

  function shortcut(e) {
    if (!e.altKey || e.isComposing || session.current) return
    const to = {
      ArrowUp: e.shiftKey ? 0 : index - 1,
      ArrowDown: e.shiftKey ? last : index + 1,
      Home: 0,
      End: last,
    }[e.key]
    if (to === undefined) return
    e.preventDefault()
    e.stopPropagation()
    move(items[to]?.id)
  }

  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="task-reorder-grip"
        aria-label={
          project
            ? '拖动排序 ' + item.title
            : `移动待办「${item.title}」，第 ${index + 1} 项，共 ${items.length} 项`
        }
        aria-description={project ? '同组第 ' + (index + 1) + ' 项，共 ' + items.length + ' 项' : undefined}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown Alt+Shift+ArrowUp Alt+Shift+ArrowDown Alt+Home Alt+End"
        aria-haspopup="dialog"
        aria-expanded={open}
        title="拖动排序，点击选择位置。⌥↑↓ 上下移动，⇧⌥↑↓ 移到最前或最后"
        onKeyDown={shortcut}
        onPointerDown={(e) => {
          if (!e.isPrimary || e.button !== 0 || session.current) return
          suppressClick.current = open
          if (open) dismiss()
          beginDrag(e, session, items, move, suppressClick)
        }}
        onClick={(e) => {
          if (e.detail === 0 || !suppressClick.current) setOpen(!open)
        }}
        onContextMenu={(e) => {
          e.stopPropagation()
          e.preventDefault()
        }}
      >
        <GripVertical size={17} aria-hidden="true" />
      </button>
      {open && (
        <div
          ref={popup}
          popover="auto"
          role="dialog"
          className="task-reorder-menu"
          aria-label={project ? '移动项目' : '移动待办'}
          onKeyDown={shortcut}
          onBlur={(e) => {
            if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) dismiss(false)
          }}
        >
          {[
            ['上移', ArrowUp, index - 1],
            ['下移', ArrowDown, index + 1],
            ['移到最前', ArrowUpToLine, 0],
            ['移到最后', ArrowDownToLine, last],
          ].map(([label, Icon, to]) => (
            <button
              type="button"
              key={label}
              disabled={!items[to] || to === index}
              onClick={() => move(items[to].id)}
            >
              <Icon size={15} aria-hidden="true" />
              {label}
            </button>
          ))}
        </div>
      )}
    </>
  )
}

export function useListReorder({ items, onMove, enabled, project = false }) {
  const session = useRef(null)
  const indices = useMemo(
    () => (enabled && items.length > 1 ? new Map(items.map((r, i) => [r.id, i])) : null),
    [enabled, items],
  )
  useLayoutEffect(() => () => session.current?.cancel(), [])
  // A background refresh may recreate unchanged rows during a drag.
  useLayoutEffect(() => {
    const drag = session.current
    if (
      drag &&
      (!indices || drag.items.length !== indices.size || drag.items.some((r, i) => indices.get(r.id) !== i))
    )
      drag.cancel()
  }, [indices])
  return {
    handle(item) {
      return (
        indices && (
          <ListGrip
            item={item}
            project={project}
            index={indices.get(item.id)}
            items={items}
            onMove={onMove}
            session={session}
          />
        )
      )
    },
  }
}
