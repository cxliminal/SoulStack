import React, { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  CalendarPlus,
  FileUp,
  Maximize,
  Minimize,
  NotebookPen,
  Plus,
  PanelTopOpen,
  PanelTopClose,
  Feather,
} from 'lucide-react'
import { api, go, useStack } from './common'
import { noteIndex, linkCandidates, targetPath, titleOf } from '../shared/note-catalog.mjs'
import { useDesktopNote, useDesktopWarning } from './desktop'
import { NoteSession } from './note-session.mjs'
import { LibrarySidebar, NoteDialog, Tool, noteTags } from './notes-library'
import { useNoteFullscreen } from './note-fullscreen'
import { lazyRoute } from './lazy-route.mjs'
import { assetURL, isEmbeddable } from './note-writing-data.mjs'
import { emptyNote, draftStorage, rawOffset } from './note-workbench.mjs'
import { upload } from './note-upload.mjs'
import { useNoteTabs, TabBar } from './note-tabs'
import './notes.css'
import './note-workbench.css'

const NoteDialogHost = React.lazy(() => import('./note-dialog-host'))
const loadDesk = () => import('./notes-desk')
const NotesDesk = lazyRoute(loadDesk, 'NotesDesk')
const ReferenceDesk = lazyRoute(() => import('./note-reference'), 'ReferenceDesk')

// On narrow screens the library covers the desk. Wait for a selection or a
// wider window before reading a document. Once opened, keep its session alive
// while the user visits the directory or rotates the phone.
function useDeskRequested(libraryOnly) {
  const [opened, setOpened] = useState(() => !libraryOnly || !matchMedia('(max-width: 780px)').matches)
  useEffect(() => {
    if (opened) return
    const screen = matchMedia('(max-width: 780px)')
    const check = () => {
      if (!libraryOnly || !screen.matches) setOpened(true)
    }
    check()
    screen.addEventListener('change', check)
    return () => screen.removeEventListener('change', check)
  }, [opened, libraryOnly])
  return opened || !libraryOnly
}

function NoteScreenButtons({ screen, library = false }) {
  const { appFull, windowFull, canWrite, toggleApp, toggleWindow, toggleZen } = screen
  const appLabel = appFull ? '退出应用内全屏' : '应用内全屏'
  const windowLabel = windowFull ? '退出窗口全屏' : '窗口全屏'
  return (
    <div
      className="nt-screen-buttons nt-row"
      role="group"
      aria-label="笔记显示模式"
      onMouseDown={(event) => event.preventDefault()}
    >
      <Tool
        icon={appFull ? PanelTopOpen : PanelTopClose}
        active={appFull}
        aria-pressed={appFull}
        label={appLabel}
        title={appFull ? '显示 SoulStack 导航' : '应用内全屏 · 隐藏 SoulStack 导航'}
        onClick={toggleApp}
      >
        <span>{appLabel}</span>
      </Tool>
      <Tool
        icon={windowFull ? Minimize : Maximize}
        active={windowFull}
        aria-pressed={windowFull}
        label={windowLabel}
        title={windowFull ? '退出电脑窗口全屏' : '电脑窗口全屏 · 在整个屏幕显示 SoulStack'}
        onClick={toggleWindow}
      >
        <span>{windowLabel}</span>
      </Tool>
      {!library && canWrite && (
        <Tool icon={Feather} label="专注写作" title="专注写作 · 只保留当前笔记正文" onClick={toggleZen}>
          <span>专注写作</span>
        </Tool>
      )}
    </div>
  )
}

