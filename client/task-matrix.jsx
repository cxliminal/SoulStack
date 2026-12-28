import React from 'react'
import { Plus } from 'lucide-react'
import { TaskStatusBadge } from './task-status'
import { shortDate, useStack } from './common'
import { taskDelayDate, taskStatus } from '../shared/task-status.mjs'
import { addDaysIso as addDays } from '../shared/iso-days.mjs'
import { TaskCheck } from './task-check'
import './collection-views.css'
import './task-matrix.css'

export function TaskMatrixView({ projectId, items, today }) {
  const { open, openMenu, edit } = useStack()
  const urgentCutoff = addDays(today, 3)

  const isUrgent = (t) =>
    (t.dueDate && t.dueDate <= urgentCutoff) ||
    (t.planDate && t.planDate <= today) ||
    (t.remindAt && t.remindAt.slice(0, 10) <= today)
  const isImportant = (t) => t.priority === 'high'

  const quads = [
    {
      id: 'q1',
      title: 'Ⅰ 重要且紧急',
      hint: '高优先级 · 3天内到期或今日计划 · 立刻执行',
      items: [],
      defaults: { priority: 'high', planDate: today },
    },
    {
      id: 'q2',
      title: 'Ⅱ 重要不紧急',
      hint: '高优先级 · 远期或待排期 · 重点推进',
      items: [],
      defaults: { priority: 'high' },
    },
    {
      id: 'q3',
      title: 'Ⅲ 紧急不重要',
      hint: '中/低/无优先级 · 临期或今日 · 快速处理',
      items: [],
      defaults: { priority: 'medium', planDate: today },
    },
    {
      id: 'q4',
      title: 'Ⅳ 不紧急不重要',
      hint: '其余待办 · 择机清理或延后',
      items: [],
      defaults: { priority: 'low' },
    },
  ]

  for (const task of items) {
    const row = isImportant(task) ? 0 : 2
    quads[row + (isUrgent(task) ? 0 : 1)].items.push(task)
  }

  return (
    <div className="matrix-grid" data-view="task-matrix">
      {quads.map((q) => (
        <section key={q.id} className={'matrix-quad ' + q.id}>
          <div className="matrix-quad-head">
            <div>
              <h3>
                {q.title} <span className="count">{q.items.length}</span>
              </h3>
              <small>{q.hint}</small>
            </div>
            <button
              type="button"
              className="icon"
              title={'在「' + q.title + '」新建待办'}
              aria-label={'在 ' + q.title + ' 新建待办'}
              onClick={() => edit({ kind: 'task', projectId, ...q.defaults })}
            >
              <Plus size={15} />
            </button>
          </div>
          <div
            className="matrix-items"
            data-scroll-pane={q.id}
            role="region"
            tabIndex={0}
            aria-label={q.title + '待办'}
          >
            {q.items.map((t) => {
              const st = taskStatus(t, today)
              const date = st === 'delayed' ? taskDelayDate(t) : t.dueDate
              return (
                <div
                  key={t.id}
                  className={'matrix-item state-' + st}
                  onContextMenu={(e) => openMenu(e, 'task', t)}
                >
                  <TaskCheck task={t} />
                  <button
                    type="button"
                    className="entity-card-title truncate"
                    style={{ flex: 1, fontSize: 13.5 }}
                    onClick={() => open(t.id)}
                  >
                    {t.title}
                  </button>
                  <TaskStatusBadge task={t} today={today} />
                  {date && (
                    <span
                      className={'tag-mini' + (st === 'delayed' ? ' overdue' : '')}
                      title={(date === t.dueDate ? '截止日期 ' : '计划日期 ') + date}
                    >
                      {shortDate(date, today)}
                    </span>
                  )}
                </div>
              )
            })}
            {!q.items.length && <div className="meta">当前象限暂无待办。</div>}
          </div>
        </section>
      ))}
    </div>
  )
}
