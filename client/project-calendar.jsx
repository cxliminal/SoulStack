import React, { useMemo } from 'react'
import { CalendarDay } from './calendar-day'
import { useVisitState } from './visit-state'
import { FolderMark } from './project-marks'
import { LiquidSelection } from './liquid'
import { DateTime } from 'luxon'
import { ChevronLeft, ChevronRight, Plus, Flag } from 'lucide-react'
import { CalendarGrid } from './calendar-grid'
import { Badge, colorFor, useStack, ProjectPinMark } from './common'
import './collection-views.css'
import './calendar-grid.css'
import './material/calendar.css'

export function CollectionCalendar({ memory, items, milestones, today, holidays, categoryId }) {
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
