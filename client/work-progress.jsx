import React, { useEffect, useRef, useState } from 'react'
import { CircleStop, ShieldCheck } from 'lucide-react'
import { api, Busy, useStack } from './common'
import { AgentSteps } from './agent-modes'

const identity = (thread) => ({ threadId: thread.id, agentEpoch: thread.agentEpoch })

function OperationPreview({ item }) {
  return (
    <>
      <div className="work-approval-heading">
        <ShieldCheck size={18} /> 本次工具确认
      </div>
      <strong>{item.label}</strong>
      <div className="agent-rationale">{item.summary}</div>
      {item.path && <code>{item.path}</code>}
      {item.tool === 'write' && (
        <div className="work-file-comparison">
          {item.before !== null && (
            <div>
              <b>当前内容</b>
              <pre>{item.before || '（空文件）'}</pre>
            </div>
          )}
          <div>
            <b>{item.before === null ? '新文件内容' : '替换后全文'}</b>
            <pre>{item.after || '（空文件）'}</pre>
          </div>
        </div>
      )}
      {item.tool === 'command' && (
        <>
          <code>{item.cwd}</code>
          <pre>{item.argv.map((arg) => JSON.stringify(arg)).join(' ')}</pre>
          <small>按上方参数执行。此命令可在工作目录内改写或删除文件，输出将交给模型。</small>
        </>
      )}
      {item.tool === 'mcp' && (
        <>
          <code>
            {item.transport} · {item.destination}
          </code>
          <pre>{JSON.stringify(item.arguments, null, 2)}</pre>
          <small>参数将交给外部服务，结果会交给模型。服务使用自身权限，可能更改外部数据。</small>
        </>
      )}
      {item.tool === 'skill' && (
        <details>
          <summary>查看将发给模型的技能说明</summary>
          <pre>{item.instructions}</pre>
        </details>
      )}
      {item.tool === 'delegate' && (
        <>
          <pre>{item.task}</pre>
          <small>同一模型将单独调用，只能检索和阅读已挂载的资料。</small>
        </>
      )}
    </>
  )
}

export default function WorkProgress({ thread, inquiry }) {
  const { toast, refresh } = useStack()
  const [live, setLive] = useState(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const approval = useRef(null)
  const latest = useRef(0)
  useEffect(() => {
    const controller = new AbortController()
    let timer
    async function poll() {
      const id = ++latest.current
      try {
        const result = await api('agent/status', identity(thread), { signal: controller.signal })
        if (controller.signal.aborted || id !== latest.current) return
        setLive(result)
        setError('')
      } catch (e) {
        if (!controller.signal.aborted) setError(e.message || '正在重新连接…')
      } finally {
        if (!controller.signal.aborted) timer = setTimeout(poll, 650)
      }
    }
    poll()
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [thread.id, thread.agentEpoch])
  const pending = live?.pending
  useEffect(() => {
    if (!pending) return
    const frame = requestAnimationFrame(() =>
      approval.current?.scrollIntoView({ block: 'end', behavior: 'instant' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [pending?.id])
  async function act(decision) {
    if (busy || !live?.turnId) return
    setBusy(true)
    ++latest.current
    try {
      const body = { ...identity(thread), turnId: live.turnId }
      if (decision === 'cancel') await api('agent/cancel', body)
      else await api('agent/decision', { ...body, decision, requestId: pending.id })
      setLive(null)
    } catch (e) {
      toast(e.message)
      await refresh()
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="work-live">
      <AgentSteps steps={live?.steps} live />
      {error && <small role="alert">{error}</small>}
      {pending ? (
        <section ref={approval} className="work-approval" aria-label="本次工具确认" key={pending.id}>
          <OperationPreview item={pending} />
          <div className="work-approval-actions">
            <small>
              仅限本次 · {new Date(pending.expires).toLocaleTimeString('zh-CN', { hour12: false })} 到期
            </small>
            <button type="button" className="outline" disabled={busy} onClick={() => act('reject')}>
              拒绝
            </button>
            <button type="button" className="primary" disabled={busy} onClick={() => act('approve')}>
              允许这一次
            </button>
          </div>
        </section>
      ) : (
        <div className="meta work-waiting" role="status">
          <Busy /> {inquiry ? '正在查阅资料…' : '工作助手正在处理…'}
          {live?.turnId && (
            <button type="button" className="link" disabled={busy} onClick={() => act('cancel')}>
              <CircleStop size={14} /> 停止
            </button>
          )}
        </div>
      )}
    </div>
  )
}
