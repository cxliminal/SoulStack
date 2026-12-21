import test from 'node:test'
import assert from 'node:assert/strict'
import { activityById, activitySnapshot, markThreads } from '../shared/thread-activity.mjs'

const original = { id: 't', title: '项目商业计划', turnCount: 1, lastTurnId: 'one', lastStatus: 'ready' }
const initial = activitySnapshot([original], [])
const loaded = markThreads(initial, null)
const next = (status) =>
  activitySnapshot([{ ...original, turnCount: 2, lastTurnId: 'two', lastStatus: status }], [])
const generating = next('generating')
const answered = next('ready')

test('首次打开不积压历史未读，重命名、移动和置顶不会制造新动态', () => {
  assert.equal(activityById(initial, null).get('t').active, false)
  const renamed = activitySnapshot([
    { ...original, title: '重命名', updatedAt: '2026-12-23', sectionId: 'a', pinnedAt: '2026-12-23' },
  ])
  assert.equal(activityById(renamed, loaded).get('t').unread, false)
  assert.ok(!JSON.stringify(loaded).includes(original.title))
  assert.equal(activityById(initial, markThreads(new Map(), null)).get('t').unread, true)
})

test('同一轮从生成中转为已回复会产生新未读，落后的窗口不会覆盖更新的已读进度', () => {
  const preview = activityById(generating, loaded).get('t')
  assert.ok(preview.running && preview.unread && preview.active)
  const seenQuestion = markThreads(generating, loaded, ['t'])
  assert.equal(activityById(generating, seenQuestion).get('t').unread, false)
  const reply = activityById(answered, seenQuestion).get('t')
  assert.ok(reply.unread && !reply.running && reply.active)
  const seenAnswer = markThreads(answered, seenQuestion)
  assert.equal(activityById(answered, seenAnswer).get('t').active, false)
  assert.equal(markThreads(generating, seenAnswer), seenAnswer)
  assert.equal(activityById(generating, seenAnswer).get('t').unread, false)
})

test('标未读可用于空对话，全部已读保留运行、失败和待审批，定时任务可独立筛选', () => {
  const threads = [
    { id: 'empty' },
    { id: 'native', nativeActive: true },
    { id: 'approval', pendingCount: 3 },
    { id: 'automated', scheduled: true },
    { id: 'failure', lastStatus: 'failed' },
    { id: 'server', running: true },
  ]
  const snapshot = activitySnapshot(threads)
  const manual = markThreads(snapshot, null, ['empty', 'failure', 'absent'], true)
  const reloaded = activityById(snapshot, JSON.parse(JSON.stringify(manual)))
  assert.ok(reloaded.get('empty').unread)
  assert.ok(reloaded.get('failure').unread)
  assert.equal(manual.absent, undefined)
  const all = activityById(snapshot, markThreads(snapshot, manual))
  assert.ok(![...all.values()].some((state) => state.unread))
  assert.ok(!all.get('empty').active)
  assert.ok(all.get('native').running)
  assert.ok(all.get('server').running)
  assert.ok(all.get('approval').active && all.get('approval').pending === 3)
  assert.ok(all.get('automated').scheduled && !all.get('automated').active)
  assert.ok(all.get('failure').failed && all.get('failure').active)
})

test('发送中和本地已合并的响应不必等待下一次完整刷新', () => {
  const pending = activitySnapshot([original], [], new Map([['t', {}]]))
  assert.ok(activityById(pending, loaded).get('t').running)
  const merged = activitySnapshot(
    [original],
    [
      { id: 'one', threadId: 't', status: 'ready' },
      { id: 'two', threadId: 't', status: 'failed', text: '用户隐私' },
    ],
  )
  const state = activityById(merged, loaded).get('t')
  assert.ok(state.failed && state.unread && !state.running)
  const read = markThreads(merged, loaded)
  assert.ok(!JSON.stringify(read).includes('用户隐私'))
  assert.equal(activityById(next('failed'), read).get('t').unread, false)
})
