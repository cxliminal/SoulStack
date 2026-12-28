import React from 'react'
import { autoReminderPlan } from '../shared/auto-reminders.mjs'
import { isInQuietHours } from '../shared/quiet-hours.mjs'
import { formatDate, reminderNames, useStack } from './common'
import './auto-reminders.css'

// These are already Beijing wall times, including in a browser in another zone.
const stamp = (value) => value.replace('T', ' ')

function deliveryNotice(hub, permission, channelIds, times) {
  if (!times.length) return ''
  const route = hub?.routes?.find((r) => r.scenario === 'task')
  if (route?.enabled === false) return '「消息通知」中的待办提醒已静音。'
  const ids = channelIds ?? route?.channelIds
  const targets = hub?.channels?.filter((c) => c.enabled && ids?.includes(c.id))
  if (ids && !targets?.length) return '当前没有可用的推送通道，请在「消息通知」中检查待办提醒。'
  if (permission?.status !== 'granted' && !targets?.some((c) => !c.isBuiltin))
    return permission?.detail || '请在「消息通知」中检查 macOS 通知权限。'
  const quiet = hub?.settings
  if (
    quiet?.quietHoursEnabled &&
    !targets?.some((c) => c.bypassQuietHours) &&
    times.some((time) => isInQuietHours(time.slice(11, 16), quiet.quietStart, quiet.quietEnd))
  )
    return '免打扰时段内的提醒将跳过。'
  return ''
}

function emptySchedule(record) {
  if (record.status !== 'active') return '此项已结束，不再发送提醒。'
  if (record.repeatRule?.startsWith('hourly:') && record.remindAt)
    return '按手动设置的时间提醒，每次只通知一次。'
  if (record.autoRemind === false) {
    if (record.tags?.includes('生日祝福')) return '可在人脉中查看或调整生日提醒。'
    return record.remindAt ? '手动提醒仍然保留。' : ''
  }
  if (!record.planDate && !record.dueDate && !record.remindAt)
    return record.kind === 'task' ? '设置日期或时间后自动安排。' : '设置截止日期后自动安排。'
  return '当前没有待发送的自动提醒。'
}

export function AutoReminders({ record, draft, block, scope, disabled, onChange }) {
  const { data, permission, lookup } = useStack()
  const item = draft ? { ...record, ...draft } : record
  const active = item.status === 'active'
  const enabled = item.autoRemind !== false
  const parent = item.kind === 'milestone' && item.projectId && lookup(item.projectId)
  const paused = parent && (parent.deletedAt || parent.status !== 'active')
  const rows = paused ? [] : draft ? autoReminderPlan(item, { block }) : record.autoReminders || []
  const times = rows.filter((r) => !r.status || r.status === 'pending').map((r) => r.time)
  if (item.remindAt && (item.remindAt !== record.remindAt || record.reminder?.status === 'pending'))
    times.push(item.remindAt)
  const warning = active && deliveryNotice(data.notifications, permission, item.notifyChannelIds, times)
  const hint =
    paused && active && enabled
      ? '关联项目已结束或移入回收站，里程碑提醒暂停。'
      : !rows.length && emptySchedule(item)
  return (
    <div className="auto-reminders">
      <div className="line wrap">
        <label className="auto-remind-toggle">
          <input
            type="checkbox"
            checked={enabled}
            disabled={disabled || !active}
            onChange={(e) => onChange(e.target.checked)}
          />
          自动提醒
        </label>
        {scope && <span>{scope === 'series' ? '整个系列' : '仅这次'}</span>}
      </div>
      <div aria-live="polite" className="auto-remind-plan">
        {hint && <p>{hint}</p>}
        {rows.length > 0 && (
          <>
            <p>
              按 <time dateTime={rows[0].eventAt}>{stamp(rows[0].eventAt)}</time> 计算（北京）
            </p>
            <ul aria-label={draft ? '自动提醒预览' : '自动提醒记录'}>
              {rows.map((row) => (
                <li key={row.id || row.time}>
                  <time dateTime={row.time}>{stamp(row.time)}</time>
                  <span>{row.label}</span>
                  {row.status && <span>{reminderNames[row.status]}</span>}
                  {row.sentAt && (
                    <small>
                      {row.delayed ? '延迟补发' : '发送时间'} · {formatDate(row.sentAt, true)}
                    </small>
                  )}
                  {row.error && <small>{row.error}</small>}
                </li>
              ))}
            </ul>
          </>
        )}
        {active && enabled && item.remindAt && !item.repeatRule?.startsWith('hourly:') && (
          <p>手动提醒单独保留，同一时刻只提醒一次。</p>
        )}
        {warning && <p className="warning">{warning}</p>}
      </div>
    </div>
  )
}
