import { useDesktopWarning } from './desktop'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import {
  Phone,
  PhoneOff,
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
  RefreshCw,
} from 'lucide-react'
import { useStack, api, go, labels, Busy, Modal, formatDate } from './common'
import { ModelButton } from './models'
import { useRecordingSilence } from './sounds.mjs'
import {
  DEFAULT_VOICE_CONFIG,
  canVoiceConfirmProposals,
  encodeWav16k,
  generateVoiceCode,
  matchVoiceDecision,
  resemblesVoiceDecision,
  describeVoiceDecisions,
  normalizeVoiceTranscript,
  splitSpeechSentences,
} from '../shared/voice.mjs'
import './voice.css'

const STATE_LABELS = {
  idle: '点击下方按钮开始实时语音对话',
  listening: '正在聆听…说完稍作停顿将自动发送',
  transcribing: '本机离线语音识别中…',
  thinking: 'AI 正在思考并核对你的本机数据…',
  speaking: '正在语音播报（点声波球或按空格可随时打断）',
  awaiting_approval: '请核对提案后点击批准或拒绝',
}

/**
 * Pipelined TTS player supporting macOS native M4A stream + browser speechSynthesis,
 * with strict epoch invalidation, AbortController cancellation, and Blob URL revocation.
 */
class TTSPlayer {
  constructor() {
    this.epoch = 0
    this.audio = null
    this.controllers = new Set()
    this.urls = new Set()
    this.finishClip = null
  }

  stop() {
    this.epoch++
    const finish = this.finishClip
    this.finishClip = null
    for (const ac of this.controllers) {
      try {
        ac.abort()
      } catch {}
    }
    this.controllers.clear()
    if (this.audio) {
      try {
        this.audio.pause()
        this.audio.removeAttribute('src')
        this.audio.load()
      } catch {}
      this.audio = null
    }
    finish?.(false)
    for (const url of this.urls) {
      try {
        URL.revokeObjectURL(url)
      } catch {}
    }
    this.urls.clear()
    try {
      window.speechSynthesis?.cancel()
    } catch {}
  }

  async speak(text, { engine = 'macos', voice = 'Tingting', rate = 195, language = 'zh-CN', onStartChunk = null } = {}) {
    this.stop()
    if (engine === 'off') return { interrupted: false }
    const sentences = splitSpeechSentences(text)
    if (!sentences.length) return { interrupted: false }
    const myEpoch = this.epoch

    if (engine === 'browser' || typeof window === 'undefined') {
      return this.speakBrowser(sentences, { rate, language, myEpoch, onStartChunk })
    }

    // Pipeline macOS M4A fetches: fetch next sentence while current sentence plays.
    const fetchChunk = (sentence) => {
      const ac = new AbortController()
      this.controllers.add(ac)
      return fetch('/api/voice/speak', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
        body: JSON.stringify({ text: sentence, voice, rate }),
        signal: AbortSignal.any([ac.signal, AbortSignal.timeout(30000)]),
      })
        .then(async (res) => {
          if (!res.ok) throw new Error('TTS failed')
          const blob = await res.blob()
          if (myEpoch !== this.epoch) return null
          const url = URL.createObjectURL(blob)
          this.urls.add(url)
          return url
        })
        .finally(() => this.controllers.delete(ac))
    }

