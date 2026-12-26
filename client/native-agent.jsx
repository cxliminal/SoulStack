import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Marked } from 'marked'
import {
  Bot, ChevronDown, CircleStop, FileCode2, FolderOpen, GitBranch, History,
  GitCommitHorizontal, GitPullRequest, ListChecks, LoaderCircle, MessageSquare, MoreHorizontal,
  Play, RotateCcw, ShieldCheck, Sparkles, SquareTerminal, TriangleAlert,
  Upload, Wrench, X, RefreshCw,
} from 'lucide-react'
import { api, Busy, go, useStack } from './common'
import { Composer } from './composer'
import { effectiveThreadWorkspaces } from './workspaces'
import { ChatIntro } from './chat-start'
import { TurnModel, TurnProgress } from './models'
import { useTranscriptScroll } from './transcript-scroll'
import { SentAttachments } from './attachments'
import './native-agent.css'

const nativeMarkdown = new Marked({ gfm: true, breaks: true })
function markdownHtml(value) {
  const source = String(value || '').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  return String(nativeMarkdown.parse(source))
    .replace(/(<a\b[^>]*\bhref=["'])(?!https?:\/\/|mailto:)[^"']*(["'])/gi, '$1#$2')
    .replace(/<img\b[^>]*>/gi, '')
}

function NativeMarkdown({ children }) {
  return <div className="native-markdown" dangerouslySetInnerHTML={{ __html: markdownHtml(children) }} />
}

const stateNames = {
  running: '执行中',
  done: '已完成',
  failed: '未完成',
  declined: '已拒绝',
  cancelled: '已停止',
}

function NativeAsset({ item, thread, turnId }) {
  const [src, setSrc] = useState('')
  useEffect(() => {
    let url
    const controller = new AbortController()
    fetch('/api/agent/native/asset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
      body: JSON.stringify({ id: item.asset, threadId: thread.id, turnId, agentEpoch: thread.agentEpoch }),
      signal: controller.signal,
    }).then((response) => response.ok ? response.blob() : null).then((blob) => {
      if (!blob || controller.signal.aborted) return
      url = URL.createObjectURL(blob)
      setSrc(url)
    }).catch(() => {})
    return () => { controller.abort(); if (url) URL.revokeObjectURL(url) }
  }, [item.asset, thread.id, thread.agentEpoch, turnId])
  return <>{src && <img src={src} alt={item.title || '生成的图片'} />}</>
}

function NativeItem({ item, thread, turnId, expanded, setExpanded }) {
  const open = expanded.has(item.id)
  const toggle = () => setExpanded((all) => {
    const next = new Set(all)
    if (next.has(item.id)) next.delete(item.id)
    else next.add(item.id)
    return next
  })
  if (item.type === 'message') {
    return (
      <div className="native-message">
        <Sparkles size={16} className="native-message-icon" />
        <div className="native-message-body">
          <NativeMarkdown>{item.text}</NativeMarkdown>
        </div>
      </div>
    )
  }
  if (item.type === 'image' && item.asset) {
    return (
      <div className="native-image-card">
        <NativeAsset item={item} thread={thread} turnId={turnId} />
        <span>{item.title || '生成的图片'}</span>
      </div>
    )
  }
  if (item.type === 'summary') {
    const seconds = item.duration ? Math.max(1, Math.round(item.duration / 1000)) : null
    return (
      <details className="codex-thought-row">
        <summary><Sparkles size={14} /><span>思考过程{seconds ? ' · ' + seconds + ' 秒' : ''}</span><ChevronDown size={13} /></summary>
        {item.text && <div>{item.text}</div>}
      </details>
    )
  }
  const Icon = item.type === 'file' ? FileCode2 : item.type === 'command' ? SquareTerminal :
    item.type === 'agent' ? Bot : item.type === 'web' ? Play : Wrench
  const label = item.title || (item.type === 'plan' ? '计划' : '工具调用')
  return (
    <details className={'native-activity codex-activity ' + (item.state || '')} open={open} onToggle={toggle}>
      <summary>
        <Icon size={15} />
        <span className="native-activity-title">{label}</span>
        {item.state && <span className="native-activity-state">{stateNames[item.state] || item.state}</span>}
        {item.code != null && <code>退出 {item.code}</code>}
        <ChevronDown size={14} className="native-activity-chevron" />
      </summary>
      <div className="native-activity-detail">
        {item.input && <pre>{item.input}</pre>}
        {item.cwd && <code className="native-cwd">{item.cwd}</code>}
        {item.changes?.map((change, index) => (
          <div className="native-change" key={index}>
            <strong>{change.path}{change.to ? ' → ' + change.to : ''}</strong>
            {change.diff && <pre>{change.diff}</pre>}
            {(change.before != null || change.after != null) && (
              <div className="native-change-columns">
                <pre>{change.before || '（空文件）'}</pre>
                <pre>{change.after || '（空文件）'}</pre>
              </div>
            )}
          </div>
        ))}
        {item.output && <pre>{item.output}</pre>}
        {item.links?.length > 0 && (
          <div className="native-links">
            {item.links.map((link) => <a key={link.url} href={link.url} target="_blank" rel="noreferrer">{link.title || link.url}</a>)}
          </div>
        )}
      </div>
    </details>
  )
}

