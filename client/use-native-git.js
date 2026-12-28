import { useCallback, useEffect, useReducer, useState } from 'react'
import { api, useStack } from './common'

function receipt(action, result) {
  switch (action) {
    case 'commit':
      return { text: '已提交 ' + result.sha }
    case 'push':
      return { text: '已 Push ' + result.branch, output: result.output }
    case 'pr':
      return { text: 'PR 已创建', output: result.output, url: result.url }
    case 'stage':
      return { text: '已暂存所选文件。' }
    case 'unstage':
      return { text: '已取消暂存所选文件。' }
  }
}

export function useNativeGit({ id: threadId, agentEpoch }, dirId, enabled, conversations, runningId) {
  const { refresh, toast } = useStack()
  const scope = enabled ? [threadId, agentEpoch, dirId].join('/') : ''
  const [state, setState] = useState({ scope })
  const [attempt, retry] = useReducer((n) => n + 1, 0)
  // A directory change discards the review. A turn ending in the same
  // directory keeps the last snapshot, the draft and the exact selection.
  if (scope !== state.scope) setState({ scope })
  const patch = useCallback(
    (fields) => setState((old) => (old.scope === scope ? { ...old, ...fields } : old)),
    [scope],
  )
  const { status, Dialog, action, error, feedback } = state
  // An optimistic prompt and its completed turn can have the same length
  // and no running id, even though the latter may have modified files.
  const last = conversations.at(-1)
  const revision = [conversations.length, last?.id, last?.status, runningId, attempt].join('/')
  const checking = enabled && state.checked !== revision
  const ready = !checking && !action && !error && status?.isGit

  useEffect(() => {
    if (!checking || action) return
    const controller = new AbortController()
    const { signal } = controller
    api('agent/native/git/status', { threadId, agentEpoch, dirId }, { signal })
      .then((result) => {
        if (signal.aborted) return
        if (result.isGit) patch({ checked: revision, status: result, error: null, unavailable: false })
        else patch({ checked: revision, error: '当前工作目录不是 Git 仓库。', unavailable: false })
      })
      .catch((e) => {
        if (!signal.aborted)
          patch({ checked: revision, error: e.message || '未能读取 Git 状态。', unavailable: true })
      })
    return () => controller.abort()
  }, [checking, action, revision, threadId, agentEpoch, dirId, patch])

  async function open() {
    if (checking || action) return
    if (error) return retry()
    if (!ready || !status.hasChanges) return
    patch({ action: 'open', feedback: null })
    try {
      const { default: Dialog } = await import('./native-commit')
      patch({ Dialog })
    } catch {
      toast('未能打开提交窗口，请检查连接后重试。')
    } finally {
      patch({ action: null })
    }
  }

  async function run(operation, payload = {}) {
    if (!ready) return
    patch({ action: operation, feedback: null })
    try {
      const result = await api('agent/native/git/' + operation, { threadId, agentEpoch, dirId, ...payload })
      const feedback = receipt(operation, result)
      // Writes return the updated Git state. If the turn changed during a
      // write, checking stays true and refreshes once the write finishes.
      patch({ status: result, feedback, ...(operation === 'commit' ? { Dialog: null } : {}) })
      if (operation === 'commit') {
        toast(feedback.text)
        await refresh()
      }
    } catch (e) {
      patch({ feedback: { kind: 'error', text: e.message } })
      retry()
    } finally {
      patch({ action: null })
    }
  }

  const retryStatus = Boolean(error && (status || state.unavailable))
  return {
    Dialog,
    open,
    retryStatus,
    busy: Boolean(action),
    canOpen: !checking && !action && (Boolean(status?.hasChanges) || retryStatus),
    dialogProps: {
      status,
      feedback,
      checking,
      action,
      error,
      retry,
      run,
      onClose: () => patch({ Dialog: null }),
    },
  }
}
