import { indexProposals } from './proposal-index.mjs'
import { isLocalDayRequest } from '../shared/day-agenda.mjs'
import { DayAnswer } from './day-answer'
import { ProposalFeedback } from './proposal-feedback'
import { NoteClip, NoteSources } from './note-clip'
import { modeInfo } from '../shared/agent-modes.mjs'
import { ThreadSidebar } from './thread-sidebar'
import React, { useEffect, useLayoutEffect, useState } from 'react'
import { ChatIntro, ChatMount, ChatPolicy } from './chat-start'
import { CalendarDays, Sparkles, RefreshCw, History, RotateCcw, PanelLeft, ListPlus, Copy } from 'lucide-react'
import { useStack, go, Busy, formatDate, Empty } from './common'
import { TurnModel, TurnProgress } from './model-button'
import { WorkspaceButton, effectiveThreadWorkspaces } from './workspace-button'
import { SentAttachments } from './attachments'
import { documentQuestionTitle } from '../shared/document-question.mjs'
import { providerInfo } from '../shared/providers.mjs'
import { ApprovalSettingsButton } from './approval-settings'
import { useApprovals } from './use-approvals'
import { useTranscriptScroll } from './transcript-scroll'
import { targetChanged } from './proposal-guards.mjs'
import { lazyRoute } from './lazy-route.mjs'
import { Composer, AgentModePicker } from './composer'
import './material/conversation.css'
import './material/chat-start.css'
export { Composer } from './composer'

const TurnActions = lazyRoute(() => import('./chat-actions'), 'TurnActions')
const ApprovalBar = lazyRoute(() => import('./chat-actions'), 'ApprovalBar')
const NativeAgent = React.lazy(() => import('./native-agent'))
const AgentSteps = React.lazy(() =>
  import('./agent-modes').then(({ AgentSteps }) => ({ default: AgentSteps })),
)
const WorkProgress = React.lazy(() => import('./work-progress'))

export function ChatPage({ route, segmentId }) {
  const { activeChat } = useStack()
  const [threadListOpen, setThreadListOpen] = useState(false)
  useEffect(() => setThreadListOpen(false), [route, segmentId])
  useEffect(() => {
    if (!threadListOpen) return
    const mobile = matchMedia('(max-width: 960px)')
    const hide = () => setThreadListOpen(false)
    const dismiss = (event) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        document.querySelector('dialog[open]') ||
        document.querySelector('[data-page-surface]')
      )
        return
      hide()
      document.querySelector('.thread-toggle')?.focus({ preventScroll: true })
    }
    mobile.addEventListener('change', hide)
    window.addEventListener('keydown', dismiss)
    return () => {
      mobile.removeEventListener('change', hide)
      window.removeEventListener('keydown', dismiss)
    }
  }, [threadListOpen])

  return (
    <div className={'chat-layout' + (threadListOpen ? ' show-threads' : '')}>
      <ThreadSidebar onClose={() => setThreadListOpen(false)} onOpen={() => setThreadListOpen(true)} />
      {threadListOpen && (
        <button
          type="button"
          className="thread-backdrop"
          aria-label="收起对话列表"
          onClick={() => setThreadListOpen(false)}
        />
      )}
      <ChatTranscript
        key={activeChat.activeThread?.id || route || 'chat'}
        route={route}
        segmentId={segmentId}
        threadListOpen={threadListOpen}
        setThreadListOpen={setThreadListOpen}
      />
    </div>
  )
}

