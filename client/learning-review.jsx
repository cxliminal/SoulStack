import './material/library.css'
import { LiquidTabs } from './liquid'
import { TemporalField } from './temporal-field'
import React, { useEffect, useMemo, useState } from 'react'
import {
  BrainCircuit,
  Plus,
  Pencil,
  Trash2,
  Eye,
  CheckCircle2,
  PauseCircle,
  PlayCircle,
  Sparkles,
  Bell,
} from 'lucide-react'
import { Badge, Busy, Empty, api, useStack, labels } from './common'
import { Modal, EditorForm } from './page-shell'
import { RecordAttachments, SentAttachments, useRecordAttachmentDraft } from './attachments'
import {
  cardMastery,
  DEFAULT_EBBINGHAUS_STEPS,
  isCardDue,
  normalizeEbbinghausSteps,
  previewIntervals,
} from '../shared/spaced-repetition.mjs'
import './learning-review.css'

const noteSource = /\n\n\[来源笔记\]\((#notes\/[a-f\d-]{36}\/L\d+)\)$/
function CardNoteSource({card}) {
  const source = card.back?.match(noteSource)?.[1]
  return source ? <a href={source} className="link small">打开来源笔记</a> : null
}

const ratingMeta = [
  { key: 'again', label: '忘了', shortcut: '1' },
  { key: 'hard', label: '模糊', shortcut: '2' },
  { key: 'good', label: '记住了', shortcut: '3' },
  { key: 'easy', label: '很熟练', shortcut: '4' },
]

export function ReviewQueueModal({ planId = null, onClose, embedded = false }) {
  const { data, live, lookup, refresh } = useStack()
  const initialQueue = useMemo(() => {
    return live
      .filter(
        (r) =>
          r.kind === 'learningCard' &&
          (!planId || r.planId === planId) &&
          isCardDue(r, data.today),
      )
      .sort((a, b) => String(a.nextReviewDate).localeCompare(String(b.nextReviewDate)))
  }, [planId])

  const [queue] = useState(() => initialQueue)
  const [index, setIndex] = useState(0)
  const [revealed, setRevealed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState([])
  const [error, setError] = useState('')

  const current = queue[index] ? lookup(queue[index].id) || queue[index] : null
  const done = index >= queue.length
  const intervals = current ? previewIntervals(current, data.today) : null

  async function submitRating(rating) {
    if (!current || busy) return
    setBusy(true)
    setError('')
    try {
      await api('learning/review-card', {
        cardId: current.id,
        version: current.version,
        rating,
      })
      setResults((prev) => [...prev, { cardId: current.id, rating }])
      setRevealed(false)
      setIndex((i) => i + 1)
      await refresh()
    } catch (err) {
      setError(err.message)
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    if (done || !current) return
    const onKey = (e) => {
      if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA') return
      if (!revealed && (e.code === 'Space' || e.key === 'Enter')) {
        e.preventDefault()
        setRevealed(true)
      } else if (revealed) {
        const hit = ratingMeta.find((r) => r.shortcut === e.key)
        if (hit) {
          e.preventDefault()
          submitRating(hit.key)
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [done, current?.id, current?.version, revealed, busy])

  const plan = current?.planId && lookup(current.planId)
  const stage = current?.stageId && lookup(current.stageId)
  const recalledCount = results.filter((r) => r.rating !== 'again').length
  const accuracy = results.length ? Math.round((recalledCount / results.length) * 100) : 0
  const allCards = live.filter((r) => r.kind === 'learningCard' && (!planId || r.planId === planId))
  const next7Days = Array.from({ length: 7 }, (_, offset) => {
    const dt = new Date(Date.parse(data.today + 'T00:00:00Z') + offset * 86400000)
    const iso = dt.toISOString().slice(0, 10)
    const label = offset === 0 ? '今天' : offset === 1 ? '明天' : iso.slice(5)
    const count = allCards.filter((c) => !c.suspended && (offset === 0 ? c.nextReviewDate <= iso : c.nextReviewDate === iso)).length
    return { iso, label, count }
  })
  const maxDayCount = Math.max(1, ...next7Days.map((d) => d.count))

  return (
    <Modal
      title="间隔复习专注工作室"
      subtitle="基于 SM-2 与艾宾浩斯遗忘曲线的沉浸式闪卡复习工作台"
      className="review-modal"
      embedded={embedded}
      card={false}
      onClose={() => !busy && onClose()}
    >
      <div className="sp-kpi-grid">
        <div className="sp-kpi-card">
          <span className="sp-kpi-label">本轮待复习</span>
          <strong className="sp-kpi-value accent">{queue.length}</strong>
          <span className="sp-kpi-sub">{planId ? '当前计划筛选' : '全部学习计划'}</span>
        </div>
        <div className="sp-kpi-card">
          <span className="sp-kpi-label">本轮已完成</span>
          <strong className="sp-kpi-value ok">{results.length}</strong>
          <span className="sp-kpi-sub">进度 {queue.length ? Math.round((results.length / queue.length) * 100) : 100}%</span>
        </div>
        <div className="sp-kpi-card">
          <span className="sp-kpi-label">回忆正确率</span>
          <strong className="sp-kpi-value">{results.length ? `${accuracy}%` : '—'}</strong>
          <span className="sp-kpi-sub">记起 {recalledCount} · 需强化 {results.length - recalledCount}</span>
        </div>
        <div className="sp-kpi-card">
          <span className="sp-kpi-label">卡片库总量</span>
          <strong className="sp-kpi-value">{allCards.length}</strong>
          <span className="sp-kpi-sub">暂停 {allCards.filter((c) => c.suspended).length} 张</span>
        </div>
      </div>

      <div className="sp-two-col">
        <div className="soul-page-card">
          {!queue.length ? (
            <div className="details">
              <Empty icon={CheckCircle2} title="今天的复习已完成">当前没有到期的复习卡片。</Empty>
              <div className="actions">
                <button className="primary" onClick={onClose}>
                  返回
                </button>
              </div>
            </div>
          ) : done ? (
            <div className="details">
              <div className="focus-settle-summary">
                <div className="row">
                  <CheckCircle2 size={20} color="var(--green)" />
                  <strong>本轮复习完成！</strong>
                </div>
                <p className="meta">
                  共复习 {results.length} 张卡片 · 回忆正确率 {accuracy}%（记起 {recalledCount} 张，需强化{' '}
                  {results.length - recalledCount} 张）
                </p>
              </div>
              <div className="actions">
                <button className="primary" onClick={onClose}>
                  完成并返回
                </button>
              </div>
            </div>
          ) : (
            <div className="details">
              <div className="review-progress-head">
                <div className="row wrap">
                  <Badge status={current.cardType} />
                  <span className="meta">{labels[current.scheduleMode]}</span>
                  {plan && <span className="meta">· {plan.title}</span>}
                  {stage && <span className="meta">/ {stage.title}</span>}
                </div>
                <strong className="meta">
                  {index + 1} / {queue.length}
                </strong>
              </div>
              <div className="review-progress-track">
                <div className="review-progress-fill" style={{ width: `${((index + 1) / queue.length) * 100}%` }} />
              </div>

              <div className="flashcard-panel">
                <div>
                  <div className="flashcard-face-label">正面 · 问题 / 概念</div>
                  <div className="flashcard-text" style={{ marginTop: 6 }}>
                    {current.front}
                  </div>
                </div>

                {revealed && (
                  <div className="flashcard-answer">
                    <div className="flashcard-face-label">背面 · 答案 / 要点</div>
                    <div className="flashcard-text">{current.back.replace(noteSource, '')}</div>
                    <CardNoteSource card={current} />
                    {current.attachments?.length > 0 && <SentAttachments items={current.attachments} />}
                  </div>
                )}
              </div>

              {error && (
                <div role="alert" className="warning">
                  {error}
                </div>
              )}

              {!revealed ? (
                <div className="actions">
                  <button type="button" className="primary" onClick={() => setRevealed(true)}>
                    <Eye size={16} />
                    查看答案（空格）
                  </button>
                </div>
              ) : (
                <div className="review-rating-grid">
                  {ratingMeta.map((item) => (
                    <button
                      type="button"
                      key={item.key}
                      className={'review-rate-btn ' + item.key}
                      disabled={busy}
                      onClick={() => submitRating(item.key)}
                    >
                      <strong>
                        {item.label}（{item.shortcut}）
                      </strong>
                      <small>{intervals[item.key]} 天后</small>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <div className="soul-page-card">
            <div className="sp-section-head">
              <h3>未来 7 天到期卡片分布</h3>
            </div>
            <div className="sp-bar-chart">
              {next7Days.map((d) => (
                <div key={d.iso} className="sp-bar-col">
                  <span className="sp-bar-val">{d.count}</span>
                  <div
                    className={'sp-bar-fill ' + (d.count === 0 ? 'zero' : '')}
                    style={{ height: `${Math.max(8, Math.round((d.count / maxDayCount) * 76))}px` }}
                  />
                  <span className="sp-bar-lbl">{d.label}</span>
                </div>
              ))}
            </div>
          </div>

          <div className="soul-page-card">
            <div className="sp-section-head">
              <h3>键盘快捷键</h3>
            </div>
            <div className="sp-info-list">
              <div className="sp-info-row"><span>显示背面答案</span><code>Space</code></div>
              <div className="sp-info-row"><span>评分（忘记 / 困难 / 记起 / 轻松）</span><code>1 / 2 / 3 / 4</code></div>
              <div className="sp-info-row"><span>退出复习并返回</span><code>Esc</code></div>
            </div>
          </div>
        </div>
      </div>
    </Modal>
  )
}

export function ReviewSettingsModal({ onClose, embedded = false }) {
  const { data, live, refresh, toast, permission } = useStack()
  const cfg = data.learningReview?.config || { enabled: true, time: '20:00', version: 1 }
  const [enabled, setEnabled] = useState(cfg.enabled)
  const [time, setTime] = useState(cfg.time)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const allCards = live.filter((r) => r.kind === 'learningCard')
  const sm2Count = allCards.filter((c) => c.scheduleMode === 'sm2').length
  const ebbCount = allCards.filter((c) => c.scheduleMode === 'ebbinghaus').length
  const dueCount = allCards.filter((c) => !c.suspended && isCardDue(c, data.today)).length

  async function save(e) {
    e.preventDefault()
    if (saving) return
    setSaving(true)
    setError('')
    try {
      await api('learning/review-settings', { version: cfg.version, enabled, time })
      await refresh()
      toast(enabled ? `已保存每日复习提醒 · 北京时间 ${time}` : '已关闭每日复习提醒')
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Modal
      title="间隔复习策略与提醒中心"
      subtitle="配置每日复习提醒时刻，并查看全库记忆卡片的算法分布与到期健康度"
      embedded={embedded}
      card={false}
      onClose={() => !saving && onClose()}
    >
      <div className="sp-two-col">
        <div className="soul-page-card">
          <form className="editor" onSubmit={save}>
            <label className="row" style={{ cursor: 'pointer', justifyContent: 'flex-start' }}>
              <input
                type="checkbox"
                style={{ width: 'auto' }}
                checked={enabled}
                onChange={(e) => setEnabled(e.target.checked)}
              />
              <span>开启每日间隔复习本机通知（仅当天有到期卡片时提醒）</span>
            </label>
            <label>
              提醒时间（北京时间）
              <TemporalField
                type="time"
                required
                disabled={!enabled}
                value={time}
                onChange={(e) => setTime(e.target.value)}
              />
            </label>
            {enabled && permission?.status !== 'granted' && (
              <div className="notice">
                <Bell size={14} /> 若未授予通知权限，可在左侧「本机通知」页面开启。
              </div>
            )}
            {error && (
              <div role="alert" className="warning">
                {error}
              </div>
            )}
            <footer className="actions">
              <button type="button" className="outline" disabled={saving} onClick={onClose}>
                取消
              </button>
              <button className="primary" disabled={saving}>
                {saving && <Busy />}
                保存设置
              </button>
            </footer>
          </form>
        </div>

        <div className="soul-page-card">
          <div className="sp-section-head">
            <h3>闪卡库健康度概览</h3>
          </div>
          <div className="sp-info-list">
            <div className="sp-info-row"><span>全部复习卡片</span><strong>{allCards.length} 张</strong></div>
            <div className="sp-info-row"><span>今日待复习</span><strong style={{ color: 'var(--purple)' }}>{dueCount} 张</strong></div>
            <div className="sp-info-row"><span>自适应 SM-2 卡片</span><strong>{sm2Count} 张</strong></div>
            <div className="sp-info-row"><span>艾宾浩斯固定曲线卡片</span><strong>{ebbCount} 张</strong></div>
          </div>
        </div>
      </div>
    </Modal>
  )
}

export function LearningCardTab({ plan, stages }) {
  const { data, live, edit, act, startDraft } = useStack()
  const [filter, setFilter] = useState('all')
  const cards = live.filter((r) => r.kind === 'learningCard' && r.planId === plan.id)
  const dueCards = cards.filter((c) => isCardDue(c, data.today))
  const masteredCount = cards.filter((c) => cardMastery(c) === 'mastered').length

  const visible = cards.filter((c) => {
    if (filter === 'due') return isCardDue(c, data.today)
    if (filter === 'suspended') return c.suspended
    if (['concept', 'feynman', 'mistake'].includes(filter)) return c.cardType === filter
    return true
  })

  return (
    <div className="card-list">
      <div className="line wrap">
        <div className="learning-metrics">
          <span className="learning-metric-pill">总卡片 {cards.length} 张</span>
          <span className="learning-metric-pill">今日到期 {dueCards.length} 张</span>
          <span className="learning-metric-pill">已掌握 {masteredCount} 张</span>
        </div>
        <div className="row wrap">
          {dueCards.length > 0 && (
            <button
              className="primary"
              onClick={() => edit({ special: 'reviewQueue', planId: plan.id })}
            >
              <BrainCircuit size={15} />
              开始复习（{dueCards.length}）
            </button>
          )}
          <button
            className="outline"
            onClick={() => {
              startDraft(`请根据学习计划「${plan.title}」的当前进度，帮我提炼 3 张核心知识点或费曼自测复习卡片：`)
            }}
          >
            <Sparkles size={15} />
            AI 出复习卡
          </button>
          <button
            className="outline"
            onClick={() => edit({ kind: 'learningCard', planId: plan.id, nextReviewDate: data.today })}
          >
            <Plus size={15} />
            新建卡片
          </button>
        </div>
      </div>

      <LiquidTabs className="tabs" aria-label="按复习卡片类型筛选">
        {[
          ['all', '全部'],
          ['due', `今日到期 (${dueCards.length})`],
          ['concept', '知识点'],
          ['feynman', '费曼自测'],
          ['mistake', '错题'],
          ['suspended', '已暂停'],
        ].map(([k, label]) => (
          <button key={k} className={filter === k ? 'chosen' : ''} onClick={() => setFilter(k)}>
            {label}
          </button>
        ))}
      </LiquidTabs>

      {visible.length > 0 ? (
        visible.map((card) => {
          const due = isCardDue(card, data.today)
          const mastery = cardMastery(card)
          const stage = stages.find((s) => s.id === card.stageId)
          return (
            <article
              key={card.id}
              data-card-id={card.id}
              className={'card-item' + (due ? ' due' : '') + (card.suspended ? ' suspended' : '')}
            >
              <div className="line wrap">
                <div className="row wrap">
                  <Badge status={card.cardType} />
                  <strong>{card.title}</strong>
                  {due && <span className="badge due-tag">今日待复习</span>}
                  {mastery === 'mastered' && <span className="badge mastered">已掌握</span>}
                  {card.suspended && <span className="badge paused">已暂停</span>}
                </div>
                <div className="row">
                  <button
                    className="icon"
                    title={card.suspended ? '恢复复习' : '暂停复习'}
                    aria-label={(card.suspended ? '恢复复习' : '暂停复习') + card.title}
                    onClick={() => act(card, 'update', { suspended: !card.suspended })}
                  >
                    {card.suspended ? <PlayCircle size={15} /> : <PauseCircle size={15} />}
                  </button>
                  <button
                    className="icon"
                    title="编辑卡片"
                    aria-label={'编辑' + card.title}
                    onClick={() => edit(card)}
                  >
                    <Pencil size={15} />
                  </button>
                </div>
              </div>
              <p className="entry-body">{card.front}</p>
              <div className="meta">
                <CardNoteSource card={card} />
                <span>{labels[card.scheduleMode]}</span>
                <span>下次复习 {card.nextReviewDate}</span>
                <span>当前间隔 {card.intervalDays} 天</span>
                <span>连续记起 {card.repetitions} 次</span>
                {stage && <span>阶段：{stage.title}</span>}
              </div>
            </article>
          )
        })
      ) : (
        <Empty>
          {cards.length === 0
            ? '本计划还没有复习卡片。点击「新建卡片」或让「AI 出复习卡」沉淀知识点与错题吧。'
            : '当前筛选下没有复习卡片。'}
        </Empty>
      )}
    </div>
  )
}

export function LearningCardEditor({ record: r, onClose }) {
  const { data, live, write } = useStack()
  const { id } = r
  const plans = live.filter((item) => item.kind === 'learningPlan')
  const stages = live.filter((item) => item.kind === 'learningStage')
  const [form, setForm] = useState(() => ({
    title: r.title || '',
    planId: r.planId || plans[0]?.id || '',
    stageId: r.stageId || null,
    cardType: r.cardType || 'concept',
    front: r.front || '',
    back: r.back || '',
    scheduleMode: r.scheduleMode || 'sm2',
    ebbinghausText: (r.ebbinghausSteps || DEFAULT_EBBINGHAUS_STEPS).join(', '),
    nextReviewDate: r.nextReviewDate || data.today,
    suspended: Boolean(r.suspended),
  }))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const files = useRecordAttachmentDraft(r.attachments)
  const setField = (k, v) => setForm((prev) => ({ ...prev, [k]: v }))
  const planStages = form.planId ? stages.filter((s) => s.planId === form.planId) : []

  async function save(e) {
    e.preventDefault()
    if (saving || files.reading) return
    setSaving(true)
    setError('')
    try {
      const steps = normalizeEbbinghausSteps(
        form.ebbinghausText
          .split(/[\s,，、/]+/)
          .filter(Boolean)
          .map(Number),
      )
      const changes = {
        title: form.title.trim() || form.front.trim().split('\n')[0].slice(0, 120),
        planId: form.planId,
        stageId: form.stageId || null,
        cardType: form.cardType,
        front: form.front.trim(),
        back: form.back.trim(),
        scheduleMode: form.scheduleMode,
        ebbinghausSteps: steps,
        nextReviewDate: form.nextReviewDate,
        suspended: form.suspended,
      }
      if (id) {
        for (const k in changes) {
          if (JSON.stringify(changes[k]) === JSON.stringify(r[k])) delete changes[k]
        }
        if (!Object.keys(changes).length && !files.added.length && !files.removed.length) {
          onClose()
          return
        }
      }
      await write(r, id ? 'update' : 'create', changes, undefined, files)
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
      files.setProgress(null)
    }
  }

  return (
    <Modal title={(id ? '编辑' : '新建') + '复习卡片'} onClose={() => !saving && onClose()}>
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
            <button className="primary" disabled={saving || files.reading}>
              {saving && <Busy />}
              保存卡片
            </button>
          </>
        }
      >
        <label>
          卡片标题（选填，留空自动取正面首行）
          <input
            data-focus
            maxLength={500}
            value={form.title}
            placeholder="例如 所有权转移与借用规则的区别"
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
          <label>
            卡片类型
            <select value={form.cardType} onChange={(e) => setField('cardType', e.target.value)}>
              <option value="concept">知识点</option>
              <option value="feynman">费曼自测</option>
              <option value="mistake">错题本</option>
            </select>
          </label>
          <label>
            间隔算法
            <select value={form.scheduleMode} onChange={(e) => setField('scheduleMode', e.target.value)}>
              <option value="sm2">自适应间隔（SM-2）</option>
              <option value="ebbinghaus">艾宾浩斯固定曲线</option>
            </select>
          </label>
          <label>
            下次复习日期
            <TemporalField
              type="date"
              required
              value={form.nextReviewDate}
              onChange={(e) => setField('nextReviewDate', e.target.value)}
            />
          </label>
          {form.scheduleMode === 'ebbinghaus' && (
            <label>
              艾宾浩斯间隔序列（天）
              <input
                value={form.ebbinghausText}
                placeholder="1, 2, 4, 7, 15, 30"
                onChange={(e) => setField('ebbinghausText', e.target.value)}
              />
            </label>
          )}
        </div>

        <label>
          正面（问题 / 概念 / 错题）
          <textarea
            required
            rows={3}
            value={form.front}
            placeholder="写下你要回忆的问题或概念…"
            onChange={(e) => setField('front', e.target.value)}
          />
        </label>
        <label>
          背面（答案 / 要点 / 错因分析）
          <textarea
            required
            rows={4}
            value={form.back}
            placeholder="写下核心要点或标准解答…"
            onChange={(e) => setField('back', e.target.value)}
          />
        </label>

        <RecordAttachments kind="learningCard" draft={files} saving={saving} />

        {id && (
          <label className="row" style={{ cursor: 'pointer', justifyContent: 'flex-start' }}>
            <input
              type="checkbox"
              style={{ width: 'auto' }}
              checked={form.suspended}
              onChange={(e) => setField('suspended', e.target.checked)}
            />
            <span>暂停这张卡片的复习提醒</span>
          </label>
        )}
      </EditorForm>
    </Modal>
  )
}
