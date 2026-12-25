import { LiquidTabs } from './liquid'
import { focusHistory } from '../shared/learning.mjs'
import React, { useMemo, useState } from 'react'
import {
  BookOpen,
  HelpCircle,
  Plus,
  Pencil,
  Trash2,
  ExternalLink,
  CheckCircle2,
  MessageCircle,
  Sparkles,
  UserRound,
  FileCheck2,
  Flame,
  CalendarRange,
  ChevronDown,
  ChevronUp,
} from 'lucide-react'
import { Modal, EditorForm, Badge, Busy, Empty, api, useStack, labels, go, formatDate } from './common'
import { formatDuration } from '../shared/learning.mjs'
import { computeLearningAnalytics } from '../shared/spaced-repetition.mjs'
import './learning-extras.css'

export function LearningHeatmapCard({ planId = null, collapsible = false }) {
  const { data, live, open, edit } = useStack()
  const [collapsed, setCollapsed] = useState(false)
  const [selectedDate, setSelectedDate] = useState(null)
  const [focusedDate, setFocusedDate] = useState(null)

  const entries = live.filter((r) => r.kind === 'learningEntry')
  const planIds = new Set(live.filter(r => r.kind === 'learningPlan').map(r => r.id))
  const focusRecent = focusHistory(data.focus).filter(s => planIds.has(s.planId))
  const reviewLogs = useMemo(() => [
    ...(data.learningReview?.recentLogs || []), ...(data.learningReview?.olderLogs || []),
  ], [data.learningReview])

  const analytics = useMemo(
    () =>
      computeLearningAnalytics({
        entries,
        focusSessions: focusRecent,
        reviewLogs,
        today: data.today,
        planId,
        days: 112,
      }),
    [entries, focusRecent, reviewLogs, data.today, planId],
  )

  const detail = selectedDate ? analytics.byDay.get(selectedDate) : null
  const activeDate = analytics.cells.some(cell => cell.date === focusedDate)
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
                <button type="button" key={s.id} className="link" onClick={() => edit({special:'focusSettle', session:s})}>
                  {s.reviewTitle || s.label || '学习专注'}（{Math.max(1, Math.round(s.elapsedSeconds / 60))} 分钟）
                </button>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}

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
              const cls = delta.startsWith('提前') || delta === '按期完成' ? 'delta-early' : delta.startsWith('延后') ? 'delta-late' : ''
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

