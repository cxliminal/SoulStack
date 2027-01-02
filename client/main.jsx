import { createDraftStore } from './draft-store.mjs'
import { useDesktop } from './desktop'
import { useRecordingActivity } from './recording-activity.mjs'
import { MeetingReminder, QuickRecording } from './meeting-reminders'
import { MediaHost } from './media-dock'
import { DEFAULT_PROJECT_SORT, orderProjects, sortChange, moveProject } from '../shared/project-order.mjs'
import React, { useState, useEffect, useLayoutEffect, useRef } from 'react'
import { createRoot } from 'react-dom/client'
import {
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
  Bell,
  AlertCircle,
  WifiOff,
  SlidersHorizontal,
  Plug,
  Wrench,
  Database,
  FolderOpen,
  Blocks,
  Star,
  Download,
  Clapperboard,
  Music2,
} from 'lucide-react'
import { createNavigation } from './navigation.mjs'
import { createEmptyWorkspace } from './workspace-data.mjs'
import { dockTargets } from './dock-targets'
import { AppContext, api, formatDate, go, labels, useStack } from './common'
import { useThreadActivity } from './thread-activity.mjs'
import { appendDraft, chatTarget, mergeChatResponse } from './chat-state.mjs'
import { submitApprovals } from '../shared/approval-requests.mjs'
import { deriveTitle } from '../shared/thread-title.mjs'
import { focusLocksWorkspace } from '../shared/focus-clock.mjs'
import { moduleIdForRoute } from '../shared/module-links.mjs'
import { recordWriter } from './record-requests.mjs'
import { scopeTaskEdit } from '../shared/recurring-edit.mjs'
import { useAttachmentDraft, uploadFiles } from './attachment-draft.mjs'
import { Appearance } from './appearance'
import { ModuleIcon } from './module-icon'
import {
  cancelTap,
  checkReminderSounds,
  installSounds,
  playSound,
  recordSound,
  useRecordingSilence,
} from './sounds.mjs'
// Keep shared shell styles here. Feature files import their own styles
// together with the component that first needs them.
import './style.css'
import './material/mobile-app.css'
import './dawn.css'
import './weather-atmosphere.css'
import './glass.css'
import './liquid.css'
import './ux-polish.css'
import { useOutgoing } from './transitions'
import { Workbar } from './workbar'
import { SearchWindow } from './search-window'
import {
  availableOnPairedDevice,
  cacheWorkspaceSnapshot,
  clearPairedSnapshot,
  loadWorkspaceSnapshot,
  registerMobileApp,
  retryDelay,
} from './mobile-app.mjs'
// Keep the final quality layer after feature styles so cross-surface fallbacks
// remain consistent for lazily loaded routes.
import './quality.css'

import { lazyRoute } from './lazy-route.mjs'
import { PageBoundary } from './page-boundary'
const PageShell = lazyRoute(() => import('./page-shell'), 'PageShell')

const LearningOverview = lazyRoute(() => import('./learning'), 'LearningOverview')
const LearningPlanDetail = lazyRoute(() => import('./learning-plan'), 'LearningPlanDetail')
const LearningEditor = lazyRoute(() => import('./learning-editor'), 'LearningEditor')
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
const VideoEncoderPage = lazyRoute(() => import('./video-encoder'), 'VideoEncoderPage')
const GithubStarsPage = lazyRoute(() => import('./github-stars'), 'GithubStarsPage')
const McpPage = lazyRoute(() => import('./mcp'), 'McpPage')
const MusicPlayerPage = lazyRoute(() => import('./music-player'), 'MusicPlayerPage')

