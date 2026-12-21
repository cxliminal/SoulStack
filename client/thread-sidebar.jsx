import React, { useEffect, useMemo, useRef, useState, useDeferredValue } from 'react'
import {
  Archive,
  ArchiveRestore,
  ArrowDown,
  ArrowUp,
  ArrowUpDown,
  Bell,
  Check,
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  CircleAlert,
  Copy,
  Ellipsis,
  Folder,
  FolderOpen,
  FolderPlus,
  Inbox,
  Layers,
  Mail,
  MailOpen,
  MessageSquare,
  PanelLeftClose,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Search,
  SquareCheck,
  SquarePen,
  Trash2,
  X,
} from 'lucide-react'
import { providerInfo } from '../shared/providers.mjs'
import { modeInfo } from '../shared/agent-modes.mjs'
import {
  threadGroups,
  threadSorts,
  activityFilters,
  searchThreads,
  placeRelative,
} from '../shared/thread-list.mjs'
import { useStack, go, api } from './common'
import { LiquidSelection } from './liquid'
import { useAnchoredPopover } from './anchored-popover'
import { ThreadDialog } from './thread-dialog'
import './thread-sidebar.css'

const views = { all: '全部', projects: '项目', sections: '分区', activity: '活动' }
const emptySidebar = { projectIds: [], sections: [], threadIds: [], archived: [] }
const settingsKey = 'soulstack.thread-list.v1'
function readSettings() {
  let prefs
  try {
    prefs = JSON.parse(localStorage.getItem(settingsKey))
  } catch {}
  return {
    view: Object.keys(views).includes(prefs?.view) ? prefs.view : 'all',
    sort: Object.keys(threadSorts).includes(prefs?.sort) ? prefs.sort : 'activity',
    folded: Array.isArray(prefs?.folded) ? prefs.folded : [],
  }
}
const timeFormat = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
function shortTime(value) {
  const date = new Date(value)
  if (!Number.isFinite(+date)) return ''
  const now = new Date()
  if (date.toDateString() === now.toDateString()) return timeFormat.format(date)
  return (
    (now.getFullYear() === date.getFullYear() ? '' : date.getFullYear() + '/') +
    (date.getMonth() + 1) +
    '/' +
    date.getDate()
  )
}

function IconButton({ label, icon: Icon, ...props }) {
  return (
    <button type="button" className="ts-icon" title={label} aria-label={label} {...props}>
      <Icon size={16} />
    </button>
  )
}
function Options({ menu, dismiss }) {
  const popup = useRef(null)
  const anchor = useRef(menu.anchor)
  useAnchoredPopover({ anchor, popup, dismiss, sheet: true, initialFocus: 'button:enabled' })
  function keydown(e) {
    const buttons = [...popup.current.querySelectorAll('button:enabled')]
    const i = buttons.indexOf(document.activeElement)
    const idx = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: buttons.length - 1 }[e.key]
    if (typeof idx !== 'number') return
    e.preventDefault()
    buttons[(idx + buttons.length) % buttons.length]?.focus()
  }
  return (
    <div
      ref={popup}
      className="ts-options"
      role="group"
      aria-label={menu.title}
      popover="auto"
      onKeyDown={keydown}
    >
      <strong>{menu.title}</strong>
      {menu.actions.map(({ icon: Icon, label, run, disabled, checked, danger }, i) => (
        <button
          key={i}
          type="button"
          disabled={disabled}
          aria-pressed={checked}
          data-danger={danger}
          onClick={() => {
            dismiss()
            run()
          }}
        >
          <Icon size={15} />
          {label}
          {checked && <Check size={15} />}
        </button>
      ))}
    </div>
  )
}

