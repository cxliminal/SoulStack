import React, { useId, useState, useMemo } from 'react'
import {
  ArrowUpRight,
  CalendarDays,
  CheckCheck,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Flag,
  FolderTree,
  FolderPlus,
  Layers,
  ListTodo,
  Plus,
  Settings2,
  MoreHorizontal,
  Paperclip,
  Pin,
} from 'lucide-react'
import { Badge, colorFor, Empty, useStack } from './common'
import { LiquidSelection } from './liquid'
import { useVisitState } from './visit-state'

export function ProjectPinMark({ project }) {
  if (!project?.pinned) return null
  return <Pin size={14} role="img" aria-label="已置顶" className="project-pin-mark" fill="currentColor" />
}

export function ProjectMenuButton({ project, className = '' }) {
  const { openMenu } = useStack()
  return (
    <button
      type="button"
      className={'icon project-menu-button ' + className}
      aria-label={'更多操作 ' + project.title}
      aria-haspopup="menu"
      onClick={(e) => openMenu(e, 'project', project)}
    >
      <MoreHorizontal size={18} />
    </button>
  )
}

// Two independently lit leaves open a little on hover. Inherit the real folder color.
export function FolderMark({ color, opened = false }) {
  return (
    <span
      className="folder-mark"
      aria-hidden="true"
      style={{ '--folder': color || '#6288a8' }}
      data-open={opened}
    >
      <i />
      <i />
    </span>
  )
}

export function ProgressDial({ total, done, color, large = false }) {
  const completed = total ? Math.round((100 * done) / total) : 0
  return (
    <span
      className={'progress-dial' + (large ? ' big' : '')}
      style={{ '--dial': color }}
      role="img"
      aria-label={'已完成 ' + done + ' / ' + total + ' 项待办'}
    >
      <svg viewBox="0 0 42 42" fill="none">
        <circle cx="21" cy="21" r="18" stroke="currentColor" opacity=".14" />
        <circle
          cx="21"
          cy="21"
          r="18"
          stroke="var(--dial)"
          pathLength="100"
          strokeLinecap="round"
          strokeDasharray="100"
          strokeDashoffset={100 - completed}
          opacity={completed ? 1 : 0}
        />
      </svg>
      {large && (
        <strong>
          {total ? (
            <>
              {completed}
              <small>%</small>
            </>
          ) : (
            '—'
          )}
        </strong>
      )}
    </span>
  )
}

function Branch({ open, children, depth }) {
  return (
    <div className="directory-branch" data-open={open} data-compact={depth > 3} inert={!open}>
      <div className="cat-subfilter-bar">{children}</div>
    </div>
  )
}

