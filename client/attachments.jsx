import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useAnchoredPopover } from './anchored-popover'
import {
  Paperclip,
  File,
  Files,
  FileText,
  FolderOpen,
  FolderPlus,
  Image,
  Music2,
  Video,
  FileArchive,
  CodeXml,
  FileSpreadsheet,
  Download,
  PlayCircle,
  Eye,
  ChevronRight,
  X,
  LockKeyhole,
} from 'lucide-react'
import {
  limits,
  localOnly,
  fileSize,
  sizeOf,
  clipboardFilename,
  mergeAttachmentBatch,
} from '../shared/attachments.mjs'
import { needsPreviewConversion, previewKind, previewMime } from '../shared/preview.mjs'
import { Busy, Modal, labels, useStack } from './common'

function kind(path) {
  const ext = path.split('.').at(-1).toLowerCase()
  if (/^(png|jpe?g|gif|webp|bmp|heic|heif|tiff?|avif)$/.test(ext)) return Image
  if (/^(pdf|docx?|pptx?|txt|md|rtf|pages)$/.test(ext)) return FileText
  if (/^(xlsx?|csv|tsv|numbers)$/.test(ext)) return FileSpreadsheet
  if (/^(js|ts|jsx|tsx|py|html|css|java|json|go|sql|xml)$/.test(ext)) return CodeXml
  if (/^(zip|tar|gz|rar|7z)$/.test(ext)) return FileArchive
  if (/^(mp3|wav|flac|m4a|ogg)$/.test(ext)) return Music2
  if (/^(mov|mp4|avi|webm|mkv)$/.test(ext)) return Video
  return File
}
const maxCount = '每次最多添加 500 个文件，请分批添加。'

export function fromClipboard(dt) {
  const raw = dt?.files?.length
    ? Array.from(dt.files)
    : Array.from(dt?.items || [])
        .filter((i) => i.kind === 'file')
        .map((i) => i.getAsFile())
        .filter(Boolean)
  return raw.map((file) => ({ file, path: clipboardFilename(file) }))
}

// Obtain handles while the browser still permits access to the drag data.
async function dropped(dt) {
  const entries = Array.from(dt.items || [])
    .filter((i) => i.kind === 'file')
    .map((i) => ({
      entry: i.webkitGetAsEntry?.(),
      file: i.getAsFile(),
    }))
  if (!entries.length) return fromList(dt.files)
  const files = []
  async function walk(entry, prefix) {
    if (entry.isFile) {
      if (files.length >= limits.count) throw new Error(maxCount)
      const file = await new Promise((ok, fail) => entry.file(ok, fail))
      files.push({ file, path: prefix + file.name })
    } else if (entry.isDirectory) {
      const reader = entry.createReader()
      for (;;) {
        const batch = await new Promise((ok, fail) => reader.readEntries(ok, fail))
        if (!batch.length) break
        for (const child of batch) await walk(child, prefix + entry.name + '/')
      }
    }
  }
  for (const item of entries) {
    if (item.entry) await walk(item.entry, '')
    else if (item.file) files.push({ file: item.file, path: item.file.name })
    else throw new Error('无法读取拖入的目录，请点击回形针选择文件夹。')
  }
  return files
}
const fromList = (files) =>
  Array.from(files, (file) => ({ file, path: file.webkitRelativePath || file.name }))

