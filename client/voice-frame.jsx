import React, { useEffect, useRef, useState } from 'react'
import { Camera, Monitor, ImagePlus, RefreshCw } from 'lucide-react'
import { Busy } from './common'
import { Modal } from './page-shell'

function snapshot(element, width, height) {
  const scale = Math.min(1, 1600 / Math.max(width, height))
  if (!width || !height) throw Error('还没有有效画面，请稍后重试。')
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * scale))
  canvas.height = Math.max(1, Math.round(height * scale))
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(element, 0, 0, canvas.width, canvas.height)
  return canvas.toDataURL('image/jpeg', 0.88)
}

export function withVoiceFrame(payload, frame) {
  if (!frame) return { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }
  const body = new FormData()
  const bytes = Uint8Array.from(atob(frame.split(',')[1]), (ch) => ch.charCodeAt(0))
  body.append('payload', JSON.stringify({ ...payload, paths: ['语音画面.jpg'] }))
  body.append('files', new Blob([bytes], { type: 'image/jpeg' }), 'part-0')
  return { headers: {}, body }
}

export function VoiceFramePicker({ initial, onSelect, onClose }) {
  const [frame, setFrame] = useState(initial)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [live, setLive] = useState('')
  const video = useRef(null)
  const source = useRef(null)
  const request = useRef(null)
  const picker = window.webkit?.messageHandlers?.soulVoiceFrame
  function release() {
    const token = request.current
    request.current = null
    if (token && picker) void picker.postMessage({ action: 'cancel', id: token }).catch(() => {})
    const media = source.current
    source.current = null
    if (media) for (const track of media.getTracks()) track.stop()
    if (video.current) {
      video.current.srcObject = null
      video.current.hidden = true
    }
  }
  function clear() {
    release()
    setLive('')
    setBusy(false)
  }
  useEffect(() => {
    const hide = () => {
      if (document.hidden && source.current) clear()
    }
    document.addEventListener('visibilitychange', hide)
    window.addEventListener('pagehide', release)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      window.removeEventListener('pagehide', release)
      release()
    }
  }, [])
  async function choose(type, file) {
    clear()
    const id = (request.current = crypto.randomUUID())
    setFrame(null)
    setError('')
    setBusy(true)
    try {
      if (type === 'file') {
        if (!file || file.size > 20 * 1024 * 1024) throw Error('请选择 20 MB 以内的图片。')
        const url = URL.createObjectURL(file)
        try {
          const image = new Image()
          image.src = url
          await image.decode()
          if (request.current === id) setFrame(snapshot(image, image.naturalWidth, image.naturalHeight))
        } finally {
          URL.revokeObjectURL(url)
        }
      } else if (type === 'screen' && picker) {
        const data = await picker.postMessage({ action: 'capture', id })
        if (request.current === id && data) setFrame('data:image/jpeg;base64,' + data)
      } else {
        const media =
          type === 'screen'
            ? await navigator.mediaDevices.getDisplayMedia({ audio: false, video: true })
            : await navigator.mediaDevices.getUserMedia({ audio: false, video: { width: { ideal: 1600 } } })
        if (request.current !== id) {
          for (const track of media.getTracks()) track.stop()
          return
        }
        source.current = media
        media.getVideoTracks()[0].addEventListener(
          'ended',
          () => {
            if (source.current === media) clear()
          },
          { once: true },
        )
        const preview = video.current
        preview.srcObject = media
        preview.hidden = false
        let deadline
        try {
          await Promise.race([
            preview.play(),
            new Promise((_, reject) => {
              deadline = setTimeout(() => reject(Error('画面未就绪')), 10000)
            }),
          ])
        } finally {
          clearTimeout(deadline)
        }
        if (request.current !== id) return
        if (type === 'screen') take()
        else setLive(type)
      }
    } catch (err) {
      if (request.current === id) {
        clear()
        setError(
          err?.name === 'NotAllowedError'
            ? '未取得访问许可。也可以直接选择图片。'
            : '没有可用的画面，请检查授权或重新选择。',
        )
      }
    } finally {
      if (request.current === id) {
        request.current = null
        setBusy(false)
      }
    }
  }
  function take() {
    try {
      const v = video.current
      setFrame(snapshot(v, v.videoWidth, v.videoHeight))
      clear()
    } catch (err) {
      setError(err.message)
    }
  }
  return (
    <Modal title="让 Agent 看一张图" onClose={onClose}>
      <section className="voice-frame form">
        <div className="row wrap">
          <button
            type="button"
            className="outline"
            onClick={() => choose('camera')}
            disabled={busy || !navigator.mediaDevices?.getUserMedia}
          >
            <Camera size={16} />
            相机
          </button>
          {(picker || navigator.mediaDevices?.getDisplayMedia) && (
            <button type="button" className="outline" onClick={() => choose('screen')} disabled={busy}>
              <Monitor size={16} />
              选择窗口或屏幕
            </button>
          )}
          <label className="outline voice-image-file">
            <ImagePlus size={16} />
            选择图片
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              aria-label="选择本机图片"
              disabled={busy}
              onChange={(e) => {
                const file = e.target.files[0]
                e.target.value = ''
                if (file) choose('file', file)
              }}
            />
          </label>
        </div>
        <video ref={video} playsInline muted autoPlay hidden={!live} />
        {live && (
          <button className="primary" type="button" onClick={take}>
            <Camera size={16} />
            拍下这张
          </button>
        )}
        {busy && (
          <p>
            <Busy />
            等待选择画面…
          </p>
        )}
        {frame && <img src={frame} alt="本地预览，尚未发送" />}
        {error && <p role="alert">{error}</p>}
        <p className="meta">
          相机只用于预览和拍照。确认后仅把这一张图随下一轮发言发给所选
          Agent，作为对话附件保存。模型可能联网，请先检查隐私内容。
        </p>
        <div className="actions">
          <button type="button" className="outline" onClick={onClose}>
            取消
          </button>
          {frame && (
            <button type="button" className="outline" onClick={() => setFrame(null)}>
              <RefreshCw size={14} />
              重新选择
            </button>
          )}
          <button type="button" className="primary" disabled={!frame || busy} onClick={() => onSelect(frame)}>
            下一轮带上这张图
          </button>
        </div>
      </section>
    </Modal>
  )
}

