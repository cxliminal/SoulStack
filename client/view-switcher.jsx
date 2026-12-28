import React, { useState, useRef, useLayoutEffect } from 'react'
import { LiquidSelection } from './liquid'
import {
  List,
  LayoutGrid,
  Columns3,
  GanttChart,
  CalendarDays,
  Table2,
  Grid2x2,
  FolderTree,
} from 'lucide-react'
import './view-switcher.css'

// The tab bar must remain interactive (and focused) while a new view loads.
// Suspend only the content so a slow download never hides the whole page.
export function ViewContent({ children }) {
  return (
    <React.Suspense
      fallback={
        <div className="loading" role="status">
          正在加载视图…
        </div>
      }
    >
      {children}
    </React.Suspense>
  )
}

export const PROJECT_VIEWS = [
  { id: 'list', label: '列表', icon: List },
  { id: 'cards', label: '卡片', icon: LayoutGrid },
  { id: 'board', label: '看板', icon: Columns3 },
  { id: 'gantt', label: '甘特图', icon: GanttChart },
  { id: 'calendar', label: '日历', icon: CalendarDays },
  { id: 'table', label: '表格', icon: Table2 },
  { id: 'tree', label: '分类树', icon: FolderTree },
]

export const TASK_VIEWS = [
  { id: 'list', label: '列表', icon: List },
  { id: 'cards', label: '卡片', icon: LayoutGrid },
  { id: 'board', label: '看板', icon: Columns3 },
  { id: 'gantt', label: '甘特图', icon: GanttChart },
  { id: 'calendar', label: '日历', icon: CalendarDays },
  { id: 'table', label: '表格', icon: Table2 },
  { id: 'matrix', label: '四象限', icon: Grid2x2 },
]

export function useSavedView(key, fallback = 'list', validIds = []) {
  const [view, setView] = useState(() => {
    try {
      const saved = localStorage.getItem(key)
      if (saved && (!validIds.length || validIds.includes(saved))) return saved
    } catch {}
    return fallback
  })
  function change(next) {
    setView(next)
    try {
      localStorage.setItem(key, next)
    } catch {}
  }
  return [view, change]
}

export function ViewSwitcher({ views, current, onChange }) {
  const group = React.useId()
  const bar = useRef(null)
  useLayoutEffect(() => {
    const container = bar.current
    const active = container.querySelector('[aria-selected=true]')
    if (!active || container.scrollWidth <= container.clientWidth) return
    const center = active.offsetLeft + active.offsetWidth / 2 - container.clientWidth / 2
    container.scrollTo({
      left: center,
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    })
  }, [current])
  function move(event, index) {
    const next = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: views.length - 1 }[event.key]
    if (next == null) return
    event.preventDefault()
    const target = (next + views.length) % views.length
    bar.current.children[target].focus({ preventScroll: true })
    onChange(views[target].id)
  }
  return (
    <div ref={bar} className="view-switcher" role="tablist" aria-label="切换展示视图">
      {views.map(({ id, label, icon: Icon }, index) => (
        <button
          key={id}
          type="button"
          role="tab"
          aria-selected={current === id}
          aria-label={label}
          title={label}
          tabIndex={current === id ? 0 : -1}
          onKeyDown={(event) => move(event, index)}
          className={current === id ? 'active' : ''}
          onClick={() => onChange(id)}
        >
          {current === id && <LiquidSelection group={group} />}
          <Icon size={15} />
          <span>{label}</span>
        </button>
      ))}
    </div>
  )
}
