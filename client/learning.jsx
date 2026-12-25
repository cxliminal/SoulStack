import { NoteClip, RelatedNotes } from './note-clip'
import { LiquidTabs } from './liquid'
import { TemporalField } from './temporal-field'
import { focusDay } from '../shared/learning.mjs'
import { FocusHistory, completedFocus, focusDuration, totalFocusSeconds } from './focus-history'
import React, { useEffect, useState } from 'react'
import {
  GraduationCap,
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
  Sparkles,
  Trash2,
  Search,
  AlertTriangle,
  FileText,
  BrainCircuit,
  PanelRight,
  Settings,
} from 'lucide-react'
import {
  useStack,
  go,
  labels,
  Badge,
  Empty,
  Modal,
  EditorForm,
  Busy,
  api,
  formatDate,
  shortDate,
} from './common'
import { TaskRow } from './lists'
import { InlineRecordFiles, RecordAttachments, SentAttachments, useRecordAttachmentDraft } from './attachments'
import { LearningCardTab } from './learning-review'
import {
  LearningHeatmapCard,
  LearningResourcesAndBlockersTab,
  PlanScheduleComparison,
} from './learning-extras'
import {
  computePlanSummary,
  formatDuration,
  hasEvidence,
  hasReflection,
  learningTemplates,
  reflectionTemplate,
} from '../shared/learning.mjs'
import { isCardDue } from '../shared/spaced-repetition.mjs'
import './learning.css'

const statusTabs = {
  active: '进行中',
  paused: '已暂停',
  completed: '已完成',
  cancelled: '已取消',
  all: '全部',
}

