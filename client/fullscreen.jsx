import React, { useState, useSyncExternalStore } from 'react'
import { Maximize, Minimize } from 'lucide-react'

const screenMode = window.matchMedia('(display-mode: fullscreen)')
export function fullscreenMode() {
  if ((document.fullscreenElement || document.webkitFullscreenElement) === document.documentElement)
    return 'document'
  if (document.documentElement.hasAttribute('data-mac-fullscreen')) return 'mac'
  return screenMode.matches ? 'browser' : ''
}
export function listenFullscreen(update) {
  const events = ['fullscreenchange', 'webkitfullscreenchange', 'soulstack:window-fullscreen']
  events.forEach((name) => document.addEventListener(name, update))
  screenMode.addEventListener('change', update)
  window.addEventListener('pageshow', update)
  return () => {
    events.forEach((name) => document.removeEventListener(name, update))
    screenMode.removeEventListener('change', update)
    window.removeEventListener('pageshow', update)
  }
}

export async function enterFullscreen({ nativeWindow = false } = {}) {
  const bridge = window.webkit?.messageHandlers?.enterSoulFullscreen
  if (nativeWindow && bridge) return bridge.postMessage(null)
  const root = document.documentElement
  if (root.requestFullscreen) await root.requestFullscreen({ navigationUI: 'hide' })
  else if (root.webkitRequestFullscreen) await root.webkitRequestFullscreen()
  else return false
  return true
}

export async function exitFullscreen() {
  const mode = fullscreenMode()
  if (mode === 'document') await (document.exitFullscreen || document.webkitExitFullscreen).call(document)
  else if (mode === 'mac') await window.webkit.messageHandlers.exitSoulFullscreen.postMessage(null)
}

// Use the document root so portals and the focus overlay stay inside the
// same fullscreen element. The browser owns the state, including Esc exits.
export function FullscreenButton({ focus = false, nativeWindow = false }) {
  const mode = useSyncExternalStore(listenFullscreen, fullscreenMode)
  const full = mode === 'document' || mode === 'mac'
  const [message, setMessage] = useState('')
  const title = full ? '退出全屏' : '进入全屏'
  const Icon = full ? Minimize : Maximize
  async function toggle() {
    setMessage('')
    try {
      if (full) await exitFullscreen()
      else if (!(await enterFullscreen({ nativeWindow })))
        setMessage('当前浏览器不支持网页全屏。可尝试从浏览器菜单进入全屏。')
    } catch {
      setMessage('浏览器未允许全屏。请在独立标签页打开，或检查网站的全屏权限。')
    }
  }
  return (
    <>
      <button
        type="button"
        className={'full-window ' + (focus ? 'focus-fullscreen' : 'lens')}
        data-lens=""
        onClick={toggle}
        aria-label={title}
        aria-pressed={full}
        title={title}
      >
        <Icon key={title} size={18} strokeWidth={1.85} />
      </button>
      {message && (
        <button
          type="button"
          className="fullscreen-help"
          onClick={() => setMessage('')}
          onBlur={() => setMessage('')}
        >
          <span role="status">{message}</span>
          <small>知道了</small>
        </button>
      )}
    </>
  )
}
