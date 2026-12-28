import React, { useState } from 'react'
import { strToU8, zipSync } from 'fflate'
import { Busy, useStack } from './common'
import { EditorForm, Modal } from './page-shell'
import { meetingDocument, meetingText, subtitles } from '../shared/meeting-reading.mjs'

const formats = {
  md: 'Markdown',
  txt: '纯文本',
  docx: 'Word 文档',
  pdf: '打印 / 保存为 PDF',
  srt: 'SRT 字幕',
  vtt: 'WebVTT 字幕',
}
const xml = (s) =>
  String(s)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')

export function wordArchive(rows) {
  const paragraphs = rows
    .map(({ text, level }) =>
      text
        .split('\n')
        .map(
          (line) =>
            '<w:p><w:pPr><w:spacing w:before="' +
            (level ? 200 : 40) +
            '" w:after="120"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:eastAsia="PingFang SC"/>' +
            (level ? '<w:b/>' : '') +
            '<w:sz w:val="' +
            (level === 1 ? 40 : level === 2 ? 30 : 22) +
            '"/></w:rPr><w:t xml:space="preserve">' +
            xml(line) +
            '</w:t></w:r></w:p>',
        )
        .join(''),
    )
    .join('')
  return zipSync({
    '[Content_Types].xml': strToU8(
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    ),
    '_rels/.rels': strToU8(
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    ),
    'word/document.xml': strToU8(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
        paragraphs +
        '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:body></w:document>',
    ),
  })
}
export function ExportDialog({ detail, onClose, initialMode }) {
  const { toast } = useStack()
  const [format, setFormat] = useState('md')
  const [scope, setScope] = useState('all')
  const [mode, setMode] = useState(initialMode)
  const [speakers, setSpeakers] = useState(true)
  const [stamps, setStamps] = useState(true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const isSub = ['srt', 'vtt'].includes(format)
  const empty = (isSub || scope === 'transcript') && !detail.segments.length
  function output() {
    return meetingDocument(detail, { scope, mode, speakers, stamps })
  }
  async function save(copy) {
    if (busy) return
    setBusy(true)
    try {
      const rows = output()
      const text = isSub
        ? subtitles(detail.segments, { speakers, mode, vtt: format === 'vtt' })
        : meetingText(rows, format === 'md' || format === 'pdf')
      if (copy) {
        await navigator.clipboard.writeText(text)
        toast('已复制到剪贴板')
      } else if (format === 'pdf') {
        const [{ printNote }] = await Promise.all([
          import('./note-writing-export.mjs'),
          import('./note-writing.css'),
        ])
        await printNote(text)
      } else {
        const type =
          format === 'docx'
            ? 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
            : 'text/plain;charset=utf-8'
        const url = URL.createObjectURL(new Blob([format === 'docx' ? wordArchive(rows) : text], { type }))
        const a = document.createElement('a')
        a.href = url
        a.download = detail.meeting.title.replace(/[/\\:*?"<>|]/g, '_').slice(0, 80) + '.' + format
        document.body.appendChild(a)
        a.click()
        a.remove()
        setTimeout(() => URL.revokeObjectURL(url), 60000)
      }
      onClose()
    } catch (error) {
      setError(error.message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal title="导出会议" onClose={onClose}>
      <EditorForm
        className="form"
        onSubmit={(e) => {
          e.preventDefault()
          save(false)
        }}
        error={error}
        actions={
          <>
            <button type="button" className="outline" onClick={onClose}>
              取消
            </button>
            <button type="button" className="outline" disabled={busy || empty} onClick={() => save(true)}>
              复制文本
            </button>
            <button type="submit" className="primary" disabled={busy || empty}>
              {busy && <Busy />}
              {format === 'pdf' ? '打开打印面板' : '下载文件'}
            </button>
          </>
        }
      >
        <label>
          文件格式
          <select value={format} onChange={(e) => setFormat(e.target.value)}>
            {Object.entries(formats).map(([key, name]) => (
              <option value={key} key={key}>
                {name}
              </option>
            ))}
          </select>
        </label>
        {!isSub && (
          <label>
            导出内容
            <select value={scope} onChange={(e) => setScope(e.target.value)}>
              <option value="all">纪要、标记与逐字稿</option>
              <option value="summary" disabled={!detail.meeting.summary && !detail.meeting.markers?.length}>
                纪要与标记
              </option>
              <option value="transcript">仅逐字稿</option>
            </select>
          </label>
        )}
        {(isSub || scope !== 'summary') && (
          <>
            <label>
              文字版本
              <select value={mode} onChange={(e) => setMode(e.target.value)}>
                <option value="edited">校对稿</option>
                <option value="original">识别原稿</option>
                <option value="clean">精简语气词</option>
              </select>
            </label>
            <label className="meeting-toggle">
              <input type="checkbox" checked={speakers} onChange={(e) => setSpeakers(e.target.checked)} />
              标明说话人
            </label>
          </>
        )}
        {!isSub && (
          <label className="meeting-toggle">
            <input type="checkbox" checked={stamps} onChange={(e) => setStamps(e.target.checked)} />
            保留时间戳
          </label>
        )}
        <div className="meta">
          {empty ? '暂无可导出的发言。' : '导出整场会议内容，不包含原音和人脉联系方式。'}
        </div>
      </EditorForm>
    </Modal>
  )
}
