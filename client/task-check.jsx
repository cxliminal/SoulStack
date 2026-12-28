import React from 'react'
import { Check, X } from 'lucide-react'
import { useStack } from './common'

export function TaskCheck({ task, label }) {
  const { act } = useStack()
  const done = task.status === 'completed'
  const cancelled = task.status === 'cancelled'
  const closed = done || cancelled
  return (
    <button
      type="button"
      className={'mini-check' + (done ? ' done' : cancelled ? ' cancelled' : '')}
      aria-label={label || (closed ? '恢复待办 ' : '完成待办 ') + task.title}
      title={closed ? '重新开启' : '完成待办'}
      onClick={() => (closed ? act(task, 'update', { status: 'active' }) : act(task, 'complete'))}
    >
      {done && <Check size={13} strokeWidth={3} />}
      {cancelled && <X size={13} strokeWidth={2.6} />}
    </button>
  )
}
