import './material/library.css'
import { MeetingReminderSettings } from './meeting-reminders'
import { useRecordingActivity, captureState, reportRecorder } from './recording-activity.mjs'
import { MediaDock } from './media-dock'
import { useDesktopWarning } from './desktop'
import { NoteClip, RelatedNotes } from './note-clip'
import { LiquidTabs } from './liquid'
import { useRecordingSilence } from './sounds.mjs'
import React, { useState, useEffect, useRef, useMemo } from 'react'
import {
  Mic,
  Square,
  Pause,
  Play,
  Upload,
  Download,
  FileText,
  Sparkles,
  Plus,
  Pencil,
  Trash2,
  Undo2,
  Check,
  X,
  ArrowLeft,
  ArrowUpRight,
  Users,
  Search,
  CheckCircle2,
  MessageSquareText,
  HelpCircle,
  ListChecks,
} from 'lucide-react'
import { useStack, api, go, labels, Busy, Empty, formatDate } from './common'
import { Modal, EditorForm } from './page-shell'
import {
  MEETING_LANGUAGE_LABELS,
  meetingLocalOnly,
  MEETING_STATUS_LABELS,
  formatTimestampMs,
  parseTimestampToMs,
  meetingAudioAt,
  AUDIO_LIMIT_BYTES,
} from '../shared/meetings.mjs'
import { acquireCapture, createTake, discardCaptures, recoverCaptures } from './meeting-capture.mjs'
import { captureSources, localCaptions, nativeAudio } from './meeting-input.mjs'
import { useSpeechStatus } from './speech-tools'
import {
  initialOptions,
  MeetingVenue,
  OptionsPanel,
  OptionsDialog,
  ImportFile,
  audioAccept,
  sources,
  textFile,
  templates,
  EditTranscriptDialog,
} from './meeting-options'
import { ChapterList, LiveLines, LiveAssistant, Questions } from './meeting-assistant'
import { AudioPlayer, PlaybackTools, TranscriptionStatus, Markers, SentenceReview } from './meeting-player'
import { ExportDialog } from './meeting-export'
import { MeetingProposalReview } from './meeting-proposal'
import { readText } from '../shared/meeting-reading.mjs'
import './meetings.css'
import './meeting-studio.css'

const pendingAutoRecord = new Map()

function SearchHit({ value, query }) {
  const word = query.trim()
  if (!word) return value
  const parts = value.split(new RegExp('(' + word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'gi'))
  return parts.map((part, i) => (i % 2 ? <mark key={i}>{part}</mark> : part))
}

