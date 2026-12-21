import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DateTime } from 'luxon'
import {
  CalendarClock,
  CalendarPlus,
  Check,
  Clock3,
  Sunrise,
  Sun,
  Moon,
  Plus,
  ChevronDown,
} from 'lucide-react'
import { eventTime, eventTitle } from './calendar-grid'
import { DatePager } from './date-pager'
import { LiquidSelection } from './liquid'
import { useStack } from './common'
import { CALENDAR_LAYERS, weekDates } from '../shared/calendar.mjs'

const here = () => DateTime.now().setZone('Asia/Shanghai')
const slotName = (slot) => String(Math.floor(slot / 2)).padStart(2, '0') + (slot % 2 ? ':30' : ':00')
const halfHour = (time) => Number(time.slice(0, 2)) * 2 + Number(time.slice(3, 5) >= 30)

// Every half-hour can grow to hold simultaneous labels. Paint each intersected
// row proportionally so an off-grid start or end still has the right extent.
const minutes = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))
function reservationBands(events) {
  const bands = Array.from({ length: 48 }, () => [])
  for (const ev of events) {
    if (!ev.block) continue
    const start = minutes(ev.time),
      end = minutes(ev.endTime)
    for (let i = Math.floor(start / 30); i < Math.ceil(end / 30); i++) {
      bands[i].push({ ev, from: Math.max(0, start - 30 * i), to: Math.min(30, end - 30 * i) })
    }
  }
  return bands
}

function DayEvent({ event, onOpen, attrs, today }) {
  const label = CALENDAR_LAYERS.find((l) => l.key === event.layer)?.label
  return (
    <button
      className={'time-entry layer-' + event.layer}
      data-done={event.status === 'completed'}
      data-state={event.state}
      title={[label, eventTitle(event, today)].filter(Boolean).join(' · ')}
      onClick={() => onOpen(event)}
      {...attrs}
    >
      {event.status === 'completed' && <Check size={14} />}
      {event.priority === 'high' && (
        <b className="cal-priority" aria-label="高优先级">
          !
        </b>
      )}
      {event.time && <time>{eventTime(event)}</time>}
      <span>{event.title}</span>
    </button>
  )
}

