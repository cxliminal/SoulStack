import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  Bold,
  Check,
  ExternalLink,
  Grip,
  Image as ImageIcon,
  Italic,
  Layers,
  Link2,
  List,
  Maximize2,
  Pencil,
  Plus,
  RotateCcw,
  Sparkles,
  Wand2,
  X,
} from 'lucide-react'
import { useStack } from './common'
import { LEGACY_LAYOUT_KEY as STORAGE_KEY, workspaceStorage } from './mobile-app.mjs'
import {
  widgetImageLimit,
  widgetImageBudget,
  imageBytesInLayout,
  pictureTypes,
} from '../shared/widget-images.mjs'

const COLUMNS = 8
const MIN_W = 1
const MIN_H = 1
const MAX_H = 32
const MAX_Y = 72

// Every preset is expressed directly in board cells. One visible tile is one
// column by one row, so the persisted frame and the UI size label match.
const COMMON_SIZE_PRESETS = [
  { id: '1x1', label: '1 × 1', w: 1, h: 1 },
  { id: '2x1', label: '2 × 1', w: 2, h: 1 },
  { id: '2x2', label: '2 × 2', w: 2, h: 2 },
]
const TASK_SIZE_PRESETS = [
  { id: 'task-compact', label: '紧凑', w: 4, h: 4 },
  { id: 'task-standard', label: '标准', w: 4, h: 6 },
  { id: 'task-large', label: '宽屏', w: 8, h: 8 },
]
const DEFAULT_LAYOUT = {
  clock: { x: 0, y: 0, w: 1, h: 1, size: '1x1', visible: true },
  focus: { x: 1, y: 0, w: 1, h: 1, size: '1x1', visible: true },
  folia: { x: 2, y: 0, w: 1, h: 1, size: '1x1', visible: true },
  weather: { x: 0, y: 1, w: 2, h: 2, size: '2x2', visible: true },
  calendar: { x: 2, y: 1, w: 2, h: 2, size: '2x2', visible: true },
  reminders: { x: 3, y: 0, w: 1, h: 1, size: '1x1', visible: true },
  // The task surface visually fits the weather tile's bottom edge. Its grid
  // height is recalculated at render time when the neighboring tile changes.
  tasks: { x: 4, y: 0, w: 4, h: 6, size: 'task-standard', visible: true, fit: 'weather' },
  projects: { x: 0, y: 0, w: 2, h: 1, size: '2x1', visible: false },
  meetings: { x: 0, y: 0, w: 2, h: 1, size: '2x1', visible: false },
  learning: { x: 0, y: 0, w: 2, h: 1, size: '2x1', visible: false },
  'action-inbox': { x: 0, y: 0, w: 2, h: 1, size: '2x1', visible: false },
  'time-budget': { x: 0, y: 0, w: 2, h: 1, size: '2x1', visible: false },
  'focus-trend': { x: 0, y: 0, w: 2, h: 1, size: '2x1', visible: false },
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value))
}

function uid(prefix = 'custom') {
  const random = globalThis.crypto?.randomUUID?.() || Math.random().toString(36).slice(2)
  return `${prefix}-${random}`.replace(/[^a-z0-9_-]/gi, '').slice(0, 80)
}

function overlaps(a, b) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

// The task card keeps a generous preset frame for its content, while its
// rendered height is fitted to the weather card's bottom edge. Collision
// checks must use that same effective frame or a tile placed in the visible
// gap below weather will be treated as overlapping an invisible row and push
// Today tasks downward.
function collisionFrame(layout, id, item) {
  if (!item) return item
  const weather = layout?.weather
  if (id === 'tasks' && item.fit === 'weather' && weather && weather.visible !== false) {
    if (item.y >= weather.y + weather.h) return item
    return {
      ...item,
      h: Math.max(1, weather.y + weather.h - item.y),
    }
  }
  return item
}

function layoutOverlaps(layout, firstId, first, secondId, second) {
  return overlaps(collisionFrame(layout, firstId, first), collisionFrame(layout, secondId, second))
}

function resolveCollisions(layout, activeId = null, persistedOrder = null) {
  const next = { ...layout }
  // A fitted task and the weather tile cannot share columns. Moving the
  // weather tile directly over tasks would otherwise cause a feedback loop:
  // pushing weather down makes the fitted task grow back over it.
  const { tasks, weather } = next
  if (
    tasks?.fit === 'weather' &&
    (!weather?.visible || (tasks.x < weather.x + weather.w && weather.x < tasks.x + tasks.w))
  ) {
    next.tasks = { ...tasks, fit: null }
  }
  const sourceOrder = Array.isArray(persistedOrder)
    ? [...persistedOrder, ...Object.keys(next).filter((id) => !persistedOrder.includes(id))]
    : Object.keys(next)
  const order = activeId ? [activeId, ...sourceOrder.filter((id) => id !== activeId)] : sourceOrder
  if (next.tasks?.fit === 'weather' && order.indexOf('weather') > order.indexOf('tasks')) {
    // Resolve the anchor before calculating the dependent height.
    order.splice(order.indexOf('weather'), 1)
    order.splice(order.indexOf('tasks'), 0, 'weather')
  }
  for (let index = 0; index < order.length; index += 1) {
    const id = order[index]
    const item = next[id]
    if (!item || item.visible === false) continue
    let placed = item
    let guard = 0
    while (guard < 100) {
      const blocker = order
        .slice(0, index)
        .map((previousId) => ({ id: previousId, item: next[previousId] }))
        .find(
          ({ id: previousId, item: previous }) =>
            previous && previous.visible !== false && layoutOverlaps(next, id, placed, previousId, previous),
        )
      if (!blocker) break
      const blockerFrame = collisionFrame(next, blocker.id, blocker.item)
      placed = { ...placed, y: clamp(blockerFrame.y + blockerFrame.h, 0, MAX_Y) }
      guard += 1
    }
    next[id] =
      id === 'tasks' && placed.fit === 'weather' && placed.y >= next.weather.y + next.weather.h
        ? { ...placed, fit: null }
        : placed
  }
  return next
}

function hasLayoutOverlap(layout) {
  const visible = Object.entries(layout).filter(([, item]) => item?.visible !== false)
  for (let index = 0; index < visible.length; index += 1) {
    for (let nextIndex = index + 1; nextIndex < visible.length; nextIndex += 1) {
      const [firstId, first] = visible[index]
      const [secondId, second] = visible[nextIndex]
      if (layoutOverlaps(layout, firstId, first, secondId, second)) return true
    }
  }
  return false
}

// Repair only invalid saved state. Valid user positions are kept verbatim so
// catalog additions or a code reload cannot silently reflow the whole board.
function repairLoadedLayout(layout) {
  const next = { ...layout }
  const weather = next.weather
  const tasks = next.tasks
  if (tasks?.fit === 'weather' && weather && weather.visible !== false && tasks.y >= weather.y + weather.h) {
    // A task card moved below the weather tile is no longer attached to it.
    // Keep the user's chosen size and only clear the stale relationship.
    next.tasks = { ...tasks, fit: null }
  }
  if (!hasLayoutOverlap(next)) return next
  // Old versions repaired collisions by pushing every later card downward.
  // That produced a valid but extremely sparse board. Rebuild only this
  // invalid state with the deterministic compact placer, while leaving every
  // valid saved layout untouched on future loads.
  return autoArrangeLayout(next)
}

