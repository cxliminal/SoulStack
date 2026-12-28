import React from 'react'
import { useVisitPanes, useVisitState } from './visit-state'
import { useStack, Empty } from './common'
import { useListReorder } from './task-reorder'
import { TASK_VIEWS, ViewContent } from './view-switcher'
import { TaskRow } from './task-row'
import { lazyRoute } from './lazy-route.mjs'
import './material/task-views.css'

const TaskCalendar = lazyRoute(() => import('./calendar'), 'TaskCalendar')
const CollectionGantt = lazyRoute(() => import('./collection-gantt'), 'CollectionGantt')
const TaskCardsView = lazyRoute(() => import('./collection-cards'), 'TaskCardsView')
const TaskBoardView = lazyRoute(() => import('./collection-board'), 'TaskBoardView')
const TaskTableView = lazyRoute(() => import('./collection-table'), 'TaskTableView')
const TaskMatrixView = lazyRoute(() => import('./task-matrix'), 'TaskMatrixView')

export function TaskViewport(props) {
  return (
    <ViewContent>
      <TaskView {...props} />
    </ViewContent>
  )
}

function TaskView({
  view,
  sort,
  memory,
  criteria,
  resetFilters,
  calendarDate,
  projectId,
  inProject = false,
}) {
  const { data, projects } = useStack()
  const { today } = data
  const items = sort.sorted
  const manual = useListReorder({ items, onMove: sort.move, enabled: view === 'list' && sort.manual })
  const frame = useVisitPanes(memory, view, JSON.stringify([criteria, sort.settings]))
  const [calendarMemory] = useVisitState(memory, 'calendar', {})
  return (
    <div
      ref={frame}
      className={view === 'list' ? 'collection-list' : 'collection-stage task-viewport'}
      data-task-view={view}
      role="region"
      aria-label={'待办' + TASK_VIEWS.find((v) => v.id === view).label}
      tabIndex={view === 'list' || view === 'cards' ? 0 : undefined}
    >
      {view === 'list' && (
        <>
          {items.map((r) => (
            <TaskRow key={r.id} r={r} hideProject={inProject} handle={manual.handle(r)} />
          ))}
          {!items.length && (
            <Empty>
              {inProject
                ? '还没有待办，可以先写下下一步。'
                : resetFilters
                  ? '没有符合条件的待办。'
                  : '还没有待办，在上方写下第一件事。'}
              {resetFilters && (
                <button type="button" className="link reset-task-filters" onClick={resetFilters}>
                  清除筛选
                </button>
              )}
            </Empty>
          )}
        </>
      )}
      {view === 'cards' && <TaskCardsView items={items} projects={projects} today={today} />}
      {view === 'board' && (
        <TaskBoardView
          memory={memory}
          projectId={projectId}
          items={items}
          projects={projects}
          today={today}
        />
      )}
      {view === 'gantt' && (
        <CollectionGantt
          memory={memory}
          mode="tasks"
          items={items}
          projects={projects}
          today={today}
        />
      )}
      {view === 'calendar' && (
        <TaskCalendar
          route={calendarDate}
          memory={calendarMemory}
          sortSettings={sort.settings}
          projectId={projectId}
          items={items}
          filters={criteria || { project: projectId }}
        />
      )}
      {view === 'table' && (
        <TaskTableView
          items={items}
          projects={projects}
          today={today}
          sortSettings={sort.settings}
          onSortColumn={sort.onSortColumn}
        />
      )}
      {view === 'matrix' && <TaskMatrixView projectId={projectId} items={items} today={today} />}
    </div>
  )
}
