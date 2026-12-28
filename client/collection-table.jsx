import React, { useMemo, useRef } from 'react'
import { ProjectMenuButton } from './project-marks'
import {
  Flag,
  Paperclip,
  ArrowUpDown,
  ArrowDown,
  ArrowUp,
  ListChecks,
  MessageSquareText,
  Minus,
  Bell,
} from 'lucide-react'
import { changeTaskStatus, editableTaskStates, taskStatusText, TaskStatusBadge } from './task-status'
import { Dot, Empty, labels, shortDate, useStack, ProjectPinMark } from './common'
import { buildCategoryTree, indentedLabel } from '../shared/project-categories.mjs'
import { defaultProjectDirection } from '../shared/project-order.mjs'
import { taskStatus } from '../shared/task-status.mjs'
import { SORT_FIELDS } from '../shared/task-sort.mjs'
import { displayReminder } from '../shared/reminder-views.mjs'
import { TaskCheck } from './task-check'
import './collection-views.css'
import './collection-table.css'
import './task-sort-views.css'

const projectColumns = [
  ['title', '项目名称'],
  ['category', '分类'],
  ['status', '状态'],
  ['startDate', '开始日期'],
  ['dueDate', '截止日期'],
  ['progress', '待办进度'],
]

export function ProjectTableView({ items, progress, categories }) {
  const { open, openMenu, act, projectOrder, setProjectSort } = useStack()
  const scroller = useRef(null)
  if (!items.length) return <Empty>没有符合条件的项目。</Empty>
  const activeCats = buildCategoryTree(categories).flat.filter((c) => !c.archived)
  const { sort } = projectOrder
  return (
    <div
      className="data-table-wrap"
      data-view="project-table"
      data-scroll-pane="table"
      ref={scroller}
      tabIndex={0}
    >
      <table className="data-table" aria-label="项目明细" onFocus={revealTableControl}>
        <thead>
          <tr>
            {projectColumns.map(([key, title]) => {
              const active = sort.key === key
              const ascending = sort.dir === 'asc'
              const Sort = active ? (ascending ? ArrowUp : ArrowDown) : ArrowUpDown
              const dir = active ? (ascending ? 'desc' : 'asc') : defaultProjectDirection(key)
              return (
                <th
                  key={key}
                  scope="col"
                  aria-sort={active ? (ascending ? 'ascending' : 'descending') : undefined}
                >
                  <button
                    type="button"
                    title={'按' + title + (dir === 'asc' ? '升序' : '降序') + '排列'}
                    onClick={() => {
                      scroller.current.scrollTop = 0
                      setProjectSort({ key, dir })
                    }}
                  >
                    {title}
                    <Sort size={13} aria-hidden="true" />
                  </button>
                </th>
              )
            })}
            <th scope="col" aria-label="项目操作" />
          </tr>
        </thead>
        <tbody>
          {items.map((p) => {
            const { total = 0, done = 0 } = progress.get(p.id) || {}
            return (
              <tr key={p.id} onContextMenu={(e) => openMenu(e, 'project', p)}>
                <td>
                  <button type="button" className="entity-card-title" onClick={() => open(p.id)}>
                    <ProjectPinMark project={p} />
                    {p.title}
                  </button>
                </td>
                <td>
                  <select
                    className="table-inline-select"
                    aria-label={'设置项目分类 ' + p.title}
                    value={p.categoryId || ''}
                    onChange={(e) => act(p, 'update', { categoryId: e.target.value || null })}
                  >
                    <option value="">未分类</option>
                    {p.categoryId && p.categoryArchived && (
                      <option value={p.categoryId}>{p.categoryName}（已停用）</option>
                    )}
                    {activeCats.map((c) => (
                      <option key={c.id} value={c.id}>
                        {indentedLabel(c)}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <select
                    className="table-inline-select"
                    aria-label={'设置项目状态 ' + p.title}
                    value={p.status}
                    onChange={(e) => act(p, 'update', { status: e.target.value })}
                  >
                    <option value="active">进行中</option>
                    <option value="completed">已完成</option>
                    <option value="cancelled">已取消</option>
                  </select>
                </td>
                <td className="meta">{p.startDate || '—'}</td>
                <td className="meta">{p.dueDate || '—'}</td>
                <td className="meta">{total ? done + ' / ' + total : '暂无待办'}</td>
                <td>
                  <ProjectMenuButton project={p} />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}

function TableDate({ value, today, late }) {
  if (!value) return <span className="table-unset">—</span>
  return (
    <time dateTime={value} title={value} className={late ? 'is-late' : value === today ? 'is-today' : ''}>
      {value.slice(0, 4) === today.slice(0, 4) ? shortDate(value, today) : value.replaceAll('-', '/')}
    </time>
  )
}

function TableTask({ task, open }) {
  const files = (task.attachments?.length || 0) + (task.noteAttachmentCount || 0)
  const tags = task.tags || []
  const reminder = displayReminder(task)
  const details = task.subtaskTotal || task.noteCount || files || reminder || tags.length
  return (
    <div className="table-task">
      <TaskCheck task={task} label={'切换完成 ' + task.title} />
      <button type="button" className="table-task-link" onClick={() => open(task.id)} title={task.title}>
        <span className="task-title">{task.title}</span>
        {!!details && (
          <span className="table-task-meta">
            {task.subtaskTotal > 0 && (
              <span title="子步骤进度">
                <ListChecks size={13} />
                {task.subtaskDone}/{task.subtaskTotal}
              </span>
            )}
            {task.noteCount > 0 && (
              <span title="进展记录">
                <MessageSquareText size={12} />
                {task.noteCount}
              </span>
            )}
            {files > 0 && (
              <span title="附件">
                <Paperclip size={12} />
                {files}
              </span>
            )}
            {reminder && (
              <span title={reminder.time.replace('T', ' ') + ' · ' + reminder.label}>
                <Bell size={12} />
                {reminder.time.slice(11, 16)}
              </span>
            )}
            {tags.slice(0, 2).map((tag) => (
              <span className="truncate" key={tag}>
                #{tag}
              </span>
            ))}
          </span>
        )}
      </button>
    </div>
  )
}

const taskColumns = ['title', 'projectId', 'priority', 'status', 'planDate', 'dueDate']

// Tab can leave a partially visible control under a sticky cell or just
// outside the scrollport. Keep the frozen title column in place.
function revealTableControl({ target }) {
  if (!target.matches(':focus-visible') || target.closest('th:first-child, td:first-child')) return
  target.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' })
}

export function TaskTableView({ items, projects, today, sortSettings, onSortColumn }) {
  const { open, openMenu, act } = useStack()
  const scroller = useRef(null)
  const names = useMemo(() => new Map(projects.map((p) => [p.id, p.title])), [projects])
  const rules = sortSettings.rules.length ? sortSettings.rules : [{ key: 'planDate', dir: 'asc' }]

  function toggleSort(col, additive) {
    scroller.current.scrollTop = 0
    onSortColumn(col, additive)
  }

  if (!items.length) return <Empty>这里还没有符合条件的待办。</Empty>

  return (
    <div
      className="data-table-wrap"
      data-view="task-table"
      data-scroll-pane="table"
      tabIndex={0}
      ref={scroller}
    >
      <table className="data-table" aria-label="待办明细" onFocus={revealTableControl}>
        <colgroup>
          {taskColumns.map((id) => (
            <col key={id} className={'col-' + id} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {taskColumns.map((id) => {
              const field = SORT_FIELDS[id]
              const index = rules.findIndex((rule) => rule.key === id)
              const rule = rules[index]
              const ascending = rule?.dir === 'asc'
              const Sort = rule ? (ascending ? ArrowUp : ArrowDown) : ArrowUpDown
              const hint = rule ? `第 ${index + 1} 条排序条件，${field[rule.dir]}。` : ''
              return (
                <th
                  key={id}
                  scope="col"
                  aria-sort={index === 0 ? (ascending ? 'ascending' : 'descending') : undefined}
                  data-sort-level={rule ? index + 1 : undefined}
                >
                  <button
                    type="button"
                    title={hint + '点击按此列排序，按住 Shift 点击可追加条件或切换方向。'}
                    onClick={(e) => toggleSort(id, e.shiftKey)}
                  >
                    {field.label}
                    <span className="task-sort-indicator" aria-hidden="true">
                      <Sort size={13} />
                      {rule && rules.length > 1 && index + 1}
                    </span>
                  </button>
                </th>
              )
            })}
          </tr>
        </thead>
        <tbody>
          {items.map((t) => {
            const st = taskStatus(t, today)
            return (
              <tr key={t.id} className={'state-' + st} onContextMenu={(e) => openMenu(e, 'task', t)}>
                <td>
                  <TableTask task={t} open={open} />
                </td>
                <td>
                  <label className="table-field table-project">
                    {t.projectId ? <Dot id={t.projectId} /> : <span className="dot unset" />}
                    <span className="table-project-name truncate" aria-hidden="true">
                      {names.get(t.projectId) || '无项目'}
                    </span>
                    <select
                      className="table-inline-select"
                      aria-label={'修改所属项目 ' + t.title}
                      title={names.get(t.projectId) || '无项目'}
                      value={t.projectId || ''}
                      onChange={(e) => act(t, 'update', { projectId: e.target.value || null })}
                    >
                      <option value="">无项目</option>
                      {projects.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                    </select>
                  </label>
                </td>
                <td>
                  <label className={'table-field table-priority ' + (t.priority || 'unset')}>
                    {t.priority ? <Flag size={13} fill="currentColor" /> : <Minus size={13} />}
                    <select
                      className="table-inline-select"
                      aria-label={'修改优先级 ' + t.title}
                      value={t.priority || ''}
                      onChange={(e) => act(t, 'update', { priority: e.target.value || null })}
                    >
                      <option value="">无</option>
                      <option value="high">高</option>
                      <option value="medium">中</option>
                      <option value="low">低</option>
                    </select>
                  </label>
                </td>
                <td>
                  <label className="table-field table-status">
                    <TaskStatusBadge task={t} today={today} />
                    <select
                      className="table-inline-select"
                      aria-label={'修改待办状态 ' + t.title}
                      title={taskStatusText(t, today)}
                      value={taskStatus(t)}
                      onChange={(e) => changeTaskStatus(act, t, e.target.value)}
                    >
                      {editableTaskStates.map((key) => (
                        <option key={key} value={key}>
                          {labels[key]}
                        </option>
                      ))}
                    </select>
                  </label>
                </td>
                <td>
                  <TableDate value={t.planDate} today={today} late={st === 'delayed' && t.planDate < today} />
                  {t.planTime && <div>{t.planTime}</div>}
                </td>
                <td>
                  <TableDate value={t.dueDate} today={today} late={st === 'delayed' && t.dueDate < today} />
                </td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </div>
  )
}