function compactLayout(layout) {
  const next = {}
  const ordered = Object.entries(layout)
    .filter(([, item]) => item?.visible !== false)
    .sort(([, a], [, b]) => a.y - b.y || a.x - b.x)
  for (const [id, item] of ordered) {
    let y = 0
    while (y < MAX_Y) {
      const candidate = { ...item, y }
      if (
        !Object.entries(next).some(([previousId, previous]) =>
          layoutOverlaps(layout, id, candidate, previousId, previous),
        )
      )
        break
      y += 1
    }
    next[id] = { ...item, y: clamp(y, 0, MAX_Y) }
  }
  for (const [id, item] of Object.entries(layout)) if (item?.visible === false) next[id] = item
  return next
}

const AUTO_LAYOUT_PRIORITY = ['weather', 'calendar', 'tasks', 'clock', 'focus', 'folia', 'reminders']
const AUTO_LAYOUT_ANCHORS = {
  weather: { x: 0, y: 1 },
  calendar: { x: 2, y: 1 },
  tasks: { x: 4, y: 0 },
  clock: { x: 0, y: 0 },
  focus: { x: 1, y: 0 },
  folia: { x: 2, y: 0 },
  reminders: { x: 3, y: 0 },
}

function effectiveBottom(layout, id, item) {
  if (!item || item.visible === false) return 0
  const frame = collisionFrame(layout, id, item)
  return frame.y + frame.h
}

function autoPlacementScore(layout, id, item, candidate, preferred = null) {
  const next = { ...layout, [id]: candidate }
  const bottom = Math.max(
    ...Object.entries(next)
      .filter(([, value]) => value?.visible !== false)
      .map(([entryId, value]) => effectiveBottom(next, entryId, value)),
    0,
  )
  const distance = preferred ? Math.abs(candidate.x - preferred.x) + Math.abs(candidate.y - preferred.y) : 0
  const rowWaste =
    bottom * COLUMNS -
    Object.entries(next)
      .filter(([, value]) => value?.visible !== false)
      .reduce(
        (total, [entryId, value]) =>
          total + collisionFrame(next, entryId, value).w * collisionFrame(next, entryId, value).h,
        0,
      )
  return [bottom, rowWaste, distance, candidate.y, candidate.x]
}

function comparePlacementScore(left, right) {
  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index]
  }
  return 0
}

function findAutoPlacement(layout, id, item, preferred = null) {
  const candidates = []
  const minX = preferred ? clamp(preferred.x, 0, COLUMNS - item.w) : 0
  const maxX = preferred ? minX : COLUMNS - item.w
  const minY = preferred ? clamp(preferred.y, 0, MAX_Y) : 0
  const maxY = preferred ? minY : MAX_Y
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const candidate = { ...item, x, y, visible: true }
      const blocked = Object.entries(layout).some(
        ([otherId, other]) =>
          otherId !== id && other?.visible !== false && layoutOverlaps(layout, id, candidate, otherId, other),
      )
      if (blocked) continue
      candidates.push({ candidate, score: autoPlacementScore(layout, id, item, candidate, preferred) })
    }
  }
  if (!candidates.length && preferred) return findAutoPlacement(layout, id, item)
  return (
    candidates.sort((a, b) => comparePlacementScore(a.score, b.score))[0]?.candidate || {
      ...item,
      x: 0,
      y: MAX_Y,
      visible: true,
    }
  )
}

function autoArrangeLayout(layout) {
  const visible = Object.entries(layout)
    .filter(([, item]) => item?.visible !== false)
    .sort(([leftId, left], [rightId, right]) => {
      const leftPriority = AUTO_LAYOUT_PRIORITY.indexOf(leftId)
      const rightPriority = AUTO_LAYOUT_PRIORITY.indexOf(rightId)
      if (leftPriority !== -1 || rightPriority !== -1) {
        return (
          (leftPriority === -1 ? AUTO_LAYOUT_PRIORITY.length : leftPriority) -
          (rightPriority === -1 ? AUTO_LAYOUT_PRIORITY.length : rightPriority)
        )
      }
      return right.w * right.h - left.w * left.h || leftId.localeCompare(rightId)
    })
  const next = {}
  for (const [id, item] of visible) {
    const candidate = findAutoPlacement(next, id, item, AUTO_LAYOUT_ANCHORS[id] || null)
    next[id] = candidate
  }
  for (const [id, item] of Object.entries(layout)) if (item?.visible === false) next[id] = item
  return next
}

function normalizeBox(raw, fallback) {
  const number = (value, defaultValue) => {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : defaultValue
  }
  const requestedSize = raw?.size || fallback.size
  const presetPool = String(fallback?.size || requestedSize).startsWith('task-')
    ? TASK_SIZE_PRESETS
    : COMMON_SIZE_PRESETS
  const preset = presetPool.find((candidate) => candidate.id === requestedSize)
  const legacyFrame =
    raw && !raw.size && (Number(raw.w) > COLUMNS || Number(raw.x) > COLUMNS - 1)
      ? {
          ...raw,
          x: Math.floor(number(raw.x, 0) / 3),
          y: Math.floor(number(raw.y, 0) / 4),
          w: Math.max(1, Math.round(number(raw.w, fallback.w) / 3)),
          h: Math.max(1, Math.round(number(raw.h, fallback.h) / 4)),
        }
      : raw
  const width = clamp(Math.round(number(preset?.w ?? legacyFrame?.w, fallback.w)), MIN_W, COLUMNS)
  const height = clamp(Math.round(number(preset?.h ?? legacyFrame?.h, fallback.h)), MIN_H, MAX_H)
  return {
    x: clamp(Math.round(number(legacyFrame?.x, fallback.x)), 0, COLUMNS - width),
    y: clamp(Math.round(number(legacyFrame?.y, fallback.y)), 0, MAX_Y),
    w: width,
    h: height,
    size: requestedSize,
    visible: raw ? raw.visible !== false : fallback?.visible !== false,
    fit: raw && Object.prototype.hasOwnProperty.call(raw, 'fit') ? raw.fit : fallback?.fit || null,
  }
}

function defaultFrame(item) {
  return (
    item.defaultFrame || DEFAULT_LAYOUT[item.id] || { x: 0, y: 0, w: 2, h: 2, size: '2x2', visible: true }
  )
}

function sizePresets(item) {
  return item.id === 'tasks' ? TASK_SIZE_PRESETS : COMMON_SIZE_PRESETS
}

function sizeForFrame(item, frame) {
  const presets = sizePresets(item)
  if (frame?.size && presets.some((preset) => preset.id === frame.size)) return frame.size
  return presets.find((preset) => preset.w === frame?.w && preset.h === frame?.h)?.id || 'custom'
}

