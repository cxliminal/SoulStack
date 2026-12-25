import React, { useEffect, useState } from 'react'
import { Bell, Mic, X } from 'lucide-react'
import { useStack, go } from './common'
import { upcomingMeetings } from '../shared/meeting-reminders.mjs'
const Start = React.lazy(async () => ({ default: (await import('./meetings')).StartMeetingModal }))
const setting = 'soulstack.meeting-invites'
const key = 'soulstack.meeting-dismissed'
const changed = 'soulstack:meeting-invites'
function read(name) {
  try {
    return localStorage.getItem(name)
  } catch {
    return null
  }
}
function save(name, value) {
  try {
    localStorage.setItem(name, value)
  } catch {}
  window.dispatchEvent(new Event(changed))
}
function useSettings() {
  const [, update] = useState(0)
  useEffect(() => {
    const reload = () => update((v) => v + 1)
    window.addEventListener(changed, reload)
    window.addEventListener('storage', reload)
    return () => {
      window.removeEventListener(changed, reload)
      window.removeEventListener('storage', reload)
    }
  }, [])
  return read(setting) !== 'off'
}

export function MeetingReminderSettings() {
  const enabled = useSettings()
  return (
    <button
      type="button"
      className="outline"
      aria-pressed={enabled}
      title="临近开会时为有时间的会议待办显示录音入口。仅在工作台内提示。"
      onClick={() => save(setting, enabled ? 'off' : 'on')}
    >
      <Bell size={15} />
      录音提示{enabled ? '已开启' : '已关闭'}
    </button>
  )
}

export function QuickRecording({ onClose }) {
  return (
    <React.Suspense fallback={null}>
      <Start
        onClose={onClose}
        onCreated={(id) => {
          onClose()
          go('meetings/' + id)
        }}
      />
    </React.Suspense>
  )
}

export function MeetingReminder({ blocked }) {
  const { data } = useStack()
  const [now, setNow] = useState(Date.now)
  const [selected, setSelected] = useState(null)
  const enabled = useSettings()
  useEffect(() => {
    if (!enabled || blocked) return
    const tick = () => setNow(Date.now())
    tick()
    const interval = setInterval(tick, 30000)
    window.addEventListener('focus', tick)
    return () => {
      clearInterval(interval)
      window.removeEventListener('focus', tick)
    }
  }, [enabled, blocked])
  useEffect(() => {
    if (blocked) setSelected(null)
  }, [blocked])
  if (!enabled || blocked) return null
  if (selected)
    return (
      <React.Suspense fallback={null}>
        <Start
          initialTaskId={selected.task.id}
          initialTitle={selected.task.title}
          onClose={() => setSelected(null)}
          onCreated={(id) => {
            setSelected(null)
            go('meetings/' + id)
          }}
        />
      </React.Suspense>
    )
  const dismissed = (read(key) || '').split(',').filter(Boolean)
  const invite = upcomingMeetings(data, now).find((m) => !dismissed.includes(m.key))
  if (!invite) return null
  return (
    <aside className="media-dock top meeting-invite" aria-label="会议录音提示">
      <div className="media-restore">
        <Bell size={16} />
        <span>
          <small>
            {invite.clock} · {invite.started ? '会议已到时间' : '会议即将开始'}
          </small>
          <strong>{invite.task.title}</strong>
        </span>
      </div>
      <button type="button" className="outline" onClick={() => setSelected(invite)}>
        <Mic size={14} />
        准备录音
      </button>
      <button
        type="button"
        className="link"
        aria-label="本次不再提示"
        onClick={() => save(key, [...dismissed.slice(-24), invite.key].join(','))}
      >
        <X size={15} />
      </button>
    </aside>
  )
}
