import React, { useMemo, useState, useRef, useLayoutEffect } from 'react'
import { CalendarDay } from './calendar-day'
import { useVisitState } from './visit-state'
import { FolderMark, ProjectMenuButton, ProjectPinMark } from './project-directory'
import { LiquidSelection } from './liquid'
import { DateTime } from 'luxon'
import {
  List,
  LayoutGrid,
  Columns3,
  GanttChart,
  CalendarDays,
  Table2,
  Grid2x2,
  FolderTree,
  Check,
  ChevronLeft,
  ChevronRight,
  Plus,
  Flag,
  Paperclip,
  ArrowUpDown,
  ArrowDown,
  ArrowUp,
  ListChecks,
  MessageSquareText,
  Minus,
  X,
  Bell,
} from 'lucide-react'
import { CalendarGrid } from './calendar-grid'
import { changeTaskStatus, editableTaskStates, taskStatusFields, taskStatusText, TaskStatusBadge } from './task-status'
import { Badge, colorFor, Dot, Empty, labels, shortDate, useStack } from './common'
import { buildCategoryTree, indentedLabel } from '../shared/project-categories.mjs'
import { defaultProjectDirection } from '../shared/project-order.mjs'
import { TASK_STATE_ORDER, TASK_VISUAL_STATES, taskDelayDate, taskStatus } from '../shared/task-status.mjs'
import { SORT_FIELDS } from '../shared/task-sort.mjs'
import { displayReminder } from '../shared/reminder-views.mjs'
import './collection-views.css'
import './task-sort-views.css'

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

function daysBetween(aIso, bIso) {
  const a = DateTime.fromISO(aIso, { zone: 'Asia/Shanghai' }).startOf('day')
  const b = DateTime.fromISO(bIso, { zone: 'Asia/Shanghai' }).startOf('day')
  return Math.round(b.diff(a, 'days').days)
}

function addDays(iso, n) {
  return DateTime.fromISO(iso, { zone: 'Asia/Shanghai' }).plus({ days: n }).toISODate()
}

function projectSpan(p, relatedTasks) {
  const taskDates = relatedTasks
    .flatMap((t) => [t.planDate, t.dueDate])
    .filter(Boolean)
    .sort()
  const start = p.startDate || taskDates[0] || (p.dueDate ? addDays(p.dueDate, -6) : null)
  const end = p.dueDate || taskDates[taskDates.length - 1] || (start ? addDays(start, 6) : null)
  if (!start || !end) return null
  return start <= end ? { start, end } : { start: end, end: start }
}

function taskSpan(t) {
  const d1 = t.planDate || t.remindAt?.slice(0, 10) || null
  const d2 = t.dueDate || null
  if (!d1 && !d2) return null
  const start = d1 || d2
  const end = d2 || d1
  return start <= end ? { start, end } : { start: end, end: start }
}

function priorityColor(priority, fallback = '#6e60ea') {
  if (priority === 'high') return '#ef4444'
  if (priority === 'medium') return '#f59e0b'
  if (priority === 'low') return '#10b981'
  return fallback
}

// ==================== PROJECTS MULTI-VIEWS ====================

export function ProjectCardsView({ items, tasks, milestones, children }) {
  const { open, openMenu } = useStack()
  return (
    <div className="cards-grid" data-view="project-cards">
      {items.map((p) => {
        const related = tasks.filter((t) => t.projectId === p.id)
        const done = related.filter((t) => t.status === 'completed').length
        const pct = related.length ? Math.round((done / related.length) * 100) : 0
        const msCount = milestones.filter((m) => m.projectId === p.id).length
        const accent = p.categoryColor || colorFor(p.id)
        return (
          <article
            key={p.id}
            className="entity-card project-card"
            style={{ '--card-accent': accent }}
            onContextMenu={(e) => openMenu(e, 'project', p)}
          >
            <header>
              <FolderMark color={accent} />
              <span className="cat-pill" title={p.categoryPath}>
                {p.categoryPath || p.categoryName || '未分类'}
                {p.categoryArchived && '（已停用）'}
              </span>
              <ProjectPinMark project={p} />
              <ProjectMenuButton project={p} className="card-tools" />
            </header>
            <button type="button" className="entity-card-title" onClick={() => open(p.id)}>
              {p.title}
            </button>
            {(p.goal || p.description) && <p className="entity-card-desc">{p.goal || p.description}</p>}
            <div className="card-completion">
              <div className="line meta" style={{ marginBottom: 7 }}>
                <span>
                  待办进度 {done} / {related.length}
                </span>
                <span>{pct}%</span>
              </div>
              <div className="progress-track">
                <div className="progress-fill" style={{ width: pct + '%', background: accent }} />
              </div>
            </div>
            <div className="entity-card-foot">
              <Badge status={p.status} />
              <span>
                {p.startDate || p.dueDate ? `${p.startDate || '未设'} → ${p.dueDate || '未设'}` : '未排期'}
              </span>
              <span className="row" style={{ gap: 8 }}>
                {msCount > 0 && (
                  <span>
                    <Flag size={12} style={{ verticalAlign: '-1px', marginRight: 2 }} />
                    {msCount}
                  </span>
                )}
                {!!p.attachments?.length && (
                  <span>
                    <Paperclip size={12} style={{ verticalAlign: '-1px', marginRight: 2 }} />
                    {p.attachments.length}
                  </span>
                )}
              </span>
            </div>
          </article>
        )
      })}
      {children}
    </div>
  )
}

