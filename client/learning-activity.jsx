import { focusHistory, formatDuration } from '../shared/focus-summary.mjs'
import React, { useMemo, useState } from 'react'
import { Flame, CalendarRange, ChevronDown, ChevronUp } from 'lucide-react'
import { useStack, formatDate } from './common'
import { computeLearningAnalytics } from '../shared/spaced-repetition.mjs'
import './learning-extras.css'

export const LearningHeatmapCard = React.memo(function LearningHeatmapCard({
  planId = null,
  collapsible = false,
}) {
  const { data, live, open, edit } = useStack()
  const [collapsed, setCollapsed] = useState(false)
  const [selectedDate, setSelectedDate] = useState(null)
  const [focusedDate, setFocusedDate] = useState(null)

  const analytics = useMemo(() => {
    const plans = new Set(live.filter((r) => r.kind === 'learningPlan').map((r) => r.id))
    return computeLearningAnalytics({
      entries: live.filter((r) => r.kind === 'learningEntry'),
      focusSessions: focusHistory(data.focus).filter((s) => plans.has(s.planId)),
      reviewLogs: [...(data.learningReview?.recentLogs || []), ...(data.learningReview?.olderLogs || [])],
      today: data.today,
      planId,
      days: 112,
    })
  }, [live, data.focus, data.learningReview, data.today, planId])

  const detail = selectedDate ? analytics.byDay.get(selectedDate) : null
  const activeDate = analytics.cells.some((cell) => cell.date === focusedDate)
    ? focusedDate
    : analytics.cells.at(-1)?.date

  // Columns are weeks. Keep the whole chart to a single Tab stop, with
  // arrow keys for inspecting individual days and Enter for details.
  function moveDay(event) {
    const cells = event.currentTarget.querySelectorAll('.heatmap-cell')
    const index = Array.prototype.indexOf.call(cells, event.target)
    if (index < 0) return
    const next = {
      ArrowLeft: index - 7,
      ArrowRight: index + 7,
      ArrowUp: index - 1,
      ArrowDown: index + 1,
      Home: 0,
      End: cells.length - 1,
    }[event.key]
    if (next === undefined) return
    event.preventDefault()
    cells[next]?.focus()
  }

  return (
    <section className="heatmap-card" aria-label="学习热力图">
      <div className="line wrap">
        <div className="row wrap">
          <strong className="row" style={{ fontSize: 15 }}>
            <Flame size={16} color="#e67e22" />近 16 周学习热力图
          </strong>
          <span className="learning-metric-pill">连续 {analytics.currentStreak} 天</span>
          <span className="learning-metric-pill">最长连续 {analytics.longestStreak} 天</span>
          {analytics.recallRate30 != null && (
            <span className="learning-metric-pill">
              30 天复习正确率 {analytics.recallRate30}%（{analytics.reviews30Count} 次）
            </span>
          )}
        </div>
        <div className="row">
          <span className="heatmap-legend" aria-hidden="true">
            少
            <span className="swatch" style={{ background: '#efeff6' }} />
            <span className="swatch" style={{ background: '#dcd6ff' }} />
            <span className="swatch" style={{ background: '#b5a9f7' }} />
            <span className="swatch" style={{ background: '#8472ea' }} />
            <span className="swatch" style={{ background: '#5845cd' }} />多
          </span>
          {collapsible && (
            <button
              type="button"
              className="icon"
              aria-label={collapsed ? '展开学习热力图' : '收起学习热力图'}
              onClick={() => setCollapsed((v) => !v)}
            >
              {collapsed ? <ChevronDown size={16} /> : <ChevronUp size={16} />}
            </button>
          )}
        </div>
      </div>

      {!collapsed && (
        <>
          <div className="heatmap-scroll">
            <div className="heatmap-grid" role="group" aria-label="每日学习活动" onKeyDown={moveDay}>
              {analytics.cells
                .filter((_, i) => i % 7 === 0)
                .map((start, i) => (
                  <div className="heatmap-week" key={start.date}>
                    <span aria-hidden="true">
                      {Number(start.date.slice(5, 7))}/{Number(start.date.slice(8))}
                    </span>
                    {analytics.cells.slice(i * 7, i * 7 + 7).map((cell) => {
                      const label = `${cell.date}：${cell.minutes} 分钟，${cell.entryCount} 条记录，${cell.reviewCount} 次复习`
                      return (
                        <button
                          key={cell.date}
                          type="button"
                          title={label}
                          aria-label={label}
                          data-date={cell.date}
                          tabIndex={activeDate === cell.date ? 0 : -1}
                          onFocus={() => setFocusedDate(cell.date)}
                          aria-pressed={selectedDate === cell.date}
                          className={
                            'heatmap-cell' +
                            (cell.level ? ` l${cell.level}` : '') +
                            (selectedDate === cell.date ? ' selected' : '')
                          }
                          onClick={() => setSelectedDate((prev) => (prev === cell.date ? null : cell.date))}
                        />
                      )
                    })}
                  </div>
                ))}
            </div>
          </div>

          {selectedDate && (
            <div className="heatmap-day-detail">
              <div className="line">
                <strong>{selectedDate} 真实学习明细</strong>
                <span className="meta">
                  {detail
                    ? `${formatDuration(detail.minutes)} · ${detail.entryCount} 条记录 · ${detail.reviewCount} 次复习`
                    : '当天暂无学习或复习记录'}
                </span>
              </div>
              {detail?.entries.map((entry) => (
                <button key={entry.id} className="link" onClick={() => open(entry.id)}>
                  记录：{entry.title}
                  {entry.durationMinutes ? `（${entry.durationMinutes} 分钟）` : ''}
                </button>
              ))}
              {detail?.sessions.map((s) => (
                <button
                  type="button"
                  key={s.id}
                  className="link"
                  onClick={() => edit({ special: 'focusSettle', session: s })}
                >
                  {s.reviewTitle || s.label || '学习专注'}（{Math.max(1, Math.round(s.elapsedSeconds / 60))}{' '}
                  分钟）
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
})

export function PlanScheduleComparison({ stages }) {
  if (!stages.length) return null
  function diffLabel(stage) {
    if (!stage.completedAt) return '进行中'
    if (!stage.targetDate) return '已完成（未设目标日）'
    const actualIso = formatDate(stage.completedAt)
    const [y1, m1, d1] = stage.targetDate.split('-').map(Number)
    const [y2, m2, d2] = actualIso.split('-').map(Number)
    const diff = Math.round((Date.UTC(y2, m2 - 1, d2) - Date.UTC(y1, m1 - 1, d1)) / 86_400_000)
    if (diff === 0) return '按期完成'
    return diff < 0 ? `提前 ${Math.abs(diff)} 天` : `延后 ${diff} 天`
  }

  return (
    <section className="heatmap-card" aria-label="计划与实际日期对比">
      <div className="row" style={{ fontWeight: 600, fontSize: 15 }}>
        <CalendarRange size={16} color="var(--purple)" />
        阶段计划日期 vs 实际完成日期
      </div>
      <div className="schedule-table-wrap">
        <table className="schedule-table">
          <thead>
            <tr>
              <th>阶段</th>
              <th>计划区间</th>
              <th>实际完成</th>
              <th>偏差</th>
            </tr>
          </thead>
          <tbody>
            {stages.map((s, i) => {
              const delta = diffLabel(s)
              const cls =
                delta.startsWith('提前') || delta === '按期完成'
                  ? 'delta-early'
                  : delta.startsWith('延后')
                    ? 'delta-late'
                    : ''
              return (
                <tr key={s.id}>
                  <td>
                    阶段 {i + 1} · {s.title}
                  </td>
                  <td>
                    {s.startDate || '—'} ~ {s.targetDate || '—'}
                  </td>
                  <td>{s.completedAt ? formatDate(s.completedAt) : '尚未完成'}</td>
                  <td className={cls}>{delta}</td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </section>
  )
}
