import './material/library.css'
import { LiquidTabs } from './liquid'
import { TemporalField } from './temporal-field'
import React, { useEffect, useState } from 'react'
import {
  Plus,
  Play,
  Pause,
  Pencil,
  Trash2,
  CheckCheck,
  Archive,
  ArchiveRestore,
  Inbox,
  ListChecks,
  Clock,
  Sparkles,
  AlertCircle,
  MessageCircle,
  MailOpen,
  Mail,
  Undo2,
} from 'lucide-react'
import { Busy, Empty, api, useStack, labels, go, formatDate } from './common'
import { Modal, EditorForm } from './page-shell'
import { formatDuration } from '../shared/focus-summary.mjs'
import {
  automationTemplates,
  automationWindow,
  buildRRule,
  DATA_SCOPES,
  describeRRule,
  NOTIFICATION_POLICY_LABELS,
  parseRRule,
  SCOPE_LABELS,
  TIME_WINDOW_LABELS,
  WEEKDAY_NAMES,
  WEEKDAYS,
} from '../shared/automations.mjs'
import { providers } from '../shared/providers.mjs'
import './automations.css'

const runStatusLabels = {
  running: '运行中',
  completed: '已完成',
  needs_review: '待审批',
  failed: '失败',
  archived: '已归档',
}

function ReportMetrics({ metrics }) {
  if (!metrics || !Object.keys(metrics).length) return null
  const boxes = []
  if (metrics.tasks) {
    boxes.push({ label: '期内完成待办', value: `${metrics.tasks.completedInWindow} 条` })
    boxes.push({ label: '期内计划待办', value: `${metrics.tasks.plannedInWindow} 条` })
    boxes.push({ label: '当前逾期未完成', value: `${metrics.tasks.overdueOpen} 条` })
    if (metrics.tasks.cancelledInWindow > 0)
      boxes.push({ label: '期内取消待办', value: `${metrics.tasks.cancelledInWindow} 条` })
  }
  if (metrics.projects) {
    boxes.push({ label: '进行中项目', value: `${metrics.projects.active} 个` })
    if (metrics.projects.milestonesCompletedInWindow > 0)
      boxes.push({ label: '完成里程碑', value: `${metrics.projects.milestonesCompletedInWindow} 个` })
  }
  if (metrics.learning) {
    boxes.push({ label: '学习投入', value: formatDuration(metrics.learning.studyMinutesInWindow) })
    boxes.push({ label: '证据 / 心得', value: `${metrics.learning.entriesInWindow} 条` })
    boxes.push({ label: '今日到期复习卡', value: `${metrics.learning.dueCardsToday} 张` })
    if (metrics.learning.reviewsInWindow > 0)
      boxes.push({
        label: '期内复习正确率',
        value: `${metrics.learning.recallRateInWindow}%（${metrics.learning.reviewsInWindow} 次）`,
      })
    if (metrics.learning.openBlockers > 0)
      boxes.push({ label: '待解决卡点', value: `${metrics.learning.openBlockers} 个` })
  }
  if (metrics.people) {
    boxes.push({ label: '14 天内生日', value: `${metrics.people.upcomingBirthdays14d} 位` })
  }
  if (metrics.receipts) {
    boxes.push({ label: '操作回执', value: `${metrics.receipts.totalInWindow} 次` })
  }
  if (!boxes.length) return null
  return (
    <div className="auto-metrics-grid">
      {boxes.slice(0, 8).map((b, i) => (
        <div className="auto-metric-box" key={i}>
          <small>{b.label}</small>
          <strong>{b.value}</strong>
        </div>
      ))}
    </div>
  )
}

