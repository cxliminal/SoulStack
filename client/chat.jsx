import { SaveDraftNote } from './note-diary'
import { ProposalFeedback } from './proposal-feedback'
import { useNoteMention } from './note-mention'
import { NoteClip, NoteSources } from './note-clip'
import { modeInfo } from '../shared/agent-modes.mjs'
import { ThreadSidebar } from './thread-sidebar'
import React, { useRef, useEffect, useState } from 'react'
import {
  ArrowUp,
  ArrowUpRight,
  Sparkles,
  RefreshCw,
  Check,
  ChevronDown,
  AlarmClock,
  Bookmark,
  ListChecks,
  History,
  MessageSquare,
  RotateCcw,
  PanelLeft,
  Copy,
  PhoneCall,
} from 'lucide-react'
import { useStack, go, labels, Badge, Busy, formatDate, Empty, api, Modal } from './common'
import { ModelButton, selectionName } from './models'
import { WorkspaceButton, effectiveThreadWorkspaces } from './workspaces'
import { AttachmentPicker, DraftAttachments, SentAttachments, useFileDrop } from './attachments'
import { canLinkAttachments, localOnly } from '../shared/attachments.mjs'
import { documentQuestionTitle } from '../shared/document-question.mjs'
import { providerInfo } from '../shared/providers.mjs'
import { repeatLabel } from '../shared/recurrence.mjs'
import { fieldKey, fieldTypes, defaultFieldType, alertLabel } from '../shared/person-fields.mjs'
import {
  describeRRule,
  SCOPE_LABELS,
  TIME_WINDOW_LABELS,
  NOTIFICATION_POLICY_LABELS,
} from '../shared/automations.mjs'
import { MEETING_LANGUAGE_LABELS, MEETING_STATUS_LABELS, formatTimestampMs } from '../shared/meetings.mjs'
import { EXTENSION_FIELD_TYPES, INDUSTRY_MAP } from '../shared/modules.mjs'
import { CONFLICT_TYPES } from '../shared/memory.mjs'
import { ApprovalSettingsButton } from './approval-settings'
import { ApprovalBar, ApprovalCheck, TurnSelection, useApprovals } from './batch-approvals'
import { ModuleIcon } from './modules-page'
import { taskStatusText } from './task-status'
import { taskStatus } from '../shared/task-status.mjs'

const ModePicker = React.lazy(() => import('./agent-modes'))
const AgentSteps = React.lazy(() =>
  import('./agent-modes').then(({ AgentSteps }) => ({ default: AgentSteps })),
)
const NativeAgent = React.lazy(() => import('./native-agent'))
const WorkProgress = React.lazy(() => import('./work-progress'))

const EXT_FIELD_LABEL = Object.fromEntries(EXTENSION_FIELD_TYPES.map((t) => [t.id, t.label]))
const EXT_SUMMARY_LABEL = { none: '—', sum: 'KPI 求和', avg: 'KPI 均值', count: '计数' }

const fieldNames = {
  ...labels,
  inProgress: '执行进度',
  repeatRule: '重复规则',
  seriesActive: '系列状态',
  archived: '字段状态',
}

function AgentModePicker(props) {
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

export function Composer({ home = false, threadId = null, recordsOnly = false }) {
  const { data, override, draft, setDraft, send, sending, attachments, outgoingTurn } = useStack()
  const activeProvider = providerInfo((override || data.defaults)?.provider)
  const { drag, paste } = useFileDrop()
  const filesInTranscript = !home && outgoingTurn?.attachments === attachments.items
  const [savingNote, setSavingNote] = useState(false)
  const ready = !!(draft.trim() || attachments.items.length) && !sending && !attachments.reading && !savingNote
  const input = useRef(null)
  const mention = useNoteMention(input, draft, setDraft, !!attachments.items.length || sending)
  function submit(e) {
    e.preventDefault()
    if (ready) send(draft, null, null, home ? null : threadId, recordsOnly)
  }
  useEffect(() => {
    input.current.style.height = 'auto'
    input.current.style.height = Math.max(24, Math.min(180, input.current.scrollHeight)) + 'px'
  }, [draft])
  return (
    <form
      className={'composer ' + (home ? 'home-compose lens' : '')}
      data-lens={home ? '' : undefined}
      onSubmit={submit}
      onMouseDown={(event) => {
        // When the field is expanded, keep each button under the pointer
        // until click. A blur on mousedown would start collapsing the form.
        if (home && document.activeElement === input.current && event.target.closest('button'))
          event.preventDefault()
      }}
    >
      {mention.picker}
      {!filesInTranscript && <DraftAttachments />}
      {drag && <div className="file-drop">松开鼠标添加文件或文件夹</div>}
      <div className="composer-line">
        <AttachmentPicker />
        <textarea
          rows="1"
          ref={input}
          {...mention.attrs}
          aria-label="对话输入"
          value={draft}
          placeholder={
            attachments.items.length && !filesInTranscript
              ? '想让我怎么处理这些附件？'
              : home
                ? '说点什么，或记下一件事…'
                : '输入消息，按 Enter 发送…'
          }
          onPaste={paste}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (mention.handle(e)) return
            if (!e.nativeEvent.isComposing && e.keyCode !== 229 && e.key === 'Enter' && !e.shiftKey) submit(e)
          }}
        />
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
  )
}

function showValue(key, v, lookup, source) {
  if (key === 'fromId' || key === 'toId')
    return (
      source?.[key === 'fromId' ? 'fromName' : 'toName'] ||
      (key === 'fromId' && v === null ? '我' : lookup(v)?.title || '联系人已移除')
    )
  if (key === 'repeatRule') return repeatLabel(v)
  if (key === 'inProgress') return v ? labels.inProgress : labels.notStarted
  if (key === 'autoRemind') return v ? '开启' : '关闭'
  if (key === 'status' && v === 'active' && source?.kind === 'task') return taskStatusText(source)
  if (v == null || v === '') return '无'
  if (key === 'archived') return v ? '已停用' : '已启用'
  if (key === 'type') return fieldTypes[v] || v
  if (key === 'options') return v.join('、') || '无'
  if (key === 'alerts') return alertLabel(v)
  if (key === 'seriesActive') return v ? '启用' : '已停止'
  if (key === 'attachments') return v.map((file) => file.path).join('、') || '无'
  if (key === 'projectId') return lookup(v)?.title || '项目不可用'
  if (key === 'categoryId') {
    const category = lookup(v)
    return category?.path || category?.title || '分类已移除'
  }
  if (key === 'planId' || key === 'learningPlanId') return lookup(v)?.title || '学习计划不可用'
  if (key === 'stageId' || key === 'learningStageId') return lookup(v)?.title || '学习阶段不可用'
  if (key === 'taskId') return lookup(v)?.title || '待办不可用'
  if (key === 'mentorId' || key === 'recommenderId') return lookup(v)?.title || '联系人已移除'
  if (key === 'entryType' || key === 'cardType' || key === 'scheduleMode' || key === 'resourceType')
    return labels[v] || v
  if (key === 'suspended') return v ? '已暂停' : '启用中'
  if (key === 'pinned') return v ? '是（每轮默认生效）' : '否（按需召回）'
  if (key === 'category') return labels[v] || v
  if (key === 'enabled') return v ? '开启' : '关闭'
  if (key === 'ebbinghausSteps') return Array.isArray(v) ? v.join(' / ') + ' 天' : v
  if (key === 'durationMinutes' || key === 'weeklyGoalMinutes') return v + ' 分钟'
  if (key === 'weeklyGoalDays') return v + ' 天'
  if (Array.isArray(v)) return v.join('、')
  if (key === 'status' || key === 'priority') return labels[v] || v
  return key === 'remindAt' ? v.replace('T', ' ') + ' 北京时间' : v
}

