import React, { useEffect, useState } from 'react'
import { multipart } from './attachment-draft.mjs'
import { fileSize } from '../shared/attachments.mjs'
import { Busy } from './common'
import { Modal } from './page-shell'

function PreviewContent({ item, type, mime, convert }) {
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
        if (item.file && !convert) {
          // Don't trust the supplied browser MIME type, especially for embedded documents.
          if (type === 'pdf' && (await item.file.slice(0, 5).text()) !== '%PDF-') {
            setError('文件内容与 PDF 格式不符。')
            return
          }
          blob = item.file.slice(0, item.file.size, mime)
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
  }, [item, type, mime, convert])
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

export default function Preview({ item, onClose, type, mime, convert, children }) {
  const office = /\.(docx|xlsx|pptx)$/i.test(item.path)
  return (
    <Modal title={office ? '文字预览' : '附件预览'} onClose={onClose} className="attachment-preview">
      <div className="preview-name">{item.path}</div>
      <div className={'preview-stage ' + (type || '')}>
        <PreviewContent item={item} type={type} mime={mime} convert={convert} />
      </div>
      <footer className="line">
        <small>
          {fileSize(item.size)} · {item.id ? '本机原件' : '本机预览'}
        </small>
        {item.id ? (
          children
        ) : (
          <button type="button" className="outline" onClick={onClose}>
            返回编辑
          </button>
        )}
      </footer>
    </Modal>
  )
}