function RunCard({ run, expanded, onToggle, onRunAgain, runningId }) {
  const { open, refresh, toast } = useStack()
  const [busy, setBusy] = useState(false)
  const isUnread = !run.readAt && !run.archivedAt

  async function mutateRun(op) {
    if (busy) return
    setBusy(true)
    try {
      await api('automations/runs/' + run.id, { op })
      await refresh()
    } catch (err) {
      toast(err.message)
    } finally {
      setBusy(false)
    }
  }

  async function handleToggle() {
    onToggle()
    if (isUnread) {
      try {
        await api('automations/runs/' + run.id, { op: 'read' })
        await refresh()
      } catch {
        // Non-blocking
      }
    }
  }

  return (
    <article
      data-run-id={run.id}
      className={
        'auto-run-card ' +
        run.status +
        (isUnread ? ' unread' : '')
      }
    >
      <button type="button" className="auto-run-toggle" onClick={handleToggle}>
        <div className="line wrap">
          <div className="row wrap">
            {isUnread && <span className="unread-dot" aria-label="未读" />}
            <span className={'badge ' + run.status}>{runStatusLabels[run.status] || run.status}</span>
            <span className={'badge ' + run.automationKind}>
              {run.automationKind === 'heartbeat' ? '持续跟进' : '独立定时'}
            </span>
            <strong>{run.inboxTitle || run.automationName}</strong>
          </div>
          <span className="meta">
            {run.trigger === 'manual' ? '手动触发' : '定时触发'} · {formatDate(run.startedAt, true)}
          </span>
        </div>
        <p className="meta" style={{ color: 'var(--ink)' }}>
          {run.inboxSummary || (run.status === 'running' ? '正在执行定时任务规则…' : '')}
        </p>
        <div className="meta">
          <span>规则：{run.automationName}</span>
          {run.report?.window?.label && <span>周期：{run.report.window.label}</span>}
          {run.archivedReason === 'no_findings' && <span>无新发现 · 已自动归档</span>}
          {run.pendingProposals > 0 && <strong>· {run.pendingProposals} 项提案待审批</strong>}
        </div>
      </button>

      {expanded && (
        <div className="auto-report-panel">
          {run.error && (
            <div className="warning">
              <AlertCircle size={15} /> {run.error}
            </div>
          )}

          {run.pendingProposals > 0 && (
            <div className="auto-proposal-banner">
              <span>本次任务生成了 {run.pendingProposals} 项待审批提案，批准后才会写入业务数据。</span>
              <button type="button" className="primary" onClick={() => go('chat/pending')}>
                前往批量审批
              </button>
            </div>
          )}

          {run.report?.metrics && <ReportMetrics metrics={run.report.metrics} />}

          {run.report?.sections?.length > 0 && (
            <div className="auto-sections">
              {run.report.sections.map((sec, idx) => (
                <div className="auto-section-box" key={idx}>
                  <h4>{sec.heading}</h4>
                  <ul>
                    {sec.bullets.map((b, j) => (
                      <li key={j}>{b}</li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          )}

          {run.report?.sourceLinks?.length > 0 && (
            <div>
              <small className="meta" style={{ display: 'block', marginBottom: 6 }}>
                可追溯源记录（点击直达）
              </small>
              <div className="auto-sources">
                {run.report.sourceLinks.map((link) => (
                  <button
                    key={link.id}
                    type="button"
                    className="auto-source-chip"
                    onClick={() => open(link.id)}
                  >
                    <span>{labels[link.kind] || link.kind}</span>
                    <strong>{link.title}</strong>
                    {link.badge && <span className="meta">· {link.badge}</span>}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="line wrap">
            <div className="row wrap">
              {run.conversationId && (
                <button
                  type="button"
                  className="outline"
                  onClick={() => go('chat/' + run.conversationId)}
                >
                  <MessageCircle size={14} />
                  查看对话记录
                </button>
              )}
              <button
                type="button"
                className="outline"
                disabled={runningId === run.automationId}
                onClick={() => onRunAgain(run.automationId)}
              >
                {runningId === run.automationId ? <Busy /> : <Play size={14} />}
                再次运行
              </button>
            </div>
            <div className="row wrap">
              <button
                type="button"
                className="outline"
                disabled={busy}
                onClick={() => mutateRun(run.readAt ? 'unread' : 'read')}
              >
                {run.readAt ? <Mail size={14} /> : <MailOpen size={14} />}
                {run.readAt ? '标为未读' : '标为已读'}
              </button>
              <button
                type="button"
                className="outline"
                disabled={busy}
                onClick={() => mutateRun(run.archivedAt ? 'unarchive' : 'archive')}
              >
                {run.archivedAt ? <ArchiveRestore size={14} /> : <Archive size={14} />}
                {run.archivedAt ? '移回收件箱' : '归档'}
              </button>
            </div>
          </div>
        </div>
      )}
    </article>
  )
}

export function AutomationsPage({ id }) {
  const { data, edit, refresh, toast } = useStack()
  const [tab, setTab] = useState('inbox')
  const [inboxFilter, setInboxFilter] = useState('active')
  const [ruleFilter, setRuleFilter] = useState('')
  const [expandedId, setExpandedId] = useState(id || null)
  const [runningId, setRunningId] = useState(null)
  const [busyId, setBusyId] = useState(null)

  const auto = data.automations || { rules: [], runs: [], unreadCount: 0 }
  const liveRules = auto.rules.filter((r) => !r.deletedAt)
  const trashedRules = auto.rules.filter((r) => r.deletedAt)
  const runs = auto.runs || []

  useEffect(() => {
    if (!id) return
    const target = runs.find((r) => r.id === id)
    if (!target) return
    setTab('inbox')
    setRuleFilter('')
    if (target.archivedAt) setInboxFilter('all')
    else setInboxFilter('active')
    setExpandedId(id)
  }, [id, runs.length])

  const visibleRuns = runs.filter((r) => {
    if (ruleFilter && r.automationId !== ruleFilter) return false
    if (inboxFilter === 'active') return !r.archivedAt
    if (inboxFilter === 'unread') return !r.archivedAt && !r.readAt
    if (inboxFilter === 'needs_review') return r.status === 'needs_review' || r.pendingProposals > 0
    if (inboxFilter === 'archived') return Boolean(r.archivedAt)
    return true
  })

  async function runNow(ruleId) {
    if (runningId) return
    setRunningId(ruleId)
    try {
      const result = await api(`automations/${ruleId}/run`, {})
      await refresh()
      setTab('inbox')
      setInboxFilter(result.archivedAt ? 'all' : 'active')
      setExpandedId(result.id)
      toast(
        result.status === 'failed'
          ? `运行失败 · ${result.error}`
          : result.proposalCount > 0
            ? `已生成 ${result.proposalCount} 项待审批提案`
            : `已运行 · ${result.inboxTitle}`,
      )
    } catch (err) {
      toast(err.message)
    } finally {
      setRunningId(null)
    }
  }

  async function togglePause(rule) {
    if (busyId) return
    setBusyId(rule.id)
    try {
      await api('automations', {
        op: rule.status === 'active' ? 'pause' : 'resume',
        id: rule.id,
        version: rule.version,
      })
      await refresh()
      toast(rule.status === 'active' ? `已暂停 · ${rule.name}` : `已启用 · ${rule.name}`)
    } catch (err) {
      toast(err.message)
    } finally {
      setBusyId(null)
    }
  }

  async function restoreRule(rule) {
    if (busyId) return
    setBusyId(rule.id)
    try {
      await api('automations', { op: 'restore', id: rule.id, version: rule.version })
      await refresh()
      toast(`已恢复定时任务 · ${rule.name}`)
    } catch (err) {
      toast(err.message)
    } finally {
      setBusyId(null)
    }
  }

  async function markAllRead() {
    try {
      await api('automations/runs/all', { op: 'read_all' })
      await refresh()
      toast('收件箱已全部标为已读')
    } catch (err) {
      toast(err.message)
    }
  }

  return (
    <div className="automations-page">
      <div className="line page-heading glass-heading lens" data-lens="">
        <h1>定时任务</h1>
        <div className="row wrap">
          {auto.unreadCount > 0 && tab === 'inbox' && (
            <button className="outline" onClick={markAllRead}>
              <CheckCheck size={16} />
              全部已读
            </button>
          )}
          <button className="primary" onClick={() => edit({ special: 'automation', rule: null })}>
            <Plus size={17} />
            新建定时任务
          </button>
        </div>
      </div>

      <div className="work-sheet" data-lens="">
      <LiquidTabs className="tabs">
        <button className={tab === 'inbox' ? 'chosen' : ''} onClick={() => setTab('inbox')}>
          <Inbox size={15} />
          收件箱（{runs.filter((r) => !r.archivedAt).length}）
        </button>
        <button className={tab === 'rules' ? 'chosen' : ''} onClick={() => setTab('rules')}>
          <ListChecks size={15} />
          规则管理（{liveRules.length}）
        </button>
      </LiquidTabs>

      {tab === 'inbox' && (
        <>
          <div className="line wrap">
            <LiquidTabs className="tabs">
              {[
                ['active', '未归档'],
                ['unread', `未读 (${runs.filter((r) => !r.archivedAt && !r.readAt).length})`],
                ['needs_review', '待审批'],
                ['archived', '已归档'],
                ['all', '全部'],
              ].map(([k, label]) => (
                <button key={k} className={inboxFilter === k ? 'chosen' : ''} onClick={() => setInboxFilter(k)}>
                  {label}
                </button>
              ))}
            </LiquidTabs>
            {liveRules.length > 0 && (
              <select
                aria-label="按规则筛选"
                style={{ width: 'auto', minWidth: 170 }}
                value={ruleFilter}
                onChange={(e) => setRuleFilter(e.target.value)}
              >
                <option value="">全部定时任务规则</option>
                {liveRules.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            )}
          </div>

          {visibleRuns.length > 0 ? (
            <div className="auto-list">
              {visibleRuns.map((run) => (
                <RunCard
                  key={run.id}
                  run={run}
                  expanded={expandedId === run.id}
                  onToggle={() => setExpandedId((cur) => (cur === run.id ? null : run.id))}
                  onRunAgain={runNow}
                  runningId={runningId}
                />
              ))}
            </div>
          ) : (
            <Empty icon={Inbox} title={runs.length === 0 ? '收件箱还是空的' : '没有符合条件的运行记录'}
              action={runs.length===0 ? <button className="outline" onClick={()=>setTab('rules')}><ListChecks size={16}/>浏览定时任务模板</button>
               : inboxFilter!=='all' && <button className="outline" onClick={()=>setInboxFilter('all')}>显示全部记录</button>}>
              {runs.length===0 && '设置第一条规则，日报、周报和晨间简报会按时送到这里。'}
            </Empty>
          )}
        </>
      )}

      {tab === 'rules' && (
        <>
          <section>
            <div className="line" style={{ marginBottom: 8 }}>
              <strong className="row" style={{ fontSize: 14 }}>
                <Sparkles size={15} color="var(--purple)" />
                一键起步模板（含自动报表与个人管理巡检）
              </strong>
            </div>
            <div className="auto-templates-row">
              {automationTemplates.filter((t) => t.id !== 'blank').map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  className="auto-template-btn"
                  onClick={() => edit({ special: 'automation', template: tpl })}
                >
                  <strong>{tpl.name}</strong>
                  <small>{tpl.summary}</small>
                </button>
              ))}
            </div>
          </section>

          {liveRules.length > 0 ? (
            <div className="auto-list">
              {liveRules.map((rule) => (
                <article
                  key={rule.id}
                  data-automation-id={rule.id}
                  className={'auto-rule-card ' + rule.status}
                >
                  <div className="line wrap">
                    <div className="row wrap">
                      <strong>{rule.name}</strong>
                      <span className={'badge ' + rule.status}>
                        {rule.status === 'active' ? '运行中' : '已暂停'}
                      </span>
                      <span className={'badge ' + rule.kind}>
                        {rule.kind === 'heartbeat' ? '持续跟进' : '独立定时'}
                      </span>
                      <span className="learning-metric-pill">
                        {rule.actionMode === 'propose' ? '可生成提案' : '只读报告'}
                      </span>
                    </div>
                    <div className="row wrap">
                      <button
                        type="button"
                        className="primary"
                        disabled={runningId === rule.id}
                        onClick={() => runNow(rule.id)}
                      >
                        {runningId === rule.id ? <Busy /> : <Play size={14} />}
                        立即运行
                      </button>
                      <button
                        type="button"
                        className="outline"
                        disabled={busyId === rule.id}
                        onClick={() => togglePause(rule)}
                      >
                        {rule.status === 'active' ? <Pause size={14} /> : <Play size={14} />}
                        {rule.status === 'active' ? '暂停' : '启用'}
                      </button>
                      <button
                        type="button"
                        className="icon"
                        title="编辑规则"
                        aria-label={'编辑' + rule.name}
                        onClick={() => edit({ special: 'automation', rule })}
                      >
                        <Pencil size={15} />
                      </button>
                    </div>
                  </div>

                  <p className="meta" style={{ color: 'var(--ink)' }}>
                    {rule.prompt.length > 160 ? rule.prompt.slice(0, 160) + '…' : rule.prompt}
                  </p>

                  <div className="meta">
                    <span>
                      <Clock size={13} /> {describeRRule(rule.rrule, { respectHolidays: rule.respectHolidays })}
                    </span>
                    <span>窗口：{TIME_WINDOW_LABELS[automationWindow(rule)] || rule.timeWindow}</span>
                    <span>
                      数据：{(rule.dataScopes || []).map((s) => SCOPE_LABELS[s] || s).join('、')}
                    </span>
                    <span>{NOTIFICATION_POLICY_LABELS[rule.notificationPolicy]}</span>
                    {rule.autoArchive && <span>无发现自动归档</span>}
                  </div>
                  <div className="meta">
                    <span>
                      下次运行：{rule.nextRunAt ? formatDate(rule.nextRunAt, true) : '已暂停'}
                    </span>
                    <span>
                      上次运行：{rule.lastRunAt ? formatDate(rule.lastRunAt, true) : '尚未运行'}（共{' '}
                      {rule.runCount || 0} 次）
                    </span>
                  </div>
                </article>
              ))}
            </div>
          ) : (
            <Empty>还没有定时任务规则。点击上方模板或「新建定时任务」创建第一条定时任务。</Empty>
          )}

          {trashedRules.length > 0 && (
            <details style={{ marginTop: 8 }}>
              <summary className="meta" style={{ cursor: 'pointer' }}>
                已移入回收站的定时任务规则（{trashedRules.length}）
              </summary>
              <div className="auto-list" style={{ marginTop: 10 }}>
                {trashedRules.map((rule) => (
                  <div key={rule.id} className="auto-rule-card paused">
                    <div className="line wrap">
                      <strong>{rule.name}</strong>
                      <button
                        type="button"
                        className="outline"
                        disabled={busyId === rule.id}
                        onClick={() => restoreRule(rule)}
                      >
                        <Undo2 size={14} />
                        恢复
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </details>
          )}
        </>
      )}
      </div>
    </div>
  )
}

export function AutomationEditor({ rule = null, template = null, onClose }) {
  const { data, refresh, toast } = useStack()
  const seed = rule || template || automationTemplates.find((t) => t.id === 'blank')
  const parsed = parseRRule(seed.rrule) || {
    freq: 'DAILY',
    interval: 1,
    byDay: ['MO', 'TU', 'WE', 'TH', 'FR'],
    byMonth: 12,
    byMonthDay: 1,
    byHour: 9,
    byMinute: 0,
  }

  const [name, setName] = useState(rule ? rule.name : template ? template.name : '')
  const [prompt, setPrompt] = useState(seed.prompt || '')
  const [kind, setKind] = useState(seed.kind || 'cron')
  const [actionMode, setActionMode] = useState(seed.actionMode || 'readonly')
  const [dataScopes, setDataScopes] = useState(seed.dataScopes || ['tasks', 'projects', 'learning'])
  const [timeWindow, setTimeWindow] = useState(automationWindow(seed) || 'today')
  const [notificationPolicy, setNotificationPolicy] = useState(seed.notificationPolicy || 'on_findings')
  const [channelIds, setChannelIds] = useState(rule?.channelIds ?? null)
  const [autoArchive, setAutoArchive] = useState(Boolean(seed.autoArchive))
  const [respectHolidays, setRespectHolidays] = useState(Boolean(seed.respectHolidays))
  const [targetThreadId, setTargetThreadId] = useState(rule?.targetThreadId || '')
  const [freq, setFreq] = useState(parsed.freq)
  const [interval, setInterval] = useState(parsed.interval || (parsed.freq === 'MINUTELY' ? 15 : 1))
  const [byDay, setByDay] = useState(parsed.byDay || ['MO', 'TU', 'WE', 'TH', 'FR'])
  const [byMonth, setByMonth] = useState(parsed.byMonth || 12)
  const [byMonthDay, setByMonthDay] = useState(parsed.byMonthDay || 1)
  const [clock, setClock] = useState(
    `${String(parsed.byHour ?? 9).padStart(2, '0')}:${String(parsed.byMinute ?? 0).padStart(2, '0')}`,
  )
  const [useCustomRRule, setUseCustomRRule] = useState(false)
  const [rawRRule, setRawRRule] = useState(seed.rrule)
  const [useCustomModel, setUseCustomModel] = useState(Boolean(rule?.selection))
  const [provider, setProvider] = useState(rule?.selection?.provider || data.defaults?.provider || 'codex')
  const [effort, setEffort] = useState(rule?.selection?.effort || data.defaults?.effort || 'low')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  const [byHour, byMinute] = clock.split(':').map((n) => Number(n) || 0)
  const computedRRule = useCustomRRule
    ? rawRRule.trim()
    : buildRRule({ freq, interval, byDay, byMonth, byMonthDay, byHour, byMinute })

  function toggleScope(scope) {
    setDataScopes((prev) =>
      prev.includes(scope) ? (prev.length > 1 ? prev.filter((s) => s !== scope) : prev) : [...prev, scope],
    )
  }

  function toggleWeekday(day) {
    setByDay((prev) =>
      prev.includes(day) ? (prev.length > 1 ? prev.filter((d) => d !== day) : prev) : [...prev, day],
    )
  }

  async function save(e) {
    e.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const changes = {
        name: name.trim(),
        prompt: prompt.trim(),
        kind,
        rrule: computedRRule,
        actionMode,
        dataScopes,
        timeWindow,
        notificationPolicy,
        channelIds,
        autoArchive,
        respectHolidays,
        targetThreadId: kind === 'heartbeat' && targetThreadId ? targetThreadId : null,
        selection: useCustomModel ? { provider, model: null, effort: effort || null } : null,
        templateId:
          timeWindow !== 'report_cycle' && (rule?.templateId || template?.id) === 'dynamic_daily_reports'
            ? null
            : rule?.templateId || template?.id || null,
      }
      await api('automations', {
        op: rule ? 'update' : 'create',
        ...(rule ? { id: rule.id, version: rule.version } : {}),
        changes,
      })
      await refresh()
      toast(rule ? `已保存定时任务 · ${changes.name}` : `已创建定时任务 · ${changes.name}`)
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  const threads = data.threads || []

  return (
    <Modal title={(rule ? '编辑' : '新建') + '定时任务规则'} onClose={() => !saving && onClose()}>
      <EditorForm
        onSubmit={save}
        error={error}
        actions={
          <>
            {rule && (
              <button
                type="button"
                className="danger quiet left"
                disabled={saving}
                onClick={async () => {
                  setSaving(true)
                  try {
                    await api('automations', { op: 'delete', id: rule.id, version: rule.version })
                    await refresh()
                    toast(`已移入回收站 · ${rule.name}`)
                    onClose()
                  } catch (err) {
                    setError(err.message)
                  } finally {
                    setSaving(false)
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
            <button className="primary" disabled={saving}>
              {saving && <Busy />}
              保存规则
            </button>
          </>
        }
      >
        <label>
          规则名称
          <input
            data-focus
            required
            maxLength={120}
            value={name}
            placeholder="例如 每日晚间日报 / 每周学习防停滞巡检"
            onChange={(e) => setName(e.target.value)}
          />
        </label>

        <label>
          定时任务执行指令（Prompt）
          <textarea
            required
            rows={4}
            maxLength={8000}
            value={prompt}
            placeholder="写清楚每次触发时希望 AI 检查什么、汇总什么、什么情况下保持安静、是否生成待审批提案…"
            onChange={(e) => setPrompt(e.target.value)}
          />
        </label>

        <div className="field-grid">
          <label>
            调度频率
            <select
              value={freq}
              onChange={(e) => {
                const next = e.target.value
                setFreq(next)
                if (next === 'MINUTELY' && interval < 5) setInterval(15)
                if (next !== 'MINUTELY' && interval >= 5) setInterval(1)
              }}
            >
              <option value="DAILY">每天</option>
              <option value="WEEKLY">每周</option>
              <option value="MONTHLY">每月</option>
              <option value="YEARLY">每年</option>
              <option value="HOURLY">每隔 N 小时</option>
              <option value="MINUTELY">每隔 N 分钟（≥5）</option>
            </select>
          </label>

          {['MINUTELY', 'HOURLY', 'DAILY', 'WEEKLY', 'MONTHLY'].includes(freq) && (
            <label>
              间隔（{freq === 'MINUTELY' ? '分钟' : freq === 'HOURLY' ? '小时' : freq === 'DAILY' ? '天' : freq === 'WEEKLY' ? '周' : '月'}）
              <input
                type="number"
                min={freq === 'MINUTELY' ? 5 : 1}
                max={freq === 'MINUTELY' ? 1440 : 365}
                value={interval}
                onChange={(e) => setInterval(Number(e.target.value))}
              />
            </label>
          )}

          {freq === 'YEARLY' && (
            <label>
              月份
              <input
                type="number"
                min={1}
                max={12}
                value={byMonth}
                onChange={(e) => setByMonth(Number(e.target.value))}
              />
            </label>
          )}

          {['MONTHLY', 'YEARLY'].includes(freq) && (
            <label>
              日期（几号）
              <input
                type="number"
                min={1}
                max={31}
                value={byMonthDay}
                onChange={(e) => setByMonthDay(Number(e.target.value))}
              />
            </label>
          )}

          {freq !== 'MINUTELY' && (
            <label>
              北京时间（{freq === 'HOURLY' ? '每小时第几分' : '触发时刻'}）
              <TemporalField type="time" value={clock} onChange={(e) => setClock(e.target.value)} />
            </label>
          )}
        </div>

        {freq === 'WEEKLY' && (
          <div>
            <small className="meta" style={{ display: 'block', marginBottom: 6 }}>
              选择星期
            </small>
            <div className="weekday-picker">
              {WEEKDAYS.map((day) => (
                <button
                  type="button"
                  key={day}
                  className={byDay.includes(day) ? 'chosen' : ''}
                  onClick={() => toggleWeekday(day)}
                >
                  {WEEKDAY_NAMES[day]}
                </button>
              ))}
            </div>
          </div>
        )}

        <div className="rrule-preview">
          <div className="line">
            <strong>调度预览：{describeRRule(computedRRule, { respectHolidays })}（北京时间）</strong>
            <button
              type="button"
              className="link"
              onClick={() => {
                if (!useCustomRRule) setRawRRule(computedRRule)
                setUseCustomRRule((v) => !v)
              }}
            >
              {useCustomRRule ? '切回可视化配置' : '手动编辑 RRULE'}
            </button>
          </div>
          {useCustomRRule ? (
            <input
              aria-label="自定义 RRULE"
              value={rawRRule}
              onChange={(e) => setRawRRule(e.target.value)}
            />
          ) : (
            <code>{computedRRule}</code>
          )}
        </div>

        <div className="field-grid">
          <label>
            运行模式（对齐 Codex）
            <select value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="cron">Cron · 每次新建独立对话</option>
              <option value="heartbeat">Heartbeat · 固定对话持续跟进</option>
            </select>
          </label>
          <label>
            动作边界
            <select value={actionMode} onChange={(e) => setActionMode(e.target.value)}>
              <option value="readonly">只读报告与提醒（不改数据）</option>
              <option value="propose">允许生成待审批提案（仍需本人批准）</option>
            </select>
          </label>
          <label>
            数据统计时间窗口
            <select value={timeWindow} onChange={(e) => setTimeWindow(e.target.value)}>
              {Object.entries(TIME_WINDOW_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            通知策略
            <select
              value={notificationPolicy}
              onChange={(e) => setNotificationPolicy(e.target.value)}
            >
              {Object.entries(NOTIFICATION_POLICY_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {timeWindow === 'report_cycle' && (
          <p className="meta">按北京时间统计。月末汇总本月，其他周日汇总周一至周日，周一至周五汇总当日。非月末周六跳过，不调用模型或发送通知。</p>
        )}

        {notificationPolicy !== 'silent' && (data.notifications?.channels?.length || 0) > 0 && (
          <div className="notif-override-box">
            <small className="meta">
              {channelIds?.length === 0
                ? '原通道已删除，暂停推送。选择新通道，或选中后再取消以恢复默认路由。'
                : '指定推送通道（可选，未指定时跟随「消息通知 → 定时任务」路由）'}
            </small>
            <div className="notif-override-chips">
              {(data.notifications.channels || [])
                .filter((c) => c.enabled)
                .map((c) => {
                  const selected = channelIds?.includes(c.id)
                  return (
                    <button
                      key={c.id}
                      type="button"
                      className={'notif-override-chip' + (selected ? ' selected' : '')}
                      onClick={() =>
                        setChannelIds((prev) => {
                          const ids = prev ?? []
                          const next = ids.includes(c.id) ? ids.filter((x) => x !== c.id) : [...ids, c.id]
                          return next.length ? next : null
                        })
                      }
                    >
                      {c.name}
                      {c.personaTag ? ` (${c.personaTag})` : ''}
                    </button>
                  )
                })}
            </div>
          </div>
        )}

        {kind === 'heartbeat' && threads.length > 0 && (
          <label>
            绑定的对话线程（留空则首次运行时自动创建）
            <select value={targetThreadId} onChange={(e) => setTargetThreadId(e.target.value)}>
              <option value="">自动创建专属跟进对话</option>
              {threads.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title}
                </option>
              ))}
            </select>
          </label>
        )}

        <div>
          <small className="meta" style={{ display: 'block', marginBottom: 6 }}>
            允许读取的 Soul Stack 数据范围（至少选一项）
          </small>
          <div className="scope-grid">
            {DATA_SCOPES.map((scope) => (
              <label key={scope} className="scope-check">
                <input
                  type="checkbox"
                  checked={dataScopes.includes(scope)}
                  onChange={() => toggleScope(scope)}
                />
                <span>{SCOPE_LABELS[scope]}</span>
              </label>
            ))}
          </div>
        </div>

        <label className="row" style={{ cursor: 'pointer', justifyContent: 'flex-start' }}>
          <input
            type="checkbox"
            style={{ width: 'auto' }}
            checked={respectHolidays}
            onChange={(e) => setRespectHolidays(e.target.checked)}
          />
          <span>按中国法定节假日与调休安排调度（法定假期跳过，工作日模板自动含调休补班）</span>
        </label>

        <label className="row" style={{ cursor: 'pointer', justifyContent: 'flex-start' }}>
          <input
            type="checkbox"
            style={{ width: 'auto' }}
            checked={autoArchive}
            onChange={(e) => setAutoArchive(e.target.checked)}
          />
          <span>无新发现且无待审批提案时自动归档（保持收件箱安静）</span>
        </label>

        <label className="row" style={{ cursor: 'pointer', justifyContent: 'flex-start' }}>
          <input
            type="checkbox"
            style={{ width: 'auto' }}
            checked={useCustomModel}
            onChange={(e) => setUseCustomModel(e.target.checked)}
          />
          <span>为本条规则单独指定 AI 引擎与推理强度（默认跟随全局设置）</span>
        </label>

        {useCustomModel && (
          <div className="field-grid">
            <label>
              AI 引擎
              <select value={provider} onChange={(e) => setProvider(e.target.value)}>
                {providers.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              推理强度
              <select value={effort} onChange={(e) => setEffort(e.target.value)}>
                <option value="">自动</option>
                <option value="low">低</option>
                <option value="medium">中</option>
                <option value="high">高</option>
              </select>
            </label>
          </div>
        )}
      </EditorForm>
    </Modal>
  )
}
