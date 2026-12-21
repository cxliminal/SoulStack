import { TemporalField } from './temporal-field'
import React from 'react'
import { Plus, X } from 'lucide-react'
import { defaultAlerts, fieldKey, fieldTypes, splitOptions } from '../shared/person-fields.mjs'
import {
  formatContactDate,
  parseContactDate,
  MIN_YEAR,
  MAX_YEAR,
  lunarMonths,
  lunarDayName,
  nextBirthday,
} from '../shared/contact-dates.mjs'
import { useStack } from './common'
import './typed-fields.css'

export const isChoice = (type) => type === 'multi' || type === 'single'
export const optionsFrom = (text) => {
  const seen = new Set()
  return splitOptions(text).filter((item) => {
    const key = fieldKey(item)
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
export function FieldType({ type, onChange, disabled }) {
  return (
    <select aria-label="字段类型" value={type} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
      {Object.entries(fieldTypes).map(([key, label]) => (
        <option key={key} value={key}>
          {label}
        </option>
      ))}
    </select>
  )
}
export function PresetOptions({ text, onChange, disabled }) {
  return (
    <textarea
      className="field-presets"
      aria-label="预设选项"
      placeholder="预设选项（可选），用顿号或换行分隔"
      rows={2}
      value={text}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    />
  )
}

export function alertError(alerts) {
  if (!Array.isArray(alerts) || alerts.length > 32) return '最多设置 32 条提醒。'
  const seen = new Set()
  for (const { days, time } of alerts) {
    if (!Number.isInteger(days) || days < 0 || days > 365) return '提前天数需为 0 到 365 之间的整数。'
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return '请填写有效的提醒时间。'
    const key = days + '/' + time
    if (seen.has(key)) return '同一天不能设置两条时间相同的提醒。'
    seen.add(key)
  }
  return ''
}

export function BirthdayAlerts({ alerts, onChange }) {
  function add() {
    let days = 0
    while (alerts.some((a) => a.days === days)) days++
    onChange([...alerts, { days, time: '08:00' }])
  }
  function update(i, change) {
    onChange(alerts.map((alert, index) => (i === index ? { ...alert, ...change } : alert)))
  }
  const problem = alertError(alerts)
  return (
    <div className="birthday-alerts">
      <div className="line">
        <span>{alerts.length ? '每年提醒 · 北京时间' : '不提醒'}</span>
        <button type="button" className="link" onClick={add} disabled={alerts.length >= 32}>
          <Plus size={14} /> 添加提醒
        </button>
      </div>
      {alerts.length > 0 && (
        <>
          <div className="birthday-alert-list">
            {alerts.map(({ days, time }, i) => (
              <div className="birthday-alert" key={i}>
                提前
                <input
                  type="number"
                  min="0"
                  max="365"
                  value={days}
                  aria-label={'提前天数 ' + (i + 1)}
                  onChange={(e) => update(i, { days: e.target.value === '' ? '' : Number(e.target.value) })}
                />
                天
                <TemporalField
                  type="time"
                  value={time}
                  aria-label={'提醒时间 ' + (i + 1)}
                  onChange={(e) => update(i, { time: e.target.value })}
                />
                <button
                  type="button"
                  className="icon"
                  aria-label={'移除提醒 ' + (i + 1)}
                  onClick={() => onChange(alerts.filter((_, index) => i !== index))}
                >
                  <X size={15} />
                </button>
              </div>
            ))}
          </div>
          <div className="line">
            <small>提前 0 天即生日当天</small>
            <button type="button" className="subtle" onClick={() => onChange([])}>
              关闭提醒
            </button>
          </div>
        </>
      )}
      {problem && (
        <p className="warning" role="alert">
          {problem}
        </p>
      )}
    </div>
  )
}

export function typedDraft(field, presets) {
  const row = { ...field, type: field.type || 'text' }
  if (row.type === 'date' || row.type === 'birthday') {
    const parsed = parseContactDate(row.value)
    row.date = parsed || { calendar: 'solar', year: null, month: 0, day: 0, leap: false }
    if (!parsed && row.value) row.legacy = row.value
    if (row.type === 'birthday') {
      row.useDefault = row.useDefault ?? !Array.isArray(row.alerts)
      row.alerts = row.alerts ?? presets ?? defaultAlerts
    }
  }
  return row
}

function ContactDate({ row, change }) {
  const { data } = useStack()
  const { date, name } = row
  const lunar = date.calendar === 'lunar'
  const birthday = row.type === 'birthday'
  const validYear =
    date.year == null || (Number.isInteger(date.year) && date.year >= MIN_YEAR && date.year <= MAX_YEAR)
  const months = lunar
    ? lunarMonths(validYear ? date.year : null)
    : Array.from({ length: 12 }, (_, i) => ({
        month: i + 1,
        leap: false,
        label: i + 1 + '月',
      }))
  const monthKey = (m) => (m.leap ? 'leap:' : '') + m.month
  const month = months.find((m) => monthKey(m) === monthKey(date))
  const formatted = validYear && month && date.day ? formatContactDate(date) : ''
  const next = birthday && formatted ? nextBirthday(date, data.today) : null
  function update(patch) {
    const d = { ...date, ...patch }
    // Changing calendars or the birth year can make a leap month invalid.
    if (
      d.leap &&
      d.year >= MIN_YEAR &&
      d.year <= MAX_YEAR &&
      !lunarMonths(d.year).some((m) => monthKey(m) === monthKey(d))
    ) {
      d.month = 0
      d.leap = false
    }
    change({ date: d, value: d.month && d.day ? formatContactDate(d) : '' })
  }
  return (
    <div className="contact-date">
      {row.legacy && !formatted && <p className="hint">原内容「{row.legacy}」尚未识别为日期，可保留原文。</p>}
      <div className="contact-date-parts">
        <select
          aria-label={'历法 ' + name}
          value={date.calendar}
          onChange={(e) => update({ calendar: e.target.value, leap: false })}
        >
          <option value="solar">阳历</option>
          <option value="lunar">农历</option>
        </select>
        <input
          type="number"
          min={MIN_YEAR}
          max={MAX_YEAR}
          placeholder="年（选填）"
          aria-label={'年份 ' + name}
          value={date.year ?? ''}
          onChange={(e) => update({ year: e.target.value ? Number(e.target.value) : null })}
        />
        <select
          aria-label={'月份 ' + name}
          value={month ? monthKey(month) : ''}
          onChange={(e) =>
            update({
              month: Number(e.target.value.split(':').at(-1)),
              leap: e.target.value.startsWith('leap:'),
            })
          }
        >
          <option value="">月</option>
          {months.map((m) => (
            <option value={monthKey(m)} key={monthKey(m)}>
              {m.label}
            </option>
          ))}
        </select>
        <select
          aria-label={'日期 ' + name}
          value={date.day || ''}
          onChange={(e) => update({ day: Number(e.target.value) })}
        >
          <option value="">日</option>
          {Array.from({ length: lunar ? 30 : 31 }, (_, i) => (
            <option key={i} value={i + 1}>
              {lunar ? lunarDayName(i + 1) : i + 1 + '日'}
            </option>
          ))}
        </select>
      </div>
      <div className="contact-date-preview" aria-live="polite">
        {formatted && <span className="contact-date-value">{formatted}</span>}
        {next && (
          <span>
            下次生日 <time dateTime={next}>{next}</time>
          </span>
        )}
        {!validYear ? (
          <span>
            年份范围 {MIN_YEAR}–{MAX_YEAR}
          </span>
        ) : (
          !!month && !!date.day && !formatted && <span>这个日期不存在，请调整月份或日期。</span>
        )}
      </div>
      {birthday && (
        <>
          {row.archived && <small>字段已停用，重新启用后才会提醒。</small>}
          <div className="line birthday-mode">
            <span>{row.useDefault ? '跟随默认提醒' : row.alerts.length ? '自定义提醒' : '已单独关闭'}</span>
            <button
              type="button"
              className="link"
              onClick={() =>
                change(
                  row.useDefault
                    ? { useDefault: false }
                    : { useDefault: true, alerts: data.birthdayDefaults ?? defaultAlerts },
                )
              }
            >
              {row.useDefault ? '改为自定义' : '恢复默认'}
            </button>
          </div>
          <BirthdayAlerts alerts={row.alerts} onChange={(alerts) => change({ alerts, useDefault: false })} />
        </>
      )}
    </div>
  )
}

function ChoiceInput({ row, change }) {
  const selected = splitOptions(row.value)
  const values = optionsFrom([...(row.options || []), ...selected].join('、'))
  const input = row.choice || ''
  const option = input.trim()
  const invalid = /[、，,\r\n]/u.test(input)
  function choose(value) {
    const picked = selected.some((v) => fieldKey(v) === fieldKey(value))
    const next =
      row.type === 'single'
        ? [value]
        : picked
          ? selected.filter((v) => fieldKey(v) !== fieldKey(value))
          : [...selected, value]
    change({ value: next.join('、') })
  }
  function add() {
    if (!option || invalid) return
    const value = values.find((v) => fieldKey(v) === fieldKey(option)) || option
    const next = row.type === 'single' ? [value] : optionsFrom([...selected, value].join('、'))
    change({ choice: '', value: next.join('、'), options: optionsFrom([...values, value].join('、')) })
  }
  return (
    <div className="choice-input">
      {values.length > 0 && (
        <div className="choice-options" role="group" aria-label={row.name}>
          {values.map((v) => (
            <button
              key={v}
              type="button"
              aria-pressed={selected.some((s) => fieldKey(s) === fieldKey(v))}
              onClick={() => choose(v)}
            >
              {v}
            </button>
          ))}
        </div>
      )}
      <div className="row">
        <input
          aria-label={'自定义选项 ' + row.name}
          placeholder="输入新选项"
          maxLength={80}
          value={input}
          onChange={(e) => change({ choice: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              e.preventDefault()
              add()
            }
          }}
        />
        <button
          type="button"
          className="outline"
          aria-label={'添加选项 ' + row.name}
          onClick={add}
          disabled={!option || invalid}
        >
          添加
        </button>
      </div>
      <small>{invalid ? '请逐个添加，选项不能含逗号或顿号。' : '保存后，新选项也可供其他联系人使用。'}</small>
    </div>
  )
}

export function TypedInput({ row, change }) {
  if (row.date) return <ContactDate row={row} change={change} />
  if (isChoice(row.type)) return <ChoiceInput row={row} change={change} />
  const props = {
    'aria-label': '字段值 ' + row.name,
    maxLength: 4000,
    value: row.value,
    onChange: (e) => change({ value: e.target.value }),
  }
  const mode = { number: 'decimal', url: 'url', email: 'email', phone: 'tel' }[row.type]
  return mode ? (
    <input {...props} inputMode={mode} placeholder={fieldTypes[row.type]} />
  ) : (
    <textarea rows={2} {...props} />
  )
}

export function TypedValue({ field }) {
  if (isChoice(field.type))
    return (
      <div className="choice-summary">
        {splitOptions(field.value).map((v) => (
          <span className="tag" key={v}>
            {v}
          </span>
        ))}
      </div>
    )
  if (field.type === 'birthday' && (field.archived || !parseContactDate(field.value)))
    return (
      <>
        <p>{field.value}</p>
        <small>{field.archived ? '提醒已暂停' : '尚未识别为日期，暂不提醒。'}</small>
      </>
    )
  return (
    <>
      <p>{field.value}</p>
      {field.type === 'birthday' && (
        <div className="birthday-summary">
          {field.nextBirthday && (
            <span>
              下次生日 <time dateTime={field.nextBirthday}>{field.nextBirthday}</time>
            </span>
          )}
          {field.nextAlert && (
            <span>
              下次提醒 <time dateTime={field.nextAlert}>{field.nextAlert.replace('T', ' ')}</time>
            </span>
          )}
          <span>
            {field.useDefault ? '跟随默认' : '自定义'} ·{' '}
            {field.alerts?.length
              ? field.alerts.map(({ days, time }, i) => (
                  <span key={days + '-' + time} className="birthday-rule">
                    {days ? '提前 ' + days + ' 天 ' : '当天 '}
                    {time}
                    {i < field.alerts.length - 1 && '、'}
                  </span>
                ))
              : '不提醒'}
          </span>
        </div>
      )}
    </>
  )
}