/** Explicit visual mode: preview locally, then send one recent frame with
 * each completed turn. No video frames go to a server between utterances. */
export function useCallView(onNotice) {
  const source = useRef(null)
  const [preview, setPreview] = useState(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [active, setActive] = useState(false)
  const nativePicker = window.webkit?.messageHandlers?.soulVoiceFrame

  function stop(reason = '') {
    const item = source.current
    source.current = null
    if (item) {
      clearTimeout(item.timer)
      item.release?.()
      if (reason && item.confirmed) onNotice(reason)
      if (reason && !item.confirmed) setError(reason)
    }
    if (!reason) setError('')
    setActive(false)
    setPreview(null)
    setBusy(false)
  }
  useEffect(() => {
    const hide = () => {
      if (document.hidden) stop('页面已隐藏，已结束画面共享。')
    }
    document.addEventListener('visibilitychange', hide)
    return () => {
      document.removeEventListener('visibilitychange', hide)
      stop()
    }
  }, [])

  async function start(type) {
    stop()
    const item = (source.current = {
      id: crypto.randomUUID(),
      label: type === 'screen' ? '屏幕或窗口' : '相机',
    })
    const current = () => source.current === item
    const fail = () => {
      if (current()) stop('画面共享已结束，请检查权限或重新选择。')
    }
    setBusy(true)
    try {
      if (type === 'screen' && nativePicker) {
        const action = (action) => nativePicker.postMessage({ action, id: item.id })
        item.release = () => {
          void action('cancel').catch(() => {})
        }
        item.read = async (first) => {
          const data = await action(first ? 'preview' : 'frame')
          return data ? 'data:image/jpeg;base64,' + data : null
        }
      } else {
        const stream =
          type === 'screen'
            ? await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false })
            : await navigator.mediaDevices.getUserMedia({
                video: { width: { ideal: 1280 }, frameRate: { ideal: 10 } },
                audio: false,
              })
        const video = document.createElement('video')
        const track = stream.getVideoTracks()[0]
        item.release = () => {
          stream.getTracks().forEach((t) => t.stop())
          video.pause()
          video.srcObject = null
        }
        if (!current()) return item.release()
        track.addEventListener('ended', fail, { once: true })
        video.muted = true
        video.playsInline = true
        video.srcObject = stream
        item.timer = setTimeout(fail, 10000)
        await video.play()
        clearTimeout(item.timer)
        if (!current()) return
        item.read = () => {
          if (track.readyState !== 'live' || track.muted || video.readyState < 2) return null
          return snapshot(video, video.videoWidth, video.videoHeight)
        }
      }
      async function refresh(first = false) {
        try {
          const image = await item.read(first)
          if (!current()) return
          if (!image || document.hidden) return fail()
          item.image = image
          item.when = performance.now()
          setPreview({ image, label: item.label })
          setBusy(false)
          item.timer = setTimeout(() => refresh(), 650)
        } catch {
          fail()
        }
      }
      await refresh(true)
    } catch {
      fail()
    }
  }
  function confirm() {
    const item = source.current
    if (!item?.image || document.hidden || performance.now() - item.when > 2200) return false
    item.confirmed = true
    setActive(true)
    return true
  }
  function currentFrame() {
    const item = source.current
    if (!item?.confirmed) return null
    if (document.hidden || performance.now() - item.when > 2200) {
      stop('预览已过期，已停止共享。')
      throw Error('画面未就绪，本次内容没有发送。请重试。')
    }
    return item.image
  }
  const chooser = ({ onClose, onConfirm }) => (
    <Modal title="视频通话" onClose={onClose}>
      <div className="voice-frame form">
        <p>
          先预览，再决定是否共享。每轮发言会带上一张当前画面，送给所选 Agent
          并保存在对话附件中。模型可能联网。
        </p>
        <div className="row wrap">
          <button
            type="button"
            className="outline"
            onClick={() => start('camera')}
            disabled={busy || !navigator.mediaDevices?.getUserMedia}
          >
            <Camera size={16} />
            预览相机
          </button>
          {(nativePicker || navigator.mediaDevices?.getDisplayMedia) && (
            <button type="button" className="outline" onClick={() => start('screen')} disabled={busy}>
              <Monitor size={16} />
              预览窗口或屏幕
            </button>
          )}
        </div>
        {preview && <img src={preview.image} alt="尚未共享的实时预览" />}
        {busy && (
          <p>
            <Busy />
            等待画面…
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <p className="meta">选择单个窗口可以减少无关信息。静音、切换页面、挂断会停止共享，之后需再次确认。</p>
        <div className="actions">
          <button type="button" className="outline" onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="primary"
            disabled={!preview || busy}
            onClick={() => {
              if (confirm()) onConfirm()
            }}
          >
            开始随发言共享
          </button>
        </div>
      </div>
    </Modal>
  )
  const indicator = active && preview && (
    <div className="voice-sharing">
      <img src={preview.image} alt="当前共享的画面" />
      <span>{preview.label} · 每轮发送一张</span>
      <button type="button" className="destruct" onClick={() => stop('已停止共享画面。')}>
        停止共享
      </button>
    </div>
  )
  return { active, currentFrame, chooser, indicator, stop }
}
