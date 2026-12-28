import './search-results.css'
import { SearchCommands } from './search-commands'
import { RECENT_SEARCHES_KEY, workspaceStorage } from './mobile-app.mjs'
import { highlightedParts, searchWords } from './search-text.mjs'
import { daySchedule, prioritizeDay } from '../shared/day-agenda.mjs'
import { indexWorkspace, searchWorkspace } from '../shared/search.mjs'
import { displayReminder, nextReminder } from '../shared/reminder-views.mjs'
import { TASK_STATE_ORDER } from '../shared/task-lifecycle.mjs'
import { TaskStatusBadge } from './task-status'
import React, { useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  Bell,
  Brain,
  Calendar,
  CheckCircle2,
  Command,
  Sparkles,
  ChevronDown,
  Clock,
  Edit3,
  ExternalLink,
  FolderKanban,
  GraduationCap,
  Layers,
  ListFilter,
  MessageCircle,
  ListTodo,
  Mic,
  NotebookPen,
  Paperclip,
  Play,
  Plus,
  Search,
  SearchX,
  Trash2,
  UsersRound,
  Workflow,
} from 'lucide-react'
import { api, Badge, Dot, formatDate, go, labels, shortDate, useStack } from './common'
import { useVisitState } from './visit-state'

const CATEGORY_TABS = [
  { id: 'all', label: '全部' },
  { id: 'task', label: '待办', icon: ListTodo },
  { id: 'project', label: '项目', icon: FolderKanban },
  { id: 'conversation', label: '对话', icon: MessageCircle },
  { id: 'learning', label: '学习', icon: GraduationCap },
  { id: 'people', label: '人脉', icon: UsersRound },
  { id: 'note', label: '笔记', icon: NotebookPen },
  { id: 'memory', label: '记忆', icon: Brain },
  { id: 'meeting', label: '会议', icon: Mic },
  { id: 'automation', label: '定时任务', icon: Workflow },
  { id: 'trash', label: '回收站', icon: Trash2 },
]

function Highlight({ text, words }) {
  return highlightedParts(text, words).map(({ text: part, mark }, index) =>
    mark ? <mark key={index} className="sp-hl">{part}</mark> : part,
  )
}

function loadRecent() {
  try {
    const raw = JSON.parse(workspaceStorage()?.getItem(RECENT_SEARCHES_KEY) || '[]')
    return Array.isArray(raw) ? raw.filter((v) => typeof v === 'string' && v.length <= 500).slice(0, 8) : []
  } catch {
    return []
  }
}

export default function SearchResults(props) {
  if (/^\s*[>＞]/u.test(props.query)) return <SearchCommands {...props} />
  return <RecordSearch {...props} />
}