// A category has its own selection and disclosure. Selecting a child is never
// required just to expand a group, and a collapsed group retains its selection.
export function ProjectDirectory({
  memory,
  hierarchy,
  projects,
  counts,
  selectedId,
  current,
  onCategory,
  onProject,
  outline,
  searching,
}) {
  const { edit, openMenu } = useStack()
  const group = useId()
  const [folded, setFolded] = useVisitState(memory, 'folded', {})
  const [mobileOpen, setMobileOpen] = useVisitState(memory, 'open', false)
  const { byId, tree } = hierarchy
  const direct = useMemo(() => {
    const rows = new Map()
    for (const p of projects) {
      const key = byId.has(p.categoryId) ? p.categoryId : 'none'
      if (!rows.has(key)) rows.set(key, [])
      rows.get(key).push(p)
    }
    return rows
  }, [byId, projects])
  const totals = useMemo(() => {
    const result = new Map()
    for (const [id, items] of direct) {
      for (const key of [...(byId.get(id)?.ancestorIds || []), id])
        result.set(key, (result.get(key) || 0) + items.length)
    }
    return result
  }, [byId, direct])
  const roots = tree.filter((c) => !c.archived || totals.get(c.id))
  if (direct.has('none')) roots.push({ id: 'none', name: '未分类', color: '#86a2ba', depth: 0, children: [] })
  const scope = byId.get(selectedId)
  const label = selectedId === 'none' ? '未分类' : scope?.name || '全部分类'
  const anyOpen = roots.some((c) => !folded[c.id] && (c.children.length || (outline && totals.has(c.id))))
  function select(id, item) {
    onCategory(id)
    onProject(item?.id)
    setFolded((prev) => ({ ...prev, [id]: false }))
    setMobileOpen(false)
  }
  function navigate(event) {
    if (event.altKey || event.metaKey || event.ctrlKey) return
    const first = event.target.closest('.directory-select,.directory-project')
    if (!first) return
    const list = Array.from(
      event.currentTarget.querySelectorAll('.directory-select,.directory-project'),
    ).filter((button) => !button.closest('[inert]'))
    const i = list.indexOf(first)
    const group = first.closest('.directory-node')
    const caret = first.parentElement.querySelector(':scope > .directory-caret')
    const parent = first.closest('.cat-subfilter-bar')?.parentElement.parentElement
    const vertical = { Home: 0, End: list.length - 1, ArrowUp: i - 1, ArrowDown: i + 1 }[event.key]
    if (vertical != null) {
      event.preventDefault()
      list[Math.max(0, Math.min(list.length - 1, vertical))]?.focus()
    } else if (event.key === 'ArrowRight' && group && first.matches('.directory-select')) {
      event.preventDefault()
      if (caret?.getAttribute('aria-expanded') === 'false') caret.click()
      else if (group.contains(list[i + 1])) list[i + 1].focus()
    } else if (event.key === 'ArrowLeft') {
      event.preventDefault()
      if (caret?.getAttribute('aria-expanded') === 'true') caret.click()
      else parent?.querySelector(':scope > .directory-row .directory-select')?.focus()
    }
  }
  function node(c) {
    const total = totals.get(c.id) || 0
    if (!total && (c.archived || searching)) return null
    const selected = selectedId === c.id && !current
    const children = c.children.filter(
      (child) => child.depth > c.depth && ((!child.archived && !searching) || totals.has(child.id)),
    )
    const leaves = outline ? direct.get(c.id) || [] : []
    const canExpand = children.length > 0 || leaves.length > 0
    const path = current ? byId.get(current.categoryId) : scope
    const inside = path?.ancestorIds?.includes(c.id) || (current && (current.categoryId || 'none') === c.id)
    const open = searching || !folded[c.id]
    return (
      <div className="cat-tree-group directory-node" key={c.id} data-root={c.depth === 0}>
        <div
          className="directory-row"
          data-trail={(inside && !open) || undefined}
          data-scope={!!current && selectedId === c.id}
        >
          {canExpand && !searching ? (
            <button
              className="directory-caret"
              aria-expanded={open}
              aria-label={(open ? '收起分支 ' : '展开分支 ') + c.name}
              onClick={() => setFolded((prev) => ({ ...prev, [c.id]: open }))}
            >
              <ChevronRight size={14} />
            </button>
          ) : (
            <span className="directory-spacer" />
          )}
          <button
            className={'directory-select' + (selected ? ' active' : '')}
            aria-pressed={selected}
            aria-current={selectedId === c.id ? 'location' : undefined}
            title={c.path || c.name}
            onClick={() => select(c.id)}
            onContextMenu={c.id === 'none' ? undefined : (event) => openMenu(event, 'projectCategory', c)}
          >
            {selected && <LiquidSelection group={group} />}
            <FolderMark color={c.color} opened={canExpand && open} />
            <span className="truncate">
              {c.name}
              {c.archived ? ' · 已停用' : ''}
            </span>
            <small>{total}</small>
          </button>
        </div>
        {canExpand && (
          <Branch open={open} depth={c.depth}>
            {children.map(node)}
            {leaves.map((p) => {
              const active = current?.id === p.id
              const stat = counts.get(p.id)
              return (
                <button
                  key={p.id}
                  className="directory-project"
                  title={p.title}
                  aria-pressed={active}
                  onClick={() => select(c.id, p)}
                  onContextMenu={(e) => openMenu(e, 'project', p)}
                >
                  {active && <LiquidSelection group={group} />}
                  <ProgressDial
                    color={p.categoryColor || colorFor(p.id)}
                    total={stat?.total || 0}
                    done={stat?.done || 0}
                  />
                  <span className="truncate">{p.title}</span>
                  <ProjectPinMark project={p} />
                  {active && <ChevronRight size={14} />}
                </button>
              )
            })}
          </Branch>
        )}
      </div>
    )
  }
  return (
    <section className="directory" data-expanded={mobileOpen}>
      <div className="line collection-label">
        <h2>{outline ? '项目目录' : '项目分类'}</h2>
        <div className="row">
          {roots.some((c) => c.children.length || (outline && totals.get(c.id))) && !searching && (
            <button
              type="button"
              className="fold-directory"
              title={anyOpen ? '全部收起' : '全部展开'}
              aria-label={anyOpen ? '全部收起' : '全部展开'}
              onClick={() => {
                setFolded(anyOpen ? Object.fromEntries(roots.map((c) => [c.id, true])) : {})
                setMobileOpen(true)
              }}
            >
              {anyOpen ? <ChevronsDownUp size={16} /> : <ChevronsUpDown size={16} />}
            </button>
          )}
          <button className="link" onClick={() => edit({ special: 'projectCategories' })}>
            <Settings2 size={14} />
            分类管理
          </button>
        </div>
      </div>
      <button
        className="directory-trigger"
        aria-expanded={mobileOpen}
        onClick={() => setMobileOpen((v) => !v)}
      >
        <FolderTree size={17} />
        <span className="truncate">{current?.title || label}</span>
        <ProjectPinMark project={current} />
        <ChevronRight size={15} />
      </button>
      <div
        className="cat-filter-bar directory-list"
        onKeyDown={navigate}
        role="group"
        aria-label="按项目分类筛选"
      >
        <button
          type="button"
          className="directory-select"
          aria-pressed={selectedId === 'all' && !current}
          onClick={() => select('all')}
        >
          {selectedId === 'all' && !current && <LiquidSelection group={group} />}
          <Layers size={16} />
          <span>全部分类</span>
          <small>{projects.length}</small>
        </button>
        {roots.map(node)}
        {!roots.length && !searching && (
          <button className="directory-add" onClick={() => edit({ special: 'projectCategories' })}>
            <FolderPlus size={15} />
            创建分类
          </button>
        )}
      </div>
    </section>
  )
}

