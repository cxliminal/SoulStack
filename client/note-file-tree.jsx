import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Archive,
  ChevronDown,
  ChevronRight,
  FilePlus2,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  LockKeyhole,
  Paperclip,
  PenLine,
  Pin,
  ShieldAlert,
  SquareCheck,
} from 'lucide-react'
import { titleOf } from '../shared/note-catalog.mjs'
import { ancestorFolders } from './note-tree.mjs'
import { readNoteSetting, storeNoteSetting } from './note-workbench.mjs'
import './note-file-tree.css'

export function useTreeExpansion(epoch, tree) {
  const key = 'expanded.' + epoch
  const [expanded, setExpanded] = useState(() => {
    const saved = readNoteSetting(key, [])
    return new Set(Array.isArray(saved) ? saved : [])
  })
  function update(paths) {
    const next = new Set([...paths].filter((path) => path && tree.byPath.has(path)))
    setExpanded(next)
    storeNoteSetting(key, [...next])
  }
  function toggle(path) {
    const next = new Set(expanded)
    if (next.has(path)) next.delete(path)
    else next.add(path)
    update(next)
  }
  function reveal(path, folder = false) {
    const parents = ancestorFolders(path)
    if (folder) parents.push(path)
    if (parents.some((p) => !expanded.has(p))) update([...expanded, ...parents])
  }
  const canCollapse = tree.root.folders.some((f) => expanded.has(f.path))
  return {
    expanded,
    toggle,
    reveal,
    canCollapse,
    toggleAll: () => update(canCollapse ? [] : tree.byPath.keys()),
  }
}

// Only walk open branches. Keyboard movement and range selection follow the
// same order as the visible rows, including when most of them are offscreen.
function flatten(root, expanded) {
  const rows = []
  const pages = []
  function visit(folder, depth, parent) {
    const size = folder.folders.length + folder.pages.length + folder.assets.length
    let pos = 0
    for (const dir of folder.folders) {
      const index = rows.length
      rows.push({ key: 'dir:' + dir.path, dir, entry: dir, depth, parent, pos: ++pos, size })
      if (expanded.has(dir.path)) visit(dir, depth + 1, index)
    }
    for (const page of folder.pages) {
      rows.push({ key: page.id, entry: page, depth, parent, pos: ++pos, size })
      pages.push(page)
    }
    for (const asset of folder.assets) {
      rows.push({ key: asset.id, entry: asset, asset: true, depth, parent, pos: ++pos, size })
    }
  }
  visit(root, 0, -1)
  return { rows, pages }
}

function FolderAction({ label, icon: Icon, run }) {
  return (
    <button type="button" aria-label={label} title={label} onClick={run}>
      <Icon size={14} />
    </button>
  )
}