function frameForSize(item, frame, size) {
  const preset = sizePresets(item).find((candidate) => candidate.id === size)
  if (!preset) return frame
  return {
    ...frame,
    size: preset.id,
    fit: item.id === 'tasks' ? null : frame.fit,
    w: preset.w,
    h: preset.h,
    x: clamp(frame.x, 0, COLUMNS - preset.w),
    y: clamp(frame.y, 0, MAX_Y),
  }
}

// Migrate only layouts from before the Folia widget existed. The presence of
// its record (even if hidden) is the marker shared by all devices.
function restoreLayout(catalog, saved, legacy) {
  const migrating = !saved.folia && !!saved.focus
  const loaded = Object.fromEntries(
    catalog.map((item) => {
      const value = legacy && !['custom', 'stack'].includes(item.kind) ? null : saved[item.id]
      const box = normalizeBox(value, defaultFrame(item))
      if (migrating && item.id === 'folia') box.visible = false
      return [item.id, box]
    }),
  )
  if (migrating && loaded.folia) {
    const { focus, reminders } = loaded
    // Only shrink a reminder in the former default slot. An intentionally
    // moved or hidden reminder belongs to the user.
    if (
      reminders?.visible &&
      reminders.x === 2 &&
      reminders.y === 0 &&
      reminders.w === 2 &&
      reminders.h === 1 &&
      focus.x === 1 &&
      focus.y === 0
    ) {
      loaded.reminders = { ...DEFAULT_LAYOUT.reminders }
    }
    loaded.folia = findAutoPlacement(loaded, 'folia', loaded.folia, { x: focus.x + focus.w, y: focus.y })
  }
  return repairLoadedLayout(loaded)
}

function readLayout(catalog) {
  try {
    const raw = JSON.parse(workspaceStorage()?.getItem(STORAGE_KEY))
    if (raw && typeof raw === 'object')
      return restoreLayout(catalog, raw.layout || raw, Number(raw.gridColumns) !== COLUMNS)
  } catch {
    // The board remains usable when storage is unavailable.
  }
  return Object.fromEntries(catalog.map((item) => [item.id, defaultFrame(item)]))
}

function layoutFromServer(catalog, homeLayout) {
  const saved = Object.fromEntries(
    homeLayout.widgets.map(({ id, frame, size, fit, visible }) => [id, { ...frame, size, fit, visible }]),
  )
  return restoreLayout(catalog, saved, Number(homeLayout.columns) < COLUMNS)
}

function snappedSize(id, item, dx, dy) {
  if (!dx && !dy) return item
  const width = item.w + dx
  const height = item.h + dy
  const distance = (preset) => Math.abs(preset.w - width) + Math.abs(preset.h - height)
  const preset = [...sizePresets({ id })].sort((a, b) => distance(a) - distance(b))[0]
  return frameForSize({ id }, item, preset.id)
}

function nextPlacement(layout, item) {
  const base = defaultFrame(item)
  const entries = Object.entries(layout).filter(([, value]) => value?.visible !== false)
  for (let y = 0; y < MAX_Y; y += 1) {
    for (let x = 0; x <= COLUMNS - base.w; x += 1) {
      const candidate = { ...base, x, y, visible: true }
      if (
        !entries.some(([existingId, value]) => layoutOverlaps(layout, item.id, candidate, existingId, value))
      )
        return { ...candidate, visible: true }
    }
  }
  return { x: 0, y: MAX_Y, w: base.w, h: base.h, visible: true }
}

function moveWithKeyboard(layout, id, direction) {
  const item = layout[id]
  if (!item) return layout
  const delta = {
    ArrowLeft: [-1, 0],
    ArrowRight: [1, 0],
    ArrowUp: [0, -1],
    ArrowDown: [0, 1],
  }[direction]
  if (!delta) return layout
  return {
    ...layout,
    [id]: {
      ...item,
      fit: id === 'tasks' ? null : item.fit,
      x: clamp(item.x + delta[0], 0, COLUMNS - item.w),
      y: clamp(item.y + delta[1], 0, MAX_Y),
    },
  }
}

