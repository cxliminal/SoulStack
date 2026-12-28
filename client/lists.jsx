import './material/collections.css'
import React from 'react'
import { useVisitState } from './visit-state'
import {
  CalendarDays,
  Sun,
  Inbox,
  Layers,
  RotateCcw,
  Bell,
  ListChecks,
  SlidersHorizontal,
  CalendarClock,
} from 'lucide-react'
import { useStack } from './common'
import { useTaskSort } from './task-sort'
import { TaskSortMenu } from './task-sort-menu'
import { SourceEvents, useSourceEvents } from './task-sources'
import { createTaskSearch, filterTasks, taskSources, taskPeriods, periodDates } from '../shared/task-filters.mjs'
import { TASK_STATE_ORDER, TASK_VISUAL_STATES } from '../shared/task-lifecycle.mjs'
import { TASK_VIEWS, ViewSwitcher, useSavedView } from './view-switcher'
import { Heading, Tabs, CollectionSearch } from './list-controls'
import { collectionSearch } from '../shared/search-query.mjs'
import { QuickTask } from './task-row'
import { TaskViewport } from './task-viewport'
import './task-filters.css'

export function Tasks({ route, segmentId, memory, replaceTaskRoute }) {
  const { data, tasks, projects } = useStack()
  const [tab, setTab] = useVisitState(memory, 'tab', route === 'reminders' ? 'reminders' : 'all'),
    [project, setProject] = useVisitState(memory, 'project', 'all'),
    [status, setStatus] = useVisitState(memory, 'status', 'all'),
    [source, setSource] = useVisitState(memory, 'source', 'all'),
    [priority, setPriority] = useVisitState(memory, 'priority', 'all'),
    [q, set] = useVisitState(memory, 'query', '')
  const [savedView, saveView] = useSavedView(
    'soulstack_tasks_view_v1',
    'list',
    TASK_VIEWS.map((v) => v.id),
  )
  const defaultView = route === 'reminders' ? 'list' : savedView
  const [view, choose] = useVisitState(memory, 'taskView', route === 'calendar' ? 'calendar' : defaultView)
  function setView(next) {
    if (next === view) return
    choose(next)
    saveView(next)
    if (next === 'calendar' || route === 'calendar')
      replaceTaskRoute(next === 'calendar' ? 'tasks/calendar' : 'tasks')
  }
  const [filtersOpen, setFiltersOpen] = useVisitState(memory, 'filtersOpen', false)
  const filterCount = [project, status, source, priority].filter((f) => f !== 'all').length
  const hasFilters = filterCount > 0 || !!q || tab !== 'all'
  function resetFilters() {
    setTab('all')
    setProject('all')
    setStatus('all')
    setPriority('all')
    setSource('all')
    set('')
  }
  const today = data.today
  const searchTasks = React.useMemo(createTaskSearch, [tasks])
  const criteria = React.useMemo(
    () => ({ tab, project, state: status, source, priority, q, matchText: collectionSearch(q) }),
    [tab, project, status, source, priority, q],
  )
  const { counts, items: list } = React.useMemo(
    () => filterTasks(tasks, criteria, today, searchTasks),
    [tasks, criteria, today, searchTasks],
  )
  const sort = useTaskSort(list, view)
  const sourceEvents = useSourceEvents(data, criteria, view)
  const onlyEvents = sourceEvents.length > 0 && !list.length
  const projectId = ['none', 'all'].includes(project) ? undefined : project
  const options = taskPeriods
  return (
    <div className="collection-layout task-layout" data-layout={view}>
      <aside className="collection-nav lens" aria-label="待办筛选" data-lens="">
        <Heading title="待办" kind="task">
          <button
            type="button"
            className="task-filter-toggle"
            aria-label={tab === 'all' ? '筛选待办' : '筛选待办，当前为' + options[tab]}
            aria-expanded={filtersOpen}
            aria-controls="task-periods task-filters"
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <SlidersHorizontal size={15} />
            {tab === 'all' ? '筛选' : options[tab]}
            {filterCount > 0 && <span>{filterCount}</span>}
          </button>
        </Heading>
        <Tabs
          id="task-periods"
          options={options}
          descriptions={{
            today: '今天有计划、截止或提醒的待办。首页还会列出已延误的未完成待办。',
            week: '从今天起的七个自然日，同一项只统计一次。',
            upcoming: '明天及以后有计划、截止或提醒的待办。',
          }}
          counts={['all', 'tasks'].includes(source) || counts.all ? counts : undefined}
          icons={{
            all: Layers,
            today: Sun,
            upcoming: CalendarClock,
            unplanned: Inbox,
            tomorrow: CalendarDays,
            week: ListChecks,
            reminders: Bell,
          }}
          current={tab}
          onChange={setTab}
        />
        <div id="task-filters" className={'task-filters' + (filtersOpen ? ' is-open' : '')}>
          <div className="line collection-label">
            <h2>筛选</h2>
            {hasFilters && (
              <button className="link" onClick={resetFilters}>
                <RotateCcw size={13} />
                重置
              </button>
            )}
          </div>
          <div className="filters">
            <select aria-label="筛选状态" value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="all">所有状态</option>
              {TASK_STATE_ORDER.map((key) => (
                <option value={key} key={key}>
                  {TASK_VISUAL_STATES[key].label}
                </option>
              ))}
            </select>
            <select aria-label="筛选来源" value={source} onChange={(e) => setSource(e.target.value)}>
              {Object.entries(taskSources).map(([key, name]) => (
                <option value={key} key={key}>
                  {name}
                </option>
              ))}
            </select>
            <select aria-label="筛选项目" value={project} onChange={(e) => setProject(e.target.value)}>
              <option value="all">所有项目</option>
              <option value="none">无项目</option>
              {projects.map((p) => (
                <option value={p.id} key={p.id}>
                  {p.title}
                </option>
              ))}
            </select>
            <select aria-label="筛选优先级" value={priority} onChange={(e) => setPriority(e.target.value)}>
              <option value="all">所有优先级</option>
              <option value="high">高优先级</option>
              <option value="medium">中优先级</option>
              <option value="low">低优先级</option>
              <option value="none">未设优先级</option>
            </select>
          </div>
          <div className="status-legend" aria-label="待办状态图例">
            {TASK_STATE_ORDER.map((k) => {
              const st = TASK_VISUAL_STATES[k]
              return (
                <button
                  type="button"
                  key={k}
                  className="status-legend-item"
                  aria-pressed={status === k}
                  onClick={() => setStatus(status === k ? 'all' : k)}
                >
                  <span className="status-legend-dot" style={{ background: st.accent }} />
                  {st.label}
                </button>
              )
            })}
          </div>
        </div>
      </aside>
      <section className="collection-panel task-panel lens" data-lens="" aria-label="待办视图">
        <div className="view-toolbar">
          <ViewSwitcher views={TASK_VIEWS} current={view} onChange={setView} />
          <div className="task-sort-tools">
            <CollectionSearch
              label="搜索待办"
              value={q}
              placeholder="搜索标题、说明或标签"
              onChange={set}
              clearLabel="清空待办搜索"
            />
            <TaskSortMenu sort={sort} view={view} setView={setView} />
          </div>
        </div>
        {['list', 'cards', 'table'].includes(view) &&
          ['all', 'today', 'tomorrow', 'unplanned'].includes(tab) &&
          ['all', 'tasks', 'projects'].includes(source) && (
            <QuickTask memory={memory} planDate={periodDates(today)[tab] || null} currentDay={today} projectId={projectId} />
          )}
        {!!sourceEvents.length && <SourceEvents events={sourceEvents} standalone={onlyEvents} />}
        {!onlyEvents && (
          <TaskViewport
            key={view}
            view={view}
            sort={sort}
            memory={memory}
            criteria={criteria}
            resetFilters={hasFilters ? resetFilters : null}
            calendarDate={route === 'calendar' ? segmentId : undefined}
            projectId={projectId}
          />
        )}
      </section>
    </div>
  )
}
