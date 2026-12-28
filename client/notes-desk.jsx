import React, {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useImperativeHandle,
  forwardRef,
} from 'react'
import {
  ArchiveRestore,
  Archive,
  PlusCircle,
  BookCopy,
  Tags,
  Printer,
  CodeXml,
  FileInput,
  Combine,
  ArrowDownToLine,
  Bold,
  Bot,
  Check,
  ChevronLeft,
  Clipboard,
  Code,
  Columns2,
  Copy,
  Eye,
  FileClock,
  Heading2,
  Italic,
  Highlighter,
  Strikethrough,
  List,
  ListOrdered,
  Table2,
  Link2,
  ListChecks,
  LockKeyhole,
  PanelLeftOpen,
  PanelRight,
  Paperclip,
  PenLine,
  Pin,
  PinOff,
  Quote,
  Search,
  ShieldAlert,
  Trash2,
  WifiOff,
} from 'lucide-react'
import { parseNote } from '../shared/note-document.mjs'
import { folderOf, titleOf } from '../shared/note-catalog.mjs'
import { NoteDiaryButton } from './note-diary'
import { useNoteLinks, NoteLinkButton } from './note-relationships'
import { noteStamp, readNoteSetting, storeNoteSetting } from './note-workbench.mjs'
import { inlineMarks } from './note-formatting.mjs'
import { NoteEditor } from './notes-editor'
import { NotePreview } from './notes-preview'
import { copyRich, printNote } from './note-writing-export.mjs'
import { Inspector } from './notes-inspector'
import { Menu, Tool } from './notes-library'

const commands = [
  ['bold', '加粗', Bold],
  ['italic', '斜体', Italic],
  ['strike', '删除线', Strikethrough],
  ['highlight', '高亮', Highlighter],
  ['heading', '二级标题', Heading2],
  ['bullet', '无序列表', List],
  ['number', '有序列表', ListOrdered],
  ['check', '清单', ListChecks],
  ['quote', '引用', Quote],
  ['code', '行内代码', Code],
  ['link', '插入双链', Link2],
  ['table', '表格', Table2],
  ['find', '文内查找', Search],
]

