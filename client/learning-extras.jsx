import { LiquidTabs } from './liquid'
import React, { useState } from 'react'
import { BookOpen, HelpCircle, Plus, Pencil, Trash2, ExternalLink, CheckCircle2, MessageCircle, Sparkles, UserRound, FileCheck2 } from 'lucide-react'
import { Badge, Busy, Empty, api, useStack, go, formatDate } from './common'
import { Modal, EditorForm } from './page-shell'
import './learning-extras.css'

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