function ContactFieldChanges({ before = [], after = [], patch = false }) {
  // Receipts and conflict snapshots contain a complete profile. Proposals
  // contain only edits, so an omitted value must never appear as a removal.
  const index = (fields) => new Map(fields.map((item) => [item.fieldId || fieldKey(item.name), item]))
  const previous = index(before),
    next = index(after)
  const keys = patch ? [...next.keys()] : [...new Set([...previous.keys(), ...next.keys()])]
  return keys.map((key) => {
    const from = previous.get(key),
      to = next.get(key)
    const name = to?.name || from?.name
    const alertChange =
      !patch &&
      (JSON.stringify(from?.alerts) !== JSON.stringify(to?.alerts) || from?.useDefault !== to?.useDefault)
    if (
      !patch &&
      !alertChange &&
      from?.value === to?.value &&
      from?.name === to?.name &&
      from?.archived === to?.archived
    )
      return null
    const label = (item) => item.name + (item.archived ? '（已停用）' : '')
    const renamed = !patch && from && to && label(from) !== label(to)
    return (
      <React.Fragment key={key}>
        {(!alertChange || from?.value !== to?.value) && (
          <div className="delta">
            <span style={{ overflowWrap: 'anywhere' }}>
              {renamed ? (
                <>
                  <s>{label(from)}</s> → {label(to)}
                </>
              ) : (
                name
              )}
            </span>
            <div style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>
              {from && (
                <>
                  <s>{from.value}</s> →{' '}
                </>
              )}
              {to?.value ?? '移除'}
            </div>
          </div>
        )}
        {alertChange && (
          <div className="delta">
            <span>{name}提醒</span>
            <div>
              {from?.alerts && (
                <s>
                  {from.useDefault ? '跟随默认 · ' : ''}
                  {alertLabel(from.alerts)}
                </s>
              )}
              {from?.alerts && to?.alerts && ' → '}
              {to?.alerts && (to.useDefault ? '跟随默认 · ' : '') + alertLabel(to.alerts)}
            </div>
          </div>
        )}
      </React.Fragment>
    )
  })
}

function ProposalFiles({ proposal }) {
  const { data } = useStack()
  if (!proposal || !canLinkAttachments(proposal)) return null
  const turn = data.conversations.find((item) => item.id === proposal.conversationId)
  const ids = proposal.guards.attachmentIds
  const selected = ids && new Set(ids)
  const files = turn?.attachments?.filter(
    (file) => !localOnly(file.path) && (!selected || selected.has(file.id)),
  )
  if (!files?.length) return null
  return (
    <div className="delta">
      <span>关联附件</span>
      <div className="proposal-files">
        {files.map((file) => (
          <div key={file.id}>{file.path}</div>
        ))}
      </div>
    </div>
  )
}

const receiptLabels = {
  estimateMinutes: '预计耗时',
  notifyChannelIds: '指定推送通道',
  deletedAt: '移入回收站时间',
  completedAt: '实际完成时间',
  delayAtCompletion: '完成时延误',
  cancelledAt: '取消时间',
  occurrenceDate: '原计划日期',
  ordinal: '顺序',
  parentId: '上级分类',
  color: '分类颜色',
  category: '记忆分类',
  pinned: '常驻核心画像',
  lastReviewedAt: '上次复习',
  intervalDays: '复习间隔',
  resolvedAt: '解决时间',
  language: '会议语言',
  durationSeconds: '会议时长',
  startedAt: '实际开始时间',
  endedAt: '实际结束时间',
  summary: '摘要',
  name: '规则名称',
  prompt: '任务指令',
  rrule: '执行计划',
  dataScopes: '数据范围',
  actionMode: '操作方式',
  timeWindow: '统计区间',
  notificationPolicy: '通知策略',
  channelIds: '指定推送通道',
  autoArchive: '自动归档',
  respectHolidays: '遵循节假日设置',
  targetThreadId: '目标对话',
  selection: '模型',
  installed: '安装状态',
  purged: '清空数据',
  shortName: '侧栏名称',
  industry: '行业分类',
  fields: '字段定义',
  defaultView: '默认视图',
  groupByField: '分组字段',
  deleted: '永久删除',
}

