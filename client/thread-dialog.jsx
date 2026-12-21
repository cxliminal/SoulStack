import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'

function destinationOptions(items) {
  return items.map((item) => (
    <option key={item.id} value={item.id}>
      {[item.categoryPath, item.title].filter(Boolean).join(' / ')}
    </option>
  ))
}

const names = {
  createProject: '新建项目',
  addProject: '添加已有项目',
  removeProject: '从侧栏移除项目',
  createSection: '新建分区',
  renameSection: '重命名分区',
  removeSection: '删除分区',
  move: '整理对话',
  rename: '重命名对话',
  delete: '删除对话',
}
export function ThreadDialog({ action, projects, sidebar, onClose, onSubmit }) {
  const { op, item, items } = action
  const ref = useRef(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const project = op === 'createProject'
  const section = op === 'createSection' || op === 'renameSection'
  const destructive = ['delete', 'removeSection'].includes(op)
  const available = projects.filter((p) => !sidebar.projectIds.includes(p.id))
  const different = 'keep'
  function field(key, choices) {
    const value = items.every((t) => t[key] === items[0][key]) ? items[0][key] : different
    const valid = choices.some((c) => c.id === value)
    return (
      <label>
        {key === 'projectId' ? '所属项目' : '所属分区'}
        <select name={key} defaultValue={value === different || (value && !valid) ? different : value || ''}>
          {(value === different || (value && !valid)) && <option value={different}>保持原状</option>}
          <option value="">{key === 'projectId' ? '无项目' : '未分区'}</option>
          {destinationOptions(choices)}
        </select>
      </label>
    )
  }
  useEffect(() => {
    const dialog = ref.current
    dialog.showModal()
    const input = dialog.querySelector('input')
    input?.focus()
    input?.select()
    return () => dialog.close()
  }, [])
  async function submit(e) {
    e.preventDefault()
    if (busy) return
    const values = Object.fromEntries(new FormData(e.currentTarget))
    const body = { op }
    if (item) body.id = item.id
    if (values.title != null) body.title = values.title.trim()
    if (values.goal != null) body.goal = values.goal.trim()
    if (op === 'addProject') body.id = values.projectId
    if (op === 'move') {
      body.op = 'place'
      body.ids = items.map((t) => t.id)
      for (const key of ['projectId', 'sectionId']) {
        if (values[key] !== different && items.some((t) => (t[key] || '') !== values[key]))
          body[key] = values[key] || null
      }
      if (!('projectId' in body || 'sectionId' in body)) return onClose()
    }
    setBusy(true)
    try {
      await onSubmit(body)
      onClose()
    } catch (err) {
      setError(err.message)
    } finally {
      setBusy(false)
    }
  }
  return createPortal(
    <dialog
      className="ts-dialog"
      aria-label={names[op]}
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) onClose()
      }}
      onKeyDown={(e) => e.stopPropagation()}
    >
      <form onSubmit={submit}>
        <div className="ts-dialog-head">
          <h2>{names[op]}</h2>
          <button type="button" aria-label="关闭" disabled={busy} onClick={onClose}>
            <X size={18} />
          </button>
        </div>
        {op === 'move' && (
          <>
            <strong>{items.length > 1 ? '已选择 ' + items.length + ' 条对话' : items[0].title}</strong>
            {field('projectId', projects)}
            {field('sectionId', sidebar.sections)}
            <p>项目和分区可以同时设置。调整归属不会改变资料目录或助手权限。</p>
          </>
        )}
        {(project || section || op === 'rename') && (
          <label>
            {project ? '项目名称' : section ? '分区名称' : '对话名称'}
            <input
              required
              name="title"
              maxLength={section ? 60 : 80}
              placeholder={project ? '例如 新品发布' : section ? '例如 本周跟进' : '对话名称'}
              defaultValue={item?.title || ''}
            />
          </label>
        )}
        {project && (
          <>
            <label>
              项目目标（选填）
              <input name="goal" maxLength={300} placeholder="希望完成什么？" />
            </label>
            <p>项目会同步出现在「项目」模块，方便关联待办和笔记。</p>
          </>
        )}
        {op === 'addProject' &&
          (available.length ? (
            <label>
              选择项目<select name="projectId">{destinationOptions(available)}</select>
            </label>
          ) : (
            <p>暂无其他可添加的项目。</p>
          ))}
        {op === 'createSection' && <p>分区可以收纳不同项目的对话，方便按主题或处理阶段整理。</p>}
        {op === 'removeSection' && (
          <p>删除「{item.title}」后，其中的对话将回到「未分区」，项目关联保持不变。</p>
        )}
        {op === 'removeProject' && <p>只从对话侧栏移除「{item.title}」。项目、待办和笔记都会保留。</p>}
        {op === 'delete' && <p>删除「{item.title}」后无法从归档恢复，草稿也会清除。如需保留，请改用归档。</p>}
        {error && <p role="alert">{error}</p>}
        <div className="ts-dialog-actions">
          <button type="button" className="outline" disabled={busy} onClick={onClose}>
            取消
          </button>
          <button
            type="submit"
            className={destructive ? 'danger' : 'primary'}
            disabled={busy || (op === 'addProject' && !available.length)}
          >
            {busy
              ? '处理中…'
              : destructive
                ? '确认删除'
                : op === 'removeProject'
                  ? '确认移除'
                  : op.startsWith('create')
                    ? '创建'
                    : op === 'addProject'
                      ? '添加'
                      : '保存'}
          </button>
        </div>
      </form>
    </dialog>,
    document.body,
  )
}
