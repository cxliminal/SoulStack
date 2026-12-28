import { analyzeDays } from '../shared/planning.mjs'
import { DayCapacity, UndoPlan } from './calendar-capacity'
import { PlanningPanel } from './deferred-panels'
import { NoteDiaryButton } from './note-diary'
import { TemporalField } from './temporal-field'
import React, { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DateTime } from 'luxon'
import { LiquidSelection } from './liquid'
import { CalendarGrid, eventTime, eventTitle, eventStatus, taskPriority } from './calendar-grid'
import { CalendarDay } from './calendar-day'
import { TaskLoad, useTaskPlanning } from './task-planning'
import { useVisitState } from './visit-state'
import { matchesCalendarEvent, periodDates } from '../shared/task-filters.mjs'
import { DatePager } from './date-pager'
import {
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  Calendar as CalIcon,
  Download,
  SlidersHorizontal,
  Plus,
  Check,
  Clock,
  Timer,
  Filter,
  CalendarClock,
  Sparkles,
  Gift,
} from 'lucide-react'
import { CALENDAR_LAYERS, buildCalendarIndex, dayMeta } from '../shared/calendar.mjs'
import { useStack, go } from './common'
import './collection-views.css'
import './calendar-grid.css'
import './calendar.css'
import './material/calendar.css'

const WEEK_LABELS = ['一', '二', '三', '四', '五', '六', '日']
const TemporalPicker = React.lazy(() => import('./temporal-picker'))
const views = [
  ['month', '月视图'],
  ['week', '周视图'],
  ['day', '日视图'],
  ['agenda', '日程流'],
]
const STORAGE_KEY = 'soulstack_calendar_layers_v1'

function loadLayers() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null')
    if (raw && typeof raw === 'object') return raw
  } catch {}
  return Object.fromEntries(CALENDAR_LAYERS.map((l) => [l.key, true]))
}

function validDay(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value) && DateTime.fromISO(value, { zone: 'Asia/Shanghai' }).isValid
}

function filterAnchor(tab, today) {
  if (tab === 'tomorrow' || tab === 'upcoming') return periodDates(today).tomorrow
  if (tab === 'today' || tab === 'week') return today
}

function TaskMeta({ event, today }) {
  if (event.kind !== 'task') return null
  return (
    <span className="cal-task-meta" data-state={event.state}>
      {taskPriority[event.priority] && (
        <span data-priority={event.priority}>{taskPriority[event.priority]}</span>
      )}
      <span>{eventStatus(event, today)}</span>
    </span>
  )
}

// Only swap tasks sharing a time on this day. Meetings, birthdays, blocks
// and the timeline itself retain their positions in the calendar index.
function orderTaskSlots(events, rank) {
  if (events.length < 2) return events
  const slots = new Map()
  events.forEach((event, index) => {
    if (event.kind !== 'task') return
    const time = event.time || ''
    if (!slots.has(time)) slots.set(time, [])
    slots.get(time).push(index)
  })
  for (const indices of slots.values()) {
    if (indices.length < 2) continue
    const ordered = indices
      .map((index) => events[index])
      .sort((a, b) => rank.get(a.recordId) - rank.get(b.recordId))
    indices.forEach((index, i) => {
      events[index] = ordered[i]
    })
  }
  return events
}

export function TaskCalendar(props) {
  const { data } = useStack()
  // The shell renders before the first workspace response. Its placeholder
  // date and missing working hours are unsafe defaults for a new reservation.
  if (!data.planning?.hours || !Array.isArray(data.timeBlocks)) {
    return <p role="status" className="meta">正在读取日历和工作时间…</p>
  }
  return <CalendarWorkspace {...props} />
}

