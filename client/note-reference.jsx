import React, { useLayoutEffect, useMemo, useRef } from 'react'
import { Search, X, ArrowLeftRight } from 'lucide-react'
import { titleOf, linkCandidates } from '../shared/note-catalog.mjs'
import { parseNote } from '../shared/note-document.mjs'
import { Tool } from './notes-library'
import { useNoteLinks } from './note-relationships'
import { upload } from './note-upload.mjs'
import { isEmbeddable } from './note-writing-data.mjs'
import { NoteEditor } from './notes-editor'
import { readNoteSetting, storeNoteSetting } from './note-workbench.mjs'

export function ReferenceDesk({ session, state, tabs, open, action, index, tags, toast, busy }) {
  const editor = useRef(null)
  const { note, text, error, dirty, saving, restored } = state
  const parsed = useMemo(() => parseNote(text), [text])
  const { linkedChecks, toggleLinked, showLinks, panel } = useNoteLinks({ note, session, parsed, editor })
  const save = async () => {
    try {
      await session.flush()
    } catch (e) {
      toast(e.message)
    }
  }
  useLayoutEffect(() => {
    const key = 'position.' + note.id
    const save = () => {
      const shot = editor.current?.snapshot()
      if (shot) storeNoteSetting(key, shot)
    }
    const frame = requestAnimationFrame(() => editor.current?.restore(readNoteSetting(key, null)))
    window.addEventListener('pagehide', save)
    return () => {
      cancelAnimationFrame(frame)
      save()
      window.removeEventListener('pagehide', save)
    }
  }, [])
  return (
    <aside className="nt-reference" aria-label="并排笔记">
      <header className="nt-row">
        <button
          className="nt-clip nt-grow"
          title="切换并排笔记"
          onClick={() => action('switch', { split: true })}
        >
          {titleOf(note.path)}
        </button>
        <Tool icon={Search} label="选择并排笔记" onClick={() => action('switch', { split: true })} />
        <Tool icon={ArrowLeftRight} label="在主栏打开" onClick={() => open(note.id)} />
        <Tool icon={X} label="关闭右栏" onClick={() => tabs.side(null)} />
      </header>
      {(error || restored) && (
        <div role="alert">
          {error?.message || '已恢复草稿'}
          <button onClick={() => action('drafts')}>查看草稿</button>
        </div>
      )}
      <div className="nt-writing" inert={busy}>
        <div className="nt-source">
          <NoteEditor
            ref={editor}
            live
            value={text}
            id={note.id}
            path={note.path}
            index={index}
            tags={tags.map((x) => x[0])}
            headings={parsed.headings}
            blocks={parsed.blocks}
            onChange={(v) => session.edit(v)}
            onSave={save}
            linkedChecks={linkedChecks}
            onLinkedCheck={toggleLinked}
            onTask={showLinks}
            onMention={() => showLinks('mention')}
            onFiles={async (files) => {
              const instance = editor.current
              const { assets } = await upload('assets', files)
              if (!instance || editor.current !== instance) {
                toast('文件已保存到附件库，原笔记已切换。')
                return true
              }
              instance.insert(
                assets.map((a) => (isEmbeddable(a.path) ? '!' : '') + '[[' + a.path + ']]').join('\n'),
              )
              await save()
              return true
            }}
            onOpen={(link) => {
              const matches = linkCandidates(index, note.path, link.target, link.syntax)
              if (matches.length === 1 && !matches[0].asset) tabs.side(matches[0].id)
              else action('switch', { split: true, term: link.target })
            }}
          />
        </div>
      </div>
      {panel}
      <footer className="nt-footer nt-row">
        <button onClick={save}>{saving ? '正在保存…' : dirty ? '保存修改' : '已保存'}</button>
      </footer>
    </aside>
  )
}
