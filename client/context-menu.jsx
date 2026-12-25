import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DateTime } from 'luxon'
import {
  ArrowUpRight,
  ArrowUp,
  ArrowDown,
  Pin,
  PinOff,
  Link2,
  Archive,
  ArchiveRestore,
  CalendarDays,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  CopyPlus,
  Flag,
  Folder,
  FolderPlus,
  MessageCircle,
  MoveVertical,
  Palette,
  Pencil,
  Plus,
  SlidersHorizontal,
  Tags,
  Timer,
  Trash2,
} from 'lucide-react'
import { api, colorFor, go, labels, useStack } from './common'
import { CATEGORY_COLORS } from './project-categories'
import { buildCategoryTree, indentedLabel, isDescendant, levelBadge } from '../shared/project-categories.mjs'
import { changeTaskStatus, editableTaskStates } from './task-status'
import { TASK_VISUAL_STATES, taskStatus } from '../shared/task-status.mjs'
import './context-menu.css'

function shiftIso(iso, days) {
  return DateTime.fromISO(iso, { zone: 'Asia/Shanghai' }).plus({ days }).toISODate()
}

function nextMondayIso(today) {
  const dt = DateTime.fromISO(today, { zone: 'Asia/Shanghai' })
  const add = (8 - dt.weekday) % 7 || 7
  return dt.plus({ days: add }).toISODate()
}

async function copyText(text, toast, label = '已复制到剪贴板') {
  try {
    await navigator.clipboard.writeText(text)
    toast(label)
  } catch {
    toast('复制失败，请手动复制。')
  }
}

export function buildProjectMenu(p, ctx, moves) {
  const { data, open, edit, act, startDraft, toast, toggleProjectPin, savingOrder } = ctx
  const pinned = ctx.projectOrder?.pinned.includes(p.id)
  const categories = buildCategoryTree(data.projectCategories || []).flat.filter((c) => !c.archived)
  return {
    title: '项目 · ' + p.title,
    items: [
      {
        label: pinned ? '取消置顶' : '置顶项目',
        icon: pinned ? PinOff : Pin,
        disabled: savingOrder,
        run: () => toggleProjectPin(p.id),
      },
      ...(moves
        ? [
            { label: '上移', icon: ArrowUp, disabled: !moves.up || savingOrder, run: moves.up },
            { label: '下移', icon: ArrowDown, disabled: !moves.down || savingOrder, run: moves.down },
          ]
        : []),
      { sep: true },
      { label: '打开项目详情', icon: ArrowUpRight, run: () => open(p.id) },
      { label: '编辑项目信息', icon: Pencil, run: () => edit(p) },
      { sep: true },
      {
        label: '切换分类',
        icon: Tags,
        hint: p.categoryPath || p.categoryName || '未分类',
        submenu: [
          ...categories.map((c) => ({
            label: indentedLabel(c),
            dot: c.color,
            checked: p.categoryId === c.id,
            run: () => {
              if (p.categoryId !== c.id) act(p, 'update', { categoryId: c.id })
            },
          })),
          {
            label: '未分类',
            dot: '#94a3b8',
            checked: !p.categoryId,
            run: () => {
              if (p.categoryId) act(p, 'update', { categoryId: null })
            },
          },
          { sep: true },
          {
            label: '管理 / 新建分类…',
            icon: SlidersHorizontal,
            run: () => edit({ special: 'projectCategories' }),
          },
        ],
      },
      {
        label: '修改状态',
        icon: Check,
        hint: labels[p.status],
        submenu: [
          ['active', '进行中', TASK_VISUAL_STATES.active.accent],
          ['completed', '已完成', TASK_VISUAL_STATES.completed.accent],
          ['cancelled', '已取消', TASK_VISUAL_STATES.cancelled.accent],
        ].map(([st, label, dot]) => ({
          label,
          dot,
          checked: p.status === st,
          run: () => {
            if (p.status !== st) act(p, 'update', { status: st })
          },
        })),
      },
      { sep: true },
      {
        label: '在此项目下新建待办',
        icon: Plus,
        run: () => edit({ kind: 'task', projectId: p.id }),
      },
      {
        label: '添加里程碑',
        icon: Flag,
        run: () => edit({ kind: 'milestone', projectId: p.id }),
      },
      {
        label: '在对话中讨论 / 修改',
        icon: MessageCircle,
        run: () => {
          startDraft('关于项目「' + p.title + '」，')
        },
      },
      {
        label: '复制项目名称',
        icon: Copy,
        run: () => copyText(p.title, toast, '已复制项目名称'),
      },
      {
        label: '复制项目链接',
        icon: Link2,
        run: () => copyText(new URL('#project/' + p.id, location.href).href, toast, '已复制项目链接'),
      },
      {
        label: '用此项目信息新建',
        icon: CopyPlus,
        run: () =>
          edit({
            kind: 'project',
            title: p.title.slice(0, 496).replace(/[\uD800-\uDBFF]$/, '') + '（副本）',
            description: p.description,
            goal: p.goal,
            categoryId: p.categoryArchived ? null : p.categoryId,
            startDate: p.startDate,
            dueDate: p.dueDate,
            autoRemind: p.autoRemind,
          }),
      },
      { sep: true },
      {
        label: '移入回收站',
        icon: Trash2,
        danger: true,
        run: () => act(p, 'delete'),
      },
    ],
  }
}