function RecordSearch({ ref, input, memory, query, fill, onActive, onClose, children }) {
  const { data, open, edit, startDraft, paired } = useStack()
  const list = useRef(null)
  const [category, setCategory] = useVisitState(memory, 'category', 'all')
  const [attrFilter, setAttrFilter] = useVisitState(memory, 'attrFilter', 'all')
  const [selectedId, setSelectedId] = useVisitState(memory, 'selectedId', null)
  const [visibleCount, setVisibleCount] = useVisitState(memory, 'visibleCount', 120)
  const [preview, setPreview] = useVisitState(memory, 'preview', false)
  const [recent, setRecent] = useState(loadRecent)

  function clearRecent() {
    setRecent([])
    try {
      workspaceStorage()?.removeItem(RECENT_SEARCHES_KEY)
    } catch {
      // In private mode only the in-memory list is available.
    }
    input.current.focus({ preventScroll: true })
  }

  const rememberQuery = (q) => {
    const clean = q.trim()
    if (!clean) return
    const next = [clean, ...recent.filter((x) => x !== clean)].slice(0, 8)
    setRecent(next)
    try {
      workspaceStorage()?.setItem(RECENT_SEARCHES_KEY, JSON.stringify(next))
    } catch {}
  }

  const corpus = useMemo(() => indexWorkspace(data), [data])
  const [detailState, setDetailState] = useState(null)
  const lastRow = useRef(null)
  const keyboardSelection = useRef(false)
  const returning = useRef(false)
  const term = query.trim()
  const words = useMemo(() => searchWords(term), [term])
  const [attempt, retry] = useState(0)
  const revision = data.revision
  const currentDetails = detailState?.term === term && detailState.revision === revision ? detailState : null
  useEffect(() => {
    if (!term && category !== 'note') return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const matches = term
          ? (await api('search/details', { query: term }, { signal: controller.signal })).matches
          : (await api('notes', null, { signal: controller.signal })).pages
              .filter((p) => !p.deletedAt)
              .map((p) => ({ ...p, title: p.path, kind: 'note' }))
        if (!controller.signal.aborted) setDetailState({ term, revision, matches })
      } catch (error) {
        if (!controller.signal.aborted) setDetailState({ term, revision, error: error.message })
      }
    }, 180)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [term, revision, category === 'note' && !term, attempt])

  function filter(set, value) {
    set(value)
    reset()
  }

  function reset() {
    setVisibleCount(120)
    setSelectedId(null)
    setPreview(false)
    memory.listOffset = 0
    if (list.current) list.current.scrollTop = 0
  }

  const discover = !term && category === 'all' && attrFilter === 'all'
  const baseMatched = useMemo(
    () =>
      discover ? corpus : searchWorkspace(corpus, term, {
        today: data.today,
        attr: attrFilter,
        details: currentDetails?.matches,
      }),
    [corpus, term, attrFilter, data.today, currentDetails, discover],
  )

  const categoryCounts = useMemo(() => {
    const map = { all: 0 }
    for (const item of baseMatched) {
      if (item._cat !== 'trash') map.all += 1
      map[item._cat] = (map[item._cat] || 0) + 1
    }
    return map
  }, [baseMatched])

  const results = useMemo(() => {
    if (discover) return []
    return baseMatched.filter((item) => (category === 'all' ? item._cat !== 'trash' : item._cat === category))
  }, [baseMatched, category, discover])

  const selectedIndex = Math.max(
    0,
    results.findIndex((r) => r.id === selectedId),
  )
  const selected = results[selectedIndex]
  const limit = Math.max(visibleCount, selectedIndex + 1)
  const activeId = !discover && selected ? 'search-hit-' + selectedIndex : null
  useLayoutEffect(() => {
    onActive(activeId)
  }, [activeId, onActive])
  useEffect(() => {
    if (limit >= results.length || !lastRow.current) return
    if (typeof IntersectionObserver === 'undefined') {
      setVisibleCount(results.length)
      return
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setVisibleCount(limit + 120)
      },
      { root: list.current, rootMargin: '400px' },
    )
    observer.observe(lastRow.current)
    return () => observer.disconnect()
  }, [limit, results])
  useEffect(() => {
    if (preview && list.current && !list.current.offsetWidth) {
      list.current.parentElement.querySelector('.search-back')?.focus({ preventScroll: true })
    }
  }, [preview, selected?.id])
  useEffect(() => {
    const pane = list.current
    if (!pane || !pane.offsetWidth) return
    if (keyboardSelection.current) {
      keyboardSelection.current = false
      pane.querySelector('.selected')?.scrollIntoView({ block: 'nearest' })
    } else if (memory.listOffset && !pane.scrollTop) {
      pane.scrollTop = memory.listOffset
    }
    if (returning.current) {
      returning.current = false
      pane.querySelector('.selected')?.focus({ preventScroll: true })
    }
  }, [selectedId, results, preview, memory])

  function navigate(route) {
    if (route === (location.hash.slice(1) || 'today')) onClose()
    else go(route)
  }
  const openItem = (item) => {
    if (!item) return
    memory.selectedId = item.id
    rememberQuery(query)
    if (item._entityType === 'note')
      return navigate('notes/' + item.id + (item._segmentId ? '/' + item._segmentId : ''))
    if (item._entityType === 'meeting')
      return navigate('meetings/' + item.id + (item._segmentId ? '/' + item._segmentId : ''))
    if (item._entityType === 'automation')
      return edit({ special: 'automation', rule: data.automations.rules.find((r) => r.id === item.id) })
    if (item._entityType === 'automationRun') return navigate('automations/' + item.id)
    if (item._entityType === 'conversation') return navigate('chat/' + item.threadId + '/' + item.id)
    if (item._entityType === 'extension') return navigate('ext/' + item.extensionId + '/' + item.id)
    if (item._entityType === 'githubRepo') return navigate('github-stars/' + item.id)
    if (item.deletedAt) return navigate('trash')
    if (item.kind === 'task' && item._segmentId) return navigate('task/' + item.id + '/' + item._segmentId)
    open(item.id, navigate)
  }

  function handleKey(event) {
    if (discover || !selected || !(event.target === input.current || list.current?.contains(event.target)))
      return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      keyboardSelection.current = true
      const delta = event.key === 'ArrowDown' ? 1 : -1
      setSelectedId(results[(selectedIndex + delta + results.length) % results.length].id)
      setPreview(false)
      input.current.focus({ preventScroll: true })
    } else if (event.key === 'Enter') {
      event.preventDefault()
      openItem(selected)
    }
  }

  useImperativeHandle(ref, () => ({ handleKey, reset }))

  return (
    <>
      <div className="search-filters">
        <div className="search-categories" role="group" aria-label="搜索分类">
          {CATEGORY_TABS.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              aria-pressed={category === id}
              onClick={(event) => {
                filter(setCategory, id)
                event.currentTarget.scrollIntoView({ block: 'nearest', inline: 'nearest' })
              }}
            >
              {label}
              {(category === id || categoryCounts[id] > 0) && <small>{categoryCounts[id] || 0}</small>}
            </button>
          ))}
        </div>
        <label className="search-filter search-compact" data-active={category !== 'all'}>
          <Layers size={15} />
          <select
            aria-label="搜索分类"
            value={category}
            onChange={(event) => filter(setCategory, event.target.value)}
          >
            {CATEGORY_TABS.map(({ id, label }) => (
              <option key={id} value={id}>
                {id === 'all' ? '全部分类' : label} ({categoryCounts[id] || 0})
              </option>
            ))}
          </select>
          <ChevronDown size={14} />
        </label>
        <label className="search-filter" data-active={attrFilter !== 'all'}>
          <ListFilter size={15} />
          <select
            aria-label="快速过滤"
            value={attrFilter}
            onChange={(event) => filter(setAttrFilter, event.target.value)}
          >
            <option value="all">不限状态</option>
            {TASK_STATE_ORDER.map((key) => (
              <option key={key} value={key}>{labels[key]}</option>
            ))}
            <option value="today">今天</option>
            <option value="reminder">带提醒</option>
            <option value="attachments">带附件</option>
          </select>
          <ChevronDown size={14} />
        </label>
      </div>

      {discover ? (
        <Discover recent={recent} clearRecent={clearRecent} fill={fill} navigate={navigate} openItem={openItem} />
      ) : selected ? (
        <div className="search-matches" data-preview={preview}>
          <div
            id="search-results"
            role="listbox"
            aria-label="搜索结果"
            ref={list}
            onScroll={(event) => {
              memory.listOffset = event.currentTarget.scrollTop
            }}
          >
            {results.slice(0, limit).map((item, idx) => (
              <button
                key={item.id}
                id={'search-hit-' + idx}
                role="option"
                type="button"
                tabIndex={idx === selectedIndex ? 0 : -1}
                aria-selected={idx === selectedIndex}
                ref={idx === limit - 1 ? lastRow : undefined}
                className={'sp-result-item' + (selectedIndex === idx ? ' selected' : '')}
                onClick={() => {
                  setSelectedId(item.id)
                  setPreview(true)
                }}
                onDoubleClick={() => openItem(item)}
              >
                <Result item={item} words={words} />
              </button>
            ))}
          </div>
          <Preview
            key={selected.id}
            item={selected}
            onOpen={() => openItem(selected)}
            onBack={() => {
              returning.current = true
              setPreview(false)
            }}
          />
        </div>
      ) : (
        <div className="search-empty">
          <SearchX size={30} />
          <p role="status">
            {currentDetails?.error
              ? '本地列表没有匹配项，部分内容未能检索'
              : term && !currentDetails ? '正在检索笔记与会议原文…' : '没有找到匹配的记录'}
          </p>
          {/* Both actions already use the term while the full-text request
              is pending. Keep the footer still when an empty result arrives. */}
          {term && (
            <small className="search-create-hint">新建待办或项目时会用搜索词填写标题</small>
          )}
          {(category !== 'all' || attrFilter !== 'all') && (
            <button
              type="button"
              className="link"
              onClick={() => {
                setCategory('all')
                filter(setAttrFilter, 'all')
              }}
            >
              清除筛选
            </button>
          )}
        </div>
      )}
      <footer className="search-bottom">
        {children}
        <button type="button" onClick={() => edit({ kind: 'task', title: term })}>
          <Plus size={15} />
          新建待办
        </button>
        <button type="button" onClick={() => edit({ kind: 'project', title: term })}>
          <Plus size={15} />
          新建项目
        </button>
        {term && !paired ? (
          <button
            type="button"
            title="仅将搜索词填入对话草稿，确认后再发送"
            onClick={() => startDraft('请帮我梳理与「' + term + '」相关的信息，注明依据和不确定之处，并给出下一步建议。')}
          >
            <Sparkles size={15} />
            问助手
          </button>
        ) : (
          <button type="button" title="输入 > 搜索页面和操作" onClick={() => fill('> ')}>
            <Command size={15} />
            快捷操作
          </button>
        )}
        {currentDetails?.error ? (
          <button
            type="button"
            className="search-retry"
            title={currentDetails.error}
            onClick={() => {
              setDetailState(null)
              retry((value) => value + 1)
            }}
          >
            部分内容未加载，重试
          </button>
        ) : (
          <span role="status">
            {discover ? corpus.length + ' 条记录' : results.length + ' 条匹配'}
            {term && !currentDetails && ' · 检索中'}
          </span>
        )}
        <span className="search-keys">
          {!discover && selected && (
            <>
              <kbd>↑</kbd>
              <kbd>↓</kbd> 选择 <kbd>↵</kbd> 打开
            </>
          )}
          <kbd>Esc</kbd> 关闭
        </span>
      </footer>
    </>
  )
}

