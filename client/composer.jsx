import './agent-modes.css'
import React, { useId, useRef, useLayoutEffect, useState } from 'react'
import { ArrowUp, FileSearch, PhoneCall, Search } from 'lucide-react'
import { useDraft, useStack, go, Busy } from './common'
import { useAnchoredPopover } from './anchored-popover'
import { useNoteMention } from './note-mention'
import { SaveDraftNote } from './note-diary'
import { MessageRecovery } from './message-recovery'
import { ChatStarters } from './chat-start'
import { ChatNotePicker } from './chat-note-picker'
import { ModelButton } from './model-button'
import { WorkspaceButton } from './workspace-button'
import { AttachmentPicker, DraftAttachments, useFileDrop } from './attachments'
import { providerInfo } from '../shared/providers.mjs'
import { isLocalDayRequest } from '../shared/day-agenda.mjs'

const ModePicker = React.lazy(() => import('./agent-modes'))

const fitsContent = globalThis.CSS?.supports?.('field-sizing', 'content')

// Older WebViews need an explicit height. Let rows="1" size the empty
// field so a rounded placeholder measurement can't add an extra pixel.
function fitDraft(field) {
  field.style.height = ''
  if (field.value) field.style.height = Math.min(180, field.scrollHeight) + 'px'
}

const sharedCommands = [
  { key: '/搜索', label: '/搜索', description: '搜索挂载资料中的文件名和正文', insert: '/搜索 ' , icon: Search },
  { key: '/读取', label: '/读取', description: '读取挂载资料中的指定文件', insert: '/读取 ', icon: FileSearch },
  { key: '/问资料', label: '/问资料', description: '让助手查阅挂载资料后回答', insert: '/问资料 ', icon: FileSearch },
  { key: '/问笔记', label: '/问笔记', description: '查询已授权的笔记库', insert: '/问笔记 ', icon: Search },
  { key: '/search', label: '/search', description: '搜索挂载资料中的文件名和正文', insert: '/search ', icon: Search },
  { key: '/read', label: '/read', description: '读取挂载资料中的指定文件', insert: '/read ', icon: FileSearch },
]

function commandOptions(value, native) {
  // Commands operate on the entire prompt. Never discard prose which happens
  // to end in "/clear", or complete a second time after inserting a space.
  const match = value.match(/^\s*(\/[^\s/]*|\$)$/u)
  if (!match) return []
  if (match[1] === '$') return native ? [native.shellCommand] : []
  const query = match[1].toLowerCase()
  const source = native ? [...native.commands, ...sharedCommands] : sharedCommands
  return source.filter((item) => item.key.toLowerCase().startsWith(query))
}

export function AgentModePicker(props) {
  return (
    <React.Suspense
      fallback={
        <span className="agent-mode-button" aria-hidden="true">
          <Busy />
        </span>
      }
    >
      <ModePicker {...props} />
    </React.Suspense>
  )
}