// Each operation closes over its originating draft. A slow folder read or upload
// finishing after a thread switch must not modify the new composer's files.
export function useAttachmentDraft(key = 'default') {
  const [drafts, setDrafts] = useState(() => new Map())
  const inProgress = useRef(new Map())
  const empty = { items: [], reading: false, error: '', progress: null }
  const draft = drafts.get(key) || empty
  function patch(changes, target = key) {
    setDrafts((all) => {
      const next = new Map(all)
      const previous = all.get(target) || empty
      const value = { ...previous, ...(typeof changes === 'function' ? changes(previous) : changes) }
      if (value.items.length || value.error || value.reading || value.progress != null) next.set(target, value)
      else next.delete(target)
      return next
    })
  }
  function forget(id) {
    inProgress.current.delete(id)
    setDrafts((all) => {
      const next = new Map(all)
      next.delete(id)
      return next
    })
  }
  async function add(source, options = {}) {
    if (inProgress.current.has(key)) return
    const job = Symbol()
    inProgress.current.set(key, job)
    patch({ error: '', reading: true })
    try {
      const incoming = await source
      if (inProgress.current.get(key) !== job) return
      patch(({ items }) => {
        try {
          return { items: mergeAttachmentBatch(items, incoming, options), reading: false }
        } catch (error) {
          return { error: error.message, reading: false }
        }
      })
    } catch (error) {
      if (inProgress.current.get(key) === job)
        patch({
          error: error.name === 'Error' ? error.message : '文件读取失败，请检查权限后重试。',
          reading: false,
        })
    } finally {
      if (inProgress.current.get(key) === job) inProgress.current.delete(key)
    }
  }
  function remove(group, target = key) {
    patch(({ items }) => ({ items: items.filter((item) => !group.includes(item)), error: '' }), target)
  }
  // Transfer just the submitted batch from the Today composer to its new
  // thread. Progress, recovery and cleanup must follow the same thread.
  function moveTo(target, group) {
    remove(group)
    patch({ items: group }, target)
  }
  return {
    ...draft,
    hasDrafts: [...drafts.values()].some((entry) => entry.items.length > 0),
    add,
    remove,
    moveTo,
    forget,
    setError: (error) => patch({ error }),
    setProgress: (progress, target) => patch({ progress }, target),
  }
}

export function useRecordAttachmentDraft(originals = []) {
  const draft = useAttachmentDraft()
  const [removedIds, setRemoved] = useState([])
  const pending = new Set(removedIds)
  const removed = originals.filter((item) => pending.has(item.id)).map((item) => item.id)
  const kept = originals.filter((item) => !pending.has(item.id))
  const remove = (group) => {
    draft.remove(group)
    const ids = group.filter((item) => item.id).map((item) => item.id)
    if (ids.length) setRemoved((prev) => [...prev, ...ids])
  }
  const add = (source, options = {}) =>
    draft.add(source, { ...options, extraKnown: kept.map((item) => item.path) })
  return {
    ...draft,
    add,
    items: [...kept, ...draft.items],
    added: draft.items,
    removed,
    remove,
    restore: () => setRemoved([]),
    reset: () => {
      setRemoved([])
      draft.remove(draft.items)
      draft.setProgress(null)
    },
  }
}

function multipart(payload, items) {
  if (!items.length) throw new Error('请先添加附件。')
  const form = new FormData()
  form.append('payload', JSON.stringify({ ...payload, paths: items.map((item) => item.path) }))
  items.forEach(({ file }, i) => form.append('files', file, 'part-' + i))
  return form
}

export function uploadFiles(route, payload, items, onProgress, onUploaded) {
  const form = multipart(payload, items)
  const checkMessage = route === 'focus/review' ? '请检查专注记录后重试。' : route === 'records' ? '请检查待办详情后重试。' : '请检查对话记录后重试。'
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', '/api/' + route)
    xhr.setRequestHeader('X-Soul-Stack', 'local')
    xhr.responseType = 'json'
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable) onProgress(Math.floor((100 * e.loaded) / e.total))
    }
    xhr.upload.onload = () => {
      onProgress(100)
      onUploaded?.()
    }
    xhr.onerror = xhr.onabort = () => reject(new Error('上传中断，' + checkMessage))
    xhr.onload = () => {
      const valid =
        route === 'focus/review' ? xhr.response?.review?.version : route === 'records'
          ? xhr.response?.receipt?.id
          : route.startsWith('tasks/')
            ? xhr.response?.taskId
            : xhr.response?.id
      if (xhr.status === 200 && valid) resolve(xhr.response)
      else
        reject(
          Object.assign(new Error(xhr.response?.error || '没有收到有效回执，' + checkMessage), {
            status: xhr.status >= 400 ? xhr.status : undefined,
          }),
        )
    }
    onProgress(0)
    xhr.send(form)
  })
}

