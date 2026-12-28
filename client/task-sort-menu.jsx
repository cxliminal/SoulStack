import React, { useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowDownWideNarrow,
  ArrowUp,
  ArrowDown,
  Plus,
  X,
  GripVertical,
  RotateCcw,
  Bookmark,
} from 'lucide-react'
import { SORT_FIELDS, SORT_PRESETS, moveTask } from '../shared/task-sort.mjs'
import { TASK_STATE_ORDER, taskStatusLabels } from '../shared/task-lifecycle.mjs'
import { useAnchoredPopover } from './anchored-popover'
import { isManual } from './task-sort'
import './task-sort.css'

const defaultSort = SORT_PRESETS.find((p) => p.id === 'default')
const presets = [
  ...SORT_PRESETS.filter((p) => p.id !== 'default'),
  { id: 'manual', label: '手动排序', rules: [{ key: 'manual', dir: 'asc' }], finishedLast: false },
]

function sameOrder(a, b) {
  return (
    a.finishedLast === b.finishedLast &&
    a.rules.length === b.rules.length &&
    a.rules.every(({ key, dir }, i) => key === b.rules[i].key && dir === b.rules[i].dir)
  )
}

function describe(settings, view) {
  if (isManual(settings)) return '手动排序'
  const parts = settings.rules.map(({ key, dir }) => SORT_FIELDS[key].label + ' ' + SORT_FIELDS[key][dir])
  if (!parts.length) parts.push(view === 'table' ? '默认按计划日期从早到晚' : '默认顺序')
  if (settings.finishedLast) parts.unshift('未完成在前')
  return parts.join(' · ')
}

function SortRules({ sort, view, showList }) {
  const { settings, change, manual } = sort
  const { rules } = settings
  const used = new Set(rules.map((r) => r.key))
  const available = Object.entries(SORT_FIELDS).filter(([key]) => !used.has(key))
  const apply = (rules) => change({ ...settings, rules })
  const update = (index, rule) => apply(rules.map((r, i) => (i === index ? rule : r)))
  const field = (key) => ({ key, dir: SORT_FIELDS[key].defaultDir })
  const status = rules.find((r) => r.key === 'status')
  const states = [...TASK_STATE_ORDER]
  if (status?.dir === 'desc') states.reverse()
  if (settings.finishedLast) {
    const finished = (key) => key === 'completed' || key === 'cancelled'
    states.sort((a, b) => Number(finished(a)) - Number(finished(b)))
  }
  if (manual)
    return (
      <div className="ts-manual">
        <GripVertical size={17} />
        {view === 'list' ? (
          <span>拖动待办左侧的手柄调整顺序。也可以选中手柄后按 ⌥↑ 或 ⌥↓。</span>
        ) : (
          <button type="button" onClick={showList}>
            前往列表调整手动顺序
          </button>
        )}
      </div>
    )
  return (
    <>
      <div className="ts-caption">
        <strong>排序条件</strong>
        <span>{rules.length ? '从上到下依次比较，空值排最后' : '可组合多个条件'}</span>
      </div>
      <ol className="ts-rules">
        {rules.map(({ key, dir }, i) => {
          const f = SORT_FIELDS[key]
          const shift = (n) => apply(moveTask(rules, rules[i], rules[i + n]))
          return (
            <li key={key}>
              <small aria-hidden="true">{i + 1}</small>
              <select
                aria-label={'第 ' + (i + 1) + ' 排序条件'}
                value={key}
                onChange={(e) => update(i, field(e.target.value))}
              >
                {Object.entries(SORT_FIELDS).map(([id, info]) => (
                  <option key={id} value={id} disabled={id !== key && used.has(id)}>
                    {info.label}
                  </option>
                ))}
              </select>
              <select
                aria-label={f.label + '排序方向'}
                value={dir}
                onChange={(e) => update(i, { key, dir: e.target.value })}
              >
                <option value="asc">{f.asc}</option>
                <option value="desc">{f.desc}</option>
              </select>
              <button
                type="button"
                aria-label={'上移' + f.label}
                title="提高排序顺位"
                disabled={!i}
                onClick={() => shift(-1)}
              >
                <ArrowUp size={15} />
              </button>
              <button
                type="button"
                aria-label={'下移' + f.label}
                title="降低排序顺位"
                disabled={i === rules.length - 1}
                onClick={() => shift(1)}
              >
                <ArrowDown size={15} />
              </button>
              <button
                type="button"
                aria-label={'移除' + f.label}
                title="移除条件"
                onClick={() => apply(rules.filter((r) => r.key !== key))}
              >
                <X size={15} />
              </button>
            </li>
          )
        })}
      </ol>
      {!!available.length && (
        <label className="ts-add">
          <Plus size={15} />
          添加排序条件
          <select
            aria-label="添加排序条件"
            value=""
            onChange={(e) => apply([...rules, field(e.target.value)])}
          >
            <option value="" disabled>
              选择排序字段
            </option>
            {available.map(([id, info]) => (
              <option key={id} value={id}>
                {info.label}
              </option>
            ))}
          </select>
        </label>
      )}
      {!rules.length && view === 'table' && <p>表格默认按计划日期升序排列。</p>}
      {used.has('nextDate') && <p>最早日期取计划日、截止日和提醒日中最早的一天。</p>}
      {status && <p>{states.map((key) => taskStatusLabels[key]).join(' → ')}</p>}
      {view === 'calendar' && <p>日历仅调整同一时段内的待办和待排队列，保留日程时间。</p>}
      {view === 'table' && <p>点击表头排序，按住 Shift 点击可追加条件。</p>}
      <label className="ts-finished">
        <input
          type="checkbox"
          checked={settings.finishedLast}
          onChange={(e) => change({ ...settings, finishedLast: e.target.checked })}
        />
        已完成和已取消放最后
      </label>
    </>
  )
}

