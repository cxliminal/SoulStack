import './material/temporal.css'
import React, { useId, useRef, useState } from 'react'
import { CalendarDays, Clock3 } from 'lucide-react'
import { DateTime } from 'luxon'

const Picker = React.lazy(() => import('./temporal-picker'))
const prompts = { date: '选择日期', time: '选择时间', 'datetime-local': '选择提醒时间' }

function format(value, type) {
  if (!value) return prompts[type]
  if (type === 'time') return value.slice(0, 5)
  const dt = DateTime.fromISO(value, { zone: 'Asia/Shanghai' })
  if (!dt.isValid) return prompts[type]
  if (type === 'date') return dt.toFormat('yyyy 年 M 月 d 日')
  const current = DateTime.now().setZone('Asia/Shanghai').year
  return dt.toFormat(current === dt.year ? 'M 月 d 日  HH:mm' : 'yyyy/M/d  HH:mm')
}

// The original, labelled form input remains the focus and validation target.
// Native entry is still available by tabbing to the field and typing.
export function TemporalField({ type = 'date', value, onChange, disabled, required, ...props }) {
  const field = useRef(null)
  const id = useId()
  const [show, setShow] = useState(false)
  const [typing, setTyping] = useState(false)
  const Icon = type === 'time' ? Clock3 : CalendarDays
  function dismiss(restore = true) {
    setShow(false)
    if (restore) field.current?.focus({ preventScroll: true })
  }
  function choose(next) {
    if (disabled || !field.current) return
    if (next !== value) {
      // Use a genuine input event so controlled forms, immediate saves,
      // validation and onChange all follow the same path as keyboard input.
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set
      set.call(field.current, next)
      field.current.dispatchEvent(new Event('input', { bubbles: true }))
    }
    dismiss()
  }
  function open(event) {
    if (disabled || !HTMLElement.prototype.showPopover) return
    event.preventDefault()
    event.stopPropagation()
    setTyping(false)
    setShow(true)
  }
  return (
    <span
      className="temporal-field"
      data-field={type}
      data-empty={!value}
      data-typing={typing}
      data-active={show}
    >
      <input
        {...props}
        type={type}
        disabled={disabled}
        required={required}
        ref={field}
        value={value || ''}
        onChange={onChange}
        aria-haspopup="dialog"
        aria-controls={show ? id : undefined}
        onClick={open}
        onBlur={() => setTyping(false)}
        onKeyDown={(event) => {
          if (
            event.key === 'Enter' ||
            event.key === ' ' ||
            event.key === 'F4' ||
            (event.altKey && event.key === 'ArrowDown')
          )
            open(event)
          else if (/^(\d|Arrow|Backspace|Delete)/.test(event.key)) setTyping(true)
        }}
      />
      <span className="temporal-label" aria-hidden="true" data-text={format(value, type)}>
        <Icon size={16} />
      </span>
      {show && !disabled && (
        <React.Suspense fallback={null}>
          <Picker
            id={id}
            title={prompts[type]}
            anchor={field}
            type={type}
            value={value}
            onSelect={choose}
            dismiss={dismiss}
            required={required}
            min={props.min}
            max={props.max}
          />
        </React.Suspense>
      )}
    </span>
  )
}