export function Composer({ home = false, threadId = null, recordsOnly = false, starting = false, working = false, native = null, hideStarters = false }) {
  const nativeMode = !!native
  const { data, override, drafts, draftKey, setDraft, send, sending, attachments, outgoingTurn } = useStack()
  const { text: draft, saving: savingNote, unconfirmed } = useDraft(drafts, draftKey)
  const localPlan = !nativeMode && !working && isLocalDayRequest({ text: draft, attachments: attachments.items })
  const activeProvider = providerInfo((override || data.defaults)?.provider)
  const { drag, paste } = useFileDrop(undefined, undefined, undefined, false, nativeMode)
  const filesInTranscript = !home && outgoingTurn?.attachments === attachments.items
  const ready = !!(draft.trim() || attachments.items.length) && (!sending || nativeMode) &&
    !attachments.reading && !savingNote && !(nativeMode && draft.trim() === '$')
  const input = useRef(null)
  const caret = useRef(null)
  const mention = useNoteMention(input, draft, insertAt, !!attachments.items.length || sending)
  const [preview, setPreview] = useState('')
  const lastStarter = useRef(null)
  const origin = useRef(null)
  const form = useRef(null)
  const [commandIndex, setCommandIndex] = useState(0)
  const [commandOpen, setCommandOpen] = useState(false)
  const withFiles = attachments.items.length > 0 && !filesInTranscript
  const menu = useRef(null)
  const menuId = useId()
  const commands = commandOptions(draft, native)
  const showCommands = commandOpen && commands.length > 0
  useAnchoredPopover({
    open: showCommands,
    anchor: form,
    popup: menu,
    dismiss: () => setCommandOpen(false),
    suggestions: true,
  })
  useLayoutEffect(() => {
    setCommandIndex(0)
    setCommandOpen(commands.length > 0 && input.current === document.activeElement)
  }, [draft, commands.length, nativeMode])
  useLayoutEffect(() => {
    if (!showCommands) return
    const selected = menu.current?.children[commandIndex]
    selected?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [showCommands, commandIndex, commands.length])

  // Apply the caret in the same commit as the controlled value. A queued
  // animation frame could otherwise undo a selection or paste made meanwhile.
  function placeCaret(offset) {
    const field = input.current
    field.focus({ preventScroll: true })
    field.setSelectionRange(offset, offset)
    if (offset === field.value.length) field.scrollTop = field.scrollHeight
  }
  function insertAt(text, offset) {
    if (text === draft) return placeCaret(offset)
    caret.current = { key: draftKey, text, offset }
    setDraft(text)
  }
  useLayoutEffect(() => {
    const target = caret.current
    caret.current = null
    if (target && target.key === draftKey && target.text === draft) placeCaret(target.offset)
  }, [draftKey, draft])

  function insert(text, starter = false) {
    const field = input.current
    const replace = starter && (!draft.trim() || lastStarter.current === draft)
    const start = replace ? 0 : starter ? draft.length : field.selectionStart
    const end = replace ? draft.length : starter ? draft.length : field.selectionEnd
    const prefix = draft.slice(0, start)
    const before = prefix + (starter && prefix && !prefix.endsWith('\n') ? '\n' : '') + text
    const next = before + draft.slice(end)
    lastStarter.current = replace ? text : null
    setPreview('')
    insertAt(next, before.length)
  }

  function chooseCommand(command) {
    const field = input.current
    if (!field || !command) return
    if (command.action && native?.actions[command.action]) {
      setCommandOpen(false)
      setDraft('')
      native.actions[command.action]()
      field.focus({ preventScroll: true })
      return
    }
    setCommandOpen(false)
    insertAt(command.insert, command.insert.length)
  }
  function submit(e) {
    e.preventDefault()
    if (!ready) return
    const action = commands.find((command) => command.action && command.key === draft.trim().toLowerCase())
    if (showCommands && action) return chooseCommand(action)
    if (starting) origin.current = form.current.getBoundingClientRect()
    if (native) native.submit(draft)
    else send(draft, null, null, home ? null : threadId, recordsOnly)
  }
  useLayoutEffect(() => {
    if (!fitsContent) fitDraft(input.current)
  }, [draft, starting])
  useLayoutEffect(() => {
    if (fitsContent) return
    const field = input.current
    let width
    const observer = new ResizeObserver(([entry]) => {
      if (width === entry.contentRect.width) return
      width = entry.contentRect.width
      fitDraft(field)
    })
    observer.observe(field)
    return () => observer.disconnect()
  }, [])
  useLayoutEffect(() => {
    const rect = origin.current
    origin.current = null
    if (!rect || starting || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const target = form.current
    const dy = rect.bottom - target.getBoundingClientRect().bottom
    target.animate([{translate:'0 '+dy+'px',opacity:.7}, {translate:'0 0',opacity:1}], {
      duration: 370, easing:'cubic-bezier(.23,1,.32,1)',
    })
  }, [starting])
  return (
    <>
    <form
      ref={form}
      className={'composer ' + (home ? 'home-compose lens' : '')}
      data-lens={home ? '' : undefined}
      onSubmit={submit}
      onClick={(e) => {
        if (starting && (e.target === e.currentTarget || e.target.classList.contains('composer-line')))
          input.current.focus()
      }}
      onMouseDown={(event) => {
        // When the field is expanded, keep each button under the pointer
        // until click. A blur on mousedown would start collapsing the form.
        if (
          document.activeElement === input.current &&
          ((home && event.target.closest('button')) || (showCommands && event.target.closest('.send')))
        )
          event.preventDefault()
      }}
    >
      {showCommands && (
        <div ref={menu} id={menuId} popover="manual" className="composer-command-menu" role="listbox" aria-label="Codex 命令">
          {commands.map((command, index) => {
            const Icon = command.icon
            return (
              <button
                type="button"
                role="option"
                tabIndex={-1}
                id={menuId + '-' + index}
                aria-selected={index === commandIndex}
                key={command.key}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => chooseCommand(command)}
              >
                <Icon size={15} />
                <span><b>{command.label}</b><small>{command.description}</small></span>
              </button>
            )
          })}
        </div>
      )}
      {unconfirmed && (
        <MessageRecovery
          key={draftKey}
          messages={unconfirmed}
          canRestore={!draft && !savingNote && !outgoingTurn}
          input={input}
        />
      )}
      {mention.picker}
      {!filesInTranscript && <DraftAttachments />}
      {drag && <div className="file-drop">松开鼠标添加文件或文件夹</div>}
      <div className="composer-line">
        {!starting && <AttachmentPicker allowWhileSending={nativeMode} />}
        <textarea
          rows="1"
          ref={input}
          {...mention.attrs}
          {...(showCommands ? {
            'aria-controls': menuId,
            'aria-autocomplete': 'list',
            'aria-activedescendant': menuId + '-' + commandIndex,
          } : {})}
          onFocus={(event) => {
            mention.attrs.onFocus?.(event)
            if (commands.length) setCommandOpen(true)
          }}
          onBlur={(event) => {
            mention.attrs.onBlur?.(event)
            if (!menu.current?.contains(event.relatedTarget)) setCommandOpen(false)
          }}
          aria-label="对话输入"
          value={draft}
          placeholder={
            attachments.items.length && !filesInTranscript
              ? '想让我怎么处理这些附件？'
              : home
                ? '说点什么，或记下一件事…'
                : starting
                  ? preview || (working ? '描述任务，或添加需要处理的文件…' : '说说你的想法，或交给我一件事…')
                  : '输入消息，按 Enter 发送…'
          }
          onPaste={paste}
          onChange={(e) => {
            lastStarter.current = null
            setPreview('')
            setDraft(e.target.value)
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229 || mention.handle(e)) return
            if (showCommands) {
              if (e.key === 'ArrowDown') {
                e.preventDefault()
                setCommandIndex((index) => (index + 1) % commands.length)
                return
              }
              if (e.key === 'ArrowUp') {
                e.preventDefault()
                setCommandIndex((index) => (index - 1 + commands.length) % commands.length)
                return
              }
              if (e.key === 'Escape') {
                e.preventDefault()
                setCommandOpen(false)
                return
              }
              if ((e.key === 'Enter' || e.key === 'Tab') && !e.shiftKey) {
                e.preventDefault()
                chooseCommand(commands[commandIndex] || commands[0])
                return
              }
            }
            if (e.key === 'Enter' && !e.shiftKey) submit(e)
          }}
        />
        {starting && (
          <>
            <AttachmentPicker />
            {!withFiles && !working && <ChatNotePicker onPick={insert} />}
          </>
        )}
        {home && (
          <>
            <SaveDraftNote ready={ready} busy={savingNote} />
            <WorkspaceButton thread={null} />
            <AgentModePicker home />
          </>
        )}
        {localPlan ? (
          <span className="model-trigger local-plan" role="status" title="仅根据本机待办和日历计算，不调用模型或修改日程">
            <span className="truncate">本机计算</span>
          </span>
        ) : (
          <ModelButton />
        )}
        <button
          type="button"
          className="composer-voice-btn"
          title="实时语音对话"
          aria-label="进入实时语音对话"
          onClick={() => go(threadId && !home ? 'voice/' + threadId : 'voice')}
        >
          <PhoneCall size={17} />
        </button>
        <button
          className="send"
          disabled={!ready}
          title={localPlan ? '在本机核对日程和空档' : '发送给 ' + activeProvider.shortLabel}
          aria-label="发送"
        >
          {sending ? <Busy /> : <ArrowUp size={20} />}
        </button>
      </div>
    </form>
    {starting && !withFiles && !hideStarters && (
      <ChatStarters key={String(working)} working={working} onPreview={setPreview} onPick={text => insert(text, true)} />
    )}
    </>
  )
}

