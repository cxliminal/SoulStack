import { useEffect, useState, useSyncExternalStore } from 'react'
import { enterFullscreen, exitFullscreen, fullscreenMode, listenFullscreen } from './fullscreen'

// The OS/browser owns the window. The two workspace choices are local to
// Notes, so leaving writing mode never has to reconstruct a previous layout.
export function useNoteFullscreen({ canWrite, toast }) {
  const mode = useSyncExternalStore(listenFullscreen, fullscreenMode)
  const [appFull, setAppFull] = useState(false)
  const [writing, setWriting] = useState(false)
  const zen = writing && canWrite

  useEffect(() => {
    // Let the active editor, dialogs, and the system handle their own Escape.
    if (!appFull || mode || zen) return
    const escape = (event) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.isComposing ||
        event.target.closest?.('input,select,textarea,.nt-menu,.cm-panel') ||
        document.querySelector('dialog[open],.search-window,.app-library:popover-open,.nt-popup')
      )
        return
      event.preventDefault()
      setAppFull(false)
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [appFull, mode, zen])

  async function toggleWindow() {
    if (mode === 'browser') return toast('请从浏览器的「显示」菜单退出全屏。')
    try {
      if (mode) await exitFullscreen()
      else if (!(await enterFullscreen({ nativeWindow: true })))
        toast('此窗口不支持系统全屏，可以使用应用内全屏。')
    } catch {
      toast(mode ? '请使用系统菜单退出全屏。' : '未能进入窗口全屏。可使用系统菜单，或选择应用内全屏。')
    }
  }
  return {
    zen,
    canWrite,
    appFull,
    windowFull: !!mode,
    toggleWindow,
    toggleApp: () => setAppFull((value) => !value),
    toggleZen: () => setWriting((value) => !value),
  }
}
