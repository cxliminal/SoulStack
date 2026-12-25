import React, { useEffect, useMemo, useRef, useState } from 'react'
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

const STORAGE_KEY = 'soulstack.home.widgets.v3'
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
const OPTIONAL_CARD_IDS = new Set(['projects', 'meetings', 'learning'])
const OPTIONAL_CARD_MIGRATION_KEY = 'soulstack.home.widgets.optional-v2'

const DEFAULT_LAYOUT = {
  clock: { x: 0, y: 0, w: 1, h: 1, size: '1x1', visible: true },
  focus: { x: 1, y: 0, w: 1, h: 1, size: '1x1', visible: true },
  weather: { x: 0, y: 1, w: 2, h: 2, size: '2x2', visible: true },
  calendar: { x: 2, y: 1, w: 2, h: 2, size: '2x2', visible: true },
  reminders: { x: 0, y: 3, w: 2, h: 1, size: '2x1', visible: true },
  // The task surface visually fits the weather tile's bottom edge. Its grid
  // height is recalculated at render time when the neighboring tile changes.
  tasks: { x: 4, y: 0, w: 4, h: 6, size: 'task-standard', visible: true, fit: 'weather' },
  projects: { x: 0, y: 0, w: 2, h: 1, size: '2x1', visible: false },
  meetings: { x: 0, y: 0, w: 2, h: 1, size: '2x1', visible: false },
  learning: { x: 0, y: 0, w: 2, h: 1, size: '2x1', visible: false },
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

function resolveCollisions(layout, activeId) {
  const next = { ...layout }
  const order = [activeId, ...Object.keys(next).filter((id) => id !== activeId)]
  for (let index = 0; index < order.length; index += 1) {
    const id = order[index]
    const item = next[id]
    if (!item || item.visible === false) continue
    let placed = item
    let guard = 0
    while (guard < 100) {
      const blocker = order
        .slice(0, index)
        .map((previousId) => next[previousId])
        .find((previous) => previous && previous.visible !== false && overlaps(placed, previous))
      if (!blocker) break
      placed = { ...placed, y: clamp(blocker.y + blocker.h, 0, MAX_Y) }
      guard += 1
    }
    next[id] = placed
  }
  return next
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
      if (!Object.values(next).some((previous) => overlaps(candidate, previous))) break
      y += 1
    }
    next[id] = { ...item, y: clamp(y, 0, MAX_Y) }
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
    fit: raw?.fit || fallback?.fit || null,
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
    w: preset.w,
    h: preset.h,
    x: clamp(frame.x, 0, COLUMNS - preset.w),
    y: clamp(frame.y, 0, MAX_Y),
  }
}

function readLayout(catalog) {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY))
    if (!raw || typeof raw !== 'object')
      return hideStaleOptionalCards(
        Object.fromEntries(catalog.map((item) => [item.id, defaultFrame(item)])),
        catalog,
      )
    const legacy = !raw.layout || Number(raw.gridColumns) !== COLUMNS
    const saved = raw.layout || raw
    const loaded = Object.fromEntries(
      catalog.map((item) => [
        item.id,
        legacy && item.kind === 'builtin'
          ? defaultFrame(item)
          : normalizeBox(saved[item.id], defaultFrame(item)),
      ]),
    )
    return hideStaleOptionalCards(resolveCollisions(loaded, catalog[0]?.id), catalog)
  } catch {
    return hideStaleOptionalCards(
      Object.fromEntries(catalog.map((item) => [item.id, defaultFrame(item)])),
      catalog,
    )
  }
}

function hideStaleOptionalCards(layout, catalog) {
  let migrate = false
  try {
    migrate = !localStorage.getItem(OPTIONAL_CARD_MIGRATION_KEY)
    if (migrate) localStorage.setItem(OPTIONAL_CARD_MIGRATION_KEY, '1')
  } catch {
    // The layout remains usable when storage is unavailable.
  }
  if (!migrate) return layout
  const next = { ...layout }
  for (const item of catalog) {
    if ((!item.kind || item.kind === 'builtin') && OPTIONAL_CARD_IDS.has(item.id) && next[item.id]) {
      next[item.id] = { ...next[item.id], visible: false }
    }
  }
  return next
}

function layoutFromServer(catalog, homeLayout) {
  const saved = new Map((homeLayout?.widgets || []).map((item) => [item.id, item]))
  const legacyGrid = Number(homeLayout?.columns) < COLUMNS
  const loaded = Object.fromEntries(
    catalog.map((item) => {
      const serverItem = saved.get(item.id)
      return [
        item.id,
        normalizeBox(
          legacyGrid && item.kind === 'builtin'
            ? undefined
            : serverItem?.frame
              ? { ...serverItem.frame, size: serverItem.size }
              : undefined,
          defaultFrame(item),
        ),
      ]
    }),
  )
  return hideStaleOptionalCards(resolveCollisions(loaded, catalog[0]?.id), catalog)
}

function nextPlacement(layout, item) {
  const base = defaultFrame(item)
  const entries = Object.values(layout).filter((value) => value?.visible !== false)
  for (let y = 0; y < MAX_Y; y += 1) {
    for (let x = 0; x <= COLUMNS - base.w; x += 1) {
      const candidate = { x, y, w: base.w, h: base.h }
      if (!entries.some((value) => overlaps(candidate, value))) return { ...candidate, visible: true }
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
    <section className="custom-widget-card" style={{ '--custom-accent': custom.accent || '#0b8f87' }}>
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
    defaultFrame: record.frame || { x: 0, y: 0, w: 2, h: 2, size: '2x2', visible: true },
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
      visible: box.visible !== false,
      locked: Boolean(item.locked),
      custom: item.custom || null,
      children: item.children || [],
    }
  })
}

