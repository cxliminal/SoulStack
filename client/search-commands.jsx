import { dayQuestion, tomorrowQuestion } from '../shared/day-agenda.mjs'
import React, { useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, CalendarDays, CornerDownLeft, ListTodo, FolderPlus, Sparkles } from 'lucide-react'
import { normalizeSearch } from '../shared/search.mjs'
import { go, useStack } from './common'

// Only expose known navigation targets and reversible drafts. A command
// never starts a recording, writes a record, or dispatches a model request.
export function SearchCommands({ ref, input, query, fill, onActive, onClose }) {
  const { targets, edit, startDraft, paired } = useStack()
  const [index, select] = useState(0)
  const list = useRef(null)
  const term = normalizeSearch(query.trimStart().slice(1))
  const items = [
    { name: '新建待办', Icon: ListTodo, group: '新建', run: () => edit({ kind: 'task' }) },
    { name: '新建项目', Icon: FolderPlus, group: '新建', run: () => edit({ kind: 'project' }) },
    { name: '待办日历', Icon: CalendarDays, group: '日程', route: 'tasks/calendar' },
    !paired && {
      name: '帮我安排今天',
      Icon: Sparkles,
      group: '本地计划草稿',
      run: () => startDraft(dayQuestion),
    },
    !paired && {
      name: '帮我安排明天',
      Icon: Sparkles,
      group: '本地计划草稿',
      run: () => startDraft(tomorrowQuestion),
    },
    ...targets.values(),
  ].filter((item) => item && normalizeSearch([item.name, item.route, item.group].join(' ')).includes(term))
  const active = items.length ? Math.min(index, items.length - 1) : -1
  const activeId = active < 0 ? null : 'command-' + active
  useLayoutEffect(() => {
    onActive(activeId)
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [activeId, onActive, term])

  function run(item) {
    if (!item) return
    if (item.run) item.run()
    else if (item.route === (location.hash.slice(1) || 'today')) onClose()
    else go(item.route)
  }
  useImperativeHandle(ref, () => ({
    reset: () => select(0),
    handleKey(event) {
      if (event.target !== input.current || !items.length) return
      if (event.key === 'Enter') {
        event.preventDefault()
        run(items[active])
      } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault()
        select((active + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length)
      }
    },
  }))

  return (
    <>
      <div className="search-command-head">
        <strong>快捷操作</strong>
        <button type="button" className="link" onClick={() => fill(query.trimStart().slice(1).trim())}>
          返回搜索
        </button>
      </div>
      <div id="search-results" className="search-commands" ref={list} role="listbox" aria-label="快捷操作">
        {items.map(({ name, Icon, group, key }, position) => (
          <button
            type="button"
            key={key || name}
            id={'command-' + position}
            role="option"
            tabIndex={-1}
            aria-selected={position === active}
            onClick={() => run(items[position])}
          >
            <Icon size={18} aria-hidden="true" />
            <span className="truncate">{name}</span>
            <small>{group}</small>
            {position === active ? <CornerDownLeft size={15} /> : <ArrowRight size={15} />}
          </button>
        ))}
      </div>
      <footer className="search-bottom">
        <span role="status">
          {items.length ? items.length + ' 个操作' : '没有匹配的操作，换个关键词试试'}
        </span>
        <span className="search-keys">
          <kbd>↑</kbd>
          <kbd>↓</kbd> 选择 <kbd>↵</kbd> 打开 <kbd>Esc</kbd> 关闭
        </span>
      </footer>
    </>
  )
}
