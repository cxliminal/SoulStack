import React, { useEffect, useEffectEvent, useId, useState, useSyncExternalStore } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { isInQuietHours } from '../shared/quiet-hours.mjs'
import { workspaceReminders } from '../shared/reminder-views.mjs'
import { useStack } from './common'
import { playSound, soundSettings, subscribeSounds } from './sounds.mjs'

const beijingTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})

function useClockSound() {
  const { data } = useStack()
  const { clock, enabled, volume } = useSyncExternalStore(subscribeSounds, soundSettings)
  const active = enabled && volume > 0 && clock !== 'off' && !data.focus?.active
  const chime = useEffectEvent((at) => {
    const quiet = data.notifications?.settings
    if (quiet?.quietHoursEnabled && isInQuietHours(beijingTime.format(at), quiet.quietStart, quiet.quietEnd))
      return
    // Give a scheduled bell the downbeat if it falls on the hour.
    if (
      at % 60000 === 0 &&
      workspaceReminders(data).some((r) => r.status === 'pending' && Date.parse(r.time + '+08:00') === at)
    )
      return
    playSound(clock === 'hourly' ? 'hour' : (at / 1000) % 2 ? 'tick' : 'tock', 'clock')
  })

  useEffect(() => {
    if (!active) return
    let timer
    const interval = clock === 'hourly' ? 3600000 : 1000
    function schedule() {
      clearTimeout(timer)
      if (document.hidden || !document.hasFocus()) return
      const now = Date.now()
      const at = now - (now % interval) + interval
      timer = setTimeout(
        () => {
          const late = Date.now() - at
          if (!document.hidden && document.hasFocus() && late >= 0 && late < 500) chime(at)
          schedule()
        },
        at - now + 8,
      )
    }
    schedule()
    document.addEventListener('visibilitychange', schedule)
    window.addEventListener('focus', schedule)
    window.addEventListener('blur', schedule)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', schedule)
      window.removeEventListener('focus', schedule)
      window.removeEventListener('blur', schedule)
    }
  }, [active, clock])
}

// The display is hand-drawn on a 68 × 100 grid. Each digit has the same
// advance so a change of minute never nudges the rest of the layout.
const figures = [
  'M34 8C16 8 9 22 9 43V57C9 78 16 92 34 92S59 78 59 57V43C59 22 52 8 34 8Z',
  'M14 27L37 9Q41 6 41 12V92',
  'M10 30C13 3 53 1 57 25C59 39 52 47 40 57L12 83Q4 92 16 92H59',
  'M11 23C18 3 55 2 55 27C55 41 44 48 32 48C66 48 68 92 33 92C20 92 13 87 9 77',
  'M48 92V13Q48 1 41 13L9 63Q5 69 13 69H62',
  'M55 9H17L13 46C28 33 59 39 59 65C59 94 23 102 9 79',
  'M55 19C40 0 9 4 9 48V62C9 103 59 100 59 67C59 33 10 35 10 64',
  'M9 9H55Q63 9 59 16L23 92',
  'M34 48C4 48 4 8 34 8C64 8 64 48 34 48C1 48 0 92 34 92C68 92 67 48 34 48Z',
  'M13 81C28 100 59 96 59 52V38C59 -3 9 0 9 33C9 67 58 65 58 36',
]

function GlassDigit({ value }) {
  const id = useId()
  return (
    <svg viewBox="0 0 68 100" aria-hidden="true" fill="none" className="fluid-glyph">
      <defs>
        <linearGradient id={id} x1="4%" y1="0%" x2="75%" y2="100%">
          <stop stopColor="currentColor" stopOpacity=".99" />
          <stop offset=".36" stopColor="currentColor" stopOpacity=".72" />
          <stop offset=".76" stopColor="currentColor" stopOpacity=".51" />
          <stop offset="1" stopColor="currentColor" stopOpacity=".91" />
        </linearGradient>
        <linearGradient id={id + 'b'} x1="0%" y1="0%" x2="40%" y2="100%">
          <stop stopColor="currentColor" />
          <stop offset=".59" stopColor="currentColor" stopOpacity=".34" />
          <stop offset="1" stopColor="currentColor" stopOpacity=".88" />
        </linearGradient>
      </defs>
      <g strokeLinecap="round" strokeLinejoin="round">
        <path d={figures[value]} stroke={'url(#' + id + 'b)'} strokeWidth="15.2" />
        <path d={figures[value]} stroke={'url(#' + id + ')'} strokeWidth="12.8" />
      </g>
    </svg>
  )
}

function subscribe(notify) {
  window.addEventListener('soul-clock', notify)
  return () => window.removeEventListener('soul-clock', notify)
}
const faceName = () => document.documentElement.dataset.face || 'glass'
const ticks = Array.from({ length: 60 }, (_, i) => i)

