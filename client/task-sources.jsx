import React, { useMemo } from 'react'
import { CalendarDays, ChevronRight } from 'lucide-react'
import { buildCalendarIndex } from '../shared/calendar.mjs'
import { matchesCalendarEvent } from '../shared/task-filters.mjs'
import { go, useStack } from './common'

// These are links to the original records. They are never passed into a task
// checkbox, board transition, bulk edit, or task count.
export function useSourceEvents(data, filters, view) {
  const { records, meetings, timeBlocks, automations, today } = data
  const { source } = filters
  const show = view !== 'calendar' && source !== 'all' && source !== 'tasks'
  const index = useMemo(() => {
    if (!show) return null
    const year = Number(today.slice(0, 4))
    return buildCalendarIndex({
      records: records.filter((r) => {
        if (source === 'projects') return r.kind === 'project' || r.kind === 'milestone'
        if (source === 'learning') return r.kind.startsWith('learning')
        if (source === 'birthdays') return r.kind === 'person'
        return false
      }),
      meetings: source === 'meetings' ? meetings : [],
      timeBlocks: source === 'blocks' ? timeBlocks : [],
      automations: source === 'automations' ? automations?.rules : [],
      today,
      years: [year, year + 1],
    })
  }, [show, source, records, meetings, timeBlocks, automations, today])
  return useMemo(() => {
    if (!index) return []
    const events = []
    const dates = [...index.keys()].sort((a, b) => {
      if (a < today !== b < today) return a < today ? 1 : -1
      return a < today ? b.localeCompare(a) : a.localeCompare(b)
    })
    const birthdays = new Set()
    for (const date of dates) {
      for (const event of index.get(date)) {
        if (!matchesCalendarEvent(event, filters, today, date)) continue
        if (event.layer === 'birthday') {
          const key = event.id.slice(0, -10)
          if (date < today || birthdays.has(key)) continue
          birthdays.add(key)
        }
        events.push({ event, date })
      }
    }
    return events
  }, [index, filters, today])
}

export function SourceEvents({ events, standalone }) {
  const { edit, open, data } = useStack()
  function show(event, date) {
    if (event.kind === 'learningReview') return edit({ special: 'reviewQueue' })
    if (event.kind === 'meeting') return go('meetings/' + event.recordId)
    if (event.kind === 'automation') return go('automations')
    if (event.recordId) return open(event.recordId)
    go('tasks/calendar/' + date)
  }
  const rows = events.map(({ event, date }) => (
    <div key={event.id} className="source-event">
      <button type="button" onClick={() => show(event, date)}>
        <time dateTime={date}>
          {date === data.today ? '今天' : date} {event.time || ''}
        </time>
        <span>{event.title}</span>
        <ChevronRight size={15} />
      </button>
      <a href={'#tasks/calendar/' + date} title={'在日历中查看 ' + date + ' ' + event.title}>
        <CalendarDays size={16} />
      </a>
    </div>
  ))
  if (standalone)
    return (
      <section className="source-events standalone" aria-label="相关日程">
        <h2>相关日程 · {events.length}</h2>
        {rows}
      </section>
    )
  return (
    <details className="source-events">
      <summary>相关日程 · {events.length}</summary>
      {rows}
    </details>
  )
}
