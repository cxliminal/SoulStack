import { NoteClip, RelatedNotes } from './note-clip'
import { AutoReminders } from './auto-reminders'
import { LiquidSelection } from './liquid'
import { cancelTap, playSound } from './sounds.mjs'
import { TemporalField } from './temporal-field'
import React, { useEffect, useRef, useState } from 'react'
import {
  ArrowLeft,
  ArrowUp,
  ArrowDown,
  ArrowUpRight,
  Bell,
  CalendarDays,
  Check,
  Clock,
  ExternalLink,
  Flag,
  Folder,
  GraduationCap,
  History,
  Link2,
  ListChecks,
  MessageSquareText,
  Mic,
  Pin,
  Plus,
  Sparkles,
  Tag,
  Timer,
  Trash2,
  UsersRound,
  X,
} from 'lucide-react'
import { api, Busy, Dot, Empty, formatDate, go, labels, reminderNames, useStack } from './common'
import {
  AttachmentPicker,
  InlineRecordFiles,
  NoteAttachments,
  uploadFiles,
  useAttachmentDraft,
  useFileDrop,
  useRecordAttachmentDraft,
} from './attachments'
import { Recurrence, useRecurrence } from './recurrence'
import { StartMeetingModal } from './meetings'
import { MEETING_STATUS_LABELS } from '../shared/meetings.mjs'
import { taskStatus } from '../shared/task-status.mjs'
import { editableTaskStates, taskStatusFields, TaskStatusBadge } from './task-status'
import './task-detail.css'

const noteKinds = [
  { id: 'progress', label: '进展' },
  { id: 'note', label: '随记' },
  { id: 'decision', label: '决策' },
  { id: 'blocker', label: '阻塞' },
  { id: 'review', label: '复盘' },
]
const noteKindLabel = Object.fromEntries(noteKinds.map((k) => [k.id, k.label]))

const estimatePresets = [
  { minutes: 15, label: '15 分钟' },
  { minutes: 30, label: '30 分钟' },
  { minutes: 60, label: '1 小时' },
  { minutes: 120, label: '2 小时' },
]

function addDays(isoDate, days) {
  const date = new Date(isoDate + 'T12:00:00Z')
  date.setUTCDate(date.getUTCDate() + days)
  return date.toISOString().slice(0, 10)
}

function nextWeekday(isoDate, targetDay) {
  const date = new Date(isoDate + 'T12:00:00Z')
  const diff = (targetDay - date.getUTCDay() + 7) % 7 || 7
  date.setUTCDate(date.getUTCDate() + diff)
  return date.toISOString().slice(0, 10)
}

function dayDiff(fromIso, toIso) {
  const a = new Date(fromIso + 'T12:00:00Z')
  const b = new Date(toIso + 'T12:00:00Z')
  return Math.round((b - a) / 86_400_000)
}

function formatMinutes(minutes) {
  if (!minutes) return ''
  if (minutes < 60) return minutes + ' 分钟'
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m ? `${h} 小时 ${m} 分钟` : `${h} 小时`
}

function formatSeconds(seconds) {
  if (!seconds) return '0 分钟'
  const mins = Math.round(seconds / 60)
  if (mins < 1) return seconds + ' 秒'
  return formatMinutes(mins)
}