export function LearningResourcesAndBlockersTab({ plan, stages }) {
  const { data, live, lookup, edit, act, api: _api, refresh, toast, startDraft } = useStack()
  const [blockerFilter, setBlockerFilter] = useState('open')
  const [convertingId, setConvertingId] = useState(null)

  const resources = live.filter((r) => r.kind === 'learningResource' && r.planId === plan.id)
  const blockers = live.filter((r) => r.kind === 'learningBlocker' && r.planId === plan.id)
  const visibleBlockers = blockers.filter((b) => blockerFilter === 'all' || b.status === blockerFilter)

  async function bumpResource(res, delta) {
    const next = Math.max(0, (res.progressCurrent || 0) + delta)
    const clamped = res.progressTotal ? Math.min(res.progressTotal, next) : next
    const nextStatus =
      res.progressTotal && clamped >= res.progressTotal
        ? 'completed'
        : clamped > 0 && res.status === 'planned'
          ? 'in_progress'
          : res.status
    await act(res, 'update', { progressCurrent: clamped, status: nextStatus })
  }

  async function convertBlocker(blocker) {
    if (convertingId) return
    setConvertingId(blocker.id)
    try {
      await api('learning/blocker-to-card', { blockerId: blocker.id, cardType: 'mistake' })
      await refresh()
      toast(`已将卡点「${blocker.title}」转为复习卡片`)
    } catch (err) {
      toast(err.message)
    } finally {
      setConvertingId(null)
    }
  }

  return (
    <div className="extras-section">
      {/* Learning Resources */}
      <section className="extras-block" aria-label="学习资料进度">
        <div className="line wrap">
          <h2 className="row" style={{ fontSize: 16 }}>
            <BookOpen size={18} />
            学习资料与进度 <span className="count">{resources.length}</span>
          </h2>
          <button
            className="outline"
            onClick={() => edit({ kind: 'learningResource', planId: plan.id })}
          >
            <Plus size={15} />
            添加资料
          </button>
        </div>

        {resources.length > 0 ? (
          resources.map((res) => {
            const pct =
              res.progressTotal && res.progressTotal > 0
                ? Math.min(100, Math.round((res.progressCurrent / res.progressTotal) * 100))
                : res.status === 'completed'
                  ? 100
                  : 0
            const stage = stages.find((s) => s.id === res.stageId)
            const recommender = res.recommenderId && lookup(res.recommenderId)
            return (
              <article key={res.id} data-resource-id={res.id} className="resource-card">
                <div className="line wrap">
                  <div className="row wrap">
                    <Badge status={res.resourceType} />
                    <strong>{res.title}</strong>
                    <Badge status={res.status} />
                  </div>
                  <button
                    className="icon"
                    title="编辑资料"
                    aria-label={'编辑' + res.title}
                    onClick={() => edit(res)}
                  >
                    <Pencil size={15} />
                  </button>
                </div>

                {res.progressTotal != null && (
                  <div className="learning-progress-bar" aria-hidden="true">
                    <div
                      className={'learning-progress-fill' + (res.status === 'completed' ? ' done' : '')}
                      style={{ width: `${pct}%` }}
                    />
                  </div>
                )}

                <div className="resource-progress-row">
                  <div className="meta">
                    <strong>
                      进度：{res.progressCurrent}
                      {res.progressTotal != null ? ` / ${res.progressTotal}` : ''} {res.unit}
                      {res.progressTotal != null ? `（${pct}%）` : ''}
                    </strong>
                    {stage && <span>阶段：{stage.title}</span>}
                    {recommender && (
                      <button className="link" onClick={() => go('people/' + recommender.id)}>
                        <UserRound size={13} />
                        推荐人：{recommender.title}
                      </button>
                    )}
                  </div>
                  <div className="resource-step-btns">
                    <button
                      type="button"
                      onClick={() => bumpResource(res, 1)}
                      disabled={res.progressTotal != null && res.progressCurrent >= res.progressTotal}
                    >
                      +1 {res.unit}
                    </button>
                    <button
                      type="button"
                      onClick={() => bumpResource(res, 5)}
                      disabled={res.progressTotal != null && res.progressCurrent >= res.progressTotal}
                    >
                      +5 {res.unit}
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        edit({
                          kind: 'learningEntry',
                          planId: plan.id,
                          stageId: res.stageId || null,
                          title: `推进资料：${res.title}`,
                          entryType: 'evidence',
                          studiedOn: data.today,
                          evidenceText: `资料「${res.title}」当前推进到 ${res.progressCurrent}${res.progressTotal ? ' / ' + res.progressTotal : ''} ${res.unit}`,
                          evidenceUrl: res.url || '',
                        })
                      }
                    >
                      <FileCheck2 size={13} />
                      同步记证据
                    </button>
                  </div>
                </div>

                {res.url && (
                  <a className="entry-url" href={res.url} target="_blank" rel="noreferrer">
                    <ExternalLink size={13} />
                    {res.url}
                  </a>
                )}
                {res.notes && <p className="meta">{res.notes}</p>}
              </article>
            )
          })
        ) : (
          <Empty>还没有登记学习资料。可以把正在读的书、网课、论文或文档加进来追踪进度。</Empty>
        )}
      </section>

      {/* Blockers / Questions */}
      <section className="extras-block" aria-label="疑问与卡点清单">
        <div className="line wrap">
          <h2 className="row" style={{ fontSize: 16 }}>
            <HelpCircle size={18} />
            疑问与卡点清单 <span className="count">{blockers.filter((b) => b.status === 'open').length}</span>
          </h2>
          <div className="row wrap">
            <LiquidTabs className="tabs">
              {[
                ['open', '待解决'],
                ['resolved', '已解决'],
                ['all', '全部'],
              ].map(([k, label]) => (
                <button key={k} className={blockerFilter === k ? 'chosen' : ''} onClick={() => setBlockerFilter(k)}>
                  {label}
                </button>
              ))}
            </LiquidTabs>
            <button
              className="outline"
              onClick={() => edit({ kind: 'learningBlocker', planId: plan.id })}
            >
              <Plus size={15} />
              记录卡点
            </button>
          </div>
        </div>

        {visibleBlockers.length > 0 ? (
          visibleBlockers.map((blocker) => {
            const stage = stages.find((s) => s.id === blocker.stageId)
            const mentor = blocker.mentorId && lookup(blocker.mentorId)
            const card = blocker.convertedCardId && lookup(blocker.convertedCardId)
            return (
              <article
                key={blocker.id}
                data-blocker-id={blocker.id}
                className={'blocker-card ' + blocker.status}
              >
                <div className="line wrap">
                  <div className="row wrap">
                    <Badge status={blocker.status} />
                    <strong>{blocker.title}</strong>
                  </div>
                  <button
                    className="icon"
                    title="编辑卡点"
                    aria-label={'编辑' + blocker.title}
                    onClick={() => edit(blocker)}
                  >
                    <Pencil size={15} />
                  </button>
                </div>

                {blocker.detail && <p className="entry-body">{blocker.detail}</p>}
                {blocker.resolution && (
                  <div className="entry-section">
                    <small>我的理解 / 解答</small>
                    <div className="entry-body">{blocker.resolution}</div>
                  </div>
                )}

                <div className="line wrap">
                  <div className="meta">
                    {stage && <span>阶段：{stage.title}</span>}
                    {mentor && (
                      <button className="link" onClick={() => go('people/' + mentor.id)}>
                        <UserRound size={13} />
                        请教对象：{mentor.title}
                      </button>
                    )}
                    {blocker.resolvedAt && <span>解决于 {formatDate(blocker.resolvedAt)}</span>}
                  </div>
                  <div className="row wrap">
                    {blocker.status === 'open' && (
                      <>
                        <button
                          className="outline"
                          onClick={() => {
                            startDraft(
                              `我在学习「${plan.title}」时遇到一个卡点：「${blocker.title}」${blocker.detail ? '。背景：' + blocker.detail : ''}。请帮我用通俗例子讲清楚。`,
                            )
                          }}
                        >
                          <MessageCircle size={14} />
                          问 AI 讲解
                        </button>
                        <button
                          className="primary"
                          onClick={() => edit({ special: 'resolveBlocker', blocker })}
                        >
                          <CheckCircle2 size={14} />
                          标记已解决
                        </button>
                      </>
                    )}
                    {blocker.status === 'resolved' && !card && (
                      <button
                        className="outline"
                        disabled={convertingId === blocker.id}
                        onClick={() => convertBlocker(blocker)}
                      >
                        {convertingId === blocker.id ? <Busy /> : <Sparkles size={14} />}
                        一键转为复习卡片
                      </button>
                    )}
                    {card && (
                      <button className="link" onClick={() => edit(card)}>
                        已转复习卡片：{card.title}
                      </button>
                    )}
                  </div>
                </div>
              </article>
            )
          })
        ) : (
          <Empty>
            {blockerFilter === 'open'
              ? '目前没有待解决的卡点。学习中遇到没搞懂的问题可以随手记下来。'
              : '暂无符合条件的卡点记录。'}
          </Empty>
        )}
      </section>
    </div>
  )
}

