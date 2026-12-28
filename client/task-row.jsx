import React from 'react'
import { createDraftStore } from './draft-store.mjs'
import {
  Check,
  ChevronRight,
  CalendarDays,
  Plus,
  Flag,
  Bell,
  ListChecks,
  CalendarClock,
  Paperclip,
  GraduationCap,
  Link2,
  MessageSquareText,
  Mic,
} from 'lucide-react'
import { useDraft, useStack, labels, shortDate, reminderNames, Dot } from './common'
import { displayReminder, nextReminder } from '../shared/reminder-views.mjs'
import { RepeatMark } from './repeat-mark'
import { TASK_VISUAL_STATES, taskVisualState, delayDays, taskStatusText } from '../shared/task-status.mjs'

export function TaskRow({ r: record, hideProject = false, daily = false, leaving = false, handle }) {
  const { open, openMenu, act, lookup, data } = useStack()
  // An exiting row keeps its old props. Draw the tick only if the saved
  // record really was completed, never on a deletion or a schedule change.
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
            {visualState === 'delayed' ? (
              <span className="day-urgency is-late">延误 {delayDays(r, today)} 天</span>
            ) : r.priority === 'high' && !done && !cancel ? (
              <span className="day-urgency">高优先级</span>
            ) : null}
            {r.planDate && r.planTime && (
              <span className="day-appointment">
                <CalendarDays size={13} />
                {r.planDate !== today && shortDate(r.planDate, today) + ' '}
                {r.planTime}
              </span>
            )}
            {p && !hideProject && (
              <span className="day-context" title={p.title}>
                <Dot id={p.id} />
                <bdi>{p.title}</bdi>
              </span>
            )}
            {lp && !hideProject && (
              <span className="day-context" title={lp.title}>
                <GraduationCap size={13} />
                <bdi>{lp.title}</bdi>
              </span>
            )}
            {!p && !lp && r.tags?.length > 0 && (
              <span className="day-context">
                <bdi>#{r.tags[0]}</bdi>
              </span>
            )}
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
            {r.planDate && !r.planTime && !r.dueDate && !time && !planLate && (
              <span className={planLate ? 'danger' : ''}>
                <CalendarDays size={13} />
                计划 {shortDate(r.planDate, today)}
              </span>
            )}
            {time && (
              <span className="day-reminder" title={reminder.label}>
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

export function QuickTask({ planDate, currentDay, projectId = null, memory, learningPlanId, stage }) {
  const { write, toast, edit } = useStack()
  const drafts = React.useMemo(
    () => (memory ? (memory.quickDrafts ??= createDraftStore()) : createDraftStore()),
    [memory],
  )
  const key = learningPlanId
    ? ['learning', learningPlanId, stage?.id].join('/')
    : [planDate, projectId].join('/')
  const { text: value, saving: busy } = useDraft(drafts, key)
  const extra = {
    ...(planDate ? { planDate } : {}),
    ...(projectId ? { projectId } : {}),
    ...(learningPlanId ? { learningPlanId, learningStageId: stage?.id ?? null } : {}),
  }
  const placeholder = learningPlanId
    ? stage ? '添加学习待办' : '添加学习待办（不限阶段）'
    : planDate ? '添加' + (planDate === currentDay ? '今日' : shortDate(planDate, currentDay)) + '待办' : '添加待办'
  const label = stage ? '给「' + stage.title + '」添加学习待办' : learningPlanId ? placeholder : '快速添加待办'
  const create = async (e) => {
    e.preventDefault()
    try {
      await drafts.save(key, (text) => write({ kind: 'task' }, 'create', { title: text.trim(), ...extra }))
    } catch (e) {
      toast(e.message)
    }
  }
  return (
    <form className="quick" onSubmit={create}>
      <button
        type="button"
        className="icon"
        title={learningPlanId ? "填写学习待办详情" : "填写待办详情"}
        onClick={() => edit({ kind: 'task', title: value, ...extra })}
      >
        <Plus size={18} />
      </button>
      <input
        value={value}
        aria-label={label}
        maxLength={500}
        placeholder={placeholder}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) {
            event.preventDefault()
          }
        }}
        onChange={(e) => drafts.set(key, e.target.value)}
      />
      {value.trim() ? (
        <button className="link" type="submit" disabled={busy}>
          {busy ? '保存中…' : '保存 ↵'}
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