export function buildTaskMenu(t, ctx) {
  const { data, projects, open, edit, act, write, startDraft, toast } = ctx
  const today = data.today
  const tomorrow = shiftIso(today, 1)
  const nextMon = nextMondayIso(today)
  const currentProj = projects.find((p) => p.id === t.projectId)

  return {
    title: '待办 · ' + t.title,
    items: [
      { label: '打开待办详情', icon: ArrowUpRight, run: () => open(t.id) },
      { label: '编辑待办', icon: Pencil, run: () => edit(t) },
      { sep: true },
      {
        label: '修改状态',
        icon: Check,
        hint: labels[taskStatus(t, today)],
        submenu: editableTaskStates.map((key) => ({
          label: labels[key],
          dot: TASK_VISUAL_STATES[key].accent,
          checked: taskStatus(t) === key,
          run: () => changeTaskStatus(act, t, key),
        })),
      },
      {
        label: '设置优先级',
        icon: Flag,
        hint: t.priority ? labels[t.priority] : '无',
        submenu: [
          ['high', '高优先级', TASK_VISUAL_STATES.overdue.accent],
          ['medium', '中优先级', TASK_VISUAL_STATES.today.accent],
          ['low', '低优先级', TASK_VISUAL_STATES.completed.accent],
          [null, '无优先级', TASK_VISUAL_STATES.cancelled.accent],
        ].map(([val, label, dot]) => ({
          label,
          dot,
          checked: (t.priority || null) === val,
          run: () => {
            if ((t.priority || null) !== val) act(t, 'update', { priority: val })
          },
        })),
      },
      {
        label: '快速排期',
        icon: CalendarDays,
        hint: t.planDate || '无计划',
        submenu: [
          {
            label: '今天',
            hint: today.slice(5),
            checked: t.planDate === today,
            run: () => act(t, 'update', { planDate: today }),
          },
          {
            label: '明天',
            hint: tomorrow.slice(5),
            checked: t.planDate === tomorrow,
            run: () => act(t, 'update', { planDate: tomorrow }),
          },
          {
            label: '下周一',
            hint: nextMon.slice(5),
            checked: t.planDate === nextMon,
            run: () => act(t, 'update', { planDate: nextMon }),
          },
          ...(t.planDate
            ? [
                {
                  label: '顺延 1 天',
                  hint: shiftIso(t.planDate, 1).slice(5),
                  run: () => act(t, 'update', { planDate: shiftIso(t.planDate, 1) }),
                },
                { sep: true },
                {
                  label: '清除计划日期',
                  run: () => act(t, 'update', { planDate: null }),
                },
              ]
            : []),
        ],
      },
      {
        label: '移动到项目',
        icon: Folder,
        hint: currentProj?.title || '无项目',
        submenu: [
          {
            label: '无项目',
            dot: '#94a3b8',
            checked: !t.projectId,
            run: () => {
              if (t.projectId) act(t, 'update', { projectId: null })
            },
          },
          ...(projects.length ? [{ sep: true }] : []),
          ...projects.map((p) => ({
            label: p.title,
            dot: p.categoryColor || colorFor(p.id),
            checked: t.projectId === p.id,
            run: () => {
              if (t.projectId !== p.id) act(t, 'update', { projectId: p.id })
            },
          })),
        ],
      },
      { sep: true },
      ...(t.status === 'active'
        ? [
            {
              label: '开始专注（番茄钟）',
              icon: Timer,
              run: () => edit({ special: 'focusLaunch', initial: { taskId: t.id, title: t.title } }),
            },
          ]
        : []),
      {
        label: '复制一条新待办',
        icon: CopyPlus,
        run: async () => {
          try {
            const changes = { title: t.title + '（副本）' }
            if (t.description) changes.description = t.description
            if (t.projectId) changes.projectId = t.projectId
            if (t.priority) changes.priority = t.priority
            if (t.planDate) changes.planDate = t.planDate
            if (t.dueDate) changes.dueDate = t.dueDate
            if (t.tags?.length) changes.tags = t.tags
            await write({ kind: 'task' }, 'create', changes)
          } catch (err) {
            toast(err.message)
          }
        },
      },
      {
        label: '复制待办标题',
        icon: Copy,
        run: () => copyText(t.title, toast, '已复制待办标题'),
      },
      {
        label: '在对话中修改',
        icon: MessageCircle,
        run: () => {
          startDraft('修改待办「' + t.title + '」，')
        },
      },
      { sep: true },
      {
        label: '移入回收站',
        icon: Trash2,
        danger: true,
        run: () => act(t, 'delete'),
      },
    ],
  }
}

