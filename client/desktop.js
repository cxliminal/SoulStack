import { useEffect } from 'react'

// Native menus can only request the same navigation as a user gesture.
// No native messaging API, shell, or filesystem is exposed to the page.
export const inMacApp = navigator.userAgent.includes('SoulStackDesktop/')
let pendingNewNote = false

// Without WebKit's history gesture, the root can still rubber-band sideways.
// Leave scrollable descendants and ordinary browser tabs alone.
if (inMacApp) document.documentElement.style.overscrollBehaviorX = 'none'

function ownsHorizontalScroll(x, y) {
  const target = document.elementFromPoint(x * innerWidth, y * innerHeight)
  if (!target || target.closest('input, textarea, select, [contenteditable], .native-chat, .date-window'))
    return true
  for (let el = target; el && el !== document.body; el = el.parentElement) {
    if (el.scrollWidth > el.clientWidth + 1 && /^(auto|scroll)$/.test(getComputedStyle(el).overflowX))
      return true
  }
  return false
}

function clearSwipe() {
  delete document.documentElement.dataset.historySwipe
}

function historySwipe({ step, x, y }) {
  const direction = document.documentElement.dataset.historySwipe
  clearSwipe()
  if (
    step === 'cancel' ||
    document.querySelector('dialog[open], :popover-open, .focus-overlay, [data-page-surface="true"]') ||
    ownsHorizontalScroll(x, y)
  )
    return
  if (step === 'commit' && (direction === 'back' || direction === 'forward')) return direction
  if (step === 'back' || step === 'forward') document.documentElement.dataset.historySwipe = step
}

export function useDesktopNote(ready, open) {
  useEffect(() => {
    if (!inMacApp || !ready) return
    const consume = () => {
      if (!pendingNewNote) return
      pendingNewNote = false
      open()
    }
    consume()
    window.addEventListener('soulstack:new-note', consume)
    return () => window.removeEventListener('soulstack:new-note', consume)
  }, [ready, open])
}

export function useDesktopWarning(getWarning) {
  useEffect(() => {
    if (!inMacApp) return
    const collect = (event) => {
      const warning = getWarning()
      if (warning) event.detail.warnings.push(warning)
    }
    window.addEventListener('soulstack:check-close', collect)
    return () => window.removeEventListener('soulstack:check-close', collect)
  }, [getWarning])
}

export function useDesktop({ navigation, page, ready, locked, hasDrafts, search, toast, newRecording }) {
  useEffect(() => {
    if (!ready) return
    // Suppress the matching native default on both edges. The Mac host
    // consumes physical side buttons before WebKit and uses the menu path.
    function sideButton(event) {
      if (event.button !== 3 && event.button !== 4) return
      event.preventDefault()
      event.stopPropagation()
      if (!locked && event.type === 'mousedown') navigation.move(event.button === 3 ? -1 : 1)
    }
    const events = ['mousedown', 'mouseup', 'auxclick']
    for (const name of events) window.addEventListener(name, sideButton, true)
    return () => {
      for (const name of events) window.removeEventListener(name, sideButton, true)
    }
  }, [ready, locked, navigation])
  useDesktopWarning(() => {
    if (hasDrafts) return '仍有未发送的草稿或附件。'
    if (document.querySelector('.native-chat[data-running="true"]')) return '原生 Agent 会话仍在运行。'
    if (document.querySelector('dialog[open]:not(.search-window),[data-page-surface="true"]'))
      return '当前窗口还有未关闭的编辑面板。'
  })
  useEffect(() => {
    if (!inMacApp || !ready) return
    if (page !== 'notes') pendingNewNote = false
    const run = (e) => {
      const { route, index } = e.detail
      let { action } = e.detail
      if (action === 'historySwipe') {
        if (locked) return clearSwipe()
        action = historySwipe(e.detail)
        if (!action) return
      }
      if (locked || document.querySelector('dialog[open],.focus-overlay,[data-page-surface="true"]')) {
        toast(locked ? '专注结束后可以切换页面。' : '请先完成当前编辑或关闭面板。')
        return
      }
      document.querySelectorAll(':popover-open').forEach((panel) => panel.hidePopover())
      if (action === 'customize') window.dispatchEvent(new Event('soulstack:customize-navigation'))
      else if (action === 'search') search()
      else if (action === 'new-recording') newRecording()
      else if (action === 'new-note') {
        pendingNewNote = true
        if (page === 'notes') window.dispatchEvent(new Event('soulstack:new-note'))
        else location.hash = 'notes'
      } else if (action === 'pin') {
        const item = document.querySelectorAll('.dock a[data-port]')[index]
        if (item) item.click()
        else toast('这个位置还没有固定按钮。')
      } else if (action === 'route') location.hash = route
      else if (action === 'back') navigation.move(-1)
      else if (action === 'forward') navigation.move(1)
    }
    window.addEventListener('soulstack:desktop', run)
    window.addEventListener('hashchange', clearSwipe)
    window.addEventListener('blur', clearSwipe)
    window.addEventListener('resize', clearSwipe)
    return () => {
      window.removeEventListener('soulstack:desktop', run)
      window.removeEventListener('hashchange', clearSwipe)
      window.removeEventListener('blur', clearSwipe)
      window.removeEventListener('resize', clearSwipe)
    }
  }, [ready, page, locked, search, toast, navigation, newRecording])
}