    let nextPromise = fetchChunk(sentences[0])
    for (let i = 0; i < sentences.length; i++) {
      if (myEpoch !== this.epoch) return { interrupted: true }
      let url = null
      try {
        url = await nextPromise
      } catch {
        if (myEpoch !== this.epoch) return { interrupted: true }
        // Fallback smoothly to browser speechSynthesis for remaining sentences
        return this.speakBrowser(sentences.slice(i), { rate, language, myEpoch, onStartChunk })
      }
      if (myEpoch !== this.epoch) return { interrupted: true }
      if (!url) return this.speakBrowser(sentences.slice(i), { rate, language, myEpoch, onStartChunk })

      // Pre-fetch next chunk while current chunk plays
      if (i + 1 < sentences.length) {
        nextPromise = fetchChunk(sentences[i + 1]).catch(() => null)
      }

      onStartChunk?.(sentences[i], i)
      const finished = await new Promise((resolve) => {
        const audio = new Audio(url)
        this.audio = audio
        const done = (ok) => {
          clearTimeout(deadline)
          if (this.finishClip === done) this.finishClip = null
          audio.onended = audio.onerror = null
          if (this.audio === audio) this.audio = null
          try {
            URL.revokeObjectURL(url)
          } catch {}
          this.urls.delete(url)
          resolve(ok)
        }
        const deadline = setTimeout(() => {
          audio.pause()
          done(false)
        }, 90_000)
        this.finishClip = done
        audio.onended = () => done(true)
        audio.onerror = () => done(false)
        audio.play().catch(() => done(false))
      })
      if (myEpoch !== this.epoch) return { interrupted: true }
      if (!finished) {
        return this.speakBrowser(sentences.slice(i), { rate, language, myEpoch, onStartChunk })
      }
    }
    return { interrupted: myEpoch !== this.epoch }
  }

  async speakBrowser(sentences, { rate, language, myEpoch, onStartChunk }) {
    const synth = window.speechSynthesis
    if (!synth || typeof SpeechSynthesisUtterance === 'undefined') return { interrupted: false }
    const speed = Math.max(0.6, Math.min(1.8, (rate || 195) / 190))
    for (let i = 0; i < sentences.length; i++) {
      if (myEpoch !== this.epoch) return { interrupted: true }
      onStartChunk?.(sentences[i], i)
      await new Promise((resolve) => {
        const u = new SpeechSynthesisUtterance(sentences[i])
        u.lang = language || 'zh-CN'
        u.rate = speed
        const done = () => {
          clearTimeout(deadline)
          if (this.finishClip === done) this.finishClip = null
          u.onend = u.onerror = null
          resolve()
        }
        const deadline = setTimeout(() => { synth.cancel(); done() }, 90_000)
        this.finishClip = done
        u.onend = done
        u.onerror = done
        try {
          synth.speak(u)
        } catch {
          done()
        }
      })
      if (myEpoch !== this.epoch) return { interrupted: true }
    }
    return { interrupted: myEpoch !== this.epoch }
  }
}

function VoiceSettingsModal({ config, voices, permission, onSave, onRequestPermission, onClose }) {
  const { toast } = useStack()
  const [form, setForm] = useState(config)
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
      title="实时语音引擎与安全设置"
      subtitle="配置双引擎语音识别（STT）、原生音色合成（TTS）、打断策略与低风险确认码护栏"
      card={false}
      onClose={onClose}
    >
      <div className="sp-two-col">
        <div className="soul-page-card">
          <form className="voice-settings-form" onSubmit={submit}>
        <div className="voice-grid-2">
          <label>
            语音识别引擎（STT）
            <select value={form.sttEngine} onChange={(e) => setForm({ ...form, sttEngine: e.target.value })}>
              <option value="browser">浏览器实时流式识别（低延迟出字）</option>
              <option value="macos">macOS 本机离线识别（Apple Speech）</option>
            </select>
          </label>
          <label>
            对话语言
            <select value={form.language} onChange={(e) => setForm({ ...form, language: e.target.value })}>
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
            静音截断时长：{form.silenceMs} ms
            <input
              type="range"
              min="600"
              max="3000"
              step="100"
              value={form.silenceMs}
              onChange={(e) => setForm({ ...form, silenceMs: Number(e.target.value) })}
            />
          </label>
        </div>

        <div className="voice-grid-2">
          <label>
            语音播报引擎（TTS）
            <select value={form.ttsEngine} onChange={(e) => setForm({ ...form, ttsEngine: e.target.value })}>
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
            max="280"
            step="5"
            value={form.ttsRate}
            onChange={(e) => setForm({ ...form, ttsRate: Number(e.target.value) })}
          />
        </label>

        <label className="voice-check">
          <input
            type="checkbox"
            checked={form.bargeIn}
            onChange={(e) => setForm({ ...form, bargeIn: e.target.checked })}
          />
          <span>
            <strong>允许播报时开口自动打断（Barge-in）</strong>
            <small>
              仅在 macOS 音色播报时启用麦克风能量自动打断（含 400ms 回声收敛盲区）；任意模式均支持点声波球或按空格即时打断。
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

        <div className="actions">
          <button type="button" className="outline" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="primary" disabled={saving}>
            {saving ? '保存中…' : '保存语音设置'}
          </button>
        </div>
      </form>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="soul-page-card">
            <div className="sp-section-head">
              <h3>语音安全与防误触机制</h3>
            </div>
            <div className="sp-info-list">
              <div className="sp-info-row">
                <div>
                  <strong>物理防回声自批准</strong>
                  <div className="meta">低风险语音确认码仅在屏幕可视化显示，TTS 绝不朗读数字，避免扬声器外放触发自批准。</div>
                </div>
              </div>
              <div className="sp-info-row">
                <div>
                  <strong>高危操作强制手动点击</strong>
                  <div className="meta">删除、取消、修改、人脉隐私或批量多提案永远只能手动核对审批，无法通过语音放行。</div>
                </div>
              </div>
              <div className="sp-info-row">
                <div>
                  <strong>专注模式自动静音</strong>
                  <div className="meta">开启番茄专注计时后，通话自动挂断防止打断心流。</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  )
}

