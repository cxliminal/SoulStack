import React, { useMemo, useState } from 'react'
import { ChevronDown, Search, X } from 'lucide-react'
import { focusDay, focusHistory, formatDuration } from '../shared/learning.mjs'
import { formatDate, useStack } from './common'
import './focus-history.css'

// State includes the older compact rows too, unlike the task detail snapshot.
export function completedFocus(focus) {
  return focusHistory(focus).filter((s) => s.status === 'completed')
}

export function totalFocusSeconds(sessions) {
  return sessions.reduce((sum, s) => sum + (s.elapsedSeconds || 0), 0)
}

export function focusDuration(seconds) {
  return seconds < 60 ? seconds + ' 秒' : formatDuration(seconds / 60)
}

export function FocusHistory({ sessions, searchable = false, limit = 5, disabled = false }) {
  const { live, edit } = useStack()
  const [query, setQuery] = useState('')
  const [pending, setPending] = useState(false)
  const [count, setCount] = useState(limit)
  const names = useMemo(() => new Map(live.map((item) => [item.id, item.title])), [live])
  const text = query.trim().toLowerCase()
  const isWritten = (s) => !!(s.reviewVersion || s.reviewTitle || s.loggedEntryId)
  const visible = sessions.filter((s) => {
    if (pending && isWritten(s)) return false
    if (!text) return true
    const fields = [
      s.reviewTitle,
      s.label,
      names.get(s.taskId),
      names.get(s.projectId),
      names.get(s.planId),
      names.get(s.stageId),
      names.get(s.loggedEntryId),
      s.mode === 'pomodoro' ? '番茄钟' : '自由计时',
    ]
    if (/\d/.test(text)) fields.push(focusDay(s))
    return fields.some((value) => value?.toLowerCase().includes(text))
  })
  const showSearch = searchable || sessions.length > limit || query || pending
  function search(value) {
    setQuery(value)
    setCount(limit)
  }
  return (
    <div className="focus-history">
      {showSearch && (
        <div className="focus-history-tools">
          <div className="focus-history-search">
            <Search size={14} />
            <input
              type="search"
              value={query}
              aria-label="搜索专注记录"
              placeholder="搜索专注记录"
              onChange={(e) => search(e.target.value)}
            />
            {query && (
              <button type="button" aria-label="清除专注搜索" onClick={() => search('')}>
                <X size={14} />
              </button>
            )}
          </div>
          <button
            type="button"
            aria-pressed={pending}
            onClick={() => {
              setPending(!pending)
              setCount(limit)
            }}
          >
            待复盘
          </button>
        </div>
      )}
      {visible.slice(0, count).map((s) => {
        const context =
          names.get(s.taskId) || names.get(s.stageId) || names.get(s.planId) || names.get(s.projectId)
        const title = s.reviewTitle || names.get(s.loggedEntryId) || s.label || context || '自由专注'
        const method =
          s.mode === 'pomodoro'
            ? '番茄钟' + (s.completedRounds ? ' · ' + s.completedRounds + ' 轮' : '')
            : '自由计时'
        return (
          <button
            type="button"
            key={s.id}
            data-session-id={s.id}
            className="focus-history-row"
            disabled={disabled}
            onClick={() => edit({ special: 'focusSettle', session: s })}
          >
            <span className="focus-history-detail">
              <strong title={title}>{title}</strong>
              {context && context !== title && <span title={context}>{context}</span>}
              <small>
                {formatDate(s.endedAt || s.startedAt, true)} · {method}
              </small>
            </span>
            <span className="focus-history-open">
              <span>{focusDuration(s.elapsedSeconds)}</span>
              <strong>{isWritten(s) ? '查看复盘' : '补写复盘'}</strong>
            </span>
          </button>
        )
      })}
      {!visible.length && <p className="meta">{text ? '没有匹配的专注记录。' : '暂时没有待复盘的专注。'}</p>}
      {count < visible.length && (
        <button
          type="button"
          className="link focus-history-more"
          onClick={() => setCount((prev) => prev + 20)}
        >
          <ChevronDown size={14} />
          显示更多（还剩 {visible.length - count} 次）
        </button>
      )}
    </div>
  )
}
