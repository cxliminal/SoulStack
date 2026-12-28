import './material/library.css'
import { NoteClip, RelatedNotes } from './note-clip'
import { LiquidTabs } from './liquid'
import { FocusHistory } from './focus-history'
import { formatDuration } from '../shared/focus-summary.mjs'
import React, { useMemo, useEffect, useState } from 'react'
import {
  Plus,
  Timer,
  ArrowLeft,
  Pencil,
  Check,
  ChevronUp,
  ChevronDown,
  Pause,
  Play,
  BookOpenCheck,
  Lightbulb,
  CalendarDays,
  Clock,
  ExternalLink,
  MessageCircle,
  AlertTriangle,
  FileText,
  BrainCircuit,
  PanelRight,
} from 'lucide-react'
import { useStack, go, labels, Badge, Empty, Busy, api, formatDate } from './common'
import { Modal } from './page-shell'
import { QuickTask, TaskRow } from './task-row'
import { useVisitState } from './visit-state'
import { InlineRecordFiles, SentAttachments } from './attachments'
import { LearningHeatmapCard, PlanScheduleComparison } from './learning-activity'
import { planDetail } from './learning-overview.mjs'
import { lazyRoute } from './lazy-route.mjs'
import { hasEvidence, hasReflection } from '../shared/learning.mjs'
import './learning.css'

const LearningCardTab = lazyRoute(() => import('./learning-review'), 'LearningCardTab')
const LearningResourcesAndBlockersTab = lazyRoute(
  () => import('./learning-extras'),
  'LearningResourcesAndBlockersTab',
)

function CompleteGuardModal({ guard, onClose, onAddEvidence, onConfirm }) {
  const [busy, setBusy] = useState(false)
  if (!guard) return null
  return (
    <Modal title={`确认标记${labels[guard.record.kind]}为已完成？`} onClose={() => !busy && onClose()}>
      <div className="details">
        <div className="notice">
          <AlertTriangle size={15} /> {guard.reason}
        </div>
        <p className="meta">
          学习模块按真实进度记录完成情况。建议至少留存一条进度证据或复盘心得，也可以确认后直接完成。
        </p>
        <div className="actions">
          <button type="button" className="outline" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="button"
            className="outline"
            disabled={busy}
            onClick={() => {
              onClose()
              onAddEvidence()
            }}
          >
            先补记证据 / 心得
          </button>
          <button
            type="button"
            className="primary"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              try {
                await onConfirm()
                onClose()
              } finally {
                setBusy(false)
              }
            }}
          >
            {busy && <Busy />}
            仍标记为已完成
          </button>
        </div>
      </div>
    </Modal>
  )
}

