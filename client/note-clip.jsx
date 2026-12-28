import React, { useRef, useState } from 'react'
import { NotebookPen, ArrowUpRight, Pin } from 'lucide-react'
import { useStack } from './common'
import { LinkDialog, identity, connectNote } from './note-relationships-ui'
import { useRelatedNotes } from './related-notes.mjs'

const ClipDialog = React.lazy(() => import('./note-clip-dialog'))

function captureSelection(button) {
  // Never pull text from another turn, record, or unrelated editor.
  const container = button.closest('.turn,.segment-row,.task-section,.project-detail,.meeting-studio')
  if (!container) return ''
  const field = document.activeElement
  if (field instanceof HTMLTextAreaElement && container.contains(field))
    return field.value.slice(field.selectionStart, field.selectionEnd).trim()
  const selection = window.getSelection()
  if (
    !selection?.rangeCount ||
    selection.isCollapsed ||
    !container.contains(selection.getRangeAt(0).commonAncestorContainer)
  )
    return ''
  return selection.toString().trim()
}

export function NoteClip({
  folder,
  title,
  content,
  route,
  label = '存为笔记',
  disabled = false,
  compact = false,
  mode,
}) {
  const [open, setOpen] = useState(false)
  const excerpt = useRef('')
  return (
    <>
      <button
        className={compact ? 'icon' : 'link small nr-link-icon'}
        type="button"
        disabled={disabled}
        title={label}
        aria-label={label}
        onPointerDown={(e) => {
          excerpt.current = captureSelection(e.currentTarget)
        }}
        onClick={(e) => {
          if (!e.detail) excerpt.current = captureSelection(e.currentTarget)
          setOpen(true)
        }}
      >
        <NotebookPen size={14} />
        {!compact && label}
      </button>
      {open && (
        <React.Suspense
          fallback={
            <LinkDialog title="保存到笔记" close={() => setOpen(false)}>
              <span role="status">正在加载笔记…</span>
            </LinkDialog>
          }
        >
          <ClipDialog
            key={route}
            {...{ folder, title, route, mode }}
            content={excerpt.current || content}
            close={() => setOpen(false)}
          />
        </React.Suspense>
      )}
    </>
  )
}

export function RelatedNotes({ route, source = false, project = false }) {
  const { items, error } = useRelatedNotes(route)
  const { toast } = useStack()
  const [open, toggle] = useState(false)
  const [busy, setBusy] = useState(false)
  async function pin(row) {
    setBusy(true)
    try {
      await connectNote({ op: 'pin', ...identity(row), route: row.route, pinned: !row.pinned })
    } catch (e) {
      toast(e.message)
    } finally {
      setBusy(false)
    }
  }
  if (!items.length && !error) return null
  return (
    <div className={project ? 'nr-project' : 'nr-inline'}>
      {error && <small role="alert">{error}</small>}
      {items.slice(0, open ? undefined : project ? 4 : 2).map((row) => (
        <div className="nr-row" key={row.id + row.route}>
          <a
            href={'#notes/' + row.id + (row.line ? '/L' + row.line : '')}
            className="nr-chip"
            title={row.path}
          >
            <ArrowUpRight size={13} />
            <span>
              {source && row.line ? '打开来源笔记' : '《' + row.path + '》'}
              {row.label ? ' · ' + row.label : ''}
              {project &&
                ' · ' + new Date(row.updatedAt).toLocaleDateString('zh-CN', { timeZone: 'Asia/Shanghai' })}
            </span>
          </a>
          {project && (
            <button
              type="button"
              className="icon"
              aria-label={(row.pinned ? '取消置顶关联笔记 ' : '置顶关联笔记 ') + row.path}
              aria-pressed={row.pinned}
              disabled={busy}
              onClick={() => pin(row)}
            >
              <Pin size={14} fill={row.pinned ? 'currentColor' : 'none'} />
            </button>
          )}
        </div>
      ))}
      {items.length > (project ? 4 : 2) && (
        <button type="button" className="link small" onClick={() => toggle(!open)}>
          {open ? '收起' : '全部 ' + items.length + ' 篇'}
        </button>
      )}
    </div>
  )
}

export function NoteSources({ sources }) {
  return sources?.length ? (
    <div className="row wrap meta" aria-label="笔记来源">
      {sources.map((s, i) => (
        <a
          key={s.id + '-' + i}
          className="link small"
          title={s.version ? '打开来源 · 来源版本 v' + s.version : s.path}
          href={s.route ? '#' + s.route : '#notes/' + s.id + '/L' + s.line}
        >
          [{i + 1}] {s.path} · {s.label || '第 ' + s.line + ' 行'}
        </a>
      ))}
    </div>
  ) : null
}