export function ProjectBoardView({ items, tasks, categories }) {
  const { open, openMenu, act, edit } = useStack()
  const [groupBy, setGroupBy] = useState('category') // 'category' | 'status'
  const [dragId, setDragId] = useState(null)
  const [overKey, setOverKey] = useState(null)

  const columns = useMemo(() => {
    if (groupBy === 'status') {
      return [
        {
          key: 'active',
          title: '进行中',
          color: TASK_VISUAL_STATES.active.accent,
          items: items.filter((p) => p.status === 'active'),
        },
        {
          key: 'completed',
          title: '已结束',
          color: TASK_VISUAL_STATES.completed.accent,
          items: items.filter((p) => p.status === 'completed'),
        },
        {
          key: 'cancelled',
          title: '已取消',
          color: TASK_VISUAL_STATES.cancelled.accent,
          items: items.filter((p) => p.status === 'cancelled'),
        },
      ]
    }
    const { flat } = buildCategoryTree(categories)
    const activeCats = flat.filter((c) => !c.archived || items.some((p) => p.categoryId === c.id))
    return [
      ...activeCats.map((c) => ({
        key: c.id,
        title: c.path,
        color: c.color,
        archived: c.archived,
        category: c,
        items: items.filter((p) => p.categoryId === c.id),
      })),
      {
        key: '__none__',
        title: '未分类',
        color: '#94a3b8',
        items: items.filter((p) => !p.categoryId),
      },
    ]
  }, [groupBy, items, categories])

  function moveProject(p, targetKey) {
    if (groupBy === 'status') {
      if (p.status === targetKey) return
      act(p, 'update', { status: targetKey })
    } else {
      const nextCat = targetKey === '__none__' ? null : targetKey
      if ((p.categoryId || null) === nextCat) return
      act(p, 'update', { categoryId: nextCat })
    }
  }

  return (
    <div data-view="project-board">
      <div className="view-subbar">
        <span className="meta">看板分组：</span>
        <button
          type="button"
          className={'cat-chip-btn' + (groupBy === 'category' ? ' active' : '')}
          onClick={() => setGroupBy('category')}
        >
          按分类
        </button>
        <button
          type="button"
          className={'cat-chip-btn' + (groupBy === 'status' ? ' active' : '')}
          onClick={() => setGroupBy('status')}
        >
          按状态
        </button>
        <button type="button" className="link" onClick={() => edit({ special: 'projectCategories' })}>
          管理项目分类
        </button>
      </div>
      <div className="kanban-board">
        {columns.map((col) => (
          <section
            key={col.key}
            className={'kanban-col' + (overKey === col.key ? ' is-over' : '')}
            onDragOver={(e) => {
              e.preventDefault()
              setOverKey(col.key)
            }}
            onDragLeave={() => setOverKey(null)}
            onDrop={(e) => {
              e.preventDefault()
              setOverKey(null)
              const id = e.dataTransfer.getData('text/plain') || dragId
              const proj = items.find((p) => p.id === id)
              if (proj) moveProject(proj, col.key)
              setDragId(null)
            }}
          >
            <div
              className="kanban-col-head"
              onContextMenu={(e) => col.category && openMenu(e, 'projectCategory', col.category)}
            >
              <span className="kanban-col-title">
                {col.category ? <FolderMark color={col.color}/> : <span className="cat-dot" style={{ background: col.color }} />}
                <span className="truncate" title={col.title}>{col.title}</span>
                <span className="count">{col.items.length}</span>
              </span>
              {!col.archived && (
                <button
                  type="button"
                  className="icon"
                  title={'在「' + col.title + '」下新建项目'}
                  aria-label={'在 ' + col.title + ' 下新建项目'}
                  onClick={() =>
                    edit({
                      kind: 'project',
                      ...(groupBy === 'category'
                        ? { categoryId: col.key === '__none__' ? null : col.key }
                        : { status: col.key }),
                    })
                  }
                >
                  <Plus size={14} />
                </button>
              )}
            </div>
            <div className="kanban-cards">
              {col.items.map((p) => {
                const related = tasks.filter((t) => t.projectId === p.id)
                const done = related.filter((t) => t.status === 'completed').length
                return (
                  <article
                    key={p.id}
                    className="kanban-card"
                    draggable
                    onContextMenu={(e) => openMenu(e, 'project', p)}
                    onDragStart={(e) => {
                      setDragId(p.id)
                      e.dataTransfer.setData('text/plain', p.id)
                    }}
                    onDragEnd={() => {
                      setDragId(null)
                      setOverKey(null)
                    }}
                  >
                    <div className="project-board-heading">
                      <ProjectPinMark project={p} />
                      <button type="button" className="entity-card-title" onClick={() => open(p.id)}>
                        {p.title}
                      </button>
                      <ProjectMenuButton project={p} />
                    </div>
                    {(p.goal || p.description) && <p className="entity-card-desc">{p.goal || p.description}</p>}
                    <div className="line meta">
                      <span>待办 {done}/{related.length}</span>
                      <select
                        className="kanban-move-select"
                        aria-label={'移动项目 ' + p.title}
                        value={col.key}
                        onChange={(e) => moveProject(p, e.target.value)}
                      >
                        {columns
                          .filter((c) => !c.archived || c.key === col.key)
                          .map((c) => (
                            <option key={c.key} value={c.key}>
                              → {c.title}
                            </option>
                          ))}
                      </select>
                    </div>
                  </article>
                )
              })}
              {!col.items.length && <div className="meta" style={{ padding: '6px 2px' }}>拖拽项目到此处</div>}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

const projectColumns = [
  ['title', '项目名称'],
  ['category', '分类'],
  ['status', '状态'],
  ['startDate', '开始日期'],
  ['dueDate', '截止日期'],
  ['progress', '待办进度'],
]

export function ProjectTableView({ items, tasks, categories }) {
  const { open, openMenu, act, projectOrder, setProjectSort } = useStack()
  const scroller = useRef(null)
  if (!items.length) return <Empty>没有符合条件的项目。</Empty>
  const activeCats = buildCategoryTree(categories).flat.filter((c) => !c.archived)
  const { sort } = projectOrder
  return (
    <div
      className="data-table-wrap"
      data-view="project-table"
      data-scroll-pane="table"
      ref={scroller}
      tabIndex={0}
    >
      <table className="data-table" aria-label="项目明细" onFocus={revealTableControl}>
        <thead>
          <tr>
            {projectColumns.map(([key, title]) => {
              const active = sort.key === key
              const ascending = sort.dir === 'asc'
              const Sort = active ? (ascending ? ArrowUp : ArrowDown) : ArrowUpDown
              const dir = active ? (ascending ? 'desc' : 'asc') : defaultProjectDirection(key)
              return (
                <th key={key} scope="col" aria-sort={active ? (ascending ? 'ascending' : 'descending') : undefined}>
                  <button
                    type="button"
                    title={'按' + title + (dir === 'asc' ? '升序' : '降序') + '排列'}
                    onClick={() => {
                      scroller.current.scrollTop = 0
                      setProjectSort({ key, dir })
                    }}
                  >
                    {title}
                    <Sort size={13} aria-hidden="true" />
                  </button>
                </th>
              )
            })}
            <th scope="col" aria-label="项目操作" />
          </tr>
        </thead>
        <tbody>
          {items.map((p) => {
            const related = tasks.filter((t) => t.projectId === p.id)
            const done = related.filter((t) => t.status === 'completed').length
            return (
              <tr key={p.id} onContextMenu={(e) => openMenu(e, 'project', p)}>
                <td>
                  <button type="button" className="entity-card-title" onClick={() => open(p.id)}>
                    <ProjectPinMark project={p} />
                    {p.title}
                  </button>
                </td>
                <td>
                  <select
                    className="table-inline-select"
                    aria-label={'设置项目分类 ' + p.title}
                    value={p.categoryId || ''}
                    onChange={(e) => act(p, 'update', { categoryId: e.target.value || null })}
                  >
                    <option value="">未分类</option>
                    {p.categoryId && p.categoryArchived && (
                      <option value={p.categoryId}>{p.categoryName}（已停用）</option>
                    )}
                    {activeCats.map((c) => (
                      <option key={c.id} value={c.id}>
                        {indentedLabel(c)}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <select
                    className="table-inline-select"
                    aria-label={'设置项目状态 ' + p.title}
                    value={p.status}
                    onChange={(e) => act(p, 'update', { status: e.target.value })}
                  >
                    <option value="active">进行中</option>
                    <option value="completed">已完成</option>
                    <option value="cancelled">已取消</option>
                  </select>
                </td>
                <td className="meta">{p.startDate || '—'}</td>
                <td className="meta">{p.dueDate || '—'}</td>
                <td className="meta">
                  {done} / {related.length}
                </td>
                <td>
                  <ProjectMenuButton project={p} />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

// ==================== SHARED GANTT & CALENDAR VIEWS ====================

export function CollectionGantt({ memory, mode, items, tasks, projects, today }) {
  const { open, openMenu, edit } = useStack()
  const [zoom, setZoom] = useVisitState(memory, 'zoom', 'month') // 'week' | 'month' | 'quarter'
  const [anchor, setAnchor] = useVisitState(memory, 'anchor', today)
  const chart=useRef(null)
  const periodGroup=React.useId()

  const cfg = {
    week: { days: 28, px: 38, stepDays: 1, backDays: 5, label: '周' },
    month: { days: 90, px: 16, stepDays: 7, backDays: 14, label: '月' },
    quarter: { days: 180, px: 9, stepDays: 15, backDays: 20, label: '季' },
  }[zoom]

  const winStart = addDays(anchor, -cfg.backDays)
  const winEnd = addDays(winStart, cfg.days - 1)
  const totalWidth = cfg.days * cfg.px
  const todayOffset = daysBetween(winStart, today) * cfg.px

  const ticks = useMemo(() => {
    const out = []
    for (let d = 0; d < cfg.days; d += cfg.stepDays) {
      const iso = addDays(winStart, d)
      out.push({
        iso,
        left: d * cfg.px,
        label: zoom === 'week' ? (iso.endsWith('-01') ? Number(iso.slice(5,7))+'月' : Number(iso.slice(8))) : iso.slice(5),
      })
    }
    return out
  }, [winStart, cfg.days, cfg.stepDays, cfg.px, zoom])

  const { rows, unscheduled } = useMemo(() => {
    const scheduled = []
    const unsched = []
    if (mode === 'projects') {
      for (const p of items) {
        const rel = tasks.filter((t) => t.projectId === p.id)
        const span = projectSpan(p, rel)
        if (!span) {
          unsched.push(p)
          continue
        }
        const done = rel.filter((t) => t.status === 'completed').length
        const pct = rel.length ? Math.round((done / rel.length) * 100) : p.status === 'completed' ? 100 : 0
        scheduled.push({
          id: p.id,
          title: p.title,
          group: p.categoryPath || p.categoryName || '未分类',
          span,
          color: p.categoryColor || colorFor(p.id),
          pct,
          overdue: p.status === 'active' && p.dueDate && p.dueDate < today,
          record: p,
        })
      }
    } else {
      const projById = new Map(projects.map((p) => [p.id, p]))
      for (const t of items) {
        const span = taskSpan(t)
        if (!span) {
          unsched.push(t)
          continue
        }
        const proj = t.projectId ? projById.get(t.projectId) : null
        const st = taskStatus(t, today)
        const stMeta = TASK_VISUAL_STATES[st]
        scheduled.push({
          id: t.id,
          title: t.title,
          group: proj?.title || '无项目',
          span,
          color: stMeta.accent,
          visualState: st,
          pct: t.status === 'completed' ? 100 : 0,
          overdue: st === 'delayed',
          record: t,
        })
      }
    }
    // Group rows by group label
    const grouped = new Map()
    for (const r of scheduled) {
      if (!grouped.has(r.group)) grouped.set(r.group, [])
      grouped.get(r.group).push(r)
    }
    return { rows: [...grouped.entries()], unscheduled: unsched }
  }, [mode, items, tasks, projects, today])

  const shiftDays = zoom === 'week' ? 14 : zoom === 'month' ? 30 : 60
  function centerAnchor() {
    const pane=chart.current
    if(!pane)return
    const label=pane.querySelector('.gantt-sticky-col').offsetWidth
    pane.scrollLeft=Math.max(0,cfg.backDays*cfg.px-(pane.clientWidth-label)*.34)
  }
  useLayoutEffect(()=>{
    centerAnchor()
  },[anchor,zoom])

  return (
    <div className="gantt-shell" data-view={mode + '-gantt'} data-scheduled={rows.length > 0}>
      <div className="gantt-toolbar">
        <div className="row">
          <button
            type="button"
            className="outline"
            aria-label="上一段"
            onClick={() => setAnchor(addDays(anchor, -shiftDays))}
          >
            <ChevronLeft size={14} /> <span>上一段</span>
          </button>
          <button
            type="button"
            className="outline"
            aria-label="回到今天"
            onClick={() => {
              setAnchor(today)
              centerAnchor()
            }}
          >
            回到今天
          </button>
          <button
            type="button"
            className="outline"
            aria-label="下一段"
            onClick={() => setAnchor(addDays(anchor, shiftDays))}
          >
            <span>下一段</span> <ChevronRight size={14} />
          </button>
          <span className="meta">
            {winStart} ~ {winEnd}
          </span>
        </div>
        <div className="row period-choice" role="group" aria-label="甘特图视图">
          {Object.entries({ week: '周', month: '月', quarter: '季' }).map(([z, label]) => (
            <button
              key={z}
              type="button"
              className={'cat-chip-btn' + (zoom === z ? ' active' : '')}
              onClick={() => setZoom(z)}
              aria-pressed={zoom === z}
              aria-label={label + '视图'}
            >
              {zoom === z && <LiquidSelection group={periodGroup} />}
              {label}<span className="period-suffix">视图</span>
            </button>
          ))}
        </div>
      </div>

      <div className="gantt-scroll" data-scroll-pane="timeline" ref={chart} tabIndex={0} role="region" aria-label="甘特图时间轴">
        <div className="gantt-grid" style={{ width: 'calc('+totalWidth+'px + var(--gantt-label,220px))' }}>
          <div className="gantt-header">
            <div className="gantt-sticky-col">{mode === 'projects' ? '项目' : '待办'}</div>
            <div className="gantt-timeline-head" style={{ width: totalWidth }}>
              {ticks.map((tk) => (
                <div key={tk.iso} className="gantt-tick" style={{ left: tk.left }}>
                  {tk.label}
                </div>
              ))}
              {todayOffset >= 0 && todayOffset <= totalWidth && (
                <div className="gantt-today-line" style={{ left: todayOffset }} title={'今天 ' + today} />
              )}
            </div>
          </div>

          {rows.map(([groupName, groupRows]) => (
            <React.Fragment key={groupName}>
              <div className="gantt-group-row">
                <div className="gantt-sticky-col">
                  <span className="truncate" title={groupName}>
                    {groupName}
                  </span>
                  <span>（{groupRows.length}）</span>
                </div>
                <div style={{ width: totalWidth, position: 'relative' }}>
                  {todayOffset >= 0 && todayOffset <= totalWidth && (
                    <div className="gantt-today-line" style={{ left: todayOffset }} />
                  )}
                </div>
              </div>
              {groupRows.map((row) => {
                const startIdx = daysBetween(winStart, row.span.start)
                const endIdx = daysBetween(winStart, row.span.end)
                const visible = endIdx >= 0 && startIdx < cfg.days
                const clampedStart = Math.max(0, startIdx)
                const clampedEnd = Math.min(cfg.days - 1, endIdx)
                const left = clampedStart * cfg.px
                const width = Math.max(cfg.px, (clampedEnd - clampedStart + 1) * cfg.px)
                return (
                  <div
                    key={row.id}
                    className="gantt-row"
                    onContextMenu={(e) => openMenu(e, mode === 'projects' ? 'project' : 'task', row.record)}
                  >
                    <div className="gantt-sticky-col">
                      {mode === 'projects' && <ProjectPinMark project={row.record} />}
                      <button
                        type="button"
                        className="gantt-row-label"
                        title={row.title}
                        onClick={() => open(row.id)}
                      >
                        {row.title}
                      </button>
                    </div>
                    <div className="gantt-track" style={{ width: totalWidth }}>
                      {todayOffset >= 0 && todayOffset <= totalWidth && (
                        <div className="gantt-today-line" style={{ left: todayOffset }} />
                      )}
                      {visible && (
                        <button
                          type="button"
                          className={
                            'gantt-bar' +
                            (row.visualState ? ' is-task-state state-' + row.visualState : '') +
                            (row.overdue ? ' overdue' : '')
                          }
                          style={{ left, width, '--bar-ink':row.color }}
                          title={`${row.title}\n${row.span.start} → ${row.span.end}${row.visualState ? ` · ${taskStatusText(row.record, today)}` : ''}${row.pct ? `（完成 ${row.pct}%）` : ''}`}
                          onClick={() => open(row.id)}
                        >
                          {row.pct > 0 && !row.visualState && (
                            <div className="gantt-bar-progress" style={{ width: row.pct + '%' }} />
                          )}
                          <span>{row.title}</span>
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </React.Fragment>
          ))}
          {!rows.length && (
            <div style={{ padding: 24 }}>
              <Empty>当前筛选条件下没有带日期排期的记录。</Empty>
            </div>
          )}
        </div>
      </div>

      {unscheduled.length > 0 && (
        <div className="gantt-unscheduled">
          <span className="meta">
            未排期（{unscheduled.length}）{mode !== 'tasks' && '，点击可直接补充日期'}
          </span>
          <div className="gantt-unscheduled-chips" data-scroll-pane="unscheduled">
            {(mode === 'tasks' ? unscheduled : unscheduled.slice(0, 18)).map((r) => (
              <button
                key={r.id}
                type="button"
                className="cat-chip-btn"
                title={mode === 'tasks' ? r.title + ' · ' + taskStatusText(r, today) : r.title}
                onClick={() => edit(r)}
                onContextMenu={(e) => openMenu(e, mode === 'projects' ? 'project' : 'task', r)}
              >
                {mode === 'projects' && <ProjectPinMark project={r} />}
                {r.title}
              </button>
            ))}
            {mode !== 'tasks' && unscheduled.length > 18 && <span className="meta">另有 {unscheduled.length - 18} 项…</span>}
          </div>
        </div>
      )}
    </div>
  )
}

export function CollectionCalendar({
  memory,
  items,
  milestones,
  today,
  holidays,
  categoryId,
}) {
  const [calMode, setCalMode] = useVisitState(memory, 'calMode', 'month')
  const [cursor, setCursor] = useVisitState(memory, 'cursor', today)
  const group = React.useId()
  const dt = DateTime.fromISO(cursor, { zone: 'Asia/Shanghai' })
  const step = (dir) => setCursor(dt.plus({ [calMode]: dir }).toISODate())
  function toDay(date) {
    setCursor(date)
    setCalMode('day')
  }
  const calendar = {
    memory,
    items,
    today,
    holidays,
    date: cursor,
    view: calMode,
    onChange: setCursor,
    onDay: toDay,
  }
  return (
    <div className="mini-cal-shell" data-view="projects-calendar" data-period={calMode}>
      <div className="mini-cal-head">
        <div className="row">
          <button type="button" className="outline" aria-label="上一周期" onClick={() => step(-1)}>
            <ChevronLeft size={15} />
          </button>
          <strong>
            {calMode === 'week'
              ? dt.weekYear + ' 年 · 第 ' + dt.weekNumber + ' 周'
              : dt.toFormat(calMode === 'day' ? 'yyyy 年 M 月 d 日' : 'yyyy 年 M 月')}
          </strong>
          <button type="button" className="outline" aria-label="下一周期" onClick={() => step(1)}>
            <ChevronRight size={15} />
          </button>
          <button type="button" className="outline" onClick={() => setCursor(today)}>
            今天
          </button>
        </div>
        <div className="row period-choice" role="group" aria-label="日历视图">
          {Object.entries({ month: '月', week: '周', day: '日' }).map(([type, label]) => (
            <button
              key={type}
              type="button"
              aria-pressed={type === calMode}
              aria-label={label + '视图'}
              className={'cat-chip-btn' + (type === calMode ? ' active' : '')}
              onClick={() => setCalMode(type)}
            >
              {type === calMode && <LiquidSelection group={group} />}
              {label}
              <span className="period-suffix">视图</span>
            </button>
          ))}
        </div>
      </div>
      <ProjectCalendar {...calendar} milestones={milestones} categoryId={categoryId} />
    </div>
  )
}

function ProjectCalendar({
  memory,
  items,
  milestones = [],
  today,
  holidays,
  date,
  view,
  categoryId,
  onChange,
  onDay,
}) {
  const { open, openMenu, edit } = useStack()
  const byDate = useMemo(() => {
    const map = new Map()
    const push = (iso, entry) => {
      if (!iso) return
      if (!map.has(iso)) map.set(iso, [])
      map.get(iso).push(entry)
    }
    const projMap = new Map(items.map((p) => [p.id, p]))
    for (const p of items) {
      const col = p.categoryColor || colorFor(p.id)
      if (p.startDate)
        push(p.startDate, {
          id: p.id,
          title: '开始 · ' + p.title,
          color: col,
          done: p.status === 'completed',
          menuType: 'project',
          record: p,
        })
      if (p.dueDate)
        push(p.dueDate, {
          id: p.id,
          title: '截止 · ' + p.title,
          color: col,
          done: p.status === 'completed',
          menuType: 'project',
          record: p,
        })
    }
    for (const m of milestones) {
      if (!m.dueDate || !projMap.has(m.projectId)) continue
      const p = projMap.get(m.projectId)
      push(m.dueDate, {
        id: p.id,
        title: '⚑ ' + m.title,
        color: p.categoryColor || colorFor(p.id),
        done: m.status === 'completed',
        menuType: 'milestone',
        record: m,
      })
    }
    return map
  }, [items, milestones])
  function create(iso) {
    edit({ kind: 'project', categoryId, dueDate: iso })
  }
  function projectDay(iso) {
    const evs = byDate.get(iso) || []
    const ongoing = items.filter((p) => p.startDate < iso && p.dueDate > iso && p.status === 'active')
    return (
      <section className="project-day">
        <header>
          <h3>
            项目节点 <small>{evs.length}</small>
          </h3>
          <button className="outline" onClick={() => create(iso)}>
            <Plus size={15} />
            新建项目
          </button>
        </header>
        {evs.map((event, index) => (
          <button
            className="project-day-entry"
            key={event.id + '-' + index}
            onContextMenu={(e) => openMenu(e, event.menuType, event.record)}
            onClick={() => open(event.id)}
          >
            {event.menuType === 'milestone' ? <Flag size={17} /> : <FolderMark color={event.color} />}
            <span>{event.title}</span>
            {event.menuType === 'project' && <ProjectPinMark project={event.record} />}
            <Badge status={event.record.status} />
            <ChevronRight size={15} />
          </button>
        ))}
        {!evs.length && <p className="meta">当天没有开始或到期的项目和里程碑。</p>}
        {ongoing.length > 0 && (
          <>
            <h3>
              进行中 <small>{ongoing.length}</small>
            </h3>
            {ongoing.map((p) => (
              <button
                className="project-day-entry"
                key={p.id}
                onClick={() => open(p.id)}
                onContextMenu={(e) => openMenu(e, 'project', p)}
              >
                <FolderMark color={p.categoryColor} />
                <span>{p.title}</span>
                <ProjectPinMark project={p} />
                <small>{p.dueDate} 截止</small>
                <ChevronRight size={15} />
              </button>
            ))}
          </>
        )}
      </section>
    )
  }
  const eventsFor = (iso) => byDate.get(iso) || []
  return view === 'day' ? (
    <CalendarDay
      inline
      memory={memory}
      date={date}
      today={today}
      onChange={onChange}
      eventsFor={eventsFor}
      renderDay={projectDay}
    />
  ) : (
    <CalendarGrid
      inline
      date={date}
      view={view}
      today={today}
      holidays={holidays}
      eventsFor={eventsFor}
      onDay={onDay}
      eventProps={(ev) =>
        ev.menuType === 'project' && ev.record.pinned
          ? { 'data-project-pinned': true, 'aria-label': '已置顶，' + ev.title }
          : undefined
      }
      onCreate={create}
      onOpen={(ev) => open(ev.id)}
      onContextMenu={(e, ev) => openMenu(e, ev.menuType, ev.record)}
    />
  )
}

// ==================== TASKS MULTI-VIEWS ====================

function TaskCheck({ task, label }) {
  const { act } = useStack()
  const done = task.status === 'completed'
  const cancelled = task.status === 'cancelled'
  const closed = done || cancelled
  return (
    <button
      type="button"
      className={'mini-check' + (done ? ' done' : cancelled ? ' cancelled' : '')}
      aria-label={label || (closed ? '恢复待办 ' : '完成待办 ') + task.title}
      title={closed ? '重新开启' : '完成待办'}
      onClick={() => (closed ? act(task, 'update', { status: 'active' }) : act(task, 'complete'))}
    >
      {done && <Check size={13} strokeWidth={3} />}
      {cancelled && <X size={13} strokeWidth={2.6} />}
    </button>
  )
}

export function TaskCardsView({ items, projects, today }) {
  const { open, openMenu } = useStack()
  const projById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects])
  if (!items.length) return <Empty>这里还没有符合条件的待办。</Empty>
  return (
    <div className="cards-grid" data-view="task-cards">
      {items.map((t) => {
        const proj = t.projectId ? projById.get(t.projectId) : null
        const st = taskStatus(t, today)
        const stMeta = TASK_VISUAL_STATES[st]
        const done = t.status === 'completed'
        const cancelled = t.status === 'cancelled'
        return (
          <article key={t.id} className={'entity-card state-' + st} onContextMenu={(e) => openMenu(e, 'task', t)}>
            <span className="entity-card-accent" style={{ background: stMeta.accent }} />
            <div className="task-card-head">
              <TaskCheck task={t} />
              <button
                type="button"
                className={'entity-card-title' + (done || cancelled ? ' done' : '')}
                onClick={() => open(t.id)}
              >
                {t.title}
              </button>
              <TaskStatusBadge task={t} today={today} />
            </div>
            {t.description && <p className="entity-card-desc">{t.description}</p>}
            <div className="row wrap" style={{ gap: 5 }}>
              {proj && (
                <span className="tag-mini">
                  <Dot id={proj.id} /> {proj.title}
                </span>
              )}
              {t.priority && <span className={'tag-mini ' + t.priority}>{labels[t.priority]}优先级</span>}
              {(t.tags || []).slice(0, 3).map((tag) => (
                <span key={tag} className="tag-mini">
                  #{tag}
                </span>
              ))}
            </div>
            <div className="entity-card-foot">
              <span>
                {t.planDate && '计划 ' + shortDate(t.planDate, today)} {t.planTime}
                {t.planDate && t.dueDate && ' · '}
                {t.dueDate && '截止 ' + shortDate(t.dueDate, today)}
                {!t.planDate && !t.dueDate && '无排期'}
              </span>
              <span className="row" style={{ gap: 6 }}>
                {t.subtaskTotal > 0 && <span>子步骤 {t.subtaskDone}/{t.subtaskTotal}</span>}
                {displayReminder(t) && <Bell size={12} />}
              </span>
            </div>
          </article>
        )
      })}
    </div>
  )
}

function boardTime(task, today) {
  const state = taskStatus(task, today)
  if (state === 'completed' || state === 'cancelled' || state === 'delayed') return state
  const dates = [task.planDate, task.dueDate, task.remindAt?.slice(0, 10)].filter(Boolean)
  if (dates.includes(today)) return 'today'
  if (dates.some((date) => date > today)) return 'upcoming'
  return dates.length ? 'past' : 'unplanned'
}

export function TaskBoardView({ memory, projectId, items, projects, today }) {
  const { open, openMenu, act, edit } = useStack()
  const [groupBy, setGroupBy] = useVisitState(memory, 'groupBy', 'status') // 'status' | 'priority' | 'project' | 'time'
  const [dragId, setDragId] = useState(null)
  const [overKey, setOverKey] = useState(null)
  const plans = useMemo(() => ({ today, upcoming: addDays(today, 1), unplanned: null }), [today])
  const dragged = dragId && items.find((t) => t.id === dragId)

  function canSchedule(task, target) {
    // Moving a card only changes the plan. Preserve deadlines and reminders.
    return Object.hasOwn(plans, target) && boardTime({ ...task, planDate: plans[target] }, today) === target
  }

  const columns = useMemo(() => {
    if (groupBy === 'priority') {
      return [
        { key: 'high', title: '高优先级', color: TASK_VISUAL_STATES.overdue.accent, items: items.filter((t) => t.priority === 'high') },
        { key: 'medium', title: '中优先级', color: TASK_VISUAL_STATES.today.accent, items: items.filter((t) => t.priority === 'medium') },
        { key: 'low', title: '低优先级', color: TASK_VISUAL_STATES.completed.accent, items: items.filter((t) => t.priority === 'low') },
        { key: '__none__', title: '无优先级', color: TASK_VISUAL_STATES.cancelled.accent, items: items.filter((t) => !t.priority) },
      ]
    }
    if (groupBy === 'project') {
      return [
        ...projects.map((p) => ({
          key: p.id,
          title: p.title,
          color: p.categoryColor || colorFor(p.id),
          items: items.filter((t) => t.projectId === p.id),
        })),
        { key: '__none__', title: '无项目', color: TASK_VISUAL_STATES.cancelled.accent, items: items.filter((t) => !t.projectId) },
      ].filter((c) => c.items.length > 0 || c.key === '__none__' || projects.length <= 6)
    }
    if (groupBy === 'time') {
      const groups = new Map()
      for (const task of items) {
        const key = boardTime(task, today)
        if (!groups.has(key)) groups.set(key, [])
        groups.get(key).push(task)
      }
      return [
        { key: 'delayed', title: labels.delayed, color: TASK_VISUAL_STATES.delayed.accent, automatic: true },
        { key: 'today', title: '今天', color: TASK_VISUAL_STATES.today.accent },
        { key: 'upcoming', title: '即将到来', color: TASK_VISUAL_STATES.inProgress.accent },
        { key: 'unplanned', title: '无计划', color: TASK_VISUAL_STATES.notStarted.accent },
        { key: 'past', title: '提醒已过', color: TASK_VISUAL_STATES.today.accent, automatic: true },
        { key: 'completed', title: labels.completed, color: TASK_VISUAL_STATES.completed.accent, automatic: true },
        { key: 'cancelled', title: labels.cancelled, color: TASK_VISUAL_STATES.cancelled.accent, automatic: true },
      ]
        .filter((col) => !col.automatic || groups.has(col.key) || col.key === 'delayed')
        .map((col) => ({ ...col, items: groups.get(col.key) || [] }))
    }
    return TASK_STATE_ORDER.map((key) => ({
      key,
      title: labels[key],
      color: TASK_VISUAL_STATES[key].accent,
      automatic: key === 'delayed',
      items: items.filter((t) => taskStatus(t, today) === key),
    }))
  }, [groupBy, items, projects, today])

  function moveTask(t, targetKey) {
    if (groupBy === 'status') {
      changeTaskStatus(act, t, targetKey)
    } else if (groupBy === 'priority') {
      const next = targetKey === '__none__' ? null : targetKey
      if ((t.priority || null) === next) return
      act(t, 'update', { priority: next })
    } else if (groupBy === 'project') {
      const next = targetKey === '__none__' ? null : targetKey
      if ((t.projectId || null) === next) return
      act(t, 'update', { projectId: next })
    } else if (groupBy === 'time') {
      if (canSchedule(t, targetKey) && plans[targetKey] !== t.planDate)
        act(t, 'update', { planDate: plans[targetKey] })
    }
  }

  return (
    <div data-view="task-board">
      <div className="view-subbar">
        <span className="meta">看板分组：</span>
        {[
          ['status', '按状态'],
          ['priority', '按优先级'],
          ['project', '按项目'],
          ['time', '按时间'],
        ].map(([k, label]) => (
          <button
            key={k}
            type="button"
            aria-pressed={groupBy === k}
            className={'cat-chip-btn' + (groupBy === k ? ' active' : '')}
            onClick={() => setGroupBy(k)}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="kanban-board" data-scroll-pane="board" key={groupBy} tabIndex={0} aria-label="看板分组" role="region">
        {columns.map((col) => (
          <section
            key={col.key}
            className={'kanban-col' + (overKey === col.key ? ' is-over' : '')}
            onDragOver={(e) => {
              if (col.automatic) return
              if (groupBy === 'time' && dragged && !canSchedule(dragged, col.key)) return
              e.preventDefault()
              setOverKey(col.key)
            }}
            onDragLeave={() => setOverKey(null)}
            onDrop={(e) => {
              e.preventDefault()
              setOverKey(null)
              const id = e.dataTransfer.getData('text/plain') || dragId
              const task = items.find((t) => t.id === id)
              if (task && !col.automatic) moveTask(task, col.key)
              setDragId(null)
            }}
          >
            <div
              className="kanban-col-head"
              onContextMenu={(e) => col.category && openMenu(e, 'projectCategory', col.category)}
            >
              <span className="kanban-col-title">
                <span className="cat-dot" style={{ background: col.color }} />
                <span className="truncate" title={col.title}>
                  {col.title}
                </span>
                <span className="count">{col.items.length}</span>
              </span>
              {col.key === 'delayed' && (
                <small className="meta" title="超过计划日或截止日自动归入，修改进度会保留延误状态">自动判定</small>
              )}
              {!col.automatic && (
                <button
                  type="button"
                  className="icon"
                  title={'在「' + col.title + '」下新建待办'}
                  aria-label={'在 ' + col.title + ' 下新建待办'}
                  onClick={() =>
                    edit({
                      kind: 'task',
                      ...(groupBy === 'status' ? taskStatusFields(col.key) : {}),
                      ...(groupBy === 'priority' && col.key !== '__none__' ? { priority: col.key } : {}),
                      projectId: groupBy === 'project' ? (col.key === '__none__' ? null : col.key) : projectId,
                      ...(groupBy === 'time' ? { planDate: plans[col.key] } : {}),
                    })
                  }
                >
                  <Plus size={14} />
                </button>
              )}
            </div>
            <div className="kanban-cards" data-scroll-pane={col.key} role="region" tabIndex={0} aria-label={col.title + '待办'}>
              {col.items.map((t) => {
                const st = taskStatus(t, today)
                const doneOrCancel = t.status === 'completed' || t.status === 'cancelled'
                const canMove = groupBy !== 'time' || (!doneOrCancel && !(t.dueDate && t.dueDate < today))
                const date = st === 'delayed' ? taskDelayDate(t) : t.dueDate || t.planDate
                return (
                  <article
                    key={t.id}
                    className={'kanban-card state-' + st}
                    draggable={canMove}
                    onContextMenu={(e) => openMenu(e, 'task', t)}
                    onDragStart={(e) => {
                      setDragId(t.id)
                      e.dataTransfer.setData('text/plain', t.id)
                    }}
                    onDragEnd={() => {
                      setDragId(null)
                      setOverKey(null)
                    }}
                  >
                    <button
                      type="button"
                      className={'entity-card-title' + (doneOrCancel ? ' done' : '')}
                      onClick={() => open(t.id)}
                    >
                      {t.title}
                    </button>
                    <div className="line meta">
                      <span className="row" style={{ gap: 5 }}>
                        <TaskStatusBadge task={t} today={today} />
                        <span>
                          {date ? (date === t.dueDate ? '截止 ' : '计划 ') + shortDate(date, today) : '无排期'}
                        </span>
                      </span>
                      {canMove && (
                        <select
                          className="kanban-move-select"
                          aria-label={'移动待办 ' + t.title}
                          value={groupBy === 'status' ? taskStatus(t) : col.key}
                          onChange={(e) => moveTask(t, e.target.value)}
                        >
                          {columns
                            .filter((c) => !c.automatic || (groupBy === 'time' && c.key === col.key))
                            .map((c) => (
                              <option
                                key={c.key}
                                value={c.key}
                                disabled={c.automatic || (groupBy === 'time' && c.key !== col.key && !canSchedule(t, c.key))}
                              >
                                → {c.title}
                              </option>
                            ))}
                        </select>
                      )}
                    </div>
                  </article>
                )
              })}
              {!col.items.length && <div className="meta" style={{ padding: '6px 2px' }}>暂无待办</div>}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}

function TableDate({ value, today, late }) {
  if (!value) return <span className="table-unset">—</span>
  return (
    <time dateTime={value} title={value} className={late ? 'is-late' : value === today ? 'is-today' : ''}>
      {value.slice(0, 4) === today.slice(0, 4) ? shortDate(value, today) : value.replaceAll('-', '/')}
    </time>
  )
}

function TableTask({ task, open }) {
  const files = (task.attachments?.length || 0) + (task.noteAttachmentCount || 0)
  const tags = task.tags || []
  const reminder = displayReminder(task)
  const details = task.subtaskTotal || task.noteCount || files || reminder || tags.length
  return (
    <div className="table-task">
      <TaskCheck task={task} label={'切换完成 ' + task.title} />
      <button type="button" className="table-task-link" onClick={() => open(task.id)} title={task.title}>
        <span className="task-title">{task.title}</span>
        {!!details && (
          <span className="table-task-meta">
            {task.subtaskTotal > 0 && (
              <span title="子步骤进度">
                <ListChecks size={13} />
                {task.subtaskDone}/{task.subtaskTotal}
              </span>
            )}
            {task.noteCount > 0 && (
              <span title="进展记录">
                <MessageSquareText size={12} />
                {task.noteCount}
              </span>
            )}
            {files > 0 && (
              <span title="附件">
                <Paperclip size={12} />
                {files}
              </span>
            )}
            {reminder && (
              <span title={reminder.time.replace('T', ' ') + ' · ' + reminder.label}>
                <Bell size={12} />
                {reminder.time.slice(11, 16)}
              </span>
            )}
            {tags.slice(0, 2).map((tag) => (
              <span className="truncate" key={tag}>
                #{tag}
              </span>
            ))}
          </span>
        )}
      </button>
    </div>
  )
}

const taskColumns = ['title', 'projectId', 'priority', 'status', 'planDate', 'dueDate']

// Tab can leave a partially visible control under a sticky cell or just
// outside the scrollport. Keep the frozen title column in place.
function revealTableControl({ target }) {
  if (!target.matches(':focus-visible') || target.closest('th:first-child, td:first-child')) return
  target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
}

export function TaskTableView({ items, projects, today, sortSettings, onSortColumn }) {
  const { open, openMenu, act } = useStack()
  const scroller = useRef(null)
  const names = useMemo(() => new Map(projects.map((p) => [p.id, p.title])), [projects])
  const rules = sortSettings.rules.length ? sortSettings.rules : [{ key: 'planDate', dir: 'asc' }]

  function toggleSort(col, additive) {
    scroller.current.scrollTop = 0
    onSortColumn(col, additive)
  }

  if (!items.length) return <Empty>这里还没有符合条件的待办。</Empty>

  return (
    <div
      className="data-table-wrap"
      data-view="task-table"
      data-scroll-pane="table"
      tabIndex={0}
      ref={scroller}
    >
      <table className="data-table" aria-label="待办明细" onFocus={revealTableControl}>
        <colgroup>
          {taskColumns.map((id) => (
            <col key={id} className={'col-' + id} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {taskColumns.map((id) => {
              const field = SORT_FIELDS[id]
              const index = rules.findIndex((rule) => rule.key === id)
              const rule = rules[index]
              const ascending = rule?.dir === 'asc'
              const Sort = rule ? (ascending ? ArrowUp : ArrowDown) : ArrowUpDown
              const hint = rule ? `第 ${index + 1} 条排序条件，${field[rule.dir]}。` : ''
              return (
                <th
                  key={id}
                  scope="col"
                  aria-sort={index === 0 ? (ascending ? 'ascending' : 'descending') : undefined}
                  data-sort-level={rule ? index + 1 : undefined}
                >
                  <button
                    type="button"
                    title={hint + '点击按此列排序，按住 Shift 点击可追加条件或切换方向。'}
                    onClick={(e) => toggleSort(id, e.shiftKey)}
                  >
                    {field.label}
                    <span className="task-sort-indicator" aria-hidden="true">
                      <Sort size={13} />
                      {rule && rules.length > 1 && index + 1}
                    </span>
                  </button>
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {items.map((t) => {
            const st = taskStatus(t, today)
            return (
              <tr key={t.id} className={'state-' + st} onContextMenu={(e) => openMenu(e, 'task', t)}>
                <td>
                  <TableTask task={t} open={open} />
                </td>
                <td>
                  <label className="table-field table-project">
                    {t.projectId ? <Dot id={t.projectId} /> : <span className="dot unset" />}
                    <span className="table-project-name truncate" aria-hidden="true">
                      {names.get(t.projectId) || '无项目'}
                    </span>
                    <select
                      className="table-inline-select"
                      aria-label={'修改所属项目 ' + t.title}
                      title={names.get(t.projectId) || '无项目'}
                      value={t.projectId || ''}
                      onChange={(e) => act(t, 'update', { projectId: e.target.value || null })}
                    >
                      <option value="">无项目</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                    </select>
                  </label>
                </td>
                <td>
                  <label className={'table-field table-priority ' + (t.priority || 'unset')}>
                    {t.priority ? <Flag size={13} fill="currentColor" /> : <Minus size={13} />}
                    <select
                      className="table-inline-select"
                      aria-label={'修改优先级 ' + t.title}
                      value={t.priority || ''}
                      onChange={(e) => act(t, 'update', { priority: e.target.value || null })}
                    >
                      <option value="">无</option>
                      <option value="high">高</option>
                      <option value="medium">中</option>
                      <option value="low">低</option>
                    </select>
                  </label>
                </td>
                <td>
                  <label className="table-field table-status">
                    <TaskStatusBadge task={t} today={today} />
                    <select
                      className="table-inline-select"
                      aria-label={'修改待办状态 ' + t.title}
                      title={taskStatusText(t, today)}
                      value={taskStatus(t)}
                      onChange={(e) => changeTaskStatus(act, t, e.target.value)}
                    >
                      {editableTaskStates.map((key) => (
                        <option key={key} value={key}>
                          {labels[key]}
                        </option>
                      ))}
                    </select>
                  </label>
                </td>
                <td>
                  <TableDate value={t.planDate} today={today} late={st === 'delayed' && t.planDate < today} />
                  {t.planTime && <div>{t.planTime}</div>}
                </td>
                <td>
                  <TableDate value={t.dueDate} today={today} late={st === 'delayed' && t.dueDate < today} />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

export function TaskMatrixView({ projectId, items, today }) {
  const { open, openMenu, edit } = useStack()
  const urgentCutoff = addDays(today, 3)

  const isUrgent = (t) =>
    (t.dueDate && t.dueDate <= urgentCutoff) ||
    (t.planDate && t.planDate <= today) ||
    (t.remindAt && t.remindAt.slice(0, 10) <= today)
  const isImportant = (t) => t.priority === 'high'

  const quads = [
    {
      id: 'q1',
      title: 'Ⅰ 重要且紧急',
      hint: '高优先级 · 3天内到期或今日计划 · 立刻执行',
      items: items.filter((t) => isImportant(t) && isUrgent(t)),
      defaults: { priority: 'high', planDate: today },
    },
    {
      id: 'q2',
      title: 'Ⅱ 重要不紧急',
      hint: '高优先级 · 远期或待排期 · 重点推进',
      items: items.filter((t) => isImportant(t) && !isUrgent(t)),
      defaults: { priority: 'high' },
    },
    {
      id: 'q3',
      title: 'Ⅲ 紧急不重要',
      hint: '中/低/无优先级 · 临期或今日 · 快速处理',
      items: items.filter((t) => !isImportant(t) && isUrgent(t)),
      defaults: { priority: 'medium', planDate: today },
    },
    {
      id: 'q4',
      title: 'Ⅳ 不紧急不重要',
      hint: '其余待办 · 择机清理或延后',
      items: items.filter((t) => !isImportant(t) && !isUrgent(t)),
      defaults: { priority: 'low' },
    },
  ]

  return (
    <div className="matrix-grid" data-view="task-matrix">
      {quads.map((q) => (
        <section key={q.id} className={'matrix-quad ' + q.id}>
          <div className="matrix-quad-head">
            <div>
              <h3>
                {q.title} <span className="count">{q.items.length}</span>
              </h3>
              <small>{q.hint}</small>
            </div>
            <button
              type="button"
              className="icon"
              title={'在「' + q.title + '」新建待办'}
              aria-label={'在 ' + q.title + ' 新建待办'}
              onClick={() => edit({ kind: 'task', projectId, ...q.defaults })}
            >
              <Plus size={15} />
            </button>
          </div>
          <div
            className="matrix-items"
            data-scroll-pane={q.id}
            role="region"
            tabIndex={0}
            aria-label={q.title + '待办'}
          >
            {q.items.map((t) => {
              const st = taskStatus(t, today)
              const date = st === 'delayed' ? taskDelayDate(t) : t.dueDate
              return (
                <div
                  key={t.id}
                  className={'matrix-item state-' + st}
                  onContextMenu={(e) => openMenu(e, 'task', t)}
                >
                  <TaskCheck task={t} />
                  <button
                    type="button"
                    className="entity-card-title truncate"
                    style={{ flex: 1, fontSize: 13.5 }}
                    onClick={() => open(t.id)}
                  >
                    {t.title}
                  </button>
                  <TaskStatusBadge task={t} today={today} />
                  {date && (
                    <span
                      className={'tag-mini' + (st === 'delayed' ? ' overdue' : '')}
                      title={(date === t.dueDate ? '截止日期 ' : '计划日期 ') + date}
                    >
                      {shortDate(date, today)}
                    </span>
                  )}
                </div>
              )
            })}
            {!q.items.length && <div className="meta">当前象限暂无待办。</div>}
          </div>
        </section>
      ))}
    </div>
  )
}
