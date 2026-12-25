import { NoteDiaryButton } from './note-diary'
import { FocusHistory, completedFocus, focusDuration, totalFocusSeconds } from './focus-history'
import { NoteClip, RelatedNotes } from './note-clip'
import { ProjectNoteCollections } from './note-collections'
import React, { useState, useEffect, useEffectEvent, useId } from 'react'
import { motion, AnimatePresence, useIsPresent, useReducedMotion } from 'motion/react'
import { LiquidSelection, spring } from './liquid'
import { useVisitPanes, useVisitScroll, useVisitState } from './visit-state'
import { dayInfo } from '../shared/holidays.mjs'
import {
  Check,
  ChevronRight,
  CalendarDays,
  Plus,
  Sun,
  Moon,
  Timer,
  ListTodo,
  Inbox,
  CircleCheck,
  CircleDashed,
  CircleSlash,
  Layers,
  RotateCcw,
  Flag,
  Bell,
  ListChecks,
  ArrowLeft,
  Pencil,
  Trash2,
  Undo2,
  ArrowUpRight,
  Search,
  SlidersHorizontal,
  ChevronDown,
  CalendarClock,
  Paperclip,
  GraduationCap,
  Link2,
  MessageSquareText,
  MoreHorizontal,
  Mic,
  X,
} from 'lucide-react'
import {
  useStack,
  go,
  labels,
  proposalTitle,
  formatDate,
  shortDate,
  reminderNames,
  Empty,
  Badge,
  SmallAdd,
  Dot,
  colorFor,
} from './common'
import { Week } from './week'
import { TaskCalendar } from './calendar'
import { useTaskSort } from './task-sort'
import { TaskSortMenu } from './task-sort-menu'
import { useListReorder } from './task-reorder'
import { taskStatusText } from './task-status'
import { SourceEvents, useSourceEvents } from './task-sources'
import { filterTasks, taskSources, taskPeriods, periodDates } from '../shared/task-filters.mjs'
import { displayReminder, isUpcoming, nextReminder, workspaceReminders } from '../shared/reminder-views.mjs'
import './task-filters.css'
import { LiveClock } from './clock'
import { Paper } from './art'
import { Composer } from './chat'
import { ProjectFiles } from './attachments'
import { Observations } from './observations'
import { RepeatMark } from './recurrence'
import {
  ProjectDirectory,
  ProjectInspector,
  FolderMark,
  ProgressDial,
  ProjectMenuButton,
} from './project-directory'
import { ProjectSortMenu, ProjectPinButton, useProjectReorder } from './project-order'
import { StartMeetingModal } from './meetings'
import { CategoryPill } from './project-categories'
import { WeatherCard } from './weather'
import { FocusMusic } from './focus-music'
import { WidgetBoard } from './widget-board'
import { buildCategoryTree, categoryScopeIds } from '../shared/project-categories.mjs'
import { MEETING_STATUS_LABELS } from '../shared/meetings.mjs'
import { TASK_STATE_ORDER, TASK_VISUAL_STATES, taskVisualState } from '../shared/task-status.mjs'
import {
  PROJECT_VIEWS,
  TASK_VIEWS,
  ViewSwitcher,
  useSavedView,
  ProjectCardsView,
  ProjectBoardView,
  ProjectTableView,
  CollectionGantt,
  CollectionCalendar,
  TaskCardsView,
  TaskBoardView,
  TaskTableView,
  TaskMatrixView,
} from './collection-views'

const available = (r) => r.status === 'active'
function forToday(r, today) {
  return [r.planDate, r.dueDate].some((d) => d && d <= today) || r.remindAt?.slice(0, 10) === today
}
function Heading({ title, kind, children }) {
  const { edit } = useStack()
  return (
    <div className="line page-heading">
      <h1>{title}</h1>
      {children}
      {kind && (
        <button className="primary" onClick={() => edit({ kind })}>
          <Plus size={17} />
          新建{labels[kind]}
        </button>
      )}
    </div>
  )
}
function Tabs({ options, onChange, current, icons, counts }) {
  const group = useId()
  return (
    <div className="tabs segmented">
      {Object.entries(options).map(([value, label]) => {
        const Icon = icons?.[value]
        return (
          <button
            aria-pressed={current === value}
            key={value}
            className={current === value ? 'chosen' : ''}
            onClick={(event) => {
              if (icons && matchMedia('(max-width:1000px)').matches)
                event.currentTarget.scrollIntoView({
                  block: 'nearest',
                  inline: 'nearest',
                  behavior: matchMedia('(prefers-reduced-motion:reduce)').matches ? 'instant' : 'smooth',
                })
              onChange(value)
            }}
          >
            {current === value && <LiquidSelection group={group} />}
            {Icon && <Icon size={17} />}
            {label}
            {counts && <small aria-hidden="true">{counts[value]}</small>}
          </button>
        )
      })}
    </div>
  )
}

