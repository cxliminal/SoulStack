import React, { Suspense, useEffect, useRef, useState } from 'react'
import { CalendarPlus, ChevronRight } from 'lucide-react'
import { api, Busy, useStack } from './common'
import { lazyRoute } from './lazy-route.mjs'
import { PlanningPanel } from './deferred-panels'
import './day-answer.css'

const UndoPlan = lazyRoute(() => import('./calendar-capacity'), 'UndoPlan')

function ScheduleAction({ date, generatedOn, slot }) {
  const { data, tasks, lookup, paired, refresh, toast } = useStack()
  const [panel, show] = useState(null)
  const [batch, setBatch] = useState(null)
  const [checking, setChecking] = useState(false)
  const request = useRef(null)
  useEffect(() => () => request.current?.abort(), [])

  const task = lookup(slot.taskId)
  const available =
    !paired &&
    data.today === generatedOn &&
    data.planning?.hours &&
    task?.kind === 'task' &&
    task.status === 'active' &&
    !task.hidden &&
    !task.deletedAt &&
    task.version === slot.taskVersion &&
    !data.timeBlocks?.some((b) => b.taskId === task.id)

  async function review() {
    if (request.current || !available) return
    const controller = new AbortController()
    request.current = controller
    setChecking(true)
    try {
      // Never submit the saved answer. A later meeting, change in working
      // hours or elapsed time can invalidate even a very recent suggestion.
      const preview = await api(
        'planning/preview',
        {
          from: date,
          days: 1,
          tasks: [{ id: task.id, version: task.version }],
          useAI: false,
        },
        { signal: controller.signal },
      )
      if (controller.signal.aborted) return
      const next = preview.scheduled[0]
      if (
        next &&
        (next.start !== slot.start ||
          next.end !== slot.end ||
          preview.preferencesVersion !== slot.preferencesVersion)
      ) {
        preview.notice = '可用时段或工作时间已变化，请核对最新安排。'
      }
      show({ kind: 'auto', date, draft: { from: date, days: 1, selected: [task.id], preview } })
    } catch (error) {
      if (controller.signal.aborted) return
      toast(error.message)
      if (error.status === 409) await refresh()
    } finally {
      request.current = null
      if (!controller.signal.aborted) setChecking(false)
    }
  }

  function onSaved(path, payload, result) {
    if (path === 'preferences') {
      toast('已保存工作时间')
      show(panel.back)
    } else {
      setBatch(result)
      show(null)
    }
  }

  return (
    <>
      {available && !batch && (
        <button
          type="button"
          className="link small day-review"
          disabled={checking || !!panel}
          onClick={review}
        >
          <CalendarPlus size={14} aria-hidden="true" /> {checking ? '核对中…' : '预览排程'}
        </button>
      )}
      <Suspense fallback={<Busy />}>
        {panel && (
          <PlanningPanel key={panel.kind} panel={panel} items={tasks} show={show} onSaved={onSaved} />
        )}
        {batch && <UndoPlan batch={batch} setBatch={setBatch} />}
      </Suspense>
    </>
  )
}

export function DayAnswer({ plan }) {
  const { lookup } = useStack()
  // Older saved answers always concerned the day they were calculated.
  const generatedOn = plan.generatedOn || plan.date
  return (
    <>
      <section className="day-answer" aria-label="本机日程建议">
        <time dateTime={generatedOn + 'T' + plan.time}>
          本机计算 · {generatedOn} {plan.time}
        </time>
        <strong>{plan.headline}</strong>
        {plan.priorities.length > 0 && (
          <ol>
            {plan.priorities.map(({ id, title, reason }) => {
              const task = lookup(id)
              const available = task?.kind === 'task' && !task.hidden && !task.deletedAt
              const label = (
                <span>
                  {title}
                  {reason && <small>{reason}</small>}
                </span>
              )
              return (
                <li key={id}>
                  {available ? (
                    <a href={'#task/' + id}>
                      {label}
                      <ChevronRight size={15} aria-hidden="true" />
                    </a>
                  ) : (
                    label
                  )}
                </li>
              )
            })}
          </ol>
        )}
        {plan.details.map((line, i) => (
          <p key={i}>{line}</p>
        ))}
        <small>{plan.footer}</small>
      </section>
      {plan.slot && (
        <ScheduleAction key={plan.slot.taskId} date={plan.date} generatedOn={generatedOn} slot={plan.slot} />
      )}
    </>
  )
}
