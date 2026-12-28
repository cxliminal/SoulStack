import React, { useMemo, useState } from 'react'
import { useVisitState } from './visit-state'
import { FolderMark, ProjectMenuButton } from './project-marks'
import { Plus } from 'lucide-react'
import { changeTaskStatus, taskStatusFields, TaskStatusBadge } from './task-status'
import { colorFor, labels, shortDate, useStack, ProjectPinMark } from './common'
import { buildCategoryTree } from '../shared/project-categories.mjs'
import { TASK_STATE_ORDER, TASK_VISUAL_STATES, taskDelayDate, taskStatus } from '../shared/task-status.mjs'
import { addDaysIso as addDays } from '../shared/iso-days.mjs'
import './collection-views.css'
import './collection-board.css'

function groupItems(items, getKey) {
  const groups = new Map()
  for (const item of items) {
    const key = getKey(item) ?? null
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  return groups
}

export function ProjectBoardView({ memory, items, progress, categories }) {
  const { open, openMenu, act, edit } = useStack()
  const [groupBy, setGroupBy] = useVisitState(memory, 'projectGroup', 'category') // 'category' | 'status'
  const [dragId, setDragId] = useState(null)
  const [overKey, setOverKey] = useState(null)

  const columns = useMemo(() => {
    if (groupBy === 'status') {
      const groups = groupItems(items, (item) => item.status)
      return [
        {
          key: 'active',
          title: '进行中',
          color: TASK_VISUAL_STATES.active.accent,
          items: groups.get('active') || [],
        },
        {
          key: 'completed',
          title: '已结束',
          color: TASK_VISUAL_STATES.completed.accent,
          items: groups.get('completed') || [],
        },
        {
          key: 'cancelled',
          title: '已取消',
          color: TASK_VISUAL_STATES.cancelled.accent,
          items: groups.get('cancelled') || [],
        },
      ]
    }
    const { flat } = buildCategoryTree(categories)
    const groups = groupItems(items, (p) => p.categoryId)
    const activeCats = flat.filter((c) => !c.archived || groups.has(c.id))
    return [
      ...activeCats.map((c) => ({
        key: c.id,
        title: c.path,
        color: c.color,
        archived: c.archived,
        category: c,
        items: groups.get(c.id) || [],
      })),
      {
        key: '__none__',
        title: '未分类',
        color: '#94a3b8',
        items: groups.get(null) || [],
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
                {col.category ? (
                  <FolderMark color={col.color} />
                ) : (
                  <span className="cat-dot" style={{ background: col.color }} />
                )}
                <span className="truncate" title={col.title}>
                  {col.title}
                </span>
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
                const { total = 0, done = 0 } = progress.get(p.id) || {}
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
                    {(p.goal || p.description) && (
                      <p className="entity-card-desc">{p.goal || p.description}</p>
                    )}
                    <div className="line meta">
                      <span>{total ? '待办 ' + done + '/' + total : '暂无待办'}</span>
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
              {!col.items.length && (
                <div className="meta" style={{ padding: '6px 2px' }}>
                  拖拽项目到此处
                </div>
              )}
            </div>
          </section>
        ))}
      </div>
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
      const groups = groupItems(items, (t) => t.priority)
      return [
        {
          key: 'high',
          title: '高优先级',
          color: TASK_VISUAL_STATES.overdue.accent,
          items: groups.get('high') || [],
        },
        {
          key: 'medium',
          title: '中优先级',
          color: TASK_VISUAL_STATES.today.accent,
          items: groups.get('medium') || [],
        },
        {
          key: 'low',
          title: '低优先级',
          color: TASK_VISUAL_STATES.completed.accent,
          items: groups.get('low') || [],
        },
        {
          key: '__none__',
          title: '无优先级',
          color: TASK_VISUAL_STATES.cancelled.accent,
          items: groups.get(null) || [],
        },
      ]
    }
    if (groupBy === 'project') {
      const groups = groupItems(items, (t) => t.projectId)
      return [
        ...projects.map((p) => ({
          key: p.id,
          title: p.title,
          color: p.categoryColor || colorFor(p.id),
          items: groups.get(p.id) || [],
        })),
        {
          key: '__none__',
          title: '无项目',
          color: TASK_VISUAL_STATES.cancelled.accent,
          items: groups.get(null) || [],
        },
      ].filter((c) => c.items.length > 0 || c.key === '__none__' || projects.length <= 6)
    }
    if (groupBy === 'time') {
      const groups = groupItems(items, (task) => boardTime(task, today))
      return [
        { key: 'delayed', title: labels.delayed, color: TASK_VISUAL_STATES.delayed.accent, automatic: true },
        { key: 'today', title: '今天', color: TASK_VISUAL_STATES.today.accent },
        { key: 'upcoming', title: '即将到来', color: TASK_VISUAL_STATES.inProgress.accent },
        { key: 'unplanned', title: '无计划', color: TASK_VISUAL_STATES.notStarted.accent },
        { key: 'past', title: '提醒已过', color: TASK_VISUAL_STATES.today.accent, automatic: true },
        {
          key: 'completed',
          title: labels.completed,
          color: TASK_VISUAL_STATES.completed.accent,
          automatic: true,
        },
        {
          key: 'cancelled',
          title: labels.cancelled,
          color: TASK_VISUAL_STATES.cancelled.accent,
          automatic: true,
        },
      ]
        .filter((col) => !col.automatic || groups.has(col.key) || col.key === 'delayed')
        .map((col) => ({ ...col, items: groups.get(col.key) || [] }))
    }
    const groups = groupItems(items, (task) => taskStatus(task, today))
    return TASK_STATE_ORDER.map((key) => ({
      key,
      title: labels[key],
      color: TASK_VISUAL_STATES[key].accent,
      automatic: key === 'delayed',
      items: groups.get(key) || [],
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
      <div
        className="kanban-board"
        data-scroll-pane="board"
        key={groupBy}
        tabIndex={0}
        aria-label="看板分组"
        role="region"
      >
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
                <small className="meta" title="超过计划日或截止日自动归入，修改进度会保留延误状态">
                  自动判定
                </small>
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
                      projectId:
                        groupBy === 'project' ? (col.key === '__none__' ? null : col.key) : projectId,
                      ...(groupBy === 'time' ? { planDate: plans[col.key] } : {}),
                    })
                  }
                >
                  <Plus size={14} />
                </button>
              )}
            </div>
            <div
              className="kanban-cards"
              data-scroll-pane={col.key}
              role="region"
              tabIndex={0}
              aria-label={col.title + '待办'}
            >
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
                          {date
                            ? (date === t.dueDate ? '截止 ' : '计划 ') + shortDate(date, today)
                            : '无排期'}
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
                                disabled={
                                  c.automatic ||
                                  (groupBy === 'time' && c.key !== col.key && !canSchedule(t, c.key))
                                }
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
              {!col.items.length && (
                <div className="meta" style={{ padding: '6px 2px' }}>
                  暂无待办
                </div>
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  )
}
