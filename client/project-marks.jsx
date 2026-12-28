import React from 'react'
import { MoreHorizontal } from 'lucide-react'
import { useStack } from './common'
import './project-marks.css'

export const progressLabel = (done, total) => (total ? '已完成 ' + done + ' / ' + total : '暂无待办')

export function projectPeriod({ startDate, dueDate }) {
  if (startDate && dueDate) return startDate + ' – ' + dueDate
  if (startDate) return '开始 ' + startDate
  return dueDate ? '截止 ' + dueDate : '未排期'
}

export function ProjectMenuButton({ project, className = '' }) {
  const { openMenu } = useStack()
  return (
    <button
      type="button"
      className={'icon project-menu-button ' + className}
      aria-label={'更多操作 ' + project.title}
      aria-haspopup="menu"
      onClick={(e) => openMenu(e, 'project', project)}
    >
      <MoreHorizontal size={18} />
    </button>
  )
}

// Two independently lit leaves open a little on hover. Inherit the real folder color.
export function FolderMark({ color, opened = false }) {
  return (
    <span
      className="folder-mark"
      aria-hidden="true"
      style={{ '--folder': color || '#6288a8' }}
      data-open={opened}
    >
      <i />
      <i />
    </span>
  )
}

export function ProgressDial({ total, done, color, large = false }) {
  const completed = total ? Math.round((100 * done) / total) : 0
  return (
    <span
      className={'progress-dial' + (large ? ' big' : '')}
      style={{ '--dial': color }}
      role="img"
      aria-label={progressLabel(done, total) + (total ? ' 项待办' : '')}
    >
      <svg viewBox="0 0 42 42" fill="none">
        <circle cx="21" cy="21" r="18" stroke="currentColor" opacity=".14" />
        <circle
          cx="21"
          cy="21"
          r="18"
          stroke="var(--dial)"
          pathLength="100"
          strokeLinecap="round"
          strokeDasharray="100"
          strokeDashoffset={100 - completed}
          opacity={completed ? 1 : 0}
        />
      </svg>
      {large && (
        <strong>
          {total ? (
            <>
              {completed}
              <small>%</small>
            </>
          ) : (
            '—'
          )}
        </strong>
      )}
    </span>
  )
}