function RollingTime({ time, face }) {
  const still = useReducedMotion()
  return (
    <span className="rolling-time">
      {Array.from(time).map((digit, i) =>
        digit === ':' ? (
          <span key={i} className="clock-points">
            <i />
            <i />
          </span>
        ) : (
          <span className="digit-slot" key={i}>
            <AnimatePresence initial={false}>
              <motion.span
                key={digit}
                className="clock-numeral"
                initial={still ? false : { y: '45%', rotateX: -66, opacity: 0 }}
                animate={{ y: 0, rotateX: 0, opacity: 1 }}
                exit={{ y: '-52%', rotateX: 64, opacity: 0 }}
                transition={
                  still
                    ? { duration: 0 }
                    : { type: 'spring', stiffness: 174, damping: 21, delay: (4 - i) * 0.025 }
                }
              >
                {face === 'glass' ? <GlassDigit value={digit} /> : digit}
              </motion.span>
            </AnimatePresence>
          </span>
        ),
      )}
    </span>
  )
}

function Dial({ time }) {
  const [hour, minute] = time.split(':').map(Number)
  const [start, setStart] = useState(() => Date.now() % 60000)
  useEffect(() => {
    const sync = () => setStart(Date.now() % 60000)
    document.addEventListener('visibilitychange', sync)
    return () => document.removeEventListener('visibilitychange', sync)
  }, [])
  return (
    <span className="analog-dial" data-lens="">
      <svg viewBox="0 0 120 120">
        <g stroke="currentColor" strokeLinecap="round">
          {ticks.map((i) => (
            <line
              key={i}
              transform={'rotate(' + i * 6 + ' 60 60)'}
              x1="60"
              x2="60"
              y1="6.7"
              y2={i % 5 ? 9.4 : 13}
              strokeOpacity={i % 5 ? 0.46 : 1}
              strokeWidth={i % 5 ? 1 : 2}
            />
          ))}
          <line
            x1="60"
            x2="60"
            y1="66"
            y2="35"
            strokeWidth="5.2"
            transform={'rotate(' + ((hour % 12) * 30 + minute / 2) + ' 60 60)'}
          />
          <line
            x1="60"
            x2="60"
            y1="67"
            y2="20"
            strokeWidth="3.6"
            transform={'rotate(' + minute * 6 + ' 60 60)'}
          />
        </g>
        <g className="sweeping-hand" key={start} style={{ '--phase': -start + 'ms' }}>
          <path d="M60 12V70" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" />
          <circle cx="60" cy="60" r="3.6" fill="currentColor" />
          <circle cx="60" cy="60" r="1.5" fill="#fff" />
        </g>
      </svg>
    </span>
  )
}

// Only the small seconds indicator updates each second. Use wall time on
// resumption instead of relying on a counter in a throttled browser tab.
function Seconds({ face }) {
  const [value, set] = useState(() => new Date().getSeconds())
  useEffect(() => {
    let timer
    function tick() {
      clearTimeout(timer)
      if (document.hidden) return
      set(new Date().getSeconds())
      timer = setTimeout(tick, 1008 - (Date.now() % 1000))
    }
    tick()
    document.addEventListener('visibilitychange', tick)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [])
  if (face === 'orbit')
    return (
      <span className="tick-meter">
        {ticks.map((i) => (
          <i key={i} data-elapsed={i <= value} data-now={i === value} />
        ))}
      </span>
    )
  return (
    <span className="second-bubble">
      <svg viewBox="0 0 60 60" fill="none">
        <circle
          cx="30"
          cy="30"
          r="27"
          stroke="currentColor"
          strokeDasharray="1.32 1.5074"
          strokeOpacity=".4"
          strokeWidth="3.6"
        />
        <circle
          cx="30"
          cy="30"
          r="27"
          stroke="currentColor"
          pathLength="60"
          strokeDasharray="60"
          strokeLinecap="round"
          strokeWidth="3.6"
          style={{ strokeDashoffset: 60 - value, transitionDuration: value === 0 ? '0ms' : undefined }}
        />
      </svg>
      <b>{String(value).padStart(2, '0')}</b>
    </span>
  )
}

export function LiveClock({ time }) {
  useClockSound()
  const face = useSyncExternalStore(subscribe, faceName)
  const hour = Number(time.slice(0, 2))
  const part =
    hour < 5
      ? '凌晨'
      : hour < 9
        ? '早晨'
        : hour < 12
          ? '上午'
          : hour < 14
            ? '中午'
            : hour < 18
              ? '下午'
              : '晚上'
  return (
    <time className="clock-face" role="img" aria-label={time} dateTime={time} title="北京时间">
      <span key={face} className={'clock-layout clock-' + face} aria-hidden="true">
        {face === 'dial' && <Dial time={time} />}
        <span className="clock-display">
          {face === 'dial' && (
            <span className="dial-caption">
              {part}
              <i />
              北京时间
            </span>
          )}
          <RollingTime face={face} time={time} />
          {face === 'orbit' && <Seconds face={face} />}
        </span>
        {face === 'glass' && <Seconds face={face} />}
      </span>
    </time>
  )
}