export function WidgetBoard({ catalog }) {
  const { data, saveHomeLayout, toast } = useStack()
  const boardRef = useRef(null)
  const revisionRef = useRef(data?.homeLayout?.revision ?? null)
  const suppressSaveRef = useRef(false)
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

  // Keep one logical grid cell square at every viewport size. The board width
  // changes with the window, so the physical cell is measured instead of
  // being inferred from a preset or an internal scale factor.
  useEffect(() => {
    const board = boardRef.current
    if (!board || typeof ResizeObserver === 'undefined') return undefined
    let frame = 0
    const updateCellSize = () => {
      const styles = getComputedStyle(board)
      const gap = Number.parseFloat(styles.columnGap) || 0
      // Use the scroll container's content width. The border box includes the
      // vertical scrollbar, which otherwise creates a one-pixel horizontal
      // overflow and steals desktop history-swipe gestures.
      const width = board.clientWidth
      // The board now uses eight literal columns. The cell follows the usable
      // width and remains bounded by the viewport so every tile stays square.
      const horizontalCell = (width - gap * (COLUMNS - 1)) / COLUMNS
      const cell = Math.max(72, Math.min(220, horizontalCell))
      const current = Number.parseFloat(styles.getPropertyValue('--widget-cell-size')) || 0
      if (Math.abs(current - cell) > 0.25) board.style.setProperty('--widget-cell-size', `${cell}px`)
    }
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(updateCellSize)
    }
    schedule()
    const observer = new ResizeObserver(schedule)
    observer.observe(board)
    return () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }
  }, [])

  const items = useMemo(
    () => allCatalog.filter((item) => layout[item.id] && layout[item.id].visible !== false),
    [allCatalog, layout],
  )

  useEffect(() => {
    const server = data?.homeLayout
    if (!server?.widgets?.length || server.revision === revisionRef.current) return
    const customs = server.widgets
      .filter((item) => ['custom', 'stack'].includes(item.kind))
      .map((item) => customCatalogItem(item, catalog))
    suppressSaveRef.current = true
    revisionRef.current = server.revision
    setCustomWidgets(customs)
    setLayout(layoutFromServer([...catalog, ...customs], server))
  }, [data?.homeLayout?.revision])

  useEffect(() => {
    const timer = window.setTimeout(async () => {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ gridColumns: COLUMNS, layout }))
      } catch {
        // The board remains usable when local storage is unavailable.
      }
      if (suppressSaveRef.current) {
        suppressSaveRef.current = false
        return
      }
      if (!saveHomeLayout) return
      try {
        const result = await saveHomeLayout({
          revision: revisionRef.current,
          widgets: serializeLayout(allCatalog, layout),
          columns: COLUMNS,
          rowHeight: 64,
          gap: 14,
        })
        revisionRef.current = result.revision
      } catch (error) {
        toast?.(error.message || '首页组件同步失败，请稍后重试。')
      }
    }, 450)
    return () => window.clearTimeout(timer)
  }, [layout, customWidgets])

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
              },
            }
          : {
              ...baseLayout,
              [interaction.id]: {
                ...item,
                w: clamp(interaction.origin.w + dx, MIN_W, COLUMNS - item.x),
                h: clamp(interaction.origin.h + dy, MIN_H, MAX_H),
              },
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
    suppressSaveRef.current = false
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
      return compactLayout(next)
    })
  }

  const autoArrange = () => setLayout((current) => compactLayout(current))

  const applySizePreset = (id, size) => {
    setLayout((current) => {
      const item = allCatalog.find((candidate) => candidate.id === id)
      const frame = current[id]
      if (!item || !frame || size === 'custom') return current
      return resolveCollisions({ ...current, [id]: frameForSize(item, frame, size) }, id)
    })
  }

  const changeSize = (id, size) => {
    const item = allCatalog.find((candidate) => candidate.id === id)
    if (!item) return
    setLayout((current) => {
      const value = current[id]
      if (!value) return current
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

  const saveCustom = () => {
    const draft = customEditor
    if (!draft?.title.trim()) return
    const id = draft.id || uid()
    const record = {
      id,
      kind: 'custom',
      type: 'custom-card',
      label: draft.title.trim(),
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
              : '你的工作台'}
          </small>
        </div>
        <div className="widget-board-actions">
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
            <button className="widget-action" onClick={() => setEditing(true)}>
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
                  value={customEditor.image}
                  onChange={(event) =>
                    setCustomEditor((current) => ({ ...current, image: event.target.value }))
                  }
                  placeholder="可选 https://…"
                  type="url"
                />
              </label>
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
              <small>预览</small>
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
              <button className="widget-action primary" onClick={saveCustom}>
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
              const weather = layout.weather
              const fitSpan =
                item.id === 'tasks' && box.fit === 'weather' && weather?.visible !== false
                  ? Math.max(1, weather.y + weather.h - box.y)
                  : box.h
              return {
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
                      value={sizeForFrame(item, box)}
                      onChange={(event) => changeSize(item.id, event.target.value)}
                    >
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
                      const delta = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
                      const vertical = event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
                      return resolveCollisions(
                        {
                          ...current,
                          [item.id]: {
                            ...value,
                            w: clamp(value.w + delta, MIN_W, COLUMNS - value.x),
                            h: clamp(value.h + vertical, MIN_H, MAX_H),
                          },
                        },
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