// Split each hour into two flexible lanes. In particular reminder times do
// not imply a duration. Coincident reminders stay separate, even on a phone.
function Hours({
  date,
  events,
  now,
  today,
  onOpen,
  preview,
  projectId,
  memory,
  eventProps,
  onBlock,
  slotProps,
}) {
  const { edit } = useStack()
  const scroll = useRef(null)
  const [tab, setTab] = useState(16)
  const [allOpen, setAllOpen] = useState(false)
  const position = useRef()
  useLayoutEffect(() => {
    position.current = { slot: tab, expanded: allOpen }
  }, [tab, allOpen])
  const allList = useRef(null)
  const [more, setMore] = useState(false)
  useLayoutEffect(() => {
    const node = allList.current
    const check = () => {
      if (!allOpen) setMore(node.scrollHeight > node.clientHeight + 1)
    }
    check()
    const observer = new ResizeObserver(check)
    observer.observe(node)
    return () => observer.disconnect()
  }, [events, allOpen])
  const bands = reservationBands(events)
  const slots = Array.from({ length: 48 }, () => [])
  const allDay = []
  for (const event of events) {
    if (!event.time) allDay.push(event)
    else slots[halfHour(event.time)].push(event)
  }
  const live = date === today
  const liveSlot = halfHour(now)
  const first = slots.findIndex((group) => group.length)
  function jump(index, initial = false) {
    const pane = scroll.current
    const row = pane?.querySelector('[data-slot="' + index + '"]')
    if (!row) return
    const top = row.offsetTop - Math.min(pane.clientHeight * 0.23, 100)
    pane.scrollTo({
      top,
      behavior: initial || matchMedia('(prefers-reduced-motion:reduce)').matches ? 'instant' : 'smooth',
    })
    setTab(index)
  }
  useLayoutEffect(() => {
    const pane = scroll.current
    const saved = memory?.timeline
    if (saved?.date === date) {
      pane.scrollTop = saved.top
      setTab(saved.slot)
      setAllOpen(saved.expanded)
    } else {
      setAllOpen(false)
      jump(live ? liveSlot : first < 0 ? 16 : first, true)
    }
    return () => {
      if (memory) memory.timeline = { date, top: pane.scrollTop, ...position.current }
    }
  }, [date])
  const hasPassed = (time) => date < today || (live && time <= now)
  function add(index) {
    const time = slotName(index)
    edit({
      kind: 'task',
      planDate: date,
      projectId,
      planTime: hasPassed(time) ? null : time,
    })
  }
  function move(e, index) {
    const next = {
      ArrowUp: index - 1,
      ArrowDown: index + 1,
      Home: 0,
      End: 47,
      PageDown: index + 8,
      PageUp: index - 8,
    }[e.key]
    if (next === undefined) return
    e.preventDefault()
    const result = Math.max(0, Math.min(next, 47))
    setTab(result)
    scroll.current?.querySelector('[data-slot="' + result + '"] .add-time')?.focus()
  }
  return (
    <div className="hours-content">
      <div className="time-unscheduled" data-expanded={allOpen}>
        <span>
          全天{allDay.length > 0 && <small>{allDay.length}</small>}
          {(more || allOpen) && (
            <button
              type="button"
              aria-expanded={allOpen}
              aria-label={allOpen ? '收起全天安排' : '展开全天安排'}
              onClick={() => setAllOpen(!allOpen)}
            >
              <ChevronDown size={15} />
            </button>
          )}
        </span>
        <div ref={allList}>
          {allDay.map((ev) => (
            <DayEvent key={ev.id} event={ev} today={today} onOpen={onOpen} attrs={eventProps?.(ev, date)} />
          ))}
          <button
            className="add-untimed"
            onClick={() => edit({ kind: 'task', planDate: date, projectId })}
            aria-label="添加全天待办"
          >
            <Plus size={15} />
            {!allDay.length && '添加全天待办'}
          </button>
        </div>
      </div>
      <div className="time-locations">
        <span>
          <Clock3 size={14} />
          北京时间
        </span>
        {[
          [Sunrise, '早晨', 14],
          [Sun, '午间', 24],
          [Moon, '傍晚', 36],
        ].map(([Icon, title, index]) => (
          <button key={title} onClick={() => jump(index)}>
            <Icon size={14} />
            {title}
          </button>
        ))}
        {live && (
          <button className="jump-live" onClick={() => jump(liveSlot)}>
            现在
          </button>
        )}
      </div>
      <div ref={scroll} className="time-track" aria-label={date + ' 时间轴'} role="region">
        {slots.map((group, index) => {
          const time = slotName(index)
          const current = live && index === liveSlot
          const hint = hasPassed(time) ? '添加全天待办' : time + ' 添加待办'
          return (
            <div
              className="half-hour"
              data-slot={index}
              key={index}
              data-half={index % 2 === 1}
              {...slotProps?.(date, time)}
            >
              {bands[index].map(({ ev, from, to }) => (
                <i
                  aria-hidden="true"
                  key={ev.id}
                  className="reservation-band"
                  style={{ top: (from / 30) * 100 + '%', bottom: 100 - (to / 30) * 100 + '%' }}
                />
              ))}
              {onBlock && (
                <button
                  type="button"
                  className="reserve-at"
                  aria-label={time + ' 新建时间块'}
                  title={time + ' 新建时间块'}
                  tabIndex={tab === index && !preview ? 0 : -1}
                  onClick={() => onBlock(date, time)}
                >
                  <CalendarClock size={15} />
                </button>
              )}
              <time className="tick-label">{time}</time>
              <button
                className="add-time"
                tabIndex={tab === index && !preview ? 0 : -1}
                aria-label={
                  time + ' 添加待办' + (hint === '添加全天待办' ? '，已过时段，仅设置计划日期' : '')
                }
                title={hint}
                onKeyDown={(e) => move(e, index)}
                onClick={() => add(index)}
              >
                <span>
                  <CalendarPlus size={15} />
                  {hint}
                </span>
              </button>
              {group.length > 0 && (
                <div className="time-entries">
                  {group.map((ev) => (
                    <DayEvent
                      key={ev.id}
                      event={ev}
                      today={today}
                      onOpen={onOpen}
                      attrs={eventProps?.(ev, date)}
                    />
                  ))}
                </div>
              )}
              {current && (
                <div className="live-line" style={{ '--minute': (Number(now.slice(3)) % 30) / 30 }}>
                  <time aria-label={'现在 ' + now}>{now}</time>
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

export function CalendarDay({
  memory,
  date,
  today,
  onChange,
  eventsFor,
  onOpen,
  projectId,
  inline = false,
  renderDay,
  cellProps,
  slotProps,
  eventProps,
  onBlock,
}) {
  const group = React.useId()
  const [time, setTime] = useState(() => here().toFormat('HH:mm'))
  const week = useMemo(() => weekDates(date), [date])
  useEffect(() => {
    let handle
    function tick() {
      clearTimeout(handle)
      if (document.hidden) return
      const current = here()
      setTime(current.toFormat('HH:mm'))
      handle = setTimeout(tick, 60020 - (current.second * 1000 + current.millisecond))
    }
    if (renderDay) return
    tick()
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearTimeout(handle)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  return (
    <section
      className={inline ? 'calendar-day inline-day' : 'calendar-day frost-sheet'}
      data-lens={inline ? undefined : ''}
      aria-label="单日日程"
    >
      <DatePager value={date} unit="week" onChange={onChange} className="day-weeks">
        {(value, preview) => (
          <div className="day-week">
            {(preview ? weekDates(value) : week).map((d, i) => {
              const count = eventsFor(d.iso).length
              const label = d.iso === today ? '今天' : '周' + '一二三四五六日'[i]
              return (
                <button
                  key={d.iso}
                  className="day-of-week"
                  aria-current={d.iso === today ? 'date' : undefined}
                  aria-label={`${d.year} 年 ${d.month} 月，${label} ${d.day} 日，${count} 项日程`}
                  data-date={d.iso}
                  aria-pressed={d.iso === value}
                  tabIndex={d.iso === value ? 0 : -1}
                  onClick={() => onChange(d.iso)}
                  {...(!preview && cellProps?.(d.iso))}
                >
                  {d.iso === value && !preview && <LiquidSelection group={group} />}
                  <span>{label}</span>
                  <b>{d.day}</b>
                  {count > 0 && <i />}
                </button>
              )
            })}
          </div>
        )}
      </DatePager>
      <DatePager value={date} unit="day" onChange={onChange} className="day-hours">
        {(value, preview) =>
          renderDay ? (
            renderDay(value)
          ) : (
            <Hours
              memory={preview ? undefined : memory}
              date={value}
              projectId={projectId}
              events={eventsFor(value)}
              onBlock={onBlock}
              eventProps={preview ? undefined : eventProps}
              slotProps={preview ? undefined : slotProps}
              preview={preview}
              today={today}
              now={time}
              onOpen={onOpen}
            />
          )
        }
      </DatePager>
    </section>
  )
}