export const NotesDesk = forwardRef(function NotesDesk(
  {
    session,
    state,
    segmentId,
    open,
    action,
    onOpen,
    onFiles,
    exportNote,
    index,
    catalog,
    tags,
    showSidebar,
    sidebar,
    setTag,
    busy,
    zen,
  },
  ref,
) {
  const { note, text, dirty, saving, error, restored } = state
  const [pref, setMode] = useState(() => (note.pending ? 'edit' : readNoteSetting('mode.' + note.id, 'edit')))
  const mode = zen ? 'edit' : pref
  const [live, setLive] = useState(() => readNoteSetting('live', true))
  const [bodyFormats, setFormats] = useState(() => new Set())
  const [cellFormats, setCellFormats] = useState(null)
  const formats = cellFormats ?? bodyFormats
  const currentMode = mode === 'edit' && !live ? 'source' : mode
  const posKey = 'position.' + note.id
  const [tab, updateTab] = useState(() => readNoteSetting(posKey, {}).tab || '')
  useEffect(() => {
    if (!note.pending && !note.deletedAt) storeNoteSetting('mode.' + note.id, pref)
  }, [pref])
  useEffect(() => {
    storeNoteSetting('live', live)
  }, [live])
  const position = useRef(null)
  position.current = { tab: tab === 'agent' ? '' : tab }
  useLayoutEffect(() => {
    const save = () => {
      if (!editor.current && !preview.current) return
      const snapshot = editor.current?.snapshot()
      storeNoteSetting(posKey, { ...position.current, ...snapshot, top: preview.current?.scrollTop || 0 })
    }
    window.addEventListener('pagehide', save)
    const timer = setInterval(save, 5000)
    return () => {
      save()
      window.removeEventListener('pagehide', save)
      clearInterval(timer)
    }
  }, [])
  useEffect(() => {
    const saved = readNoteSetting(posKey, null)
    if (!saved || segmentId || note.pending) return
    editor.current?.restore(saved)
    if (preview.current) preview.current.scrollTop = saved.top || 0
  }, [])
  const [range, setRange] = useState(null)
  const file = useRef(null),
    editor = useRef(null),
    preview = useRef(null)
  const parsedDoc = useMemo(() => parseNote(text), [text])
  const { parsed, toggleLinked, showLinks, panel, linkedChecks } = useNoteLinks({
    note,
    session,
    parsed: parsedDoc,
    editor,
  })
  const deleted = !!note.deletedAt
  const allowed = catalog.agentEnabled && note.agentAllowed && !note.sensitive
  const wordCount = useMemo(
    () =>
      text.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]|[a-zA-Z0-9_]+|[^\s\p{P}\p{S}]/gu)
        ?.length || 0,
    [text],
  )
  function changeMode(next) {
    if (next === 'edit' || next === 'source') setLive(next === 'edit')
    setMode(next === 'source' ? 'edit' : next)
    if (next !== 'preview')
      requestAnimationFrame(() => {
        editor.current?.measure()
        editor.current?.focus()
      })
  }
  const showEditor = mode !== 'preview' && !deleted
  const showPreview = mode !== 'edit' || deleted
  const previousZen = useRef(zen)
  useLayoutEffect(() => {
    if (zen === previousZen.current) return
    previousZen.current = zen
    editor.current?.measure()
    if (showEditor) editor.current?.focus()
    else preview.current?.focus({ preventScroll: true })
  }, [zen, showEditor])
  function jump(line, keep = false) {
    if (!line) return
    if (!keep && window.innerWidth < 1030) setTab('')
    if (showPreview) {
      const target = preview.current?.querySelector('[data-line="' + line + '"]')
      if (target) {
        target.scrollIntoView({ block: 'center' })
        if (!showEditor) return
      } else if (!showEditor) {
        if (deleted) return
        setMode('edit')
        requestAnimationFrame(() => editor.current?.jump(line))
        return
      }
    }
    editor.current?.jump(line, !deleted)
  }
  useImperativeHandle(ref, () => ({
    session,
    jump,
    selection: () => editor.current?.selection(),
    focus() {
      editor.current?.focus()
    },
    insert(content) {
      if (showEditor) editor.current?.insert(content)
      else session.edit(session.snapshot().text + '\n' + content)
    },
  }))
  useLayoutEffect(() => {
    if (segmentId && /^L\d{1,8}$/.test(segmentId)) jump(Number(segmentId.slice(1)), true)
  }, [segmentId])
  useEffect(() => {
    const shortcut = (e) => {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        document.querySelector('dialog[open],.search-window,.app-library:popover-open')
      )
        return
      if (e.key === 'Escape' && zen) {
        e.preventDefault()
        action('zen')
        return
      }
      if (e.key === 'Escape' && tab) {
        e.preventDefault()
        setTab('')
        return
      }
      if (deleted || !(e.metaKey || e.ctrlKey)) return
      if (e.key.toLowerCase() === 's') {
        e.preventDefault()
        action('save')
      }
      if (
        e.key.toLowerCase() === 'e' &&
        !e.altKey &&
        (!e.target.closest?.('input, textarea, select') || e.target.closest?.('.nt-live-row'))
      ) {
        e.preventDefault()
        if (e.shiftKey) changeMode(live ? 'source' : 'edit')
        else if (!zen && !note.pending)
          changeMode(mode === 'preview' ? (live ? 'edit' : 'source') : 'preview')
      }
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [tab, deleted, action, zen, mode, live, note.pending])
  function toggle(task) {
    if (!task || session.snapshot().text !== text) return
    if (toggleLinked(task)) return
    const pos = task.position
    session.edit(text.slice(0, pos) + (task.checked ? ' ' : 'x') + text.slice(pos + 1))
  }
  const handlers = {
    onCheck: deleted ? null : toggle,
    onTask: deleted || note.pending ? null : (task) => showLinks(task),
    onOpen,
  }
  const saveLabel = error
    ? '保存失败'
    : restored
      ? '已恢复本窗口草稿'
      : saving
        ? '正在保存…'
        : dirty
          ? '等待保存'
          : note.pending
            ? '输入后自动保存'
            : '已保存'
  const transfer = async (e) => {
    const files = [...e.target.files]
    e.target.value = ''
    if (files.length) await onFiles(files)
  }
  function setTab(next) {
    const value = typeof next === 'function' ? next(tab) : next
    if (value === 'agent') {
      const selected = showEditor ? editor.current?.selection() : null
      setRange(selected ? { ...selected, source: text } : null)
    }
    updateTab(value)
  }
  function toggleInfo(which) {
    setTab(tab === which ? '' : which)
  }
  return (
    <>
      <article className="nt-document" aria-label="笔记工作区">
        <header className="nt-row nt-docbar">
          <Tool
            label="展开笔记目录"
            icon={PanelLeftOpen}
            onClick={showSidebar}
            data-sidebar={sidebar ? 'open' : 'closed'}
          />
          <Tool label="返回笔记目录" icon={ChevronLeft} onClick={showSidebar} data-mobile="only" />
          <div className="nt-breadcrumb nt-clip" title={note.path}>
            {deleted ? '回收站' : folderOf(note.path) || '我的笔记'}
          </div>
          <span className="nt-grow" />
          {!deleted && (
            <>
              <div className="nt-modes nt-row" role="group" aria-label="笔记模式">
                {[
                  ['edit', '编辑', PenLine, '即时编辑'],
                  ['source', '源码', CodeXml, 'Markdown 源码'],
                  ['split', '分栏', Columns2, '分栏'],
                  ['preview', '预览', Eye, '预览'],
                ]
                  .filter(([key]) => !note.pending || key === 'edit' || key === 'source')
                  .map(([value, label, Icon, title]) => (
                    <Tool
                      key={value}
                      label={label}
                      title={title + (value === 'preview' ? ' ⌘E' : value === 'source' ? ' ⌘⇧E' : '')}
                      icon={Icon}
                      size={15}
                      aria-pressed={currentMode === value}
                      active={currentMode === value}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => changeMode(value)}
                    >
                      <span>{value === 'edit' ? '即时编辑' : label}</span>
                    </Tool>
                  ))}
              </div>
              {!note.pending && (
                <>
                  <Tool
                    icon={note.pinned ? PinOff : Pin}
                    label={note.pinned ? '取消置顶' : '置顶笔记'}
                    active={note.pinned}
                    onClick={() => action('pin')}
                  />
                  <Tool
                    icon={Bot}
                    label="问这篇笔记"
                    active={tab === 'agent'}
                    onClick={() => toggleInfo('agent')}
                  />
                  <Tool
                    icon={PanelRight}
                    label="大纲与双链"
                    active={tab !== '' && tab !== 'agent'}
                    onClick={() => setTab((v) => (v && v !== 'agent' ? '' : 'outline'))}
                  />
                  <Menu label="笔记操作">
                    <button onClick={() => action('properties')}>
                      <Tags />
                      编辑属性
                    </button>
                    <button onClick={() => action('saveTemplate', { range: editor.current?.selection() })}>
                      <BookCopy />
                      保存为模板
                    </button>
                    <button onClick={() => action('rename')}>
                      <PenLine />
                      重命名或移动
                    </button>
                    <button onClick={() => action('copy')}>
                      <Copy />
                      另存副本
                    </button>
                    <button onClick={() => action('copyLink')}>
                      <Clipboard />
                      复制双链
                    </button>
                    <button onClick={() => action('access')}>
                      <LockKeyhole />
                      {note.agentAllowed ? '设为私密' : '允许 Agent 查阅'}
                    </button>
                    <button onClick={() => action('history')}>
                      <FileClock />
                      历史版本
                    </button>
                    <button onClick={() => action('merge')}>
                      <Combine />
                      合并到另一篇
                    </button>
                    <button onClick={() => action('organize', { ids: [note.id], archive: !note.archived })}>
                      <Archive />
                      {note.archived ? '取消归档' : '归档笔记'}
                    </button>
                    <button onClick={() => exportNote(copyRich, '已复制富文本')}>
                      <Copy />
                      复制为富文本
                    </button>
                    <button onClick={() => exportNote(printNote)}>
                      <Printer />
                      打印或存为 PDF
                    </button>
                    <button onClick={() => action('download')}>
                      <ArrowDownToLine />
                      下载 Markdown
                    </button>
                    <button className="nt-danger" onClick={() => action('trash')}>
                      <Trash2 />
                      移入回收站
                    </button>
                  </Menu>
                </>
              )}
            </>
          )}
          {deleted && (
            <>
              <button className="nt-secondary" onClick={() => action('restore')}>
                <ArchiveRestore size={14} />
                恢复
              </button>
              <button className="nt-secondary nt-danger" onClick={() => action('purge')}>
                永久删除
              </button>
            </>
          )}
        </header>
        <div className="nt-title">
          {note.pending ? (
            <h2 className="nt-pending">{note.title || '未命名笔记'}</h2>
          ) : deleted ? (
            <h2>{titleOf(note.path)}</h2>
          ) : (
            <h2>
              <button onClick={() => action('rename')} title="重命名或移动笔记">
                {titleOf(note.path)} <PenLine size={16} />
              </button>
            </h2>
          )}
          <div className="nt-row nt-docmeta">
            {deleted ? (
              <span>移入回收站于 {noteStamp(note.deletedAt)}</span>
            ) : (
              <>
                <button
                  className={allowed ? '' : 'nt-private'}
                  title={
                    note.sensitive
                      ? '疑似含凭据，已阻止读取'
                      : note.agentAllowed
                        ? '设为私密'
                        : '允许 Agent 阅读'
                  }
                  onClick={() => action('access')}
                >
                  {note.sensitive ? (
                    <ShieldAlert size={13} />
                  ) : allowed ? (
                    <Bot size={14} />
                  ) : (
                    <LockKeyhole size={12} />
                  )}
                  {note.sensitive
                    ? '受保护'
                    : !catalog.agentEnabled
                      ? '全库已关闭'
                      : allowed
                        ? 'Agent 可查'
                        : '私密'}
                </button>
                {note.dailyDate && <NoteDiaryButton date={note.dailyDate} session={session} />}
                <span>·</span>
                {note.pending ? (
                  <span>{note.title ? '输入正文后保存' : '用第一行自动命名'}</span>
                ) : (
                  <button onClick={() => action('history')} title="查看历史版本">
                    v{note.version} · {noteStamp(note.updatedAt)}
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        {(error || restored) && (
          <div className="nt-status" role="alert">
            <span>{error?.message || '发现未提交的本地草稿，已恢复到编辑器。'}</span>
            {error?.status !== 409 && (
              <button type="button" onClick={() => action('save')}>
                {error ? '重试保存' : '保存草稿'}
              </button>
            )}
            {error?.status === 409 && (
              <button type="button" onClick={() => action('compare')}>
                对照合并
              </button>
            )}
            <button type="button" onClick={() => action('copy')}>
              另存副本
            </button>
            <button type="button" onClick={() => action('discard')}>
              加载最新版本
            </button>
          </div>
        )}
        <div className="nt-row nt-format">
          {showEditor && (
            <>
              <Tool
                disabled={!!cellFormats}
                label="插入内容"
                icon={PlusCircle}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => editor.current?.format('commands')}
              />
              <Tool
                disabled={!!cellFormats}
                label="插入模板"
                icon={FileInput}
                onClick={() => action('insertTemplate')}
              />
              {commands.map(([key, label, Icon]) => (
                <Tool
                  key={key}
                  icon={Icon}
                  label={label}
                  disabled={!!cellFormats && !inlineMarks.has(key) && key !== 'table' && key !== 'find'}
                  active={formats.has(key)}
                  aria-pressed={inlineMarks.has(key) ? formats.has(key) : undefined}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => editor.current?.format(key)}
                />
              ))}
              <Tool
                disabled={!!cellFormats}
                icon={Paperclip}
                label="插入附件"
                onClick={() => file.current?.click()}
              />
              <input ref={file} type="file" multiple hidden aria-label="上传笔记附件" onChange={transfer} />
            </>
          )}
          <span className="nt-grow" />
          {mode === 'split' && showEditor && (
            <Tool
              icon={CodeXml}
              active={!live}
              label={live ? '切换到源码' : '切换到即时编辑'}
              onClick={() => setLive((v) => !v)}
            />
          )}
          {!deleted && !note.pending && <NoteLinkButton onClick={() => showLinks()} />}
          {!deleted && (
            <button
              type="button"
              onClick={() => toggleInfo('links')}
              className="nt-connections"
              aria-label="查看双链"
            >
              <Link2 size={15} />
              双链
            </button>
          )}
        </div>
        <div className={'nt-writing' + (showEditor && showPreview ? ' split' : '')} inert={busy}>
          {!deleted && (
            <div className="nt-source" hidden={!showEditor}>
              <NoteEditor
                ref={editor}
                live={live}
                onFormats={setFormats}
                onCellFormats={setCellFormats}
                onTag={setTag}
                onExtract={
                  note.pending
                    ? undefined
                    : (selection, from, to) => action('extract', { selection, from, to })
                }
                onMention={note.pending ? undefined : () => showLinks('mention')}
                linkedChecks={linkedChecks}
                onLinkedCheck={toggleLinked}
                onTask={handlers.onTask}
                onCheck={toggle}
                value={text}
                onChange={(value) => session.edit(value)}
                onOpen={onOpen}
                onSave={() => action('save')}
                onFiles={onFiles}
                id={note.id}
                path={note.path}
                index={index}
                tags={tags.map(([t]) => t)}
                headings={parsed.headings}
                blocks={parsed.blocks}
              />
            </div>
          )}
          {(pref !== 'edit' || deleted) && (
            <div
              ref={preview}
              hidden={!showPreview}
              className="nt-preview"
              aria-label="Markdown 预览"
              tabIndex={0}
            >
              <NotePreview source={text} index={index} path={note.path} parsed={parsed} {...handlers} />
            </div>
          )}
        </div>
        <footer className="nt-row nt-footer">
          {deleted ? (
            <span>只读</span>
          ) : (
            <button className={error ? 'nt-danger' : ''} onClick={() => action('save')} title="立即保存 ⌘S">
              {error ? <WifiOff size={13} /> : !dirty && <Check size={13} />}
              <span role="status">{saveLabel}</span>
            </button>
          )}
          <span className="nt-grow" />
          {parsed.tasks.length > 0 && (
            <button onClick={() => toggleInfo('outline')}>
              <ListChecks size={13} />
              {parsed.tasks.filter((t) => t.checked).length}/{parsed.tasks.length}
            </button>
          )}
          <span>{wordCount} 字</span>
          <span>{text.split('\n').length} 行</span>
        </footer>
      </article>
      {panel}
      {tab && !deleted && (
        <>
          <button className="nt-dismiss" aria-label="关闭信息栏" onClick={() => setTab('')} />
          <Inspector
            tab={tab}
            setTab={setTab}
            note={note}
            text={text}
            index={index}
            session={session}
            enabled={catalog.agentEnabled}
            revision={catalog.revision}
            action={action}
            parsed={parsed}
            setTag={setTag}
            range={range}
            getCursor={() => editor.current?.cursor?.()}
            clearRange={() => setRange(null)}
            jump={jump}
            open={open}
            {...handlers}
          />
        </>
      )}
    </>
  )
})
