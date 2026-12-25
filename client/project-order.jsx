import React, { useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowDown,
  ArrowUp,
  ArrowDownWideNarrow,
  GripVertical,
  Pin,
  PinOff,
  CalendarClock,
  CalendarDays,
  CaseSensitive,
  CircleDashed,
  Clock3,
  FolderTree,
  History,
  ListTodo,
  ChartPie,
  RotateCcw,
  X,
} from 'lucide-react'
import { DEFAULT_PROJECT_SORT, defaultProjectDirection } from '../shared/project-order.mjs'
import { useStack } from './common'
import { useAnchoredPopover } from './anchored-popover'
import { useListReorder } from './task-reorder'
import './project-order.css'

const fields = {
  manual: ['手动排序', GripVertical],
  createdAt: ['创建时间', Clock3],
  updatedAt: ['最近更新', History],
  title: ['项目名称', CaseSensitive],
  dueDate: ['截止日期', CalendarClock],
  startDate: ['开始日期', CalendarDays],
  progress: ['待办进度', ChartPie],
  remaining: ['剩余待办', ListTodo],
  category: ['项目分类', FolderTree],
  status: ['项目状态', CircleDashed],
}

export function ProjectSortMenu({ view, setView }) {
  const {
    projectOrder: { sort },
    setProjectSort,
    savingOrder,
  } = useStack()
  const [open, setOpen] = useState(false)
  const anchor = useRef(null),
    popup = useRef(null),
    id = useId()
  function dismiss(focus = true) {
    setOpen(false)
    if (focus) anchor.current?.focus({ preventScroll: true })
  }
  useAnchoredPopover({ open, anchor, popup, dismiss, initialFocus: 'button[aria-pressed=true]', sheet: true })
  const manual = sort.key === 'manual'
  const label = fields[sort.key][0]
  const Direction = sort.dir === 'desc' ? ArrowDown : ArrowUp
  const defaultSort = sort.key === DEFAULT_PROJECT_SORT.key && sort.dir === DEFAULT_PROJECT_SORT.dir
  function choose(key, dir) {
    if (key === 'manual' && view !== 'list') setView('list')
    if (sort.key !== key || sort.dir !== dir) setProjectSort({ key, dir })
    dismiss()
  }
  return (
    <>
      <button
        type="button"
        ref={anchor}
        className="project-sort-trigger"
        data-sorted={!defaultSort || undefined}
        aria-label="项目排序"
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? id : undefined}
        title={label + (manual ? '' : sort.dir === 'desc' ? ' · 降序' : ' · 升序')}
        onClick={() => setOpen(!open)}
      >
        {manual ? (
          <GripVertical size={16} />
        ) : defaultSort ? (
          <ArrowDownWideNarrow size={16} />
        ) : (
          <Direction size={16} />
        )}
        <span>{defaultSort ? '排序' : label}</span>
      </button>
      {open &&
        createPortal(
          <div
            ref={popup}
            popover="auto"
            role="dialog"
            className="project-sort-menu"
            aria-label="项目排序"
            id={id}
          >
            <header>
              <strong>项目排序</strong>
              <button
                type="button"
                onClick={() => choose(DEFAULT_PROJECT_SORT.key, DEFAULT_PROJECT_SORT.dir)}
                disabled={defaultSort || savingOrder}
              >
                <RotateCcw size={13} />
                恢复默认排序
              </button>
              <button type="button" aria-label="关闭排序" onClick={() => dismiss()}>
                <X size={16} />
              </button>
            </header>
            <div className="project-sort-fields">
              {Object.entries(fields).map(([key, [name, Icon]]) => {
                const active = sort.key === key
                const next =
                  key === 'manual'
                    ? 'asc'
                    : active
                      ? sort.dir === 'desc'
                        ? 'asc'
                        : 'desc'
                      : defaultProjectDirection(key)
                return (
                  <button
                    type="button"
                    key={key}
                    aria-pressed={active}
                    disabled={savingOrder}
                    aria-description={
                      key === 'manual'
                        ? '在列表内拖动调整顺序'
                        : next === 'desc'
                          ? '按降序排列'
                          : '按升序排列'
                    }
                    onClick={() => choose(key, next)}
                  >
                    <Icon size={16} />
                    {name}
                    {active && !manual && <Direction size={15} />}
                  </button>
                )
              })}
            </div>
            <p>置顶项目始终在前。再点同一项可切换升降序。选择手动排序后，可在列表里分组拖动。</p>
          </div>,
          document.body,
        )}
    </>
  )
}

export function ProjectPinButton({ project: p, detail = false }) {
  const { toggleProjectPin, savingOrder } = useStack()
  const label = p.pinned ? '取消置顶' : '置顶项目'
  const Icon = p.pinned && detail ? PinOff : Pin
  return (
    <button
      type="button"
      className={'project-pin ' + (detail ? 'outline' : 'icon')}
      aria-label={label + ' ' + p.title}
      title={label}
      aria-pressed={p.pinned}
      disabled={savingOrder}
      onClick={() => toggleProjectPin(p.id)}
    >
      <Icon size={16} fill={p.pinned && !detail ? 'currentColor' : 'none'} />
      {detail && <span>{label}</span>}
    </button>
  )
}

export function useProjectReorder(items, view) {
  const { projectOrder, moveProject, openMenu } = useStack()
  const enabled = view === 'list' && projectOrder.sort.key === 'manual'
  const visible = enabled ? items.map((p) => p.id) : []
  const pinned = enabled ? items.filter((p) => p.pinned) : []
  const regular = enabled ? items.filter((p) => !p.pinned) : []
  const onMove = (from, to) => moveProject(visible, from, to)
  const pins = useListReorder({ items: pinned, enabled, onMove, project: true })
  const rest = useListReorder({ items: regular, enabled, onMove, project: true })
  function menu(e, p) {
    const group = p.pinned ? pinned : regular
    const i = group.findIndex((item) => item.id === p.id)
    const move = (target) => (target ? () => onMove(p.id, target.id) : null)
    openMenu(e, 'project', p, enabled ? { up: move(group[i - 1]), down: move(group[i + 1]) } : null)
  }
  return { handle: (p) => (p.pinned ? pins : rest).handle(p), menu }
}
