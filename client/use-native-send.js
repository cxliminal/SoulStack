import { api, go, useStack } from './common'
import { uploadFiles } from './attachment-draft.mjs'

// A previous message, a command and the current composer are three distinct
// inputs. Only sending the composer can consume its draft or upload its files.
export function useNativeSend(thread, dirId, plan, fast) {
  const {
    data,
    drafts,
    attachments,
    toast,
    override,
    setOverride,
    refresh,
    outgoingTurn,
    beginTurn,
    finishTurn,
  } = useStack()

  async function send(text, operation, { prior, review } = {}) {
    const message = operation === 'message'
    const fromComposer = !prior && (message || operation === 'shell')
    if (outgoingTurn || (fromComposer && attachments.reading)) return
    if (operation === 'shell' && attachments.items.length)
      return toast('本机命令不支持附件。请先移除附件，或改为发送普通消息。')
    const batch = fromComposer && message ? attachments.items : []
    const reuseFrom = message && prior?.attachments?.length ? prior.id : undefined
    if (!text.trim() && message && !batch.length && !reuseFrom) return
    if (text.length > 128_000) return toast('消息最多 128000 字。')
    const id = thread.id
    const source = window.location.hash
    const selection = override || data.defaults
    const preview = {
      id: crypto.randomUUID(),
      text: text.trim(),
      operation,
      selection,
      agentMode: 'native',
      attachments: reuseFrom ? prior.attachments : batch,
      after: data.conversations.findLast((item) => item.threadId === id)?.id,
    }
    const submitted = drafts.snapshot(id)
    const active = data.conversations.findLast((item) => item.threadId === id && item.status === 'generating')
    const body = {
      text,
      threadId: id,
      agentEpoch: thread.agentEpoch,
      dirId,
      selection,
      acknowledge: true,
      access: 'workspace',
      operation,
      plan: message && plan,
      fast: (message || operation === 'shell') && fast,
      review,
      reuseFrom,
      queueAfter: prior ? undefined : active?.id,
    }

    beginTurn(id, preview)
    let sync, turn
    try {
      if (fromComposer && submitted.text === text) drafts.clearSubmitted(id, submitted)
      turn = batch.length
        ? await uploadFiles(
            'agent/native/send',
            body,
            batch,
            (progress) => attachments.setProgress(progress, id),
            () => {
              sync = setTimeout(refresh, 180)
            },
          )
        : await api('agent/native/send', body)
      if (batch.length) attachments.remove(batch, id)
      if (window.location.hash === source) go('chat/' + id)
    } catch (error) {
      if (fromComposer) drafts.recover(id, text)
      if (override) setOverride((current) => current || override)
      toast(error.message || '原生对话未能发送。')
    } finally {
      clearTimeout(sync)
      if (batch.length) attachments.setProgress(null, id)
      await finishTurn(id, null, turn, preview.attachments)
    }
  }

  function retry(turn) {
    const operation = turn.nativeInfo?.operation || 'message'
    if (operation === 'shell') {
      // A failed command may already have had effects. Restore it for review,
      // without executing it or overwriting a different draft.
      if (drafts.read(thread.id)) return toast('请先处理输入框中的草稿，再填回命令。')
      drafts.set(thread.id, turn.text || '')
      return
    }
    return send(turn.text || '', operation, { prior: turn, review: turn.nativeInfo?.review })
  }

  return {
    submit: (text) => send(text, /^\s*\$\s+\S/u.test(text) ? 'shell' : 'message'),
    compact: () => send('', 'compact'),
    review: () => send('', 'review', { review: { type: 'uncommittedChanges' } }),
    retry,
  }
}
