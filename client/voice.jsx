import './material/library.css'
import { focusLocksWorkspace } from '../shared/focus-clock.mjs'
import { VoiceFramePicker, withVoiceFrame, useCallView } from './voice-frame'
import { MediaDock } from './media-dock'
import { inMacApp, useDesktopWarning } from './desktop'
import { TTSPlayer } from './voice-player.mjs'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Phone,
  PhoneOff,
  ImagePlus,
  Video,
  Mic,
  MicOff,
  Volume2,
  VolumeX,
  SlidersHorizontal,
  Send,
  Check,
  X,
  Plus,
  MessageSquare,
  Sparkles,
  ShieldCheck,
  AlertTriangle,
} from 'lucide-react'
import { useStack, api, go, labels, formatDate } from './common'
import { Modal } from './page-shell'
import { NoteProposalPreview } from './note-proposal'
import { ModelButton } from './model-button'
import { useRecordingSilence } from './sounds.mjs'
import {
  DEFAULT_VOICE_CONFIG,
  canVoiceConfirmProposals,
  generateVoiceCode,
  matchVoiceDecision,
  resemblesVoiceDecision,
  describeVoiceDecisions,
  normalizeVoiceTranscript,
  splitSpeechSentences,
} from '../shared/voice.mjs'
import { acquireAudioSession } from './meeting-capture.mjs'
import { ListeningTurn, VOICE_SCENES, speechOutput, speechInput } from './voice-session.mjs'
import { shouldInterrupt, voiceDirective, joinPcm, turnSilence } from '../shared/voice-activity.mjs'
import { InputDevice, SpeechStatus, LevelMeter, CallDuration, TranslationLanguage } from './speech-tools'
import { transcribeSamples } from './local-speech.mjs'
import { MicrophoneCheck } from './microphone-check'
import './voice.css'

const STATE_LABELS = {
  idle: '点击下方按钮开始实时语音对话',
  listening: '正在聆听…说完稍作停顿将自动发送',
  transcribing: '本机离线语音识别中…',
  thinking: 'AI 正在思考并核对你的本机数据…',
  speaking: '正在语音播报（点声波球或按空格可随时打断）',
  awaiting_approval: '请核对提案后点击批准或拒绝',
}

const vocabularyKey = 'soulstack.voice.vocabulary'
function savedVocabulary() {
  try { return localStorage.getItem(vocabularyKey)?.slice(0, 480) || '' } catch { return '' }
}

function VoiceSettingsModal({
  config,
  voices,
  permission,
  onSave,
  onRequestPermission,
  onClose,
  speech,
  setSpeech,
  device,
  onDevice,
  onVocabulary,
  active,
}) {
  const { toast } = useStack()
  const formId = React.useId()
  const [form, setForm] = useState(config)
  const [input, setInput] = useState(device)
  const [terms,setTerms] = useState(savedVocabulary)
  const [playing, setPlaying] = useState(false)
  const preview = useRef(null)
  useEffect(() => () => preview.current?.stop(), [])
  async function audition() {
    if (playing) {
      preview.current?.stop()
      setPlaying(false)
      return
    }
    const player = (preview.current = new TTSPlayer(inMacApp))
    setPlaying(true)
    try {
      await player.speak(
        form.language === 'en-US' ? 'Hello. How can I help you today?' : '你好，今天有什么想聊的吗？',
        { engine: form.ttsEngine, voice: form.ttsVoice, rate: form.ttsRate, language: form.language, voices },
      )
    } finally {
      setPlaying(false)
    }
  }
  const [saving, setSaving] = useState(false)
  const [reqBusy, setReqBusy] = useState(false)

  async function submit(e) {
    e.preventDefault()
    setSaving(true)
    try {
      await onSave({
        version: form.version,
        sttEngine: form.sttEngine,
        ttsEngine: form.ttsEngine,
        language: form.language,
        mode: form.mode,
        silenceMs: Number(form.silenceMs),
        ttsVoice: form.ttsVoice,
        ttsRate: Number(form.ttsRate),
        bargeIn: Boolean(form.bargeIn),
        voiceApproveLowRisk: Boolean(form.voiceApproveLowRisk),
      })
      onDevice(input)
      onVocabulary(terms)
      onClose()
    } catch (error) {
      if (error.updatedConfig) setForm(error.updatedConfig)
      toast(error.message || '语音设置保存失败，请重试。')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title="语音设置"
      subtitle="选择麦克风、说话方式和音色，也可以设置语音审批。"
      headerActions={
        <button type="submit" form={formId} className="primary" disabled={saving}>
          {saving ? '保存中…' : '保存语音设置'}
        </button>
      }
      card={false}
      onClose={onClose}
    >
      <div className="sp-two-col">
        <div className="soul-page-card">
          <form id={formId} className="voice-settings-form" onSubmit={submit}>
            <div className="voice-grid-2">
              <label>
                语音识别引擎（STT）
                <select
                  value={form.sttEngine}
                  onChange={(e) => setForm({ ...form, sttEngine: e.target.value })}
                >
                  <option value="local" disabled={!speech?.ready}>
                    本机智能识别 · 多语种
                  </option>
                  <option value="browser">浏览器识别 · 可能联网</option>
                  <option value="macos">macOS 本机离线识别（Apple Speech）</option>
                </select>
              </label>
              <label>
                对话语言
                <select
                  value={form.language}
                  onChange={(e) => setForm({ ...form, language: e.target.value })}
                >
                  <option value="zh-CN">中文（普通话）</option>
                  <option value="en-US">English (US)</option>
                </select>
              </label>
            </div>

            <div className="voice-grid-2">
              <label>
                通话交互模式
                <select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}>
                  <option value="handsfree">自由通话（停顿自动发送）</option>
                  <option value="ptt">按住说话（按住按钮或 Space）</option>
                </select>
              </label>
              <label>
                停顿基准 · {(form.silenceMs / 1000).toFixed(1)} 秒
                <input
                  type="range"
                  min="600"
                  max="4000"
                  step="100"
                  value={form.silenceMs}
                  onChange={(e) => setForm({ ...form, silenceMs: Number(e.target.value) })}
                />
              </label>
            </div>

            <div className="voice-grid-2">
              <label>
                语音播报引擎（TTS）
                <select
                  value={form.ttsEngine}
                  onChange={(e) => setForm({ ...form, ttsEngine: e.target.value })}
                >
                  <option value="macos">macOS 原生音色（支持外放回声抑制）</option>
                  <option value="browser">浏览器内置合成（零往返）</option>
                  <option value="off">仅文字显示（关闭播报）</option>
                </select>
              </label>
              <label>
                macOS 播报音色
                <select
                  value={form.ttsVoice}
                  disabled={form.ttsEngine !== 'macos'}
                  onChange={(e) => setForm({ ...form, ttsVoice: e.target.value })}
                >
                  {voices.length ? (
                    voices.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.label}
                      </option>
                    ))
                  ) : (
                    <option value="Tingting">Tingting · 中文（普通话）</option>
                  )}
                </select>
              </label>
            </div>

            <label>
              播报语速：{form.ttsRate} WPM
              <input
                type="range"
                min="120"
                max="300"
                step="5"
                value={form.ttsRate}
                onChange={(e) => setForm({ ...form, ttsRate: Number(e.target.value) })}
              />
            </label>

            <div className="voice-device-control">
              <InputDevice value={input} onChange={setInput} />
              <button
                type="button"
                className="outline"
                disabled={active || form.ttsEngine === 'off'}
                title={active ? '挂断后可试听' : ''}
                onClick={audition}
              >
                <Volume2 size={14} />
                {playing ? '停止试听' : '试听音色'}
              </button>
            </div>
            {form.sttEngine === 'local' && speech?.precision && (
              <label>
                识别热词
                <textarea rows={2} maxLength={480} placeholder="例如 SoulStack、王梓涵、北辰计划" value={terms} onChange={e=>setTerms(e.target.value)}/>
                <small className="meta">填写人名或项目名，用顿号或换行分隔。最多 24 个，仅保存在这台设备，试麦时可直接验证。</small>
              </label>
            )}
            {!active && <MicrophoneCheck device={input} ready={speech?.ready} terms={terms} disabled={playing} />}
            <label className="voice-check">
              <input
                type="checkbox"
                checked={form.bargeIn}
                onChange={(e) => setForm({ ...form, bargeIn: e.target.checked })}
              />
              <span>
                <strong>说话时打断 AI</strong>
                <small>
                  自由通话开启本机智能识别后，会先核对插话内容。其他识别方式搭配 macOS
                  播报时按音量判断。也可按空格直接打断。
                </small>
              </span>
            </label>

            <label className="voice-check">
              <input
                type="checkbox"
                checked={form.voiceApproveLowRisk}
                onChange={(e) => setForm({ ...form, voiceApproveLowRisk: e.target.checked })}
              />
              <span>
                <strong>允许语音确认码快捷批准单条低风险提案</strong>
                <small>
                  仅限独立待办、项目或里程碑的新建和完成。重复项、系列和附件需手动核对。请看屏幕并说出两位确认码，系统不会朗读确认码。
                </small>
              </span>
            </label>

            {form.sttEngine === 'macos' && (
              <div className="voice-perm-box">
                <div>
                  <strong>macOS 本机离线语音识别权限</strong>
                  <p className="meta">{permission?.detail || '检测中…'}</p>
                </div>
                <button
                  type="button"
                  className="outline"
                  disabled={reqBusy}
                  onClick={async () => {
                    setReqBusy(true)
                    try {
                      await onRequestPermission(form.language)
                    } catch (error) {
                      toast(error.message || '检查语音权限失败，请重试。')
                    } finally {
                      setReqBusy(false)
                    }
                  }}
                >
                  {reqBusy ? '请求中…' : '检查 / 授权'}
                </button>
              </div>
            )}
          </form>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="soul-page-card">
            <SpeechStatus
              speech={speech}
              onChange={(s) => {
                setSpeech(s)
                if (s.ready) setForm((f) => ({ ...f, sttEngine: 'local' }))
              }}
            />
            <div className="sp-section-head">
              <h3>通话与隐私</h3>
            </div>
            <div className="sp-info-list">
              <div className="sp-info-row">
                <div>
                  <strong>确认码只在屏幕上显示</strong>
                  <div className="meta">语音播报不会读出确认码，降低回声造成的误操作风险。</div>
                </div>
              </div>
              <div className="sp-info-row">
                <div>
                  <strong>高危操作强制手动点击</strong>
                  <div className="meta">
                    删除、取消、修改、人脉隐私或批量多提案永远只能手动核对审批，无法通过语音放行。
                  </div>
                </div>
              </div>
              <div className="sp-info-row">
                <div>
                  <strong>严格专注自动挂断</strong>
                  <div className="meta">严格专注会自动挂断通话。宽松模式可继续通话。</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  )
}

