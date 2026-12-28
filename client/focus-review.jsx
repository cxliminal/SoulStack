import { uploadFiles } from './attachment-draft.mjs'
import React, { useEffect, useRef, useState } from 'react'
import { BookOpen, CheckCircle2, ClipboardList, FolderKanban, Sparkles, Timer } from 'lucide-react'
import { api, Busy, formatDate, useStack } from './common'
import { Modal } from './page-shell'
import { RecordAttachments, useRecordAttachmentDraft } from './attachments'
import { formatDuration } from '../shared/focus-summary.mjs'
import { reflectionTemplate } from '../shared/focus-presets.mjs'
import './focus-review.css'

function duration(seconds) {
  const rest = seconds % 60
  if (seconds < 60) return seconds + ' 秒'
  return formatDuration(Math.floor(seconds / 60)) + (rest ? ' ' + rest + ' 秒' : '')
}

function scopeOptions(live, kind) {
  return live.filter(
    (r) => r.kind === kind && (r.status === 'active' || (kind === 'learningPlan' && r.status === 'paused')),
  )
}

function Association({ title, value, items, onChange, empty }) {
  return (
    <label>
      {title}
      <select value={value || ''} onChange={(e) => onChange(e.target.value)}>
        <option value="">{empty}</option>
        {items.map((item) => (
          <option key={item.id} value={item.id}>
            {item.title}
          </option>
        ))}
      </select>
    </label>
  )
}

const neutralTemplate = '本次完成了什么？\n\n遇到了什么阻碍？\n\n下次如何改进？\n'
const emptyLink = { taskId: '', projectId: '', planId: '', stageId: '' }
const fields = ['title', 'evidenceText', 'evidenceUrl', 'reflection', 'nextStep']

// A timer owns its review. The learning entry, when requested, is a separate snapshot.
export function FocusSettleModal({ session, onClose, embedded = false }) {
  const [state, setState] = useState(null)
  const [attempt, retry] = useState(0)
  useEffect(() => {
    const ctrl = new AbortController()
    setState(null)
    api('focus/review/' + session.id, null, { signal: ctrl.signal }).then(
      ({ review, entryId }) => {
        if (!ctrl.signal.aborted) setState({ id: session.id, review, entryId })
      },
      (error) => {
        if (!ctrl.signal.aborted) setState({ id: session.id, error: error.message })
      },
    )
    return () => ctrl.abort()
  }, [session.id, attempt])
  if (state?.id !== session.id || state.error)
    return (
      <Modal title="专注复盘" onClose={onClose} embedded={embedded}>
        {state?.error ? (
          <div role="alert" className="warning">
            {state.error}{' '}
            <button className="link" onClick={() => retry((n) => n + 1)}>
              重新加载
            </button>
          </div>
        ) : (
          <Busy />
        )}
      </Modal>
    )
  return (
    <ReviewForm
      key={session.id}
      session={{ ...session, loggedEntryId: session.loggedEntryId || state.entryId }}
      {...{ onClose, embedded, review: state.review }}
      reload={() => retry((n) => n + 1)}
    />
  )
}