function receiptValue(k, source, kind, data, lookup) {
  const v = source[k]
  if (k === 'notifyChannelIds' || k === 'channelIds') {
    if (v == null) return '跟随默认路由'
    if (!v.length) return '暂停推送'
    return v
      .map((id) => data.notifications?.channels?.find((c) => c.id === id)?.name || '已移除的通道')
      .join('、')
  }
  if (k === 'selection') return v ? selectionName(v) : '跟随默认模型'
  if (k === 'pinned' && kind === 'extension') return v ? '已固定' : '未固定'
  if (v == null || v === '') return showValue(k, v, lookup, source)
  if (k.endsWith('At') && k !== 'remindAt') return formatDate(v, true) + ' 北京时间'
  if (k === 'estimateMinutes') return v + ' 分钟'
  if (k === 'intervalDays') return v + ' 天'
  if (k === 'delayAtCompletion') return v > 0 ? v + ' 天' : '无延误'
  if (k === 'status' && kind === 'task' && v === 'active') return taskStatusText(source)
  if (k === 'durationSeconds') return formatTimestampMs(v * 1000)
  if (k === 'language') return MEETING_LANGUAGE_LABELS[v] || v
  if (k === 'status' && kind === 'meeting') return MEETING_STATUS_LABELS[v] || v
  if (k === 'parentId') return lookup(v)?.title || '原分类已移除'
  if (k === 'rrule') return describeRRule(v, { respectHolidays: source.respectHolidays }) || v
  if (k === 'actionMode') return v === 'propose' ? '可生成提案' : '只读'
  if (k === 'dataScopes') return v.map((scope) => SCOPE_LABELS[scope] || scope).join('、')
  if (k === 'timeWindow') return TIME_WINDOW_LABELS[v] || v
  if (k === 'notificationPolicy') return NOTIFICATION_POLICY_LABELS[v] || v
  if (k === 'targetThreadId') return data.threads?.find((t) => t.id === v)?.title || '对话已移除'
  if (k === 'summary' && typeof v === 'object')
    return (
      [
        v.overview,
        ...(v.decisions || []).map((d) => d.title || d.text),
        ...(v.actionItems || []).map((a) => a.title),
      ]
        .filter(Boolean)
        .join(' · ') || '会议总结'
    )
  if (k === 'installed') return v ? '已安装' : '未安装'
  if (k === 'industry') return INDUSTRY_MAP.get(v)?.label || v
  if (k === 'fields')
    return (
      v
        .map((f) =>
          [
            f.label,
            EXT_FIELD_LABEL[f.type] || f.type,
            f.unit,
            f.required && '必填',
            f.showInTable === false && '表格隐藏',
            f.summaryOp !== 'none' && EXT_SUMMARY_LABEL[f.summaryOp],
            f.options?.join('／'),
          ]
            .filter(Boolean)
            .join(' · '),
        )
        .join('，') || '无'
    )
  if (k === 'defaultView') return { table: '表格', board: '看板', cards: '卡片' }[v] || v
  if (typeof v === 'boolean' && !['pinned', 'archived', 'seriesActive', 'suspended', 'enabled', 'inProgress'].includes(k))
    return v ? '是' : '否'
  return showValue(k, v, lookup, source)
}