export function useFileDrop(recordDraft, saving, scope, localOnly = false, allowWhileSending = false) {
  const chat = useStack()
  const a = recordDraft ?? chat.attachments
  const sending = recordDraft ? saving : allowWhileSending ? false : chat.sending
  const [drag, setDrag] = useState(false)
  useEffect(() => {
    // A project, editor and preview can all be mounted. Only the top surface receives files.
    const active = (event) => {
      // A task has three separate destinations: the record, a new note and a note being edited.
      // Resolve the target before reacting to the same bubbling paste/drop in other listeners.
      const destination = event.target?.closest?.('[data-file-target]')
      if ((destination || localOnly) && destination !== scope?.current) return false
      const surfaces = document.querySelectorAll('[data-page-surface="true"], dialog[open]')
      const top = surfaces[surfaces.length - 1]
      return top
        ? !!scope?.current && top.contains(scope.current)
        : !scope?.current?.closest('[data-page-surface="true"], dialog')
    }
    const over = (e) => {
      if (!e.dataTransfer?.types?.includes('Files')) return
      e.preventDefault()
      setDrag(active(e) && !sending && !a.reading)
    }
    const out = (e) => {
      if (!e.relatedTarget) setDrag(false)
    }
    const drop = (e) => {
      setDrag(false)
      if (!e.dataTransfer?.types?.includes('Files')) return
      e.preventDefault()
      if (active(e) && !sending && !a.reading) a.add(dropped(e.dataTransfer))
    }
    const recordPaste = (e) => {
      if (!e.defaultPrevented && active(e)) paste(e)
    }
    if (recordDraft) window.addEventListener('paste', recordPaste)
    window.addEventListener('dragover', over)
    window.addEventListener('dragleave', out)
    window.addEventListener('drop', drop)
    return () => {
      if (recordDraft) window.removeEventListener('paste', recordPaste)
      window.removeEventListener('dragover', over)
      window.removeEventListener('dragleave', out)
      window.removeEventListener('drop', drop)
    }
  }, [a, sending, recordDraft, scope, localOnly])
  function paste(e) {
    const pasted = fromClipboard(e.clipboardData)
    if (pasted.length && !a.reading && !sending) {
      e.preventDefault()
      a.add(pasted, { autoRename: true })
    }
  }
  return { drag, paste }
}

export function AttachmentPicker({ draft, disabled, allowWhileSending = false }) {
  const chat = useStack()
  const a = draft ?? chat.attachments
  const sending = draft ? disabled : allowWhileSending ? false : chat.sending
  const trigger = useRef(null)
  const popup = useRef(null)
  const fileInput = useRef(null)
  const folderInput = useRef(null)
  const [expanded, setExpanded] = useState(false)
  useAnchoredPopover({
    anchor: trigger,
    popup,
    open: expanded,
    dismiss(restore = true) {
      setExpanded(false)
      if (restore) trigger.current?.focus({ preventScroll: true })
    },
  })
  function choose(input) {
    setExpanded(false)
    input.current.click()
  }
  function picked(e) {
    const files = fromList(e.target.files)
    e.target.value = ''
    if (files.length) a.add(files)
  }
  return (
    <div className="attachment-picker">
      <input hidden ref={fileInput} type="file" multiple aria-label="多选文件" onChange={picked} />
      <input
        hidden
        ref={folderInput}
        type="file"
        multiple
        webkitdirectory=""
        aria-label="选择整个文件夹"
        onChange={picked}
      />
      <button
        className={draft ? 'link add-record-file' : 'attach-trigger'}
        type="button"
        ref={trigger}
        aria-haspopup="dialog"
        title="添加文件或文件夹"
        aria-label="添加附件"
        disabled={sending || a.reading}
        aria-expanded={expanded}
        onClick={() => setExpanded(!expanded)}
      >
        {a.reading ? <Busy /> : <Paperclip size={draft ? 15 : 20} />}
        {draft && '添加附件'}
      </button>
      {expanded && (
        <div
          ref={popup}
          popover="auto"
          className="attach-popover"
          role="dialog"
          aria-label="添加文件或文件夹"
          onBlur={(event) => {
            if (
              event.relatedTarget &&
              !event.currentTarget.contains(event.relatedTarget) &&
              event.relatedTarget !== trigger.current
            )
              setExpanded(false)
          }}
        >
          <button type="button" onClick={() => choose(fileInput)}>
            <Files size={17} />
            选择文件<small>可多选</small>
          </button>
          <button type="button" onClick={() => choose(folderInput)}>
            <FolderPlus size={17} />
            选择文件夹
          </button>
          <div>也可拖入文件和文件夹，或粘贴图片。单个文件最多 64 MB，每次最多 500 个文件、合计 128 MB。</div>
        </div>
      )}
    </div>
  )
}

