import assert from 'node:assert/strict'
import test from 'node:test'
import { createDraftStore } from '../client/draft-store.mjs'
import { consoleTabsFor } from '../client/dbstudio-tabs.mjs'

const first = { id: 'a', title: '控制台', content: 'SELECT 1;', revision: 'r1' }
const second = { ...first, id: 'b', content: '' }
function example() {
  const drafts = createDraftStore()
  const calls = []
  const tabs = consoleTabsFor(drafts, (body) => {
    const reply = Promise.withResolvers()
    calls.push({ body, ...reply })
    return reply.promise
  })
  tabs.load([first, second])
  return { drafts, calls, tabs }
}

test('控制台按标签串行保存，合并连续输入，旧响应不覆写新内容', async () => {
  const { drafts, calls, tabs } = example()
  assert.equal(drafts.hasDrafts(), false)
  const saving = tabs.update('a', { activeDatabase: 'local' })
  assert.equal(drafts.hasDrafts(), true)
  const snapshot = tabs.snapshot()
  tabs.update('a', { content: 'SELECT 2;' }, true)
  tabs.update('a', { content: 'SELECT 3;' }, true)
  assert.equal(tabs.snapshot(), snapshot, '继续输入不应重绘数据库树和结果表格')
  const secondWrite = tabs.update('b', { content: 'SELECT 9;' })
  assert.equal(calls.length, 2)
  assert.equal(calls[1].body.id, 'b')
  calls[1].resolve({ tab: { ...second, content: 'SELECT 9;', revision: 'r2' } })
  await secondWrite
  assert.equal(drafts.hasDrafts(), true)
  calls[0].resolve({ tab: { ...first, activeDatabase: 'local', revision: 'r2' } })
  await Promise.resolve()
  assert.equal(tabs.content('a'), 'SELECT 3;')
  assert.deepEqual(calls[2].body, { op: 'update', id: 'a', expectedRevision: 'r2', content: 'SELECT 3;' })
  calls[2].resolve({ tab: { ...first, content: 'SELECT 3;', activeDatabase: 'local', revision: 'r3' } })
  assert.equal(await saving, true)
  assert.equal(tabs.snapshot()[0].activeDatabase, 'local')
  assert.equal(drafts.hasDrafts(), false)
  tabs.update('a', { content: '' }, true)
  assert.equal(tabs.snapshot()[0].hasContent, false)
  const flush = tabs.flush()
  assert.equal(calls[3].body.expectedRevision, 'r3')
  calls[3].resolve({ tab: { ...first, content: '', revision: 'r4' } })
  await flush
  assert.equal(drafts.hasDrafts(), false)
})

test('暂时离开控制台仍能重试，保存失败后仅保留本窗口的最新草稿', async () => {
  const { drafts, calls, tabs } = example()
  const saving = tabs.update('a', { activeSchema: 'main' })
  tabs.update('a', { content: 'SELECT 4;' }, true)
  calls[0].reject(new Error('offline'))
  assert.equal(await saving, false)
  assert.equal(drafts.hasDrafts(), true)
  assert.equal(await tabs.close('a'), false)
  tabs.load([first, second])
  assert.equal(consoleTabsFor(drafts), tabs)
  assert.equal(consoleTabsFor(createDraftStore()).content('a'), '')
  assert.equal(tabs.content('a'), 'SELECT 4;')
  assert.equal(tabs.snapshot()[0].issue.conflict, false)
  tabs.update('a', { content: 'SELECT 5;' }, true)
  assert.equal(calls.length, 1)
  const retry = tabs.retry('a')
  assert.deepEqual(calls[1].body, {
    op: 'update',
    id: 'a',
    expectedRevision: 'r1',
    activeSchema: 'main',
    content: 'SELECT 5;',
  })
  calls[1].resolve({ tab: { ...first, content: 'SELECT 5;', activeSchema: 'main', revision: 'r2' } })
  await retry
  assert.equal(drafts.hasDrafts(), false)
  const closing = tabs.close('a')
  await Promise.resolve()
  assert.deepEqual(calls[2].body, { op: 'delete', id: 'a', expectedRevision: 'r2' })
  calls[2].resolve({ deletedId: 'a' })
  assert.equal(await closing, true)
  assert.equal(tabs.snapshot().length, 1)
})