function ThreadItem({ item, active, meta, match, groupLabel, selected, archive, open, options, drag }) {
  const { running, pending, unread, failed } = meta || {}
  const mode = item.agentMode && item.agentMode !== 'readonly' ? modeInfo(item.agentMode).label : null
  const status = running
    ? item.nativeActive
      ? '原生运行中'
      : '回复中'
    : failed
      ? '失败'
      : unread
        ? '未读'
        : ''
  const when = archive ? item.archivedAt : item.lastActivityAt || item.updatedAt || item.createdAt
  const Marker = archive ? Archive : item.pinnedAt ? Pin : failed ? CircleAlert : MessageSquare
  return (
    <div
      {...drag}
      data-id={item.id}
      className={'thread-item' + (active ? ' active' : '')}
      data-selected={selected}
      data-unread={!!unread}
      onContextMenu={(e) => {
        if (selected == null) {
          e.preventDefault()
          options(e.currentTarget.querySelector('.ts-icon'))
        }
      }}
    >
      {active && <LiquidSelection group="thread-selection" />}
      <button
        type="button"
        className="thread-select"
        onClick={open}
        aria-current={active ? 'page' : undefined}
        aria-pressed={selected}
        title={[item.title, match?.snippet, groupLabel, when && new Date(when).toLocaleString('zh-CN')]
          .filter(Boolean)
          .join('\n')}
      >
        {selected != null ? (
          <span className="ts-check">{selected && <Check size={13} />}</span>
        ) : (
          <span className="ts-marker" data-running={running} data-failed={failed}>
            {running || unread ? <i /> : <Marker size={14} />}
          </span>
        )}
        <span className="ts-text">
          <span className="thread-title">{item.title}</span>
          <span className="thread-meta">
            {pending > 0 && <span className="thread-pending">{pending} 待批</span>}
            <span className="truncate">
              {archive
                ? '恢复对话'
                : match?.snippet ||
                  [
                    status,
                    groupLabel || mode || providerInfo(item.provider).shortLabel,
                    !status && !pending && (item.turnCount || 0) + ' 轮',
                  ]
                    .filter(Boolean)
                    .join(' · ')}
            </span>
            <time>{shortTime(when)}</time>
          </span>
        </span>
      </button>
      {selected == null && (
        <IconButton
          label={(archive ? '恢复 ' : '更多操作 ') + item.title}
          icon={archive ? ArchiveRestore : Ellipsis}
          onClick={(e) => options(e.currentTarget)}
        />
      )}
    </div>
  )
}

// Keep only the area around a deep link mounted. Filtering, select-all and
// reordering still operate on the complete group, including hidden pages.
function ThreadWindow({ rows, current, children }) {
  const size = 40
  const index = current ? rows.findIndex((t) => t.id === current) : -1
  const page = Math.floor(Math.max(0, index) / size)
  const [range, setRange] = useState({ first: page, last: page })
  const outside = page < range.first || page > range.last
  useEffect(() => {
    if (outside) setRange({ first: page, last: page })
  }, [page, outside])
  const start = (outside ? page : range.first) * size
  const end = Math.min(rows.length, ((outside ? page : range.last) + 1) * size)
  function expand(direction) {
    setRange(({ first, last }) =>
      direction === 'before' ? { first: first - 1, last } : { first, last: last + 1 },
    )
  }
  return (
    <>
      {start > 0 && (
        <button type="button" className="ts-start" onClick={() => expand('before')}>
          显示前 {Math.min(size, start)} 条
        </button>
      )}
      {rows.slice(start, end).map(children)}
      {end < rows.length && (
        <button type="button" className="ts-start" onClick={() => expand('after')}>
          显示更多 · 还有 {rows.length - end} 条
        </button>
      )}
    </>
  )
}

