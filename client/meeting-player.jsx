import React, { useState, useRef, useEffect } from 'react'
import { BookmarkPlus, RefreshCw, Undo2, Redo2, Square, FileText } from 'lucide-react'
import { api, Busy, useStack } from './common'
import { Modal } from './page-shell'
import { formatTimestampMs } from '../shared/meetings.mjs'
import { SpeechStatus } from './speech-tools'

// One editable sentence at a time. Closing the editor releases the clip
// and cancels decoding. Draft text changes only by explicit selection.
export function SentenceReview({ meetingId, seg, speech, audioRef, onFill, language }) {
  const [busy, setBusy] = useState('')
  const [clip, setClip] = useState('')
  const [error, setError] = useState('')
  const [proof, setProof] = useState(null)
  const request = useRef(null)
  const player = useRef(null)
  useEffect(
    () => () => {
      request.current?.abort()
      if (clip) URL.revokeObjectURL(clip)
    },
    [clip],
  )
  if (!seg.audioId || !speech?.decoder || seg.startMs >= seg.endMs || seg.endMs - seg.startMs > 30000)
    return null
  const path = 'meetings/' + meetingId + '/segments/' + seg.id + '/check'
  async function load(op) {
    const controller = new AbortController()
    request.current = controller
    const { signal } = controller
    setBusy(op)
    setError('')
    try {
      if (op === 'listen') {
        const response = await fetch('/api/' + path, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
          body: JSON.stringify({ op }),
          signal,
        })
        if (!response.ok) throw new Error((await response.json()).error)
        const data = await response.blob()
        if (signal.aborted) return
        const url = URL.createObjectURL(data)
        setClip(url)
        audioRef.current?.pause()
        player.current.src = url
        void player.current.play().catch(() => {})
      } else {
        const result = await api(path, { op }, { signal })
        if (!signal.aborted) setProof(result.text)
      }
    } catch (e) {
      if (!signal.aborted) setError(e.message)
    } finally {
      if (!signal.aborted) setBusy('')
    }
  }
  return (
    <div className="sentence-review">
      <div className="row wrap">
        {!clip && (
          <button type="button" className="link" disabled={!!busy} onClick={() => load('listen')}>
            {busy === 'listen' ? '提取中…' : '只听这句'}
          </button>
        )}
        <audio
          ref={player}
          hidden={!clip}
          controls
          aria-label="单句原音"
          onPlay={() => audioRef.current?.pause()}
        />
        {clip && (
          <label className="row">
            <input
              type="checkbox"
              onChange={(e) => {
                player.current.loop = e.target.checked
              }}
            />
            循环
          </label>
        )}
        {speech.review && ['zh', 'zh-en'].includes(language) && proof === null && (
          <button type="button" className="link" disabled={!!busy} onClick={() => load('mandarin')}>
            {busy === 'mandarin' ? '正在重听…' : '用另一模型重听中文'}
          </button>
        )}
      </div>
      {proof !== null && (
        <div className="meeting-alternative" role="status">
          <p>
            {!proof
              ? '第二个模型未听清这句。'
              : proof === seg.text
                ? '另一模型的结果与当前稿一致。'
                : '重听参考（普通话）　' + proof}
          </p>
          {proof && proof !== seg.text && (
            <div className="row wrap">
              <button type="button" className="link" onClick={() => onFill(proof)}>
                填入重听文字
              </button>
              <button type="button" className="link" onClick={() => onFill(seg.text)}>
                还原已保存内容
              </button>
            </div>
          )}
        </div>
      )}
      {error && (
        <p className="error" role="alert">
          {error}
        </p>
      )}
    </div>
  )
}

