import './material/focus.css'
import { FocusHistory } from './focus-history'
import { completedFocus, focusDuration, totalFocusSeconds, formatDuration, formatTimer } from '../shared/focus-summary.mjs'
import { focusClock, focusLocksWorkspace, roundInCycle } from '../shared/focus-clock.mjs'
import { FocusCorner } from './focus-corner'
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
  Lock,
  PictureInPicture2,
  XCircle,
} from 'lucide-react'
import { Busy, api, useStack } from './common'
import { Modal } from './page-shell'
import { FocusSettleModal } from './focus-review'
export { FocusSettleModal }
import { focusPresets } from '../shared/focus-presets.mjs'
import './focus.css'
import { FocusMusic } from './focus-music'
import { followSession, prepareAudio, resumeAudioDevice } from './focus-audio.mjs'

const phaseNames = {
  focus: '番茄专注',
  short_break: '短休息',
  long_break: '长休息',
}

export function FocusLauncherModal({ initial = {}, onClose, embedded = false }) {
  const { data, live, projects, tasks, refresh, toast, permission } = useStack()
  const plans = live.filter((r) => r.kind === 'learningPlan')
  const stages = live.filter((r) => r.kind === 'learningStage')
  const [mode, setMode] = useState(initial.mode || 'pomodoro')
  const [focusMode, setFocusMode] = useState('relaxed')
  const [taskId, setTaskId] = useState(initial.taskId || '')
  // A task carries its own links. Only explicit project/plan launches should
  // narrow the task picker or leave a scope behind when the task is cleared.
  const [projectScope, setProject] = useState(initial.taskId ? '' : initial.projectId || '')
  const [planScope, setPlan] = useState(initial.taskId ? '' : initial.planId || '')
  const [stageScope, setStage] = useState(initial.taskId ? '' : initial.stageId || '')
  const [label, setLabel] = useState(initial.taskId ? '' : initial.label || '')
  const [focusMinutes, setFocusMinutes] = useState(25)
  const [shortBreakMinutes, setShortBreakMinutes] = useState(5)
  const [longBreakMinutes, setLongBreakMinutes] = useState(15)
  const [roundsPerCycle, setRoundsPerCycle] = useState(4)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const task = tasks.find((t) => t.id === taskId)
  const project = projects.find((p) => p.id === (task ? task.projectId : projectScope))
  const plan = plans.find((p) => p.id === (task ? task.learningPlanId : planScope))
  const planStages = plan ? stages.filter((s) => s.planId === plan.id) : []
  const stage = planStages.find((s) => s.id === (task ? task.learningStageId : stageScope))
  const selectableTasks = tasks.filter(
    (t) =>
      t.id === taskId ||
      (t.status === 'active' &&
        (!projectScope || t.projectId === projectScope) &&
        (!planScope || t.learningPlanId === planScope) &&
        (!stageScope || t.learningStageId === stageScope)),
  )
  const source = task || stage || plan || project
  const missing = taskId
    ? !task
    : (projectScope && !project) || (planScope && !plan) || (stageScope && !stage)
  const fallback = source?.title || ''

  function clearLinks() {
    setTaskId('')
    setProject('')
    setPlan('')
    setStage('')
    // Drop a suggested topic from the previous session, keeping edits.
    if (label === initial.label) setLabel('')
    setError('')
  }

  function pickPreset(preset) {
    setFocusMinutes(preset.focusMinutes)
    setShortBreakMinutes(preset.shortBreakMinutes)
    setLongBreakMinutes(preset.longBreakMinutes)
    setRoundsPerCycle(preset.roundsPerCycle)
  }

  async function submit(e) {
    e.preventDefault()
    if (busy) return
    if (missing) {
      setError('关联对象已不可用，请重新选择或清除关联。')
      return
    }
    cancelTap()
    prepareAudio()
    setBusy(true)
    setError('')
    try {
      const started = await api('focus/start', {
        mode,
        focusMode,
        projectId: project?.id || null,
        planId: plan?.id || null,
        stageId: stage?.id || null,
        taskId: task?.id || null,
        label: label.trim() || fallback.slice(0, 200).replace(/[\uD800-\uDBFF]$/, ''),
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

  const recentFocus = completedFocus(data.focus)

  return (
    <Modal
      title="深度专注"
      subtitle="可以直接计时，或关联待办、项目或学习计划。"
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
                关联待办
                <select value={taskId} onChange={(e) => setTaskId(e.target.value)}>
                  <option value="">不关联待办</option>
                  {taskId && !task && (
                    <option value={taskId} disabled>
                      原待办已不可用
                    </option>
                  )}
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
                  placeholder={fallback || '例如 整理本周提案'}
                  onChange={(e) => setLabel(e.target.value)}
                />
              </label>
              {!taskId && !planScope && (
                <label>
                  关联项目
                  <select value={projectScope} onChange={(e) => setProject(e.target.value)}>
                    <option value="">不关联项目</option>
                    {projectScope && !project && (
                      <option value={projectScope} disabled>
                        原项目已不可用
                      </option>
                    )}
                    {projects
                      .filter((p) => p.status === 'active' || p.id === projectScope)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              {!taskId && !projectScope && (
                <label>
                  关联学习计划
                  <select
                    value={planScope}
                    onChange={(e) => {
                      setPlan(e.target.value)
                      setStage('')
                    }}
                  >
                    <option value="">不关联学习计划</option>
                    {planScope && !plan && (
                      <option value={planScope} disabled>
                        原计划已不可用
                      </option>
                    )}
                    {plans
                      .filter((p) => ['active', 'paused'].includes(p.status) || p.id === planScope)
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              {!taskId && (planStages.length > 0 || stageScope) && (
                <label>
                  关联阶段
                  <select value={stageScope} onChange={(e) => setStage(e.target.value)}>
                    <option value="">不限定阶段</option>
                    {stageScope && !stage && (
                      <option value={stageScope} disabled>
                        原阶段已不可用
                      </option>
                    )}
                    {planStages.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
            {(source || missing) && (
              <div className="focus-attribution">
                <span className="meta" role="status">
                  {missing ? '原关联已不可用' : task ? '复盘将自动关联此待办。' : '本次计入'}
                  {project && '项目「' + project.title + '」'}
                  {plan && '学习计划「' + plan.title + '」'}
                  {stage && ' · ' + stage.title}
                </span>
                <button type="button" className="link" onClick={clearLinks}>
                  改为独立专注
                </button>
              </div>
            )}

            <div className="focus-behavior">
              <div className="focus-behavior-row">
                <strong>专注模式</strong>
                <div
                  className="tabs segmented"
                  role="group"
                  aria-label="专注模式"
                  aria-describedby="focus-hint"
                >
                  {[
                    ['relaxed', '宽松', PictureInPicture2],
                    ['strict', '严格', Lock],
                  ].map(([value, name, Icon]) => (
                    <button
                      key={value}
                      type="button"
                      className={focusMode === value ? 'chosen' : ''}
                      aria-pressed={focusMode === value}
                      onClick={() => setFocusMode(value)}
                    >
                      {focusMode === value && <LiquidSelection group="focus-behavior" />}
                      <Icon size={15} aria-hidden="true" />
                      {name}
                    </button>
                  ))}
                </div>
              </div>
              <div className="meta" id="focus-hint" role="status">
                {focusMode === 'relaxed'
                  ? '小窗计时，可继续使用其他页面。拖动时间即可贴边。'
                  : '全屏锁定 Soul Stack，并挂断语音通话，直到结束或取消专注。'}
              </div>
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
              <span className="sp-pill purple">累计 {focusDuration(totalFocusSeconds(recentFocus))}</span>
            </div>
            {recentFocus.length ? (
              <FocusHistory sessions={recentFocus} searchable limit={8} disabled={busy} />
            ) : (
              <p className="meta">还没有专注记录。结束计时后，可以在这里回看或补写复盘。</p>
            )}
          </div>
          <div className="soul-page-card">
            <div className="sp-section-head">
              <h3>专注期间</h3>
            </div>
            <p className="meta">
              {focusMode === 'relaxed'
                ? '计时器默认在右下角。点「…」可调整音乐、结算或取消。双击时间可将小窗移回右下角。'
                : '暂停和休息时也会保持全屏锁定。结束或取消专注后即可离开。'}
              关联待办仍需手动勾选。
            </p>
          </div>
        </aside>
      </div>
    </Modal>
  )
}

export function FocusBar({ route, expandedId, setExpandedId }) {
  const { data, lookup, refresh, edit, toast } = useStack()
  const session = data.focus?.active
  const locked = focusLocksWorkspace(session)
  const [nowMs, setNowMs] = useState(Date.now)
  const [busy, setBusy] = useState(false)
  const [confirmCancel, setConfirmCancel] = useState(false)
  const [settled, setSettled] = useState(null)

  useEffect(() => {
    setConfirmCancel(false)
    if (session) setSettled(null)
  }, [session?.id])

  useEffect(() => {
    if (!locked) return
    const prevOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const previous = document.activeElement
    const overlay = document.querySelector('.focus-overlay')
    overlay?.focus({ preventScroll: true })
    return () => {
      document.body.style.overflow = prevOverflow
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }
  }, [locked])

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

  if (!session)
    return settled ? <FocusSettleModal session={settled} onClose={() => setSettled(null)} /> : null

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
  const targetProject = session.projectId && lookup(session.projectId)
  const primaryTarget = targetTask?.title || session.label || targetPlan?.title || targetProject?.title || '自由专注'
  const secondaryTarget = [
    targetProject && targetProject.title !== primaryTarget ? '项目 · ' + targetProject.title : null,
    targetPlan && targetPlan.title !== primaryTarget ? `学习计划：${targetPlan.title}` : null,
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
        // Keep the user's current editor mounted when finishing from the corner.
        if (locked) edit({ special: 'focusSettle', session: updated })
        else setSettled(updated)
      } else if (action === 'abandon') {
        setConfirmCancel(false)
        toast(locked ? '已取消本次专注，已恢复使用 Soul Stack' : '已取消本次专注')
      }
    } catch (err) {
      toast(err.message)
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  if (!locked)
    return (
      <FocusCorner
        key={session.id}
        route={route}
        session={session}
        expanded={expandedId === session.id}
        setExpandedId={setExpandedId}
        target={primaryTarget}
        phase={isPomodoro ? phaseNames[session.phase] : '自由正计时'}
        time={displayClock}
        totalSeconds={totalFocusSeconds}
        ratio={ratio}
        awaiting={awaiting}
        runAction={runAction}
        busy={busy}
      />
    )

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
