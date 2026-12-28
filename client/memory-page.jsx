import { LiquidTabs } from './liquid'
import React, { useMemo, useState } from 'react'
import {
  Brain,
  Pin,
  PinOff,
  Sparkles,
  AlertTriangle,
  Search,
  Plus,
  CheckCircle2,
  Lightbulb,
  ShieldAlert,
  Archive,
  X,
  Clock,
} from 'lucide-react'
import {
  MEMORY_CATEGORIES,
  MEMORY_CATEGORY_MAP,
  CONFLICT_TYPES,
} from '../shared/memory.mjs'
import { api, Badge, Busy, Empty, formatDate, useStack } from './common'
import { PageShell } from './page-shell'
import { Observations } from './observations'
import './memory-page.css'

const MATCH_TYPE_META = {
  hybrid: { label: '混合命中（词法 + 语义）', cls: 'ok' },
  semantic: { label: '语义概念召回', cls: 'accent' },
  lexical: { label: '关键词命中', cls: '' },
}

function ConflictCenter({ conflicts, onArchive, onDismiss, onOpenEdit, busyKey }) {
  if (!conflicts?.length) return null
  return (
    <section className="mem-conflict-panel" data-testid="memory-conflict-panel">
      <div className="mem-conflict-head">
        <div className="row" style={{ gap: 8 }}>
          <AlertTriangle size={18} color="#d97706" />
          <h2>检测到 {conflicts.length} 组记忆冲突或冗余</h2>
        </div>
        <span className="muted" style={{ fontSize: 12.5 }}>
          临时背景（带截止日期）自动优先于长期偏好，不计入冲突
        </span>
      </div>
      <div className="mem-conflict-list">
        {conflicts.map((c) => {
          const typeMeta = CONFLICT_TYPES[c.type] || { label: '冲突', color: '#d97706' }
          const busy = busyKey === c.pairKey
          return (
            <article key={c.pairKey} className="mem-conflict-card" data-conflict-type={c.type}>
              <div className="mem-conflict-top">
                <span className="sp-pill" style={{ background: typeMeta.color + '18', color: typeMeta.color }}>
                  <ShieldAlert size={12} /> {typeMeta.label}
                </span>
                <span className="mem-conflict-reason">{c.reason}</span>
              </div>
              <div className="mem-conflict-pair">
                <div className="mem-conflict-side">
                  <strong>{c.a.title}</strong>
                  <small className="muted">
                    {c.a.scope || '全局范围'} · {(c.a.tags || []).map((t) => '#' + t).join(' ') || '无标签'}
                  </small>
                  <div className="mem-conflict-side-actions">
                    <button
                      type="button"
                      className="outline"
                      disabled={busy}
                      onClick={() => onArchive(c.b, c.a)}
                    >
                      <Archive size={13} /> 保留此条（归档另一条）
                    </button>
                    <button type="button" className="ghost" disabled={busy} onClick={() => onOpenEdit(c.a.id)}>
                      编辑范围/期限
                    </button>
                  </div>
                </div>
                <div className="mem-conflict-vs">VS</div>
                <div className="mem-conflict-side">
                  <strong>{c.b.title}</strong>
                  <small className="muted">
                    {c.b.scope || '全局范围'} · {(c.b.tags || []).map((t) => '#' + t).join(' ') || '无标签'}
                  </small>
                  <div className="mem-conflict-side-actions">
                    <button
                      type="button"
                      className="outline"
                      disabled={busy}
                      onClick={() => onArchive(c.a, c.b)}
                    >
                      <Archive size={13} /> 保留此条（归档另一条）
                    </button>
                    <button type="button" className="ghost" disabled={busy} onClick={() => onOpenEdit(c.b.id)}>
                      编辑范围/期限
                    </button>
                  </div>
                </div>
              </div>
              <div className="mem-conflict-foot">
                <button
                  type="button"
                  className="ghost"
                  disabled={busy}
                  onClick={() => onDismiss(c)}
                >
                  <X size={13} /> 确认为合理共存，忽略此对提醒
                </button>
              </div>
            </article>
          )
        })}
      </div>
    </section>
  )
}

