import React, { useId, useRef, useLayoutEffect, useState } from 'react'
import { ArrowUp, Command, FileSearch, PhoneCall, Search, Terminal, Wrench, Zap } from 'lucide-react'
import { useStack, go, Busy } from './common'
import { useAnchoredPopover } from './anchored-popover'
import { useNoteMention } from './note-mention'
import { SaveDraftNote } from './note-diary'
import { ChatStarters } from './chat-start'
import { ChatNotePicker } from './chat-note-picker'
import { ModelButton } from './models'
import { WorkspaceButton } from './workspaces'
import { AttachmentPicker, DraftAttachments, useFileDrop } from './attachments'
import { providerInfo } from '../shared/providers.mjs'

const ModePicker = React.lazy(() => import('./agent-modes'))

const sharedCommands = [
  { key: '/搜索', label: '/搜索', description: '搜索挂载资料中的文件名和正文', insert: '/搜索 ' , icon: Search },
  { key: '/读取', label: '/读取', description: '读取挂载资料中的指定文件', insert: '/读取 ', icon: FileSearch },
  { key: '/问资料', label: '/问资料', description: '让助手查阅挂载资料后回答', insert: '/问资料 ', icon: FileSearch },
  { key: '/问笔记', label: '/问笔记', description: '查询已授权的笔记库', insert: '/问笔记 ', icon: Search },
  { key: '/search', label: '/search', description: '搜索挂载资料中的文件名和正文', insert: '/search ', icon: Search },
  { key: '/read', label: '/read', description: '读取挂载资料中的指定文件', insert: '/read ', icon: FileSearch },
]

const nativeCommands = [
  { key: '/review', label: '/review', description: '审查当前工作区的未提交改动', action: 'review', icon: Wrench },
  { key: '/compact', label: '/compact', description: '压缩当前 Codex 上下文', action: 'compact', icon: Zap },
  { key: '/plan', label: '/plan', description: '切换计划模式', action: 'plan', icon: Command },
  { key: '/fast', label: '/fast', description: '切换快速响应模式', action: 'fast', icon: Zap },
  { key: '/history', label: '/history', description: '打开当前目录的 Codex 历史', action: 'history', icon: Search },
  { key: '/clear', label: '/clear', description: '重置上下文并开启新的会话', action: 'reset', icon: Command },
]

const shellCommand = {
  key: '$',
  label: '$ command',
  description: '执行明确输入的本机 shell 命令',
  insert: '$ ',
  icon: Terminal,
}

function commandOptions(value, nativeMode) {
  // Commands operate on the entire prompt. Never discard prose which happens
  // to end in "/clear", or complete a second time after inserting a space.
  const match = value.match(/^\s*(\/[^\s/]*|\$)$/u)
  if (!match) return []
  if (match[1] === '$') return nativeMode ? [shellCommand] : []
  const query = match[1].toLowerCase()
  const source = nativeMode ? [...nativeCommands, ...sharedCommands] : sharedCommands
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

export function Composer({ home = false, threadId = null, recordsOnly = false, starting = false, working = false, nativeMode = false, nativeDirId = null, nativeOptions = null, nativeCommandActions = null, hideStarters = false }) {
  const { data, override, draft, setDraft, send, sendNative, sending, attachments, outgoingTurn } = useStack()
  const activeProvider = providerInfo((override || data.defaults)?.provider)
  const { drag, paste } = useFileDrop(undefined, undefined, undefined, false, nativeMode)
  const filesInTranscript = !home && outgoingTurn?.attachments === attachments.items
  const [savingNote, setSavingNote] = useState(false)
  const ready = !!(draft.trim() || attachments.items.length) && (!sending || nativeMode) &&
    !attachments.reading && !savingNote && !(nativeMode && draft.trim() === '$')
  const input = useRef(null)
  const mention = useNoteMention(input, draft, setDraft, !!attachments.items.length || sending)
  const [preview, setPreview] = useState('')
  const lastStarter = useRef(null)
  const origin = useRef(null)
  const form = useRef(null)
  const [commandIndex, setCommandIndex] = useState(0)
  const [commandOpen, setCommandOpen] = useState(false)
  const withFiles = attachments.items.length > 0 && !filesInTranscript
  const menu = useRef(null)
  const menuId = useId()
  const commands = commandOptions(draft, nativeMode)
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
    setDraft(next)
    field.focus({ preventScroll: true })
    requestAnimationFrame(() => {
      if (input.current === field && field.value === next) {
        field.setSelectionRange(before.length, before.length)
        if (before === next) field.scrollTop = field.scrollHeight
      }
    })
  }

  function chooseCommand(command) {
    const field = input.current
    if (!field || !command) return
    if (command.action && nativeCommandActions?.[command.action]) {
      setCommandOpen(false)
      setDraft('')
      nativeCommandActions[command.action]()
      field.focus({ preventScroll: true })
      return
    }
    setDraft(command.insert)
    setCommandOpen(false)
    field.focus({ preventScroll: true })
    requestAnimationFrame(() => {
      if (input.current === field && field.value === command.insert)
        field.setSelectionRange(command.insert.length, command.insert.length)
    })
  }
  function submit(e) {
    e.preventDefault()
    if (!ready) return
    const action = commands.find((command) => command.action && command.key === draft.trim().toLowerCase())
    if (showCommands && action) return chooseCommand(action)
    if (starting) origin.current = form.current.getBoundingClientRect()
    const shell = nativeMode && /^\s*\$\s+\S/u.test(draft) ? { operation: 'shell', plan: false } : {}
    if (nativeMode) sendNative(draft, threadId, { dirId: nativeDirId, ...(nativeOptions || {}), ...shell })
    else send(draft, null, null, home ? null : threadId, recordsOnly)
  }
  useLayoutEffect(() => {
    const field = input.current
    function size() {
      field.style.height = 'auto'
      field.style.height = Math.max(24, Math.min(180, field.scrollHeight)) + 'px'
    }
    size()
    if (!starting) return
    const observer = new ResizeObserver(size)
    observer.observe(form.current)
    return () => observer.disconnect()
  }, [draft, starting])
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
            <SaveDraftNote ready={ready} busy={savingNote} onBusy={setSavingNote} />
            <WorkspaceButton thread={null} />
            <AgentModePicker home />
          </>
        )}
        <ModelButton />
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
          title={'发送给 ' + activeProvider.shortLabel}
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

