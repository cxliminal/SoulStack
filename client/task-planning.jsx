import React, { useEffect, useRef, useState } from 'react'
import { CalendarClock, GripVertical, X } from 'lucide-react'
import { DateTime } from 'luxon'
import { analyzeDay } from '../shared/planning.mjs'
import { api, useStack } from './common'
import { TemporalField } from './temporal-field'
import './task-planning.css'

function duration(minutes) {
  const hours = Math.floor(minutes / 60)
  return [hours && hours + 'h', minutes % 60 && (minutes % 60) + 'm'].filter(Boolean).join('')
}

const minuteOfDay = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))

export function TaskLoad({ events, compact = false }) {
  // A reminder and a deadline can have separate entries for the same task.
  const plans = events.filter((ev) => ev.kind === 'task' && ev.subType === 'plan' && ev.status === 'active')
  if (!plans.length) return compact ? null : <span>当天待做 0 项</span>
  let minutes = 0,
    unknown = 0
  for (const { record, block } of plans) {
    if (record.estimateMinutes) minutes += record.estimateMinutes
    else if (block) minutes += minuteOfDay(block.end) - minuteOfDay(block.start)
    else unknown++
  }
  const label = [
    '待做 ' + plans.length + ' 项',
    minutes && '预计 ' + duration(minutes),
    unknown && unknown + ' 项未估时',
  ]
    .filter(Boolean)
    .join(' · ')
  return compact ? (
    <span className="task-day-load" title={label} aria-label={label}>
      {plans.length}项{minutes > 0 && ' · ' + duration(minutes) + (unknown ? '+' : '')}
    </span>
  ) : (
    <span>{label}</span>
  )
}

function conflictingEntry(block, date, data) {
  if (!block || block.date === date) return null
  const analysis = analyzeDay({
    date,
    blocks: data.timeBlocks,
    meetings: data.meetings,
    now: DateTime.now().setZone('Asia/Shanghai').toISO(),
  })
  return analysis.occupied.find((item) => item.start < block.end && item.end > block.start)
}