function DetailHeading({ icon: Icon, title, count, children }) {
  return (
    <div className="line subhead">
      <h2>
        {Icon && <Icon size={20} />}
        {title}
        {typeof count === 'number' && <span className="count">{count}</span>}
      </h2>
      {children}
    </div>
  )
}
export function TaskRow({ r: record, hideProject = false, daily = false, handle }) {
  const { open, openMenu, act, lookup, data } = useStack()
  // An exiting row keeps its old props. Draw the tick only if the saved
  // record really was completed, never on a deletion or a schedule change.
  const leaving = !useIsPresent() && daily
  const r = leaving ? lookup(record.id) || record : record
  const { today } = data,
    done = r.status === 'completed',
    cancel = r.status === 'cancelled',
    p = lookup(r.projectId),
    lp = lookup(r.learningPlanId)
  const visualState = r.kind === 'milestone' ? r.status : taskVisualState(r, today)
  const planLate = !done && !cancel && r.planDate && r.planDate < today
  const dueLate = !done && !cancel && r.dueDate && r.dueDate < today
  const stateLabel = r.kind === 'milestone' ? labels[visualState] : TASK_VISUAL_STATES[visualState]?.label
  const stateDetail = r.kind === 'milestone' ? stateLabel : taskStatusText(r, today)
  const reminder = daily ? nextReminder(r) : displayReminder(r)
  const time = reminder?.time
  return (
    <div
      className={'task-row ' + r.status + ' state-' + visualState}
      data-task-id={r.id}
      inert={leaving}
      onContextMenu={(e) => openMenu(e, r.kind === 'milestone' ? 'milestone' : 'task', r)}
    >
      {handle}
      <button
        className={'check ' + (r.priority || '')}
        aria-label={(done || cancel ? '重新开启' : '完成') + r.title}
        onClick={() => (done || cancel ? act(r, 'update', { status: 'active' }) : act(r, 'complete'))}
      >
        {(done || cancel) && <Check size={13} strokeWidth={3} />}
      </button>
      <button className="task-link" onClick={() => open(r.id)}>
        <span className="task-title">{r.title}</span>
        {daily ? (
          <span className="meta day-meta">
            {p && !hideProject && (
              <span>
                <Dot id={p.id} />
                {p.title}
              </span>
            )}
            {lp && !hideProject && (
              <span>
                <GraduationCap size={13} />
                {lp.title}
              </span>
            )}
            {!p && !lp && r.tags?.length > 0 && <span>#{r.tags[0]}</span>}
            {r.subtaskTotal > 0 && (
              <span>
                <ListChecks size={13} />
                {r.subtaskDone}/{r.subtaskTotal}
              </span>
            )}
            {r.dueDate && (
              <span className={dueLate ? 'danger' : ''}>
                <Flag size={12} />
                {shortDate(r.dueDate, today)}截止
              </span>
            )}
            {r.planDate && (r.planTime || (planLate && !dueLate) || (!r.dueDate && !time)) && (
              <span className={planLate ? 'danger' : ''}>
                <CalendarDays size={13} />
                {!r.planTime && '计划 '}
                {shortDate(r.planDate, today)} {r.planTime}
              </span>
            )}
            {time && (
              <span title={reminder.label}>
                <Bell size={12} />
                {time.slice(0, 10) !== today && shortDate(time.slice(0, 10), today) + ' '}
                {time.slice(11, 16)}
              </span>
            )}
            <RepeatMark record={r} />
          </span>
        ) : (
          <span className="meta">
            {r.subtaskTotal > 0 && (
              <span title="子步骤进度">
                <ListChecks size={13} />
                {r.subtaskDone}/{r.subtaskTotal}
              </span>
            )}
            {r.noteCount > 0 && (
              <span title="进展记录">
                <MessageSquareText size={13} />
                {r.noteCount}
              </span>
            )}
            {r.linkCount > 0 && (
              <span title="参考链接">
                <Link2 size={13} />
                {r.linkCount}
              </span>
            )}
            {r.meetingCount > 0 && (
              <span title="关联会议">
                <Mic size={13} />
                {r.meetingCount} 场会议
              </span>
            )}
            {(r.attachments?.length || 0) + (r.noteAttachmentCount || 0) > 0 && (
              <span title="打开待办查看附件">
                <Paperclip />
                {(r.attachments?.length || 0) + (r.noteAttachmentCount || 0)} 个附件
              </span>
            )}
            {!!r.tags?.length && r.tags.slice(0, 3).map((tag) => <span key={tag}>#{tag}</span>)}
            <RepeatMark record={r} />
            {r.planDate && (
              <span className={planLate ? 'danger' : ''}>
                <CalendarDays />
                计划 {shortDate(r.planDate, today)} {r.planTime}
              </span>
            )}
            {r.dueDate && (
              <span className={dueLate ? 'danger' : ''}>
                <Flag />
                截止 {shortDate(r.dueDate, today)}
              </span>
            )}
            {time && (
              <span className={reminder.error ? 'danger' : ''} title={reminder.error || reminder.label}>
                <Bell />
                {shortDate(time.slice(0, 10), today)} {time.slice(11)} {reminderNames[reminder.status]}
                {reminder.eventAt && ' · ' + reminder.label}
              </span>
            )}
            {!hideProject && p && (
              <span>
                <Dot id={p.id} />
                {p.title}
                {p.deletedAt ? '（回收站）' : ''}
              </span>
            )}
            {!hideProject && lp && (
              <span>
                <GraduationCap size={13} />
                {lp.title}
                {lp.deletedAt ? '（回收站）' : ''}
              </span>
            )}
          </span>
        )}
      </button>
      {stateLabel && (
        <span className={'badge task-state-pill ' + visualState} title={stateDetail}>
          {daily ? stateLabel : stateDetail}
        </span>
      )}
      <button className="icon hover-icon" title="查看待办详情" onClick={() => open(r.id)}>
        <ChevronRight size={17} />
      </button>
    </div>
  )
}

function Quick({ planDate, currentDay, projectId = null }) {
  const { write, toast, edit } = useStack()
  const [drafts, setDrafts] = useState({})
  const [busy, setBusy] = useState(false)
  const key = [planDate, projectId].join('/')
  const value = drafts[key] || ''
  const set = (text) => setDrafts((previous) => ({ ...previous, [key]: text }))
  const extra = { ...(planDate ? { planDate } : {}), ...(projectId ? { projectId } : {}) }
  const create = async (e) => {
    e.preventDefault()
    if (!value.trim() || busy) return
    setBusy(true)
    try {
      await write({ kind: 'task' }, 'create', { title: value, ...extra })
      setDrafts((previous) => (previous[key] === value ? { ...previous, [key]: '' } : previous))
    } catch (e) {
      toast(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <form className="quick" onSubmit={create}>
      <button
        type="button"
        className="icon"
        title="填写待办详情"
        onClick={() => edit({ kind: 'task', title: value, ...extra })}
      >
        <Plus size={18} />
      </button>
      <input
        value={value}
        aria-label="快速添加待办"
        maxLength={500}
        placeholder={
          planDate
            ? '添加' + (planDate === currentDay ? '今日' : shortDate(planDate, currentDay)) + '待办'
            : '添加待办'
        }
        onChange={(e) => set(e.target.value)}
      />
      {value.trim() ? (
        <button className="link" disabled={busy}>
          保存 ↵
        </button>
      ) : (
        <button
          type="button"
          className="icon"
          title="日期与提醒"
          onClick={() => edit({ kind: 'task', ...extra })}
        >
          <CalendarClock size={17} />
        </button>
      )}
    </form>
  )
}

const clockFormat = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

function DayClock({ today, holiday }) {
  const { refresh } = useStack()
  const [time, setTime] = useState(() => clockFormat.format(Date.now()))
  const tick = useEffectEvent(() => {
    const now = new Date()
    setTime(clockFormat.format(now))
    // Ask for today's records as the date rolls over. Background refresh
    // coalesces this request with any active write or focus refresh.
    if (!document.hidden && formatDate(now) !== today) refresh(true)
  })
  useEffect(() => {
    let next
    const schedule = () => {
      clearTimeout(next)
      tick()
      next = setTimeout(schedule, 60030 - (Date.now() % 60000))
    }
    schedule()
    document.addEventListener('visibilitychange', schedule)
    return () => {
      clearTimeout(next)
      document.removeEventListener('visibilitychange', schedule)
    }
  }, [])
  const weekday = '日一二三四五六'[new Date(today + 'T12:00:00+08:00').getUTCDay()]
  const night = Number(time.slice(0, 2)) >= 18 || Number(time.slice(0, 2)) < 6
  return (
    <section className="day-clock" aria-label="当前时间">
      <LiveClock time={time} />
      <div className="clock-detail">
        <p>
          {night ? <Moon size={18} /> : <Sun size={19} />}
          <span>
            {Number(today.slice(5, 7))}月{Number(today.slice(8))}日
          </span>
          星期{weekday}
          {holiday?.badge && (
            <span
              title={holiday.name}
              className={'cal-hbadge ' + (holiday.badge === '休' ? 'is-rest' : 'is-work')}
            >
              {holiday.badge}
              {holiday.name ? ' · ' + holiday.name : ''}
            </span>
          )}
        </p>
      </div>
    </section>
  )
}

function FocusCard({ data, tasks = [], onFocus }) {
  const sessions = completedFocus(data.focus)
  const total = totalFocusSeconds(sessions)
  const session = data.focus?.active || null
  const recent = sessions[0]
  const reference = session || recent
  const linkedTask = tasks.find((item) => item.id === reference?.taskId)
  const target = linkedTask?.title || reference?.label || reference?.reviewTitle || '自由专注'
  const phase = session
    ? session.phase === 'focus'
      ? '番茄专注进行中'
      : session.phase === 'short_break'
        ? '短休息中'
        : '长休息中'
    : recent
      ? '上次专注 · ' + focusDuration(recent.elapsedSeconds)
      : '准备开始下一次专注'
  return (
    <section
      className="focus-card lens"
      data-lens=""
      aria-label="打开专注详情"
      tabIndex={0}
      onClick={(event) => {
        if (event.target.closest('button, a, input, select, textarea')) return
        onFocus?.()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          onFocus?.()
        }
      }}
    >
      <div className="focus-card-head">
        <span>
          <Timer size={15} />
          专注
        </span>
        <small>今日累计</small>
      </div>
      <div className="focus-card-main">
        <strong>{focusDuration(total)}</strong>
        <motion.button
          className="focus-now lens"
          data-lens=""
          aria-label="开始专注"
          title="开始专注"
          onClick={onFocus}
          whileTap={{ scale: 0.93 }}
          transition={spring}
        >
          开始
        </motion.button>
      </div>
      <div className="focus-card-context">
        <strong title={target}>{target}</strong>
        <span title={phase}>{phase}</span>
      </div>
      <FocusMusic session={session} pomodoro={session?.mode === 'pomodoro'} />
    </section>
  )
}

function CapabilityCard({ icon: Icon, title, value, detail, href, tone = 'teal' }) {
  return (
    <section className={`capability-card capability-card-${tone}`}>
      <div className="capability-card-head">
        <span>
          <Icon size={15} />
          {title}
        </span>
        <strong>{value}</strong>
      </div>
      <p title={detail}>{detail}</p>
      <a href={href} aria-label={`打开${title}`}>
        查看详情
        <ArrowUpRight size={13} />
      </a>
    </section>
  )
}

function DayItems({ items, children }) {
  const still = useReducedMotion()
  return (
    <div className="day-items" style={{ '--entries': Math.max(1, items.length) }}>
      <AnimatePresence initial={false} mode="popLayout">
        {items.map((r, index) => (
          <motion.div
            key={r.id}
            className="day-entry"
            style={{ '--order': Math.min(index, 8) }}
            layout={still ? false : 'position'}
            initial={still ? false : { opacity: 0, y: -12, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={
              still
                ? { opacity: 0 }
                : { opacity: 0, x: 18, scale: 0.975, transition: { delay: 0.13, duration: 0.15 } }
            }
            transition={
              still
                ? { duration: 0 }
                : { layout: { ...spring, delay: 0.12 }, opacity: { duration: 0.19 }, duration: 0.27 }
            }
          >
            <TaskRow r={r} daily />
          </motion.div>
        ))}
      </AnimatePresence>
      {children}
    </div>
  )
}

function DayProgress({ done, total }) {
  const fraction = total ? done / total : 0
  const still = useReducedMotion()
  return (
    <span
      className="day-progress"
      role="img"
      title={'已完成 ' + done + ' / ' + total + ' 项'}
      aria-label={'已完成 ' + done + ' / ' + total + ' 项'}
    >
      <svg viewBox="0 0 38 38" aria-hidden="true" width="38" height="38">
        <circle
          cx="19"
          cy="19"
          r="16"
          fill="none"
          stroke="currentColor"
          strokeOpacity=".18"
          strokeWidth="3"
        />
        <motion.circle
          cx="19"
          cy="19"
          r="16"
          fill="none"
          stroke="currentColor"
          strokeWidth="3.4"
          strokeLinecap="round"
          initial={still ? false : { pathLength: 0 }}
          animate={{ pathLength: fraction }}
          transition={still ? { duration: 0 } : { type: 'spring', stiffness: 78, damping: 15 }}
        />
      </svg>
      <ListTodo size={17} />
    </span>
  )
}

export function Today() {
  const { data, tasks, pending, open, permission, edit, projects = [] } = useStack()
  const canBatch = pending.filter((p) => p.status === 'pending').length > 1
  const today = data.today
  const todayHoliday = dayInfo(today, data.holidays)
  const [selection, setSelection] = useState(null)
  const selected = selection || today
  const isToday = selected === today
  const scheduled = new Map()
  const list = []
  for (const task of tasks) {
    if (!available(task)) continue
    const dates = new Set([task.planDate, task.dueDate, task.remindAt?.slice(0, 10)])
    // Today includes outstanding work. Other days show only explicit dates.
    if (forToday(task, today)) dates.add(today)
    for (const date of dates) if (date) scheduled.set(date, (scheduled.get(date) || 0) + 1)
    if (dates.has(selected)) list.push(task)
  }
  const done = tasks.filter((r) => r.status === 'completed' && formatDate(r.completedAt) === selected)
  const reminders = React.useMemo(() => workspaceReminders(data), [data])
  // Reserve each of the five slots for a different item, showing its next bell.
  const upcoming = reminders.filter(isUpcoming)
  const alarms = []
  const seen = new Set()
  for (const alert of upcoming) {
    const source = alert.kind + '/' + alert.id
    if (!seen.has(source)) alarms.push(alert)
    seen.add(source)
    if (alarms.length === 5) break
  }
  const failed = reminders.filter((r) => r.error && r.status !== 'skipped').reverse()
  const openReminder = (r) => (r.kind === 'block' ? go('tasks/calendar/' + r.date) : open(r.id))
  const reminderCard = (
    <aside className="agenda lens" data-lens="">
      <div className="agenda-window" role="group" aria-label="提醒与审批" tabIndex={0}>
        <section>
          <DetailHeading title="即将提醒" icon={Bell}>
            <SmallAdd label="设置提醒" onClick={() => edit({ kind: 'task' })} />
          </DetailHeading>
          {permission && permission.status !== 'granted' && (
            <button className="warning" onClick={() => edit({ special: 'notifications' })}>
              系统通知尚未就绪，请检查权限。
            </button>
          )}
          {failed.slice(0, 2).map((r) => (
            <button key={r.key} className="warning" onClick={() => openReminder(r)}>
              {r.title} · {reminderNames[r.status]}
            </button>
          ))}
          {!alarms.length ? (
            <div className="rest">
              <span>暂无提醒</span>
              <button className="link" onClick={() => edit({ kind: 'task' })}>
                设置提醒
              </button>
            </div>
          ) : (
            alarms.map((r) => (
              <button className="alarm" key={r.key} onClick={() => openReminder(r)} title={r.label}>
                <span>
                  <b>{r.time.slice(11)}</b>
                  {shortDate(r.time.slice(0, 10), today)}
                </span>
                <span>
                  {r.title}
                  {r.eventAt && ' · ' + r.label}
                </span>
              </button>
            ))
          )}
          {!!(upcoming.length > alarms.length || failed.length > 2) && (
            <button className="link" onClick={() => go('notifications/upcoming')}>
              查看全部提醒
            </button>
          )}
        </section>
        <section>
          <DetailHeading title="待审批" icon={ListChecks} count={pending.length}>
            <button
              aria-label={canBatch ? '批量审批' : '查看待审批'}
              className={canBatch ? 'subtle' : 'icon'}
              onClick={() => go('chat/pending')}
            >
              {canBatch && '批量审批'}
              <ChevronRight size={17} />
            </button>
          </DetailHeading>
          {!pending.length ? (
            <div className="rest">
              <span>暂无待审批提案</span>
              <button className="link" onClick={() => go('chat')}>
                前往对话
              </button>
            </div>
          ) : (
            pending.slice(0, 5).map((p) => (
              <button key={p.id} className="preview" onClick={() => go('chat/' + p.id)}>
                <span>
                  {labels[p.op]}
                  {labels[p.kind]}
                </span>
                {proposalTitle(p)}
              </button>
            ))
          )}
        </section>
      </div>
    </aside>
  )
  const taskCard = (
    <section className="day-list lens today-tasks" data-lens="" aria-labelledby="day-list-title">
      <header className="day-head">
        <DayProgress done={done.length} total={done.length + list.length} />
        <h1 key={selected} id="day-list-title">
          {isToday ? '今日待办' : shortDate(selected, today) + '待办'}
        </h1>
        <span className="day-count" aria-live="polite" key={selected + list.length}>
          {list.length}
        </span>
        <NoteDiaryButton date={selected} />
        <button className="subtle" onClick={() => go('tasks')}>
          全部待办
          <ChevronRight size={15} />
        </button>
        <motion.button
          className="icon day-add"
          aria-label="在所选日期新建待办"
          whileTap={{ scale: 0.92 }}
          transition={spring}
          onClick={() => edit({ kind: 'task', planDate: selected })}
        >
          <Plus size={19} />
        </motion.button>
      </header>
      <div className="day-window" key={selected} role="group" aria-label="待办列表" tabIndex={0}>
        <DayItems items={list}>
          {!list.length && (
            <div className="day-off">
              <Paper />
              <h3>{isToday ? (done.length ? '今天的待办都完成了' : '今天还没有待办') : '这一天没有待办'}</h3>
              <p>在下方输入标题，回车即可添加。</p>
            </div>
          )}
          {!!done.length && (
            <details className="finished">
              <summary>
                <ChevronDown size={15} />
                {isToday ? '今天' : '当天'}已完成 {done.length}
              </summary>
              {done.map((r) => (
                <TaskRow r={r} key={r.id} daily />
              ))}
            </details>
          )}
        </DayItems>
      </div>
      <Quick planDate={selected} currentDay={today} />
    </section>
  )
  const activeProjects = projects.filter((project) => !project.deletedAt && !project.archived)
  const meetingList = (data.meetings || []).filter((meeting) => !meeting.deletedAt)
  const reviewLogs = [
    ...(data.learningReview?.recentLogs || []),
    ...(data.learningReview?.olderLogs || []),
  ]
  const capabilityCards = [
    {
      id: 'projects',
      label: '项目进度',
      hint: '活跃项目与当前推进情况',
      content: (
        <CapabilityCard
          icon={Layers}
          title="项目进度"
          value={activeProjects.length}
          detail={activeProjects[0]?.title || '还没有活跃项目'}
          href="#projects"
          tone="teal"
        />
      ),
      defaultFrame: { x: 0, y: 0, w: 2, h: 1, size: '2x1', visible: false },
    },
    {
      id: 'meetings',
      label: '会议摘要',
      hint: '最近会议与转写入口',
      content: (
        <CapabilityCard
          icon={CalendarClock}
          title="会议摘要"
          value={meetingList.length}
          detail={meetingList[0]?.title || '录入会议后自动汇总'}
          href="#meetings"
          tone="blue"
        />
      ),
      defaultFrame: { x: 0, y: 0, w: 2, h: 1, size: '2x1', visible: false },
    },
    {
      id: 'learning',
      label: '学习复习',
      hint: '复习提醒与最近学习记录',
      content: (
        <CapabilityCard
          icon={GraduationCap}
          title="学习复习"
          value={reviewLogs.length}
          detail={data.learningReview?.config?.enabled === false ? '复习提醒已暂停' : '保持今天的学习节奏'}
          href="#learning"
          tone="amber"
        />
      ),
      defaultFrame: { x: 0, y: 0, w: 2, h: 1, size: '2x1', visible: false },
    },
  ]
  const catalog = [
    {
      id: 'clock',
      label: '时间',
      hint: '当前时间与日期',
      content: (
        <section className="today-hero widget-legacy-shell">
          <DayClock today={today} holiday={todayHoliday} />
        </section>
      ),
    },
    {
      id: 'focus',
      label: '专注',
      hint: '今日专注累计',
      content: (
        <section className="today-hero widget-legacy-shell">
          <FocusCard data={data} tasks={tasks} onFocus={() => edit({ special: 'focusLaunch', initial: {} })} />
        </section>
      ),
    },
    {
      id: 'weather',
      label: '天气',
      hint: '实时天气与预报',
      content: (
        <section className="today-hero widget-legacy-shell">
          <WeatherCard />
        </section>
      ),
    },
    {
      id: 'calendar',
      label: '日历',
      hint: '整月待办分布',
      content: (
        <aside className="today-rail widget-legacy-shell">
          <Week
            today={today}
            scheduled={scheduled}
            selected={selected}
            onSelect={(date) => setSelection(date === today ? null : date)}
          />
        </aside>
      ),
    },
    {
      id: 'reminders',
      label: '即将提醒',
      hint: '提醒与审批',
      content: <aside className="today-rail widget-legacy-shell">{reminderCard}</aside>,
    },
    { id: 'tasks', label: '今日待办', hint: '主任务面板', content: taskCard },
    ...capabilityCards,
  ]
  return (
    <>
      <WidgetBoard catalog={catalog} />
      <div className="capture">
        <Composer home />
      </div>
    </>
  )
}

function TaskViewport({ view, sort, memory, criteria, calendarDate, projectId, inProject = false }) {
  const { data, projects } = useStack()
  const { today } = data
  const items = sort.sorted
  const manual = useListReorder({ items, onMove: sort.move, enabled: view === 'list' && sort.manual })
  const frame = useVisitPanes(memory, view, JSON.stringify([criteria, sort.settings]))
  const [calendarMemory] = useVisitState(memory, 'calendar', {})
  return (
    <div
      ref={frame}
      className={view === 'list' ? 'collection-list' : 'collection-stage task-viewport'}
      data-task-view={view}
      role="region"
      aria-label={'待办' + TASK_VIEWS.find((v) => v.id === view).label}
      tabIndex={view === 'list' || view === 'cards' ? 0 : undefined}
    >
      {view === 'list' && (
        <>
          {items.map((r) => (
            <TaskRow key={r.id} r={r} hideProject={inProject} handle={manual.handle(r)} />
          ))}
          {!items.length && (
            <Empty>{inProject ? '还没有待办，可以先写下下一步。' : '这里还没有符合条件的待办。'}</Empty>
          )}
        </>
      )}
      {view === 'cards' && <TaskCardsView items={items} projects={projects} today={today} />}
      {view === 'board' && (
        <TaskBoardView
          memory={memory}
          projectId={projectId}
          items={items}
          projects={projects}
          today={today}
        />
      )}
      {view === 'gantt' && (
        <CollectionGantt
          memory={memory}
          mode="tasks"
          items={items}
          tasks={items}
          projects={projects}
          today={today}
        />
      )}
      {view === 'calendar' && (
        <TaskCalendar
          route={calendarDate}
          memory={calendarMemory}
          sortSettings={sort.settings}
          projectId={projectId}
          items={items}
          filters={criteria || { project: projectId }}
        />
      )}
      {view === 'table' && (
        <TaskTableView
          items={items}
          projects={projects}
          today={today}
          sortSettings={sort.settings}
          onSortColumn={sort.onSortColumn}
        />
      )}
      {view === 'matrix' && <TaskMatrixView projectId={projectId} items={items} today={today} />}
    </div>
  )
}

export function Tasks({ route, segmentId, memory, replaceTaskRoute }) {
  const { data, tasks, projects } = useStack()
  const [tab, setTab] = useVisitState(memory, 'tab', route === 'reminders' ? 'reminders' : 'all'),
    [project, setProject] = useVisitState(memory, 'project', 'all'),
    [status, setStatus] = useVisitState(memory, 'status', 'all'),
    [source, setSource] = useVisitState(memory, 'source', 'all'),
    [priority, setPriority] = useVisitState(memory, 'priority', 'all'),
    [q, set] = useVisitState(memory, 'query', '')
  const [savedView, saveView] = useSavedView(
    'soulstack_tasks_view_v1',
    'list',
    TASK_VIEWS.map((v) => v.id),
  )
  const defaultView = route === 'reminders' ? 'list' : savedView
  const [view, choose] = useVisitState(memory, 'taskView', route === 'calendar' ? 'calendar' : defaultView)
  function setView(next) {
    if (next === view) return
    choose(next)
    saveView(next)
    if (next === 'calendar' || route === 'calendar')
      replaceTaskRoute(next === 'calendar' ? 'tasks/calendar' : 'tasks')
  }
  const [filtersOpen, setFiltersOpen] = useVisitState(memory, 'filtersOpen', false)
  const filterCount = [project, status, source, priority].filter((f) => f !== 'all').length
  const today = data.today
  const criteria = React.useMemo(
    () => ({ tab, project, state: status, source, priority, q }),
    [tab, project, status, source, priority, q],
  )
  const { counts, items: list } = React.useMemo(
    () => filterTasks(tasks, criteria, today),
    [tasks, criteria, today],
  )
  const sort = useTaskSort(list, view)
  const sourceEvents = useSourceEvents(data, criteria, view)
  const onlyEvents = sourceEvents.length > 0 && !list.length
  const projectId = ['none', 'all'].includes(project) ? undefined : project
  const options = taskPeriods
  return (
    <div className="collection-layout task-layout">
      <aside className="collection-nav lens" aria-label="待办筛选" data-lens="">
        <Heading title="待办" kind="task">
          <button
            type="button"
            className="task-filter-toggle"
            aria-label={tab === 'all' ? '筛选待办' : '筛选待办，当前为' + options[tab]}
            aria-expanded={filtersOpen}
            aria-controls="task-filters"
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <SlidersHorizontal size={15} />
            {tab === 'all' ? '筛选' : options[tab]}
            {filterCount > 0 && <span>{filterCount}</span>}
          </button>
        </Heading>
        <Tabs
          options={options}
          counts={['all', 'tasks'].includes(source) || counts.all ? counts : undefined}
          icons={{
            all: Layers,
            today: Sun,
            upcoming: CalendarClock,
            unplanned: Inbox,
            tomorrow: CalendarDays,
            week: ListChecks,
            reminders: Bell,
          }}
          current={tab}
          onChange={setTab}
        />
        <div id="task-filters" className={'task-filters' + (filtersOpen ? ' is-open' : '')}>
          <div className="line collection-label">
            <h2>筛选</h2>
            {(filterCount > 0 || q || tab !== 'all') && (
              <button
                className="link"
                onClick={() => {
                  setTab('all')
                  setProject('all')
                  setStatus('all')
                  setPriority('all')
                  setSource('all')
                  set('')
                }}
              >
                <RotateCcw size={13} />
                重置
              </button>
            )}
          </div>
          <div className="filters">
            <select aria-label="筛选状态" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">所有状态</option>
              {TASK_STATE_ORDER.map((key) => (
                <option value={key} key={key}>
                  {TASK_VISUAL_STATES[key].label}
                </option>
              ))}
            </select>
            <select aria-label="筛选来源" value={source} onChange={(e) => setSource(e.target.value)}>
              {Object.entries(taskSources).map(([key, name]) => (
                <option value={key} key={key}>
                  {name}
                </option>
              ))}
            </select>
            <select aria-label="筛选项目" value={project} onChange={(e) => setProject(e.target.value)}>
              <option value="all">所有项目</option>
              <option value="none">无项目</option>
              {projects.map((p) => (
                <option value={p.id} key={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
            <select aria-label="筛选优先级" value={priority} onChange={(e) => setPriority(e.target.value)}>
              <option value="all">所有优先级</option>
              <option value="high">高优先级</option>
              <option value="medium">中优先级</option>
              <option value="low">低优先级</option>
              <option value="none">未设优先级</option>
            </select>
          </div>
          <div className="status-legend" aria-label="待办状态图例">
            {TASK_STATE_ORDER.map((k) => {
              const st = TASK_VISUAL_STATES[k]
              return (
                <button
                  type="button"
                  key={k}
                  className="status-legend-item"
                  aria-pressed={status === k}
                  onClick={() => setStatus(status === k ? 'all' : k)}
                >
                  <span className="status-legend-dot" style={{ background: st.accent }} />
                  {st.label}
                </button>
              )
            })}
          </div>
        </div>
      </aside>
      <section className="collection-panel task-panel lens" data-lens="" aria-label="待办视图">
        <div className="view-toolbar">
          <ViewSwitcher views={TASK_VIEWS} current={view} onChange={setView} />
          <div className="task-sort-tools">
            <div className="searchbox">
              <Search size={16} />
              <input
                aria-label="搜索待办"
                value={q}
                placeholder="搜索标题、说明或标签"
                onChange={(e) => set(e.target.value)}
              />
            </div>
            <TaskSortMenu sort={sort} view={view} setView={setView} />
          </div>
        </div>
        {['list', 'cards', 'table'].includes(view) &&
          ['all', 'today', 'tomorrow', 'unplanned'].includes(tab) &&
          ['all', 'tasks', 'projects'].includes(source) && (
            <Quick planDate={periodDates(today)[tab] || null} currentDay={today} projectId={projectId} />
          )}
        {!!sourceEvents.length && <SourceEvents events={sourceEvents} standalone={onlyEvents} />}
        {!onlyEvents && (
          <TaskViewport
            key={view}
            view={view}
            sort={sort}
            memory={memory}
            criteria={criteria}
            calendarDate={route === 'calendar' ? segmentId : undefined}
            projectId={projectId}
          />
        )}
      </section>
    </div>
  )
}

export function Projects({ memory }) {
  const { data, live, projects, tasks, open, edit } = useStack()
  const [status, set] = useVisitState(memory, 'status', 'all')
  const [categoryChoice, setCategoryId] = useVisitState(memory, 'category', 'all')
  const [projectId, setProjectId] = useVisitState(memory, 'project', null)
  const [q, setQ] = useVisitState(memory, 'query', '')
  useVisitScroll(memory)
  const [view, setView] = useSavedView(
    'soulstack_projects_view_v1',
    'list',
    PROJECT_VIEWS.map((v) => v.id),
  )
  const categories = data.projectCategories || []
  const hierarchy = React.useMemo(() => buildCategoryTree(categories), [categories])
  const catById = hierarchy.byId
  const categoryId = categoryChoice === 'none' || catById.has(categoryChoice) ? categoryChoice : 'all'
  const outline = view === 'tree'
  const milestones = live.filter((r) => r.kind === 'milestone')
  const statusFiltered = projects.filter((p) => status === 'all' || status === p.status)
  const selectedScope =
    categoryId !== 'all' && categoryId !== 'none' ? categoryScopeIds(catById, categoryId) : null
  const matches = statusFiltered.filter((p) => {
    if (
      q.trim() &&
      !(
        p.title +
        ' ' +
        (p.goal || '') +
        ' ' +
        (p.description || '') +
        ' ' +
        (p.categoryName || '') +
        ' ' +
        (p.categoryPath || '')
      )
        .toLowerCase()
        .includes(q.trim().toLowerCase())
    )
      return false
    return true
  })
  const items = matches.filter((p) =>
    categoryId === 'none' ? !catById.has(p.categoryId) : !selectedScope || selectedScope.has(p.categoryId),
  )
  const current = outline && (items.find((p) => p.id === projectId) || items[0])
  const reorder = useProjectReorder(items, view)
  const searchEmpty = !!q.trim() && !items.length
  const taskCounts = React.useMemo(() => {
    const result = new Map()
    for (const t of tasks) {
      if (!t.projectId) continue
      const stat = result.get(t.projectId) || { total: 0, done: 0 }
      stat.total++
      if (t.status === 'completed') stat.done++
      result.set(t.projectId, stat)
    }
    return result
  }, [tasks])
  const counts = { all: projects.length, active: 0, completed: 0, cancelled: 0 }
  for (const item of projects) counts[item.status]++
  const selectedCategory = catById.get(categoryId)
  const createProject = () =>
    edit({
      kind: 'project',
      categoryId: selectedCategory?.archived ? null : selectedCategory?.id,
    })
  const addProject = (
    <button type="button" className="project-quick-add" onClick={createProject}>
      <Plus aria-hidden="true" size={view === 'cards' ? 28 : 19} />
      添加新项目
    </button>
  )
  return (
    <div className="collection-layout project-workspace" data-view={outline ? 'project-tree' : undefined}>
      <aside className="collection-nav lens" data-lens="" aria-label="项目筛选">
        <Heading title="项目">
          <button className="primary" onClick={createProject}>
            <Plus size={17} />
            新建项目
          </button>
        </Heading>
        <Tabs
          icons={{ all: Layers, active: CircleDashed, completed: CircleCheck, cancelled: CircleSlash }}
          counts={counts}
          current={status}
          onChange={set}
          options={{ all: '全部', active: '进行中', completed: '已结束', cancelled: '已取消' }}
        />
        <ProjectDirectory
          memory={memory}
          hierarchy={hierarchy}
          projects={matches}
          counts={taskCounts}
          selectedId={categoryId}
          current={current}
          onCategory={setCategoryId}
          onProject={setProjectId}
          outline={outline}
          searching={!!q.trim()}
        />
      </aside>
      <section
        className={'collection-panel ' + (view === 'list' ? 'lens' : 'collection-stage')}
        data-lens={view === 'list' ? '' : undefined}
        aria-label="项目视图"
      >
        <div className="view-toolbar" data-lens={view === 'list' ? undefined : ''}>
          <ViewSwitcher views={PROJECT_VIEWS} current={view} onChange={setView} />
          <div className="project-order-tools">
            <ProjectSortMenu view={view} setView={setView} />
            <div className="searchbox">
              <Search size={15} />
              <input
                aria-label="搜索项目"
                value={q}
                placeholder="搜索项目名称、目标或分类"
                onChange={(e) => setQ(e.target.value)}
              />
              {q && (
                <button className="icon" aria-label="清除项目搜索" onClick={() => setQ('')}>
                  <X size={15} />
                </button>
              )}
            </div>
          </div>
        </div>
        {searchEmpty ? (
          <>
            <Empty
              icon={Search}
              title={matches.length ? '当前分类中没有匹配项' : '没有找到匹配的项目'}
              action={
                matches.length ? (
                  <button
                    className="primary"
                    onClick={() => {
                      setCategoryId('all')
                      setProjectId(null)
                    }}
                  >
                    查看其他分类的 {matches.length} 个结果 <ChevronRight size={15} />
                  </button>
                ) : (
                  <button className="outline" onClick={() => setQ('')}>
                    清除搜索条件
                  </button>
                )
              }
            />
            {(view === 'cards' || view === 'list') && addProject}
          </>
        ) : (
          <>
            {view === 'list' && (
              <div className="collection-list" data-project-list="">
                {items.map((p) => {
                  const { total, done: completed } = taskCounts.get(p.id) || { total: 0, done: 0 }
                  return (
                    <div
                      key={p.id}
                      className="project-list-entry"
                      data-project-row={p.id}
                      data-pinned={p.pinned || undefined}
                      onContextMenu={(e) => reorder.menu(e, p)}
                    >
                      {reorder.handle(p)}
                      <button className="project-row" onClick={() => open(p.id)}>
                        <span className="folder" style={{ color: p.categoryColor || colorFor(p.id) }}>
                          <FolderMark color={p.categoryColor || colorFor(p.id)} />
                        </span>
                        <div>
                          <div className="row wrap" style={{ gap: 7 }}>
                            <h3>{p.title}</h3>
                            {p.categoryName && (
                              <CategoryPill
                                name={p.categoryName}
                                path={p.categoryPath}
                                color={p.categoryColor}
                                archived={p.categoryArchived}
                              />
                            )}
                          </div>
                          <div className="meta">{p.goal || p.description}</div>
                          <div className="meta">
                            待办已完成 {completed} / {total} {p.startDate && ' · 开始 ' + p.startDate}
                            {p.dueDate && ' · 截止 ' + p.dueDate}
                            {!!p.attachments?.length && (
                              <span>
                                <Paperclip />
                                {p.attachments.length} 个附件
                              </span>
                            )}
                          </div>
                        </div>
                        {total > 0 && (
                          <span
                            className="project-progress"
                            aria-hidden="true"
                            style={{ '--project-color': p.categoryColor || colorFor(p.id) }}
                          >
                            <span>
                              <i style={{ width: (completed / total) * 100 + '%' }} />
                            </span>
                            {Math.round((completed / total) * 100)}%
                          </span>
                        )}
                        <Badge status={p.status} />
                      </button>
                      <ProjectPinButton project={p} />
                      <button
                        type="button"
                        className="icon project-row-actions"
                        aria-label={'项目操作 ' + p.title}
                        aria-haspopup="menu"
                        onClick={(e) => reorder.menu(e, p)}
                        title="项目操作"
                      >
                        <MoreHorizontal size={18} />
                      </button>
                    </div>
                  )
                })}
                {addProject}
              </div>
            )}
            {view === 'cards' && (
              <ProjectCardsView items={items} tasks={tasks} milestones={milestones}>
                {addProject}
              </ProjectCardsView>
            )}
            {view === 'board' && <ProjectBoardView items={items} tasks={tasks} categories={categories} />}
            {view === 'gantt' && (
              <CollectionGantt
                mode="projects"
                items={items}
                tasks={tasks}
                projects={projects}
                today={data.today}
              />
            )}
            {view === 'calendar' && (
              <CollectionCalendar
                mode="projects"
                categoryId={catById.get(categoryId)?.archived ? null : catById.get(categoryId)?.id}
                items={items}
                milestones={milestones}
                projects={projects}
                today={data.today}
                holidays={data.holidays}
              />
            )}
            {view === 'table' && <ProjectTableView items={items} tasks={tasks} categories={categories} />}
            {view === 'tree' && (
              <ProjectInspector
                projects={items}
                counts={taskCounts}
                project={current}
                category={catById.get(categoryId)}
                onSelect={setProjectId}
                TaskRow={TaskRow}
                tasks={tasks}
                milestones={milestones}
              />
            )}
          </>
        )}
      </section>
    </div>
  )
}

function ProjectThreads({ projectId }) {
  const { data, createThread } = useStack()
  const [expanded, setExpanded] = useState(false)
  const threads = data.threads.filter((t) => t.projectId === projectId)
  return (
    <section className="work-sheet project-threads" data-lens="">
      <DetailHeading title="关联对话" icon={MessageSquareText} count={threads.length}>
        <SmallAdd
          label="新建项目对话"
          onClick={() => createThread(undefined, 'readonly', false, { projectId })}
        />
      </DetailHeading>
      {!threads.length && <p className="muted">在这里新建对话，或从对话侧栏移入。</p>}
      {(expanded ? threads : threads.slice(0, 4)).map((t) => (
        <button type="button" key={t.id} onClick={() => go('chat/' + t.id)}>
          <span className="truncate">{t.title}</span>
          <small>{t.pendingCount ? t.pendingCount + ' 待批' : t.turnCount + ' 轮'}</small>
        </button>
      ))}
      {threads.length > 4 && (
        <button type="button" className="link" onClick={() => setExpanded((v) => !v)}>
          {expanded ? '收起' : '查看全部对话'}
        </button>
      )}
    </section>
  )
}

export function Project({ id, returnToList, memory }) {
  const { data, lookup, live, tasks, edit } = useStack()
  const [meetingModalMode, setMeetingModalMode] = useState(null)
  useVisitScroll(memory)
  const [view, setView] = useSavedView(
    'soulstack_project_tasks_view_v1',
    'list',
    TASK_VIEWS.map((v) => v.id),
  )
  const p = lookup(id),
    related = tasks.filter((r) => r.projectId === id),
    milestones = live.filter((r) => r.kind === 'milestone' && r.projectId === id)
  const relatedMeetings = (data.meetings || []).filter((m) => !m.deletedAt && m.projectId === id)
  const sort = useTaskSort(related, view, id)
  const done = related.filter((r) => r.status === 'completed').length
  const back = (
    <button className="subtle back" onClick={returnToList?.back || (() => go('projects'))}>
      <ArrowLeft size={15} />
      {returnToList?.label || '所有项目'}
    </button>
  )
  if (!p || p.kind !== 'project' || p.deletedAt)
    return (
      <div className="work-sheet" data-lens="">
        {back}
        <Empty>项目已删除，可在回收站查看。</Empty>
      </div>
    )
  const accent = p.categoryColor || colorFor(id)
  // The project belongs to the session, even after its task moves elsewhere.
  const sessions = completedFocus(data.focus).filter((s) => s.projectId === id)
  return (
    <div className="project-detail" style={{ '--project': accent }} data-layout={view}>
      <header className="project-brief lens" data-lens="">
        <div className="line">
          <div className="project-address">
            {back}
            <ChevronRight size={15} />
            <FolderMark color={accent} opened />
            <span>
              {p.categoryPath || p.categoryName || '未分类'}
              {p.categoryArchived && '（已停用）'}
            </span>
          </div>
          <div className="project-brief-actions">
            <button
              type="button"
              className="outline project-focus-start"
              onClick={() => edit({ special: 'focusLaunch', initial: { projectId: id } })}
            >
              <Timer size={15} />
              开启专注
            </button>
            <button type="button" className="outline" onClick={() => setMeetingModalMode('recording')}>
              <Mic size={15} />
              发起会议
            </button>
            <ProjectPinButton project={p} detail />
            <button className="outline" onClick={() => edit(p)}>
              <Pencil size={15} />
              编辑项目
            </button>
            <ProjectMenuButton project={p} />
          </div>
        </div>
        <div className="project-identity">
          <div className="project-copy">
            <h1>{p.title}</h1>
            {p.goal && <p>{p.goal}</p>}
            <div className="project-dates">
              <Badge status={p.status} />
              {p.startDate && (
                <span>
                  <CalendarDays size={15} />
                  开始 {p.startDate}
                </span>
              )}
              {p.dueDate && (
                <span>
                  <Flag size={14} />
                  截止 {p.dueDate}
                </span>
              )}
            </div>
          </div>
          <div className="project-progress-summary">
            <ProgressDial large color={accent} total={related.length} done={done} />
            <span>
              已完成 {done} / {related.length}
            </span>
          </div>
        </div>
        {p.description && <p className="project-overview">{p.description}</p>}
      </header>
      <div className="project-bench">
        <section className="work-sheet project-actions task-panel" data-lens="">
          <DetailHeading title="关联待办" icon={ListTodo} count={related.length}>
            <div className="project-task-tools">
              <TaskSortMenu sort={sort} view={view} setView={setView} inProject />
              <button
                className="outline"
                aria-label="添加待办"
                title="添加待办"
                onClick={() => edit({ kind: 'task', projectId: id })}
              >
                <Plus size={16} />
                <span>添加待办</span>
              </button>
            </div>
          </DetailHeading>
          <div className="view-toolbar">
            <ViewSwitcher views={TASK_VIEWS} current={view} onChange={setView} />
          </div>
          {['list', 'cards', 'table'].includes(view) && <Quick projectId={id} />}
          <TaskViewport key={view} view={view} memory={memory} sort={sort} projectId={id} inProject />
        </section>
        <aside className="project-resources">
          <ProjectThreads key={id} projectId={id} />
          <section className="work-sheet project-threads project-meetings" data-lens="">
            <DetailHeading title="关联会议" icon={Mic} count={relatedMeetings.length}>
              <SmallAdd label="发起会议" onClick={() => setMeetingModalMode('recording')} />
            </DetailHeading>
            {relatedMeetings.length ? (
              relatedMeetings.slice(0, 5).map((meeting) => (
                <button type="button" key={meeting.id} onClick={() => go('meetings/' + meeting.id)}>
                  <span className="truncate">{meeting.title}</span>
                  <small>{MEETING_STATUS_LABELS[meeting.status] || meeting.status}</small>
                  {meeting.summary?.overview && <p className="meta">{meeting.summary.overview}</p>}
                </button>
              ))
            ) : (
              <p className="meta">项目会议会集中显示在这里。</p>
            )}
          </section>
          {sessions.length > 0 && (
            <section className="work-sheet project-focus-history" data-lens="">
              <DetailHeading title="专注记录" icon={Timer} count={sessions.length}>
                <span className="meta">累计 {focusDuration(totalFocusSeconds(sessions))}</span>
              </DetailHeading>
              <FocusHistory key={id} sessions={sessions} limit={3} />
            </section>
          )}
          <section className="work-sheet project-notes" data-lens="">
            <div className="line wrap">
              <h2>关联笔记</h2>
              <NoteClip
                folder="项目"
                title={p.title}
                route={'project/' + p.id}
                content={() => ['# ' + p.title, p.goal, p.description].filter(Boolean).join('\n\n')}
                label="写笔记"
              />
            </div>
            <RelatedNotes project route={'project/' + p.id} />
            <ProjectNoteCollections key={p.id} projectId={p.id} />
          </section>
          <section className="work-sheet project-marks" data-lens="">
            <DetailHeading title="里程碑" icon={Flag} count={milestones.length}>
              <SmallAdd label="添加里程碑" onClick={() => edit({ kind: 'milestone', projectId: id })} />
            </DetailHeading>
            {milestones.map((r) => (
              <TaskRow key={r.id} r={r} hideProject />
            ))}
            {!milestones.length && <p className="meta">添加关键节点，跟踪项目进展。</p>}
          </section>
          <div className="work-sheet project-assets" data-lens="">
            <ProjectFiles project={p} key={p.id} />
          </div>
        </aside>
      </div>
      {meetingModalMode && (
        <StartMeetingModal
          initialMode={meetingModalMode}
          initialProjectId={p.id}
          initialTitle={p.title + ' 讨论'}
          initialNotes={p.goal || p.description || ''}
          onClose={() => setMeetingModalMode(null)}
          onCreated={(newMeetingId) => {
            setMeetingModalMode(null)
            go('meetings/' + newMeetingId)
          }}
        />
      )}
    </div>
  )
}

export function Memory() {
  const { live, open, data } = useStack()
  const memories = live.filter((r) => r.kind === 'memory')
  const tags = [...new Set(memories.flatMap((r) => r.tags))].sort((a, b) => a.localeCompare(b, 'zh'))
  const [tag, set] = useState(null)
  const active = tags.includes(tag) ? tag : null
  const items = memories.filter((m) => !active || m.tags.includes(active))
  return (
    <>
      <Heading title="记忆" kind="memory" />
      {!active && <Observations />}
      <div className="tagbar">
        <button className={!active ? 'chosen' : ''} onClick={() => set(null)}>
          全部 {memories.length}
        </button>
        {tags.map((t) => (
          <button key={t} className={active === t ? 'chosen' : ''} onClick={() => set(t)}>
            #{t} {memories.filter((m) => m.tags.includes(t)).length}
          </button>
        ))}
      </div>
      {items.map((m) => (
        <button className="memory-row" key={m.id} onClick={() => open(m.id)}>
          <div className="line">
            <h3>{m.title}</h3>
            <Badge status={m.status} />
          </div>
          <div className="row wrap">
            {m.tags.map((t) => (
              <span className="tag" key={t}>
                #{t}
              </span>
            ))}
          </div>
          <div className="meta">
            {data.observations?.sources?.[m.id]
              ? '来自行为观察'
              : m.source === '手动录入'
                ? m.source
                : '来自对话'}{' '}
            · {formatDate(m.updatedAt)} {m.scope}
            {m.validFrom > data.today
              ? '尚未生效'
              : m.validUntil && m.validUntil < data.today
                ? '已过期'
                : m.validUntil
                  ? '有效至 ' + m.validUntil
                  : ''}
          </div>
        </button>
      ))}
      {!items.length && !data.observations?.pending.length && (
        <Empty>写下以后想沿用的偏好。你可以手动添加，也可以在对话里告诉我。</Empty>
      )}
    </>
  )
}

export function HistoryPage() {
  const { data, edit } = useStack()
  const latestByTarget = new Map()
  for (const r of data.receipts) {
    if (!latestByTarget.has(r.targetId)) latestByTarget.set(r.targetId, r.id)
  }
  const undoKinds = new Set([
    'task',
    'project',
    'milestone',
    'memory',
    'person',
    'relation',
    'learningPlan',
    'learningStage',
    'learningEntry',
    'learningCard',
    'learningResource',
    'learningBlocker',
  ])
  const undoOps = new Set(['create', 'update', 'complete', 'cancel', 'delete', 'restore'])
  return (
    <>
      <header className="glass-heading lens" data-lens="">
        <h1>操作记录</h1>
      </header>
      <div className="work-sheet" data-lens="">
        {data.receipts.map((r) => {
          const canQuickUndo =
            !r.revertedBy &&
            r.actor !== 'system' &&
            undoKinds.has(r.kind) &&
            undoOps.has(r.op) &&
            latestByTarget.get(r.targetId) === r.id
          return (
            <div className="history-row" key={r.id}>
              <span className="meta">{formatDate(r.createdAt, true)}</span>
              <button className="record" onClick={() => edit({ ...r, special: 'receipt' })}>
                {labels[r.op] || r.op}
                {labels[r.kind] || r.kind}「{r.title}」
                {r.revertedBy && <span className="history-undo-tag">已撤回</span>}
              </button>
              <div className="row">
                {canQuickUndo && (
                  <button
                    type="button"
                    className="outline history-undo-btn"
                    onClick={() => edit({ ...r, special: 'receipt' })}
                  >
                    <Undo2 size={13} />
                    撤回
                  </button>
                )}
                {r.proposalId ? (
                  <button className="link" title={r.approvalId} onClick={() => go('chat/' + r.proposalId)}>
                    {r.automatic ? '自动批准' : 'AI 审批'} · {r.approvalId?.slice(0, 6)}{' '}
                    <ArrowUpRight size={14} />
                  </button>
                ) : (
                  <span className="meta">
                    {r.actor === 'system'
                      ? '自动生成'
                      : r.actor === 'ai'
                        ? 'AI 生成'
                        : r.op === 'undo'
                          ? '已撤回操作'
                          : '手动操作'}
                  </span>
                )}
              </div>
            </div>
          )
        })}
        {!data.receipts.length && (
          <Empty icon={Undo2} title="暂无操作记录">
            保存或审批执行后，可以在这里查看操作回执。
          </Empty>
        )}
      </div>
    </>
  )
}

export function Trash() {
  const { data, act, edit } = useStack()
  const items = data.records.filter((r) => r.deletedAt).sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
  return (
    <>
      <header className="glass-heading lens" data-lens="">
        <h1>回收站</h1>
      </header>
      <div className="work-sheet" data-lens="">
        {items.map((r) => (
          <div key={r.id} className="history-row">
            <div>
              <h3>{r.title}</h3>
              <div className="meta">
                {labels[r.kind]} · {formatDate(r.deletedAt, true)} 移入
                {r.kind === 'person' &&
                  ' · ' + [r.organization, r.id.slice(0, 6)].filter(Boolean).join(' · ')}
                {r.kind === 'relation' && ' · ' + r.fromName + ' 与 ' + r.toName}
                {r.hidden && ' · 请先恢复关联的联系人'}
              </div>
            </div>
            <div className="row">
              <button className="outline" disabled={r.hidden} onClick={() => act(r, 'restore')}>
                <Undo2 size={14} />
                恢复
              </button>
              <button
                className="icon danger"
                title="永久删除"
                onClick={() => edit({ ...r, special: 'purge' })}
              >
                <Trash2 size={16} />
              </button>
            </div>
          </div>
        ))}
        {!items.length && (
          <Empty icon={Trash2} title="回收站是空的">
            已取消的事项仍可在原页面找到。
          </Empty>
        )}
      </div>
    </>
  )
}
