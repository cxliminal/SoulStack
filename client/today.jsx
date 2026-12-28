import './material/clock.css'
import './material/today.css'
import { NoteDiaryButton, PairedCapture } from './note-diary'
import { completedFocus, focusDuration, totalFocusSeconds } from '../shared/focus-summary.mjs'
import React, { useState, useEffect, useEffectEvent } from 'react'
import { DayItems } from './day-items'
import { dayInfo } from '../shared/holidays.mjs'
import {
  ArrowDownWideNarrow,
  Sparkles,
  ChevronRight,
  Plus,
  Sun,
  Moon,
  Timer,
  ListTodo,
  Inbox,
  Layers,
  Bell,
  ListChecks,
  ArrowUpRight,
  ChevronDown,
  CalendarClock,
  GraduationCap,
  Music2,
} from 'lucide-react'
import { useStack, go, labels, proposalTitle, formatDate, shortDate, reminderNames, SmallAdd } from './common'
import { Week } from './week'
import { isUpcoming, workspaceReminders } from '../shared/reminder-views.mjs'
import { LiveClock } from './clock'
import { Paper } from './art'
import { Composer } from './composer'
import { WeatherCard } from './weather'
import { FocusMusic } from './focus-music'
import { WidgetBoard } from './widget-board'
import { DetailHeading } from './list-controls'
import { TaskRow, QuickTask } from './task-row'
import './weather.css'
import './today-redesign.css'

import { useVisitPanes, useVisitState } from './visit-state'
import {
  dayQuestion,
  dayBudget,
  daySchedule,
  delayed,
  prioritizeDay,
  projectHealth,
} from '../shared/day-agenda.mjs'
import { isCardDue } from '../shared/review-due.mjs'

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