export function buildCategoryMenu(cat, ctx) {
  const { data, edit, refresh, toast } = ctx
  const { flat, byId } = buildCategoryTree(data.projectCategories || [])
  const currentNode = byId.get(cat.id) || cat
  const validParents = flat.filter((c) => !c.archived && !isDescendant(byId, c.id, cat.id))
  async function mutateCat(payload, okMsg) {
    try {
      await api('project-categories', payload)
      await refresh()
      toast(okMsg)
    } catch (err) {
      toast(err.message || '分类操作失败')
    }
  }
  return {
    title: `${levelBadge(currentNode.depth || 0)}分类 · ${currentNode.path || cat.name}`,
    items: [
      ...(!cat.archived
        ? [
            {
              label: '在此分类下新建项目',
              icon: Plus,
              run: () => edit({ kind: 'project', categoryId: cat.id }),
            },
            {
              label: '添加下级分类',
              icon: FolderPlus,
              run: () => edit({ special: 'projectCategories', parentId: cat.id }),
            },
          ]
        : []),
      {
        label: '编辑 / 重命名分类',
        icon: Pencil,
        run: () => edit({ special: 'projectCategories', name: cat.name }),
      },
      {
        label: '调整上级 / 级别',
        icon: MoveVertical,
        hint: levelBadge(currentNode.depth || 0),
        submenu: [
          {
            label: '升为一级分类（顶级）',
            dot: '#6e60ea',
            checked: !cat.parentId,
            run: () => {
              if (cat.parentId) {
                mutateCat(
                  { op: 'move', id: cat.id, version: cat.version, parentId: null },
                  '已将「' + cat.name + '」升为一级分类',
                )
              }
            },
          },
          ...(validParents.length ? [{ sep: true }] : []),
          ...validParents.map((cand) => ({
            label: indentedLabel(cand),
            dot: cand.color,
            checked: cat.parentId === cand.id,
            run: () => {
              if (cat.parentId !== cand.id) {
                mutateCat(
                  { op: 'move', id: cat.id, version: cat.version, parentId: cand.id },
                  '已将「' + cat.name + '」移到「' + cand.name + '」下',
                )
              }
            },
          })),
        ],
      },
      {
        label: '切换分类颜色',
        icon: Palette,
        dot: cat.color,
        colorPicker: {
          current: cat.color,
          onPick: (hex) => {
            if (hex.toLowerCase() !== (cat.color || '').toLowerCase()) {
              mutateCat(
                { op: 'update', id: cat.id, version: cat.version, name: cat.name, color: hex },
                '已更新「' + cat.name + '」颜色',
              )
            }
          },
        },
      },
      { sep: true },
      cat.archived
        ? {
            label: '重新启用分类',
            icon: ArchiveRestore,
            run: () =>
              mutateCat(
                { op: 'restore', id: cat.id, version: cat.version },
                '已启用分类「' + cat.name + '」',
              ),
          }
        : {
            label: '停用分类',
            icon: Archive,
            run: () =>
              mutateCat(
                { op: 'archive', id: cat.id, version: cat.version },
                '已停用分类「' + cat.name + '」',
              ),
          },
      {
        label: '打开分类管理',
        icon: SlidersHorizontal,
        run: () => edit({ special: 'projectCategories' }),
      },
      { sep: true },
      {
        label:
          cat.childCount > 0
            ? `删除分类（含 ${cat.childCount} 个下级）`
            : cat.usageCount > 0
              ? `删除分类（${cat.usageCount} 个项目使用中）`
              : '删除分类',
        icon: Trash2,
        danger: true,
        disabled: cat.usageCount > 0 || cat.childCount > 0,
        run: () =>
          mutateCat(
            { op: 'delete', id: cat.id, version: cat.version, confirm: cat.id },
            '已删除分类「' + cat.name + '」',
          ),
      },
    ],
  }
}