function ChatTranscript({ route, segmentId, threadListOpen, setThreadListOpen }) {
  const {
    data,
    override,
    lookup,
    send,
    sending,
    activeChat,
    outgoingTurn,
    attachments,
    pending,
    resetThreadSession,
    toast,
  } = useStack()
  const grants = data.approvalSettings?.enabled || []
  const autoRecords = grants.some((id) => !id.startsWith('work.'))
  const autoTools = grants.some((id) => id.startsWith('work.'))
  const only = route === 'pending'
  const { threads, activeThread, routeProposal } = activeChat
  const [recordsEpoch, setRecordsEpoch] = useState(null)
  const mode = modeInfo(activeThread?.agentMode)
  const recordsOnly = mode.id !== 'readonly' && activeThread.agentEpoch === recordsEpoch
  const native = !only && mode.id === 'native' && !recordsOnly
  const proposalIndex = React.useMemo(() => indexProposals(data.proposals), [data.proposals])
  const displayed = only ? proposalIndex.pendingByTurn : proposalIndex.byTurn
  const conversations = only
    ? data.conversations.filter((c) => displayed.has(c.id))
    : activeThread
      ? data.conversations.filter((c) => c.threadId === activeThread.id)
      : []
  // Bridge the round trip to /state with the submitted text. Once the
  // server appends a turn, use its attachment metadata and status instead.
  if (!only && outgoingTurn && conversations.at(-1)?.id === outgoingTurn.after) {
    conversations.push({
      ...outgoingTurn,
      optimistic: true,
      threadId: activeThread?.id,
      status: 'generating',
      progress: attachments.progress,
      candidates: [],
    })
  }
  // Every empty chat mode shares the same welcome layout. Native Agent keeps
  // its own actions and composer behavior, but the surrounding placement is
  // the same as read-only and work modes.
  const starting = !only && conversations.length === 0
  const working = mode.id === 'work' && !recordsOnly
  const selection = useApprovals(conversations, only)
  const returnThreadId = only && threads.find((t) => t.id === segmentId)?.id
  const currentProviderId = (override || data.defaults)?.provider || activeThread?.provider || 'codex'
  const currentProvider = providerInfo(currentProviderId)
  const activeSessionId = activeThread
    ? activeThread.cliSessions?.[currentProviderId] ||
      (activeThread.provider === currentProviderId ? activeThread.cliSessionId : null)
    : null
  const threadById = new Map(threads.map((t) => [t.id, t]))

  // A deep link can land on a proposal before its renderer has loaded.
  const [actionsReady, setActionsReady] = useState(false)
  const { transcript, following } = useTranscriptScroll(
    only || native ? null : activeThread?.id,
    conversations.length,
    conversations.at(-1)?.status,
  )
  useLayoutEffect(() => {
    if (only || native || selection.ids.size) return
    const item =
      (routeProposal && document.getElementById('p-' + routeProposal.id)) ||
      (segmentId && document.getElementById('turn-' + segmentId))
    // A long batch can fill several screens. Land on its result before the first card.
    const last = transcript.current?.querySelector('.turn:last-of-type')
    const result = (item || last)?.querySelector('.proposal-feedback, .directory-summary')
    if (result || item) {
      following.current = false
      const target = result || item
      target.scrollIntoView({ block: result ? 'start' : 'center' })
    }
  }, [route, segmentId, activeThread?.id, conversations.length, conversations.at(-1)?.status, native, actionsReady])

  function copySessionId(id) {
    if (!id) return
    navigator.clipboard?.writeText(id).then(
      () => toast('已复制会话 ID · ' + id.slice(0, 12)),
      () => toast('会话 ID：' + id),
    )
  }

  return (
      <div className={'chat-page' + (starting ? ' welcome' : '')} inert={threadListOpen}>
        <div className={'line chat-title' + (starting ? '' : ' lens')} data-lens={starting ? undefined : ''}>
          <div className="chat-title-left">
            <button
              type="button"
              className="outline thread-toggle"
              aria-label="对话列表"
              aria-expanded={threadListOpen}
              aria-controls="thread-panel"
              onClick={() => {
                setThreadListOpen(true)
                requestAnimationFrame(() =>
                  document.querySelector('.thread-pane .thread-new')?.focus({ preventScroll: true }),
                )
              }}
            >
              <PanelLeft size={16} />
              <span>对话 ({threads.length})</span>
            </button>
            <h1 className="truncate">{only ? '待审批' : activeThread ? activeThread.title : '对话'}</h1>
          </div>
          <div className="chat-title-right">
            {!only && activeThread && mode.id === 'readonly' && (!starting || activeSessionId) && (
              <div className="session-controls">
                {activeSessionId ? (
                  <>
                    <button
                      type="button"
                      className="session-pill"
                      title={
                        '当前 ' + currentProvider.label + ' 会话 ID：' + activeSessionId + '（点击复制）'
                      }
                      onClick={() => copySessionId(activeSessionId)}
                    >
                      <Copy size={12} />
                      <span>
                        {currentProvider.shortLabel} · {activeSessionId.slice(0, 8)}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="icon session-reset"
                      title="重置此对话的 CLI 上下文会话"
                      aria-label="重置 CLI 会话"
                      disabled={sending}
                      onClick={() => resetThreadSession(activeThread.id)}
                    >
                      <RotateCcw size={14} />
                    </button>
                  </>
                ) : (
                  <span
                    className="session-pill muted"
                    title="发送首条消息后将自动绑定本机 CLI 会话并保留上下文"
                  >
                    新上下文 · {currentProvider.shortLabel}
                  </span>
                )}
              </div>
            )}
            {!only && !native && mode.id !== 'readonly' && (
              <button
                type="button"
                className="outline agent-lane"
                aria-label={recordsOnly ? '返回' + mode.label : '单独处理记录提案'}
                aria-pressed={recordsOnly}
                title={recordsOnly ? '返回' + mode.label : '单独处理记录提案'}
                disabled={sending}
                onClick={() => setRecordsEpoch(recordsOnly ? null : activeThread.agentEpoch)}
              >
                <ListPlus size={15} />
                <span>{recordsOnly ? '返回' + mode.label : '单独处理记录提案'}</span>
              </button>
            )}
            {!native && <ApprovalSettingsButton />}
            {native && <div className="native-toolbar-slot" data-native-toolbar-slot={activeThread?.id} aria-label="原生 Agent 操作" />}
            {!only && <WorkspaceButton thread={activeThread} />}
            {!only && <AgentModePicker key={activeThread?.id || route} thread={activeThread} />}
            <button
              className={'outline ' + (only ? 'chosen' : '')}
              aria-label={only ? '返回对话' : '待审批 ' + pending.length}
              onClick={() =>
                go(
                  only
                    ? returnThreadId
                      ? 'chat/' + returnThreadId
                      : 'chat'
                    : 'chat/pending' + (activeThread ? '/' + activeThread.id : ''),
                )
              }
            >
              <History size={16} />
              {only ? '返回对话' : (
                <span><span className="pending-count-label">待审批 </span>{pending.length}</span>
              )}
            </button>
          </div>
        </div>
        {native ? (
          <React.Suspense fallback={<Busy />}>
            <NativeAgent
              key={activeThread.agentEpoch}
              thread={activeThread}
              conversations={conversations}
            />
          </React.Suspense>
        ) : (
          <>
            {(selection.draft || selection.report || selection.showSelection) && (
              <React.Suspense fallback={<Busy />}>
                <ApprovalBar selection={selection} only={only} proposalIndex={proposalIndex} />
              </React.Suspense>
            )}
            {!starting && <div
              ref={transcript}
              className="transcript"
              role="region"
              aria-label={only ? '待审批内容' : '对话内容'}
              tabIndex={0}
              key={only ? 'approvals' : activeThread?.id}
            >
              {!conversations.length && <Empty>没有待审批的提案。</Empty>}
              {conversations.map((c, index) => {
                const items = displayed.get(c.id) || []
                const hasFeedback =
                  c.status !== 'generating' && (c.proposalIssues?.length > 0 || c.proposalBatchCount > 1)
                // For a single partial result the server summary already states the retained count.
                const feedbackTitle = c.proposalIssues?.length && c.proposalBatchCount === 1 ? c.summary : null
                const allItems = hasFeedback && only ? proposalIndex.byTurn.get(c.id) || [] : items
                const total = allItems.length
                const canRetry =
                  (!hasFeedback || allItems.every((p) => p.status === 'failed')) &&
                  (c.error ||
                    items.some(
                      (p) =>
                        p.status === 'failed' || (p.status === 'pending' && targetChanged(p, lookup, data, proposalIndex)),
                    ))
                const autoCount = items.filter((p) => p.automatic && p.status === 'executed').length
                const manualCount = items.filter((p) => p.status === 'pending').length
                const turnThread = c.threadId ? threadById.get(c.threadId) : null
                const working = c.agentMode === 'work'
                const localDay = !!c.dayPlan || ((!c.selection || c.optimistic) && isLocalDayRequest(c))
                const inquiry = !working && Boolean(c.agentEpoch)
                const failedQuestion = Boolean(
                  c.error &&
                  (working ||
                    inquiry ||
                    documentQuestionTitle(c.text) ||
                    /^\/(读取|搜索|read|search)/i.test(c.text)),
                )
                // Turns append in order. Key by the preceding turn so replacing
                // the preview ID with the saved ID does not replay the entrance.
                const turnKey = only ? c.id : conversations[index - 1]?.id || 'first'
                return (
                  <article className="turn" id={'turn-' + c.id} key={turnKey}>
                    {only && turnThread && (
                      <button
                        type="button"
                        className="link turn-thread-link"
                        onClick={() => go('chat/' + turnThread.id)}
                      >
                        来自对话：{turnThread.title}
                      </button>
                    )}
                    <div className={'bubble' + (c.attachments?.length ? ' has-files' : '')}>
                      {c.text}
                      <SentAttachments items={c.attachments} />
                    </div>
                    <div className="agent">
                      <Sparkles size={19} className="spark" />
                      <div>
                        {!localDay && <TurnModel turn={c} />}
                        {c.focusId && (
                          <div className="meta">
                            已选「{lookup(c.focusId)?.title || '记录已移除'}」 · {c.focusId.slice(0, 8)}
                          </div>
                        )}
                        {c.status !== 'generating' && !!c.agentSteps?.length && (
                          <React.Suspense fallback={null}>
                            <AgentSteps steps={c.agentSteps} />
                          </React.Suspense>
                        )}
                        {hasFeedback && <ProposalFeedback turn={c} count={total} title={feedbackTitle} />}
                        {localDay && c.status === 'generating' ? (
                          <div className="meta" role="status"><Busy /> 正在本机核对日程…</div>
                        ) : (working || inquiry) && c.status === 'generating' && activeThread ? (
                          <React.Suspense fallback={<Busy />}>
                            <WorkProgress thread={activeThread} inquiry={inquiry} />
                          </React.Suspense>
                        ) : c.status === 'generating' ? (
                          <TurnProgress turn={c} />
                        ) : c.error && c.proposalIssues?.length ? null : c.error ? (
                          <div className="warning">
                            {failedQuestion
                              ? c.error.replace(
                                  '返回的数据不符合提案格式，请重试或手动操作。',
                                  '未返回完整回答，请重试或直接附上文件。',
                                )
                              : '未生成提案。' + c.error}
                          </div>
                        ) : (
                          <>
                            {c.dayPlan ? <DayAnswer plan={c.dayPlan} /> : !feedbackTitle && (
                              <div className={items[0]?.guards?.noteSource?.directory ? 'answer directory-summary' : 'answer'}>
                                {c.summary}
                              </div>
                            )}
                            {autoCount > 0 && (
                              <div className="meta" role="status">
                                已自动执行 {autoCount} 项{manualCount > 0 && ' · 另有 ' + manualCount + ' 项待审批'}
                              </div>
                            )}
                            {localDay && c.createdAt && c.summary && (
                              <a className="link small day-calendar-link" href={'#tasks/calendar/' + (c.dayPlan?.date || formatDate(c.createdAt))}>
                                <CalendarDays size={14} aria-hidden="true" /> 查看当天日历
                              </a>
                            )}
                            <NoteSources sources={c.noteSources} />
                            {!!c.summary && c.threadId && !items.some((p) => p.kind === 'note') && (
                              <NoteClip
                                folder="对话"
                                title={c.text || turnThread?.title}
                                route={'chat/' + c.threadId + '/' + c.id}
                                content={() =>
                                  [
                                    '## 提问',
                                    c.text,
                                    '## 回答',
                                    c.summary,
                                    ...(c.noteSources || []).map(
                                      (s) => s.route ? '[' + s.path + '](#' + s.route + ')' :
                                        '[[' + s.path + ']] · v' + s.version + ' · 第 ' + s.line + ' 行',
                                    ),
                                  ]
                                    .filter(Boolean)
                                    .join('\n\n')
                                }
                              />
                            )}
                          </>
                        )}
                        {/* A retry or continuation must not become actionable before its source cards. */}
                        <React.Suspense fallback={<Busy />}>
                          {(items.length > 0 || c.candidates.length > 0) && (
                            <TurnActions
                              turn={c}
                              items={items}
                              selection={selection}
                              proposalIndex={proposalIndex}
                              focusId={routeProposal?.id}
                              onReady={
                                !actionsReady &&
                                (index === conversations.length - 1 || c.id === routeProposal?.conversationId)
                                  ? setActionsReady
                                  : null
                              }
                            />
                          )}
                          {c.noteBatch && !only && (
                            <button
                              className="outline"
                              disabled={sending || manualCount > 0}
                              onClick={() => send(c.text, null, c, c.threadId, false, c.id)}
                            >
                              {manualCount ? '请先处理已有提案' : '整理全部剩余文件'}
                              {' · 剩余 ' + (c.noteBatch.total - c.noteBatch.next) + ' 份'}
                            </button>
                          )}
                          {canRetry && !c.noteBatch && (
                            <button
                              className="link"
                              disabled={sending}
                              onClick={() => send(c.text, c.focusId, c, c.threadId)}
                            >
                              <RefreshCw size={14} />
                              {c.attachments?.length
                                ? '连同原附件重试'
                                : failedQuestion
                                  ? '重新生成回答'
                                  : '重新生成提案'}
                            </button>
                          )}
                        </React.Suspense>
                      </div>
                    </div>
                  </article>
                )
              })}
            </div>}
            {!only &&
              (() => {
                const mountedDirs = effectiveThreadWorkspaces(data.workspaceDirs || [], activeThread)
                return (
                  <div className="chat-bottom">
                    {starting && <ChatIntro working={working} />}
                    <Composer
                      key={activeThread?.id || route}
                      threadId={activeThread?.id || null}
                      recordsOnly={recordsOnly}
                      starting={starting}
                      working={working}
                    />
                    {starting ? (
                      <ChatPolicy working={working} autoRecords={autoRecords} autoTools={autoTools}
                        mountedDirs={mountedDirs} provider={currentProvider} hasSession={!!activeSessionId} />
                    ) : working ? (
                      <p>
                        {autoTools ? '已授权工具自动执行' : '工具操作逐次确认'} ·{' '}
                        {autoRecords ? '已授权提案自动执行' : '业务提案单独审批'} · 语音仅使用只读助手
                      </p>
                    ) : (
                      <p className="chat-session-hint">
                        <span className="chat-session-scope">
                          <span>
                            {conversations.at(-1)?.dayPlan
                              ? '下一条普通消息将交给 ' + currentProvider.label
                              : '由本机 ' + currentProvider.label + ' 在线理解'}
                            {activeSessionId
                              ? '（多轮会话 ' + activeSessionId.slice(0, 8) + '）'
                              : '（新会话）'} ·{' '}
                          </span>
                          <ChatMount dirs={mountedDirs} />
                        </span>
                        <span>{autoRecords ? '已授权的记录操作自动执行' : '批准后才会更改记录'}</span>
                      </p>
                    )}
                  </div>
                )
              })()}
          </>
        )}
      </div>
  )
}