const modes = { pending: '正在读取', image: '图片', text: '已提取文字', file: '仅保存原件' }
function FileRow({ item, prefix = '', draft, busy, owner, preview }) {
  const Icon = localOnly(item.path) ? LockKeyhole : kind(item.path)
  const type = previewKind(item.path)
  const name = item.path.slice(prefix.length)
  const secure = localOnly(item.path)
  const canPreview = !!type && !!item.size
  const label = owner
    ? item.file
      ? '待保存'
      : item.proposalId
        ? '来自对话'
        : ''
    : secure
      ? '仅本机保存'
      : item.mode === 'file' && canPreview
        ? '模型未读取内容'
        : modes[item.mode]
  const showNote =
    !owner &&
    !secure &&
    item.note &&
    !(item.mode === 'file' && canPreview && item.note.startsWith('暂不支持提取'))
  const Row = canPreview ? 'button' : 'div'
  return (
    <div className="attachment-row">
      <Row
        className="attachment-open"
        title={item.path}
        {...(canPreview && {
          type: 'button',
          'aria-label': '预览 ' + item.path,
          onClick: () => preview(item),
        })}
      >
        <span className="attachment-kind">
          <Icon size={18} />
        </span>
        <span className="attachment-info">
          <span className="attachment-label">{name}</span>
          <small>
            {fileSize(item.size)}
            {label ? ' · ' + label : ''}
            {showNote ? ' · ' + item.note : ''}
            {owner && !canPreview && ' · 无法预览'}
          </small>
        </span>
        {canPreview && (
          <span className="attachment-action">
            {type === 'video' || type === 'audio' ? <PlayCircle size={16} /> : <Eye size={16} />}
            <span>预览</span>
          </span>
        )}
      </Row>
      {item.id && (
        <Original item={item} className="attachment-action">
          {owner && <span>下载</span>}
        </Original>
      )}
      {draft && (
        <button
          className="icon remove-file"
          type="button"
          disabled={busy}
          aria-label={'移除 ' + item.path}
          title={owner && item.id ? '从' + owner + '移除' : '移除'}
          onClick={() => draft.remove([item])}
        >
          <X size={15} />
        </button>
      )}
    </div>
  )
}

function FileList({ items, draft, busy, owner, children }) {
  const [current, setCurrent] = useState(null)
  const groups = new Map()
  for (const item of items) {
    const prefix = item.path.slice(0, item.path.indexOf('/') + 1)
    const key = prefix || item.id || item.path
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }
  const row = (item, prefix = '') => (
    <FileRow
      key={item.id || item.path}
      item={item}
      prefix={prefix}
      draft={draft}
      busy={busy}
      owner={owner}
      preview={setCurrent}
    />
  )
  return (
    <div className="attachment-list">
      {[...groups].map(([path, files]) =>
        path.endsWith('/') ? (
          <div key={path} className="attachment-folder">
            <details>
              <summary>
                <FolderOpen size={18} />
                <div className="truncate" title={path}>
                  {path.slice(0, -1)}
                </div>
                <small>
                  {files.length} 个文件 · {fileSize(sizeOf(files))}
                </small>
                <ChevronRight size={15} />
              </summary>
              <div className="folder-content">{files.map((item) => row(item, path))}</div>
            </details>
            {draft && (
              <button
                className="icon folder-remove"
                type="button"
                disabled={busy}
                title="移除文件夹"
                aria-label={'移除文件夹 ' + path.slice(0, -1)}
                onClick={() => draft.remove(files)}
              >
                <X size={15} />
              </button>
            )}
          </div>
        ) : (
          row(files[0])
        ),
      )}
      {children}
      {current && <Preview item={current} onClose={() => setCurrent(null)} />}
    </div>
  )
}