// Desktop scrolls the grid, a stacked month scrolls the workspace, and
// short phones scroll the whole calendar. Never move the outer document.
function revealMonthDay(grid, date) {
  const cell = grid?.querySelector('.cal-cell[data-cell-date="' + date + '"]')
  if (!cell) return
  const viewport = grid.closest('.task-viewport')
  const nav = viewport.querySelector('.cal-nav')
  const weekdays = grid.querySelector('.cal-weekdays')
  for (const pane of [grid, grid.parentElement, viewport]) {
    if (pane.scrollHeight <= pane.clientHeight || getComputedStyle(pane).overflowY !== 'auto') continue
    const row = cell.getBoundingClientRect()
    const start = pane.getBoundingClientRect().top + pane.clientTop
    const pinned = pane === viewport && getComputedStyle(nav).position === 'sticky'
    const top = start + weekdays.offsetHeight + (pinned ? nav.offsetHeight : 0)
    const bottom = start + pane.clientHeight
    if (row.top < top) pane.scrollTop += Math.floor(row.top - top)
    else if (row.bottom > bottom) pane.scrollTop += Math.ceil(Math.min(row.top - top, row.bottom - bottom))
  }
}

function CalendarWorkspace({ route, memory, items, projectId, filters = {}, sortSettings }) {
  const { data, open, edit, act, toast } = useStack()
  const today = data.today
  const [view, setView] = useVisitState(memory, 'view', 'month')
  const anchor = filterAnchor(filters.tab, today)
  // The cached date may be stale. Keep following today until a route,
  // filter or user selection pins a day, including after a filter reset.
  const [chosen, selectDate] = useVisitState(memory, 'date', validDay(route) ? route : anchor || null)
  const selected = chosen || today
  const [lastTab, rememberTab] = useVisitState(memory, 'tab', filters.tab)
  useEffect(() => {
    if (filters.tab !== lastTab) {
      rememberTab(filters.tab)
      if (anchor) selectDate(anchor)
    }
  }, [filters.tab, lastTab, anchor])
  const [panel, show] = useState(null)
  const [batch, setBatch] = useVisitState(memory, 'batch', null)
  const [layers, setLayers] = useState(loadLayers)
  const [showFilters, setShowFilters] = useVisitState(memory, 'filters', false)
  const [showDatePicker, setShowDatePicker] = useState(false)
  const pickerId = useId()
  const pickerRef = useRef(null)
  const [quickTitle, setQuickTitle] = useVisitState(memory, 'quickTitle', '')
  const [savingQuick, setSavingQuick] = useState(false)
  const gridRef = useRef(null)
  useLayoutEffect(() => {
    const grid = gridRef.current
    if (!grid || view !== 'month') return
    revealMonthDay(grid, selected)
    const viewport = grid.closest('.task-viewport')
    const dimensions = () => [viewport.clientHeight, grid.clientHeight, grid.parentElement.clientHeight].join('/')
    let size = dimensions()
    const observer = new ResizeObserver(() => {
      const next = dimensions()
      if (next === size) return
      size = next
      // Keep the user's reading position in the detail panel, including
      // while its quick-add field opens the phone keyboard.
      if (viewport.querySelector('.cal-day-panel:focus-within')) return
      if (grid.getBoundingClientRect().bottom <= viewport.getBoundingClientRect().top) return
      revealMonthDay(grid, selected)
    })
    observer.observe(viewport)
    observer.observe(grid.parentElement)
    observer.observe(grid)
    return () => observer.disconnect()
  }, [selected, view])

  const selectedDay = useMemo(() => DateTime.fromISO(selected, { zone: 'Asia/Shanghai' }), [selected])
  const year = selectedDay.year
  const month = selectedDay.month

  function dismissPicker(restore = true) {
    setShowDatePicker(false)
    if (restore) pickerRef.current?.focus({ preventScroll: true })
  }

  function jumpToDate(iso) {
    if (!validDay(iso)) return
    if (iso === selected && view === 'month') revealMonthDay(gridRef.current, iso)
    selectDate(iso)
    if (showDatePicker) dismissPicker()
  }

  const activeYears = useMemo(() => [year - 1, year, year + 1], [year])
  const includeCancelled = filters.state === 'cancelled'

  const eventIndex = useMemo(
    () =>
      buildCalendarIndex({
        records: data.records,
        timeBlocks: data.timeBlocks,
        meetings: data.meetings,
        automations: data.automations?.rules,
        today,
        years: activeYears,
        remindersOnly: filters.tab === 'reminders',
        includeCancelled,
      }),
    [
      data.records,
      data.timeBlocks,
      data.meetings,
      data.automations?.rules,
      today,
      activeYears,
      filters.tab,
      includeCancelled,
    ],
  )

  const conflictCounts = useMemo(() => {
    const anchor = DateTime.fromISO(selected, { zone: 'Asia/Shanghai' })
    const first = anchor.startOf('month').startOf('week')
    const dates = Array.from({ length: 42 }, (_, i) => first.plus({ days: i }).toISODate())
    const days = analyzeDays({
      dates,
      blocks: data.timeBlocks,
      meetings: data.meetings,
      now: DateTime.now().setZone('Asia/Shanghai').toISO(),
    })
    return new Map(days.filter((d) => d.conflicts.length).map((d) => [d.date, d.conflicts.length]))
  }, [year, month, data.timeBlocks, data.meetings])
  const rank = useMemo(() => new Map(items.map((task, index) => [task.id, index])), [items])
  const orderTasks = Boolean(sortSettings?.rules.length || sortSettings?.finishedLast)
  // The task list scopes records. A task may still have a reminder, plan and
  // deadline on different days, so also scope the occurrence to this range.
  const filterEvents = useCallback(
    (iso) => {
      const events = (eventIndex.get(iso) || []).filter(
        (event) =>
          layers[event.layer] !== false &&
          (event.kind !== 'task' || rank.has(event.recordId)) &&
          matchesCalendarEvent(event, filters, today, iso),
      )
      return orderTasks ? orderTaskSlots(events, rank) : events
    },
    [eventIndex, layers, rank, filters, today, orderTasks],
  )
  function openDay(iso) {
    selectDate(iso)
    setView('day')
  }
  const planning = useTaskPlanning({
    items: layers.task === false ? [] : items,
    date: selected,
    eventsFor: filterEvents,
    onChange: selectDate,
    onReserve: show,
    onDay: openDay,
  })

  const agendaDays = useMemo(() => {
    if (view !== 'agenda') return []
    const start = selectedDay
    const list = []
    for (let i = 0; i < 21; i++) {
      const iso = start.plus({ days: i }).toISODate()
      const events = filterEvents(iso)
      const meta = dayMeta(iso, data.holidays)
      if (events.length || iso === today || meta.holiday?.badge) {
        list.push({ iso, meta, events })
      }
    }
    return list
  }, [view, selectedDay, filterEvents, data.holidays, today])

  const selectedMeta = useMemo(() => dayMeta(selected, data.holidays), [selected, data.holidays])
  const selectedEvents = filterEvents(selected)

  function toggleLayer(key) {
    setLayers((prev) => {
      const next = { ...prev, [key]: prev[key] === false }
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
      } catch {}
      return next
    })
  }

  function step(dir) {
    const offset = view === 'agenda' ? { days: dir * 14 } : { [view]: dir }
    selectDate(selectedDay.plus(offset).toISODate())
  }

  function showBlock(block) {
    show({ kind: 'block', date: block.date, block })
  }

  function onSaved(path, payload, result) {
    if (path === 'preferences') {
      show(panel.back || null)
      toast('已保存工作时间')
      return
    }
    if (path === 'apply') {
      setBatch(result)
      selectDate(payload.slots[0].date)
      if (layers.task === false) toggleLayer('task')
      setView('day')
    } else if (path === 'block') {
      selectDate(payload.date)
      const key = payload.taskId ? 'task' : 'block'
      if (layers[key] === false) toggleLayer(key)
      toast('时间块已保存')
    } else toast('已删除时间块')
    show(panel.back?.kind === 'analysis' ? panel.back : null)
  }
  function handleEventClick(ev) {
    if (ev.block) return showBlock(ev.block)
    if (ev.kind === 'learningReview') {
      edit({ special: 'reviewQueue' })
      return
    }
    if (ev.kind === 'automation') {
      go('automations')
      return
    }
    if (ev.kind === 'meeting') {
      go('meetings/' + ev.recordId)
      return
    }
    if (ev.recordId) open(ev.recordId)
  }

  async function addQuickTask(e) {
    e.preventDefault()
    const title = quickTitle.trim()
    if (!title || savingQuick) return
    setSavingQuick(true)
    try {
      await act({ kind: 'task' }, 'create', { title, planDate: selected, projectId })
      if (layers.task === false) toggleLayer('task')
      setQuickTitle('')
    } finally {
      setSavingQuick(false)
    }
  }

  async function toggleTaskDone(ev, e) {
    e.stopPropagation()
    const rec = ev.record
    if (!rec || !['task', 'milestone'].includes(ev.kind)) return
    if (rec.status === 'active') await act(rec, 'complete')
    else await act(rec, 'update', { status: 'active' })
  }

  function birthdayWish(event, date) {
    const title = '祝' + event.record.title + '生日快乐'
    const existing = data.records.find(
      (t) =>
        t.kind === 'task' &&
        !t.deletedAt &&
        !t.hidden &&
        t.status !== 'cancelled' &&
        t.tags?.includes('生日祝福') &&
        t.title === title &&
        t.planDate === date,
    )
    if (existing) {
      toast('这一天已有生日祝福待办')
      open(existing.id)
      return
    }
    // Keep this contact's own birthday schedule, including any explicit opt-out.
    edit({ kind: 'task', title, planDate: date, projectId, tags: ['生日祝福'], autoRemind: false })
  }

  function renderGrid(value, preview) {
    return (
      <CalendarGrid
        date={value}
        view={view}
        today={today}
        holidays={data.holidays}
        eventsFor={filterEvents}
        preview={preview}
        onSelect={selectDate}
        cellProps={planning.cellProps}
        eventProps={planning.eventProps}
        onOpen={handleEventClick}
        onCreate={(iso) => edit({ kind: 'task', projectId, planDate: iso })}
        renderLoad={(iso, events) => (
          <div className="cal-day-load">
            <TaskLoad compact events={events} />
            {conflictCounts.has(iso) && (
              <span
                className="cal-conflict-flag"
                title={conflictCounts.get(iso) + ' 处时间冲突'}
                aria-label={conflictCounts.get(iso) + ' 处时间冲突'}
              >
                !
              </span>
            )}
          </div>
        )}
        onDay={openDay}
      />
    )
  }

  const rangeTitle =
    view === 'month'
      ? `${year} 年 ${month} 月`
      : view === 'week'
        ? selectedDay.startOf('week').toFormat('yyyy/M/d') +
          ' – ' +
          selectedDay
            .endOf('week')
            .toFormat(
              selectedDay.startOf('week').year === selectedDay.endOf('week').year ? 'M/d' : 'yyyy/M/d',
            )
        : view === 'day'
          ? selectedDay.toFormat('yyyy 年 M 月 d 日')
          : `${selected} 起 21 天日程`

  return (
    <div className="cal-page" data-view="tasks-calendar" data-period={view}>
      <header className="cal-command">
        <div className="cal-toolbar">
          <div className="cal-nav">
            <button className="icon" type="button" aria-label="上一周期" onClick={() => step(-1)}>
              <ChevronLeft size={18} />
            </button>
            <button className="outline cal-today-btn" type="button" onClick={() => jumpToDate(today)}>
              今天
            </button>
            <button className="icon" type="button" aria-label="下一周期" onClick={() => step(1)}>
              <ChevronRight size={18} />
            </button>

            <button
              type="button"
              ref={pickerRef}
              className={'cal-range-btn ' + (showDatePicker ? 'open' : '')}
              aria-expanded={showDatePicker}
              aria-haspopup="dialog"
              aria-controls={showDatePicker ? pickerId : undefined}
              aria-label={rangeTitle + '，选择年月'}
              onClick={() => setShowDatePicker((v) => !v)}
            >
              <strong className="cal-range-title">{rangeTitle}</strong>
              <ChevronDown size={15} />
            </button>
            {showDatePicker && (
              <React.Suspense fallback={null}>
                <TemporalPicker
                  id={pickerId}
                  title="快速选择年月"
                  anchor={pickerRef}
                  type="month"
                  value={selected}
                  onSelect={jumpToDate}
                  dismiss={dismissPicker}
                  required
                />
              </React.Suspense>
            )}

            <label className="cal-date-jump" title="跳转到指定日期">
              <CalIcon size={14} />
              <TemporalField
                type="date"
                required
                aria-label="选择跳转日期"
                value={selected}
                onChange={(e) => jumpToDate(e.target.value)}
              />
            </label>
          </div>

          <div className="cal-controls">
            <div className="cal-views" role="tablist" aria-label="日历视图">
              {views.map(([k, label], index) => (
                <button
                  key={k}
                  type="button"
                  role="tab"
                  tabIndex={view === k ? 0 : -1}
                  onKeyDown={(event) => {
                    const shift = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
                    if (!shift) return
                    event.preventDefault()
                    const options = event.currentTarget.parentElement.children
                    const next = options[(index + shift + options.length) % options.length]
                    next.focus()
                    next.click()
                  }}
                  aria-selected={view === k}
                  className={view === k ? 'active' : ''}
                  onClick={() => setView(k)}
                >
                  {view === k && <LiquidSelection group="calendar-view" />}
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className={'outline cal-filter-toggle ' + (showFilters ? 'active' : '')}
              aria-expanded={showFilters}
              aria-controls="calendar-layers"
              onClick={() => setShowFilters((s) => !s)}
            >
              <Filter size={14} />
              图层
              {CALENDAR_LAYERS.some((l) => layers[l.key] === false) &&
                ' · ' + CALENDAR_LAYERS.filter((l) => layers[l.key] !== false).length}
            </button>
          </div>
          <div className="cal-top-actions">
            <button
              type="button"
              className="outline cal-plan-trigger"
              onClick={() => show({ kind: 'auto', date: selected })}
            >
              <Sparkles size={15} />
              AI 排程
            </button>
            <button
              className="outline"
              type="button"
              aria-label="节假日设置"
              title="节假日设置"
              onClick={() => edit({ special: 'tools', initialTab: 'holidays' })}
            >
              <SlidersHorizontal size={15} />
              <span>节假日设置</span>
            </button>
            <a
              className="outline cal-ics-btn"
              href="/api/calendar.ics"
              download
              aria-label="导出 .ics"
              title="导出完整日历 .ics（含未显示的图层）"
            >
              <Download size={15} />
              <span>导出 .ics</span>
            </a>
          </div>
        </div>

        <div
          id="calendar-layers"
          className={'cal-layers ' + (showFilters ? 'open' : '')}
          aria-label="日历图层筛选"
        >
          {CALENDAR_LAYERS.map((l) => (
            <button
              key={l.key}
              type="button"
              className={'cal-layer-chip layer-' + l.key + (layers[l.key] === false ? ' off' : '')}
              aria-pressed={layers[l.key] !== false}
              onClick={() => toggleLayer(l.key)}
            >
              <span className="cal-dot" />
              {l.label}
            </button>
          ))}
        </div>
      </header>
      {layers.task !== false && items.length > 0 && planning.strip}
      {panel && <PlanningPanel key={panel.kind} items={items} panel={panel} show={show} onSaved={onSaved} />}
      {batch && <UndoPlan batch={batch} setBatch={setBatch} />}
      <div
        className={'cal-workspace ' + (view === 'agenda' ? 'single' : '')}
        data-scroll-pane={'calendar-' + view}
        key={view}
      >
        {view === 'day' ? (
          <CalendarDay
            memory={memory}
            date={selected}
            today={today}
            projectId={projectId}
            cellProps={planning.cellProps}
            eventProps={planning.eventProps}
            slotProps={planning.slotProps}
            onChange={selectDate}
            eventsFor={filterEvents}
            onOpen={handleEventClick}
            onBlock={(date, start) => show({ kind: 'block', date, slot: { start } })}
          />
        ) : view !== 'agenda' ? (
          <div
            ref={gridRef}
            data-scroll-pane={'calendar-grid-' + view}
            className={'cal-grid-wrap frost-sheet view-' + view}
          >
            <div className="cal-weekdays">
              {WEEK_LABELS.map((w, i) => (
                <div key={w} className={i >= 5 ? 'wknd' : ''}>
                  周{w}
                </div>
              ))}
            </div>
            <DatePager value={selected} unit={view} onChange={selectDate}>
              {renderGrid}
            </DatePager>
          </div>
        ) : (
          <div className="cal-agenda frost-sheet" data-scroll-pane="calendar-agenda-list">
            {agendaDays.map((day) => {
              const dt = DateTime.fromISO(day.iso, { zone: 'Asia/Shanghai' })
              const wk = WEEK_LABELS[dt.weekday - 1]
              const badge = day.meta.holiday?.badge
              return (
                <section
                  key={day.iso}
                  className={'cal-agenda-day ' + (day.iso === today ? 'today' : '')}
                  {...planning.cellProps(day.iso)}
                >
                  <header className="cal-agenda-head">
                    <div>
                      <strong>
                        {day.iso} · 周{wk}
                      </strong>
                      {day.iso === today && <span className="cal-tag-today">今天</span>}
                      {badge && (
                        <span className={'cal-hbadge ' + (badge === '休' ? 'is-rest' : 'is-work')}>
                          {badge}
                          {day.meta.holiday?.name ? ' · ' + day.meta.holiday.name : ''}
                        </span>
                      )}
                      {day.meta.lunar && (
                        <span className="meta">
                          农历{day.meta.lunar.monthLabel}
                          {day.meta.lunar.dayLabel}
                        </span>
                      )}
                    </div>
                    <button type="button" className="outline" onClick={() => openDay(day.iso)}>
                      查看当日
                    </button>
                  </header>
                  {day.events.length ? (
                    <div className="cal-agenda-list">
                      {day.events.map((ev) => (
                        <button
                          key={ev.id}
                          type="button"
                          className={
                            'cal-detail-item layer-' + ev.layer + (ev.status === 'completed' ? ' done' : '')
                          }
                          onClick={() => handleEventClick(ev)}
                          title={eventTitle(ev, today)}
                          onContextMenu={planning.eventProps(ev)?.onContextMenu}
                        >
                          <span className="cal-dot" />
                          {ev.time && <span className="cal-item-time">{eventTime(ev)}</span>}
                          <span className="cal-item-title">{ev.title}</span>
                          <TaskMeta event={ev} today={today} />
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="meta">当天暂无安排</p>
                  )}
                </section>
              )
            })}
            {!agendaDays.length && <p className="meta">未来 21 天暂无安排。</p>}
          </div>
        )}

        {view !== 'agenda' && (
          <aside
            className="cal-day-panel lens"
            aria-label="当日明细"
            data-scroll-pane="calendar-detail"
          >
            <div className="cal-panel-head" key={selected}>
              <div>
                <h3>
                  <CalIcon size={16} />
                  {selected}
                  {selected === today && <span className="cal-tag-today">今天</span>}
                </h3>
                <div className="meta">
                  周{WEEK_LABELS[DateTime.fromISO(selected, { zone: 'Asia/Shanghai' }).weekday - 1]}
                  {selectedMeta.lunar &&
                    ` · 农历${selectedMeta.lunar.monthLabel}${selectedMeta.lunar.dayLabel}`}
                  {selectedMeta.holiday?.badge && (
                    <>
                      {' · '}
                      <span
                        className={
                          'cal-hbadge ' + (selectedMeta.holiday.badge === '休' ? 'is-rest' : 'is-work')
                        }
                      >
                        {selectedMeta.holiday.badge}
                        {selectedMeta.holiday.name ? ' ' + selectedMeta.holiday.name : ''}
                      </span>
                    </>
                  )}
                </div>
              </div>
              <NoteDiaryButton date={selected} />
              <button
                type="button"
                className="outline"
                title="开始专注计时"
                onClick={() => edit({ special: 'focusLaunch', initial: {} })}
              >
                <Timer size={14} />
                专注
              </button>
            </div>

            <DayCapacity date={selected} show={show} />
            <form className="cal-quick-add" onSubmit={addQuickTask}>
              <input
                type="text"
                value={quickTitle}
                onChange={(e) => setQuickTitle(e.target.value)}
                placeholder={`在 ${selected} 添加待办…`}
                aria-label="添加当日待办"
              />
              <button type="submit" className="primary" disabled={!quickTitle.trim() || savingQuick}>
                <Plus size={15} />
                添加
              </button>
            </form>

            <div className="cal-detail-list" key={selected + '-events'}>
              {selectedEvents.map((ev) => (
                <div
                  key={ev.id}
                  {...planning.eventProps(ev)}
                  data-state={ev.state}
                  className={
                    'cal-detail-row layer-' +
                    ev.layer +
                    (ev.status === 'completed' ? ' done' : '') +
                    (ev.overdue ? ' overdue' : '')
                  }
                >
                  {['task', 'milestone'].includes(ev.kind) && ev.status !== 'cancelled' ? (
                    <button
                      type="button"
                      className={'cal-check ' + (ev.status === 'completed' ? 'checked' : '')}
                      aria-label={ev.status === 'completed' ? '重新开启' : '标记完成'}
                      onClick={(e) => toggleTaskDone(ev, e)}
                    >
                      {ev.status === 'completed' && <Check size={12} />}
                    </button>
                  ) : (
                    <span className="cal-dot" />
                  )}
                  <button
                    type="button"
                    className="cal-detail-main"
                    title={eventTitle(ev, today)}
                    onClick={() => (ev.kind === 'task' ? open(ev.recordId) : handleEventClick(ev))}
                  >
                    <span className="cal-item-title">{ev.title}</span>
                    {ev.time && (
                      <span className="cal-item-time">
                        <Clock size={12} /> {eventTime(ev)}
                      </span>
                    )}
                    <TaskMeta event={ev} today={today} />
                  </button>
                  {ev.layer === 'birthday' && (
                    <button
                      className="icon cal-reserve"
                      type="button"
                      aria-label={'创建生日祝福待办 · ' + ev.record.title}
                      title="创建生日祝福待办"
                      onClick={() => birthdayWish(ev, selected)}
                    >
                      <Gift size={15} />
                    </button>
                  )}
                  {ev.kind === 'task' && ev.subType === 'plan' && (ev.status === 'active' || ev.block) && (
                    <button
                      className="icon cal-reserve"
                      type="button"
                      aria-label={(ev.block ? '编辑时间块 · ' : '安排时间块 · ') + ev.title}
                      title={ev.block ? '编辑时间块' : '安排时间块'}
                      onClick={() =>
                        ev.block
                          ? showBlock(ev.block)
                          : show({ kind: 'block', task: ev.record, date: selected })
                      }
                    >
                      <CalendarClock size={15} />
                    </button>
                  )}
                </div>
              ))}
              {!selectedEvents.length && (
                <p className="meta cal-empty">这一天暂无安排，可在上方快速录入待办。</p>
              )}
            </div>
          </aside>
        )}
      </div>
    </div>
  )
}
