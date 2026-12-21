import { EditorInsight } from './editor-insight'
import { AutoReminders } from './auto-reminders'
import { TemporalField } from './temporal-field'
import React, { useState, useRef, useEffect } from 'react'
import { Trash2, Sparkles, MessageCircle, ArrowUpRight, Search, Bell } from 'lucide-react'
import { Modal, EditorForm, useStack, labels, formatDate, api, Busy, go, reminderNames } from './common'
import { RecordAttachments, useRecordAttachmentDraft } from './attachments'
import { ObservationEvidence } from './observations'
import { Recurrence, useRecurrence } from './recurrence'
import { fieldKey } from '../shared/person-fields.mjs'
import { buildCategoryTree, indentedLabel } from '../shared/project-categories.mjs'
import { CONFLICT_TYPES, MEMORY_CATEGORIES } from '../shared/memory.mjs'
import { taskStatus } from '../shared/task-status.mjs'
import { editableTaskStates, taskStatusFields, taskStatusText } from './task-status'

const empty = {
  task: {
    title: '',
    description: '',
    planDate: null,
    planTime: null,
    dueDate: null,
    remindAt: null,
    autoRemind: true,
    priority: null,
    projectId: null,
    learningPlanId: null,
    learningStageId: null,
    status: 'active',
    inProgress: false,
  },
  project: {
    title: '',
    description: '',
    goal: '',
    categoryId: null,
    startDate: null,
    dueDate: null,
    autoRemind: true,
    status: 'active',
  },
  memory: {
    title: '',
    tags: [],
    scope: '',
    status: 'confirmed',
    validFrom: null,
    validUntil: null,
    pinned: false,
    category: 'preference',
  },
  milestone: { title: '', projectId: null, dueDate: null, status: 'active', autoRemind: true },
}
const states = {
  memory: ['confirmed', 'candidate'],
  milestone: ['active', 'completed'],
  project: ['active', 'completed', 'cancelled'],
  task: editableTaskStates,
}
function TagField({ value, onChange, onRequest, busy, error }) {
  return (
    <label>
      标签 <span className="hint">用逗号或空格分隔</span>
      <div className="row">
        <input value={value} placeholder="例如 旅游，住宿" onChange={(e) => onChange(e.target.value)} />
        <button type="button" className="outline" disabled={busy} onClick={onRequest}>
          {busy ? <Busy /> : <Sparkles size={15} />}
          {busy ? '正在打标签' : '自动打标签'}
        </button>
      </div>
      {error && <span className="warning">{error} 可手动输入标签。</span>}
    </label>
  )
}
export function Editor({ record: r, onClose }) {
  const { kind, id } = r
  const { write, live, projects, lookup, startDraft, data, refresh } = useStack()
  const [newCatName, setNewCatName] = useState('')
  const [newCatParentId, setNewCatParentId] = useState('')
  const [addingCat, setAddingCat] = useState(false)
  const [showNewCat, setShowNewCat] = useState(false)
  const [showInfo, setShowInfo] = useState(false)
  const catTreeFlat = buildCategoryTree(data.projectCategories || []).flat
  const evidence = data.observations?.sources?.[id]
  const [form, set] = useState(() =>
    Object.fromEntries(Object.entries(empty[kind]).map(([k, v]) => [k, r[k] ?? v])),
  )
  const repeat = useRecurrence(r, form)
  const reservation = id && data.timeBlocks?.find(b => b.taskId === id)
  const [tagText, setTagText] = useState((r.tags || []).join('，'))
  const [tagBusy, setTagBusy] = useState(false)
  const [tagError, setTagError] = useState('')
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const files = useRecordAttachmentDraft(r.attachments)
  const [typedTags, setTypedTags] = useState(false)
  const [draftConflicts, setDraftConflicts] = useState([])
  const seq = useRef(0)
  const automatic = kind === 'memory' && !id && !typedTags && !tagText.trim()
  const task = kind === 'task',
    memory = kind === 'memory',
    project = kind === 'project'
  const setField = (k, v) =>
    set((prev) => (k === 'planDate' && !v ? { ...prev, planDate: null, planTime: null } : { ...prev, [k]: v }))
  const bind = (k, nullable = false) => ({
    value: form[k] || '',
    onChange: (e) => setField(k, e.target.value || (nullable ? null : '')),
  })
  function changeTags(text) {
    setTypedTags(true)
    seq.current++
    setTagBusy(false)
    setTagText(text)
    setTagError('')
  }
  async function suggest() {
    const title = form.title.trim()
    if (!title) {
      setTagError('请先写下内容。')
      return
    }
    const call = ++seq.current
    setTagBusy(true)
    setTagError('')
    try {
      const tags = await api('tags', { title })
      if (seq.current === call) {
        setTagText(tags.join('，'))
        return tags
      }
    } catch (e) {
      if (seq.current === call) setTagError(e.message)
    } finally {
      if (seq.current === call) setTagBusy(false)
    }
  }
  useEffect(() => {
    setTagBusy(false)
    return () => {
      seq.current++
    }
  }, [form.title])
  useEffect(() => {
    if (!memory) return
    const text = (form.title || '').trim()
    if (text.length < 3) {
      setDraftConflicts([])
      return
    }
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const tags = tagText
          .split(/[\s,，、]+/)
          .map((t) => t.trim())
          .filter(Boolean)
        const res = await api(
          'memories/check-conflicts',
          {
            id: id || undefined,
            title: text,
            scope: form.scope || '',
            tags,
            validFrom: form.validFrom || null,
            validUntil: form.validUntil || null,
          },
          { signal: controller.signal },
        )
        if (!controller.signal.aborted) setDraftConflicts(res.conflicts || [])
      } catch {
        if (!controller.signal.aborted) setDraftConflicts([])
      }
    }, 280)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [memory, id, form.title, form.scope, form.validFrom, form.validUntil, tagText])
  const date = (k, name = labels[k]) => (
    <label>
      {name}
      <TemporalField type="date" required={k === 'planDate' && repeat.required} {...bind(k, true)} />
    </label>
  )
  async function quickCreateCategory() {
    const clean = newCatName.trim()
    if (!clean || addingCat) return
    setAddingCat(true)
    setError('')
    try {
      const res = await api('project-categories', {
        op: 'create',
        name: clean,
        parentId: newCatParentId || null,
      })
      await refresh()
      setField('categoryId', res.record.id)
      setNewCatName('')
      setNewCatParentId('')
      setShowNewCat(false)
    } catch (e) {
      setError(e.message)
    } finally {
      setAddingCat(false)
    }
  }
  async function save(e, skip = false) {
    e.preventDefault()
    if (saving || files.reading || (tagBusy && !skip) || repeat.error) return
    const changes = { ...form, ...repeat.fields }
    if (task && !changes.planDate) changes.planTime = null
    if (task && !r.planTime && !changes.planTime) delete changes.planTime
    if (r.autoRemind == null && changes.autoRemind === true) delete changes.autoRemind
    if (task && !id && r.tags?.length) changes.tags = r.tags
    if (memory) {
      if (skip) {
        seq.current++
        setTagBusy(false)
      }
      changes.tags = automatic && !skip ? await suggest() : tagText.split(/[\s，,、]+/).filter(Boolean)
      if (!changes.tags) return
    }
    setSaving(true)
    if (id)
      for (const key in changes)
        if (JSON.stringify(changes[key]) === JSON.stringify(r[key])) delete changes[key]
    if (!Object.keys(changes).length && !files.added.length && !files.removed.length) {
      onClose()
      return
    }
    Object.assign(changes, repeat.metadata)
    try {
      await write(r, id ? 'update' : 'create', changes, undefined, task || project ? files : undefined)
      onClose()
    } catch (e) {
      setError(e.message)
    } finally {
      setSaving(false)
      files.setProgress(null)
    }
  }
  const remind = r.reminder
  const linkedProject = form.projectId ? projects.find((p) => p.id === form.projectId) : null
  const recentItemReceipts = id ? (data.receipts || []).filter((rec) => rec.targetId === id).slice(0, 5) : []
  return (
    <Modal
      title={(id ? '编辑' : '新建') + labels[kind]}
      className="record-workbench"
      headerActions={
        <button
          type="button"
          className="outline draft-toggle"
          aria-expanded={showInfo}
          onClick={() => setShowInfo((prev) => !prev)}
        >
          {showInfo ? '收起' : task ? '一周安排' : project ? '项目概览' : memory ? '使用范围' : '节点概要'}
        </button>
      }
      card={false}
      onClose={() => {
        if (!saving) onClose()
      }}
    >
      <div className="sp-two-col">
        <div className="soul-page-card">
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
                      } catch (e) {
                        setError(e.message)
                      }
                    }}
                  >
                    <Trash2 size={15} />
                    移入回收站
                  </button>
                )}
                {automatic || tagBusy ? (
                  <button type="button" className="outline" disabled={saving} onClick={(e) => save(e, true)}>
                    直接保存
                  </button>
                ) : (
                  <button type="button" className="outline" disabled={saving} onClick={onClose}>
                    取消
                  </button>
                )}
                <button className="primary" disabled={saving || tagBusy || files.reading || !!repeat.error}>
                  {saving || tagBusy ? <Busy /> : null}
                  {automatic ? '保存并自动打标签' : '保存'}
                </button>
              </>
            }
          >
            <label>
              {memory ? '记忆内容' : project ? '项目名称' : '标题'}
              {memory ? (
                <textarea
                  data-focus
                  required
                  rows={3}
                  maxLength={500}
                  placeholder="写下希望我记住的偏好…"
                  {...bind('title')}
                />
              ) : (
                <input
                  data-focus
                  required
                  maxLength={500}
                  placeholder={'填写' + labels[kind] + (project ? '名称' : '标题')}
                  {...bind('title')}
                />
              )}
            </label>
            {project && (
              <div className="cat-picker-field">
                <div className="line">
                  <label htmlFor="project-category-select">项目分类</label>
                  <button type="button" className="link" onClick={() => setShowNewCat((prev) => !prev)}>
                    {showNewCat ? '取消新建' : '+ 快速新建分类'}
                  </button>
                </div>
                <select id="project-category-select" {...bind('categoryId', true)}>
                  <option value="">未分类</option>
                  {catTreeFlat
                    .filter((c) => !c.archived || c.id === form.categoryId)
                    .map((c) => (
                      <option key={c.id} value={c.id}>
                        {indentedLabel(c)}
                        {c.archived ? '（已停用）' : ''}
                      </option>
                    ))}
                </select>
                {showNewCat && (
                  <div className="row wrap" style={{ marginTop: 6 }}>
                    <input
                      aria-label="新项目分类名称"
                      maxLength={40}
                      value={newCatName}
                      onChange={(e) => setNewCatName(e.target.value)}
                      placeholder="输入新分类名称"
                      style={{ flex: 1, minWidth: 130 }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          quickCreateCategory()
                        }
                      }}
                    />
                    <select
                      aria-label="新分类所属上级"
                      value={newCatParentId}
                      onChange={(e) => setNewCatParentId(e.target.value)}
                      style={{ width: 'auto', minWidth: 120 }}
                    >
                      <option value="">一级分类</option>
                      {catTreeFlat
                        .filter((c) => !c.archived)
                        .map((c) => (
                          <option key={c.id} value={c.id}>
                            {indentedLabel(c)}
                          </option>
                        ))}
                    </select>
                    <button
                      type="button"
                      className="outline"
                      disabled={addingCat || !newCatName.trim()}
                      onClick={quickCreateCategory}
                    >
                      {addingCat ? <Busy /> : '添加并选用'}
                    </button>
                  </div>
                )}
              </div>
            )}
            {project && (
              <label>
                目标
                <input {...bind('goal')} placeholder="希望达成什么？" />
              </label>
            )}
            {(project || task) && (
              <label>
                说明
                <textarea {...bind('description')} rows={2} placeholder="补充细节（选填）" />
              </label>
            )}
            {(task || project) && <RecordAttachments kind={kind} draft={files} saving={saving} />}
            {memory && (
              <TagField
                value={tagText}
                onChange={changeTags}
                busy={tagBusy}
                error={tagError}
                onRequest={suggest}
              />
            )}
            <div className="field-grid">
              <label>
                {memory ? '确认状态' : '状态'}
                <select
                  aria-label={memory ? '确认状态' : '状态'}
                  {...(task
                    ? {
                        value: taskStatus(form),
                        onChange: (e) => set({ ...form, ...taskStatusFields(e.target.value) }),
                      }
                    : bind('status'))}
                >
                  {states[kind].map((s) => (
                    <option key={s} value={s}>
                      {labels[s]}
                    </option>
                  ))}
                </select>
                {task && taskStatus(form, data.today) === 'delayed' && (
                  <small className="meta">截止日已过，显示为「已延误」，所选进度会保留。</small>
                )}
              </label>
              {task && (
                <label>
                  优先级
                  <select {...bind('priority', true)}>
                    <option value="">无</option>
                    {['high', 'medium', 'low'].map((s) => (
                      <option key={s} value={s}>
                        {labels[s]}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {task && date('planDate')}
              {task && (
                <label>
                  计划时间
                  <TemporalField
                    type="time"
                    title={reservation ? '请在日历中调整时间块' : form.planDate ? '可选，按北京时间' : '请先选择计划日期'}
                    {...bind('planTime', true)}
                    value={form.planDate ? reservation?.start || form.planTime || '' : ''}
                    disabled={!form.planDate || !!reservation}
                  />
                </label>
              )}
              {task && reservation && (
                <small className="meta" style={{ gridColumn: '1 / -1' }}>
                  按日历时间块 {reservation.start}–{reservation.end} 的开始时间安排提醒。时间块随日期移动，清除日期会移除时间块。
                </small>
              )}
              {project && date('startDate', '计划开始')}
              {!memory && date('dueDate')}
              {task && (
                <label>
                  提醒时间（北京）
                  <TemporalField
                    type="datetime-local"
                    title="手动设置的提醒"
                    {...bind('remindAt', true)}
                    disabled={form.status !== 'active'}
                  />
                </label>
              )}
              {task && <Recurrence record={r} form={form} draft={repeat} />}
              {memory && (
                <>
                  <label>
                    记忆分类
                    <select
                      value={form.category || 'preference'}
                      onChange={(e) => setField('category', e.target.value)}
                    >
                      {MEMORY_CATEGORIES.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    适用范围
                    <input placeholder="例如 工作日" {...bind('scope')} />
                  </label>
                  {date('validFrom')}
                  {date('validUntil')}
                  <label className="ce-checkbox-row" style={{ gridColumn: '1 / -1', marginTop: 2 }}>
                    <input
                      type="checkbox"
                      checked={Boolean(form.pinned)}
                      onChange={(e) => setField('pinned', e.target.checked)}
                    />
                    <span>设为常驻核心画像（每轮对话与语音自动生效，最多 12 条）</span>
                  </label>
                </>
              )}
              {(task || kind === 'milestone') && (
                <label>
                  关联项目
                  <select aria-label="关联项目" {...bind('projectId', true)} required={!task}>
                    <option value="">{task ? '无项目' : '请选择'}</option>
                    {r.projectId && lookup(r.projectId)?.deletedAt && (
                      <option disabled value={r.projectId}>
                        原项目在回收站
                      </option>
                    )}
                    {live
                      .filter((p) => p.kind === 'project')
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title} · {p.id.slice(0, 6)}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              {task && (
                <label>
                  关联学习计划
                  <select
                    value={form.learningPlanId || ''}
                    onChange={(e) => {
                      const next = e.target.value || null
                      setField('learningPlanId', next)
                      setField('learningStageId', null)
                    }}
                  >
                    <option value="">无学习计划</option>
                    {r.learningPlanId && lookup(r.learningPlanId)?.deletedAt && (
                      <option disabled value={r.learningPlanId}>
                        原学习计划在回收站
                      </option>
                    )}
                    {live
                      .filter((p) => p.kind === 'learningPlan')
                      .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                  </select>
                </label>
              )}
              {task && form.learningPlanId && (
                <label>
                  关联学习阶段
                  <select {...bind('learningStageId', true)}>
                    <option value="">不限定阶段</option>
                    {live
                      .filter((s) => s.kind === 'learningStage' && s.planId === form.learningPlanId)
                      .sort((a, b) => a.ordinal - b.ordinal)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.title}
                        </option>
                      ))}
                  </select>
                </label>
              )}
            </div>
            {task && form.remindAt && form.status !== 'active' && (
              <div className="notice">保存后会停止未发出的提醒。</div>
            )}
            {task && remind && form.remindAt === r.remindAt && (
              <div className="meta">
                <Bell size={14} />
                手动提醒 · {reminderNames[remind.status]} {remind.delayed ? '延迟补发' : ''}{' '}
                {formatDate(remind.sentAt, true)} {remind.error}
              </div>
            )}
            {!memory && (
              <AutoReminders
                record={r}
                draft={{ ...form, ...repeat.fields }}
                block={reservation}
                scope={repeat.canChooseScope && repeat.scope}
                disabled={saving}
                onChange={(value) => setField('autoRemind', value)}
              />
            )}
            {project && form.status === 'cancelled' && (
              <div className="notice">取消项目会保留所有关联待办及提醒。</div>
            )}
            {memory && id && (
              <div className="meta column">
                来源 · {r.source}
                <br />
                最近确认 · {formatDate(r.confirmedAt, true) || '尚未确认'}
                <br />
                移入回收站后停止检索，原对话和业务记录保留。
              </div>
            )}
            {memory && evidence?.length > 0 && (
              <section>
                <h3>确认时的依据</h3>
                <ObservationEvidence evidence={evidence} />
              </section>
            )}
            {id && (
              <div className="row wrap">
                {!memory && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      startDraft('修改' + labels[kind] + '「' + r.title + '」，')
                      onClose()
                    }}
                  >
                    <MessageCircle size={15} />
                    在对话中修改
                  </button>
                )}
                {task && form.projectId && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      go('project/' + form.projectId)
                      onClose()
                    }}
                  >
                    查看项目
                    <ArrowUpRight size={14} />
                  </button>
                )}
                {task && form.learningPlanId && (
                  <button
                    type="button"
                    className="link"
                    onClick={() => {
                      go('learning/' + form.learningPlanId)
                      onClose()
                    }}
                  >
                    查看学习计划
                    <ArrowUpRight size={14} />
                  </button>
                )}
              </div>
            )}
            {task && r.seriesId && (
              <p className="repeat-delete">
                移入回收站仅影响这次。
                {r.seriesActive && '后续仍会继续。'}
                {r.seriesActive &&
                  r.status === 'active' &&
                  '要停止系列，请将状态改为「已取消」并选择「整个系列」。'}
              </p>
            )}
          </EditorForm>
        </div>

        <aside className="draft-sidebar" data-show={showInfo || draftConflicts.length > 0}>
          <EditorInsight
            record={r}
            form={form}
            project={linkedProject}
            category={catTreeFlat.find((c) => c.id === form.categoryId)}
            onPlan={(value) => setField('planDate', value)}
          >
            {draftConflicts.length > 0 && (
              <div className="mem-proposal-conflicts" data-testid="editor-conflict-alert">
                <strong>检测到与已有记忆存在 {draftConflicts.length} 处冲突：</strong>
                <ul>
                  {draftConflicts.map((c, idx) => (
                    <li key={idx}>
                      [{CONFLICT_TYPES[c.type]?.label || '冲突'}] 与「{c.existing.title}」— {c.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </EditorInsight>
          {recentItemReceipts.length > 0 && (
            <div className="soul-page-card">
              <div className="sp-section-head">
                <h3>最近修改</h3>
              </div>
              <div className="sp-info-list">
                {recentItemReceipts.map((rec) => (
                  <div key={rec.id} className="sp-info-row">
                    <div>
                      <strong>
                        {labels[rec.op]}
                        {labels[rec.kind]}
                      </strong>
                      <div className="meta">{rec.createdAt?.slice(0, 16).replace('T', ' ')}</div>
                    </div>
                    <span className="sp-pill">{rec.actor === 'ai' ? 'AI' : '手动'}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </aside>
      </div>
    </Modal>
  )
}

export function Finder({ onClose }) {
  const { data, open, live } = useStack()
  const [query, set] = useState('')
  const term = fieldKey(query)
  const meetingEntries = (data.meetings || [])
    .filter((m) => !m.deletedAt)
    .map((m) => ({
      ...m,
      kind: 'meeting',
      description: [m.notes, m.summary?.overview].filter(Boolean).join(' '),
    }))
  const results = [...live, ...meetingEntries]
    .filter(
      (r) =>
        !term ||
        fieldKey(
          [
            r.title,
            r.categoryName,
            r.categoryPath,
            r.description,
            r.goal,
            r.evidenceText,
            r.reflection,
            r.front,
            r.back,
            r.detail,
            r.resolution,
            r.notes,
            r.tags?.join(' '),
            r.organization,
            r.jobTitle,
            r.phone,
            r.email,
            r.handle,
            r.customFields?.map((f) => f.name + ' ' + f.value).join(' '),
            r.fromName,
            r.toName,
          ]
            .filter(Boolean)
            .join(' '),
        ).includes(term),
    )
    .slice(0, 50)
  return (
    <Modal title="搜索记录" onClose={onClose}>
      <div className="searchbox">
        <Search />
        <input
          data-focus
          value={query}
          onChange={(e) => set(e.target.value)}
          placeholder="搜索待办、项目、学习、会议、人脉和记忆"
          onKeyDown={(e) => {
            if (e.key === 'Enter' && results[0]) open(results[0].id)
          }}
        />
      </div>
      <div className="results">
        {results.map((r) => (
          <button key={r.id} className="list-button" onClick={() => open(r.id)}>
            <span className="meta">{labels[r.kind]}</span>
            <span className="truncate">
              {r.title}
              {r.kind === 'person' && r.organization && ' · ' + r.organization}
              {r.kind === 'relation' && ' · ' + r.fromName + ' 与 ' + r.toName}
            </span>
            <small>
              {r.kind === 'person'
                ? r.id.slice(0, 6)
                : r.kind === 'task'
                  ? taskStatusText(r, data.today)
                  : labels[r.status]}
            </small>
          </button>
        ))}
        {!results.length && (
          <p className="meta">{query ? '未找到匹配的记录。' : '保存的记录会出现在这里。'}</p>
        )}
      </div>
    </Modal>
  )
}
