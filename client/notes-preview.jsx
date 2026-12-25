import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, FileDown, ListPlus } from 'lucide-react'
import { Marked } from 'marked'
import { api } from './common'
import './note-writing-media.css'
import { isEmbeddable, isImage } from './note-writing-data.mjs'
import {
  localLink,
  noteSections,
  parseNote,
  stripComments,
  wikiParts,
  wikiPattern,
} from '../shared/note-document.mjs'
import { linkCandidates, titleOf } from '../shared/note-links.mjs'

const wikiStart = new RegExp('^' + wikiPattern.source)
const engine = new Marked({
  gfm: true,
  breaks: true,
  extensions: [
    {
      name: 'wiki',
      level: 'inline',
      start: (src) => src.search(/!?\[\[/),
      tokenizer(src) {
        const raw = wikiStart.exec(src)?.[0]
        if (raw) return { type: 'wiki', raw, link: { syntax: 'wiki', ...wikiParts(raw) } }
      },
    },
    {
      name: 'highlight',
      level: 'inline',
      start: (src) => src.indexOf('=='),
      tokenizer(src) {
        const match = /^==([^=\n]+?)==/.exec(src)
        if (match) return { type: 'highlight', raw: match[0], text: match[1] }
      },
    },
  ],
})
export { isEmbeddable, isImage }
export const assetURL = (asset, download = false) =>
  '/api/notes/assets/' + asset.id + (download ? '?download' : '')
const route = /^#(?:focus-settle|task|project|meetings|chat|notes|learning|people)\/[a-z0-9-]+(?:\/[a-z0-9-]+)?$/i
const safeExternal = (value) => /^(https?:\/\/|mailto:)/i.test(value) && !/[\\\u0000-\u001f]/.test(value)
const plain = (text) =>
  text?.replace(
    /&(amp|lt|gt|quot|#39|nbsp);/g,
    (_, entity) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'", nbsp: '\u00a0' })[entity],
  )

function Embedded({ entry, link, open }) {
  const [body, setBody] = useState(null)
  useEffect(() => {
    const controller = new AbortController()
    setBody(null)
    api('notes/' + entry.id, null, { signal: controller.signal })
      .then((note) => {
        if (controller.signal.aborted) return
        const section = noteSections(note.markdown, link.anchor)
        if (!section || note.deletedAt) {
          setBody('未找到引用的内容')
          return
        }
        const clean = stripComments(
          section.markdown.slice(section.line === 1 ? parseNote(section.markdown).frontmatterEnd : 0),
        ).trim()
        setBody(clean.length > 700 ? clean.slice(0, 700) + '…' : clean || '这篇笔记还没有正文')
      })
      .catch(() => {
        if (!controller.signal.aborted) setBody('引用的笔记不可用')
      })
    return () => controller.abort()
  }, [entry.id, entry.version, link.anchor])
  return (
    <button type="button" className="nt-embed" onClick={() => open(link)}>
      <strong>
        {link.alias || entry.path}
        <ArrowUpRight size={13} />
      </strong>
      <span>{body ?? '读取引用…'}</span>
    </button>
  )
}
function clockLabel(t) {
  const seconds = Math.max(0, Math.floor(t))
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .slice(seconds >= 3600 ? 0 : 1)
    .map((n) => String(n).padStart(2, '0'))
    .join(':')
}

export function Attachment({ entry, embed, alias, anchor, eager = true, onInsert }) {
  const pdf = /\.pdf$/i.test(entry.path)
  const video = /\.(?:mov|mp4|webm)$/i.test(entry.path)
  const playable = video || /\.(?:mp3|wav|m4a|flac|ogg|oga|opus)$/i.test(entry.path)
  const fragment = /^(?:page|t)=(\d{1,6})$/.exec(anchor)
  const start = fragment ? Number(fragment[1]) : 0
  const [page, setPage] = useState(pdf && start ? start : 1)
  const [open, setOpen] = useState(Boolean((embed && eager) || fragment))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [copied, setCopied] = useState('')
  const [broken, setBroken] = useState(false)
  const [data, setData] = useState(null)
  const [text, setText] = useState('')
  const [edit, setEdit] = useState(false)
  const [zoom, setZoom] = useState(false)
  const [timestamp, setTimestamp] = useState(start)
  const player = useRef(null)
  const area = useRef(null)
  const request = useRef(null)
  const dimensions = /^(\d{1,4})(?:x(\d{1,4}))?$/.exec(alias)
  const name = alias && !dimensions ? alias : titleOf(entry.path)
  const image = isImage(entry.path)
  const read = useCallback(
    async (ocr = false) => {
      request.current?.abort()
      const controller = new AbortController()
      request.current = controller
      setError('')
      setBusy(ocr ? '识别中，首次使用需在本机准备模型，约 1–2 分钟…' : '正在本机处理…')
      try {
        const result = await api(
          'notes/assets/' + entry.id + '/read',
          { page, ocr },
          { signal: controller.signal },
        )
        if (controller.signal.aborted) return
        if (ocr && !result.text.trim()) {
          setError('没有识别出文字，请尝试更清晰的图片。')
          return
        }
        setData((previous) => (ocr ? { ...previous, ...result } : result))
        setText(result.text)
        setEdit(ocr)
      } catch (err) {
        if (!controller.signal.aborted) setError(err.message)
      } finally {
        if (!controller.signal.aborted) setBusy(false)
      }
    },
    [entry.id, page],
  )
  useEffect(() => {
    if (open && isEmbeddable(entry.path) && !playable && !image) read()
    return () => request.current?.abort()
  }, [read, open, playable, image, entry.path])
  const consent = () =>
    !edit || text === data?.text || window.confirm('还没有保存校正后的文字。放弃本次校正？')
  const turn = (n) => {
    if (!consent()) return
    setText('')
    setData(null)
    setEdit(false)
    setCopied('')
    setZoom(false)
    setPage(n)
  }
  const copy = async (insert = false) => {
    const at = area.current
    const quote = (
      at && at.selectionEnd > at.selectionStart ? text.slice(at.selectionStart, at.selectionEnd) : text
    ).trim()
    const tag = pdf ? '#page=' + page : playable ? '#t=' + timestamp : ''
    const title =
      titleOf(entry.path) + (pdf ? ' · 第 ' + page + ' 页' : playable ? ' · ' + clockLabel(timestamp) : '')
    const citation = '[[/' + entry.path + tag + '|' + title + ']]'
    const value = (quote ? quote.replace(/^/gm, '> ') + '\n\n' : '') + citation
    if (insert) return onInsert(value)
    try {
      await navigator.clipboard.writeText(value)
      setCopied(quote ? '已复制带出处的摘录' : '已复制出处')
    } catch {
      setCopied('无法访问剪贴板，请选中文字手动复制。')
    }
  }
  const download = (
    <a className="nt-asset" href={assetURL(entry, true)} title={'下载 ' + entry.path} download>
      <FileDown size={14} />
      {name}
    </a>
  )
  if (!isEmbeddable(entry.path)) return download
  if (!open)
    return (
      <button type="button" className="nt-internal" onClick={() => setOpen(true)}>
        {name}
      </button>
    )
  const Media = video ? 'video' : 'audio'
  const src = image ? assetURL(entry) : data?.jpeg && 'data:image/jpeg;base64,' + data.jpeg
  return (
    <span className="nt-asset-view">
      {playable && !broken && (
        <Media
          controls
          ref={player}
          playsInline
          preload="metadata"
          src={assetURL(entry)}
          onLoadedMetadata={(e) => {
            if (start) e.currentTarget.currentTime = Math.min(start, e.currentTarget.duration)
          }}
          onError={() => setBroken(true)}
        />
      )}
      {src && !broken && (
        <button
          type="button"
          className={'nt-asset-bitmap' + (zoom ? ' zoom' : '')}
          aria-label={(zoom ? '缩小 ' : '放大 ') + name}
          onClick={() => setZoom(!zoom)}
        >
          <img
            src={src}
            loading="lazy"
            alt={name}
            width={dimensions?.[1]}
            height={dimensions?.[2]}
            onError={() => setBroken(true)}
          />
        </button>
      )}
      <span className="nt-asset-actions">
        {download}
        {pdf && data && (
          <>
            <button disabled={busy || page <= 1} type="button" onClick={() => turn(page - 1)}>
              上一页
            </button>
            <span>
              {page} / {data.pages}
            </span>
            <button disabled={busy || page >= data.pages} type="button" onClick={() => turn(page + 1)}>
              下一页
            </button>
          </>
        )}
        {!playable && (
          <button type="button" disabled={!!busy} onClick={() => consent() && read(true)}>
            本机识别文字
          </button>
        )}
        {playable && !broken && (
          <button
            type="button"
            onClick={() => {
              player.current?.pause()
              setTimestamp(Math.floor(player.current?.currentTime || 0))
              setCopied('')
              setEdit(true)
            }}
          >
            摘录当前时间点
          </button>
        )}
        {pdf && text && !edit && (
          <button type="button" onClick={() => setEdit(true)}>
            选段摘录
          </button>
        )}
      </span>
      {busy && <span role="status">{busy}</span>}
      {broken && <span>无法播放或查看，请下载原件。</span>}
      {error && (
        <span role="alert">
          {error}{' '}
          {!data && !image && (
            <button type="button" onClick={() => read()}>
              重试
            </button>
          )}
        </span>
      )}
      {edit && (
        <>
          <span>
            {playable
              ? '时间点 ' + clockLabel(timestamp) + ' · 记录内容，保留时间点'
              : '可校正文字，选中一段或复制全部。原件保持不变。'}
            {data?.truncated ? ' 已截取前 32,000 字。' : ''}
          </span>
          <textarea
            aria-label={playable ? '时间点摘录' : '校正并选择摘录文字'}
            ref={area}
            rows={playable ? 2 : 5}
            value={text}
            onChange={(e) => {
              setText(e.target.value)
              setCopied('')
            }}
          />
          <span className="nt-asset-actions">
            {onInsert && (
              <button type="button" disabled={!!busy} onClick={() => copy(true)}>
                将摘录插入笔记
              </button>
            )}
            <button type="button" disabled={!!busy} onClick={() => copy()}>
              复制摘录与出处
            </button>
            <button
              type="button"
              onClick={() => {
                if (consent()) {
                  setEdit(false)
                  setText(data?.text || '')
                  setCopied('')
                }
              }}
            >
              收起
            </button>
            <span role="status">{copied}</span>
          </span>
        </>
      )}
    </span>
  )
}

function Check({ task, checked, onCheck }) {
  return (
    <input
      type="checkbox"
      aria-label={task?.text || '勾选项'}
      checked={task?.checked ?? checked}
      disabled={!onCheck || !task}
      onChange={() => onCheck?.(task)}
    />
  )
}

// Only render known tokens to React nodes. Raw HTML stays text and remote
// images require an explicit click. Never parse HTML into the application DOM.
export function NotePreview({ source, path, index, parsed, onOpen, onCheck, onTask }) {
  const tokens = useMemo(() => {
    try {
      return engine.lexer(stripComments(source.slice(parsed.frontmatterEnd)))
    } catch {
      return null
    }
  }, [source, parsed.frontmatterEnd])
  if (!tokens) return <pre>{source}</pre>
  if (!tokens.length) return <p className="nt-muted">这篇笔记还没有正文。</p>
  let taskIndex = 0,
    headingIndex = 0,
    media = 0,
    embeds = 0
  function render(list, depth = 0) {
    if (depth > 32) return null
    return list.map((token, i) => {
      const children = () => (token.tokens ? render(token.tokens, depth + 1) : plain(token.text))
      const key = i
      switch (token.type) {
        case 'space':
        case 'def':
          return null
        case 'html':
          return token.raw
        case 'text':
        case 'escape':
          return <React.Fragment key={key}>{children()}</React.Fragment>
        case 'paragraph':
          return <p key={key}>{children()}</p>
        case 'heading': {
          const H = 'h' + token.depth
          const heading = /^ {0,3}#/.test(token.raw) ? parsed.headings[headingIndex++] : null
          return (
            <H key={key} data-line={heading?.line}>
              {children()}
            </H>
          )
        }
        case 'hr':
          return <hr key={key} />
        case 'br':
          return <br key={key} />
        case 'em':
          return <em key={key}>{children()}</em>
        case 'strong':
          return <strong key={key}>{children()}</strong>
        case 'del':
          return <del key={key}>{children()}</del>
        case 'highlight':
          return <mark key={key}>{token.text}</mark>
        case 'code':
          return (
            <pre key={key}>
              <code>{token.text}</code>
            </pre>
          )
        case 'codespan':
          return <code key={key}>{plain(token.text)}</code>
        case 'blockquote': {
          const callout = token.text.match(/^\[!([\w-]+)\]([+-]?)[ \t]*([^\n]*)/)
          if (callout) {
            const label = callout[3] || callout[1].toUpperCase()
            const content = render(engine.lexer(token.text.slice(callout[0].length)), depth + 1)
            return callout[2] ? (
              <details key={key} className="nt-callout" open={callout[2] === '+'}>
                <summary>{label}</summary>
                {content}
              </details>
            ) : (
              <blockquote key={key} className="nt-callout">
                <strong>{label}</strong>
                {content}
              </blockquote>
            )
          }
          return <blockquote key={key}>{children()}</blockquote>
        }
        case 'list': {
          const List = token.ordered ? 'ol' : 'ul'
          return (
            <List key={key} start={token.ordered ? token.start : undefined}>
              {token.items.map((item, j) => {
                const next = parsed.tasks[taskIndex]
                const task =
                  item.task && next && item.text.trim().startsWith(next.text.trim())
                    ? parsed.tasks[taskIndex++]
                    : null
                const actionable = task && !task.checked && onTask && !/\]\(#task\//.test(task.text)
                return (
                  <li
                    key={j}
                    data-line={task?.line}
                    className={item.task ? 'nt-tick' + (task?.checked ? ' checked' : '') : ''}
                  >
                    {item.task && (
                      <Check task={task} checked={task?.checked ?? item.checked} onCheck={onCheck} />
                    )}
                    {render(item.tokens, depth + 1)}
                    {actionable && (
                      <button
                        type="button"
                        title="转为 SoulStack 待办"
                        aria-label={'转为待办 ' + task.text}
                        className="nt-convert"
                        onClick={() => onTask(task)}
                      >
                        <ListPlus size={15} />
                        转待办
                      </button>
                    )}
                  </li>
                )
              })}
            </List>
          )
        }
        case 'checkbox':
          return null
        case 'table':
          return (
            <div key={key} className="nt-table">
              <table>
                <thead>
                  <tr>
                    {token.header.map((cell, j) => (
                      <th key={j} style={{ textAlign: token.align[j] }}>
                        {render(cell.tokens, depth + 1)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {token.rows.map((row, k) => (
                    <tr key={k}>
                      {row.map((cell, j) => (
                        <td key={j} style={{ textAlign: token.align[j] }}>
                          {render(cell.tokens, depth + 1)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        case 'wiki':
        case 'image':
        case 'link': {
          const { href } = token
          if (href && token.type === 'link' && route.test(href))
            return (
              <a key={key} href={href}>
                {token.text || href}
              </a>
            )
          if (href && safeExternal(href))
            return (
              <a key={key} href={href} target="_blank" rel="noopener noreferrer nofollow">
                {token.type === 'image' ? '查看外部图片 · ' : ''}
                {token.text || href}
                <ArrowUpRight size={12} />
              </a>
            )
          const local = href && localLink(href)
          const link =
            token.link ||
            (local && { ...local, alias: token.text, syntax: 'markdown', embed: token.type === 'image' })
          if (!link) return token.text || token.raw
          const matches = linkCandidates(index, path, link.target, link.syntax)
          const entry = matches.length === 1 ? matches[0] : null
          if (entry?.asset)
            return (
              <Attachment
                key={entry.id + ':' + i + ':' + link.anchor}
                entry={entry}
                embed={link.embed}
                alias={link.alias}
                anchor={link.anchor}
                eager={isImage(entry.path) || media++ < 2}
              />
            )
          if (entry && link.embed && embeds++ < 8)
            return <Embedded key={entry.id + ':' + i} entry={entry} link={link} open={onOpen} />
          const name = link.alias || link.target + (link.anchor ? '#' + link.anchor : '')
          return (
            <button
              key={key}
              type="button"
              className={'nt-internal' + (entry ? '' : ' unresolved')}
              title={entry?.path || (matches.length ? '选择同名笔记' : '新建这篇笔记')}
              onClick={() => onOpen(link)}
            >
              {name}
            </button>
          )
        }
        default:
          return token.raw
      }
    })
  }
  return <>{render(tokens)}</>
}
