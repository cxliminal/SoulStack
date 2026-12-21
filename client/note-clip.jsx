import React, { useEffect, useMemo, useRef, useState } from 'react'
import { NotebookPen, ArrowUpRight, Pin } from 'lucide-react'
import { api, go, useStack } from './common'
import { parseNote } from '../shared/note-document.mjs'
import { LinkDialog, identity, connectNote } from './note-relationships-ui'

function useRelatedNotes(route) {
  const [items, setItems] = useState([])
  const [error, setError] = useState('')
  useEffect(() => {
    let controller
    const load = () => {
      controller?.abort()
      const request = new AbortController()
      controller = request
      api('notes/relations/list?route=' + encodeURIComponent(route), null, { signal: request.signal })
        .then((rows) => {
          if (!request.signal.aborted) {
            setItems(rows)
            setError('')
          }
        })
        .catch((e) => {
          if (!request.signal.aborted) setError(e.message)
        })
    }
    setItems([])
    load()
    window.addEventListener('soulstack:note-links', load)
    window.addEventListener('focus', load)
    return () => {
      controller?.abort()
      window.removeEventListener('soulstack:note-links', load)
      window.removeEventListener('focus', load)
    }
  }, [route])
  return { items, error }
}

function Picker({ select }) {
  const [query, search] = useState('')
  const [list, setList] = useState([])
  const [error, fail] = useState('')
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    const signal = controller.signal
    setLoading(true)
    const timer = setTimeout(
      () => {
        api('notes/search', { query, sort: query ? 'relevance' : 'recent' }, { signal })
          .then((result) => {
            if (!signal.aborted) {
              setList(result.results)
              fail('')
            }
          })
          .catch((e) => {
            if (!signal.aborted) fail(e.message)
          })
          .finally(() => {
            if (!signal.aborted) setLoading(false)
          })
      },
      query ? 160 : 0,
    )
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query])
  return (
    <>
      <input
        placeholder="查找目标笔记，可搜正文、标题或标签"
        aria-label="查找目标笔记"
        value={query}
        onChange={(e) => search(e.target.value)}
      />
      <div className="nr-list">
        {loading ? (
          <small>查找中…</small>
        ) : error ? (
          <p role="alert">{error}</p>
        ) : list.length ? (
          list.map((n) => (
            <button key={n.id} type="button" onClick={() => select(n.id)}>
              {n.path}
            </button>
          ))
        ) : (
          <small>找不到笔记，请换一个词或新建。</small>
        )}
      </div>
    </>
  )
}

