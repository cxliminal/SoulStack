import React, { useMemo, useRef, useLayoutEffect } from 'react'
import { useVisitState } from './visit-state'
import { LiquidSelection } from './liquid'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { colorFor, Empty, useStack, ProjectPinMark } from './common'
import { TASK_VISUAL_STATES, taskStatus, taskStatusText } from '../shared/task-status.mjs'
import { daysBetween, addDaysIso as addDays } from '../shared/iso-days.mjs'
import './collection-views.css'
import './collection-gantt.css'

function projectSpan(p, stats) {
  const start = p.startDate || stats?.firstDate || (p.dueDate ? addDays(p.dueDate, -6) : null)
  const end = p.dueDate || stats?.lastDate || (start ? addDays(start, 6) : null)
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

export function CollectionGantt({ memory, mode, items, progress, projects, today }) {
  const { open, openMenu, edit } = useStack()
  const [zoom, setZoom] = useVisitState(memory, 'zoom', 'month') // 'week' | 'month' | 'quarter'
  const [anchor, setAnchor] = useVisitState(memory, 'anchor', today)
  const chart = useRef(null)
  const alignedLeft = useRef(0)
  const periodGroup = React.useId()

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
        label:
          zoom === 'week'
            ? iso.endsWith('-01')
              ? Number(iso.slice(5, 7)) + '月'
              : Number(iso.slice(8))
            : iso.slice(5),
      })
    }
    return out
  }, [winStart, cfg.days, cfg.stepDays, cfg.px, zoom])

  const { rows, unscheduled } = useMemo(() => {
    const scheduled = []
    const unsched = []
    if (mode === 'projects') {
      for (const p of items) {
        const stats = progress.get(p.id)
        const span = projectSpan(p, stats)
        if (!span) {
          unsched.push(p)
          continue
        }
        const pct = stats?.total
          ? Math.round((stats.done / stats.total) * 100)
          : p.status === 'completed'
            ? 100
            : 0
        scheduled.push({
          id: p.id,
          title: p.title,
          group: p.categoryPath || p.categoryName || '未分类',
          span,
          color: p.categoryColor || colorFor(p.id),
          pct,
          statusText: stats?.total ? '完成 ' + pct + '%' : '暂无待办',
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
          statusText: taskStatusText(t, today),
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
  }, [mode, items, progress, projects, today])

  const shiftDays = zoom === 'week' ? 14 : zoom === 'month' ? 30 : 60
  const centerAnchor = React.useCallback(() => {
    const pane = chart.current
    if (!pane) return
    const label = pane.querySelector('.gantt-sticky-col').offsetWidth
    pane.scrollLeft = Math.max(0, cfg.backDays * cfg.px - (pane.clientWidth - label) * 0.34)
    alignedLeft.current = pane.scrollLeft
  }, [cfg.backDays, cfg.px])
  useLayoutEffect(() => {
    centerAnchor()
    const pane = chart.current
    if (!pane || typeof ResizeObserver === 'undefined') return
    // Keep the selected date in sight on rotation, without undoing a manual
    // pan or a horizontal position restored from navigation history.
    const observer = new ResizeObserver(() => {
      if (Math.abs(pane.scrollLeft - alignedLeft.current) < 1) centerAnchor()
    })
    observer.observe(pane)
    observer.observe(pane.querySelector('.gantt-sticky-col'))
    return () => observer.disconnect()
  }, [anchor, centerAnchor])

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
              {label}
              <span className="period-suffix">视图</span>
            </button>
          ))}
        </div>
      </div>

      <div
        className="gantt-scroll"
        data-scroll-pane="timeline"
        ref={chart}
        tabIndex={0}
        role="region"
        aria-label="甘特图时间轴"
      >
        <div
          className="gantt-grid"
          style={{ width: 'calc(' + totalWidth + 'px + var(--gantt-label,220px))' }}
        >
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
                const dates =
                  row.span.start === row.span.end ? row.span.start : row.span.start + ' 至 ' + row.span.end
                const label = [row.title, dates, row.statusText].join(' · ')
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
                          style={{ left, width, '--bar-ink': row.color }}
                          data-compact={width < 60 || undefined}
                          title={label}
                          aria-label={label}
                          onClick={() => open(row.id)}
                        >
                          {row.pct > 0 && !row.visualState && (
                            <div className="gantt-bar-progress" style={{ width: row.pct + '%' }} />
                          )}
                          {width >= 60 && <span>{row.title}</span>}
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
            {mode !== 'tasks' && unscheduled.length > 18 && (
              <span className="meta">另有 {unscheduled.length - 18} 项…</span>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