export function ResolveBlockerModal({ blocker, onClose }) {
  const { write, refresh, toast } = useStack()
  const [resolution, setResolution] = useState(blocker.resolution || '')
  const [makeCard, setMakeCard] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')

  async function submit(e) {
    e.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      if (makeCard) {
        const { reused } = await api('learning/blocker-to-card', {
          blockerId: blocker.id,
          cardType: 'mistake',
          resolve: { version: blocker.version, resolution: resolution.trim() },
        })
        await refresh()
        toast(reused ? '已解决卡点并保留原复习卡片' : '已解决卡点并生成一张复习卡片')
      } else {
        await write(blocker, 'update', { status: 'resolved', resolution: resolution.trim() })
      }
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal title="标记卡点已解决" onClose={() => !saving && onClose()}>
      <EditorForm
        onSubmit={submit}
        error={error}
        actions={
          <>
            <button type="button" className="outline" disabled={saving} onClick={onClose}>
              取消
            </button>
            <button className="primary" disabled={saving}>
              {saving && <Busy />}
              确认解决
            </button>
          </>
        }
      >
        <p>
          <strong>{blocker.title}</strong>
        </p>
        <label>
          我的理解 / 解答
          <textarea
            data-focus
            required
            rows={4}
            value={resolution}
            placeholder="用自己的话写清楚是怎么解决的，方便日后复习…"
            onChange={(e) => setResolution(e.target.value)}
          />
        </label>
        <label className="row" style={{ cursor: 'pointer', justifyContent: 'flex-start' }}>
          <input
            type="checkbox"
            style={{ width: 'auto' }}
            checked={makeCard}
            onChange={(e) => setMakeCard(e.target.checked)}
          />
          <span>同时一键转为复习卡片（防止以后再踩坑）</span>
        </label>
      </EditorForm>
    </Modal>
  )
}

