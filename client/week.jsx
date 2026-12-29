import { useLayoutEffect, useRef } from 'react'
import { useVisitState } from './visit-state'
import { DateTime } from 'luxon'
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { LiquidSelection } from './liquid'
import { DatePager } from './date-pager'

const days = Array.from('一二三四五六日')
export function Week({ today, selected, onSelect, scheduled, memory }) {
  // The Today dashboard has enough room for the full month. Keeping it open
  // makes the calendar useful at a glance while the control still lets users
  // switch back to the compact week view when they need it.
  const [expanded, setExpanded] = useVisitState(memory, 'monthExpanded', true)
  const date = DateTime.fromISO(selected, { zone: 'Asia/Shanghai' })
  const unit = expanded ? 'month' : 'week'
  const step = (n) => onSelect(date.plus({ [unit]: n }).toISODate())
  const chosen = useRef(null)
  // A short widget scrolls within the month. Reveal the selection without
  // moving the dashboard when the user changes days or resizes the tile.
  useLayoutEffect(() => {
    const day = chosen.current
    const frame = day?.closest('.week-window')
    if (!frame) return
    const reveal = () => {
      if (!frame.clientHeight || frame.scrollHeight <= frame.clientHeight) return
      const cell = day.getBoundingClientRect()
      const view = frame.getBoundingClientRect()
      if (cell.top < view.top || cell.bottom > view.bottom)
        frame.scrollTop += cell.top - view.top + (cell.height - view.height) / 2
    }
    const observer = new ResizeObserver(reveal)
    observer.observe(frame)
    reveal()
    return () => observer.disconnect()
  }, [selected, expanded])

  function renderGrid(value, preview) {
    const current = DateTime.fromISO(value, { zone: 'Asia/Shanghai' })
    const first = current.startOf(unit)
    const start = first.startOf('week')
    const count = expanded ? Math.ceil((first.weekday - 1 + first.daysInMonth) / 7) * 7 : 7
    return (
      <div className="week-days" style={{ '--week-rows': count / 7 }}>
        {Array.from({ length: count }, (_, i) => {
          const day = start.plus({ days: i })
          const iso = day.toISODate()
          const n = scheduled.get(iso) || 0
          const active = value === iso
          return (
            <button
              type="button"
              key={iso}
              ref={active && !preview ? chosen : null}
              className={expanded && day.month !== current.month ? 'outside' : ''}
              data-chosen={active || undefined}
              data-today={iso === today || undefined}
              {...(!preview && {
                'data-date': iso,
                tabIndex: active ? 0 : -1,
                'aria-pressed': active,
                'aria-current': iso === today ? 'date' : undefined,
                'aria-label': day.month + '月' + day.day + '日 星期' + days[i % 7] + '，' + n + ' 项待办',
                title: n + ' 项待办',
                onClick: () => onSelect(iso),
              })}
            >
              {active &&
                (preview ? (
                  <i className="liquid-selection" />
                ) : (
                  <LiquidSelection group={'chosen-day-' + first.toISODate()} />
                ))}
              <b>{day.day}</b>
              <i className={n ? 'has-tasks' : 'task-dot'} />
            </button>
          )
        })}
      </div>
    )
  }
  return (
    <div className="week-slot">
      <section
        className={'week lens' + (expanded ? ' month-open' : '')}
        data-lens=""
        aria-label="按日期查看待办"
      >
        <div className="line">
          <div className="row week-heading">
            <a href={selected === today ? '#tasks/calendar' : '#tasks/calendar/' + selected} title="打开日历">
              <CalendarDays size={18} />
              <span className="calendar-year">{date.year} 年 </span>
              {date.month} 月<span className="calendar-day">{date.day} 日</span>
            </a>
            <button
              className="icon expand-month"
              aria-expanded={expanded}
              aria-label={expanded ? '收起月历' : '展开月历'}
              onClick={() => setExpanded(!expanded)}
            >
              <ChevronDown size={15} />
            </button>
          </div>
          <div className="row week-arrows">
            {today !== selected && (
              <button
                type="button"
                className="link"
                aria-label="回到今天"
                title="回到今天"
                onClick={() => onSelect(today)}
              >
                回到今天
              </button>
            )}
            <button className="icon" aria-label={expanded ? '上一月' : '上一周'} onClick={() => step(-1)}>
              <ChevronLeft size={16} />
            </button>
            <button className="icon" aria-label={expanded ? '下一月' : '下一周'} onClick={() => step(1)}>
              <ChevronRight size={16} />
            </button>
          </div>
        </div>
        <div className="weekday-names" aria-hidden="true">
          {days.map((d) => (
            <span key={d}>{d}</span>
          ))}
        </div>
        <DatePager className="week-window" value={selected} unit={unit} onChange={onSelect}>
          {renderGrid}
        </DatePager>
      </section>
    </div>
  )
}