const nothing = () => null
const subscribe = () => () => {}
const savedId = 'soulstack.last-note.v1'
function lastId() {
  try {
    return localStorage.getItem(savedId)
  } catch {
    return null
  }
}
function useCatalog() {
  const [catalog, setCatalog] = useState(null)
  const [failure, fail] = useState('')
  const last = useRef(null),
    sequence = useRef(0)
  const load = useCallback(async () => {
    const token = ++sequence.current
    try {
      const response = await fetch('/api/notes', {
        headers: last.current ? { 'If-None-Match': last.current.tag } : {},
      })
      if (token !== sequence.current) return
      if (response.status === 304) {
        fail('')
        return
      }
      const result = await response.json()
      if (!response.ok) throw new Error(result.error)
      if (token !== sequence.current) return
      last.current = { tag: response.headers.get('etag'), catalog: result }
      setCatalog(result)
      fail('')
    } catch (e) {
      if (token === sequence.current) fail(e.message || '笔记库暂时无法连接')
    }
  }, [])
  useEffect(() => {
    const check = () => {
      if (!document.hidden) load()
    }
    // The desktop may be opened by a deep link before its first visible
    // frame. Only periodic refreshes should wait for visibility.
    const timer = setInterval(check, 5500)
    load()
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
      sequence.current++
    }
  }, [load])
  const afterWrite = useCallback(
    ({ note, delta }) => {
      const previous = last.current?.catalog
      if (!delta || previous?.revision !== delta.base) {
        load()
        return
      }
      // The edit response also covers the revision bump. An older catalog
      // request still in flight must not replace this newer view.
      sequence.current++
      const { markdown: _markdown, epoch: _epoch, ...entry } = note
      const pages = previous.pages.filter((p) => p.id !== note.id)
      const pos = note.pinned ? 0 : pages.findIndex((p) => !p.pinned)
      pages.splice(pos === -1 ? pages.length : pos, 0, entry)
      const next = { ...previous, pages, revision: delta.revision }
      last.current = { tag: delta.etag, catalog: next }
      setCatalog(next)
      fail('')
    },
    [load],
  )
  return { catalog, load, failure, afterWrite }
}
function makeSession(note, afterWrite) {
  const { epoch, id } = note
  const next = new NoteSession(note, {
    storage: draftStorage(epoch, id),
    write: async (body) => {
      const result =
        body.version === 0
          ? await api('notes/organize', {
              op: 'quick',
              id,
              epoch,
              folder: note.folder,
              title: note.title || '',
              markdown: body.markdown,
              agentAllowed: next.snapshot().note.agentAllowed,
            })
          : await api('notes', body)
      afterWrite(result)
      if (!body.version)
        try {
          localStorage.setItem(savedId, id)
          sessionStorage.removeItem('soulstack.blank.' + id)
        } catch {}
      return result.note
    },
  })
  return next
}
function usePage(id, version, epoch, afterWrite, fresh) {
  const [session, setSession] = useState(null),
    [error, setError] = useState(null)
  const current =
    fresh && fresh.id === id && fresh.epoch === epoch
      ? fresh.session
      : id && session?.snapshot().note.id === id && session.snapshot().note.epoch === epoch
        ? session
        : null
  useEffect(() => {
    if (
      !id ||
      (current &&
        version &&
        current.snapshot().note.epoch === epoch &&
        current.snapshot().note.version >= version)
    )
      return
    const controller = new AbortController()
    setError(null)
    const seed = fresh && fresh.id === id && fresh.epoch === epoch && !version ? fresh : null
    if (current && seed) return
    const request = api('notes/' + encodeURIComponent(id), null, { signal: controller.signal })
    request
      .then((note) => {
        if (controller.signal.aborted) return
        if (current) current.sync(note)
        else {
          const next = makeSession(note, afterWrite)
          setSession(next)
        }
        if (!note.deletedAt && !note.pending)
          try {
            localStorage.setItem(savedId, id)
          } catch {}
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError({ id, message: e.message })
      })
    return () => controller.abort()
  }, [id, version, epoch, current, afterWrite, fresh])
  useEffect(() => {
    if (!current) return
    const save = () => {
      if (!current.snapshot().restored) current.flush(true).catch(() => {})
    }
    const hide = () => {
      if (document.hidden) save()
    }
    const warn = (e) => {
      if (current.snapshot().dirty) {
        save()
        e.preventDefault()
        e.returnValue = ''
      }
    }
    const online = () => {
      if (current.snapshot().dirty && !current.snapshot().restored) save()
    }
    window.addEventListener('beforeunload', warn)
    window.addEventListener('offline', hide)
    window.addEventListener('online', online)
    document.addEventListener('visibilitychange', hide)
    return () => {
      window.removeEventListener('beforeunload', warn)
      window.removeEventListener('offline', hide)
      window.removeEventListener('online', online)
      document.removeEventListener('visibilitychange', hide)
      if (!current.snapshot().restored) save()
      current.stop()
    }
  }, [current])
  const state = useSyncExternalStore(current?.subscribe ?? subscribe, current?.snapshot ?? nothing)
  return { session: current, state, pageError: error && error.id === id ? error.message : '' }
}