export function buildMilestoneMenu(m, ctx) {
  const { edit, act } = ctx
  return {
    title: '里程碑 · ' + m.title,
    items: [
      {
        label: m.status === 'completed' ? '恢复为进行中' : '标记为已完成',
        icon: Check,
        run: () =>
          act(
            m,
            m.status === 'completed' ? 'update' : 'complete',
            m.status === 'completed' ? { status: 'active' } : {},
          ),
      },
      { label: '编辑里程碑', icon: Pencil, run: () => edit(m) },
      { sep: true },
      { label: '移入回收站', icon: Trash2, danger: true, run: () => act(m, 'delete') },
    ],
  }
}

export function ContextMenuHost({ menu, onClose }) {
  const ctx = useStack()
  const menuRef = useRef(null)
  const [openSub, setOpenSub] = useState(null)
  const [flipLeft, setFlipLeft] = useState(false)
  const [drill, setDrill] = useState(false)
  const keyboardOpen = useRef(false)
  const nested = drill && openSub !== null

  const spec = menu
    ? menu.type === 'project'
      ? buildProjectMenu(menu.record, ctx, menu.moves)
      : menu.type === 'task'
        ? buildTaskMenu(menu.record, ctx)
        : menu.type === 'projectCategory'
          ? buildCategoryMenu(menu.record, ctx)
          : menu.type === 'milestone'
            ? buildMilestoneMenu(menu.record, ctx)
            : null
    : null

  useLayoutEffect(() => {
    const node = menuRef.current
    if (!menu || !node) {
      setOpenSub(null)
      setDrill(false)
      keyboardOpen.current = false
      return
    }
    const opener = document.activeElement
    const pad = 10
    const width = node.offsetWidth
    const left = Math.max(pad, Math.min(menu.x, window.innerWidth - width - pad))
    const spaceRight = window.innerWidth - left - width
    // With no room beside the menu, open its children in the same surface.
    setOpenSub(null)
    setDrill(
      Math.max(left, spaceRight) < 270 ||
        node.scrollHeight > node.clientHeight + 1 ||
        window.innerHeight < 540,
    )
    setFlipLeft(spaceRight < 270 && left > spaceRight)
    node.querySelector('[role=menuitem]:not(:disabled)')?.focus({ preventScroll: true })
    return () => {
      if (opener?.isConnected && node.contains(document.activeElement)) opener.focus({ preventScroll: true })
    }
  }, [menu])

  useLayoutEffect(() => {
    const node = menuRef.current
    if (!node || !menu) return
    const sub = node.querySelector('.ctx-submenu')
    // Touch-sized rows and drilled-in menus have different dimensions. Fit
    // their *final* layout, independent of the entry animation's scale.
    function position() {
      const place = (coord, room) => Math.max(10, Math.min(coord, room - 10))
      const top = place(menu.y, innerHeight - node.offsetHeight)
      node.style.left = place(menu.x, innerWidth - node.offsetWidth) + 'px'
      node.style.top = top + 'px'
      if (sub && !drill) {
        const origin = top + sub.parentElement.offsetTop + node.clientTop
        sub.style.top = place(origin - 5, innerHeight - sub.offsetHeight) - origin + 'px'
      }
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(node)
    if (sub) observer.observe(sub)
    if (sub && drill) node.scrollTop = 0
    if (sub && keyboardOpen.current) {
      keyboardOpen.current = false
      sub.querySelector('[role=menuitem]:not(:disabled)')?.focus({ preventScroll: true })
    }
    return () => observer.disconnect()
  }, [menu, drill, openSub])

  function back() {
    const target = menuRef.current?.querySelector('.is-open')
    setOpenSub(null)
    requestAnimationFrame(() => target?.focus())
  }
  function move(e) {
    if (e.key === 'Tab') {
      onClose()
      return
    }
    const group = e.target.closest('[role=menu]')
    if (!group) return
    if ((e.key === 'ArrowLeft' || e.key === 'Escape') && openSub !== null) {
      e.stopPropagation()
      e.preventDefault()
      back()
      return
    }
    if (e.key === 'ArrowRight' && e.target.hasAttribute('aria-haspopup')) {
      e.preventDefault()
      if (e.target.getAttribute('aria-expanded') === 'true')
        e.target.nextElementSibling?.querySelector('[role=menuitem]')?.focus()
      else e.target.click()
      return
    }
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
    e.preventDefault()
    e.stopPropagation()
    const options = Array.from(group.querySelectorAll('[role=menuitem]:not(:disabled)')).filter(
      (item) => item.closest('[role=menu]') === group && item.offsetWidth,
    )
    if (!options.length) return
    const i = options.indexOf(e.target)
    const index =
      e.key === 'Home'
        ? 0
        : e.key === 'End'
          ? options.length - 1
          : (i + (e.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length
    if (group === menuRef.current && !drill) setOpenSub(null)
    options[index].focus()
  }

  useEffect(() => {
    if (!menu) return
    const onKey = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      }
    }
    const onScroll = () => onClose()
    window.addEventListener('keydown', onKey)
    window.addEventListener('resize', onScroll)
    window.addEventListener('hashchange', onScroll)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', onScroll)
      window.removeEventListener('hashchange', onScroll)
    }
  }, [menu, onClose])

  if (!menu || !spec) return null

  return (
    <div
      className="ctx-menu-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
      onContextMenu={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <div
        ref={menuRef}
        role="menu"
        aria-label={spec.title}
        className="ctx-menu"
        onKeyDown={move}
        data-drill={drill}
        data-nested={nested}
        onContextMenu={(e) => e.preventDefault()}
      >
        {nested ? (
          <button type="button" role="menuitem" className="ctx-menu-header ctx-return" onClick={back}>
            <ChevronLeft size={16} />
            {spec.items[openSub]?.label}
          </button>
        ) : (
          <div className="ctx-menu-header" title={spec.title}>
            {spec.title}
          </div>
        )}
        {spec.items.map((item, idx) => {
          if (item.sep) return <div key={'sep-' + idx} className="ctx-sep" role="separator" />
          const Icon = item.icon
          const hasSub = Boolean(item.submenu || item.colorPicker)
          const isOpen = openSub === idx
          return (
            <div
              key={item.label + '-' + idx}
              className="ctx-item-wrap"
              onPointerEnter={(e) => {
                if (!drill && e.pointerType === 'mouse') setOpenSub(hasSub ? idx : null)
              }}
            >
              <button
                type="button"
                role="menuitem"
                aria-haspopup={hasSub ? 'menu' : undefined}
                aria-expanded={hasSub ? isOpen : undefined}
                disabled={item.disabled}
                className={'ctx-item' + (item.danger ? ' danger' : '') + (isOpen ? ' is-open' : '')}
                onClick={(e) => {
                  if (hasSub) {
                    if (isOpen && !drill) {
                      e.currentTarget.nextElementSibling?.querySelector('[role=menuitem]')?.focus()
                      return
                    }
                    keyboardOpen.current = !e.detail || drill
                    setOpenSub(isOpen ? null : idx)
                    return
                  }
                  onClose()
                  item.run?.()
                }}
              >
                <span className="ctx-item-main">
                  {Icon ? (
                    <Icon size={14} />
                  ) : item.dot ? (
                    <span className="cat-dot" style={{ background: item.dot }} />
                  ) : null}
                  <span className="ctx-item-label">{item.label}</span>
                </span>
                {item.hint && <span className="ctx-item-hint">{item.hint}</span>}
                {hasSub && <ChevronRight size={13} />}
              </button>

              {hasSub && isOpen && (
                <div
                  role="menu"
                  aria-label={item.label}
                  className={'ctx-submenu' + (flipLeft ? ' flip-left' : '')}
                >
                  {item.colorPicker ? (
                    <div className="ctx-color-grid">
                      {CATEGORY_COLORS.map((hex) => (
                        <button
                          key={hex}
                          type="button"
                          role="menuitem"
                          aria-label={'颜色 ' + hex}
                          className={
                            'ctx-color-btn' +
                            (item.colorPicker.current?.toLowerCase() === hex ? ' active' : '')
                          }
                          style={{ background: hex }}
                          onClick={() => {
                            onClose()
                            item.colorPicker.onPick(hex)
                          }}
                        >
                          {item.colorPicker.current?.toLowerCase() === hex && (
                            <Check size={12} color="#fff" />
                          )}
                        </button>
                      ))}
                    </div>
                  ) : (
                    item.submenu.map((sub, sIdx) => {
                      if (sub.sep) return <div key={'subsep-' + sIdx} className="ctx-sep" role="separator" />
                      const SubIcon = sub.icon
                      return (
                        <button
                          key={sub.label + '-' + sIdx}
                          type="button"
                          role="menuitem"
                          className="ctx-item"
                          onClick={() => {
                            onClose()
                            sub.run?.()
                          }}
                        >
                          <span className="ctx-item-main">
                            {SubIcon ? (
                              <SubIcon size={14} />
                            ) : sub.dot ? (
                              <span className="cat-dot" style={{ background: sub.dot }} />
                            ) : null}
                            <span className="ctx-item-label">{sub.label}</span>
                          </span>
                          {sub.hint && <span className="ctx-item-hint">{sub.hint}</span>}
                          {sub.checked && <Check size={13} color="var(--purple)" />}
                        </button>
                      )
                    })
                  )}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
