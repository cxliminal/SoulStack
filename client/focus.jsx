import { focusClock, roundInCycle } from '../shared/focus-clock.mjs'
import { cancelTap, playSound } from './sounds.mjs'
import { FullscreenButton } from './fullscreen'
import React, { useEffect, useState } from 'react'
import { LiquidSelection } from './liquid'
import {
  Timer,
  Play,
  Pause,
  Square,
  SkipForward,
  Coffee,
  CheckCircle2,
  Sparkles,
  Lock,
  XCircle,
} from 'lucide-react'
import { Modal, Busy, api, useStack, go, formatDate } from './common'
import { RecordAttachments, useRecordAttachmentDraft } from './attachments'
import {
  focusDay,
  focusPresets,
  formatDuration,
  formatTimer,
  reflectionTemplate,
} from '../shared/learning.mjs'
import './focus.css'
import { FocusMusic } from './focus-music'
import { followSession, prepareAudio, resumeAudioDevice } from './focus-audio.mjs'

const phaseNames = {
  focus: '番茄专注',
  short_break: '短休息',
  long_break: '长休息',
}

export function FocusLauncherModal({ initial = {}, onClose, embedded = false }) {
  const { data, live, refresh, toast, permission } = useStack()
  const plans = live.filter((r) => r.kind === 'learningPlan' && ['active', 'paused'].includes(r.status))
  const stages = live.filter((r) => r.kind === 'learningStage')
  const openTasks = live.filter((r) => r.kind === 'task' && r.status === 'active')

  const [mode, setMode] = useState(initial.mode || 'pomodoro')
  const [planId, setPlanId] = useState(initial.planId || '')
  const [stageId, setStageId] = useState(initial.stageId || '')
  const [taskId, setTaskId] = useState(initial.taskId || '')
  const [label, setLabel] = useState(initial.label || '')
  const [focusMinutes, setFocusMinutes] = useState(25)
  const [shortBreakMinutes, setShortBreakMinutes] = useState(5)
  const [longBreakMinutes, setLongBreakMinutes] = useState(15)
  const [roundsPerCycle, setRoundsPerCycle] = useState(4)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const planStages = planId ? stages.filter((s) => s.planId === planId) : []
  const selectableTasks = planId ? openTasks.filter((t) => t.learningPlanId === planId) : openTasks

  function pickPreset(preset) {
    setFocusMinutes(preset.focusMinutes)
    setShortBreakMinutes(preset.shortBreakMinutes)
    setLongBreakMinutes(preset.longBreakMinutes)
    setRoundsPerCycle(preset.roundsPerCycle)
  }

  async function submit(e) {
    e.preventDefault()
    if (busy) return
    cancelTap()
    prepareAudio()
    setBusy(true)
    setError('')
    try {
      const started = await api('focus/start', {
        mode,
        planId: planId || null,
        stageId: stageId || null,
        taskId: taskId || null,
        label: label.trim(),
        focusMinutes: Number(focusMinutes),
        shortBreakMinutes: Number(shortBreakMinutes),
        longBreakMinutes: Number(longBreakMinutes),
        roundsPerCycle: Number(roundsPerCycle),
      })
      followSession(started, true)
      playSound('start', 'focus')
      await refresh()
      toast('')
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }

  const recentFocus = (data.focus?.recent || []).slice(0, 8)
  const totalFocusMins = recentFocus.reduce((s, r) => s + Math.round((r.elapsedSeconds || 0) / 60), 0)

  return (
    <Modal
      title="深度专注"
      subtitle="选好计时方式，也可以关联一项待办或学习计划。"
      embedded={embedded}
      card={false}
      onClose={() => !busy && onClose()}
    >
      <div className="sp-two-col">
        <div className="soul-page-card">
          <form className="editor" onSubmit={submit}>
            <div className="tabs segmented" role="group" aria-label="计时方式">
              <button
                type="button"
                className={mode === 'pomodoro' ? 'chosen' : ''}
                aria-pressed={mode === 'pomodoro'}
                onClick={() => setMode('pomodoro')}
              >
                {mode === 'pomodoro' && <LiquidSelection group="focus-mode" />}番茄钟
              </button>
              <button
                type="button"
                className={mode === 'stopwatch' ? 'chosen' : ''}
                aria-pressed={mode === 'stopwatch'}
                onClick={() => setMode('stopwatch')}
              >
                {mode === 'stopwatch' && <LiquidSelection group="focus-mode" />}自由正计时
              </button>
            </div>

            {mode === 'pomodoro' && (
              <>
                <div className="focus-presets">
                  {focusPresets.map((p) => {
                    const active =
                      focusMinutes === p.focusMinutes &&
                      shortBreakMinutes === p.shortBreakMinutes &&
                      longBreakMinutes === p.longBreakMinutes
                    return (
                      <button
                        type="button"
                        key={p.id}
                        className={active ? 'chosen' : ''}
                        onClick={() => pickPreset(p)}
                        aria-pressed={active}
                      >
                        {active && <LiquidSelection group="focus-preset" />}
                        {p.label}
                      </button>
                    )
                  })}
                </div>
                <div className="field-grid">
                  <label>
                    专注时长（分钟）
                    <input
                      type="number"
                      min={1}
                      max={180}
                      required
                      value={focusMinutes}
                      onChange={(e) => setFocusMinutes(Number(e.target.value))}
                    />
                  </label>
                  <label>
                    短休息（分钟）
                    <input
                      type="number"
                      min={1}
                      max={60}
                      required
                      value={shortBreakMinutes}
                      onChange={(e) => setShortBreakMinutes(Number(e.target.value))}
                    />
                  </label>
                  <label>
                    长休息（分钟）
                    <input
                      type="number"
                      min={1}
                      max={90}
                      required
                      value={longBreakMinutes}
                      onChange={(e) => setLongBreakMinutes(Number(e.target.value))}
                    />
                  </label>
                  <label>
                    长休周期（轮）
                    <input
                      type="number"
                      min={1}
                      max={12}
                      required
                      value={roundsPerCycle}
                      onChange={(e) => setRoundsPerCycle(Number(e.target.value))}
                    />
                  </label>
                </div>
              </>
            )}

            <div className="field-grid">
              <label>
                关联学习计划
                <select
                  value={planId}
                  onChange={(e) => {
                    setPlanId(e.target.value)
                    setStageId('')
                    setTaskId('')
                  }}
                >
                  <option value="">不限定计划</option>
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
              </label>
              {planStages.length > 0 && (
                <label>
                  关联阶段
                  <select value={stageId} onChange={(e) => setStageId(e.target.value)}>
                    <option value="">不限定阶段</option>
                    {planStages.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                关联待办
                <select value={taskId} onChange={(e) => setTaskId(e.target.value)}>
                  <option value="">不限定待办</option>
                  {selectableTasks.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                专注主题（选填）
                <input
                  value={label}
                  maxLength={200}
                  placeholder="例如 精听 Unit 3"
                  onChange={(e) => setLabel(e.target.value)}
                />
              </label>
            </div>

            <FocusMusic pomodoro={mode === 'pomodoro'} />

            {mode === 'pomodoro' && permission?.status !== 'granted' && (
              <div className="notice">如需到点提醒，请在「消息通知」中开启 macOS 通知。</div>
            )}
            {error && (
              <div role="alert" className="warning">
                {error}
              </div>
            )}
            <footer className="actions">
              <button type="button" className="outline" disabled={busy} onClick={onClose}>
                取消
              </button>
              <button className="primary" disabled={busy}>
                {busy ? <Busy /> : <Play size={15} />}
                开始专注
              </button>
            </footer>
          </form>
        </div>

        <aside className="focus-preview-column">
          <div className="focus-preview lens" data-lens="">
            <div className="focus-instrument">
              <svg viewBox="0 0 200 200" fill="none" stroke="currentColor" aria-hidden="true">
                <circle cx="100" cy="100" r="92" opacity=".42" />
                <circle
                  cx="100"
                  cy="100"
                  r="83"
                  pathLength="120"
                  strokeDasharray=".35 1.65"
                  strokeWidth="7"
                  opacity=".57"
                />
                <circle
                  cx="100"
                  cy="100"
                  r="83"
                  pathLength="120"
                  strokeDasharray=".58 9.42"
                  strokeWidth="13"
                />
                <g className="focus-preview-hand">
                  <circle
                    cx="100"
                    cy="100"
                    r="92"
                    pathLength="100"
                    strokeDasharray="17 83"
                    strokeLinecap="round"
                    strokeWidth="3"
                    transform="rotate(-151.2 100 100)"
                  />
                  <circle cx="100" cy="8" r="5" fill="currentColor" />
                </g>
              </svg>
              <strong key={mode + focusMinutes} data-long={mode === 'pomodoro' && focusMinutes >= 60}>
                {mode === 'pomodoro' ? formatTimer(focusMinutes * 60) : '00:00'}
              </strong>
            </div>
            <span>
              {mode === 'pomodoro'
                ? `每轮休息 ${shortBreakMinutes} 分钟，每 ${roundsPerCycle} 轮长休 ${longBreakMinutes} 分钟`
                : '自由正计时'}
            </span>
          </div>
          <div className="soul-page-card">
            <div className="sp-section-head">
              <h3>最近专注</h3>
              <span className="sp-pill purple">累计 {formatDuration(totalFocusMins)}</span>
            </div>
            {recentFocus.length ? (
              <div className="sp-info-list">
                {recentFocus.map((s) => (
                  <div key={s.id} className="sp-info-row">
                    <div style={{ minWidth: 0 }}>
                      <strong className="truncate">{s.label || '专注时段'}</strong>
                      <div className="meta">
                        {s.mode === 'pomodoro' ? `番茄钟 · ${s.completedRounds || 0} 轮` : '自由计时'} ·{' '}
                        {formatDate(s.startedAt, true)}
                      </div>
                    </div>
                    <span className="sp-pill ok">
                      {formatDuration(Math.max(1, Math.round((s.elapsedSeconds || 0) / 60)))}
                    </span>
                  </div>
                ))}
              </div>
            ) : (
              <p className="meta">还没有专注记录。结束计时后，可以在这里回顾最近 8 次专注。</p>
            )}
          </div>
          <div className="soul-page-card">
            <div className="sp-section-head">
              <h3>专注期间</h3>
            </div>
            <p className="meta">计时期间会锁定其他页面。结束或取消专注后即可离开，关联待办仍需手动勾选。</p>
          </div>
        </aside>
      </div>
    </Modal>
  )
}

export function FocusSettleModal({ session, onClose, embedded = false }) {
  const { data, live, lookup, write, open, toast } = useStack()
  const plans = live.filter((r) => r.kind === 'learningPlan')
  const stages = live.filter((r) => r.kind === 'learningStage')
  const minutes = Math.max(1, Math.round((session.elapsedSeconds || 0) / 60))
  const linkedTask = session.taskId && lookup(session.taskId)
  const linkedPlan = session.planId && lookup(session.planId)

  const [planId, setPlanId] = useState(session.planId || plans[0]?.id || '')
  const [stageId, setStageId] = useState(session.stageId || '')
  const [title, setTitle] = useState(
    session.label ||
      (linkedTask
        ? `专注学习：${linkedTask.title}`
        : linkedPlan
          ? `${linkedPlan.title} 专注记录`
          : '本次专注学习'),
  )
  const [entryType, setEntryType] = useState('both')
  const [evidenceText, setEvidenceText] = useState('')
  const [evidenceUrl, setEvidenceUrl] = useState('')
  const [reflection, setReflection] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const files = useRecordAttachmentDraft([])

  const planStages = planId ? stages.filter((s) => s.planId === planId) : []

  async function saveEntry(e) {
    e.preventDefault()
    if (saving || files.reading) return
    if (!planId) {
      setError('请选择要归入的学习计划。')
      return
    }
    setSaving(true)
    setError('')
    try {
      await write(
        { kind: 'learningEntry' },
        'create',
        {
          planId,
          stageId: stageId || null,
          taskId: session.taskId || null,
          focusSessionId: session.id,
          title: title.trim() || '专注学习记录',
          entryType,
          studiedOn: focusDay(session) || data.today,
          durationMinutes: minutes,
          evidenceText: evidenceText.trim(),
          evidenceUrl: evidenceUrl.trim(),
          reflection: reflection.trim(),
        },
        undefined,
        files,
      )
      toast('已保存本次专注的学习记录')
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
      files.setProgress(null)
    }
  }

  return (
    <Modal
      title="专注复盘"
      subtitle="记下这次的进展、参考链接或心得。"
      embedded={embedded}
      onClose={() => !saving && onClose()}
    >
      <form className="editor" onSubmit={saveEntry}>
        <div className="focus-settle-summary">
          <div className="line">
            <span className="focus-big">{formatDuration(minutes)}</span>
            <span className="meta">
              {session.mode === 'pomodoro' ? `番茄钟 · 已完成 ${session.completedRounds} 轮` : '自由计时'}
            </span>
          </div>
          <p className="meta">
            系统不会自动将关联待办标为已完成，请按实际完成情况自行勾选。
            {linkedTask && linkedTask.status === 'active' && (
              <>
                {' '}
                <button
                  type="button"
                  className="link"
                  onClick={() => {
                    onClose()
                    open(linkedTask.id)
                  }}
                >
                  打开待办「{linkedTask.title}」
                </button>
              </>
            )}
          </p>
        </div>

        {plans.length > 0 ? (
          <>
            <div className="field-grid">
              <label>
                归入学习计划
                <select
                  required
                  value={planId}
                  onChange={(e) => {
                    setPlanId(e.target.value)
                    setStageId('')
                  }}
                >
                  <option value="">请选择学习计划</option>
                  {plans.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.title}
                    </option>
                  ))}
                </select>
              </label>
              {planStages.length > 0 && (
                <label>
                  关联阶段
                  <select value={stageId} onChange={(e) => setStageId(e.target.value)}>
                    <option value="">不限定阶段</option>
                    {planStages.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                记录类型
                <select value={entryType} onChange={(e) => setEntryType(e.target.value)}>
                  <option value="both">证据与心得</option>
                  <option value="evidence">进度证据</option>
                  <option value="reflection">心得体会</option>
                </select>
              </label>
              <label>
                标题
                <input required maxLength={500} value={title} onChange={(e) => setTitle(e.target.value)} />
              </label>
            </div>
            <label>
              进度证据（做了什么练习、读到哪一章、产出链接等）
              <textarea
                rows={2}
                value={evidenceText}
                placeholder="例如 完成第 3 章练习题 10 道，整理了核心笔记"
                onChange={(e) => setEvidenceText(e.target.value)}
              />
            </label>
            <label>
              参考链接（选填）
              <input
                type="url"
                placeholder="https://..."
                value={evidenceUrl}
                onChange={(e) => setEvidenceUrl(e.target.value)}
              />
            </label>
            <div className="field-block">
              <div className="line" style={{ marginBottom: 4 }}>
                <label htmlFor="focus-reflection-input" style={{ margin: 0 }}>
                  学习心得
                </label>
                <button
                  type="button"
                  className="link"
                  onClick={() =>
                    setReflection((prev) =>
                      prev.trim() ? prev + '\n\n' + reflectionTemplate : reflectionTemplate,
                    )
                  }
                >
                  <Sparkles size={14} />
                  插入复盘模板
                </button>
              </div>
              <textarea
                id="focus-reflection-input"
                rows={3}
                value={reflection}
                placeholder="记录收获、卡点或下次改进…"
                onChange={(e) => setReflection(e.target.value)}
              />
            </div>
            <RecordAttachments kind="learningEntry" draft={files} saving={saving} />
          </>
        ) : (
          <div className="notice">
            当前还没有学习计划。本次专注时长已保存在本地，新建学习计划后可随时记录心得与证据。
          </div>
        )}

        {error && (
          <div role="alert" className="warning">
            {error}
          </div>
        )}
        <footer className="actions">
          <button type="button" className="outline" disabled={saving} onClick={onClose}>
            仅保留时长，暂不写记录
          </button>
          {plans.length > 0 && (
            <button className="primary" disabled={saving || files.reading}>
              {saving ? <Busy /> : <CheckCircle2 size={15} />}
              保存为学习记录
            </button>
          )}
        </footer>
      </form>
    </Modal>
  )
}

export function FocusBar() {
  const { data, lookup, refresh, edit, toast } = useStack()
  const session = data.focus?.active
  const [nowMs, setNowMs] = useState(Date.now)
  const [busy, setBusy] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState(false)

  useEffect(() => {
    if (!session) {
      setConfirmCancel(false)
      return
    }
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const previous = document.activeElement
    const overlay = document.querySelector('.focus-overlay')
    overlay?.focus({ preventScroll: true })
    return () => {
      document.body.style.overflow = prevOverflow
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [Boolean(session)])

  useEffect(() => {
    if (!session) return
    setNowMs(Date.now())
    if (session.status !== 'running') return
    const id = setInterval(() => setNowMs(Date.now()), 1000)
    return () => clearInterval(id)
  }, [session?.id, session?.status, session?.version])

  useEffect(() => {
    followSession(session)
  }, [session?.id, session?.version, session?.status, session?.phase, session?.phaseEndsAt])

  if (!session) return null

  const isPomodoro = session.mode === 'pomodoro'
  const {
    phaseTargetSeconds: phaseTarget,
    livePhaseElapsedSeconds: phaseElapsed,
    remainingSeconds: remaining,
    liveElapsedSeconds: totalFocusSeconds,
  } = focusClock(session, nowMs)
  const displayClock = isPomodoro ? formatTimer(remaining) : formatTimer(totalFocusSeconds)
  const awaiting =
    session.status === 'awaiting_next' || (isPomodoro && session.status === 'running' && remaining === 0)
  const isBreak = session.phase !== 'focus'

  const targetPlan = session.planId && lookup(session.planId)
  const targetStage = session.stageId && lookup(session.stageId)
  const targetTask = session.taskId && lookup(session.taskId)
  const primaryTarget = targetTask?.title || targetPlan?.title || session.label || '专注学习'
  const secondaryTarget = [
    targetTask && targetPlan ? `学习计划：${targetPlan.title}` : null,
    targetStage ? `阶段：${targetStage.title}` : null,
    session.label && session.label !== primaryTarget ? session.label : null,
  ]
    .filter(Boolean)
    .join(' · ')

  const radius = 94
  const circumference = 2 * Math.PI * radius
  const ratio = isPomodoro
    ? phaseTarget > 0
      ? Math.min(1, Math.max(0, phaseElapsed / phaseTarget))
      : 0
    : (totalFocusSeconds % 3600) / 3600
  const dashOffset = circumference * (1 - ratio)

  async function runAction(action) {
    if (busy) return
    cancelTap()
    if (['resume', 'next_phase', 'skip_break'].includes(action)) resumeAudioDevice()
    setBusy(true)
    try {
      const updated = await api('focus/control', {
        id: session.id,
        version: session.version,
        action,
      })
      followSession(['finish', 'abandon'].includes(action) ? null : updated)
      const cue = { finish: 'complete', abandon: 'cancel', pause: 'pause' }[action] || 'start'
      playSound(cue, 'focus')
      await refresh()
      if (action === 'finish') {
        edit({ special: 'focusSettle', session: updated })
      } else if (action === 'abandon') {
        setConfirmCancel(false)
        toast('已取消本次专注，已恢复使用 Soul Stack')
      }
    } catch (err) {
      toast(err.message)
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      className={'focus-overlay' + (awaiting ? ' awaiting' : '') + (isBreak ? ' break' : '')}
      role="dialog"
      aria-modal="true"
      tabIndex={-1}
      aria-label="全屏专注模式"
      data-running={session.status === 'running' && !awaiting}
    >
      <section className="focus-card" data-lens="">
        <FullscreenButton focus />
        <div className="focus-card-brand">
          <img src="/mark.svg" alt="" />
          <span>Soul Stack · 专注模式</span>
        </div>

        <div className="focus-phase-pill" role="status">
          {isBreak ? <Coffee size={15} /> : <Timer size={15} />}
          <span>{isPomodoro ? phaseNames[session.phase] : '自由正计时'}</span>
          {isPomodoro && (
            <span>
              · 第 {roundInCycle(session)}/{session.roundsPerCycle} 轮
            </span>
          )}
          {session.status === 'paused' && <span>· 已暂停</span>}
          {awaiting && <span>· {isBreak ? '休息结束' : '本轮完成'}</span>}
        </div>

        <div className="focus-ring-wrap">
          <svg className="focus-ring-svg" viewBox="0 0 214 214" aria-hidden="true">
            <g className="focus-marks" fill="none" stroke="currentColor">
              <circle
                cx="107"
                cy="107"
                r="84"
                pathLength="120"
                strokeDasharray=".26 1.74"
                strokeWidth="5"
                opacity=".45"
              />
              <circle
                cx="107"
                cy="107"
                r="84"
                pathLength="120"
                strokeDasharray=".45 9.55"
                strokeWidth="10"
                opacity=".78"
              />
            </g>
            <circle className="focus-ring-bg" cx="107" cy="107" r={radius} />
            <circle
              className="focus-ring-fg"
              cx="107"
              cy="107"
              r={radius}
              strokeDasharray={circumference}
              strokeDashoffset={dashOffset}
            />
            <g
              className="focus-second"
              style={{ rotate: (isPomodoro ? phaseElapsed : totalFocusSeconds) * 6 + 'deg' }}
            >
              <circle cx="201" cy="107" r="6.2" fill="currentColor" opacity=".26" />
              <circle cx="201" cy="107" r="3.3" fill="currentColor" />
            </g>
          </svg>
          <div className="focus-clock-center">
            <div className="focus-clock-big" aria-live="off" data-long={displayClock.length > 5}>
              {displayClock}
            </div>
            <span className="focus-clock-sub">
              {totalFocusSeconds >= 60
                ? `已累计专注 ${formatDuration(Math.floor(totalFocusSeconds / 60))}`
                : '保持专注'}
            </span>
          </div>
        </div>

        <div className="focus-target-box">
          <strong>{primaryTarget}</strong>
          {secondaryTarget && <span>{secondaryTarget}</span>}
        </div>

        <FocusMusic session={session} pomodoro={isPomodoro} />

        <div className="focus-lock-note">
          <Lock size={13} />
          <span>专注期间已锁定 Soul Stack 其他页面，结束或取消后即可离开。</span>
        </div>

        <div className="focus-card-actions">
          {awaiting ? (
            <button type="button" className="primary" disabled={busy} onClick={() => runAction('next_phase')}>
              {isBreak ? '开始下一轮专注' : '进入休息'}
            </button>
          ) : session.status === 'running' ? (
            <button type="button" className="outline" disabled={busy} onClick={() => runAction('pause')}>
              <Pause size={15} />
              暂停
            </button>
          ) : (
            <button type="button" className="primary" disabled={busy} onClick={() => runAction('resume')}>
              <Play size={15} />
              继续
            </button>
          )}

          {isPomodoro && isBreak && !awaiting && (
            <button type="button" className="outline" disabled={busy} onClick={() => runAction('skip_break')}>
              <SkipForward size={15} />
              跳过休息
            </button>
          )}

          <button type="button" className="primary" disabled={busy} onClick={() => runAction('finish')}>
            <Square size={14} />
            结束并结算
          </button>

          {!confirmCancel && (
            <button type="button" className="outline" disabled={busy} onClick={() => setConfirmCancel(true)}>
              <XCircle size={15} />
              取消专注
            </button>
          )}
        </div>

        {confirmCancel && (
          <div className="focus-cancel-confirm" role="alert">
            <p>
              <strong>取消这次专注？</strong>本次计时会被放弃，不计入学习时长。
            </p>
            <div className="row wrap" style={{ justifyContent: 'center' }}>
              <button
                type="button"
                className="outline"
                disabled={busy}
                onClick={() => setConfirmCancel(false)}
              >
                返回计时器
              </button>
              <button type="button" className="destruct" disabled={busy} onClick={() => runAction('abandon')}>
                {busy && <Busy />}
                确认取消
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
