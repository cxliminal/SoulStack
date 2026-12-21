// Alarm timestamps are Beijing wall times. Keep them separate from event dates:
// a lead notification must not move a task into today's work.
export const isUpcoming = (r) => r.status === 'pending' || r.status === 'sending'
const byTime = (a, b) => a.time.localeCompare(b.time)

export function recordReminders(record) {
  const manual = record.remindAt || record.reminder?.time
  const rows = (record.autoReminders || []).filter((r) => r.time && r.status !== 'void' && r.time !== manual)
  if (manual) rows.push({ status: 'pending', ...record.reminder, time: manual, label: '手动提醒' })
  return rows.sort(byTime)
}

export function nextReminder(record) {
  return recordReminders(record).find(isUpcoming)
}

// For a finished reminder retain its last receipt in the list and search preview.
export function displayReminder(record) {
  const rows = recordReminders(record)
  return rows.find(isUpcoming) || rows.at(-1)
}

export function workspaceReminders({ records, timeBlocks = [], birthdays = [] }) {
  const rows = []
  const names = new Map()
  function append(record, kind) {
    for (const alert of recordReminders(record)) {
      rows.push({
        ...alert,
        key: [kind, record.id, alert.id || alert.time].join('/'),
        id: record.id,
        kind,
        title: record.title,
        date: record.date,
        channelIds: record.notifyChannelIds ?? null,
      })
    }
  }
  for (const record of records) {
    if (record.deletedAt || record.hidden) continue
    if (record.kind === 'person') names.set(record.id, record.title)
    if (record.status === 'active' && ['task', 'project', 'milestone'].includes(record.kind)) {
      append(record, record.kind)
    }
  }
  for (const block of timeBlocks) if (!block.taskId) append(block, 'block')
  for (const b of birthdays) {
    const alerts = b.upcoming?.length ? b.upcoming : b.nextAlert ? [{ time: b.nextAlert }] : []
    for (const { days, time } of alerts) {
      rows.push({
        key: ['birthday', b.personId, b.fieldId, time].join('/'),
        id: b.personId,
        kind: 'birthday',
        title: (names.get(b.personId) || '联系人') + ' · 生日提醒',
        label: days == null ? '' : days ? '提前 ' + days + ' 天' : '生日当天',
        time,
        status: 'pending',
      })
    }
  }
  return rows.sort(byTime)
}