export function LearningResourceEditor({ record: r, onClose }) {
  const { live, write } = useStack()
  const { id } = r
  const plans = live.filter((item) => item.kind === 'learningPlan')
  const stages = live.filter((item) => item.kind === 'learningStage')
  const people = live.filter((item) => item.kind === 'person')
  const [form, setForm] = useState(() => ({
    title: r.title || '',
    planId: r.planId || plans[0]?.id || '',
    stageId: r.stageId || null,
    recommenderId: r.recommenderId || null,
    resourceType: r.resourceType || 'book',
    url: r.url || '',
    unit: r.unit || '页',
    progressCurrent: r.progressCurrent ?? 0,
    progressTotal: r.progressTotal ?? '',
    status: r.status || 'planned',
    notes: r.notes || '',
  }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const setField = (k, v) => setForm((prev) => ({ ...prev, [k]: v }))
  const planStages = form.planId ? stages.filter((s) => s.planId === form.planId) : []

  async function save(e) {
    e.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const changes = {
        title: form.title.trim(),
        planId: form.planId,
        stageId: form.stageId || null,
        recommenderId: form.recommenderId || null,
        resourceType: form.resourceType,
        url: form.url.trim(),
        unit: form.unit.trim() || '页',
        progressCurrent: Number(form.progressCurrent) || 0,
        progressTotal: form.progressTotal === '' || form.progressTotal == null ? null : Number(form.progressTotal),
        status: form.status,
        notes: form.notes.trim(),
      }
      if (id) {
        for (const k in changes) {
          if (JSON.stringify(changes[k]) === JSON.stringify(r[k])) delete changes[k]
        }
        if (!Object.keys(changes).length) {
          onClose()
          return
        }
      }
      await write(r, id ? 'update' : 'create', changes)
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal title={(id ? '编辑' : '添加') + '学习资料'} onClose={() => !saving && onClose()}>
      <EditorForm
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
            <button className="primary" disabled={saving}>
              {saving && <Busy />}
              保存资料
            </button>
          </>
        }
      >
        <label>
          资料名称
          <input
            data-focus
            required
            maxLength={500}
            value={form.title}
            placeholder="例如 《Rust 程序设计语言》"
            onChange={(e) => setField('title', e.target.value)}
          />
        </label>
        <div className="field-grid">
          <label>
            所属学习计划
            <select
              required
              value={form.planId}
              onChange={(e) => {
                setField('planId', e.target.value)
                setField('stageId', null)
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
            资料类型
            <select value={form.resourceType} onChange={(e) => setField('resourceType', e.target.value)}>
              <option value="book">书籍</option>
              <option value="course">课程</option>
              <option value="video">视频</option>
              <option value="article">文章</option>
              <option value="paper">论文</option>
              <option value="local">本地资料</option>
            </select>
          </label>
          <label>
            当前进度
            <input
              type="number"
              min={0}
              value={form.progressCurrent}
              onChange={(e) => setField('progressCurrent', e.target.value)}
            />
          </label>
          <label>
            总进度（选填）
            <input
              type="number"
              min={1}
              placeholder="例如 520"
              value={form.progressTotal}
              onChange={(e) => setField('progressTotal', e.target.value)}
            />
          </label>
          <label>
            进度单位
            <input
              maxLength={24}
              value={form.unit}
              placeholder="页 / 讲 / 章 / %"
              onChange={(e) => setField('unit', e.target.value)}
            />
          </label>
          <label>
            状态
            <select value={form.status} onChange={(e) => setField('status', e.target.value)}>
              <option value="planned">想学</option>
              <option value="in_progress">在学</option>
              <option value="completed">已读完</option>
            </select>
          </label>
          {planStages.length > 0 && (
            <label>
              关联阶段
              <select value={form.stageId || ''} onChange={(e) => setField('stageId', e.target.value || null)}>
                <option value="">不限定阶段</option>
                {planStages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          {people.length > 0 && (
            <label>
              推荐人 / 导师（人脉）
              <select
                value={form.recommenderId || ''}
                onChange={(e) => setField('recommenderId', e.target.value || null)}
              >
                <option value="">无</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <label>
          参考链接（选填）
          <input type="url" value={form.url} placeholder="https://..." onChange={(e) => setField('url', e.target.value)} />
        </label>
        <label>
          一句话评注（选填）
          <textarea rows={2} value={form.notes} onChange={(e) => setField('notes', e.target.value)} />
        </label>
      </EditorForm>
    </Modal>
  )
}

export function LearningBlockerEditor({ record: r, onClose }) {
  const { live, write } = useStack()
  const { id } = r
  const plans = live.filter((item) => item.kind === 'learningPlan')
  const stages = live.filter((item) => item.kind === 'learningStage')
  const people = live.filter((item) => item.kind === 'person')
  const [form, setForm] = useState(() => ({
    title: r.title || '',
    planId: r.planId || plans[0]?.id || '',
    stageId: r.stageId || null,
    mentorId: r.mentorId || null,
    detail: r.detail || '',
    status: r.status || 'open',
    resolution: r.resolution || '',
  }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const setField = (k, v) => setForm((prev) => ({ ...prev, [k]: v }))
  const planStages = form.planId ? stages.filter((s) => s.planId === form.planId) : []

  async function save(e) {
    e.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      const changes = {
        title: form.title.trim(),
        planId: form.planId,
        stageId: form.stageId || null,
        mentorId: form.mentorId || null,
        detail: form.detail.trim(),
        status: form.status,
        resolution: form.resolution.trim(),
      }
      if (id) {
        for (const k in changes) {
          if (JSON.stringify(changes[k]) === JSON.stringify(r[k])) delete changes[k]
        }
        if (!Object.keys(changes).length) {
          onClose()
          return
        }
      }
      await write(r, id ? 'update' : 'create', changes)
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal title={(id ? '编辑' : '记录') + '疑问卡点'} onClose={() => !saving && onClose()}>
      <EditorForm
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
            <button className="primary" disabled={saving}>
              {saving && <Busy />}
              保存卡点
            </button>
          </>
        }
      >
        <label>
          卡点 / 疑问简述
          <input
            data-focus
            required
            maxLength={500}
            value={form.title}
            placeholder="例如 结构体里的生命周期标注为什么不能省略？"
            onChange={(e) => setField('title', e.target.value)}
          />
        </label>
        <div className="field-grid">
          <label>
            所属学习计划
            <select
              required
              value={form.planId}
              onChange={(e) => {
                setField('planId', e.target.value)
                setField('stageId', null)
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
            状态
            <select value={form.status} onChange={(e) => setField('status', e.target.value)}>
              <option value="open">待解决</option>
              <option value="resolved">已解决</option>
            </select>
          </label>
          {planStages.length > 0 && (
            <label>
              关联阶段
              <select value={form.stageId || ''} onChange={(e) => setField('stageId', e.target.value || null)}>
                <option value="">不限定阶段</option>
                {planStages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.title}
                  </option>
                ))}
              </select>
            </label>
          )}
          {people.length > 0 && (
            <label>
              请教对象（人脉）
              <select value={form.mentorId || ''} onChange={(e) => setField('mentorId', e.target.value || null)}>
                <option value="">暂不指定</option>
                {people.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <label>
          详细背景 / 报错 / 困惑点（选填）
          <textarea rows={3} value={form.detail} onChange={(e) => setField('detail', e.target.value)} />
        </label>
        <label>
          我的理解 / 解答（选填）
          <textarea rows={3} value={form.resolution} onChange={(e) => setField('resolution', e.target.value)} />
        </label>
      </EditorForm>
    </Modal>
  )
}
