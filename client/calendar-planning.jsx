import React, { useEffect, useMemo, useRef, useState } from 'react'
import { DateTime } from 'luxon'
import { AlertTriangle, CalendarPlus, ChevronRight, Settings2, Sparkles, Undo2 } from 'lucide-react'
import { api, go, Modal, useStack } from './common'
import { TemporalField } from './temporal-field'
import { analyzeDay, analyzeDays, DEFAULT_HOURS } from '../shared/planning.mjs'
import { autoReminderPlan } from '../shared/auto-reminders.mjs'
import './calendar-planning.css'

const zone = 'Asia/Shanghai'
const here = () => DateTime.now().setZone(zone).toFormat("yyyy-MM-dd'T'HH:mm")
const fmt = (m) =>
  [m >= 60 && Math.floor(m / 60) + ' 小时', (m % 60 || !m) && (m % 60) + ' 分钟'].filter(Boolean).join(' ')
const plus = (start, minutes) => {
  if (!start) return ''
  const n = Math.min(1439, +start.slice(0, 2) * 60 + +start.slice(-2) + minutes)
  return String(Math.floor(n / 60)).padStart(2, '0') + ':' + String(n % 60).padStart(2, '0')
}
const span = (s) => s.start + '–' + s.end
const dayAt = (date, n) => DateTime.fromISO(date, { zone }).plus({ days: n }).toISODate()
function options(data, now) {
  return {
    blocks: data.timeBlocks,
    meetings: data.meetings,
    holidays: data.holidays,
    hours: data.planning?.hours ?? DEFAULT_HOURS,
    now,
  }
}
function useNow() {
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
  const now = useNow()
  const day = useMemo(() => analyzeDay({ ...options(data, now), date }), [data, date, now])
  const summary = !day.working
    ? '休息日'
    : date < data.today
      ? '已占用 ' + fmt(day.busyMinutes)
      : '空闲 ' + fmt(day.freeMinutes)
  return (
    <section className="capacity" aria-label="当日时间规划">
      <div className="capacity-line">
        <button
          className="capacity-heading"
          onClick={() => show({ kind: 'analysis', date })}
          aria-label="空闲时间分析"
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
              {span(s)}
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

function TimePair({ value, onChange, keys = ['start', 'end'], names = ['开始时间', '结束时间'] }) {
  return (
    <div className="plan-pair">
      {keys.map((key, i) => (
        <label key={key}>
          {names[i]}
          <TemporalField
            type="time"
            required
            aria-label={names[i]}
            value={value[key]}
            onChange={(e) => onChange(key, e.target.value)}
          />
        </label>
      ))}
    </div>
  )
}
function PlanDate({ value, set, label = '日期', min }) {
  return (
    <label>
      {label}
      <TemporalField
        type="date"
        required
        min={min}
        aria-label={label}
        value={value}
        onChange={(e) => set(e.target.value)}
      />
    </label>
  )
}
function ActionError({ error }) {
  return error ? (
    <div className="plan-warning" role="alert">
      {error}
    </div>
  ) : null
}

function WorkHours({ save, busy, error }) {
  const { data } = useStack()
  const [initial] = useState(data.planning)
  const [hours, set] = useState(initial.hours)
  const update = (key, val) => set((h) => ({ ...h, [key]: val }))
  return (
    <form
      className="planning-body"
      onSubmit={(e) => {
        e.preventDefault()
        save('preferences', { hours, version: initial.version })
      }}
    >
      <TimePair value={hours} onChange={update} names={['工作开始', '工作结束']} />
      <label className="plan-check">
        <input
          type="checkbox"
          checked={!!hours.breakStart}
          onChange={(e) =>
            set({
              ...hours,
              breakStart: e.target.checked ? '12:00' : '',
              breakEnd: e.target.checked ? '13:00' : '',
            })
          }
        />
        预留午休
      </label>
      {hours.breakStart && (
        <TimePair
          value={hours}
          onChange={update}
          keys={['breakStart', 'breakEnd']}
          names={['午休开始', '午休结束']}
        />
      )}
      <label className="plan-check">
        <input
          type="checkbox"
          checked={hours.workdaysOnly}
          onChange={(e) => update('workdaysOnly', e.target.checked)}
        />
        仅在工作日排程，遵循节假日与调休设置
      </label>
      <label>
        未填写预计时长时使用（分钟）
        <input
          type="number"
          min="1"
          max="720"
          required
          value={hours.defaultMinutes || ''}
          onChange={(e) => update('defaultMinutes', Number(e.target.value))}
        />
      </label>
      <p>空闲分析与自动排程都使用这些设置。手动时间块可安排在任意时段。</p>
      <ActionError error={error} />
      <button disabled={busy} className="primary">
        保存工作时间
      </button>
    </form>
  )
}

function BlockForm({ panel, save, busy, error, items }) {
  const { data, tasks } = useStack()
  const now = useNow()
  const { block, slot } = panel
  const [id] = useState(() => block?.id || crypto.randomUUID())
  const [date, setDate] = useState(panel.date)
  const [title, setTitle] = useState(block?.title || '')
  const [autoRemind, setAutoRemind] = useState(block?.autoRemind !== false)
  const [task, setTask] = useState(() => panel.task || tasks.find((t) => t.id === block?.taskId))
  const day = useMemo(
    () => analyzeDay({ ...options(data, now), date: date || panel.date }),
    [data, now, date, panel.date],
  )
  const duration = task?.estimateMinutes || data.planning.hours.defaultMinutes
  const [range, setRange] = useState(() => {
    if (block && slot) {
      const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))
      return { start: slot.start, end: plus(slot.start, minutes(block.end) - minutes(block.start)) }
    }
    const gap = slot || day.free.find((s) => s.minutes >= duration) || day.free[0]
    const start = block?.start || gap?.start || data.planning.hours.start
    return { start, end: block?.end || plus(start, Math.min(duration, gap?.minutes ?? duration)) }
  })
  const { start, end } = range
  const alerts = task
    ? autoReminderPlan({ ...task, planDate: date }, { block: { start } })
    : autoReminderPlan({ kind: 'block', date, start, autoRemind })
  const conflicts = day.occupied.filter((b) => b.id !== id && b.start < end && b.end > start)
  const locked = task && task.status !== 'active'
  const [confirmed, confirm] = useState('')
  const [deleting, remove] = useState(false)
  const token = JSON.stringify([date, start, end, ...conflicts])
  const reserved = useMemo(() => new Set(data.timeBlocks.map((b) => b.taskId)), [data.timeBlocks])
  const candidates = items.filter((t) => t.status === 'active' && !reserved.has(t.id))
  function changeTask(id) {
    const target = candidates.find((t) => t.id === id)
    setTask(target)
    if (target?.estimateMinutes) setRange({ start, end: plus(start, target.estimateMinutes) })
  }
  function submit(e) {
    e.preventDefault()
    if (deleting || locked || (conflicts.length && confirmed !== token)) return
    save('block', {
      id,
      version: block?.version,
      date,
      start,
      end,
      ...(task ? { taskId: task.id, taskVersion: task.version } : { title, autoRemind }),
      confirmed: confirmed === token ? conflicts.map((b) => b.id) : [],
    })
  }
  return (
    <form className="planning-body" onSubmit={submit}>
      {block ? (
        task && <strong>关联待办 · {task.title}</strong>
      ) : (
        <label>
          关联待办
          <select value={task?.id || ''} onChange={(e) => changeTask(e.target.value)}>
            <option value="">独立时间块</option>
            {candidates.map((t) => (
              <option key={t.id} value={t.id}>
                {t.title}
                {t.planDate ? ' · ' + t.planDate : ''}
              </option>
            ))}
          </select>
        </label>
      )}
      {!task && (
        <label>
          名称
          <input
            required
            maxLength={500}
            placeholder="例如，专心写脚本"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>
      )}
      {task && (
        <p>
          {task.planDate && task.planDate !== date ? '原计划日为 ' + task.planDate + '。' : ''}
          保存后同步这次待办的计划日，保留截止和提醒时间。
          {task.estimateMinutes ? '预计 ' + fmt(task.estimateMinutes) + '。' : ''}
        </p>
      )}
      <PlanDate value={date} set={setDate} />
      <TimePair value={range} onChange={(key, value) => setRange({ ...range, [key]: value })} />
      <div className="plan-shortcuts">
        {[15, 30, 60, 90, 120].map((m) => (
          <button
            key={m}
            className="outline"
            type="button"
            disabled={!start}
            onClick={() => setRange({ start, end: plus(start, m) })}
          >
            {m} 分钟
          </button>
        ))}
      </div>
      {start >= end && <p role="alert">结束时间应晚于开始时间，跨日请分两段安排。</p>}
      {!task && (
        <label className="plan-check">
          <input type="checkbox" checked={autoRemind} onChange={(e) => setAutoRemind(e.target.checked)} />
          自动提醒
        </label>
      )}
      {task && <p>自动提醒跟随关联待办，可在待办详情中调整。</p>}
      {alerts.length > 0 && start < end && (
        <p>自动提醒（北京） · {alerts.map((a) => a.time.slice(5).replace('T', ' ')).join('、')}</p>
      )}
      {date && day.free.length > 0 && (
        <div className="plan-shortcuts">
          <span>可用时段</span>
          {day.free.map((s) => (
            <button
              key={s.start}
              type="button"
              className="outline"
              onClick={() => setRange({ start: s.start, end: plus(s.start, Math.min(s.minutes, duration)) })}
            >
              {span(s)}
            </button>
          ))}
        </div>
      )}
      {task?.dueDate && task.dueDate < date && (
        <div className="plan-warning">所选日期晚于截止日 {task.dueDate}</div>
      )}
      {!!conflicts.length && start < end && (
        <div className="plan-warning" role="alert">
          <strong>时间冲突</strong>
          {conflicts.map((c) => (
            <div key={c.id}>
              {span(c)} · {c.title}
            </div>
          ))}
          <label className="plan-check">
            <input
              type="checkbox"
              checked={confirmed === token}
              onChange={(e) => confirm(e.target.checked ? token : '')}
            />
            仍然保留重叠时段
          </label>
        </div>
      )}
      {locked && <p>已完成的待办需重新开启才能调整时间。</p>}
      <ActionError error={error} />
      {deleting ? (
        <div className="plan-warning">
          确认删除这个时间块？{task && '待办及其计划日期会保留。'}
          <div className="plan-shortcuts">
            <button type="button" className="outline" disabled={busy} onClick={() => remove(false)}>
              取消
            </button>
            <button
              type="button"
              className="danger"
              disabled={busy}
              onClick={() => save('remove', { id, version: block.version, taskVersion: block.taskVersion })}
            >
              确认删除
            </button>
          </div>
        </div>
      ) : (
        <div className="plan-buttons plan-cta">
          {block && (
            <button type="button" className="outline" disabled={busy} onClick={() => remove(true)}>
              删除时间块
            </button>
          )}
          <button
            type="submit"
            className="primary"
            disabled={
              busy ||
              locked ||
              start >= end ||
              (!task && !title.trim()) ||
              (!!conflicts.length && confirmed !== token)
            }
          >
            保存时间块
          </button>
        </div>
      )}
    </form>
  )
}

