import React, { useMemo } from 'react'
import { FolderMark, ProjectMenuButton, projectPeriod } from './project-marks'
import { Flag, Paperclip, Bell } from 'lucide-react'
import { TaskStatusBadge } from './task-status'
import { Badge, colorFor, Dot, Empty, labels, shortDate, useStack, ProjectPinMark } from './common'
import { TASK_VISUAL_STATES, taskStatus } from '../shared/task-status.mjs'
import { displayReminder } from '../shared/reminder-views.mjs'
import { TaskCheck } from './task-check'
import './collection-views.css'
import './collection-cards.css'

export function ProjectCardsView({ items, progress, children }) {
  const { open, openMenu } = useStack()
  return (
    <div className="cards-grid" data-view="project-cards">
      {items.map((p) => {
        const { total = 0, done = 0, milestones: msCount = 0 } = progress.get(p.id) || {}
        const pct = total ? Math.round((done / total) * 100) : null
        const accent = p.categoryColor || colorFor(p.id)
        return (
          <article
            key={p.id}
            className="entity-card project-card"
            style={{ '--card-accent': accent }}
            onContextMenu={(e) => openMenu(e, 'project', p)}
          >
            <header>
              <FolderMark color={accent} />
              <span className="cat-pill" title={p.categoryPath}>
                {p.categoryPath || p.categoryName || '未分类'}
                {p.categoryArchived && '（已停用）'}
              </span>
              <ProjectPinMark project={p} />
              <ProjectMenuButton project={p} className="card-tools" />
            </header>
            <button type="button" className="entity-card-title" onClick={() => open(p.id)}>
              {p.title}
            </button>
            {(p.goal || p.description) && <p className="entity-card-desc">{p.goal || p.description}</p>}
            {total ? (
              <div className="card-completion">
                <div className="line meta" style={{ marginBottom: 7 }}>
                  <span>
                    待办进度 {done} / {total}
                  </span>
                  <span>{pct}%</span>
                </div>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: pct + '%', background: accent }} />
                </div>
              </div>
            ) : (
              <span className="meta">暂无待办</span>
            )}
            <div className="entity-card-foot">
              <Badge status={p.status} />
              <span>{projectPeriod(p)}</span>
              <span className="row" style={{ gap: 8 }}>
                {msCount > 0 && (
                  <span>
                    <Flag size={12} style={{ verticalAlign: '-1px', marginRight: 2 }} />
                    {msCount}
                  </span>
                )}
                {!!p.attachments?.length && (
                  <span>
                    <Paperclip size={12} style={{ verticalAlign: '-1px', marginRight: 2 }} />
                    {p.attachments.length}
                  </span>
                )}
              </span>
            </div>
          </article>
        )
      })}
      {children}
    </div>
  )
}

export function TaskCardsView({ items, projects, today }) {
  const { open, openMenu } = useStack()
  const projById = useMemo(() => new Map(projects.map((p) => [p.id, p])), [projects])
  if (!items.length) return <Empty>这里还没有符合条件的待办。</Empty>
  return (
    <div className="cards-grid" data-view="task-cards">
      {items.map((t) => {
        const proj = t.projectId ? projById.get(t.projectId) : null
        const st = taskStatus(t, today)
        const stMeta = TASK_VISUAL_STATES[st]
        const done = t.status === 'completed'
        const cancelled = t.status === 'cancelled'
        return (
          <article
            key={t.id}
            className={'entity-card state-' + st}
            onContextMenu={(e) => openMenu(e, 'task', t)}
          >
            <span className="entity-card-accent" style={{ background: stMeta.accent }} />
            <div className="task-card-head">
              <TaskCheck task={t} />
              <button
                type="button"
                className={'entity-card-title' + (done || cancelled ? ' done' : '')}
                onClick={() => open(t.id)}
              >
                {t.title}
              </button>
              <TaskStatusBadge task={t} today={today} />
            </div>
            {t.description && <p className="entity-card-desc">{t.description}</p>}
            <div className="row wrap" style={{ gap: 5 }}>
              {proj && (
                <span className="tag-mini">
                  <Dot id={proj.id} /> {proj.title}
                </span>
              )}
              {t.priority && <span className={'tag-mini ' + t.priority}>{labels[t.priority]}优先级</span>}
              {(t.tags || []).slice(0, 3).map((tag) => (
                <span key={tag} className="tag-mini">
                  #{tag}
                </span>
              ))}
            </div>
            <div className="entity-card-foot">
              <span>
                {t.planDate && '计划 ' + shortDate(t.planDate, today)} {t.planTime}
                {t.planDate && t.dueDate && ' · '}
                {t.dueDate && '截止 ' + shortDate(t.dueDate, today)}
                {!t.planDate && !t.dueDate && '无排期'}
              </span>
              <span className="row" style={{ gap: 6 }}>
                {t.subtaskTotal > 0 && (
                  <span>
                    子步骤 {t.subtaskDone}/{t.subtaskTotal}
                  </span>
                )}
                {displayReminder(t) && <Bell size={12} />}
              </span>
            </div>
          </article>
        )
      })}
    </div>
  )
}