export function VoicePage({ id: initialThreadId, mini, dismissMini, minimize }) {
  const { data, override, setOverride, refresh, toast, open, decide, decideBatch, deciding, lookup } =
    useStack()
  const [config, setConfig] = useState(DEFAULT_VOICE_CONFIG)
  const [voices, setVoices] = useState([])
  const [permission, setPermission] = useState(null)
  const [showSettings, setShowSettings] = useState(false)
  const [speech, setSpeech] = useState(null)
  const vocabulary = useRef(null)
  if (vocabulary.current === null) vocabulary.current = savedVocabulary()
  useEffect(() => {
    const sync = (event) => setSpeech(event.detail)
    window.addEventListener('soul-speech-update',sync)
    return () => window.removeEventListener('soul-speech-update',sync)
  },[])
  const [scene, setScene] = useState('chat')
  const [target, setTarget] = useState('英语')
  const [subtitles, setSubtitles] = useState(true)
  const [practiceTurns, setPracticeTurns] = useState([])
  const [device, setDevice] = useState('')
  const [capturing, setCapturing] = useState(false)
  const releaseCall = useRef(null)
  const session = useRef(new ListeningTurn())
  const playback = useRef({ text: '', chunk: '', index: 0, paused: false })
  const followOn = useRef('')
  const sessionOptions = useRef({})
  sessionOptions.current = { scene, target, practiceTurns, speech, voices, device }

  const [threadId, setThreadId] = useState(initialThreadId || null)
  const [callActive, setCallActive] = useState(false)
  useDesktopWarning(() => (callActive ? '实时语音通话将结束。' : ''))
  useRecordingSilence(callActive)
  const [callState, setCallState] = useState('idle') // idle | listening | transcribing | thinking | speaking | awaiting_approval
  const [muted, setMuted] = useState(false)
  const [liveTranscript, setLiveTranscript] = useState('')
  const [assistantSpeech, setAssistantSpeech] = useState('')
  const [volume, setVolume] = useState(0)
  const [statusNote, setStatusNote] = useState('')
  const [manualText, setManualText] = useState('')
  const [numberReview, setNumberReview] = useState(null)
  const view = useCallView(setStatusNote)
  const frameRef = useRef(null)
  const resumeMic = useRef(false)
  const [frame, setFrame] = useState(null)
  const [choosing, setChoosing] = useState(false)
  function attachFrame(value) {
    frameRef.current = value
    setFrame(value)
  }
  function chooseFrame(mode) {
    resumeMic.current = callActiveRef.current && !mutedRef.current
    if (resumeMic.current) void toggleMute()
    setChoosing(mode === 'live' ? 'live' : 'still')
  }
  function closePicker() {
    setChoosing(false)
    if (resumeMic.current && callActiveRef.current && mutedRef.current) void toggleMute()
    resumeMic.current = false
  }
  const [confirmCode, setConfirmCode] = useState(null)
  const [pttHolding, setPttHolding] = useState(false)

  // Mutable refs for strict epoch/state-machine safety across async boundaries
  const epochRef = useRef(0)
  const callActiveRef = useRef(false)
  const callStateRef = useRef('idle')
  const configRef = useRef(config)
  const modelRef = useRef(null)
  modelRef.current = { override, defaults: data.defaults }
  const threadIdRef = useRef(threadId)
  const mutedRef = useRef(false)
  const confirmCodeRef = useRef(null)
  const confirmProposalRef = useRef(null)
  const ttsRef = useRef(null)
  if (!ttsRef.current) ttsRef.current = new TTSPlayer(inMacApp)
  useEffect(() => {
    // WebKit fills the local voice list asynchronously after its first query.
    if (inMacApp) window.speechSynthesis?.getVoices?.()
  }, [])
  const recRef = useRef(null)
  const recStateRef = useRef('stopped') // stopped | starting | running | stopping
  const networkFailuresRef = useRef(0)
  const mediaStreamRef = useRef(null)
  const mediaGeneration = useRef(0)
  const recognitionRestart = useRef(null)
  const transcriptAbort = useRef(null)
  const held = useRef(false)
  const recordingSamples = useRef(0)
  const audioCtxRef = useRef(null)
  const analyserRef = useRef(null)
  const workletNodeRef = useRef(null)
  const rafRef = useRef(null)
  const silenceTimerRef = useRef(null)
  const chatAbortRef = useRef(null)
  const pcmChunksRef = useRef([])
  const vadSpeechActiveRef = useRef(false)
  const noiseFloorRef = useRef(0.015)
  const speakStartedMsRef = useRef(0)
  const bargeSpeechStartMsRef = useRef(0)
  const cooldownUntilMsRef = useRef(0)
  const interimTextRef = useRef('')
  const finalTextRef = useRef('')

  configRef.current = config
  threadIdRef.current = threadId
  mutedRef.current = muted
  callStateRef.current = callState

  function selectVoiceThread(id) {
    teardownCall()
    setThreadId(id)
    threadIdRef.current = id
    setStatusNote('')
    setLiveTranscript('')
    setAssistantSpeech('')
    setManualText('')
    setPracticeTurns([])
    playback.current = { text: '', chunk: '', index: 0, paused: false }
    finalTextRef.current = interimTextRef.current = ''
  }

  useEffect(() => {
    if (initialThreadId && initialThreadId !== threadIdRef.current) selectVoiceThread(initialThreadId)
  }, [initialThreadId])

  async function loadVoiceConfig(signal) {
    const res = await api('voice/config', undefined, { signal })
    if (signal?.aborted) return
    if (res.voices) setVoices(res.voices)
    if (res.speech) setSpeech(res.speech)
    if (res.permission) setPermission(res.permission)
    if (res.config?.version >= (configRef.current.version || 0)) applyVoiceConfig(res.config)
    return res.config
  }

  useEffect(() => {
    const controller = new AbortController()
    loadVoiceConfig(controller.signal).catch((error) => {
      if (!controller.signal.aborted) toast(error.message || '语音设置读取失败，请重试。')
    })
    return () => controller.abort()
  }, [])

  const threadTurns = useMemo(() => {
    if (!threadId) return []
    return (data.conversations || []).filter((c) => c.threadId === threadId)
  }, [data.conversations, threadId])

  const visibleTurns = scene === 'chat' ? threadTurns : practiceTurns
  const latestTurn = scene === 'chat' ? threadTurns.at(-1) || null : null
  const latestProposals = useMemo(() => {
    if (!latestTurn) return []
    return (data.proposals || []).filter((p) => p.conversationId === latestTurn.id)
  }, [data.proposals, latestTurn])

  const pendingProposals = useMemo(
    () => latestProposals.filter((p) => p.status === 'pending' || p.status === 'waiting'),
    [latestProposals],
  )

  const recordingMeetings = useMemo(
    () => (data.meetings || []).filter((m) => !m.deletedAt && m.status === 'recording').length,
    [data.meetings],
  )

  const voiceEligibility = useMemo(() => canVoiceConfirmProposals(pendingProposals), [pendingProposals])

  function clearVoiceCode() {
    setConfirmCode(null)
    confirmCodeRef.current = null
    confirmProposalRef.current = null
  }

  useEffect(() => {
    if (!confirmCode) return
    if (!config.voiceApproveLowRisk || confirmProposalRef.current?.id !== voiceEligibility.proposal?.id) {
      clearVoiceCode()
      stopRecognition()
      if (!pendingProposals.length && callActiveRef.current) beginListening()
    }
  }, [confirmCode, config.voiceApproveLowRisk, voiceEligibility, pendingProposals.length])

  const focusLocked = focusLocksWorkspace(data.focus?.active)
  useEffect(() => {
    if (focusLocked && callActiveRef.current) {
      teardownCall('严格专注已开启，已自动挂断语音通话并释放麦克风。')
    }
  }, [focusLocked])

  // Release mic, audio context, SpeechRecognition, and TTS on unmount or pagehide!
  useEffect(() => {
    const onHide = () => teardownCall()
    window.addEventListener('pagehide', onHide)
    return () => {
      window.removeEventListener('pagehide', onHide)
      teardownCall()
    }
  }, [])

  function stopRecognition() {
    clearTimeout(recognitionRestart.current)
    clearTimeout(silenceTimerRef.current)
    silenceTimerRef.current = null
    const rec = recRef.current
    if (rec) {
      recStateRef.current = 'stopping'
      try {
        rec.onstart = null
        rec.onresult = null
        rec.onerror = null
        rec.onend = null
        rec.abort()
      } catch {}
      recRef.current = null
    }
    recStateRef.current = 'stopped'
  }

  function releaseMedia() {
    mediaGeneration.current++
    session.current.reset()
    setCapturing(false)
    followOn.current = ''
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    if (workletNodeRef.current) {
      try {
        workletNodeRef.current.port.onmessage = null
        workletNodeRef.current.disconnect()
      } catch {}
      workletNodeRef.current = null
    }
    if (audioCtxRef.current) {
      try {
        audioCtxRef.current.close()
      } catch {}
      audioCtxRef.current = null
    }
    analyserRef.current = null
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        try {
          track.stop()
        } catch {}
      }
      mediaStreamRef.current = null
    }
    pcmChunksRef.current = []
    recordingSamples.current = 0
    vadSpeechActiveRef.current = false
    setVolume(0)
  }

  function teardownCall(notice = '') {
    epochRef.current++
    callActiveRef.current = false
    attachFrame(null)
    view.stop()
    setNumberReview(null)
    setChoosing(false)
    resumeMic.current = false
    setCallActive(false)
    mutedRef.current = false
    setMuted(false)
    setCallState('idle')
    callStateRef.current = 'idle'
    setConfirmCode(null)
    confirmCodeRef.current = null
    confirmProposalRef.current = null
    held.current = false
    setPttHolding(false)
    networkFailuresRef.current = 0
    transcriptAbort.current?.abort()
    transcriptAbort.current = null
    try {
      chatAbortRef.current?.abort()
    } catch {}
    chatAbortRef.current = null
    ttsRef.current.stop()
    stopRecognition()
    releaseMedia()
    releaseCall.current?.()
    releaseCall.current = null
    if (notice) setStatusNote(notice)
  }

  async function ensureVoiceThread() {
    if (threadIdRef.current) return threadIdRef.current
    const myEpoch = epochRef.current
    const now = new Date()
    const pad = (n) => String(n).padStart(2, '0')
    const title = `语音通话 · ${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}:${pad(now.getMinutes())}`
    const provider = (modelRef.current.override || modelRef.current.defaults)?.provider
    const created = await api('threads', { title, provider })
    if (myEpoch !== epochRef.current) return
    setThreadId(created.id)
    threadIdRef.current = created.id
    // The thread ID is sufficient to send. A workspace refresh may be
    // slower than the entire first utterance, especially during import.
    void refresh()
    return created.id
  }

  function interruptSpeechAndListen() {
    if (!callActiveRef.current) return
    epochRef.current++
    ttsRef.current.stop()
    playback.current.paused = true
    session.current.reset()
    setStatusNote('已打断播报，说“继续”可接着听。')
    beginListening()
  }

  async function setupAudioCapture(sttEngine) {
    if (!callActiveRef.current || mutedRef.current || !navigator.mediaDevices?.getUserMedia) return false
    if (mediaStreamRef.current?.active && (sttEngine === 'browser' || workletNodeRef.current)) return true
    if (mediaStreamRef.current) releaseMedia()
    const request = ++mediaGeneration.current
    const obsolete = () => request !== mediaGeneration.current || !callActiveRef.current || mutedRef.current
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          ...(sessionOptions.current.device && { deviceId: { exact: sessionOptions.current.device } }),
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      })
      if (obsolete()) {
        for (const track of stream.getTracks()) track.stop()
        return false
      }
      mediaStreamRef.current = stream
      setCapturing(true)
      for (const track of stream.getAudioTracks?.() || [])
        track.addEventListener?.(
          'ended',
          () => {
            if (obsolete()) return
            releaseMedia()
            stopRecognition()
            setStatusNote('麦克风连接已中断，请检查输入设备后重新连接。')
          },
          { once: true },
        )
      const AudioCtx = window.AudioContext || window.webkitAudioContext
      if (!AudioCtx && sttEngine !== 'browser') {
        releaseMedia()
        setStatusNote('当前浏览器不支持本机音频采集，请使用文字口述或更换浏览器。')
        return false
      }
      if (!AudioCtx) return true
      const ctx = new AudioCtx()
      audioCtxRef.current = ctx
      const source = ctx.createMediaStreamSource(stream)
      const analyser = ctx.createAnalyser()
      analyser.fftSize = 512
      source.connect(analyser)
      analyserRef.current = analyser

      if (sttEngine !== 'browser') {
        // Permissions have already been granted. An unavailable audio render
        // graph must not leave a live microphone waiting forever on resume.
        let deadline
        try {
          await Promise.race([
            (async () => {
              await ctx.resume()
              if (!obsolete()) await ctx.audioWorklet.addModule('/pcm-worklet.js')
            })(),
            new Promise((_, reject) => {
              deadline = setTimeout(() => reject(new Error('capture timeout')), 5000)
            }),
          ])
          if (obsolete()) return false
          const node = new AudioWorkletNode(ctx, 'soulstack-pcm', { numberOfOutputs: 0 })
          node.port.onmessage = (e) => {
            if (!obsolete()) handlePcmFrame(e.data)
          }
          source.connect(node)
          workletNodeRef.current = node
        } catch {
          if (obsolete()) return false
          releaseMedia()
          setStatusNote('音频设备未能启动，已释放麦克风。请重新连接或更换输入设备。')
          return false
        } finally {
          clearTimeout(deadline)
        }
      }

      if (obsolete()) return false
      const dataArr = new Uint8Array(analyser.fftSize)
      const loop = () => {
        if (obsolete() || analyserRef.current !== analyser) return
        analyserRef.current.getByteTimeDomainData(dataArr)
        let sum = 0
        for (let i = 0; i < dataArr.length; i++) {
          const v = (dataArr[i] - 128) / 128
          sum += v * v
        }
        const rms = Math.sqrt(sum / dataArr.length)
        setVolume(mutedRef.current ? 0 : Math.min(1, rms * 6))

        // Adaptive noise floor calibration during quiet listening
        if (callStateRef.current === 'listening' && !vadSpeechActiveRef.current && rms < 0.05) {
          noiseFloorRef.current = noiseFloorRef.current * 0.96 + rms * 0.04
        }

        // Barge-in detection during macOS <audio> TTS playback ONLY (never during browser speechSynthesis)
        if (
          callStateRef.current === 'speaking' &&
          !mutedRef.current &&
          configRef.current.bargeIn &&
          configRef.current.sttEngine !== 'local' &&
          configRef.current.mode !== 'ptt' &&
          configRef.current.ttsEngine === 'macos'
        ) {
          const nowMs = Date.now()
          if (nowMs - speakStartedMsRef.current > 400) {
            const thresh = Math.max(0.085, noiseFloorRef.current * 3.8)
            if (rms > thresh) {
              if (!bargeSpeechStartMsRef.current) bargeSpeechStartMsRef.current = nowMs
              else if (nowMs - bargeSpeechStartMsRef.current > 380) {
                bargeSpeechStartMsRef.current = 0
                interruptSpeechAndListen()
              }
            } else {
              bargeSpeechStartMsRef.current = 0
            }
          }
        }
        rafRef.current = requestAnimationFrame(loop)
      }
      rafRef.current = requestAnimationFrame(loop)
      return true
    } catch (error) {
      if (obsolete()) return false
      releaseMedia()
      setStatusNote(
        error.name === 'NotAllowedError'
          ? '请在系统设置允许使用麦克风。也可以在下方输入文字。'
          : ['OverconstrainedError', 'NotFoundError'].includes(error.name)
            ? '找不到所选麦克风，请在语音设置切换输入设备。'
            : '暂时无法使用麦克风。请检查设备是否可用，或在下方输入文字。',
      )
      return false
    }
  }

  function handlePcmFrame(packet) {
    const { pcm } = packet
    const { sttEngine, mode, silenceMs, bargeIn } = configRef.current
    const language = speechInput(configRef.current, sessionOptions.current)
    if (!callActiveRef.current || mutedRef.current || sttEngine === 'browser' || !pcm) return
    const state = callStateRef.current
    const speaking = state === 'speaking'
    const thinking = state === 'thinking'
    const local = sttEngine === 'local'
    if (
      !['listening'].includes(state) &&
      !(state === 'awaiting_approval' && confirmCodeRef.current) &&
      !(local && mode === 'handsfree' && (thinking || (speaking && bargeIn)))
    )
      return
    if (mode === 'ptt') {
      if (!held.current || !vadSpeechActiveRef.current) return
      pcmChunksRef.current.push(pcm)
      recordingSamples.current += pcm.length
      if (recordingSamples.current >= 16000 * 59) {
        setStatusNote('已到单次说话时长上限，正在识别。')
        endPttPress()
      } else if (local && recordingSamples.current % 16000 < pcm.length) {
        const turn = session.current
        void turn.probe(
          { samples: joinPcm(pcmChunksRef.current, 16000 * 9), generation: turn.gate.generation },
          { language, onCaption: setLiveTranscript },
        )
      }
      return
    }
    if (Date.now() < cooldownUntilMsRef.current && !session.current.gate.active) return
    const frame = session.current.feed(packet, {
      silence: silenceMs,
      adaptive: local,
      preview: local,
      language,
      interrupt: speaking,
      echo: () => playback.current.chunk,
      onCaption: setLiveTranscript,
      onInterrupt: () => {
        if (callStateRef.current !== 'speaking') return
        epochRef.current++
        ttsRef.current.stop()
        playback.current.paused = true
        setCallState('listening')
        callStateRef.current = 'listening'
        setStatusNote('已停下，继续听你说。')
      },
    })
    if (!frame) return
    if (frame.event === 'start') {
      vadSpeechActiveRef.current = true
      if (!speaking) setLiveTranscript('正在听…')
    }
    if (frame.event === 'empty') {
      vadSpeechActiveRef.current = false
      setLiveTranscript('')
    }
    if (frame.event !== 'final') return
    vadSpeechActiveRef.current = false
    if (frame.expired) setStatusNote('正在识别这一段长发言。')
    void flushPcmAndTranscribe(frame.samples, frame.interrupt)
  }

  async function flushPcmAndTranscribe(samples = joinPcm(pcmChunksRef.current), interrupt = false) {
    recordingSamples.current = 0
    pcmChunksRef.current = []
    const current = session.current
    const myEpoch = epochRef.current
    const { sttEngine: engine } = configRef.current
    const language = speechInput(configRef.current, sessionOptions.current)
    const thinking = callStateRef.current === 'thinking'
    current.gate.reset()
    if (samples.length < 2400) {
      current.finishing = false
      setLiveTranscript('')
      return
    }
    if (!interrupt && !thinking) {
      setCallState('transcribing')
      callStateRef.current = 'transcribing'
    }
    const controller = (transcriptAbort.current = new AbortController())
    try {
      const { text: value, alternativeText, recognition } = await transcribeSamples(samples, {
        terms: sessionOptions.current.speech?.precision ? vocabulary.current : '',
        engine,
        language,
        signal: controller.signal,
        details: true,
      })
      if (
        myEpoch !== epochRef.current ||
        controller.signal.aborted ||
        !callActiveRef.current ||
        mutedRef.current
      )
        return
      if (recognition?.fallback) setStatusNote('高精度识别暂不可用，这句话使用了本机快速识别。')
      const text = normalizeVoiceTranscript(value)
      if (interrupt && !shouldInterrupt(text, playback.current.chunk)) return
      if (!text) {
        setLiveTranscript('')
        if (callStateRef.current === 'transcribing') resumeAfterEmpty()
        return
      }
      if (alternativeText && !confirmCodeRef.current && sessionOptions.current.scene === 'chat') {
        // Pause before this utterance can become a command or a queued follow-up.
        if (callStateRef.current === 'speaking') {
          epochRef.current++
          ttsRef.current.stop()
          playback.current.paused = true
          callStateRef.current = 'listening'
          setCallState('listening')
        }
        if (!mutedRef.current) await toggleMute()
        setNumberReview([text, normalizeVoiceTranscript(alternativeText)])
        setStatusNote('数字有两种听法，这句尚未发送。')
        return
      }
      if (callStateRef.current === 'thinking') {
        followOn.current = (followOn.current + ' ' + text).trim()
        setLiveTranscript(followOn.current)
        setStatusNote('已听到补充，等上一轮返回后接着处理。')
        return
      }
      if (callStateRef.current === 'speaking') {
        epochRef.current++
        ttsRef.current.stop()
        playback.current.paused = true
      }
      if (callStateRef.current === 'awaiting_approval' && !confirmCodeRef.current) {
        setManualText(text)
        setStatusNote('补充的话已留在输入框，请先核对提案。')
        return
      }
      setLiveTranscript(text)
      current.finishing = false
      if (transcriptAbort.current === controller) transcriptAbort.current = null
      await handleUtterance(text, epochRef.current)
    } catch (error) {
      if (controller.signal.aborted || myEpoch !== epochRef.current) return
      setStatusNote(error.message)
      if (callActiveRef.current && callStateRef.current === 'transcribing') resumeAfterEmpty()
    } finally {
      if (transcriptAbort.current === controller) {
        current.finishing = false
        transcriptAbort.current = null
      }
    }
  }

  function resumeAfterEmpty() {
    if (confirmCodeRef.current) {
      setCallState('awaiting_approval')
      callStateRef.current = 'awaiting_approval'
      if (configRef.current.sttEngine === 'browser') startBrowserRecognition()
    } else if (callActiveRef.current) {
      beginListening()
    } else {
      setCallState('idle')
      callStateRef.current = 'idle'
    }
  }

  function fallbackToLocal() {
    stopRecognition()
    const engine = sessionOptions.current.speech?.ready ? 'local' : 'macos'
    configRef.current = { ...configRef.current, sttEngine: engine }
    setConfig(configRef.current)
    setStatusNote('浏览器识别已断开，已切换至本机识别。')
    void setupAudioCapture(engine)
  }

  function startBrowserRecognition() {
    if (!callActiveRef.current || mutedRef.current || configRef.current.sttEngine !== 'browser') return
    if (configRef.current.mode === 'ptt' && !held.current) return
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition
    if (!SR) {
      fallbackToLocal()
      return
    }
    if (recStateRef.current === 'running' || recStateRef.current === 'starting') return
    stopRecognition()
    const myEpoch = epochRef.current
    const rec = new SR()
    rec.lang = configRef.current.language || 'zh-CN'
    rec.continuous = true
    rec.interimResults = true
    interimTextRef.current = ''
    finalTextRef.current = ''
    recRef.current = rec
    recStateRef.current = 'starting'

    const commit = () => {
      if (myEpoch !== epochRef.current || recRef.current !== rec || mutedRef.current) return
      clearTimeout(silenceTimerRef.current)
      silenceTimerRef.current = null
      const combined = normalizeVoiceTranscript((finalTextRef.current + ' ' + interimTextRef.current).trim())
      finalTextRef.current = ''
      interimTextRef.current = ''
      stopRecognition()
      if (!combined) {
        if (callActiveRef.current && myEpoch === epochRef.current) resumeAfterEmpty()
        return
      }
      setLiveTranscript(combined)
      handleUtterance(combined, myEpoch)
    }

    rec.onstart = () => {
      if (myEpoch !== epochRef.current) {
        stopRecognition()
        return
      }
      recStateRef.current = 'running'
    }

    rec.onresult = (event) => {
      if (myEpoch !== epochRef.current || mutedRef.current) return
      if (Date.now() < cooldownUntilMsRef.current) return
      networkFailuresRef.current = 0
      let fin = ''
      let intr = ''
      for (let i = 0; i < event.results.length; i++) {
        const seg = event.results[i][0]?.transcript || ''
        if (event.results[i].isFinal) fin += seg
        else intr += seg
      }
      finalTextRef.current = fin
      interimTextRef.current = intr
      const preview = normalizeVoiceTranscript((fin + ' ' + intr).trim())
      setLiveTranscript(preview)

      if (configRef.current.mode === 'handsfree' && preview) {
        clearTimeout(silenceTimerRef.current)
        silenceTimerRef.current = setTimeout(
          commit,
          turnSilence(finalTextRef.current + interimTextRef.current, configRef.current.silenceMs),
        )
      }
    }

    rec.onerror = (event) => {
      if (myEpoch !== epochRef.current) return
      const err = event.error
      if (configRef.current.mode === 'ptt' && !held.current && callStateRef.current === 'transcribing') {
        commit()
        return
      }
      if (err === 'no-speech' || err === 'aborted') return
      if (err === 'not-allowed' || err === 'audio-capture' || err === 'language-not-supported') {
        stopRecognition()
        releaseMedia()
        setStatusNote('语音识别无法启动，请检查权限和语言设置。当前仍可用文字输入。')
        return
      }
      if (err === 'network' || err === 'service-not-allowed') {
        networkFailuresRef.current++
        if (networkFailuresRef.current >= 2) {
          fallbackToLocal()
          return
        }
      }
      setStatusNote(`语音识别提示：${err}（可改用下方口述输入框或切换本机离线引擎）`)
    }

    rec.onend = () => {
      if (recRef.current !== rec) return
      recStateRef.current = 'stopped'
      if (configRef.current.mode === 'ptt' && !held.current) {
        commit()
        return
      }
      if (
        myEpoch === epochRef.current &&
        callActiveRef.current &&
        (callStateRef.current === 'listening' ||
          (callStateRef.current === 'awaiting_approval' && confirmCodeRef.current)) &&
        configRef.current.sttEngine === 'browser' &&
        configRef.current.mode === 'handsfree'
      ) {
        const pendingText = normalizeVoiceTranscript(
          (finalTextRef.current + ' ' + interimTextRef.current).trim(),
        )
        if (pendingText) {
          commit()
        } else {
          recRef.current = null
          recognitionRestart.current = setTimeout(
            () => {
              if (
                myEpoch === epochRef.current &&
                (callStateRef.current === 'listening' ||
                  (callStateRef.current === 'awaiting_approval' && confirmCodeRef.current))
              )
                startBrowserRecognition()
            },
            networkFailuresRef.current ? 800 : 250,
          )
        }
      }
    }

    try {
      rec.start()
    } catch {
      stopRecognition()
      setStatusNote('语音识别启动失败，请检查麦克风权限或切换本机离线识别。')
    }
  }

  async function beginListening() {
    if (!callActiveRef.current) return
    setConfirmCode(null)
    confirmCodeRef.current = null
    confirmProposalRef.current = null
    setLiveTranscript('')
    const myEpoch = epochRef.current
    await setupAudioCapture(configRef.current.sttEngine)
    if (!callActiveRef.current || myEpoch !== epochRef.current) return
    if (configRef.current.sttEngine === 'browser' && configRef.current.mode === 'handsfree') {
      startBrowserRecognition()
    }
    setCallState('listening')
    callStateRef.current = 'listening'
  }

  async function startCall() {
    if (focusLocked) {
      toast('专注锁屏期间无法开启实时语音通话。')
      return
    }
    if (callActiveRef.current) return
    const myEpoch = ++epochRef.current
    callActiveRef.current = true
    setCallActive(true)
    setStatusNote('')
    try {
      const release = await acquireAudioSession()
      if (myEpoch !== epochRef.current) {
        release()
        return
      }
      releaseCall.current = release
      if (!configRef.current.version) await loadVoiceConfig()
      if (myEpoch !== epochRef.current) return
      if (configRef.current.sttEngine === 'local') {
        api('speech', { op: 'warm', language: speechInput(configRef.current, sessionOptions.current) }).catch(
          (error) => {
            if (myEpoch === epochRef.current) setStatusNote(error.message)
          },
        )
      }
      // Open the microphone before any thread write. Only a real outgoing
      // message creates a chat, so a cancelled call leaves no empty thread.
    } catch (error) {
      if (myEpoch === epochRef.current) teardownCall(error.message || '无法建立语音对话。')
      return
    }
    if (myEpoch !== epochRef.current || !callActiveRef.current) return
    if (configRef.current.mode === 'handsfree') {
      await beginListening()
    } else {
      setCallState('listening')
      callStateRef.current = 'listening'
      await setupAudioCapture(configRef.current.sttEngine)
    }
  }

  async function speakAndTransition(
    summaryText,
    { hasPending, pendingList, myEpoch, direction, target = sessionOptions.current.target },
  ) {
    if (myEpoch !== epochRef.current) return
    stopRecognition()
    const next = followOn.current
    followOn.current = ''
    if (next && !hasPending && callActiveRef.current) {
      setLiveTranscript(next)
      setStatusNote('')
      return handleUtterance(next, myEpoch)
    }
    if (next) setManualText(next)
    setAssistantSpeech(summaryText)

    const spokenText = hasPending ? `${summaryText}。已在屏幕列出待审批提案，请核对后确认。` : summaryText

    playback.current = { text: spokenText, chunk: '', index: 0, paused: false, direction, target }
    if (configRef.current.ttsEngine !== 'off') {
      setCallState('speaking')
      callStateRef.current = 'speaking'
      speakStartedMsRef.current = Date.now()
      bargeSpeechStartMsRef.current = 0
      const res = await ttsRef.current.speak(spokenText, {
        ...speechOutput(
          configRef.current,
          sessionOptions.current.scene,
          target,
          direction,
          sessionOptions.current.voices,
        ),
        voices: sessionOptions.current.voices,
        onStartChunk: (chunk, index) => {
          playback.current.chunk = chunk
          playback.current.index = index
        },
      })
      if (res?.interrupted || myEpoch !== epochRef.current) return
    }

    if (myEpoch !== epochRef.current) return
    if (hasPending) {
      setCallState('awaiting_approval')
      callStateRef.current = 'awaiting_approval'
      const elig = canVoiceConfirmProposals(pendingList)
      if (configRef.current.voiceApproveLowRisk && elig.eligible && pendingList.length === 1) {
        const code = generateVoiceCode()
        setConfirmCode(code)
        confirmCodeRef.current = code
        confirmProposalRef.current = elig.proposal
        // 600ms acoustic echo cooldown before listening for visual confirmation code
        cooldownUntilMsRef.current = Date.now() + 600
        if (
          callActiveRef.current &&
          configRef.current.sttEngine === 'browser' &&
          configRef.current.mode === 'handsfree'
        ) {
          recognitionRestart.current = setTimeout(() => {
            if (myEpoch === epochRef.current && callStateRef.current === 'awaiting_approval') {
              startBrowserRecognition()
            }
          }, 650)
        }
      } else {
        setConfirmCode(null)
        confirmCodeRef.current = null
        confirmProposalRef.current = null
      }
      return
    }

    if (callActiveRef.current && configRef.current.mode === 'handsfree') {
      cooldownUntilMsRef.current = Date.now() + (configRef.current.sttEngine === 'local' ? 60 : 300)
      beginListening()
    } else if (callActiveRef.current) {
      setCallState('listening')
      callStateRef.current = 'listening'
    } else {
      setCallState('idle')
      callStateRef.current = 'idle'
    }
  }

  function replay({ text: last, direction, target } = playback.current) {
    if (!last || ['thinking', 'transcribing'].includes(callStateRef.current)) return
    const myEpoch = ++epochRef.current
    const text = splitSpeechSentences(last).join(' ')
    ttsRef.current.stop()
    session.current.reset()
    void speakAndTransition(text, { hasPending: false, pendingList: [], myEpoch, direction, target })
  }

  async function handleUtterance(rawText, myEpoch) {
    const text = normalizeVoiceTranscript(rawText)
    if (!text) return

    // Native transcription and push-to-talk change the recording state. The target
    // remains the same until cancelled, decided or replaced by a later turn.
    if (myEpoch !== epochRef.current) return
    if (confirmCodeRef.current && confirmProposalRef.current) {
      const verdict = matchVoiceDecision(text, confirmCodeRef.current)
      if (verdict) {
        await handleSingleDecision(confirmProposalRef.current, verdict, true)
        return
      }
      if (resemblesVoiceDecision(text)) {
        setStatusNote('确认码未匹配，请核对屏幕上的数字后重试。')
        resumeAfterEmpty()
        return
      }
    }

    const { scene: role, target, practiceTurns } = sessionOptions.current
    const command = voiceDirective(text)
    if (command && callActiveRef.current && !confirmCodeRef.current) {
      if (command === 'hold') {
        ttsRef.current.stop()
        playback.current.paused = true
        setStatusNote('已暂停播报。你可以继续提问，或说“继续”。')
        return beginListening()
      }
      if (command === 'faster' || command === 'slower') {
        const rate = Math.max(
          120,
          Math.min(300, configRef.current.ttsRate + (command === 'faster' ? 20 : -20)),
        )
        configRef.current = { ...configRef.current, ttsRate: rate }
        setConfig(configRef.current)
        setStatusNote('本次通话语速已调整为 ' + rate + ' 字/分钟。')
        if (!playback.current.paused) return beginListening()
      }
      if (playback.current.text && (command !== 'continue' || playback.current.paused)) {
        const lines = splitSpeechSentences(playback.current.text)
        const content = lines.slice(command === 'repeat' ? 0 : playback.current.index).join(' ')
        return speakAndTransition(content, {
          hasPending: false,
          pendingList: [],
          myEpoch,
          direction: playback.current.direction,
          target: playback.current.target,
        })
      }
    }

    stopRecognition()
    clearVoiceCode()
    setCallState('thinking')
    callStateRef.current = 'thinking'

    try {
      if (role !== 'chat') {
        const controller = (chatAbortRef.current = new AbortController())
        const selected = modelRef.current.override
        const result = await api(
          'voice/assist',
          {
            role,
            target,
            text,
            selection: selected ?? undefined,
            turns: practiceTurns
              .slice(-8)
              .map((t) => ({ input: t.text.slice(0, 2000), reply: t.summary.slice(0, 2000) })),
          },
          { signal: controller.signal },
        )
        if (controller.signal.aborted || myEpoch !== epochRef.current) return
        chatAbortRef.current = null
        if (selected) setOverride((current) => (current === selected ? null : current))
        const next = [
          ...practiceTurns,
          {
            id: crypto.randomUUID(),
            text,
            summary: result.text,
            direction: result.direction,
            target,
            createdAt: new Date().toISOString(),
            channel: 'voice',
          },
        ]
        sessionOptions.current.practiceTurns = next
        setPracticeTurns(next)
        return await speakAndTransition(result.text, {
          hasPending: false,
          pendingList: [],
          myEpoch,
          direction: result.direction,
          target,
        })
      }
      const selected = modelRef.current.override
      const tid = await ensureVoiceThread()
      if (myEpoch !== epochRef.current) return
      const ac = new AbortController()
      chatAbortRef.current = ac
      const message = withVoiceFrame(
        { text, threadId: tid, channel: 'voice', selection: selected ?? undefined },
        view.currentFrame() || frameRef.current,
      )
      attachFrame(null)
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { ...message.headers, 'X-Soul-Stack': 'local' },
        body: message.body,
        signal: ac.signal,
      })
      const turn = await res.json()
      if (chatAbortRef.current === ac) chatAbortRef.current = null
      if (res.ok && selected && turn.selection)
        setOverride((current) => (current === selected ? null : current))
      if (myEpoch !== epochRef.current) return
      if (!res.ok) throw new Error(turn.error || 'AI 响应失败，请重试。')
      const freshState = await refresh()
      if (myEpoch !== epochRef.current) return

      const turnProps = (freshState?.proposals || []).filter(
        (p) => p.conversationId === turn.id && (p.status === 'pending' || p.status === 'waiting'),
      )
      const summary = turn.summary || turn.error || '已收到你的消息。'
      await speakAndTransition(summary, {
        hasPending: turnProps.length > 0,
        pendingList: turnProps,
        myEpoch,
      })
    } catch (e) {
      if (e.name === 'AbortError' || myEpoch !== epochRef.current) return
      setStatusNote(e.message || '请求失败，请重试。')
      setAssistantSpeech(e.message || '抱歉，本轮未能完成。')
      if (callActiveRef.current) beginListening()
      else setCallState('idle')
    }
  }

  async function submitManual(e) {
    e.preventDefault()
    const clean = normalizeVoiceTranscript(manualText)
    if (!clean || callState === 'thinking' || callState === 'transcribing') return
    setNumberReview(null)
    setManualText('')
    setLiveTranscript(clean)
    epochRef.current++
    session.current.reset()
    ttsRef.current.stop()
    await handleUtterance(clean, epochRef.current)
  }

  function startPttPress() {
    if (!callActiveRef.current || configRef.current.mode !== 'ptt' || mutedRef.current || held.current) return
    if (!['listening', 'speaking', 'awaiting_approval'].includes(callStateRef.current)) return
    if (callStateRef.current === 'speaking') {
      epochRef.current++
      ttsRef.current.stop()
    }
    cooldownUntilMsRef.current = 0
    held.current = true
    setPttHolding(true)
    setCallState('listening')
    callStateRef.current = 'listening'
    setLiveTranscript('松开即可发送…')
    if (configRef.current.sttEngine !== 'browser') {
      pcmChunksRef.current = []
      recordingSamples.current = 0
      vadSpeechActiveRef.current = true
    } else {
      startBrowserRecognition()
    }
  }

  function endPttPress() {
    if (!held.current) return
    held.current = false
    setPttHolding(false)
    if (configRef.current.sttEngine !== 'browser') {
      vadSpeechActiveRef.current = false
      if (pcmChunksRef.current.length) void flushPcmAndTranscribe()
      else setLiveTranscript('')
      return
    }
    const rec = recRef.current
    if (!rec) {
      setLiveTranscript('')
      return
    }
    // stop() lets the recognizer finish its final result. abort() would discard it.
    setCallState('transcribing')
    callStateRef.current = 'transcribing'
    const finish = () => {
      if (recRef.current === rec && !held.current) rec.onend?.()
    }
    if (recStateRef.current === 'stopped') return finish()
    silenceTimerRef.current = setTimeout(finish, 1800)
    try {
      rec.stop()
    } catch {
      finish()
    }
  }

  function cancelPttPress() {
    if (!held.current) return
    held.current = false
    setPttHolding(false)
    session.current.reset()
    stopRecognition()
    vadSpeechActiveRef.current = false
    pcmChunksRef.current = []
    recordingSamples.current = 0
    finalTextRef.current = interimTextRef.current = ''
    setLiveTranscript('')
    resumeAfterEmpty()
  }

  // Spacebar shortcut for Barge-in or Push-to-Talk (when not typing in an input)
  useEffect(() => {
    if (mini || choosing) return
    const isInput = (el) =>
      el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))
    const onDown = (e) => {
      if (e.code !== 'Space' || e.repeat || isInput(document.activeElement) || focusLocked) return
      if (!callActiveRef.current) return
      e.preventDefault()
      if (configRef.current.mode === 'ptt') startPttPress()
      else if (callStateRef.current === 'speaking') interruptSpeechAndListen()
    }
    const onUp = (e) => {
      if (e.code !== 'Space') return
      if (held.current) {
        e.preventDefault()
        endPttPress()
      }
    }
    window.addEventListener('keydown', onDown)
    window.addEventListener('keyup', onUp)
    window.addEventListener('blur', cancelPttPress)
    return () => {
      window.removeEventListener('keydown', onDown)
      window.removeEventListener('keyup', onUp)
      window.removeEventListener('blur', cancelPttPress)
    }
  }, [pttHolding, focusLocked, mini, choosing])

  async function toggleMute() {
    const next = !mutedRef.current
    if (!next) setNumberReview(null)
    mutedRef.current = next
    setMuted(next)
    if (next) {
      view.stop('麦克风已静音，画面共享已停止。')
      stopRecognition()
      transcriptAbort.current?.abort()
      releaseMedia()
      held.current = false
      setPttHolding(false)
      finalTextRef.current = interimTextRef.current = ''
      if (callStateRef.current === 'transcribing') {
        transcriptAbort.current?.abort()
        epochRef.current++
        callStateRef.current = confirmCodeRef.current ? 'awaiting_approval' : 'listening'
        setCallState(callStateRef.current)
      }
      if (['listening', 'awaiting_approval'].includes(callStateRef.current)) setLiveTranscript('')
      return
    }
    await setupAudioCapture(configRef.current.sttEngine)
    if (
      callStateRef.current === 'listening' ||
      (callStateRef.current === 'awaiting_approval' && confirmCodeRef.current)
    )
      startBrowserRecognition()
  }

  function applyVoiceConfig(next) {
    const current = configRef.current
    configRef.current = next
    setConfig(next)
    if (!next.voiceApproveLowRisk && confirmCodeRef.current) {
      clearVoiceCode()
      stopRecognition()
    }
    if (!current.version || !callActiveRef.current) return
    if (!['sttEngine', 'language', 'mode'].some((key) => current[key] !== next[key])) return
    stopRecognition()
    releaseMedia()
    held.current = false
    setPttHolding(false)
    finalTextRef.current = interimTextRef.current = ''
    networkFailuresRef.current = 0
    if (callStateRef.current === 'transcribing') {
      transcriptAbort.current?.abort()
      epochRef.current++
      callStateRef.current = confirmCodeRef.current ? 'awaiting_approval' : 'listening'
      setCallState(callStateRef.current)
    }
    if (mutedRef.current) return
    if (callStateRef.current === 'listening') setLiveTranscript('')
    void setupAudioCapture(next.sttEngine).then(() => {
      if (
        callStateRef.current === 'listening' ||
        (callStateRef.current === 'awaiting_approval' && confirmCodeRef.current)
      )
        startBrowserRecognition()
    })
  }

  async function saveVoiceConfig(next) {
    try {
      const res = await api('voice/config', next)
      applyVoiceConfig(res.config)
      toast('语音设置已保存')
    } catch (error) {
      if (error.status === 409) error.updatedConfig = await loadVoiceConfig()
      throw error
    }
  }

  async function requestVoicePerm(lang) {
    const res = await api('voice/permission', { language: lang })
    setPermission(res)
    toast(res.detail || '已检查语音权限')
  }

  async function reportDecisions(results, myEpoch) {
    if (myEpoch !== epochRef.current) return
    const message = describeVoiceDecisions(results)
    if (!callActiveRef.current) {
      setAssistantSpeech(message)
      setCallState('idle')
      callStateRef.current = 'idle'
      return
    }
    await speakAndTransition(message, { hasPending: false, pendingList: [], myEpoch })
  }

  function startDecision() {
    const myEpoch = ++epochRef.current
    stopRecognition()
    ttsRef.current.stop()
    clearVoiceCode()
    setStatusNote('')
    setCallState('thinking')
    callStateRef.current = 'thinking'
    return myEpoch
  }

  async function handleBatchDecision(decision) {
    const ids = pendingProposals.filter((p) => p.status === 'pending').map((p) => p.id)
    if (!ids.length || deciding) return
    const myEpoch = startDecision()
    let results = []
    try {
      results = (await decideBatch(ids, decision)).results
    } catch (e) {
      toast(e.message)
    }
    await reportDecisions(results, myEpoch)
  }

  async function handleSingleDecision(proposal, verdict, voice = false) {
    if (deciding) return
    const myEpoch = startDecision()
    const result = await decide(proposal, verdict, { voice })
    await reportDecisions(result ? [result] : [], myEpoch)
  }

  function changeInput(input) {
    if (sessionOptions.current.device === input) return
    setDevice(input)
    sessionOptions.current.device = input
    if (callActiveRef.current && !mutedRef.current) {
      releaseMedia()
      stopRecognition()
      transcriptAbort.current?.abort()
      if (callStateRef.current === 'transcribing') {
        epochRef.current++
        callStateRef.current = confirmCodeRef.current ? 'awaiting_approval' : 'listening'
        setCallState(callStateRef.current)
      }
      void setupAudioCapture(configRef.current.sttEngine).then(() => {
        if (callStateRef.current === 'listening') startBrowserRecognition()
      })
    }
  }

  const orbScale = 1 + Math.min(0.28, volume * 0.35)
  const dock = mini && (
    <MediaDock
      title={
        numberReview
          ? '数字待确认'
          : muted
            ? '通话已静音'
            : pendingProposals.length
              ? '有提案待核对'
              : '语音通话中'
      }
      paused={muted}
      route={mini}
      caption={
        numberReview
          ? '麦克风已关闭，展开核对'
          : muted
            ? '麦克风已关闭'
            : callState === 'idle'
              ? '正在连接语音'
              : callState === 'listening' && !capturing
                ? '麦克风未连接，点击展开'
                : callState === 'speaking'
                  ? '正在播报，点击展开'
                  : callState === 'thinking'
                    ? '正在思考'
                    : callState === 'awaiting_approval'
                      ? '展开后确认'
                      : '正在听'
      }
    >
      <button type="button" className="outline" disabled={!!numberReview} onClick={toggleMute}>
        {muted ? '取消静音' : '静音'}
      </button>
      <button
        type="button"
        className="destruct"
        onClick={() => {
          teardownCall()
          dismissMini()
        }}
      >
        挂断
      </button>
    </MediaDock>
  )

  return (
    <>
      {dock}
      <div hidden={!!mini} className={'voice-page voice-studio' + (callActive ? ' in-call' : '')}>
        <div className="head glass-heading lens" data-lens="">
          <div>
            <h1>实时语音对话</h1>
            <p className="meta">可以新建通话，也可以接着已有对话聊。</p>
          </div>
          <div className="voice-top-actions">
            <select
              className="voice-thread-select"
              aria-label="选择语音对话线程"
              value={threadId || ''}
              onChange={(e) => selectVoiceThread(e.target.value || null)}
            >
              <option value="">新建语音通话线程</option>
              {(data.threads || []).slice(0, 20).map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
            <ModelButton />
            <button
              type="button"
              className="outline"
              onClick={async () => {
                try {
                  if (!configRef.current.version) await loadVoiceConfig()
                  setShowSettings(true)
                } catch (error) {
                  toast(error.message || '语音设置读取失败，请重试。')
                }
              }}
            >
              <SlidersHorizontal size={15} />
              语音设置
            </button>
          </div>
        </div>

        {recordingMeetings > 0 && (
          <div className="warning">
            <AlertTriangle size={15} /> 当前有未结束的会议。正在录音时需先停止并保存，才能开始通话。
          </div>
        )}

        <div className="voice-layout">
          <section className="voice-stage" data-lens="">
            <div className="voice-scene-line">
              <div role="group" aria-label="通话场景" className="voice-scenes">
                {VOICE_SCENES.map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    aria-pressed={scene === key}
                    disabled={callActive || callState !== 'idle'}
                    onClick={() => {
                      if (key === scene) return
                      setScene(key)
                      selectVoiceThread(null)
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {['interpret', 'practice'].includes(scene) && (
                <TranslationLanguage value={target} onChange={setTarget} disabled={callActive} />
              )}
            </div>
            <p className="meta voice-scene-tip">
              {VOICE_SCENES.find(([key]) => key === scene)[2]}
              {scene !== 'chat' && ' 当前 Agent 只处理文字，记录仅在本页保留。'}
              {['interpret', 'practice'].includes(scene) &&
                config.sttEngine !== 'local' &&
                ' 建议切换到本机智能识别，当前引擎只听取设置中的语言。'}
            </p>
            <div className="voice-meta-strip">
              <span className="voice-chip">
                {config.sttEngine === 'local'
                  ? '本机智能识别' + (speech?.precision ? ' · Qwen3-ASR' : ' · SenseVoice')
                  : config.sttEngine === 'macos'
                    ? 'macOS 离线'
                    : '浏览器识别'}
              </span>
              <span className="voice-chip">
                播报：
                {config.ttsEngine === 'macos'
                  ? `macOS · ${config.ttsVoice}`
                  : config.ttsEngine === 'browser'
                    ? '浏览器合成'
                    : '静音'}
              </span>
              <span className="voice-chip">{config.mode === 'handsfree' ? '自由通话' : '按住说话'}</span>
              <CallDuration active={callActive} />
              {threadId && scene === 'chat' && (
                <button type="button" className="link" onClick={() => go('chat/' + threadId)}>
                  <MessageSquare size={13} /> 在对话页查看完整记录
                </button>
              )}
            </div>

            {view.indicator}
            <div className="voice-orb-area">
              <button
                type="button"
                className={'voice-orb state-' + callState}
                style={{ transform: callState === 'listening' ? `scale(${orbScale})` : undefined }}
                aria-label={
                  callState === 'speaking' ? '点击打断播报' : callActive ? '语音状态球' : '开始实时语音对话'
                }
                onClick={() => {
                  if (!callActive) startCall()
                  else if (callState === 'speaking') interruptSpeechAndListen()
                }}
              >
                <span className="voice-orb-ring" />
                {callState === 'thinking' || callState === 'transcribing' ? (
                  <Sparkles size={34} />
                ) : callState === 'speaking' ? (
                  <Volume2 size={34} />
                ) : callActive ? (
                  <Mic size={34} />
                ) : (
                  <Phone size={34} />
                )}
              </button>

              {callActive && <LevelMeter level={muted || !capturing ? 0 : volume} />}
              <div className="voice-state-text" aria-live="polite">
                <strong>
                  {muted
                    ? '已关闭麦克风'
                    : callActive && callState === 'idle'
                      ? '正在连接语音，请在系统提示时允许使用麦克风'
                      : callActive && !capturing && callState === 'listening'
                        ? '麦克风未连接'
                        : callState === 'listening' && config.mode === 'ptt'
                          ? '按住空格说话，松开发送'
                          : STATE_LABELS[callState]}
                </strong>
                {callActive && !muted && !capturing && callState === 'listening' && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      setStatusNote('')
                      callStateRef.current = 'idle'
                      setCallState('idle')
                      void beginListening()
                    }}
                  >
                    重新连接
                  </button>
                )}
                {statusNote && <p className="meta">{statusNote}</p>}
                {callState === 'speaking' &&
                  config.ttsEngine === 'browser' &&
                  (config.sttEngine !== 'local' || !config.bargeIn || config.mode !== 'handsfree') && (
                    <p className="meta">浏览器播报时请点击声波球或按空格键打断。</p>
                  )}
              </div>
            </div>

            <div className="voice-captions" aria-live="polite">
              {subtitles && (
                <>
                  {liveTranscript && (
                    <div className="voice-caption user">
                      <span>你说</span>
                      <p>{liveTranscript}</p>
                    </div>
                  )}
                  {assistantSpeech && (
                    <div className="voice-caption ai">
                      <span>Soul Stack</span>
                      <p>{assistantSpeech}</p>
                    </div>
                  )}
                </>
              )}
            </div>

            <div className="voice-controls">
              <button
                type="button"
                className="outline"
                onClick={() => setSubtitles((v) => !v)}
                aria-pressed={subtitles}
              >
                {subtitles ? '关闭字幕' : '显示字幕'}
              </button>
              {assistantSpeech &&
                callState !== 'speaking' &&
                !pendingProposals.length &&
                config.ttsEngine !== 'off' && (
                  <button
                    type="button"
                    className="outline"
                    disabled={['thinking', 'transcribing'].includes(callState)}
                    onClick={() => replay()}
                  >
                    <Volume2 size={15} />
                    重播
                  </button>
                )}
              {!callActive ? (
                <button type="button" className="primary voice-call-btn" onClick={startCall}>
                  <Phone size={18} />
                  开始语音通话
                </button>
              ) : (
                <>
                  {config.mode === 'ptt' && (
                    <button
                      type="button"
                      className={'primary voice-ptt-btn ' + (pttHolding ? 'holding' : '')}
                      onPointerDown={(event) => {
                        if (!event.isPrimary || event.button !== 0 || held.current) return
                        // Captions can move the button while the pointer is still down.
                        event.currentTarget.setPointerCapture(event.pointerId)
                        startPttPress()
                      }}
                      onPointerUp={(event) => {
                        if (event.isPrimary && event.currentTarget.hasPointerCapture(event.pointerId))
                          endPttPress()
                      }}
                      onPointerCancel={(event) => {
                        if (event.isPrimary) cancelPttPress()
                      }}
                      onLostPointerCapture={(event) => {
                        if (event.isPrimary) cancelPttPress()
                      }}
                    >
                      <Mic size={17} />
                      {pttHolding ? '松开发送…' : '按住说话 (Space)'}
                    </button>
                  )}
                  <button type="button" className="outline" disabled={!!numberReview} onClick={toggleMute}>
                    {muted ? <MicOff size={16} /> : <Mic size={16} />}
                    {muted ? '已静音' : '静音'}
                  </button>
                  {callState === 'speaking' && (
                    <button type="button" className="outline" onClick={interruptSpeechAndListen}>
                      <VolumeX size={16} />
                      打断播报
                    </button>
                  )}
                  {scene === 'chat' && !view.active && !frame && !pendingProposals.length && (
                    <button
                      className="outline"
                      type="button"
                      disabled={callState !== 'listening' || muted || pttHolding}
                      onClick={() => chooseFrame('live')}
                    >
                      <Video size={16} />
                      视频通话
                    </button>
                  )}
                  {minimize && config.mode === 'handsfree' && !view.active && !frame && !numberReview && (
                    <button type="button" className="outline" onClick={minimize} title="收起后保持通话">
                      收起通话
                    </button>
                  )}
                  <button
                    type="button"
                    className="destruct voice-hangup-btn"
                    onClick={() => teardownCall('已挂断语音通话。')}
                  >
                    <PhoneOff size={17} />
                    挂断
                  </button>
                </>
              )}
            </div>

            {choosing === 'live' &&
              view.chooser({
                onClose: () => {
                  view.stop()
                  closePicker()
                },
                onConfirm: closePicker,
              })}
            {choosing === 'still' && (
              <VoiceFramePicker
                initial={frame}
                onSelect={(value) => {
                  attachFrame(value)
                  closePicker()
                }}
                onClose={closePicker}
              />
            )}
            {numberReview && (
              <div className="voice-number-check" role="group" aria-label="核对数字">
                <div className="line">
                  <strong>选一句放入输入框，再确认发送</strong>
                  <button
                    className="link"
                    type="button"
                    onClick={() => {
                      setNumberReview(null)
                      setStatusNote('')
                      void toggleMute()
                    }}
                  >
                    忽略并继续听
                  </button>
                </div>
                {numberReview.map((value, i) => (
                  <button
                    type="button"
                    className="outline"
                    key={i}
                    onClick={() => {
                      setManualText((prev) => (prev + ' ' + value).trim())
                      setNumberReview(null)
                      setStatusNote('已放入输入框。发送后可点「已静音」恢复通话。')
                    }}
                  >
                    {value}
                  </button>
                ))}
              </div>
            )}
            <form className="voice-manual-bar" onSubmit={submitManual}>
              {scene === 'chat' && !view.active && !pendingProposals.length && (
                <div className="voice-frame-button">
                  <button
                    type="button"
                    className="outline"
                    aria-label="添加通话画面"
                    title={frame ? '这张图仅随下一轮发言发送' : '拍照、选取屏幕或上传图片'}
                    onClick={() => chooseFrame('still')}
                    disabled={pttHolding || !['listening', 'idle'].includes(callState)}
                  >
                    {frame ? <img alt="下一轮发送的图片" src={frame} /> : <ImagePlus size={17} />}
                  </button>
                  {frame && (
                    <button
                      type="button"
                      className="voice-frame-clear"
                      aria-label="移除通话画面"
                      onClick={() => attachFrame(null)}
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              )}
              <input
                type="text"
                aria-label="语音口述纠错或安静环境输入"
                placeholder={
                  view.active
                    ? '共享中，每轮随发言附一张图…'
                    : frame
                      ? '下一轮带图，直接说或输入问题…'
                      : '也可以打字，或在这里改正口述…'
                }
                value={manualText}
                onChange={(e) => setManualText(e.target.value)}
              />
              <button
                type="submit"
                className="primary"
                disabled={!manualText.trim() || callState === 'thinking' || callState === 'transcribing'}
              >
                <Send size={15} />
                发送
              </button>
            </form>
          </section>

          <aside className="voice-history-panel" data-lens="" aria-label="本次通话记录">
            {pendingProposals.length > 0 && (
              <div className="voice-approvals" aria-label="语音提案审批区">
                <div className="voice-approvals-head">
                  <strong>
                    <ShieldCheck size={16} /> 待你核对并审批（{pendingProposals.length} 项）
                  </strong>
                  {pendingProposals.length > 1 && (
                    <div className="row">
                      <button
                        type="button"
                        className="primary"
                        disabled={!!deciding}
                        onClick={() => handleBatchDecision('approve')}
                      >
                        全部批准
                      </button>
                      <button
                        type="button"
                        className="outline"
                        disabled={!!deciding}
                        onClick={() => handleBatchDecision('reject')}
                      >
                        全部拒绝
                      </button>
                    </div>
                  )}
                </div>

                {confirmCode && voiceEligibility.eligible && (
                  <div className="voice-code-banner">
                    <span>
                      核对无误可点击批准，或说出一次性确认码：<strong>「确认 {confirmCode}」</strong>
                      （或说「拒绝提案」）
                    </span>
                  </div>
                )}

                {pendingProposals.map((p) => (
                  <div key={p.id} className="voice-proposal-card">
                    <div className="voice-proposal-main">
                      <div className="voice-proposal-title">
                        <span className="voice-op-badge">
                          {labels[p.op] || p.op}
                          {labels[p.kind] || p.kind}
                        </span>
                        <strong>
                          {p.kind === 'note'
                            ? p.changes.path
                            : p.changes?.title || p.before?.title || lookup(p.targetId)?.title || '未命名'}
                        </strong>
                      </div>
                      {p.kind === 'note' && <NoteProposalPreview p={p} showPath={false} />}
                      <div className="meta">
                        依据原话：「{p.evidence}」{p.changes?.planDate && ` · 计划 ${p.changes.planDate}`}
                        {p.changes?.remindAt && ` · 提醒 ${p.changes.remindAt.replace('T', ' ')}`}
                      </div>
                    </div>
                    <div className="row">
                      <button
                        type="button"
                        className="primary"
                        disabled={!!deciding || p.status !== 'pending'}
                        onClick={() => handleSingleDecision(p, 'approve')}
                      >
                        <Check size={14} /> {p.guards?.duplicates?.length ? '仍要另建并批准' : '批准'}
                      </button>
                      <button
                        type="button"
                        className="outline"
                        disabled={!!deciding || p.status !== 'pending'}
                        onClick={() => handleSingleDecision(p, 'reject')}
                      >
                        <X size={14} /> 拒绝
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="voice-history-head">
              <h3>通话记录 · {visibleTurns.length}</h3>
              <button type="button" className="outline" onClick={() => selectVoiceThread(null)}>
                <Plus size={14} /> 新通话
              </button>
            </div>
            <div className="voice-history-list">
              {[...visibleTurns].reverse().map((turn) => {
                const props = (data.proposals || []).filter((p) => p.conversationId === turn.id)
                return (
                  <div key={turn.id} className="voice-turn-item">
                    <div className="meta">
                      {formatDate(turn.createdAt, true)}
                      {turn.channel === 'voice' && ' · 语音'}
                      {turn.attachments?.length > 0 && ' · 附件 ' + turn.attachments.length}
                    </div>
                    <div className="voice-turn-user">{turn.text}</div>
                    {turn.summary && <div className="voice-turn-ai">{turn.summary}</div>}
                    <div className="voice-turn-actions">
                      <button type="button" className="link" onClick={() => setManualText(turn.text)}>
                        改正后重发
                      </button>
                      {turn.summary && config.ttsEngine !== 'off' && !pendingProposals.length && (
                        <button
                          type="button"
                          className="link"
                          onClick={() => replay({ ...turn, text: turn.summary })}
                        >
                          朗读
                        </button>
                      )}
                    </div>
                    {props.length > 0 && (
                      <div className="voice-turn-props">
                        {props.map((p) => (
                          <button
                            key={p.id}
                            type="button"
                            className={'voice-mini-prop ' + p.status}
                            onClick={() => {
                              if (!p.receipt?.targetId) go('chat/' + turn.threadId)
                              else if (p.kind === 'note') go('notes/' + p.receipt.targetId)
                              else open(p.receipt.targetId)
                            }}
                          >
                            {labels[p.op]}
                            {labels[p.kind]} · {labels[p.status] || p.status}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                )
              })}
              {!visibleTurns.length && <p className="meta">每轮发言和回复会显示在这里。</p>}
            </div>
          </aside>
        </div>

        {showSettings && (
          <VoiceSettingsModal
            config={config}
            speech={speech}
            setSpeech={setSpeech}
            device={device}
            onDevice={changeInput}
            onVocabulary={terms=>{
              vocabulary.current = terms
              try {
                if (terms.trim()) localStorage.setItem(vocabularyKey,terms)
                else localStorage.removeItem(vocabularyKey)
              } catch { toast('热词仅对当前页面有效。') }
            }}
            active={callActive}
            voices={voices}
            permission={permission}
            onSave={saveVoiceConfig}
            onRequestPermission={requestVoicePerm}
            onClose={() => setShowSettings(false)}
          />
        )}
      </div>
    </>
  )
}