export function LearningPlanDetail({ id, segmentId, memory, returnToList }) {
  const { data, workspaceLoading, live, lookup, edit, act, open, startDraft, refresh, toast } = useStack()
  const [tab, setTab] = useVisitState(memory, 'learningTab', 'roadmap')
  const [entryFilter, setEntryFilter] = useVisitState(memory, 'entryFilter', 'all')
  const [stageFilter, setStageFilter] = useVisitState(memory, 'stageFilter', '')
  const [guard, setGuard] = useState(null)
  const [reordering, setReordering] = useState(false)

  const plan = lookup(id)
  const available = plan?.kind === 'learningPlan' && !plan.deletedAt
  const detail = useMemo(
    () => (available ? planDetail(plan, live, data.focus, data.today) : null),
    [available, plan, live, data.focus, data.today],
  )
  useEffect(() => {
    if (!available || !segmentId || memory?.focusedStage === segmentId) return
    setTab('roadmap')
    const frame = requestAnimationFrame(() => {
      const target = document.querySelector('[data-stage-id="' + CSS.escape(segmentId) + '"]')
      if (target && memory) memory.focusedStage = segmentId
      target?.focus({ preventScroll: true })
      target?.scrollIntoView({ block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
  }, [id, segmentId, available, memory])
  if (!available) {
    return (
      <div className="learning-detail">
        <div className="learning-name">
          <button
            className="outline icon"
            aria-label="返回学习列表"
            title="返回学习列表"
            onClick={returnToList?.back || (() => go('learning'))}
          >
            <ArrowLeft size={17} />
          </button>
          <h1>学习计划</h1>
        </div>
        {workspaceLoading ? (
          <div className="empty" role="status">
            正在读取学习计划…
          </div>
        ) : (
          <Empty>未找到该学习计划，可能已移入回收站或已删除。</Empty>
        )}
      </div>
    )
  }

  const {
    stages,
    planTasks,
    planEntries,
    planCards,
    planResources,
    planBlockers,
    summary,
    focusById,
    byStage,
    unloggedFocus,
    unstagedTasks,
  } = detail
  const standaloneFocus =
    entryFilter === 'all' ? unloggedFocus.filter((s) => !stageFilter || s.stageId === stageFilter) : []

  function requestCompletePlan() {
    if (plan.status === 'completed') {
      act(plan, 'update', { status: 'active' })
      return
    }
    const issues = []
    if (summary.openTasksCount > 0) issues.push(`还有 ${summary.openTasksCount} 条学习待办尚未完成`)
    if (summary.evidenceCount === 0) issues.push('尚未记录任何进度证据或心得')
    if (issues.length) {
      setGuard({
        record: plan,
        reason: `当前${issues.join('，且')}。`,
        stageId: summary.activeStage?.id || null,
        onConfirm: () => act(plan, 'complete'),
      })
    } else {
      act(plan, 'complete')
    }
  }

  function requestToggleStage(stage) {
    if (stage.status === 'completed') {
      act(stage, 'update', { status: 'active' })
      return
    }
    const { tasks: stageTasks, entries: stageEntries } = byStage.get(stage.id)
    const openCount = stageTasks.filter((t) => t.status === 'active').length
    const stageEv = stageEntries.filter(hasEvidence).length
    const issues = []
    if (openCount > 0) issues.push(`本阶段还有 ${openCount} 条待办未完成`)
    if (stageEv === 0) issues.push('本阶段尚未记录进度证据')
    if (issues.length) {
      setGuard({
        record: stage,
        reason: `${issues.join('，且')}。`,
        stageId: stage.id,
        onConfirm: () => act(stage, 'complete'),
      })
    } else {
      act(stage, 'complete')
    }
  }

  async function moveStage(index, delta) {
    const target = index + delta
    if (reordering || target < 0 || target >= stages.length) return
    const next = [...stages]
    const [moved] = next.splice(index, 1)
    next.splice(target, 0, moved)
    setReordering(true)
    try {
      await api('learning/reorder-stages', { planId: plan.id, stageIds: next.map((s) => s.id) })
      await refresh()
    } catch (err) {
      toast(err.message)
      await refresh()
    } finally {
      setReordering(false)
    }
  }

  function launchFocus(extra = {}) {
    edit({ special: 'focusLaunch', initial: { planId: plan.id, ...extra } })
  }

  const visibleEntries = planEntries.filter((e) => {
    if (entryFilter === 'evidence' && !hasEvidence(e)) return false
    if (entryFilter === 'reflection' && !hasReflection(e)) return false
    if (stageFilter && e.stageId !== stageFilter) return false
    return true
  })

  return (
    <div className="learning-detail">
      <RelatedNotes route={'learning/' + plan.id} />
      <div className="line wrap learning-top-bar lens" data-lens="">
        <div className="learning-name">
          <button
            className="outline icon"
            aria-label="返回学习列表"
            title="返回学习列表"
            onClick={returnToList?.back || (() => go('learning'))}
          >
            <ArrowLeft size={17} />
          </button>
          <h1>{plan.title}</h1>
          <div className="learning-context">
            <Badge status={plan.status} />
            <NoteClip
              folder="学习"
              title={plan.title}
              route={'learning/' + plan.id}
              content={'# ' + plan.title + '\n\n## 学习笔记'}
              label="写学习笔记"
            />
          </div>
          <button
            className="outline icon learning-jump"
            title="查看建议与附件"
            aria-label="查看建议与附件"
            onClick={() => {
              const target = document.getElementById('plan-insights')
              target?.focus({ preventScroll: true })
              target?.scrollIntoView({
                block: 'start',
                behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth',
              })
            }}
          >
            <PanelRight size={17} />
          </button>
        </div>
        <div className="row wrap">
          <button className="outline" onClick={() => launchFocus({ stageId: summary.activeStage?.id || '' })}>
            <Timer size={15} />
            开启专注
          </button>
          <button
            className="outline"
            onClick={() =>
              edit({
                kind: 'learningEntry',
                planId: plan.id,
                stageId: summary.activeStage?.id || null,
                studiedOn: data.today,
              })
            }
          >
            <BookOpenCheck size={15} />
            记录证据 / 心得
          </button>
          <button className="outline" onClick={() => edit(plan)}>
            <Pencil size={15} />
            编辑计划
          </button>
        </div>
      </div>

      <section className="learning-header-card" data-lens="">
        <div className="line wrap">
          <div className="plan-intro">
            {plan.goal && <p>{plan.goal}</p>}
            <div className="learning-dates-row">
              <span>
                <CalendarDays size={14} />
                <strong>
                  {plan.startDate || '未设开始'} 至 {plan.targetDate || '未设目标'}
                </strong>
              </span>
              {plan.completedAt && <span>完成于 {formatDate(plan.completedAt, true)}</span>}
              {summary.lastStudiedOn && <span>最近学习 {summary.lastStudiedOn}</span>}
              {(plan.weeklyGoalMinutes || plan.weeklyGoalDays) && (
                <span>
                  <Clock size={14} /> 本周投入 {formatDuration(summary.weekMinutes)}
                  {plan.weeklyGoalMinutes ? ' / 目标 ' + formatDuration(plan.weeklyGoalMinutes) : ''}
                  {plan.weeklyGoalDays ? ' · ' + summary.weekDays + '/' + plan.weeklyGoalDays + ' 天' : ''}
                </span>
              )}
            </div>
          </div>
          <div className="row wrap">
            {plan.status === 'active' && (
              <button className="outline" onClick={() => act(plan, 'update', { status: 'paused' })}>
                <Pause size={14} />
                暂停
              </button>
            )}
            {plan.status === 'paused' && (
              <button className="outline" onClick={() => act(plan, 'update', { status: 'active' })}>
                <Play size={14} />
                恢复进行中
              </button>
            )}
            {['active', 'paused'].includes(plan.status) && (
              <button className="primary" onClick={requestCompletePlan}>
                <Check size={15} />
                标记完成
              </button>
            )}
          </div>
        </div>

        {plan.description && (
          <p className="meta" style={{ whiteSpace: 'pre-wrap' }}>
            {plan.description}
          </p>
        )}
        <div className="plan-metrics">
          <div>
            已完成阶段
            <strong>
              {summary.completedStages}
              <small> / {summary.totalStages}</small>
            </strong>
          </div>
          <div>
            已完成待办
            <strong>
              {summary.completedTasks}
              <small> / {summary.totalTasks}</small>
            </strong>
          </div>
          <div>
            进度证据
            <strong>
              {summary.evidenceCount}
              <small> 条</small>
            </strong>
          </div>
          <div>
            学习心得
            <strong>
              {summary.reflectionCount}
              <small> 条</small>
            </strong>
          </div>
          <div>
            累计投入<strong>{formatDuration(summary.totalMinutes)}</strong>
          </div>
        </div>
      </section>
      <div className="plan-layout">
        <div className="learning-work">
          <div className="learning-tabs-bar" data-lens="">
            <LiquidTabs className="tabs" aria-label="学习计划内容">
              <button className={tab === 'roadmap' ? 'chosen' : ''} onClick={() => setTab('roadmap')}>
                路线图（{stages.length} 阶段 · {planTasks.length} 待办）
              </button>
              <button className={tab === 'entries' ? 'chosen' : ''} onClick={() => setTab('entries')}>
                证据与心得（{planEntries.length}）
              </button>
              <button className={tab === 'review' ? 'chosen' : ''} onClick={() => setTab('review')}>
                间隔复习（{planCards.length}
                {summary.dueCardsCount > 0 ? ` · ${summary.dueCardsCount} 到期` : ''}）
              </button>
              <button className={tab === 'extras' ? 'chosen' : ''} onClick={() => setTab('extras')}>
                资料与卡点（{planResources.length + planBlockers.filter((b) => b.status === 'open').length}）
              </button>
            </LiquidTabs>
            {tab === 'roadmap' && (
              <button className="outline" onClick={() => edit({ kind: 'learningStage', planId: plan.id })}>
                <Plus size={15} />
                添加阶段
              </button>
            )}
            {tab === 'entries' && (
              <button
                className="primary"
                onClick={() =>
                  edit({
                    kind: 'learningEntry',
                    planId: plan.id,
                    stageId: stageFilter || summary.activeStage?.id || null,
                    studiedOn: data.today,
                  })
                }
              >
                <Plus size={15} />
                记录证据 / 心得
              </button>
            )}
          </div>

          {tab === 'roadmap' && (
            <div className="stage-list">
              {stages.map((stage, index) => {
                const { tasks: stageTasks, entries: stageEntries } = byStage.get(stage.id)
                const done = stage.status === 'completed'
                return (
                  <section
                    key={stage.id}
                    className={'stage-card' + (done ? ' completed' : '')}
                    data-stage-id={stage.id}
                    tabIndex={-1}
                    aria-label={stage.title}
                  >
                    <div className="stage-head">
                      <div className="stage-head-left">
                        <button
                          className="check"
                          aria-label={(done ? '重新开启' : '完成') + stage.title}
                          onClick={() => requestToggleStage(stage)}
                        >
                          {done && <Check size={13} strokeWidth={3} />}
                        </button>
                        <div>
                          <div className="row wrap">
                            <span className="stage-num">阶段 {index + 1}</span>
                            <strong>{stage.title}</strong>
                            <Badge status={stage.status} />
                          </div>
                          {stage.goal && <p className="meta">{stage.goal}</p>}
                          <div className="meta">
                            {(stage.startDate || stage.targetDate) && (
                              <span>
                                计划 {stage.startDate || '—'} ~ {stage.targetDate || '—'}
                              </span>
                            )}
                            {stage.completedAt && <span>实际完成 {formatDate(stage.completedAt)}</span>}
                            <span>证据/心得 {stageEntries.length} 条</span>
                          </div>
                        </div>
                      </div>
                      <div className="stage-actions">
                        <button
                          className="icon"
                          title="上移阶段"
                          aria-label={'上移' + stage.title}
                          disabled={reordering || index === 0}
                          onClick={() => moveStage(index, -1)}
                        >
                          <ChevronUp size={16} />
                        </button>
                        <button
                          className="icon"
                          title="下移阶段"
                          aria-label={'下移' + stage.title}
                          disabled={reordering || index === stages.length - 1}
                          onClick={() => moveStage(index, 1)}
                        >
                          <ChevronDown size={16} />
                        </button>
                        <button
                          className="icon"
                          title="为本阶段记录证据或心得"
                          aria-label={'为' + stage.title + '记录证据'}
                          onClick={() =>
                            edit({
                              kind: 'learningEntry',
                              planId: plan.id,
                              stageId: stage.id,
                              studiedOn: data.today,
                            })
                          }
                        >
                          <FileText size={15} />
                        </button>
                        <button
                          className="icon"
                          title="编辑阶段"
                          aria-label={'编辑' + stage.title}
                          onClick={() => edit(stage)}
                        >
                          <Pencil size={15} />
                        </button>
                      </div>
                    </div>
                    <div className="stage-tasks">
                      {stageTasks.map((t) => (
                        <TaskRow key={t.id} r={t} hideProject />
                      ))}
                      <QuickTask memory={memory} learningPlanId={plan.id} stage={stage} />
                    </div>
                  </section>
                )
              })}

              <section className="stage-card">
                <div className="line">
                  <strong>未分阶段待办</strong>
                  <span className="meta">{unstagedTasks.length} 条</span>
                </div>
                <div className="stage-tasks">
                  {unstagedTasks.map((t) => (
                    <TaskRow key={t.id} r={t} hideProject />
                  ))}
                  <QuickTask memory={memory} learningPlanId={plan.id} />
                </div>
              </section>
            </div>
          )}

          {tab === 'entries' && (
            <div className="entry-list">
              <div className="line wrap">
                <LiquidTabs className="tabs">
                  {[
                    ['all', '全部'],
                    ['evidence', '进度证据'],
                    ['reflection', '心得体会'],
                  ].map(([key, label]) => (
                    <button
                      key={key}
                      className={entryFilter === key ? 'chosen' : ''}
                      onClick={() => setEntryFilter(key)}
                    >
                      {label}
                    </button>
                  ))}
                </LiquidTabs>
                {stages.length > 0 && (
                  <select
                    aria-label="按阶段筛选学习记录"
                    style={{ width: 'auto', minWidth: 160 }}
                    value={stageFilter}
                    onChange={(e) => setStageFilter(e.target.value)}
                  >
                    <option value="">全部阶段</option>
                    {stages.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title}
                      </option>
                    ))}
                  </select>
                )}
              </div>

              {standaloneFocus.length > 0 && (
                <div className="unlogged-focus-box">
                  <strong>专注记录 · {standaloneFocus.length} 次</strong>
                  <FocusHistory key={id + stageFilter} sessions={standaloneFocus} />
                </div>
              )}

              {visibleEntries.length > 0
                ? visibleEntries.map((entry) => {
                    const session = focusById.get(entry.focusSessionId)
                    const stage = entry.stageId && lookup(entry.stageId)
                    const task = entry.taskId && lookup(entry.taskId)
                    return (
                      <article key={entry.id} className="entry-card" data-entry-id={entry.id}>
                        <div className="entry-head">
                          <div>
                            <div className="row wrap">
                              <Badge status={entry.entryType} />
                              <strong>{entry.title}</strong>
                            </div>
                            <div className="meta">
                              <span>实际学习日 {entry.studiedOn}</span>
                              {session && (
                                <button
                                  type="button"
                                  className="link"
                                  data-session-id={session.id}
                                  onClick={() => edit({ special: 'focusSettle', session })}
                                >
                                  <Timer size={14} />
                                  查看复盘
                                </button>
                              )}
                              {entry.durationMinutes && (
                                <span>投入 {formatDuration(entry.durationMinutes)}</span>
                              )}
                              {stage && <span>阶段：{stage.title}</span>}
                              {task && (
                                <button className="link" onClick={() => open(task.id)}>
                                  待办：{task.title}
                                </button>
                              )}
                            </div>
                          </div>
                          <button
                            className="icon"
                            title="编辑学习记录"
                            aria-label={'编辑' + entry.title}
                            onClick={() => edit(entry)}
                          >
                            <Pencil size={15} />
                          </button>
                        </div>

                        {(entry.evidenceText || entry.evidenceUrl) && (
                          <div className="entry-section">
                            <small>进度证据</small>
                            {entry.evidenceText && <div className="entry-body">{entry.evidenceText}</div>}
                            {entry.evidenceUrl && (
                              <a
                                className="entry-url"
                                href={entry.evidenceUrl}
                                target="_blank"
                                rel="noreferrer"
                              >
                                <ExternalLink size={14} />
                                {entry.evidenceUrl}
                              </a>
                            )}
                          </div>
                        )}

                        {entry.reflection && (
                          <div className="entry-section">
                            <small>心得体会</small>
                            <div className="entry-body">{entry.reflection}</div>
                          </div>
                        )}

                        {entry.attachments?.length > 0 && <SentAttachments items={entry.attachments} />}
                      </article>
                    )
                  })
                : !standaloneFocus.length && (
                    <Empty>暂无符合条件的学习记录。点击「记录证据 / 心得」可手动添加。</Empty>
                  )}

              <PlanScheduleComparison stages={stages} />
              <LearningHeatmapCard planId={plan.id} collapsible />
            </div>
          )}

          <React.Suspense fallback={<Busy />}>
            {tab === 'review' && <LearningCardTab plan={plan} stages={stages} />}
            {tab === 'extras' && <LearningResourcesAndBlockersTab plan={plan} stages={stages} />}
          </React.Suspense>
        </div>
        <aside id="plan-insights" tabIndex={-1} aria-label="建议与附件" className="learning-side">
          {summary.nextSteps.length > 0 && (
            <section className="next-steps-box" aria-label="下一步建议">
              <div className="next-steps-head">
                <span className="row">
                  <Lightbulb size={16} />
                  下一步建议
                </span>
                <button
                  className="link"
                  onClick={() => {
                    startDraft(`查看学习计划「${plan.title}」的当前进度，并建议我下一步怎么安排`)
                  }}
                >
                  <MessageCircle size={14} />
                  询问建议
                </button>
              </div>
              {summary.nextSteps.map((step, i) => (
                <div className="next-step-item" key={step.kind + '-' + i}>
                  <div className="next-step-copy">
                    <strong>{step.title}</strong>
                    <span>{step.detail}</span>
                  </div>
                  <div className="row wrap">
                    {step.taskId && (
                      <>
                        <button
                          className="primary"
                          onClick={() => launchFocus({ stageId: step.stageId || '', taskId: step.taskId })}
                        >
                          <Timer size={14} />
                          专注推进
                        </button>
                        <button className="outline" onClick={() => open(step.taskId)}>
                          查看待办
                        </button>
                      </>
                    )}
                    {step.kind === 'add_stage' && (
                      <button
                        className="primary"
                        onClick={() => edit({ kind: 'learningStage', planId: plan.id })}
                      >
                        添加阶段
                      </button>
                    )}
                    {step.kind === 'add_task' && (
                      <button
                        className="primary"
                        onClick={() =>
                          edit({
                            kind: 'task',
                            learningPlanId: plan.id,
                            learningStageId: step.stageId || null,
                          })
                        }
                      >
                        添加学习待办
                      </button>
                    )}
                    {step.kind === 'add_evidence' && (
                      <button
                        className="primary"
                        onClick={() =>
                          edit({
                            kind: 'learningEntry',
                            planId: plan.id,
                            stageId: step.stageId || null,
                            studiedOn: data.today,
                          })
                        }
                      >
                        去补记
                      </button>
                    )}
                    {step.kind === 'resume_focus' && (
                      <button
                        className="primary"
                        onClick={() => launchFocus({ stageId: step.stageId || '' })}
                      >
                        开启 25 分钟番茄钟
                      </button>
                    )}
                    {step.kind === 'review_cards' && (
                      <button
                        className="primary"
                        onClick={() => edit({ special: 'reviewQueue', planId: plan.id })}
                      >
                        <BrainCircuit size={14} />
                        开始复习
                      </button>
                    )}
                    {step.kind === 'resolve_blocker' && (
                      <button className="primary" onClick={() => setTab('extras')}>
                        查看卡点
                      </button>
                    )}
                    {step.kind === 'resume_plan' && (
                      <button className="primary" onClick={() => act(plan, 'update', { status: 'active' })}>
                        恢复学习计划
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </section>
          )}

          <InlineRecordFiles record={plan} />
        </aside>
      </div>
      <CompleteGuardModal
        guard={guard}
        onClose={() => setGuard(null)}
        onAddEvidence={() =>
          edit({
            kind: 'learningEntry',
            planId: plan.id,
            stageId: guard?.stageId || null,
            studiedOn: data.today,
          })
        }
        onConfirm={guard?.onConfirm}
      />
    </div>
  )
}
