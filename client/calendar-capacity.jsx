import React, { useEffect, useState, useMemo } from 'react'
import { DateTime } from 'luxon'
import { AlertTriangle, CalendarPlus, ChevronRight, Undo2 } from 'lucide-react'
import { api, useStack } from './common'
import { analyzeDay, DEFAULT_HOURS } from '../shared/planning.mjs'
import './calendar-planning.css'

export const zone = 'Asia/Shanghai'
const here = () => DateTime.now().setZone(zone).toFormat("yyyy-MM-dd'T'HH:mm")
export const formatMinutes = (m) =>
  [m >= 60 && Math.floor(m / 60) + ' 小时', (m % 60 || !m) && (m % 60) + ' 分钟'].filter(Boolean).join(' ')
export const formatSpan = (s) => s.start + '–' + s.end
export function planningOptions(data, now) {
  return {
    blocks: data.timeBlocks,
    meetings: data.meetings,
    holidays: data.holidays,
    hours: data.planning?.hours ?? DEFAULT_HOURS,
    now,
  }
}
export function usePlanningTime() {
  const [now, set] = useState(here)
  useEffect(() => {
    const tick = () => set(here())
    const timer = setInterval(tick, 15000)
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  return now
}

export function DayCapacity({ date, show }) {
  const { data } = useStack()
  const now = usePlanningTime()
  const day = useMemo(() => analyzeDay({ ...planningOptions(data, now), date }), [data, date, now])
  const summary = !day.working
    ? '休息日'
    : date < data.today
      ? '已占用 ' + formatMinutes(day.busyMinutes)
      : '空闲 ' + formatMinutes(day.freeMinutes)
  return (
    <section className="capacity" aria-label="当日时间规划">
      <div className="capacity-line">
        <button
          className="capacity-heading"
          onClick={() => show({ kind: 'analysis', date })}
          aria-label={'空闲时间分析，' + summary}
        >
          <strong>{summary}</strong>
          <ChevronRight size={15} />
        </button>
        <button type="button" className="outline" onClick={() => show({ kind: 'block', date })}>
          <CalendarPlus size={14} />
          时间块
        </button>
      </div>
      {day.conflicts.length > 0 && (
        <button className="conflict-count" onClick={() => show({ kind: 'analysis', date })}>
          <AlertTriangle size={14} />
          {day.conflicts.length} 处时间冲突 · 查看
        </button>
      )}
      {day.free.length > 0 && (
        <div className="capacity-slots">
          {day.free.slice(0, 2).map((s) => (
            <button
              key={s.start}
              title="在空闲时段安排时间块"
              onClick={() => show({ kind: 'block', date, slot: s })}
            >
              {formatSpan(s)}
            </button>
          ))}
          {day.free.length > 2 && (
            <button onClick={() => show({ kind: 'analysis', date })}>+{day.free.length - 2}</button>
          )}
        </div>
      )}
    </section>
  )
}

export function UndoPlan({ batch, setBatch }) {
  const { refresh, toast } = useStack()
  const [busy, setBusy] = useState(false)
  async function undo() {
    setBusy(true)
    try {
      await api('planning/undo', batch)
      await refresh()
      setBatch(null)
      toast('已撤销这次排程')
    } catch (e) {
      toast(e.message)
      await refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="plan-undo lens" data-lens="">
      <span>已写入 {batch.blocks.length} 个时间块</span>
      <button className="outline" disabled={busy} onClick={undo}>
        <Undo2 size={14} />
        撤销本次排程
      </button>
      <button disabled={busy} onClick={() => setBatch(null)}>
        关闭
      </button>
    </div>
  )
}
