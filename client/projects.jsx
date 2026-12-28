import { indexProjectProgress } from './project-progress.mjs'
import './material/collections.css'
import React from 'react'
import { useVisitScroll, useVisitState } from './visit-state'
import {
  ChevronRight,
  Plus,
  CircleCheck,
  CircleDashed,
  CircleSlash,
  Layers,
  Search,
  Paperclip,
  MoreHorizontal,
} from 'lucide-react'
import { useStack, Empty, Badge, colorFor } from './common'
import { FolderMark, progressLabel } from './project-marks'
import { ProjectSortMenu, ProjectPinButton, useProjectReorder } from './project-order'
import { CategoryPill } from './category-pill'
import { buildCategoryTree, categoryScopeIds } from '../shared/project-categories.mjs'
import { PROJECT_VIEWS, ViewContent, ViewSwitcher, useSavedView } from './view-switcher'
import { Heading, Tabs, CollectionSearch } from './list-controls'
import { createCollectionSearch } from '../shared/search-query.mjs'
import { TaskRow } from './task-row'
import { lazyRoute } from './lazy-route.mjs'
import './material/directory.css'

const ProjectCardsView = lazyRoute(() => import('./collection-cards'), 'ProjectCardsView')
const ProjectBoardView = lazyRoute(() => import('./collection-board'), 'ProjectBoardView')
const ProjectTableView = lazyRoute(() => import('./collection-table'), 'ProjectTableView')
const CollectionGantt = lazyRoute(() => import('./collection-gantt'), 'CollectionGantt')
const CollectionCalendar = lazyRoute(() => import('./project-calendar'), 'CollectionCalendar')

const ProjectDirectory = React.lazy(async () => ({
  default: (await import('./project-directory')).ProjectDirectory,
}))
const ProjectInspector = React.lazy(async () => ({
  default: (await import('./project-directory')).ProjectInspector,
}))

