import React, { useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft } from 'lucide-react'
import './pages-shell.css'
import './material/editors.css'

let surfaceDepth = 0

export function PageShell({
  title,
  subtitle = '',
  badge = null,
  headerActions = null,
  onBack,
  backLabel = '返回',
  className = '',
  children,
}) {
  const ref = useRef(null)
  useEffect(() => {
    const root = ref.current
    // Keep touch screens clear of the software keyboard until a field is tapped.
    const target = matchMedia('(pointer: coarse)').matches
      ? root.closest('[data-page-surface]')
      : root.querySelector('[data-focus]') || root.closest('[data-page-surface]')
    target?.focus({ preventScroll: true })
  }, [])
  return (
    <div ref={ref} className={'soul-page-shell ' + className} aria-label={title}>
      <header className="soul-page-header">
        <div className="soul-page-header-inner">
          <div className="soul-page-title-group">
            {onBack && (
              <button type="button" className="soul-page-back" onClick={onBack} aria-label={backLabel}>
                <ArrowLeft size={15} />
                {backLabel}
              </button>
            )}
            <div className="soul-page-heading">
              <h1>
                <span>{title}</span>
                {badge}
              </h1>
              {subtitle && <p className="soul-page-subtitle">{subtitle}</p>}
            </div>
          </div>
          {headerActions && <div className="soul-page-actions">{headerActions}</div>}
        </div>
      </header>
      <div className="soul-page-content">{children}</div>
    </div>
  )
}

/**
 * Full-page replacement for legacy Modal dialogs:
 * Renders as a dedicated full-viewport workspace page beneath the main navigation
 * with sticky header, Back navigation, Escape support, and ZERO dimmed popup overlays.
 */
export function Modal({
  title,
  subtitle = '',
  badge = null,
  headerActions = null,
  onClose,
  children,
  className = '',
  embedded = false,
  card = true,
}) {
  const ref = useRef(null)
  const depthRef = useRef(0)
  // Refreshing app state should not move the cursor back to the first field.
  const closeRef = useRef(onClose)
  useEffect(() => {
    closeRef.current = onClose
  }, [onClose])

  useLayoutEffect(() => {
    if (embedded) return
    const opener = document.activeElement
    return () => {
      queueMicrotask(() => {
        if (opener?.isConnected && document.activeElement === document.body)
          opener.focus({ preventScroll: true })
      })
    }
  }, [embedded])

  useEffect(() => {
    if (!embedded) surfaceDepth += 1
    depthRef.current = embedded ? 0 : surfaceDepth
    const onKey = (e) => {
      if (
        e.key === 'Escape' &&
        !e.defaultPrevented &&
        !e.isComposing &&
        e.keyCode !== 229 &&
        depthRef.current === surfaceDepth &&
        !document.querySelector('.appearance-panel:popover-open,.app-library:popover-open')
      ) {
        e.preventDefault()
        e.stopPropagation()
        closeRef.current?.()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('keydown', onKey)
      if (!embedded) surfaceDepth = Math.max(0, surfaceDepth - 1)
    }
  }, [embedded])

  const inner = (
    <PageShell
      title={title}
      subtitle={subtitle}
      badge={badge}
      headerActions={headerActions}
      onBack={onClose}
      backLabel="返回"
      className={className}
    >
      {card ? <div className="soul-page-card">{children}</div> : children}
    </PageShell>
  )

  if (embedded) return inner

  return createPortal(
    <section
      ref={ref}
      role="region"
      aria-label={title}
      data-page-surface="true"
      tabIndex={-1}
      className={'soul-subpage ' + (className || '') + (depthRef.current > 1 ? ' is-top' : '')}
    >
      {inner}
    </section>,
    document.body,
  )
}
// Keep validation and actions in view while the fields scroll independently.
export function EditorForm({ className = 'editor', onSubmit, children, error, actions }) {
  return (
    <form className={className + ' sheet-form'} onSubmit={onSubmit}>
      <div className="record-fields">{children}</div>
      {error && (
        <div role="alert" className="warning">
          {error}
        </div>
      )}
      <footer className="actions">{actions}</footer>
    </form>
  )
}
