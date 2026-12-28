import './material/library.css'
import { TemporalField } from './temporal-field'
import React, { useState } from 'react'
import { MessageCircle, Sparkles, Trash2 } from 'lucide-react'
import { useStack, go, labels, Busy, api } from './common'
import { Modal, EditorForm } from './page-shell'
import { RecordAttachments, useRecordAttachmentDraft } from './attachments'
import { learningTemplates } from '../shared/learning.mjs'
import { reflectionTemplate } from '../shared/focus-presets.mjs'
import './learning.css'

export function LearningEditor({ record: r, onClose }) {
  const { kind, id } = r
  const { data, live, write, refresh, toast, startDraft } = useStack()
  const isPlan = kind === 'learningPlan'
  const isStage = kind === 'learningStage'
  const isEntry = kind === 'learningEntry'

  const plans = live.filter((item) => item.kind === 'learningPlan')
  const stages = live.filter((item) => item.kind === 'learningStage')
  const tasks = live.filter((item) => item.kind === 'task')

  const [templateId, setTemplateId] = useState('blank')
  const [form, setForm] = useState(() => {
    if (isPlan) {
      return {
        title: r.title || '',
        goal: r.goal || '',
        description: r.description || '',
        startDate: r.startDate || null,
        targetDate: r.targetDate || null,
        weeklyGoalMinutes: r.weeklyGoalMinutes ?? null,
        weeklyGoalDays: r.weeklyGoalDays ?? null,
        status: r.status || 'active',
      }
    }
    if (isStage) {
      return {
        title: r.title || '',
        goal: r.goal || '',
        planId: r.planId || plans[0]?.id || '',
        startDate: r.startDate || null,
        targetDate: r.targetDate || null,
        status: r.status || 'active',
      }
    }
    return {
      title: r.title || '',
      planId: r.planId || plans[0]?.id || '',
      stageId: r.stageId || null,
      taskId: r.taskId || null,
      entryType: r.entryType || 'both',
      studiedOn: r.studiedOn || data.today,
      durationMinutes: r.durationMinutes ?? null,
      evidenceText: r.evidenceText || '',
      evidenceUrl: r.evidenceUrl || '',
      reflection: r.reflection || '',
    }
  })
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const files = useRecordAttachmentDraft(r.attachments)

  const setField = (k, v) => setForm((prev) => ({ ...prev, [k]: v }))
  const bind = (k, nullable = false) => ({
    value: form[k] ?? '',
    onChange: (e) => setField(k, e.target.value || (nullable ? null : '')),
  })

  const planStages = isEntry && form.planId ? stages.filter((s) => s.planId === form.planId) : []
  const planTasks = isEntry && form.planId ? tasks.filter((t) => t.learningPlanId === form.planId) : []

  async function save(e) {
    e.preventDefault()
    if (saving || files.reading) return
    setSaving(true)
    setError('')
    try {
      const changes = { ...form }
      if (isPlan) {
        changes.weeklyGoalMinutes =
          changes.weeklyGoalMinutes === '' || changes.weeklyGoalMinutes == null
            ? null
            : Number(changes.weeklyGoalMinutes)
        changes.weeklyGoalDays =
          changes.weeklyGoalDays === '' || changes.weeklyGoalDays == null
            ? null
            : Number(changes.weeklyGoalDays)
      }
      if (isEntry) {
        changes.durationMinutes =
          changes.durationMinutes === '' || changes.durationMinutes == null
            ? null
            : Number(changes.durationMinutes)
      }
      if (id) {
        for (const key in changes) {
          if (JSON.stringify(changes[key]) === JSON.stringify(r[key])) delete changes[key]
        }
        if (!Object.keys(changes).length && !files.added.length && !files.removed.length) {
          onClose()
          return
        }
      }
      if (isPlan && !id && templateId !== 'blank' && !files.added.length) {
        const res = await api('learning/plan-from-template', { templateId, changes })
        await refresh()
        toast(`已按模板创建学习计划 · ${res.record.title}（${res.stages.length} 个阶段）`)
        onClose()
        go('learning/' + res.record.id)
        return
      }
      const res = await write(
        r,
        id ? 'update' : 'create',
        changes,
        undefined,
        isPlan || isEntry ? files : undefined,
      )
      if (isPlan && !id && templateId !== 'blank' && res?.record?.id) {
        const tpl = learningTemplates.find((t) => t.id === templateId)
        for (const [index, s] of (tpl?.stages || []).entries()) {
          await write({ kind: 'learningStage' }, 'create', {
            planId: res.record.id,
            title: s.title,
            goal: s.goal,
            ordinal: index,
          })
        }
      }
      onClose()
      if (isPlan && !id && res?.record?.id) go('learning/' + res.record.id)
    } catch (err) {
      setError(err.message)
    } finally {
      setSaving(false)
      files.setProgress(null)
    }
  }

  return (
    <Modal title={(id ? '编辑' : '新建') + labels[kind]} onClose={() => !saving && onClose()}>
      <EditorForm
        className="editor learning-editor"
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
              保存
            </button>
          </>
        }
      >
        {isPlan && !id && (
          <div>
            <small className="meta" style={{ display: 'block', marginBottom: 6 }}>
              起步模板（可选）
            </small>
            <div className="template-grid">
              {learningTemplates.map((t) => (
                <button
                  type="button"
                  key={t.id}
                  className={'template-card' + (templateId === t.id ? ' chosen' : '')}
                  onClick={() => setTemplateId(t.id)}
                >
                  <strong>{t.name}</strong>
                  <small>{t.hint}</small>
                </button>
              ))}
            </div>
          </div>
        )}

        <label>
          {isPlan ? '学习计划名称' : isStage ? '阶段名称' : '记录标题'}
          <input
            data-focus
            required
            maxLength={500}
            placeholder={
              isPlan
                ? '例如 Rust 系统编程入门'
                : isStage
                  ? '例如 阶段一：所有权与借用'
                  : '例如 完成第 3 章练习与复盘'
            }
            {...bind('title')}
          />
        </label>

        {(isPlan || isStage) && (
          <label>
            {isPlan ? '学习目标' : '阶段目标'}
            <input {...bind('goal')} placeholder="学完后希望具备什么能力或产出？" />
          </label>
        )}

        {isPlan && (
          <label>
            说明与参考思路
            <textarea
              rows={2}
              {...bind('description')}
              placeholder="补充学习范围、资料说明或节奏约定（选填）"
            />
          </label>
        )}

        <div className="field-grid">
          {isPlan && (
            <>
              <label>
                状态
                <select {...bind('status')}>
                  {['active', 'paused', 'completed', 'cancelled'].map((s) => (
                    <option key={s} value={s}>
                      {labels[s]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                计划开始日期
                <TemporalField type="date" {...bind('startDate', true)} />
              </label>
              <label>
                目标完成日期
                <TemporalField type="date" {...bind('targetDate', true)} />
              </label>
              <label>
                每周目标时长（分钟）
                <input
                  type="number"
                  min={1}
                  max={10080}
                  placeholder="例如 300"
                  value={form.weeklyGoalMinutes ?? ''}
                  onChange={(e) =>
                    setField('weeklyGoalMinutes', e.target.value ? Number(e.target.value) : null)
                  }
                />
              </label>
              <label>
                每周目标天数
                <input
                  type="number"
                  min={1}
                  max={7}
                  placeholder="例如 4"
                  value={form.weeklyGoalDays ?? ''}
                  onChange={(e) => setField('weeklyGoalDays', e.target.value ? Number(e.target.value) : null)}
                />
              </label>
            </>
          )}

          {isStage && (
            <>
              <label>
                所属学习计划
                <select required {...bind('planId')}>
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
                <select {...bind('status')}>
                  <option value="active">进行中</option>
                  <option value="completed">已完成</option>
                </select>
              </label>
              <label>
                计划开始日期
                <TemporalField type="date" {...bind('startDate', true)} />
              </label>
              <label>
                目标完成日期
                <TemporalField type="date" {...bind('targetDate', true)} />
              </label>
            </>
          )}

          {isEntry && (
            <>
              <label>
                所属学习计划
                <select
                  required
                  value={form.planId}
                  onChange={(e) => {
                    setField('planId', e.target.value)
                    setField('stageId', null)
                    setField('taskId', null)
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
                记录类型
                <select {...bind('entryType')}>
                  <option value="both">证据与心得</option>
                  <option value="evidence">进度证据</option>
                  <option value="reflection">心得体会</option>
                </select>
              </label>
              <label>
                实际学习日期
                <TemporalField type="date" required {...bind('studiedOn')} />
              </label>
              <label>
                学习时长（分钟）
                <input
                  type="number"
                  min={1}
                  max={1440}
                  placeholder="例如 45"
                  value={form.durationMinutes ?? ''}
                  onChange={(e) =>
                    setField('durationMinutes', e.target.value ? Number(e.target.value) : null)
                  }
                />
              </label>
              {planStages.length > 0 && (
                <label>
                  关联阶段
                  <select {...bind('stageId', true)}>
                    <option value="">不限定阶段</option>
                    {planStages.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {planTasks.length > 0 && (
                <label>
                  关联学习待办
                  <select {...bind('taskId', true)}>
                    <option value="">不限定待办</option>
                    {planTasks.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.title}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </>
          )}
        </div>

        {isEntry && (
          <>
            <label>
              进度证据（练习结果、完成章节、代码提交说明等）
              <textarea rows={2} {...bind('evidenceText')} placeholder="记录可验证的完成事实（选填）" />
            </label>
            <label>
              参考链接（选填）
              <input type="url" {...bind('evidenceUrl')} placeholder="https://..." />
            </label>
            <div className="field-block">
              <div className="line" style={{ marginBottom: 4 }}>
                <label htmlFor="learning-reflection-input" style={{ margin: 0 }}>
                  学习心得
                </label>
                <button
                  type="button"
                  className="link"
                  onClick={() =>
                    setField(
                      'reflection',
                      form.reflection.trim()
                        ? form.reflection + '\n\n' + reflectionTemplate
                        : reflectionTemplate,
                    )
                  }
                >
                  <Sparkles size={14} />
                  插入复盘模板
                </button>
              </div>
              <textarea
                id="learning-reflection-input"
                rows={4}
                {...bind('reflection')}
                placeholder="写下今天学到的核心理解、疑问或下次改进…"
              />
            </div>
          </>
        )}

        {(isPlan || isEntry) && <RecordAttachments kind={kind} draft={files} saving={saving} />}

        {id && (
          <div className="row wrap">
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
          </div>
        )}
      </EditorForm>
    </Modal>
  )
}
