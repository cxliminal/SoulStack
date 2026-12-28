import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { FileCode2, GitCommitHorizontal, GitPullRequest, RefreshCw, Upload, X } from 'lucide-react'
import './native-commit.css'

const changeLabels = {
  A: '新增',
  M: '修改',
  T: '类型变化',
  R: '改名',
  D: '删除',
  C: '复制',
  '?': '新文件',
}

function commitHint(status, checking, stagedCount, selectedCount) {
  if (checking) return '正在核对变更…'
  if (status.hasConflicts) return '仓库中有冲突，请解决后重新暂存。'
  if (status.hasStagedOutside) return '工作目录外有已暂存的变更。请先在仓库中核对，再刷新变更。'
  if (!status.files.length) return '当前没有未提交的变更。'
  if (stagedCount) return '将提交全部 ' + stagedCount + ' 个暂存版本。未暂存的改动会保留。'
  if (selectedCount) return '将暂存并提交选中的 ' + selectedCount + ' 个文件。'
  return '请选择要提交的文件。'
}

// Typing a commit message or PR description does not change any file row.
const CommitFiles = React.memo(function CommitFiles({ files, selected, setSelected }) {
  const toggle = (path) =>
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      return next
    })

  return (
    <div className="codex-commit-files">
      {files.map((file) => {
        const title = file.previousPath ? file.previousPath + ' → ' + file.path : file.path
        const change = file.conflicted
          ? '冲突'
          : changeLabels[file.staged ? file.index : file.worktree] || file.status
        const stage = file.staged ? (file.worktree === ' ' ? '已暂存' : '部分暂存') : ''
        return (
          <label key={file.path} className={selected.has(file.path) ? 'selected' : ''}>
            <input
              type="checkbox"
              checked={selected.has(file.path)}
              onChange={() => toggle(file.path)}
              aria-label={'选择 ' + file.path}
              aria-description={stage ? change + '，' + stage : change}
            />
            <FileCode2 size={14} />
            <span title={title}>{title}</span>
            <small title={file.status}>{change}</small>
            {stage && <em>{stage}</em>}
          </label>
        )
      })}
    </div>
  )
})