function renderInlineRichText(value) {
  const token = /(\[[^\]]+\]\((?:https?:\/\/|#)[^\s)]+\)|\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g
  const parts = []
  let cursor = 0
  let match
  while ((match = token.exec(value))) {
    if (match.index > cursor) parts.push(value.slice(cursor, match.index))
    const raw = match[0]
    if (raw.startsWith('**')) parts.push(<strong key={parts.length}>{raw.slice(2, -2)}</strong>)
    else if (raw.startsWith('*')) parts.push(<em key={parts.length}>{raw.slice(1, -1)}</em>)
    else if (raw.startsWith('`')) parts.push(<code key={parts.length}>{raw.slice(1, -1)}</code>)
    else {
      const link = raw.match(/^\[([^\]]+)\]\(((?:https?:\/\/|#)[^\s)]+)\)$/)
      if (link)
        parts.push(
          <a
            key={parts.length}
            href={link[2]}
            target={link[2].startsWith('http') ? '_blank' : undefined}
            rel={link[2].startsWith('http') ? 'noreferrer' : undefined}
          >
            {link[1]}
          </a>,
        )
      else parts.push(raw)
    }
    cursor = match.index + raw.length
  }
  if (cursor < value.length) parts.push(value.slice(cursor))
  return parts
}

function RichText({ value }) {
  const lines = String(value || '').split(/\r?\n/)
  return (
    <div className="custom-widget-richtext">
      {lines.map((line, index) => {
        const key = `${index}-${line}`
        if (/^###\s+/.test(line))
          return <h4 key={key}>{renderInlineRichText(line.replace(/^###\s+/, ''))}</h4>
        if (/^##\s+/.test(line)) return <h3 key={key}>{renderInlineRichText(line.replace(/^##\s+/, ''))}</h3>
        if (/^#\s+/.test(line)) return <h2 key={key}>{renderInlineRichText(line.replace(/^#\s+/, ''))}</h2>
        if (/^[-*]\s+/.test(line))
          return (
            <div className="custom-widget-richtext-list" key={key}>
              • {renderInlineRichText(line.replace(/^[-*]\s+/, ''))}
            </div>
          )
        return <p key={key}>{line ? renderInlineRichText(line) : '\u00a0'}</p>
      })}
    </div>
  )
}

function CustomCard({ item, preview = false }) {
  const custom = item.custom || {}
  const actions = Array.isArray(custom.actions)
    ? custom.actions.filter((action) => action?.label && action?.url)
    : []
  return (
    <section
      className="custom-widget-card"
      inert={preview}
      style={{ '--custom-accent': custom.accent || '#0b8f87' }}
    >
      <div className="custom-widget-card-head">
        <span className="custom-widget-dot" />
        <strong>{custom.title || item.label}</strong>
        {custom.link && (
          <a href={custom.link} target="_blank" rel="noreferrer" aria-label="打开卡片链接">
            <ExternalLink size={14} />
          </a>
        )}
      </div>
      {custom.image && (
        <img
          className="custom-widget-image"
          referrerPolicy="no-referrer"
          src={custom.image}
          alt={custom.imageAlt || custom.title || '自定义卡片图片'}
          loading="lazy"
        />
      )}
      <RichText value={custom.body || '这是一个自定义组件卡片。进入编辑模式可以修改内容。'} />
      {actions.length > 0 && (
        <div className="custom-widget-actions" aria-label="快捷操作">
          {actions.map((action) => (
            <a
              key={`${action.label}-${action.url}`}
              href={action.url}
              target={action.url.startsWith('http') ? '_blank' : undefined}
              rel={action.url.startsWith('http') ? 'noreferrer' : undefined}
            >
              {action.label}
            </a>
          ))}
        </div>
      )}
      <small>自定义组件</small>
    </section>
  )
}

function WidgetStackCard({ item, catalog }) {
  const children = catalog.filter((candidate) => item.children?.includes(candidate.id))
  const [active, setActive] = useState(0)
  useEffect(() => {
    if (children.length < 2) return undefined
    const timer = window.setInterval(() => setActive((current) => (current + 1) % children.length), 8000)
    return () => window.clearInterval(timer)
  }, [children.length])
  if (!children.length)
    return <CustomCard item={{ ...item, custom: { title: item.label, body: '堆叠里的组件已经被移除。' } }} />
  const child = children[active % children.length]
  return (
    <section className="widget-stack-card">
      <header className="widget-stack-head">
        <span>
          <Layers size={14} /> 智能堆叠
        </span>
        <small>{child.label}</small>
      </header>
      <div className="widget-stack-content">{child.content}</div>
      <div className="widget-stack-dots" aria-label="堆叠组件">
        {children.map((candidate, index) => (
          <button
            key={candidate.id}
            className={index === active ? 'active' : ''}
            aria-label={'显示' + candidate.label}
            onClick={() => setActive(index)}
          />
        ))}
      </div>
    </section>
  )
}

function customCatalogItem(record, sourceCatalog = []) {
  return {
    id: record.id,
    kind: record.kind || 'custom',
    type: record.type || 'custom-card',
    label: record.label || record.custom?.title || '自定义卡片',
    hint: record.hint || '自定义内容卡片',
    custom: record.custom,
    children: record.children || [],
    defaultFrame: record.frame
      ? { ...record.frame, size: record.size, visible: record.visible }
      : { x: 0, y: 0, w: 2, h: 2, size: '2x2', visible: true },
    content:
      record.kind === 'stack' ? (
        <WidgetStackCard item={record} catalog={sourceCatalog} />
      ) : (
        <CustomCard item={record} />
      ),
  }
}

function serializeLayout(catalog, layout) {
  return catalog.map((item) => {
    const box = layout[item.id] || defaultFrame(item)
    return {
      id: item.id,
      kind: item.kind || 'builtin',
      type: item.type || item.id,
      label: item.label,
      hint: item.hint || '',
      frame: { x: box.x, y: box.y, w: box.w, h: box.h },
      size: box.size || sizeForFrame(item, box),
      fit: box.fit || null,
      visible: box.visible !== false,
      locked: Boolean(item.locked),
      custom: item.custom || null,
      children: item.children || [],
    }
  })
}

export function WidgetBoard({ catalog, actions, summary }) {
  const { data, saveHomeLayout, toast } = useStack()
  const boardRef = useRef(null)
  const revisionRef = useRef(data?.homeLayout?.revision ?? null)
  const saveQueue = useRef(Promise.resolve())
  const remoteRevision = useRef(revisionRef.current)
  const [editing, setEditing] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [customEditor, setCustomEditor] = useState(null)
  const customBodyRef = useRef(null)
  const [customWidgets, setCustomWidgets] = useState(() =>
    (data?.homeLayout?.widgets || [])
      .filter((item) => ['custom', 'stack'].includes(item.kind))
      .map((item) => customCatalogItem(item, catalog)),
  )
  const allCatalog = useMemo(() => [...catalog, ...customWidgets], [catalog, customWidgets])
  const [layout, setLayout] = useState(() =>
    data?.homeLayout?.widgets?.length
      ? layoutFromServer([...catalog, ...customWidgets], data.homeLayout)
      : readLayout(allCatalog),
  )
  const [interaction, setInteraction] = useState(null)
  const [pushedIds, setPushedIds] = useState([])

  // Loading, resizing the window or switching tabs must not write back a
  // new revision. Compare actual data, never the catalog's React elements.
  const snapshot = JSON.stringify(serializeLayout(allCatalog, layout))
  const lastSaved = useRef(snapshot)
  const lastQueued = useRef(snapshot)

  // Keep one logical grid cell square at every viewport size. The board width
  // changes with the window, so the physical cell is measured instead of
  // being inferred from a preset or an internal scale factor.
  useLayoutEffect(() => {
    const board = boardRef.current
    if (!board) return undefined
    let frame = 0
    const updateCellSize = () => {
      const styles = getComputedStyle(board)
      const gap = Number.parseFloat(styles.columnGap) || 0
      // A phone folds the saved desktop rows into four visible columns.
      // The editor still uses the real eight-column coordinate space.
      const narrow = window.matchMedia('(max-width: 860px)').matches
      const folded = styles.getPropertyValue('--fold-widget-grid').trim() === '1'
      const columns = folded && !editing ? 4 : COLUMNS
      const inset = parseFloat(styles.paddingLeft) + parseFloat(styles.paddingRight)
      const available = (board.clientWidth - inset - gap * (columns - 1)) / columns
      // Landscape phones put editing in a side rail so that all three
      // default rows remain reachable without scrolling past the composer.
      const compact = styles.getPropertyValue('--fit-home-rows').trim() === '3'
      const availableHeight =
        board.clientHeight - parseFloat(styles.paddingTop) - parseFloat(styles.paddingBottom)
      const cell = compact
        ? Math.min(available, Math.max(64, (availableHeight - gap * 2) / 3))
        : Math.max(narrow && editing ? 96 : 24, available)
      const current = Number.parseFloat(styles.getPropertyValue('--widget-cell-size')) || 0
      if (Math.abs(current - cell) > 0.25) board.style.setProperty('--widget-cell-size', `${cell}px`)
    }
    // The first set of square rows can add a non-overlay vertical scrollbar.
    // Fit the new width before a horizontal gesture is mistaken for scrolling.
    const fitBoard = () => {
      const width = board.clientWidth
      updateCellSize()
      if (board.clientWidth !== width) updateCellSize()
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      if (document.hidden) fitBoard()
      else frame = requestAnimationFrame(fitBoard)
    }
    // Commit the actual grid before the first paint. The mobile fallback has
    // different column and row sizes, so deferring this shifts the whole page.
    fitBoard()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
    observer?.observe(board)
    window.addEventListener('resize', schedule)
    return () => {
      window.removeEventListener('resize', schedule)
      cancelAnimationFrame(frame)
      observer?.disconnect()
    }
  }, [editing])

  const items = useMemo(
    () => allCatalog.filter((item) => layout[item.id] && layout[item.id].visible !== false),
    [allCatalog, layout],
  )

  useEffect(() => {
    const server = data?.homeLayout
    // A fresh workspace or restored backup can legitimately have no saved
    // layout. Drop cards from an older cached revision without saving them.
    if (!Array.isArray(server?.widgets) || server.revision === revisionRef.current) return
    const customs = server.widgets
      .filter((item) => ['custom', 'stack'].includes(item.kind))
      .map((item) => customCatalogItem(item, catalog))
    const nextCatalog = [...catalog, ...customs]
    const next = layoutFromServer(nextCatalog, server)
    remoteRevision.current = server.revision
    revisionRef.current = server.revision
    lastSaved.current = JSON.stringify(serializeLayout(nextCatalog, next))
    lastQueued.current = lastSaved.current
    setInteraction(null)
    setPushedIds([])
    setCustomWidgets(customs)
    setLayout(next)
  }, [data?.homeLayout?.revision])

  useEffect(() => {
    // A drag can span several renders. Only persist the committed
    // drop (never a preview that can still be cancelled with Escape).
    if (interaction || lastQueued.current === snapshot) return
    lastQueued.current = snapshot
    const remoteAtEdit = remoteRevision.current
    // Queue the committed layout immediately so navigating away cannot
    // discard the last click. In-progress pointer moves are ignored above.
    try {
      workspaceStorage()?.setItem(STORAGE_KEY, JSON.stringify({ gridColumns: COLUMNS, layout }))
    } catch {
      // Local storage is an optional fallback.
    }
    if (!saveHomeLayout) return
    saveQueue.current = saveQueue.current.then(async () => {
      if (lastSaved.current === snapshot) return
      // Never apply an edit on top of another device's revision.
      if (remoteRevision.current !== remoteAtEdit) return
      try {
        const result = await saveHomeLayout({
          revision: revisionRef.current,
          widgets: JSON.parse(snapshot),
          columns: COLUMNS,
          rowHeight: 64,
          gap: 14,
        })
        revisionRef.current = result.revision
        lastSaved.current = snapshot
      } catch (error) {
        if (lastQueued.current === snapshot) lastQueued.current = lastSaved.current
        toast?.(error.message || '首页组件同步失败，请稍后重试。')
      }
    })
  }, [snapshot, interaction])

  useEffect(() => {
    if (!interaction) return undefined
    const move = (event) => {
      if (interaction.pointerId != null && event.pointerId !== interaction.pointerId) return
      const board = boardRef.current
      if (!board) return
      const rect = board.getBoundingClientRect()
      const styles = getComputedStyle(board)
      const gap = Number.parseFloat(styles.columnGap) || 0
      const rowGap = Number.parseFloat(styles.rowGap) || gap
      const cellWidth =
        Number.parseFloat(styles.getPropertyValue('--widget-cell-size')) ||
        (rect.width - gap * (COLUMNS - 1)) / COLUMNS
      const rowHeight = Number.parseFloat(styles.gridAutoRows) || 48
      const stepX = cellWidth + gap
      const stepY = rowHeight + rowGap
      const dx = Math.round((event.clientX - interaction.startX) / stepX)
      const dy = Math.round((event.clientY - interaction.startY) / stepY)
      const baseLayout = interaction.originLayout
      const item = baseLayout[interaction.id]
      if (!item) return
      const proposed =
        interaction.mode === 'move'
          ? {
              ...baseLayout,
              [interaction.id]: {
                ...item,
                x: clamp(interaction.origin.x + dx, 0, COLUMNS - item.w),
                y: clamp(interaction.origin.y + dy, 0, MAX_Y),
                // Moving the task card intentionally detaches it from the
                // weather-aligned frame. Otherwise a stale `fit` relation can
                // collapse it when it is dragged below the weather tile.
                fit: interaction.id === 'tasks' ? null : item.fit,
              },
            }
          : {
              ...baseLayout,
              [interaction.id]: snappedSize(interaction.id, item, dx, dy),
            }
      const resolved = resolveCollisions(proposed, interaction.id)
      const displaced = Object.keys(resolved).filter((id) => {
        if (id === interaction.id) return false
        const before = baseLayout[id]
        const after = resolved[id]
        return (
          before &&
          after &&
          before.visible !== false &&
          after.visible !== false &&
          (before.x !== after.x || before.y !== after.y || before.w !== after.w || before.h !== after.h)
        )
      })
      setPushedIds(displaced)
      setInteraction((current) =>
        current?.id === interaction.id
          ? {
              ...current,
              preview: resolved[interaction.id],
              displaced,
              pushTick: (current.pushTick || 0) + 1,
            }
          : current,
      )
      setLayout(resolved)
    }
    const end = () => {
      setInteraction(null)
      window.setTimeout(() => setPushedIds([]), 360)
    }
    const cancelInteraction = () => {
      setLayout(interaction.originLayout)
      setInteraction(null)
      setPushedIds([])
    }
    const cancel = (event) => {
      if (event.key === 'Escape') cancelInteraction()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end, { once: true })
    window.addEventListener('pointercancel', cancelInteraction, { once: true })
    window.addEventListener('blur', cancelInteraction, { once: true })
    window.addEventListener('keydown', cancel)
    return () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', cancelInteraction)
      window.removeEventListener('blur', cancelInteraction)
      window.removeEventListener('keydown', cancel)
    }
  }, [interaction])

  const startInteraction = (event, id, mode) => {
    if (!editing) return
    event.preventDefault()
    event.stopPropagation()
    const item = layout[id]
    if (!item || item.locked) return
    event.currentTarget.setPointerCapture?.(event.pointerId)
    setInteraction({
      id,
      mode,
      startX: event.clientX,
      startY: event.clientY,
      pointerId: event.pointerId,
      origin: { x: item.x, y: item.y, w: item.w, h: item.h },
      originLayout: layout,
      preview: { x: item.x, y: item.y, w: item.w, h: item.h },
      displaced: [],
      pushTick: 0,
    })
  }

  const reset = () => {
    setCustomWidgets([])
    setLayout(Object.fromEntries(Object.entries(DEFAULT_LAYOUT).map(([id, item]) => [id, { ...item }])))
    setPickerOpen(false)
  }

  const addWidget = (item) => {
    setLayout((current) => ({ ...current, [item.id]: nextPlacement(current, item) }))
    setPickerOpen(false)
  }

  const removeWidget = (id) => {
    const item = allCatalog.find((candidate) => candidate.id === id)
    setLayout((current) => {
      const next = { ...current, [id]: { ...current[id], visible: false } }
      if (item?.kind === 'stack') {
        for (const childId of item.children || [])
          if (next[childId]) next[childId] = { ...next[childId], visible: true }
      }
      // Preserve deliberate spaces. A fitted task returns to its preset
      // height when weather is hidden, which may push a neighboring tile.
      if (id === 'weather' && current.tasks?.fit === 'weather') {
        next.tasks = { ...current.tasks, fit: null }
      }
      return resolveCollisions(next)
    })
  }

  const autoArrange = () => setLayout((current) => autoArrangeLayout(current))

  const changeSize = (id, size) => {
    const item = allCatalog.find((candidate) => candidate.id === id)
    if (!item) return
    setLayout((current) => {
      const value = current[id]
      if (!value) return current
      if (size === 'fit-weather' && id === 'tasks' && current.weather?.visible) {
        const weather = current.weather
        const standard = frameForSize(item, value, 'task-standard')
        const right = weather.x < COLUMNS / 2
        const x = right ? COLUMNS - standard.w : 0
        const anchorX = right ? Math.min(weather.x, x - weather.w) : Math.max(weather.x, standard.w)
        return resolveCollisions(
          {
            ...current,
            weather: { ...weather, x: anchorX },
            tasks: { ...standard, fit: 'weather', x, y: Math.max(0, weather.y - 1) },
          },
          'tasks',
        )
      }
      return resolveCollisions({ ...current, [id]: frameForSize(item, value, size) }, id)
    })
  }

  const addSmartStack = () => {
    const children = allCatalog.filter((item) => ['weather', 'calendar', 'reminders'].includes(item.id))
    if (!children.length) return
    const record = {
      id: uid('stack'),
      kind: 'stack',
      type: 'smart-stack',
      label: '智能堆叠',
      hint: '按时间自动轮换组件',
      children: children.map((item) => item.id),
      defaultFrame: { x: 0, y: 0, w: 2, h: 2, size: '2x2', visible: true },
    }
    const stack = customCatalogItem(record, catalog)
    setCustomWidgets((current) => [...current, stack])
    setLayout((current) => {
      const next = { ...current, [record.id]: nextPlacement(current, record) }
      for (const child of record.children) if (next[child]) next[child] = { ...next[child], visible: false }
      if (next.tasks?.fit === 'weather') next.tasks = { ...next.tasks, fit: null }
      return compactLayout(next)
    })
    setPickerOpen(false)
  }

  const openCustomEditor = (item = null) => {
    setPickerOpen(false)
    setCustomEditor(
      item
        ? {
            id: item.id,
            title: item.custom?.title || item.label,
            body: item.custom?.body || '',
            accent: item.custom?.accent || '#0b8f87',
            link: item.custom?.link || '',
            image: item.custom?.image || '',
            imageAlt: item.custom?.imageAlt || '',
            actions: Array.isArray(item.custom?.actions)
              ? item.custom.actions.map((action) => ({ label: action.label || '', url: action.url || '' }))
              : [],
          }
        : {
            id: null,
            title: '',
            body: '',
            accent: '#0b8f87',
            link: '',
            image: '',
            imageAlt: '',
            actions: [],
          },
    )
  }

  const insertBodyMarkup = (prefix, suffix = prefix) => {
    const element = customBodyRef.current
    if (!element) return
    const start = element.selectionStart ?? customEditor.body.length
    const end = element.selectionEnd ?? start
    const selected = customEditor.body.slice(start, end) || '文字'
    const body = `${customEditor.body.slice(0, start)}${prefix}${selected}${suffix}${customEditor.body.slice(end)}`
    setCustomEditor((current) => ({ ...current, body }))
    requestAnimationFrame(() => {
      element.focus()
      element.setSelectionRange(start + prefix.length, start + prefix.length + selected.length)
    })
  }

  const addAction = () =>
    setCustomEditor((current) => ({
      ...current,
      actions: [...(current.actions || []), { label: '', url: '' }].slice(0, 3),
    }))

  const updateAction = (index, field, value) =>
    setCustomEditor((current) => ({
      ...current,
      actions: (current.actions || []).map((action, actionIndex) =>
        actionIndex === index ? { ...action, [field]: value } : action,
      ),
    }))

  const removeAction = (index) =>
    setCustomEditor((current) => ({
      ...current,
      actions: (current.actions || []).filter((_, actionIndex) => actionIndex !== index),
    }))

  const loadPicture = async (event) => {
    const file = event.target.files?.[0]
    event.target.value = ''
    if (!file) return
    if (!pictureTypes.includes(file.type) || !file.size || file.size > widgetImageLimit) {
      toast?.('请选择不超过 150 KB 的 PNG、JPEG 或 WebP 图片。')
      return
    }
    // Only the active editor may receive the result of this specific read.
    const request = Symbol()
    setCustomEditor((current) => current && { ...current, reading: request })
    try {
      const image = await new Promise((resolve, reject) => {
        const reader = new FileReader()
        reader.onload = () => resolve(reader.result)
        reader.onerror = reader.onabort = reject
        reader.readAsDataURL(file)
      })
      const preview = new Image()
      preview.src = image
      await preview.decode()
      setCustomEditor((current) =>
        current?.reading === request ? { ...current, reading: null, image, fileName: file.name } : current,
      )
    } catch {
      setCustomEditor((current) => (current?.reading === request ? { ...current, reading: null } : current))
      toast?.('无法读取这张图片，请重新选择。')
    }
  }

  const saveCustom = () => {
    const draft = customEditor
    if (!draft?.title.trim() || draft.reading) return
    if (draft.image.trim() && !draft.image.startsWith('data:')) {
      try {
        const url = new URL(draft.image.trim())
        if (url.username || url.password || !['http:', 'https:'].includes(url.protocol)) throw new Error()
        if (url.origin !== location.origin && url.origin !== 'https://is1-ssl.mzstatic.com') {
          toast?.('这个站点的图片不能直接显示，请选择本机图片。')
          return
        }
      } catch {
        toast?.('图片地址格式不正确。')
        return
      }
    }
    const id = draft.id || uid()
    const record = {
      id,
      kind: 'custom',
      type: 'custom-card',
      label: draft.title.trim().slice(0, 40),
      hint: '自定义内容卡片',
      custom: {
        title: draft.title.trim(),
        body: draft.body.trim(),
        accent: draft.accent || '#0b8f87',
        link: draft.link.trim() || null,
        image: draft.image.trim() || null,
        imageAlt: draft.imageAlt.trim(),
        actions: (draft.actions || [])
          .map((action) => ({ label: action.label.trim(), url: action.url.trim() }))
          .filter((action) => action.label && action.url),
      },
      defaultFrame: { x: 0, y: 0, w: 2, h: 2, size: '2x2', visible: true },
    }
    const revised = [...customWidgets.filter((item) => item.id !== id), record]
    if (imageBytesInLayout(revised) > widgetImageBudget) {
      toast?.('首页图片总量过大，请移除部分图片再保存。')
      return
    }
    setCustomWidgets((current) => {
      const next = current.filter((item) => item.id !== id)
      return [...next, customCatalogItem(record)]
    })
    if (!draft.id) setLayout((current) => ({ ...current, [id]: nextPlacement(current, record) }))
    setCustomEditor(null)
  }

  const available = allCatalog.filter((item) => layout[item.id]?.visible === false)
  const activeInteractionItem = interaction ? allCatalog.find((item) => item.id === interaction.id) : null
  const activeInteractionFrame = interaction ? interaction.preview || layout[interaction.id] : null

  return (
    <div
      className={
        'widget-board overview today-layout' +
        (editing ? ' is-editing' : '') +
        (interaction ? ' has-interaction' : '')
      }
      ref={boardRef}
    >
      <div className="widget-board-toolbar" role="toolbar" aria-label="首页组件">
        <div className="widget-board-title">
          <span>今天</span>
          <small>
            {editing
              ? activeInteractionItem && activeInteractionFrame
                ? `${interaction.mode === 'move' ? '正在移动' : '正在调整'} ${activeInteractionItem.label} · ${activeInteractionFrame.w} × ${activeInteractionFrame.h} · 松开鼠标放置`
                : '拖动、缩放或自动整理组件 · 网格吸附已开启'
              : summary}
          </small>
        </div>
        <div className="widget-board-actions">
          {!editing && actions}
          {editing && (
            <>
              <button
                className="widget-action"
                onClick={() => setPickerOpen((open) => !open)}
                aria-expanded={pickerOpen}
              >
                <Plus size={15} /> 添加组件
              </button>
              <button className="widget-action" onClick={autoArrange}>
                <Wand2 size={14} /> 自动排版
              </button>
              <button className="widget-action" onClick={reset}>
                <RotateCcw size={14} /> 恢复默认
              </button>
              <button
                className="widget-action primary"
                onClick={() => {
                  setEditing(false)
                  setPickerOpen(false)
                }}
              >
                <Check size={15} /> 完成
              </button>
            </>
          )}
          {!editing && (
            <button
              className="widget-action"
              aria-label="编辑组件"
              title="编辑组件"
              onClick={() => setEditing(true)}
            >
              <Pencil size={14} /> 编辑组件
            </button>
          )}
        </div>
        {editing && pickerOpen && (
          <div className="widget-picker" role="menu" aria-label="添加组件">
            {available.map((item) => (
              <button key={item.id} role="menuitem" onClick={() => addWidget(item)}>
                <Plus size={15} />
                <span>{item.label}</span>
                <small>{item.hint}</small>
              </button>
            ))}
            <button role="menuitem" onClick={() => openCustomEditor()}>
              <Sparkles size={15} />
              <span>自定义卡片</span>
              <small>标题、正文、颜色和链接</small>
            </button>
            <button role="menuitem" onClick={addSmartStack}>
              <Layers size={15} />
              <span>智能堆叠</span>
              <small>按时间自动轮换天气、日历和提醒</small>
            </button>
            {!available.length && <p>现有组件都已添加，可以继续创建自定义卡片。</p>}
          </div>
        )}
        {editing && customEditor && (
          <div className="widget-create-panel" role="dialog" aria-label="自定义组件">
            <div className="widget-create-heading">
              <div>
                <strong>{customEditor.id ? '编辑自定义卡片' : '新建自定义卡片'}</strong>
                <small>内容会同步到你的其他设备</small>
              </div>
              <button className="widget-create-close" onClick={() => setCustomEditor(null)} aria-label="关闭">
                <X size={15} />
              </button>
            </div>
            <input
              value={customEditor.title}
              onChange={(event) => setCustomEditor((current) => ({ ...current, title: event.target.value }))}
              placeholder="卡片标题"
              maxLength={80}
              autoFocus
            />
            <textarea
              ref={customBodyRef}
              value={customEditor.body}
              onChange={(event) => setCustomEditor((current) => ({ ...current, body: event.target.value }))}
              placeholder="支持 Markdown 风格的富文本，例如 **重点**、*强调*、- 清单、[链接](#tasks)"
              maxLength={1200}
              rows={4}
            />
            <div className="widget-rich-toolbar" aria-label="富文本工具">
              <button type="button" onClick={() => insertBodyMarkup('**')} aria-label="加粗">
                <Bold size={13} />
              </button>
              <button type="button" onClick={() => insertBodyMarkup('*')} aria-label="斜体">
                <Italic size={13} />
              </button>
              <button type="button" onClick={() => insertBodyMarkup('- ', '')} aria-label="列表">
                <List size={13} />
              </button>
              <button type="button" onClick={() => insertBodyMarkup('[', '](#today)')} aria-label="链接">
                <Link2 size={13} />
              </button>
              <small>支持标题、列表、链接、加粗和斜体</small>
            </div>
            <div className="widget-create-row">
              <label>
                <span>强调色</span>
                <input
                  type="color"
                  value={customEditor.accent}
                  onChange={(event) =>
                    setCustomEditor((current) => ({ ...current, accent: event.target.value }))
                  }
                />
              </label>
              <input
                value={customEditor.link}
                onChange={(event) => setCustomEditor((current) => ({ ...current, link: event.target.value }))}
                placeholder="可选链接 https://…"
                type="url"
              />
            </div>
            <div className="widget-create-media">
              <label>
                <span>
                  <ImageIcon size={13} /> 图片 URL
                </span>
                <input
                  value={customEditor.image.startsWith('data:') ? '' : customEditor.image}
                  disabled={Boolean(customEditor.reading)}
                  onChange={(event) =>
                    setCustomEditor((current) => ({ ...current, image: event.target.value, fileName: '' }))
                  }
                  placeholder="可选 https://…"
                  type="url"
                />
              </label>
              <div className="widget-file-row">
                <label className="widget-action">
                  <input
                    type="file"
                    aria-label="选择本机图片"
                    accept={pictureTypes.join(',')}
                    onChange={loadPicture}
                  />
                  选择本机图片
                </label>
                <small>
                  {customEditor.reading
                    ? '正在读取…'
                    : customEditor.image.startsWith('data:')
                      ? customEditor.fileName || '已添加图片'
                      : 'PNG、JPEG、WebP · 150 KB 以内'}
                </small>
                {customEditor.image && (
                  <button
                    type="button"
                    aria-label="移除图片"
                    className="widget-action"
                    onClick={() =>
                      setCustomEditor((current) => ({ ...current, image: '', reading: null, fileName: '' }))
                    }
                  >
                    <X size={13} />
                  </button>
                )}
              </div>
              <input
                value={customEditor.imageAlt}
                onChange={(event) =>
                  setCustomEditor((current) => ({ ...current, imageAlt: event.target.value }))
                }
                placeholder="图片替代文字"
                maxLength={120}
              />
            </div>
            <div className="widget-create-actions-heading">
              <span>快捷操作</span>
              <button
                type="button"
                className="widget-action subtle"
                onClick={addAction}
                disabled={(customEditor.actions || []).length >= 3}
              >
                <Plus size={13} /> 添加操作
              </button>
            </div>
            {(customEditor.actions || []).map((action, index) => (
              <div className="widget-create-action-row" key={`action-${index}`}>
                <input
                  value={action.label}
                  onChange={(event) => updateAction(index, 'label', event.target.value)}
                  placeholder="按钮名称"
                  maxLength={24}
                />
                <input
                  value={action.url}
                  onChange={(event) => updateAction(index, 'url', event.target.value)}
                  placeholder="#tasks 或 https://…"
                  type="text"
                  maxLength={500}
                />
                <button
                  type="button"
                  className="widget-create-remove-action"
                  onClick={() => removeAction(index)}
                  aria-label="删除快捷操作"
                >
                  <X size={13} />
                </button>
              </div>
            ))}
            <div className="widget-create-preview" aria-label="卡片预览">
              <small>预览 · 保存后可打开链接</small>
              <CustomCard
                preview
                item={{
                  label: customEditor.title || '自定义卡片',
                  custom: {
                    title: customEditor.title || '自定义卡片',
                    body: customEditor.body,
                    accent: customEditor.accent,
                    link: customEditor.link,
                    image: customEditor.image,
                    imageAlt: customEditor.imageAlt,
                    actions: customEditor.actions,
                  },
                }}
              />
            </div>
            <div className="widget-create-actions">
              <button className="widget-action" onClick={() => setCustomEditor(null)}>
                取消
              </button>
              <button
                className="widget-action primary"
                disabled={!customEditor.title.trim() || Boolean(customEditor.reading)}
                onClick={saveCustom}
              >
                保存卡片
              </button>
            </div>
          </div>
        )}
      </div>
      {interaction &&
        (() => {
          const preview = interaction.preview || layout[interaction.id]
          if (!preview) return null
          const activeLabel = allCatalog.find((candidate) => candidate.id === interaction.id)?.label || '组件'
          const actionLabel = interaction.mode === 'resize' ? '正在调整' : '正在移动'
          const collisionLabel = interaction.displaced?.length
            ? `，将自动下移 ${interaction.displaced.length} 个组件`
            : '，当前位置可放置'
          return (
            <div className="widget-drag-live" role="status" aria-live="polite" aria-atomic="true">
              {actionLabel} {activeLabel}，位置第 {preview.x + 1} 列第 {preview.y + 1} 行，尺寸 {preview.w} ×{' '}
              {preview.h}
              {collisionLabel}
            </div>
          )
        })()}
      {interaction && (interaction.preview || layout[interaction.id]) && (
        <div className="widget-preview-layer" aria-hidden="true">
          <div
            className="widget-drop-preview"
            style={{
              gridColumn: `${(interaction.preview || layout[interaction.id]).x + 1} / span ${
                (interaction.preview || layout[interaction.id]).w
              }`,
              gridRow: `${(interaction.preview || layout[interaction.id]).y + 1} / span ${
                (interaction.preview || layout[interaction.id]).h
              }`,
            }}
          >
            <span>
              放置 · {(interaction.preview || layout[interaction.id]).w} ×{' '}
              {(interaction.preview || layout[interaction.id]).h}
            </span>
          </div>
        </div>
      )}
      {items.map((item) => {
        const box = layout[item.id]
        if (!box) return null
        return (
          <article
            key={item.id}
            className={
              'widget-item' +
              (interaction?.id === item.id ? ' is-dragging' : '') +
              (pushedIds.includes(item.id) ? ' is-pushed' : '')
            }
            data-widget-id={item.id}
            data-widget-size={sizeForFrame(item, box)}
            data-fit={box.fit || undefined}
            data-push-tick={interaction?.pushTick || 0}
            style={(() => {
              const fitSpan = collisionFrame(layout, item.id, box).h
              return {
                '--tile-order': box.y * COLUMNS + box.x,
                '--tile-width': Math.min(4, box.w),
                '--tile-height': item.id === 'tasks' ? Math.max(3, Math.min(5, fitSpan)) : box.h,
                gridColumn: `${box.x + 1} / span ${box.w}`,
                gridRow: `${box.y + 1} / span ${fitSpan}`,
              }
            })()}
          >
            {pushedIds.includes(item.id) && (
              <span
                key={`${item.id}-${interaction?.pushTick || 0}`}
                className="widget-collision-bloom"
                aria-hidden="true"
              />
            )}
            <div className="widget-content">{item.content}</div>
            {editing && (
              <>
                <div className="widget-edit-chrome">
                  <span>{item.label}</span>
                  <div className="widget-edit-actions">
                    <select
                      className="widget-size-select"
                      aria-label={item.label + '尺寸'}
                      value={
                        item.id === 'tasks' && box.fit === 'weather' ? 'fit-weather' : sizeForFrame(item, box)
                      }
                      onChange={(event) => changeSize(item.id, event.target.value)}
                    >
                      {item.id === 'tasks' && layout.weather?.visible !== false && (
                        <option value="fit-weather">与天气对齐</option>
                      )}
                      {sizeForFrame(item, box) === 'custom' && <option value="custom">自定义</option>}
                      {sizePresets(item).map((preset) => (
                        <option key={preset.id} value={preset.id}>
                          {preset.label}
                        </option>
                      ))}
                    </select>
                    {item.kind === 'custom' && (
                      <button
                        className="widget-edit"
                        aria-label={'编辑' + item.label}
                        onClick={() => openCustomEditor(item)}
                      >
                        <Pencil size={12} />
                      </button>
                    )}
                    <button
                      className="widget-remove"
                      aria-label={'移除' + item.label}
                      onClick={() => removeWidget(item.id)}
                    >
                      <X size={13} />
                    </button>
                  </div>
                </div>
                <button
                  className="widget-drag-handle"
                  aria-label={'拖动' + item.label}
                  title="拖动组件"
                  onPointerDown={(event) => startInteraction(event, item.id, 'move')}
                  onKeyDown={(event) => {
                    if (event.key.startsWith('Arrow')) {
                      event.preventDefault()
                      setLayout((current) =>
                        resolveCollisions(moveWithKeyboard(current, item.id, event.key), item.id),
                      )
                    }
                  }}
                >
                  <Grip size={16} />
                </button>
                <button
                  className="widget-resize-handle"
                  aria-label={'调整' + item.label + '大小'}
                  title="调整大小"
                  onPointerDown={(event) => startInteraction(event, item.id, 'resize')}
                  onKeyDown={(event) => {
                    if (!event.key.startsWith('Arrow')) return
                    event.preventDefault()
                    setLayout((current) => {
                      const value = current[item.id]
                      const sizes = sizePresets(item)
                      const direction = ['ArrowUp', 'ArrowLeft'].includes(event.key) ? -1 : 1
                      const index = sizes.findIndex((preset) => preset.id === sizeForFrame(item, value))
                      const preset = sizes[clamp(index + direction, 0, sizes.length - 1)]
                      if (preset.id === value.size && !value.fit) return current
                      return resolveCollisions(
                        { ...current, [item.id]: frameForSize(item, value, preset.id) },
                        item.id,
                      )
                    })
                  }}
                >
                  <Maximize2 size={13} />
                </button>
              </>
            )}
          </article>
        )
      })}
      {!items.length && !editing && (
        <div className="widget-empty-state">
          <Layers size={20} />
          <strong>你的工作台还是空的</strong>
          <span>进入编辑模式添加组件或创建自定义卡片。</span>
        </div>
      )}
    </div>
  )
}