export function ThreadSidebar({ onClose, onOpen }) {
  const {
    activeChat,
    threadActivity: activity,
    projects,
    data,
    createThread,
    renameThread,
    deleteThread,
    refresh,
    toast,
  } = useStack()
  const { threads, activeThread } = activeChat
  const sidebar = data.threadSidebar || emptySidebar
  const [prefs, setPrefs] = useState(readSettings)
  const [archive, setArchive] = useState(false)
  const [filter, setFilter] = useState('active')
  const previousView = useRef('all')
  const [query, setQuery] = useState('')
  const [menu, setMenu] = useState(null)
  const [dialog, setDialog] = useState(null)
  const [selected, setSelected] = useState(null)
  const [busy, setBusy] = useState(false)
  const [drop, setDrop] = useState(null)
  const dragged = useRef(null)
  const list = useRef(null)
  const search = useRef(null)
  const view = archive ? 'archive' : prefs.view
  const grouped = view === 'projects' || view === 'sections'
  const term = useDeferredValue(query.trim())
  const hits = useMemo(
    () => searchThreads(term, archive ? [] : data.conversations),
    [term, data.conversations, archive],
  )
  const groups = useMemo(
    () =>
      threadGroups({
        threads,
        sidebar,
        projects,
        byId: activity.byId,
        view,
        sort: prefs.sort,
        filter,
        query: term,
        hits,
      }),
    [threads, sidebar, projects, activity.byId, view, prefs.sort, filter, term, hits],
  )
  const count = threads.filter((t) => activity.byId.get(t.id)?.active).length
  const shown = groups.flatMap((g) => g.rows)
  const selection = new Set(selected)
  const checked = selected ? shown.filter((t) => selection.has(t.id)) : []
  const collapsed = (group) => !term && !archive && prefs.folded.includes(group.key)
  const folded = groups.length > 0 && groups.every(collapsed)
  const projectNames = new Map(projects.map((p) => [p.id, p.title]))
  const sectionNames = new Map(sidebar.sections.map((s) => [s.id, s.title]))
  useEffect(() => {
    try {
      localStorage.setItem(settingsKey, JSON.stringify(prefs))
    } catch {}
  }, [prefs])
  useEffect(() => {
    list.current.scrollTop = 0
  }, [view, filter, term, prefs.sort])
  useEffect(() => {
    list.current.querySelector('.thread-item.active')?.scrollIntoView({ block: 'nearest' })
  }, [activeThread?.id, view, prefs.sort])
  function setting(changes) {
    setPrefs((p) => ({ ...p, ...changes }))
  }
  function changeView(next) {
    setArchive(next === 'archive')
    if (next === 'activity' && prefs.view !== 'activity') previousView.current = prefs.view
    if (next !== 'archive') setting({ view: next })
    setFilter('active')
    setSelected(null)
    setQuery('')
    setMenu(null)
  }
  function fold(keys, hide) {
    setPrefs((p) => ({
      ...p,
      folded: hide ? [...new Set([...p.folded, ...keys])] : p.folded.filter((k) => !keys.includes(k)),
    }))
  }
  function dismiss(restore = true) {
    if (restore) menu?.anchor.focus({ preventScroll: true })
    setMenu(null)
  }
  function showMenu(anchor, title, actions) {
    if (anchor === menu?.anchor) return dismiss()
    setMenu({ anchor, title, actions })
  }
  function openDialog(op, item) {
    setDialog({ op, item })
  }
  function move(items) {
    setDialog({ op: 'move', items })
  }
  function report(err) {
    toast(err.message || '操作失败，请重试')
  }
  async function organize(body) {
    try {
      const result = await api('thread-sidebar', body)
      await refresh()
      return result
    } catch (error) {
      if ([404, 409].includes(error.status)) await refresh()
      throw error
    }
  }
  function place(body) {
    organize({ op: 'place', ...body })
      .then(() => setSelected(null))
      .catch(report)
  }
  function pin(items, enabled) {
    place({ ids: items.map((t) => t.id), pinned: enabled })
    if (enabled) fold(['pinned'], false)
  }
  async function submit(body) {
    if (body.op === 'rename') {
      if (!(await renameThread(body.id, body.title))) throw Error('重命名失败，请检查名称后再试。')
      return
    }
    if (body.op === 'delete') {
      if (!(await deleteThread(body.id))) throw Error('无法删除。请先结束运行并处理待审批提案。')
      return
    }
    const result = await organize(body)
    if (body.op === 'createSection') changeView('sections')
    if (['createProject', 'addProject'].includes(body.op)) changeView('projects')
    if (body.op === 'place') {
      setSelected(null)
      if (body.projectId !== undefined) fold(['projects:' + (body.projectId || 'none')], false)
      if (body.sectionId !== undefined) fold(['sections:' + (body.sectionId || 'none')], false)
      toast('已更新对话归属')
    }
    if (['createProject', 'addProject', 'createSection'].includes(body.op)) {
      const id = body.op === 'addProject' ? body.id : result.id
      requestAnimationFrame(() =>
        list.current?.querySelector('[data-group-id="' + id + '"]')?.scrollIntoView({ block: 'nearest' }),
      )
    }
  }
  async function toggleArchive(item, restore = false) {
    try {
      await api('threads/' + item.id, { op: restore ? 'restore' : 'archive' })
      const next = threads.find((t) => t.id !== item.id)
      await refresh()
      if (restore) {
        changeView('all')
        fold(['pinned', 'other'], false)
        go('chat/' + item.id)
        onClose()
      } else if (activeThread?.id === item.id) go(next ? 'chat/' + next.id : 'chat')
      toast(restore ? '已恢复对话' : '对话已归档，可在「已归档」中恢复')
    } catch (e) {
      report(e)
    }
  }
  async function create(group) {
    if (busy) return
    setBusy(true)
    const placement = group?.id ? { [group.field]: group.id } : {}
    const created = await createThread(undefined, 'readonly', false, placement)
    setBusy(false)
    if (!created) return
    if (!group) changeView('all')
    else setSelected(null)
    fold([group?.key || 'other'], false)
    onClose()
    setTimeout(() => document.querySelector('.composer textarea')?.focus(), 60)
  }

  function saveOrder(kind, ids) {
    organize({ op: 'order', kind, ids })
      .then(() => {
        if (kind === 'threads') setting({ sort: 'manual' })
      })
      .catch(report)
  }
  function reorder(kind, items, from, to, after) {
    const ids = items.map((item) => item.id)
    const next = placeRelative(ids, from, to, after)
    if (next !== ids) saveOrder(kind, next)
  }
  const orderedGroups = groups.filter((g) => g.id)
  function orderActions(kind, items, id) {
    const i = items.findIndex((item) => item.id === id)
    return [-1, 1].map((dir) => ({
      icon: dir === 1 ? ArrowDown : ArrowUp,
      label:
        (dir === 1 ? '下移' : '上移') + (kind === 'threads' && prefs.sort !== 'manual' ? '并手动排序' : ''),
      disabled: !items[i + dir],
      run: () => reorder(kind, items, id, items[i + dir].id, dir === 1),
    }))
  }
  function dragProps(group, item) {
    if (archive || term || selected || view === 'activity') return {}
    const key = item?.id || group.key
    const canDrag = !!(item || group.id)
    return {
      draggable: canDrag,
      'data-drop': drop?.key === key ? drop.edge : undefined,
      onDragStart(e) {
        if (!canDrag) return
        e.stopPropagation()
        dragged.current = { item, group }
        e.dataTransfer.setData('text/plain', item?.title || group.title)
        e.dataTransfer.effectAllowed = 'move'
      },
      onDragEnd() {
        dragged.current = null
        setDrop(null)
      },
      onDragLeave(e) {
        if (!e.currentTarget.contains(e.relatedTarget))
          setDrop((current) => (current?.key === key ? null : current))
      },
      onDragOver(e) {
        const source = dragged.current
        if (!source) return
        const same = source.group.key === group.key
        const transfer = source.item && !same && group.field
        if (
          !transfer &&
          (source.item ? !item || !same || source.item.id === item.id : item || !group.id || same)
        )
          return
        e.preventDefault()
        e.stopPropagation()
        const bounds = e.currentTarget.getBoundingClientRect()
        setDrop({
          key,
          edge: transfer ? 'into' : e.clientY < bounds.top + bounds.height / 2 ? 'before' : 'after',
        })
      },
      onDrop(e) {
        const source = dragged.current
        if (!source) return
        e.preventDefault()
        e.stopPropagation()
        setDrop(null)
        dragged.current = null
        const rect = e.currentTarget.getBoundingClientRect()
        const after = e.clientY > rect.top + rect.height / 2
        if (source.item && source.group.key !== group.key && group.field) {
          place({ id: source.item.id, [group.field]: group.id })
          fold([group.key], false)
        } else if (item && source.item && source.group.key === group.key) {
          reorder('threads', group.rows, source.item.id, item.id, after)
        } else if (!item && !source.item && group.id) {
          reorder(view, orderedGroups, source.group.id, group.id, after)
        }
      },
    }
  }
  const addActions = [
    { icon: FolderPlus, label: '新建项目', run: () => openDialog('createProject') },
    {
      icon: FolderOpen,
      label: '添加已有项目',
      run: () => openDialog('addProject'),
      disabled: !projects.some((p) => !sidebar.projectIds.includes(p.id)),
    },
    { icon: Layers, label: '新建分区', run: () => openDialog('createSection') },
  ]
  function groupMenu(anchor, g) {
    const project = view === 'projects'
    showMenu(anchor, g.title, [
      { icon: SquarePen, label: '在此新建对话', run: () => create(g) },
      ...(project
        ? [{ icon: FolderOpen, label: '打开项目', run: () => go('project/' + g.id) }]
        : [{ icon: Pencil, label: '重命名分区', run: () => openDialog('renameSection', g) }]),
      ...orderActions(view, orderedGroups, g.id),
      {
        icon: project ? PanelLeftClose : Trash2,
        label: project ? '从侧栏移除' : '删除分区',
        danger: !project,
        run: () => openDialog(project ? 'removeProject' : 'removeSection', g),
      },
    ])
  }
  function threadMenu(anchor, t, g) {
    if (archive) return toggleArchive(t, true)
    const info = activity.byId.get(t.id)
    const project = projectNames.get(t.projectId)
    showMenu(anchor, t.title, [
      {
        icon: t.pinnedAt ? PinOff : Pin,
        label: t.pinnedAt ? '取消置顶' : '置顶对话',
        run: () => pin([t], !t.pinnedAt),
      },
      {
        icon: info?.unread ? MailOpen : Mail,
        label: info?.unread ? '标为已读' : '标为未读',
        run: () => (info?.unread ? activity.markRead(t.id) : activity.markUnread(t.id)),
      },
      { icon: Layers, label: '移动到项目或分区', run: () => move([t]) },
      ...(project ? [{ icon: FolderOpen, label: '打开项目', run: () => go('project/' + t.projectId) }] : []),
      { icon: Pencil, label: '重命名对话', run: () => openDialog('rename', t) },
      {
        icon: Copy,
        label: '复制对话链接',
        run: async () => {
          const url = location.origin + location.pathname + '#chat/' + t.id
          try {
            await navigator.clipboard.writeText(url)
            toast('已复制本机对话链接')
          } catch {
            toast(url)
          }
        },
      },
      ...(!term && view !== 'activity' && g.rows.length > 1 ? orderActions('threads', g.rows, t.id) : []),
      { icon: Archive, label: '归档对话', run: () => toggleArchive(t) },
      { icon: Trash2, label: '删除对话', danger: true, run: () => openDialog('delete', t) },
    ])
  }
  useEffect(() => {
    const shortcut = (e) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.repeat ||
        !(e.metaKey || e.ctrlKey) ||
        !e.altKey ||
        document.querySelector('dialog[open],.focus-overlay,[data-page-surface],.ts-options')
      )
        return
      if (e.code === 'KeyU') {
        e.preventDefault()
        changeView(view === 'activity' ? previousView.current : 'activity')
        if (matchMedia('(max-width:960px)').matches) onOpen()
      }
      if (e.code === 'KeyP' && activeThread) {
        e.preventDefault()
        pin([activeThread], !activeThread.pinnedAt)
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })

  function openThread(t) {
    if (archive) return toggleArchive(t, true)
    if (selected) {
      setSelected((current) =>
        current.includes(t.id) ? current.filter((id) => id !== t.id) : [...current, t.id],
      )
      return
    }
    const turnId = hits.get(t.id)?.turnId
    activity.markRead(t.id)
    go('chat/' + t.id + (turnId ? '/' + turnId : ''))
    onClose()
  }
  return (
    <aside id="thread-panel" className="thread-pane ts-pane lens" aria-label="对话列表">
      <div className="thread-pane-head">
        <h2>对话</h2>
        <div className="ts-create">
          <button type="button" className="thread-new" disabled={busy} onClick={() => create()}>
            <SquarePen size={15} />
            新建对话
          </button>
          <IconButton
            label="新建项目或分区"
            icon={ChevronDown}
            onClick={(e) => showMenu(e.currentTarget, '组织对话', addActions)}
          />
        </div>
      </div>
      <div className="ts-find">
        <div>
          <Search size={15} />
          <input
            ref={search}
            aria-label="搜索对话"
            value={query}
            maxLength={200}
            placeholder={archive ? '搜索已归档的标题' : '搜索标题、消息、附件'}
            onChange={(e) => {
              setQuery(e.target.value)
              setSelected(null)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'Escape' && query) {
                e.preventDefault()
                setQuery('')
              }
              if (e.key === 'Enter' && term === query.trim() && term && shown[0] && !archive)
                openThread(shown[0])
            }}
          />
          {query && (
            <IconButton
              icon={X}
              label="清空搜索"
              onClick={() => {
                setQuery('')
                search.current.focus()
              }}
            />
          )}
        </div>
        {!archive && (
          <IconButton
            label={'对话排序 · ' + threadSorts[prefs.sort]}
            icon={ArrowUpDown}
            onClick={(e) =>
              showMenu(
                e.currentTarget,
                '对话排序',
                Object.entries(threadSorts).map(([key, label]) => ({
                  label,
                  icon:
                    key === 'activity'
                      ? Bell
                      : key === 'created'
                        ? MessageSquare
                        : key === 'title'
                          ? Pencil
                          : ArrowUpDown,
                  checked: prefs.sort === key,
                  run: () => setting({ sort: key }),
                })),
              )
            }
          />
        )}
      </div>
      <div className="ts-tabs" role="group" aria-label="对话视图">
        {Object.entries(views).map(([key, label]) => (
          <button
            type="button"
            key={key}
            aria-label={label}
            aria-pressed={key === view && !term}
            title={key === 'activity' ? '活动视图 · ⌘⌥U' : label}
            onClick={() => changeView(key)}
          >
            {label}
            {key === 'activity' && count > 0 && <span>{count > 99 ? '99+' : count}</span>}
          </button>
        ))}
      </div>
      {grouped && !term && (
        <div className="ts-toolbar">
          <button
            type="button"
            onClick={() => openDialog(view === 'projects' ? 'createProject' : 'createSection')}
          >
            <Plus size={14} />
            {view === 'projects' ? '新建项目' : '新建分区'}
          </button>
          {view === 'projects' && !addActions[1].disabled && (
            <button type="button" onClick={addActions[1].run}>
              添加已有项目
            </button>
          )}
          <IconButton
            label={folded ? '全部展开' : '全部折叠'}
            icon={folded ? ChevronsUpDown : ChevronsDownUp}
            onClick={() =>
              fold(
                groups.map((g) => g.key),
                !folded,
              )
            }
          />
        </div>
      )}
      {view === 'activity' && !term && (
        <div className="ts-toolbar">
          <select
            aria-label="活动筛选"
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value)
              setSelected(null)
            }}
          >
            {Object.entries(activityFilters).map(([value, label]) => (
              <option value={value} key={value}>
                {label} · {threads.filter((t) => activity.byId.get(t.id)?.[value]).length}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!threads.some((t) => activity.byId.get(t.id)?.unread)}
            onClick={() => activity.markAllRead()}
          >
            全部已读
          </button>
        </div>
      )}
      <div className="thread-list" ref={list} aria-busy={term !== query.trim()}>
        {groups.map((g) => (
          <section key={g.key} data-group-id={g.id} className="ts-group">
            <div
              className="ts-group-head"
              {...dragProps(g)}
              onContextMenu={
                g.id
                  ? (e) => {
                      e.preventDefault()
                      groupMenu(e.currentTarget.querySelector('button:last-child'), g)
                    }
                  : undefined
              }
            >
              {term || archive ? (
                <strong>
                  {g.title} · {g.rows.length}
                </strong>
              ) : (
                <button
                  type="button"
                  className="ts-collapse"
                  aria-label={g.title}
                  aria-expanded={!collapsed(g)}
                  onClick={() => fold([g.key], !collapsed(g))}
                >
                  {collapsed(g) ? <ChevronRight size={13} /> : <ChevronDown size={13} />}
                  {g.id && (g.field === 'projectId' ? <Folder size={15} /> : <Layers size={14} />)}
                  {g.key === 'pinned' && <Pin size={13} />}
                  <span className="truncate">{g.title}</span>
                  <small>{g.rows.length}</small>
                </button>
              )}
              {!!g.id && (
                <>
                  <IconButton
                    label={'在「' + g.title + '」新建对话'}
                    icon={Plus}
                    disabled={busy}
                    onClick={() => create(g)}
                  />
                  <IconButton
                    label={'管理 ' + g.title}
                    icon={Ellipsis}
                    onClick={(e) => groupMenu(e.currentTarget, g)}
                  />
                </>
              )}
            </div>
            {!collapsed(g) && (
              <>
                {!g.rows.length && g.id && (
                  <button type="button" className="ts-start" onClick={() => create(g)}>
                    开始第一条对话
                  </button>
                )}
                <ThreadWindow key={term} rows={g.rows} current={term ? null : activeThread?.id}>
                  {(t) => (
                    <ThreadItem
                      key={t.id}
                      item={t}
                      meta={activity.byId.get(t.id)}
                      active={!archive && t.id === activeThread?.id}
                      archive={archive}
                      match={hits.get(t.id)}
                      groupLabel={[
                        (view !== 'projects' || term) && projectNames.get(t.projectId),
                        (view !== 'sections' || term) && sectionNames.get(t.sectionId),
                      ]
                        .filter(Boolean)
                        .join(' / ')}
                      selected={selected ? selection.has(t.id) : undefined}
                      open={() => openThread(t)}
                      options={(anchor) => threadMenu(anchor, t, g)}
                      drag={dragProps(g, t)}
                    />
                  )}
                </ThreadWindow>
              </>
            )}
          </section>
        ))}
        {!shown.length && (!grouped || term || !orderedGroups.length) && (
          <div className="thread-empty">
            <Inbox size={23} strokeWidth={1.5} />
            <span>
              {term
                ? '没有找到匹配的对话'
                : archive
                  ? '暂无已归档的对话'
                  : view === 'activity'
                    ? filter === 'active'
                      ? '暂时没有需要关注的对话'
                      : '暂无这类活动'
                    : view === 'projects'
                      ? '添加项目后，可在项目下新建对话。'
                      : view === 'sections'
                        ? '用分区整理不同项目的对话。'
                        : '发送第一条消息后，对话会保存在这里。'}
            </span>
          </div>
        )}
      </div>
      <div className="ts-foot">
        {selected ? (
          <>
            <button
              type="button"
              onClick={() => setSelected(checked.length === shown.length ? [] : shown.map((t) => t.id))}
            >
              {checked.length === shown.length ? '全不选' : '全选'}
            </button>
            <button type="button" disabled={!checked.length} onClick={() => move(checked)}>
              移动 {checked.length} 条
            </button>
            <button type="button" onClick={() => setSelected(null)}>
              取消
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              aria-pressed={archive}
              onClick={() => changeView(archive ? prefs.view : 'archive')}
            >
              <Archive size={14} />
              {archive ? '返回列表' : '已归档'}
              {!archive && <span>{sidebar.archived.length}</span>}
            </button>
            {!archive && (
              <button type="button" disabled={!shown.length} onClick={() => setSelected([])}>
                <SquareCheck size={14} />
                多选
              </button>
            )}
          </>
        )}
      </div>
      {menu && <Options key={menu.title} menu={menu} dismiss={dismiss} />}
      {dialog && (
        <ThreadDialog
          action={dialog}
          projects={projects}
          sidebar={sidebar}
          onClose={() => setDialog(null)}
          onSubmit={submit}
        />
      )}
    </aside>
  )
}
