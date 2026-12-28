import assert from 'node:assert/strict'
import test from 'node:test'
import {
  availableOnPairedDevice,
  cacheWorkspaceSnapshot,
  clearPairedSnapshot,
  LEGACY_LAYOUT_KEY,
  loadWorkspaceSnapshot,
  pairedDockItems,
  RECENT_SEARCHES_KEY,
  retryDelay,
} from '../client/mobile-app.mjs'

test('配对设备替换不可用的导航项，保留自定义顺序，不重复或改写 Mac 的配置', () => {
  const items = [{ key: 'tasks', label: '任务' }, { key: 'chat', icon: 'star' }, { key: 'voice' }]
  const saved = structuredClone(items)
  assert.deepEqual(pairedDockItems(items), [items[0], { key: 'notes' }])
  const notes = { key: 'notes', label: '本子' }
  assert.deepEqual(pairedDockItems([notes, ...items]), [notes, items[0]])
  assert.deepEqual(items, saved)
  assert.equal(availableOnPairedDevice('chat/compose'), false)
  assert.equal(availableOnPairedDevice('tasks/calendar'), true)
  assert.equal(availableOnPairedDevice('music'), true)
})

function storage(t, limit = Infinity) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const data = new Map()
  const store = {
    limit,
    getItem: (key) => data.get(key) ?? null,
    removeItem: (key) => data.delete(key),
    setItem(key, value) {
      if (value.length > store.limit) throw new DOMException('Full', 'QuotaExceededError')
      data.set(key, value)
    },
  }
  Object.defineProperty(globalThis, 'localStorage', { value: store, configurable: true })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'localStorage', previous)
    else delete globalThis.localStorage
  })
  return store
}
const sample = {
  today: '2026-12-27',
  records: [
    { id: 1, kind: 'task', title: '首要事项' },
    { id: 2, kind: 'task', deletedAt: '2026-12-26' },
  ],
  threads: [{ id: 3 }],
  proposals: [],
  conversations: [{ text: '内容'.repeat(1000) }],
  homeLayout: { widgets: [{ id: 'tasks' }], revision: 'a' },
}

test('常规快照只编码一次且不能把离线副本重新保存成最新状态', (t) => {
  storage(t)
  let reads = 0
  assert.ok(
    cacheWorkspaceSnapshot({
      ...sample,
      toJSON() {
        reads++
        return sample
      },
    }),
  )
  assert.equal(reads, 1)
  const snapshot = loadWorkspaceSnapshot()
  assert.equal(snapshot.conversations[0].text, sample.conversations[0].text)
  assert.ok(snapshot.__mobileSnapshotAt)
  assert.equal(cacheWorkspaceSnapshot(snapshot), false)
})

test('配额不足时回退到精简快照，无法保存时清除过时的记录', (t) => {
  const store = storage(t)
  assert.ok(cacheWorkspaceSnapshot(sample))
  store.limit = 1300
  assert.ok(cacheWorkspaceSnapshot({ ...sample, today: '2026-12-28' }))
  const partial = loadWorkspaceSnapshot()
  assert.equal(partial.today, '2026-12-28')
  assert.ok(partial.__compactSnapshot)
  assert.deepEqual(partial.records, [sample.records[0]])
  assert.deepEqual(partial.conversations, [])
  store.limit = 10
  assert.equal(cacheWorkspaceSnapshot(sample), false)
  assert.equal(loadWorkspaceSnapshot(), null)
})

test('变更配对移除快照、旧布局与搜索历史，保留外观设置', (t) => {
  const store = storage(t)
  cacheWorkspaceSnapshot(sample)
  for (const key of [LEGACY_LAYOUT_KEY, RECENT_SEARCHES_KEY, 'appearance']) store.setItem(key, 'a')
  clearPairedSnapshot()
  assert.equal(loadWorkspaceSnapshot(), null)
  assert.equal(store.getItem(LEGACY_LAYOUT_KEY), null)
  assert.equal(store.getItem(RECENT_SEARCHES_KEY), null)
  assert.equal(store.getItem('appearance'), 'a')
})

test('旧标签页的迟到响应不能读取、覆盖或清除新配对的离线数据', (t) => {
  const store = storage(t)
  const key = 'soulstack.mobile.snapshot.v1'
  const token = 'soulstack.mobile.token'
  const newer = JSON.stringify({ savedAt: 123, data: { ...sample, today: '2026-12-30' } })
  store.setItem(token, 'new-pair')
  store.setItem(key, newer)
  for (const name of [LEGACY_LAYOUT_KEY, RECENT_SEARCHES_KEY]) store.setItem(name, 'new')
  assert.equal(cacheWorkspaceSnapshot(sample), false)
  assert.equal(loadWorkspaceSnapshot(), null)
  clearPairedSnapshot()
  assert.equal(store.getItem(key), newer)
  for (const name of [LEGACY_LAYOUT_KEY, RECENT_SEARCHES_KEY]) assert.equal(store.getItem(name), 'new')
})

test('快照异常或浏览器禁止持久化时仍能打开在线工作区', (t) => {
  const store = storage(t)
  store.setItem('soulstack.mobile.snapshot.v1', JSON.stringify({ savedAt: 1, data: {} }))
  assert.equal(loadWorkspaceSnapshot(), null)
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() {
      throw new Error('blocked')
    },
  })
  assert.equal(loadWorkspaceSnapshot(), null)
  assert.equal(cacheWorkspaceSnapshot(sample), false)
  assert.doesNotThrow(clearPairedSnapshot)
})

test('重试按连续失败次数退避，最长等待一分钟', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 100].map(retryDelay), [0, 5000, 10000, 20000, 40000, 60000, 60000])
})