// Keep the first workspace shell small. The large workspaces and editors are
// only requested when their route or editor is actually opened.
const Today = lazyRoute(() => import('./today'), 'Today')
const Tasks = lazyRoute(() => import('./lists'), 'Tasks')
const Projects = lazyRoute(() => import('./projects'), 'Projects')
const Project = lazyRoute(() => import('./project-detail'), 'Project')
const HistoryPage = lazyRoute(() => import('./history'), 'HistoryPage')
const Trash = lazyRoute(() => import('./history'), 'Trash')
const ChatPage = lazyRoute(() => import('./chat'), 'ChatPage')
const Receipt = lazyRoute(() => import('./chat-actions'), 'Receipt')
const Editor = lazyRoute(() => import('./editor'), 'Editor')
const People = lazyRoute(() => import('./people'), 'People')
const PeopleEditor = lazyRoute(() => import('./people'), 'PeopleEditor')
const ContextMenuHost = lazyRoute(() => import('./context-menu'), 'ContextMenuHost')
const FocusBar = lazyRoute(() => import('./focus'), 'FocusBar')
const FocusLauncherModal = lazyRoute(() => import('./focus'), 'FocusLauncherModal')
const FocusSettleModal = lazyRoute(() => import('./focus'), 'FocusSettleModal')
const AutomationsPage = lazyRoute(() => import('./automations'), 'AutomationsPage')
const AutomationEditor = lazyRoute(() => import('./automations'), 'AutomationEditor')
const ModulesPage = lazyRoute(() => import('./modules-page'), 'ModulesPage')
const ModuleNotInstalledPage = lazyRoute(() => import('./modules-page'), 'ModuleNotInstalledPage')
const CustomExtensionPage = lazyRoute(() => import('./custom-extension'), 'CustomExtensionPage')
const ProjectCategoryManager = lazyRoute(() => import('./project-categories'), 'ProjectCategoryManager')
const ModelDialog = lazyRoute(() => import('./models'), 'ModelDialog')
const RelationTypeManager = lazyRoute(() => import('./relation-types'), 'RelationTypeManager')
const WorkspaceDialog = lazyRoute(() => import('./workspaces'), 'WorkspaceDialog')
const PurgePage = lazyRoute(() => import('./purge-page'), 'PurgePage')

