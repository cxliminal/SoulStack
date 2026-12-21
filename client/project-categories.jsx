import React, { useMemo, useRef, useState } from 'react'
import {
  Archive,
  ArrowDown,
  ArrowUp,
  ChevronsDownUp,
  ChevronsUpDown,
  FolderTree,
  ArchiveRestore,
  Check,
  ChevronRight,
  CornerDownRight,
  FolderPlus,
  GripVertical,
  Pencil,
  Plus,
  Search,
  Trash2,
  X,
} from 'lucide-react'
import { buildCategoryTree, indentedLabel, isDescendant, levelBadge } from '../shared/project-categories.mjs'
import { api, Busy, Modal, useStack } from './common'
import './field-manager.css'
import { FolderMark } from './project-directory'

export const CATEGORY_COLORS = [
  '#6e60ea',
  '#3b82f6',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#ec4899',
  '#8b5cf6',
  '#06b6d4',
  '#84cc16',
  '#64748b',
]

const normalize = (s) =>
  String(s || '')
    .normalize('NFKC')
    .trim()
const key = (s) => normalize(s).toLowerCase()

export function CategoryPill({ name, color, archived = false, path = null }) {
  const text = path || name
  if (!text) return null
  const c = color || '#6e60ea'
  return (
    <span className={'cat-pill' + (archived ? ' is-archived' : '')} style={{ '--cat-color': c }}>
      <span className="cat-dot" style={{ background: c }} />
      <span>{text}</span>
      {archived && <small>已停用</small>}
    </span>
  )
}

function ColorSwatches({ value, onChange, label = '选择分类颜色' }) {
  return (
    <div className="cat-swatches" role="group" aria-label={label}>
      {CATEGORY_COLORS.map((hex) => (
        <button
          key={hex}
          type="button"
          className={'cat-swatch' + (value?.toLowerCase() === hex ? ' selected' : '')}
          style={{ background: hex }}
          aria-label={'颜色 ' + hex}
          aria-pressed={value?.toLowerCase() === hex}
          onClick={() => onChange(hex)}
        >
          {value?.toLowerCase() === hex && <Check size={12} color="#fff" />}
        </button>
      ))}
    </div>
  )
}