function download(url) {
  const link = document.createElement('a')
  link.href = url
  link.download = ''
  document.body.append(link)
  link.click()
  link.remove()
}
function Empty({ action }) {
  return (
    <div className="nt-empty">
      <NotebookPen size={38} />
      <h2>写下第一篇笔记</h2>
      <p>用 Markdown 记录，用双链串起想法。你可以指定哪些笔记允许 Agent 查阅。</p>
      <div className="nt-row">
        <button className="nt-primary" onClick={() => action('quick')}>
          <Plus size={16} />
          新建笔记
        </button>
        <button className="nt-secondary" onClick={() => action('daily')}>
          <CalendarPlus size={16} />
          今日笔记
        </button>
      </div>
      <button className="nt-link" onClick={() => action('import')}>
        <FileUp size={15} />
        导入 Obsidian 笔记库
      </button>
    </div>
  )
}

export function NotesPage({ id, segmentId }) {
  const { toast, data, refresh } = useStack()
  const { catalog, load, failure, afterWrite } = useCatalog()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState({ kind: 'all' })
  const [treeFolder, revealFolder] = useState(null)
  const [sidebar, setSidebar] = useState(true)
  const [mobileList, setMobileList] = useState(!id)
  const deskRequested = useDeskRequested(mobileList && !id)
  const [selected, select] = useState(() => id || lastId())
  const [fresh, setFresh] = useState(null)
  const [undo, setUndo] = useState(null)
  const [dialog, show] = useState(null)
  const [busy, setBusy] = useState(false),
    running = useRef(false)
  const [error, fail] = useState('')
  const desk = useRef(null),
    searchRef = useRef(null),
    creation = useRef(null)
  const index = useMemo(() => (catalog ? noteIndex([...catalog.pages, ...catalog.assets]) : null), [catalog])
  const tags = useMemo(() => (catalog ? noteTags(catalog.pages) : []), [catalog])
  const blank =
    !!id &&
    catalog &&
    !index.byId.has(id) &&
    fresh?.id !== id &&
    (() => {
      try {
        return sessionStorage.getItem('soulstack.blank.' + id) === catalog.epoch
      } catch {
        return false
      }
    })()
  const active = deskRequested
    ? (!blank && id) || (index?.byId.has(selected) ? selected : catalog?.pages.find((p) => !p.deletedAt)?.id)
    : null
  useEffect(() => {
    // Load in parallel with the selected note. The lazy boundary handles failures.
    if (active) loadDesk().catch(() => {})
  }, [active])
  const meta =
    index?.byId.get(active) ?? (fresh?.id === active ? null : catalog?.pages.find((p) => p.id === active))
  const { session, state, pageError } = usePage(
    catalog ? active : null,
    meta?.version,
    catalog?.epoch,
    afterWrite,
    fresh,
  )
  const note = state?.note
  const screen = useNoteFullscreen({
    canWrite: !!note && !note.deletedAt && !pageError,
    toast,
  })
  const { zen, appFull, toggleZen } = screen
  const tabs = useNoteTabs({ active, catalog, index, fresh, open, action })
  const secondary = usePage(tabs.split, index?.byId.get(tabs.split)?.version, catalog?.epoch, afterWrite)
  useDesktopNote(Boolean(catalog) && !busy && !dialog, () => action('quick'))
  useDesktopWarning(() => {
    if (busy) return '笔记操作还未完成。'
    if (secondary.session?.snapshot().dirty) {
      if (!secondary.session.snapshot().restored) secondary.session.flush(true).catch(() => {})
      return '并排笔记还有未保存的修改。'
    }
    if (!session?.snapshot().dirty) return
    if (!session.snapshot().restored) session.flush(true).catch(() => {})
    return '笔记还有未保存的修改，请先确认保存状态。'
  })
  useEffect(() => {
    if (id) select(id)
    if (fresh && fresh.id !== id) setFresh(null)
    setMobileList(!id)
    show(null)
    fail('')
  }, [id])
  const bindDesk = useCallback((handle) => {
    desk.current = handle
    if (!handle || !creation.current || creation.current !== handle.session.snapshot().note.id) return
    creation.current = null
    handle.focus()
    requestAnimationFrame(() => {
      if (desk.current?.session === handle.session && document.activeElement === document.body) handle.focus()
    })
  }, [])
  useEffect(() => {
    if (!session) return
    const save = (e) => {
      if (
        e.target.closest?.('.nt-document') &&
        !e.relatedTarget?.closest?.('.nt-document') &&
        session.snapshot().dirty &&
        !session.snapshot().restored
      )
        session.flush(true).catch(() => {})
    }
    document.addEventListener('focusout', save)
    return () => document.removeEventListener('focusout', save)
  }, [session])
  const display = (kind) => {
    setFilter(kind)
    setQuery('')
  }
  const reveal = () => {
    setSidebar(true)
    setMobileList(true)
  }
  const close = () => {
    if (!running.current) {
      show(null)
      fail('')
    }
  }
  async function preventOverlap(fn, useDialog = false) {
    if (running.current) return
    running.current = true
    setBusy(true)
    fail('')
    try {
      await fn()
      return true
    } catch (e) {
      if (useDialog) fail(e.message)
      else toast(e.message)
      if (e.status === 409) await load()
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  function navigate(target, line) {
    setMobileList(false)
    select(target)
    const suffix = line ? '/L' + line : ''
    const route = 'notes/' + target + suffix
    if (location.hash === '#' + route) {
      if (line) desk.current?.jump(line)
      return
    }
    go(route)
  }
  async function open(target, line) {
    if (session?.snapshot().restored || secondary.session?.snapshot().restored) {
      toast('请先保存恢复的草稿或另存副本。')
      return false
    }
    if (target === active) {
      navigate(target, line)
      return true
    }
    return preventOverlap(async () => {
      await Promise.all([session?.flush(), secondary.session?.flush()])
      navigate(target, line)
    })
  }
  async function create(body) {
    const { note: fresh } = await api('notes', body)
    await load()
    if (filter.kind === 'trash') display({ kind: 'all' })
    creation.current = fresh.id
    navigate(fresh.id)
  }
  async function saveChange(op, changes = {}) {
    const current = await session.flush()
    const result = await api('notes', {
      op,
      id: current.id,
      version: current.version,
      epoch: current.epoch,
      ...changes,
    })
    if (result.note) session.replace(result.note)
    if (result.delta) afterWrite(result)
    else await load()
    return result
  }
  async function follow(entry, link) {
    if (entry.asset) {
      download(assetURL(entry, true))
      return
    }
    let line
    if (link.anchor) {
      const target = entry.id === active ? session.snapshot().text : (await api('notes/' + entry.id)).markdown
      const { noteSections } = await import('../shared/note-document.mjs')
      line = noteSections(target, link.anchor)?.line
      if (!line) toast('未找到引用位置，已打开笔记。')
    }
    navigate(entry.id, line)
  }
  function onOpen(link) {
    const matches = linkCandidates(index, note.path, link.target, link.syntax)
    if (matches.length === 1)
      return preventOverlap(async () => {
        await session.flush()
        await follow(matches[0], link)
      })
    if (matches.length > 1) return action('choose', { matches, link })
    const path = targetPath(note.path, link.target, link.syntax)
    if (!path) return toast('链接路径无效，请检查文件名。')
    action('new', { path, agentAllowed: note.agentAllowed && !note.sensitive })
  }
  async function onFiles(files) {
    if (!files?.length) return false
    let inserted = false
    await preventOverlap(async () => {
      const { assets } = await upload('assets', files)
      const body = assets.map((a) => (isEmbeddable(a.path) ? '!' : '') + '[[' + a.path + ']]').join('\n')
      // Browser navigation can outlive an in-flight upload. Never insert
      // private file links into the next note displayed in this desk.
      if (desk.current?.session !== session) {
        toast('文件已存入附件库。当前笔记已切换，未插入链接。')
        await load()
        return
      }
      desk.current.insert(body)
      inserted = true
      await load()
      await session.flush()
    })
    return inserted
  }
  function exportNote(write, success) {
    return preventOverlap(async () => {
      await write(state.text, { index, path: note.path, title: titleOf(note.path) })
      if (success) toast(success)
    })
  }
  async function action(kind, args = {}) {
    fail('')
    if (kind === 'quick') {
      if (session?.snapshot().restored) return toast('请先确认恢复的草稿。')
      if (!session?.snapshot().dirty && !running.current) return beginDraft()
      return preventOverlap(async () => {
        await session?.flush()
        beginDraft()
      })
    }
    function beginDraft() {
      const seed = emptyNote({
        id: crypto.randomUUID(),
        folder: args.folder ?? (filter.kind === 'folder' ? filter.name : ''),
        tag: filter.kind === 'tag' ? filter.name : '',
        agentAllowed: !!(catalog.agentEnabled && catalog.allowNew && !args.private),
        epoch: catalog.epoch,
      })
      seed.title = (args.title || '')
        .replace(/[\\/:*?"<>|#\[\]^]/g, ' ')
        .trim()
        .slice(0, 80)
      if (seed.tag) seed.markdown = '\n\n#' + seed.tag + '\n'
      creation.current = seed.id
      try {
        sessionStorage.setItem('soulstack.blank.' + seed.id, seed.epoch)
      } catch {}
      setFresh({ id: seed.id, epoch: seed.epoch, session: makeSession(seed, afterWrite) })
      show(null)
      navigate(seed.id)
    }
    if (kind === 'undo')
      return preventOverlap(async () => {
        await Promise.all([session?.flush(), secondary.session?.flush()])
        await api('notes/organize', undo)
        setUndo(null)
        await load()
        toast('已撤销整理')
      })
    if (kind === 'saveTemplate' || kind === 'extract' || kind === 'merge') {
      const range = kind === 'extract' ? args : args.range
      let offsets = {}
      if (range) {
        try {
          offsets = { from: rawOffset(state.text, range.from), to: rawOffset(state.text, range.to) }
        } catch (e) {
          return toast(e.message)
        }
      }
      const selection = range ? state.text.slice(offsets.from, offsets.to) : state.text
      if (kind === 'extract' && selection.replace(/\r\n?/g, '\n') !== args.selection)
        return toast('正文已改变，请重新选择。')
      return show({
        kind,
        source: state.text,
        ...args,
        ...offsets,
        selection,
        requestId: crypto.randomUUID(),
      })
    }
    if (kind === 'zen') return toggleZen()
    if (kind === 'access' && note.pending) {
      if (state.saving || state.dirty) return toast('请等待保存完成')
      if (!catalog.allowNew || !catalog.agentEnabled) return toast('新笔记默认私密，保存后可单独授权。')
      session.set({ note: { ...note, agentAllowed: !note.agentAllowed } })
      return
    }
    if (kind === 'compare') return show({ kind, source: session.snapshot().text })
    if (kind === 'save') {
      try {
        await session.flush()
        toast(session.snapshot().note.pending ? '输入正文后会自动保存' : '笔记已保存')
      } catch (e) {
        toast(e.message)
      }
      return
    }
    if (kind === 'copyLink') {
      try {
        await navigator.clipboard.writeText('[[' + note.path + ']]')
        toast('双链已复制')
      } catch {
        toast('复制失败，请检查剪贴板权限。')
      }
      return
    }
    if (kind === 'access') {
      if (!catalog.agentEnabled) return show({ kind: 'settings' })
      if (note.sensitive) return toast('疑似含有凭据，已拦截 Agent 访问。')
      if (!note.agentAllowed) return show({ kind: 'allow' })
      return preventOverlap(() => saveChange('update', { agentAllowed: false }))
    }
    if (kind === 'pin') return preventOverlap(() => saveChange('update', { pinned: !note.pinned }))
    if (kind === 'daily')
      return preventOverlap(async () => {
        await session?.flush()
        await create({ op: 'daily', date: args.date })
      })
    if (kind === 'download')
      return preventOverlap(async () => {
        const saved = await session.flush()
        download('/api/notes/' + saved.id + '/export')
      })
    const path =
      args.path ??
      (kind === 'copy'
        ? note.path + ' 副本'
        : ['rename', 'restore'].includes(kind)
          ? note.path
          : kind === 'new' && filter.kind === 'folder'
            ? filter.name + '/'
            : '')
    if (kind === 'batchAccess')
      return preventOverlap(async () => {
        await session?.flush()
        show({ kind })
      })
    if (kind === 'history')
      return preventOverlap(async () => {
        await session.flush()
        show({ kind })
      })
    show({ kind, path, requestId: crypto.randomUUID(), ...args })
  }
  async function submit(fields) {
    const { kind } = dialog
    await preventOverlap(async () => {
      const path = fields.path
      if (kind === 'organize') {
        await Promise.all([session?.flush(), secondary.session?.flush()])
        const result = await api('notes/organize', {
          op: 'organize',
          revision: catalog.revision,
          ids: dialog.ids,
          folder: fields.folder,
          archive: fields.archive,
          tag: fields.tag || undefined,
        })
        setUndo(result.undo)
        await load()
        toast('已整理 ' + result.affected + ' 篇笔记')
      } else if (kind === 'drafts') {
        const { item } = fields
        if (!fields.discard) {
          const result = await api('notes/organize', {
            op: 'quick',
            id: dialog.requestId,
            epoch: catalog.epoch,
            agentAllowed: false,
            title: '',
            folder: '',
            markdown: item.markdown,
          })
          await load()
          toast('已恢复私密副本「' + result.note.path + '」')
        }
        if (JSON.parse(localStorage.getItem(item.key))?.token === item.token)
          localStorage.removeItem(item.key)
      } else if (kind === 'saveTemplate') {
        await api('notes', {
          op: 'create',
          id: dialog.requestId,
          path: '模板/' + path,
          markdown: dialog.selection,
          agentAllowed: false,
        })
        await load()
        toast('已保存个人模板')
      } else if (kind === 'insertTemplate') {
        let content = fields.markdown
        if (fields.target) {
          const v = await api('notes/' + fields.target.id)
          if (v.version !== fields.target.version || v.deletedAt || v.epoch !== catalog.epoch)
            throw new Error('模板有变动，请重新选择。')
          if (note.agentAllowed && !v.agentAllowed && !fields.allowed)
            throw new Error('请确认 Agent 查阅范围。')
          const time = new Date().toLocaleTimeString('zh-CN', {
            timeZone: 'Asia/Shanghai',
            hour: '2-digit',
            minute: '2-digit',
          })
          content = v.markdown.replace(
            /\{\{(date|time|title)\}\}/g,
            (_, key) => ({ date: data.today, time, title: titleOf(note.path) })[key],
          )
        }
        const destination = session.snapshot().note
        if (
          desk.current?.session !== session ||
          destination.deletedAt ||
          destination.id !== note.id ||
          destination.epoch !== note.epoch ||
          destination.agentAllowed !== note.agentAllowed
        )
          throw new Error('目标笔记或查阅范围已改变，未插入模板。')
        desk.current.insert(content)
      } else if (kind === 'extract' || kind === 'merge') {
        const current = await session.flush()
        if (desk.current?.session !== session || current.markdown !== dialog.source)
          throw new Error('原文已改变，请重新选择。')
        const op =
          kind === 'extract'
            ? { from: dialog.from, to: dialog.to, path }
            : { target: fields.target.id, targetVersion: fields.target.version, allowCopy: fields.allowed }
        await secondary.session?.flush()
        const result = await api('notes/organize', {
          op: kind,
          choices: fields.choices,
          id: current.id,
          epoch: current.epoch,
          version: current.version,
          ...op,
        })
        session.replace(result.source)
        await load()
        navigate(result.note.id)
      } else if (kind === 'copy') {
        const source = session.snapshot()
        await create({
          op: 'create',
          id: dialog.requestId,
          path,
          markdown: dialog.source ?? source.text,
          agentAllowed: false,
        })
        if (source.error?.status === 409 || source.dirty) {
          const latest = await api('notes/' + source.note.id).catch(() => null)
          if (latest) session.replace(latest)
        }
      } else if (kind === 'compare') {
        const { remote, merged } = fields
        const result = await api('notes', {
          op: 'update',
          id: remote.id,
          version: remote.version,
          epoch: remote.epoch,
          markdown: merged,
        })
        session.replace(result.note)
        afterWrite(result)
        toast('已保存合并结果')
      } else if (kind === 'discard') {
        session.replace(await api('notes/' + note.id))
        await load()
      } else if (kind === 'batchAccess') {
        const { affected } = await api('notes', {
          op: 'batchAccess',
          revision: catalog.revision,
          ids: fields.ids,
          agentAllowed: fields.agentAllowed,
        })
        await load()
        toast('已更新 ' + affected + ' 篇笔记的访问权限')
        if (dialog.firstId) {
          display({ kind: 'all' })
          navigate(dialog.firstId)
        }
      } else if (kind === 'report') {
        if (fields.manage) {
          show({ ...dialog, kind: 'batchAccess' })
          return
        }
        if (dialog.firstId) {
          display({ kind: 'all' })
          navigate(dialog.firstId)
        }
      } else if (kind === 'export') {
        await session?.flush()
        download('/api/notes/export')
      } else if (kind === 'choose') {
        await session.flush()
        await follow(fields.entry, dialog.link)
      } else if (kind === 'new') {
        await session?.flush()
        let markdown = fields.markdown
        if (fields.templateSource) {
          const selected = fields.templateSource
          const template = await api('notes/' + selected.value)
          if (
            template.deletedAt ||
            template.version !== selected.version ||
            template.epoch !== selected.epoch
          )
            throw Object.assign(new Error('模板已变动，请重新选择模板并核对访问设置。'), { status: 409 })
          const time = new Date().toLocaleTimeString('zh-CN', {
            timeZone: 'Asia/Shanghai',
            hour: '2-digit',
            minute: '2-digit',
          })
          markdown = template.markdown.replace(
            /\{\{(date|time|title)\}\}/g,
            (_, key) => ({ date: data.today, time, title: titleOf(path) })[key],
          )
        }
        if (filter.kind === 'tag') markdown = markdown + '\n\n#' + filter.name + '\n'
        await create({ op: 'create', id: dialog.requestId, path, markdown, agentAllowed: fields.allow })
      } else if (kind === 'rename') {
        const { affected } = await saveChange('update', { path })
        if (affected > 1) toast('已同步更新 ' + (affected - 1) + ' 篇关联笔记')
      } else if (kind === 'allow') await saveChange('update', { agentAllowed: true })
      else if (kind === 'trash') {
        await saveChange('trash')
        select(null)
        display({ kind: 'all' })
        go('notes')
        reveal()
        toast('已移入笔记回收站')
      } else if (kind === 'restore') {
        await saveChange('restore', { path })
        display({ kind: 'all' })
      } else if (kind === 'purge') {
        await saveChange('purge', { confirm: path })
        select(null)
        go('notes')
        reveal()
      } else if (kind === 'history') {
        if ('copy' in fields) {
          show({
            kind: 'copy',
            source: fields.copy,
            path: note.path + ' 历史副本',
            requestId: crypto.randomUUID(),
          })
          return
        }
        await saveChange('restoreVersion', { historyVersion: fields.historyVersion })
      } else if (kind === 'convert') {
        const current = await session.flush()
        const { note: updated } = await api('notes/task', {
          id: current.id,
          version: current.version,
          epoch: current.epoch,
          line: dialog.task.line,
        })
        session.replace(updated)
        await Promise.all([load(), refresh(true)])
        toast('已创建待办，预览中可打开')
      } else if (kind === 'import') {
        await session?.flush()
        const result = await upload('import', fields.files)
        await load()
        show({ kind: 'report', ...result })
        return
      } else if (!fields.leave) {
        const current = await session?.flush()
        const body =
          kind === 'settings'
            ? { op: 'settings', allowNew: fields.allow, agentEnabled: fields.agentEnabled }
            : kind === 'folder'
              ? { op: 'addFolder', path }
              : kind === 'assets'
                ? { op: 'removeAsset', id: fields.asset.id, confirm: fields.asset.path }
                : fields.remove
                  ? { op: 'removeFolder', path: dialog.path }
                  : { op: 'moveFolder', from: dialog.path, to: path }
        const revision =
          current && current.version !== meta?.version ? (await api('notes')).revision : catalog.revision
        await api('notes', { ...body, revision })
        await load()
        if (['folder', 'moveFolder'].includes(kind)) {
          if (dialog.tree && !fields.remove) revealFolder({ path })
          display(fields.remove || dialog.tree ? { kind: 'all' } : { kind: 'folder', name: path })
        }
      }
      show(null)
    }, true)
  }
  if (!catalog)
    return (
      <div className="nt-empty">
        {failure || '打开笔记库…'}
        {failure && <button onClick={load}>重试</button>}
      </div>
    )
  const deskVisible = active && !pageError
  return (
    <div
      className={
        'nt-shell' +
        (appFull || zen ? ' nt-immersive' : '') +
        (zen ? ' nt-zen' : '') +
        (sidebar ? '' : ' nt-hide-list') +
        (mobileList && !zen ? ' nt-mobile-library' : '')
      }
      aria-busy={busy}
    >
      {failure && (
        <button type="button" className="nt-offline" onClick={load}>
          笔记库连接中断，点击重试
        </button>
      )}
      {zen && (
        <Tool
          className="nt-tool nt-exit-zen"
          icon={Minimize}
          label="退出专注写作"
          title="退出专注写作（Esc）"
          onClick={toggleZen}
        />
      )}
      <LibrarySidebar
        screenControls={<NoteScreenButtons screen={screen} library />}
        key={catalog.epoch}
        {...{
          treeFolder,
          catalog,
          tags,
          query,
          setQuery,
          filter,
          setFilter,
          active,
          open,
          action,
          today: data.today,
          searchRef,
        }}
        hide={() => {
          setSidebar(false)
          setMobileList(false)
        }}
      />
      <div className="nt-main-stack">
        <TabBar {...{ tabs, index, open, action }}>
          <NoteScreenButtons screen={screen} />
        </TabBar>
        {undo && (
          <div className="nt-row nt-undo">
            已整理 {undo.entries.length} 篇笔记<button onClick={() => action('undo')}>撤销整理</button>
            <button onClick={() => setUndo(null)}>完成</button>
          </div>
        )}
        <div className="nt-panes">
          {deskVisible && state ? (
            <React.Suspense
              fallback={
                <div className="nt-welcome" role="status">
                  正在加载编辑器…
                </div>
              }
            >
              <NotesDesk
                key={active}
                ref={bindDesk}
                {...{
                  session,
                  state,
                  zen,
                  segmentId,
                  open,
                  action,
                  onOpen,
                  onFiles,
                  exportNote,
                  index,
                  catalog,
                  tags,
                  showSidebar: reveal,
                  sidebar,
                  busy,
                }}
                setTag={(name) => {
                  display({ kind: 'tag', name })
                  reveal()
                }}
              />
            </React.Suspense>
          ) : (
            <div className="nt-welcome">
              <button className="nt-link" onClick={reveal}>
                查看笔记目录
              </button>
              {pageError ? (
                <p role="alert">{pageError}</p>
              ) : active ? (
                <p>正在读取笔记…</p>
              ) : (
                <Empty action={action} />
              )}
            </div>
          )}
          {secondary.state && !secondary.state.note.deletedAt && (
            <React.Suspense
              fallback={
                <div className="nt-reference" role="status">
                  正在加载并排笔记…
                </div>
              }
            >
              <ReferenceDesk
                key={tabs.split}
                {...secondary}
                {...{ tabs, index, tags, open, action, toast, busy }}
              />
            </React.Suspense>
          )}
        </div>
      </div>
      {dialog && (
        <React.Suspense
          fallback={
            <NoteDialog title="笔记" close={close}>
              <span role="status">正在加载…</span>
            </NoteDialog>
          }
        >
          <NoteDialogHost
            key={dialog.kind}
            {...{
              catalog,
              dialog,
              note,
              session,
              index,
              close,
              submit,
              busy,
              error,
              tabs,
              open,
              action,
              load,
            }}
          />
        </React.Suspense>
      )}
    </div>
  )
}
