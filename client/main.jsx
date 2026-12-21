import { useDesktop } from './desktop'
import { FullscreenButton } from './fullscreen'
import { ProjectCategoryManager } from './project-categories'
import React, { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import {
  PanelTop,
  Sun,
  MessageCircle,
  PhoneCall,
  ListTodo,
  FolderKanban,
  GraduationCap,
  Workflow,
  Mic,
  Brain,
  NotebookPen,
  UsersRound,
  History,
  Trash2,
  X,
  Search,
  Bell,
  ChevronRight,
  ChevronLeft,
  AlertCircle,
  WifiOff,
  Plus,
  SlidersHorizontal,
  Plug,
  Wrench,
  Database,
  FolderOpen,
  Blocks,
  Star,
  Download,
} from 'lucide-react'
import { createNavigation } from './navigation.mjs'
import { workspacePages as launchPages, defaultDockItems, dockLimit } from '../shared/dock.mjs'
import { dockTargets, dockButton } from './dock-targets'
import { PageShell, AppContext, api, go, labels, Dot, Modal, Busy, useStack, SmallAdd } from './common'
import { Today, Tasks, Projects, Project, HistoryPage, Trash } from './lists'
import { ChatPage, Receipt } from './chat'
import { useThreadActivity } from './thread-activity.mjs'
import { chatTarget, mergeChatResponse } from './chat-state.mjs'
import { deriveTitle } from '../shared/thread-title.mjs'
import { Editor } from './editor'
import { People, PeopleEditor } from './people'
import { FocusBar, FocusLauncherModal, FocusSettleModal } from './focus'
import { AutomationsPage, AutomationEditor } from './automations'
import { ModulesPage, ModuleNotInstalledPage, ModuleIcon } from './modules-page'
import { CustomExtensionPage } from './custom-extension'
import { getModule, moduleByRoute } from '../shared/modules.mjs'
import { recordWriter } from './record-requests.mjs'
import { scopeTaskEdit } from '../shared/recurrence.mjs'
import { isCardDue } from '../shared/spaced-repetition.mjs'
import { ContextMenuHost } from './context-menu'
import { ModelDialog } from './models'
import { RelationTypeManager } from './relation-types'
import { WorkspaceDialog } from './workspaces'
import { PurgePage } from './purge-page'
import { useAttachmentDraft, uploadFiles } from './attachments'
import { Appearance, AppearanceButton } from './appearance'
import {
  cancelTap,
  checkReminderSounds,
  installSounds,
  playSound,
  recordSound,
  useRecordingSilence,
} from './sounds.mjs'
// The base component styles precede the shared glass material, including
// for pages that load their JavaScript on demand.
import './observations.css'
import './memory-page.css'
import './meetings.css'
import './task-detail.css'
import './tools.css'
import './voice.css'
import './field-manager.css'
import './birthdays.css'
import './notifications.css'
import './style.css'
import './dawn.css'
import './glass.css'
import './liquid.css'
import './agent-modes.css'
import { AnimatePresence, motion, MotionConfig } from 'motion/react'
import { spring } from './liquid'
import { Dock } from './dock'
import { SearchWindow } from './search-window'

// Keep the default dock destinations ready on first paint. Secondary
// pages resolve under the route's PageBoundary.
function lazyRoute(load, name) {
  return React.lazy(async () => ({ default: (await load())[name] }))
}

const LearningPage = lazyRoute(() => import('./learning'), 'LearningPage')
const LearningEditor = lazyRoute(() => import('./learning'), 'LearningEditor')
const ReviewQueueModal = lazyRoute(() => import('./learning-review'), 'ReviewQueueModal')
const ReviewSettingsModal = lazyRoute(() => import('./learning-review'), 'ReviewSettingsModal')
const LearningCardEditor = lazyRoute(() => import('./learning-review'), 'LearningCardEditor')
const LearningResourceEditor = lazyRoute(() => import('./learning-extras'), 'LearningResourceEditor')
const LearningBlockerEditor = lazyRoute(() => import('./learning-extras'), 'LearningBlockerEditor')
const ResolveBlockerModal = lazyRoute(() => import('./learning-extras'), 'ResolveBlockerModal')

const NotesPage = lazyRoute(() => import('./notes'), 'NotesPage')
const MemoryPage = lazyRoute(() => import('./memory-page'), 'MemoryPage')
const TaskDetail = lazyRoute(() => import('./task-detail'), 'TaskDetail')
const MeetingsPage = lazyRoute(() => import('./meetings'), 'MeetingsPage')
const ToolsDialog = lazyRoute(() => import('./tools'), 'ToolsDialog')
const VoicePage = lazyRoute(() => import('./voice'), 'VoicePage')
const NotificationsPage = lazyRoute(() => import('./notifications-page'), 'NotificationsPage')
const Birthdays = lazyRoute(() => import('./birthdays'), 'Birthdays')
const FieldManager = lazyRoute(() => import('./field-manager'), 'FieldManager')
const DbStudioPage = lazyRoute(() => import('./dbstudio'), 'DbStudioPage')
const MediaDownloadsPage = lazyRoute(() => import('./media-downloads'), 'MediaDownloadsPage')
const GithubStarsPage = lazyRoute(() => import('./github-stars'), 'GithubStarsPage')
const McpPage = lazyRoute(() => import('./mcp'), 'McpPage')

class PageBoundary extends React.Component {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    if (this.state.failed)
      return (
        <div role="alert" className="loading">
          <AlertCircle size={18} />
          页面没能打开
          <button className="outline" onClick={() => window.location.reload()}>
            重新加载
          </button>
        </div>
      )
    return (
      <React.Suspense
        fallback={
          <div role="status" className="loading">
            <Busy />
            正在加载…
          </div>
        }
      >
        {this.props.children}
      </React.Suspense>
    )
  }
}