function ReviewForm({ session, onClose, embedded, review, reload }) {
  const { live, lookup, refresh, toast, open } = useStack()
  const entry = session.loggedEntryId && lookup(session.loggedEntryId)
  const oldEntry = entry && !entry.deletedAt ? entry : null
  const original = review || oldEntry
  const [choice, setChoice] = useState(emptyLink)
  const [kind, setKind] = useState('')
  const [sync, setSync] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [confirm, setConfirm] = useState('')
  const [touched, setTouched] = useState(false)
  const lock = useRef(false)
  const files = useRecordAttachmentDraft(review?.attachments || [])
  function source(id) {
    const row = id && lookup(id)
    return row && !row.hidden && !row.deletedAt ? row : null
  }
  const task = source(session.taskId || choice.taskId)
  // Only a new association inherits today's task links. Moving a task later
  // must never turn past work into study, or move hours between projects.
  const newlyLinked = !session.taskId && choice.taskId ? task : null
  const project = source(session.projectId || choice.projectId || newlyLinked?.projectId)
  const plan = source(session.planId || choice.planId || newlyLinked?.learningPlanId)
  const stage = source(session.stageId || choice.stageId || newlyLinked?.learningStageId)
  const missing = Boolean(
    (session.taskId && !task) ||
    (session.projectId && !project) ||
    (session.planId && !plan) ||
    (session.stageId && !stage),
  )
  const free = !session.taskId && !session.projectId && !session.planId && !session.stageId
  const visibleStages = plan ? live.filter((r) => r.kind === 'learningStage' && r.planId === plan.id) : []
  const firstTitle =
    session.label?.trim() || task?.title || stage?.title || plan?.title || project?.title || '自由专注'
  const [form, setForm] = useState(() =>
    Object.fromEntries(fields.map((key) => [key, original?.[key] || ''])),
  )
  const [titleChanged, setTitleChanged] = useState(Boolean(original?.title))
  const title = titleChanged ? form.title : firstTitle
  const dirty = touched || files.added.length > 0 || files.removed.length > 0
  function patch(key, value) {
    setTouched(true)
    if (key === 'title') setTitleChanged(true)
    setForm((f) => ({ ...f, [key]: value }))
    setConfirm('')
  }
  function bind(name) {
    return {
      name,
      value: name === 'title' ? title : form[name],
      onChange: (e) => patch(name, e.target.value),
    }
  }
  function choose(values) {
    setChoice({ ...emptyLink, ...values })
    setSync(false)
    setTouched(true)
  }
  function close() {
    if (lock.current) return
    if (dirty) setConfirm('exit')
    else onClose()
  }
  function loadLatest() {
    if (dirty) setConfirm('reload')
    else reload()
  }
  const needsTarget = free && !!kind && !(kind === 'task' ? task : kind === 'project' ? project : plan)
  const seconds = session.elapsedSeconds || 0
  const canSync = !!plan && !session.loggedEntryId && Math.round(seconds / 60) <= 1440
  function openSource(id) {
    if (dirty || lock.current) return
    if (!embedded) onClose()
    open(id)
  }
  async function submit(e) {
    e.preventDefault()
    if (lock.current || files.reading || conflict || confirm) return
    if (needsTarget) return setError('请选择关联对象，或改为独立记录。')
    if (!title.trim()) return setError('请填写记录标题。')
    if (form.evidenceUrl.trim() && !/^https?:\/\//i.test(form.evidenceUrl.trim()))
      return setError('参考链接需以 http:// 或 https:// 开头。')
    const body = {
      id: session.id,
      version: review?.version || 0,
      taskId: task?.id || null,
      projectId: project?.id || null,
      planId: plan?.id || null,
      stageId: plan && stage?.planId === plan.id ? stage.id : null,
      ...form,
      title: title.trim(),
      syncLearning: canSync && sync,
      removeAttachmentIds: files.removed,
    }
    lock.current = true
    setConfirm('')
    setError('')
    setSaving(true)
    try {
      if (files.added.length) await uploadFiles('focus/review', body, files.added, files.setProgress)
      else await api('focus/review', body)
      await refresh()
      toast(
        body.syncLearning ? '专注记录已保存，已另存学习记录' : review ? '专注记录已更新' : '已保存专注记录',
      )
      onClose()
    } catch (err) {
      setError(err.message)
      if (err.status === 409) setConflict(true)
      files.setProgress(null)
    } finally {
      lock.current = false
      setSaving(false)
    }
  }

  return (
    <Modal
      title="专注复盘"
      className="focus-review"
      onClose={close}
      embedded={embedded}
      subtitle={
        review ? '回看本次专注，随时补充进展和下一步。' : '时长已保留。现在可以记下进展，也可以稍后补写。'
      }
    >
      <form
        className="editor focus-review-form"
        onSubmit={submit}
        onFocus={(e) => {
          // The sticky action row can cover a field reached by tabbing.
          const field = e.target
          if (!field.matches('textarea,input,select')) return
          const actions = e.currentTarget.querySelector('footer.actions')
          if (actions && field.getBoundingClientRect().bottom + 8 > actions.getBoundingClientRect().top) {
            field.scrollIntoView({ block: 'center', inline: 'nearest' })
          }
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) {
            e.preventDefault()
            e.currentTarget.requestSubmit()
          }
        }}
      >
        <section className="focus-settle-summary focus-review-source" aria-label="本次专注">
          <div className="line">
            <strong className="focus-big">{duration(seconds)}</strong>
            <span className="meta">
              {session.mode === 'pomodoro'
                ? '番茄钟 · 已完成 ' + (session.completedRounds || 0) + ' 轮'
                : '自由计时'}{' '}
              · {formatDate(session.endedAt || session.startedAt, true)}
            </span>
          </div>
          <div className="review-origins">
            {task && (
              <button
                className="review-source-link"
                type="button"
                onClick={() => openSource(task.id)}
                disabled={dirty || saving}
                title={'打开待办「' + task.title + '」'}
              >
                <ClipboardList />
                待办 · {task.title}
              </button>
            )}
            {project && (
              <button
                className="review-source-link"
                type="button"
                onClick={() => openSource(project.id)}
                disabled={dirty || saving}
                title={'打开项目「' + project.title + '」'}
              >
                <FolderKanban />
                项目 · {project.title}
              </button>
            )}
            {plan && (
              <button
                className="review-source-link"
                type="button"
                onClick={() => openSource(plan.id)}
                disabled={dirty || saving}
                title={'打开学习计划「' + plan.title + '」'}
              >
                <BookOpen />
                学习计划 · {plan.title}
                {stage?.planId === plan.id ? ' / ' + stage.title : ''}
              </button>
            )}
            {!task && !project && !plan && (
              <span>
                <Timer />
                {missing ? '原关联已不可用' : '独立专注'}
              </span>
            )}
          </div>
          {missing && <p className="meta">原关联内容已被移除，仍可保存本次复盘。</p>}
          {task && (
            <p className="meta">
              {task.status === 'active'
                ? '保存复盘不会自动完成待办。'
                : task.status === 'completed'
                  ? '这条待办已完成。'
                  : '这条待办已取消。'}
            </p>
          )}
        </section>
        {free && (
          <div className="field-grid">
            <label>
              本次归属
              <select
                value={kind}
                onChange={(e) => {
                  setKind(e.target.value)
                  choose({})
                }}
              >
                <option value="">独立记录</option>
                <option value="task">关联待办</option>
                <option value="project">关联项目</option>
                <option value="learningPlan">关联学习计划</option>
              </select>
            </label>
            {kind && (
              <Association
                title={{ task: '关联待办', project: '关联项目', learningPlan: '学习计划' }[kind]}
                value={choice[kind === 'learningPlan' ? 'planId' : kind + 'Id']}
                empty="请选择"
                items={scopeOptions(live, kind)}
                onChange={(id) => choose({ [kind === 'learningPlan' ? 'planId' : kind + 'Id']: id })}
              />
            )}
          </div>
        )}
        {plan && visibleStages.length > 0 && !session.stageId && !newlyLinked?.learningStageId && (
          <Association
            title="关联阶段"
            value={choice.stageId}
            empty="不限定阶段"
            items={visibleStages}
            onChange={(stageId) => {
              setChoice({ ...choice, stageId })
              setTouched(true)
            }}
          />
        )}
        {canSync && (
          <div className="review-copy">
            <label>
              <input
                type="checkbox"
                checked={sync}
                onChange={(e) => {
                  setSync(e.target.checked)
                  setTouched(true)
                }}
              />
              另存一份学习记录
            </label>
            <p className="meta">
              勾选后，进展、复盘、链接与附件会复制到「{plan.title}」。两份记录可独立编辑，时长只计算一次。
            </p>
          </div>
        )}
        {oldEntry && (
          <div className="review-copy meta">
            <BookOpen size={15} />
            已关联学习记录
            <button
              type="button"
              className="link"
              disabled={dirty || saving}
              onClick={() => openSource(oldEntry.id)}
            >
              「{oldEntry.title}」
            </button>
            。修改专注复盘不会改写该学习记录。
          </div>
        )}
        <label>
          记录标题
          <input {...bind('title')} maxLength={500} required />
        </label>
        <label>
          {plan ? '学习进展' : '本次进展'}
          <textarea
            {...bind('evidenceText')}
            rows={2}
            maxLength={4000}
            placeholder={
              plan
                ? '学到了哪里？完成了哪些练习？'
                : task
                  ? '这次完成了哪些部分？还有什么没做完？'
                  : project
                    ? '推进了哪些工作？有哪些决定或交付？'
                    : '这段时间做了什么？'
            }
          />
        </label>
        <div className="field-block">
          <div className="line">
            <label htmlFor="focus-reflection-input">复盘与想法</label>
            <button
              type="button"
              className="link"
              onClick={() =>
                patch(
                  'reflection',
                  [form.reflection, plan ? reflectionTemplate : neutralTemplate]
                    .filter(Boolean)
                    .join('\n\n')
                    .slice(0, 8000),
                )
              }
            >
              <Sparkles size={14} />
              插入复盘模板
            </button>
          </div>
          <textarea
            id="focus-reflection-input"
            {...bind('reflection')}
            rows={3}
            maxLength={8000}
            placeholder={plan ? '哪里还不理解？有哪些新的体会？' : '哪里顺利，哪里遇到了阻碍？'}
          />
        </div>
        <div className="field-grid review-next">
          <label>
            下一步
            <textarea {...bind('nextStep')} rows={2} maxLength={2000} placeholder="下次从哪里继续？" />
          </label>
          <label>
            参考链接（选填）
            <input {...bind('evidenceUrl')} type="url" maxLength={2000} placeholder="https://…" />
          </label>
        </div>
        <RecordAttachments kind="focusReview" draft={files} saving={saving} />
        <footer className="actions">
          {error && (
            <div role="alert" className="warning">
              {error}
              {conflict && (
                <button type="button" className="link" onClick={loadLatest}>
                  重新加载
                </button>
              )}
            </div>
          )}
          {confirm ? (
            <>
              <span className="meta">
                {confirm === 'reload' ? '重新加载会丢弃未保存的修改。' : '还有未保存的内容，确定放弃吗？'}
              </span>
              <button type="button" className="outline" onClick={() => setConfirm('')}>
                继续编辑
              </button>
              <button type="button" className="outline" onClick={confirm === 'reload' ? reload : onClose}>
                {confirm === 'reload' ? '放弃并重新加载' : '放弃修改'}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className="outline"
                disabled={saving}
                onClick={close}
                aria-label={review ? undefined : '仅保留时长，暂不写记录'}
              >
                {review ? (
                  '关闭记录'
                ) : (
                  <>
                    仅保留时长<span className="review-later">，暂不写记录</span>
                  </>
                )}
              </button>
              <button
                type="submit"
                className="primary"
                title="⌘ Enter 保存"
                disabled={saving || files.reading || conflict}
              >
                {saving ? <Busy /> : <CheckCircle2 size={15} />}
                {review ? '保存修改' : '保存为专注记录'}
              </button>
            </>
          )}
        </footer>
      </form>
    </Modal>
  )
}