export function useTaskPlanning({ items, date, eventsFor, onChange, onReserve, onDay }) {
  const { data, openMenu, write, toast, refresh } = useStack()
  const active = items.filter((task) => task.status === 'active')
  const unplanned = active.filter((task) => !task.planDate)
  const [choice, choose] = useState(null)
  const selected = active.find((task) => task.id === choice)
  const blockFor = (task) => data.timeBlocks?.find((b) => b.taskId === task.id)
  const block = selected && blockFor(selected)
  const conflict = conflictingEntry(block, date, data)
  const [saving, setSaving] = useState(false)
  const drag = useRef(null)
  const [over, setOver] = useState(null)
  const dateField = useRef(null)

  useEffect(() => {
    if (choice && !selected) choose(null)
    else if (choice) dateField.current?.querySelector('input')?.focus({ preventScroll: true })
  }, [choice, !!selected])

  async function save(task, planDate) {
    if (saving || task.planDate === planDate) return
    setSaving(true)
    try {
      const linked = blockFor(task)
      if (linked) {
        // Recheck both versions and occupancy atomically, even if a new
        // appointment appeared while the user was confirming the move.
        const { id, version, start, end } = linked
        await api('planning/block', {
          id,
          version,
          start,
          end,
          date: planDate,
          taskId: task.id,
          taskVersion: task.version,
        })
        await refresh()
        toast('已移动待办和时间块 · ' + planDate + ' ' + start + '–' + end)
      } else {
        await write(task, 'update', { planDate })
      }
      choose(null)
    } catch (error) {
      toast(error.message)
      await refresh()
    } finally {
      setSaving(false)
    }
  }

  function clearDrag() {
    drag.current = null
    setOver(null)
  }
  function draggable(task) {
    if (saving || selected || task.status !== 'active') return {}
    return {
      draggable: true,
      onDragStart(e) {
        drag.current = task
        e.dataTransfer.effectAllowed = 'move'
        e.dataTransfer.setData('application/x-soulstack-task', task.id)
      },
      onDragEnd: clearDrag,
    }
  }
  function cellProps(iso, start) {
    const target = start ? iso + 'T' + start : iso
    return {
      'data-plan-target': over === target || undefined,
      onDragOver(e) {
        if (!drag.current) return
        e.preventDefault()
        e.dataTransfer.dropEffect = 'move'
        setOver(target)
      },
      onDragLeave(e) {
        if (!e.currentTarget.contains(e.relatedTarget)) setOver(null)
      },
      onDrop(e) {
        const task = drag.current
        if (!task) return
        e.preventDefault()
        clearDrag()
        if (!start && task.planDate === iso) return
        if (!active.some((t) => t.id === task.id && t.version === task.version)) {
          toast('这条待办已变化，请重新排期。')
          return
        }
        onChange(iso)
        if (start) {
          onReserve({ kind: 'block', date: iso, task, slot: { start }, block: blockFor(task) })
          return
        }
        // Show the exact time to be moved before updating a reserved day.
        if (blockFor(task) || (task.dueDate && iso > task.dueDate)) choose(task.id)
        else save(task, iso)
      },
    }
  }

  function eventProps(ev) {
    if (ev.kind !== 'task') return
    return {
      onContextMenu: (e) => openMenu(e, 'task', ev.record),
      ...(ev.subType === 'plan' ? draggable(ev.record) : {}),
    }
  }
  const late = selected?.dueDate && date > selected.dueDate
  const adjust = active.find((task) => task.planDate === date) || unplanned[0] || active[0]
  const strip = (
    <div className="task-plan-strip">
      <div className="task-plan-summary">
        <button
          type="button"
          className="link"
          aria-label={'查看 ' + date + ' 的当日日程'}
          onClick={() => onDay(date)}
        >
          <time dateTime={date}>{date.slice(5).replace('-', '/')}</time>
        </button>
        <span role="status">
          {items.length && items.every((t) => t.status === 'cancelled') ? (
            '已取消的待办不参与排期'
          ) : (
            <TaskLoad events={eventsFor(date)} />
          )}
        </span>
        {adjust && !selected && (
          <button type="button" className="link" disabled={saving} onClick={() => choose(adjust.id)}>
            <CalendarClock size={14} /> 调整排期
          </button>
        )}
      </div>
      {selected ? (
        <form
          className="task-plan-form"
          aria-label="调整待办排期"
          onSubmit={(e) => {
            e.preventDefault()
            if (!conflict) save(selected, date)
          }}
        >
          <select
            aria-label="选择要排期的待办"
            value={selected.id}
            disabled={saving}
            onChange={(e) => choose(e.target.value)}
          >
            {active.map((task) => (
              <option key={task.id} value={task.id}>
                {task.planDate || '待排'} · {task.title}
              </option>
            ))}
          </select>
          <span ref={dateField}>
            <TemporalField
              type="date"
              required
              aria-label="新计划日期"
              value={date}
              disabled={saving}
              onChange={(e) => {
                if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) onChange(e.target.value)
              }}
            />
          </span>
          <button
            type="submit"
            className="primary"
            disabled={saving || !!conflict || date === selected.planDate}
          >
            {saving ? '保存中' : block ? '一起移动' : '确认排期'}
          </button>
          <button
            type="button"
            className="icon"
            aria-label="取消调整排期"
            disabled={saving}
            onClick={() => choose(null)}
          >
            <X size={16} />
          </button>
          <div className="task-plan-info" aria-live="polite">
            {block && (
              <span>
                时间块 {block.start}–{block.end} 将同步移动
              </span>
            )}
            {conflict && (
              <strong>
                与「{conflict.title}」{conflict.start}–{conflict.end} 冲突，请换一天或编辑时间块
              </strong>
            )}
            {late && <strong>计划日期晚于截止日 {selected.dueDate}</strong>}
            <span>{selected.seriesActive ? '仅调整本次，' : ''}截止日和提醒不变</span>
          </div>
        </form>
      ) : (
        unplanned.length > 0 && (
          <div className="task-plan-queue" role="region" aria-label="待排期">
            <span>
              待排 {unplanned.length}
              <small>拖到日期或点选</small>
            </span>
            <div data-scroll-pane="unplanned">
              {unplanned.map((task) => (
                <button
                  type="button"
                  key={task.id}
                  disabled={saving}
                  title={task.title + (task.dueDate ? ' · ' + task.dueDate + ' 截止' : '')}
                  data-priority={task.priority}
                  {...draggable(task)}
                  onClick={() => choose(task.id)}
                  onContextMenu={(e) => openMenu(e, 'task', task)}
                >
                  <GripVertical size={13} />
                  {task.priority === 'high' && <small className="cal-priority">高</small>}
                  <span className="truncate">{task.title}</span>
                  {task.estimateMinutes && <small>{duration(task.estimateMinutes)}</small>}
                  {task.dueDate && <small>{task.dueDate.slice(5)} 截止</small>}
                </button>
              ))}
            </div>
          </div>
        )
      )}
    </div>
  )
  return {
    strip,
    eventProps,
    cellProps: (iso) => cellProps(iso),
    slotProps: cellProps,
  }
}