export function ProjectCategoryManager({
  onClose,
  initialName = '',
  initialParentId = '',
  embedded = false,
}) {
  const { data, refresh, projects: allProjects = [], open: openRecord, edit: openEdit } = useStack()
  const rawCategories = data.projectCategories || []
  const { flat, byId } = useMemo(() => buildCategoryTree(rawCategories), [rawCategories])

  const [query, setQuery] = useState(initialName)
  const [draft, setDraft] = useState('')
  const [draftParentId, setDraftParentId] = useState(initialParentId || '')
  const [draftColor, setDraftColor] = useState(CATEGORY_COLORS[rawCategories.length % CATEGORY_COLORS.length])
  const [editing, setEditing] = useState(null) // { op: 'update'|'delete'|'addChild', id, name?, color?, parentId? }
  const [collapsed, setCollapsed] = useState({})
  const [dragId, setDragId] = useState(null)
  const [dropHint, setDropHint] = useState(null) // { targetId: string|'__root__', zone: 'before'|'inside'|'after'|'root' }
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const inputRef = useRef(null)
  const treeRef = useRef(null)
  const [picked, setPicked] = useState(initialParentId)
  const [expandProjects, setExpandProjects] = useState(false)
  const editId = editing?.id
  React.useLayoutEffect(() => {
    if (!editId) return
    const row = treeRef.current?.querySelector('[data-cat-id="' + editId + '"]')
    row?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [editId, editing?.op])

  const activeParents = useMemo(() => flat.filter((c) => !c.archived), [flat])

  const visibleNodes = useMemo(() => {
    const q = key(query)
    if (q) {
      const matched = new Set()
      for (const n of flat) {
        if (key(n.name).includes(q) || key(n.path).includes(q)) {
          matched.add(n.id)
          for (const anc of n.ancestorIds) matched.add(anc)
        }
      }
      return flat.filter((n) => matched.has(n.id))
    }
    return flat.filter((n) => !n.ancestorIds.some((anc) => collapsed[anc]))
  }, [flat, query, collapsed])

  function resetMsg() {
    setError('')
    setMessage('')
  }

  function focusRow(id) {
    requestAnimationFrame(() => {
      const row = treeRef.current?.querySelector('[data-cat-id="' + id + '"]')
      row?.focus({ preventScroll: true })
      row?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    })
  }

  function cancelInline() {
    setEditing(null)
    resetMsg()
    if (editing) focusRow(editing.id)
  }

  async function runOp(op, cat, opts = {}) {
    if (busy) return
    resetMsg()
    const payload = { op }
    if (cat) Object.assign(payload, { id: cat.id, version: cat.version })
    if (op === 'delete') payload.confirm = cat.id
    if (op === 'create' || op === 'update') {
      const clean = normalize(opts.name)
      if (!clean || clean.length > 40) return setError('请填写 1 到 40 个字符的分类名称。')
      const parentId = opts.parentId || null
      const dup = rawCategories.find(
        (c) => (c.parentId || null) === parentId && key(c.name) === key(clean) && c.id !== cat?.id,
      )
      if (dup) return setError(dup.archived ? '同级下同名分类已停用，可直接启用。' : '同级下已存在同名分类。')
      payload.name = clean
      if (opts.color) payload.color = opts.color
      if (op === 'create' || opts.parentId !== undefined) payload.parentId = parentId
    }
    if (op === 'move') {
      payload.parentId = opts.parentId ?? null
      if (typeof opts.ordinal === 'number') payload.ordinal = opts.ordinal
    }

    setBusy(true)
    try {
      const res = await api('project-categories', payload)
      await refresh()
      setEditing(null)
      if (op === 'create' || op === 'move' || op === 'update') {
        setPicked(res?.record?.id || cat?.id)
        setQuery('')
        if (payload.parentId) {
          const ancestors = [...(byId.get(payload.parentId)?.ancestorIds || []), payload.parentId]
          setCollapsed((prev) => ({ ...prev, ...Object.fromEntries(ancestors.map((id) => [id, false])) }))
        }
      }
      if ((op === 'delete' || op === 'archive') && cat?.id === draftParentId) setDraftParentId('')
      const verbs = {
        create: '已新建分类',
        update: '已更新分类',
        move: '已调整分类层级',
        archive: '已停用分类',
        restore: '已启用分类',
        delete: '已删除分类',
      }
      setMessage(verbs[op] + '「' + (payload.name || cat.name) + '」')
      if (op === 'create' && !opts.keepDraft) {
        setDraft('')
        setDraftColor(CATEGORY_COLORS[(rawCategories.length + 1) % CATEGORY_COLORS.length])
        requestAnimationFrame(() => inputRef.current?.focus())
      } else if (op !== 'delete') {
        focusRow(res?.record?.id || cat?.id)
      }
    } catch (e) {
      setError(e.message || '操作失败，请重试。')
    } finally {
      setBusy(false)
    }
  }

  function canDropOn(sourceId, targetId) {
    if (!sourceId) return false
    if (targetId === '__root__') return true
    if (sourceId === targetId) return false
    return !isDescendant(byId, targetId, sourceId)
  }

  function handleDrop(sourceId, targetId, zone) {
    setDragId(null)
    setDropHint(null)
    if (!sourceId || !canDropOn(sourceId, targetId)) return
    const source = byId.get(sourceId)
    if (!source) return

    if (targetId === '__root__' || zone === 'root') {
      const roots = flat.filter((n) => !n.parentId && n.id !== sourceId)
      runOp('move', source, { parentId: null, ordinal: roots.length })
      return
    }

    const target = byId.get(targetId)
    if (!target) return

    if (zone === 'inside') {
      if (target.archived) {
        setError('不能移动到已停用的分类下。')
        return
      }
      setCollapsed((prev) => ({ ...prev, [target.id]: false }))
      const existingChildren = flat.filter((n) => n.parentId === target.id && n.id !== sourceId)
      runOp('move', source, { parentId: target.id, ordinal: existingChildren.length })
      return
    }

    // 'before' or 'after' target under target.parentId
    const newParentId = target.parentId || null
    if (newParentId && byId.get(newParentId)?.archived && source.parentId !== newParentId) {
      setError('目标上级分类已停用，请先启用。')
      return
    }
    const siblings = flat.filter((n) => (n.parentId || null) === newParentId && n.id !== sourceId)
    const targetIdx = siblings.findIndex((n) => n.id === target.id)
    const insertIdx = zone === 'before' ? Math.max(0, targetIdx) : targetIdx + 1
    runOp('move', source, { parentId: newParentId, ordinal: insertIdx })
  }

  const draggingNode = dragId ? byId.get(dragId) : null
  const activeCatCount = rawCategories.filter((c) => !c.archived).length
  const selected = visibleNodes.find((n) => n.id === picked) || visibleNodes[0]
  const expanded = flat.some((c) => !c.parentId && c.children.length && !collapsed[c.id])
  function moveSibling(c, offset) {
    const peers = flat.filter((n) => n.parentId === c.parentId && !!n.archived === !!c.archived)
    const neighbor = peers[peers.indexOf(c) + offset]
    if (neighbor) handleDrop(c.id, neighbor.id, offset < 0 ? 'before' : 'after')
  }
  function browseTree(e, c) {
    if (e.target !== e.currentTarget || e.isComposing || editing) return
    const index = visibleNodes.indexOf(c)
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Enter', ' '].includes(e.key))
      return
    e.preventDefault()
    if (e.altKey && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
      moveSibling(c, e.key === 'ArrowDown' ? 1 : -1)
      return
    }
    if (['Enter', ' '].includes(e.key)) {
      if (c.children.length && !query) setCollapsed((prev) => ({ ...prev, [c.id]: !prev[c.id] }))
      return
    }
    if (e.key === 'ArrowLeft' && c.children.length && !collapsed[c.id] && !query) {
      setCollapsed((prev) => ({ ...prev, [c.id]: true }))
      return
    }
    if (e.key === 'ArrowRight' && collapsed[c.id] && !query) {
      setCollapsed((prev) => ({ ...prev, [c.id]: false }))
      return
    }
    const next = {
      ArrowUp: visibleNodes[index - 1],
      ArrowDown: visibleNodes[index + 1],
      Home: visibleNodes[0],
      End: visibleNodes.at(-1),
      ArrowLeft: byId.get(c.parentId),
      ArrowRight: visibleNodes[index + 1]?.parentId === c.id ? visibleNodes[index + 1] : null,
    }[e.key]
    if (next) {
      setPicked(next.id)
      treeRef.current.querySelector('[data-cat-id="' + next.id + '"]')?.focus()
    }
  }
  const categorizedProjects = allProjects.filter((p) => p.categoryId).length

  return (
    <Modal
      title="项目分类树工作台"
      subtitle={
        activeCatCount +
        ' 个分类使用中 · ' +
        categorizedProjects +
        ' / ' +
        allProjects.length +
        ' 个项目已归类'
      }
      onClose={onClose}
      className="wide-modal category-workbench"
      embedded={embedded}
      card={false}
      headerActions={
        <button type="button" className="primary" onClick={() => openEdit({ kind: 'project' })}>
          <Plus size={15} /> 新建项目
        </button>
      }
    >
      <div
        className="category-columns"
        onKeyDown={(e) => {
          if (editing && e.key === 'Escape' && !e.defaultPrevented && !e.nativeEvent.isComposing) {
            e.preventDefault()
            cancelInline()
          }
        }}
      >
        <div className="category-explorer frost-sheet" data-lens="">
          <header className="line wrap">
            <h2>
              <FolderTree size={19} />
              分类目录
            </h2>
            {flat.some((c) => c.children.length) && !query && (
              <button
                className="outline"
                onClick={() => {
                  setEditing(null)
                  setCollapsed(
                    expanded
                      ? Object.fromEntries(flat.filter((n) => !n.parentId).map((n) => [n.id, true]))
                      : {},
                  )
                }}
              >
                {expanded ? <ChevronsDownUp size={15} /> : <ChevronsUpDown size={15} />}
                {expanded ? '全部收起' : '全部展开'}
              </button>
            )}
          </header>
          <div className="searchbox">
            <Search size={16} />
            <input
              aria-label="搜索项目分类"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索分类或路径"
            />
            {query && (
              <button className="icon" aria-label="清除搜索" onClick={() => setQuery('')}>
                <X size={15} />
              </button>
            )}
          </div>
          {error && (
            <div role="alert" className="warning">
              {error}
            </div>
          )}
          {message && (
            <div role="status" className="notice">
              {message}
            </div>
          )}

          {/* Root promotion drop zone */}
          <div
            data-drop-root="1"
            className={
              'cat-root-drop' +
              (draggingNode?.depth > 0 ? ' is-visible' : '') +
              (dropHint?.targetId === '__root__' ? ' is-over' : '')
            }
            onDragOver={(e) => {
              if (!dragId) return
              e.preventDefault()
              setDropHint({ targetId: '__root__', zone: 'root' })
            }}
            onDragLeave={() => {
              if (dropHint?.targetId === '__root__') setDropHint(null)
            }}
            onDrop={(e) => {
              e.preventDefault()
              const src = e.dataTransfer.getData('text/plain') || dragId
              handleDrop(src, '__root__', 'root')
            }}
          >
            拖放到此处升为「一级分类（顶级）」
          </div>

          <div className="cat-tree-manager-list" ref={treeRef} role="tree" aria-label="项目分类层级树">
            {visibleNodes.map((c) => {
              const isEditing = editing?.id === c.id && editing?.op === 'update'
              const isDeleting = editing?.id === c.id && editing?.op === 'delete'
              const isAddingChild = editing?.id === c.id && editing?.op === 'addChild'
              const hasChildren = c.children.length > 0
              const isCollapsed = !query && !!collapsed[c.id]
              const isSelected = selected?.id === c.id
              const peers = flat.filter((n) => n.parentId === c.parentId && !!n.archived === !!c.archived)
              const isDropTarget = dropHint?.targetId === c.id
              const dropZone = isDropTarget ? dropHint.zone : null

              return (
                <div
                  key={c.id}
                  role="treeitem"
                  aria-level={c.depth + 1}
                  aria-selected={isSelected}
                  aria-expanded={hasChildren ? !isCollapsed : undefined}
                  aria-label={
                    isEditing || isDeleting || isAddingChild
                      ? undefined
                      : [c.name, c.archived && '已停用', (c.totalUsageCount || 0) + ' 个项目']
                          .filter(Boolean)
                          .join(' ')
                  }
                  tabIndex={isSelected && !isEditing ? 0 : -1}
                  onKeyDown={(e) => browseTree(e, c)}
                  onClick={(e) => {
                    if (e.target.closest('button,input,select,form')) return
                    setPicked(c.id)
                    e.currentTarget.focus({ preventScroll: true })
                  }}
                  data-cat-id={c.id}
                  data-cat-depth={c.depth}
                  draggable={!busy && !isEditing && !isDeleting && !isAddingChild}
                  className={
                    'cat-tree-row' +
                    (c.archived ? ' archived' : '') +
                    (dragId === c.id ? ' is-dragging' : '') +
                    (dropZone ? ' drop-' + dropZone : '')
                  }
                  style={{ '--depth': c.depth, '--branch-color': c.color }}
                  onDragStart={(e) => {
                    setPicked(c.id)
                    setDragId(c.id)
                    e.dataTransfer.effectAllowed = 'move'
                    e.dataTransfer.setData('text/plain', c.id)
                  }}
                  onDragEnd={() => {
                    setDragId(null)
                    setDropHint(null)
                  }}
                  onDragOver={(e) => {
                    if (!dragId || !canDropOn(dragId, c.id)) return
                    e.preventDefault()
                    const rect = e.currentTarget.getBoundingClientRect()
                    const ratio = (e.clientY - rect.top) / Math.max(1, rect.height)
                    const zone = ratio < 0.25 ? 'before' : ratio > 0.75 ? 'after' : 'inside'
                    setDropHint({ targetId: c.id, zone })
                  }}
                  onDragLeave={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget) && dropHint?.targetId === c.id) {
                      setDropHint(null)
                    }
                  }}
                  onDrop={(e) => {
                    e.preventDefault()
                    const src = e.dataTransfer.getData('text/plain') || dragId
                    const rect = e.currentTarget.getBoundingClientRect()
                    const ratio = (e.clientY - rect.top) / Math.max(1, rect.height)
                    const zone =
                      dropHint?.targetId === c.id
                        ? dropHint.zone
                        : ratio < 0.25
                          ? 'before'
                          : ratio > 0.75
                            ? 'after'
                            : 'inside'
                    handleDrop(src, c.id, zone)
                  }}
                >
                  {isEditing ? (
                    <form
                      className="category-inline-edit"
                      onSubmit={(e) => {
                        e.preventDefault()
                        runOp('update', c, {
                          name: editing.name,
                          color: editing.color,
                          parentId: editing.parentId || null,
                        })
                      }}
                    >
                      <div className="create-fields">
                        <label>
                          名称
                          <input
                            autoFocus
                            aria-label="编辑分类名称"
                            maxLength={40}
                            value={editing.name}
                            onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                          />
                        </label>
                        <label>
                          上级分类
                          <select
                            aria-label="修改所属上级"
                            value={editing.parentId || ''}
                            onChange={(e) => setEditing({ ...editing, parentId: e.target.value || null })}
                          >
                            <option value="">一级分类（顶级）</option>
                            {activeParents
                              .filter((cand) => !isDescendant(byId, cand.id, c.id))
                              .map((cand) => (
                                <option key={cand.id} value={cand.id}>
                                  {indentedLabel(cand)}
                                </option>
                              ))}
                          </select>
                        </label>
                      </div>
                      <ColorSwatches
                        value={editing.color}
                        onChange={(hex) => setEditing({ ...editing, color: hex })}
                        label="修改分类颜色"
                      />
                      <div className="category-confirm">
                        <button type="button" className="outline" onClick={cancelInline}>
                          取消
                        </button>
                        <button className="primary" disabled={busy || !editing.name.trim()}>
                          <Check size={14} /> 保存
                        </button>
                      </div>
                    </form>
                  ) : isDeleting ? (
                    <div className="line wrap" style={{ width: '100%' }}>
                      <span>确认永久删除分类「{c.path}」？</span>
                      <div className="category-confirm">
                        <button type="button" className="outline" onClick={cancelInline}>
                          取消
                        </button>
                        <button
                          type="button"
                          className="destruct"
                          disabled={busy}
                          onClick={() => runOp('delete', c)}
                        >
                          确认删除
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="cat-tree-row-main">
                        <span className="cat-drag-handle" title="按住拖拽调整级别或顺序">
                          <GripVertical size={14} />
                        </span>
                        {hasChildren && !query ? (
                          <button
                            type="button"
                            className="icon category-toggle"
                            aria-expanded={!isCollapsed}
                            aria-label={(isCollapsed ? '展开下级 ' : '收起下级 ') + c.name}
                            onClick={() => setCollapsed((prev) => ({ ...prev, [c.id]: !prev[c.id] }))}
                          >
                            <ChevronRight size={16} />
                          </button>
                        ) : (
                          <span className="category-joint" />
                        )}
                        <FolderMark color={c.color} opened={hasChildren && !isCollapsed} />
                        <span className="category-title" title={c.path}>
                          {c.name}
                        </span>
                        {c.archived && <small>已停用</small>}
                        {dropZone === 'inside' ? (
                          <span className="cat-drop-inside-badge">移到此处</span>
                        ) : (
                          <small className="category-usage">{c.totalUsageCount || 0} 个项目</small>
                        )}
                      </div>
                      {isSelected && !isAddingChild && (
                        <div className="row category-actions">
                          {peers.length > 1 && (
                            <>
                              <button
                                type="button"
                                className="icon"
                                disabled={busy || peers[0] === c}
                                aria-label={'上移 ' + c.name}
                                title="上移（⌥ ↑）"
                                onClick={() => moveSibling(c, -1)}
                              >
                                <ArrowUp size={15} />
                              </button>
                              <button
                                type="button"
                                className="icon"
                                disabled={busy || peers.at(-1) === c}
                                aria-label={'下移 ' + c.name}
                                title="下移（⌥ ↓）"
                                onClick={() => moveSibling(c, 1)}
                              >
                                <ArrowDown size={15} />
                              </button>
                            </>
                          )}
                          {!c.archived && (
                            <button
                              type="button"
                              className="icon"
                              title={'添加「' + c.name + '」的下级分类'}
                              aria-label={'添加下级分类 ' + c.name}
                              onClick={() => {
                                resetMsg()
                                setCollapsed((prev) => ({ ...prev, [c.id]: false }))
                                setEditing({ op: 'addChild', id: c.id, name: '', color: c.color })
                              }}
                            >
                              <FolderPlus size={15} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="icon"
                            title="编辑名称、颜色或上级"
                            aria-label={'编辑分类 ' + c.name}
                            onClick={() => {
                              resetMsg()
                              setEditing({
                                op: 'update',
                                id: c.id,
                                name: c.name,
                                color: c.color,
                                parentId: c.parentId || null,
                              })
                            }}
                          >
                            <Pencil size={15} />
                          </button>
                          {c.archived ? (
                            <button
                              type="button"
                              className="icon"
                              title="重新启用"
                              aria-label={'启用分类 ' + c.name}
                              onClick={() => runOp('restore', c)}
                            >
                              <ArchiveRestore size={15} />
                            </button>
                          ) : (
                            <button
                              type="button"
                              className="icon"
                              title="停用分类"
                              aria-label={'停用分类 ' + c.name}
                              onClick={() => runOp('archive', c)}
                            >
                              <Archive size={15} />
                            </button>
                          )}
                          <button
                            type="button"
                            className="icon danger"
                            title={
                              c.childCount > 0
                                ? '仍有下级分类，请先移出或删除下级'
                                : c.usageCount > 0
                                  ? '仍有项目使用该分类，无法删除'
                                  : '删除分类'
                            }
                            aria-label={'删除分类 ' + c.name}
                            disabled={c.usageCount > 0 || c.childCount > 0}
                            onClick={() => {
                              resetMsg()
                              setEditing({ op: 'delete', id: c.id })
                            }}
                          >
                            <Trash2 size={15} />
                          </button>
                        </div>
                      )}
                    </>
                  )}
                  {isAddingChild && (
                    <form
                      className="cat-inline-child-form"
                      onSubmit={(e) => {
                        e.preventDefault()
                        runOp('create', null, {
                          name: editing.name,
                          color: editing.color,
                          parentId: c.id,
                          keepDraft: true,
                        })
                      }}
                    >
                      <label>
                        <CornerDownRight size={16} color="var(--muted)" />
                        <input
                          autoFocus
                          maxLength={40}
                          aria-label={'在 ' + c.name + ' 下新建下级分类'}
                          placeholder={`输入${levelBadge(c.depth + 1)}分类名称`}
                          value={editing.name}
                          onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                        />
                      </label>
                      <div className="category-confirm">
                        <button type="button" className="outline" onClick={cancelInline}>
                          取消
                        </button>
                        <button className="primary" disabled={busy || !editing.name.trim()}>
                          <Plus size={14} /> 添加
                        </button>
                      </div>
                    </form>
                  )}
                </div>
              )
            })}
            {!visibleNodes.length && (
              <p className="meta">
                {query ? '未找到匹配的分类。' : '还没有分类。先创建一个文件夹，再为它添加下级分类。'}
              </p>
            )}
          </div>
          <p className="category-help">
            拖到分类中间可移入，拖到行间可排序。也可以选中分类，用箭头调整顺序。
          </p>
        </div>
        <aside className="category-side">
          <div className="category-builder frost-sheet" data-lens="">
            <form
              className="cat-create-box"
              onSubmit={(e) => {
                e.preventDefault()
                runOp('create', null, { name: draft, color: draftColor, parentId: draftParentId || null })
              }}
            >
              <header className="line">
                <h2>
                  <FolderPlus size={18} />
                  新建分类
                </h2>
                <FolderMark color={draftColor} opened />
              </header>
              <div className="create-fields">
                <label>
                  名称
                  <input
                    ref={inputRef}
                    maxLength={40}
                    aria-label="新建项目分类名称"
                    placeholder="输入分类名称"
                    value={draft}
                    onChange={(e) => {
                      setDraft(e.target.value)
                      resetMsg()
                    }}
                  />
                </label>
                <label>
                  上级分类
                  <select
                    aria-label="所属上级分类"
                    value={draftParentId}
                    onChange={(e) => {
                      const pid = e.target.value
                      setDraftParentId(pid)
                      if (pid && byId.get(pid)?.color) setDraftColor(byId.get(pid).color)
                    }}
                  >
                    <option value="">无上级 · 一级分类</option>
                    {activeParents.map((c) => (
                      <option key={c.id} value={c.id}>
                        {indentedLabel(c)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <ColorSwatches value={draftColor} onChange={setDraftColor} label="新分类颜色" />
              <button className="primary" disabled={busy || !draft.trim()}>
                {busy ? <Busy /> : <Plus size={15} />}
                新建分类
              </button>
            </form>
          </div>
          <div className="category-distribution lens" data-lens="">
            <header className="line">
              <h2>项目归属</h2>
              <span>{allProjects.length - categorizedProjects} 个未分类</span>
            </header>
            {allProjects.length ? (
              <div className="sp-info-list">
                {allProjects.slice(0, expandProjects ? undefined : 6).map((p) => {
                  const cat = p.categoryId ? byId.get(p.categoryId) : null
                  return (
                    <button
                      key={p.id}
                      type="button"
                      className="sp-info-row clickable"
                      onClick={() => openRecord(p.id)}
                    >
                      <span className="truncate" style={{ fontWeight: 500 }}>
                        {p.title}
                      </span>
                      <span className="project-location" title={cat?.path}>
                        <FolderMark color={cat?.color} />
                        <span className="truncate">{cat?.name || '未分类'}</span>
                      </span>
                    </button>
                  )
                })}
              </div>
            ) : (
              <p className="meta">暂无项目，点击右上角「新建项目」开始规划。</p>
            )}
            {allProjects.length > 6 && (
              <button className="link" onClick={() => setExpandProjects((v) => !v)}>
                {expandProjects ? '收起' : '显示全部项目'}
              </button>
            )}
          </div>
        </aside>
      </div>
    </Modal>
  )
}
