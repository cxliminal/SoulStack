import React from 'react'
import { Repeat2 } from 'lucide-react'
import { repeatLabel } from '../shared/recurrence.mjs'
import './recurrence.css'

export function RepeatMark({ record }) {
  if (!record.seriesId) return null
  return (
    <span
      className="repeat-mark"
      title={record.repeatUntil ? '重复至 ' + record.repeatUntil.replace('T', ' ') + '（北京）' : undefined}
    >
      <Repeat2 size={15} />
      {record.repeatRule ? repeatLabel(record.repeatRule) : '重复待办'}
      {!record.seriesActive && ' · 已停止'}
    </span>
  )
}