function StandaloneRouteHost({ page, arg, meta, onBack, refreshPermission }) {
  const { data, edit } = useStack()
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
  if (page === 'focus' && data.focus?.active)
    return (
      <PageShell title="深度专注" onBack={onBack}>
        <div className="soul-page-card">
          <p>已有专注计时，结束或取消后可以开启新的专注。</p>
          <button className="primary" onClick={() => edit({ special: 'focusLaunch' })}>
            查看当前专注
          </button>
        </div>
      </PageShell>
    )
  if (page === 'focus') return <FocusLauncherModal embedded initial={meta?.initial || {}} onClose={onBack} />
  if (page === 'focus-settle') {
    const session =
      data.focus?.recent?.find((s) => s.id === arg) || data.focus?.older?.find((s) => s.id === arg)
    if (!session) {
      return (
        <PageShell title="专注复盘" onBack={onBack}>
          <p>找不到这次已结束的专注。</p>
        </PageShell>
      )
    }
    return <FocusSettleModal key={session.id} embedded session={session} onClose={onBack} />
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
  'video-encoder': ['视频编码', Clapperboard, VideoEncoderPage],
  music: ['音乐舞台', Music2, MusicPlayerPage],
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

function LearningPage({ id, segmentId, memory, returnToList }) {
  if (!id || id === 'review') return <LearningOverview autoOpenReview={id === 'review'} memory={memory} />
  return <LearningPlanDetail id={id} segmentId={segmentId} memory={memory} returnToList={returnToList} />
}

// A bookmarked #search opens a window over the previous visit, or Today on
// first load. Normal search gestures never create a new history entry.
function searchFor(entry) {
  return entry.memory.searchWindow || (entry.route === 'search' ? {} : null)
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
  // Identity distinguishes the initial shell from an actual empty response.
  const [emptyWorkspace] = useState(() => createEmptyWorkspace(formatDate(new Date())))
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
  const [data, setData] = useState(() => loadWorkspaceSnapshot() || emptyWorkspace),
    [pairingExpired, setPairingExpired] = useState(false),
    [offline, setOffline] = useState(() => typeof navigator !== 'undefined' && !navigator.onLine),
    [permission, setPermission] = useState(null)
  const lastSync = useRef(data?.__mobileSnapshotAt || null)
  const locked = focusLocksWorkspace(data?.focus?.active)
  const [expandedFocus, setExpandedFocus] = useState(null)
  // Stay mounted after the first session so ending it can still open the
  // reflection dialog. Fresh workspaces do not need the timer module yet.
  const activeFocus = Boolean(data?.focus?.active)
  const [focusLoaded, setFocusLoaded] = useState(activeFocus)
  useEffect(() => {
    if (activeFocus) setFocusLoaded(true)
  }, [activeFocus])
  const compact = data?.navigation?.compact ?? legacyCompact
  const recordingActivity = useRecordingActivity()
  const recordingActivityRef = useRef(recordingActivity)
  recordingActivityRef.current = recordingActivity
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
  async function saveHomeLayout(change) {
    try {
      const { homeLayout } = await api('home-layout', change)
      fetchId.current++
      stateRequest.current.tag = null
      setData((previous) => {
        const next = { ...previous, homeLayout }
        cacheWorkspaceSnapshot(next)
        return next
      })
      return homeLayout
    } catch (error) {
      if (error.status === 409) await refresh()
      throw error
    }
  }
  useRecordingSilence(data?.meetings?.some((m) => !m.deletedAt && m.status === 'recording'))
  useEffect(() => checkReminderSounds(data), [data])
  const [peopleView, setPeopleView] = useState({})
  const [drafts] = useState(createDraftStore)
  const hasDrafts = React.useSyncExternalStore(drafts.subscribe, drafts.hasDrafts)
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
    activeId: locked || search || dialog || drawer ? null : chatKey,
    data,
    outgoing,
  })
  const draftKey = chatKey || (section === 'chat' && chatId === 'compose' ? 'compose' : 'new')
  const attachments = useAttachmentDraft(draftKey)
  const outgoingTurn = outgoing.get(draftKey)
  const sending =
    !!outgoingTurn ||
    (!!chatKey && data.conversations.some((c) => c.threadId === chatKey && c.status === 'generating'))
  function setDraft(value, key = draftKey) {
    drafts.set(key, value)
  }
  function startDraft(text) {
    setDraft((current) => appendDraft(current, text), 'compose')
    if (entry.route === 'chat/compose' && search) closeSearch()
    else go('chat/compose')
  }
  const [notice, setNotice] = useState(null),
    timer = useRef(),
    fetchId = useRef(0),
    stateRequest = useRef({ tag: null, active: 0, failures: 0, retryAfter: 0, expired: false })
  const suppressedConnectionToast = /^the client is online(?:,\s*encryption is enabled)?[.!]?$/i
  const toast = (text, action = null) => {
    // A third-party connection callback occasionally forwards its English
    // handshake status into the shared toast channel. It is not actionable
    // feedback for the workspace and should never cover the home surface.
    if (typeof text === 'string' && suppressedConnectionToast.test(text.trim())) return
    // Do not dismiss a meaningful message or its Undo action on a handshake.
    clearTimeout(timer.current)
    setNotice(text ? { text, action } : null)
    if (text) timer.current = setTimeout(() => setNotice(null), action ? 5500 : 4200)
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
    if (data.focus?.active && ['focusLaunch', 'focusLauncher'].includes(d.special)) {
      if (search) closeSearch()
      setExpandedFocus(data.focus.active.id)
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
  const openMenu = (e, type, record, moves) => {
    if (!record) return
    const tag = e.target?.tagName
    if (tag && ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return
    e.preventDefault()
    e.stopPropagation()
    const rect = e.currentTarget?.getBoundingClientRect()
    const keyboard = !e.clientX && !e.clientY && rect
    setContextMenu({
      x: keyboard ? rect.left : e.clientX,
      y: keyboard ? rect.bottom : e.clientY,
      type,
      record,
      moves,
    })
  }
  async function refresh(background = false) {
    const request = stateRequest.current
    // A live recorder owns its media graph and its visual dock. Background
    // state polling replaces the workspace snapshot every few seconds, which
    // makes WebKit repaint large glass surfaces while the user is speaking.
    // Writes and explicit refreshes still go through, so stopping or pausing
    // the take persists immediately.
    const activeRecording = recordingActivityRef.current
    if (background === true && activeRecording?.id && ['recording', 'paused'].includes(activeRecording.state))
      return null
    // Do not let a timer overtake a refresh requested by a completed write.
    if (background === true && (request.active || request.expired || !navigator.onLine)) return null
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
        if (serial === fetchId.current) {
          request.failures = request.retryAfter = 0
          lastSync.current = Date.now()
          setOffline(false)
        }
        return null
      }
      if (response.status === 403 && window.__soulStackMobileFetch) {
        if (serial === fetchId.current) {
          clearPairedSnapshot()
          request.expired = true
          request.tag = null
          lastSync.current = null
          setData(emptyWorkspace)
          setOffline(false)
          setPairingExpired(true)
        }
        return null
      }
      if (!response.ok) throw new Error('状态读取失败')
      const result = await response.json()
      if (serial === fetchId.current) {
        request.tag = response.headers.get('ETag')
        request.expired = false
        request.failures = request.retryAfter = 0
        lastSync.current = Date.now()
        setData(result)
        cacheWorkspaceSnapshot(result)
        setPairingExpired(false)
        setOffline(false)
      }
      return result
    } catch {
      if (serial === fetchId.current) {
        request.retryAfter = Date.now() + retryDelay(++request.failures)
        setOffline(true)
      }
      return null
    } finally {
      request.active--
    }
  }
  async function refreshPermission(request = false) {
    if (window.__soulStackMobileFetch || !navigator.onLine) return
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
        e.target?.closest?.('.native-chat') ||
        document.querySelector(
          '.appearance-panel:popover-open,.app-library:popover-open,.dock-editor[open],.approval-settings[open]',
        )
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
    const online = () => {
      // The browser's network signal does not guarantee that the local
      // workspace is reachable yet. Keep the warning until a real response.
      refresh()
      refreshPermission()
    }
    const offline = () => setOffline(true)
    const interval = setInterval(() => {
      if (!document.hidden && Date.now() >= stateRequest.current.retryAfter) refresh(true)
    }, 5000)
    window.addEventListener('hashchange', change)
    window.addEventListener('keydown', key)
    window.addEventListener('focus', focus)
    window.addEventListener('online', online)
    window.addEventListener('offline', offline)
    document.addEventListener('visibilitychange', focus)
    return () => {
      clearInterval(interval)
      window.removeEventListener('keydown', key)
      window.removeEventListener('hashchange', change)
      window.removeEventListener('focus', focus)
      window.removeEventListener('online', online)
      window.removeEventListener('offline', offline)
      document.removeEventListener('visibilitychange', focus)
    }
  }, [])
  const paired = Boolean(window.__soulStackMobileFetch)
  const targets = React.useMemo(() => {
    const pages = dockTargets(nav, data?.modules, data?.customExtensions, ModuleIcon)
    if (paired) {
      for (const [key, target] of pages) {
        if (!availableOnPairedDevice(target.route)) pages.delete(key)
      }
    }
    return pages
  }, [data?.modules, data?.customExtensions, paired])
  // Older paired and offline snapshots persisted [] instead of sort settings.
  const projectOrder = data?.projectOrder?.sort
    ? data.projectOrder
    : { version: 0, pinned: [], order: [], sort: DEFAULT_PROJECT_SORT }
  const { live, tasks, projects, recordsById } = React.useMemo(() => {
    const records = (data?.records || []).filter((r) => !r.deletedAt && !r.hidden)
    const tasks = records.filter((r) => r.kind === 'task')
    const projects = orderProjects(
      records.filter((r) => r.kind === 'project'),
      tasks,
      projectOrder,
    )
    // Some pickers consume live directly. Preserve every other record's position.
    let index = 0
    const live = records.map((r) => (r.kind === 'project' ? projects[index++] : r))
    // Include trashed records for history and restore links. Live project rows
    // carry ordering metadata that is absent from the raw record.
    const recordsById = new Map((data?.records || []).map((record) => [record.id, record]))
    for (const project of projects) recordsById.set(project.id, project)
    return { live, tasks, projects, recordsById }
  }, [data?.records, data?.projectOrder])
  const pending = React.useMemo(
    () => (data?.proposals || []).filter((p) => ['pending', 'waiting'].includes(p.status)),
    [data?.proposals],
  )
  const [savingOrder, setSavingOrder] = useState(false)
  async function saveOrder(change) {
    if (!change || savingOrder) return
    setSavingOrder(true)
    try {
      const saved = await api('project-order', { version: projectOrder.version, ...change })
      fetchId.current++
      stateRequest.current.tag = null
      setData((prev) =>
        prev.projectOrder?.version > saved.version ? prev : { ...prev, projectOrder: saved },
      )
    } catch (e) {
      await refresh()
      toast(e.message)
    } finally {
      setSavingOrder(false)
    }
  }
  function toggleProjectPin(id) {
    const { pinned } = projectOrder
    return saveOrder({ pinned: pinned.includes(id) ? pinned.filter((item) => item !== id) : [id, ...pinned] })
  }
  const [raw, arg, subArg] = route.split('/')
  const page = Object.hasOwn(nav, raw) ? raw : 'today'
  const [title, , Page] = nav[page]
  const mediaAnchor = useRef(null)
  const [retained, setRetained] = useState(null)
  const [quickRecording, setQuickRecording] = useState(false)
  const mediaKey = page === 'voice' ? 'voice' : page === 'meetings' && arg ? 'meetings/' + arg : null
  // Calls are held only after explicit minimization. A meeting owns its
  // recorder from input selection through the last chunk's durable save.
  // Returning to a meeting must not disarm the next navigation.
  const recording = retained?.page === 'meetings'
  const parked = useRef(false)
  useLayoutEffect(() => {
    if (!retained || recording) parked.current = false
    else if (locked || (parked.current && mediaKey === retained.key)) setRetained(null)
    else if (retained.key !== mediaKey) parked.current = true
  }, [locked, mediaKey, retained, recording])
  const parent = navigation.parent(view)
  const parentRoute = parent?.route
  const origin =
    parentRoute?.startsWith('tasks/calendar') || parent?.memory.taskView === 'calendar'
      ? 'calendar'
      : parentRoute?.split('/')[0]
  const backLabels = { projects: '所有项目', calendar: '返回日历', tasks: '返回待办' }
  const back = () => navigation.back(entry, parentRoute)
  const returnToList =
    (page === 'project' || page === 'task') && Object.hasOwn(backLabels, origin)
      ? { label: backLabels[origin], back }
      : page === 'task' && origin === 'project'
        ? { projectId: parentRoute.split('/')[1], back }
        : page === 'learning' && parentRoute === 'learning'
          ? { back }
          : null
  useDesktop({
    navigation,
    page,
    ready: !!data,
    locked,
    hasDrafts: hasDrafts || attachments.hasDrafts || outgoing.size > 0,
    search: showSearch,
    newRecording: () => {
      if (offline) return toast('请在本机服务连接后重试。')
      if (retained || document.querySelector('.voice-studio.in-call,.meeting-live-lines'))
        return toast('请先结束当前通话或录音。')
      setQuickRecording(true)
    },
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
  // An empty shell or a compact offline snapshot cannot prove a record was deleted.
  const awaitingWorkspace = !data || data === emptyWorkspace || data.__mobileSnapshotAt != null
  // Learning has its own detail shell and keeps its back button available while loading.
  const recordLink =
    /^[0-9a-f-]{36}$/i.test(arg) && ['tasks', 'task', 'project', 'people'].includes(page)
  const awaitingRecord = awaitingWorkspace && recordLink && !data?.records?.some((r) => r.id === arg)
  // Resolve legacy task links once, replacing the old URL so Back cannot reopen it.
  useEffect(() => {
    if (!awaitingRecord && page === 'tasks' && recordLink) {
      if (data.records.some((r) => r.kind === 'task' && r.id === arg))
        open(arg, (next) => setEntry(navigation.replaceRoute(view, next)))
      else toast('这条待办已不存在。')
    }
  }, [awaitingRecord, route])
  useEffect(() => {
    document.title = title + ' · Soul Stack'
  }, [title])
  if (!data)
    return (
      <div className="loading" role="status" aria-live="polite" aria-busy="true">
        {offline ? (
          <>
            <WifiOff aria-hidden="true" />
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
  function lookup(id) {
    if (!id) return
    const record = recordsById.get(id)
    if (record) return record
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
  async function createThread(
    title,
    agentMode = 'readonly',
    carryDraft = false,
    { projectId, sectionId } = {},
  ) {
    try {
      const provider = (override || data.defaults)?.provider
      const created = await api('threads', { title, provider, agentMode, projectId, sectionId })
      if (carryDraft) {
        drafts.move(draftKey, created.id)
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
    await api('threads/' + id, { op: 'delete' })
    attachments.forget(id)
    drafts.forget(id)
    const next = (data.threads || []).find((t) => t.id !== id)
    await refresh()
    if (page === 'chat' && chatKey === id) go(next ? 'chat/' + next.id : 'chat')
    toast('已删除对话')
    return true
  }
  // Keep in-flight messages visible across navigation, including when the
  // page which initiated a request has already unmounted.
  function beginTurn(key, preview) {
    setOutgoing((prev) => new Map(prev).set(key, preview))
    if (override) setOverride(null)
  }

  async function finishTurn(key, created, turn, files) {
    try {
      const state = await refresh()
      if (!state && (created || turn)) {
        setData((current) => mergeChatResponse(current, created, turn, files))
      }
    } finally {
      setOutgoing((prev) => {
        const next = new Map(prev)
        next.delete(key)
        return next
      })
    }
  }

  async function send(
    text,
    focusId = null,
    prior = null,
    threadId = null,
    recordsOnly = false,
    noteBatchFrom,
  ) {
    const batch = prior ? [] : attachments.items
    const reuseFrom = prior?.attachments?.length ? prior.id : undefined
    const existingId = threadId ?? prior?.threadId
    const origin = existingId || draftKey
    const submitted = drafts.snapshot(origin)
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
    beginTurn(origin, preview)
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
      if (!prior && submitted.text === text) drafts.clearSubmitted(origin, submitted)
      if (path() === source) go('chat/' + key)
      if (!batch.length) schedule()
      const payload = {
        text,
        focusId,
        reuseFrom,
        noteBatchFrom,
        // A re-generation can contain actions that already succeeded in the original turn.
        approvalRevision: prior ? null : (data.approvalSettings?.revision ?? null),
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
      if (prior?.error && !turn.error && draftKey === key && submitted.text === text)
        drafts.clearSubmitted(key, submitted)
    } catch (e) {
      if (!prior) drafts.recover(key, text)
      if (override) setOverride((current) => current || override)
      toast(e.message || '本轮未能确认，请检查对话记录。')
    } finally {
      clearTimeout(sync)
      if (batch.length) attachments.setProgress(null, key)
      await finishTurn(key, created, turn, preview.attachments)
    }
  }
  async function decide(p, decision, { voice = false, noteDraft, meetingDestination, onError } = {}) {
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
        ...(meetingDestination && decision === 'approve' ? { meetingDestination } : {}),
        ...(p.kind === 'note' && decision === 'approve' && noteDraft ? { noteDraft } : {}),
        ...(voice ? { voice: true } : {}),
      })
      if (!voice && result.status === 'executed') {
        playSound(recordSound(p.before || p, p.op, p.changes || {}) || 'step')
      }
      if (p.kind === 'note' && result.status === 'executed') {
        const noteId = result.receipt?.targetId || result.targetId
        // The approved card disappears from the pending view.
        toast('已写入笔记', section === 'chat' && chatId === 'pending' && noteId ? { noteId } : null)
      } else toast(result.status === 'failed' ? result.error : labels[result.status])
      return result
    } catch (e) {
      if (onError) onError(e.message)
      else toast(e.message)
    } finally {
      await refresh()
      approvalBusy.current = false
      setDeciding(null)
    }
  }
  async function decideBatch(ids, decision, onProgress) {
    if (approvalBusy.current) throw new Error('正在处理其他审批，请稍后再试。')
    if (decision === 'approve') cancelTap()
    approvalBusy.current = true
    setDeciding('batch')
    try {
      const batch = await submitApprovals(
        ids,
        decision,
        data.proposals,
        (body) => api('decide-batch', body),
        onProgress,
      )
      if (batch.warning) toast(batch.warning)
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
  // Only an active page may recover by reloading. Dialogs, live media and
  // drafts belong to this window, including quick tasks on earlier visits.
  const canReloadPage = () =>
    !hasDrafts &&
    !attachments.hasDrafts &&
    !outgoing.size &&
    !navigation.hasQuickDrafts() &&
    !retained &&
    !recordingActivity &&
    !quickRecording &&
    !dialog &&
    !searchOpen &&
    !locked &&
    !deciding &&
    !savingOrder
  // A modal makes everything behind it inert, including the Undo action.
  const feedback = (
    <Feedback
      notice={notice}
      locked={locked}
      dismiss={() => toast('')}
      undo={async (target) => {
        toast('')
        if (target.noteId) return go('notes/' + target.noteId)
        try {
          await undoReceipt(target)
        } catch (e) {
          toast(e.message)
        }
      }}
    />
  )
  return (
    <AppContext.Provider
      value={{
        data,
        targets,
        paired,
        workspaceLoading: awaitingWorkspace && !offline && !pairingExpired,
        saveHomeLayout,
        live,
        projects,
        projectOrder,
        savingOrder,
        toggleProjectPin,
        setProjectSort: (sort) => saveOrder(sortChange(projects, tasks, projectOrder, sort)),
        moveProject: (visible, from, to) => saveOrder(moveProject(projects, projectOrder, visible, from, to)),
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
        drafts,
        draftKey,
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
        beginTurn,
        finishTurn,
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
        <a
          className="skip-link"
          href="#main-content"
          onClick={(event) => {
            event.preventDefault()
            document.getElementById('main-content')?.focus()
          }}
        >
          跳到主要内容
        </a>
        <Appearance locked={locked} />
        <Workbar
          nav={nav}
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
          const moduleId = moduleIdForRoute(page, arg, data.customExtensions)
          const routeBlocked =
            (page === 'ext' && !moduleId) ||
            (moduleId && !(data.modules || []).some((m) => m.moduleId === moduleId))
          const desktopOnly = paired && !availableOnPairedDevice(page)
          const activeMedia = mediaKey && !routeBlocked && !desktopOnly ? { key: mediaKey, page, arg, subArg, route } : null
          const audioRoutes = activeMedia ? [activeMedia] : []
          if (retained && retained.key !== activeMedia?.key && (!locked || recording))
            audioRoutes.push(retained)
          return (
            <>
              <main
                id="main-content"
                tabIndex={-1}
                aria-label={title}
                inert={locked || drawer}
                key={page}
                className={desktopOnly ? 'page-desktop-only' : routeBlocked ? 'page-modules' : 'page-' + page}
              >
                {pairingExpired ? (
                  <div className="warning network-warning" role="status" aria-live="polite">
                    <AlertCircle size={15} aria-hidden="true" />
                    <span>移动设备配对已失效，请重新打开工作区配对地址。</span>
                    {window.webkit?.messageHandlers?.soulstackSettings && (
                      <button type="button" className="quiet"
                        onClick={() => window.webkit.messageHandlers.soulstackSettings.postMessage('open')}>
                        连接设置
                      </button>
                    )}
                  </div>
                ) : offline && (
                  <div className="warning network-warning" role="status" aria-live="polite">
                    <AlertCircle size={15} aria-hidden="true" />
                    <span>
                      本机连接已中断
                      {lastSync.current ? ' · 上次同步 ' + formatDate(lastSync.current, true) : '，暂无本地快照'}
                      {data.__compactSnapshot && ' · 仅显示部分记录'}
                    </span>
                    <button type="button" className="quiet" onClick={() => refresh()}>
                      立即重试
                    </button>
                  </div>
                )}
                <PageBoundary resetKey={route} canReload={canReloadPage} offline={offline || pairingExpired}>
                  {awaitingRecord || (awaitingWorkspace && routeBlocked) ? (
                    !offline && !pairingExpired && (
                      <div className="loading" role="status" aria-busy="true">
                        正在加载工作区…
                      </div>
                    )
                  ) : desktopOnly ? (
                    <section className="paired-notice lens" aria-label="本机功能">
                      <h1>请在 Mac 上打开「{title}」</h1>
                      <p>这项功能仅在本机工作区可用。你仍可以在此设备查看待办、管理项目或写笔记。</p>
                      <button className="primary" onClick={() => go('today')}>回到今天</button>
                    </section>
                  ) : STANDALONE_PAGES.has(page) ? (
                    <StandaloneRouteHost
                      key={route}
                      page={page}
                      arg={arg}
                      meta={view.meta}
                      refreshPermission={refreshPermission}
                      onBack={() => navigation.back(entry)}
                    />
                  ) : routeBlocked ? (
                    <ModuleNotInstalledPage key={'gate-' + route} moduleId={moduleId || arg || page} />
                  ) : activeMedia ? (
                    <div className="media-anchor" ref={mediaAnchor} />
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
                      memory={['today', 'projects', 'project', 'tasks', 'learning'].includes(page) ? view.memory : undefined}
                      returnToList={returnToList}
                      replaceTaskRoute={
                        page === 'tasks' ? (next) => setEntry(navigation.replaceRoute(view, next)) : undefined
                      }
                      segmentId={subArg}
                      route={arg}
                    />
                  )}
                </PageBoundary>
              </main>
              {audioRoutes.map((item) => {
                const mini = item !== activeMedia
                const Current = nav[item.page][2]
                const retain = () => setRetained((prev) => prev ?? item)
                const release = () => setRetained((prev) => (prev?.key === item.key ? null : prev))
                const minimize = () => {
                  retain()
                  go('today')
                }
                return (
                  <MediaHost key={item.key} anchor={mediaAnchor} mini={mini}>
                    <PageBoundary canReload={mini ? undefined : canReloadPage} offline={offline || pairingExpired}>
                      <Current
                        id={item.arg}
                        segmentId={item.subArg}
                        mini={mini ? item.route : null}
                        retainRecording={retain}
                        dismissMini={release}
                        minimize={!retained || (!mini && retained.key === item.key) ? minimize : null}
                      />
                    </PageBoundary>
                  </MediaHost>
                )
              })}
            </>
          )
        })()}
        {searchOpen && (
          <PageBoundary key={'search-' + entry.key}>
            <SearchWindow memory={search} onClose={closeSearch}>
              {feedback}
            </SearchWindow>
          </PageBoundary>
        )}
        <PageBoundary
          key={dialog?.id || dialog?.kind || dialog?.special || 'closed'}
          resetKey={dialog?.id || dialog?.kind || dialog?.special || 'closed'}
        >
          <Dialogs dialog={dialog} close={() => setDialog(null)} />
        </PageBoundary>
        {contextMenu && (
          <PageBoundary>
            <ContextMenuHost menu={contextMenu} onClose={() => setContextMenu(null)} />
          </PageBoundary>
        )}
        {(activeFocus || focusLoaded) && (
          <React.Suspense fallback={null}>
            <FocusBar route={route} expandedId={expandedFocus} setExpandedId={setExpandedFocus} />
          </React.Suspense>
        )}
        {quickRecording && !locked && <QuickRecording onClose={() => setQuickRecording(false)} />}
        <MeetingReminder
          blocked={
            !!(
              locked ||
              quickRecording ||
              drawer ||
              dialog ||
              searchOpen ||
              retained ||
              offline ||
              mediaKey ||
              !['today', 'tasks', 'meetings'].includes(page)
            )
          }
        />
        {!searchOpen && feedback}
      </div>
    </AppContext.Provider>
  )
}

function Feedback({ notice, locked, dismiss, undo }) {
  const [previous, outgoing] = useOutgoing(notice)
  const shown = notice || previous
  if (!shown) return null
  return (
    <div
      ref={notice ? null : outgoing}
      key={shown.text}
      role="status"
      className="toast"
      data-exiting={notice ? undefined : ''}
      inert={locked || !notice}
    >
      <button type="button" className="toast-text" title={shown.text} onClick={dismiss}>
        {shown.text}
      </button>
      {shown.action && (
        <button type="button" className="toast-undo" onClick={() => undo(shown.action)}>
          {shown.action.noteId ? '打开笔记' : '撤回'}
        </button>
      )}
    </div>
  )
}

function PairingChanged() {
  function reopen() {
    // Record IDs and navigation history belong to the old workspace.
    history.replaceState(null, '', location.pathname + location.search + '#today')
    location.reload()
  }
  return (
    <main className="pairing-changed" aria-labelledby="pairing-title">
      <div className="paired-notice">
        <img src="/mark.svg" width="48" height="48" alt="" />
        <h1 id="pairing-title">配对信息已更改</h1>
        <p id="pairing-help">此页面已停止同步。重新打开后，将使用这台设备当前的配对信息。</p>
        <button className="primary" type="button" autoFocus aria-describedby="pairing-help" onClick={reopen}>
          重新打开工作区
        </button>
      </div>
    </main>
  )
}

// Pair before reading the first snapshot or mounting any data-fetching widgets.
const root = createRoot(document.getElementById('root'))
registerMobileApp(() => {
  document.title = '配对信息已更改 · Soul Stack'
  root.render(<PairingChanged />)
})
root.render(<App />)
