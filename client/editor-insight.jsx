import React, { useMemo } from 'react'
import { DateTime } from 'luxon'
import { Bell, CalendarDays, ChevronRight, Flag, Pin, ScanText } from 'lucide-react'
import { useStack } from './common'
import { FolderMark } from './project-directory'
import { MEMORY_CATEGORIES } from '../shared/memory.mjs'

const day = (date) => DateTime.fromISO(date, { zone: 'Asia/Shanghai' })
const pretty = (date) => date && day(date).toFormat('M 月 d 日')
const weekday = '一二三四五六日'

// Count a task only once on the day when its plan and deadline coincide.
// Exclude the draft itself so the chart reflects what else is already booked.
function WeekLoad({ record, form, onPlan }) {
  const { data, live } = useStack()
  const anchor = form.planDate || data.today
  const block = record.id && data.timeBlocks?.find((b) => b.taskId === record.id)
  const planTime = block?.start || form.planTime
  const start = day(data.today)
  const first =
    anchor < data.today || anchor >= start.plus({ days: 7 }).toISODate() ? day(anchor).startOf('week') : start
  const scheduled = useMemo(() => {
    const buckets = new Map()
    for (const item of live) {
      if (item.kind !== 'task' || item.id === record.id || item.status !== 'active') continue
      for (const date of new Set([item.planDate, item.dueDate])) {
        if (!date) continue
        if (!buckets.has(date)) buckets.set(date, [])
        buckets.get(date).push(item)
      }
    }
    return buckets
  }, [live, record.id])
  const days = Array.from({ length: 7 }, (_, i) => {
    const value = first.plus({ days: i })
    const key = value.toISODate()
    const label = key === data.today ? '今天' : '周' + weekday[value.weekday - 1]
    return { key, value, label, count: scheduled.get(key)?.length || 0 }
  })
  const peak = Math.max(...days.map((d) => d.count), 1)
  const here = scheduled.get(anchor) || []
  return (
    <>
      <h3>
        <CalendarDays size={18} />
        一周安排
      </h3>
      <div className="draft-week" role="group" aria-label="点选一天作为计划日期">
        {days.map(({ key, value, label, count }) => (
          <button
            key={key}
            type="button"
            aria-label={`${value.month} 月，${label} ${value.day} 日，已排 ${count} 项`}
            aria-pressed={form.planDate === key}
            aria-current={key === data.today ? 'date' : undefined}
            onClick={() => onPlan(key)}
          >
            <span>{label}</span>
            <i>
              <b style={{ '--load': count / peak }} />
            </i>
            <strong>{value.day}</strong>
          </button>
        ))}
      </div>
      <div className="draft-load" key={anchor}>
        <p>
          {pretty(anchor)}
          <b>{here.length ? '已排 ' + here.length + ' 项' : '暂无其他待办'}</b>
        </p>
        {here.slice(0, 3).map((item) => (
          <span key={item.id}>{item.title}</span>
        ))}
      </div>
      {form.planDate && planTime && (
        <p className="draft-foot">
          <CalendarDays size={15} />
          {pretty(form.planDate)} · {planTime} 开始
        </p>
      )}
      {form.remindAt && (
        <p className="draft-foot">
          <Bell size={15} />
          {pretty(form.remindAt)} · {form.remindAt.slice(11, 16)} 手动提醒
        </p>
      )}
    </>
  )
}

function ProjectRange({ form, category }) {
  const { data } = useStack()
  const { startDate, dueDate } = form
  const length = startDate && dueDate ? day(dueDate).diff(day(startDate), 'days').days + 1 : null
  const current =
    length > 0 &&
    Math.min(100, Math.max(0, (day(data.today).diff(day(startDate), 'days').days / length) * 100))
  return (
    <>
      <div className="draft-category">
        <FolderMark color={category?.color} opened={!!category} />
        <span>{category?.path || '未分类'}</span>
      </div>
      <h3>{form.title.trim() || '项目概览'}</h3>
      {form.goal.trim() && <p className="draft-goal">{form.goal}</p>}
      <div className="draft-range">
        <span>
          开始<b>{pretty(startDate) || '待定'}</b>
        </span>
        <ChevronRight size={15} />
        <span>
          截止<b>{pretty(dueDate) || '待定'}</b>
        </span>
      </div>
      {length > 0 && (
        <>
          <div className="range-track">
            <i style={{ width: current + '%' }} />
          </div>
          <p>
            共 {length} 天{' '}
            <b>
              {data.today < startDate
                ? '尚未开始'
                : data.today > dueDate
                  ? '已过截止日'
                  : '第 ' + (Math.round((current * length) / 100) + 1) + ' 天'}
            </b>
          </p>
        </>
      )}
      {length !== null && length <= 0 && <p className="warning">截止日期早于开始日期</p>}
    </>
  )
}

export function EditorInsight({ record, form, category, project, onPlan, children }) {
  const { kind } = record
  return (
    <div className="soul-page-card draft-insight">
      {kind === 'task' && <WeekLoad record={record} form={form} onPlan={onPlan} />}
      {kind === 'project' && <ProjectRange form={form} category={category} />}
      {kind === 'milestone' && (
        <>
          <h3>
            <Flag size={18} />
            里程碑
          </h3>
          <p>
            {form.title.trim() || '关键节点'}
            <b>{pretty(form.dueDate) || '日期待定'}</b>
          </p>
        </>
      )}
      {project && (
        <p className="draft-foot">
          <FolderMark color={project.categoryColor} />
          {project.title}
        </p>
      )}
      {kind === 'memory' && (
        <>
          <h3>
            {form.pinned ? <Pin size={17} /> : <ScanText size={18} />}
            {MEMORY_CATEGORIES.find((c) => c.id === form.category)?.label || '记忆'}
          </h3>
          <p className="draft-goal">
            {form.status === 'candidate'
              ? '确认后，才会在相关对话中使用。'
              : form.pinned
                ? '在有效期内，每轮对话和语音都会参考这条记忆。'
                : '在对话涉及相关内容时参考这条记忆。'}
          </p>
          <p>
            适用范围<b>{form.scope.trim() || '不限'}</b>
          </p>
          <p>
            有效期
            <b>
              {pretty(form.validFrom) || '即刻'} 至 {pretty(form.validUntil) || '长期'}
            </b>
          </p>
          {children}
        </>
      )}
    </div>
  )
}