function FileError({ draft }) {
  if (!draft.error) return null
  return (
    <div role="alert" className="warning line">
      {draft.error}
      <button type="button" className="icon" aria-label="关闭附件提示" onClick={() => draft.setError('')}>
        <X size={14} />
      </button>
    </div>
  )
}

export function DraftAttachments() {
  const { attachments: a, sending } = useStack()
  if (!a.error && !a.items.length && !a.reading) return null
  const localCount = a.items.filter((item) => localOnly(item.path)).length
  return (
    <div className="attachment-draft">
      <FileError draft={a} />
      {a.reading ? (
        <div className="meta">
          <Busy />
          正在读取文件列表…
        </div>
      ) : (
        a.items.length > 0 && (
          <>
            <div className="line file-summary">
              <span>
                {a.items.length} 个文件 · {fileSize(sizeOf(a.items))}
              </span>
              {sending ? (
                <span>
                  {a.progress == null
                    ? ''
                    : a.progress === 100
                      ? '已上传，正在处理…'
                      : '上传中 ' + a.progress + '%'}
                </span>
              ) : (
                <button type="button" className="subtle" onClick={() => a.remove(a.items)}>
                  全部移除
                </button>
              )}
            </div>
            <FileList items={a.items} draft={a} busy={sending || a.reading} />
            <div className="attachment-notice">
              {localCount === a.items.length
                ? '这批文件可能包含凭据，仅在本机保存。本轮不会发送给在线模型。'
                : '原件保存在本机。发送后，在线模型会收到相对路径、可提取的文字和图片。' +
                  (localCount ? '其中 ' + localCount + ' 个带锁文件仅在本机保存。' : '')}
            </div>
          </>
        )
      )}
    </div>
  )
}

export function SentAttachments({ items }) {
  if (!items?.length) return null
  const saved = items.filter((f) => f.mode === 'file').length
  const partial = items.filter((f) => f.note && f.mode === 'text').length
  return (
    <div className="sent-attachments">
      <div className="file-summary">
        {items.length} 个文件 · {fileSize(sizeOf(items))}
        {saved ? ' · ' + saved + ' 个未提取内容' : ''}
        {partial ? ' · ' + partial + ' 个部分读取' : ''}
      </div>
      <FileList items={items} />
    </div>
  )
}

function PreviewContent({ item, type }) {
  const [text, setText] = useState(null)
  const [src, setSrc] = useState(item.id ? '/api/attachments/' + item.id + '/preview' : null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (item.id && type !== 'text') return
    const controller = new AbortController()
    let objectURL
    async function read() {
      try {
        let blob
        if (item.file && !needsPreviewConversion(item.path)) {
          // Don't trust the supplied browser MIME type, especially for embedded documents.
          if (type === 'pdf' && (await item.file.slice(0, 5).text()) !== '%PDF-') {
            setError('文件内容与 PDF 格式不符。')
            return
          }
          blob = item.file.slice(0, item.file.size, previewMime(item.path))
        } else {
          const response = await fetch(
            item.id ? '/api/attachments/' + item.id + '/preview' : '/api/attachments/preview',
            {
              signal: controller.signal,
              ...(item.file && {
                method: 'POST',
                headers: { 'X-Soul-Stack': 'local' },
                body: multipart({}, [item]),
              }),
            },
          )
          if (!response.ok) {
            setError(response.status === 415 ? await response.text() : '无法读取附件，请稍后重试。')
            return
          }
          if (type === 'text') {
            setText(await response.text())
            return
          }
          blob = await response.blob()
        }
        if (!controller.signal.aborted) {
          objectURL = URL.createObjectURL(blob)
          setSrc(objectURL)
        }
      } catch (err) {
        if (err.name !== 'AbortError') setError('无法读取附件，请检查文件和本机服务。')
      }
    }
    read()
    return () => {
      controller.abort()
      if (objectURL) URL.revokeObjectURL(objectURL)
    }
  }, [item, type])
  const failed = () =>
    setError(item.file ? '浏览器无法预览这个文件。' : '浏览器无法预览这个文件，请下载原件后打开。')
  if (error)
    return (
      <div role="alert" className="notice">
        {error}
      </div>
    )
  if (type === 'text' ? text === null : !src)
    return (
      <div className="meta">
        <Busy />
        正在读取…
      </div>
    )
  if (type === 'video')
    return <video aria-label={item.path} controls playsInline preload="metadata" src={src} onError={failed} />
  if (type === 'audio')
    return <audio aria-label={item.path} controls preload="metadata" src={src} onError={failed} />
  if (type === 'image') return <img alt={item.path} src={src} onError={failed} />
  if (type === 'pdf') return <iframe title={item.path} src={src} />
  return <pre>{text}</pre>
}

