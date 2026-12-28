import React, { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { RepeatMark } from './repeat-mark'
import { DateTime } from 'luxon'
import {
  hourlyCount,
  intervalHours,
  lastHourlyStart,
  maxRepeatHours,
  nextDate,
  nextHourly,
  reminderOffsetMinutes,
  repeatLabel,
  validRule,
} from '../shared/recurrence.mjs'
import { isChineseWorkday } from '../shared/holidays.mjs'
import { formatDate, useStack } from './common'
import { TaskStatusBadge } from './task-status'
import { TemporalField } from './temporal-field'
import './recurrence.css'

export function useRecurrence(record, form, selection) {
  const { data } = useStack()
  const [rule, setRule] = useState(record.repeatRule ?? null)
  const [until, setUntil] = useState(record.repeatUntil ?? null)
  const localChoice = useState('once')
  const [choice, setChoice] = selection ?? localChoice
  const task = record.kind === 'task'
  const active = task && record.seriesId && record.seriesActive && record.status === 'active'
  const canChooseScope = active && form.status !== 'completed'
  const scope = canChooseScope ? choice : 'once'
  const canEditRule = task && form.status === 'active' && (!record.seriesId || scope === 'series')
  const required = canEditRule ? !!rule : !!active
  const changedRule = canEditRule && rule !== (record.repeatRule ?? null)
  const hourly = rule?.startsWith('hourly:')
  const movingAlarm =
    scope === 'series' &&
    record.occurrenceTime &&
    record.reminder?.status === 'pending' &&
    form.remindAt === record.remindAt &&
    (form.planDate !== record.planDate || form.planTime !== record.planTime)
  const planTime =
    form.planTime || (form.remindAt?.slice(0, 10) === form.planDate && form.remindAt?.slice(11))
  const fields = changedRule ? { repeatRule: rule } : {}
  if (canEditRule && hourly && until !== (record.repeatUntil ?? null)) fields.repeatUntil = until
  if (canEditRule && hourly && planTime && !form.planTime) fields.planTime = planTime
  let error = ''
  if (required && !form.planDate) error = '请先为重复待办选择计划日期。'
  else if (canEditRule && rule === 'weekdays' && (changedRule || form.planDate !== record.planDate)) {
    if (DateTime.fromISO(form.planDate).weekday > 5) error = '请将起始日期设在周一至周五。'
  } else if (canEditRule && rule === 'cn_workdays' && (changedRule || form.planDate !== record.planDate)) {
    if (!isChineseWorkday(form.planDate, data?.holidays)) error = '请将起始日期设在中国法定工作日。'
  } else if (canEditRule && hourly) {
    if (!intervalHours(rule)) error = '间隔小时数需为 1 到 ' + maxRepeatHours + ' 的整数。'
    else if (!planTime) error = '请填写首次计划时间，或设置计划当天的提醒时间。'
    else if (until && until < form.planDate + 'T' + planTime) error = '重复结束时间不能早于计划时间。'
    else if (!movingAlarm && until && form.remindAt && until < form.remindAt)
      error = '提醒不能晚于重复结束时间。'
  } else if (canEditRule && rule && !validRule(rule)) error = '间隔天数需为 1 到 365 的整数。'
  return {
    rule,
    setRule,
    until,
    setUntil,
    planTime,
    movingAlarm,
    scope,
    setChoice,
    canChooseScope,
    canEditRule,
    required,
    error,
    // A rule draft is private to the series selection, even after toggling back to this occurrence.
    fields,
    metadata: active ? { repeatScope: scope, seriesVersion: record.seriesVersion } : {},
  }
}

function HourlyPreview({ record, form, draft }) {
  const { rule, planTime, until } = draft
  const unchanged = record.occurrenceTime && form.planDate === record.planDate && planTime === record.planTime
  const start = unchanged
    ? record.occurrenceDate + 'T' + record.occurrenceTime
    : form.planDate + 'T' + planTime
  const now = DateTime.now().setZone('Asia/Shanghai').toFormat("yyyy-MM-dd'T'HH:mm")
  const offset = reminderOffsetMinutes(
    draft.movingAlarm ? record.occurrenceDate + 'T' + record.occurrenceTime : form.planDate + 'T' + planTime,
    form.remindAt,
  )
  const next = nextHourly(rule, start, start < now ? now : start, lastHourlyStart(until, offset))
  const count = !record.seriesId && start >= now && hourlyCount(rule, start, until, form.remindAt)
  return (
    <div className="repeat-preview" aria-live="polite">
      <p>
        {repeatLabel(rule)}一次，
        {count ? (
          <>预计共 {count} 次</>
        ) : until ? (
          <>
            至 <time dateTime={until}>{until.replace('T', ' ')}</time>
          </>
        ) : (
          '持续重复'
        )}
        。
      </p>
      <p>
        {next ? (
          <>
            下次计划在 <time dateTime={next}>{next.replace('T', ' ')}</time>，未完成也会继续。
          </>
        ) : (
          '结束前仅剩本次。'
        )}
        {form.remindAt
          ? '每次按手动提醒的相对时间通知。'
          : form.autoRemind !== false
            ? '每次到点提醒。'
            : '已关闭提醒。'}
      </p>
    </div>
  )
}

function RepeatPreview({ rule, record, planDate }) {
  const { data } = useStack()
  const after = rule.startsWith('after:')
  const moved = !record.seriesId || planDate !== record.planDate
  const base = moved ? planDate : record.occurrenceDate
  const anchor = moved || record.repeatRule !== rule ? base : record.seriesAnchor || base
  // Creating a series in the past does not generate a backlog of past occurrences.
  const start =
    moved && base < data.today ? DateTime.fromISO(data.today).minus({ days: 1 }).toISODate() : base
  const next = nextDate(rule, anchor, after ? data.today : start, data.holidays)
  return (
    <div className="repeat-preview" aria-live="polite">
      <p>
        {after ? '若今天完成，下次计划在 ' : '下次计划在 '}
        <time dateTime={next}>{next}</time>
        {after ? '。' : '。提前完成会生成下一次，未完成也会按期继续。'}
      </p>
      <p>提醒和截止日期随计划日期顺延，附件仅保留在本次。</p>
    </div>
  )
}

function ScopeNote({ record, status, draft }) {
  if (draft.scope === 'series') {
    if (status === 'cancelled')
      return <p className="warning">将取消这次和后续待办，停止重复。已结束的记录会保留。</p>
    if (!draft.rule) return <p className="warning">将保留这次待办并停止后续重复。已结束的记录会保留。</p>
    return <p>修改会应用到这次和后续待办，已结束的记录保持不变。</p>
  }
  if (record.status !== 'active') return <p>重新开启仅影响这次，不会改变系列规则。</p>
  if (!record.seriesActive) return <p>系列已停止。修改仅影响这次。</p>
  if (status === 'cancelled') return <p>只取消这次，其他期次不受影响。</p>
  if (status === 'completed') return <p>只完成这次，不改变重复规则。</p>
  return <p>修改仅影响这次。要调整重复规则，请选择「整个系列」。</p>
}

function RepeatHistory({ record }) {
  const { tasks, data } = useStack()
  const history = tasks
    .filter((item) => item.seriesId === record.seriesId)
    .sort((a, b) => b.seriesIndex - a.seriesIndex)
  return (
    <details className="repeat-history">
      <summary>
        <ChevronDown size={14} /> 系列记录 · {history.length}
      </summary>
      <ul>
        {history.map((item) => (
          <li key={item.id} aria-current={item.id === record.id ? 'true' : undefined}>
            <span>
              <time dateTime={item.planDate}>
                {[item.planDate || item.occurrenceDate, item.planTime].filter(Boolean).join(' ')}
              </time>
              {item.id === record.id && ' · 本次'}
            </span>
            <TaskStatusBadge task={item} today={data.today} />
            {item.completedAt && (
              <span>
                实际完成 <time dateTime={item.completedAt}>{formatDate(item.completedAt, true)}</time>
              </span>
            )}
            {item.planDate &&
              (item.occurrenceDate !== item.planDate ||
                (item.occurrenceTime && item.occurrenceTime !== item.planTime)) && (
                <span>
                  原计划 {item.occurrenceDate} {item.occurrenceTime}
                </span>
              )}
          </li>
        ))}
      </ul>
    </details>
  )
}

export function Recurrence({ record, form, draft }) {
  const { rule, setRule, until, setUntil, scope, setChoice, canChooseScope, canEditRule, error } = draft
  const after = rule?.startsWith('after:')
  const hourly = rule?.startsWith('hourly:')
  const cancelling = form.status === 'cancelled'
  if (!record.seriesId && !canEditRule) return null
  return (
    <section className="recurrence" aria-label="重复设置">
      {record.seriesId && (
        <div className="repeat-toolbar">
          <RepeatMark record={record} />
          {canChooseScope && (
            <div className="repeat-scope" role="radiogroup" aria-label={cancelling ? '取消范围' : '修改范围'}>
              {['once', 'series'].map((value) => (
                <label key={value}>
                  <input
                    type="radio"
                    name="repeatScope"
                    value={value}
                    checked={scope === value}
                    onChange={() => setChoice(value)}
                  />
                  {value === 'once' ? '仅这次' : '整个系列'}
                </label>
              ))}
            </div>
          )}
        </div>
      )}
      {!canEditRule && record.repeatUntil && (
        <p>
          重复至 <time dateTime={record.repeatUntil}>{record.repeatUntil.replace('T', ' ')}</time>（北京）
        </p>
      )}
      {canEditRule && (
        <div className="repeat-fields">
          <label>
            重复
            <select
              aria-label="重复"
              value={after ? 'after' : hourly ? 'hourly' : rule || ''}
              onChange={(e) => {
                const value = e.target.value
                setRule(value === 'after' ? 'after:3' : value === 'hourly' ? 'hourly:2' : value || null)
              }}
            >
              <option value="">不重复</option>
              <option value="hourly">按小时重复</option>
              {['daily', 'weekdays', 'cn_workdays', 'weekly', 'monthly'].map((value) => (
                <option key={value} value={value}>
                  {repeatLabel(value)}
                </option>
              ))}
              <option value="after">完成后间隔重复</option>
            </select>
          </label>
          {hourly && (
            <>
              <label>
                间隔小时数
                <input
                  type="number"
                  min="1"
                  max={maxRepeatHours}
                  required
                  value={rule.slice(7)}
                  onChange={(e) => setRule('hourly:' + e.target.value)}
                />
              </label>
              <label>
                结束日期（选填）
                <TemporalField
                  type="date"
                  min={form.planDate || undefined}
                  value={until?.slice(0, 10)}
                  onChange={(e) =>
                    setUntil(e.target.value ? e.target.value + 'T' + (until?.slice(11) || '23:59') : null)
                  }
                />
              </label>
              <label>
                结束时间（北京）
                <TemporalField
                  type="time"
                  disabled={!until}
                  value={until?.slice(11)}
                  onChange={(e) => setUntil(until.slice(0, 11) + (e.target.value || '23:59'))}
                />
              </label>
            </>
          )}
          {after && (
            <label>
              间隔天数
              <input
                type="number"
                min="1"
                max="365"
                required
                value={rule.slice(6)}
                onChange={(e) => setRule('after:' + e.target.value)}
              />
            </label>
          )}
        </div>
      )}
      {error && (
        <div className="warning" role="alert">
          {error}
        </div>
      )}
      {canEditRule && hourly && !error && <HourlyPreview record={record} form={form} draft={draft} />}
      {canEditRule && rule && !hourly && !error && (
        <RepeatPreview rule={rule} record={record} planDate={form.planDate} />
      )}
      {record.seriesId && (
        <>
          <ScopeNote record={record} status={form.status} draft={draft} />
          <RepeatHistory record={record} />
        </>
      )}
    </section>
  )
}