function SavedSorts({ sort }) {
  const [name, setName] = useState(null)
  const [removing, setRemoving] = useState(null)
  const { settings, saved, manual } = sort
  const duplicate = saved.some((p) => p.name === name?.trim())
  const canSave = !manual && !sameOrder(settings, defaultSort) && !saved.some((p) => sameOrder(settings, p))
  if (!canSave && !saved.length) return null
  return (
    <div className="ts-saved">
      <div className="ts-caption">
        <strong>我的方案</strong>
        {canSave && name === null && (
          <button type="button" onClick={() => setName('')}>
            <Bookmark size={13} />
            保存为方案
          </button>
        )}
      </div>
      {canSave && name !== null && (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (name.trim() && !duplicate) {
              sort.saveAs(name.trim())
              setName(null)
            }
          }}
        >
          <input
            autoFocus
            value={name}
            aria-label="排序方案名称"
            placeholder="方案名称"
            maxLength={24}
            onChange={(e) => setName(e.target.value)}
          />
          <button type="submit" disabled={!name.trim() || duplicate}>
            {duplicate ? '已重名' : '保存'}
          </button>
          <button type="button" onClick={() => setName(null)}>
            取消
          </button>
        </form>
      )}
      {saved.map((p) => (
        <div className="ts-saved-row" key={p.name}>
          <button
            type="button"
            aria-pressed={sameOrder(settings, p)}
            title={describe(p)}
            onClick={() => sort.change(p)}
          >
            {p.name}
          </button>
          {removing === p.name ? (
            <>
              <button
                type="button"
                onClick={() => {
                  sort.removeSaved(p.name)
                  setRemoving(null)
                }}
              >
                确认删除
              </button>
              <button type="button" onClick={() => setRemoving(null)}>
                取消
              </button>
            </>
          ) : (
            <button type="button" aria-label={'删除排序方案 ' + p.name} onClick={() => setRemoving(p.name)}>
              <X size={14} />
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

export function TaskSortMenu({ sort, view, setView, inProject = false }) {
  const id = useId()
  const [open, setOpen] = useState(false)
  const anchor = useRef(null)
  const popup = useRef(null)
  const { settings, manual } = sort
  const active = !sameOrder(settings, defaultSort)
  const summary = describe(settings, view)
  function dismiss(focus = true) {
    setOpen(false)
    if (focus) anchor.current?.focus({ preventScroll: true })
  }
  useAnchoredPopover({
    open,
    anchor,
    popup,
    dismiss,
    sheet: true,
    initialFocus: '.ts-presets [aria-pressed=true]',
  })
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="task-sort-trigger"
        data-sorted={active || undefined}
        aria-label="排序"
        aria-description={summary}
        title={summary}
        aria-expanded={open}
        aria-haspopup="dialog"
        aria-controls={open ? id : undefined}
        onClick={() => setOpen(!open)}
      >
        {manual ? <GripVertical size={16} /> : <ArrowDownWideNarrow size={16} />}
        <span>{manual ? '手动排序' : '排序'}</span>
        {!manual && settings.rules.length > 0 && <small>{settings.rules.length}</small>}
      </button>
      {open &&
        createPortal(
          <div
            className="task-sort-menu"
            id={id}
            ref={popup}
            popover="auto"
            role="dialog"
            aria-label="待办排序"
          >
            <div className="ts-head">
              <strong>待办排序</strong>
              <button type="button" onClick={() => sort.change(defaultSort)} disabled={!active}>
                <RotateCcw size={13} />
                恢复默认
              </button>
              <button type="button" aria-label="关闭排序" onClick={() => dismiss()}>
                <X size={17} />
              </button>
            </div>
            <div className="ts-presets">
              {presets.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={sameOrder(settings, p)}
                  title={describe(p)}
                  onClick={() => sort.change(p)}
                >
                  {p.label}
                </button>
              ))}
            </div>
            <SortRules
              sort={sort}
              view={view}
              showList={() => {
                dismiss()
                setView('list')
              }}
            />
            <SavedSorts sort={sort} />
            <div className="ts-bottom">
              <span>{inProject ? '本项目单独保存' : '各视图共用'} · 自动保存在本机</span>
              <button type="button" onClick={() => dismiss()}>
                完成
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  )
}