test('控制台发生版本冲突后不自动重试，另存副本期间输入的修改仍在', async () => {
  const { drafts, calls, tabs } = example()
  const saving = tabs.update('a', { content: 'SELECT 6;' })
  calls[0].reject({ status: 409 })
  assert.equal(await saving, false)
  assert.equal(tabs.snapshot()[0].issue.conflict, true)
  tabs.retry('a')
  await tabs.flush()
  assert.equal(calls.length, 1)
  const copy = tabs.copy('a')
  assert.equal(calls[1].body.op, 'create')
  assert.equal(calls[1].body.content, 'SELECT 6;')
  tabs.update('a', { content: 'SELECT 7;' }, true)
  calls[1].resolve({ tab: { ...first, id: 'new', content: 'SELECT 6;' } })
  await copy
  assert.equal(tabs.content('a'), 'SELECT 7;')
  assert.equal(tabs.content('new'), 'SELECT 6;')
  assert.equal(drafts.hasDrafts(), true)
  const saveLatest = tabs.copy('a')
  calls[2].resolve({ tab: { ...first, id: 'copy', content: 'SELECT 7;' } })
  assert.equal(await saveLatest, 'copy')
  assert.equal(drafts.hasDrafts(), false)
  assert.equal(tabs.content('copy'), 'SELECT 7;')
  assert.equal(tabs.content('a'), '')
})

test('关闭标签等待保存期间又有输入时，放弃关闭并保留最后一次修改', async () => {
  const { tabs, calls, drafts } = example()
  tabs.update('a', { content: 'SELECT 7;' }, true)
  const closing = tabs.close('a')
  tabs.update('a', { content: 'SELECT 8;' }, true)
  calls[0].resolve({ tab: { ...first, content: 'SELECT 7;', revision: 'r2' } })
  await Promise.resolve()
  assert.equal(calls[1].body.op, 'update')
  calls[1].resolve({ tab: { ...first, content: 'SELECT 8;', revision: 'r3' } })
  assert.equal(await closing, false)
  assert.equal(tabs.content('a'), 'SELECT 8;')
  assert.equal(drafts.hasDrafts(), false)
  assert.equal(calls.length, 2)
})

test('恢复已保存版本仅更新选定标签，加载出错、未找到或期间继续输入时仍保留草稿', async () => {
  const { tabs, drafts, calls } = example()
  const firstKey = tabs.snapshot()[0].editorKey
  const current = { ...first, revision: 'r4', content: 'SELECT 4;' }
  const save = tabs.update(first.id, { content: 'SELECT 2;' })
  calls[0].reject({ status: 409 })
  await save
  await assert.rejects(
    tabs.restore('a', async () => {
      throw new Error('offline')
    }),
    /offline/,
  )
  await assert.rejects(
    tabs.restore('a', async () => undefined),
    /另存副本/,
  )
  await assert.rejects(
    tabs.restore('a', async () => second),
    /另存副本/,
  )
  assert.equal(tabs.content('a'), 'SELECT 2;')
  const read = Promise.withResolvers()
  const restoring = tabs.restore('a', () => read.promise)
  tabs.update('a', { content: 'SELECT 3;' }, true)
  read.resolve(current)
  assert.equal(await restoring, false)
  assert.equal(tabs.content('a'), 'SELECT 3;')
  assert.equal(tabs.snapshot()[0].editorKey, firstKey)
  assert.equal(drafts.hasDrafts(), true)
  assert.equal(await tabs.restore('a', async () => current), true)
  assert.notEqual(tabs.snapshot()[0].editorKey, firstKey)
  assert.equal(tabs.content('a'), 'SELECT 4;')
  assert.equal(tabs.content('b'), second.content)
  assert.equal(drafts.hasDrafts(), false)
  const saving = tabs.update('a', { content: 'SELECT 5;' })
  assert.equal(calls[1].body.expectedRevision, 'r4')
  calls[1].resolve({ tab: { ...current, revision: 'r5', content: 'SELECT 5;' } })
  assert.equal(await saving, true)
})

test('离开工作台只保留未保存的标签，响应缺失或没有完整保存 SQL 时不丢弃草稿', async () => {
  const { tabs, drafts, calls } = example()
  tabs.update('a', { content: 'SELECT 2;' }, true)
  const leaving = tabs.leave()
  calls[0].resolve({})
  await leaving
  assert.equal(drafts.hasDrafts(), true)
  assert.equal(tabs.content('a'), 'SELECT 2;')
  assert.deepEqual(
    tabs.snapshot().map((tab) => tab.id),
    ['a'],
  )
  tabs.load([first, second])
  const retry = tabs.retry('a')
  calls[1].resolve({ tab: first })
  assert.equal(await retry, false)
  assert.equal(tabs.content('a'), 'SELECT 2;')
  const next = tabs.retry('a')
  calls[2].resolve({ tab: { ...first, content: 'SELECT 2;', revision: 'r2' } })
  assert.equal(await next, true)
  await tabs.leave()
  assert.equal(tabs.snapshot().length, 0)
  assert.equal(drafts.hasDrafts(), false)
})