function CodexDiffPanel({ turns, live }) {
  const files = []
  const seen = new Set()
  for (const turn of turns) {
    const content = live?.[turn.id]?.content || turn.nativeInfo?.content
    for (const item of content?.items || []) {
      for (const change of item.changes || []) {
        const key = change.path + '|' + (change.to || '')
        if (seen.has(key)) continue
        seen.add(key)
        files.push(change)
      }
    }
    if (content?.diff && !seen.has('__turn_diff__' + turn.id)) {
      seen.add('__turn_diff__' + turn.id)
      files.push({ path: '当前回合差异', diff: content.diff })
    }
  }
  if (!files.length) return null
  const lines = (value) => String(value || '').split('\n').slice(0, 260)
  const added = (file) => lines(file.diff || '').filter((line) => line.startsWith('+') && !line.startsWith('+++')).length
  const removed = (file) => lines(file.diff || '').filter((line) => line.startsWith('-') && !line.startsWith('---')).length
  return (
    <aside className="codex-diff-panel" aria-label="文件变更">
      <div className="codex-diff-head">
        <strong>{files.length} 个文件已变更</strong>
        <span className="codex-diff-count">+{files.reduce((n, file) => n + added(file), 0)}</span>
        <span className="codex-diff-count removed">-{files.reduce((n, file) => n + removed(file), 0)}</span>
      </div>
      {files.map((file, index) => (
        <details className="codex-diff-file" open key={file.path + index}>
          <summary><FileCode2 size={14} /><span>{file.path}</span><X size={14} /><span className="codex-diff-check">✓</span></summary>
          <pre>{lines(file.diff || file.after || '').map((line, lineIndex) => (
            <span key={lineIndex} className={line.startsWith('+') ? 'add' : line.startsWith('-') ? 'remove' : ''}>{line + '\n'}</span>
          ))}</pre>
        </details>
      ))}
    </aside>
  )
}

function NativeApproval({ pending, onSubmit, onCancel, busy }) {
  const [values, setValues] = useState({})
  useEffect(() => setValues({}), [pending?.id])
  if (!pending) return null
  const fields = pending.fields || []
  const set = (key, value) => setValues((all) => ({ ...all, [key]: value }))
  return (
    <section className="native-approval" aria-label="原生 Agent 请求确认">
      <div className="native-approval-title"><ShieldCheck size={17} /> {pending.title || '需要确认'}</div>
      {pending.reason && <p>{pending.reason}</p>}
      {pending.input && <pre>{pending.input}</pre>}
      {pending.url && <a href={pending.url} target="_blank" rel="noreferrer">打开验证页面</a>}
      {pending.changes?.map((change, index) => (
        <div className="native-change" key={index}>
          <strong>{change.path}</strong>
          {change.before != null && <pre>{change.before || '（空文件）'}</pre>}
          {change.after != null && <pre className="native-after">{change.after || '（空文件）'}</pre>}
        </div>
      ))}
      {fields.map((field) => (
        <label className="native-question" key={field.key}>
          <span>{field.label}{field.required && ' *'}</span>
          {field.options?.length ? (
            <select
              multiple={field.type === 'array'}
              value={values[field.key] || (field.type === 'array' ? [] : '')}
              onChange={(event) => set(field.key, field.type === 'array'
                ? [...event.target.selectedOptions].map((option) => option.value)
                : event.target.value)}
            >
              {!field.required && field.type !== 'array' && <option value="">请选择</option>}
              {field.options.map((option) => <option key={option.label} value={option.label}>{option.label}</option>)}
            </select>
          ) : (
            <input
              type={field.secret ? 'password' : field.type === 'number' || field.type === 'integer' ? 'number' : 'text'}
              value={values[field.key] || ''}
              onChange={(event) => set(field.key, event.target.value)}
              placeholder={field.hint}
            />
          )}
        </label>
      ))}
      <div className="native-approval-actions">
        <small>只影响当前请求，过期后不会自动授权。</small>
        {pending.actions?.map((action) => (
          <button
            type="button"
            className={action.safe ? 'outline' : 'primary'}
            disabled={busy}
            key={action.id}
            onClick={() => onSubmit(action.id, values)}
          >
            {action.label}
          </button>
        ))}
        <button type="button" className="icon" aria-label="关闭" disabled={busy} onClick={onCancel}><X size={16} /></button>
      </div>
    </section>
  )
}