function Original({ item, children, className }) {
  return (
    <a
      className={className}
      href={'/api/attachments/' + item.id}
      download={item.path.split('/').at(-1)}
      aria-label={'下载 ' + item.path}
      title="下载原件"
    >
      <Download size={16} />
      {children}
    </a>
  )
}

function Preview({ item, onClose }) {
  const type = previewKind(item.path)
  const office = /\.(docx|xlsx|pptx)$/i.test(item.path)
  return createPortal(
    <Modal title={office ? '文字预览' : '附件预览'} onClose={onClose} className="attachment-preview">
      <div className="preview-name">{item.path}</div>
      <div className={'preview-stage ' + (type || '')}>
        <PreviewContent item={item} type={type} />
      </div>
      <footer className="line">
        <small>
          {fileSize(item.size)} · {item.id ? '本机原件' : '本机预览'}
        </small>
        {item.id ? (
          <Original className="primary" item={item}>
            下载原件
          </Original>
        ) : (
          <button type="button" className="outline" onClick={onClose}>
            返回编辑
          </button>
        )}
      </footer>
    </Modal>,
    document.body,
  )
}

export function RecordAttachments({ kind, draft, saving, onSave }) {
  const scope = useRef(null)
  const { drag } = useFileDrop(draft, saving, scope)
  const { items, removed } = draft
  const owner = labels[kind]
  return (
    <section
      ref={scope}
      data-file-target="record"
      className={'record-attachments ' + kind + '-attachments' + (onSave ? ' inline-files' : '')}
      aria-label={owner + '附件'}
    >
      <div className={onSave ? 'line subhead' : 'line'}>
        {onSave ? (
          <h2>
            <Paperclip size={20} />
            {owner}附件<span className="count">{items.length}</span>
          </h2>
        ) : (
          <span>附件{items.length ? ' · ' + items.length : ''}</span>
        )}
        <AttachmentPicker draft={draft} disabled={saving} />
      </div>
      {drag && <div className="file-drop">松开鼠标添加到{owner}</div>}
      {onSave && !items.length && !removed.length && !draft.error && (
        <p className="meta">可拖入文件和文件夹，或粘贴图片。</p>
      )}
      <RecordFileList kind={kind} draft={draft} saving={saving} onSave={onSave} />
    </section>
  )
}

