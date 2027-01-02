import React, { useState } from 'react'
import { ArrowUpRight, Check } from 'lucide-react'
import { Busy, useStack } from './common'
import { sameActionTitle } from '../shared/meetings.mjs'
import './meeting-proposal.css'

const destinationKey = ({ mode, targetId }) => mode + (targetId ? '/' + targetId : '')
const results = {
  project: '已加入项目待办',
  subtask: '已加入原待办子项',
  newProject: '已新建项目',
  task: '已新建独立待办',
}

// The meeting and chat share one decision and one receipt. Keep the selected
// target ID in state so a background refresh cannot silently redirect a click.
export function MeetingProposalReview({ proposal, detail, onRefresh, disabled }) {
  const { data, live, decide, deciding, open } = useStack()
  const source = proposal.guards.meeting
  const [selected, setSelected] = useState(() => destinationKey(source.destination))
  const [error, setError] = useState('')
  const meeting = detail?.meeting || data.meetings.find((m) => m.id === source.meetingId)
  const project = detail
    ? detail.linkedProject
    : meeting?.projectTitle && { id: meeting.projectId, title: meeting.projectTitle }
  const task = detail
    ? detail.linkedTask
    : meeting?.taskTitle && { id: meeting.taskId, title: meeting.taskTitle }
  const choices = [
    project && { mode: 'project', targetId: project.id, label: '加入项目待办 · ' + project.title },
    task && { mode: 'subtask', targetId: task.id, label: '加入待办子项 · ' + task.title },
    { mode: 'newProject', label: '新建项目' },
    { mode: 'task', label: '新建独立待办' },
  ].filter(Boolean)
  const choice = choices.find((option) => destinationKey(option) === selected)
  const item = meeting?.summary?.actionItems?.find((a) => a.proposalId === proposal.id)
  const unavailable = !meeting || meeting.deletedAt || meeting.status === 'cancelled'
  const stale = detail?.summaryStale || !item
  const duplicate =
    choice &&
    choice.mode !== 'subtask' &&
    live.find(
      (record) =>
        (choice.mode === 'newProject'
          ? record.kind === 'project'
          : record.kind === 'task' && (record.projectId || null) === (choice.targetId || null)) &&
        sameActionTitle(record.title, proposal.changes.title),
    )

  async function review(decision) {
    setError('')
    await decide(proposal, decision, {
      meetingDestination: choice && { mode: choice.mode, targetId: choice.targetId },
      onError: setError,
    })
    await onRefresh?.()
  }

  if (proposal.status === 'executed') {
    return (
      <button className="link" type="button" onClick={() => open(proposal.receipt.targetId)}>
        {results[source.destination.mode]} <ArrowUpRight size={14} />
      </button>
    )
  }
  if (proposal.status !== 'pending') return null
  return (
    <div className="meeting-proposal-review" data-meeting-proposal={proposal.id}>
      <label>
        <span className="meta">批准后</span>
        <select
          aria-label={'行动项去向 · ' + proposal.changes.title}
          value={choice ? selected : ''}
          disabled={!!deciding || unavailable || stale}
          onChange={(e) => {
            setError('')
            setSelected(e.target.value)
          }}
        >
          {!choice && (
            <option value="" disabled>
              关联已变化，请重新选择
            </option>
          )}
          {choices.map((option) => (
            <option key={destinationKey(option)} value={destinationKey(option)}>
              {option.label}
            </option>
          ))}
        </select>
      </label>
      {choice?.mode === 'subtask' && <span className="meta">子项仅保存标题，详情和日期保留在纪要中。</span>}
      {unavailable ? (
        <div className="warning">来源会议不可用，无法批准。</div>
      ) : stale ? (
        <div className="warning">请先根据最新逐字稿重新生成纪要。</div>
      ) : duplicate ? (
        <div className="notice">
          已有同名记录，未重复创建。可更换去向或拒绝提案。{' '}
          <button type="button" className="link" onClick={() => open(duplicate.id)}>
            查看「{duplicate.title}」
          </button>
        </div>
      ) : error ? (
        <div role="alert" className="warning">
          {error}
        </div>
      ) : null}
      <div className="row wrap">
        <button type="button" className="outline" disabled={!!deciding} onClick={() => review('reject')}>
          拒绝
        </button>
        <button
          className="primary"
          type="button"
          disabled={!!deciding || disabled || !choice || unavailable || stale || !!duplicate}
          onClick={() => review('approve')}
        >
          {deciding === proposal.id ? <Busy /> : <Check size={15} />}
          批准并创建
        </button>
      </div>
    </div>
  )
}