function QuickStageTask({ planId, stageId = null, placeholder = '添加本阶段待办' }) {
  const { write, toast, edit } = useStack()
  const [value, setValue] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e) {
    e.preventDefault()
    if (!value.trim() || busy) return
    setBusy(true)
    try {
      await write({ kind: 'task' }, 'create', {
        title: value.trim(),
        learningPlanId: planId,
        learningStageId: stageId,
      })
      setValue('')
    } catch (err) {
      toast(err.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="quick" onSubmit={submit}>
      <button
        type="button"
        className="icon"
        title="填写学习待办详情"
        onClick={() =>
          edit({ kind: 'task', title: value, learningPlanId: planId, learningStageId: stageId })
        }
      >
        <Plus size={17} />
      </button>
      <input
        value={value}
        maxLength={500}
        aria-label={placeholder}
        placeholder={placeholder}
        onChange={(e) => setValue(e.target.value)}
      />
      {value.trim() && (
        <button className="link" disabled={busy}>
          添加
        </button>
      )}
    </form>
  )
}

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

function LearningOverview({ autoOpenReview = false }) {
  const { data, live, edit } = useStack()
  const [tab, setTab] = useState('active')
  const [query, setQuery] = useState('')
  useEffect(() => {
    if (autoOpenReview) edit({ special: 'reviewQueue', planId: null })
  }, [autoOpenReview])
  const plans = live.filter((r) => r.kind === 'learningPlan')
  const stages = live.filter((r) => r.kind === 'learningStage')
  const tasks = live.filter((r) => r.kind === 'task')
  const entries = live.filter((r) => r.kind === 'learningEntry')
  const cards = live.filter((r) => r.kind === 'learningCard')
  const blockers = live.filter((r) => r.kind === 'learningBlocker')
  const dueCards = cards.filter((c) => isCardDue(c, data.today))
  const focusRecent = completedFocus(data.focus)

  const q = query.trim().toLowerCase()
  const filtered = plans.filter((p) => {
    if (tab !== 'all' && p.status !== tab) return false
    if (!q) return true
    return [p.title, p.goal, p.description].some((s) => s?.toLowerCase().includes(q))
  })

  const activeCount = plans.filter((p) => p.status === 'active').length
  const planIds = new Set(plans.map((p) => p.id))
  const loggedIds = new Set(entries.filter((e) => planIds.has(e.planId)).map((e) => e.focusSessionId).filter(Boolean))
  // An older learning entry may reference a timer originally launched without a plan.
  // Count the actual session once, even when a copy also exists in learning.
  const todayFocus = focusRecent.filter(
    (s) => (planIds.has(s.planId) || loggedIds.has(s.id)) && focusDay(s) === data.today,
  )
  const reviewCfg = data.learningReview?.config

  function startFocus() {
    edit({ special: 'focusLaunch', initial: {} })
  }

  return (
    <div className="learning-overview">
      <div className="line page-heading glass-heading lens" data-lens="">
        <h1>学习</h1>
        <div className="row wrap">
          <button
            className="outline"
            onClick={() => edit({ special: 'reviewSettings' })}
            title="设置每日复习提醒"
          >
            <Settings size={15} />
            复习提醒
          </button>
          <button className="outline" onClick={startFocus}>
            <Timer size={16} />
            开启专注
          </button>
          <button className="primary" onClick={() => edit({ kind: 'learningPlan' })}>
            <Plus size={17} />
            新建学习计划
          </button>
        </div>
      </div>

      <div className="learning-pulse">
      <section className="learning-summary-strip" data-lens="" aria-label="学习概览">
        <div className="learning-stat-card">
          <span className="stat-label">
            <BrainCircuit size={14} /> 今日待复习
          </span>
          <div className="line">
            <span className="stat-value">{dueCards.length} 张</span>
            {dueCards.length > 0 && (
              <button
                className="primary"
                style={{ padding: '5px 10px', fontSize: 13, borderRadius: 9 }}
                onClick={() => edit({ special: 'reviewQueue', planId: null })}
              >
                开始复习
              </button>
            )}
          </div>
          <span className="stat-sub">
            共 {cards.length} 张卡片 ·{' '}
            {reviewCfg?.enabled ? `每日 ${reviewCfg.time} 提醒` : '每日提醒已关闭'}
          </span>
        </div>
        <div className="learning-stat-card">
          <span className="stat-label">
            <Timer size={14} /> 今日学习专注
          </span>
          <span className="stat-value">{focusDuration(totalFocusSeconds(todayFocus))}</span>
          <span className="stat-sub">
            {todayFocus.length ? '完成 ' + todayFocus.length + ' 次学习专注' : '关联学习计划的专注会统计在这里'}
          </span>
        </div>
        <div className="learning-stat-card">
          <span className="stat-label">
            <GraduationCap size={14} /> 进行中的计划
          </span>
          <span className="stat-value">{activeCount} 个</span>
          <span className="stat-sub">
            共 {plans.length} 个计划 · {entries.length} 条证据与心得
          </span>
        </div>
      </section>

      <LearningHeatmapCard collapsible />
      </div>

      <div className="work-sheet learning-plans" data-lens="">
      <div className="line wrap">
        <LiquidTabs className="tabs">
          {Object.entries(statusTabs).map(([key, label]) => (
            <button key={key} className={tab === key ? 'chosen' : ''} onClick={() => setTab(key)}>
              {label}
            </button>
          ))}
        </LiquidTabs>
        <div className="searchbox" style={{ maxWidth: 260 }}>
          <Search size={16} />
          <input
            value={query}
            aria-label="搜索学习计划"
            placeholder="搜索学习计划或目标"
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      {filtered.length > 0 ? (
        <div className="learning-grid">
          {filtered.map((plan) => {
            const summary = computePlanSummary(plan, stages, tasks, entries, focusRecent, data.today, {
              cards,
              blockers,
            })
            const ratio = summary.totalTasks ? Math.round((summary.completedTasks / summary.totalTasks) * 100) : 0
            return (
              <button
                key={plan.id}
                className="learning-card"
                data-plan-id={plan.id}
                onClick={() => go('learning/' + plan.id)}
              >
                <div className="learning-card-head">
                  <span className="learning-card-title">{plan.title}</span>
                  <Badge status={plan.status} />
                </div>
                {plan.goal && <p className="learning-card-goal">{plan.goal}</p>}
                <div className="learning-progress-bar" aria-hidden="true">
                  <div
                    className={'learning-progress-fill' + (plan.status === 'completed' ? ' done' : '')}
                    style={{ width: `${plan.status === 'completed' ? 100 : ratio}%` }}
                  />
                </div>
                <div className="meta">
                  <span>
                    阶段 {summary.completedStages}/{summary.totalStages}
                  </span>
                  <span>
                    待办 {summary.completedTasks}/{summary.totalTasks}
                  </span>
                  <span>记录 {summary.entryCount} 条</span>
                  {summary.totalMinutes > 0 && <span>{formatDuration(summary.totalMinutes)}</span>}
                </div>
                <div className="meta">
                  {plan.targetDate && <span>目标 {plan.targetDate}</span>}
                  {summary.lastStudiedOn && <span>最近学习 {shortDate(summary.lastStudiedOn, data.today)}</span>}
                  {summary.activeStage && <span>当前：{summary.activeStage.title}</span>}
                </div>
                {summary.nextSteps[0] && (
                  <div className="learning-card-next">
                    <Lightbulb size={14} />
                    <span className="truncate">{summary.nextSteps[0].title}</span>
                  </div>
                )}
              </button>
            )
          })}
        </div>
      ) : (
        <Empty icon={q ? Search : GraduationCap} title={q ? '未找到匹配的学习计划' :
          tab==='active' ? '还没有进行中的学习计划' : '当前没有'+statusTabs[tab]+'的学习计划'}
          action={q ? <button className="outline" onClick={()=>setQuery('')}>清除搜索</button> :
          tab==='active' && <button className="outline" onClick={()=>edit({kind:'learningPlan'})}><Plus size={15}/>创建计划</button>}>
        </Empty>
      )}
      </div>
    </div>
  )
}

function LearningPlanDetail({ id, segmentId }) {
  const { data, live, lookup, edit, act, write, open, startDraft, refresh, toast } = useStack()
  const [tab, setTab] = useState('roadmap')
  const [entryFilter, setEntryFilter] = useState('all')
  const [stageFilter, setStageFilter] = useState('')
  const [guard, setGuard] = useState(null)
  const [reordering, setReordering] = useState(false)

  useEffect(() => {
    if (!segmentId) return
    setTab('roadmap')
    const frame = requestAnimationFrame(() =>
      document.querySelector('[data-stage-id="' + CSS.escape(segmentId) + '"]')?.scrollIntoView({ block: 'center' }),
    )
    return () => cancelAnimationFrame(frame)
  }, [id, segmentId])
  const plan = lookup(id)
  if (!plan || plan.kind !== 'learningPlan' || plan.deletedAt) {
    return (
      <div className="learning-detail">
        <div className="learning-name">
          <button
            className="outline icon"
            aria-label="返回学习列表"
            title="返回学习列表"
            onClick={() => go('learning')}
          >
            <ArrowLeft size={17} />
          </button>
          <h1>{plan.title}</h1>
          <Badge status={plan.status} />
          <NoteClip
            folder="学习"
            title={plan.title}
            route={'learning/' + plan.id}
            content={'# ' + plan.title + '\n\n## 学习笔记'}
            label="写学习笔记"
          />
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
        <Empty>未找到该学习计划，可能已移入回收站或已删除。</Empty>
      </div>
    )
  }

  const stages = live
    .filter((r) => r.kind === 'learningStage' && r.planId === plan.id)
    .sort((a, b) => a.ordinal - b.ordinal || String(a.createdAt).localeCompare(String(b.createdAt)))
  const planTasks = live.filter((r) => r.kind === 'task' && r.learningPlanId === plan.id)
  const planEntries = live
    .filter((r) => r.kind === 'learningEntry' && r.planId === plan.id)
    .sort(
      (a, b) =>
        String(b.studiedOn).localeCompare(String(a.studiedOn)) ||
        String(b.createdAt).localeCompare(String(a.createdAt)),
    )
  const planCards = live.filter((r) => r.kind === 'learningCard' && r.planId === plan.id)
  const planResources = live.filter((r) => r.kind === 'learningResource' && r.planId === plan.id)
  const planBlockers = live.filter((r) => r.kind === 'learningBlocker' && r.planId === plan.id)
  const focusRecent = completedFocus(data.focus)
  const summary = computePlanSummary(plan, stages, planTasks, planEntries, focusRecent, data.today, {
    cards: planCards,
    blockers: planBlockers,
  })
  const loggedIds = new Set(planEntries.map((e) => e.focusSessionId).filter(Boolean))
  const focusById = new Map(focusRecent.map((s) => [s.id, s]))
  const standaloneFocus = focusRecent.filter(
    (s) =>
      s.planId === plan.id &&
      !loggedIds.has(s.id) &&
      (!stageFilter || s.stageId === stageFilter) &&
      entryFilter === 'all',
  )

  const unstagedTasks = planTasks.filter(
    (t) => !t.learningStageId || !stages.some((s) => s.id === t.learningStageId),
  )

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
    const stageTasks = planTasks.filter((t) => t.learningStageId === stage.id)
    const openCount = stageTasks.filter((t) => t.status === 'active').length
    const stageEv = planEntries.filter((e) => e.stageId === stage.id && hasEvidence(e)).length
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
            onClick={() => go('learning')}
          >
            <ArrowLeft size={17} />
          </button>
          <h1>{plan.title}</h1>
          <Badge status={plan.status} />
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
            <LiquidTabs className="tabs">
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
                const stageTasks = planTasks.filter((t) => t.learningStageId === stage.id)
                const stageEntries = planEntries.filter((e) => e.stageId === stage.id)
                const done = stage.status === 'completed'
                return (
                  <section
                    key={stage.id}
                    className={'stage-card' + (done ? ' completed' : '')}
                    data-stage-id={stage.id}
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
                      <QuickStageTask
                        planId={plan.id}
                        stageId={stage.id}
                        placeholder={`给「${stage.title}」添加学习待办`}
                      />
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
                  <QuickStageTask planId={plan.id} stageId={null} placeholder="添加学习待办（不限阶段）" />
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

              {visibleEntries.length > 0 ? (
                visibleEntries.map((entry) => {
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
              ) : !standaloneFocus.length && (
                <Empty>暂无符合条件的学习记录。点击「记录证据 / 心得」可手动添加。</Empty>
              )}

              <PlanScheduleComparison stages={stages} />
              <LearningHeatmapCard planId={plan.id} collapsible />
            </div>
          )}

          {tab === 'review' && <LearningCardTab plan={plan} stages={stages} />}

          {tab === 'extras' && <LearningResourcesAndBlockersTab plan={plan} stages={stages} />}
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

export function LearningPage({ id, segmentId }) {
  if (id === 'review') return <LearningOverview autoOpenReview />
  return id ? <LearningPlanDetail id={id} segmentId={segmentId} /> : <LearningOverview />
}

export function LearningEditor({ record: r, onClose }) {
  const { kind, id } = r
  const { data, live, write, refresh, toast, startDraft } = useStack()
  const isPlan = kind === 'learningPlan'
  const isStage = kind === 'learningStage'
  const isEntry = kind === 'learningEntry'

  const plans = live.filter((item) => item.kind === 'learningPlan')
  const stages = live.filter((item) => item.kind === 'learningStage')
  const tasks = live.filter((item) => item.kind === 'task')

  const [templateId, setTemplateId] = useState('blank')
  const [form, setForm] = useState(() => {
    if (isPlan) {
      return {
        title: r.title || '',
        goal: r.goal || '',
        description: r.description || '',
        startDate: r.startDate || null,
        targetDate: r.targetDate || null,
        weeklyGoalMinutes: r.weeklyGoalMinutes ?? null,
        weeklyGoalDays: r.weeklyGoalDays ?? null,
        status: r.status || 'active',
      }
    }
    if (isStage) {
      return {
        title: r.title || '',
        goal: r.goal || '',
        planId: r.planId || plans[0]?.id || '',
        startDate: r.startDate || null,
        targetDate: r.targetDate || null,
        status: r.status || 'active',
      }
    }
    return {
      title: r.title || '',
      planId: r.planId || plans[0]?.id || '',
      stageId: r.stageId || null,
      taskId: r.taskId || null,
      entryType: r.entryType || 'both',
      studiedOn: r.studiedOn || data.today,
      durationMinutes: r.durationMinutes ?? null,
      evidenceText: r.evidenceText || '',
      evidenceUrl: r.evidenceUrl || '',
      reflection: r.reflection || '',
    }
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const files = useRecordAttachmentDraft(r.attachments)

  const setField = (k, v) => setForm((prev) => ({ ...prev, [k]: v }))
  const bind = (k, nullable = false) => ({
    value: form[k] ?? '',
    onChange: (e) => setField(k, e.target.value || (nullable ? null : '')),
  })

  const planStages = isEntry && form.planId ? stages.filter((s) => s.planId === form.planId) : []
  const planTasks = isEntry && form.planId ? tasks.filter((t) => t.learningPlanId === form.planId) : []

  async function save(e) {
    e.preventDefault()
    if (saving || files.reading) return
    setSaving(true)
    setError('')
    try {
      const changes = { ...form }
      if (isPlan) {
        changes.weeklyGoalMinutes =
          changes.weeklyGoalMinutes === '' || changes.weeklyGoalMinutes == null
            ? null
            : Number(changes.weeklyGoalMinutes)
        changes.weeklyGoalDays =
          changes.weeklyGoalDays === '' || changes.weeklyGoalDays == null
            ? null
            : Number(changes.weeklyGoalDays)
      }
      if (isEntry) {
        changes.durationMinutes =
          changes.durationMinutes === '' || changes.durationMinutes == null
            ? null
            : Number(changes.durationMinutes)
      }
      if (id) {
        for (const key in changes) {
          if (JSON.stringify(changes[key]) === JSON.stringify(r[key])) delete changes[key]
        }
        if (!Object.keys(changes).length && !files.added.length && !files.removed.length) {
          onClose()
          return
        }
      }
      if (isPlan && !id && templateId !== 'blank' && !files.added.length) {
        const res = await api('learning/plan-from-template', { templateId, changes })
        await refresh()
        toast(`已按模板创建学习计划 · ${res.record.title}（${res.stages.length} 个阶段）`)
        onClose()
        go('learning/' + res.record.id)
        return
      }
      const res = await write(
        r,
        id ? 'update' : 'create',
        changes,
        undefined,
        isPlan || isEntry ? files : undefined,
      )
      if (isPlan && !id && templateId !== 'blank' && res?.record?.id) {
        const tpl = learningTemplates.find((t) => t.id === templateId)
        for (const [index, s] of (tpl?.stages || []).entries()) {
          await write({ kind: 'learningStage' }, 'create', {
            planId: res.record.id,
            title: s.title,
            goal: s.goal,
            ordinal: index,
          })
        }
      }
      onClose()
      if (isPlan && !id && res?.record?.id) go('learning/' + res.record.id)
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
      files.setProgress(null)
    }
  }

  return (
    <Modal title={(id ? '编辑' : '新建') + labels[kind]} onClose={() => !saving && onClose()}>
      <EditorForm
        className="editor learning-editor"
        onSubmit={save}
        error={error}
        actions={
          <>
            {id && (
              <button
                type="button"
                className="danger quiet left"
                disabled={saving}
                onClick={async () => {
                  try {
                    await write(r, 'delete')
                    onClose()
                  } catch (err) {
                    setError(err.message)
                  }
                }}
              >
                <Trash2 size={15} />
                移入回收站
              </button>
            )}
            <button type="button" className="outline" disabled={saving} onClick={onClose}>
              取消
            </button>
            <button className="primary" disabled={saving || files.reading}>
              {saving && <Busy />}
              保存
            </button>
          </>
        }
      >
        {isPlan && !id && (
          <div>
            <small className="meta" style={{ display: 'block', marginBottom: 6 }}>
              起步模板（可选）
            </small>
            <div className="template-grid">
              {learningTemplates.map((t) => (
                <button
                  type="button"
                  key={t.id}
                  className={'template-card' + (templateId === t.id ? ' chosen' : '')}
                  onClick={() => setTemplateId(t.id)}
                >
                  <strong>{t.name}</strong>
                  <small>{t.hint}</small>
                </button>
              ))}
            </div>
          </div>
        )}

        <label>
          {isPlan ? '学习计划名称' : isStage ? '阶段名称' : '记录标题'}
          <input
            data-focus
            required
            maxLength={500}
            placeholder={
              isPlan ? '例如 Rust 系统编程入门' : isStage ? '例如 阶段一：所有权与借用' : '例如 完成第 3 章练习与复盘'
            }
            {...bind('title')}
          />
        </label>

        {(isPlan || isStage) && (
          <label>
            {isPlan ? '学习目标' : '阶段目标'}
            <input {...bind('goal')} placeholder="学完后希望具备什么能力或产出？" />
          </label>
        )}

        {isPlan && (
          <label>
            说明与参考思路
            <textarea rows={2} {...bind('description')} placeholder="补充学习范围、资料说明或节奏约定（选填）" />
          </label>
        )}

        <div className="field-grid">
          {isPlan && (
            <>
              <label>
                状态
                <select {...bind('status')}>
                  {['active', 'paused', 'completed', 'cancelled'].map((s) => (
                    <option key={s} value={s}>
                      {labels[s]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                计划开始日期
                <TemporalField type="date" {...bind('startDate', true)} />
              </label>
              <label>
                目标完成日期
                <TemporalField type="date" {...bind('targetDate', true)} />
              </label>
              <label>
                每周目标时长（分钟）
                <input
                  type="number"
                  min={1}
                  max={10080}
                  placeholder="例如 300"
                  value={form.weeklyGoalMinutes ?? ''}
                  onChange={(e) => setField('weeklyGoalMinutes', e.target.value ? Number(e.target.value) : null)}
                />
              </label>
              <label>
                每周目标天数
                <input
                  type="number"
                  min={1}
                  max={7}
                  placeholder="例如 4"
                  value={form.weeklyGoalDays ?? ''}
                  onChange={(e) => setField('weeklyGoalDays', e.target.value ? Number(e.target.value) : null)}
                />
              </label>
            </>
          )}

          {isStage && (
            <>
              <label>
                所属学习计划
                <select required {...bind('planId')}>
                  <option value="">请选择</option>
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                状态
                <select {...bind('status')}>
                  <option value="active">进行中</option>
                  <option value="completed">已完成</option>
                </select>
              </label>
              <label>
                计划开始日期
                <TemporalField type="date" {...bind('startDate', true)} />
              </label>
              <label>
                目标完成日期
                <TemporalField type="date" {...bind('targetDate', true)} />
              </label>
            </>
          )}

          {isEntry && (
            <>
              <label>
                所属学习计划
                <select
                  required
                  value={form.planId}
                  onChange={(e) => {
                    setField('planId', e.target.value)
                    setField('stageId', null)
                    setField('taskId', null)
                  }}
                >
                  <option value="">请选择</option>
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                记录类型
                <select {...bind('entryType')}>
                  <option value="both">证据与心得</option>
                  <option value="evidence">进度证据</option>
                  <option value="reflection">心得体会</option>
                </select>
              </label>
              <label>
                实际学习日期
                <TemporalField type="date" required {...bind('studiedOn')} />
              </label>
              <label>
                学习时长（分钟）
                <input
                  type="number"
                  min={1}
                  max={1440}
                  placeholder="例如 45"
                  value={form.durationMinutes ?? ''}
                  onChange={(e) => setField('durationMinutes', e.target.value ? Number(e.target.value) : null)}
                />
              </label>
              {planStages.length > 0 && (
                <label>
                  关联阶段
                  <select {...bind('stageId', true)}>
                    <option value="">不限定阶段</option>
                    {planStages.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {planTasks.length > 0 && (
                <label>
                  关联学习待办
                  <select {...bind('taskId', true)}>
                    <option value="">不限定待办</option>
                    {planTasks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}
        </div>

        {isEntry && (
          <>
            <label>
              进度证据（练习结果、完成章节、代码提交说明等）
              <textarea rows={2} {...bind('evidenceText')} placeholder="记录可验证的完成事实（选填）" />
            </label>
            <label>
              参考链接（选填）
              <input type="url" {...bind('evidenceUrl')} placeholder="https://..." />
            </label>
            <div className="field-block">
              <div className="line" style={{ marginBottom: 4 }}>
                <label htmlFor="learning-reflection-input" style={{ margin: 0 }}>
                  学习心得
                </label>
                <button
                  type="button"
                  className="link"
                  onClick={() =>
                    setField(
                      'reflection',
                      form.reflection.trim() ? form.reflection + '\n\n' + reflectionTemplate : reflectionTemplate,
                    )
                  }
                >
                  <Sparkles size={14} />
                  插入复盘模板
                </button>
              </div>
              <textarea
                id="learning-reflection-input"
                rows={4}
                {...bind('reflection')}
                placeholder="写下今天学到的核心理解、疑问或下次改进…"
              />
            </div>
          </>
        )}

        {(isPlan || isEntry) && <RecordAttachments kind={kind} draft={files} saving={saving} />}

        {id && (
          <div className="row wrap">
            <button
              type="button"
              className="link"
              onClick={() => {
                startDraft('修改' + labels[kind] + '「' + r.title + '」，')
                onClose()
              }}
            >
              <MessageCircle size={15} />
              在对话中修改
            </button>
          </div>
        )}
      </EditorForm>
    </Modal>
  )
}
