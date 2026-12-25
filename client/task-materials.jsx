import React, { useRef, useState } from 'react'
import { ExternalLink, FolderOpen, Link2, X } from 'lucide-react'
import { AttachmentPicker, RecordFileList, useFileDrop, useInlineRecordFiles } from './attachments'

function hostnameOf(url) {
  try {
    return new URL(url).hostname
  } catch {
    return url
  }
}

export function TaskMaterials({ record, links, saveFiles, changeLink }) {
  const files = useInlineRecordFiles(record, saveFiles)
  const { draft, saving } = files
  const scope = useRef(null)
  const { drag } = useFileDrop(draft, saving, scope)
  const [adding, setAdding] = useState(false)
  const [link, setLink] = useState({ title: '', url: '', note: '' })
  const [pending, setPending] = useState(null)
  const count = draft.items.length + links.length

  async function saveLink(event) {
    event.preventDefault()
    if (!link.url.trim() || pending) return
    setPending('create')
    try {
      await changeLink({ op: 'create', ...link }, () => {
        setAdding(false)
        setLink({ title: '', url: '', note: '' })
      })
    } finally {
      setPending(null)
    }
  }

  async function removeLink(id) {
    if (pending) return
    setPending(id)
    try {
      await changeLink({ op: 'delete', id })
    } finally {
      setPending(null)
    }
  }

  return (
    <section
      ref={scope}
      className="task-section task-materials record-attachments task-attachments inline-files"
      data-lens=""
      data-file-target="record"
      aria-label="待办附件与链接"
    >
      <div className="line subhead">
        <h2>
          <FolderOpen size={19} />
          附件与链接
          <span className="count" title={draft.items.length + ' 个文件，' + links.length + ' 个链接'}>
            {count}
          </span>
        </h2>
        <div className="task-material-actions">
          <AttachmentPicker draft={draft} disabled={saving} />
          <button
            type="button"
            className="link add-record-file"
            aria-expanded={adding}
            disabled={pending === 'create'}
            onClick={() => setAdding(!adding)}
          >
            <Link2 size={15} />
            添加链接
          </button>
        </div>
      </div>
      {drag && <div className="file-drop">松开鼠标添加到待办</div>}
      {adding && (
        <form className="link-add-form" onSubmit={saveLink}>
          <div className="link-add-grid">
            <input
              autoFocus
              required
              value={link.url}
              maxLength={2048}
              placeholder="https://…"
              aria-label="链接地址"
              disabled={pending === 'create'}
              onChange={(e) => setLink({ ...link, url: e.target.value })}
            />
            <input
              value={link.title}
              maxLength={200}
              placeholder="链接名称（选填）"
              aria-label="链接名称"
              disabled={pending === 'create'}
              onChange={(e) => setLink({ ...link, title: e.target.value })}
            />
          </div>
          <div className="link-add-foot">
            <input
              value={link.note}
              maxLength={500}
              placeholder="备注（选填）"
              aria-label="链接备注"
              disabled={pending === 'create'}
              onChange={(e) => setLink({ ...link, note: e.target.value })}
            />
            <button
              type="button"
              className="outline small"
              disabled={pending === 'create'}
              onClick={() => setAdding(false)}
            >
              取消
            </button>
            <button type="submit" className="primary small" disabled={!!pending || !link.url.trim()}>
              保存链接
            </button>
          </div>
        </form>
      )}
      {!count && !adding && !draft.removed.length && !draft.error && (
        <p className="meta">可拖入文件或文件夹、粘贴图片，也可以添加网页链接。</p>
      )}
      <RecordFileList {...files}>
        {links.map((item) => (
          <div
            key={item.id}
            id={'task-part-' + item.id}
            tabIndex={-1}
            className="attachment-row task-ref-row"
          >
            <a
              href={item.url}
              target="_blank"
              rel="noopener noreferrer"
              title={item.url}
              className="attachment-open"
            >
              <span className="attachment-kind">
                <Link2 size={18} />
              </span>
              <span className="attachment-info">
                <span className="attachment-label">{item.title}</span>
                <small>
                  {hostnameOf(item.url)}
                  {item.note ? ' · ' + item.note : ''}
                </small>
              </span>
              <span className="attachment-action">
                <ExternalLink size={16} />
                打开
              </span>
            </a>
            <button
              type="button"
              className="icon remove-file"
              title="删除链接"
              aria-label={'删除链接 ' + item.title}
              disabled={!!pending}
              onClick={() => removeLink(item.id)}
            >
              <X size={15} />
            </button>
          </div>
        ))}
      </RecordFileList>
    </section>
  )
}
