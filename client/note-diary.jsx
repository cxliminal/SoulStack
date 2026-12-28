import React, { useEffect, useRef, useState } from 'react'
import { BookOpen, NotebookPen } from 'lucide-react'
import { api, go, useDraft, useStack, formatDate } from './common'
import { LinkDialog } from './note-relationships-ui'

function Diary({ date, session, close }) {
  const [preview, show] = useState(null)
  const [chosen, choose] = useState(new Set())
  const [busy, setBusy] = useState(false)
  const [error, fail] = useState('')
  const [share, allow] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      const draft = await session?.flush()
      const data = await api('notes/day/' + date, null, { signal: controller.signal })
      if (controller.signal.aborted) return
      if (draft && (draft.id !== data.note?.id || draft.version !== data.note.version))
        throw Error('这篇日记有更新，请先刷新。')
      show(data)
    }
    load().catch((e) => {
      if (!controller.signal.aborted) fail(e.message)
    })
    return () => controller.abort()
  }, [session, date])
  async function write(snapshot) {
    if (busy) return
    setBusy(true)
    fail('')
    const current = preview?.note
    try {
      const { note } = snapshot
        ? await api('notes/day/review', {
            target: current ? { id: current.id, version: current.version } : null,
            date,
            ids: [...chosen],
            share,
          })
        : await api('notes', { op: 'daily', date })
      session?.sync(note)
      close()
      if (!session) go('notes/' + note.id)
    } catch (e) {
      fail(e.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <LinkDialog title={date + ' · 日记'} close={close} busy={busy}>
      <small>这里展示当天的活动。勾选并写入后，日记才会保留当时的标题、时间和来源。</small>
      {!preview && !error && <small>正在读取当天活动…</small>}
      {preview && (
        <>
          {preview.entries.length ? (
            <div className="nr-list" style={{ maxHeight: '45dvh' }}>
              {preview.entries.map((r) => (
                <div key={r.id} className="nr-row">
                  <label className="nr-row nr-flex">
                    <input
                      type="checkbox"
                      checked={chosen.has(r.id)}
                      onChange={(e) => {
                        const next = new Set(chosen)
                        e.target.checked ? next.add(r.id) : next.delete(r.id)
                        choose(next)
                      }}
                    />
                    <div>
                      <small>
                        {r.at} · {r.label}
                      </small>
                      <div>{r.title}</div>
                    </div>
                  </label>
                  {r.route && (
                    <a href={'#' + r.route} onClick={close} className="small">
                      打开
                    </a>
                  )}
                </div>
              ))}
            </div>
          ) : (
            <p>当天还没有会议、已完成待办、专注或速记。</p>
          )}
          {preview.agentAllowed && chosen.size > 0 && (
            <label className="nr-row nr-warning">
              <input type="checkbox" checked={share} onChange={(e) => allow(e.target.checked)} />
              日记将允许 Agent 读取，我确认写入选中活动。
            </label>
          )}
          <div className="nr-action">
            {preview.entries.length > 0 && (
              <button
                className="link small"
                onClick={() => choose(chosen.size ? new Set() : new Set(preview.entries.map((r) => r.id)))}
              >
                {chosen.size ? '取消勾选' : '全选'}
              </button>
            )}
            {!session && (
              <button className="outline" onClick={() => write(false)} disabled={busy}>
                {preview.note ? '打开日记' : '新建日记'}
              </button>
            )}
            <button
              className="primary"
              onClick={() => write(true)}
              disabled={busy || !chosen.size || (!!preview.agentAllowed && !share)}
            >
              写入复盘{chosen.size ? ' · ' + chosen.size : ''}
            </button>
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </LinkDialog>
  )
}

export function NoteDiaryButton({ date, session }) {
  const [open, setOpen] = useState(false)
  const { data } = useStack()
  const label = session ? '查看当天活动' : (date || data.today) + ' 日记'
  return (
    <>
      <button
        className={session ? 'nt-tool' : 'nr-diary'}
        type="button"
        title={label}
        aria-label={label}
        onClick={() => setOpen(true)}
      >
        <BookOpen size={16} />
        {!session && <span>日记</span>}
      </button>
      {open && <Diary key={date} date={date || data.today} session={session} close={() => setOpen(false)} />}
    </>
  )
}

// Paired devices cannot call a model or attach files. Give the same space to
// private writing, keeping Enter available for new lines.
export function PairedCapture() {
  const { drafts, draftKey } = useStack()
  const { text, saving: busy } = useDraft(drafts, draftKey)
  return (
    <div className="paired-capture lens" data-lens="">
      <a href="#notes" aria-label="打开笔记"><NotebookPen size={19} /></a>
      <textarea
        aria-label="私密速记"
        placeholder="写一条私密笔记…"
        rows={1}
        value={text}
        onChange={(event) => drafts.set(draftKey, event.target.value)}
      />
      <SaveDraftNote paired ready={Boolean(text.trim())} busy={busy} />
    </div>
  )
}

export function SaveDraftNote({ ready, busy, paired = false }) {
  const { drafts, draftKey, toast, attachments } = useStack()
  const request = useRef()
  const files = attachments.items.length > 0
  async function save() {
    if (!ready || files || busy) return
    try {
      await drafts.save(draftKey, async (draft) => {
        if (draft !== request.current?.text)
          request.current = {
            id: crypto.randomUUID(),
            text: draft,
            path: '速记/' + formatDate(new Date(), true).replaceAll(':', '.'),
          }
        await api('notes', { op: 'clip', id: request.current.id, path: request.current.path, markdown: draft })
        request.current = null
        toast('已存入私密速记')
      })
    } catch (e) {
      toast(e.message)
    }
  }
  return (
    <button
      className={paired ? 'paired-save' : 'nr-save'}
      type="button"
      aria-label={paired ? '保存私密速记' : '存笔记'}
      disabled={!ready || files || busy}
      title={files ? '请先移除附件，再保存文字' : '保存为私密笔记，不发送给 AI'}
      onClick={save}
    >
      {!paired && <NotebookPen size={16} />}
      <span>{paired ? (busy ? '保存中…' : '保存') : '存笔记'}</span>
    </button>
  )
}
