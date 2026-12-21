import React, { useEffect, useMemo, useState } from 'react'
import { api } from './common'
import { NoteDialog } from './notes-library'
import { quoteAt, quoteMarkdown } from '../shared/note-quotes.mjs'
import './note-quotes.css'

function Snippet({ quote, open }) {
  return (
    <button className="nt-rail-link nt-mention nq-snippet" onClick={open}>
      <small>{quote.previous}</small>
      <span>{quote.sentence}</span>
      <small>{quote.next}</small>
    </button>
  )
}
export function Backlinks({ incoming, open, note, index, select }) {
  const [start, page] = useState(0)
  const [context, set] = useState({})
  const [error, fail] = useState('')
  const batch = useMemo(() => incoming.slice(start, start + 10), [incoming, start])
  useEffect(() => {
    set({})
    fail('')
    if (!batch.length) {
      if (start) page(0)
      return
    }
    const controller = new AbortController()
    const refs = batch.map((r) => ({
      id: r.id,
      version: index.byId.get(r.id).version,
      points: r.points.slice(0, 10),
    }))
    api('notes/context', { epoch: note.epoch, refs }, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) set(data)
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(e.message)
      })
    return () => controller.abort()
  }, [batch, note.epoch, index, start])
  return (
    <>
      {batch.map((p) => (
        <section key={p.id} className="nq-reference">
          <button className="nt-rail-link" title={p.path} onClick={() => open(p.id, p.line)}>
            <span className="nt-clip">{p.path}</span>
            <small>{p.points.length > 1 ? p.points.length + ' 处' : '第 ' + p.line + ' 行'}</small>
          </button>
          {context[p.id] === null && <p>这篇笔记有变动，请重新打开。</p>}
          {context[p.id]?.map((q) => (
            <div key={q.line}>
              <Snippet quote={q} open={() => open(p.id, q.line)} />
              <button className="nt-link" onClick={() => select({ id: p.id, line: q.line })}>
                引用或复制第 {q.line} 行所在段落
              </button>
            </div>
          ))}
          {p.points.length > 10 && (
            <button className="nt-link" onClick={() => open(p.id, p.points[10].line)}>
              打开原文查看其余引用
            </button>
          )}
        </section>
      ))}
      {error && <p role="alert">{error}</p>}
      {start > 0 && (
        <button className="nt-link" onClick={() => page(start - 10)}>
          上 10 篇
        </button>
      )}
      {start + 10 < incoming.length && (
        <button className="nt-link" onClick={() => page(start + 10)}>
          下 10 篇
        </button>
      )}
    </>
  )
}
export function QuoteDialog({ close, source, note, session, index }) {
  const [line, choose] = useState(source.line)
  const [origin, set] = useState(null)
  const [error, fail] = useState('')
  const [busy, pending] = useState(false)
  const [message, say] = useState('')
  const [key] = useState(() => 'ss-' + crypto.randomUUID().slice(0, 12))
  const here = source.id === note.id
  const [share, consent] = useState(false)
  useEffect(() => {
    let current = true
    session
      .flush()
      .then(async (page) => {
        const data = here ? page : await api('notes/' + source.id)
        if (
          !data?.version ||
          data.pending ||
          data.deletedAt ||
          data.epoch !== page.epoch ||
          (!here && index.byId.get(source.id)?.version !== data.version)
        )
          throw new Error('来源已变化，请重新选择。')
        if (current) set(data)
      })
      .catch((e) => {
        if (current) fail(e.message)
      })
    return () => {
      current = false
    }
  }, [])
  const quote = useMemo(() => (origin ? quoteAt(origin.markdown, line, key) : null), [origin, line, key])
  const unsafe = origin && (!origin.agentAllowed || origin.sensitive) && note.agentAllowed && !note.sensitive
  const run = async (fn) => {
    if (busy) return
    pending(true)
    fail('')
    say('')
    try {
      await fn()
    } catch (e) {
      fail(e.message)
    } finally {
      pending(false)
    }
  }
  const mark = () =>
    run(async () => {
      const current = await session.flush()
      if (here && current.version !== origin.version) throw new Error('原文已变化，请重新选择。')
      const { note: fresh } = await api('notes', {
        op: 'update',
        id: origin.id,
        epoch: origin.epoch,
        version: origin.version,
        markdown: quote.next,
      })
      if (here) session.sync(fresh)
      set(fresh)
      say('段落标记已保存，可复制链接或引用。')
    })
  const copy = (type) =>
    run(async () => {
      await navigator.clipboard.writeText(quoteMarkdown(origin, quote, type))
      say('已复制。可在笔记正文中粘贴。')
    })
  const append = (type) =>
    run(async () => {
      const current = await session.flush()
      const actual = await api('notes/' + origin.id)
      if (
        actual.version !== origin.version ||
        actual.deletedAt ||
        actual.epoch !== origin.epoch ||
        current.epoch !== origin.epoch ||
        current.version !== note.version
      )
        throw new Error('正文或权限已变化，请重新选择。')
      if (type === 'snapshot' && unsafe && !share) throw new Error('请先确认目标笔记的读取范围。')
      const markdown =
        current.markdown + (current.markdown ? '\n\n' : '') + quoteMarkdown(actual, quote, type) + '\n'
      const { note: fresh } = await api('notes', {
        op: 'update',
        id: current.id,
        epoch: current.epoch,
        version: current.version,
        markdown,
      })
      session.sync(fresh)
      close()
    })
  const dismiss = () => {
    if (!busy) close()
  }
  return (
    <NoteDialog title="引用段落" close={dismiss}>
      <div className="nt-form nq-dialog">
        {origin && (
          <>
            <strong>
              {origin.path} · v{origin.version} ·{' '}
              {origin.agentAllowed && !origin.sensitive ? '允许 Agent 查阅' : '私密'}
            </strong>
            <label>
              原文行号
              <input
                type="number"
                min="1"
                max={origin.markdown.split('\n').length}
                value={line || ''}
                onChange={(e) => {
                  choose(Number(e.target.value))
                  fail('')
                  say('')
                  consent(false)
                }}
              />
            </label>
            {quote ? (
              <>
                <pre>{quote.text}</pre>
                <p>
                  复制链接可跳到原文。引用{quote.heading ? '章节' : '原段'}
                  会在预览中跟随原文变化。快照保留当前文字和出处，不会随之更新。
                </p>
                {quote.next && (
                  <>
                    <p>
                      原段还没有定位标记。可在原文段落末尾新增独立一行 <code>{quote.anchor}</code>
                      ，原文会保存为新版本。
                    </p>
                    <button className="nt-secondary" disabled={busy} onClick={mark}>
                      添加段落标记
                    </button>
                  </>
                )}
                <div className="nq-buttons">
                  <button
                    className="nt-secondary"
                    disabled={busy || !!quote.next}
                    onClick={() => copy('link')}
                  >
                    复制{quote.heading ? '章节' : '段落'}链接
                  </button>
                  <button
                    className="nt-secondary"
                    disabled={busy || !!quote.next}
                    onClick={() => copy('embed')}
                  >
                    复制动态引用
                  </button>
                  <button className="nt-secondary" disabled={busy} onClick={() => copy('snapshot')}>
                    复制快照
                  </button>
                </div>
                {(!origin.agentAllowed || origin.sensitive) && (
                  <p>复制私密内容后，请留意粘贴位置的读取权限。</p>
                )}
                {!here && !note.deletedAt && !note.pending && (
                  <>
                    <p>追加至「{note.path}」末尾。动态引用只写入链接，不会把原段的读取权限授予 Agent。</p>
                    {unsafe && (
                      <label>
                        <input type="checkbox" checked={share} onChange={(e) => consent(e.target.checked)} />{' '}
                        我确认将私密原文的快照写入允许 Agent 查阅的目标笔记。
                      </label>
                    )}
                    <div className="nq-buttons">
                      <button
                        className="nt-primary"
                        disabled={busy || !!quote.next}
                        onClick={() => append('embed')}
                      >
                        引用原段
                      </button>
                      <button
                        className="nt-secondary"
                        disabled={busy || (unsafe && !share)}
                        onClick={() => append('snapshot')}
                      >
                        追加快照
                      </button>
                    </div>
                  </>
                )}
              </>
            ) : (
              <p>此行无法建立唯一引用。请选择普通正文或标题，确保段落与其他内容之间保留空行。</p>
            )}
          </>
        )}
        {message && <p role="status">{message}</p>}
        {error && <p role="alert">{error}</p>}
      </div>
    </NoteDialog>
  )
}
export function Retarget({ index, session, link, close }) {
  const [query, find] = useState('')
  const [error, fail] = useState('')
  const [busy, pending] = useState(false)
  const [original] = useState(() => session.snapshot().text)
  const choices = [...index.byId.values()]
    .filter((p) => !p.deletedAt && !p.asset && p.path.toLowerCase().includes(query.trim().toLowerCase()))
    .slice(0, 60)
  async function replace(entry) {
    if (busy) return
    pending(true)
    try {
      if (session.snapshot().text !== original || original.slice(link.from, link.to) !== link.raw)
        throw new Error('原文已变化，请重新选择链接。')
      const next = (link.embed ? '!' : '') + '[[/' + entry.path + (link.alias ? '|' + link.alias : '') + ']]'
      session.edit(original.slice(0, link.from) + next + original.slice(link.to))
      await session.flush()
      close()
    } catch (e) {
      fail(e.message)
    } finally {
      pending(false)
    }
  }
  return (
    <NoteDialog
      title="重新指向笔记"
      close={() => {
        if (!busy) close()
      }}
    >
      <div className="nt-form nq-dialog">
        <p>将「{link.raw}」改为指向新笔记的双链。保留显示名称，移除原有章节或段落定位。</p>
        <input
          data-initial
          aria-label="搜索目标笔记"
          placeholder="按路径或标题搜索"
          value={query}
          onChange={(e) => find(e.target.value)}
        />
        {choices.map((p) => (
          <button className="nt-secondary" key={p.id} disabled={busy} onClick={() => replace(p)}>
            {p.path}
          </button>
        ))}
        {error && <p role="alert">{error}</p>}
      </div>
    </NoteDialog>
  )
}