function MeetingActionSyncDialog({ detail, itemIds, onClose, onCompleted }) {
  const { toast } = useStack()
  const [mode, setMode] = useState('approval')
  const [busy, setBusy] = useState(false)
  const items = (detail.meeting.summary?.actionItems || []).filter((item) => itemIds.includes(item.id))
  const canUseParent = Boolean(detail.linkedTask && items.length && items.every((item) => item.kind === 'task'))
  const canUseProject = Boolean(detail.linkedProject?.id && items.length && items.every((item) => item.kind === 'task'))

  async function submit(event) {
    event.preventDefault()
    setBusy(true)
    try {
      if (mode === 'approval' || mode === 'project') {
        if (mode === 'project') {
          const result = await api('meetings/' + detail.meeting.id + '/action-sync', {
            itemIds,
            mode: 'project',
            projectId: detail.linkedProject.id,
          })
          const duplicateCount = result.duplicates?.length || 0
          toast(
            duplicateCount
              ? `已创建 ${result.created.length} 项，跳过 ${duplicateCount} 项项目内重复待办`
              : `已直接创建 ${result.created.length} 项到项目`,
          )
          await onCompleted({ mode, result })
        } else {
          await onCompleted({ mode: 'approval', destination: 'approval', itemIds })
        }
      } else {
        const result = await api('meetings/' + detail.meeting.id + '/action-sync', {
          itemIds,
          mode,
          taskId: detail.linkedTask.id,
        })
        toast(mode === 'subtask' ? `已添加 ${result.created.length} 个待办子步骤` : `已追加 ${result.created.length} 条待办进展`)
        await onCompleted({ mode, result })
      }
      onClose()
    } catch (error) {
      toast(error.message || '同步行动项失败。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="决定行动项去向" onClose={onClose}>
      <form className="form meeting-action-sync-form" onSubmit={submit}>
          <p className="meta">
          已选择 {items.length} 项。你可以先进入待审批，也可以沉淀到会议关联的待办或项目中。
        </p>
        <div className="meeting-action-sync-options">
          <label className="meeting-action-choice">
            <input type="radio" name="meeting-action-mode" checked={mode === 'approval'} onChange={() => setMode('approval')} />
            <span><strong>创建独立待办</strong><small>加入待审批清单，确认后写入 SoulStack</small></span>
          </label>
          {canUseProject && (
            <label className="meeting-action-choice">
              <input type="radio" name="meeting-action-mode" checked={mode === 'project'} onChange={() => setMode('project')} />
              <span><strong>直接创建到关联项目</strong><small>确认后立即创建，项目内同名待办会自动跳过</small></span>
            </label>
          )}
          {canUseParent && (
            <>
              <label className="meeting-action-choice">
                <input type="radio" name="meeting-action-mode" checked={mode === 'subtask'} onChange={() => setMode('subtask')} />
                <span><strong>添加到原待办的子步骤</strong><small>直接写入「{detail.linkedTask.title}」的子步骤清单</small></span>
              </label>
              <label className="meeting-action-choice">
                <input type="radio" name="meeting-action-mode" checked={mode === 'progress'} onChange={() => setMode('progress')} />
                <span><strong>追加到原待办进展</strong><small>把行动项和原话作为一条进展记录</small></span>
              </label>
            </>
          )}
        </div>
        <div className="meeting-action-sync-preview">
          {items.map((item) => <div key={item.id}>· {item.title}</div>)}
        </div>
        <div className="actions">
          <button type="button" className="outline" onClick={onClose}>取消</button>
          <button type="submit" className="primary" disabled={busy || !items.length}>{busy && <Busy />}确认同步</button>
        </div>
      </form>
    </Modal>
  )
}

function formatDuration(sec = 0) {
  const s = Math.max(0, Math.floor(sec || 0))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const r = s % 60
  const pad = (n) => String(n).padStart(2, '0')
  return h > 0 ? `${h}:${pad(m)}:${pad(r)}` : `${pad(m)}:${pad(r)}`
}

function formatBytes(bytes = 0) {
  if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(1) + ' MB'
  if (bytes >= 1024) return (bytes / 1024).toFixed(1) + ' KB'
  return bytes + ' B'
}

function speechLangFor(lang) {
  return { en: 'en-US', ja: 'ja-JP', ko: 'ko-KR', yue: 'zh-HK' }[lang] || 'zh-CN'
}

async function uploadMeetingAudio(meetingId, file, filename, capture = null) {
  const form = new FormData()
  form.append('audio', file, filename || file.name || 'meeting.webm')
  let query = ''
  if (capture) {
    const { captureId, offsetMs, durationSeconds, status } = capture
    form.append('durationSeconds', String(durationSeconds))
    query =
      '?' +
      new URLSearchParams({
        captureId,
        offsetMs: String(offsetMs),
        status,
        ...(capture.separateInputs ? { separateInputs: '1' } : {}),
      })
  }
  const res = await fetch('/api/meetings/' + meetingId + '/audio' + query, {
    signal: AbortSignal.timeout(180_000),
    method: 'POST',
    headers: { 'X-Soul-Stack': 'local' },
    body: form,
  })
  const data = await res.json()
  if (!res.ok) throw new Error(data.error || '上传会议录音失败。')
  return data
}

export function StartMeetingModal({
  initialMode = 'recording',
  initialTaskId = null,
  initialProjectId = null,
  initialTitle = '',
  initialNotes = '',
  onClose,
  onCreated,
}) {
  const { live, refresh, toast } = useStack()
  const tasks = live.filter((r) => r.kind === 'task' && !r.deletedAt)
  const projects = live.filter((r) => r.kind === 'project' && !r.deletedAt)
  const [mode, setMode] = useState(initialMode)
  const speech = useSpeechStatus()
  const [options, setOptions] = useState(initialOptions)
  const [device, setDevice] = useState('')
  const [file, setFile] = useState(null)
  const [createdId, setCreatedId] = useState(null)
  const [fallbackTitle] = useState(
    () =>
      new Date().toLocaleString('zh-CN', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }) + ' 会议',
  )
  const [title, setTitle] = useState(initialTitle)
  const [language, setLanguage] = useState('zh-en')
  const [taskId, setTaskId] = useState(initialTaskId || '')
  const [projectId, setProjectId] = useState(
    initialProjectId || tasks.find((item) => item.id === initialTaskId)?.projectId || '',
  )
  const [notes, setNotes] = useState(initialNotes)
  const [venue, setVenue] = useState('')
  const [consent, setConsent] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const needsConsent = mode === 'recording'
  const canSubmit = (!needsConsent || consent) && !saving
  const activeFile = mode === 'completed' ? file : null
  const name = title.trim() || activeFile?.name.replace(/\.[^.]+$/, '').slice(0, 200) || fallbackTitle

  async function submit(e) {
    e.preventDefault()
    if (!canSubmit) return
    setSaving(true)
    setError('')
    try {
      const rawText = activeFile && textFile(activeFile) ? (await activeFile.text()).trim() : null
      if (rawText !== null && (!rawText || rawText.length > 200000))
        throw Error('逐字稿不能为空，最长 20 万字。')
      const res = createdId
        ? { meeting: { id: createdId } }
        : await api('meetings', {
            op: 'create',
            changes: {
              title: name,
              speechOptions: options,
              language,
              status: mode === 'recording' ? 'recording' : 'completed',
              consentConfirmed: consent,
              notes: notes.trim(),
              venue,
              taskId: taskId || null,
              projectId: projectId || null,
            },
          })
      if (mode === 'recording' && (options.source === 'mic' || nativeAudio()))
        pendingAutoRecord.set(res.meeting.id, device)
      if (activeFile) {
        setCreatedId(res.meeting.id)
        if (rawText) await api('meetings/' + res.meeting.id + '/segments', { op: 'import', rawText })
        else await uploadMeetingAudio(res.meeting.id, activeFile, activeFile.name)
      }
      await refresh()
      toast(
        mode === 'recording' ? '已进入录音空间' : activeFile ? '已导入 ' + activeFile.name : '已创建会议记录',
      )
      onCreated(res.meeting.id)
    } catch (err) {
      setError(err.message || '创建会议失败。')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal title={mode === 'recording' ? '开始会议录音' : '导入或新建会议'} onClose={onClose}>
      <EditorForm
        className="form"
        onSubmit={submit}
        error={error}
        actions={
          <>
            <button type="button" className="outline" onClick={onClose}>
              取消
            </button>
            <button className="primary" disabled={!canSubmit}>
              {saving && <Busy />}
              {mode === 'recording'
                ? '进入会议并准备录音'
                : activeFile
                  ? createdId
                    ? '重试导入'
                    : '导入会议文件'
                  : '创建会议空间'}
            </button>
          </>
        }
      >
        <LiquidTabs className="tabs">
          <button
            type="button"
            className={mode === 'recording' ? 'active' : ''}
            onClick={() => setMode('recording')}
          >
            <Mic size={14} /> 实时录音转写
          </button>
          <button
            type="button"
            className={mode === 'completed' ? 'active' : ''}
            onClick={() => setMode('completed')}
          >
            <Upload size={14} /> 导入录音 / 逐字稿
          </button>
        </LiquidTabs>

        {mode === 'completed' && <ImportFile file={file} onFile={setFile} onError={setError} />}
        <label>
          会议主题
          <input
            data-focus
            maxLength={200}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={activeFile?.name?.replace(/\.[^.]+$/, '') || fallbackTitle}
          />
        </label>

        <div className="split">
          <label>
            会议语言
            <select value={language} onChange={(e) => setLanguage(e.target.value)}>
              {Object.entries(MEETING_LANGUAGE_LABELS).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
          <div className="split">
            <label>
              关联项目（可选）
              <select value={projectId} onChange={(e) => setProjectId(e.target.value)}>
                <option value="">不关联项目</option>
                {projects.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              关联待办（可选）
              <select
                value={taskId}
                onChange={(e) => {
                  const nextTaskId = e.target.value
                  setTaskId(nextTaskId)
                  const task = tasks.find((item) => item.id === nextTaskId)
                  if (task?.projectId && !projectId) setProjectId(task.projectId)
                }}
              >
              <option value="">不关联待办</option>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
              </select>
            </label>
          </div>
        </div>

        {!textFile(activeFile) && (
          <OptionsPanel {...{ options, setOptions, speech, device, setDevice }} recording={needsConsent} />
        )}
        {speech && !speech.ready && !textFile(activeFile) && (
          <p className="meta">未安装本机模型，可先保存原音，稍后安装模型再转写。</p>
        )}
        <MeetingVenue {...{ venue, setVenue }} />
        <label>
          会前背景备注（可选）
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="议题、背景或参与角色，便于会后总结区分讨论与决定"
          />
        </label>

        {needsConsent && (
          <label className="consent-box">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>
              <strong>录音知情确认：</strong>
              我已获准录制本次会议。录音和转写保存在本机。
            </span>
          </label>
        )}
      </EditorForm>
    </Modal>
  )
}

function SpeakerEditModal({ meetingId, speaker, people, onClose, onSaved }) {
  const [displayName, setDisplayName] = useState(speaker.displayName || speaker.label)
  const [personId, setPersonId] = useState(speaker.personId || '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function save(e) {
    e.preventDefault()
    if (!displayName.trim()) return
    setSaving(true)
    setError('')
    try {
      await api('meetings/' + meetingId + '/speakers', {
        op: 'update',
        id: speaker.id,
        displayName: displayName.trim(),
        personId: personId || null,
      })
      await onSaved()
      onClose()
    } catch (err) {
      setError(err.message || '保存说话人失败。')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal title={'编辑说话人 · ' + speaker.label} onClose={onClose}>
      <EditorForm
        className="form"
        onSubmit={save}
        error={error}
        actions={
          <>
            <button type="button" className="outline" onClick={onClose}>
              取消
            </button>
            <button className="primary" disabled={saving || !displayName.trim()}>
              {saving && <Busy />}
              保存
            </button>
          </>
        }
      >
        <div className="notice">
          原始标签为「{speaker.label}
          」。系统不会根据声纹自动绑定联系人，以下显示名称与人脉关联均由你手动确认。
        </div>
        <label>
          显示名称
          <input
            data-focus
            required
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="例如：说话人 A 或真实姓名"
          />
        </label>
        <label>
          手动关联人脉联系人（可选）
          <select value={personId} onChange={(e) => setPersonId(e.target.value)}>
            <option value="">不关联联系人（保持中性标识）</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.title}
                {p.organization ? ' · ' + p.organization : ''}
              </option>
            ))}
          </select>
        </label>
      </EditorForm>
    </Modal>
  )
}

function ImportTranscriptModal({ meetingId, onClose, onImported }) {
  const [rawText, setRawText] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function submit(e) {
    e.preventDefault()
    if (!rawText.trim()) return
    setSaving(true)
    setError('')
    try {
      const res = await api('meetings/' + meetingId + '/segments', {
        op: 'import',
        rawText: rawText.trim(),
      })
      await onImported(res.imported)
      onClose()
    } catch (err) {
      setError(err.message || '导入逐字稿失败。')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal title="粘贴导入会议逐字稿" onClose={onClose}>
      <EditorForm
        className="form"
        onSubmit={submit}
        error={error}
        actions={
          <>
            <button type="button" className="outline" onClick={onClose}>
              取消
            </button>
            <button className="primary" disabled={saving || !rawText.trim()}>
              {saving && <Busy />}
              解析并导入
            </button>
          </>
        }
      >
        <p className="meta">
          支持带时间戳格式（如 <code>[00:15] 说话人 A: 我们先对齐上线时间</code>）、SRT / VTT
          字幕，或按行粘贴普通文本。
        </p>
        <label>
          逐字稿内容
          <textarea
            data-focus
            rows={10}
            required
            value={rawText}
            onChange={(e) => setRawText(e.target.value)}
            placeholder={
              '[00:05] 说话人 A: 今天讨论一下 v0.2 发布计划。\n[00:18] 说话人 B: 同意，周五前完成接口联调。'
            }
          />
        </label>
      </EditorForm>
    </Modal>
  )
}

function MeetingPurgeModal({ meeting, onClose, onPurged }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function confirmPurge() {
    setBusy(true)
    setError('')
    try {
      await api('meetings', {
        op: 'purge',
        id: meeting.id,
        version: meeting.version,
        confirm: meeting.id,
      })
      await discardCaptures(meeting.id).catch(() => {})
      await onPurged()
      onClose()
    } catch (err) {
      setError(err.message || '永久删除失败。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="确认永久删除会议？" onClose={onClose}>
      <div className="details">
        <p>
          「{meeting.title}」的转写文本、总结以及本机受控目录中的{' '}
          <strong>{meeting.audioCount || 0} 份原音频文件</strong>{' '}
          将被永久删除且无法恢复。已推送并批准的待办/项目记录及操作回执仍会保留。
        </p>
        {error && (
          <div role="alert" className="warning">
            {error}
          </div>
        )}
        <div className="actions">
          <button type="button" className="outline" onClick={onClose}>
            取消
          </button>
          <button type="button" className="destruct" disabled={busy} onClick={confirmPurge}>
            {busy && <Busy />}
            确认永久删除
          </button>
        </div>
      </div>
    </Modal>
  )
}

function isProcessingAudio({ transcription }) {
  return (
    transcription?.syncingNote ||
    transcription?.summarizing ||
    ['queued', 'running'].includes(transcription?.status)
  )
}

function MeetingStudio({ id, focusSegmentId, mini, retainRecording, dismissMini, minimize }) {
  const { live, refresh, toast, data } = useStack()
  const [detail, setDetail] = useState(null)
  const activeRecorder = useRecordingActivity()
  const speech = useSpeechStatus()
  const [device, setDevice] = useState(() => pendingAutoRecord.get(id) || '')
  const [showOptions, setShowOptions] = useState(false)
  const [captions, setCaptions] = useState([])
  const [localActive, setLocalActive] = useState(false)
  const [processing, setProcessing] = useState('')
  const inputRef = useRef(null)
  const inputRequest = useRef(null)
  const speechRef = useRef(speech)
  speechRef.current = speech
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  // Editing title
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')

  // Modals
  const [editingSpeaker, setEditingSpeaker] = useState(null)
  const [showImport, setShowImport] = useState(false)
  const [showPurge, setShowPurge] = useState(false)

  // Audio player & upload
  const audioRef = useRef(null)
  const fileInputRef = useRef(null)
  const [activeAudioId, setActiveAudioId] = useState(null)
  const [uploadingAudio, setUploadingAudio] = useState(false)

  // Transcript editing & manual append
  const [segSearch, setSegSearch] = useState('')
  const [speakerFilter, setSpeakerFilter] = useState('')
  const [uncertainOnly, setUncertainOnly] = useState(false)
  const [reading, setReading] = useState('edited')
  const [assistTab, setAssistTab] = useState('summary')
  const [follow, setFollow] = useState(true)
  const [playingId, setPlayingId] = useState('')
  const [openExport, setOpenExport] = useState(false)
  const [tool, setTool] = useState('')
  const editBox = useRef(null)
  const playingRef = useRef('')
  const [highlightedSegIds, setHighlightedSegIds] = useState(() =>
    focusSegmentId ? new Set([focusSegmentId]) : new Set(),
  )
  const [editingSegId, setEditingSegId] = useState(null)
  const [editingSegText, setEditingSegText] = useState('')
  const [editingSegSpeakerId, setEditingSegSpeakerId] = useState('')
  const [appendSpeakerId, setAppendSpeakerId] = useState('')
  const [appendTs, setAppendTs] = useState('')
  const [appendText, setAppendText] = useState('')
  const [appending, setAppending] = useState(false)

  // AI summary & proposal enqueueing
  const [summarizing, setSummarizing] = useState(false)
  const [enqueueing, setEnqueueing] = useState(null) // itemId or 'batch'
  const [syncingNote, setSyncingNote] = useState(false)
  const [actionSyncIds, setActionSyncIds] = useState(null)

  // Live capture state (MediaRecorder and local PCM captions)
  const [capturing, setCapturing] = useState(false)
  const [recPaused, setRecPaused] = useState(false)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [micLevel, setMicLevel] = useState(0)
  const [interimText, setInterimText] = useState('')
  const [captureNotice, setCaptureNotice] = useState('')
  const [savingCapture, setSavingCapture] = useState(false)
  useRecordingSilence(savingCapture || (capturing && !recPaused))

  const mediaRecorderRef = useRef(null)
  const mediaStreamRef = useRef(null)
  const sessionRef = useRef(null)
  const mounted = useRef(false)
  const starting = useRef(false)
  const finishing = useRef(null)
  const recovering = useRef(null)
  const loadIndex = useRef(0)
  const pendingSeek = useRef(null)
  const audioCtxRef = useRef(null)
  const rafRef = useRef(null)
  const captionEpoch = useRef(0)
  const timerRef = useRef(null)
  const elapsedRef = useRef(0)
  const recPausedRef = useRef(false)
  const capturingRef = useRef(false)
  const languageRef = useRef('zh-en')

  const people = useMemo(() => live.filter((r) => r.kind === 'person'), [live])

  async function loadDetail(silent = false) {
    if (!silent) setLoading(true)
    const request = ++loadIndex.current
    try {
      const res = await api('meetings/' + id)
      if (!mounted.current || request !== loadIndex.current) return res
      setDetail(res)
      setError('')
      languageRef.current = res.meeting.language
      setAppendSpeakerId((prev) =>
        res.speakers.some((s) => s.id === prev) ? prev : res.speakers[0]?.id || '',
      )
      setActiveAudioId((prev) =>
        prev && res.audios.some((a) => a.id === prev) ? prev : res.audios[0]?.id || null,
      )
      return res
    } catch (err) {
      if (mounted.current && !silent && request === loadIndex.current)
        setError(err.message || '读取会议详情失败。')
      return null
    } finally {
      if (!silent) setLoading(false)
    }
  }

  const hasPendingAudio = detail?.audios?.some(isProcessingAudio)
  const latestVersion = data.meetings?.find((m) => m.id === id)?.version
  useEffect(() => {
    // The final polling read may overlap the commit of the report, or a
    // second window may finish generating it while this view stays open.
    if (!hasPendingAudio && detail?.meeting.status === 'completed' && latestVersion > detail.meeting.version)
      void loadDetail(true)
  }, [id, latestVersion, detail?.meeting.version, hasPendingAudio])
  useEffect(() => {
    if (!hasPendingAudio) return
    let cancelled = false,
      timer
    const check = async () => {
      const next = await loadDetail(true)
      if (cancelled) return
      if (next && !next.audios.some(isProcessingAudio)) {
        await refresh()
        if (!capturingRef.current && next.audios.some((a) => a.transcription?.status === 'done')) {
          captionEpoch.current++
          setCaptions([])
        }
        return
      }
      timer = setTimeout(check, 1300)
    }
    timer = setTimeout(check, 600)
    return () => {
      cancelled = true
      clearTimeout(timer)
    }
  }, [hasPendingAudio, id])

  async function changeJob(audio, op, restoreRemoved) {
    if (processing) return
    setProcessing(audio.id)
    try {
      await api(
        'meetings/' + id + '/audio/' + audio.id + '/transcribe',
        op === 'start' ? { op } : { op, runId: audio.transcription.runId, restoreRemoved },
      )
      await loadDetail(true)
      await refresh()
    } catch (error) {
      toast(error.message)
    } finally {
      setProcessing('')
    }
  }

  async function editTranscript(changes) {
    const result = await api('meetings/' + id + '/transcript', changes)
    await loadDetail(true)
    if (!['mark', 'unmark'].includes(changes.op)) await refresh()
    return result
  }

  function recoverUnsent(snapshot) {
    if (!snapshot || snapshot.meeting.deletedAt || !snapshot.meeting.consentConfirmed)
      return Promise.resolve(true)
    if (recovering.current) return recovering.current
    recovering.current = (async () => {
      const release = await acquireCapture(id)
      if (!release) return false
      try {
        const items = await recoverCaptures(id, snapshot.audios, uploadMeetingAudio)
        if (items.length) {
          toast('已恢复并保存本机暂存的录音')
          await loadDetail(true)
          await refresh()
        }
        return true
      } catch {
        setCaptureNotice('已有录音暂存在此浏览器中。请在本机服务恢复后重试保存。')
        return false
      } finally {
        release()
      }
    })().finally(() => {
      recovering.current = null
    })
    return recovering.current
  }

  useDesktopWarning(() =>
    capturingRef.current || starting.current || finishing.current ? '请先暂停录音并等待保存完成。' : '',
  )
  useEffect(() => {
    mounted.current = true
    let cancelled = false
    loadDetail().then(async (res) => {
      if (!res || cancelled) return
      if (pendingAutoRecord.delete(id) && res.meeting.status === 'recording') {
        startLiveCapture(res.meeting.language, res)
      } else {
        await recoverUnsent(res)
      }
    })
    const warn = (event) => {
      if (capturingRef.current || finishing.current) {
        event.preventDefault()
        event.returnValue = ''
      }
    }
    const leave = () => {
      if (!sessionRef.current) inputRequest.current?.abort()
      if (sessionRef.current && !finishing.current) void stopAndSaveRecording('paused')
    }
    const retry = async () => {
      if (capturingRef.current || finishing.current || starting.current) return
      const latest = await loadDetail(true)
      if (!cancelled) await recoverUnsent(latest)
    }
    window.addEventListener('beforeunload', warn)
    window.addEventListener('pagehide', leave)
    window.addEventListener('online', retry)
    return () => {
      cancelled = true
      mounted.current = false
      window.removeEventListener('beforeunload', warn)
      window.removeEventListener('pagehide', leave)
      window.removeEventListener('online', retry)
      leave()
    }
  }, [id])

  useEffect(() => {
    if (!focusSegmentId || !detail) return
    setHighlightedSegIds(new Set([focusSegmentId]))
    const seg = detail.segments.find((s) => s.id === focusSegmentId)
    requestAnimationFrame(() => {
      const el = document.getElementById('seg-' + focusSegmentId)
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
    if (seg) seekAudio(seg.startMs, false, seg.audioId)
  }, [focusSegmentId, detail?.meeting?.id])

  function elapsedNow() {
    const session = sessionRef.current
    if (!session) return elapsedRef.current
    const running = session.since == null ? 0 : Math.max(0, performance.now() - session.since)
    elapsedRef.current = Math.round(session.base + running)
    return elapsedRef.current
  }

  function endRecognition(drain = false) {
    const session = sessionRef.current
    if (session) {
      session.captionGeneration = (session.captionGeneration || 0) + 1
      if (drain) void session.captions?.finish()
      else session.captions?.stop()
      session.captions = null
    }
    setInterimText('')
    setLocalActive(false)
  }

  function teardownCapture() {
    reportRecorder(id, 'inactive')
    capturingRef.current = false
    recPausedRef.current = false
    clearInterval(timerRef.current)
    cancelAnimationFrame(rafRef.current)
    endRecognition()
    try {
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        mediaRecorderRef.current.stop()
      }
    } catch {}
    mediaRecorderRef.current = null
    inputRef.current?.cleanup()
    inputRef.current = null
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) track.stop()
      mediaStreamRef.current = null
    }
    try {
      audioCtxRef.current?.close()
    } catch {}
    audioCtxRef.current = null
    setCapturing(false)
    setRecPaused(false)
    setMicLevel(0)
    setInterimText('')
  }

  async function startCaptions(lang, source, session) {
    const options = source.meeting.speechOptions || {}
    const generation = session.captionGeneration = (session.captionGeneration || 0) + 1
    const epoch = captionEpoch.current
    const current = () => session === sessionRef.current && session.captionGeneration === generation &&
      capturingRef.current && !recPausedRef.current
    const speech = speechRef.current || (await api('speech').catch(() => null))
    if (!current()) return
    if (speech?.ready && options.autoTranscribe !== false && session.meter) {
      try {
        // Warm only local recognizers, without waiting on them to start capture.
        void api('speech', { op: 'warm', caption: true, language: lang }).catch(() => {})
        const controller = await localCaptions(audioCtxRef.current, session.meter, {
          language: lang,
          terms: options.terms,
          separateInputs: session.separateInputs,
          precision: speech.precision,
          elapsed: elapsedNow,
          onPartial: setInterimText,
          onLine: (line) => {
            if (mounted.current && captionEpoch.current === epoch) {
              setCaptions((prev) => {
                const next = [...prev, line]
                // On two sources the longer sentence can finish second.
                return prev.at(-1)?.startMs > line.startMs ? next.sort((a, b) => a.startMs - b.startMs) : next
              })
            }
          },
          onWarning: setCaptureNotice,
        })
        if (!current()) {
          controller.stop()
          return
        }
        session.captions = controller
        setLocalActive(true)
      } catch {
        setCaptureNotice('实时字幕暂不可用，音频仍在录制，可在结束后转写。')
      }
    } else
      setCaptureNotice(
        options.autoTranscribe === false
          ? '本次仅保存原音，结束后可以手动转写。'
          : '正在录制原音，可在安装本机模型后转写。',
      )
  }

  async function startLiveCapture(langOverride, snapshot = detail) {
    if (
      !snapshot?.meeting?.consentConfirmed ||
      snapshot.meeting.deletedAt ||
      starting.current ||
      finishing.current ||
      sessionRef.current
    )
      return
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setCaptureNotice('当前浏览器环境不支持麦克风录音，你可以上传本机录音文件或直接粘贴逐字稿。')
      return
    }
    setCaptureNotice('')
    const lang = langOverride || snapshot.meeting.language
    languageRef.current = lang
    let release = null
    starting.current = true
    retainRecording?.()
    setSavingCapture(true)
    try {
      if (recovering.current) await recovering.current
      release = await acquireCapture(id)
      if (!release) throw new Error('该会议已在另一页面录制或保存，请先在原页面停止录制。')
      if (!mounted.current) return
      await recoverCaptures(id, snapshot.audios, uploadMeetingAudio)
      const latest = await loadDetail(true)
      if (!mounted.current) return
      if (
        !latest?.meeting?.consentConfirmed ||
        latest.meeting.deletedAt ||
        !['paused', 'recording'].includes(latest.meeting.status)
      ) {
        throw new Error('会议状态已变化，请重新打开后核对。')
      }
      const request = (inputRequest.current = new AbortController())
      const inputs = await captureSources({
        signal: request.signal,
        source: latest.meeting.speechOptions?.source || 'mic',
        device,
        onWarning: setCaptureNotice,
        onLost: () => {
          if (!sessionRef.current || finishing.current) return
          toast('音源已断开，正在保存本次录音。')
          void stopAndSaveRecording('paused')
        },
      })
      if (!mounted.current || request.signal.aborted) {
        inputs.cleanup()
        return
      }
      inputRef.current = inputs
      captionEpoch.current++
      const stream = inputs.stream
      setCaptions([])
      mediaStreamRef.current = stream
      const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
      const mimeType = preferredTypes.find((t) => MediaRecorder.isTypeSupported?.(t)) || ''
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      const offsetMs = latest.meeting.durationSeconds * 1000
      const take = createTake(
        id,
        offsetMs,
        recorder.mimeType || mimeType || 'audio/webm',
        () => {
          setCaptureNotice('此浏览器暂存空间不足，请在关闭页面前停止并保存录音。')
        },
        inputs.separateInputs,
      )
      const stopped = Promise.withResolvers()
      const session = {
        take, offsetMs, base: offsetMs, since: performance.now(), release, recorder, stopped,
        separateInputs: !!inputs.separateInputs && latest.meeting.speechOptions?.speakers !== 1,
      }
      recorder.ondataavailable = (ev) => {
        if (!ev.data?.size) return
        const size = take.append(ev.data, elapsedNow())
        if (
          size >= AUDIO_LIMIT_BYTES - 4 * 1024 * 1024 &&
          !finishing.current &&
          recorder.state !== 'inactive'
        ) {
          toast('接近单个音频文件上限，已暂停并开始保存，可继续录制。')
          void stopAndSaveRecording('paused')
        }
      }
      recorder.onstop = () => {
        stopped.resolve(undefined)
        if (sessionRef.current === session && !finishing.current) void stopAndSaveRecording('paused')
      }
      recorder.onerror = () => {
        setCaptureNotice('麦克风录制中断，正在保存已录部分。')
      }
      if (latest.meeting.status === 'paused') {
        await api('meetings', {
          op: 'update',
          id,
          version: latest.meeting.version,
          changes: { status: 'recording' },
        })
        if (!mounted.current || request.signal.aborted) {
          teardownCapture()
          return
        }
      }
      recorder.start(1000)
      reportRecorder(id, recorder.state)
      sessionRef.current = session
      mediaRecorderRef.current = recorder
      session.since = performance.now()
      release = null
      elapsedRef.current = offsetMs
      setElapsedMs(offsetMs)
      capturingRef.current = true
      recPausedRef.current = false
      setCapturing(true)
      setRecPaused(false)

      // Live audio level meter
      try {
        const AudioCtx = window.AudioContext || window.webkitAudioContext
        const ctx = new AudioCtx()
        const src = ctx.createMediaStreamSource(stream)
        session.meter = src
        ctx.resume().catch(() => {})
        const analyser = ctx.createAnalyser()
        analyser.fftSize = 256
        src.connect(analyser)
        audioCtxRef.current = ctx
        const buf = new Uint8Array(analyser.frequencyBinCount)
        const tick = () => {
          if (!capturingRef.current) return
          analyser.getByteTimeDomainData(buf)
          let sum = 0
          for (let i = 0; i < buf.length; i++) {
            const v = (buf[i] - 128) / 128
            sum += v * v
          }
          const rms = Math.sqrt(sum / buf.length)
          setMicLevel(recPausedRef.current ? 0 : Math.min(100, Math.round(rms * 360)))
          rafRef.current = requestAnimationFrame(tick)
        }
        rafRef.current = requestAnimationFrame(tick)
      } catch {}

      timerRef.current = setInterval(() => {
        if (!recPausedRef.current) setElapsedMs(elapsedNow())
      }, 500)
      void startCaptions(lang, latest, session)
      if (latest.meeting.status === 'paused') {
        await loadDetail(true)
        await refresh()
      }
    } catch (error) {
      if (!sessionRef.current) teardownCapture()
      if (!mounted.current || error?.name === 'AbortError') return
      const message =
        error?.name === 'NotAllowedError'
          ? '麦克风权限未开启。仍可上传本机音频或导入逐字稿。'
          : error.message || '无法启动录制，请检查麦克风。'
      setCaptureNotice(message)
      toast(message)
    } finally {
      release?.()
      inputRequest.current = null
      starting.current = false
      if (!sessionRef.current) dismissMini?.()
      setSavingCapture(false)
    }
  }

  function togglePauseRecording() {
    const session = sessionRef.current
    if (!session || finishing.current) return
    const nextPaused = !recPausedRef.current
    try {
      if (nextPaused) {
        if (!session.captions) endRecognition()
        inputRef.current.pause(true, () => {
          session.recorder.pause()
          // Keep the clock tied to encoded media, including accepted
          // system audio. Rapid resume can cancel this callback.
          session.base = elapsedNow()
          session.since = null
          setElapsedMs(session.base)
          session.captions?.pause(true)
        })
      } else {
        inputRef.current?.pause(false)
        if (session.recorder.state === 'paused') {
          session.recorder.resume()
          session.since = performance.now()
        }
      }
      reportRecorder(id, nextPaused ? 'paused' : session.recorder.state)
      recPausedRef.current = nextPaused
      setRecPaused(nextPaused)
      setElapsedMs(elapsedNow())
      if (!nextPaused) {
        if (session.captions) session.captions.pause(false)
        else void startCaptions(languageRef.current, detail, session)
      }
    } catch (error) {
      toast(error.message)
      return
    }
    // Apply pause/resume to the inputs immediately even when PostgreSQL
    // is still acknowledging the last change. Only serialize persistence.
    const durationSeconds = Math.ceil(elapsedNow() / 1000)
    const current = () => sessionRef.current === session && !finishing.current
    session.persistStatus = (session.persistStatus || Promise.resolve())
      .then(async () => {
        if (!current() || recPausedRef.current !== nextPaused) return
        const changes = { status: nextPaused ? 'paused' : 'recording', durationSeconds }
        try {
          await api('meetings', {
            op: 'update',
            id,
            version: Math.max(session.version || 0, detail.meeting.version),
            changes,
          })
        } catch (error) {
          if (current()) toast(error.message)
        }
        if (!current()) return
        const snapshot = await loadDetail(true)
        session.version = snapshot?.meeting.version
        if (current()) await refresh()
      })
      .catch((error) => {
        if (current()) toast(error.message)
      })
  }

  function stopAndSaveRecording(status = 'completed') {
    if (finishing.current) return finishing.current
    if (starting.current && !sessionRef.current) return Promise.resolve(false)
    const session = sessionRef.current
    setSavingCapture(true)
    let tail
    if (session) {
      capturingRef.current = false
      tail = inputRef.current?.finishInput?.()
      clearInterval(timerRef.current)
    }
    finishing.current = Promise.resolve()
      .then(async () => {
        if (session) {
          if (tail) await tail
          session.base = elapsedNow()
          session.since = null
          endRecognition(true)
          if (session.recorder.state !== 'inactive') session.recorder.stop()
          reportRecorder(id, 'inactive')
          await session.stopped.promise
          teardownCapture()
          const saved = await session.take.finish(session.base, status, uploadMeetingAudio)
          setActiveAudioId(saved.id)
          if (saved.transcriptionError) toast(saved.transcriptionError)
        } else {
          if (!(await recoverUnsent(detail))) throw new Error('录音仍在其他页面使用或尚未上传，请稍后重试。')
          const latest = await loadDetail(true)
          if (!latest) throw new Error('无法获取当前会议，请稍后重试。')
          if (['recording', 'paused'].includes(latest.meeting.status)) {
            await api('meetings', { op: 'update', id, version: latest.meeting.version, changes: { status } })
          }
        }
        setCaptureNotice('')
        if (mounted.current) await loadDetail(true)
        await refresh()
        toast(status === 'paused' ? '已暂停并保存已录音频' : '已结束会议并保存')
        return true
      })
      .catch((err) => {
        const msg = session ? '录音尚未提交，请在本机服务恢复后重新打开会议或点击停止并保存。' : err.message
        setCaptureNotice(msg)
        toast(msg)
        return false
      })
      .finally(() => {
        if (session) {
          teardownCapture()
          sessionRef.current = null
          session.release()
        }
        finishing.current = null
        dismissMini?.()
        setSavingCapture(false)
      })
    return finishing.current
  }

  async function handleAudioFileChange(e) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !detail) return
    setUploadingAudio(true)
    try {
      const saved = await uploadMeetingAudio(detail.meeting.id, file, file.name)
      setActiveAudioId(saved.id)
      await loadDetail(true)
      await refresh()
      toast(saved.transcriptionError || '已保存原音频 · ' + file.name)
    } catch (err) {
      toast(err.message)
    } finally {
      setUploadingAudio(false)
    }
  }

  async function saveTitle() {
    if (!detail || !titleDraft.trim()) {
      setEditingTitle(false)
      return
    }
    try {
      await api('meetings', {
        op: 'update',
        id: detail.meeting.id,
        version: detail.meeting.version,
        changes: { title: titleDraft.trim() },
      })
      setEditingTitle(false)
      await loadDetail(true)
      await refresh()
      toast('已更新会议主题')
    } catch (err) {
      toast(err.message)
    }
  }

  async function changeLanguage(nextLang) {
    if (!detail) return
    languageRef.current = nextLang
    try {
      await api('meetings', {
        op: 'update',
        id: detail.meeting.id,
        version: detail.meeting.version,
        changes: { language: nextLang },
      })
      await loadDetail(true)
      if (capturingRef.current && sessionRef.current) {
        endRecognition(true)
        if (!recPausedRef.current) void startCaptions(nextLang, detail, sessionRef.current)
      }
    } catch (err) {
      toast(err.message)
    }
  }

  async function addSpeaker() {
    if (!detail) return
    try {
      const spk = await api('meetings/' + detail.meeting.id + '/speakers', { op: 'create' })
      await loadDetail(true)
      setAppendSpeakerId(spk.id)
      toast('已添加 ' + spk.displayName)
    } catch (err) {
      toast(err.message)
    }
  }

  async function submitAppendSegment(e) {
    e.preventDefault()
    if (!detail || !appendText.trim() || appending) return
    setAppending(true)
    try {
      let startMs = elapsedRef.current
      if (appendTs.trim()) {
        const parsed = parseTimestampToMs(appendTs.trim())
        if (parsed !== null) startMs = parsed
      } else if (!capturingRef.current && detail.segments.length > 0) {
        startMs = detail.segments[detail.segments.length - 1].endMs + 5000
      }
      await api('meetings/' + detail.meeting.id + '/segments', {
        op: 'append',
        speakerId: appendSpeakerId || detail.speakers[0]?.id,
        startMs,
        endMs: startMs + 4000,
        text: appendText.trim(),
        source: 'manual',
      })
      setAppendText('')
      setAppendTs('')
      await loadDetail(true)
      await refresh()
    } catch (err) {
      toast(err.message)
    } finally {
      setAppending(false)
    }
  }

  async function saveSegmentEdit(seg) {
    if (!editingSegText.trim()) return
    try {
      await api('meetings/' + detail.meeting.id + '/segments', {
        op: 'update',
        id: seg.id,
        speakerId: editingSegSpeakerId || seg.speakerId,
        text: editingSegText.trim(),
      })
      setEditingSegId(null)
      await loadDetail(true)
      toast('已保存逐字稿校对')
    } catch (err) {
      toast(err.message)
    }
  }

  async function deleteSegment(seg) {
    try {
      await api('meetings/' + detail.meeting.id + '/segments', { op: 'delete', id: seg.id })
      await loadDetail(true)
      await refresh()
    } catch (err) {
      toast(err.message)
    }
  }

  function jumpToSegments(segmentIds = []) {
    if (!segmentIds.length || !detail) return
    setSegSearch('')
    setUncertainOnly(false)
    setSpeakerFilter('')
    const next = new Set(segmentIds)
    setHighlightedSegIds(next)
    const firstId = segmentIds[0]
    const seg = detail.segments.find((s) => s.id === firstId)
    requestAnimationFrame(() => {
      document.getElementById('seg-' + firstId)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
    if (seg) seekAudio(seg.startMs, false, seg.audioId)
  }

  useEffect(() => {
    if (!editingSegId) return
    const box = editBox.current
    if (!box) return
    box.focus({ preventScroll: true })
    box.closest('.segment-row')?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [editingSegId])

  function applySeek(audioId) {
    const seek = pendingSeek.current
    const audio = audioRef.current
    if (!seek || !audio || seek.id !== audioId || !audio.readyState) return
    try {
      audio.currentTime = seek.time
      pendingSeek.current = null
      if (seek.play) audio.play().catch(() => {})
    } catch {}
  }

  function seekAudio(ms, play = true, audioId = null) {
    const selected = meetingAudioAt(detail?.audios || [], audioId || activeAudioId, ms)
    if (!selected) return
    pendingSeek.current = { ...selected, play }
    if (selected.id !== activeAudioId) setActiveAudioId(selected.id)
    else applySeek(selected.id)
  }

  function followPlayback(event, audio) {
    const player = event.currentTarget
    if (!detail || player.paused) return
    const time = Math.floor(player.currentTime * 1000) + (audio.offsetMs || 0)
    const index = detail.segments.findLastIndex(
      (s) => (!s.audioId || s.audioId === audio.id) && s.startMs <= time,
    )
    const row = detail.segments[index]
    const id = row && time < Math.max(row.startMs + 400, row.endMs) ? row.id : ''
    if (id === playingRef.current) return
    playingRef.current = id
    setPlayingId(id)
    if (!follow || !id || editingSegId) return
    const el = document.getElementById('seg-' + id)
    const list = el?.closest('.transcript-list')
    if (!list) return
    const y = el.getBoundingClientRect().top - list.getBoundingClientRect().top
    if (y < 0 || y + el.offsetHeight > list.clientHeight)
      list.scrollTo({ top: list.scrollTop + y - list.clientHeight * 0.28, behavior: 'smooth' })
  }

  async function mark(time, audioId, text = '') {
    try {
      await editTranscript({ op: 'mark', time, text, audioId })
      toast('已标记 ' + formatTimestampMs(time))
    } catch (error) {
      toast(error.message)
    }
  }

  async function splitSegment(seg) {
    if (editingSegText !== seg.text) return toast('请先保存文字校对，再拆分发言。')
    const at = editBox.current?.selectionStart
    if (!at || at === seg.text.length) return toast('请先把光标放在两段文字之间。')
    try {
      await editTranscript({ op: 'split', id: seg.id, at, text: seg.text, speakerId: editingSegSpeakerId })
      setEditingSegId(null)
      toast('已按光标位置拆分，后一段使用所选说话人。')
    } catch (error) {
      toast(error.message)
    }
  }

  async function runSummary() {
    if (!detail || summarizing) return
    setSummarizing(true)
    try {
      const generated = await api('meetings/' + detail.meeting.id + '/summarize', {})
      await loadDetail(true)
      await refresh()
      toast(generated.meeting?.summary?.noteSyncError
        ? '纪要和对话已保存，笔记同步失败，可单独重试'
        : '已生成会议总结，可在会议对话中继续提问')
    } catch (err) {
      toast(err.message || '生成会议总结失败。')
    } finally {
      setSummarizing(false)
    }
  }

  async function retryNoteSync() {
    if (!detail || syncingNote) return
    setSyncingNote(true)
    try {
      await api('meetings/' + detail.meeting.id + '/sync-note', {})
      await loadDetail(true)
      await refresh()
      toast('会议笔记已同步')
    } catch (error) {
      toast(error.message || '笔记同步未完成。')
    } finally {
      setSyncingNote(false)
    }
  }

  async function enqueueItems(itemIds, destination = 'approval') {
    if (!detail || !itemIds.length || enqueueing) return
    setEnqueueing(itemIds.length === 1 ? itemIds[0] : 'batch')
    try {
      const res = await api('meetings/' + detail.meeting.id + '/proposals', { itemIds, destination })
      await loadDetail(true)
      await refresh()
      toast(`已加入 ${res.proposals.length} 条待审批提案，可前往对话审批`)
    } catch (err) {
      toast(err.message || '加入待审批失败。')
    } finally {
      setEnqueueing(null)
    }
  }

  async function softDeleteMeeting() {
    if (!detail) return
    try {
      let version = detail.meeting.version
      if (sessionRef.current || finishing.current) {
        if (!(await stopAndSaveRecording('paused'))) return
        const latest = await loadDetail(true)
        if (!latest) return
        version = latest.meeting.version
      }
      await api('meetings', {
        op: 'delete',
        id: detail.meeting.id,
        version,
      })
      await refresh()
      toast('已移入回收站（原音频保留，可随时恢复）')
      go('meetings')
    } catch (err) {
      toast(err.message)
    }
  }

  async function restoreMeeting() {
    if (!detail) return
    try {
      await api('meetings', {
        op: 'restore',
        id: detail.meeting.id,
        version: detail.meeting.version,
      })
      await loadDetail(true)
      await refresh()
      toast('已恢复会议记录')
    } catch (err) {
      toast(err.message)
    }
  }

  if (loading) {
    return (
      <div className="loading">
        <Busy />
      </div>
    )
  }

  if (error || !detail) {
    return (
      <div className="meetings-page">
        <button className="subtle back" onClick={() => go('meetings')}>
          <ArrowLeft size={15} /> 返回会议列表
        </button>
        <div className="warning">{error || '未找到该会议记录。'}</div>
      </div>
    )
  }

  const { meeting, linkedTask, linkedProject, linkedNote, audios, speakers, segments, proposals } = detail
  const liveTasks = live.filter((r) => r.kind === 'task' && !r.deletedAt)
  const liveProjects = live.filter((r) => r.kind === 'project' && !r.deletedAt)

  async function changeLinkedTask(nextTaskId) {
    try {
      await api('meetings', {
        op: 'update',
        id: meeting.id,
        version: meeting.version,
        changes: { taskId: nextTaskId || null },
      })
      await loadDetail(true)
      await refresh()
      toast(nextTaskId ? '已更新关联待办' : '已解除待办关联')
    } catch (err) {
      toast(err.message || '更新关联待办失败。')
    }
  }
  async function changeLinkedProject(nextProjectId) {
    try {
      await api('meetings', {
        op: 'update',
        id: meeting.id,
        version: meeting.version,
        changes: { projectId: nextProjectId || null },
      })
      await loadDetail(true)
      await refresh()
      toast(nextProjectId ? '已更新关联项目' : '已解除项目关联')
    } catch (err) {
      toast(err.message || '更新关联项目失败。')
    }
  }
  const activeAudio = audios.find((a) => a.id === activeAudioId) || audios[0] || null
  const isRecordingMode = ['recording', 'paused'].includes(meeting.status)
  const stage = captureState(meeting, activeRecorder)
  const elsewhere = activeRecorder?.id === id && activeRecorder.elsewhere
  const summary = meeting.summary
  const summaryThreadId = summary?.threadId === meeting.threadId ? meeting.threadId : null
  const proposalById = new Map(proposals.map((p) => [p.id, p]))
  for (const p of data.proposals)
    if (proposalById.get(p.id)?.status === 'pending' && p.status !== 'pending') proposalById.set(p.id, p)
  const pendingActions = (summary?.actionItems || []).filter((item) =>
    proposalById.get(item.proposalId)?.status === 'pending')
  const localOnly = meetingLocalOnly(meeting, audios.length > 0)
  const autoSummary = !localOnly && meeting.speechOptions?.autoSummary && meeting.speechOptions.autoTranscribe !== false
  const selectedTab = localOnly && assistTab === 'ask' ? 'summary' : assistTab
  const reviewDraft = audios.some((a) => a.transcription?.status === 'review')
  const summaryError = audios.some((a) => a.transcription?.summaryError)
  const unqueuedActionIds = (summary?.actionItems || [])
    .filter((i) => !i.proposalId && !i.linkedRecord)
    .map((i) => i.id)
  const scoped = segments.filter(
    (s) => (!speakerFilter || speakerFilter === s.speakerId) && (!uncertainOnly || s.reviewReason),
  )
  const filteredSegments = segSearch.trim()
    ? scoped.filter(
        (s) =>
          readText(s, reading).toLowerCase().includes(segSearch.trim().toLowerCase()) ||
          s.speakerName.toLowerCase().includes(segSearch.trim().toLowerCase()),
      )
    : scoped
  const reviewCount = segments.filter((s) => s.reviewReason).length
  const heardCount = new Set(segments.filter((s) => s.speakerName !== '待核对声源').map((s) => s.speakerId))
    .size
  const liveView = !!(capturing && localActive)
  const dock = mini && (
    <MediaDock
      route={mini}
      title={starting.current && !capturing ? '正在准备录音' :
        (recPaused ? '已暂停 ' : capturing ? '录音中 ' : '正在保存 ') + formatDuration(elapsedMs / 1000)}
      caption={meeting.title}
      paused={recPaused || !capturing}
    >
      {capturing && (
        <button type="button" className="outline" disabled={savingCapture} onClick={togglePauseRecording}>
          {recPaused ? '继续' : '暂停'}
        </button>
      )}
      <button
        type="button"
        className="destruct"
        disabled={savingCapture}
        onClick={() => stopAndSaveRecording()}
      >
        {savingCapture ? (starting.current ? '准备中' : '保存中') : '结束'}
      </button>
    </MediaDock>
  )
  const aiBusy = summarizing || audios.some((a) => a.transcription?.summarizing)

  return (
    <>
      {dock}
      <div hidden={!!mini} className={'meeting-studio recording-workspace' + (liveView ? ' in-session' : '')}>
        {openExport && (
          <ExportDialog detail={detail} onClose={() => setOpenExport(false)} initialMode={reading} />
        )}
        {tool && (
          <EditTranscriptDialog
            tool={tool}
            detail={detail}
            onClose={() => setTool('')}
            onEdit={editTranscript}
          />
        )}

        <div className="line studio-actions lens" data-lens="">
          <button className="subtle back" onClick={() => go('meetings')}>
            <ArrowLeft size={15} /> 会议列表
          </button>
          <div className="row wrap">
            {!meeting.deletedAt && (
              <button
                type="button"
                className="outline"
                disabled={capturing || savingCapture}
                onClick={() => setShowOptions(true)}
              >
                转写设置
              </button>
            )}
            {!!(segments.length || meeting.markers?.length || meeting.summary) && (
              <button type="button" className="outline" onClick={() => setOpenExport(true)}>
                <Download size={14} />
                导出会议
              </button>
            )}
            {!meeting.deletedAt ? (
              <button
                className="outline danger"
                disabled={capturing || savingCapture || hasPendingAudio}
                onClick={softDeleteMeeting}
              >
                <Trash2 size={14} /> 移入回收站
              </button>
            ) : (
              <>
                <button className="outline" onClick={restoreMeeting}>
                  <Undo2 size={14} /> 恢复会议
                </button>
                <button className="destruct" onClick={() => setShowPurge(true)}>
                  <Trash2 size={14} /> 永久删除
                </button>
              </>
            )}
          </div>
        </div>

        {meeting.deletedAt && (
          <div className="warning">
            此会议当前在回收站中（原音频与逐字稿仍保留）。恢复后可继续编辑或生成总结。
          </div>
        )}

        {showOptions && (
          <OptionsDialog
            meeting={meeting}
            speech={speech}
            device={device}
            onClose={() => setShowOptions(false)}
            onSaved={async (value) => {
              setDevice(value)
              await loadDetail(true)
              await refresh()
            }}
          />
        )}
        <div className="meeting-studio-head">
          <div>
            {!meeting.deletedAt && <RelatedNotes route={'meetings/' + meeting.id} />}
            <div className="meeting-title-row">
              {editingTitle ? (
                <>
                  <input
                    className="meeting-title-input"
                    value={titleDraft}
                    onChange={(e) => setTitleDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') saveTitle()
                      if (e.key === 'Escape') setEditingTitle(false)
                    }}
                    autoFocus
                  />
                  <button className="primary" onClick={saveTitle}>
                    <Check size={14} /> 保存
                  </button>
                  <button className="outline" onClick={() => setEditingTitle(false)}>
                    取消
                  </button>
                </>
              ) : (
                <>
                  <h1>{meeting.title}</h1>
                  {!meeting.deletedAt && (
                    <button
                      className="icon"
                      title="修改会议主题"
                      aria-label="修改会议主题"
                      onClick={() => {
                        setTitleDraft(meeting.title)
                        setEditingTitle(true)
                      }}
                    >
                      <Pencil size={15} />
                    </button>
                  )}
                </>
              )}
              <span className={'meeting-pill ' + (stage === 'recording' ? 'recording' : '')}>
                {stage === 'recording' && <span className="rec-dot" />}
                {stage === 'ready' ? '待录音' : MEETING_STATUS_LABELS[stage] || stage}
              </span>
              <span className="meeting-pill">
                {MEETING_LANGUAGE_LABELS[meeting.language] || meeting.language}
              </span>
            </div>
            <div className="meta">
              {formatDate(meeting.startedAt, true)} ·{' '}
              {capturing
                ? '正在录音'
                : formatDuration(meeting.durationSeconds) +
                  ' · ' +
                  audios.length +
                  ' 份录音 · ' +
                  heardCount +
                  ' 位说话人'}
              {meeting.venue && ' · ' + meeting.venue}
              {meeting.notes && ' · ' + meeting.notes}
            </div>
            <div
              className="meeting-task-link-bar"
              style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}
            >
              {linkedTask && (
                <button
                  type="button"
                  className="meeting-pill"
                  style={{
                    cursor: 'pointer',
                    background: 'var(--soft)',
                    color: 'var(--deep)',
                    fontWeight: 500,
                  }}
                  onClick={() => go('task/' + linkedTask.id)}
                >
                  关联待办：{linkedTask.title} ↗
                </button>
              )}
              {linkedProject && (
                <button
                  type="button"
                  className="meeting-pill"
                  style={{
                    cursor: 'pointer',
                    background: 'var(--soft)',
                    color: 'var(--deep)',
                    fontWeight: 500,
                  }}
                  onClick={() => go('project/' + linkedProject.id)}
                >
                  关联项目：{linkedProject.title} ↗
                </button>
              )}
              {linkedNote && (
                <button
                  type="button"
                  className="meeting-pill"
                  style={{
                    cursor: 'pointer',
                    background: 'var(--soft)',
                    color: 'var(--deep)',
                    fontWeight: 500,
                  }}
                  onClick={() => go('notes/' + linkedNote.id)}
                >
                  打开同步笔记：{linkedNote.path} ↗
                </button>
              )}
              {!meeting.deletedAt && (
                <>
                  <select
                    aria-label="会议关联项目"
                    value={meeting.projectId || ''}
                    onChange={(e) => changeLinkedProject(e.target.value)}
                    style={{ width: 'auto', maxWidth: 260, fontSize: 12, padding: '4px 10px', minHeight: 30 }}
                  >
                    <option value="">{linkedProject ? '取消关联项目' : '+ 关联到某个项目…'}</option>
                    {liveProjects.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.title}
                      </option>
                    ))}
                  </select>
                  <select
                    aria-label="会议关联待办"
                    value={meeting.taskId || ''}
                    onChange={(e) => changeLinkedTask(e.target.value)}
                    style={{ width: 'auto', maxWidth: 260, fontSize: 12, padding: '4px 10px', minHeight: 30 }}
                  >
                    <option value="">{linkedTask ? '取消关联待办' : '+ 关联到某条待办…'}</option>
                    {liveTasks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title}
                      </option>
                    ))}
                  </select>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Prominent Recording Status & Control Bar */}
        {!meeting.deletedAt && isRecordingMode && (
          <section className={'meeting-rec-bar ' + (stage !== 'recording' ? 'paused' : '')}>
            <div className="meeting-rec-top">
              <div className="meeting-rec-status">
                <span className={'rec-dot ' + (stage !== 'recording' ? 'paused' : '')} />
                <span>
                  {elsewhere
                    ? stage === 'paused'
                      ? '其他窗口已暂停'
                      : '其他窗口正在录音'
                    : capturing
                      ? recPaused
                        ? '录音已暂停'
                        : localActive
                          ? '正在录制 · 本机字幕'
                          : '正在录制'
                      : meeting.status === 'paused'
                        ? '会议录制已暂停'
                        : '准备录音'}
                  {' · ' + sources[meeting.speechOptions?.source || 'mic']}
                </span>
                <span className="meeting-timer">
                  {formatDuration(Math.floor(elapsedMs / 1000) || meeting.durationSeconds)}
                </span>
                {capturing && (
                  <span className="meeting-level-meter" title="麦克风音量">
                    <span className="meeting-level-fill" style={{ width: micLevel + '%' }} />
                  </span>
                )}
              </div>
              <div className="row wrap">
                <select
                  aria-label="转写语言"
                  disabled={capturing}
                  value={meeting.language}
                  onChange={(e) => changeLanguage(e.target.value)}
                  style={{ width: 'auto' }}
                >
                  {Object.entries(MEETING_LANGUAGE_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
                {!capturing ? (
                  <button
                    className="primary"
                    disabled={savingCapture || elsewhere}
                    onClick={() => startLiveCapture(meeting.language)}
                  >
                    <Mic size={15} />{' '}
                    {elsewhere
                      ? '请在原窗口操作'
                      : meeting.speechOptions?.source && meeting.speechOptions.source !== 'mic'
                        ? '选择音源并开始录音'
                        : '开启麦克风与实时转写'}
                  </button>
                ) : (
                  <button className="outline" onClick={togglePauseRecording} disabled={savingCapture}>
                    {recPaused ? <Play size={15} /> : <Pause size={15} />}
                    {recPaused ? '继续录制' : '暂停'}
                  </button>
                )}
                {capturing && minimize && (
                  <button
                    type="button"
                    className="outline"
                    disabled={savingCapture}
                    title="收起后继续录音"
                    onClick={minimize}
                  >
                    收起录音
                  </button>
                )}
                <button
                  className="destruct"
                  disabled={savingCapture || elsewhere}
                  onClick={() => stopAndSaveRecording()}
                >
                  {savingCapture ? <Busy /> : <Square size={14} />}
                  停止并保存录音
                </button>
              </div>
            </div>

            {capturing && elapsedMs > 5000 && micLevel >= 96 && (
              <span className="meta">音量偏大，可稍微远离麦克风。</span>
            )}
            {captureNotice && <div className="notice">{captureNotice}</div>}
          </section>
        )}

        {capturing && (
          <div className="meeting-grid live-grid">
            {capturing && <LiveLines partial={interimText} lines={captions} paused={recPaused} />}
            <LiveAssistant
              active={localActive && !localOnly}
              meeting={meeting}
              onEdit={editTranscript}
              lines={captions}
              elapsedNow={elapsedNow}
            />
          </div>
        )}
        {!liveView && (
          <div className="meeting-grid meeting-review-grid">
            <div className="meeting-col">
              {!capturing && (
                <section className="meeting-panel audio-panel">
                  <div className="line">
                    <h2>会议原音频</h2>
                    {!meeting.deletedAt && (
                      <>
                        <input
                          ref={fileInputRef}
                          type="file"
                          accept={audioAccept}
                          hidden
                          onChange={handleAudioFileChange}
                        />
                        <button
                          type="button"
                          className="outline"
                          disabled={uploadingAudio}
                          onClick={() => fileInputRef.current?.click()}
                        >
                          {uploadingAudio ? <Busy /> : <Upload size={14} />}
                          上传录音文件
                        </button>
                      </>
                    )}
                  </div>

                  {activeAudio ? (
                    <>
                      {audios.length > 1 && (
                        <div className="meeting-audio-list">
                          {audios.map((a, idx) => (
                            <button
                              key={a.id}
                              type="button"
                              className={'speaker-pill-btn ' + (a.id === activeAudio.id ? 'active' : '')}
                              onClick={() => {
                                pendingSeek.current = null
                                setActiveAudioId(a.id)
                              }}
                            >
                              音轨 {idx + 1} · {a.originalName}
                            </button>
                          ))}
                        </div>
                      )}
                      <AudioPlayer
                        key={'player-' + activeAudio.id}
                        audio={activeAudio}
                        meetingId={meeting.id}
                        {...{ audioRef, speech }}
                        onReady={() => applySeek(activeAudio.id)}
                        onTime={(e) => followPlayback(e, activeAudio)}
                        onEnd={() => {
                          setPlayingId('')
                          playingRef.current = ''
                        }}
                      />
                      <PlaybackTools
                        audio={activeAudio}
                        {...{ audioRef, follow, setFollow }}
                        onMark={mark}
                        disabled={!!meeting.deletedAt}
                      />
                      <div className="line wrap">
                        <span className="meta" title={'SHA-256 ' + activeAudio.sha256}>
                          {activeAudio.originalName} · {formatBytes(activeAudio.sizeBytes)}
                        </span>
                        <a
                          className="link"
                          href={`/api/meetings/${meeting.id}/audio/${activeAudio.id}?download=1`}
                          download={activeAudio.originalName}
                        >
                          <Download size={14} /> 下载原音频
                        </a>
                      </div>
                      {!meeting.deletedAt && (
                        <TranscriptionStatus
                          key={activeAudio.id}
                          audio={activeAudio}
                          onJob={changeJob}
                          speech={speech}
                          busy={!!processing}
                          segments={segments}
                        />
                      )}
                      {!!captions.length && activeAudio.transcription?.status !== 'done' && (
                        <details>
                          <summary>查看实时预览 · {captions.length} 段</summary>
                          {captions.map((c) => (
                            <p key={c.id}>
                              {formatTimestampMs(c.startMs)}　{c.inputChannel && (c.inputChannel === 'mic' ? '麦克风 · ' : '系统声 · ')}{c.text}
                            </p>
                          ))}
                        </details>
                      )}
                    </>
                  ) : (
                    <div className="meta">
                      暂无已保存的录音文件。你可以直接开启上方实时录音，或上传本机音频文件（支持 .wav / .m4a /
                      .mp3 / .webm，原音频独立存于本机受控目录，直到你确认永久删除）。
                    </div>
                  )}
                </section>
              )}

              <section className="meeting-panel speakers-panel">
                <div className="line">
                  <h2>
                    <Users size={15} />
                    说话人管理{segments.length ? ' · ' + heardCount + ' 位发言' : ''}
                  </h2>
                  {!meeting.deletedAt && (
                    <div className="row wrap">
                      {speakers.length > 1 && (
                        <button type="button" className="link" onClick={() => setTool('merge')}>
                          合并说话人
                        </button>
                      )}
                      <button type="button" className="outline" onClick={addSpeaker}>
                        <Plus size={14} />
                        添加说话人
                      </button>
                    </div>
                  )}
                </div>
                <p className="meta">点名字筛选发言，点击铅笔改名。联系人只由你手动关联。</p>
                <div className="meeting-speaker-list">
                  {speakers.map((s) => (
                    <div key={s.id} className="meeting-speaker-chip" data-speaker-label={s.label}>
                      <button
                        type="button"
                        className="link"
                        aria-pressed={speakerFilter === s.id}
                        onClick={() => setSpeakerFilter((prev) => (prev === s.id ? '' : s.id))}
                      >
                        {s.displayName}
                      </button>
                      {s.displayName !== s.label && <small>({s.label})</small>}
                      {s.personName && <span className="person-tag">联系人：{s.personName}</span>}
                      {!meeting.deletedAt && (
                        <button
                          type="button"
                          className="icon"
                          title={'编辑 ' + s.displayName}
                          aria-label={'编辑说话人 ' + s.displayName}
                          onClick={() => setEditingSpeaker(s)}
                        >
                          <Pencil size={13} />
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              </section>

              <section className="meeting-panel transcript-panel">
                <div className="line wrap">
                  <h2>
                    <FileText size={15} />
                    逐字稿 · {filteredSegments.length}
                    {filteredSegments.length !== segments.length ? '/' + segments.length : ''}
                  </h2>
                  <div className="row">
                    {!meeting.deletedAt && (
                      <button type="button" className="outline" onClick={() => setShowImport(true)}>
                        <FileText size={14} /> 粘贴导入逐字稿
                      </button>
                    )}
                  </div>
                </div>

                {segments.length > 0 && (
                  <div className="meeting-filter-tools">
                    <select
                      value={reading}
                      aria-label="文字版本"
                      onChange={(event) => setReading(event.target.value)}
                    >
                      <option value="edited">校对稿</option>
                      <option value="clean">精简语气词</option>
                      <option value="original">识别原稿</option>
                    </select>
                    <select
                      aria-label="按说话人筛选"
                      value={speakerFilter}
                      onChange={(event) => setSpeakerFilter(event.target.value)}
                    >
                      <option value="">全部说话人</option>
                      {speakers.map((s) => (
                        <option value={s.id} key={s.id}>
                          {s.displayName}
                        </option>
                      ))}
                    </select>
                    {(!!reviewCount || uncertainOnly) && (
                      <button
                        type="button"
                        className="meeting-pill"
                        aria-pressed={uncertainOnly}
                        onClick={() => setUncertainOnly((v) => !v)}
                      >
                        待核对 {reviewCount}
                      </button>
                    )}
                    {!meeting.deletedAt && (
                      <button type="button" className="link" onClick={() => setTool('replace')}>
                        查找替换
                      </button>
                    )}
                  </div>
                )}
                {segments.length > 0 && (
                  <div className="searchbox">
                    <Search size={15} />
                    <input
                      aria-label="搜索逐字稿"
                      value={segSearch}
                      onChange={(e) => setSegSearch(e.target.value)}
                      placeholder="在逐字稿中搜索发言内容或说话人…"
                    />
                  </div>
                )}

                {!meeting.deletedAt && (
                  <details className="meeting-add-line">
                    <summary>＋ 手动补充发言</summary>
                    <form className="transcript-append" onSubmit={submitAppendSegment}>
                      <select
                        aria-label="发言说话人"
                        value={appendSpeakerId}
                        onChange={(e) => setAppendSpeakerId(e.target.value)}
                      >
                        {speakers.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.displayName}
                          </option>
                        ))}
                      </select>
                      <input
                        name="ts"
                        aria-label="时间戳"
                        value={appendTs}
                        onChange={(e) => setAppendTs(e.target.value)}
                        placeholder="00:00"
                        title="留空则按当前录音进度或上一条时间自动顺延"
                      />
                      <input
                        name="text"
                        aria-label="补充发言内容"
                        value={appendText}
                        onChange={(e) => setAppendText(e.target.value)}
                        placeholder="手动补充一条发言或实时速记…"
                      />
                      <button className="outline" disabled={appending || !appendText.trim()}>
                        {appending ? <Busy /> : <Plus size={14} />} 添加
                      </button>
                    </form>
                  </details>
                )}

                <div
                  className="transcript-list"
                  onWheel={() => {
                    if (!audioRef.current?.paused) setFollow(false)
                  }}
                >
                  {filteredSegments.map((seg) => {
                    const isEditing = editingSegId === seg.id
                    const isHighlighted = highlightedSegIds.has(seg.id)
                    return (
                      <article
                        key={seg.id}
                        id={'seg-' + seg.id}
                        data-segment-id={seg.id}
                        className={
                          'segment-row ' +
                          (isHighlighted ? 'is-highlighted' : '') +
                          (playingId === seg.id ? ' is-playing' : '')
                        }
                      >
                        <div className="segment-head">
                          <div className="segment-meta">
                            <button
                              type="button"
                              className="ts-btn"
                              title={activeAudio ? '跳转到原音频该时间点' : '发言时间戳'}
                              onClick={() => {
                                setHighlightedSegIds(new Set([seg.id]))
                                seekAudio(seg.startMs, true, seg.audioId)
                              }}
                            >
                              {formatTimestampMs(seg.startMs)}
                            </button>
                            <span className="segment-speaker">{seg.speakerName}</span>
                            {seg.inputChannel && (
                              <span className="segment-edited">
                                {seg.inputChannel === 'mic' ? '麦克风' : '系统声音'}
                              </span>
                            )}
                            {seg.reviewReason && (
                              <span className="meeting-flag" title="点校对并保存可移除提示">
                                {seg.reviewReason}
                              </span>
                            )}
                            {!seg.edited && seg.originalText !== seg.text && (
                              <span className="segment-edited" title={seg.originalText}>
                                术语已校正
                              </span>
                            )}
                            {!meeting.deletedAt && (
                              <button
                                type="button"
                                className="link"
                                onClick={() => mark(seg.startMs, seg.audioId, seg.text.slice(0, 70))}
                              >
                                标记
                              </button>
                            )}
                            {seg.edited && (
                              <span className="segment-edited" title={'原始转写：' + seg.originalText}>
                                已校对
                              </span>
                            )}
                          </div>
                          {!meeting.deletedAt && !isEditing && (
                            <div className="row">
                              <NoteClip
                                compact
                                folder="会议"
                                title={meeting.title + ' ' + formatTimestampMs(seg.startMs)}
                                route={'meetings/' + meeting.id + '/' + seg.id}
                                content={
                                  formatTimestampMs(seg.startMs) + ' · ' + seg.speakerName + ' — ' + seg.text
                                }
                                label={'摘录发言 ' + formatTimestampMs(seg.startMs)}
                              />
                              <button
                                type="button"
                                className="icon"
                                title="校对这条发言"
                                aria-label={'校对发言 ' + formatTimestampMs(seg.startMs)}
                                onClick={() => {
                                  setEditingSegId(seg.id)
                                  setEditingSegText(seg.text)
                                  setEditingSegSpeakerId(seg.speakerId)
                                }}
                              >
                                <Pencil size={13} />
                              </button>
                              <button
                                type="button"
                                className="icon danger"
                                title="删除这条发言"
                                aria-label={'删除发言 ' + formatTimestampMs(seg.startMs)}
                                onClick={() => deleteSegment(seg)}
                              >
                                <Trash2 size={13} />
                              </button>
                            </div>
                          )}
                        </div>

                        {isEditing ? (
                          <div className="form" style={{ gap: 8 }}>
                            <select
                              aria-label="修改发言说话人"
                              value={editingSegSpeakerId}
                              onChange={(e) => setEditingSegSpeakerId(e.target.value)}
                            >
                              {speakers.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.displayName}
                                </option>
                              ))}
                            </select>
                            <textarea
                              ref={editBox}
                              rows={3}
                              maxLength={4000}
                              aria-label="编辑发言文本"
                              value={editingSegText}
                              onChange={(e) => setEditingSegText(e.target.value)}
                            />
                            <SentenceReview
                              key={seg.id}
                              meetingId={meeting.id}
                              language={meeting.language}
                              {...{ seg, speech, audioRef }}
                              onFill={setEditingSegText}
                            />
                            {seg.alternativeText && (
                              <div className="meeting-alternative">
                                <p>另一种读法　{seg.alternativeText}</p>
                                <div className="row wrap">
                                  <button
                                    className="link"
                                    type="button"
                                    onClick={() => seekAudio(seg.startMs, true, seg.audioId)}
                                  >
                                    听原声
                                  </button>
                                  <button
                                    className="link"
                                    type="button"
                                    onClick={() => setEditingSegText(seg.alternativeText)}
                                  >
                                    填入另一种读法
                                  </button>
                                  <button
                                    className="link"
                                    type="button"
                                    onClick={() => setEditingSegText(seg.text)}
                                  >
                                    还原当前文字
                                  </button>
                                </div>
                              </div>
                            )}
                            <p className="meta">将光标放在两段之间，可把后半段分给上方选中的说话人。</p>
                            <div className="row wrap">
                              <button
                                type="button"
                                className="outline"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => splitSegment(seg)}
                              >
                                从光标拆分
                              </button>
                              {editingSegText !== seg.originalText && (
                                <button
                                  type="button"
                                  className="link"
                                  onClick={() => setEditingSegText(seg.originalText)}
                                >
                                  恢复原文
                                </button>
                              )}
                              <button type="button" className="primary" onClick={() => saveSegmentEdit(seg)}>
                                <Check size={14} /> 保存校对
                              </button>
                              <button type="button" className="outline" onClick={() => setEditingSegId(null)}>
                                <X size={14} /> 取消
                              </button>
                            </div>
                          </div>
                        ) : (
                          <p
                            className="segment-text"
                            onDoubleClick={() => {
                              if (meeting.deletedAt) return
                              setEditingSegId(seg.id)
                              setEditingSegText(seg.text)
                              setEditingSegSpeakerId(seg.speakerId)
                            }}
                          >
                            <SearchHit value={readText(seg, reading)} query={segSearch} />
                          </p>
                        )}
                      </article>
                    )
                  })}
                  {!filteredSegments.length && (
                    <Empty>
                      {segments.length
                        ? '未找到匹配的发言片段。'
                        : '还没有转写内容。开启实时录音、手动补充或点击「粘贴导入逐字稿」即可开始。'}
                    </Empty>
                  )}
                </div>
              </section>
            </div>

            <div className="meeting-col meeting-side">
              <section className="meeting-panel">
                {!capturing && !!meeting.markers?.length && (
                  <>
                    <h3>重点标记</h3>
                    <Markers meeting={meeting} onEdit={editTranscript} seek={seekAudio} />
                  </>
                )}
                <div className="meeting-assist-tabs" role="group" aria-label="会议分析">
                  {Object.entries({ summary: '纪要', chapters: '章节与发言', ...(!localOnly && { ask: '问会议' }) }).map(
                    ([key, label]) => (
                      <button
                        type="button"
                        className="meeting-pill"
                        key={key}
                        aria-pressed={selectedTab === key}
                        disabled={
                          key !== 'summary' && (!segments.length || (key === 'ask' && !!meeting.deletedAt))
                        }
                        onClick={() => setAssistTab(key)}
                      >
                        {label}
                      </button>
                    ),
                  )}
                </div>
                {selectedTab === 'chapters' && (
                  <ChapterList
                    detail={detail}
                    onJump={jumpToSegments}
                    selectSpeaker={(speakerId) => {
                      setSpeakerFilter(speakerId)
                      document
                        .querySelector('.transcript-panel')
                        ?.scrollIntoView({ behavior: 'smooth', block: 'nearest' })
                    }}
                  />
                )}
                {!localOnly && !meeting.deletedAt && segments.length > 0 && (
                  <div hidden={selectedTab !== 'ask'}>
                    <Questions detail={detail} onJump={jumpToSegments} />
                  </div>
                )}
                {selectedTab === 'summary' && (
                  <>
                    {detail.summaryStale && (
                      <div className="notice">发言或会议资料已变更，建议更新纪要后再创建待办。</div>
                    )}
                    <div className="line wrap">
                      <h2>
                        <Sparkles size={15} />
                        {templates[meeting.speechOptions?.template] || '会议纪要'}
                      </h2>
                      {!localOnly && !meeting.deletedAt && (
                        <div className="row wrap">
                          {summaryThreadId && (
                            <button
                              type="button"
                              className="outline"
                              onClick={() => go('chat/' + summaryThreadId)}
                            >
                              <MessageSquareText size={14} />
                              打开会议对话
                            </button>
                          )}
                          <button
                            type="button"
                            className="primary"
                            disabled={aiBusy || hasPendingAudio || reviewDraft || segments.length === 0}
                            onClick={runSummary}
                          >
                            {aiBusy ? <Busy /> : <Sparkles size={14} />}
                            {aiBusy ? '正在生成纪要和提案'
                              : autoSummary && hasPendingAudio ? '转写后自动生成'
                                : summaryError ? '重试生成总结' : summary ? '重新生成总结' : 'AI 生成总结'}
                          </button>
                        </div>
                      )}
                    </div>

                    {reviewDraft && autoSummary && (
                      <p className="meta">确认采用新稿或保留旧稿后，将根据最终逐字稿生成纪要。</p>
                    )}
                    {pendingActions.length > 0 && !meeting.deletedAt && (
                      <button
                        type="button"
                        className="link"
                        onClick={() => document.querySelector('[data-action-id="' + pendingActions[0].id + '"]')
                          ?.scrollIntoView({ block: 'center', behavior: 'smooth' })}
                      >
                        <ListChecks size={15} /> 审查 {pendingActions.length} 项行动提案
                      </button>
                    )}
                    {!summary ? (
                      <div className="meeting-summary-start">
                        <p className="meta">
                          {localOnly
                            ? '仅在本机处理。可按章节回听原音、查看发言分布和校对逐字稿。'
                            : aiBusy
                            ? '正在根据正式逐字稿和说话人整理会议，完成后可审查行动提案。'
                            : hasPendingAudio || (autoSummary && isRecordingMode)
                            ? autoSummary
                              ? '会议结束并完成转写后将自动生成纪要。行动项经你批准后才会创建。'
                              : '正在处理录音。完成后可生成纪要。'
                            : segments.length
                              ? '按议题整理决定、信息同步、讨论、行动项和待确认问题，每条都能回到原话。'
                              : '录音或导入逐字稿后，可生成纪要和行动项。'}
                        </p>
                        <div className="meeting-metrics">
                          <span>{segments.length} 段发言</span>
                          <span>{meeting.markers?.length || 0} 个标记</span>
                          <span>{reviewCount} 段待核对</span>
                        </div>
                        {!localOnly && <p className="meta">生成时由当前 Agent 处理逐字稿、标记和备注，可能使用在线模型。</p>}
                        {!!segments.length && (
                          <ChapterList
                            detail={detail}
                            onJump={jumpToSegments}
                            selectSpeaker={setSpeakerFilter}
                          />
                        )}
                      </div>
                    ) : (
                      <>
                        <p className="summary-overview">{summary.overview}</p>
                        {summary.noteSyncError && !meeting.deletedAt && meeting.speechOptions?.autoNoteSync !== false && (
                          <div className="notice">
                            纪要已保存，笔记同步未完成。{summary.noteSyncError}{' '}
                            <button type="button" className="link" disabled={syncingNote} onClick={retryNoteSync}>
                              {syncingNote ? '同步中…' : '重试笔记同步'}
                            </button>
                          </div>
                        )}
                        {!meeting.deletedAt && (
                          <NoteClip
                            folder={meeting.speechOptions?.noteFolder || '会议'}
                            title={meeting.title}
                            route={'meetings/' + meeting.id}
                            label="纪要存为笔记"
                            content={() => {
                              const lines = ['# ' + meeting.title, summary.overview]
                              for (const [field, label] of [
                                ['decisions', '明确决定'],
                                ['information', '信息同步'],
                                ['actionItems', '拟议行动'],
                                ['discussions', '讨论要点'],
                                ['openQuestions', '待确认'],
                              ]) {
                                if (!summary[field]?.length) continue
                                lines.push('## ' + label)
                                for (const item of summary[field]) {
                                  const text = [
                                    item.title || item.topic || item.question || item.text,
                                    item.detail,
                                    item.ownerSpeaker,
                                    item.dueDate,
                                    ...(item.points || []),
                                  ]
                                    .filter(Boolean)
                                    .join(' · ')
                                  const source = item.segmentIds?.[0]
                                    ? ' · [回听原话](#meetings/' + meeting.id + '/' + item.segmentIds[0] + ')'
                                    : ''
                                  lines.push((field === 'actionItems' ? '- [ ] ' : '- ') + text + source)
                                }
                              }
                              return lines.filter(Boolean).join('\n\n')
                            }}
                          />
                        )}
                        <div className="meta">
                          生成于 {formatDate(summary.generatedAt, true)} · 每条结论均支持一键定位原发言
                          {linkedNote && (
                            <button type="button" className="link meeting-note-link" onClick={() => go('notes/' + linkedNote.id)}>
                              打开同步笔记 · {linkedNote.path}
                            </button>
                          )}
                        </div>

                        {/* 1. Decisions */}
                        <div className="summary-section" data-summary-section="decisions">
                          <div className="summary-section-head">
                            <h3>
                              <CheckCircle2 size={15} color="#1c6b4d" />
                              明确决定（{summary.decisions?.length || 0}）
                            </h3>
                          </div>
                          {summary.decisions?.length ? (
                            summary.decisions.map((d, idx) => (
                              <div key={idx} className="summary-item decision">
                                <div className="summary-item-title">{d.title || d.text}</div>
                                {d.detail && <p className="summary-item-detail">{d.detail}</p>}
                                {d.quote && <p className="summary-quote">“{d.quote}”</p>}
                                {d.segmentIds?.length > 0 && (
                                  <div className="row">
                                    <button
                                      type="button"
                                      className="link"
                                      onClick={() => jumpToSegments(d.segmentIds)}
                                    >
                                      回看原发言
                                    </button>
                                  </div>
                                )}
                              </div>
                            ))
                          ) : (
                            <div className="meta">本次会议暂无明确拍板的决定。</div>
                          )}
                        </div>

                        {/* 2. Information sync */}
                        <div className="summary-section" data-summary-section="information">
                          <div className="summary-section-head">
                            <h3>
                              <FileText size={15} color="#2563eb" />
                              信息同步（{summary.information?.length || 0}）
                            </h3>
                            <span className="meta">会议中确认的事实、背景与进展</span>
                          </div>
                          {summary.information?.length ? (
                            summary.information.map((item, idx) => (
                              <div key={idx} className="summary-item information">
                                <div className="summary-item-title">{item.text}</div>
                                {item.segmentIds?.length > 0 && (
                                  <div className="row">
                                    <button
                                      type="button"
                                      className="link"
                                      onClick={() => jumpToSegments(item.segmentIds)}
                                    >
                                      回看原发言
                                    </button>
                                  </div>
                                )}
                              </div>
                            ))
                          ) : (
                            <div className="meta">暂无需要单独同步的背景或进展。</div>
                          )}
                        </div>

                        {/* 3. Action Items -> One-click Proposal Queue */}
                        <div className="summary-section" data-summary-section="actionItems">
                          <div className="summary-section-head">
                            <h3>
                              <ListChecks size={15} color="#533ec4" />
                              拟议行动（{summary.actionItems?.length || 0}）
                            </h3>
                            {!meeting.deletedAt && unqueuedActionIds.length > 1 && (
                              <button
                                type="button"
                                className="outline"
                                disabled={!!enqueueing}
                                onClick={() =>
                                  detail.linkedTask || detail.linkedProject
                                    ? setActionSyncIds(unqueuedActionIds)
                                    : enqueueItems(unqueuedActionIds)
                                }
                              >
                                {enqueueing === 'batch' ? <Busy /> : <Plus size={14} />}
                                {detail.linkedTask || detail.linkedProject
                                  ? '决定全部行动项去向'
                                  : '全部加入待审批'}（{unqueuedActionIds.length}）
                              </button>
                            )}
                          </div>
                          {summary.actionItems?.length ? (
                            summary.actionItems.map((item) => {
                              const prop = item.proposalId ? proposalById.get(item.proposalId) : null
                              const routed = prop?.guards.meeting?.destination
                              const kind = prop?.status === 'executed' ? prop.kind : item.kind
                              return (
                                <div key={item.id} className="summary-item action" data-action-id={item.id}>
                                  <div className="line">
                                    <span className="meeting-pill action">
                                      {routed && prop.status === 'pending'
                                        ? '待审提案'
                                        : routed?.mode === 'subtask' && prop.status === 'executed'
                                          ? '待办子项' : labels[kind] || kind}
                                    </span>
                                    {item.ownerSpeaker && (
                                      <span className="meta">提及：{item.ownerSpeaker}</span>
                                    )}
                                  </div>
                                  <div className="summary-item-title">{item.title}</div>
                                  {item.detail && <p className="summary-item-detail">{item.detail}</p>}
                                  {(item.planDate || item.dueDate) && (
                                    <div className="meta">
                                      {item.planDate && '计划 ' + item.planDate}
                                      {item.planDate && item.dueDate && ' · '}
                                      {item.dueDate && '截止 ' + item.dueDate}
                                    </div>
                                  )}
                                  {item.quote && <p className="summary-quote">“{item.quote}”</p>}
                                  {routed && !meeting.deletedAt && (
                                    <MeetingProposalReview
                                      key={prop.id}
                                      proposal={prop}
                                      detail={detail}
                                      disabled={hasPendingAudio || reviewDraft || aiBusy}
                                      onRefresh={() => loadDetail(true)}
                                    />
                                  )}
                                  {item.linkedRecord && (
                                    <div className="meta meeting-action-linked">
                                      {item.linkedRecord.mode === 'project'
                                        ? '已直接创建到项目'
                                        : item.linkedRecord.mode === 'project-duplicate'
                                          ? '已跳过项目内重复待办'
                                          : `已同步到${item.linkedRecord.mode === 'subtask' ? '原待办子步骤' : '原待办进展'}`}{' '}
                                      · {item.linkedRecord.targetTitle}
                                    </div>
                                  )}
                                  <div className="line wrap">
                                    {item.segmentIds?.length > 0 ? (
                                      <button
                                        type="button"
                                        className="link"
                                        onClick={() => jumpToSegments(item.segmentIds)}
                                      >
                                        回看发言
                                      </button>
                                    ) : (
                                      <span />
                                    )}
                                    {item.proposalId ? (
                                      <button
                                        type="button"
                                        className={routed ? 'link' : 'outline'}
                                        onClick={() => go('chat/' + item.proposalId)}
                                      >
                                        {routed && prop.status === 'pending'
                                          ? '在对话中审查'
                                          : (prop ? labels[prop.status] || prop.status : '已加入待审批') +
                                            (prop?.status === 'pending' ? ' · 前往审批' : ' · 查看提案')}
                                        <ArrowUpRight size={14} />
                                      </button>
                                    ) : item.linkedRecord ? (
                                      <span className="meeting-pill">已同步</span>
                                    ) : (
                                      !meeting.deletedAt && (
                                        <button
                                          type="button"
                                          className="primary"
                                          disabled={!!enqueueing}
                                          onClick={() =>
                                            detail.linkedTask || detail.linkedProject
                                              ? setActionSyncIds([item.id])
                                              : enqueueItems([item.id])
                                          }
                                        >
                                          {enqueueing === item.id ? <Busy /> : <Plus size={14} />}
                                          {detail.linkedTask || detail.linkedProject ? '决定行动项去向' : '一键加入待审批'}
                                        </button>
                                      )
                                    )}
                                  </div>
                                </div>
                              )
                            })
                          ) : (
                            <div className="meta">
                              本次会议暂无明确落地的拟议待办或项目（随口想法留在下方讨论要点中）。
                            </div>
                          )}
                        </div>

                        {/* 4. Discussions (NOT decisions!) */}
                        <div className="summary-section" data-summary-section="discussions">
                          <div className="summary-section-head">
                            <h3>
                              <MessageSquareText size={15} color="#64748b" />
                              讨论要点（{summary.discussions?.length || 0}）
                            </h3>
                            <span className="meta">仅讨论，未拍板</span>
                          </div>
                          {summary.discussions?.length ? (
                            summary.discussions.map((disc, idx) => (
                              <div key={idx} className="summary-item discussion">
                                <div className="summary-item-title">{disc.topic || disc.text}</div>
                                {disc.points?.length > 0 && (
                                  <ul className="summary-points">
                                    {disc.points.map((pt, i) => (
                                      <li key={i}>{pt}</li>
                                    ))}
                                  </ul>
                                )}
                                {disc.segmentIds?.length > 0 && (
                                  <div className="row">
                                    <button
                                      type="button"
                                      className="link"
                                      onClick={() => jumpToSegments(disc.segmentIds)}
                                    >
                                      回看原发言
                                    </button>
                                  </div>
                                )}
                              </div>
                            ))
                          ) : (
                            <div className="meta">暂无未定案的讨论项。</div>
                          )}
                        </div>

                        {/* 5. Open Questions */}
                        <div className="summary-section" data-summary-section="openQuestions">
                          <div className="summary-section-head">
                            <h3>
                              <HelpCircle size={15} color="#b45309" />
                              待确认（{summary.openQuestions?.length || 0}）
                            </h3>
                          </div>
                          {summary.openQuestions?.length ? (
                            summary.openQuestions.map((oq, idx) => (
                              <div key={idx} className="summary-item question">
                                <div className="summary-item-title">{oq.question || oq.text}</div>
                                {oq.context && <p className="summary-item-detail">{oq.context}</p>}
                                {oq.segmentIds?.length > 0 && (
                                  <div className="row">
                                    <button
                                      type="button"
                                      className="link"
                                      onClick={() => jumpToSegments(oq.segmentIds)}
                                    >
                                      回看原发言
                                    </button>
                                  </div>
                                )}
                              </div>
                            ))
                          ) : (
                            <div className="meta">暂无待确认问题。</div>
                          )}
                        </div>
                      </>
                    )}
                  </>
                )}
              </section>
            </div>
          </div>
        )}

        {editingSpeaker && (
          <SpeakerEditModal
            meetingId={meeting.id}
            speaker={editingSpeaker}
            people={people}
            onClose={() => setEditingSpeaker(null)}
            onSaved={async () => {
              await loadDetail(true)
              await refresh()
              toast('已更新说话人信息')
            }}
          />
        )}

        {showImport && (
          <ImportTranscriptModal
            meetingId={meeting.id}
            onClose={() => setShowImport(false)}
            onImported={async (count) => {
              await loadDetail(true)
              await refresh()
              toast(`已导入 ${count} 条会议发言`)
            }}
          />
        )}

        {actionSyncIds && (
          <MeetingActionSyncDialog
            detail={detail}
            itemIds={actionSyncIds}
            onClose={() => setActionSyncIds(null)}
            onCompleted={async ({ mode, destination, result }) => {
              if (mode === 'approval') {
                await enqueueItems(actionSyncIds, destination)
              } else if (result) {
                await loadDetail(true)
                await refresh()
              }
              setActionSyncIds(null)
            }}
          />
        )}

        {showPurge && (
          <MeetingPurgeModal
            meeting={{ ...meeting, audioCount: audios.length }}
            onClose={() => setShowPurge(false)}
            onPurged={async () => {
              await refresh()
              toast('已永久删除会议及其本机原音频')
              go('meetings')
            }}
          />
        )}
      </div>
    </>
  )
}

