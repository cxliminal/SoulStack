import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  Archive,
  Inbox,
  BookCopy,
  LayoutList,
  History,
  FileWarning,
  ListFilter,
  SquareCheck,
  ChevronRight,
  ArrowDownToLine,
  ArrowUpFromLine,
  CalendarPlus,
  ChevronDown,
  Check,
  Ellipsis,
  FileText,
  Folder,
  FolderPlus,
  FolderTree,
  List,
  LocateFixed,
  ChevronsDownUp,
  ChevronsUpDown,
  Hash,
  Library,
  Link2,
  ListChecks,
  LockKeyhole,
  NotebookPen,
  PanelLeftClose,
  PenLine,
  Pin,
  Plus,
  Search,
  Settings2,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react'
import { NoteFileTree, useTreeExpansion } from './note-file-tree'
import { buildNoteTree } from './note-tree.mjs'
import { readNoteSetting, storeNoteSetting } from './note-workbench.mjs'
import { FilterPicker } from './note-filters'
import { api } from './common'
import { folderOf, inFilter, titleOf } from '../shared/note-catalog.mjs'

export function Tool({ label, icon: Icon, size = 16, children, active = false, ...other }) {
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      className={'nt-tool' + (active ? ' selected' : '')}
      {...other}
    >
      {Icon && <Icon size={size} />}
      {children}
    </button>
  )
}

export function Menu({ label, icon = Ellipsis, children, align = 'right' }) {
  const ref = useRef(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!open) return
    const outside = (e) => {
      if (!ref.current?.contains(e.target)) setOpen(false)
    }
    const escape = (e) => {
      if (e.key === 'Escape') {
        setOpen(false)
        ref.current?.querySelector('button')?.focus()
      }
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside, true)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside, true)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  return (
    <div className="nt-menu" ref={ref}>
      <Tool label={label} icon={icon} onClick={() => setOpen((v) => !v)} active={open} aria-expanded={open} />
      {open && (
        <div
          className={'nt-popup nt-' + align}
          onClick={(e) => {
            if (e.target.closest('button,a')) setOpen(false)
          }}
        >
          {children}
        </div>
      )}
    </div>
  )
}

export function NoteDialog({ title, close, children }) {
  const ref = useRef(null)
  useLayoutEffect(() => {
    const el = ref.current
    el.showModal()
    const initial = el.querySelector('[data-initial]')
    initial?.focus()
    if (initial?.dataset.append) initial.setSelectionRange(initial.value.length, initial.value.length)
    else initial?.select?.()
    return () => el.close()
  }, [])
  return createPortal(
    <dialog
      ref={ref}
      aria-label={title}
      className="nt-dialog"
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      onClick={(e) => {
        if (e.target === ref.current) close()
      }}
    >
      <div className="nt-dialog-content">
        <header>
          <h2>{title}</h2>
          <Tool icon={X} label="关闭" onClick={close} />
        </header>
        {children}
      </div>
    </dialog>,
    document.body,
  )
}

export function noteTags(pages) {
  const counts = new Map()
  for (const page of pages)
    if (!page.deletedAt) {
      const own = new Set()
      for (const tag of page.tags || []) {
        let name = tag
        while (name) {
          own.add(name)
          name = folderOf(name)
        }
      }
      for (const tag of own) counts.set(tag, (counts.get(tag) || 0) + 1)
    }
  return [...counts.entries()].sort(([a, x], [b, y]) => y - x || a.localeCompare(b, 'zh-CN'))
}

