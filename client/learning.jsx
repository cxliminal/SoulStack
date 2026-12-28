import './material/library.css'
import { LiquidTabs } from './liquid'
import { focusDuration, totalFocusSeconds, formatDuration } from '../shared/focus-summary.mjs'
import React, { useMemo, useEffect } from 'react'
import { GraduationCap, Plus, Timer, Lightbulb, Search, BrainCircuit, Settings } from 'lucide-react'
import { useStack, go, Badge, Empty, shortDate } from './common'
import { LearningHeatmapCard } from './learning-activity'
import { learningOverview, matchingPlans } from './learning-overview.mjs'
import { useVisitState, useVisitScroll } from './visit-state'
import './learning.css'

const statusTabs = {
  active: '进行中',
  paused: '已暂停',
  completed: '已完成',
  cancelled: '已取消',
  all: '全部',
}

export function LearningOverview({ autoOpenReview = false, memory }) {
  const { data, live, edit } = useStack()
  const [tab, setTab] = useVisitState(memory, 'status', 'active')
  const [query, setQuery] = useVisitState(memory, 'query', '')
  useVisitScroll(memory)
  useEffect(() => {
    if (autoOpenReview) edit({ special: 'reviewQueue', planId: null })
  }, [autoOpenReview])
  const { rows, todayFocus, activeCount, entryCount, cardCount, dueCount } = useMemo(
    () => learningOverview(live, data.focus, data.today),
    [live, data.focus, data.today],
  )
  const filtered = useMemo(() => matchingPlans(rows, tab, query), [rows, tab, query])
  const q = query.trim()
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
              <span className="stat-value">{dueCount} 张</span>
              {dueCount > 0 && (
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
              共 {cardCount} 张卡片 · {reviewCfg?.enabled ? `每日 ${reviewCfg.time} 提醒` : '每日提醒已关闭'}
            </span>
          </div>
          <div className="learning-stat-card">
            <span className="stat-label">
              <Timer size={14} /> 今日学习专注
            </span>
            <span className="stat-value">{focusDuration(totalFocusSeconds(todayFocus))}</span>
            <span className="stat-sub">
              {todayFocus.length
                ? '完成 ' + todayFocus.length + ' 次学习专注'
                : '关联学习计划的专注会统计在这里'}
            </span>
          </div>
          <div className="learning-stat-card">
            <span className="stat-label">
              <GraduationCap size={14} /> 进行中的计划
            </span>
            <span className="stat-value">{activeCount} 个</span>
            <span className="stat-sub">
              共 {rows.length} 个计划 · {entryCount} 条证据与心得
            </span>
          </div>
        </section>

        <LearningHeatmapCard collapsible />
      </div>

      <div className="work-sheet learning-plans" data-lens="">
        <div className="line wrap">
          <LiquidTabs className="tabs" aria-label="学习计划状态">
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
              type="search"
              placeholder="搜索计划、目标或阶段"
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        </div>

        {filtered.length > 0 ? (
          <div className="learning-grid">
            {filtered.map(({ plan, summary, stage }) => {
              const ratio = summary.totalTasks
                ? Math.round((summary.completedTasks / summary.totalTasks) * 100)
                : 0
              return (
                <button
                  key={plan.id}
                  className="learning-card"
                  data-plan-id={plan.id}
                  onClick={() => go('learning/' + plan.id + (stage ? '/' + stage.id : ''))}
                >
                  <div className="learning-card-head">
                    <span className="learning-card-title">{plan.title}</span>
                    <Badge status={plan.status} />
                  </div>
                  {plan.goal && <p className="learning-card-goal">{plan.goal}</p>}
                  {stage && <span className="learning-card-stage truncate">定位阶段 · {stage.title}</span>}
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
                    {summary.lastStudiedOn && (
                      <span>最近学习 {shortDate(summary.lastStudiedOn, data.today)}</span>
                    )}
                    {summary.activeStage && summary.activeStage.id !== stage?.id && (
                      <span>当前：{summary.activeStage.title}</span>
                    )}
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
          <Empty
            icon={q ? Search : GraduationCap}
            title={
              q
                ? '未找到匹配的学习计划'
                : tab === 'all'
                  ? '还没有学习计划'
                  : '还没有' + statusTabs[tab] + '的学习计划'
            }
            action={
              q ? (
                <button className="outline" onClick={() => setQuery('')}>
                  清除搜索
                </button>
              ) : (
                (tab === 'active' || tab === 'all') && (
                  <button className="outline" onClick={() => edit({ kind: 'learningPlan' })}>
                    <Plus size={15} />
                    创建计划
                  </button>
                )
              )
            }
          />
        )}
      </div>
    </div>
  )
}