function Discover({ recent, clearRecent, fill, navigate, openItem }) {
  const { data, live, projects, tasks } = useStack()
  const topTags = useMemo(() => {
    const counts = new Map()
    for (const r of live) {
      for (const t of r.tags || []) counts.set(t, (counts.get(t) || 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12)
  }, [live])
  const today = useMemo(() => {
    const items = daySchedule(tasks, data.today).byDate.get(data.today)
    return prioritizeDay(items || [], data.today, data.today).slice(0, 6)
  }, [tasks, data.today])
  const active = projects.filter((p) => p.status === 'active').slice(0, 5)
  return (
    <div className="search-discover">
      {recent.length > 0 && (
        <section className="search-chips">
          <h3>最近搜索</h3>
          <button type="button" className="forget-searches" onClick={clearRecent} aria-label="清空最近搜索">
            清空
          </button>
          {recent.map((r) => (
            <button key={r} onClick={() => fill(r)} title={r} className="truncate">
              {r}
            </button>
          ))}
        </section>
      )}
      <div className="search-shortcuts">
        <section>
          <div className="search-list-head">
            <h3>今日待办</h3>
            <button onClick={() => navigate('today')}>进入今天</button>
          </div>
          {today.length ? (
            today.map((t) => (
              <button key={t.id} className="search-shortcut" onClick={() => openItem(t)}>
                <ListTodo size={17} />
                <span className="truncate">{t.title}</span>
                <TaskStatusBadge task={t} today={data.today} />
                {t.priority === 'high' && <span className="search-priority">高优先</span>}
                <TodayTiming task={t} today={data.today} />
              </button>
            ))
          ) : (
            <p>今天没有待处理的待办</p>
          )}
        </section>
        <section>
          <div className="search-list-head">
            <h3>进行中的项目</h3>
            <button onClick={() => navigate('projects')}>全部项目</button>
          </div>
          {active.length ? (
            active.map((p) => (
              <button key={p.id} className="search-shortcut" onClick={() => openItem(p)}>
                <Dot id={p.id} />
                <span className="truncate">{p.title}</span>
                {p.dueDate && <small>{shortDate(p.dueDate, data.today)}</small>}
              </button>
            ))
          ) : (
            <p>暂无进行中的项目</p>
          )}
        </section>
      </div>
      {topTags.length > 0 && (
        <section className="search-chips">
          <h3>常用标签</h3>
          {topTags.map(([tag, count]) => (
            <button
              key={tag}
              className="truncate"
              onClick={() => fill(/\s/.test(tag) ? '#“' + tag + '”' : '#' + tag)}
            >
              #{tag} <small>{count}</small>
            </button>
          ))}
        </section>
      )}
    </div>
  )
}

function TodayTiming({ task, today }) {
  const alert = nextReminder(task)
  if (alert?.time.slice(0, 10) === today)
    return <small title={alert.label}><Bell size={11} /> {alert.time.slice(11, 16)}</small>
  if (task.planDate === today && task.planTime) return <small>{task.planTime}</small>
  if (task.planDate && task.planDate < today && (!task.dueDate || task.dueDate > today))
    return <small>原定{shortDate(task.planDate, today)}</small>
  return task.dueDate && <small>{shortDate(task.dueDate, today)}截止</small>
}

function Result({ item, words }) {
  const { data, lookup } = useStack()
  const reminder = displayReminder(item)
  const Icon = CATEGORY_TABS.find((t) => t.id === item._cat)?.icon || Search
  const project = item.projectId && lookup(item.projectId)
  const snippet =
    item._snippet ||
    item.description ||
    item.goal ||
    item.front ||
    item.organization ||
    (item.kind === 'relation' && [item.fromName, item.toName].join(' 与 '))
  return (
    <>
      <Icon size={18} />
      <span className="search-summary">
        <strong className="truncate">
          <Highlight text={item.title} words={words} />
        </strong>
        <span className="truncate">
          {labels[item.kind] || item.kind}
          {project && ' · ' + project.title}
          {snippet && (
            <>
              {' '}
              · <Highlight text={snippet} words={words} />
            </>
          )}
        </span>
      </span>
      {item.kind === 'task' && <TaskStatusBadge task={item} today={data.today} />}
      <span className="search-dates">
        {item.dueDate && <span>{shortDate(item.dueDate, data.today)}截止</span>}
        {reminder && (
          <span title={reminder.label}>
            <Bell size={11} /> {reminder.time.slice(5, 16).replace('T', ' ')}
          </span>
        )}
        {item.kind !== 'task' && !item.dueDate && !reminder && item.status && <Badge status={item.status} />}
      </span>
    </>
  )
}

function Preview({ item, onOpen, onBack }) {
  const { act, edit, data } = useStack()
  const details = item._snippet || item.description || item.goal || item.notes
  return (
    <aside className="search-preview" aria-label="记录预览">
      <div className="search-preview-content" tabIndex={0}>
        <button type="button" className="search-back" onClick={onBack}>
          <ArrowLeft size={15} />
          返回结果
        </button>
        <div className="row wrap">
          <span className="search-type">{labels[item.kind] || item.kind}</span>
          {item.kind === 'task' ? (
            <TaskStatusBadge task={item} today={data.today} detailed />
          ) : item.status && <Badge status={item.status} />}
          {item.priority === 'high' && <span className="search-priority">高优先</span>}
        </div>
        <h2>{item.title}</h2>
        {details && <p>{details}</p>}
        {item.front && (
          <>
            <h3>正面</h3>
            <p>{item.front}</p>
            <h3>背面</h3>
            <p>{item.back}</p>
          </>
        )}
        <dl>
          {[
            [Calendar, '计划日期', [item.planDate, item.planTime].filter(Boolean).join(' ')],
            [Clock, '截止日期', item.dueDate],
            [Bell, '提醒时刻', item.remindAt?.replace('T', ' ')],
            ...(item.autoReminders || []).map((r) => [Bell, r.label, r.time.replace('T', ' ')]),
            [Paperclip, '关联附件', item._fileCount > 0 && item._fileCount + ' 个文件'],
            [Clock, '最后更新', item.updatedAt && formatDate(item.updatedAt, true)],
          ].map(
            ([Icon, label, value]) =>
              value && (
                <div key={label}>
                  <dt>
                    <Icon size={14} />
                    {label}
                  </dt>
                  <dd>{value}</dd>
                </div>
              ),
          )}
        </dl>
        {item.tags?.length > 0 && (
          <div className="search-tags">
            {item.tags.map((tag) => (
              <span key={tag}>#{tag}</span>
            ))}
          </div>
        )}
      </div>
      <div className="search-actions">
        <button type="button" className="primary" onClick={onOpen}>
          <ExternalLink size={14} />
          打开详情
        </button>
        {item._entityType === 'record' && !item.deletedAt && (
          <button type="button" onClick={() => edit(item)}>
            <Edit3 size={14} />
            编辑
          </button>
        )}
        {item.kind === 'task' && item.status === 'active' && !item.deletedAt && (
          <>
            <button type="button" onClick={() => act(item, 'complete')}>
              <CheckCircle2 size={14} />
              完成
            </button>
            <button
              type="button"
              onClick={() =>
                edit({ special: 'focusLaunch', initial: { taskId: item.id, title: item.title } })
              }
            >
              <Play size={14} />
              专注
            </button>
          </>
        )}
      </div>
    </aside>
  )
}