function StandaloneRouteHost({ page, arg, meta, onBack, refreshPermission }) {
  const { data } = useStack()
  if (page === 'notifications')
    return <NotificationsPage initialTab={arg} onBack={onBack} refreshPermission={refreshPermission} />
  if (page === 'tools')
    return <ToolsDialog embedded initialTab={arg || meta?.initialTab || 'holidays'} onClose={onBack} />
  if (page === 'models')
    return (
      <ModelDialog
        embedded
        defaultOnly={arg === 'once' ? false : (meta?.defaultOnly ?? true)}
        onClose={onBack}
      />
    )
  if (page === 'workspaces')
    return <WorkspaceDialog embedded threadId={arg || meta?.threadId || null} onClose={onBack} />
  if (page === 'birthdays') return <Birthdays embedded onClose={onBack} />
  if (page === 'categories')
    return (
      <ProjectCategoryManager
        embedded
        initialName={meta?.name || ''}
        initialParentId={meta?.parentId || ''}
        onClose={onBack}
      />
    )
  if (page === 'person-fields')
    return <FieldManager embedded initialName={meta?.name || ''} onClose={onBack} />
  if (page === 'relation-types')
    return <RelationTypeManager embedded initialName={meta?.name || ''} onClose={onBack} />
  if (page === 'review')
    return <ReviewQueueModal embedded planId={arg || meta?.planId || null} onClose={onBack} />
  if (page === 'review-settings') return <ReviewSettingsModal embedded onClose={onBack} />
  if (page === 'focus') return <FocusLauncherModal embedded initial={meta?.initial || {}} onClose={onBack} />
  if (page === 'focus-settle') {
    const session =
      data.focus?.recent?.find((s) => s.id === arg) || data.focus?.older?.find((s) => s.id === arg)
    if (!session || session.loggedEntryId) {
      return (
        <PageShell title="专注复盘" onBack={onBack}>
          <p>{session ? '这次专注已登记学习记录。' : '找不到这次已结束的专注。'}</p>
        </PageShell>
      )
    }
    return <FocusSettleModal embedded session={session} onClose={onBack} />
  }
  if (page === 'receipt') {
    const rec = (data.receipts || []).find((r) => r.id === arg)
    return rec ? (
      <Receipt embedded item={rec} onClose={onBack} />
    ) : (
      <PageShell title="操作回执" onBack={onBack}>
        <p>找不到这条操作回执。</p>
      </PageShell>
    )
  }
  return null
}

const STANDALONE_PAGES = new Set([
  'tools',
  'models',
  'workspaces',
  'notifications',
  'birthdays',
  'categories',
  'person-fields',
  'relation-types',
  'review',
  'review-settings',
  'focus',
  'focus-settle',
  'receipt',
])

const nav = {
  today: ['今天', Sun, Today],
  chat: ['对话', MessageCircle, ChatPage],
  voice: ['实时语音', PhoneCall, VoicePage],
  tasks: ['待办', ListTodo, Tasks],
  projects: ['项目', FolderKanban, Projects],
  learning: ['学习', GraduationCap, LearningPage],
  automations: ['定时任务', Workflow, AutomationsPage],
  meetings: ['会议', Mic, MeetingsPage],
  modules: ['扩展中心', Blocks, ModulesPage],
  ext: ['行业扩展', Blocks, CustomExtensionPage],
  db: ['数据库', Database, DbStudioPage],
  mcp: ['MCP', Plug, McpPage],
  'github-stars': ['GitHub Stars', Star, GithubStarsPage],
  'media-downloads': ['媒体下载', Download, MediaDownloadsPage],
  people: ['人脉', UsersRound, People],
  notes: ['笔记', NotebookPen, NotesPage],
  memory: ['记忆', Brain, MemoryPage],
  history: ['操作记录', History, HistoryPage],
  trash: ['回收站', Trash2, Trash],
  task: ['待办详情', null, TaskDetail],
  project: ['项目', null, Project],
  tools: ['数据与工具', Wrench, StandaloneRouteHost],
  models: ['模型设置', SlidersHorizontal, StandaloneRouteHost],
  workspaces: ['资料目录', FolderOpen, StandaloneRouteHost],
  notifications: ['消息通知', Bell, StandaloneRouteHost],
  birthdays: ['生日提醒', null, StandaloneRouteHost],
  categories: ['项目分类', null, StandaloneRouteHost],
  'person-fields': ['人脉字段', null, StandaloneRouteHost],
  'relation-types': ['关系类型', null, StandaloneRouteHost],
  review: ['间隔复习', null, StandaloneRouteHost],
  'review-settings': ['复习设置', null, StandaloneRouteHost],
  focus: ['深度专注', null, StandaloneRouteHost],
  'focus-settle': ['专注复盘', null, StandaloneRouteHost],
  receipt: ['操作回执', null, StandaloneRouteHost],
}
// Keep old bookmarks, reminders and Mac menu commands working.
const path = () => window.location.hash.slice(1).replace(/^calendar(?=\/|$)/, 'tasks/calendar') || 'today'

// A bookmarked #search opens a window over the previous visit, or Today on
// first load. Normal search gestures never create a new history entry.
function searchFor(entry) {
  return entry.memory.searchWindow || (entry.route === 'search' ? {} : null)
}

