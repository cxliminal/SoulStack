import React from 'react'
import './category-pill.css'

export const CATEGORY_COLORS = [
  '#6e60ea',
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#ec4899',
  '#8b5cf6',
  '#06b6d4',
  '#84cc16',
  '#64748b',
]

export function CategoryPill({ name, color, archived = false, path = null }) {
  const text = path || name
  if (!text) return null
  const c = color || '#6e60ea'
  return (
    <span className={'cat-pill' + (archived ? ' is-archived' : '')} style={{ '--cat-color': c }}>
      <span className="cat-dot" style={{ background: c }} />
      <span>{text}</span>
      {archived && <small>已停用</small>}
    </span>
  )
}