export function ProjectInspector({
  project,
  projects,
  category,
  counts,
  tasks,
  milestones,
  onSelect,
  TaskRow,
}) {
  const { edit, open, openMenu } = useStack()
  const [showDone, setShowDone] = useState(false)
  const [expandedPath, setExpandedPath] = useState(null)
  const index = React.useRef(null)
  const p = project
  const selectedIndex = projects.findIndex((item) => item.id === p?.id)
  React.useEffect(() => {
    const rail = index.current
    const active = rail?.querySelector('[aria-pressed=true]')
    if (!active || rail.scrollWidth <= rail.clientWidth) return
    const rect = rail.getBoundingClientRect()
    const target = active.getBoundingClientRect()
    if (target.left < rect.left || target.right > rect.right)
      rail.scrollBy({
        left: target.left - rect.left + (target.width - rect.width) / 2,
        behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'instant' : 'smooth',
      })
  }, [p?.id, projects.length, selectedIndex])
  if (!p)
    return (
      <div className="project-blank">
        <FolderMark color={category?.color} />
        <Empty>{category ? category.name + ' 下没有符合条件的项目。' : '没有符合条件的项目。'}</Empty>
        <button
          className="outline"
          onClick={() => edit({ kind: 'project', categoryId: category?.archived ? null : category?.id })}
        >
          <Plus size={15} />
          新建项目
        </button>
      </div>
    )
  const color = p.categoryColor || colorFor(p.id)
  const related = tasks.filter((t) => t.projectId === p.id)
  const active = related.filter((t) => t.status === 'active')
  const closed = related.filter((t) => t.status !== 'active')
  const done = counts.get(p.id)?.done || 0
  const marks = milestones.filter((m) => m.projectId === p.id)
  const path = p.categoryPath || p.categoryName || '未分类'
  const longPath = path !== p.categoryName && path.length > 20
  return (
    <div className="project-inspector" style={{ '--folder': color }}>
      {projects.length > 1 && (
        <div className="inspector-index" ref={index} aria-label="切换项目">
          {projects.map((item) => (
            <button
              key={item.id}
              title={item.title}
              aria-pressed={item.id === p.id}
              onClick={() => onSelect(item.id)}
              onContextMenu={(e) => openMenu(e, 'project', item)}
            >
              <span style={{ background: item.categoryColor || colorFor(item.id) }} />
              <span className="truncate">{item.title}</span>
              <ProjectPinMark project={item} />
            </button>
          ))}
        </div>
      )}
      <div className="inspector-body" key={p.id}>
        <div className="inspector-cover" onContextMenu={(e) => openMenu(e, 'project', p)}>
          <div className="inspector-path">
            <FolderMark color={color} opened />
            {longPath ? (
              <button
                className="inspector-breadcrumb"
                title={path}
                aria-expanded={expandedPath === p.id}
                aria-label={(expandedPath === p.id ? '收起' : '展开') + '分类路径 ' + path}
                onClick={() => setExpandedPath(expandedPath === p.id ? null : p.id)}
              >
                <span>{expandedPath === p.id ? path : '… / ' + p.categoryName}</span>
                <ChevronRight size={14} />
              </button>
            ) : (
              <span>{path}</span>
            )}
            <ProjectPinMark project={p} />
            <ProjectMenuButton project={p} />
          </div>
          <div className="inspector-title">
            <div>
              <button onClick={() => open(p.id)}>
                {p.title}
                <ArrowUpRight size={21} />
              </button>
              {(p.goal || p.description) && <p>{p.goal || p.description}</p>}
            </div>
            <ProgressDial large color={color} total={related.length} done={done} />
          </div>
          <div className="inspector-stats">
            <Badge status={p.status} />
            <span>
              <CheckCheck size={16} />
              已完成 {done} / {related.length}
            </span>
            {(p.startDate || p.dueDate) && (
              <span>
                <CalendarDays size={15} />
                {p.startDate && p.dueDate
                  ? p.startDate + ' – ' + p.dueDate
                  : p.startDate
                    ? '开始 ' + p.startDate
                    : '截止 ' + p.dueDate}
              </span>
            )}
            {!!p.attachments?.length && (
              <button onClick={() => open(p.id)}>
                <Paperclip size={15} />
                {p.attachments.length} 个附件
              </button>
            )}
          </div>
        </div>
        <div className="inspector-work">
          <header>
            <Flag size={18} />
            里程碑 <small>{marks.length}</small>
            <button onClick={() => edit({ kind: 'milestone', projectId: p.id })}>
              <Plus size={15} />
              添加里程碑
            </button>
          </header>
          {marks.map((t) => (
            <TaskRow key={t.id} r={t} hideProject />
          ))}
          <header>
            <ListTodo size={18} />
            进行中 <small>{active.length}</small>
            <button onClick={() => edit({ kind: 'task', projectId: p.id })}>
              <Plus size={15} />
              添加待办
            </button>
          </header>
          {active.map((t) => (
            <TaskRow key={t.id} r={t} hideProject />
          ))}
          {!active.length && <p className="meta">当前没有进行中的待办</p>}
          {!!closed.length && (
            <>
              <button
                className="inspector-closed"
                aria-expanded={showDone}
                onClick={() => setShowDone((v) => !v)}
              >
                <ChevronRight size={15} />
                已结束的待办 · {closed.length}
              </button>
              {showDone && closed.map((t) => <TaskRow key={t.id} r={t} hideProject />)}
            </>
          )}
        </div>
      </div>
    </div>
  )
}