export function RecordFileList({ kind, draft, saving, onSave, children }) {
  const { items, added, removed, progress, reading } = draft
  const owner = labels[kind]
  const dirty = added.length > 0 || removed.length > 0
  return (
    <>
      <FileError draft={draft} />
      {(items.length > 0 || React.Children.count(children) > 0) && (
        <FileList items={items} owner={owner} draft={draft} busy={saving || reading}>
          {children}
        </FileList>
      )}
      {saving && progress != null ? (
        <div className="meta" role="status">
          {progress === 100 ? '正在保存…' : '上传中 ' + progress + '%'}
        </div>
      ) : (
        <>
          {added.length > 0 && <small>新增 {added.length} 个文件，保存后仅存于本机。</small>}
          {removed.length > 0 && (
            <div className="line record-file-removal">
              <small>
                保存后从此{owner}移除 {removed.length} 个附件，
                {kind === 'project' ? '关联待办不受影响。' : '原对话不受影响。'}
              </small>
              <button type="button" className="link" disabled={saving} onClick={draft.restore}>
                撤销移除
              </button>
            </div>
          )}
        </>
      )}
      {onSave && dirty && (
        <div className="actions file-actions">
          <button type="button" className="outline" disabled={saving || reading} onClick={draft.reset}>
            取消
          </button>
          <button type="button" className="primary" disabled={saving || reading} onClick={onSave}>
            {saving && <Busy />}保存附件
          </button>
        </div>
      )}
    </>
  )
}

export function useInlineRecordFiles(record, saveFiles) {
  const { write } = useStack()
  const draft = useRecordAttachmentDraft(record.attachments)
  const [saving, setSaving] = useState(false)
  async function save() {
    if (saving || draft.reading) return
    draft.setError('')
    setSaving(true)
    try {
      if (saveFiles) {
        if (!(await saveFiles(draft))) return
      } else await write(record, 'update', {}, undefined, draft)
      draft.reset()
    } catch (error) {
      draft.setError(error.message)
    } finally {
      setSaving(false)
      draft.setProgress(null)
    }
  }
  return { kind: record.kind, draft, saving, onSave: save }
}

export function InlineRecordFiles({ record, saveFiles }) {
  const files = useInlineRecordFiles(record, saveFiles)
  return <RecordAttachments {...files} />
}

export function ProjectFiles({ project }) {
  return <InlineRecordFiles record={project} />
}

function ImageThumb({ item, onOpen, onRemove, busy }) {
  const [src, setSrc] = useState(item.id ? '/api/attachments/' + item.id + '/preview' : null)
  useEffect(() => {
    if (item.id || !item.file) return
    const url = URL.createObjectURL(item.file)
    setSrc(url)
    return () => URL.revokeObjectURL(url)
  }, [item.id, item.file])
  const label = item.path.split('/').at(-1)
  return (
    <div className="note-thumb">
      <button
        type="button"
        className="note-thumb-open"
        title={'预览 ' + item.path}
        aria-label={'预览 ' + item.path}
        onClick={() => onOpen(item)}
      >
        {src ? <img src={src} alt={label} loading="lazy" /> : <Image size={20} />}
        <span className="truncate">{label}</span>
      </button>
      {onRemove && (
        <button
          type="button"
          className="note-thumb-remove"
          disabled={busy}
          aria-label={'移除 ' + item.path}
          onClick={() => onRemove([item])}
        >
          <X size={12} />
        </button>
      )}
    </div>
  )
}

export function NoteAttachments({ items = [], draft = null, busy = false }) {
  const [openItem, setOpenItem] = useState(null)
  const list = draft ? draft.items : items
  if (!list?.length && !draft?.error && !draft?.reading) return null
  const images = list.filter(
    (f) => previewKind(f.path) === 'image' && f.size > 0 && !needsPreviewConversion(f.path),
  )
  const others = list.filter((f) => !images.includes(f))
  return (
    <div className="note-attachments">
      {draft && <FileError draft={draft} />}
      {draft?.reading && (
        <div className="meta">
          <Busy /> 正在读取文件…
        </div>
      )}
      {images.length > 0 && (
        <div className="note-thumb-grid">
          {images.map((item) => (
            <ImageThumb
              key={item.id || item.path}
              item={item}
              onOpen={setOpenItem}
              onRemove={draft ? draft.remove : null}
              busy={busy}
            />
          ))}
        </div>
      )}
      {others.length > 0 && <FileList items={others} owner="进展记录" draft={draft} busy={busy} />}
      {openItem && <Preview item={openItem} onClose={() => setOpenItem(null)} />}
    </div>
  )
}
