import React, { useRef, useState } from 'react'
import { Check, ChevronDown, FileSearch, ShieldCheck, Terminal, Wrench } from 'lucide-react'
import { agentModes, modeInfo } from '../shared/agent-modes.mjs'
import { useAnchoredPopover } from './anchored-popover'
import { api, Busy, useStack } from './common'

const icons = { readonly: ShieldCheck, work: Wrench, native: Terminal }
const toolState = {
  done: '已完成',
  pending: '待确认',
  running: '执行中',
  rejected: '已拒绝',
  expired: '已过期',
  cancelled: '已停止',
  failed: '未完成',
  interrupted: '已中断',
}

export default function AgentModePicker({ thread = null, home = false }) {
  const { data, createThread, refresh, toast, sending, setDraft, attachments, resetThreadSession } = useStack()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const anchor = useRef(null)
  const popup = useRef(null)
  const current = modeInfo(thread?.agentMode)
  const Icon = icons[current.id]
  function dismiss(focus = true) {
    setOpen(false)
    if (focus) anchor.current?.focus({ preventScroll: true })
  }
  useAnchoredPopover({ open, anchor, popup, dismiss, initialFocus: '[aria-checked=true]', sheet: true })

  async function choose(mode) {
    dismiss()
    if (mode === current.id || busy || sending || thread?.nativeActive) return
    setBusy(true)
    try {
      if (!thread) await createThread(undefined, mode, true)
      else {
        await api('threads/' + thread.id, {
          op: 'setAgentMode',
          agentMode: mode,
          previousEpoch: thread.agentEpoch,
        })
        await refresh()
        toast('已切换到' + modeInfo(mode).label + '，开启新上下文')
      }
    } catch (error) {
      toast(error.message)
      await refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className={'agent-mode-button ' + current.id}
        aria-label={'选择助手模式，当前为' + current.label}
        title={thread?.nativeActive ? '结束原生会话后可切换模式' : '选择助手模式 · ' + current.label}
        aria-expanded={open}
        aria-haspopup="dialog"
        disabled={busy || sending || thread?.nativeActive || attachments.reading}
        onClick={() => setOpen((value) => !value)}
      >
        {busy ? <Busy /> : <Icon size={15} />}
        {!home && (
          <>
            <span>{current.label}</span>
            <ChevronDown size={12} />
          </>
        )}
      </button>
      {open && (
        <div ref={popup} className="agent-mode-menu" popover="manual" role="dialog" aria-label="助手模式">
          <strong>助手模式</strong>
          <div role="radiogroup" aria-label="对话权限">
            {agentModes.map((mode) => {
              const Mark = icons[mode.id]
              return (
                <button
                  type="button"
                  role="radio"
                  key={mode.id}
                  aria-checked={current.id === mode.id}
                  onClick={() => choose(mode.id)}
                >
                  <Mark size={18} />
                  <span>
                    <b>{mode.label}</b>
                    <small>{mode.description}</small>
                  </span>
                  {current.id === mode.id && <Check size={17} />}
                </button>
              )
            })}
          </div>
          <div className="agent-mode-hint">
            {thread ? '切换后保留聊天记录，开启新上下文。' : '选择工作或原生模式将新建一段对话。'}
            {data.approvalSettings?.enabled?.length
              ? '已授权的文字对话操作将自动执行，可在对话顶部调整审批设置。'
              : 'Soul Stack 业务提案单独审批。'}
          </div>
          {current.id === 'work' && thread && (
            <button
              type="button"
              className="agent-local-search"
              onClick={() => {
                dismiss()
                resetThreadSession(thread.id)
              }}
            >
              重置工作上下文
            </button>
          )}
          {current.id !== 'native' && !attachments.items.length && (
            <button
              type="button"
              className="agent-local-search"
              onClick={() => {
                dismiss(false)
                setDraft((text) => '/搜索 ' + text.replace(/^\/搜索\s*/, ''))
                requestAnimationFrame(() => document.querySelector('.composer textarea')?.focus())
              }}
            >
              <FileSearch size={15} /> 搜索挂载资料 <small>/搜索 关键词</small>
            </button>
          )}
        </div>
      )}
    </>
  )
}

export function AgentSteps({ steps = [], live = false }) {
  if (!steps.length) return null
  return (
    <div className="agent-steps">
      {steps.map((step, i) => {
        const status = !live && ['pending', 'running'].includes(step.status) ? 'interrupted' : step.status
        return (
          <div className={'agent-step ' + status} key={i} title={step.error || ''}>
            <span>
              {step.delegated ? '子助手 · ' : ''}
              {step.label}
            </span>
            <b>{step.automatic && '自动批准 · '}{toolState[status]}</b>
          </div>
        )
      })}
    </div>
  )
}