export function VoicePage({ id: initialThreadId }) {
  const { data, override, setOverride, refresh, toast, open, decide, decideBatch, deciding, lookup } = useStack()
  const [config, setConfig] = useState(DEFAULT_VOICE_CONFIG)
  const [voices, setVoices] = useState([])
  const [permission, setPermission] = useState(null)
  const [showSettings, setShowSettings] = useState(false)

  const [threadId, setThreadId] = useState(initialThreadId || null)
  const [callActive, setCallActive] = useState(false)
  useDesktopWarning(() => callActive ? '实时语音通话将结束。' : '')
  useRecordingSilence(callActive)
  const [callState, setCallState] = useState('idle') // idle | listening | transcribing | thinking | speaking | awaiting_approval
  const [muted, setMuted] = useState(false)
  const [liveTranscript, setLiveTranscript] = useState('')
  const [assistantSpeech, setAssistantSpeech] = useState('')
  const [volume, setVolume] = useState(0)
  const [statusNote, setStatusNote] = useState('')
  const [manualText, setManualText] = useState('')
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
  const ttsRef = useRef(new TTSPlayer())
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
  const vadLastSpeechMsRef = useRef(0)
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
    finalTextRef.current = interimTextRef.current = ''
  }

  useEffect(() => {
    if (initialThreadId && initialThreadId !== threadIdRef.current) selectVoiceThread(initialThreadId)
  }, [initialThreadId])

  async function loadVoiceConfig(signal) {
    const res = await api('voice/config', undefined, { signal })
    if (signal?.aborted) return
    if (res.voices) setVoices(res.voices)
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

  const latestTurn = threadTurns.at(-1) || null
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

  // Hard boundary: if Focus Lock activates, IMMEDIATELY stop voice call and release mic!
  useEffect(() => {
    if (data.focus?.active && callActiveRef.current) {
      teardownCall('专注模式已开启，已自动挂断语音通话并释放麦克风。')
    }
  }, [data.focus?.active])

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
    setCallActive(false)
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
    await refresh()
    return created.id
  }

  function interruptSpeechAndListen() {
    if (!callActiveRef.current) return
    epochRef.current++
    ttsRef.current.stop()
    setStatusNote('已打断播报，请继续说…')
    beginListening()
  }

  async function setupAudioCapture(sttEngine) {
    if (!callActiveRef.current || mutedRef.current || !navigator.mediaDevices?.getUserMedia) return false
    if (mediaStreamRef.current?.active && (sttEngine !== 'macos' || workletNodeRef.current)) return true
    if (mediaStreamRef.current) releaseMedia()
    const request = ++mediaGeneration.current
    const obsolete = () => request !== mediaGeneration.current || !callActiveRef.current || mutedRef.current
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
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
      const AudioCtx = window.AudioContext || window.webkitAudioContext
      if (!AudioCtx && sttEngine === 'macos') {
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

      if (sttEngine === 'macos') {
        try {
          await ctx.audioWorklet.addModule('/pcm-worklet.js')
          if (obsolete()) return false
          const node = new AudioWorkletNode(ctx, 'soulstack-pcm')
          node.port.onmessage = (e) => { if (!obsolete()) handlePcmFrame(e.data) }
          source.connect(node)
          workletNodeRef.current = node
        } catch {
          if (obsolete()) return false
          releaseMedia()
          setStatusNote('本机音频采集模块加载失败，请刷新页面或改用浏览器识别。')
          return false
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
    } catch {
      if (obsolete()) return false
      releaseMedia()
      setStatusNote('未获取到麦克风权限，仍可使用下方文字口述框继续通话体验。')
      return false
    }
  }

  function handlePcmFrame({ rms, pcm }) {
    if (!callActiveRef.current || mutedRef.current) return
    if (configRef.current.sttEngine !== 'macos') return
    const st = callStateRef.current
    if (st !== 'listening' && !(st === 'awaiting_approval' && confirmCodeRef.current)) return
    const nowMs = Date.now()
    if (nowMs < cooldownUntilMsRef.current) return

    if (pcm && vadSpeechActiveRef.current) {
      recordingSamples.current += pcm.length
      if (recordingSamples.current >= 16_000 * 60) {
        vadSpeechActiveRef.current = false
        held.current = false
        setPttHolding(false)
        setStatusNote('已达到单段语音 60 秒上限，正在识别这一段。')
        void flushPcmAndTranscribe()
        return
      }
    }
    if (configRef.current.mode === 'ptt') {
      if (pcm && vadSpeechActiveRef.current) pcmChunksRef.current.push(pcm)
      return
    }

    // Hands-free VAD for macOS offline engine
    const thresh = Math.max(0.025, noiseFloorRef.current * 2.5)
    if (rms > thresh) {
      if (!vadSpeechActiveRef.current) {
        vadSpeechActiveRef.current = true
        recordingSamples.current = 0
        pcmChunksRef.current = []
        setLiveTranscript('正在录下本轮语音…')
      }
      vadLastSpeechMsRef.current = nowMs
      if (pcm) pcmChunksRef.current.push(pcm)
    } else if (vadSpeechActiveRef.current) {
      if (pcm) pcmChunksRef.current.push(pcm)
      if (nowMs - vadLastSpeechMsRef.current >= configRef.current.silenceMs) {
        vadSpeechActiveRef.current = false
        flushPcmAndTranscribe()
      }
    }
  }

  async function flushPcmAndTranscribe() {
    const chunks = pcmChunksRef.current
    recordingSamples.current = 0
    pcmChunksRef.current = []
    if (!chunks.length) return
    const totalLen = chunks.reduce((acc, c) => acc + c.length, 0)
    if (totalLen < 2400) {
      // < 0.15s
      setLiveTranscript('')
      return
    }
    const merged = new Int16Array(totalLen)
    let off = 0
    for (const c of chunks) {
      merged.set(c, off)
      off += c.length
    }
    const wavBytes = encodeWav16k(merged)
    const myEpoch = epochRef.current
    setCallState('transcribing')
    callStateRef.current = 'transcribing'

    try {
      const form = new FormData()
      form.append('audio', new Blob([wavBytes], { type: 'audio/wav' }), 'utterance.wav')
      form.append('language', configRef.current.language)
      const controller = new AbortController()
      transcriptAbort.current = controller
      const res = await fetch('/api/voice/transcribe', {
        method: 'POST',
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(45_000)]),
        headers: { 'X-Soul-Stack': 'local' },
        body: form,
      })
      const dataRes = await res.json()
      if (myEpoch !== epochRef.current || controller.signal.aborted) return
      transcriptAbort.current = null
      if (!res.ok) throw new Error(dataRes.error || '本机语音识别失败。')
      const text = normalizeVoiceTranscript(dataRes.text || '')
      if (!text) {
        setLiveTranscript('')
        if (callActiveRef.current) resumeAfterEmpty()
        return
      }
      setLiveTranscript(text)
      await handleUtterance(text, myEpoch)
    } catch (e) {
      if (myEpoch !== epochRef.current) return
      setStatusNote(e.message)
      if (callActiveRef.current) resumeAfterEmpty()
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
    configRef.current = { ...configRef.current, sttEngine: 'macos' }
    setConfig(configRef.current)
    setStatusNote('浏览器在线语音识别不可用，已自动切换至 macOS 本机离线识别。')
    void setupAudioCapture('macos')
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
        silenceTimerRef.current = setTimeout(commit, configRef.current.silenceMs)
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
        (callStateRef.current === 'listening' || (callStateRef.current === 'awaiting_approval' && confirmCodeRef.current)) &&
        configRef.current.sttEngine === 'browser' &&
        configRef.current.mode === 'handsfree'
      ) {
        const pendingText = normalizeVoiceTranscript((finalTextRef.current + ' ' + interimTextRef.current).trim())
        if (pendingText) {
          commit()
        } else {
          recRef.current = null
          recognitionRestart.current = setTimeout(() => {
            if (myEpoch === epochRef.current && (callStateRef.current === 'listening' ||
              (callStateRef.current === 'awaiting_approval' && confirmCodeRef.current))) startBrowserRecognition()
          }, networkFailuresRef.current ? 800 : 250)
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
    if (data.focus?.active) {
      toast('专注锁屏期间无法开启实时语音通话。')
      return
    }
    if (callActiveRef.current) return
    const myEpoch = ++epochRef.current
    callActiveRef.current = true
    setCallActive(true)
    setStatusNote(recordingMeetings > 0 ? '提示：当前有会议正在录音，共享麦克风可能产生干扰。' : '')
    try {
      if (!configRef.current.version) await loadVoiceConfig()
      if (myEpoch !== epochRef.current) return
      await ensureVoiceThread()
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

  async function speakAndTransition(summaryText, { hasPending, pendingList, myEpoch }) {
    if (myEpoch !== epochRef.current) return
    stopRecognition()
    setAssistantSpeech(summaryText)

    const spokenText = hasPending
      ? `${summaryText}。已在屏幕列出待审批提案，请核对后确认。`
      : summaryText

    if (configRef.current.ttsEngine !== 'off') {
      setCallState('speaking')
      callStateRef.current = 'speaking'
      speakStartedMsRef.current = Date.now()
      bargeSpeechStartMsRef.current = 0
      const res = await ttsRef.current.speak(spokenText, {
        engine: configRef.current.ttsEngine,
        voice: configRef.current.ttsVoice,
        rate: configRef.current.ttsRate,
        language: configRef.current.language,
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
        if (callActiveRef.current && configRef.current.sttEngine === 'browser' && configRef.current.mode === 'handsfree') {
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
      cooldownUntilMsRef.current = Date.now() + 300
      beginListening()
    } else if (callActiveRef.current) {
      setCallState('listening')
      callStateRef.current = 'listening'
    } else {
      setCallState('idle')
      callStateRef.current = 'idle'
    }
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

    stopRecognition()
    clearVoiceCode()
    setCallState('thinking')
    callStateRef.current = 'thinking'

    try {
      const selected = modelRef.current.override
      const tid = await ensureVoiceThread()
      if (myEpoch !== epochRef.current) return
      const ac = new AbortController()
      chatAbortRef.current = ac
      const res = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
        body: JSON.stringify({
          text,
          threadId: tid,
          channel: 'voice',
          selection: selected ?? undefined,
        }),
        signal: ac.signal,
      })
      const turn = await res.json()
      if (chatAbortRef.current === ac) chatAbortRef.current = null
      if (res.ok && selected && turn.selection) setOverride(current => current === selected ? null : current)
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
    setManualText('')
    setLiveTranscript(clean)
    epochRef.current++
    ttsRef.current.stop()
    await handleUtterance(clean, epochRef.current)
  }

  function startPttPress() {
    if (!callActiveRef.current || configRef.current.mode !== 'ptt' || mutedRef.current || held.current) return
    if (!['listening','speaking','awaiting_approval'].includes(callStateRef.current)) return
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
    if (configRef.current.sttEngine === 'macos') {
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
    if (configRef.current.sttEngine === 'macos') {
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
    const isInput = (el) => el && ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName)
    const onDown = (e) => {
      if (e.code !== 'Space' || e.repeat || isInput(document.activeElement) || data.focus?.active) return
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
  }, [pttHolding, data.focus?.active])

  async function toggleMute() {
    const next = !mutedRef.current
    mutedRef.current = next
    setMuted(next)
    if (next) {
      stopRecognition()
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
      if (['listening','awaiting_approval'].includes(callStateRef.current)) setLiveTranscript('')
      return
    }
    await setupAudioCapture(configRef.current.sttEngine)
    if (callStateRef.current === 'listening' || (callStateRef.current === 'awaiting_approval' && confirmCodeRef.current))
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
    if (!['sttEngine', 'language', 'mode'].some(key => current[key] !== next[key])) return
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
      if (callStateRef.current === 'listening' || (callStateRef.current === 'awaiting_approval' && confirmCodeRef.current))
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

  const orbScale = 1 + Math.min(0.28, volume * 0.35)

  return (
    <div className="voice-page">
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
          <button type="button" className="outline" onClick={async () => {
            try {
              if (!configRef.current.version) await loadVoiceConfig()
              setShowSettings(true)
            } catch (error) {
              toast(error.message || '语音设置读取失败，请重试。')
            }
          }}>
            <SlidersHorizontal size={15} />
            语音设置
          </button>
        </div>
      </div>

      {recordingMeetings > 0 && (
        <div className="warning">
          <AlertTriangle size={15} /> 当前有会议正在录音，开启实时语音通话可能与会议共用麦克风。
        </div>
      )}

      <div className="voice-layout">
        <section className="voice-stage" data-lens="">
          <div className="voice-meta-strip">
            <span className="voice-chip">
              识别：{config.sttEngine === 'macos' ? 'macOS 离线' : '浏览器实时'}
            </span>
            <span className="voice-chip">
              播报：{config.ttsEngine === 'macos' ? `macOS · ${config.ttsVoice}` : config.ttsEngine === 'browser' ? '浏览器合成' : '静音'}
            </span>
            <span className="voice-chip">{config.mode === 'handsfree' ? '自由通话' : '按住说话'}</span>
            {threadId && (
              <button type="button" className="link" onClick={() => go('chat/' + threadId)}>
                <MessageSquare size={13} /> 在对话页查看完整记录
              </button>
            )}
          </div>

          <div className="voice-orb-area">
            <button
              type="button"
              className={'voice-orb state-' + callState}
              style={{ transform: callState === 'listening' ? `scale(${orbScale})` : undefined }}
              aria-label={callState === 'speaking' ? '点击打断播报' : callActive ? '语音状态球' : '开始实时语音对话'}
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

            <div className="voice-state-text" aria-live="polite">
              <strong>{STATE_LABELS[callState]}</strong>
              {statusNote && <p className="meta">{statusNote}</p>}
              {callState === 'speaking' && config.ttsEngine === 'browser' && (
                <p className="meta">浏览器播报时请点击声波球或按空格键打断。</p>
              )}
            </div>
          </div>

          <div className="voice-captions">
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
          </div>

          {pendingProposals.length > 0 && (
            <div className="voice-approvals" aria-label="语音提案审批区">
              <div className="voice-approvals-head">
                <strong>
                  <ShieldCheck size={16} /> 待你核对并审批（{pendingProposals.length} 项）
                </strong>
                {pendingProposals.length > 1 && (
                  <div className="row">
                    <button type="button" className="primary" disabled={!!deciding} onClick={() => handleBatchDecision('approve')}>
                      全部批准
                    </button>
                    <button type="button" className="outline" disabled={!!deciding} onClick={() => handleBatchDecision('reject')}>
                      全部拒绝
                    </button>
                  </div>
                )}
              </div>

              {confirmCode && voiceEligibility.eligible && (
                <div className="voice-code-banner">
                  <span>
                    核对无误可点击批准，或说出一次性确认码：<strong>「确认 {confirmCode}」</strong>（或说「拒绝提案」）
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
                      <strong>{p.changes?.title || p.before?.title || lookup(p.targetId)?.title || '未命名'}</strong>
                    </div>
                    <div className="meta">
                      依据原话：「{p.evidence}」
                      {p.changes?.planDate && ` · 计划 ${p.changes.planDate}`}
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

          <div className="voice-controls">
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
                      if (event.isPrimary && event.currentTarget.hasPointerCapture(event.pointerId)) endPttPress()
                    }}
                    onPointerCancel={(event) => { if (event.isPrimary) cancelPttPress() }}
                    onLostPointerCapture={(event) => { if (event.isPrimary) cancelPttPress() }}
                  >
                    <Mic size={17} />
                    {pttHolding ? '松开发送…' : '按住说话 (Space)'}
                  </button>
                )}
                <button
                  type="button"
                  className="outline"
                  onClick={toggleMute}
                >
                  {muted ? <MicOff size={16} /> : <Mic size={16} />}
                  {muted ? '已静音' : '静音'}
                </button>
                {callState === 'speaking' && (
                  <button type="button" className="outline" onClick={interruptSpeechAndListen}>
                    <VolumeX size={16} />
                    打断播报
                  </button>
                )}
                <button type="button" className="destruct voice-hangup-btn" onClick={() => teardownCall('已挂断语音通话。')}>
                  <PhoneOff size={17} />
                  挂断
                </button>
              </>
            )}
          </div>

          <form className="voice-manual-bar" onSubmit={submitManual}>
            <input
              type="text"
              aria-label="语音口述纠错或安静环境输入"
              placeholder="安静环境或需纠错时，可直接输入一句话发送（走语音播报与审批链路）…"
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
          <div className="voice-history-head">
            <h3>本次通话轮次（{threadTurns.length}）</h3>
            <button
              type="button"
              className="outline"
              onClick={() => selectVoiceThread(null)}
            >
              <Plus size={14} /> 新通话
            </button>
          </div>
          <div className="voice-history-list">
            {[...threadTurns].reverse().map((turn) => {
              const props = (data.proposals || []).filter((p) => p.conversationId === turn.id)
              return (
                <div key={turn.id} className="voice-turn-item">
                  <div className="meta">
                    {formatDate(turn.createdAt, true)}
                    {turn.channel === 'voice' && ' · 语音'}
                  </div>
                  <div className="voice-turn-user">{turn.text}</div>
                  {turn.summary && <div className="voice-turn-ai">{turn.summary}</div>}
                  {props.length > 0 && (
                    <div className="voice-turn-props">
                      {props.map((p) => (
                        <button
                          key={p.id}
                          type="button"
                          className={'voice-mini-prop ' + p.status}
                          onClick={() => (p.receipt?.targetId ? open(p.receipt.targetId) : go('chat/' + turn.threadId))}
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
            {!threadTurns.length && <p className="meta">开始语音通话或在下方输入口述后，这里会实时记录每轮对话与执行回执。</p>}
          </div>
        </aside>
      </div>

      {showSettings && (
        <VoiceSettingsModal
          config={config}
          voices={voices}
          permission={permission}
          onSave={saveVoiceConfig}
          onRequestPermission={requestVoicePerm}
          onClose={() => setShowSettings(false)}
        />
      )}
    </div>
  )
}
