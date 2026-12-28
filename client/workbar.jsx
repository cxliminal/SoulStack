import React, { useState, useEffect, useLayoutEffect, useRef, useMemo } from 'react'
import { Search, ChevronLeft, ChevronRight, SlidersHorizontal, PanelTop, X, Plus } from 'lucide-react'
import { captureState, useRecordingActivity } from './recording-activity.mjs'
import { FullscreenButton } from './fullscreen'
import { workspacePages as launchPages, defaultDockItems, dockLimit } from '../shared/dock.mjs'
import { dockButton } from './dock-targets'
import { Dot, useStack, SmallAdd, ProjectPinMark } from './common'
import { installedLinks } from '../shared/module-links.mjs'
import { isCardDue } from '../shared/review-due.mjs'
import { AppearanceButton } from './appearance'
import { ModuleIcon } from './module-icon'
import { Dock } from './dock'
import { pairedDockItems } from './mobile-app.mjs'

const DockEditor = React.lazy(() => import('./dock-editor'))
function dockCapacity(compact) {
  const landscape = innerHeight <= 520 && innerWidth >= 540 && innerWidth <= 1000
  if (!landscape && innerWidth > 860) return dockLimit
  const space = landscape
    ? Math.min(378, Math.max(270, innerWidth * 0.48))
    : Math.min(compact ? 350 : 508, innerWidth - 22)
  return Math.min(dockLimit, Math.max(5, Math.floor((space - 12) / 43) - 1))
}
export function Workbar({
  nav,
  navigation,
  page,
  arg,
  compact,
  saveNavigation,
  drawer,
  setDrawer,
  locked,
  onSearch,
}) {
  const { pending, data, live, toast, targets, paired } = useStack()
  const [retaining, setRetaining] = useState(false)
  const library = useRef(null)
  const settings = data.navigation ?? { items: defaultDockItems(), revision: null, compact: null }
  const [editing, setEditing] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [capacity, setCapacity] = useState(() => dockCapacity(compact))
  useLayoutEffect(() => {
    const resize = () => setCapacity(dockCapacity(compact))
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [compact])
  const items = paired ? pairedDockItems(settings.items) : settings.items
  const allButtons = items.map((item) => dockButton(targets, item)).filter(Boolean)
  const buttons = allButtons.slice(0, capacity)
  const overflow = allButtons.slice(capacity)
  let current = page
  if (page === 'project' || (page === 'categories' && !buttons.some((b) => b.route === 'categories')))
    current = 'projects'
  if (page === 'task') current = 'tasks'
  if (page === 'ext') current = 'ext/' + arg
  function customize() {
    if (
      paired ||
      locked ||
      switching ||
      document.querySelector('dialog[open],.focus-overlay,[data-page-surface="true"]')
    )
      return
    setDrawer(false)
    setEditing(true)
  }
  async function toggle() {
    if (switching) return
    setSwitching(true)
    try {
      await saveNavigation({ revision: settings.revision, compact: !compact })
    } catch (error) {
      toast(error.message)
    } finally {
      setSwitching(false)
    }
  }
  useEffect(() => {
    if (locked) setEditing(false)
    window.addEventListener('soulstack:customize-navigation', customize)
    return () => window.removeEventListener('soulstack:customize-navigation', customize)
  }, [locked, switching, paired])
  useEffect(() => {
    const close = () => setEditing(false)
    window.addEventListener('hashchange', close)
    return () => window.removeEventListener('hashchange', close)
  }, [])
  const recorder = useRecordingActivity()
  const recording = useMemo(() => {
    const meetings = (data.meetings || []).filter((m) => !m.deletedAt)
    return (
      meetings.find((m) => m.id === recorder?.id && ['recording', 'paused'].includes(m.status)) ||
      meetings.find((m) => m.status === 'recording') ||
      meetings.find((m) => m.status === 'paused')
    )
  }, [data.meetings, recorder?.id])
  const recordingState = captureState(recording, recorder)
  const recordingLabel =
    recordingState === 'paused' ? '已暂停' : recordingState === 'recording' ? '录音中' : '待录音'
  const showDue = drawer || retaining || buttons.some((b) => b.route === 'learning')
  const due = useMemo(
    () =>
      showDue
        ? live.reduce((total, r) => total + Number(r.kind === 'learningCard' && isCardDue(r, data.today)), 0)
        : 0,
    [showDue, live, data.today],
  )
  const counts = {
    chat: pending.length,
    memory: (data.observations?.pending.length || 0) + (data.memoryConflicts?.length || 0),
    learning: due,
    automations: data.automations?.unreadCount || 0,
    meetings: recordingState === 'recording' ? 1 : 0,
  }
  const close = () => setDrawer(false)
  function toggleLibrary(event) {
    // The native top-layer menu is centred in the viewport. Keep its
    // transform origin on the live button, even in compact or landscape mode.
    const panel = event.currentTarget
    const button = panel.closest('.shell')?.querySelector('.dock .launcher')
    if (button) {
      const box = button.getBoundingClientRect()
      panel.style.setProperty('--launch-x', box.x + (box.width - innerWidth) / 2 + 'px')
      panel.style.setProperty('--launch-y', box.y + (box.height - innerHeight) / 2 + 'px')
    }
    if (event.newState === 'open') setRetaining(true)
    setDrawer(event.newState === 'open')
  }
  // The browser keeps a closing popover in the top layer for its exit
  // transition. Retire the contents after it finishes, unless reopened.
  useLayoutEffect(() => {
    const surface = library.current
    if ((!drawer || locked) && surface.matches(':popover-open')) surface.hidePopover()
    if (drawer || !retaining) return
    let current = true
    const transitions = surface.getAnimations().filter((animation) => 'transitionProperty' in animation)
    Promise.allSettled(transitions.map((animation) => animation.finished)).then(() => {
      if (current && !surface.matches(':popover-open')) setRetaining(false)
    })
    return () => {
      current = false
    }
  }, [drawer, locked, retaining])
  useEffect(() => {
    if (locked) setDrawer(false)
  }, [locked, setDrawer])
  const badge = (key) =>
    counts[key] > 0 ? (
      <span className={'launch-count ' + key}>{key === 'meetings' ? 'REC' : counts[key]}</span>
    ) : null
  useEffect(() => {
    const root = document.documentElement
    function scroll() {
      if (root.hasAttribute('data-scrolled') !== window.scrollY > 8)
        root.toggleAttribute('data-scrolled', window.scrollY > 8)
    }
    scroll()
    window.addEventListener('scroll', scroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', scroll)
      root.removeAttribute('data-scrolled')
    }
  }, [])
  return (
    <>
      <header className="workbar" inert={locked}>
        <div className="work-origin">
          <a href="#today" className="wordmark" aria-label="Soul Stack 首页">
            <img src="/mark.svg" alt="" />
            <span>Soul Stack</span>
          </a>
          <div className="history-buttons lens" role="group" aria-label="浏览历史">
            {[-1, 1].map((step) => {
              const name = step < 0 ? '返回' : '前进'
              const Arrow = step < 0 ? ChevronLeft : ChevronRight
              return (
                <button
                  key={step}
                  type="button"
                  aria-label={name}
                  title={name + (step < 0 ? ' ⌘[' : ' ⌘]')}
                  disabled={!navigation.canMove(step)}
                  onClick={() => {
                    if (!locked) navigation.move(step)
                  }}
                >
                  <Arrow size={19} />
                </button>
              )
            })}
          </div>
        </div>
        <Dock {...{ buttons, current, drawer, badge, compact, customize }} />
        <div className="work-tools">
          {recording && (
            <a
              className="recording-status"
              aria-live="polite"
              data-paused={recordingState !== 'recording'}
              href={'#meetings/' + recording.id}
              title={'返回会议 · ' + recording.title}
              aria-label={
                recordingState === 'ready'
                  ? '会议待录音，返回会议'
                  : recordingState === 'paused'
                    ? '会议录音已暂停，返回会议'
                    : '会议录音中，返回会议'
              }
            >
              <span aria-hidden="true" />
              {recordingLabel}
            </a>
          )}
          <button
            type="button"
            className="lens search-button"
            data-lens=""
            title="全局搜索 ⌘ K"
            aria-label="搜索"
            aria-haspopup="dialog"
            aria-keyshortcuts="Meta+k Control+k"
            onClick={onSearch}
          >
            <Search size={20} />
          </button>
          <FullscreenButton nativeWindow={page === 'notes'} />
          <AppearanceButton />
        </div>
      </header>
      <section
        id="workspace-library"
        ref={library}
        popover="auto"
        className="app-library"
        aria-label="所有功能"
        onBeforeToggle={toggleLibrary}
      >
        {(drawer || retaining) && (
          <LibraryContent
            {...{ nav, page, arg, compact, current, overflow, switching, toggle, customize, badge, close }}
          />
        )}
      </section>
      {editing && !locked && (
        <React.Suspense fallback={null}>
          <DockEditor
            {...{ targets, settings, compact, capacity, saveNavigation }}
            close={() => {
              setEditing(false)
              requestAnimationFrame(() =>
                document.querySelector('.dock .launcher')?.focus({ preventScroll: true }),
              )
            }}
          />
        </React.Suspense>
      )}
    </>
  )
}

function LibraryContent({
  nav,
  page,
  arg,
  compact,
  current,
  overflow,
  switching,
  toggle,
  customize,
  badge,
  close,
}) {
  const { edit, data, projects, open, openMenu, permission, targets, paired } = useStack()
  const active = projects.filter((p) => p.status === 'active').slice(0, 6)
  const pinned = installedLinks(
    (data.modules || []).filter((m) => m.pinned !== false),
    data.customExtensions,
  )
  const workspaceOptions = paired ? [] : ['tools', 'models', 'workspaces', 'notifications']
  const launch = (key, index) => {
    const [name, Icon] = nav[key]
    return (
      <a
        href={'#' + key}
        key={key}
        className="launch-item"
        aria-label={name}
        style={{ '--order': index }}
        onClick={close}
        aria-current={current === key ? 'page' : undefined}
      >
        <span className={'launch-icon ' + key}>
          <Icon size={24} />
          {badge(key)}
        </span>
        <span>{name}</span>
      </a>
    )
  }
  return (
    <div className="library-content">
      <header className="line">
        <h2>所有功能</h2>
        <div className="row">
          {!paired && (
            <button
              className="library-toggle library-nav-edit"
              onClick={customize}
              disabled={switching}
              aria-label="自定义导航"
            >
              <SlidersHorizontal size={16} />
              自定义导航
            </button>
          )}
          {!paired && (
            <button
              className="library-toggle"
              onClick={toggle}
              disabled={switching}
              aria-label="紧凑导航"
              aria-pressed={compact}
            >
              <PanelTop size={16} />
              <span>紧凑导航</span>
            </button>
          )}
          <button type="button" className="icon" onClick={close} aria-label="关闭菜单">
            <X size={19} />
          </button>
        </div>
      </header>
      {!!overflow.length && (
        <nav className="launch-pins dock-overflow" aria-label="其余固定按钮">
          {overflow.map(({ route, label, Icon }) => (
            <a href={'#' + route} key={route} onClick={close}>
              <Icon size={16} />
              <span className="truncate">{label}</span>
            </a>
          ))}
        </nav>
      )}
      <nav className="launch-grid" aria-label="工作区">
        {launchPages.filter((key) => targets.has(key)).map(launch)}
      </nav>
      {pinned.length > 0 && (
        <>
          <div className="line library-title">
            <h3>已安装扩展</h3>
            {!paired && (
              <a href="#modules" className="subtle" onClick={close}>
                管理
                <ChevronRight size={14} />
              </a>
            )}
          </div>
          <nav className="launch-pins extension-links">
            {pinned.map((mod) => (
              <a
                key={mod.id}
                href={'#' + mod.route}
                onClick={close}
                aria-current={(page === 'ext' ? 'ext/' + arg : page) === mod.route ? 'page' : undefined}
              >
                <ModuleIcon name={mod.icon} size={16} />
                <span className="truncate">{mod.shortName}</span>
              </a>
            ))}
          </nav>
        </>
      )}
      <div className="line library-title">
        <h3>进行中的项目</h3>
        <SmallAdd label="新建项目" onClick={() => edit({ kind: 'project' })} />
      </div>
      <div className="launch-pins">
        {active.map((p) => (
          <button
            key={p.id}
            onClick={() => {
              close()
              open(p.id)
            }}
            onContextMenu={(e) => {
              close()
              openMenu(e, 'project', p)
            }}
          >
            <Dot id={p.id} />
            <span className="truncate">{p.title}</span>
            <ProjectPinMark project={p} />
          </button>
        ))}
        {!active.length && (
          <button onClick={() => edit({ kind: 'project' })}>
            <Plus size={15} />
            添加项目
          </button>
        )}
      </div>
      <nav className="library-settings">
        {window.webkit?.messageHandlers?.soulstackSettings && (
          <button
            type="button"
            onClick={() => {
              close()
              window.webkit.messageHandlers.soulstackSettings.postMessage('open')
            }}
          >
            <SlidersHorizontal size={17} /> 连接设置
          </button>
        )}
        {(paired ? ['focus', 'review', 'birthdays'] : ['history', 'trash']).map((key) => {
          const { name, Icon } = targets.get(key)
          return (
            <a key={key} href={'#' + key} onClick={close}>
              <Icon size={17} />
              {name}
            </a>
          )
        })}
        {workspaceOptions.map((key) => {
          const [name, Icon] = nav[key]
          return (
            <button
              key={key}
              onClick={() => edit(key === 'models' ? { special: key, defaultOnly: true } : { special: key })}
            >
              <Icon size={17} />
              {name}
              {key === 'notifications' && (
                <span
                  title="通知权限"
                  className={
                    'signal ' +
                    (permission?.status === 'granted' ||
                    data.notifications?.channels?.some((c) => !c.isBuiltin && c.enabled)
                      ? 'granted'
                      : '')
                  }
                />
              )}
            </button>
          )
        })}
      </nav>
    </div>
  )
}