function Availability({ date, show }) {
  const { data } = useStack()
  const now = useNow()
  const days = useMemo(
    () => analyzeDays({ ...options(data, now), dates: Array.from({ length: 7 }, (_, i) => dayAt(date, i)) }),
    [data, date, now],
  )
  const hours = data.planning.hours
  const free = days.reduce((sum, d) => sum + d.freeMinutes, 0)
  const conflicts = days.reduce((sum, d) => sum + d.conflicts.length, 0)
  return (
    <div className="planning-body">
      <div className="plan-buttons">
        <strong>
          7 天空闲 {fmt(free)} · {conflicts} 处冲突
        </strong>
        <button className="outline" onClick={() => show({ kind: 'hours', date })}>
          <Settings2 size={15} />
          工作时间
        </button>
      </div>
      <p>
        {span(hours)}
        {hours.breakStart && '，午休 ' + hours.breakStart + '–' + hours.breakEnd}
        {hours.workdaysOnly ? '，仅工作日' : ''}
        。空闲扣除已过去的时间、时间块和有时长的会议，重叠只扣一次。提醒和全天事项不占时。
      </p>
      {days.map((d) => (
        <section key={d.date} className="plan-day">
          <div className="plan-buttons">
            <strong>
              {d.date} 周{'一二三四五六日'[DateTime.fromISO(d.date, { zone }).weekday - 1]}
            </strong>
            <span>
              {d.working ? '占用 ' + fmt(d.busyMinutes) + ' · 空闲 ' + fmt(d.freeMinutes) : '休息日'}
            </span>
          </div>
          {d.conflicts.map(({ a, b, start, end }) => (
            <div className="plan-warning" key={a.id + b.id}>
              {start}–{end} 冲突 · {a.title} 与 {b.title}
            </div>
          ))}
          {d.occupied.map((o) => (
            <button
              className="plan-occupied"
              key={o.id}
              onClick={() =>
                o.kind === 'meeting'
                  ? go('meetings/' + o.id)
                  : show({ kind: 'block', block: data.timeBlocks.find((b) => b.id === o.id), date: d.date })
              }
            >
              <time>{span(o)}</time>
              <span>{o.title}</span>
              <ChevronRight size={15} />
            </button>
          ))}
          <div className="plan-shortcuts">
            {d.free.map((s) => (
              <button
                key={s.start}
                className="outline"
                onClick={() => show({ kind: 'block', date: d.date, slot: s })}
              >
                <CalendarPlus size={14} />
                {span(s)}
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  )
}

function AutoSchedule({ date, save, busy, error, show, panel, resetError, items }) {
  const { data, refresh } = useStack()
  const draft = panel.draft ?? {}
  const [from, setFrom] = useState(draft.from ?? (date < data.today ? data.today : date))
  const [days, setDays] = useState(draft.days ?? 7)
  const [selected, select] = useState(draft.selected ?? [])
  const [instruction, setInstruction] = useState(draft.instruction ?? '')
  const [search, setSearch] = useState(draft.search ?? '')
  const [loading, setLoading] = useState('')
  const [issue, setIssue] = useState('')
  const [plan, setPlan] = useState(null)
  const [checked, setChecked] = useState([])
  const running = useRef(null)
  useEffect(() => () => running.current?.abort(), [])
  const { hours } = data.planning
  const eligible = useMemo(() => {
    const reserved = new Set(data.timeBlocks.map((b) => b.taskId))
    const last = dayAt(from, days - 1)
    const priority = { high: 0, medium: 1, low: 2 }
    return items
      .filter(
        (t) =>
          t.status === 'active' &&
          !reserved.has(t.id) &&
          (!t.planDate || (t.planDate >= from && t.planDate <= last)),
      )
      .sort(
        (a, b) =>
          (a.planDate || a.dueDate || '9999').localeCompare(b.planDate || b.dueDate || '9999') ||
          (priority[a.priority] ?? 3) - (priority[b.priority] ?? 3),
      )
  }, [items, data.timeBlocks, from, days])
  const visible = eligible.filter((t) => t.title.toLowerCase().includes(search.trim().toLowerCase()))
  const chosen = eligible.filter((t) => selected.includes(t.id))
  const toggle = (ids, id) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id])
  async function generate(useAI) {
    if (running.current) return
    const controller = new AbortController()
    running.current = controller
    setLoading(useAI ? 'AI 正在安排…' : '正在计算…')
    setIssue('')
    resetError()
    try {
      const result = await api(
        'planning/preview',
        {
          from,
          days,
          tasks: chosen.map(({ id, version }) => ({ id, version })),
          instruction: useAI ? instruction : '',
          useAI,
        },
        { signal: controller.signal },
      )
      result.scheduled.sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start))
      setPlan(result)
      setChecked(result.scheduled.map((s) => s.taskId))
    } catch (e) {
      if (!controller.signal.aborted) setIssue(e.message)
      if (e.status === 409) await refresh()
    } finally {
      running.current = null
      setLoading('')
    }
  }
  if (plan)
    return (
      <div key="preview" className="planning-body">
        <strong>
          {plan.source === 'ai' ? 'AI 建议 · 已校验可用时段' : '本地排程'} · 已安排 {plan.scheduled.length} 项
        </strong>
        {plan.notice && <div className="plan-warning">{plan.notice}</div>}
        <p>
          只写入勾选的时间块，同步计划日，保留原有提醒和截止时间。未确认前不会更改日历。
          {plan.source === 'ai' && 'AI 偏好仅供参考，未能采用的时段由本地规则补排。'}
        </p>
        <div className="plan-choices">
          {plan.scheduled.map((s) => (
            <label className="plan-choice" key={s.taskId}>
              <input
                type="checkbox"
                checked={checked.includes(s.taskId)}
                disabled={busy}
                onChange={() => setChecked(toggle(checked, s.taskId))}
              />
              <span>
                <b>
                  {s.date} · {span(s)}
                </b>
                <span>{s.title}</span>
                <small>{s.reason}</small>
              </span>
            </label>
          ))}
        </div>
        {!!plan.unscheduled.length && (
          <section className="plan-day">
            <strong>未能安排 · {plan.unscheduled.length}</strong>
            {plan.unscheduled.map((s) => (
              <p key={s.taskId}>
                {s.title} · {s.reason}
              </p>
            ))}
          </section>
        )}
        <ActionError error={error} />
        <div className="plan-buttons plan-cta">
          <button type="button" className="outline" disabled={busy} onClick={() => setPlan(null)}>
            重新选择
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy || !checked.length}
            onClick={() => {
              const slots = plan.scheduled
                .filter((s) => checked.includes(s.taskId))
                .map(({ date, start, end, taskId, taskVersion }) => ({
                  date,
                  start,
                  end,
                  taskId,
                  taskVersion,
                }))
              save('apply', { slots, from, days, preferencesVersion: plan.preferencesVersion })
            }}
          >
            确认写入 {checked.length} 项
          </button>
        </div>
      </div>
    )
  return (
    <div className="planning-body planning-select">
      <div className="planning-body planning-options" inert={!!loading}>
        <div className="plan-pair">
          <PlanDate
            label="排程起始日"
            min={data.today}
            value={from}
            set={(v) => {
              if (v >= data.today) {
                setFrom(v)
                select([])
              }
            }}
          />
          <label>
            排程范围
            <select
              value={days}
              onChange={(e) => {
                setDays(Number(e.target.value))
                select([])
              }}
            >
              {[1, 3, 7, 14].map((n) => (
                <option key={n} value={n}>
                  {n} 天
                </option>
              ))}
            </select>
          </label>
        </div>
        <div className="plan-buttons">
          <p>
            {span(hours)}
            {hours.workdaysOnly ? ' · 仅工作日' : ''} · 未估时按 {hours.defaultMinutes} 分钟
          </p>
          <button
            className="outline"
            onClick={() => show({ kind: 'hours', date }, { from, days, selected, instruction, search })}
          >
            <Settings2 size={14} />
            工作时间
          </button>
        </div>
        <p>已定日期只排当日，已有时间块会跳过。每次最多 30 项。</p>
        <div className="plan-buttons">
          <strong>
            已选 {chosen.length} 项 ·{' '}
            {fmt(chosen.reduce((sum, t) => sum + (t.estimateMinutes || hours.defaultMinutes), 0))}
          </strong>
          <div className="plan-shortcuts">
            <button className="outline" onClick={() => select(visible.slice(0, 30).map((t) => t.id))}>
              {visible.length > 30 ? '选前 30 项' : '全选结果'}
            </button>
            <button className="outline" onClick={() => select([])}>
              清空
            </button>
          </div>
        </div>
        <input
          type="search"
          aria-label="搜索可排待办"
          placeholder="搜索可排待办"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="plan-choices">
          {!visible.length && (
            <p>
              {search ? '没有符合条件的待办。' : '这个范围内没有可安排的待办。可扩大日期范围或先创建待办。'}
            </p>
          )}
          {visible.map((t) => (
            <label key={t.id} className="plan-choice">
              <input
                type="checkbox"
                checked={selected.includes(t.id)}
                disabled={!selected.includes(t.id) && chosen.length >= 30}
                onChange={() => select(toggle(selected, t.id))}
              />
              <span>
                <span>{t.title}</span>
                <small>
                  {[
                    t.priority === 'high' && '高优先级',
                    t.planDate ? '计划 ' + t.planDate : '未排期',
                    t.dueDate && t.dueDate + ' 截止',
                    fmt(t.estimateMinutes || hours.defaultMinutes),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </small>
              </span>
            </label>
          ))}
        </div>
        <label>
          排程偏好（仅 AI 使用）
          <input
            maxLength={500}
            value={instruction}
            placeholder="例如，上午写作，下午集中沟通"
            onChange={(e) => setInstruction(e.target.value)}
          />
        </label>
        <p>默认模型仅接收所选标题、优先级、计划日、截止日、时长、当前时间、空闲时段和偏好。</p>
      </div>
      <ActionError error={issue} />
      {loading ? (
        <div className="plan-buttons plan-cta" role="status">
          {loading}
          <button className="outline" onClick={() => running.current?.abort()}>
            停止生成
          </button>
        </div>
      ) : (
        <div className="plan-buttons plan-cta">
          <button className="outline" disabled={!chosen.length} onClick={() => generate(false)}>
            仅本地排程
          </button>
          <button className="primary" disabled={!chosen.length} onClick={() => generate(true)}>
            <Sparkles size={16} />
            生成 AI 方案
          </button>
        </div>
      )}
    </div>
  )
}

export function PlanningPanel({ panel, show, onSaved, items }) {
  const { refresh } = useStack()
  const [busy, setBusy] = useState(false)
  const saving = useRef(false)
  const [error, setError] = useState('')
  const close = () => {
    if (!saving.current) show(panel.back || null)
  }
  function next(child, draft) {
    if (!saving.current) show({ ...child, back: draft ? { ...panel, draft } : panel })
  }
  async function save(path, payload) {
    if (saving.current) return
    saving.current = true
    setError('')
    setBusy(true)
    try {
      const result = await api('planning/' + path, payload)
      await refresh()
      onSaved(path, payload, result)
    } catch (e) {
      setError(e.message)
      if (e.status === 409) await refresh()
    } finally {
      saving.current = false
      setBusy(false)
    }
  }
  const props = {
    date: panel.date,
    save,
    show: next,
    error,
    busy,
    panel,
    items,
    resetError: () => setError(''),
  }
  const names = {
    block: panel.block ? '编辑时间块' : '新建时间块',
    hours: '工作时间',
    analysis: '空闲时间分析',
    auto: 'AI 自动排程',
  }
  return (
    <Modal className="narrow plan-surface" title={names[panel.kind]} subtitle="北京时间" onClose={close}>
      {panel.kind === 'analysis' && <Availability {...props} />}
      {panel.kind === 'block' && <BlockForm {...props} />}
      {panel.kind === 'hours' && <WorkHours {...props} />}
      {panel.kind === 'auto' && <AutoSchedule {...props} />}
    </Modal>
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