export default function NativeCommitDialog({
  status,
  action,
  feedback,
  checking,
  error,
  retry,
  run,
  onClose,
}) {
  const panel = useRef(null)
  const messageInput = useRef(null)
  const [message, setMessage] = useState('')
  const [selected, setSelected] = useState(() => new Set(status.files.map((file) => file.path)))
  const [prOpen, setPrOpen] = useState(false)
  const [prTitle, setPrTitle] = useState('')
  const [prBody, setPrBody] = useState('')
  const [prBase, setPrBase] = useState(null)

  useLayoutEffect(() => {
    const dialog = panel.current
    dialog.showModal()
    messageInput.current.focus()
    return () => dialog.close()
  }, [])

  // New, renamed or removed files must never expand an explicit selection.
  const { paths, staged, toUnstage } = React.useMemo(() => {
    const paths = status.files.filter((file) => selected.has(file.path)).map((file) => file.path)
    const staged = status.files.filter((file) => file.staged).map((file) => file.path)
    return { paths, staged, toUnstage: staged.filter((path) => selected.has(path)) }
  }, [status.files, selected])
  useEffect(() => {
    const available = new Set(status.files.map((file) => file.path))
    setSelected((current) => new Set([...current].filter((path) => available.has(path))))
  }, [status.files])

  const locked = Boolean(action || checking || error)
  const additions = staged.length ? status.stagedAdditions : status.additions
  const removals = staged.length ? status.stagedRemovals : status.removals
  const totals = additions + removals > 0 && (
    <span title={staged.length ? '已暂存的文本行数' : '已跟踪文件的文本行数'}>
      <span className="codex-diff-count">+{additions}</span>{' '}
      <span className="codex-diff-count removed">-{removals}</span>
    </span>
  )
  const defaultBranch = status.defaultBranch || 'main'
  const commit = () =>
    run('commit', {
      message: message.trim(),
      expectedBranch: status.branch,
      expectedRevision: status.commitRevision,
      expectedStaged: staged,
      ...(!staged.length ? { paths } : {}),
    })
  return (
    <dialog
      ref={panel}
      className="codex-commit-backdrop"
      aria-label="提交变更"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault()
        if (!action) onClose()
      }}
      onClick={(event) => {
        if (!action && event.target === event.currentTarget) onClose()
      }}
    >
      <section className="codex-commit-dialog">
        <header>
          <div>
            <GitCommitHorizontal size={17} />
            <strong>提交变更</strong>
          </div>
          <div>
            <button
              type="button"
              className="icon"
              aria-label="刷新变更"
              disabled={Boolean(action || checking)}
              onClick={retry}
            >
              <RefreshCw size={15} />
            </button>
            <button
              type="button"
              className="icon"
              aria-label="关闭提交窗口"
              disabled={Boolean(action)}
              onClick={onClose}
            >
              <X size={16} />
            </button>
          </div>
        </header>
        <p className="codex-commit-meta">
          {status.branch} · {status.root}
        </p>
        <div className="codex-commit-summary">
          <strong>{status.files.length} 个文件</strong>
          {!staged.length && totals}
          <span className="codex-commit-staged">已暂存 {staged.length}</span>
          {staged.length > 0 && totals}
        </div>
        <CommitFiles files={status.files} selected={selected} setSelected={setSelected} />
        <div className="codex-commit-file-actions">
          <button
            type="button"
            className="outline"
            onClick={() => setSelected(new Set(status.files.map((file) => file.path)))}
            disabled={!status.files.length}
          >
            全选
          </button>
          <button
            type="button"
            className="outline"
            onClick={() => setSelected(new Set())}
            disabled={!paths.length}
          >
            清空选择
          </button>
          <button
            type="button"
            className="outline"
            onClick={() => run('stage', { paths, expectedRevision: status.commitRevision })}
            disabled={locked || !paths.length}
          >
            暂存所选
          </button>
          <button
            type="button"
            className="outline"
            onClick={() =>
              run('unstage', {
                paths: toUnstage,
                expectedRevision: status.commitRevision,
              })
            }
            disabled={locked || !toUnstage.length}
          >
            取消暂存
          </button>
        </div>
        <p className="codex-commit-hint" role="status">
          {commitHint(status, checking, staged.length, paths.length)}
        </p>
        <label className="codex-commit-message">
          提交说明
          <input
            ref={messageInput}
            value={message}
            onChange={(event) => setMessage(event.target.value)}
            placeholder="说明这次变更"
            maxLength={200}
          />
        </label>
        {prOpen && (
          <div className="codex-pr-form">
            <label>
              PR 标题
              <input
                value={prTitle}
                onChange={(event) => setPrTitle(event.target.value)}
                placeholder="总结这次变更"
                maxLength={200}
              />
            </label>
            <label>
              目标分支
              <input
                value={prBase ?? defaultBranch}
                onChange={(event) => setPrBase(event.target.value)}
                placeholder={defaultBranch}
                maxLength={200}
              />
            </label>
            <label>
              PR 描述
              <textarea
                value={prBody}
                onChange={(event) => setPrBody(event.target.value)}
                placeholder="补充变更背景、测试结果和注意事项"
                maxLength={12000}
                rows={4}
              />
            </label>
            <button
              type="button"
              className="primary"
              disabled={locked || !status.canCreatePr || !prTitle.trim()}
              onClick={() =>
                run('pr', {
                  title: prTitle.trim(),
                  body: prBody,
                  base: prBase?.trim() || defaultBranch,
                })
              }
            >
              <GitPullRequest size={14} /> {action === 'pr' ? '创建中…' : 'Push 并创建 PR'}
            </button>
          </div>
        )}
        {error && (
          <div className="codex-git-feedback error" role="alert">
            {error} 请刷新变更后重试。
          </div>
        )}
        {!error && feedback && (
          <div
            className={'codex-git-feedback ' + (feedback.kind || 'success')}
            role={feedback.kind === 'error' ? 'alert' : 'status'}
          >
            <strong>{feedback.text}</strong>
            {feedback.url && (
              <a href={feedback.url} target="_blank" rel="noreferrer">
                打开 PR
              </a>
            )}
            {feedback.output && <pre>{feedback.output}</pre>}
          </div>
        )}
        <footer>
          <button type="button" className="outline" onClick={onClose} disabled={Boolean(action)}>
            取消
          </button>
          <button
            type="button"
            className="outline"
            disabled={locked || !status.canPush}
            onClick={() => run('push')}
          >
            <Upload size={14} /> {action === 'push' ? '推送中…' : 'Push'}
          </button>
          <button
            type="button"
            className="outline"
            aria-expanded={prOpen}
            disabled={locked || !status.canCreatePr}
            onClick={() => setPrOpen((value) => !value)}
          >
            <GitPullRequest size={14} /> {prOpen ? '收起 PR' : '创建 PR'}
          </button>
          <button
            type="button"
            className="primary"
            disabled={
              locked ||
              status.hasConflicts ||
              status.hasStagedOutside ||
              !message.trim() ||
              !(staged.length || paths.length)
            }
            onClick={commit}
          >
            {action === 'commit' ? '提交中…' : staged.length ? '提交已暂存' : '暂存并提交'}
          </button>
        </footer>
      </section>
    </dialog>
  )
}
