import test from 'node:test'
import assert from 'node:assert/strict'
import { threadGroups, sortThreads, placeRelative, searchThreads } from '../shared/thread-list.mjs'
const threads = [
  {
    id: '1',
    title: '计划10',
    projectId: 'p',
    sectionId: 's',
    pinnedAt: '2026-04-01',
    createdAt: '2026-01-01',
    lastActivityAt: '2026-03-01',
  },
  {
    id: '2',
    title: '计划2',
    projectId: 'gone',
    sectionId: 's',
    createdAt: '2026-02-01',
    updatedAt: '2026-04-01',
    lastActivityAt: '2026-02-02',
  },
  { id: '3', title: '计划3', createdAt: '2026-02-03', lastActivityAt: '2026-02-04' },
]
const byId = new Map([
  ['1', { active: true, pending: 2, unread: true }],
  ['2', { active: true, running: true }],
  ['3', { scheduled: true }],
])
function groups(view, query = '', filter = 'active') {
  return threadGroups({
    threads,
    byId,
    view,
    query,
    filter,
    sort: 'activity',
    projects: [{ id: 'p', title: '新书发布' }],
    sidebar: { sections: [{ id: 's', title: '跟进' }], projectIds: ['p', 'gone'], archived: [] },
    hits: new Map(),
  }).map((g) => [g.key, g.rows.map((t) => t.id)])
}
test('置顶、项目、分区独立，已移除项目下的对话仍可见', () => {
  assert.deepEqual(groups('all'), [
    ['pinned', ['1']],
    ['other', ['3', '2']],
  ])
  assert.deepEqual(groups('projects'), [
    ['projects:p', ['1']],
    ['projects:none', ['3', '2']],
  ])
  assert.deepEqual(groups('sections'), [
    ['sections:s', ['1', '2']],
    ['sections:none', ['3']],
  ])
  assert.deepEqual(groups('all', '跟进'), [['results', ['1', '2']]])
  assert.deepEqual(groups('sections', '新书'), [['results', ['1']]])
})
test('动态去重，待批优先于未读，也可以仅看定时任务', () => {
  assert.deepEqual(groups('activity'), [
    ['running', ['2']],
    ['pending', ['1']],
  ])
  assert.deepEqual(groups('activity', '', 'unread'), [['unread', ['1']]])
  assert.deepEqual(groups('activity', '', 'scheduled'), [['scheduled', ['3']]])
})
test('排序不修改原始数据，重命名不会抢占最近活动', () => {
  const order = ['3', '1', '2']
  for (const [mode, ids] of Object.entries({ title: '231', created: '321', activity: '132', manual: '312' }))
    assert.equal(
      sortThreads(threads, mode, order)
        .map((t) => t.id)
        .join(''),
      ids,
    )
  assert.deepEqual(placeRelative(order, '1', '3'), ['1', '3', '2'])
  assert.deepEqual(placeRelative(order, '1', '2', true), ['3', '2', '1'])
  assert.equal(threads.map((t) => t.id).join(''), '123')
})
test('按字面搜索最新命中的问题、回复或附件', () => {
  const turns = [
    { threadId: '1', id: 'a', text: '12%' },
    { threadId: '1', id: 'b', summary: '收入增加 12%' },
    { threadId: '2', id: 'c', attachments: [{ path: 'ReadMe.md' }] },
  ]
  assert.equal(searchThreads('12%', turns).get('1').turnId, 'b')
  assert.equal(searchThreads('README', turns).get('2').turnId, 'c')
  assert.equal(searchThreads(' ', turns).size, 0)
})
