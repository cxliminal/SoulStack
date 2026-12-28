import React from 'react'
import { FolderOpen } from 'lucide-react'
import { useStack } from './common'
import { modeInfo } from '../shared/agent-modes.mjs'
import './workspace-button.css'

export function effectiveThreadWorkspaces(workspaceDirs = [], thread = null) {
  if (!Array.isArray(workspaceDirs) || !workspaceDirs.length) return []
  if (!thread || thread.workspaceDirIds === null || thread.workspaceDirIds === undefined) {
    return workspaceDirs.filter((d) => d.isDefault)
  }
  const set = new Set(thread.workspaceDirIds)
  return workspaceDirs.filter((d) => set.has(d.id))
}

export function workspaceSummaryLabel(dirs = []) {
  if (!dirs.length) return '未挂目录'
  if (dirs.length === 1) return dirs[0].label
  return `${dirs[0].label} +${dirs.length - 1}`
}

export function WorkspaceButton({ thread = null }) {
  const { data, edit } = useStack()
  const dirs = data.workspaceDirs || []
  const active = effectiveThreadWorkspaces(dirs, thread)
  const isCustom = Boolean(thread && thread.workspaceDirIds !== null && thread.workspaceDirIds !== undefined)
  const title = active.length
    ? modeInfo(thread?.agentMode).label +
      ' · ' +
      active.map((d) => d.displayPath || d.path).join('、') +
      '（点击管理或切换）'
    : '当前未挂载本地资料目录（点击配置）'
  return (
    <button
      type="button"
      className={'workspace-trigger' + (!active.length ? ' muted' : isCustom ? ' custom' : '')}
      aria-label={workspaceSummaryLabel(active) + '，管理本地资料目录'}
      title={title}
      disabled={thread?.nativeActive}
      onClick={() => edit({ special: 'workspaces', threadId: thread?.id || null })}
    >
      <FolderOpen size={13} />
      <span className="truncate">{workspaceSummaryLabel(active)}</span>
    </button>
  )
}