const openTargets = [
  ['finder', '访达'],
  ['terminal', '终端'],
  ['vscode', 'Visual Studio Code'],
  ['cursor', 'Cursor'],
  ['zed', 'Zed'],
  ['ghostty', 'Ghostty'],
  ['iterm', 'iTerm'],
  ['warp', 'Warp'],
]

function useNativeMenu() {
  const menu = useRef(null)
  useEffect(() => {
    const outside = (event) => {
      if (menu.current?.open && !menu.current.contains(event.target)) menu.current.open = false
    }
    const escape = (event) => {
      if (!menu.current?.open || event.key !== 'Escape' || event.isComposing) return
      event.preventDefault()
      menu.current.open = false
      menu.current.querySelector('summary')?.focus()
    }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', outside)
      document.removeEventListener('keydown', escape)
    }
  }, [])
  return menu
}

function NativeOpenMenu({ onOpen }) {
  const menuRef = useNativeMenu()
  const [busy, setBusy] = useState(false)
  async function choose(target) {
    menuRef.current?.removeAttribute('open')
    setBusy(true)
    try {
      await onOpen(target)
      menuRef.current?.removeAttribute('open')
    } finally { setBusy(false) }
  }
  return (
    <details className="codex-open-menu" ref={menuRef}>
      <summary className="codex-header-button" aria-label="打开工作区" title="打开工作区"><FolderOpen size={14} /><span>打开</span><ChevronDown size={13} /></summary>
      <div className="codex-open-popover">
        <strong>在应用中打开工作区</strong>
        {openTargets.map(([target, label]) => (
          <button type="button" key={target} disabled={busy} onClick={() => choose(target)}>
            {target === 'finder' ? <FolderOpen size={14} /> : <SquareTerminal size={14} />}
            {label}
          </button>
        ))}
      </div>
    </details>
  )
}

function NativeCommitDialog({ status, busy, feedback, onClose, onCommit, onStage, onUnstage, onPush, onCreatePr }) {
  const [message, setMessage] = useState('')
  const [selected, setSelected] = useState(() => new Set(status?.files?.map(file => file.path) || []))
  const [prOpen, setPrOpen] = useState(false)
  const [prTitle, setPrTitle] = useState('')
  const [prBody, setPrBody] = useState('')
  const [prBase, setPrBase] = useState(() => status?.defaultBranch || 'main')
  useEffect(() => {
    if (!prOpen) setPrBase(status.defaultBranch || 'main')
  }, [status.defaultBranch, prOpen])
  useEffect(() => {
    setSelected((current) => {
      const available = new Set(status.files.map(file => file.path))
      const next = new Set([...current].filter(path => available.has(path)))
      if (!next.size && available.size) available.forEach(path => next.add(path))
      return next
    })
  }, [status.files])
  if (!status) return null
  const selectedPaths = [...selected]
  const stagedPaths = status.files.filter(file => file.staged).map(file => file.path)
  const selectedStagedPaths = selectedPaths.filter(path => stagedPaths.includes(path))
  const toggle = (path) => setSelected((current) => {
    const next = new Set(current)
    if (next.has(path)) next.delete(path)
    else next.add(path)
    return next
  })
  const all = () => setSelected(new Set(status.files.map(file => file.path)))
  const clear = () => setSelected(new Set())
  return (
    <div className="codex-commit-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) onClose() }}>
      <section className="codex-commit-dialog" role="dialog" aria-modal="true" aria-label="提交变更">
        <header>
          <div><GitCommitHorizontal size={17} /><strong>提交你的变更</strong></div>
          <button type="button" className="icon" aria-label="关闭提交窗口" onClick={onClose}><X size={16} /></button>
        </header>
        <p className="codex-commit-meta">{status.branch} · {status.root}</p>
        <div className="codex-commit-summary">
          <strong>{status.files.length} 个文件</strong>
          <span className="codex-diff-count">+{status.additions}</span>
          <span className="codex-diff-count removed">-{status.removals}</span>
          <span className="codex-commit-staged">已暂存 {stagedPaths.length}</span>
        </div>
        <div className="codex-commit-files">
          {status.files.map((file) => (
            <label key={file.path} className={selected.has(file.path) ? 'selected' : ''}>
              <input type="checkbox" checked={selected.has(file.path)} onChange={() => toggle(file.path)} aria-label={'选择 ' + file.path} />
              <FileCode2 size={14} /><span>{file.previousPath ? file.previousPath + ' → ' : ''}{file.path}</span>
              <small>{file.status}</small>
              {file.staged && <em>已暂存</em>}
            </label>
          ))}
        </div>
        <div className="codex-commit-file-actions">
          <button type="button" className="outline" onClick={all} disabled={busy || !status.files.length}>全选</button>
          <button type="button" className="outline" onClick={clear} disabled={busy || !selectedPaths.length}>清空选择</button>
          <button type="button" className="outline" onClick={() => onStage(selectedPaths)} disabled={busy || !selectedPaths.length}>暂存所选</button>
          <button type="button" className="outline" onClick={() => onUnstage(selectedStagedPaths)} disabled={busy || !selectedStagedPaths.length}>取消暂存</button>
        </div>
        <label className="codex-commit-message">提交说明
          <input value={message} onChange={(event) => setMessage(event.target.value)} placeholder="说明这次变更" maxLength={200} autoFocus />
        </label>
        {prOpen && <div className="codex-pr-form">
          <label>PR 标题<input value={prTitle} onChange={(event) => setPrTitle(event.target.value)} placeholder="总结这次变更" maxLength={200} /></label>
          <label>目标分支<input value={prBase} onChange={(event) => setPrBase(event.target.value)} placeholder="main" maxLength={200} /></label>
          <label>PR 描述<textarea value={prBody} onChange={(event) => setPrBody(event.target.value)} placeholder="补充变更背景、测试结果和注意事项" maxLength={12000} rows={4} /></label>
          <button type="button" className="primary" disabled={busy || !prTitle.trim()} onClick={() => onCreatePr({ title: prTitle.trim(), body: prBody, base: prBase.trim() || 'main' })}><GitPullRequest size={14} /> {busy ? '创建中…' : 'Push 并创建 PR'}</button>
        </div>}
        {feedback && <div className={'codex-git-feedback ' + (feedback.kind || 'success')} role="status">
          <strong>{feedback.text}</strong>
          {feedback.url && <a href={feedback.url} target="_blank" rel="noreferrer">打开 PR</a>}
          {feedback.output && <pre>{feedback.output}</pre>}
        </div>}
        <footer>
          <button type="button" className="outline" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="outline" disabled={busy || !status.canPush} onClick={onPush}><Upload size={14} /> Push</button>
          <button type="button" className="outline" disabled={busy || !status.canCreatePr} onClick={() => setPrOpen(value => !value)}><GitPullRequest size={14} /> {prOpen ? '收起 PR' : '创建 PR'}</button>
          <button type="button" className="primary" disabled={busy || !message.trim()} onClick={() => onCommit(message.trim(), status.hasStagedChanges ? undefined : selectedPaths)}>{busy ? '提交中…' : status.hasStagedChanges ? '提交已暂存' : '暂存并提交'}</button>
        </footer>
      </section>
    </div>
  )
}