function FocusCard({ data, tasks = [], onFocus, onTask }) {
  const sessions = completedFocus(data.focus)
  const total = totalFocusSeconds(sessions)
  const session = data.focus?.active || null
  const recent = sessions[0]
  const reference = session || recent
  const linkedTask = tasks.find((item) => item.id === reference?.taskId)
  const target = linkedTask?.title || reference?.label || reference?.reviewTitle || '自由专注'
  const focusInitial = linkedTask
    ? { taskId: linkedTask.id, mode: reference?.mode }
    : {
        label: reference?.label || reference?.reviewTitle || '',
        projectId: reference?.projectId || '',
        planId: reference?.planId || '',
        stageId: reference?.stageId || '',
        mode: reference?.mode,
      }
  const phase = session
    ? session.phase === 'focus'
      ? '番茄专注进行中'
      : session.phase === 'short_break'
        ? '短休息中'
        : '长休息中'
    : recent
      ? '上次专注 · ' + focusDuration(recent.elapsedSeconds)
      : '准备开始下一次专注'
  const runFocus = () => onFocus?.(focusInitial)
  const openTarget = (event) => {
    event.stopPropagation()
    if (linkedTask?.id && onTask) onTask(linkedTask.id)
    else runFocus()
  }
  return (
    <section
      className="focus-card lens"
      data-lens=""
      aria-label={linkedTask ? `打开${linkedTask.title}的专注工作台` : '打开专注工作台'}
      tabIndex={0}
      onClick={(event) => {
        if (event.target.closest('button, a, input, select, textarea')) return
        runFocus()
      }}
      onKeyDown={(event) => {
        if (event.target.closest('button, a, input, select, textarea')) return
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          runFocus()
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
        <button
          className="focus-now lens"
          data-lens=""
          aria-label={session ? '查看当前专注' : linkedTask ? `开始${linkedTask.title}的专注` : '开始专注'}
          title={session ? '查看当前专注' : linkedTask ? `开始${linkedTask.title}的专注` : '开始专注'}
          onClick={(event) => {
            event.stopPropagation()
            runFocus()
          }}
        >
          {session ? '查看计时' : '开始'}
        </button>
      </div>
      <div className="focus-card-context">
        <button
          type="button"
          className="focus-card-target"
          aria-label={linkedTask ? `打开待办${linkedTask.title}` : '配置自由专注'}
          onClick={openTarget}
        >
          <strong title={target}>{target}</strong>
          {linkedTask && <span className="focus-card-target-badge">待办</span>}
        </button>
        <span title={phase}>{phase}</span>
      </div>
      <FocusMusic session={session} pomodoro={session?.mode === 'pomodoro'} />
    </section>
  )
}

function FoliaHomeCard() {
  const openMusic = () => go('music')
  return (
    <section
      className="folia-home-card lens"
      data-lens=""
      aria-label="打开 Folia 音乐舞台"
      tabIndex={0}
      onClick={(event) => {
        if (!event.target.closest('button, a, input, select, textarea')) openMusic()
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          openMusic()
        }
      }}
    >
      <div className="folia-home-orb">
        <Music2 size={20} />
      </div>
      <div className="folia-home-copy">
        <span>FOLIA</span>
        <strong>音乐</strong>
        <small>沉浸播放</small>
      </div>
      <button type="button" className="folia-home-open" onClick={openMusic} aria-label="打开 Folia 音乐舞台">
        <ArrowUpRight size={15} />
      </button>
    </section>
  )
}

function CapabilityCard({
  icon: Icon,
  title,
  value,
  detail,
  href,
  tone = 'teal',
  children,
  actionLabel = '打开详情',
  onAction,
}) {
  return (
    <section className={`capability-card capability-card-${tone}`}>
      <div className="capability-card-head">
        <span>
          <Icon size={15} />
          {title}
        </span>
        <strong>{value}</strong>
      </div>
      {children || <p title={detail}>{detail}</p>}
      {onAction ? (
        <button type="button" className="capability-card-action" onClick={onAction}>
          {actionLabel}
          <ArrowUpRight size={13} />
        </button>
      ) : (
        <a href={href} aria-label={`打开${title}`}>
          {actionLabel}
          <ArrowUpRight size={13} />
        </a>
      )}
    </section>
  )
}

function capabilityDateLabel(date, today) {
  if (!date) return '未设置截止日期'
  if (date < today) return '已逾期'
  if (date === today) return '今天截止'
  return '截止 ' + shortDate(date, today)
}

function ProjectHealthCard({ projects, tasks, today }) {
  const rows = React.useMemo(() => projectHealth(projects, tasks, today), [projects, tasks, today])
  const total = rows.reduce((sum, row) => sum + row.total, 0)
  const done = rows.reduce((sum, row) => sum + row.done, 0)
  const progress = total ? Math.round((done / total) * 100) : 0
  const lead = rows[0]
  return (
    <CapabilityCard
      icon={Layers}
      title="项目健康"
      value={progress + '%'}
      detail={`${rows.length} 个进行中项目`}
      href="#projects"
      tone="teal"
      actionLabel="查看项目"
    >
      <div className="capability-card-body">
        {lead ? (
          <>
            <div className="capability-card-primary">
              <strong title={lead.project.title}>{lead.project.title}</strong>
              <span>
                {lead.done} / {lead.total || 0} 已完成
              </span>
            </div>
            <div className="capability-progress" aria-label={`项目完成度 ${lead.progress}%`}>
              <span style={{ width: lead.progress + '%' }} />
            </div>
            <div className="capability-card-meta">
              <span>{capabilityDateLabel(lead.project.dueDate, today)}</span>
              {lead.overdue > 0 && <span className="is-warning">{lead.overdue} 个逾期</span>}
            </div>
            {rows[1] && (
              <div className="capability-card-secondary" title={rows[1].project.title}>
                <span>{rows[1].project.title}</span>
                <b>{rows[1].progress}%</b>
              </div>
            )}
          </>
        ) : (
          <p className="capability-card-empty">还没有进行中的项目</p>
        )}
      </div>
    </CapabilityCard>
  )
}

function MeetingPulseCard({ meetings, onOpen }) {
  const rows = meetings
    .filter((meeting) => !meeting.deletedAt)
    .slice()
    .sort((left, right) => {
      const leftTime = Date.parse(left.updatedAt || left.startedAt || left.createdAt || '') || 0
      const rightTime = Date.parse(right.updatedAt || right.startedAt || right.createdAt || '') || 0
      return rightTime - leftTime
    })
  const latest = rows[0]
  const actionItems = rows.reduce((sum, meeting) => sum + (meeting.summary?.actionItems?.length || 0), 0)
  const status = latest
    ? ['recording', 'paused'].includes(latest.status)
      ? '正在录音'
      : latest.summary
        ? '纪要已生成'
        : '等待整理'
    : '还没有会议记录'
  return (
    <CapabilityCard
      icon={CalendarClock}
      title="会议脉搏"
      value={rows.length}
      detail={latest?.title || '录入会议后自动汇总'}
      tone="blue"
      actionLabel={latest ? '打开最近会议' : '开始录入会议'}
      onAction={() => (latest ? onOpen?.(latest.id) : onOpen?.())}
    >
      <div className="capability-card-body">
        {latest ? (
          <>
            <div className="capability-card-primary">
              <strong title={latest.title}>{latest.title}</strong>
              <span>{status}</span>
            </div>
            <p className="capability-card-excerpt">
              {latest.summary?.overview || latest.notes || '打开会议后可以继续转写、生成摘要并同步行动项。'}
            </p>
            <div className="capability-card-meta">
              <span>{actionItems} 个行动项</span>
              <span>{latest.summary ? '可复盘' : '待生成摘要'}</span>
            </div>
          </>
        ) : (
          <p className="capability-card-empty">把录音或文字交给会议工作台，首页会显示最新进展。</p>
        )}
      </div>
    </CapabilityCard>
  )
}

function LearningPulseCard({ live, data, onReview }) {
  const due = live.filter((item) => item.kind === 'learningCard' && isCardDue(item, data.today))
  const latest = data.learningReview?.recentLogs?.[0] || data.learningReview?.olderLogs?.[0]
  const plan = latest && live.find((item) => item.id === latest.planId)
  const latestStudyDate = latest?.reviewedOn
  return (
    <CapabilityCard
      icon={GraduationCap}
      title="学习节奏"
      value={due.length}
      detail={data.learningReview?.config?.enabled === false ? '复习提醒已暂停' : '今日待复习卡片'}
      tone="amber"
      actionLabel={due.length ? '开始复习' : '打开学习'}
      onAction={() => (due.length ? onReview?.() : go('learning'))}
    >
      <div className="capability-card-body">
        <div className="capability-card-primary">
          <strong>{due.length ? `今天有 ${due.length} 张待复习卡` : '今天没有到期复习'}</strong>
          <span>{plan?.title || '保持今天的学习节奏'}</span>
        </div>
        <div className="capability-card-meta">
          <span>最近复习 {latestStudyDate ? shortDate(latestStudyDate, data.today) : '暂无记录'}</span>
          <span>{data.learningReview?.config?.enabled === false ? '提醒已暂停' : '按记忆曲线安排'}</span>
        </div>
      </div>
    </CapabilityCard>
  )
}

function ActionInboxCard({ pending, tasks, today, onTask, onPending }) {
  const overdue = tasks.filter((task) => delayed(task, today))
  const total = overdue.length + pending.length
  const first = overdue[0] || pending[0]
  return (
    <CapabilityCard
      icon={Inbox}
      title="行动收件箱"
      value={total}
      detail="逾期待办与待审批动作"
      tone="teal"
      actionLabel={total ? '处理下一项' : '查看全部待办'}
      onAction={() =>
        overdue[0] ? onTask?.(overdue[0].id) : pending[0] ? onPending?.(pending[0].id) : onTask?.()
      }
    >
      <div className="capability-card-body">
        {first ? (
          <>
            <div className="capability-card-primary">
              <strong title={overdue[0]?.title || proposalTitle(pending[0])}>
                {overdue[0]?.title || proposalTitle(pending[0])}
              </strong>
              <span>{overdue[0] ? '逾期待办' : '待审批提案'}</span>
            </div>
            <div className="capability-card-meta">
              <span>{overdue.length} 个逾期</span>
              <span>{pending.length} 个待审批</span>
            </div>
          </>
        ) : (
          <p className="capability-card-empty">收件箱清空了，继续保持这个节奏。</p>
        )}
      </div>
    </CapabilityCard>
  )
}

function TimeBudgetCard({ tasks, data }) {
  const { count, minutes: blockMinutes, estimate } = dayBudget(data.timeBlocks || [], tasks, data.today)
  return (
    <CapabilityCard
      icon={Timer}
      title="时间预算"
      value={blockMinutes ? blockMinutes + ' 分钟' : '—'}
      detail="今天已排入时间块"
      tone="blue"
      href="#tasks/calendar"
      actionLabel="打开时间安排"
    >
      <div className="capability-card-body">
        <div className="capability-card-primary">
          <strong>{estimate ? `待办估时 ${estimate} 分钟` : '还没有填写待办估时'}</strong>
          <span>时间块与任务估时分开计算</span>
        </div>
        <div className="capability-card-meta">
          <span>{count} 个时间块</span>
          <span>{blockMinutes ? '按计划推进' : '可以安排第一段专注'}</span>
        </div>
      </div>
    </CapabilityCard>
  )
}

function FocusTrendCard({ data }) {
  const sessions = completedFocus(data.focus)
  const todayMs = Date.parse(data.today + 'T00:00:00')
  const weekStart = Number.isFinite(todayMs) ? todayMs - 6 * 86400000 : 0
  const week = sessions.filter((session) => {
    const started = Date.parse(session.startedAt || session.endedAt || '')
    return started >= weekStart && started <= todayMs + 86400000
  })
  const total = totalFocusSeconds(week)
  const dailyAverage = week.length ? Math.round(total / 60 / 7) : 0
  const latest = week[0]
  return (
    <CapabilityCard
      icon={Timer}
      title="专注趋势"
      value={focusDuration(total)}
      detail={`近 7 天 ${week.length} 次专注`}
      tone="teal"
      href="#focus"
      actionLabel="打开专注"
    >
      <div className="capability-card-body">
        <div className="capability-card-primary">
          <strong>{week.length ? `日均 ${dailyAverage} 分钟` : '还没有本周专注记录'}</strong>
          <span>{latest?.label || latest?.reviewTitle || '从一个 25 分钟专注开始'}</span>
        </div>
        <div className="capability-card-meta">
          <span>累计 {focusDuration(total)}</span>
          <span>{week.length ? '节奏已建立' : '等待第一次记录'}</span>
        </div>
      </div>
    </CapabilityCard>
  )
}

function DayProgress({ done, total }) {
  const fraction = total ? done / total : 0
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
        <circle
          cx="19"
          cy="19"
          r="16"
          fill="none"
          stroke="currentColor"
          strokeWidth="3.4"
          strokeLinecap="round"
          pathLength="1"
          strokeDasharray="1"
          strokeDashoffset={1 - fraction}
        />
      </svg>
      <ListTodo size={17} />
    </span>
  )
}

