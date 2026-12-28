import './material/temporal.css'
import React, { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { DateTime } from 'luxon'
import { Check, ChevronLeft, ChevronRight, ChevronDown, X } from 'lucide-react'
import { useAnchoredPopover } from './anchored-popover'
import { DatePager } from './date-pager'
import { LiquidSelection } from './liquid'

const zone = 'Asia/Shanghai'
const moment = () => DateTime.now().setZone(zone)
const two = (value) => String(value).padStart(2, '0')
const clamp = (x, min, max) => Math.max(min, Math.min(max, x))
const transition = () => (matchMedia('(prefers-reduced-motion:reduce)').matches ? 'instant' : 'smooth')
const monthOf = (iso) => DateTime.fromISO(iso, { zone }).startOf('month')
const calendarKeys = ['一', '二', '三', '四', '五', '六', '日']

// The center of a native momentum scroller is the selected value. Snap to
// rows on touch and use the same integer steps for a mouse or keyboard.
function Wheel({ value, onChange, max, label }) {
  const rail = useRef(null)
  const typeAhead = useRef({})
  const moving = useRef(null)
  const chosen = useRef(value)
  const drag = useRef(null)
  const size = () => rail.current?.firstElementChild?.offsetHeight || 0
  function select(next, smooth = true) {
    const n = clamp(next, 0, max)
    moving.current = smooth && rail.current.scrollTop !== n * size() ? n : null
    rail.current.scrollTo({ top: n * size(), behavior: smooth ? transition() : 'instant' })
    onChange(n)
  }
  useLayoutEffect(() => {
    chosen.current = value
    if (moving.current !== value) moving.current = null
    const node = rail.current
    if (size() && moving.current === null && !drag.current && Math.round(node.scrollTop / size()) !== value)
      node.scrollTo({ top: size() * value, behavior: 'instant' })
  }, [value])
  useLayoutEffect(() => {
    const node = rail.current
    // A closed popover has no layout yet. Align the selection when it enters
    // the top layer, and keep the center row after rotating a phone.
    const resize = new ResizeObserver(() => {
      if (size()) node.scrollTo({ top: chosen.current * size(), behavior: 'instant' })
    })
    resize.observe(node.firstElementChild)
    function settle() {
      const target = moving.current
      // A second tap can replace the first glide before its scrollend.
      if (target === null || Math.abs(node.scrollTop - target * size()) < 1) moving.current = null
    }
    node.addEventListener('scrollend', settle)
    return () => {
      resize.disconnect()
      node.removeEventListener('scrollend', settle)
    }
  }, [])
  function key(event) {
    let next = {
      ArrowUp: value - 1,
      ArrowDown: value + 1,
      PageUp: value - 5,
      PageDown: value + 5,
      Home: 0,
      End: max,
    }[event.key]
    if (/^\d$/.test(event.key)) {
      const last = typeAhead.current
      const pair = last.digit * 10 + Number(event.key)
      const usePair = event.timeStamp - last.time < 900 && pair <= max
      next = usePair ? pair : Number(event.key)
      typeAhead.current = usePair ? {} : { digit: next, time: event.timeStamp }
    }
    if (next == null) return
    event.preventDefault()
    select(next, false)
  }
  return (
    <div
      className="time-wheel"
      ref={rail}
      role="spinbutton"
      tabIndex={0}
      aria-label={label}
      aria-valuenow={value}
      aria-valuemin={0}
      aria-valuemax={max}
      aria-valuetext={two(value) + label}
      onKeyDown={key}
      onWheel={() => {
        moving.current = null
        typeAhead.current = {}
      }}
      onScroll={(e) => {
        if (!size() || (moving.current !== null && !drag.current)) return
        const n = clamp(Math.round(e.currentTarget.scrollTop / size()), 0, max)
        if (n !== value) onChange(n)
      }}
      onPointerDown={(e) => {
        moving.current = null
        typeAhead.current = {}
        if (e.pointerType !== 'mouse' || e.button !== 0) return
        drag.current = { y: e.clientY, top: e.currentTarget.scrollTop }
      }}
      onPointerMove={(e) => {
        const start = drag.current
        if (!start || !e.buttons) return
        if (Math.abs(e.clientY - start.y) < 4 && !start.moved) return
        if (!start.moved) {
          start.moved = true
          e.currentTarget.setPointerCapture(e.pointerId)
          e.currentTarget.dataset.drag = ''
        }
        e.currentTarget.scrollTop = start.top + start.y - e.clientY
      }}
      onPointerCancel={(e) => {
        drag.current = null
        delete e.currentTarget.dataset.drag
      }}
      onPointerUp={(e) => {
        const start = drag.current
        drag.current = null
        if (!start?.moved) return
        delete e.currentTarget.dataset.drag
        select(Math.round(e.currentTarget.scrollTop / size()))
      }}
    >
      {Array.from({ length: max + 1 }, (_, n) => (
        <span key={n} data-selected={value === n} aria-hidden="true" onClick={() => select(n)}>
          {two(n)}
        </span>
      ))}
    </div>
  )
}

function CalendarPad({ date, today, onDate, min, max, monthOnly }) {
  const [page, setPage] = useState(date)
  const [level, setLevel] = useState(monthOnly ? 'month' : 'day')
  const pad = useRef(null)
  // A preset can change the month while the picker is open. Keep one
  // mounted pager so the selected day slides and keyboard focus survives.
  useLayoutEffect(() => {
    setPage(date)
    setLevel(monthOnly ? 'month' : 'day')
  }, [date, monthOnly])
  const monthMode = level === 'month'
  const yearMode = level === 'year'
  const display = DateTime.fromISO(page, { zone })
  const allowed = (iso) => (!min || iso >= min.slice(0, 10)) && (!max || iso <= max.slice(0, 10))
  const firstYear = clamp(Math.floor(display.year / 10) * 10 - 1, 1, 9988)
  const range = yearMode ? '十年' : monthMode ? '一年' : '个月'
  const label = yearMode
    ? firstYear + ' – ' + (firstYear + 11)
    : display.year + ' 年' + (monthMode ? '' : ' ' + display.month + ' 月')
  function shift(n) {
    const next = display.plus(level === 'day' ? { months: n } : { years: (yearMode ? 10 : 1) * n })
    if (next.year > 0 && next.year <= 9999) setPage(next.toISODate())
  }
  function zoom(next, iso) {
    if (iso) setPage(iso)
    setLevel(next)
    requestAnimationFrame(() => {
      pad.current
        ?.querySelector(next === 'day' ? '[data-date][tabindex="0"]' : '[aria-pressed="true"]')
        ?.focus({ preventScroll: true })
    })
  }
  function days(iso, preview) {
    const start = monthOf(iso)
    const monday = start.startOf('week')
    const rows = Math.ceil((start.weekday - 1 + start.daysInMonth) / 7)
    return (
      <div className="picker-grid">
        {Array.from({ length: 7 * rows }, (_, i) => {
          const day = monday.plus({ days: i })
          const item = day.toISODate()
          return (
            <button
              key={item}
              type="button"
              disabled={!allowed(item)}
              data-date={item}
              aria-pressed={item === date}
              aria-current={item === today ? 'date' : undefined}
              data-out={day.month !== start.month}
              aria-label={`${day.year} 年 ${day.month} 月 ${day.day} 日，星期${'一二三四五六日'[day.weekday - 1]}`}
              tabIndex={item === iso && !preview ? 0 : -1}
              onClick={() => {
                setPage(item)
                onDate(item)
              }}
            >
              {item === date && !preview && <LiquidSelection group="picker-day" />}
              {day.day}
            </button>
          )
        })}
      </div>
    )
  }
  return (
    <div className="calendar-pad" ref={pad}>
      <div className="picker-month">
        <button
          type="button"
          title={yearMode ? (monthOnly ? '返回月份' : '返回日期') : monthMode ? '选择年份' : '选择月份'}
          aria-expanded={monthOnly ? yearMode : level !== 'day'}
          onClick={() => zoom(yearMode ? (monthOnly ? 'month' : 'day') : monthMode ? 'year' : 'month')}
        >
          {label}
          <ChevronDown size={15} />
        </button>
        <button type="button" aria-label={'上' + range} onClick={() => shift(-1)}>
          <ChevronLeft size={17} />
        </button>
        <button type="button" aria-label={'下' + range} onClick={() => shift(1)}>
          <ChevronRight size={17} />
        </button>
      </div>
      {yearMode ? (
        <div className="picker-months" key={firstYear} role="group" aria-label="选择年份">
          {Array.from({ length: 12 }, (_, i) => {
            const year = firstYear + i
            return (
              <button
                type="button"
                key={year}
                aria-pressed={year === display.year}
                onClick={() => zoom('month', display.set({ year }).toISODate())}
              >
                {year}
              </button>
            )
          })}
        </div>
      ) : monthMode ? (
        <div className="picker-months" key={'year-' + display.year} role="group" aria-label="选择月份">
          {Array.from({ length: 12 }, (_, i) => (
            <button
              type="button"
              key={i}
              aria-pressed={i + 1 === display.month}
              aria-current={
                today.slice(0, 7) === display.set({ month: i + 1 }).toFormat('yyyy-MM') ? 'date' : undefined
              }
              onClick={() => {
                const next = display.set({ month: i + 1 })
                if (monthOnly) onDate(next.startOf('month').toISODate())
                else zoom('day', next.toISODate())
              }}
            >
              {i + 1} 月
            </button>
          ))}
        </div>
      ) : (
        <>
          <div className="picker-week">
            {calendarKeys.map((d) => (
              <span key={d}>{d}</span>
            ))}
          </div>
          <DatePager unit="month" value={page} onChange={setPage} className="picker-days">
            {days}
          </DatePager>
        </>
      )}
    </div>
  )
}

export default function TemporalPicker({
  id,
  title,
  anchor,
  type,
  value,
  onSelect,
  dismiss,
  required,
  min,
  max,
}) {
  const popup = useRef(null)
  const monthOnly = type === 'month'
  const hasTime = type === 'time' || type === 'datetime-local'
  const hasDay = type !== 'time'
  const [initial] = useState(() => moment())
  const fallback = initial.plus({ minutes: 30 }).startOf('minute')
  const today = initial.toISODate()
  const [date, setDate] = useState(() =>
    value && hasDay ? value.slice(0, 10) : hasTime ? fallback.toISODate() : today,
  )
  const [clock, setClock] = useState(() =>
    value && hasTime ? value.slice(hasDay ? 11 : 0, hasDay ? 16 : 5) : fallback.toFormat('HH:mm'),
  )
  const [hour, minute] = clock.split(':').map(Number)
  const result = type === 'time' ? clock : type === 'date' ? date : date + 'T' + clock
  const expired = type === 'datetime-local' && result <= moment().toFormat("yyyy-MM-dd'T'HH:mm")
  const invalid = expired || !!((min && result < min) || (max && result > max))
  const [version, setVersion] = useState(0)
  function apply(next) {
    if (type === 'datetime-local' && next && next <= moment().toFormat("yyyy-MM-dd'T'HH:mm")) {
      setVersion((v) => v + 1)
      return
    }
    onSelect(next)
  }
  function pickDate(next) {
    if (!hasTime) apply(next)
    else setDate(next)
  }
  function quick(offset) {
    const next = moment().plus(offset)
    setDate(next.toISODate())
    setClock(next.toFormat('HH:mm'))
  }
  useAnchoredPopover({
    anchor,
    popup,
    dismiss,
    sheet: true,
    initialFocus: monthOnly
      ? '.picker-months [aria-pressed=true]'
      : hasDay
        ? '[data-date][tabindex="0"]:enabled'
        : '.time-wheel',
  })
  return createPortal(
    <div
      id={id}
      role="dialog"
      aria-label={title}
      ref={popup}
      popover="auto"
      className="temporal-picker"
      data-kind={type}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Enter' && event.target.classList.contains('time-wheel')) {
          event.preventDefault()
          if (!invalid) apply(result)
        }
        if (event.key === 'Tab') {
          const list = [...popup.current.querySelectorAll('button:not(:disabled),[tabindex="0"]')].filter(
            (el) => el.tabIndex >= 0 && !el.closest('[inert]'),
          )
          if (
            (event.shiftKey && event.target === list[0]) ||
            (!event.shiftKey && event.target === list.at(-1))
          ) {
            event.preventDefault()
            dismiss()
          }
        }
      }}
    >
      <header>
        <strong>{title}</strong>
        {hasTime && (
          <span>
            {type === 'datetime-local' && DateTime.fromISO(date).toFormat('M 月 d 日')} {clock}
          </span>
        )}
        <button type="button" onClick={() => dismiss()} aria-label="关闭选择器">
          <X size={17} />
        </button>
      </header>
      <div className="temporal-presets">
        {type === 'datetime-local' && (
          <>
            <button type="button" onClick={() => quick({ minutes: 10 })}>
              10 分钟后
            </button>
            <button type="button" onClick={() => quick({ hours: 1 })}>
              1 小时后
            </button>
            <button
              type="button"
              onClick={() => {
                setDate(moment().plus({ days: 1 }).toISODate())
                setClock('09:00')
              }}
            >
              明早 9 点
            </button>
          </>
        )}
        {type === 'date' &&
          [
            [today, '今天'],
            [initial.plus({ days: 1 }).toISODate(), '明天'],
            [initial.plus({ weeks: 1 }).startOf('week').toISODate(), '下周一'],
          ].map(([iso, label]) => (
            <button
              type="button"
              key={label}
              disabled={!!((min && iso < min) || (max && iso > max))}
              onClick={() => apply(iso)}
            >
              {label}
            </button>
          ))}
        {monthOnly &&
          [
            [today, '回到今天'],
            [initial.plus({ weeks: 1 }).startOf('week').toISODate(), '下周一'],
            [initial.plus({ months: 1 }).startOf('month').toISODate(), '下月初'],
          ].map(([iso, label]) => (
            <button type="button" key={label} onClick={() => apply(iso)}>
              {label}
            </button>
          ))}
        {type === 'time' &&
          ['08:00', '12:00', '18:00', '22:00'].map((t) => (
            <button key={t} type="button" onClick={() => setClock(t)}>
              {t}
            </button>
          ))}
      </div>
      <div className="temporal-controls">
        {hasDay && (
          <CalendarPad
            monthOnly={monthOnly}
            date={date}
            onDate={pickDate}
            today={today}
            min={min}
            max={max}
          />
        )}
        {hasTime && (
          <div className="wheel-stack">
            <div className="wheel-pair">
              <Wheel
                label="小时"
                value={hour}
                onChange={(n) => setClock((c) => two(n) + c.slice(2))}
                max={23}
              />
              <b aria-hidden="true">:</b>
              <Wheel
                label="分钟"
                value={minute}
                onChange={(n) => setClock((c) => c.slice(0, 3) + two(n))}
                max={59}
              />
            </div>
            <small>北京时间 · 24 小时制</small>
          </div>
        )}
      </div>
      {expired && (
        <p role="status" key={version}>
          请选择尚未过去的提醒时间
        </p>
      )}
      {!monthOnly && (
        <footer>
          {!required && (
            <button type="button" disabled={!value} onClick={() => apply('')}>
              清除
            </button>
          )}
          <button type="button" onClick={() => dismiss()}>
            取消
          </button>
          {hasTime && (
            <button type="button" className="confirm-time" onClick={() => apply(result)} disabled={invalid}>
              <Check size={15} />
              确定
            </button>
          )}
        </footer>
      )}
    </div>,
    document.body,
  )
}