function HybridRecallLab({ onOpenMemory }) {
  const [query, setQuery] = useState('')
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState(null)
  const [error, setError] = useState('')

  async function runSearch(e) {
    e.preventDefault()
    const clean = query.trim()
    if (!clean || busy) return
    setBusy(true)
    setError('')
    try {
      const res = await api('memories/search', { query: clean })
      setResult(res)
    } catch (err) {
      setError(err.message || '混合检索失败。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="soul-page-card mem-lab-card" data-testid="memory-recall-lab">
      <div className="mem-lab-head">
        <div>
          <h3>
            <Sparkles size={16} style={{ verticalAlign: '-2px', marginRight: 6, color: 'var(--purple)' }} />
            混合语义检索验证台
          </h3>
          <p className="muted">
            输入任意口语问题，实时预览下一轮对话会注入哪些「常驻核心画像」以及通过「词法 + 语义概念向量（RRF）」召回的记忆。
          </p>
        </div>
      </div>

      <form className="mem-lab-form" onSubmit={runSearch}>
        <div className="mod-search-box" style={{ flex: 1 }}>
          <Search size={15} />
          <input
            type="search"
            aria-label="混合语义检索输入框"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="例如：下午点一杯提神饮料喝啥好？ / 帮我写份周报总结…"
          />
        </div>
        <button type="submit" className="primary" disabled={busy || !query.trim()}>
          {busy ? <Busy /> : <Search size={14} />}
          测试召回
        </button>
        {result && (
          <button
            type="button"
            className="outline"
            onClick={() => {
              setResult(null)
              setQuery('')
            }}
          >
            清空
          </button>
        )}
      </form>

      {error && <div className="mod-error-box">{error}</div>}

      {result && (
        <div className="mem-lab-results">
          {result.coreMemories?.length > 0 && (
            <div className="mem-lab-group">
              <div className="mem-lab-group-title">
                <Pin size={13} /> 始终注入的常驻核心画像（{result.coreMemories.length} 条）
              </div>
              <div className="mem-lab-chips">
                {result.coreMemories.map((m) => (
                  <button key={m.id} type="button" className="mem-lab-core-chip" onClick={() => onOpenMemory(m.id)}>
                    {m.title}
                  </button>
                ))}
              </div>
            </div>
          )}

          <div className="mem-lab-group">
            <div className="mem-lab-group-title">
              <Sparkles size={13} /> 混合检索召回结果（{result.results?.length || 0} 条）
            </div>
            {!result.results?.length ? (
              <p className="muted" style={{ margin: '6px 0 0', fontSize: 13 }}>
                未命中相关上下文记忆（仅由常驻核心画像生效）。
              </p>
            ) : (
              <div className="mem-lab-hits">
                {result.results.map((hit) => {
                  const meta = MATCH_TYPE_META[hit.matchType] || MATCH_TYPE_META.lexical
                  return (
                    <button
                      key={hit.id}
                      type="button"
                      className="mem-lab-hit"
                      onClick={() => onOpenMemory(hit.id)}
                    >
                      <div className="mem-lab-hit-top">
                        <strong>{hit.title}</strong>
                        <span className={'sp-pill ' + meta.cls}>{meta.label}</span>
                      </div>
                      <div className="mem-lab-hit-meta">
                        <span>RRF {hit.rrfScore}</span>
                        {hit.semanticScore > 0 && <span>语义余弦 {hit.semanticScore}</span>}
                        {hit.matchedConcepts?.length > 0 && (
                          <span>命中概念：{hit.matchedConcepts.join(' / ')}</span>
                        )}
                        {hit.matchedTerms?.length > 0 && (
                          <span>命中词：{hit.matchedTerms.slice(0, 5).join('、')}</span>
                        )}
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      )}
    </section>
  )
}

export function MemoryPage() {
  const { live, open, edit, act, data, refresh, toast } = useStack()
  const [catFilter, setCatFilter] = useState('all')
  const [tagFilter, setTagFilter] = useState(null)
  const [busyConflict, setBusyConflict] = useState('')

  const memories = useMemo(() => live.filter((r) => r.kind === 'memory'), [live])
  const pinnedMemories = useMemo(() => memories.filter((m) => m.pinned && m.status === 'confirmed'), [memories])
  const confirmedCount = useMemo(() => memories.filter((m) => m.status === 'confirmed').length, [memories])
  const tempCount = useMemo(() => memories.filter((m) => m.validUntil).length, [memories])
  const conflicts = data.memoryConflicts || []
  const pendingObs = data.observations?.pending?.length || 0

  const allTags = useMemo(
    () => [...new Set(memories.flatMap((r) => r.tags || []))].sort((a, b) => a.localeCompare(b, 'zh')),
    [memories],
  )
  const activeTag = allTags.includes(tagFilter) ? tagFilter : null

  const filtered = useMemo(() => {
    return memories.filter((m) => {
      if (catFilter === 'pinned' && !m.pinned) return false
      if (catFilter !== 'all' && catFilter !== 'pinned' && (m.category || 'preference') !== catFilter) return false
      if (activeTag && !(m.tags || []).includes(activeTag)) return false
      return true
    })
  }, [memories, catFilter, activeTag])

  async function togglePin(e, m) {
    e.stopPropagation()
    await act(m, 'update', { pinned: !m.pinned })
  }

  async function archiveConflicting(target, kept) {
    const full = memories.find((m) => m.id === target.id)
    if (!full) return
    setBusyConflict(target.id)
    try {
      await act(full, 'delete')
      toast(`已保留「${kept.title.slice(0, 18)}」，并将冲突项移入回收站`)
    } finally {
      setBusyConflict('')
    }
  }

  async function dismissConflict(c) {
    setBusyConflict(c.pairKey)
    try {
      await api('memories/conflicts/dismiss', { aId: c.a.id, bId: c.b.id, aVersion: c.a.version, bVersion: c.b.version })
      await refresh()
      toast('已忽略此对冲突提醒（记忆发生编辑后会自动重新检测）')
    } catch (err) {
      toast(err.message || '忽略失败。')
    } finally {
      setBusyConflict('')
    }
  }

  return (
    <div className="mem-page" data-testid="memory-hub-page">
      <PageShell
        title="记忆中心"
        subtitle="常驻核心画像始终生效，上下文偏好通过混合语义检索按需召回，配合多维行为观察与冲突检测持续保持记忆库健康。"
        headerActions={
          <button type="button" className="primary" onClick={() => edit({ kind: 'memory' })}>
            <Plus size={15} />
            新建记忆
          </button>
        }
      >
        <div className="sp-kpi-grid">
          <div className="sp-kpi-card">
            <span className="sp-kpi-label">
              <Pin size={14} /> 常驻核心画像
            </span>
            <strong className="sp-kpi-value accent">{pinnedMemories.length} / 12</strong>
            <span className="sp-kpi-sub">每轮对话与语音自动生效</span>
          </div>
          <div className="sp-kpi-card">
            <span className="sp-kpi-label">
              <Brain size={14} /> 正式记忆库
            </span>
            <strong className="sp-kpi-value">{confirmedCount}</strong>
            <span className="sp-kpi-sub">含 {tempCount} 条带有效期阶段背景</span>
          </div>
          <div className="sp-kpi-card">
            <span className="sp-kpi-label">
              <Lightbulb size={14} /> 多维行为观察
            </span>
            <strong className="sp-kpi-value">{pendingObs}</strong>
            <span className="sp-kpi-sub">覆盖提醒、专注、重心与学习 4 维</span>
          </div>
          <div className="sp-kpi-card">
            <span className="sp-kpi-label">
              <CheckCircle2 size={14} /> 冲突健康度
            </span>
            <strong className={'sp-kpi-value ' + (conflicts.length ? 'warn' : 'ok')}>
              {conflicts.length ? `${conflicts.length} 组冲突` : '健康'}
            </strong>
            <span className="sp-kpi-sub">
              {conflicts.length ? '建议及时化解矛盾偏好' : '当前无时段/正反偏好冲突'}
            </span>
          </div>
        </div>

        <ConflictCenter
          conflicts={conflicts}
          onArchive={archiveConflicting}
          onDismiss={dismissConflict}
          onOpenEdit={open}
          busyKey={busyConflict}
        />

        <Observations />

        <HybridRecallLab onOpenMemory={open} />

        {pinnedMemories.length > 0 && (
          <section className="mem-core-section" data-testid="core-persona-section">
            <div className="mem-section-head">
              <h2>
                <Pin size={16} color="var(--purple)" />
                常驻核心画像（每轮对话默认生效）
              </h2>
              <span className="muted" style={{ fontSize: 12.5 }}>
                无需命中关键词，AI 每次回复都会自动参考这些身份、风格与红线记忆
              </span>
            </div>
            <div className="mem-core-grid">
              {pinnedMemories.map((m) => {
                const cat = MEMORY_CATEGORY_MAP.get(m.category || 'preference')
                return (
                  <article key={m.id} className="mem-core-card" onClick={() => open(m.id)}>
                    <div className="mem-core-top">
                      <span className="mod-industry-chip" style={{ '--mod-color': cat?.color || '#6653df' }}>
                        <span className="mod-industry-dot" />
                        {cat?.label || '偏好'}
                      </span>
                      <button
                        type="button"
                        className="ghost mem-pin-btn active"
                        onClick={(e) => togglePin(e, m)}
                        title="取消常驻画像"
                      >
                        <PinOff size={13} /> 取消常驻
                      </button>
                    </div>
                    <h3>{m.title}</h3>
                    {m.tags?.length > 0 && (
                      <div className="mod-tags">
                        {m.tags.map((t) => (
                          <span key={t} className="mod-tag">
                            #{t}
                          </span>
                        ))}
                      </div>
                    )}
                  </article>
                )
              })}
            </div>
          </section>
        )}

        <section className="mem-library-section">
          <div className="mem-section-head">
            <h2>全部记忆库（{filtered.length}）</h2>
          </div>

          <LiquidTabs className="mod-filter-bar" role="tablist" aria-label="按记忆类型筛选">
            <button
              type="button"
              role="tab"
              aria-selected={catFilter === 'all'}
              className={'mod-filter-pill ' + (catFilter === 'all' ? 'active' : '')}
              onClick={() => setCatFilter('all')}
            >
              全部
              <span className="mod-pill-count">{memories.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={catFilter === 'pinned'}
              className={'mod-filter-pill ' + (catFilter === 'pinned' ? 'active' : '')}
              onClick={() => setCatFilter('pinned')}
            >
              <Pin size={12} /> 常驻画像
              <span className="mod-pill-count">{pinnedMemories.length}</span>
            </button>
            {MEMORY_CATEGORIES.map((cat) => {
              const cnt = memories.filter((m) => (m.category || 'preference') === cat.id).length
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={catFilter === cat.id}
                  className={'mod-filter-pill ' + (catFilter === cat.id ? 'active' : '')}
                  style={{ '--mod-color': cat.color }}
                  onClick={() => setCatFilter(cat.id)}
                >
                  <span className="mod-industry-dot" />
                  {cat.label}
                  <span className="mod-pill-count">{cnt}</span>
                </button>
              )
            })}
          </LiquidTabs>

          {allTags.length > 0 && (
            <div className="tagbar" style={{ marginBottom: 14 }}>
              <button className={!activeTag ? 'chosen' : ''} onClick={() => setTagFilter(null)}>
                全部标签
              </button>
              {allTags.map((t) => (
                <button key={t} className={activeTag === t ? 'chosen' : ''} onClick={() => setTagFilter(t)}>
                  #{t} {memories.filter((m) => (m.tags || []).includes(t)).length}
                </button>
              ))}
            </div>
          )}

          <div className="mem-list">
            {filtered.map((m) => {
              const cat = MEMORY_CATEGORY_MAP.get(m.category || 'preference')
              return (
                <article key={m.id} className="mem-item-card" onClick={() => open(m.id)}>
                  <div className="mem-item-top">
                    <div className="row wrap" style={{ gap: 8 }}>
                      <span className="mod-industry-chip" style={{ '--mod-color': cat?.color || '#6653df' }}>
                        <span className="mod-industry-dot" />
                        {cat?.label || '偏好'}
                      </span>
                      {m.pinned && (
                        <span className="sp-pill accent">
                          <Pin size={11} /> 常驻画像
                        </span>
                      )}
                      {m.validUntil && (
                        <span className="sp-pill">
                          <Clock size={11} />{' '}
                          {m.validUntil < data.today ? '已过期' : `有效至 ${m.validUntil}`}
                        </span>
                      )}
                      <Badge status={m.status} />
                    </div>
                    <button
                      type="button"
                      className={'ghost mem-pin-btn ' + (m.pinned ? 'active' : '')}
                      onClick={(e) => togglePin(e, m)}
                      title={m.pinned ? '取消常驻画像' : '设为常驻核心画像（每轮对话自动生效）'}
                    >
                      {m.pinned ? <PinOff size={13} /> : <Pin size={13} />}
                      {m.pinned ? '已常驻' : '设为常驻'}
                    </button>
                  </div>
                  <h3>{m.title}</h3>
                  {m.tags?.length > 0 && (
                    <div className="mod-tags">
                      {m.tags.map((t) => (
                        <span key={t} className="mod-tag">
                          #{t}
                        </span>
                      ))}
                    </div>
                  )}
                  <div className="meta">
                    {data.observations?.sources?.[m.id]
                      ? '来自行为观察'
                      : m.source === '手动录入'
                        ? m.source
                        : '来自对话'}{' '}
                    · {formatDate(m.updatedAt)} {m.scope ? `· 范围：${m.scope}` : ''}
                    {m.validFrom && m.validFrom > data.today ? ' · 尚未生效' : ''}
                  </div>
                </article>
              )
            })}
            {!filtered.length && (
              <Empty>
                {memories.length
                  ? '当前筛选条件下没有记忆。'
                  : '写下你的核心身份画像或偏好。固定为常驻画像后每轮对话都会生效，普通偏好将通过混合语义检索自动召回。'}
              </Empty>
            )}
          </div>
        </section>
      </PageShell>
    </div>
  )
}
