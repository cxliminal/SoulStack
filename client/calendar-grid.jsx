import React, { useMemo } from 'react'
import { DateTime } from 'luxon'
import { Plus } from 'lucide-react'
import { dayMeta, monthGridDates, weekDates } from '../shared/calendar.mjs'
import { taskStatusText } from '../shared/task-status.mjs'
import { LiquidSelection } from './liquid'

const weekLabels = [...'一二三四五六日']
export const eventTime = (ev) => (ev.endTime ? ev.time + '–' + ev.endTime : ev.time)
export const taskPriority = { high: '高优先级', medium: '中优先级', low: '低优先级' }

export function eventStatus(ev, today) {
  return ev.kind === 'task' ? taskStatusText(ev.record, today) : ''
}

export function eventTitle(ev, today) {
  return [eventTime(ev), ev.title, eventStatus(ev, today), taskPriority[ev.priority]]
    .filter(Boolean)
    .join(' · ')
}

// The two densities share dates, day selection, events, time labels and overflow.
// The collection layout keeps six rows stable when paging a task or project list.
export function CalendarGrid({
  date,
  view,
  today,
  holidays,
  eventsFor,
  inline = false,
  preview = false,
  onSelect,
  onDay,
  onCreate,
  onOpen,
  onContextMenu,
  cellProps,
  eventProps,
  renderLoad,
}) {
  const first = DateTime.fromISO(date, { zone: 'Asia/Shanghai' }).startOf(view).toISODate()
  const cells = useMemo(() => {
    const dt = DateTime.fromISO(first, { zone: 'Asia/Shanghai' })
    const raw = view === 'week' ? weekDates(first) : monthGridDates(dt.year, dt.month)
    const rows = inline ? raw.length : Math.ceil((raw.findLastIndex((c) => c.inMonth) + 1) / 7) * 7
    return raw.slice(0, rows).map((c) => ({ ...c, meta: dayMeta(c.iso, holidays) }))
  }, [first, view, holidays, inline])
  const limit = inline ? 4 : view === 'week' ? 12 : 3
  function renderEvents(iso, events, current) {
    const entries = events.slice(0, limit).map((ev, i) => {
      const done = ev.done || ev.status === 'completed'
      const time = eventTime(ev)
      const title = [time, ev.title].filter(Boolean).join(' ')
      if (inline)
        return (
          <button
            key={ev.id + '-' + i}
            type="button"
            className={'mini-cal-pill' + (ev.state ? ' state-' + ev.state : '') + (done ? ' done' : '')}
            style={{ '--pill-color': ev.color }}
            title={title}
            onClick={() => onOpen(ev)}
            onContextMenu={(e) => onContextMenu?.(e, ev)}
            {...eventProps?.(ev, iso)}
          >
            {title}
          </button>
        )
      return (
        <button
          key={ev.id}
          type="button"
          tabIndex={!preview && iso === date ? 0 : -1}
          className={[
            'cal-pill',
            'layer-' + ev.layer,
            ev.state && 'state-' + ev.state,
            done && 'done',
            ev.overdue && 'overdue',
            current && ev.state === 'notStarted' && 'state-today',
          ]
            .filter(Boolean)
            .join(' ')}
          title={eventTitle(ev, today)}
          onClick={() => !preview && onOpen?.(ev)}
          onContextMenu={(e) => onContextMenu?.(e, ev)}
          {...(!preview && eventProps?.(ev, iso))}
        >
          {ev.priority === 'high' && (
            <b className="cal-priority" role="img" aria-label="高优先级">
              !
            </b>
          )}
          {time && <span className="cal-pill-time">{time}</span>}
          <span className="truncate">{ev.title}</span>
        </button>
      )
    })
    const more = events.length - limit
    return inline ? (
      <>
        {entries}
        {more > 0 && (
          <button type="button" className="mini-day-more link" onClick={() => onDay(iso)}>
            +{more} 项
          </button>
        )}
      </>
    ) : (
      <div className="cal-cell-events">
        {entries}
        {more > 0 && (
          <button
            type="button"
            className="cal-more"
            tabIndex={!preview && iso === date ? 0 : -1}
            onClick={() => onDay(iso)}
          >
            +{more} 项
          </button>
        )}
      </div>
    )
  }
  return (
    <>
      {inline && (
        <div className="mini-cal-weekdays">
          {weekLabels.map((w) => (
            <span key={w}>周{w}</span>
          ))}
        </div>
      )}
      <div
        className={inline ? 'mini-cal-grid' : 'cal-grid ' + view}
        data-scroll-pane={inline ? view : undefined}
        key={view}
        tabIndex={inline && cellProps ? 0 : undefined}
      >
        {cells.map((cell) => {
          const iso = cell.iso
          const events = eventsFor(iso)
          const current = iso === today,
            selected = iso === date
          const badge = cell.meta.holiday?.badge
          const label = cell.year + ' 年 ' + cell.month + ' 月 ' + cell.day + ' 日'
          const classes = inline
            ? [
                'mini-cal-cell',
                !cell.inMonth && 'is-outside',
                current && 'is-today',
                selected && 'is-selected',
              ]
            : [
                'cal-cell',
                !cell.inMonth && 'outside',
                current && 'today',
                selected && 'selected',
                badge === '休' && 'is-holiday',
                badge === '班' && 'is-makeup',
              ]
          const attrs = cellProps?.(iso, events)
          return (
            <div
              key={iso}
              {...(!preview && {
                ...(inline
                  ? { 'data-date': iso }
                  : {
                      'data-cell-date': iso,
                      onDoubleClick: (event) => {
                        if (!event.target.closest('button:not(.cal-day-num)')) onDay(iso)
                      },
                    }),
                onClick: () => onSelect?.(iso),
                ...attrs,
              })}
              className={[...classes, attrs?.className].filter(Boolean).join(' ')}
            >
              {inline ? (
                <>
                  <button
                    className="mobile-date"
                    type="button"
                    aria-label={label + '，' + events.length + ' 项，查看当天安排'}
                    aria-current={current ? 'date' : undefined}
                    onClick={() => onDay(iso)}
                  >
                    <span>{cell.day}</span>
                    <i aria-hidden="true">
                      {events.slice(0, 3).map((ev, i) => (
                        <b key={i} style={{ background: ev.color }} />
                      ))}
                    </i>
                  </button>
                  <div className="mini-cal-daytop">
                    <span className="row" style={{ gap: 4 }}>
                      <button
                        type="button"
                        className="mini-cal-daynum"
                        aria-label={'查看 ' + label + ' 的日程'}
                        onClick={() => onDay(iso)}
                      >
                        {cell.day}
                      </button>
                      {badge && (
                        <span className="meta" style={{ fontSize: 10 }}>
                          {badge}
                        </span>
                      )}
                    </span>
                    {renderLoad?.(iso, events)}
                    <button
                      type="button"
                      className="mini-cal-add"
                      title={'在 ' + iso + ' 新建'}
                      aria-label={'在 ' + iso + ' 新建'}
                      onClick={() => onCreate(iso)}
                    >
                      <Plus size={12} />
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {selected &&
                    (preview ? (
                      <i className="liquid-selection" />
                    ) : (
                      <LiquidSelection group={'calendar-date-' + cells[0].iso} />
                    ))}
                  <div className="cal-cell-head">
                    <button
                      type="button"
                      className="cal-day-num"
                      data-date={preview ? undefined : iso}
                      tabIndex={!preview && selected ? 0 : -1}
                      aria-label={label + '，' + events.length + ' 项日程'}
                      aria-current={current ? 'date' : undefined}
                      aria-pressed={selected}
                    >
                      {cell.day}
                    </button>
                    <span className="cal-day-sub">{cell.meta.subLabel}</span>
                    {badge && (
                      <span className={'cal-hbadge ' + (badge === '休' ? 'is-rest' : 'is-work')}>
                        {badge}
                      </span>
                    )}
                    {onCreate && !preview && (
                      <button
                        type="button"
                        className="mini-cal-add"
                        title={'在 ' + iso + ' 新建待办'}
                        aria-label={'在 ' + iso + ' 新建待办'}
                        tabIndex={selected ? 0 : -1}
                        onClick={() => onCreate(iso)}
                      >
                        <Plus size={13} />
                      </button>
                    )}
                  </div>
                  {renderLoad?.(iso, events)}
                </>
              )}
              {renderEvents(iso, events, current)}
              {!inline && events.length > 0 && (
                <div className="cal-cell-dots" aria-hidden="true">
                  {events.slice(0, 4).map((ev) => (
                    <span key={ev.id} className={'cal-dot layer-' + ev.layer} />
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </>
  )
}
