import React, { useState } from 'react'
import { ChevronDown, Repeat2 } from 'lucide-react'
import { DateTime } from 'luxon'
import { nextDate, repeatLabel, validRule } from '../shared/recurrence.mjs'
import { isChineseWorkday } from '../shared/holidays.mjs'
import { formatDate, useStack } from './common'
import { TaskStatusBadge } from './task-status'
import './recurrence.css'

export function RepeatMark({ record }) {
  if (!record.seriesId) return null
  return (
    <span className="repeat-mark">
      <Repeat2 size={15} />
      {record.repeatRule ? repeatLabel(record.repeatRule) : '重复待办'}
      {!record.seriesActive && ' · 已停止'}
    </span>
  )
}

export function useRecurrence(record, form, selection) {
  const { data } = useStack()
  const [rule, setRule] = useState(record.repeatRule ?? null)
  const localChoice = useState('once')
  const [choice, setChoice] = selection ?? localChoice
  const task = record.kind === 'task'
  const active = task && record.seriesId && record.seriesActive && record.status === 'active'
  const canChooseScope = active && form.status !== 'completed'
  const scope = canChooseScope ? choice : 'once'
  const canEditRule = task && form.status === 'active' && (!record.seriesId || scope === 'series')
  const required = canEditRule ? !!rule : !!active
  const changedRule = canEditRule && rule !== (record.repeatRule ?? null)
  let error = ''
  if (required && !form.planDate) error = '请先为重复待办选择计划日期。'
  else if (canEditRule && rule === 'weekdays' && (changedRule || form.planDate !== record.planDate)) {
    if (DateTime.fromISO(form.planDate).weekday > 5) error = '请将起始日期设在周一至周五。'
  } else if (canEditRule && rule === 'cn_workdays' && (changedRule || form.planDate !== record.planDate)) {
    if (!isChineseWorkday(form.planDate, data?.holidays)) error = '请将起始日期设在中国法定工作日。'
  } else if (canEditRule && rule && !validRule(rule)) error = '间隔天数需为 1 到 365 的整数。'
  return {
    rule,
    setRule,
    scope,
    setChoice,
    canChooseScope,
    canEditRule,
    required,
    error,
    // A rule draft is private to the series selection, even after toggling back to this occurrence.
    fields: changedRule ? { repeatRule: rule } : {},
    metadata: active ? { repeatScope: scope, seriesVersion: record.seriesVersion } : {},
  }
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
  if (status === 'cancelled') return <p>只取消这次，后续仍会继续。</p>
  if (status === 'completed') return <p>只完成这次，后续仍会继续。</p>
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
              <time dateTime={item.planDate}>{item.planDate || item.occurrenceDate}</time>
              {item.id === record.id && ' · 本次'}
            </span>
            <TaskStatusBadge task={item} today={data.today} />
            {item.completedAt && (
              <span>
                实际完成 <time dateTime={item.completedAt}>{formatDate(item.completedAt, true)}</time>
              </span>
            )}
            {item.planDate && item.occurrenceDate !== item.planDate && (
              <span>原计划 {item.occurrenceDate}</span>
            )}
          </li>
        ))}
      </ul>
    </details>
  )
}

export function Recurrence({ record, form, draft }) {
  const { rule, setRule, scope, setChoice, canChooseScope, canEditRule, error } = draft
  const after = rule?.startsWith('after:')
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
      {canEditRule && (
        <div className="repeat-fields">
          <label>
            重复
            <select
              aria-label="重复"
              value={after ? 'after' : rule || ''}
              onChange={(e) => setRule(e.target.value === 'after' ? 'after:3' : e.target.value || null)}
            >
              <option value="">不重复</option>
              {['daily', 'weekdays', 'cn_workdays', 'weekly', 'monthly'].map((value) => (
                <option key={value} value={value}>
                  {repeatLabel(value)}
                </option>
              ))}
              <option value="after">完成后间隔重复</option>
            </select>
          </label>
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
      {canEditRule && rule && !error && (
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
