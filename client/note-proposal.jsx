import React, { useEffect, useState } from 'react'
import { notePath } from '../shared/note-catalog.mjs'
import { api, Busy, useStack } from './common'
import { Modal } from './page-shell'
import './note-proposal.css'

function NoteImpact({ p }) {
  const source = p.guards.noteSource?.path
  return (
    <div className="meta note-proposal-impact">
      {source && <div>本地原文 · {source}</div>}
      {p.op === 'append'
        ? '追加到第 ' + p.before.version + ' 版末尾，保留原文。Agent 可查阅追加内容。'
        : '新笔记默认私密，Agent 无法通过笔记库查阅。'}
    </div>
  )
}

// Only mount the reader for an expanded preview or an open editor. Never
// initialize an editable draft from a directory proposal's shortened text.
function NoteBody({ p, children }) {
  const { markdown, truncated } = p.changes
  const [full, setFull] = useState(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!truncated) return
    const controller = new AbortController()
    const { signal } = controller
    api('note-proposal', { id: p.id }, { signal })
      .then(({ markdown: body }) => {
        if (signal.aborted) return
        if (typeof body !== 'string' || !body.startsWith(markdown) || body.length <= markdown.length)
          throw new Error('提案正文不完整或已变化，请重新核对。')
        setFull(body)
      })
      .catch((e) => {
        if (!signal.aborted) setError(e.message || '未能读取提案正文。')
      })
    return () => controller.abort()
  }, [p.id, truncated, markdown, attempt])
  if (!truncated) return children(markdown)
  if (error)
    return (
      <div className="warning" role="alert">
        {error}{' '}
        <button
          type="button"
          className="link"
          onClick={() => {
            setError('')
            setAttempt(attempt + 1)
          }}
        >
          重新加载
        </button>
      </div>
    )
  if (full === null) return <span role="status">正在读取笔记正文…</span>
  return children(full)
}

export function NoteProposalPreview({ p, showPath = true }) {
  const [expanded, setExpanded] = useState(false)
  const { path } = p.changes
  // Once the decision is final, the note itself is the source of its contents.
  const markdown = p.status === 'pending' ? p.changes.markdown : ''
  const excerpt = markdown.slice(0, 280).split('\n', 6).join('\n')
  const long = p.status === 'pending' && (p.changes.truncated || excerpt.length < markdown.length)
  return (
    <div className="note-proposal-preview" data-testid="note-proposal-preview">
      {showPath && <h3>{path}</h3>}
      <NoteImpact p={p} />
      {/* Show literal Markdown here so a preview never loads remote images. */}
      {long && expanded ? (
        <NoteBody key={p.id} p={p}>
          {(body) => <pre>{body}</pre>}
        </NoteBody>
      ) : (
        markdown && <pre>{long ? excerpt.toWellFormed() + '…' : markdown}</pre>
      )}
      {long && (
        <button
          type="button"
          className="link"
          aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? '收起正文' : '展开全文'}
        </button>
      )}
    </div>
  )
}

export function NoteProposalReview({ p, close }) {
  const { deciding } = useStack()
  return (
    <Modal title="核对笔记" className="narrow" onClose={() => !deciding && close()}>
      <NoteBody key={p.id} p={p}>
        {(body) => <NoteDraft p={p} original={body} close={close} />}
      </NoteBody>
    </Modal>
  )
}

function NoteDraft({ p, original, close }) {
  const { decide, deciding } = useStack()
  const [path, setPath] = useState(p.changes.path)
  const [markdown, setMarkdown] = useState(original)
  const [error, setError] = useState('')
  const append = p.op === 'append'
  const target = append ? p.changes.path : notePath(path)
  const invalid = !target ? '请填写有效的笔记路径。' : !markdown.trim() ? '正文不能为空。' : ''
  async function approve() {
    if (deciding || invalid) return
    setError('')
    const changed = target !== p.changes.path || markdown !== original
    const result = await decide(p, 'approve', {
      noteDraft: changed ? { path: target, markdown } : undefined,
      onError: setError,
    })
    if (result) close()
  }
  return (
    <div className="editor note-proposal-review">
      <NoteImpact p={p} />
      <label>
        笔记路径{append ? '（只读）' : '（用 / 分隔文件夹与标题）'}
        <input
          aria-label="笔记路径"
          readOnly={append}
          disabled={!!deciding}
          value={path}
          onChange={(e) => {
            setPath(e.target.value)
            setError('')
          }}
        />
      </label>
      <label>
        {append ? '追加内容' : '笔记正文'} · Markdown
        <textarea
          aria-label="笔记正文"
          disabled={!!deciding}
          value={markdown}
          onChange={(e) => {
            setMarkdown(e.target.value)
            setError('')
          }}
        />
      </label>
      {(invalid || error) && (
        <div className="warning" role="alert">
          {invalid || error}
        </div>
      )}
      <div className="actions">
        <button type="button" className="outline" disabled={!!deciding} onClick={close}>
          取消
        </button>
        <button type="button" className="primary" disabled={!!deciding || !!invalid} onClick={approve}>
          {deciding === p.id && <Busy />}
          批准写入
        </button>
      </div>
    </div>
  )
}
