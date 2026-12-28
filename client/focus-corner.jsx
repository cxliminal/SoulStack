import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Coffee, Ellipsis, GripVertical, Pause, Play, SkipForward, Square } from 'lucide-react'
import { roundInCycle } from '../shared/focus-clock.mjs'
import { formatTimer } from '../shared/focus-summary.mjs'
import { FocusMusic } from './focus-music'
import { useFocusPosition } from './use-focus-position'
import './focus-corner.css'

// The corner timer consumes the same session, computed clock and controls as
// the full-screen card. Switching pages or opening the music library never
// starts a second clock.
export function FocusCorner({
  session,
  route,
  expanded,
  setExpandedId,
  target,
  phase,
  time,
  totalSeconds,
  ratio,
  awaiting,
  runAction,
  busy,
}) {
  const { ref, handleProps, dragging } = useFocusPosition(route)
  const more = useRef(null)
  const [confirm, setConfirm] = useState(false)
  const pomodoro = session.mode === 'pomodoro'
  const rest = session.phase !== 'focus'
  const paused = session.status === 'paused'
  const action = awaiting ? 'next_phase' : paused ? 'resume' : 'pause'
  const label = awaiting ? (rest ? '开始下一轮专注' : '进入休息') : paused ? '继续' : '暂停'
  const Icon = awaiting ? (rest ? Play : Coffee) : paused ? Play : Pause
  const status = awaiting ? (rest ? '休息结束' : '本轮完成') : paused ? '已暂停' : phase
  const dismiss = () => {
    setConfirm(false)
    setExpandedId(null)
  }

  useEffect(() => {
    if (!expanded) return
    const outside = (event) => {
      if (ref.current?.contains(event.target) || event.target.closest?.('.fm-library')) return
      setConfirm(false)
      setExpandedId(null)
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [expanded, ref, setExpandedId])

  return createPortal(
    <aside
      ref={ref}
      className="focus-corner"
      aria-label="宽松专注计时器"
      data-expanded={expanded}
      data-long={time.length > 5}
      data-dragging={dragging}
      data-awaiting={awaiting}
      data-break={rest}
      data-paused={paused}
      onKeyDown={(event) => {
        if (!ref.current?.contains(event.target)) return
        if (event.key === 'Escape' && expanded) {
          event.preventDefault()
          event.stopPropagation()
          if (confirm) setConfirm(false)
          else dismiss()
          more.current?.focus({ preventScroll: true })
        }
      }}
    >
      <div className="fc-strip">
        <div className="fc-handle" {...handleProps}>
          <GripVertical size={15} aria-hidden="true" />
          <span className="fc-time">
            <strong role="timer" aria-live="off">
              {time}
            </strong>
            <span role="status">{status}</span>
          </span>
        </div>
        <button
          type="button"
          className="fc-control"
          disabled={busy}
          title={label}
          aria-label={label}
          onClick={() => runAction(action)}
        >
          <svg viewBox="0 0 40 40" className="fc-ring" aria-hidden="true">
            <circle cx="20" cy="20" r="18" opacity=".16" />
            <circle cx="20" cy="20" r="18" pathLength="100" strokeDasharray={100 * ratio + ' 100'} />
          </svg>
          <Icon size={16} fill={awaiting && !rest ? 'none' : 'currentColor'} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="fc-more"
          ref={more}
          aria-expanded={expanded}
          aria-label={expanded ? '收起专注面板' : '展开专注面板'}
          title={expanded ? '收起' : '专注详情、音乐与结算'}
          onClick={() => (expanded ? dismiss() : setExpandedId(session.id))}
        >
          {expanded ? <ChevronDown size={18} /> : <Ellipsis size={19} />}
        </button>
      </div>
      {expanded && (
        <div className="fc-details">
          <div className="fc-target">
            <strong title={target}>{target}</strong>
            <span>
              {pomodoro
                ? phase + ' · 第 ' + roundInCycle(session) + '/' + session.roundsPerCycle + ' 轮'
                : '自由正计时'}{' '}
              · 已专注 {formatTimer(totalSeconds)}
            </span>
          </div>
          <FocusMusic session={session} pomodoro={pomodoro} />
          {confirm ? (
            <div className="fc-confirm">
              <p role="alert">取消后，本次专注时长不会计入记录。</p>
              <div className="fc-actions">
                <button type="button" className="outline" disabled={busy} onClick={() => setConfirm(false)}>
                  返回计时器
                </button>
                <button
                  type="button"
                  className="destruct"
                  disabled={busy}
                  onClick={() => runAction('abandon')}
                >
                  确认取消
                </button>
              </div>
            </div>
          ) : (
            <>
              {awaiting && (
                <p className="meta">
                  {rest ? '休息结束，点播放开始下一轮。' : '本轮完成，点咖啡杯进入休息。'}
                </p>
              )}
              {rest && !awaiting && (
                <button
                  type="button"
                  className="outline"
                  disabled={busy}
                  onClick={() => runAction('skip_break')}
                >
                  <SkipForward size={15} />
                  跳过休息
                </button>
              )}
              <div className="fc-actions">
                <button type="button" className="link" disabled={busy} onClick={() => setConfirm(true)}>
                  取消专注
                </button>
                <button
                  type="button"
                  className={awaiting ? 'outline' : 'primary'}
                  disabled={busy}
                  onClick={() => runAction('finish')}
                >
                  <Square size={13} />
                  结束并结算
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </aside>,
    document.body,
  )
}