function NativeToolbar({ thread, dirs, dirId, setDirId, active, onReset, onEnd, onCancel, onCompact, onReview, onHistory, busy, gitBusy, plan, fast, setPlan, setFast, hasDiff, onOpen, onCommit, canCommit }) {
  const menuRef = useNativeMenu()
  const [compact, setCompact] = useState(() => matchMedia('(max-width: 1040px)').matches)
  useEffect(() => {
    const query = matchMedia('(max-width: 1040px)')
    const resize = () => setCompact(query.matches)
    query.addEventListener('change', resize)
    return () => query.removeEventListener('change', resize)
  }, [])
  const closeMenu = (event) => event.currentTarget.closest('details')?.removeAttribute('open')
  const commit = (
    <button type="button" className="codex-header-button" aria-label="提交" title="提交" disabled={!canCommit} onClick={(event) => { closeMenu(event); onCommit() }}>
      <GitCommitHorizontal size={14} /><span>提交</span>
    </button>
  )
  const end = (
    <button type="button" className="codex-header-button codex-end-button" aria-label="结束会话" disabled={gitBusy || (busy && !active)} onClick={(event) => { closeMenu(event); onEnd() }} title="结束本机 Agent 会话并开启新的上下文">
      <RotateCcw size={14} /><span>结束会话</span>
    </button>
  )
  return (
    <header className="native-chat-toolbar codex-thread-header">
      <div className="codex-thread-heading">
        <strong>{thread.title || 'New chat'}</strong>
        <span><FolderOpen size={13} /> {dirs.find((dir) => dir.id === dirId)?.displayPath || dirs[0]?.displayPath || '本机工作区'}</span>
      </div>
      <div className="codex-thread-actions">
        {hasDiff && <span className="codex-files-changed"><FileCode2 size={14} /> 文件变更</span>}
        {!compact && <NativeOpenMenu onOpen={onOpen} />}
        {!compact && commit}
        <details className="codex-actions-menu" ref={menuRef}>
          <summary aria-label="更多原生 Agent 操作"><MoreHorizontal size={17} /></summary>
          <div className="codex-actions-popover">
            {compact && (
              <>
                {end}
                {commit}
                <label className="codex-menu-select">
                  打开工作区
                  <select aria-label="选择打开工作区的应用" value="" onChange={(event) => {
                    const target = event.target.value
                    if (target) { closeMenu(event); onOpen(target) }
                  }}>
                    <option value="" disabled>选择应用</option>
                    {openTargets.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                  </select>
                </label>
              </>
            )}
            <strong>对话设置</strong>
            <label className="codex-menu-select">工作目录
              <select aria-label="原生 Agent 工作目录" value={dirId || dirs[0]?.id || ''} onChange={(event) => { setDirId(event.target.value); closeMenu(event) }}>
                {dirs.map((dir) => <option key={dir.id} value={dir.id}>{dir.displayPath || dir.label}</option>)}
              </select>
            </label>
            <button type="button" aria-pressed={plan} onClick={(event) => { setPlan((value) => !value); closeMenu(event) }}><ListChecks size={14} /> 计划模式 <span>{plan ? '已开启' : ''}</span></button>
            <button type="button" aria-pressed={fast} onClick={(event) => { setFast((value) => !value); closeMenu(event) }}><Sparkles size={14} /> 快速模式 <span>{fast ? '已开启' : ''}</span></button>
            <button type="button" disabled={busy || active} onClick={(event) => { onReview(); closeMenu(event) }}><GitBranch size={14} /> 审查改动</button>
            <button type="button" disabled={busy || active} onClick={(event) => { onHistory(); closeMenu(event) }}><History size={14} /> 历史对话</button>
            <button type="button" disabled={busy || active} onClick={(event) => { onCompact(); closeMenu(event) }}><MessageSquare size={14} /> 压缩上下文</button>
            <button type="button" disabled={busy || active} onClick={(event) => { onReset(); closeMenu(event) }}><RotateCcw size={14} /> 重置上下文</button>
          </div>
        </details>
        {active && <button type="button" className="codex-stop-button" aria-label="停止当前原生回合" disabled={gitBusy} onClick={onCancel} title="停止当前原生回合"><CircleStop size={14} /> <span>停止</span></button>}
        {!compact && end}
      </div>
    </header>
  )
}

function NativeHistory({ thread, dirId, onClose }) {
  const [query, setQuery] = useState('')
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  useEffect(() => {
    let stopped = false
    setLoading(true)
    api('agent/native/history', { threadId: thread.id, agentEpoch: thread.agentEpoch, dirId, query })
      .then((result) => { if (!stopped) setRows(result.chats || []) })
      .catch((e) => { if (!stopped) setError(e.message) })
      .finally(() => { if (!stopped) setLoading(false) })
    return () => { stopped = true }
  }, [thread.id, thread.agentEpoch, dirId, query])
  async function importChat(sourceId) {
    try {
      const target = await api('agent/native/import', { threadId: thread.id, agentEpoch: thread.agentEpoch, dirId, sourceId, acknowledge: true })
      if (target?.id) go('chat/' + target.id)
    } catch (e) { setError(e.message) }
  }
  return <div className="native-history-panel" role="dialog" aria-label="Codex 历史">
    <div className="native-history-head"><strong>当前目录的 Codex 历史</strong><button type="button" className="icon" aria-label="关闭历史" onClick={onClose}><X size={15} /></button></div>
    <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="搜索历史对话" aria-label="搜索 Codex 历史" />
    {loading && <div className="native-thinking"><Busy /> 正在读取历史…</div>}
    {!loading && !rows.length && <div className="native-history-empty">没有可导入的历史对话。</div>}
    {rows.map((row) => <div className="native-history-row" key={row.id}>
      <div><strong>{row.title}</strong><small>{row.model || 'Codex'} · {row.updatedAt ? new Date(row.updatedAt).toLocaleString() : ''}</small></div>
      <button type="button" className="outline" onClick={() => importChat(row.id)}>导入</button>
    </div>)}
    {error && <div className="native-error"><TriangleAlert size={14} /> {error}</div>}
  </div>
}

export default function NativeAgent({ thread, conversations }) {
  const { data, sending, refresh, toast, resetThreadSession, sendNative } = useStack()
  const dirs = effectiveThreadWorkspaces(data.workspaceDirs || [], thread)
  const [dirId, setDirId] = useState(() => dirs[0]?.id || null)
  const [live, setLive] = useState({})
  const [expanded, setExpanded] = useState(new Set())
  const [error, setError] = useState('')
  const [plan, setPlan] = useState(false)
  const [fast, setFast] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [gitStatus, setGitStatus] = useState(null)
  const [commitOpen, setCommitOpen] = useState(false)
  const [gitBusy, setGitBusy] = useState(false)
  const [gitFeedback, setGitFeedback] = useState(null)
  const [approvalBusy, setApprovalBusy] = useState(false)
  const [ending, setEnding] = useState(false)
  useEffect(() => {
    const fallback = dirs[0]?.id || null
    if (!dirId || !dirs.some((dir) => dir.id === dirId)) setDirId(fallback)
  }, [dirs, dirId])
  // Consume the same history (including earlier modes) and optimistic prompt
  // as ChatTranscript. Only poll turns with a real, server-assigned ID.
  const running = conversations.findLast((item) =>
    !item.optimistic && item.agentMode === 'native' && item.status === 'generating',
  )
  const current = running ? live[running.id] : null
  const pending = current?.pending?.[0] || null
  const showEmpty = conversations.length === 0
  const hasDiff = conversations.some((turn) => {
    const content = live[turn.id]?.content || turn.nativeInfo?.content
    return !!content?.diff || content?.items?.some((item) => item.type === 'file' && item.changes?.length)
  })
  const hasWorkspace = !!dirId || conversations.some((turn) => turn.nativeInfo && turn.agentEpoch === thread.agentEpoch)
  const [toolbarSlot, setToolbarSlot] = useState(null)
  useEffect(() => {
    if (typeof document === 'undefined') return undefined
    const findSlot = () => setToolbarSlot(document.querySelector('[data-native-toolbar-slot="' + thread.id + '"]'))
    findSlot()
    const frame = requestAnimationFrame(findSlot)
    return () => cancelAnimationFrame(frame)
  }, [thread.id])

  useEffect(() => {
    let stopped = false
    setGitStatus(null)
    if (!hasWorkspace) return
    api('agent/native/git/status', { threadId: thread.id, agentEpoch: thread.agentEpoch, dirId })
      .then((result) => { if (!stopped) setGitStatus(result) })
      .catch(() => { if (!stopped) setGitStatus({ isGit: false, files: [], hasChanges: false }) })
    return () => { stopped = true }
  }, [thread.id, thread.agentEpoch, dirId, hasWorkspace, conversations.length, running?.id])

  async function openWorkspace(target) {
    try {
      await api('agent/native/open', { threadId: thread.id, agentEpoch: thread.agentEpoch, dirId, target })
      toast('已在' + (target === 'finder' ? '访达' : '应用') + '中打开工作目录。')
    } catch (e) { toast(e.message) }
  }

  async function reloadGitStatus() {
    const result = await api('agent/native/git/status', { threadId: thread.id, agentEpoch: thread.agentEpoch, dirId })
    setGitStatus(result)
    return result
  }

  async function beginCommit() {
    setGitBusy(true)
    setGitFeedback(null)
    try {
      const result = gitStatus || await reloadGitStatus()
      if (!result?.isGit) return toast('当前工作目录不是 Git 仓库。')
      if (!result.hasChanges) return toast('当前没有未提交的变更。')
      setCommitOpen(true)
    } catch (e) { setGitFeedback({ kind: 'error', text: e.message }); toast(e.message) }
    finally { setGitBusy(false) }
  }

  async function commit(message, paths) {
    setGitBusy(true)
    try {
      const result = await api('agent/native/git/commit', { threadId: thread.id, agentEpoch: thread.agentEpoch, dirId, message, ...(paths?.length ? { paths } : {}) })
      setGitStatus(result)
      setCommitOpen(false)
      setGitFeedback({ kind: 'success', text: '已提交 ' + result.sha })
      toast('已提交 ' + result.sha)
      await refresh()
    } catch (e) { setGitFeedback({ kind: 'error', text: e.message }); toast(e.message) }
    finally { setGitBusy(false) }
  }

  async function gitMutation(route, paths, success) {
    setGitBusy(true)
    try {
      const result = await api('agent/native/git/' + route, { threadId: thread.id, agentEpoch: thread.agentEpoch, dirId, paths })
      setGitStatus(result)
      setGitFeedback({ kind: 'success', text: success })
      toast(success)
    } catch (e) { setGitFeedback({ kind: 'error', text: e.message }); toast(e.message) }
    finally { setGitBusy(false) }
  }

  async function push() {
    setGitBusy(true)
    try {
      const result = await api('agent/native/git/push', { threadId: thread.id, agentEpoch: thread.agentEpoch, dirId })
      setGitStatus(result)
      setGitFeedback({ kind: 'success', text: '已 Push ' + result.branch, output: result.output })
      toast('已 Push ' + result.branch)
    } catch (e) { setGitFeedback({ kind: 'error', text: e.message }); toast(e.message) }
    finally { setGitBusy(false) }
  }

  async function createPr(input) {
    setGitBusy(true)
    try {
      const result = await api('agent/native/git/pr', { threadId: thread.id, agentEpoch: thread.agentEpoch, dirId, ...input })
      setGitStatus(result)
      setGitFeedback({ kind: 'success', text: result.url ? 'PR 已创建' : 'PR 已创建。', url: result.url, output: result.output })
      toast(result.url ? 'PR 已创建：' + result.url : 'PR 已创建。')
    } catch (e) { setGitFeedback({ kind: 'error', text: e.message }); toast(e.message) }
    finally { setGitBusy(false) }
  }

  useEffect(() => {
    if (!running) {
      setLive({})
      return
    }
    let stopped = false
    let timer
    let version = 0
    const poll = async () => {
      try {
        const result = await api('agent/native/status', {
          threadId: thread.id, agentEpoch: thread.agentEpoch, turnId: running.id, version,
        })
        if (stopped) return
        if (result.ended) {
          await refresh()
          return
        }
        if (!result.unchanged) {
          setLive((all) => ({ ...all, [running.id]: result }))
          version = result.version || version
          setError('')
        }
      } catch (e) {
        if (!stopped && e.status !== 409) setError(e.message)
      } finally {
        if (!stopped) timer = setTimeout(poll, 320)
      }
    }
    poll()
    return () => { stopped = true; clearTimeout(timer) }
  }, [running?.id, thread.id, thread.agentEpoch])

  const { transcript } = useTranscriptScroll(
    thread.id,
    conversations.length,
    conversations.at(-1)?.status,
    current?.version,
  )

  async function approve(choice, values) {
    if (!running || !pending || approvalBusy) return
    setApprovalBusy(true)
    try {
      await api('agent/native/decide', { threadId: thread.id, agentEpoch: thread.agentEpoch, turnId: running.id, requestId: pending.id, choice, values })
      setLive((all) => ({ ...all, [running.id]: { ...all[running.id], pending: null } }))
    } catch (e) { toast(e.message) }
    finally { setApprovalBusy(false) }
  }
  async function cancel() {
    if (!running) return
    try {
      await api('agent/native/cancel', { threadId: thread.id, agentEpoch: thread.agentEpoch, turnId: running.id })
      await refresh()
    } catch (e) { toast(e.message) }
  }
  async function reset() {
    const ok = await resetThreadSession(thread.id)
    if (ok) { setLive({}); setError('') }
  }
  async function endSession() {
    if (ending || (sending && !running)) return
    setEnding(true)
    try {
      if (running) await cancel()
      if (running || thread.nativeActive) {
        let idle = false
        for (let attempt = 0; attempt < 12; attempt += 1) {
          const state = await refresh()
          const latest = state?.threads?.find((item) => item.id === thread.id)
          if (latest && !latest.nativeActive) { idle = true; break }
          await new Promise((resolve) => setTimeout(resolve, 120))
        }
        if (!idle) return toast('原生 Agent 仍在结束，请稍后重试。')
      }
      await reset()
    } finally {
      setEnding(false)
    }
  }
  async function compact() {
    try { await sendNative('', thread.id, { dirId, operation: 'compact' }); await refresh() }
    catch (e) { toast(e.message) }
  }
  async function review() {
    try { await sendNative('', thread.id, { dirId, operation: 'review', review: { type: 'uncommittedChanges' } }); await refresh() }
    catch (e) { toast(e.message) }
  }
  async function forkTurn(turnId) {
    try {
      const target = await api('agent/native/fork', { threadId: thread.id, agentEpoch: thread.agentEpoch, dirId, turnId, before: false })
      if (target?.id) go('chat/' + target.id)
    } catch (e) { toast(e.message) }
  }

  const nativeCommandActions = {
    review,
    compact,
    history: () => setHistoryOpen(true),
    reset,
    plan: () => setPlan((value) => !value),
    fast: () => setFast((value) => !value),
  }

  const renderTurn = (turn, index) => {
    const content = live[turn.id]?.content || turn.nativeInfo?.content
    const items = content?.items || []
    const visibleItems = items.filter((item) => !item.title?.startsWith('运行钩子'))
    const hasMessages = items.some((item) => item.type === 'message' && item.text)
    return (
      <article
        className={'turn native-turn codex-turn' + (turn.optimistic ? ' native-optimistic-turn' : '')}
        id={'turn-' + turn.id}
        key={conversations[index - 1]?.id || 'first'}
      >
        <div className={'bubble native-user-bubble codex-user-prompt' + (turn.attachments?.length ? ' has-files' : '')}>
          {turn.text || (turn.operation === 'review' ? '审查当前改动' : turn.operation === 'compact' ? '压缩当前上下文' : '')}
          <SentAttachments items={turn.attachments} />
        </div>
        <div className="agent codex-agent-row">
          <Sparkles size={19} className="spark native-agent-spark" />
          <div className="native-agent-answer">
          <TurnModel turn={turn} />
          {content?.goal && <div className="native-goal"><span>目标</span>{content.goal}</div>}
          {content?.plan?.length > 0 && <section className="native-plan" aria-label="执行计划">
            <div className="native-plan-title"><ListChecks size={15} /> 执行计划</div>
            {content.plan.map((step, index) => <div className="native-plan-step" key={index}><span className={'native-plan-dot ' + (step.status || '')} /> <span>{step.step || step.content}</span><small>{step.status || ''}</small></div>)}
            {content.explanation && <p>{content.explanation}</p>}
          </section>}
          {visibleItems.some((item) => item.type === 'file' || item.type === 'command') && <div className="codex-thought-meta">已处理 {visibleItems.filter((item) => item.type === 'file' || item.type === 'command').length} 项</div>}
          {visibleItems.map((item) => <NativeItem key={item.id} item={item} thread={thread} turnId={turn.id} expanded={expanded} setExpanded={setExpanded} />)}
          {turn.status === 'generating' && !visibleItems.length && <TurnProgress turn={turn} />}
          {turn.status === 'queued' && <div className="native-thinking"><LoaderCircle size={15} /> 已加入队列，上一轮完成后自动发送。</div>}
          {turn.status !== 'generating' && turn.summary && !hasMessages && (
            turn.agentMode === 'native'
              ? <NativeMarkdown>{turn.summary}</NativeMarkdown>
              : <div className="answer">{turn.summary}</div>
          )}
          {content?.diff && <details className="native-activity"><summary><FileCode2 size={15} /><span className="native-activity-title">完整差异</span><ChevronDown size={14} className="native-activity-chevron" /></summary><div className="native-activity-detail"><pre>{content.diff}</pre></div></details>}
          {turn.error && <div className="native-error"><TriangleAlert size={15} /> {turn.error}</div>}
          {turn.agentMode === 'native' && turn.status !== 'generating' && turn.status !== 'queued' && (turn.error || ['failed', 'declined', 'cancelled'].includes(turn.status)) && (
            <button type="button" className="codex-retry-button" disabled={sending} onClick={() => sendNative(turn.text || '', thread.id, { dirId, plan, fast })}>
              <RefreshCw size={13} /> 重新生成
            </button>
          )}
          {turn.agentMode === 'native' && thread.provider === 'codex' && turn.status === 'ready' && (
            <button type="button" className="link small native-fork" title="从这条消息创建分支" onClick={() => forkTurn(turn.id)}>
              <GitBranch size={14} /> 从这条消息创建分支
            </button>
          )}
          </div>
        </div>
      </article>
    )
  }

  const toolbar = <NativeToolbar thread={thread} dirs={dirs} dirId={dirId} setDirId={setDirId} active={!!running} onReset={reset} onEnd={endSession} onCancel={cancel} onCompact={compact} onReview={review} onHistory={() => setHistoryOpen((value) => !value)} busy={sending || gitBusy || ending} gitBusy={gitBusy || ending} plan={plan} fast={fast} setPlan={setPlan} setFast={setFast} hasDiff={hasDiff} onOpen={openWorkspace} onCommit={beginCommit} canCommit={!!gitStatus?.isGit && !!gitStatus?.hasChanges && !gitBusy} />
  return (
    <section className={'native-chat codex-thread ' + (showEmpty ? 'codex-empty' : '')} data-running={running ? 'true' : undefined} aria-label="原生 Agent 对话">
      {toolbarSlot ? createPortal(toolbar, toolbarSlot) : null}
      {commitOpen && <NativeCommitDialog
        status={gitStatus}
        busy={gitBusy}
        feedback={gitFeedback}
        onClose={() => setCommitOpen(false)}
        onCommit={commit}
        onStage={(paths) => gitMutation('stage', paths, '已暂存所选文件。')}
        onUnstage={(paths) => gitMutation('unstage', paths, '已取消暂存所选文件。')}
        onPush={push}
        onCreatePr={createPr}
      />}
      {historyOpen && <NativeHistory thread={thread} dirId={dirId} onClose={() => setHistoryOpen(false)} />}
      {!showEmpty && (
        <div className={'codex-thread-body' + (hasDiff ? ' has-diff' : '')}>
          <div
            ref={transcript}
            className="transcript native-chat-transcript codex-thread-transcript"
            role="log"
            aria-live="polite"
            aria-label="原生 Agent 对话内容"
            tabIndex={0}
          >
            {conversations.map(renderTurn)}
            {pending && <NativeApproval pending={pending} busy={approvalBusy} onSubmit={approve} onCancel={cancel} />}
            {error && <div className="native-error"><TriangleAlert size={15} /> {error}</div>}
          </div>
          <CodexDiffPanel turns={conversations} live={live} />
        </div>
      )}
      <div className="chat-bottom native-chat-composer">
        {showEmpty && <ChatIntro working />}
        <Composer
          threadId={thread.id}
          nativeMode
          nativeDirId={dirId}
          nativeOptions={{ plan, fast }}
          nativeCommandActions={nativeCommandActions}
          starting={showEmpty}
          working
          hideStarters
        />
        {!showEmpty && (
          <p role="status">
            {[plan && '计划模式', fast && '快速响应'].filter(Boolean).join(' · ')}
          </p>
        )}
      </div>
    </section>
  )
}