function DayWindow({ selected, memory, children }) {
  const frame = useVisitPanes(memory, 'today', selected)
  return (
    <div ref={frame} className="day-window" role="group" aria-label="待办列表" tabIndex={0}>
      {children}
    </div>
  )
}

export function Today({ memory }) {
  const { data, live, tasks, pending, open, permission, edit, startDraft, paired, projects = [] } = useStack()
  const canBatch = pending.filter((p) => p.status === 'pending').length > 1
  const today = data.today
  const todayHoliday = dayInfo(today, data.holidays)
  const [selection, setSelection] = useVisitState(memory, 'selectedDay', null)
  const [prioritized, setPrioritized] = useVisitState(memory, 'prioritized', true)
  const [finishedOpen, setFinishedOpen] = useVisitState(memory, 'finishedOpen', false)
  const selected = selection || today
  const isToday = selected === today
  const { byDate, counts: scheduled } = React.useMemo(() => daySchedule(tasks, today), [tasks, today])
  const todayItems = React.useMemo(
    () => prioritizeDay(byDate.get(today) || [], today, today),
    [byDate, today],
  )
  const list = React.useMemo(() => {
    const raw = byDate.get(selected) || []
    if (!prioritized) return raw
    return isToday ? todayItems : prioritizeDay(raw, selected, today)
  }, [byDate, isToday, prioritized, selected, today, todayItems])
  const done = React.useMemo(
    () => tasks.filter((r) => r.status === 'completed' && formatDate(r.completedAt) === selected),
    [tasks, selected],
  )
  const delayedCount = todayItems.filter((task) => delayed(task, today)).length
  const summary = (
    <>
      <time dateTime={today}>
        {Number(today.slice(5, 7))}月{Number(today.slice(8))}日 ·{' '}
      </time>
      {todayItems.length ? todayItems.length + ' 项待办' : '暂无待办'}
      {delayedCount > 0 && ' · ' + delayedCount + ' 项延误'}
    </>
  )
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
            <button aria-label="查看待审批" className="icon" onClick={() => go('chat/pending')}>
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
        {list.length > 1 && (
          <button
            className="day-priority"
            type="button"
            aria-label="优先处理延误和重要待办"
            aria-pressed={prioritized}
            title={prioritized ? '已优先显示延误和重要待办，点击恢复原顺序' : '优先显示延误和重要待办'}
            onClick={() => setPrioritized((current) => !current)}
          >
            <ArrowDownWideNarrow size={15} />
            <span>优先处理</span>
          </button>
        )}
        <NoteDiaryButton date={selected} />
        <button className="subtle" onClick={() => go('tasks')}>
          全部待办
          <ChevronRight size={15} />
        </button>
        <button
          className="icon day-add"
          aria-label="在所选日期新建待办"
          onClick={() => edit({ kind: 'task', planDate: selected })}
        >
          <Plus size={19} />
        </button>
      </header>
      <DayWindow key={selected} memory={memory} selected={selected}>
        <DayItems items={list}>
          {!list.length && (
            <div className="day-off">
              <Paper />
              <h3>{isToday ? (done.length ? '今天的待办都完成了' : '今天还没有待办') : '这一天没有待办'}</h3>
              <p>在下方输入标题，回车即可添加。</p>
            </div>
          )}
          {!!done.length && (
            <details
              className="finished"
              open={finishedOpen}
              onToggle={(event) => setFinishedOpen(event.currentTarget.open)}
            >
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
      </DayWindow>
      <QuickTask memory={memory} planDate={selected} currentDay={today} />
    </section>
  )
  const meetingList = (data.meetings || []).filter((meeting) => !meeting.deletedAt)
  const capabilityCards = [
    {
      id: 'projects',
      label: '项目健康',
      hint: '完成率、截止日期与风险',
      content: <ProjectHealthCard projects={projects} tasks={tasks} today={today} />,
      defaultFrame: { x: 0, y: 0, w: 2, h: 2, size: '2x2', visible: false },
    },
    {
      id: 'meetings',
      label: '会议脉搏',
      hint: '最新纪要、行动项与录音状态',
      content: <MeetingPulseCard meetings={meetingList} onOpen={(id) => (id ? open(id) : go('meetings'))} />,
      defaultFrame: { x: 0, y: 0, w: 2, h: 2, size: '2x2', visible: false },
    },
    {
      id: 'learning',
      label: '学习节奏',
      hint: '今日到期卡片与最近学习记录',
      content: (
        <LearningPulseCard live={live} data={data} onReview={() => edit({ special: 'reviewQueue' })} />
      ),
      defaultFrame: { x: 0, y: 0, w: 2, h: 1, size: '2x1', visible: false },
    },
    {
      id: 'action-inbox',
      label: '行动收件箱',
      hint: '聚合逾期待办与待审批动作',
      content: (
        <ActionInboxCard
          pending={pending}
          tasks={todayItems}
          today={today}
          onTask={(id) => (id ? open(id) : go('tasks'))}
          onPending={(id) => go(id ? 'chat/' + id : 'chat/pending')}
        />
      ),
      defaultFrame: { x: 0, y: 0, w: 2, h: 1, size: '2x1', visible: false },
    },
    {
      id: 'time-budget',
      label: '时间预算',
      hint: '时间块与待办估时对照',
      content: <TimeBudgetCard tasks={todayItems} data={data} />,
      defaultFrame: { x: 0, y: 0, w: 2, h: 1, size: '2x1', visible: false },
    },
    {
      id: 'focus-trend',
      label: '专注趋势',
      hint: '近七天专注时长与节奏',
      content: <FocusTrendCard data={data} />,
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
          <FocusCard
            data={data}
            tasks={tasks}
            onFocus={(initial) => edit({ special: 'focusLaunch', initial })}
            onTask={(taskId) => open(taskId)}
          />
        </section>
      ),
    },
    {
      id: 'folia',
      label: 'Folia 音乐',
      hint: '沉浸式音乐播放与歌词舞台',
      content: <FoliaHomeCard />,
      defaultFrame: { x: 2, y: 0, w: 1, h: 1, size: '1x1', visible: true },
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
            memory={memory}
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
      defaultFrame: { x: 3, y: 0, w: 1, h: 1, size: '1x1', visible: true },
    },
    { id: 'tasks', label: '今日待办', hint: '主任务面板', content: taskCard },
    ...capabilityCards,
  ]
  return (
    <>
      <WidgetBoard
        catalog={catalog}
        summary={summary}
        actions={
          pending.length > 0 ? (
            <button
              type="button"
              className="widget-action"
              aria-label={canBatch ? '批量审批' : '待审批'}
              title={pending.length + ' 项待审批'}
              onClick={() => go('chat/pending')}
            >
              <ListChecks size={14} /> {canBatch ? '批量审批' : '待审批'} {pending.length}
            </button>
          ) : todayItems.length > 0 && !paired ? (
            <button
              type="button"
              className="widget-action day-plan-action"
              aria-label="安排今天"
              title="起草问题，确认发送后根据待办和日历建议优先顺序"
              onClick={() => startDraft(dayQuestion)}
            >
              <Sparkles size={15} /> <span>安排今天</span>
            </button>
          ) : null
        }
      />
      <div className="capture">{paired ? <PairedCapture /> : <Composer home />}</div>
    </>
  )
}
