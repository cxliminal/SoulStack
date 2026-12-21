import React, { useState, useSyncExternalStore } from 'react'
import { Maximize, Minimize } from 'lucide-react'

const active = () => !!(document.fullscreenElement || document.webkitFullscreenElement)
function listen(update) {
  const events = ['fullscreenchange', 'webkitfullscreenchange']
  events.forEach((name) => document.addEventListener(name, update))
  window.addEventListener('pageshow', update)
  return () => {
    events.forEach((name) => document.removeEventListener(name, update))
    window.removeEventListener('pageshow', update)
  }
}

// Use the document root so portals and the focus overlay stay inside the
// same fullscreen element. The browser owns the state, including Esc exits.
export function FullscreenButton({ focus = false }) {
  const full = useSyncExternalStore(listen, active)
  const [message, setMessage] = useState('')
  const title = full ? '退出全屏' : '进入全屏'
  const Icon = full ? Minimize : Maximize
  async function toggle() {
    const root = document.documentElement
    setMessage('')
    try {
      if (active()) await (document.exitFullscreen || document.webkitExitFullscreen).call(document)
      else if (root.requestFullscreen) await root.requestFullscreen({ navigationUI: 'hide' })
      else if (root.webkitRequestFullscreen) await root.webkitRequestFullscreen()
      else setMessage('当前浏览器不支持网页全屏。可尝试从浏览器菜单进入全屏。')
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