export function NoteFileTree({
  tree,
  expansion,
  active,
  target,
  treeScroll,
  checked,
  pick,
  action,
  dragProps,
  move,
}) {
  const { expanded, toggle } = expansion
  const { rows, pages } = useMemo(() => flatten(tree.root, expanded), [tree, expanded])
  const scroller = useRef(null)
  const revealed = useRef(null)
  const [cursor, setCursor] = useState(null)
  const [viewport, setViewport] = useState({ top: 0, height: 0, row: 34 })
  const { top, height, row } = viewport
  const start = Math.max(0, Math.floor(top / row) - 8)
  const end = Math.ceil((top + height) / row) + 8
  const focused = useMemo(() => rows.findIndex((item) => item.key === cursor), [rows, cursor])
  const tabStop = focused >= start && focused < end ? focused : start

  function measure() {
    const el = scroller.current
    const next = {
      top: el.scrollTop,
      height: el.clientHeight,
      row: parseInt(getComputedStyle(el).getPropertyValue('--tree-row')),
    }
    setViewport((prev) =>
      prev.top === next.top && prev.height === next.height && prev.row === next.row ? prev : next,
    )
  }
  useLayoutEffect(() => {
    const el = scroller.current
    const resize = new ResizeObserver(measure)
    resize.observe(el)
    measure()
    return () => {
      resize.disconnect()
      // A search temporarily replaces the tree with the list of matches.
      treeScroll.current = { target: revealed.current, top: el.scrollTop }
    }
  }, [])
  const pendingFocus = useRef(null)
  function show(i, focus = false) {
    if (!rows[i]) return
    const el = scroller.current
    if (i * row < el.scrollTop) el.scrollTop = i * row
    else if ((i + 1) * row > el.scrollTop + el.clientHeight) el.scrollTop = (i + 1) * row - el.clientHeight
    setCursor(rows[i].key)
    measure()
    if (focus) {
      const item = el.querySelector('[data-row="' + i + '"]')
      if (item) item.focus({ preventScroll: true })
      else pendingFocus.current = rows[i].key
    }
  }
  useLayoutEffect(() => {
    if (pendingFocus.current == null || pendingFocus.current !== cursor) return
    const item = scroller.current.querySelector('[data-row="' + focused + '"]')
    if (item) {
      item.focus({ preventScroll: true })
      pendingFocus.current = null
    }
  })
  // Reveal on navigation, not each autosave. A manual collapse stays closed.
  useLayoutEffect(() => {
    if (!height) return
    const saved = treeScroll.current
    treeScroll.current = null
    if (saved && saved.target === target) {
      scroller.current.scrollTop = saved.top
      revealed.current = target
      measure()
      return
    }
    if (!target || revealed.current === target) return
    const index = rows.findIndex((r) => r.key === target.key)
    if (index !== -1) {
      revealed.current = target
      show(index)
    }
  }, [rows, target, height, row])

  function keyDown(e, i) {
    if (e.altKey || e.metaKey || e.ctrlKey || e.shiftKey || e.nativeEvent.isComposing) return
    const { dir, parent } = rows[i]
    if (e.key === 'ArrowDown') show(i + 1, true)
    else if (e.key === 'ArrowUp') show(i - 1, true)
    else if (e.key === 'Home') show(0, true)
    else if (e.key === 'End') show(rows.length - 1, true)
    else if (e.key === 'ArrowLeft') {
      if (dir && expanded.has(dir.path)) toggle(dir.path)
      else show(parent, true)
    } else if (e.key === 'ArrowRight') {
      if (dir && !expanded.has(dir.path)) toggle(dir.path)
      else if (rows[i + 1]?.parent === i) show(i + 1, true)
    } else return
    e.preventDefault()
    e.stopPropagation()
  }
  return (
    <div
      className="nt-list nt-file-tree"
      role="tree"
      aria-label="笔记文件树"
      aria-multiselectable="true"
      ref={scroller}
      onScroll={measure}
    >
      <div style={{ height: rows.length * row, paddingTop: Math.min(start, rows.length) * row }} role="none">
        {rows.slice(start, end).map(({ key, dir, asset, entry, depth, pos, size }, offset) => {
          const i = start + offset
          const path = entry.path
          const isOpen = dir && expanded.has(path)
          const selected = !dir && !asset && entry.id === active
          const marked = !dir && !asset && checked.includes(entry.id)
          const Icon = dir
            ? isOpen
              ? FolderOpen
              : Folder
            : asset
              ? Paperclip
              : marked
                ? SquareCheck
                : FileText
          const manage = () => action('moveFolder', { path, tree: true })
          return (
            <div
              key={key}
              role="none"
              className={
                'nt-tree-row' +
                (dir ? ' nt-tree-dir' : '') +
                (selected ? ' selected' : '') +
                (marked ? ' marked' : '')
              }
              style={{ '--depth': Math.min(depth, 7) }}
              {...(dir ? move(path) : {})}
            >
              <button
                type="button"
                role="treeitem"
                aria-level={depth + 1}
                aria-setsize={size}
                aria-posinset={pos}
                title={path}
                aria-label={path}
                aria-expanded={dir ? isOpen : undefined}
                aria-current={selected ? 'page' : undefined}
                aria-selected={dir || asset ? undefined : !!(marked || selected)}
                className="nt-tree-entry"
                data-row={i}
                tabIndex={tabStop === i ? 0 : -1}
                onFocus={() => setCursor(key)}
                onKeyDown={(e) => keyDown(e, i)}
                onClick={(e) =>
                  dir ? toggle(path) : asset ? action('assets', { assetId: entry.id }) : pick(e, entry, pages)
                }
                {...(dir
                  ? {
                      onContextMenu: (e) => {
                        e.preventDefault()
                        manage()
                      },
                    }
                  : asset
                    ? {}
                    : dragProps(entry))}
              >
                {dir && (isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />)}
                <Icon size={16} className="nt-tree-icon" />
                <span className="nt-clip">{titleOf(path)}</span>
                {dir ? (
                  <small title={dir.count + ' 篇笔记 · ' + dir.assetCount + ' 个附件'}>
                    {dir.count + dir.assetCount}
                  </small>
                ) : (
                  !asset && (
                    <>
                      {entry.pinned && <Pin size={12} aria-label="置顶" />}
                      {entry.archived && <Archive size={12} aria-label="已归档" />}
                      {entry.sensitive ? (
                        <ShieldAlert size={12} aria-label="可能含凭据" />
                      ) : (
                        !entry.agentAllowed && <LockKeyhole size={12} aria-label="私密" />
                      )}
                    </>
                  )
                )}
              </button>
              {dir && (
                <div className="nt-tree-actions">
                  <FolderAction
                    label={'在 ' + path + ' 中新建笔记'}
                    icon={FilePlus2}
                    run={() => action('quick', { folder: path })}
                  />
                  <FolderAction
                    label={'新建子目录 ' + path}
                    icon={FolderPlus}
                    run={() => action('folder', { path: path + '/', tree: true })}
                  />
                  <FolderAction label={'管理文件夹 ' + path} icon={PenLine} run={manage} />
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