export function MeetingsPage({ id, segmentId, mini, retainRecording, dismissMini, minimize }) {
  const { data, refresh, toast } = useStack()
  const [tab, setTab] = useState('active')
  const [query, setQuery] = useState('')
  const [startMode, setStartMode] = useState(null)
  const activeRecorder = useRecordingActivity()
  const [purgeTarget, setPurgeTarget] = useState(null)
  const [hits, setHits] = useState({})
  const [filter, setFilter] = useState('')
  const [order, setOrder] = useState('recent')
  useEffect(() => {
    setHits({})
    if (id || !query.trim() || tab === 'trash') return
    const controller = new AbortController()
    const t = setTimeout(async () => {
      try {
        const matches = await api('meetings/search', { query: query.trim() }, { signal: controller.signal })
        if (!controller.signal.aborted) setHits(Object.fromEntries(matches.map((m) => [m.id, m])))
      } catch (error) {
        if (!controller.signal.aborted) toast(error.message)
      }
    }, 220)
    return () => {
      clearTimeout(t)
      controller.abort()
    }
  }, [id, query, tab])
  const processing = data.meetings?.some(
    (m) => !m.deletedAt && ['queued', 'running'].includes(m.transcriptionStatus),
  )
  useEffect(() => {
    if (!processing || id) return
    const tick = setInterval(() => refresh().catch(() => {}), 4000)
    return () => clearInterval(tick)
  }, [processing, id])

  if (id) {
    return <MeetingStudio id={id} focusSegmentId={segmentId || null} {...{ mini, retainRecording, dismissMini, minimize }} />
  }

  const all = data.meetings || []
  const pendingProposals = new Set(data.proposals.filter((p) => p.status === 'pending').map((p) => p.id))
  const pendingCount = (m) => m.summary?.actionItems?.filter((item) => pendingProposals.has(item.proposalId)).length || 0
  const activeMeetings = all.filter((m) => !m.deletedAt)
  const trashedMeetings = all.filter((m) => m.deletedAt)
  const source =
    tab === 'trash'
      ? trashedMeetings
      : activeMeetings.filter((m) => {
          switch (filter) {
            case 'ongoing':
              return ['recording', 'paused'].includes(m.status)
            case 'audio':
              return !!m.audioCount
            case 'transcript':
              return !!m.segmentCount
            case 'summary':
              return !!m.summary
            case 'pending':
              return pendingCount(m) > 0
            case 'review':
              return ['failed', 'review'].includes(m.transcriptionStatus)
            default:
              return true
          }
        })
  if (order === 'longest') source.sort((a, b) => b.durationSeconds - a.durationSeconds)
  if (order === 'updated') source.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt))
  const q = query.trim().toLowerCase()
  const list = q
    ? source.filter(
        (m) =>
          hits[m.id] ||
          m.speakers?.some((s) => s.displayName.toLowerCase().includes(q)) ||
          m.title.toLowerCase().includes(q) ||
          (m.venue || '').toLowerCase().includes(q) ||
          (m.notes || '').toLowerCase().includes(q) ||
          (m.summary?.overview || '').toLowerCase().includes(q),
      )
    : source

  async function restore(m) {
    try {
      await api('meetings', { op: 'restore', id: m.id, version: m.version })
      await refresh()
      toast('已恢复会议 · ' + m.title)
    } catch (err) {
      toast(err.message)
    }
  }

  return (
    <div className="meetings-page">
      <header className="heading glass-heading lens" data-lens="">
        <div>
          <h1>会议助手</h1>
          <div className="meta">录音或导入音视频，按发言人回听原话，整理纪要和待办。</div>
        </div>
        <div className="row wrap">
          <MeetingReminderSettings />
          <button className="outline" onClick={() => setStartMode('completed')}>
            <Upload size={15} /> 导入会议
          </button>
          <button className="primary" onClick={() => setStartMode('recording')}>
            <Mic size={15} /> 开始会议录音
          </button>
        </div>
      </header>

      <div className="work-sheet" data-lens="">
        <LiquidTabs className="tabs">
          <button className={tab === 'active' ? 'active' : ''} onClick={() => setTab('active')}>
            全部会议（{activeMeetings.length}）
          </button>
          <button className={tab === 'trash' ? 'active' : ''} onClick={() => setTab('trash')}>
            回收站（{trashedMeetings.length}）
          </button>
        </LiquidTabs>

        <div className="meeting-list-tools">
          <div className="searchbox">
            <Search size={16} />
            <input
              maxLength={100}
              aria-label="搜索会议"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索主题、地点、发言人、逐字稿或纪要…"
            />
          </div>
          {tab !== 'trash' && (
            <select aria-label="筛选会议" value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="">全部内容</option>
              <option value="ongoing">未结束</option>
              <option value="audio">有录音</option>
              <option value="transcript">有逐字稿</option>
              <option value="summary">已生成纪要</option>
              <option value="pending">有待审提案</option>
              <option value="review">转写待处理</option>
            </select>
          )}
          <select aria-label="会议排序" value={order} onChange={(e) => setOrder(e.target.value)}>
            <option value="recent">最近开始</option>
            <option value="updated">最近修改</option>
            <option value="longest">时长优先</option>
          </select>
        </div>

        <div className="meeting-list">
          {list.map((m) => {
            const stage = captureState(m, activeRecorder)
            const decisionCount = m.summary?.decisions?.length || 0
            const actionCount = m.summary?.actionItems?.length || 0
            const pending = pendingCount(m)
            const questionCount = m.summary?.openQuestions?.length || 0
            return (
              <article key={m.id} className={'meeting-card ' + (stage === 'recording' ? 'is-recording' : '')}>
                <button
                  type="button"
                  className="meeting-card-open"
                  onClick={() => go('meetings/' + m.id + (hits[m.id] ? '/' + hits[m.id].segmentId : ''))}
                >
                  <div className="line">
                    <h3>{m.title}</h3>
                    <span className={'meeting-pill ' + (stage === 'recording' ? 'recording' : '')}>
                      {stage === 'recording' && <span className="rec-dot" />}
                      {stage === 'ready' ? '待录音' : MEETING_STATUS_LABELS[stage] || stage}
                    </span>
                  </div>
                  <div className="meta">
                    {formatDate(m.startedAt, true)}
                    {m.venue && ' · ' + m.venue} · {MEETING_LANGUAGE_LABELS[m.language] || m.language} · 时长{' '}
                    {formatDuration(m.durationSeconds)} · {m.audioCount} 份录音 · {m.speakerCount} 位说话人 ·{' '}
                    {m.segmentCount} 条发言
                  </div>
                  {m.summary?.overview && <p className="summary-item-detail">{m.summary.overview}</p>}
                  {hits[m.id] && (
                    <div className="meeting-match">
                      <time>{formatTimestampMs(hits[m.id].startMs)}</time>　{hits[m.id].displayName}　
                      <SearchHit value={hits[m.id].excerpt} query={q} />
                    </div>
                  )}
                  <div className="meeting-pills">
                    {m.taskTitle && <span className="meeting-pill">待办 · {m.taskTitle}</span>}
                    {m.projectTitle && <span className="meeting-pill">项目 · {m.projectTitle}</span>}
                    {decisionCount > 0 && <span className="meeting-pill decision">决定 {decisionCount}</span>}
                    {actionCount > 0 && (
                      <span className="meeting-pill action">
                        {pending ? '待审提案 ' + pending : '拟议行动 ' + actionCount}
                      </span>
                    )}
                    {questionCount > 0 && (
                      <span className="meeting-pill question">待确认 {questionCount}</span>
                    )}
                    {m.transcriptionStatus && (
                      <span className="meeting-pill">
                        {
                          {
                            running: '正在转写',
                            queued: '排队中',
                            done: '已转写',
                            review: '新稿待核对',
                            failed: '转写待重试',
                            discarded: '已保留旧稿',
                            cancelled: '已取消转写',
                          }[m.transcriptionStatus]
                        }
                      </span>
                    )}
                  </div>
                </button>

                {m.deletedAt && (
                  <div className="row" style={{ justifyContent: 'flex-end' }}>
                    <button type="button" className="outline" onClick={() => restore(m)}>
                      <Undo2 size={14} /> 恢复
                    </button>
                    <button type="button" className="destruct" onClick={() => setPurgeTarget(m)}>
                      <Trash2 size={14} /> 永久删除
                    </button>
                  </div>
                )}
              </article>
            )
          })}

          {!list.length && (
            <Empty
              icon={query ? Search : tab === 'trash' ? Trash2 : Mic}
              title={query ? '没有找到匹配的会议' : tab === 'trash' ? '会议回收站是空的' : '还没有会议记录'}
              action={
                query ? (
                  <button className="outline" onClick={() => setQuery('')}>
                    清除搜索
                  </button>
                ) : tab === 'active' ? (
                  <button className="outline" onClick={() => setStartMode('completed')}>
                    <Upload size={15} />
                    导入录音或逐字稿
                  </button>
                ) : null
              }
            >
              {!query && tab === 'active' && '在这里整理录音、双语转写、会议摘要和待办。'}
            </Empty>
          )}
        </div>
      </div>
      {startMode && (
        <StartMeetingModal
          initialMode={startMode}
          onClose={() => setStartMode(null)}
          onCreated={(newId) => {
            setStartMode(null)
            go('meetings/' + newId)
          }}
        />
      )}
      {purgeTarget && (
        <MeetingPurgeModal
          meeting={purgeTarget}
          onClose={() => setPurgeTarget(null)}
          onPurged={async () => {
            await refresh()
            toast('已永久删除会议及其本机原音频')
          }}
        />
      )}
    </div>
  )
}