export function TranscriptionStatus({ audio, onJob, speech, busy, segments }) {
  const t = audio.transcription
  const status = t?.status
  const [draft, setDraft] = useState(false)
  const [restoreRemoved, setRestoreRemoved] = useState(false)
  const active = ['running', 'queued'].includes(status)
  const progress = t?.progress
  const current = segments.filter((s) => s.audioId === audio.id)
  const hasText = current.length > 0
  const count = new Set(current.filter((s) => s.speakerName !== '待核对声源').map((s) => s.speakerId)).size
  const label =
    status === 'queued'
      ? '排队中'
      : status === 'running'
        ? '正在转写并区分说话人'
        : status === 'done'
          ? t.summarizing
            ? '正在生成纪要'
            : '逐字稿 ' +
              current.length +
              ' 段 · ' +
              (count ? count + ' 位说话人' : hasText ? '待核对声源' : '无发言')
          : status === 'review'
            ? '新稿待核对'
            : status === 'failed'
              ? '转写失败'
              : status === 'cancelled'
                ? '已取消转写'
                : status === 'discarded'
                  ? '已保留旧稿'
                  : '已保存原音'
  return (
    <div className="meeting-job" data-job-status={status || 'saved'}>
      <div className="line wrap">
        <span className="row" role="status">
          {(active || t?.summarizing) && <Busy />}
          {label}
        </span>
        {active ? (
          <button type="button" className="link" disabled={busy} onClick={() => onJob(audio, 'cancel')}>
            <Square size={12} />
            取消转写
          </button>
        ) : status === 'review' ? (
          <button
            type="button"
            className="primary"
            onClick={() => {
              setRestoreRemoved(false)
              setDraft(true)
            }}
          >
            <FileText size={14} />
            比对新稿
          </button>
        ) : (
          <button
            type="button"
            className="outline"
            disabled={busy || !speech?.ready || !speech?.decoder || t?.summarizing}
            onClick={() => onJob(audio, 'start')}
          >
            {busy ? <Busy /> : <RefreshCw size={14} />}
            {hasText ? '重新转写' : status === 'failed' ? '重试转写' : '本机转写'}
          </button>
        )}
      </div>
      {active && (
        <div className="meeting-job-progress">
          <progress
            aria-label="转写进度"
            value={
              progress?.seconds && progress.durationSeconds
                ? Math.min(0.99, progress.seconds / progress.durationSeconds)
                : undefined
            }
          />
          <span className="meta">
            {progress?.context
              ? '正在结合前后发言复听 · ' + progress.phrases + ' 段'
              : progress?.seconds
              ? '已处理 ' + formatTimestampMs(progress.seconds * 1000) + ' · ' + progress.phrases + ' 段'
              : '可以离开会议页，服务会在后台继续。'}
          </span>
        </div>
      )}
      {t?.recognition && (
        <p className="meta">本次转写 · {t.recognition.engine}
          {t.recognition.refined > 0 && ' · 高精度识别 ' + t.recognition.refined + ' 段'}
          {t.recognition.fireRed > 0 && ' · 中文精听 ' + t.recognition.fireRed + ' 段'}
          {t.recognition.fireRedMlx > 0 && '（本机 GPU 加速 ' + t.recognition.fireRedMlx + ' 段）'}
          {t.recognition.contextRevised > 0 && ' · 结合前后发言修正 ' + t.recognition.contextRevised + ' 段'}
          {t.recognition.speakerReviews > 0 && ' · 已用 MOSS 复核说话人'}
          {t.recognition.speakerReviewFallback > 0 && ' · 部分音频沿用原说话人分组'}
          {t.recognition.fireRedFallback > 0 && ' · ' + t.recognition.fireRedFallback + ' 段中文精听不可用，已使用其他本机结果'}
          {t.recognition.fast > 0 && ' · 快速识别 ' + t.recognition.fast + ' 段'}
          {t.recognition.fallback > 0 && '。其中 ' + t.recognition.fallback + ' 段 Qwen 精听未返回有效文字，已使用其他本机结果。'}
        </p>
      )}
      {t?.error && <p className="meta">{t.error}</p>}
      {t?.summaryError && <p className="meta">{t.summaryError}</p>}
      {speech && (!speech.ready || !speech.decoder) && <SpeechStatus meeting speech={speech} />}
      {status === 'review' && draft && (
        <Modal title="比对重新转写的结果" onClose={() => setDraft(false)}>
          <div className="form">
            <div className="notice">
              采用新稿仅替换本音轨未校对的机器识别结果。已校对的 {t.protected || 0}{' '}
              段、导入文字和其他音轨将保留。
            </div>
            {!!audio.removedCount && (
              <label className="meeting-toggle">
                <input
                  type="checkbox"
                  checked={restoreRemoved}
                  onChange={(e) => setRestoreRemoved(e.target.checked)}
                />
                恢复此前删除的 {audio.removedCount} 段所在时段的转写内容
              </label>
            )}
            <div className="meeting-compare">
              <div>
                <strong>当前逐字稿</strong>
                {segments
                  .filter((s) => !s.audioId || s.audioId === audio.id)
                  .map((s) => (
                    <p key={s.id}>
                      <small>
                        {formatTimestampMs(s.startMs)} · {s.speakerName}
                        {s.edited ? ' · 已校对' : ''}
                      </small>
                      {s.text}
                    </p>
                  ))}
              </div>
              <div>
                <strong>新稿 · {t.phrases} 段</strong>
                {t.draft.map((s, i) => (
                  <p key={i}>
                    <small>
                      {formatTimestampMs(s.startMs)} ·{' '}
                      {s.speaker < 0 ? '待核对声源' : '说话人 ' + (s.speaker + 1)}
                    </small>
                    {s.text}
                  </p>
                ))}
              </div>
            </div>
            <div className="actions">
              <button
                type="button"
                className="outline"
                disabled={busy}
                onClick={() => onJob(audio, 'discard')}
              >
                舍弃新稿
              </button>
              <button
                type="button"
                className="primary"
                disabled={busy}
                onClick={() => onJob(audio, 'apply', restoreRemoved)}
              >
                保留校对并采用新稿
              </button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

// The original capture stays stereo. Route a single side to both ears
// on demand, without modifying the recording or creating a second file.
function InputPlayback({ audioRef, compat }) {
  const router = useRef(null)
  const [choice, setChoice] = useState('stereo')
  const { toast } = useStack()
  useEffect(
    () => () => {
      router.current?.ctx.close().catch(() => {})
    },
    [],
  )
  useEffect(() => {
    if (compat && router.current) {
      router.current.route('stereo')
      setChoice('stereo')
    }
  }, [compat])
  async function choose(channel) {
    try {
      if (!router.current) {
        const ctx = new (window.AudioContext || window.webkitAudioContext)()
        const split = ctx.createChannelSplitter(2)
        const gains = [ctx.createGain(), ctx.createGain()]
        const src = ctx.createMediaElementSource(audioRef.current)
        src.connect(ctx.destination)
        src.connect(split)
        for (const [i, node] of gains.entries()) {
          node.gain.value = 0
          split.connect(node, i)
          node.connect(ctx.destination)
        }
        router.current = {
          ctx,
          route(value) {
            src.disconnect()
            if (value === 'stereo') src.connect(ctx.destination)
            else src.connect(split)
            gains[0].gain.value = value === 'mic' ? 1 : value === 'mix' ? 0.5 : 0
            gains[1].gain.value = value === 'system' ? 1 : value === 'mix' ? 0.5 : 0
          },
        }
      }
      const current = router.current
      await current.ctx.resume()
      current.route(channel)
      setChoice(channel)
    } catch {
      toast('无法切换声道，请在原音模式下重试。')
    }
  }
  if (compat) return null
  return (
    <label className="meeting-lanes">
      回听声道
      <select value={choice} onChange={(e) => choose(e.target.value)}>
        <option value="stereo">原声 · 左麦克风 / 右系统</option>
        <option value="mix">两路合听</option>
        <option value="mic">仅麦克风</option>
        <option value="system">仅系统声音</option>
      </select>
    </label>
  )
}

export function AudioPlayer({ audio, meetingId, audioRef, speech, onReady, onTime, onEnd }) {
  const [compat, setCompat] = useState(false)
  const [fault, setFault] = useState(false)
  const [busy, setBusy] = useState(false)
  const [version, setVersion] = useState(0)
  const { toast } = useStack()
  const path = 'meetings/' + meetingId + '/audio/' + audio.id
  async function prepare() {
    if (busy) return
    setBusy(true)
    try {
      await api(path + '/preview', {})
      setFault(false)
      setCompat(true)
      setVersion((v) => v + 1)
    } catch (error) {
      toast(error.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <audio
        ref={audioRef}
        className="meeting-audio-player"
        controls
        preload="metadata"
        src={'/api/' + path + (compat ? '?listen=1&v=' + version : '')}
        onLoadedMetadata={() => {
          setFault(false)
          onReady()
        }}
        onError={() => setFault(true)}
        onTimeUpdate={onTime}
        onEnded={onEnd}
      />
      {audio.separateInputs && <InputPlayback audioRef={audioRef} compat={compat} />}
      {(fault || compat || /\.(mov|mkv|caf|avi|aiff|mp4|webm|opus)$/i.test(audio.originalName)) && (
        <div className="line wrap">
          <span className="meta">
            {busy
              ? '正在本机生成可定位的音轨…'
              : fault
                ? '此音轨暂时无法直接播放。'
                : compat
                  ? '已启用兼容播放，下载仍为原文件。'
                  : '播放或跳转有困难时，可生成临时音轨。'}
          </span>
          {compat && !fault ? (
            <button type="button" className="link" onClick={() => setCompat(false)}>
              切回原音
            </button>
          ) : (
            <button type="button" disabled={busy || !speech?.decoder} className="link" onClick={prepare}>
              {busy && <Busy />}兼容播放
            </button>
          )}
        </div>
      )}
    </>
  )
}

export function PlaybackTools({ audio, audioRef, follow, setFollow, onMark, disabled }) {
  const [rate, setRate] = useState(1)
  useEffect(() => {
    if (audioRef.current) audioRef.current.playbackRate = rate
  }, [rate, audio.id])
  function skip(n) {
    const player = audioRef.current
    if (!player) return
    player.currentTime = Math.max(0, Math.min(player.duration || Infinity, player.currentTime + n))
  }
  return (
    <div className="meeting-playback-tools">
      <button className="link" type="button" onClick={() => skip(-5)}>
        <Undo2 size={14} />退 5 秒
      </button>
      <button className="link" type="button" onClick={() => skip(5)}>
        <Redo2 size={14} />进 5 秒
      </button>
      <select aria-label="播放速度" value={rate} onChange={(e) => setRate(Number(e.target.value))}>
        {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3].map((v) => (
          <option key={v} value={v}>
            {v}×
          </option>
        ))}
      </select>
      <button type="button" className="meeting-pill" aria-pressed={follow} onClick={() => setFollow(!follow)}>
        {follow ? '跟随播放中' : '跟随播放'}
      </button>
      {!disabled && (
        <button
          className="link"
          type="button"
          onClick={() =>
            onMark(Math.round((audioRef.current?.currentTime || 0) * 1000) + (audio.offsetMs || 0), audio.id)
          }
        >
          <BookmarkPlus size={15} />
          标记
        </button>
      )}
    </div>
  )
}

export function Markers({ meeting, onEdit, seek, capturing, elapsedNow }) {
  const [text, setText] = useState('')
  const { toast } = useStack()
  const [busy, setBusy] = useState(false)
  async function commit(data) {
    if (busy) return
    setBusy(true)
    try {
      await onEdit(data)
      if (data.op === 'mark') setText('')
    } catch (error) {
      toast(error.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="meeting-marks">
      {capturing && (
        <form
          className="meeting-mark-input"
          onSubmit={(e) => {
            e.preventDefault()
            commit({ op: 'mark', time: elapsedNow(), text })
          }}
        >
          <input
            placeholder="给此刻加一句随记，回车标记"
            aria-label="录音随记"
            maxLength={600}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <button className="outline" disabled={busy}>
            <BookmarkPlus size={14} />
            标记重点
          </button>
        </form>
      )}
      {meeting.markers?.length > 0 && (
        <div className="meeting-mark-list">
          {meeting.markers.map((mark) => (
            <div className="meeting-mark" key={mark.id}>
              <button
                className="link"
                type="button"
                onClick={() => seek(mark.time, !capturing, mark.audioId)}
                disabled={capturing}
              >
                <time>{formatTimestampMs(mark.time)}</time> {mark.text}
              </button>
              {!meeting.deletedAt && (
                <button
                  type="button"
                  className="icon"
                  aria-label={'移除标记 ' + formatTimestampMs(mark.time)}
                  disabled={busy}
                  onClick={() => commit({ op: 'unmark', id: mark.id })}
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