const filters = [
  ['all', '全部笔记', Library],
  ['inbox', '收件箱', Inbox],
  ['archive', '已归档', Archive],
  ['pinned', '已置顶', Pin],
  ['tasks', '未完成清单', ListChecks],
  ['private', '私密笔记', LockKeyhole],
  ['trash', '回收站', Trash2],
]
const dates = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' })
const times = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
})
function timeLabel(value, today) {
  const stamp = new Date(value)
  const date = dates.format(stamp)
  return today === date
    ? times.format(stamp)
    : date.slice(today?.startsWith(date.slice(0, 4)) ? 5 : 0).replaceAll('-', '/')
}
function useLibrarySearch(term, filter, sort, revision) {
  // The request identity includes the catalog revision. A late response from
  // another scope or an earlier page must never overwrite the current list.
  const request = useMemo(() => ({ query: term, filter, sort }), [term, filter, sort, revision])
  const [state, setState] = useState(null)
  const [cursor, next] = useState(null)
  const offset = cursor?.request === request ? cursor.offset : 0
  const result = state?.request === request ? state : null
  useEffect(() => {
    if (!request.query) return
    const controller = new AbortController()
    const timer = setTimeout(
      async () => {
        try {
          const page = await api('notes/search', { ...request, offset }, { signal: controller.signal })
          if (controller.signal.aborted) return
          setState((before) => {
            const previous = offset && before?.request === request ? before.results : []
            const combined = new Map([...previous, ...page.results].map((r) => [r.id, r]))
            return { request, offset, ...page, results: [...combined.values()] }
          })
        } catch (e) {
          if (controller.signal.aborted) return
          setState((before) => ({
            ...(offset && before?.request === request ? before : { results: [], total: 0 }),
            request,
            offset,
            error: e.message,
            nextOffset: offset,
          }))
        }
      },
      offset ? 0 : 85,
    )
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [request, offset, cursor])
  return {
    result,
    loading: !!term && result?.offset !== offset,
    more: () => next({ request, offset: result.nextOffset }),
  }
}

export function LibrarySidebar({
  screenControls,
  catalog,
  treeFolder,
  tags,
  filter,
  setFilter,
  query,
  setQuery,
  active,
  open,
  action,
  hide,
  today,
  searchRef,
}) {
  const [checked, check] = useState([])
  const [folded, fold] = useState([])
  const [row, selectRow] = useState(-1)
  const lastItem = useRef(null)
  const drag = useRef([])
  const toggle = (name) =>
    fold((values) => (values.includes(name) ? values.filter((x) => x !== name) : [...values, name]))
  const expanded = (name) => !folded.some((x) => name.startsWith(x + '/'))
  const [browsing, browse] = useState(null)
  const [sortChoice, setSort] = useState(null)
  const term = query.trim()
  const sort = term ? sortChoice || 'relevance' : sortChoice === 'title' ? 'title' : 'recent'
  const { pages, folders, assets, revision, epoch } = catalog
  const setting = 'sidebar.' + epoch
  const [mode, setMode] = useState(() => (readNoteSetting(setting, 'tree') === 'list' ? 'list' : 'tree'))
  const showingTree = mode === 'tree' && !term && filter.kind === 'all'
  const tree = useMemo(() => buildNoteTree(folders, pages, assets), [folders, pages, assets])
  const expansion = useTreeExpansion(epoch, tree)
  const activePath = useMemo(() => pages.find((p) => p.id === active && !p.deletedAt)?.path, [pages, active])
  const [target, setTarget] = useState(null)
  const treeScroll = useRef(null)
  function locate() {
    if (activePath) {
      expansion.reveal(activePath)
      setTarget({ key: active })
    }
  }
  useLayoutEffect(locate, [active, activePath])
  useLayoutEffect(() => {
    if (treeFolder) {
      expansion.reveal(treeFolder.path, true)
      setTarget({ key: 'dir:' + treeFolder.path })
    }
  }, [treeFolder])
  function switchMode(next) {
    browse(null)
    setMode(next)
    storeNoteSetting(setting, next)
    if (next === 'tree') {
      setQuery('')
      if (filter.kind !== 'all') setFilter({ kind: 'all' })
      locate()
    }
  }
  const list = useRef(null)
  const activeFilter = filters.find(([key]) => key === filter.kind)
  const { result: found, loading: searching, more: moreHits } = useLibrarySearch(term, filter, sort, revision)
  const visible = useMemo(() => {
    if (term) {
      const byId = new Map(pages.map((p) => [p.id, p]))
      return (found?.results || []).flatMap((hit) => {
        const page = byId.get(hit.id)
        return page && inFilter(page, filter) ? [{ ...page, snippet: hit.snippet, line: hit.line }] : []
      })
    }
    const result = pages.filter((p) => inFilter(p, filter))
    if (sort === 'title') {
      const collator = new Intl.Collator('zh-CN', { numeric: true })
      result.sort((a, b) => collator.compare(a.path, b.path))
    } else if (filter.kind === 'trash') result.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
    return result
  }, [pages, filter, term, found, sort])
  const [limit, more] = useState(100)
  useEffect(() => {
    more(100)
    check([])
    selectRow(-1)
    lastItem.current = null
    if (list.current) list.current.scrollTop = 0
  }, [term, filter, sort, mode])
  const parents = useMemo(
    () => new Set([...folders, ...tags.map(([name]) => name)].map(folderOf)),
    [folders, tags],
  )
  const choose = (kind, name) => {
    setFilter({ kind, name })
    browse(null)
  }
  const show = (group) => browse((prev) => (prev === group ? null : group))
  const kind = filter.kind
  const scopeName = showingTree ? '笔记库' : activeFilter?.[1] || (kind === 'tag' ? '#' : '') + filter.name
  const move = (folder) => ({
    onDragOver: (e) => {
      if (drag.current.length) {
        e.preventDefault()
        e.currentTarget.classList.add('over')
      }
    },
    onDragLeave: (e) => e.currentTarget.classList.remove('over'),
    onDrop: (e) => {
      e.preventDefault()
      e.currentTarget.classList.remove('over')
      if (drag.current.length) action('organize', { ids: drag.current, folder })
      drag.current = []
    },
  })
  function dragProps(p, fromTree = true) {
    return {
      draggable: !p.deletedAt,
      onContextMenu(e) {
        if (p.deletedAt) return
        e.preventDefault()
        action('organize', { ids: checked.includes(p.id) ? checked : [p.id] })
      },
      onDragStart(e) {
        drag.current = checked.includes(p.id) ? checked : [p.id]
        e.dataTransfer.setData('application/x-note-ids', drag.current.join(','))
        e.dataTransfer.effectAllowed = 'move'
        if (!fromTree) browse('folder')
      },
      onDragEnd() {
        drag.current = []
      },
    }
  }
  function pick(e, p, order = visible) {
    if (!p.deletedAt && (e.metaKey || e.ctrlKey || e.shiftKey || checked.length)) {
      if (e.shiftKey && lastItem.current) {
        const a = order.findIndex((v) => v.id === lastItem.current),
          b = order.indexOf(p)
        if (a >= 0) {
          check(order.slice(Math.min(a, b), Math.max(a, b) + 1).map((v) => v.id))
          return
        }
      }
      lastItem.current = p.id
      check((ids) => (ids.includes(p.id) ? ids.filter((id) => id !== p.id) : [...ids, p.id]))
    } else open(p.id, p.line)
  }
  return (
    <aside className="nt-library" aria-label="笔记目录">
      <div className="nt-library-top">
        <div className="nt-row">
          <h1>
            <NotebookPen size={21} />
            笔记
          </h1>
          <span className="nt-grow" />
          <Tool label="笔记集合" icon={LayoutList} onClick={() => action('collections')} />
          <Tool label="回顾笔记" icon={History} onClick={() => action('review')} />
          <Tool label="笔记库设置" icon={Settings2} onClick={() => action('settings')} />
          <Tool label="收起目录" icon={PanelLeftClose} onClick={hide} />
          {screenControls}
        </div>
        <div className="nt-row nt-create">
          <button className="nt-primary nt-grow" type="button" onClick={() => action('quick')}>
            <Plus size={17} />
            新建笔记
          </button>
          <Tool label="从模板新建" icon={BookCopy} onClick={() => action('new')} />
          <Tool label="今日笔记" icon={CalendarPlus} size={18} onClick={() => action('daily')} />
          <Menu label="笔记库操作">
            <button onClick={() => action('quick', { private: true })}>
              <LockKeyhole />
              私密新建
            </button>
            <button onClick={() => action('switch')}>
              <Search />
              快速打开 ⌘O
            </button>
            <button onClick={() => action('drafts')}>
              <History />
              恢复本地草稿
            </button>
            <button onClick={() => action('issues')}>
              <FileWarning />
              检查笔记链接
            </button>
            <button onClick={() => action('folder', { tree: showingTree })}>
              <FolderPlus />
              新建文件夹
            </button>
            <button onClick={() => action('import')}>
              <ArrowUpFromLine />
              导入笔记库
            </button>
            <button onClick={() => action('export')}>
              <ArrowDownToLine />
              导出笔记库 ZIP
            </button>
            <button onClick={() => action('batchAccess')}>
              <LockKeyhole />
              管理 Agent 权限
            </button>
            <button onClick={() => action('assets')}>
              <Link2 />
              附件管理
            </button>
            <button onClick={() => action('help')}>
              <FileText />
              用法与快捷键
            </button>
          </Menu>
        </div>
        <label className="nt-search">
          <Search size={15} />
          <input
            ref={searchRef}
            aria-label="搜索笔记"
            placeholder="搜索标题、正文或 #标签"
            value={query}
            maxLength={500}
            onChange={(e) => {
              setQuery(e.target.value)
              browse(null)
            }}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing) return
              if (showingTree) {
                if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  e.currentTarget
                    .closest('.nt-library')
                    .querySelector('[role="treeitem"][tabindex="0"]')
                    ?.focus()
                }
                return
              }
              const position = Math.max(row, 0)
              if (e.key === 'Enter' && visible[position] && !searching)
                open(visible[position].id, visible[position].line)
              if (['ArrowUp', 'ArrowDown'].includes(e.key) && visible.length) {
                e.preventDefault()
                const next = Math.max(0, Math.min(visible.length - 1, row + (e.key === 'ArrowDown' ? 1 : -1)))
                selectRow(next)
                list.current.querySelectorAll('.nt-item')[next]?.scrollIntoView({ block: 'nearest' })
              }
              if (e.key === 'Escape') setQuery('')
            }}
          />
          {query && <Tool label="清空搜索" icon={X} size={13} onClick={() => setQuery('')} />}
        </label>
        <div className="nt-row nt-filters">
          <button
            className="nt-scope"
            aria-label={'筛选笔记，' + scopeName}
            aria-expanded={browsing === 'scope'}
            onClick={() => show('scope')}
          >
            <span>{scopeName}</span>
            <ChevronDown size={14} />
          </button>
          <span className="nt-total">
            {term ? (found?.total ?? '…') : showingTree ? tree.root.count : visible.length}
          </span>
          <span className="nt-grow" />
          <Tool
            label="组合筛选"
            icon={ListFilter}
            active={kind === 'advanced'}
            onClick={() => show('advanced')}
          />
          <Tool
            label="文件夹"
            icon={Folder}
            active={browsing === 'folder' || kind === 'folder'}
            onClick={() => show('folder')}
          />
          <Tool
            label="标签"
            icon={Hash}
            active={browsing === 'tag' || kind === 'tag'}
            onClick={() => show('tag')}
          />
        </div>
      </div>
      <div className="nt-tree-toolbar nt-row">
        <div className="nt-tree-views" role="group" aria-label="笔记浏览方式">
          <button
            type="button"
            aria-pressed={showingTree}
            title="文件树 · 可拖动笔记到这里移回根目录"
            onClick={() => switchMode('tree')}
            {...move('')}
          >
            <FolderTree size={15} />
            文件树
          </button>
          <button type="button" aria-pressed={!showingTree} onClick={() => switchMode('list')}>
            <List size={15} />
            列表
          </button>
        </div>
        <span className="nt-grow" />
        <Tool
          label="定位当前笔记"
          icon={LocateFixed}
          disabled={!activePath}
          onClick={() => switchMode('tree')}
        />
        {showingTree && (
          <>
            <Tool label="新建根文件夹" icon={FolderPlus} onClick={() => action('folder', { tree: true })} />
            <Tool
              label={expansion.canCollapse ? '全部折叠' : '全部展开'}
              icon={expansion.canCollapse ? ChevronsDownUp : ChevronsUpDown}
              disabled={!folders.length}
              onClick={expansion.toggleAll}
            />
          </>
        )}
      </div>
      {checked.length > 0 && (
        <div className="nt-row nt-batch">
          <button onClick={() => action('organize', { ids: checked })}>整理 {checked.length} 篇</button>
          <button onClick={() => check([])}>取消多选</button>
        </div>
      )}
      {browsing === 'advanced' ? (
        <FilterPicker {...{ catalog, tags }} initial={filter} close={() => browse(null)} apply={setFilter} />
      ) : (
        browsing && (
          <div className="nt-directory">
            {browsing === 'scope' && (
              <>
                {filters.map(([key, name, Icon]) => (
                  <button key={key} className={kind === key ? 'selected' : ''} onClick={() => choose(key)}>
                    <Icon size={16} />
                    {name}
                    <span className="nt-grow" />
                    <small>{pages.filter((p) => inFilter(p, { kind: key })).length}</small>
                  </button>
                ))}
                <h4>排序</h4>
                {[
                  ...(term && kind !== 'trash' ? [['relevance', '匹配程度']] : []),
                  ['recent', kind === 'trash' ? '最近删除' : '最近编辑'],
                  ['title', '标题顺序'],
                ].map(([key, label]) => (
                  <button
                    key={key}
                    onClick={() => {
                      if (showingTree) switchMode('list')
                      setSort(key)
                      browse(null)
                    }}
                  >
                    {label}
                    <span className="nt-grow" />
                    {sort === key && <Check size={15} />}
                  </button>
                ))}
              </>
            )}
            {browsing === 'folder' && (
              <>
                <button onClick={() => choose('all')}>
                  <Library size={15} />
                  全部笔记
                </button>
                <button onClick={() => action('folder')}>
                  <FolderPlus size={16} />
                  新建文件夹
                </button>
                <button {...move('')} onClick={() => choose('inbox')}>
                  根目录 · 收件箱
                </button>
                {folders.filter(expanded).map((path) => (
                  <div
                    key={path}
                    className="nt-row"
                    {...move(path)}
                    onContextMenu={(e) => {
                      e.preventDefault()
                      action('moveFolder', { path })
                    }}
                  >
                    {parents.has(path) && (
                      <Tool
                        label={'展开或折叠 ' + path}
                        icon={folded.includes(path) ? ChevronRight : ChevronDown}
                        size={13}
                        onClick={() => toggle(path)}
                      />
                    )}
                    <Tool
                      label={'新建子目录 ' + path}
                      icon={FolderPlus}
                      size={14}
                      onClick={() => action('folder', { path: path + '/' })}
                    />
                    <button
                      title={path}
                      className={'nt-dir nt-grow' + (filter.name === path ? ' selected' : '')}
                      style={{ paddingLeft: 8 + Math.min(4, path.split('/').length - 1) * 12 }}
                      onClick={() => choose('folder', path)}
                    >
                      <Folder size={14} />
                      <span className="nt-clip">{titleOf(path)}</span>
                      <span className="nt-grow" />
                      <small>{tree.byPath.get(path)?.count || 0}</small>
                    </button>
                    <Tool
                      label={'管理文件夹 ' + path}
                      icon={PenLine}
                      size={14}
                      onClick={() => action('moveFolder', { path })}
                    />
                  </div>
                ))}
              </>
            )}
            {browsing === 'tag' && (
              <>
                <button onClick={() => choose('all')}>
                  <Library size={16} />
                  全部笔记
                </button>
                {!tags.length && <p className="nt-muted">在正文里输入 #标签，再回这里按主题浏览。</p>}
                {tags
                  .filter(([name]) => expanded(name))
                  .map(([tag, count]) => (
                    <div className="nt-row" key={tag}>
                      {parents.has(tag) && (
                        <Tool
                          label={'展开或折叠 ' + tag}
                          icon={folded.includes(tag) ? ChevronRight : ChevronDown}
                          onClick={() => toggle(tag)}
                        />
                      )}
                      <button
                        className="nt-dir nt-grow"
                        style={{ paddingLeft: 8 + Math.min(5, tag.split('/').length - 1) * 10 }}
                        onClick={() => choose('tag', tag)}
                      >
                        <Hash size={14} />
                        <span className="nt-clip">{tag}</span>
                        <span className="nt-grow" />
                        <small>{count}</small>
                      </button>
                    </div>
                  ))}
              </>
            )}
          </div>
        )
      )}
      {showingTree && browsing !== 'folder' && (folders.length || tree.root.count || tree.root.assetCount) ? (
        <NoteFileTree
          {...{ tree, expansion, target, treeScroll, active, checked, pick, action, move, dragProps }}
        />
      ) : (
        <div className="nt-list" ref={list}>
          <>
            {kind !== 'all' && (
              <button className="nt-clear" onClick={() => choose('all')}>
                <X size={12} />
                清除筛选
              </button>
            )}
            {searching && <p className="nt-muted">搜索中…</p>}
            {!searching && !visible.length && (
              <div className="nt-quiet">
                <FileText size={22} />
                <span>
                  {found?.error ||
                    (term
                      ? '没有符合条件的笔记'
                      : kind === 'trash'
                        ? '回收站是空的'
                        : kind === 'all'
                          ? '还没有笔记'
                          : '当前筛选下没有笔记')}
                </span>
                {term ? (
                  <button
                    onClick={() => {
                      setQuery('')
                      choose('all')
                    }}
                  >
                    查看全部
                  </button>
                ) : (
                  kind === 'all' && <button onClick={() => action('import')}>从 Obsidian 导入</button>
                )}
              </div>
            )}
            {(term ? visible : visible.slice(0, limit)).map((p, i) => (
              <button
                key={p.id}
                className={
                  'nt-item' +
                  (p.id === active ? ' selected' : '') +
                  (checked.includes(p.id) || row === i ? ' marked' : '')
                }
                aria-current={p.id === active ? 'page' : undefined}
                title={p.path}
                onClick={(e) => pick(e, p)}
                {...dragProps(p, false)}
              >
                <span className="nt-row">
                  {checked.includes(p.id) && <SquareCheck size={14} />}
                  <strong className="nt-clip">{titleOf(p.path)}</strong>
                  {p.pinned && <Pin size={12} />}
                  <span className="nt-grow" />
                  {p.sensitive ? (
                    <ShieldAlert aria-label="可能含凭据" size={13} />
                  ) : (
                    !p.agentAllowed && <LockKeyhole aria-label="私密" size={12} />
                  )}
                  <small>{timeLabel(p.deletedAt || p.updatedAt, today)}</small>
                </span>
                <span className="nt-clip">{highlight(p.snippet || '空白笔记', term)}</span>
                {(folderOf(p.path) || p.openTasks > 0 || p.tags.length > 0) && (
                  <span className="nt-row nt-meta">
                    {folderOf(p.path) && (
                      <>
                        <Folder size={12} />
                        <span className="nt-clip">{folderOf(p.path)}</span>
                      </>
                    )}
                    {p.tags.length > 0 && <span className="nt-clip">#{p.tags[0]}</span>}
                    {p.openTasks > 0 && (
                      <small>
                        <ListChecks size={13} />
                        {p.openTasks}
                      </small>
                    )}
                  </span>
                )}
              </button>
            ))}
            {term && found?.error && visible.length > 0 && <p role="alert">{found.error}</p>}
            {term && found?.nextOffset != null && (
              <button className="nt-clear" disabled={searching} onClick={moreHits}>
                {found.error ? '重试搜索' : searching ? '正在加载…' : '显示更多'}
              </button>
            )}
            {!term && visible.length > limit && (
              <button className="nt-clear" onClick={() => more(limit + 100)}>
                显示更多
              </button>
            )}
          </>
        </div>
      )}
    </aside>
  )
}

function highlight(text, term) {
  const needle = term.trim().split(/\s+/)[0]
  const start = needle ? text.toLowerCase().indexOf(needle.toLowerCase()) : -1
  if (start < 0) return text
  return (
    <>
      {text.slice(0, start)}
      <mark>{text.slice(start, start + needle.length)}</mark>
      {text.slice(start + needle.length)}
    </>
  )
}
