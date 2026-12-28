import React, { useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AlertCircle } from 'lucide-react'
import { useStack } from './common'
import './message-recovery.css'

// Remain available even when the network outage also prevents lazy imports.
export function MessageRecovery({ messages, canRestore, input }) {
  const { drafts, draftKey } = useStack()
  const panel = useRef(null)
  const body = useRef(null)
  const [selection, select] = useState(null)
  const [feedback, setFeedback] = useState('')
  const text = messages.includes(selection) ? selection : messages[0]
  const help = React.useId()
  function close() {
    panel.current?.close()
    input.current?.focus()
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(text)
      setFeedback('已复制文字。')
    } catch {
      body.current?.focus()
      body.current?.select()
      setFeedback('请手动复制选中的文字。')
    }
  }
  return (
    <>
      <button
        type="button"
        className="outline recovery-button"
        aria-haspopup="dialog"
        onClick={() => {
          setFeedback('')
          panel.current.showModal()
        }}
      >
        <AlertCircle size={15} aria-hidden />
        核对未确认的消息（{messages.length}）
      </button>
      {createPortal(
        <dialog
          className="message-recovery"
          ref={panel}
          aria-label="消息是否送达？"
          aria-describedby={help}
          onKeyDown={(event) => {
            if (event.key === 'Escape') event.stopPropagation()
          }}
        >
          <h2>消息是否送达？</h2>
          <p id={help}>请先查看对话记录，避免重复发送。原文仅保留在当前窗口。</p>
          {messages.length > 1 && (
            <select
              aria-label="选择待核对的消息"
              value={messages.indexOf(text)}
              onChange={(event) => {
                select(messages[event.target.selectedIndex])
                setFeedback('')
              }}
            >
              {messages.map((message, index) => (
                <option key={index} value={index}>
                  {index + 1} · {message.slice(0, 36)}
                </option>
              ))}
            </select>
          )}
          <textarea readOnly ref={body} aria-label="原消息文字" value={text} />
          <p role="status">{feedback || (!canRestore && '请先处理输入框中的草稿，再填回原文。')}</p>
          <div className="recovery-actions">
            <button
              type="button"
              className="link danger"
              onClick={() => {
                if (!window.confirm('从本窗口移除这条原文？对话记录不会改变。')) return
                close()
                drafts.dismiss(draftKey, text)
              }}
            >
              移除原文
            </button>
            <button type="button" className="outline" onClick={close}>
              关闭
            </button>
            <button type="button" className="outline" onClick={copy}>
              复制文字
            </button>
            <button
              type="button"
              className="primary"
              disabled={!canRestore}
              onClick={() => {
                if (drafts.restore(draftKey, text)) close()
              }}
            >
              填回输入框
            </button>
          </div>
        </dialog>,
        document.body,
      )}
    </>
  )
}