export function Projects({ memory }) {
  const { data, live, projects, tasks, open, edit } = useStack()
  const [status, set] = useVisitState(memory, 'status', 'all')
  const [categoryChoice, setCategoryId] = useVisitState(memory, 'category', 'all')
  const [projectId, setProjectId] = useVisitState(memory, 'project', null)
  const [q, setQ] = useVisitState(memory, 'query', '')
  useVisitScroll(memory)
  const [view, setView] = useSavedView(
    'soulstack_projects_view_v1',
    'list',
    PROJECT_VIEWS.map((v) => v.id),
  )
  const categories = data.projectCategories || []
  const hierarchy = React.useMemo(() => buildCategoryTree(categories), [categories])
  const catById = hierarchy.byId
  const categoryId = categoryChoice === 'none' || catById.has(categoryChoice) ? categoryChoice : 'all'
  const outline = view === 'tree'
  const milestones = React.useMemo(() => live.filter((r) => r.kind === 'milestone'), [live])
  const searchProjects = React.useMemo(
    () => createCollectionSearch((p) => [p.title, p.goal, p.description, p.categoryName, p.categoryPath]),
    [projects],
  )
  const matches = React.useMemo(() => {
    const match = searchProjects(q)
    if (status === 'all' && !match) return projects
    return projects.filter((p) => (status === 'all' || status === p.status) && (!match || match(p)))
  }, [projects, searchProjects, q, status])
  const items = React.useMemo(() => {
    if (categoryId === 'all') return matches
    if (categoryId === 'none') return matches.filter((p) => !catById.has(p.categoryId))
    const scope = categoryScopeIds(catById, categoryId)
    return matches.filter((p) => scope.has(p.categoryId))
  }, [categoryId, catById, matches])
  const current = outline && (items.find((p) => p.id === projectId) || items[0])
  const reorder = useProjectReorder(items, view)
  const searchEmpty = !!q.trim() && !items.length
  const taskCounts = React.useMemo(() => indexProjectProgress(tasks, milestones), [tasks, milestones])
  const counts = React.useMemo(() => {
    const result = { all: projects.length, active: 0, completed: 0, cancelled: 0 }
    for (const item of projects) result[item.status]++
    return result
  }, [projects])
  const selectedCategory = catById.get(categoryId)
  const createProject = () =>
    edit({
      kind: 'project',
      categoryId: selectedCategory?.archived ? null : selectedCategory?.id,
    })
  const addProject = (
    <button type="button" className="project-quick-add" onClick={createProject}>
      <Plus aria-hidden="true" size={view === 'cards' ? 28 : 19} />
      添加新项目
    </button>
  )
  return (
    <div className="collection-layout project-workspace" data-view={outline ? 'project-tree' : undefined}>
      <aside className="collection-nav lens" data-lens="" aria-label="项目筛选">
        <Heading title="项目">
          <button className="primary" onClick={createProject}>
            <Plus size={17} />
            新建项目
          </button>
        </Heading>
        <Tabs
          icons={{ all: Layers, active: CircleDashed, completed: CircleCheck, cancelled: CircleSlash }}
          counts={counts}
          current={status}
          onChange={set}
          options={{ all: '全部', active: '进行中', completed: '已结束', cancelled: '已取消' }}
        />
        <ProjectDirectory
          memory={memory}
          hierarchy={hierarchy}
          projects={matches}
          counts={taskCounts}
          selectedId={categoryId}
          current={current}
          onCategory={setCategoryId}
          onProject={setProjectId}
          outline={outline}
          searching={!!q.trim()}
        />
      </aside>
      <section
        className={'collection-panel ' + (view === 'list' ? 'lens' : 'collection-stage')}
        data-lens={view === 'list' ? '' : undefined}
        aria-label="项目视图"
      >
        <div className="view-toolbar" data-lens={view === 'list' ? undefined : ''}>
          <ViewSwitcher views={PROJECT_VIEWS} current={view} onChange={setView} />
          <div className="project-order-tools">
            <ProjectSortMenu view={view} setView={setView} />
            <CollectionSearch
              label="搜索项目"
              value={q}
              placeholder="搜索项目名称、目标或分类"
              onChange={setQ}
              clearLabel="清除项目搜索"
            />
          </div>
        </div>
        {searchEmpty ? (
          <>
            <Empty
              icon={Search}
              title={matches.length ? '当前分类中没有匹配项' : '没有找到匹配的项目'}
              action={
                matches.length ? (
                  <button
                    className="primary"
                    onClick={() => {
                      setCategoryId('all')
                      setProjectId(null)
                    }}
                  >
                    查看其他分类的 {matches.length} 个结果 <ChevronRight size={15} />
                  </button>
                ) : (
                  <button className="outline" onClick={() => setQ('')}>
                    清除搜索条件
                  </button>
                )
              }
            />
            {(view === 'cards' || view === 'list') && addProject}
          </>
        ) : (
          <ViewContent>
            {view === 'list' && (
              <div className="collection-list" data-project-list="">
                {items.map((p) => {
                  const { total, done: completed } = taskCounts.get(p.id) || { total: 0, done: 0 }
                  return (
                    <div
                      key={p.id}
                      className="project-list-entry"
                      data-project-row={p.id}
                      data-pinned={p.pinned || undefined}
                      onContextMenu={(e) => reorder.menu(e, p)}
                    >
                      {reorder.handle(p)}
                      <button className="project-row" onClick={() => open(p.id)}>
                        <span className="folder" style={{ color: p.categoryColor || colorFor(p.id) }}>
                          <FolderMark color={p.categoryColor || colorFor(p.id)} />
                        </span>
                        <div>
                          <div className="row wrap" style={{ gap: 7 }}>
                            <h3>{p.title}</h3>
                            {p.categoryName && (
                              <CategoryPill
                                name={p.categoryName}
                                path={p.categoryPath}
                                color={p.categoryColor}
                                archived={p.categoryArchived}
                              />
                            )}
                          </div>
                          <div className="meta">{p.goal || p.description}</div>
                          <div className="meta">
                            {total ? '待办' : ''}
                            {progressLabel(completed, total)}
                            {p.startDate && ' · 开始 ' + p.startDate}
                            {p.dueDate && ' · 截止 ' + p.dueDate}
                            {!!p.attachments?.length && (
                              <span>
                                <Paperclip />
                                {p.attachments.length} 个附件
                              </span>
                            )}
                          </div>
                        </div>
                        {total > 0 && (
                          <span
                            className="project-progress"
                            aria-hidden="true"
                            style={{ '--project-color': p.categoryColor || colorFor(p.id) }}
                          >
                            <span>
                              <i style={{ width: (completed / total) * 100 + '%' }} />
                            </span>
                            {Math.round((completed / total) * 100)}%
                          </span>
                        )}
                        <Badge status={p.status} />
                      </button>
                      <ProjectPinButton project={p} />
                      <button
                        type="button"
                        className="icon project-row-actions"
                        aria-label={'项目操作 ' + p.title}
                        aria-haspopup="menu"
                        onClick={(e) => reorder.menu(e, p)}
                        title="项目操作"
                      >
                        <MoreHorizontal size={18} />
                      </button>
                    </div>
                  )
                })}
                {addProject}
              </div>
            )}
            {view === 'cards' && (
              <ProjectCardsView items={items} progress={taskCounts}>
                {addProject}
              </ProjectCardsView>
            )}
            {view === 'board' && (
              <ProjectBoardView memory={memory} items={items} progress={taskCounts} categories={categories} />
            )}
            {view === 'gantt' && (
              <CollectionGantt
                memory={memory}
                mode="projects"
                items={items}
                progress={taskCounts}
                projects={projects}
                today={data.today}
              />
            )}
            {view === 'calendar' && (
              <CollectionCalendar
                memory={memory}
                categoryId={catById.get(categoryId)?.archived ? null : catById.get(categoryId)?.id}
                items={items}
                milestones={milestones}
                today={data.today}
                holidays={data.holidays}
              />
            )}
            {view === 'table' && (
              <ProjectTableView items={items} progress={taskCounts} categories={categories} />
            )}
            {view === 'tree' && (
              <ProjectInspector
                projects={items}
                counts={taskCounts}
                project={current}
                category={catById.get(categoryId)}
                onSelect={setProjectId}
                TaskRow={TaskRow}
                tasks={tasks}
                milestones={milestones}
              />
            )}
          </ViewContent>
        )}
      </section>
    </div>
  )
}
