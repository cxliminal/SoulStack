import { FocusHistory } from './focus-history'
import { completedFocus, focusDuration, totalFocusSeconds } from '../shared/focus-summary.mjs'
import { NoteClip, RelatedNotes } from './note-clip'
import { ProjectNoteCollections } from './note-collections'
import React, { useState } from 'react'
import { useVisitScroll } from './visit-state'
import {
  ChevronRight,
  CalendarDays,
  Plus,
  Timer,
  ListTodo,
  Flag,
  ArrowLeft,
  Pencil,
  MessageSquareText,
  Mic,
} from 'lucide-react'
import { useStack, go, Empty, Badge, SmallAdd, colorFor } from './common'
import { useTaskSort } from './task-sort'
import { TaskSortMenu } from './task-sort-menu'
import { ProjectFiles } from './attachments'
import { FolderMark, ProgressDial, progressLabel, ProjectMenuButton } from './project-marks'
import { ProjectPinButton } from './project-order'
import { MEETING_STATUS_LABELS } from '../shared/meeting-status.mjs'
import { meetingOrigin } from '../shared/meetings.mjs'
import { TASK_VIEWS, ViewSwitcher, useSavedView } from './view-switcher'
import { DetailHeading } from './list-controls'
import { TaskRow, QuickTask } from './task-row'
import { TaskViewport } from './task-viewport'
import './material/details.css'

const StartMeetingModal = React.lazy(async () => ({
  default: (await import('./meetings')).StartMeetingModal,
}))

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
  const origin = meetingOrigin(data, id)
  const showOrigin = origin && !relatedMeetings.some((m) => m.id === origin.id)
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
            <span>{progressLabel(done, related.length)}</span>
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
          {['list', 'cards', 'table'].includes(view) && <QuickTask memory={memory} projectId={id} />}
          <TaskViewport key={view} view={view} memory={memory} sort={sort} projectId={id} inProject />
        </section>
        <aside className="project-resources">
          <ProjectThreads key={id} projectId={id} />
          <section className="work-sheet project-threads project-meetings" data-lens="">
            <DetailHeading title="关联会议" icon={Mic} count={relatedMeetings.length + (showOrigin ? 1 : 0)}>
              <SmallAdd label="发起会议" onClick={() => setMeetingModalMode('recording')} />
            </DetailHeading>
            {showOrigin && (
              <button type="button" onClick={() => go(origin.route)}>
                <span className="truncate">来源会议 · {origin.title}</span>
                <small>回看行动项原话</small>
              </button>
            )}
            {relatedMeetings.length ? (
              relatedMeetings.slice(0, 5).map((meeting) => (
                <button type="button" key={meeting.id} onClick={() => go('meetings/' + meeting.id)}>
                  <span className="truncate">{meeting.title}</span>
                  <small>{MEETING_STATUS_LABELS[meeting.status] || meeting.status}</small>
                  {meeting.summary?.overview && <p className="meta">{meeting.summary.overview}</p>}
                </button>
              ))
            ) : showOrigin ? null : (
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
        <React.Suspense fallback={<span role="status">正在打开会议…</span>}>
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
        </React.Suspense>
      )}
    </div>
  )
}
