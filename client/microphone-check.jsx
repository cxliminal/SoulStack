import React, { useEffect, useRef, useState } from 'react'
import { captureSources } from './meeting-input.mjs'
import { joinPcm } from '../shared/voice-activity.mjs'
import { transcribeSamples } from './local-speech.mjs'
import { LevelMeter } from './speech-tools'
import { useRecordingSilence } from './sounds.mjs'

// Explicit local test. Never use a browser/cloud recognizer, create a
// meeting or post to chat. Release the device before transcribing the clip.
export function MicrophoneCheck({ device, ready, disabled = false, terms }) {
  const owner = useRef(null)
  const root = useRef(null)
  const [phase, setPhase] = useState('')
  const [level, setLevel] = useState(0)
  const [remaining, setRemaining] = useState(6)
  const [report, setReport] = useState('')
  useRecordingSilence(!!phase)

  function release(s) {
    clearTimeout(s.timer)
    s.input?.cleanup()
    if (s.node) {
      s.node.port.onmessage = null
      s.node.disconnect()
    }
    s.ctx?.close().catch(() => {})
    s.node = s.ctx = s.input = null
  }
  function cancel(message = '') {
    const s = owner.current
    owner.current = null
    if (s) {
      s.controller.abort()
      release(s)
    }
    setPhase('')
    setReport(message)
  }
  useEffect(() => {
    const stop = () => cancel()
    const hidden = () => {
      if (document.hidden) stop()
    }
    const details = root.current?.closest('details')
    const form = root.current?.closest('form')
    const close = () => {
      if (!details.open) stop()
    }
    details?.addEventListener('toggle', close)
    form?.addEventListener('submit', stop)
    document.addEventListener('visibilitychange', hidden)
    return () => {
      details?.removeEventListener('toggle', close)
      form?.removeEventListener('submit', stop)
      document.removeEventListener('visibilitychange', hidden)
      stop()
    }
  }, [device, disabled])

  async function begin() {
    if (disabled || owner.current) return
    const s = (owner.current = { controller: new AbortController() })
    const current = () => owner.current === s
    const frames = []
    let peak = 0
    setReport('')
    setLevel(0)
    setPhase('opening')
    setRemaining(6)
    async function done() {
      if (!current() || s.finished) return
      s.finished = true
      release(s)
      if (peak < 0.00038) return cancel('没有检测到明显声音。请检查麦克风是否静音，或换一个输入设备。')
      const meter =
        peak < 0.008
          ? '音量偏低，试着离麦克风近一点。'
          : peak > 0.97
            ? '音量偏高，请稍微远离麦克风。'
            : '麦克风已有声音。'
      if (!ready) return cancel(meter)
      setPhase('checking')
      try {
        const { text, alternativeText, recognition } = await transcribeSamples(joinPcm(frames), {
          details: true,
          terms,
          signal: s.controller.signal,
        })
        if (!current()) return
        cancel(
          meter +
            (text ? ' 试读结果「' + text + '」' : ' 没听清这句话，请稍等环境安静再试。') +
            (alternativeText ? ' 另一种读法「' + alternativeText + '」' : '') +
            (recognition?.engine ? ' · ' + recognition.engine : ''),
        )
      } catch (err) {
        if (current()) cancel(meter + ' ' + err.message)
      }
    }
    try {
      const input = await captureSources({
        signal: s.controller.signal,
        device,
        onLost: () => {
          if (current()) cancel('麦克风已断开，请更换输入设备。')
        },
      })
      if (!current()) return input.cleanup()
      s.input = input
      const ctx = (s.ctx = new AudioContext())
      s.timer = setTimeout(() => {
        if (current()) cancel('无法开始测试，请检查麦克风或换一个输入设备。')
      }, 8000)
      await ctx.resume()
      await ctx.audioWorklet.addModule('/pcm-worklet.js')
      if (!current()) return
      const node = (s.node = new AudioWorkletNode(ctx, 'soulstack-pcm', { numberOfOutputs: 0 }))
      node.port.onmessage = ({ data }) => {
        if (!current() || s.finished) return
        frames.push(data.pcm)
        peak = Math.max(peak, data.peak)
        if (frames.length % 5 === 0) {
          setLevel(Math.min(1, data.rms * 12))
          setRemaining(Math.max(1, Math.ceil(6 - frames.length / 50)))
        }
        if (frames.length >= 300) void done()
      }
      ctx.createMediaStreamSource(input.stream).connect(node)
      setPhase('recording')
      clearTimeout(s.timer)
      s.timer = setTimeout(done, 6200)
    } catch (err) {
      if (current())
        cancel(
          err.name === 'NotAllowedError'
            ? '麦克风权限未开启。请在系统设置中允许后再试。'
            : err.message || '无法开启麦克风。',
        )
    }
  }

  return (
    <div className="mic-check" ref={root}>
      <div className="row wrap">
        <button type="button" className="link" disabled={disabled} onClick={phase ? () => cancel() : begin}>
          {phase ? '取消试麦' : '试麦 6 秒'}
        </button>
        {phase === 'recording' && <LevelMeter level={level} />}
        <span className="meta" role="status">
          {phase === 'recording'
            ? '请说一句话 · 还剩 ' + remaining + ' 秒'
            : phase === 'opening'
              ? '等待麦克风授权…'
              : phase === 'checking'
                ? '麦克风已关闭，正在本机识别…'
                : ready
                  ? '仅本机试读，不保存、不发给 Agent'
                  : '仅测试音量，不保存录音'}
        </span>
      </div>
      {report && (
        <p className="meta" role="status">
          {report}
        </p>
      )}
    </div>
  )
}