const DockEditor = React.lazy(() => import('./dock-editor'))
function dockCapacity(compact) {
  const landscape = innerHeight <= 520 && innerWidth >= 540 && innerWidth <= 1000
  if (!landscape && innerWidth > 860) return dockLimit
  const space = landscape
    ? Math.min(378, Math.max(270, innerWidth * 0.48))
    : Math.min(compact ? 350 : 508, innerWidth - 22)
  return Math.min(dockLimit, Math.max(5, Math.floor((space - 12) / 43) - 1))
}
function Workbar({ navigation, page, arg, compact, saveNavigation, drawer, setDrawer, locked, onSearch }) {
  const { edit, pending, data, live, projects, open, openMenu, permission, toast } = useStack()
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
  const targets = React.useMemo(
    () => dockTargets(nav, data.modules, data.customExtensions, ModuleIcon),
    [data.modules, data.customExtensions],
  )
  const allButtons = settings.items.map((item) => dockButton(targets, item)).filter(Boolean)
  const buttons = allButtons.slice(0, capacity)
  const overflow = allButtons.slice(capacity)
  let current = page
  if (page === 'project' || (page === 'categories' && !buttons.some((b) => b.route === 'categories')))
    current = 'projects'
  if (page === 'task') current = 'tasks'
  if (page === 'ext') current = 'ext/' + arg
  function customize() {
    if (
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
  }, [locked, switching])
  useEffect(() => {
    const close = () => setEditing(false)
    window.addEventListener('hashchange', close)
    return () => window.removeEventListener('hashchange', close)
  }, [])
  const active = projects.filter((p) => p.status === 'active').slice(0, 6)
  const extensions = data.customExtensions || []
  const pinned = (data.modules || [])
    .filter((m) => m.pinned !== false)
    .map((m) => getModule(m.moduleId, extensions))
    .filter((m) => m?.route)
  const meetings = (data.meetings || []).filter((m) => !m.deletedAt)
  const recording =
    meetings.find((m) => m.status === 'recording') || meetings.find((m) => m.status === 'paused')
  const paused = recording?.status === 'paused'
  const counts = {
    chat: pending.length,
    memory: (data.observations?.pending.length || 0) + (data.memoryConflicts?.length || 0),
    learning: live.filter((r) => r.kind === 'learningCard' && isCardDue(r, data.today)).length,
    automations: data.automations?.unreadCount || 0,
    meetings: recording && !paused ? 1 : 0,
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
    setDrawer(event.newState === 'open')
  }
  useLayoutEffect(() => {
    const surface = library.current
    if ((!drawer || locked) && surface.matches(':popover-open')) surface.hidePopover()
  }, [drawer, locked])
  useEffect(() => {
    if (locked) setDrawer(false)
  }, [locked, setDrawer])
  const badge = (key) =>
    counts[key] > 0 ? (
      <span className={'launch-count ' + key}>{key === 'meetings' ? 'REC' : counts[key]}</span>
    ) : null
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
  const workspaceOptions = ['tools', 'models', 'workspaces', 'notifications']
  return (
    <>
      <header className="workbar" inert={locked}>
        <div className="work-origin"><a href="#today" className="wordmark" aria-label="Soul Stack 首页">
          <img src="/mark.svg" alt="" />
          <span>Soul Stack</span>
        </a>
        <div className="history-buttons lens" role="group" aria-label="浏览历史">
          {[-1, 1].map((step) => {
            const name = step < 0 ? '返回' : '前进'
            const Arrow = step < 0 ? ChevronLeft : ChevronRight
            return <button key={step} type="button" aria-label={name} title={name + (step < 0 ? ' ⌘[' : ' ⌘]')} disabled={!navigation.canMove(step)} onClick={() => {
              if (!navigation.canMove(step)) return
              if (document.querySelector('dialog[open],.focus-overlay,[data-page-surface="true"]')) return
              history.go(step)
            }}><Arrow size={19} /></button>
          })}
        </div></div>
        <Dock {...{ buttons, current, drawer, badge, compact, customize }} />
        <div className="work-tools">
          {recording && (
            <a
              className="recording-status"
              data-paused={paused}
              href={'#meetings/' + recording.id}
              title={'返回会议 · ' + recording.title}
              aria-label={paused ? '会议录音已暂停，返回会议' : '会议录音中，返回会议'}
            >
              <span aria-hidden="true" />
              {paused ? '已暂停' : '录音中'}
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
          <FullscreenButton />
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
        <div className="library-content">
          <header className="line">
            <h2>所有功能</h2>
            <div className="row">
              <button
                className="library-toggle library-nav-edit"
                onClick={customize}
                disabled={switching}
                aria-label="自定义导航"
              >
                <SlidersHorizontal size={16} />
                自定义导航
              </button>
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
            {launchPages.map(launch)}
          </nav>
          {pinned.length > 0 && (
            <>
              <div className="line library-title">
                <h3>已安装扩展</h3>
                <a href="#modules" className="subtle" onClick={close}>
                  管理
                  <ChevronRight size={14} />
                </a>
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
            {['history', 'trash'].map((key) => {
              const [name, Icon] = nav[key]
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
                  onClick={() =>
                    edit(key === 'models' ? { special: key, defaultOnly: true } : { special: key })
                  }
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

function Dialogs({ dialog: d, close }) {
  if (!d) return null
  if (d.special === 'resolveBlocker') return <ResolveBlockerModal blocker={d.blocker} onClose={close} />
  if (d.special === 'automation')
    return <AutomationEditor rule={d.rule} template={d.template} onClose={close} />
  if (d.special === 'purge')
    return (
      <section role="region" aria-label="确认永久删除" data-page-surface="true" className="soul-subpage">
        <PurgePage record={d} onClose={close} />
      </section>
    )
  if (d.kind === 'person' || d.kind === 'relation')
    return <PeopleEditor record={d} key={d.id || d.kind} onClose={close} />
  if (['learningPlan', 'learningStage', 'learningEntry'].includes(d.kind))
    return <LearningEditor record={d} key={d.id || d.kind} onClose={close} />
  if (d.kind === 'learningCard') return <LearningCardEditor record={d} key={d.id || d.kind} onClose={close} />
  if (d.kind === 'learningResource')
    return <LearningResourceEditor record={d} key={d.id || d.kind} onClose={close} />
  if (d.kind === 'learningBlocker')
    return <LearningBlockerEditor record={d} key={d.id || d.kind} onClose={close} />
  return <Editor record={d} key={d.id || d.kind} onClose={close} />
}

function App() {
  useEffect(installSounds, [])
  const [legacyCompact] = useState(() => {
    try {
      return localStorage.getItem('soulstack_compact') === '1'
    } catch {
      return false
    }
  })
  const [navigation] = useState(() => createNavigation(path, go))
  const [entry, setEntry] = useState(navigation.visit),
    [drawer, setDrawer] = useState(false),
    [dialog, setDialog] = useState(null),
    [search, setSearch] = useState(() => searchFor(entry)),
    [contextMenu, setContextMenu] = useState(null)
  const background = entry.route === 'search' ? navigation.parent(entry) : null
  const view = background || entry
  const route = view.route === 'search' ? 'today' : view.route
  const [data, setData] = useState(null),
    [offline, setOffline] = useState(false),
    [permission, setPermission] = useState(null)
  const compact = data?.navigation?.compact ?? legacyCompact
  async function saveNavigation(change) {
    try {
      const { navigation } = await api('navigation', change)
      // Ignore any earlier poll still in flight. The next conditional poll
      // will refresh the other parts of the workspace too.
      fetchId.current++
      stateRequest.current.tag = null
      setData((previous) => ({ ...previous, navigation }))
      return navigation
    } catch (error) {
      if (error.status === 409) await refresh()
      throw error
    }
  }
  useRecordingSilence(data?.meetings?.some((m) => !m.deletedAt && m.status === 'recording'))
  useEffect(() => checkReminderSounds(data), [data])
  const [peopleView, setPeopleView] = useState({})
  const [drafts, setDrafts] = useState(() => new Map())
  const [deciding, setDeciding] = useState(null)
  const [sendRecord] = useState(() => recordWriter((id) => api('record-requests/' + id)))
  const approvalBusy = useRef(false)
  const [override, setOverride] = useState(null)
  const [section, chatId] = route.split('/')
  useEffect(() => {
    if (!['people', 'birthdays', 'person-fields', 'relation-types', 'receipt'].includes(section))
      setPeopleView((view) => (Object.keys(view).length ? {} : view))
  }, [section])
  const [outgoing, setOutgoing] = useState(() => new Map())
  const activeChat = section === 'chat' ? chatTarget(data, chatId, outgoing) : null
  const chatKey = activeChat?.activeThread?.id
  const threadActivity = useThreadActivity({
    threads: activeChat?.threads || data?.threads || [],
    activeId: data?.focus?.active || search || dialog || drawer ? null : chatKey,
    data,
    outgoing,
  })
  const draftKey = chatKey || (section === 'chat' && chatId === 'compose' ? 'compose' : 'new')
  const draft = drafts.get(draftKey) || ''
  const attachments = useAttachmentDraft(draftKey)
  const outgoingTurn = outgoing.get(draftKey)
  const sending =
    !!outgoingTurn ||
    (!!chatKey && data.conversations.some((c) => c.threadId === chatKey && c.status === 'generating'))
  function setDraft(value, key = draftKey) {
    setDrafts((all) => {
      const next = new Map(all)
      const text = typeof value === 'function' ? value(all.get(key) || '') : value
      if (text) next.set(key, text)
      else next.delete(key)
      return next
    })
  }
  function startDraft(text) {
    setDraft(text, 'compose')
    go('chat/compose')
  }
  const [message, setMessage] = useState(''),
    [toastUndo, setToastUndo] = useState(null),
    timer = useRef(),
    fetchId = useRef(0),
    stateRequest = useRef({ tag: null, active: 0 })
  const toast = (text, undoMeta = null) => {
    clearTimeout(timer.current)
    setMessage(text)
    setToastUndo(undoMeta)
    if (!text) return
    timer.current = setTimeout(
      () => {
        setMessage('')
        setToastUndo(null)
      },
      undoMeta ? 5500 : 4200,
    )
  }
  function showSearch(event) {
    if (document.querySelector('[data-page-surface="true"], .focus-overlay')) return
    // WebKit doesn't give a clicked button focus before showModal().
    event?.currentTarget.focus({ preventScroll: true })
    setDrawer(false)
    setContextMenu(null)
    setSearch((current) => current || {})
  }
  function closeSearch() {
    setSearch(null)
    delete entry.memory.searchWindow
    if (entry.route !== 'search') return
    if (background) return navigation.back(entry)
    // A direct #search bookmark has no workspace to go back to.
    history.replaceState(history.state, '', '#today')
    setEntry(navigation.visit(true))
  }
  const edit = (d) => {
    setDrawer(false)
    setContextMenu(null)
    if (!d) {
      setDialog(null)
      return
    }
    const specialRoutes = {
      notifications: () => 'notifications',
      tools: () => (d.initialTab ? `tools/${d.initialTab}` : 'tools'),
      models: () => (d.defaultOnly ? 'models' : 'models/once'),
      workspaces: () => (d.threadId ? `workspaces/${d.threadId}` : 'workspaces'),
      birthdays: () => 'birthdays',
      projectCategories: () => 'categories',
      personFields: () => 'person-fields',
      relationTypes: () => 'relation-types',
      reviewQueue: () => (d.planId ? `review/${d.planId}` : 'review'),
      reviewSettings: () => 'review-settings',
      focusLaunch: () => 'focus',
      focusLauncher: () => 'focus',
      focusSettle: () => (d.session?.id ? `focus-settle/${d.session.id}` : 'focus-settle'),
      receipt: () => (d.id ? `receipt/${d.id}` : 'receipt'),
    }
    if (d.special && specialRoutes[d.special]) {
      setDialog(null)
      const next = navigation.open(specialRoutes[d.special](), {
        name: d.name,
        parentId: d.parentId,
        initial: d.initial,
        defaultOnly: d.defaultOnly,
      })
      if (next) {
        setEntry(next)
        if (search) closeSearch()
      }
      return
    }
    setDialog(d)
  }
  const openMenu = (e, type, record) => {
    if (!record) return
    const tag = e.target?.tagName
    if (tag && ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return
    e.preventDefault()
    e.stopPropagation()
    setContextMenu({ x: e.clientX, y: e.clientY, type, record })
  }
  async function refresh(background = false) {
    const request = stateRequest.current
    // Do not let a timer overtake a refresh requested by a completed write.
    if (background === true && request.active) return null
    const serial = ++fetchId.current
    request.active++
    try {
      const response = await fetch('/api/state', {
        headers: {
          'X-SoulStack-Clock': 'local',
          ...(background === true && request.tag ? { 'If-None-Match': request.tag } : {}),
        },
        signal: AbortSignal.timeout(30_000),
      })
      if (response.status === 304) {
        if (serial === fetchId.current) setOffline(false)
        return null
      }
      if (!response.ok) throw new Error('状态读取失败')
      const result = await response.json()
      if (serial === fetchId.current) {
        request.tag = response.headers.get('ETag')
        setData(result)
        setOffline(false)
      }
      return result
    } catch {
      if (serial === fetchId.current) setOffline(true)
      return null
    } finally {
      request.active--
    }
  }
  async function refreshPermission(request = false) {
    try {
      setPermission(await api('notifications', request ? {} : null))
    } catch {
      setPermission({ status: 'unavailable', detail: '暂时无法读取系统权限。' })
    }
  }
  useEffect(() => {
    refresh()
    refreshPermission()
    const change = (event) => {
      const next = navigation.visit()
      const parent = navigation.parent(next)
      if (
        !next.memory.taskView &&
        ['tasks', 'tasks/calendar'].includes(next.route) &&
        parent?.route.split('/')[0] === 'tasks'
      ) {
        // Keep filters when moving between a calendar link and the task list.
        for (const key of ['tab', 'project', 'status', 'source', 'priority', 'query', 'filtersOpen']) {
          next.memory[key] = parent.memory[key]
        }
        if (next.route === 'tasks' && parent.memory.taskView === 'calendar') next.memory.taskView = 'list'
      }
      setEntry(next)
      setSearch(searchFor(next))
      setDrawer(false)
      setDialog(null)
      if (next.route !== 'search' && !event.oldURL.endsWith('#search')) window.scrollTo(0, 0)
    }
    const key = (e) => {
      if (
        e.target?.closest?.('.native-tty') ||
        document.querySelector('.appearance-panel:popover-open,.app-library:popover-open,.dock-editor[open],.approval-settings[open]')
      )
        return
      if (!e.isComposing && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        showSearch()
      }
      if (e.key === 'Escape') setDrawer(false)
    }
    const focus = () => {
      if (!document.hidden) refresh(true)
    }
    const interval = setInterval(() => {
      if (!document.hidden) refresh(true)
    }, 5000)
    window.addEventListener('hashchange', change)
    window.addEventListener('keydown', key)
    window.addEventListener('focus', focus)
    document.addEventListener('visibilitychange', focus)
    return () => {
      clearInterval(interval)
      window.removeEventListener('keydown', key)
      window.removeEventListener('hashchange', change)
      window.removeEventListener('focus', focus)
      document.removeEventListener('visibilitychange', focus)
    }
  }, [])
  const [raw, arg, subArg] = route.split('/')
  const page = Object.hasOwn(nav, raw) ? raw : 'today'
  const [title, , Page] = nav[page]
  const parent = navigation.parent(view)
  const parentRoute = parent?.route
  const origin = parentRoute?.startsWith('tasks/calendar') || parent?.memory.taskView === 'calendar'
    ? 'calendar'
    : parentRoute?.split('/')[0]
  const backLabels = { projects: '所有项目', calendar: '返回日历', tasks: '返回待办' }
  const returnToList =
    (page === 'project' || page === 'task') && Object.hasOwn(backLabels, origin)
      ? { label: backLabels[origin], back: () => navigation.back(entry, parentRoute) }
      : page === 'task' && origin === 'project'
        ? { projectId: parentRoute.split('/')[1], back: () => navigation.back(entry, parentRoute) }
        : null
  const locked = Boolean(data?.focus?.active)
  useDesktop({
    page,
    ready: !!data,
    locked,
    hasDrafts: drafts.size > 0 || attachments.hasDrafts || outgoing.size > 0,
    search: showSearch,
    toast,
  })
  useLayoutEffect(() => {
    if (!search) return
    if (locked) {
      delete entry.memory.searchWindow
      setSearch(null)
    } else {
      // Keep query and selection only in this tab when a result is opened.
      entry.memory.searchWindow = search
    }
  }, [entry, search, locked])
  // A direct task link opens once. Periodic state refreshes must not reopen a dismissed editor.
  const ready = !!data
  useEffect(() => {
    if (ready && page === 'tasks' && /^[0-9a-f-]{36}$/i.test(arg)) {
      if (data.records.some((r) => r.kind === 'task' && r.id === arg)) open(arg)
      else toast('这条待办已不存在。')
    }
  }, [ready, route])
  useEffect(() => {
    document.title = title + ' · Soul Stack'
  }, [title])
  if (!data)
    return (
      <div className="loading">
        {offline ? (
          <>
            <WifiOff />
            无法连接本机服务
            <button className="outline" onClick={refresh}>
              重试
            </button>
          </>
        ) : (
          <img className="loading-mark" width="44" height="44" src="/mark.svg" alt="正在加载 Soul Stack" />
        )}
      </div>
    )
  const live = data.records.filter((r) => !r.deletedAt && !r.hidden),
    tasks = live.filter((r) => r.kind === 'task'),
    projects = live.filter((r) => r.kind === 'project')
  const pending = data.proposals.filter((p) => ['pending', 'waiting'].includes(p.status))
  function lookup(id) {
    const record = data.records.find((r) => r.id === id)
    if (record || !id) return record
    const field = data.personFields?.find((f) => f.id === id)
    if (field) return { ...field, kind: 'personField', title: field.name }
    const relation = data.relationTypes?.find((t) => t.id === id)
    if (relation) return { ...relation, kind: 'relationType', title: relation.name }
    const projCat = data.projectCategories?.find((c) => c.id === id)
    if (projCat) return { ...projCat, kind: 'projectCategory', title: projCat.name }
    if (id === data.birthdaySettings?.id) return { kind: 'birthdaySettings', id, title: '默认生日提醒' }
    if (id === data.learningReview?.config?.id)
      return { kind: 'learningReviewSettings', id, title: '每日复习提醒' }
    const autoRule = data.automations?.rules?.find((r) => r.id === id)
    if (autoRule) return { ...autoRule, kind: 'automation', title: autoRule.name }
    const meeting = data.meetings?.find((m) => m.id === id)
    if (meeting) return { ...meeting, kind: 'meeting' }
  }
  function open(id, navigate = go) {
    const r = lookup(id)
    setDialog(null)
    setDrawer(false)
    if (!r) return toast('这条记录已永久删除。')
    if (r.deletedAt)
      return r.kind === 'automation'
        ? go('automations')
        : r.kind === 'meeting'
          ? go('meetings/' + id)
          : go('trash')
    if (r.hidden)
      return toast(
        r.kind === 'relation'
          ? '关系已隐藏，请先在回收站恢复相应联系人。'
          : '请先在回收站恢复对应的项目或学习计划。',
      )
    if (r.kind === 'person') return navigate('people/' + id)
    if (r.kind === 'personField') return edit({ special: 'personFields', name: r.name })
    if (r.kind === 'relationType') return edit({ special: 'relationTypes', name: r.name })
    if (r.kind === 'projectCategory') return edit({ special: 'projectCategories', name: r.name })
    if (r.kind === 'birthdaySettings') return edit({ special: 'birthdays' })
    if (r.kind === 'learningReviewSettings') return edit({ special: 'reviewSettings' })
    if (r.kind === 'automation') return go('automations')
    if (r.kind === 'meeting') return navigate('meetings/' + id)
    if (r.kind === 'task') return navigate('task/' + id)
    if (r.kind === 'project') return navigate('project/' + id)
    if (r.kind === 'learningPlan') return navigate('learning/' + id)
    edit(r)
  }
  async function write(r, op, changes = {}, confirm, files) {
    const sound = recordSound(r, op, changes)
    if (sound) cancelTap()
    const payload = {
      id: r.id,
      version: r.version,
      kind: r.kind,
      op,
      changes: scopeTaskEdit(r, op, changes),
      confirm,
    }
    if (files?.removed.length) payload.removeAttachmentIds = files.removed
    const result = await sendRecord(payload, files?.added || [], (request) =>
      files?.added.length
        ? uploadFiles('records', request, files.added, files.setProgress)
        : api('records', request),
    )
    playSound(sound)
    await refresh()
    const links = result.record?.restoredLinks
    const canQuickUndo =
      !files?.added?.length &&
      !files?.removed?.length &&
      ['create', 'update', 'complete', 'cancel', 'delete', 'restore'].includes(op) &&
      result.receipt?.id &&
      result.record?.version
    const undoMeta = canQuickUndo
      ? { receiptId: result.receipt.id, expectedVersion: result.record.version, title: result.receipt.title }
      : null
    if (links && 'stages' in links)
      toast(
        '已恢复学习计划 · 当前关联 ' +
          links.stages +
          ' 个阶段、' +
          links.tasks +
          ' 条待办、' +
          links.entries +
          ' 条学习记录',
        undoMeta,
      )
    else if (links)
      toast('已恢复项目 · 当前关联 ' + links.tasks + ' 条待办、' + links.milestones + ' 个里程碑', undoMeta)
    else
      toast(
        {
          create: '已保存',
          update: '已保存更改',
          cancel: '已取消',
          complete: '已完成',
          delete: '已移入回收站',
          restore: '已恢复',
          purge: '已永久删除',
        }[op] +
          ' · ' +
          result.receipt.title,
        undoMeta,
      )
    return result
  }
  async function act(...args) {
    try {
      await write(...args)
    } catch (e) {
      toast(e.message)
      await refresh()
    }
  }
  async function undoReceipt({ receiptId, expectedVersion, title }) {
    cancelTap()
    const res = await api(`receipts/${receiptId}/undo`, { expectedVersion })
    playSound('reopen')
    await refresh()
    const warn = res.warnings?.length ? '（' + res.warnings.join('；') + '）' : ''
    toast(`已撤回 · ${title}${warn}`)
  }
  async function createThread(title, agentMode = 'readonly', carryDraft = false, { projectId, sectionId } = {}) {
    try {
      const provider = (override || data.defaults)?.provider
      const created = await api('threads', { title, provider, agentMode, projectId, sectionId })
      if (carryDraft) {
        if (draft) {
          setDraft(draft, created.id)
          setDraft((current) => (current === draft ? '' : current))
        }
        if (attachments.items.length) attachments.moveTo(created.id, attachments.items)
      }
      await refresh()
      go('chat/' + created.id)
      return created
    } catch (e) {
      toast(e.message || '新建对话失败。')
      return null
    }
  }
  async function renameThread(id, title) {
    try {
      await api('threads/' + id, { op: 'rename', title })
      await refresh()
      toast('已重命名对话')
      return true
    } catch (e) {
      toast(e.message || '重命名对话失败。')
      return false
    }
  }
  async function resetThreadSession(id) {
    try {
      await api('threads/' + id, { op: 'reset' })
      await refresh()
      toast('已重置 CLI 会话，下一条消息将开启新上下文')
      return true
    } catch (e) {
      toast(e.message || '重置会话失败。')
      return false
    }
  }
  async function setThreadWorkspaces(id, workspaceDirIds, { silent = false } = {}) {
    try {
      const thread = data.threads.find((item) => item.id === id)
      if (!thread) throw new Error('当前对话已移除，请重新打开。')
      await api('threads/' + id, {
        op: 'setWorkspaces',
        workspaceDirIds,
        previousWorkspaceDirIds: thread.workspaceDirIds,
      })
      await refresh()
      if (!silent) {
        toast(
          workspaceDirIds === null
            ? '本对话已恢复跟随默认资料目录'
            : workspaceDirIds.length
              ? `本对话已更新挂载 ${workspaceDirIds.length} 个资料目录`
              : '本对话已关闭本地资料目录挂载',
        )
      }
      return true
    } catch (e) {
      toast(e.message || '更新资料目录失败。')
      return false
    }
  }
  async function deleteThread(id) {
    try {
      await api('threads/' + id, { op: 'delete' })
      attachments.forget(id)
      setDraft('', id)
      const next = (data.threads || []).find((t) => t.id !== id)
      await refresh()
      if (page === 'chat' && chatKey === id) go(next ? 'chat/' + next.id : 'chat')
      toast('已删除对话')
      return true
    } catch (e) {
      toast(e.message || '删除对话失败。')
      return false
    }
  }
  async function send(text, focusId = null, prior = null, threadId = null, recordsOnly = false) {
    const batch = prior ? [] : attachments.items
    const reuseFrom = prior?.attachments?.length ? prior.id : undefined
    const existingId = threadId ?? prior?.threadId
    const origin = existingId || draftKey
    const thread = data.threads?.find((item) => item.id === existingId)
    const work =
      !focusId && !recordsOnly && thread?.agentMode === 'work' && (!prior || prior.agentMode === 'work')
    if (outgoing.has(origin) || (!prior && attachments.reading)) return
    if (text.length > 8000) return toast('文字最多 8000 字。')
    const source = path()
    const preview = {
      id: crypto.randomUUID(),
      text: text.trim(),
      focusId,
      selection: override || data.defaults,
      agentMode: work ? 'work' : 'readonly',
      attachments: prior?.attachments || batch,
      after: existingId && data.conversations.findLast((c) => c.threadId === existingId)?.id,
    }
    setOutgoing((prev) => new Map(prev).set(origin, preview))
    if (override) setOverride(null)
    let key = origin
    let sync, created, turn
    const schedule = () => {
      sync = setTimeout(refresh, 180)
    }
    try {
      // /chat returns only after generation. Reserve the real thread first so
      // the transcript, sidebar and URL agree during even a long first turn.
      if (!existingId) {
        created = await api('threads', {
          title: deriveTitle(text, !!batch.length),
          provider: preview.selection?.provider,
        })
        key = created.id
        setOutgoing((prev) => {
          const next = new Map(prev)
          next.delete(origin)
          next.set(created.id, { ...preview, thread: created })
          return next
        })
        if (batch.length) attachments.moveTo(key, batch)
      }
      if (!prior) setDraft((current) => (current === text ? '' : current), origin)
      if (path() === source) go('chat/' + key)
      if (!batch.length) schedule()
      const payload = {
        text,
        focusId,
        reuseFrom,
        // A re-generation can contain actions that already succeeded in the original turn.
        approvalRevision: prior ? null : data.approvalSettings?.revision ?? null,
        threadId: key,
        ...(work ? { agentMode: 'work', agentEpoch: thread.agentEpoch } : {}),
        selection: override ?? undefined,
      }
      turn = batch.length
        ? await uploadFiles(
            'chat',
            payload,
            batch,
            (progress) => attachments.setProgress(progress, key),
            schedule,
          )
        : await api('chat', payload)
      if (batch.length) attachments.remove(batch, key)
      if (override && !turn.selection) setOverride((current) => current || override)
      if (turn.error && !batch.length && !prior) setDraft((prev) => prev || text, key)
      if (prior?.error && !turn.error && draftKey === key && draft === text) {
        setDraft((current) => (current === text ? '' : current), key)
      }
    } catch (e) {
      if (!prior) setDraft((prev) => prev || text, key)
      if (override) setOverride((current) => current || override)
      toast(e.message || '本轮未能确认，请检查对话记录。')
    } finally {
      clearTimeout(sync)
      if (batch.length) attachments.setProgress(null, key)
      const state = await refresh()
      if (!state && (created || turn)) {
        setData((current) => mergeChatResponse(current, created, turn, preview.attachments))
      }
      setOutgoing((prev) => {
        const next = new Map(prev)
        next.delete(key)
        return next
      })
    }
  }
  async function decide(p, decision, { voice = false } = {}) {
    if (approvalBusy.current) return
    if (decision !== 'reject') cancelTap()
    approvalBusy.current = true
    setDeciding(p.id)
    try {
      const result = await api('decide', {
        id: p.id,
        decision,
        parentId: p.dependsOn,
        choice: p.guards?.duplicates?.length && decision === 'approve' ? 'another' : null,
        ...(voice ? { voice: true } : {}),
      })
      if (!voice && result.status === 'executed') {
        playSound(recordSound(p.before || p, p.op, p.changes || {}) || 'step')
      }
      toast(result.status === 'failed' ? result.error : labels[result.status])
      return result
    } catch (e) {
      toast(e.message)
    } finally {
      await refresh()
      approvalBusy.current = false
      setDeciding(null)
    }
  }
  async function decideBatch(ids, decision) {
    if (approvalBusy.current) throw new Error('正在处理其他审批，请稍后再试。')
    if (decision === 'approve') cancelTap()
    approvalBusy.current = true
    setDeciding('batch')
    try {
      const batch = await api('decide-batch', { ids, decision })
      if (batch.results.length && batch.results.every((r) => !r.skipped && r.status === 'executed')) {
        playSound('complete')
      }
      return batch
    } finally {
      await refresh()
      approvalBusy.current = false
      setDeciding(null)
    }
  }
  const searchOpen = search && !dialog && !locked
  // A modal makes everything behind it inert, including the Undo action.
  const feedback = (
    <AnimatePresence>
      {message && (
        <motion.div
          key={message}
          role="status"
          className="toast"
          inert={locked}
          initial={{ opacity: 0, scale: 0.8, x: -14 }}
          animate={{ opacity: 1, scale: 1, x: 0 }}
          exit={{ opacity: 0, scale: 0.92, x: -10 }}
          transition={{ ...spring, opacity: { duration: 0.16 } }}
        >
          <button
            type="button"
            className="toast-text"
            title={message}
            onClick={() => {
              setMessage('')
              setToastUndo(null)
            }}
          >
            {message}
          </button>
          {toastUndo && (
            <button
              type="button"
              className="toast-undo"
              onClick={async () => {
                const target = toastUndo
                setMessage('')
                setToastUndo(null)
                try {
                  await undoReceipt(target)
                } catch (e) {
                  toast(e.message)
                }
              }}
            >
              撤回
            </button>
          )}
        </motion.div>
      )}
    </AnimatePresence>
  )
  return (
    <AppContext.Provider
      value={{
        data,
        live,
        projects,
        tasks,
        pending,
        lookup,
        write,
        undoReceipt,
        act,
        open,
        openMenu,
        edit,
        toast,
        permission,
        peopleView,
        setPeopleView,
        draft,
        attachments,
        setDraft,
        startDraft,
        override,
        setOverride,
        refresh,
        createThread,
        renameThread,
        resetThreadSession,
        setThreadWorkspaces,
        deleteThread,
        send,
        sending,
        activeChat,
        threadActivity,
        outgoingTurn,
        decide,
        decideBatch,
        deciding,
      }}
    >
      <div className={'shell ' + (drawer ? 'show' : '') + (compact ? ' compact' : '')}>
        <Appearance locked={locked} />
        <Workbar
          navigation={navigation}
          page={page}
          arg={arg}
          compact={compact}
          saveNavigation={saveNavigation}
          drawer={drawer}
          setDrawer={setDrawer}
          locked={locked}
          onSearch={showSearch}
        />
        {(() => {
          const customExtensions = data.customExtensions || []
          const routeMod = moduleByRoute(page, arg, customExtensions)
          const routeBlocked =
            (page === 'ext' && !routeMod) ||
            (routeMod && !(data.modules || []).some((m) => m.moduleId === routeMod.id))
          return (
            <main
              inert={locked || drawer}
              key={page}
              className={routeBlocked ? 'page-modules' : 'page-' + page}
            >
              {offline && (
                <div className="warning">
                  <AlertCircle size={15} /> 本机连接已中断，显示上次读取的内容。正在重试…
                </div>
              )}
              <PageBoundary>
                {STANDALONE_PAGES.has(page) ? (
                  <StandaloneRouteHost
                    key={route}
                    page={page}
                    arg={arg}
                    meta={view.meta}
                    refreshPermission={refreshPermission}
                    onBack={() => navigation.back(entry)}
                  />
                ) : routeBlocked ? (
                  <ModuleNotInstalledPage key={'gate-' + route} moduleId={routeMod?.id || arg || page} />
                ) : (
                  <Page
                    key={
                      page === 'chat'
                        ? 'chat'
                        : page === 'meetings'
                          ? 'meetings/' + (arg || '')
                          : page === 'people' || page === 'db' || page === 'notes'
                            ? page
                            : page === 'tasks'
                              ? view.key
                              : route
                    }
                    id={arg}
                    memory={
                      ['projects', 'project', 'tasks'].includes(page) ? view.memory : undefined
                    }
                    returnToList={returnToList}
                    replaceTaskRoute={page === 'tasks' ? (next) => setEntry(navigation.replaceRoute(view, next)) : undefined}
                    segmentId={subArg}
                    route={arg}
                  />
                )}
              </PageBoundary>
            </main>
          )
        })()}
        {searchOpen && (
          <PageBoundary key={'search-' + entry.key}>
            <SearchWindow memory={search} onClose={closeSearch}>
              {feedback}
            </SearchWindow>
          </PageBoundary>
        )}
        <PageBoundary key={dialog?.kind || dialog?.special || 'closed'}>
          <Dialogs dialog={dialog} close={() => setDialog(null)} />
        </PageBoundary>
        <ContextMenuHost menu={contextMenu} onClose={() => setContextMenu(null)} />
        <FocusBar />
        {!searchOpen && feedback}
      </div>
    </AppContext.Provider>
  )
}
createRoot(document.getElementById('root')).render(
  <MotionConfig reducedMotion="user">
    <App />
  </MotionConfig>,
)
