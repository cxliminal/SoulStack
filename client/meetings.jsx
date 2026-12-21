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
  ShieldAlert,
} from 'lucide-react'
import { useStack, api, go, labels, Modal, EditorForm, Busy, Empty, formatDate } from './common'
import {
  MEETING_LANGUAGE_LABELS,
  MEETING_STATUS_LABELS,
  formatTimestampMs,
  parseTimestampToMs,
  meetingAudioAt,
  AUDIO_LIMIT_BYTES,
} from '../shared/meetings.mjs'
import { acquireCapture, createTake, discardCaptures, recoverCaptures } from './meeting-capture.mjs'
import './meetings.css'

const pendingAutoRecord = new Set()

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
  if (lang === 'en') return 'en-US'
  return 'zh-CN'
}

async function uploadMeetingAudio(meetingId, file, filename, capture = null) {
  const form = new FormData()
  form.append('audio', file, filename || file.name || 'meeting.webm')
  let query = ''
  if (capture) {
    const { captureId, offsetMs, durationSeconds, status } = capture
    form.append('durationSeconds', String(durationSeconds))
    query = '?' + new URLSearchParams({ captureId, offsetMs: String(offsetMs), status })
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
  initialTitle = '',
  initialNotes = '',
  onClose,
  onCreated,
}) {
  const { live, refresh, toast } = useStack()
  const tasks = live.filter((r) => r.kind === 'task' && !r.deletedAt)
  const [mode, setMode] = useState(initialMode)
  const [title, setTitle] = useState(initialTitle)
  const [language, setLanguage] = useState('zh-en')
  const [taskId, setTaskId] = useState(initialTaskId || '')
  const [notes, setNotes] = useState(initialNotes)
  const [consent, setConsent] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const needsConsent = mode === 'recording'
  const canSubmit = title.trim().length > 0 && (!needsConsent || consent) && !saving

  async function submit(e) {
    e.preventDefault()
    if (!canSubmit) return
    setSaving(true)
    setError('')
    try {
      const res = await api('meetings', {
        op: 'create',
        changes: {
          title: title.trim(),
          language,
          status: mode === 'recording' ? 'recording' : 'completed',
          consentConfirmed: consent,
          notes: notes.trim(),
          taskId: taskId || null,
        },
      })
      if (mode === 'recording') pendingAutoRecord.add(res.meeting.id)
      await refresh()
      toast(mode === 'recording' ? '已开启会议录制空间' : '已创建会议记录')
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
              {mode === 'recording' ? '进入会议并准备录音' : '创建会议空间'}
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

        <label>
          会议主题
          <input
            data-focus
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如：Q2 产品架构评审 / 客户方案对齐"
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
          <label>
            关联待办（可选）
            <select value={taskId} onChange={(e) => setTaskId(e.target.value)}>
              <option value="">不关联待办</option>
              {tasks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </label>
        </div>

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
              我确认已在有权录制的场合开启本次会议录音。录音与转写仅保存在本机受控目录，不会自动上传外部服务。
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

function MeetingStudio({ id, focusSegmentId }) {
  const { live, refresh, toast } = useStack()
  const [detail, setDetail] = useState(null)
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

  // Live capture state (MediaRecorder + Web Speech API)
  const [capturing, setCapturing] = useState(false)
  const [recPaused, setRecPaused] = useState(false)
  const [elapsedMs, setElapsedMs] = useState(0)
  const [micLevel, setMicLevel] = useState(0)
  const [interimText, setInterimText] = useState('')
  const [captureNotice, setCaptureNotice] = useState('')
  const [activeSpeakerId, setActiveSpeakerId] = useState('')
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
  const recognitionRef = useRef(null)
  const speechRetry = useRef(null)
  const timerRef = useRef(null)
  const elapsedRef = useRef(0)
  const activeSpeakerRef = useRef('')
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
      if (!activeSpeakerRef.current && res.speakers[0]) {
        activeSpeakerRef.current = res.speakers[0].id
        setActiveSpeakerId(res.speakers[0].id)
      }
      setAppendSpeakerId((prev) => prev || res.speakers[0]?.id || '')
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
    capturingRef.current || starting.current || finishing.current ? '请先暂停录音并等待保存完成。' : ''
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
    if (seg) seekAudio(seg.startMs, false)
  }, [focusSegmentId, detail?.meeting?.id])

  function elapsedNow() {
    const session = sessionRef.current
    if (!session) return elapsedRef.current
    const running = session.since == null ? 0 : Math.max(0, performance.now() - session.since)
    elapsedRef.current = Math.round(session.base + running)
    return elapsedRef.current
  }

  function endRecognition() {
    clearTimeout(speechRetry.current)
    speechRetry.current = null
    const rec = recognitionRef.current
    recognitionRef.current = null
    if (!rec) return
    rec.onend = null
    try {
      rec.stop()
    } catch {}
  }

  function teardownCapture() {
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

  function startSpeechRecognition(lang) {
    endRecognition()
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SR) {
      setCaptureNotice(
        '当前浏览器未开放实时语音转写接口（Web Speech API）。录音仍在继续，结束后可直接保存原音频，并手动补充或粘贴逐字稿。',
      )
      return
    }
    try {
      const rec = new SR()
      rec.continuous = true
      rec.interimResults = true
      rec.lang = speechLangFor(lang)
      let failures = 0
      let startedAt = performance.now()
      let received = false
      let failure = ''
      rec.onresult = async (event) => {
        if (recPausedRef.current || rec !== recognitionRef.current) return
        received = true
        let interim = ''
        for (let i = event.resultIndex; i < event.results.length; i++) {
          const r = event.results[i]
          const transcript = r[0]?.transcript?.trim()
          if (!transcript) continue
          if (r.isFinal) {
            const ts = elapsedNow()
            try {
              await api('meetings/' + id + '/segments', {
                op: 'append',
                speakerId: activeSpeakerRef.current || undefined,
                startMs: Math.max(sessionRef.current?.offsetMs || 0, ts - 2500),
                endMs: ts,
                text: transcript,
                language: languageRef.current,
                source: 'live',
              })
              await loadDetail(true)
            } catch {
              setCaptureNotice('实时转写保存失败，音频仍在录制。请在结束后核对逐字稿。')
            }
          } else {
            interim += transcript
          }
        }
        setInterimText(interim)
      }
      const inactive = () => rec !== recognitionRef.current || !capturingRef.current || recPausedRef.current
      const giveUp = (message) => {
        rec.onend = null
        recognitionRef.current = null
        setInterimText('')
        setCaptureNotice(message)
      }
      rec.onerror = (event) => {
        if (inactive()) return
        failure = event.error
        if (['not-allowed', 'service-not-allowed'].includes(failure)) {
          giveUp('实时语音转写权限未就绪，已保留纯音频录制，你也可以手动录入或导入逐字稿。')
        } else if (['language-not-supported', 'audio-capture', 'bad-grammar'].includes(failure)) {
          giveUp('实时语音转写不可用，仍在保存音频。可在结束后补充逐字稿。')
        }
      }
      rec.onend = () => {
        if (inactive()) return
        const shortRun = performance.now() - startedAt < 3000
        failures = received || (!shortRun && (!failure || failure === 'no-speech')) ? 0 : failures + 1
        if (failures > 3) {
          giveUp('实时转写连续断开，已停止重连。音频仍在录制，暂停后继续可重试转写。')
          return
        }
        clearTimeout(speechRetry.current)
        speechRetry.current = setTimeout(
          () => {
            if (inactive()) return
            received = false
            failure = ''
            startedAt = performance.now()
            try {
              rec.start()
            } catch {
              giveUp('实时转写无法重连，音频仍在录制。')
            }
          },
          250 * 2 ** failures,
        )
      }
      recognitionRef.current = rec
      rec.start()
    } catch {
      endRecognition()
      setCaptureNotice('实时语音转写未能启动，录音仍正常进行。')
    }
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
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
      if (!mounted.current) {
        stream.getTracks().forEach((t) => t.stop())
        return
      }
      mediaStreamRef.current = stream
      const preferredTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4']
      const mimeType = preferredTypes.find((t) => MediaRecorder.isTypeSupported?.(t)) || ''
      const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream)
      const offsetMs = latest.meeting.durationSeconds * 1000
      const take = createTake(id, offsetMs, recorder.mimeType || mimeType || 'audio/webm', () => {
        setCaptureNotice('此浏览器暂存空间不足，请在关闭页面前停止并保存录音。')
      })
      const stopped = Promise.withResolvers()
      const session = { take, offsetMs, base: offsetMs, since: performance.now(), release, recorder, stopped }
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
        if (!mounted.current) {
          teardownCapture()
          return
        }
      }
      recorder.start(1000)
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
      startSpeechRecognition(lang)
      if (latest.meeting.status === 'paused') {
        await loadDetail(true)
        await refresh()
      }
    } catch (error) {
      if (!sessionRef.current) teardownCapture()
      setCaptureNotice(
        error?.name === 'NotAllowedError'
          ? '麦克风权限未开启。仍可上传本机音频或导入逐字稿。'
          : error.message || '无法启动录制，请检查麦克风。',
      )
    } finally {
      release?.()
      starting.current = false
      setSavingCapture(false)
    }
  }

  async function togglePauseRecording() {
    const session = sessionRef.current
    if (!session || finishing.current || session.changing) return
    const nextPaused = !recPausedRef.current
    session.changing = true
    try {
      if (nextPaused) {
        session.recorder.pause()
        session.base = elapsedNow()
        session.since = null
        endRecognition()
      } else {
        session.recorder.resume()
        session.since = performance.now()
      }
      recPausedRef.current = nextPaused
      setRecPaused(nextPaused)
      setElapsedMs(elapsedNow())
      if (!nextPaused) startSpeechRecognition(languageRef.current)
      await api('meetings', {
        op: 'update',
        id,
        version: detail.meeting.version,
        changes: {
          status: nextPaused ? 'paused' : 'recording',
          durationSeconds: Math.ceil(elapsedNow() / 1000),
        },
      })
      await loadDetail(true)
      await refresh()
    } catch (err) {
      toast(err.message)
      await loadDetail(true)
    } finally {
      session.changing = false
    }
  }

  function stopAndSaveRecording(status = 'completed') {
    if (finishing.current) return finishing.current
    if (starting.current && !sessionRef.current) return Promise.resolve(false)
    const session = sessionRef.current
    setSavingCapture(true)
    if (session) {
      session.base = elapsedNow()
      session.since = null
      capturingRef.current = false
      endRecognition()
      clearInterval(timerRef.current)
    }
    finishing.current = Promise.resolve()
      .then(async () => {
        if (session) {
          if (session.recorder.state !== 'inactive') session.recorder.stop()
          await session.stopped.promise
          teardownCapture()
          const saved = await session.take.finish(session.base, status, uploadMeetingAudio)
          setActiveAudioId(saved.id)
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
      toast('已保存原音频 · ' + file.name)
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
      if (capturingRef.current && !recPausedRef.current) {
        startSpeechRecognition(nextLang)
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
      activeSpeakerRef.current = spk.id
      setActiveSpeakerId(spk.id)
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
    const next = new Set(segmentIds)
    setHighlightedSegIds(next)
    const firstId = segmentIds[0]
    const seg = detail.segments.find((s) => s.id === firstId)
    requestAnimationFrame(() => {
      document.getElementById('seg-' + firstId)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    })
    if (seg) seekAudio(seg.startMs, false)
  }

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

  function seekAudio(ms, play = true) {
    const selected = meetingAudioAt(detail?.audios || [], activeAudioId, ms)
    if (!selected) return
    pendingSeek.current = { ...selected, play }
    if (selected.id !== activeAudioId) setActiveAudioId(selected.id)
    else applySeek(selected.id)
  }

  async function runSummary() {
    if (!detail || summarizing) return
    setSummarizing(true)
    try {
      await api('meetings/' + detail.meeting.id + '/summarize', {})
      await loadDetail(true)
      await refresh()
      toast('已生成结构化会议总结')
    } catch (err) {
      toast(err.message || '生成会议总结失败。')
    } finally {
      setSummarizing(false)
    }
  }

  async function enqueueItems(itemIds) {
    if (!detail || !itemIds.length || enqueueing) return
    setEnqueueing(itemIds.length === 1 ? itemIds[0] : 'batch')
    try {
      const res = await api('meetings/' + detail.meeting.id + '/proposals', { itemIds })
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

  const { meeting, linkedTask, audios, speakers, segments, proposals } = detail
  const liveTasks = live.filter((r) => r.kind === 'task' && !r.deletedAt)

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
  const activeAudio = audios.find((a) => a.id === activeAudioId) || audios[0] || null
  const isRecordingMode = ['recording', 'paused'].includes(meeting.status)
  const summary = meeting.summary
  const proposalById = new Map(proposals.map((p) => [p.id, p]))
  const unqueuedActionIds = (summary?.actionItems || []).filter((i) => !i.proposalId).map((i) => i.id)
  const filteredSegments = segSearch.trim()
    ? segments.filter(
        (s) =>
          s.text.toLowerCase().includes(segSearch.trim().toLowerCase()) ||
          s.speakerName.toLowerCase().includes(segSearch.trim().toLowerCase()),
      )
    : segments

  return (
    <div className="meeting-studio">
      <div className="line studio-actions lens" data-lens="">
        <button className="subtle back" onClick={() => go('meetings')}>
          <ArrowLeft size={15} /> 会议列表
        </button>
        <div className="row">
          {!meeting.deletedAt ? (
            <button className="outline danger" onClick={softDeleteMeeting}>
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
            <span className={'meeting-pill ' + (meeting.status === 'recording' ? 'recording' : '')}>
              {meeting.status === 'recording' && <span className="rec-dot" />}
              {MEETING_STATUS_LABELS[meeting.status] || meeting.status}
            </span>
            <span className="meeting-pill">
              {MEETING_LANGUAGE_LABELS[meeting.language] || meeting.language}
            </span>
          </div>
          <div className="meta">
            开始于 {formatDate(meeting.startedAt, true)} · 时长 {formatDuration(meeting.durationSeconds)} ·{' '}
            {audios.length} 份录音 · {segments.length} 条发言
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
            {!meeting.deletedAt && (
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
            )}
          </div>
        </div>
      </div>

      {/* Prominent Recording Status & Control Bar */}
      {!meeting.deletedAt && isRecordingMode && (
        <section className={'meeting-rec-bar ' + (recPaused || meeting.status === 'paused' ? 'paused' : '')}>
          <div className="meeting-rec-top">
            <div className="meeting-rec-status">
              <span className={'rec-dot ' + (recPaused || meeting.status === 'paused' ? 'paused' : '')} />
              <span>
                {capturing
                  ? recPaused
                    ? '录音已暂停'
                    : '正在录制并实时转写'
                  : meeting.status === 'paused'
                    ? '会议录制已暂停'
                    : '会议录制模式已就绪（知情确认已勾选）'}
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
                  disabled={savingCapture}
                  onClick={() => startLiveCapture(meeting.language)}
                >
                  <Mic size={15} /> 开启麦克风与实时转写
                </button>
              ) : (
                <button className="outline" onClick={togglePauseRecording}>
                  {recPaused ? <Play size={15} /> : <Pause size={15} />}
                  {recPaused ? '继续录制' : '暂停'}
                </button>
              )}
              <button className="destruct" disabled={savingCapture} onClick={() => stopAndSaveRecording()}>
                {savingCapture ? <Busy /> : <Square size={14} />}
                停止并保存录音
              </button>
            </div>
          </div>

          <div className="meeting-rec-speakers">
            <span className="meta">当前发言人：</span>
            {speakers.map((s) => (
              <button
                key={s.id}
                type="button"
                className={'speaker-pill-btn ' + (activeSpeakerId === s.id ? 'active' : '')}
                onClick={() => {
                  activeSpeakerRef.current = s.id
                  setActiveSpeakerId(s.id)
                  setAppendSpeakerId(s.id)
                }}
              >
                {s.displayName}
              </button>
            ))}
            <button type="button" className="speaker-pill-btn" onClick={addSpeaker}>
              + 添加说话人
            </button>
          </div>

          {interimText && <div className="meeting-live-caption">实时识别中：{interimText}</div>}
          {captureNotice && <div className="notice">{captureNotice}</div>}
        </section>
      )}

      <div className="meeting-grid">
        {/* Left column: Audio + Speakers + Transcript */}
        <div className="meeting-col">
          {/* Controlled Local Audio Player */}
          <section className="meeting-panel">
            <div className="line">
              <h2>会议原音频</h2>
              {!meeting.deletedAt && (
                <>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="audio/*,video/webm,.m4a,.mp3,.wav,.ogg,.webm"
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
                <audio
                  ref={audioRef}
                  className="meeting-audio-player"
                  onLoadedMetadata={() => applySeek(activeAudio.id)}
                  controls
                  preload="metadata"
                  src={`/api/meetings/${meeting.id}/audio/${activeAudio.id}`}
                />
                <div className="line wrap">
                  <span className="meta">
                    {activeAudio.originalName} · {formatBytes(activeAudio.sizeBytes)} · 校验{' '}
                    <code>{activeAudio.sha256.slice(0, 10)}</code> · 点击下方任意时间戳可同步跳转
                  </span>
                  <a
                    className="link"
                    href={`/api/meetings/${meeting.id}/audio/${activeAudio.id}?download=1`}
                    download={activeAudio.originalName}
                  >
                    <Download size={14} /> 下载原音频
                  </a>
                </div>
              </>
            ) : (
              <div className="meta">
                暂无已保存的录音文件。你可以直接开启上方实时录音，或上传本机音频文件（支持 .wav / .m4a / .mp3
                / .webm，原音频独立存于本机受控目录，直到你确认永久删除）。
              </div>
            )}
          </section>

          {/* Neutral Speakers Management */}
          <section className="meeting-panel">
            <div className="line">
              <h2>
                <Users size={15} />
                说话人标识（{speakers.length}）
              </h2>
              {!meeting.deletedAt && (
                <button type="button" className="outline" onClick={addSpeaker}>
                  <Plus size={14} /> 添加说话人
                </button>
              )}
            </div>
            <div className="notice">
              <ShieldAlert size={14} style={{ verticalAlign: '-2px', marginRight: 5 }} />
              系统不会凭声音自动绑定真实身份，默认以「说话人 A /
              B」中性区分；如需改名或关联联系人，请手动确认。
            </div>
            <div className="meeting-speaker-list">
              {speakers.map((s) => (
                <div key={s.id} className="meeting-speaker-chip" data-speaker-label={s.label}>
                  <strong>{s.displayName}</strong>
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

          {/* Timestamped Transcript */}
          <section className="meeting-panel">
            <div className="line wrap">
              <h2>
                <FileText size={15} />
                带时间戳逐字稿（{segments.length}）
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
            )}

            <div className="transcript-list">
              {filteredSegments.map((seg) => {
                const isEditing = editingSegId === seg.id
                const isHighlighted = highlightedSegIds.has(seg.id)
                return (
                  <article
                    key={seg.id}
                    id={'seg-' + seg.id}
                    data-segment-id={seg.id}
                    className={'segment-row ' + (isHighlighted ? 'is-highlighted' : '')}
                  >
                    <div className="segment-head">
                      <div className="segment-meta">
                        <button
                          type="button"
                          className="ts-btn"
                          title={activeAudio ? '跳转到原音频该时间点' : '发言时间戳'}
                          onClick={() => {
                            setHighlightedSegIds(new Set([seg.id]))
                            seekAudio(seg.startMs)
                          }}
                        >
                          {formatTimestampMs(seg.startMs)}
                        </button>
                        <span className="segment-speaker">{seg.speakerName}</span>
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
                            content={formatTimestampMs(seg.startMs) + ' · ' + seg.speakerName + ' — ' + seg.text}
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
                          rows={2}
                          aria-label="编辑发言文本"
                          value={editingSegText}
                          onChange={(e) => setEditingSegText(e.target.value)}
                        />
                        <div className="row">
                          <button type="button" className="primary" onClick={() => saveSegmentEdit(seg)}>
                            <Check size={14} /> 保存校对
                          </button>
                          <button type="button" className="outline" onClick={() => setEditingSegId(null)}>
                            <X size={14} /> 取消
                          </button>
                        </div>
                      </div>
                    ) : (
                      <p className="segment-text">{seg.text}</p>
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

        {/* Right column: 4-Part Structured AI Summary & Proposal Handoff */}
        <div className="meeting-col">
          <section className="meeting-panel">
            <div className="line wrap">
              <h2>
                <Sparkles size={15} />
                会后结构化总结
              </h2>
              {!meeting.deletedAt && (
                <button
                  type="button"
                  className="primary"
                  disabled={summarizing || segments.length === 0}
                  onClick={runSummary}
                >
                  {summarizing ? <Busy /> : <Sparkles size={14} />}
                  {summary ? '重新生成总结' : 'AI 生成总结'}
                </button>
              )}
            </div>

            {!summary ? (
              <div className="details">
                <p className="meta">
                  点击「AI 生成总结」后，系统会基于当前带时间戳的逐字稿严格拆分四类内容：
                </p>
                <ul className="summary-points">
                  <li>
                    <strong>明确决定</strong>：双方已拍板的结论，不会把随口一提的构想算作决定。
                  </li>
                  <li>
                    <strong>拟议行动</strong>
                    ：明确的待办、项目、学习计划或人脉事项，支持一键加入待审批清单，不会自动写入正式数据。
                  </li>
                  <li>
                    <strong>讨论要点</strong>：仅讨论但未定案的观点与备选方案。
                  </li>
                  <li>
                    <strong>待确认</strong>：仍需会后核实或拍板的开放问题。
                  </li>
                </ul>
              </div>
            ) : (
              <>
                <p className="summary-overview">{summary.overview}</p>
                {!meeting.deletedAt && (
                  <NoteClip
                    folder="会议"
                    title={meeting.title}
                    route={'meetings/' + meeting.id}
                    label="纪要存为笔记"
                    content={() => {
                      const lines = ['# ' + meeting.title, summary.overview]
                      for (const [field, label] of [
                        ['decisions', '明确决定'],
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

                {/* 2. Action Items -> One-click Proposal Queue */}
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
                        onClick={() => enqueueItems(unqueuedActionIds)}
                      >
                        {enqueueing === 'batch' ? <Busy /> : <Plus size={14} />}
                        全部加入待审批（{unqueuedActionIds.length}）
                      </button>
                    )}
                  </div>
                  {summary.actionItems?.length ? (
                    summary.actionItems.map((item) => {
                      const prop = item.proposalId ? proposalById.get(item.proposalId) : null
                      return (
                        <div key={item.id} className="summary-item action" data-action-id={item.id}>
                          <div className="line">
                            <span className="meeting-pill action">{labels[item.kind] || item.kind}</span>
                            {item.ownerSpeaker && <span className="meta">提及：{item.ownerSpeaker}</span>}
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
                                className="outline"
                                onClick={() => go('chat/' + item.proposalId)}
                              >
                                {prop ? labels[prop.status] || prop.status : '已加入待审批'} · 前往审批{' '}
                                <ArrowUpRight size={14} />
                              </button>
                            ) : (
                              !meeting.deletedAt && (
                                <button
                                  type="button"
                                  className="primary"
                                  disabled={!!enqueueing}
                                  onClick={() => enqueueItems([item.id])}
                                >
                                  {enqueueing === item.id ? <Busy /> : <Plus size={14} />}
                                  一键加入待审批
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

                {/* 3. Discussions (NOT decisions!) */}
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

                {/* 4. Open Questions */}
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
          </section>
        </div>
      </div>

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
  )
}

export function MeetingsPage({ id, segmentId }) {
  const { data, refresh, toast } = useStack()
  const [tab, setTab] = useState('active')
  const [query, setQuery] = useState('')
  const [startMode, setStartMode] = useState(null)
  const [purgeTarget, setPurgeTarget] = useState(null)

  if (id) {
    return <MeetingStudio id={id} focusSegmentId={segmentId || null} />
  }

  const all = data.meetings || []
  const activeMeetings = all.filter((m) => !m.deletedAt)
  const trashedMeetings = all.filter((m) => m.deletedAt)
  const source = tab === 'trash' ? trashedMeetings : activeMeetings
  const q = query.trim().toLowerCase()
  const list = q
    ? source.filter(
        (m) =>
          m.title.toLowerCase().includes(q) ||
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
          <div className="meta">录音或导入会议，查看双语转写、摘要和待确认事项。</div>
        </div>
        <div className="row wrap">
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

        <div className="searchbox">
          <Search size={16} />
          <input
            aria-label="搜索会议"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索会议主题、备注或总结摘要…"
          />
        </div>

        <div className="meeting-list">
          {list.map((m) => {
            const decisionCount = m.summary?.decisions?.length || 0
            const actionCount = m.summary?.actionItems?.length || 0
            const questionCount = m.summary?.openQuestions?.length || 0
            return (
              <article
                key={m.id}
                className={'meeting-card ' + (m.status === 'recording' ? 'is-recording' : '')}
              >
                <button type="button" className="meeting-card-open" onClick={() => go('meetings/' + m.id)}>
                  <div className="line">
                    <h3>{m.title}</h3>
                    <span className={'meeting-pill ' + (m.status === 'recording' ? 'recording' : '')}>
                      {m.status === 'recording' && <span className="rec-dot" />}
                      {MEETING_STATUS_LABELS[m.status] || m.status}
                    </span>
                  </div>
                  <div className="meta">
                    {formatDate(m.startedAt, true)} · {MEETING_LANGUAGE_LABELS[m.language] || m.language} ·{' '}
                    时长 {formatDuration(m.durationSeconds)} · {m.audioCount} 份录音 · {m.speakerCount}{' '}
                    位说话人 · {m.segmentCount} 条发言
                  </div>
                  {m.summary?.overview && <p className="summary-item-detail">{m.summary.overview}</p>}
                  <div className="meeting-pills">
                    {m.taskTitle && <span className="meeting-pill">待办 · {m.taskTitle}</span>}
                    {decisionCount > 0 && <span className="meeting-pill decision">决定 {decisionCount}</span>}
                    {actionCount > 0 && <span className="meeting-pill action">拟议行动 {actionCount}</span>}
                    {questionCount > 0 && (
                      <span className="meeting-pill question">待确认 {questionCount}</span>
                    )}
                    {!m.summary && <span className="meeting-pill">尚未生成总结</span>}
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