export function Receipt({ item, onClose, embedded = false }) {
  const { open, lookup, data, undoReceipt, toast } = useStack()
  const [snap, setSnap] = useState(null)
  const [confirmUndo, setConfirmUndo] = useState(false)
  const [undoing, setUndoing] = useState(false)
  useEffect(() => {
    setConfirmUndo(false)
    setSnap(null)
    const controller = new AbortController()
    api('receipts/' + item.id, null, { signal: controller.signal })
      .then((value) => {
        if (!controller.signal.aborted) setSnap(value)
      })
      .catch((e) => {
        if (!controller.signal.aborted) setSnap({ error: e.message })
      })
    return () => controller.abort()
  }, [item.id])
  async function runUndo() {
    if (undoing) return
    setUndoing(true)
    try {
      await undoReceipt({ receiptId: item.id, expectedVersion: snap?.expectedVersion, title: item.title })
      onClose()
    } catch (e) {
      toast(e.message)
      const latest = await api('receipts/' + item.id).catch(() => null)
      if (latest) setSnap(latest)
      setConfirmUndo(false)
    } finally {
      setUndoing(false)
    }
  }
  const fields = [
    'title',
    'archived',
    'type',
    'options',
    'alerts',
    'organization',
    'jobTitle',
    'phone',
    'email',
    'handle',
    'fromId',
    'toId',
    'description',
    'attachments',
    'goal',
    'priority',
    'status',
    'inProgress',
    'categoryId',
    'projectId',
    'learningPlanId',
    'learningStageId',
    'planId',
    'stageId',
    'taskId',
    'entryType',
    'startDate',
    'targetDate',
    'studiedOn',
    'durationMinutes',
    'weeklyGoalMinutes',
    'weeklyGoalDays',
    'evidenceText',
    'evidenceUrl',
    'reflection',
    'cardType',
    'front',
    'back',
    'scheduleMode',
    'ebbinghausSteps',
    'nextReviewDate',
    'suspended',
    'resourceType',
    'url',
    'unit',
    'progressCurrent',
    'progressTotal',
    'notes',
    'detail',
    'resolution',
    'mentorId',
    'recommenderId',
    'enabled',
    'time',
    'planDate',
    'planTime',
    'autoRemind',
    'repeatRule',
    'seriesActive',
    'dueDate',
    'remindAt',
    'tags',
    'scope',
    'validFrom',
    'validUntil',
  ]
  const diffs = [...new Set([...fields, ...Object.keys(receiptLabels)])].filter((k) => {
    if (k === 'name' && item.kind !== 'automation') return false
    if (k === 'inProgress' && !snap?.before && snap?.after?.status === 'active') return false
    return JSON.stringify(snap?.before?.[k] ?? null) !== JSON.stringify(snap?.after?.[k] ?? null)
  })
  const relation = item.kind === 'relation' && (snap?.after || snap?.before)
  const actorLabel = item.proposalId
    ? item.automatic ? '自动批准 · AI 提案执行' : '本人批准 · AI 提案执行'
    : item.actor === 'ai'
      ? 'AI 生成'
      : item.actor === 'system'
        ? item.op === 'create'
          ? '系统自动生成下一期'
          : '系统同步系列变更'
        : '本人手动操作'
  const siblingReceipts = (data.receipts || [])
    .filter((r) => r.targetId === item.targetId && r.id !== item.id)
    .slice(0, 6)

  return (
    <Modal
      title={`${labels[item.op]}${labels[item.kind]}「${item.title}」`}
      subtitle={`操作回执审计 · 回执编号 ${item.id.slice(0, 8)} · ${formatDate(item.createdAt, true)}`}
      badge={<span className={'sp-pill ' + (item.actor === 'ai' ? 'purple' : 'ok')}>{actorLabel}</span>}
      embedded={embedded}
      card={false}
      onClose={onClose}
      headerActions={
        <div className="row">
          {item.proposalId && (
            <button
              type="button"
              className="outline"
              onClick={() => {
                onClose()
                go('chat/' + item.proposalId)
              }}
            >
              查看原始审批 ({item.approvalId?.slice(0, 8)})
            </button>
          )}
          {item.kind === 'extension' ? (
            <button
              type="button"
              className="primary"
              onClick={() => {
                onClose()
                const route = snap?.after?.route
                go(route && snap?.after?.installed !== false && !snap?.after?.deleted ? route : 'modules')
              }}
            >
              {snap?.after?.route && snap?.after?.installed !== false && !snap?.after?.deleted
                ? '打开扩展工作台'
                : '前往扩展中心'}
            </button>
          ) : lookup(item.targetId) ? (
            <button type="button" className="primary" onClick={() => open(item.targetId)}>
              打开目标记录
            </button>
          ) : (
            <span className="sp-pill">目标记录已永久删除</span>
          )}
        </div>
      }
    >
      <div className="sp-two-col">
        <div className="soul-page-card">
          <div className="sp-section-head">
            <h3>字段级变更对比 ({diffs.length} 项变化)</h3>
            {relation && (
              <span className="sp-pill purple">
                {relation.fromName || '我'} 与 {relation.toName}
              </span>
            )}
          </div>
          {!snap ? (
            <Busy />
          ) : snap.error ? (
            <div className="warning">{snap.error}</div>
          ) : diffs.length ? (
            <table className="sp-diff-table">
              <thead>
                <tr>
                  <th style={{ width: '24%' }}>变更字段</th>
                  <th style={{ width: '38%' }}>改前值</th>
                  <th style={{ width: '38%' }}>改后值</th>
                </tr>
              </thead>
              <tbody>
                {diffs.map((k) => (
                  <tr key={k}>
                    <td>
                      <strong>
                        {k === 'title' && item.kind === 'personField'
                          ? '字段名称'
                          : k === 'title' && item.kind === 'relationType'
                            ? '类型名称'
                            : k === 'pinned' && item.kind === 'extension'
                              ? '固定入口'
                              : { type: '字段类型', options: '预设选项', alerts: '每年提醒' }[k] ||
                                receiptLabels[k] ||
                                fieldNames[k] ||
                                k}
                      </strong>
                    </td>
                    <td>
                      {snap.before ? (
                        <span className="sp-diff-old">
                          {receiptValue(k, snap.before, item.kind, data, lookup)}
                        </span>
                      ) : (
                        <span className="meta">（新建）</span>
                      )}
                    </td>
                    <td>
                      {snap.after ? (
                        <span className="sp-diff-new">
                          {receiptValue(k, snap.after, item.kind, data, lookup)}
                        </span>
                      ) : (
                        <span className="meta">（已清除）</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="meta">此次操作未修改主要标量字段（或仅变更附件/状态元数据）。</p>
          )}
          {item.kind === 'person' && snap && (
            <div style={{ marginTop: 14 }}>
              <ContactFieldChanges before={snap.before?.customFields} after={snap.after?.customFields} />
            </div>
          )}
          {item.proposalId && (
            <div style={{ marginTop: 14 }}>
              <ProposalFiles proposal={data.proposals.find((p) => p.id === item.proposalId)} />
            </div>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="soul-page-card">
            <div className="sp-section-head">
              <h3>安全撤回检查</h3>
            </div>
            {!snap ? (
              <Busy />
            ) : snap.error ? (
              <p className="meta">{snap.error}</p>
            ) : snap.revertedBy ? (
              <p className="meta">该操作已被撤回（撤回回执编号：{snap.revertedBy.slice(0, 8)}）。</p>
            ) : snap.undoable ? (
              confirmUndo ? (
                <div className="receipt-undo-confirm">
                  <p>
                    <strong>确认撤回此操作？</strong>
                    {snap.undoSummary}
                  </p>
                  <div className="actions">
                    <button
                      type="button"
                      className="outline"
                      disabled={undoing}
                      onClick={() => setConfirmUndo(false)}
                    >
                      取消
                    </button>
                    <button type="button" className="destruct" disabled={undoing} onClick={runUndo}>
                      {undoing ? '撤回中…' : '确认撤回'}
                    </button>
                  </div>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                  <p className="meta" style={{ margin: 0 }}>
                    {snap.undoSummary}
                  </p>
                  <button type="button" className="outline" onClick={() => setConfirmUndo(true)}>
                    撤回此操作
                  </button>
                </div>
              )
            ) : (
              <p className="meta">{snap.undoReason || '当前版本不支持直接撤回此操作。'}</p>
            )}
          </div>

          {siblingReceipts.length > 0 && (
            <div className="soul-page-card">
              <div className="sp-section-head">
                <h3>同一对象的其他操作历史</h3>
              </div>
              <div className="sp-info-list">
                {siblingReceipts.map((r) => (
                  <button
                    key={r.id}
                    type="button"
                    className="sp-info-row clickable"
                    onClick={() => go('receipt/' + r.id)}
                  >
                    <div>
                      <strong>
                        {labels[r.op]}
                        {labels[r.kind]}
                      </strong>
                      <div className="meta">{formatDate(r.createdAt, true)}</div>
                    </div>
                    <span className="sp-pill">{r.actor === 'ai' ? 'AI' : '手动'}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>
      </div>
    </Modal>
  )
}
function categoryChanged(p, lookup) {
  if (!p.guards.categoryPath) return false
  const category = lookup(p.changes.categoryId)
  return category?.archived || category?.path !== p.guards.categoryPath
}
function targetChanged(p, lookup, data) {
  if (categoryChanged(p, lookup)) return true
  if (p.kind === 'extension') {
    if (p.op === 'create') return false
    const current = data.customExtensions?.find((ext) => ext.id === p.changes.moduleId)
    const module = data.modules?.find((m) => m.moduleId === p.changes.moduleId)
    if (
      !p.before?.builtin &&
      (!current || current.uid !== p.before?.uid || current.version !== p.before?.version)
    )
      return true
    if (['delete', 'uninstall'].includes(p.op))
      return !p.before?.revision || (current || module)?.revision !== p.before.revision
    return false
  }
  const { proposals } = data
  const record = lookup(p.targetId)
  if (
    p.kind === 'relation' &&
    p.changes.typeId &&
    lookup(p.changes.typeId)?.version !== p.changes.typeVersion
  )
    return true
  if (
    p.changes.customFields?.some((edit, i) => {
      const expected = p.guards.contactFields?.[i]
      const selected = data.personFields?.find((f) => fieldKey(f.name) === fieldKey(edit.name))
      if (
        expected &&
        (expected.type !== (selected?.type || defaultFieldType(edit.name)) ||
          (expected.configVersion && expected.configVersion !== data.birthdaySettings?.version))
      )
        return true
      if (!edit.fieldId) return false
      const field = lookup(edit.fieldId)
      return (
        field?.name !== edit.name ||
        (field.archived && !p.before?.customFields?.some((item) => item.fieldId === field.id))
      )
    })
  )
    return true
  if (
    p.guards.people?.some((endpoint) => {
      const parent = endpoint.proposalId && proposals.find((item) => item.id === endpoint.proposalId)
      const id = parent?.receipt?.targetId || endpoint.id
      const person = id && lookup(id)
      return id && (person?.deletedAt || person?.version !== (endpoint.version || 1))
    })
  )
    return true
  if (p.guards.learningPlan && lookup(p.guards.learningPlan.id)?.version !== p.guards.learningPlan.version)
    return true
  if (p.guards.learningStage && lookup(p.guards.learningStage.id)?.version !== p.guards.learningStage.version)
    return true
  return (
    p.before &&
    (record?.version !== p.before.version ||
      (p.changes.seriesVersion != null && record?.seriesVersion !== p.changes.seriesVersion))
  )
}

function repeatImpact({ kind, op, changes, before }) {
  if (kind !== 'task') return ''
  if (changes.repeatRule && !before?.seriesId)
    return '从 ' + changes.planDate + ' 开始重复。已设置的提醒与截止日期随计划日期顺延，附件只保留在本次。'
  if (!before?.seriesId) return ''
  const date = before.planDate || before.occurrenceDate
  const which = '本次（' + date + '）'
  if (!before.seriesActive || before.status !== 'active')
    return '仅影响 ' + date + ' 这条记录，不会生成下一期。'
  if (changes.repeatScope === 'series') {
    if (op === 'cancel') return '取消' + which + '及后续待办，停止生成下一期。已完成和已取消的记录保留。'
    if (changes.repeatRule === null) return '从' + which + '起停止重复。保留已生成的待办，不再生成下一期。'
    return '修改' + which + '及后续进行中的待办，之后新生成的待办也会沿用。历史记录不变，附件只关联本次。'
  }
  if (op === 'delete') return '仅将' + which + '移入回收站，系列继续。恢复本次不会重复生成下一期。'
  if (op === 'complete' || op === 'cancel')
    return '仅' + labels[op] + which + '。系列继续，下一期如已生成不会重复添加。'
  return '仅影响' + which + '，后续规则保持不变。'
}

function ExtensionProposalPreview({ p }) {
  const c = p.changes || {}
  const industry = INDUSTRY_MAP.get(c.industry || p.guards?.extension?.industry || p.before?.industry)
  const fields = Array.isArray(c.extensionFields) ? c.extensionFields : []
  const viewNames = { table: '表格视图', board: '看板视图', cards: '卡片视图' }
  return (
    <div className="ext-proposal-box" data-testid="extension-proposal-preview">
      <div className="ext-proposal-head">
        {c.icon && <ModuleIcon name={c.icon} size={17} />}
        {industry && (
          <span className="mod-industry-chip" style={{ '--mod-color': industry.color }}>
            <span className="mod-industry-dot" />
            {industry.label}
          </span>
        )}
        {c.shortName && <span className="sp-pill">菜单名称：{c.shortName}</span>}
        {p.op === 'create' && (
          <span className={'sp-pill ' + (c.autoInstall !== false ? 'ok' : '')}>
            {c.autoInstall !== false ? '创建后立即安装' : '仅创建暂不安装'}
          </span>
        )}
        {p.op === 'install' && (
          <span className="sp-pill ok">{c.pinned !== false ? '安装并固定菜单' : '安装（不固定菜单）'}</span>
        )}
        {p.op === 'uninstall' && (
          <span className={'sp-pill ' + (c.purgeData ? 'err' : '')}>
            {c.purgeData ? '卸载并清除全部模块数据' : '仅卸载（保留配置与数据）'}
          </span>
        )}
        {c.defaultView && <span className="sp-pill">{viewNames[c.defaultView] || c.defaultView}</span>}
      </div>
      {c.summary && <p className="ext-proposal-summary">{c.summary}</p>}
      {fields.length > 0 && (
        <table className="ext-proposal-fields">
          <thead>
            <tr>
              <th>字段名</th>
              <th>类型</th>
              <th>选项 / 单位</th>
              <th>统计</th>
            </tr>
          </thead>
          <tbody>
            {fields.map((f, idx) => (
              <tr key={f.key || idx}>
                <td>
                  <strong>{f.label}</strong>
                  {f.required ? ' *' : ''}
                </td>
                <td>{EXT_FIELD_LABEL[f.type] || f.type}</td>
                <td>{f.type === 'select' ? (f.options || []).join(' / ') : f.unit || '—'}</td>
                <td>{EXT_SUMMARY_LABEL[f.summaryOp] || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  )
}

function ProposalChanges({ p }) {
  const { data, lookup } = useStack()
  if (p.kind === 'extension') return <ExtensionProposalPreview p={p} />
  const names = relationNames(p)
  const deltas = { ...p.changes }
  if (p.op === 'cancel' || p.op === 'complete')
    deltas.status = p.op === 'cancel' ? 'cancelled' : p.kind === 'learningBlocker' ? 'resolved' : 'completed'
  if (p.op === 'pause') deltas.status = 'paused'
  if (p.op === 'resume') deltas.status = 'active'
  if (p.op === 'delete') deltas.status = 'delete'
  const taskAfter = p.kind === 'task' && { ...p.before, ...deltas }
  return (
    <>
      {Object.entries(deltas)
        .filter(
          ([k]) =>
            k !== 'customFields' && fieldNames[k] && (p.before || !['title', 'fromId', 'toId'].includes(k)),
        )
        .map(([key, v]) => (
          <div className="delta" key={key}>
            <span>{fieldNames[key]}</span>
            <div>
              {p.before && (
                <>
                  <s>
                    {taskAfter && key === 'status'
                      ? taskStatusText(p.before, data.today)
                      : showValue(key, p.before[key], lookup, p.before)}
                  </s> →{' '}
                </>
              )}
              {showValue(key, v, lookup, names)}
            </div>
          </div>
        ))}
      {taskAfter && 'inProgress' in deltas && taskStatus(taskAfter, data.today) === 'delayed' && (
        <div className="meta">截止日已过，更新进度后仍显示「已延误」。</div>
      )}
      {p.changes.customFields && (
        <>
          <ContactFieldChanges before={p.before?.customFields} after={p.changes.customFields} patch />
          {p.guards.contactFields?.map(
            (field, i) =>
              field.type === 'birthday' && (
                <div key={i} className="delta">
                  <span>每年提醒</span>
                  <div>
                    {alertLabel(field.alerts)}
                    {field.alerts.length > 0 && '（北京时间）'}
                  </div>
                </div>
              ),
          )}
          <div className="notice">
            仅更改「{p.before?.title || p.changes.title}」的资料，其他联系人的值保持不变。
          </div>
        </>
      )}
      <ProposalFiles proposal={p} />
    </>
  )
}

function relationNames(p) {
  const endpoints = p.guards.people || []
  return {
    fromName: endpoints.find((item) => item.key === 'fromId')?.title,
    toName: endpoints.find((item) => item.key === 'toId')?.title,
  }
}

export function Proposal({ p, selection }) {
  const { data, lookup, open, decide, deciding } = useStack()
  const parent = data.proposals.find((item) => item.id === p.dependsOn)
  const coupled = parent?.status === 'pending' && p.kind === 'project' && p.op === 'cancel'
  const dependencies = data.proposals.filter((item) => item.dependsOn === p.id && item.status === 'waiting')
  const record = lookup(p.targetId)
  const stale = ['pending', 'waiting', 'failed'].includes(p.status) && targetChanged(p, lookup, data)
  const endpoints = p.guards.people || []
  const names = relationNames(p)
  const people = endpoints
    .filter((item) => item.proposalId)
    .map((item) => data.proposals.find((parent) => parent.id === item.proposalId))
  const blocked = people.some((item) => item?.status !== 'executed')
  const impact = repeatImpact(p)
  const changedKeys =
    stale && p.before
      ? Object.keys(record || {}).filter(
          (k) =>
            k !== 'customFields' &&
            fieldNames[k] &&
            JSON.stringify(record[k]) !== JSON.stringify(p.before[k]),
        )
      : []
  const busy = deciding === p.id
  return (
    <section
      className={'proposal ' + p.status + (selection?.ids.has(p.id) ? ' is-selected' : '')}
      id={'p-' + p.id}
    >
      <div className="line">
        {p.status === 'pending' && selection ? (
          <ApprovalCheck proposal={p} selection={selection} />
        ) : (
          <span className="action-name">
            {p.kind === 'extension' && p.op === 'create' && p.changes?.autoInstall !== false
              ? '创建并安装行业扩展'
              : labels[p.op] + labels[p.kind]}
          </span>
        )}
        {p.automatic
          ? <span className={'badge ' + p.status}>自动批准 · {labels[p.status]}</span>
          : <Badge status={p.status} />}
      </div>
      <h3>{p.before?.title || p.changes.title}</h3>
      {p.kind === 'relation' && (
        <p>
          {p.before?.fromName || names.fromName} 与 {p.before?.toName || names.toName}
        </p>
      )}
      <ProposalChanges p={p} />
      {p.kind === 'relation' && (
        <div className="notice">
          {p.op === 'delete'
            ? '仅移除此关系，双方联系人资料保留。'
            : p.op === 'create'
              ? '单独记录双方的关系，联系人资料保持不变。'
              : '仅修改这条关系，双方联系人资料保留。'}
          {people.length > 0 && (
            <div>
              {blocked ? '请先批准新建联系人，也可以勾选联系人和关系一起批准。' : '已创建联系人。'}
              {people
                .map((item) => item && '「' + item.changes.title + '」' + labels[item.status])
                .join('、')}
            </div>
          )}
        </div>
      )}
      {p.kind === 'person' && p.op === 'delete' && (
        <div className="notice">移入回收站后，关联关系暂时隐藏。恢复联系人后可重新查看。</div>
      )}
      {p.kind === 'memory' && p.guards?.conflicts?.length > 0 && (
        <div className="mem-proposal-conflicts" data-testid="proposal-conflict-alert">
          <strong>记忆冲突预警（建议核对后再批准）：</strong>
          <ul>
            {p.guards.conflicts.map((c, idx) => (
              <li key={idx}>
                [{CONFLICT_TYPES[c.type]?.label || '冲突'}] 与现有记忆「{c.existing.title}」冲突：{c.reason}
              </li>
            ))}
          </ul>
        </div>
      )}
      {impact && <div className="notice">{impact}</div>}
      {parent && (
        <div className="notice">
          {p.kind === 'project' ? '仅在新项目创建成功后取消。' : '关联新项目。'}依赖「{parent.changes.title}」
          · {labels[parent.status]}
        </div>
      )}
      {!!dependencies.length && (
        <div className="notice">
          批准后同时执行
          {dependencies
            .map((item) => '「' + labels[item.op] + (item.before?.title || item.changes.title) + '」')
            .join('、')}
          。任何一项失败，本次全部撤回。
        </div>
      )}
      {p.guards?.meeting && (
        <button
          type="button"
          className="meeting-backref-btn"
          onClick={() =>
            go(
              'meetings/' +
                p.guards.meeting.meetingId +
                (p.guards.meeting.segmentId ? '/' + p.guards.meeting.segmentId : ''),
            )
          }
        >
          回看会议发言 · 「{p.guards.meeting.meetingTitle}」{' '}
          {formatTimestampMs(p.guards.meeting.startMs || 0)} {p.guards.meeting.speakerName}
          <ArrowUpRight size={13} />
        </button>
      )}
      <details>
        <summary>
          查看依据与影响 <ChevronDown size={14} />
        </summary>
        <p>“{p.evidence}”</p>
        <p>
          {p.before
            ? p.kind === 'extension'
              ? '目标扩展「' + p.before.title + '」 · ' + p.before.id
              : '目标为「' +
                p.before.title +
                '」 · ' +
                p.before.id.slice(0, 8) +
                ' · 版本 ' +
                p.before.version
            : '将新增一条' + labels[p.kind]}
          。
        </p>
        <p>
          {p.kind === 'extension'
            ? p.op === 'create'
              ? p.changes?.autoInstall !== false
                ? '批准后将创建自定义行业扩展并立即安装到「更多」的已安装扩展区，随时可在扩展中心卸载或调整字段。'
                : '批准后仅创建自定义扩展定义，暂不安装，可在行业扩展中心随时安装。'
              : p.op === 'install'
                ? '批准后将启用该扩展的页面与本机后端接口。'
                : p.op === 'uninstall'
                  ? p.changes.purgeData
                    ? '批准后将卸载并永久清除该模块的数据。'
                    : '批准后将隐藏入口并保留数据。'
                  : p.op === 'delete'
                    ? '批准后将永久删除该自定义扩展和全部记录，无法撤销。'
                    : '批准后将更新该自定义扩展。'
            : p.kind === 'task' && p.op === 'cancel' && p.changes.repeatScope === 'series'
              ? '停止本次及后续已取消待办尚未发出的提醒。'
              : p.kind === 'project'
                ? '不连带取消或删除任何待办。'
                : p.kind === 'memory'
                  ? '只影响之后相关对话的记忆检索，保留原始对话。'
                  : p.kind === 'task' && ['cancel', 'complete', 'delete'].includes(p.op)
                    ? '停止此待办未发送的提醒。'
                    : p.changes.customFields
                      ? '按名称复用字段，新名称会加入字段管理。移除单人的值会保留字段定义。'
                      : p.kind === 'person'
                        ? '只会建立获批的关系。'
                        : p.changes.remindAt
                          ? '批准后才会安排本机通知。'
                          : impact || '仅影响这一条记录。'}
        </p>
        {p.guards.related?.map((m) => (
          <p key={m.id}>相关偏好 · {m.title}</p>
        ))}
      </details>
      {stale && (
        <div className="warning">
          {categoryChanged(p, lookup)
            ? '原分类「' + p.guards.categoryPath + '」已变化，请核对分类后重新生成。'
            : '目标已变化，请重新生成提案。'}
          {p.kind === 'person' && record && (
            <ContactFieldChanges before={p.before?.customFields} after={record.customFields} />
          )}
          {changedKeys.map((k) => (
            <div key={k}>
              {fieldNames[k]}由「{showValue(k, p.before[k], lookup, p.before)}」变为「
              {showValue(k, record[k], lookup, record)}」
            </div>
          ))}
        </div>
      )}
      {p.error && <div className="warning">{p.error}</div>}
      {p.status === 'pending' && (
        <>
          {p.guards.reviewReason && <div className="notice">未自动执行。{p.guards.reviewReason}</div>}
          {p.guards.duplicates.map((d) => (
            <div key={d.id} className="notice">
              已有同名同时间待办{' '}
              <button className="link" onClick={() => open(d.id)}>
                查看「{d.title}」
              </button>
            </div>
          ))}
          <div className="actions">
            <button className="outline" disabled={!!deciding} onClick={() => decide(p, 'reject')}>
              {p.guards.duplicates.length ? '复用已有，拒绝新增' : '拒绝'}
            </button>
            <button
              className={coupled ? 'outline' : 'primary'}
              disabled={!!deciding || !!stale || blocked}
              onClick={() => decide(p, 'approve')}
            >
              {busy ? (
                <>
                  <Busy />
                  执行中
                </>
              ) : (
                <>
                  <Check size={16} />
                  {p.kind === 'extension' && p.op === 'create' && p.changes?.autoInstall !== false
                    ? '批准并安装'
                    : p.kind === 'extension' && p.op === 'install'
                      ? '批准安装'
                      : p.guards.duplicates.length
                        ? '批准另建'
                        : '批准'}
                </>
              )}
            </button>
            {coupled && (
              <button className="primary" disabled={!!deciding || !!stale} onClick={() => decide(p, 'pair')}>
                两项一起批准
              </button>
            )}
          </div>
        </>
      )}
      {p.receipt && (
        <div className="line meta">
          <span>
            {formatDate(p.receipt.createdAt, true)} · 回执 {p.receipt.id.slice(0, 8)}
          </span>
          {p.kind === 'extension' ? (
            p.receipt.after?.route && p.receipt.after?.installed !== false && !p.receipt.after?.deleted ? (
              <button className="link" onClick={() => go(p.receipt.after.route)}>
                打开扩展工作台 <ArrowUpRight size={15} />
              </button>
            ) : (
              <button className="link" onClick={() => go('modules')}>
                前往扩展中心 <ArrowUpRight size={15} />
              </button>
            )
          ) : (
            <button className="link" onClick={() => open(p.receipt.targetId)}>
              查看记录 <ArrowUpRight size={15} />
            </button>
          )}
        </div>
      )}
    </section>
  )
}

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
    setDraft,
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
  const bottom = useRef(null)
  const conversations = only
    ? data.conversations.filter((c) => pending.some((p) => p.conversationId === c.id))
    : activeThread
      ? data.conversations.filter((c) => c.threadId === activeThread.id)
      : []
  // Bridge the round trip to /state with the submitted text. Once the
  // server appends a turn, use its attachment metadata and status instead.
  if (!only && outgoingTurn && conversations.at(-1)?.id === outgoingTurn.after) {
    conversations.push({
      ...outgoingTurn,
      threadId: activeThread?.id,
      status: 'generating',
      progress: attachments.progress,
      candidates: [],
    })
  }
  const selection = useApprovals(conversations)
  const returnThreadId = only && threads.find((t) => t.id === segmentId)?.id
  const currentProviderId = (override || data.defaults)?.provider || activeThread?.provider || 'codex'
  const currentProvider = providerInfo(currentProviderId)
  const activeSessionId = activeThread
    ? activeThread.cliSessions?.[currentProviderId] ||
      (activeThread.provider === currentProviderId ? activeThread.cliSessionId : null)
    : null
  const threadById = new Map(threads.map((t) => [t.id, t]))

  useEffect(() => {
    if (only || selection.ids.size) return
    const item =
      (routeProposal && document.getElementById('p-' + routeProposal.id)) ||
      (segmentId && document.getElementById('turn-' + segmentId))
    // A long batch can fill several screens. Land on its result before the first card.
    const result = (item || bottom.current?.previousElementSibling)?.querySelector('.proposal-feedback')
    if (result) result.scrollIntoView({ block: 'start' })
    else if (item) item.scrollIntoView({ block: 'center' })
    else if (conversations.length) bottom.current?.scrollIntoView({ block: 'end' })
  }, [route, segmentId, activeThread?.id, conversations.length, conversations.at(-1)?.status])

  function copySessionId(id) {
    if (!id) return
    navigator.clipboard?.writeText(id).then(
      () => toast('已复制会话 ID · ' + id.slice(0, 12)),
      () => toast('会话 ID：' + id),
    )
  }

  return (
      <div className="chat-page" inert={threadListOpen}>
        <div className="line chat-title lens" data-lens="">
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
            {!only && <WorkspaceButton thread={activeThread} />}
            {!only && <AgentModePicker key={activeThread?.id || route} thread={activeThread} />}
            {!only && activeThread && mode.id === 'readonly' && (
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
            {!native && <ApprovalSettingsButton />}
            <button
              className={'outline ' + (only ? 'chosen' : '')}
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
              {only ? '返回对话' : '待审批 ' + pending.length}
            </button>
          </div>
        </div>
        {native ? (
          <React.Suspense fallback={<Busy />}>
            <NativeAgent
              key={activeThread.agentEpoch}
              thread={activeThread}
              onRecords={() => setRecordsEpoch(activeThread.agentEpoch)}
            />
          </React.Suspense>
        ) : (
          <>
            <ApprovalBar
              selection={selection}
              only={only}
              targetChanged={targetChanged}
              Changes={ProposalChanges}
            />
            <div
              className="transcript"
              role="region"
              aria-label={only ? '待审批内容' : '对话内容'}
              tabIndex={0}
              key={only ? 'approvals' : activeThread?.id}
            >
              {!conversations.length &&
                (only ? (
                  <Empty>没有待审批的提案。</Empty>
                ) : (
                  <div className="welcome">
                    <div className="welcome-logo" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </div>
                    <h2>
                      {activeThread && activeThread.title !== '新对话'
                        ? activeThread.title
                        : '今天想安排什么？'}
                    </h2>
                    <p>
                      {mode.id === 'work' && !recordsOnly
                        ? autoTools ? '已授权的工具将直接执行，可在审批设置中调整。' : '可搜索资料、使用技能和调用工具。每次写入前都会请你确认。'
                        : autoRecords ? '已授权的记录操作将自动执行，可在审批设置中调整。' : '每段对话独立保存，修改前会请你确认。'}
                    </p>
                    <div className="chat-starters">
                      {(mode.id === 'work' && !recordsOnly
                        ? [
                            [MessageSquare, '查询技能', '有哪些可用的本机技能？'],
                            [Bookmark, '查阅资料', '查阅挂载目录里的项目说明，列出文件来源'],
                            [ListChecks, '检查环境', '在第一个工作目录运行 ls，列出文件'],
                          ]
                        : [
                            [AlarmClock, '设个提醒', '明天上午十点提醒我给植物浇水'],
                            [Bookmark, '记住偏好', '以后旅行优先找地铁站附近的酒店'],
                            [ListChecks, '梳理今天', '今天有哪些待办？'],
                          ]
                      ).map(([Icon, label, s]) => (
                        <button
                          key={s}
                          className="example"
                          onClick={() => {
                            setDraft(s)
                            document.querySelector('.composer textarea')?.focus()
                          }}
                        >
                          <span className="starter-mark">
                            <Icon size={18} />
                          </span>
                          <strong>{label}</strong>
                          <span className="starter-prompt">{s}</span>
                          <ArrowUpRight className="starter-arrow" size={16} />
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              {conversations.map((c, index) => {
                const items = (only ? pending : data.proposals).filter((p) => p.conversationId === c.id)
                const hasFeedback =
                  c.status !== 'generating' && (c.proposalIssues?.length > 0 || c.proposalBatchCount > 1)
                // For a single partial result the server summary already states the retained count.
                const feedbackTitle = c.proposalIssues?.length && c.proposalBatchCount === 1 ? c.summary : null
                const allItems =
                  hasFeedback && only ? data.proposals.filter((p) => p.conversationId === c.id) : items
                const total = allItems.length
                const canRetry =
                  (!hasFeedback || allItems.every((p) => p.status === 'failed')) &&
                  (c.error ||
                    items.some(
                      (p) =>
                        p.status === 'failed' || (p.status === 'pending' && targetChanged(p, lookup, data)),
                    ))
                const autoCount = items.filter((p) => p.automatic && p.status === 'executed').length
                const manualCount = items.filter((p) => p.status === 'pending').length
                const turnThread = c.threadId ? threadById.get(c.threadId) : null
                const working = c.agentMode === 'work'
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
                        {c.selection && (
                          <div className="model-history" title="本轮请求设置">
                            {selectionName(c.selection)}
                            {working && ' · 工作助手'}
                          </div>
                        )}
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
                        {(working || inquiry) && c.status === 'generating' && activeThread ? (
                          <React.Suspense fallback={<Busy />}>
                            <WorkProgress thread={activeThread} inquiry={inquiry} />
                          </React.Suspense>
                        ) : c.status === 'generating' ? (
                          <div className="meta" role="status">
                            <Busy />{' '}
                            {c.progress != null && c.progress < 100
                              ? '正在上传附件 ' + c.progress + '%'
                              : c.progress === 100 || c.attachments?.some((item) => item.mode === 'pending')
                                ? '正在读取附件…'
                                : providerInfo(c.selection?.provider || (override || data.defaults)?.provider)
                                    .shortLabel + ' 正在理解本轮内容…'}
                          </div>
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
                            {!feedbackTitle && <div className="answer">{c.summary}</div>}
                            {autoCount > 0 && (
                              <div className="meta" role="status">
                                已自动执行 {autoCount} 项{manualCount > 0 && ' · 另有 ' + manualCount + ' 项待审批'}
                              </div>
                            )}
                            <NoteSources sources={c.noteSources} />
                            {!!c.summary && c.threadId && (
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
                        {c.candidates.map((id) => {
                          const r = lookup(id)
                          return (
                            r &&
                            !r.deletedAt && (
                              <button
                                className="example"
                                disabled={sending}
                                key={id}
                                onClick={() => send(c.text, id, c, c.threadId)}
                              >
                                <span>
                                  {r.title} ·{' '}
                                  {r.kind === 'person'
                                    ? [r.organization, r.jobTitle, formatDate(r.createdAt)]
                                        .filter(Boolean)
                                        .join(' · ')
                                    : r.kind === 'relation'
                                      ? [r.fromName, r.toName].join(' 与 ')
                                      : r.seriesId
                                        ? [
                                            r.kind === 'task' ? taskStatusText(r, data.today) : labels[r.status],
                                            r.planDate || r.occurrenceDate,
                                            r.planDate &&
                                              r.planDate !== r.occurrenceDate &&
                                              '原定 ' + r.occurrenceDate,
                                          ]
                                            .filter(Boolean)
                                            .join(' · ')
                                        : [
                                            r.goal || r.description || (r.kind === 'task' ? taskStatusText(r, data.today) : labels[r.status]),
                                            formatDate(r.createdAt),
                                          ].join(' · ')}{' '}
                                  · {id.slice(0, 8)}
                                </span>
                                <ArrowUpRight size={16} />
                              </button>
                            )
                          )
                        })}
                        <TurnSelection items={items} selection={selection} />
                        {items.map((p) => (
                          <Proposal p={p} key={p.id} selection={selection} />
                        ))}
                        {canRetry && (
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
                      </div>
                    </div>
                  </article>
                )
              })}
              <div ref={bottom} style={{ height: 12 }} />
            </div>
            {!only &&
              (() => {
                const mountedDirs = effectiveThreadWorkspaces(data.workspaceDirs || [], activeThread)
                return (
                  <div className="chat-bottom">
                    {mode.id !== 'readonly' && (
                      <div className="agent-lane">
                        <strong>{recordsOnly ? 'Soul Stack 记录提案' : '工作助手'}</strong>
                        <button
                          type="button"
                          className="link"
                          disabled={sending}
                          onClick={() => setRecordsEpoch(recordsOnly ? null : activeThread.agentEpoch)}
                        >
                          {recordsOnly ? '返回' + mode.label : '单独处理记录提案'}
                        </button>
                      </div>
                    )}
                    <Composer
                      key={activeThread?.id || route}
                      threadId={activeThread?.id || null}
                      recordsOnly={recordsOnly}
                    />
                    {mode.id === 'work' && !recordsOnly ? (
                      <p>
                        {autoTools ? '已授权工具自动执行' : '工具操作逐次确认'} ·{' '}
                        {autoRecords ? '已授权提案自动执行' : '业务提案单独审批'} · 语音仅使用只读助手
                      </p>
                    ) : (
                      <p>
                        由本机 {currentProvider.label} 在线理解
                        {activeSessionId
                          ? '（多轮会话 ' + activeSessionId.slice(0, 8) + '）'
                          : '（新会话）'}{' '}
                        ·{' '}
                        {mountedDirs.length
                          ? '只读挂载：' + mountedDirs.map((d) => d.label).join('、')
                          : '未挂载本地目录'}{' '}
                        · {autoRecords ? '已授权的记录操作自动执行' : '批准后才会更改记录'}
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
