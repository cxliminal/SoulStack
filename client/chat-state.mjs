// Include threads acknowledged by /threads even before the next /state read.
// The composer and transcript must resolve the same thread during that gap.
export function chatTarget(data, route, outgoing) {
  let threads = data?.threads || []
  for (const { thread } of outgoing.values()) {
    if (thread && !threads.some((t) => t.id === thread.id)) {
      threads = [{ ...thread, turnCount: 1 }, ...threads]
    }
  }
  // Older builds left Today submissions at #chat/new until the model replied.
  if (!route || route === 'new') return { threads, activeThread: threads[0] || null }
  const thread = threads.find((t) => t.id === route)
  if (thread) return { threads, activeThread: thread }
  const routeProposal = data?.proposals.find((p) => p.id === route)
  const turn = routeProposal && data.conversations.find((c) => c.id === routeProposal.conversationId)
  const activeThread = turn ? threads.find((t) => t.id === turn.threadId) : null
  return { threads, activeThread, routeProposal }
}

// A successful write can be followed by a failed read. Retain the confirmed
// response until the next poll supplies all proposals and file metadata.
export function mergeChatResponse(data, thread, turn, files) {
  let { threads, conversations } = data
  if (thread && !threads.some((t) => t.id === thread.id)) {
    threads = [{ ...thread, turnCount: turn ? 1 : 0 }, ...threads]
  }
  if (turn) {
    const saved = conversations.find((c) => c.id === turn.id)
    const reply = { ...turn, attachments: saved?.attachments || files }
    conversations = saved
      ? conversations.map((c) => (c.id === turn.id ? reply : c))
      : [...conversations, reply]
  }
  return { ...data, threads, conversations }
}