const nameOf = (title) =>
  [
    ...String(title || '')
      .normalize('NFKC')
      .replace(/[\x00-\x1f\x7f#\\/:*?"<>|\[\]^]+/g, ' ')
      .trim(),
  ]
    .slice(0, 48)
    .join('')
    .replace(/^\.+|\.md$|\.+$/gi, '')
    .trim() || '摘录'

function ClipDialog({ folder, title, route, content, close, mode: initial = 'clip' }) {
  const [text, edit] = useState(() =>
    String(typeof content === 'function' ? content() : content || '').trim(),
  )
  const [mode, setMode] = useState(initial)
  const [label, setLabel] = useState('')
  const [note, choose] = useState(null)
  const [heading, setHeading] = useState('')
  const [share, allow] = useState(false)
  const [result, done] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [name, setName] = useState(() => nameOf(title))
  const request = useRef({ id: crypto.randomUUID() })
  const history = useRelatedNotes(route)
  const headings = useMemo(() => (note ? parseNote(note.markdown).headings : []), [note])
  const picking = mode !== 'clip' && !note
  const locked = mode === 'append' && note?.agentAllowed && !share
  function clear() {
    choose(null)
    setHeading('')
    allow(false)
    fail('')
  }
  async function run(action) {
    if (busy) return
    setBusy(true)
    fail('')
    try {
      await action()
    } catch (e) {
      fail(e.message)
    } finally {
      setBusy(false)
    }
  }
  async function save() {
    const input = { op: mode, route, label }
    if (mode !== 'attach') {
      const body = text.trim()
      if (!body) throw Error('请输入需要保存的内容。')
      input.fragment =
        (label ? '**' + label + '**\n\n' : '') + body + '\n\n---\n[返回' + folder + '](#' + route + ')'
    }
    if (mode === 'clip') Object.assign(input, { id: request.current.id, path: folder + '/' + nameOf(name) })
    else Object.assign(input, identity(note))
    if (mode === 'append') Object.assign(input, { share, heading: heading ? Number(heading) : undefined })
    done(await connectNote(input))
  }
  function open(id) {
    close()
    go('notes/' + id)
  }
  return (
    <LinkDialog title="保存到笔记" busy={busy} close={close}>
      {result ? (
        <div className="nr-form">
          <strong role="status">
            {mode === 'clip'
              ? '已存为私密笔记'
              : mode === 'append'
                ? '已追加到笔记'
                : result.added
                  ? '已关联原记录'
                  : '已经关联这篇笔记'}
          </strong>
          <p>{result.note.path}</p>
          <div className="nr-action">
            {mode === 'append' && (
              <button
                className="link small"
                disabled={busy}
                onClick={() =>
                  run(async () => {
                    await connectNote({
                      op: 'undoAppend',
                      ...identity(result.note),
                      route,
                      previous: note.version,
                      added: result.added,
                    })
                    done(null)
                    clear()
                    close()
                  })
                }
              >
                撤销追加
              </button>
            )}
            <button disabled={busy} className="outline" onClick={() => open(result.note.id)}>
              打开笔记
            </button>
            <button disabled={busy} className="primary" onClick={close}>
              完成
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="nr-choices">
            {[
              ['clip', '新建笔记'],
              ['append', '追加到笔记'],
              ['attach', '仅关联'],
            ].map(([k, name]) => (
              <button
                type="button"
                key={k}
                disabled={busy}
                aria-pressed={mode === k}
                onClick={() => {
                  clear()
                  setMode(k)
                }}
              >
                {name}
              </button>
            ))}
          </div>
          {mode === 'clip' ? (
            <>
              {history.items.length > 0 && (
                <p className="nr-warning">
                  这条来源已有 {history.items.length} 个关联。可改为追加，或{' '}
                  <button className="link small" onClick={() => open(history.items[0].id)}>
                    打开 {history.items[0].path}
                  </button>
                  。
                </p>
              )}
              <label className="nr-field">
                笔记标题
                <input value={name} maxLength={48} onChange={(e) => setName(e.target.value)} />
              </label>
            </>
          ) : picking ? (
            <Picker select={(id) => run(async () => choose(await api('notes/' + id)))} />
          ) : (
            <>
              <div className="nr-row">
                <strong className="nr-flex">{note.path}</strong>
                <button disabled={busy} className="link small" onClick={clear}>
                  重新选择
                </button>
              </div>
              {mode === 'append' && (
                <label className="nr-field">
                  追加位置
                  <select value={heading} onChange={(e) => setHeading(e.target.value)}>
                    <option value="">笔记末尾</option>
                    {headings.map((h) => (
                      <option key={h.line} value={h.line}>
                        {h.title} · 第 {h.line} 行
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}
          {!picking && ['会议', '项目'].includes(folder) && (
            <label className="nr-field">
              记录分类
              <select value={label} onChange={(e) => setLabel(e.target.value)}>
                <option value="">不分类</option>
                {['决定', '讨论', '待确认'].map((l) => (
                  <option key={l}>{l}</option>
                ))}
              </select>
            </label>
          )}
          {mode === 'attach' ? (
            <small>只在两处建立入口，不复制正文，也不授予 Agent 访问权限。</small>
          ) : (
            !picking && (
              <>
                <label className="nr-field">
                  摘录内容
                  <textarea value={text} rows={5} onChange={(e) => edit(e.target.value)} />
                </label>
                <small className="nr-muted">
                  会保留返回{folder}的链接。{mode === 'clip' ? '新笔记默认私密。' : ''}
                </small>
                {mode === 'append' && note?.agentAllowed && (
                  <label className="nr-row nr-warning">
                    <input type="checkbox" checked={share} onChange={(e) => allow(e.target.checked)} />
                    我确认追加。此笔记已授权 Agent，摘录也可能被读取。
                  </label>
                )}
              </>
            )
          )}
          <div className="nr-action">
            <button className="outline" disabled={busy} type="button" onClick={close}>
              取消
            </button>
            <button
              className="primary"
              disabled={
                busy ||
                picking ||
                locked ||
                (mode !== 'attach' && !text.trim()) ||
                (mode === 'clip' && !name.trim())
              }
              onClick={() => run(save)}
            >
              {busy
                ? '处理中…'
                : mode === 'clip'
                  ? '新建私密笔记'
                  : mode === 'append'
                    ? '确认追加'
                    : '确认关联'}
            </button>
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </LinkDialog>
  )
}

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
        <ClipDialog
          key={route}
          {...{ folder, title, route, mode }}
          content={excerpt.current || content}
          close={() => setOpen(false)}
        />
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
      {items.slice(0, open ? undefined : project ? 4 : 2).map((row, i) => (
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
