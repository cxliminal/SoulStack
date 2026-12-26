import React from 'react'
import { MoreHorizontal, Pin } from 'lucide-react'
import { useStack } from './common'

export function ProjectPinMark({ project }) {
  if (!project?.pinned) return null
  return <Pin size={14} role="img" aria-label="已置顶" className="project-pin-mark" fill="currentColor" />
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
      aria-label={'已完成 ' + done + ' / ' + total + ' 项待办'}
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
