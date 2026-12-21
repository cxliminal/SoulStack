import React, { useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { api } from './common'
import './note-relationships.css'

export function LinkDialog({ title, children, close, busy }) {
  const modal = useRef(null)
  useLayoutEffect(() => {
    const d = modal.current
    d.showModal()
    d.querySelector('[data-initial]')?.focus()
    return () => d.close()
  }, [])
  return createPortal(
    <dialog
      ref={modal}
      className="nr-modal"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
      onClick={(e) => {
        e.stopPropagation()
        if (!busy && e.target === modal.current) close()
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="nr-body">
        <header>
          <h2>{title}</h2>
          <button type="button" className="icon" aria-label="关闭" onClick={close} disabled={busy}>
            <X size={16} />
          </button>
        </header>
        {children}
      </div>
    </dialog>,
    document.body,
  )
}

export const identity = ({ id, version, epoch }) => ({ id, version, epoch })
export async function connectNote(body) {
  const result = await api('notes/relations', body)
  window.dispatchEvent(new Event('soulstack:note-links'))
  return result
}