function hostnameOf(url) {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

function DueBadge({ dueDate, today, status }) {
  if (!dueDate || status === 'completed' || status === 'cancelled') return null
  const diff = dayDiff(today, dueDate)
  if (diff < 0) return null
  if (diff === 0) return <span className="task-chip warn">今天截止</span>
  if (diff <= 3) return <span className="task-chip warn">还有 {diff} 天截止</span>
  return <span className="task-chip">还有 {diff} 天</span>
}

function RecurrenceCard({ record, onSave, busy, selection }) {
  const form = {
    status: record.status,
    planDate: record.planDate || null,
    remindAt: record.remindAt || null,
  }
  const repeat = useRecurrence(record, form, selection)
  const changed = Object.keys(repeat.fields).some(
    (k) => JSON.stringify(repeat.fields[k]) !== JSON.stringify(record[k]),
  )
  return (
    <div className="inspector-block">
      <div className="recurrence-wrap">
        <Recurrence record={record} form={form} draft={repeat} />
      </div>
      {changed && (
        <div className="inline-save-row">
          <button
            type="button"
            className="primary small"
            disabled={busy || !!repeat.error}
            onClick={() => onSave({ ...repeat.fields, ...repeat.metadata })}
          >
            保存重复设置
          </button>
        </div>
      )}
    </div>
  )
}

function NoteEditForm({ taskId, note, onSaved, onCancel, onError }) {
  const [version] = useState(note.version)
  const [kind, setKind] = useState(note.kind)
  const [content, setContent] = useState(note.content || '')
  const [saving, setSaving] = useState(false)
  const files = useRecordAttachmentDraft(note.attachments || [])
  const editScope = useRef(null)
  useFileDrop(files, saving, editScope, true)
  const canSave = (content.trim().length > 0 || files.items.length > 0) && !saving && !files.reading

  async function save(e) {
    e.preventDefault()
    if (!canSave) return
    setSaving(true)
    try {
      const payload = {
        op: 'update',
        id: note.id,
        version,
        kind,
        content: content.trim(),
        ...(files.removed.length ? { removeAttachmentIds: files.removed } : {}),
      }
      const updated = files.added.length
        ? await uploadFiles(`tasks/${taskId}/notes`, payload, files.added, files.setProgress)
        : await api(`tasks/${taskId}/notes`, payload)
      onSaved(updated)
    } catch (err) {
      onError(err.message)
    } finally {
      setSaving(false)
      files.setProgress(null)
    }
  }

  return (
    <form className="note-edit-box" ref={editScope} data-file-target="edit-note" onSubmit={save}>
      <div className="note-kind-pills">
        {noteKinds.map((k) => (
          <button
            key={k.id}
            type="button"
            className={'kind-pill ' + k.id + (kind === k.id ? ' selected' : '')}
            onClick={() => setKind(k.id)}
          >
            {k.label}
          </button>
        ))}
      </div>
      <textarea
        rows={3}
        maxLength={8000}
        value={content}
        placeholder="编辑进展内容（可配合附件留存）"
        onChange={(e) => setContent(e.target.value)}
      />
      <NoteAttachments draft={files} busy={saving || files.reading} />
      <div className="line note-composer-foot">
        <div className="row">
          <AttachmentPicker draft={files} disabled={saving} />
          {files.removed.length > 0 && (
            <button type="button" className="link tiny" disabled={saving} onClick={files.restore}>
              撤销移除 ({files.removed.length})
            </button>
          )}
          {saving && files.progress != null && (
            <span className="meta">{files.progress === 100 ? '正在保存…' : `上传中 ${files.progress}%`}</span>
          )}
        </div>
        <div className="inline-save-row" style={{ marginTop: 0 }}>
          <button type="button" className="outline small" disabled={saving} onClick={onCancel}>
            取消
          </button>
          <button type="submit" className="primary small" disabled={!canSave}>
            {saving && <Busy />}
            保存
          </button>
        </div>
      </div>
    </form>
  )
}

// A response to an earlier save can arrive while the user is already typing the next change.
function useFieldDraft(stored, label, toast) {
  const [draft, setDraft] = useState(null)
  const submitted = useRef(null)
  useEffect(() => {
    const ownSave = submitted.current === stored
    submitted.current = null
    setDraft((current) => {
      if (!current || current.value === stored) return null
      return ownSave ? { ...current, base: stored } : current
    })
  }, [stored])
  const edit = (value) =>
    setDraft((current) =>
      value === stored ? null : { value, base: !current || current.warned ? stored : current.base },
    )
  function ready(value = draft?.value) {
    if (draft && draft.base !== stored && value !== stored) {
      toast(label + '已在别处更新。已保留草稿，按 Esc 读取最新值，或核对后重新编辑再保存。')
      setDraft((current) => current && { ...current, warned: true })
      return false
    }
    submitted.current = value
    return true
  }
  return [draft?.value ?? stored, edit, ready]
}

export function TaskDetail({ id, segmentId, returnToList }) {
  const groupId = React.useId()
  const inspector = useRef(null)
  const heading = useRef(null)
  function jumpTo(section) {
    section.current?.focus({ preventScroll: true })
    section.current?.scrollIntoView({
      block: 'start',
      behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
    })
  }
  const { data, live, lookup, write, edit, open, toast, refresh, createThread, setDraft } =
    useStack()
  const r = lookup(id)
  const reservation = data.timeBlocks?.find(b => b.taskId === id)
  const [details, setDetails] = useState(null)
  const [loadingDetails, setLoadingDetails] = useState(true)
  const [savingField, setSavingField] = useState(false)
  const edits = useRef({ tail: Promise.resolve(), count: 0, saved: null })
  const detailLoad = useRef(null)
  const detailQueue = useRef(Promise.resolve())
  const [scopeChoice, chooseScope] = useState(null)
  const scope = scopeChoice?.version === r?.version && scopeChoice?.id === id ? scopeChoice.scope : 'once'

  // Editable core fields
  const [title, setTitle, titleReady] = useFieldDraft(r?.title || '', '标题', toast)
  const [description, setDescription, descriptionReady] = useFieldDraft(r?.description || '', '说明', toast)
  const [tagInput, setTagInput] = useState('')
  const [estimateInput, setEstimateInput, estimateReady] = useFieldDraft(
    r?.estimateMinutes ? String(r.estimateMinutes) : '',
    '预计耗时',
    toast,
  )

  // Subtasks
  const [newSubtask, setNewSubtask] = useState('')
  const [editingSubtask, setEditingSubtask] = useState(null)
  const [editingSubtaskTitle, setEditingSubtaskTitle] = useState('')

  // Notes
  const [noteKind, setNoteKind] = useState('progress')
  const [noteContent, setNoteContent] = useState('')
  const [noteSaving, setNoteSaving] = useState(false)
  const noteFiles = useAttachmentDraft()
  const noteScope = useRef(null)
  const noteDrop = useFileDrop(noteFiles, noteSaving, noteScope, true)
  const [editingNoteId, setEditingNoteId] = useState(null)

  // Links
  const [linkTitle, setLinkTitle] = useState('')
  const [linkUrl, setLinkUrl] = useState('')
  const [linkNote, setLinkNote] = useState('')
  const [showLinkForm, setShowLinkForm] = useState(false)

  // People
  const [selectedPersonId, setSelectedPersonId] = useState('')
  const [personRole, setPersonRole] = useState('')
  const [showPersonForm, setShowPersonForm] = useState(false)

  // Meetings
  const [meetingModalMode, setMeetingModalMode] = useState(null)
  const [showLinkMeeting, setShowLinkMeeting] = useState(false)
  const [selectedMeetingId, setSelectedMeetingId] = useState('')

  // Reminder draft (needs explicit save or blur so user can finish picking datetime)
  const [remindDraft, setRemindDraft, reminderReady] = useFieldDraft(r?.remindAt || '', '提醒', toast)

  function acceptDetails(result) {
    detailLoad.current?.abort()
    if (result.taskId === id) setDetails(result)
    setLoadingDetails(false)
  }

  async function loadDetails() {
    if (!id) return
    detailLoad.current?.abort()
    const controller = new AbortController()
    detailLoad.current = controller
    try {
      const result = await api('tasks/' + id + '/details', null, { signal: controller.signal })
      if (!controller.signal.aborted) setDetails(result)
    } catch (e) {
      if (!controller.signal.aborted) toast(e.message || '加载待办详情失败。')
    } finally {
      if (!controller.signal.aborted) setLoadingDetails(false)
    }
  }

  useEffect(() => {
    loadDetails()
    return () => detailLoad.current?.abort()
  }, [id, data.revision, r?.version])

  // Scroll only once. A later sync must not pull the reader back to this hit.
  const located = useRef(null)
  useEffect(() => {
    if (!segmentId || details?.taskId !== id || located.current === segmentId) return
    const element = document.getElementById('task-part-' + segmentId)
    if (!element) return
    located.current = segmentId
    element.focus({ preventScroll: true })
    element.scrollIntoView({ block: 'center', behavior: 'instant' })
  }, [details, id, segmentId])

  if (!r || r.kind !== 'task' || r.deletedAt) {
    return (
      <div className="task-detail-page">
        <button className="subtle back" onClick={() => go('tasks')}>
          <ArrowLeft size={15} />
          返回待办
        </button>
        <Empty>
          {r?.deletedAt ? '这条待办已在回收站中。' : '这条待办不存在或已永久删除。'}
          {r?.deletedAt && (
            <div style={{ marginTop: 12 }}>
              <button className="outline" onClick={() => go('trash')}>
                前往回收站查看
              </button>
            </div>
          )}
        </Empty>
      </div>
    )
  }

  const project = lookup(r.projectId)
  const projectName = project && !project.deletedAt ? project.title : null
  const backLabel =
    returnToList?.projectId && returnToList.projectId !== project?.id
      ? '返回项目'
      : returnToList?.label || projectName || '所有待办'
  const learningPlan = lookup(r.learningPlanId)
  const learningStages = live
    .filter((s) => s.kind === 'learningStage' && s.planId === r.learningPlanId)
    .sort((a, b) => a.ordinal - b.ordinal)
  const projects = live.filter((p) => p.kind === 'project')
  const learningPlans = live.filter((p) => p.kind === 'learningPlan')
  const allPeople = live.filter((p) => p.kind === 'person')
  const receipts = data.receipts.filter((rec) => rec.targetId === r.id).slice(0, 8)
  const done = r.status === 'completed'
  const cancelled = r.status === 'cancelled'
  const visualState = taskStatus(r, data.today)
  const progress = taskStatus(r)
  const tags = Array.isArray(r.tags) ? r.tags : []

  const subtasks = details?.subtasks || []
  const subtaskDone = subtasks.filter((s) => s.done).length
  const subtaskPercent = subtasks.length ? Math.round((subtaskDone / subtasks.length) * 100) : 0
  const notes = details?.notes || []
  const links = details?.links || []
  const relatedPeople = details?.people || []
  const focusSessions = details?.focusSessions || []
  const linkedMeetings = details?.meetings || []
  const totalFocusSeconds = details?.totalFocusSeconds || 0
  const linkedPersonIds = new Set(relatedPeople.map((p) => p.personId))
  const availablePeople = allPeople.filter((p) => !linkedPersonIds.has(p.id))
  const unlinkedMeetings = (data.meetings || []).filter((m) => !m.deletedAt && m.taskId !== r.id)

  // Serialize only this editor's writes. Chain from our committed record so a competing
  // writer still fails the server's version check instead of being silently retried.
  function queueTaskEdit(op, changes = {}, files) {
    if (op !== 'update' || changes.status || Object.hasOwn(changes, 'remindAt')) cancelTap()
    const queue = edits.current
    queue.count++
    setSavingField(true)
    const run = queue.tail
      .then(async () => {
        const prev = queue.saved
        const base = prev?.id === r.id && prev.version > r.version ? prev : r
        const values = typeof changes === 'function' ? changes(base) : changes
        const diff = {}
        if (op === 'update') {
          for (const [key, value] of Object.entries(values)) {
            if (JSON.stringify(value) !== JSON.stringify(base[key])) diff[key] = value
          }
          if (!Object.keys(diff).length && !files) return true
          if (base.seriesActive && base.status === 'active')
            diff.repeatScope = files ? 'once' : (values.repeatScope ?? scope)
        }
        if (op === 'complete' && base.status === 'completed') return true
        const result = await write(base, op, diff, undefined, files)
        queue.saved = result.record
        return true
      })
      .catch((error) => {
        toast(error.message)
        return false
      })
      .finally(() => {
        if (!--queue.count) setSavingField(false)
      })
    queue.tail = run
    return run
  }

  function patchTask(changes) {
    return queueTaskEdit('update', changes)
  }

  function setPlanDate(date) {
    return patchTask(date ? { planDate: date } : { planDate: null, planTime: null })
  }

  function toggleStatus() {
    return done || cancelled ? patchTask({ status: 'active' }) : queueTaskEdit('complete')
  }

  async function saveTitle() {
    const clean = title.trim()
    if (!clean) {
      setTitle(r.title)
      return
    }
    if (!titleReady(clean)) return
    setTitle(clean)
    await patchTask({ title: clean })
  }

  async function saveDescription() {
    const clean = description.trim()
    if (!descriptionReady(clean)) return
    setDescription(clean)
    await patchTask({ description: clean })
  }

  async function addTags(raw) {
    const incoming = raw
      .split(/[\s，,、#]+/)
      .map((s) => s.trim())
      .filter(Boolean)
    if (!incoming.length) return
    setTagInput('')
    const success = await patchTask((base) => {
      const next = [...new Set([...(base.tags || []), ...incoming])]
      if (next.length > 16) throw new Error('每项待办最多添加 16 个标签。')
      return { tags: next }
    })
    if (!success) setTagInput((v) => v || raw)
  }

  async function removeTag(name) {
    await patchTask((base) => ({ tags: base.tags.filter((t) => t !== name) }))
  }

  function mutateDetail(endpoint, payload, onSuccess, onError) {
    const toggleStep = endpoint === 'subtasks' && payload.op === 'toggle'
    if (toggleStep) cancelTap()
    const run = detailQueue.current
      .then(async () => {
        const updated = await api(`tasks/${r.id}/${endpoint}`, payload)
        if (toggleStep) playSound(payload.done ? 'step' : 'reopen')
        acceptDetails(updated)
        onSuccess?.()
        refresh()
      })
      .catch((e) => {
        toast(e.message)
        onError?.()
        loadDetails()
      })
    detailQueue.current = run
    return run
  }

  async function handleAddSubtask(e) {
    e.preventDefault()
    if (!newSubtask.trim()) return
    const text = newSubtask
    setNewSubtask('')
    await mutateDetail('subtasks', { op: 'create', title: text.trim() }, null, () =>
      setNewSubtask((v) => v || text),
    )
  }

  async function handleAddNote(e) {
    e.preventDefault()
    if (noteSaving || noteFiles.reading) return
    if (!noteContent.trim() && !noteFiles.items.length) return
    setNoteSaving(true)
    try {
      const payload = { op: 'create', kind: noteKind, content: noteContent.trim() }
      const updated = noteFiles.items.length
        ? await uploadFiles(`tasks/${r.id}/notes`, payload, noteFiles.items, noteFiles.setProgress)
        : await api(`tasks/${r.id}/notes`, payload)
      acceptDetails(updated)
      setNoteContent('')
      if (noteFiles.items.length) noteFiles.remove(noteFiles.items)
      refresh()
    } catch (err) {
      toast(err.message)
    } finally {
      setNoteSaving(false)
      noteFiles.setProgress(null)
    }
  }

  async function handleAddLink(e) {
    e.preventDefault()
    if (!linkUrl.trim()) return
    await mutateDetail(
      'links',
      { op: 'create', title: linkTitle.trim(), url: linkUrl.trim(), note: linkNote.trim() },
      () => {
        setLinkTitle('')
        setLinkUrl('')
        setLinkNote('')
        setShowLinkForm(false)
      },
    )
  }

  async function handleAddPerson(e) {
    e.preventDefault()
    if (!selectedPersonId) return
    await mutateDetail('people', { op: 'add', personId: selectedPersonId, role: personRole.trim() }, () => {
      setSelectedPersonId('')
      setPersonRole('')
      setShowPersonForm(false)
    })
  }

  async function handleLinkExistingMeeting(e) {
    e.preventDefault()
    const target = unlinkedMeetings.find((m) => m.id === selectedMeetingId)
    if (!target) return
    try {
      await api('meetings', {
        op: 'update',
        id: target.id,
        version: target.version,
        changes: { taskId: r.id },
      })
      setSelectedMeetingId('')
      setShowLinkMeeting(false)
      await loadDetails()
      await refresh()
      toast('已关联会议 · ' + target.title)
    } catch (err) {
      toast(err.message || '关联会议失败。')
    }
  }

  async function unlinkMeeting(m) {
    try {
      await api('meetings', {
        op: 'update',
        id: m.id,
        version: m.version,
        changes: { taskId: null },
      })
      await loadDetails()
      await refresh()
      toast('已解除会议关联')
    } catch (err) {
      toast(err.message || '解除关联失败。')
    }
  }

  async function discussWithAI() {
    const created = await createThread(r.title.slice(0, 28), 'readonly', false, {
      projectId: project && !project.deletedAt ? project.id : undefined,
    })
    if (created) {
      setDraft(`关于待办「${r.title}」，帮我`, created.id)
      setTimeout(() => document.querySelector('.composer textarea')?.focus(), 80)
    }
  }

  async function moveToTrash() {
    try {
      if (!(await queueTaskEdit('delete'))) return
      go(project && !project.deletedAt ? 'project/' + project.id : 'tasks')
    } catch (e) {
      toast(e.message)
    }
  }

  const descriptionDirty = description.trim() !== (r.description || '')
  const remindDirty = (remindDraft || null) !== (r.remindAt || null)
  const planTime = reservation?.start || r.planTime
  const hasAutoReminder = r.autoRemind !== false && r.status === 'active' && r.autoReminders?.length

  return (
    <div className="task-detail-page">
      <div className="line task-detail-topbar glass-heading lens" ref={heading} tabIndex={-1} data-lens="">
        <div className="task-breadcrumb">
          <button
            type="button"
            className="subtle back"
            onClick={
              returnToList?.back ||
              (() => go(project && !project.deletedAt ? 'project/' + project.id : 'tasks'))
            }
          >
            <ArrowLeft size={15} />
            {backLabel}
          </button>
          {returnToList && projectName && project.id !== returnToList.projectId && (
            <button type="button" className="subtle back" onClick={() => go('project/' + project.id)}>
              <Folder size={15} />
              {project.title}
            </button>
          )}
          {learningPlan && !learningPlan.deletedAt && (
            <button type="button" className="subtle back" onClick={() => go('learning/' + learningPlan.id)}>
              <GraduationCap size={15} />
              {learningPlan.title}
            </button>
          )}
        </div>
        <div className="task-topbar-actions">
          <button
            type="button"
            className="outline"
            onClick={() =>
              edit({
                special: 'focusLauncher',
                initial: {
                  taskId: r.id,
                  planId: r.learningPlanId || '',
                  stageId: r.learningStageId || '',
                  label: r.title,
                },
              })
            }
          >
            <Timer size={15} />
            开启专注
          </button>
          <button type="button" className="outline" onClick={() => setMeetingModalMode('recording')}>
            <Mic size={15} />
            发起会议
          </button>
          <button type="button" className="outline" onClick={discussWithAI}>
            <Sparkles size={15} />
            AI 讨论
          </button>
          <button type="button" className="outline danger-outline" title="移入回收站" onClick={moveToTrash}>
            <Trash2 size={15} />
            移入回收站
          </button>
        </div>
      </div>

      <div className="task-detail-grid">
        <div className="task-detail-main">
          <section data-lens="" className={'task-hero-card state-' + visualState}>
            <div className="task-hero-title-row">
              <button
                type="button"
                className={
                  'check task-hero-check ' + (r.priority || '') + (done || cancelled ? ' checked' : '')
                }
                aria-label={(done || cancelled ? '重新开启' : '完成') + r.title}
                onClick={toggleStatus}
              >
                {(done || cancelled) && <Check size={16} strokeWidth={3} />}
              </button>
              <input
                className={'task-hero-title ' + r.status}
                aria-label="待办标题"
                maxLength={500}
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                onBlur={saveTitle}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && !e.nativeEvent.isComposing) setTitle(r.title)
                  if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                    e.preventDefault()
                    e.currentTarget.blur()
                  }
                }}
              />
            </div>

            <div className="task-hero-badges">
              <TaskStatusBadge task={r} today={data.today} detailed />
              {r.priority && (
                <span className={'task-chip priority-' + r.priority}>{labels[r.priority]}优先级</span>
              )}
              <DueBadge dueDate={r.dueDate} today={data.today} status={r.status} />
              {subtasks.length > 0 && (
                <span className="task-chip">
                  <ListChecks size={13} />
                  子步骤 {subtaskDone}/{subtasks.length}
                </span>
              )}
              {linkedMeetings.length > 0 && (
                <span className="task-chip">
                  <Mic size={13} />
                  {linkedMeetings.length} 场会议
                </span>
              )}
              {totalFocusSeconds > 0 && (
                <span className="task-chip">
                  <Timer size={13} />
                  已专注 {formatSeconds(totalFocusSeconds)}
                </span>
              )}
              {r.estimateMinutes && (
                <span className="task-chip">
                  <Clock size={13} />
                  预计 {formatMinutes(r.estimateMinutes)}
                </span>
              )}
            </div>

            <button type="button" className="jump-inspector" onClick={() => jumpTo(inspector)}>
              <CalendarDays size={16} />
              时间与属性
              <span>
                {r.planDate && planTime
                  ? r.planDate.slice(5) + ' ' + planTime
                  : r.remindAt?.replace('T', ' ').slice(5, 16) || r.planDate || r.dueDate || '设置日期'}
              </span>
              <ArrowDown size={15} />
            </button>
            <div className="task-tags-row">
              <Tag size={14} className="task-tags-icon" />
              {tags.map((tag) => (
                <span key={tag} className="task-tag-pill">
                  #{tag}
                  <button type="button" aria-label={'移除标签 ' + tag} onClick={() => removeTag(tag)}>
                    <X size={11} />
                  </button>
                </span>
              ))}
              <form
                className="task-tag-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  addTags(tagInput)
                }}
              >
                <input
                  value={tagInput}
                  maxLength={40}
                  placeholder={tags.length ? '+ 标签' : '+ 添加标签（回车确认）'}
                  aria-label="添加待办标签"
                  onChange={(e) => setTagInput(e.target.value)}
                  onBlur={() => {
                    if (tagInput.trim()) addTags(tagInput)
                  }}
                />
              </form>
            </div>
          </section>

          <section className="task-section" data-lens="">
            <div className="line subhead">
              <h2>背景与说明</h2>
              {!descriptionDirty && (
                <NoteClip
                  folder="待办"
                  title={r.title}
                  route={'task/' + r.id}
                  content={() => ['# ' + r.title, description].filter(Boolean).join('\n\n')}
                />
              )}
              {descriptionDirty && (
                <button type="button" className="primary small" onClick={saveDescription}>
                  保存说明
                </button>
              )}
            </div>
            <textarea
              className="task-description-box"
              rows={4}
              maxLength={4000}
              aria-label="待办说明"
              placeholder="写下这项待办的背景目标、交付标准、前置条件或关键细节…"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing) return
                if (e.key === 'Escape') setDescription(r.description || '')
                if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && descriptionDirty) saveDescription()
              }}
            />
            <RelatedNotes source route={'task/' + r.id} />
            {description?.match(/http:\/\/127\.0\.0\.1:4761\/#notes\/[\da-f-]{36}\/L\d+/i)?.map((url) => (
              <a className="link small" key={url} href={url.slice(url.indexOf('#'))}>
                <ArrowUpRight size={14} /> 打开来源笔记
              </a>
            ))}
          </section>

          <InlineRecordFiles
            key={r.id}
            record={r}
            saveFiles={(files) => queueTaskEdit('update', {}, files)}
          />

          <section className="task-section" data-lens="">
            <div className="line subhead">
              <h2>
                <ListChecks size={19} />
                子步骤清单
                <span className="count">
                  {subtaskDone}/{subtasks.length}
                </span>
              </h2>
              {subtasks.length > 0 && <span className="subtask-pct">{subtaskPercent}%</span>}
            </div>
            {subtasks.length > 0 && (
              <div className="subtask-progress" aria-label={'完成进度 ' + subtaskPercent + '%'}>
                <div className="subtask-progress-fill" style={{ width: subtaskPercent + '%' }} />
              </div>
            )}
            <div className="subtask-list">
              {subtasks.map((st, idx) => {
                const editing = editingSubtask?.id === st.id
                return (
                  <div
                    key={st.id}
                    id={'task-part-' + st.id}
                    tabIndex={-1}
                    className={'subtask-row' + (st.done ? ' done' : '')}
                  >
                    <button
                      type="button"
                      className={'check small-check' + (st.done ? ' checked' : '')}
                      aria-label={(st.done ? '取消完成' : '完成') + '子步骤 ' + st.title}
                      onClick={() =>
                        mutateDetail('subtasks', {
                          op: 'toggle',
                          id: st.id,
                          version: st.version,
                          done: !st.done,
                        })
                      }
                    >
                      {st.done && <Check size={12} strokeWidth={3} />}
                    </button>
                    {editing ? (
                      <input
                        className="subtask-edit-input"
                        value={editingSubtaskTitle}
                        autoFocus
                        maxLength={300}
                        onChange={(e) => {
                          if (editingSubtask.warned) setEditingSubtask(st)
                          setEditingSubtaskTitle(e.target.value)
                        }}
                        onBlur={() => {
                          const clean = editingSubtaskTitle.trim()
                          if (clean && clean !== st.title && editingSubtask.title !== st.title) {
                            setEditingSubtask({ ...editingSubtask, warned: true })
                            toast(
                              '子步骤已在别处更新。已保留草稿，按 Esc 读取最新值，或核对后重新编辑再保存。',
                            )
                            return
                          }
                          setEditingSubtask(null)
                          if (clean && clean !== st.title)
                            mutateDetail('subtasks', {
                              op: 'update',
                              id: st.id,
                              version: st.version,
                              title: clean,
                            })
                        }}
                        onKeyDown={(e) => {
                          if (e.nativeEvent.isComposing) return
                          if (e.key === 'Enter') e.currentTarget.blur()
                          if (e.key === 'Escape') setEditingSubtask(null)
                        }}
                      />
                    ) : (
                      <button
                        type="button"
                        className="subtask-title"
                        onClick={() => {
                          setEditingSubtask(st)
                          setEditingSubtaskTitle(st.title)
                        }}
                      >
                        {st.title}
                      </button>
                    )}
                    <div className="subtask-actions">
                      <button
                        type="button"
                        className="icon"
                        disabled={idx === 0}
                        title="上移"
                        aria-label="上移子步骤"
                        onClick={() =>
                          mutateDetail('subtasks', {
                            op: 'reorder',
                            id: st.id,
                            version: st.version,
                            direction: 'up',
                          })
                        }
                      >
                        <ArrowUp size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon"
                        disabled={idx === subtasks.length - 1}
                        title="下移"
                        aria-label="下移子步骤"
                        onClick={() =>
                          mutateDetail('subtasks', {
                            op: 'reorder',
                            id: st.id,
                            version: st.version,
                            direction: 'down',
                          })
                        }
                      >
                        <ArrowDown size={13} />
                      </button>
                      <button
                        type="button"
                        className="icon"
                        title="删除子步骤"
                        aria-label={'删除子步骤 ' + st.title}
                        onClick={() =>
                          mutateDetail('subtasks', { op: 'delete', id: st.id, version: st.version })
                        }
                      >
                        <X size={14} />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
            <form className="subtask-add" onSubmit={handleAddSubtask}>
              <Plus size={16} />
              <input
                value={newSubtask}
                maxLength={300}
                aria-label="添加子步骤"
                placeholder="拆解一个具体步骤，按 Enter 添加…"
                onChange={(e) => setNewSubtask(e.target.value)}
              />
              {newSubtask.trim() && (
                <button type="submit" className="link">
                  添加 ↵
                </button>
              )}
            </form>
          </section>

          <section className="task-section" data-lens="">
            <div className="line subhead">
              <h2>
                <MessageSquareText size={19} />
                进展与过程记录
                <span className="count">{notes.length}</span>
              </h2>
            </div>
            <form
              className="note-composer"
              ref={noteScope}
              data-file-target="new-note"
              onSubmit={handleAddNote}
            >
              {noteDrop.drag && <div className="file-drop">松开鼠标添加到本条进展记录</div>}
              <div className="note-kind-pills">
                {noteKinds.map((k) => (
                  <button
                    key={k.id}
                    type="button"
                    className={'kind-pill ' + k.id + (noteKind === k.id ? ' selected' : '')}
                    onClick={() => setNoteKind(k.id)}
                  >
                    {k.label}
                  </button>
                ))}
              </div>
              <textarea
                rows={2}
                maxLength={8000}
                aria-label="添加进展记录"
                placeholder="记录推进情况、关键决策或复盘，支持拖入图片/视频/文本/文档或直接粘贴截图…（⌘+Enter 保存）"
                value={noteContent}
                onChange={(e) => setNoteContent(e.target.value)}
                onKeyDown={(e) => {
                  if (
                    (e.metaKey || e.ctrlKey) &&
                    e.key === 'Enter' &&
                    (noteContent.trim() || noteFiles.items.length)
                  )
                    handleAddNote(e)
                }}
              />
              <NoteAttachments draft={noteFiles} busy={noteSaving || noteFiles.reading} />
              <div className="note-composer-foot">
                <div className="row">
                  <AttachmentPicker draft={noteFiles} disabled={noteSaving} />
                  {noteSaving && noteFiles.progress != null ? (
                    <span className="meta">
                      {noteFiles.progress === 100 ? '正在保存…' : `上传中 ${noteFiles.progress}%`}
                    </span>
                  ) : (
                    <span className="hint">支持图片、视频、文本、文档与文件夹</span>
                  )}
                </div>
                <button
                  type="submit"
                  className="primary small"
                  disabled={
                    noteSaving || noteFiles.reading || (!noteContent.trim() && !noteFiles.items.length)
                  }
                >
                  {noteSaving && <Busy />}
                  记录一条
                </button>
              </div>
            </form>

            {loadingDetails && !details ? (
              <div className="meta">
                <Busy /> 读取详情中…
              </div>
            ) : !notes.length ? (
              <p className="meta">还没有进展记录。随时记下沟通结论、排查过程，或附带截图、录屏与文档。</p>
            ) : (
              <div className="note-timeline">
                {notes.map((n) => {
                  const editing = editingNoteId === n.id
                  return (
                    <article
                      key={n.id}
                      id={'task-part-' + n.id}
                      tabIndex={-1}
                      className={'note-card' + (n.pinned ? ' pinned' : '')}
                    >
                      <div className="line note-card-head">
                        <div className="note-card-meta">
                          <span className={'kind-tag ' + n.kind}>{noteKindLabel[n.kind] || '随记'}</span>
                          {n.pinned && <span className="pin-tag">已置顶</span>}
                          <span className="meta">{formatDate(n.createdAt, true)}</span>
                        </div>
                        <div className="note-card-actions">
                          <button
                            type="button"
                            className={'icon' + (n.pinned ? ' active' : '')}
                            title={n.pinned ? '取消置顶' : '置顶'}
                            aria-label={n.pinned ? '取消置顶记录' : '置顶记录'}
                            onClick={() =>
                              mutateDetail('notes', {
                                op: 'pin',
                                id: n.id,
                                version: n.version,
                                pinned: !n.pinned,
                              })
                            }
                          >
                            <Pin size={13} />
                          </button>
                          <button
                            type="button"
                            className="icon"
                            title="编辑"
                            aria-label="编辑进展记录"
                            onClick={() => setEditingNoteId(n.id)}
                          >
                            <MessageSquareText size={13} />
                          </button>
                          <button
                            type="button"
                            className="icon"
                            title="删除"
                            aria-label="删除进展记录"
                            onClick={() =>
                              mutateDetail('notes', { op: 'delete', id: n.id, version: n.version })
                            }
                          >
                            <Trash2 size={13} />
                          </button>
                        </div>
                      </div>
                      {editing ? (
                        <NoteEditForm
                          taskId={r.id}
                          note={n}
                          onSaved={(updated) => {
                            acceptDetails(updated)
                            setEditingNoteId(null)
                            refresh()
                          }}
                          onCancel={() => setEditingNoteId(null)}
                          onError={toast}
                        />
                      ) : (
                        <>
                          {n.content && <div className="note-card-body">{n.content}</div>}
                          {n.attachments?.length > 0 && <NoteAttachments items={n.attachments} />}
                        </>
                      )}
                    </article>
                  )
                })}
              </div>
            )}
          </section>

          <section className="task-section" data-lens="">
            <div className="line subhead">
              <h2>
                <Link2 size={19} />
                参考链接与资料
                <span className="count">{links.length}</span>
              </h2>
              <button type="button" className="link" onClick={() => setShowLinkForm((v) => !v)}>
                <Plus size={15} />
                添加链接
              </button>
            </div>
            {showLinkForm && (
              <form className="link-add-form" onSubmit={handleAddLink}>
                <div className="link-add-grid">
                  <input
                    value={linkTitle}
                    maxLength={200}
                    placeholder="链接名称（选填，例如：设计稿 / PRD）"
                    aria-label="链接名称"
                    onChange={(e) => setLinkTitle(e.target.value)}
                  />
                  <input
                    required
                    value={linkUrl}
                    maxLength={2048}
                    placeholder="https://…"
                    aria-label="链接地址"
                    onChange={(e) => setLinkUrl(e.target.value)}
                  />
                </div>
                <div className="link-add-foot">
                  <input
                    value={linkNote}
                    maxLength={500}
                    placeholder="简短备注（选填）"
                    aria-label="链接备注"
                    onChange={(e) => setLinkNote(e.target.value)}
                  />
                  <button type="button" className="outline small" onClick={() => setShowLinkForm(false)}>
                    取消
                  </button>
                  <button type="submit" className="primary small">
                    保存链接
                  </button>
                </div>
              </form>
            )}
            {!links.length && !showLinkForm ? (
              <p className="meta">可收藏与本待办相关的文档、PR、设计稿或参考网页。</p>
            ) : (
              <div className="task-link-list">
                {links.map((item) => (
                  <div key={item.id} id={'task-part-' + item.id} tabIndex={-1} className="task-ref-row">
                    <a href={item.url} target="_blank" rel="noopener noreferrer" className="task-ref-open">
                      <ExternalLink size={15} />
                      <div className="task-ref-info">
                        <strong>{item.title}</strong>
                        <small>
                          {hostnameOf(item.url)}
                          {item.note ? ' · ' + item.note : ''}
                        </small>
                      </div>
                    </a>
                    <button
                      type="button"
                      className="icon"
                      title="删除链接"
                      aria-label={'删除链接 ' + item.title}
                      onClick={() => mutateDetail('links', { op: 'delete', id: item.id })}
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="task-section" data-lens="">
            <div className="line subhead">
              <h2>
                <Mic size={19} />
                关联会议
                <span className="count">{linkedMeetings.length}</span>
              </h2>
              <div className="row">
                {unlinkedMeetings.length > 0 && (
                  <button type="button" className="link" onClick={() => setShowLinkMeeting((v) => !v)}>
                    关联已有
                  </button>
                )}
                <button type="button" className="link" onClick={() => setMeetingModalMode('recording')}>
                  <Plus size={15} />
                  发起会议
                </button>
              </div>
            </div>
            {showLinkMeeting && (
              <form className="link-add-form" onSubmit={handleLinkExistingMeeting}>
                <div className="link-add-foot">
                  <select
                    required
                    aria-label="选择已有会议"
                    value={selectedMeetingId}
                    onChange={(e) => setSelectedMeetingId(e.target.value)}
                    style={{ flex: 1 }}
                  >
                    <option value="">选择已有会议…</option>
                    {unlinkedMeetings.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.title}（{formatDate(m.startedAt)}）
                      </option>
                    ))}
                  </select>
                  <button type="button" className="outline small" onClick={() => setShowLinkMeeting(false)}>
                    取消
                  </button>
                  <button type="submit" className="primary small">
                    关联
                  </button>
                </div>
              </form>
            )}
            {!linkedMeetings.length && !showLinkMeeting ? (
              <p className="meta">
                如果这项待办需要开会讨论，点「发起会议」即可创建绑定本待办的会议录音或纪要。
              </p>
            ) : (
              <div className="task-meeting-list">
                {linkedMeetings.map((m) => (
                  <div key={m.id} className="task-meeting-row">
                    <button
                      type="button"
                      className="task-meeting-open"
                      onClick={() => go('meetings/' + m.id)}
                    >
                      <div className="line">
                        <strong>{m.title}</strong>
                        <span className={'task-chip ' + (m.status === 'recording' ? 'danger' : '')}>
                          {MEETING_STATUS_LABELS[m.status] || m.status}
                        </span>
                      </div>
                      <small>
                        {formatDate(m.startedAt, true)}
                        {m.durationSeconds > 0 ? ' · 时长 ' + formatSeconds(m.durationSeconds) : ''}
                        {' · '}
                        {m.audioCount} 份录音 · {m.segmentCount} 条发言
                      </small>
                      {m.summary?.overview && <p className="task-meeting-summary">{m.summary.overview}</p>}
                    </button>
                    <button
                      type="button"
                      className="icon"
                      title="解除与本待办的关联"
                      aria-label={'解除关联会议 ' + m.title}
                      onClick={() => unlinkMeeting(m)}
                    >
                      <X size={14} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="task-section" data-lens="">
            <div className="line subhead">
              <h2>
                <Timer size={19} />
                专注记录
                <span className="count">{focusSessions.length}</span>
              </h2>
              <button
                type="button"
                className="link"
                onClick={() =>
                  edit({
                    special: 'focusLauncher',
                    initial: {
                      taskId: r.id,
                      planId: r.learningPlanId || '',
                      stageId: r.learningStageId || '',
                      label: r.title,
                    },
                  })
                }
              >
                <Plus size={15} />
                开始一次专注
              </button>
            </div>
            {!focusSessions.length ? (
              <p className="meta">还没有关联本待办的专注记录。点上方「开启专注」即可计时沉淀。</p>
            ) : (
              <div className="task-focus-list">
                {focusSessions.map((s) => (
                  <div key={s.id} className="task-focus-row">
                    <div>
                      <strong>{s.mode === 'pomodoro' ? '番茄专注' : '自由计时'}</strong>
                      <span className="meta">
                        {' · '}
                        {formatDate(s.startedAt, true)}
                        {s.completedRounds > 0 ? ` · 完成 ${s.completedRounds} 轮` : ''}
                      </span>
                    </div>
                    <span className="task-chip">{formatSeconds(s.elapsedSeconds)}</span>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        <aside className="task-detail-side">
          <div className="inspector-card" data-lens="" ref={inspector} tabIndex={-1}>
            <button type="button" className="jump-inspector" onClick={() => jumpTo(heading)}>
              <ArrowUp size={15} />
              回到待办
            </button>
            <div className="inspector-block">
              <div className="inspector-label">状态</div>
              <div className="seg-group four" role="group" aria-label="待办状态">
                {editableTaskStates.map((s) => (
                  <button
                    key={s}
                    type="button"
                    aria-pressed={progress === s}
                    className={progress === s ? 'selected' : ''}
                    onClick={() => patchTask(taskStatusFields(s))}
                  >
                    {progress === s && <LiquidSelection group={groupId + 'status'} />}
                    {labels[s]}
                  </button>
                ))}
              </div>
              {visualState === 'delayed' && (
                <small className="meta">截止日已过，显示为「已延误」。调整截止日期后会恢复所选进度。</small>
              )}
            </div>

            <div className="inspector-block">
              <div className="inspector-label">优先级</div>
              <div className="seg-group four">
                {[null, 'low', 'medium', 'high'].map((p) => (
                  <button
                    key={p || 'none'}
                    type="button"
                    aria-pressed={r.priority === p}
                    className={(r.priority === p ? 'selected ' : '') + (p ? 'prio-' + p : '')}
                    onClick={() => patchTask({ priority: p })}
                  >
                    {r.priority === p && <LiquidSelection group={groupId + 'priority'} />}
                    {p ? labels[p] : '无'}
                  </button>
                ))}
              </div>
            </div>

            <div className="inspector-block">
              <div className="line">
                <label className="inspector-label" htmlFor="task-plan-date">
                  <CalendarDays size={14} /> 计划日期
                </label>
                {r.planDate && (
                  <button type="button" className="link tiny" onClick={() => setPlanDate(null)}>
                    清除
                  </button>
                )}
              </div>
              {reservation && <>
                <button type="button" className="link" onClick={() => go('tasks/calendar/' + reservation.date)}>
                  时间块 {reservation.start}–{reservation.end} <ArrowUpRight size={14}/>
                </button>
                <small className="meta">按时间块开始时间安排提醒。时间块随计划日期移动，清除日期会移除时间块。</small>
              </>}
              <TemporalField
                id="task-plan-date"
                type="date"
                value={r.planDate || ''}
                onChange={(e) => setPlanDate(e.target.value)}
              />
              <div className="quick-date-chips">
                <button type="button" onClick={() => setPlanDate(data.today)}>
                  今天
                </button>
                <button type="button" onClick={() => setPlanDate(addDays(data.today, 1))}>
                  明天
                </button>
                <button type="button" onClick={() => setPlanDate(nextWeekday(data.today, 1))}>
                  下周一
                </button>
              </div>
            </div>

            {r.planDate && !reservation && (
              <div className="inspector-block">
                <div className="line">
                  <label className="inspector-label" htmlFor="task-plan-time">
                    <Clock size={14} /> 计划时间
                  </label>
                  {r.planTime && (
                    <button
                      type="button"
                      className="link tiny"
                      aria-label="清除计划时间"
                      onClick={() => patchTask({ planTime: null })}
                    >
                      清除
                    </button>
                  )}
                </div>
                <TemporalField
                  id="task-plan-time"
                  title="可选，按北京时间"
                  type="time"
                  value={r.planTime || ''}
                  onChange={(e) => patchTask({ planTime: e.target.value || null })}
                />
              </div>
            )}

            <div className="inspector-block">
              <div className="line">
                <label className="inspector-label" htmlFor="task-due-date">
                  <Flag size={14} /> 截止日期
                </label>
                {r.dueDate && (
                  <button type="button" className="link tiny" onClick={() => patchTask({ dueDate: null })}>
                    清除
                  </button>
                )}
              </div>
              <TemporalField
                id="task-due-date"
                type="date"
                value={r.dueDate || ''}
                onChange={(e) => patchTask({ dueDate: e.target.value || null })}
              />
              <div className="quick-date-chips">
                <button type="button" onClick={() => patchTask({ dueDate: data.today })}>
                  今天
                </button>
                <button type="button" onClick={() => patchTask({ dueDate: addDays(data.today, 1) })}>
                  明天
                </button>
                <button type="button" onClick={() => patchTask({ dueDate: nextWeekday(data.today, 0) })}>
                  本周日
                </button>
              </div>
            </div>

            <div className="inspector-block">
              <div className="line">
                <label className="inspector-label" htmlFor="task-remind-at">
                  <Bell size={14} /> 提醒时间（北京）
                </label>
                {r.remindAt && (
                  <button
                    type="button"
                    className="link tiny"
                    title="仅取消手动提醒"
                    aria-description="仅取消手动提醒，自动提醒可单独关闭"
                    onClick={() => {
                      setRemindDraft('')
                      patchTask({ remindAt: null })
                    }}
                  >
                    取消提醒
                  </button>
                )}
              </div>
              <TemporalField
                id="task-remind-at"
                title="手动设置的提醒"
                onKeyDownCapture={(event) => {
                  if (event.key === 'Escape') setRemindDraft(r.remindAt || '')
                }}
                type="datetime-local"
                value={remindDraft}
                disabled={r.status !== 'active'}
                onChange={(e) => setRemindDraft(e.target.value)}
              />
              {remindDirty && (
                <div className="inline-save-row">
                  <button
                    type="button"
                    className="primary small"
                    onClick={() => reminderReady() && patchTask({ remindAt: remindDraft || null })}
                  >
                    保存提醒
                  </button>
                </div>
              )}
              {r.reminder && !remindDirty && (
                <div className="meta" style={{ marginTop: 6 }}>
                  手动提醒 · {reminderNames[r.reminder.status]}
                  {r.reminder.error ? ' · ' + r.reminder.error : ''}
                </div>
              )}
              <AutoReminders
                record={r}
                draft={remindDirty ? { remindAt: remindDraft || null } : undefined}
                block={reservation}
                scope={r.seriesActive && r.status === 'active' && scope}
                disabled={savingField}
                onChange={(autoRemind) => patchTask({ autoRemind })}
              />
              {!!(hasAutoReminder || remindDraft || r.remindAt) && (data.notifications?.channels?.length || 0) > 0 && (
                <div className="notif-override-box" style={{ marginTop: 10 }}>
                  <div className="line">
                    <span className="meta" style={{ fontSize: 12 }}>
                      {r.notifyChannelIds?.length === 0
                        ? '原通道已删除，暂停推送。请选择通道或恢复默认。'
                        : '推送通道（留空跟随「待办提醒」默认路由）'}
                    </span>
                    {Array.isArray(r.notifyChannelIds) && (
                      <button
                        type="button"
                        className="link tiny"
                        onClick={() => patchTask({ notifyChannelIds: null })}
                      >
                        恢复默认
                      </button>
                    )}
                  </div>
                  <div className="notif-override-chips">
                    {(data.notifications.channels || [])
                      .filter((c) => c.enabled)
                      .map((c) => {
                        const cur = Array.isArray(r.notifyChannelIds) ? r.notifyChannelIds : []
                        const selected = cur.includes(c.id)
                        return (
                          <button
                            key={c.id}
                            type="button"
                            className={'notif-override-chip' + (selected ? ' selected' : '')}
                            aria-pressed={selected}
                            onClick={() => {
                              patchTask((base) => {
                                const current = base.notifyChannelIds || []
                                const next = selected
                                  ? current.filter((x) => x !== c.id)
                                  : [...new Set([...current, c.id])]
                                return { notifyChannelIds: next.length ? next : null }
                              })
                            }}
                          >
                            {c.name}
                          </button>
                        )
                      })}
                  </div>
                </div>
              )}
            </div>

            <RecurrenceCard
              key={r.id + '-' + r.version}
              record={r}
              onSave={patchTask}
              busy={savingField}
              selection={[scope, (value) => chooseScope({ id, version: r.version, scope: value })]}
            />

            <div className="inspector-block">
              <div className="line">
                <label className="inspector-label" htmlFor="task-estimate">
                  <Clock size={14} /> 预估耗时（分钟）
                </label>
                {r.estimateMinutes && (
                  <button
                    type="button"
                    className="link tiny"
                    onClick={() => {
                      setEstimateInput('')
                      patchTask({ estimateMinutes: null })
                    }}
                  >
                    清除
                  </button>
                )}
              </div>
              <div className="quick-date-chips">
                {estimatePresets.map((p) => (
                  <button
                    key={p.minutes}
                    type="button"
                    className={r.estimateMinutes === p.minutes ? 'selected' : ''}
                    onClick={() => {
                      setEstimateInput(String(p.minutes))
                      patchTask({ estimateMinutes: p.minutes })
                    }}
                  >
                    {p.label}
                  </button>
                ))}
              </div>
              <input
                id="task-estimate"
                type="number"
                min={1}
                max={10080}
                placeholder="自定义分钟数"
                value={estimateInput}
                onChange={(e) => setEstimateInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setEstimateInput(r.estimateMinutes ? String(r.estimateMinutes) : '')
                }}
                onBlur={() => {
                  const val = estimateInput.trim() ? Number(estimateInput) : null
                  if (val === null || (Number.isInteger(val) && val >= 1 && val <= 10080)) {
                    if (estimateReady(val === null ? '' : String(val))) patchTask({ estimateMinutes: val })
                  } else {
                    setEstimateInput(r.estimateMinutes ? String(r.estimateMinutes) : '')
                  }
                }}
              />
            </div>

            <div className="inspector-block">
              <div className="line">
                <label className="inspector-label" htmlFor="task-project">
                  <Folder size={14} /> 关联项目
                </label>
                {project && !project.deletedAt && (
                  <button type="button" className="link tiny" onClick={() => go('project/' + project.id)}>
                    打开 <ArrowUpRight size={12} />
                  </button>
                )}
              </div>
              <select
                id="task-project"
                value={r.projectId || ''}
                onChange={(e) => patchTask({ projectId: e.target.value || null })}
              >
                <option value="">无项目</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </div>

            <div className="inspector-block">
              <div className="line">
                <label className="inspector-label" htmlFor="task-learning">
                  <GraduationCap size={14} /> 关联学习计划
                </label>
                {learningPlan && !learningPlan.deletedAt && (
                  <button
                    type="button"
                    className="link tiny"
                    onClick={() => go('learning/' + learningPlan.id)}
                  >
                    打开 <ArrowUpRight size={12} />
                  </button>
                )}
              </div>
              <select
                id="task-learning"
                value={r.learningPlanId || ''}
                onChange={(e) => patchTask({ learningPlanId: e.target.value || null, learningStageId: null })}
              >
                <option value="">无学习计划</option>
                {learningPlans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
              {r.learningPlanId && (
                <select
                  style={{ marginTop: 8 }}
                  aria-label="关联学习阶段"
                  value={r.learningStageId || ''}
                  onChange={(e) => patchTask({ learningStageId: e.target.value || null })}
                >
                  <option value="">不限定阶段</option>
                  {learningStages.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.title}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          <div className="inspector-card" data-lens="">
            <div className="line inspector-card-head">
              <span className="inspector-label">
                <UsersRound size={14} /> 相关人脉 ({relatedPeople.length})
              </span>
              {availablePeople.length > 0 && (
                <button type="button" className="link tiny" onClick={() => setShowPersonForm((v) => !v)}>
                  <Plus size={13} />
                  关联
                </button>
              )}
            </div>
            {showPersonForm && (
              <form className="person-link-form" onSubmit={handleAddPerson}>
                <select
                  required
                  aria-label="选择联系人"
                  value={selectedPersonId}
                  onChange={(e) => setSelectedPersonId(e.target.value)}
                >
                  <option value="">选择联系人…</option>
                  {availablePeople.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                      {p.organization ? ' · ' + p.organization : ''}
                    </option>
                  ))}
                </select>
                <input
                  value={personRole}
                  maxLength={60}
                  placeholder="角色（选填，如 配合方 / 评审人）"
                  aria-label="联系人角色"
                  onChange={(e) => setPersonRole(e.target.value)}
                />
                <div className="inline-save-row">
                  <button type="button" className="outline small" onClick={() => setShowPersonForm(false)}>
                    取消
                  </button>
                  <button type="submit" className="primary small">
                    添加
                  </button>
                </div>
              </form>
            )}
            {!relatedPeople.length && !showPersonForm ? (
              <p className="meta">
                {allPeople.length
                  ? '可关联负责人、对接人或评审人。'
                  : '人脉库暂无联系人，可先在「人脉」页添加。'}
              </p>
            ) : (
              <div className="task-people-list">
                {relatedPeople.map((p) => (
                  <div
                    key={p.personId}
                    id={'task-part-' + p.personId}
                    tabIndex={-1}
                    className="task-person-row"
                  >
                    <button type="button" className="task-person-open" onClick={() => open(p.personId)}>
                      <Dot id={p.personId} />
                      <div className="task-person-info">
                        <strong>{p.name}</strong>
                        <small>
                          {[p.role, p.organization, p.jobTitle].filter(Boolean).join(' · ') || '查看档案'}
                        </small>
                      </div>
                    </button>
                    <button
                      type="button"
                      className="icon"
                      title="移除关联"
                      aria-label={'移除联系人 ' + p.name}
                      onClick={() => mutateDetail('people', { op: 'remove', personId: p.personId })}
                    >
                      <X size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="inspector-card" data-lens="">
            <div className="inspector-label" style={{ marginBottom: 8 }}>
              <History size={14} /> 记录信息与操作历史
            </div>
            <div className="meta" style={{ lineHeight: 1.7 }}>
              创建于 {formatDate(r.createdAt, true)}
              <br />
              最近更新 {formatDate(r.updatedAt, true)} · 版本 v{r.version}
              {r.completedAt && (
                <>
                  <br />
                  完成于 {formatDate(r.completedAt, true)}
                </>
              )}
            </div>
            {receipts.length > 0 && (
              <div className="task-receipts">
                {receipts.map((rec) => (
                  <button
                    key={rec.id}
                    type="button"
                    className="task-receipt-item"
                    onClick={() => edit({ special: 'receipt', ...rec })}
                  >
                    <span>
                      {rec.actor === 'ai' ? 'AI' : rec.actor === 'system' ? '系统' : '手动'} ·{' '}
                      {labels[rec.op]}
                    </span>
                    <small>{formatDate(rec.createdAt, true)}</small>
                  </button>
                ))}
              </div>
            )}
          </div>
        </aside>
      </div>
      {meetingModalMode && (
        <StartMeetingModal
          initialMode={meetingModalMode}
          initialTaskId={r.id}
          initialTitle={r.title + ' 讨论'}
          initialNotes={r.description || ''}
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
