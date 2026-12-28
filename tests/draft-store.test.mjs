import assert from 'node:assert/strict'
import test from 'node:test'
import { createDraftStore } from '../client/draft-store.mjs'

test('草稿随对话独立保存，切换后能恢复，清空最后一条才解除关闭保护', () => {
  const drafts = createDraftStore()
  const otherTab = createDraftStore()
  assert.equal(drafts.hasDrafts(), false)
  drafts.set('a', '初稿')
  drafts.set('b', '另一个主题')
  drafts.set('a', (text) => text + '，待补充')
  assert.equal(drafts.read('a'), '初稿，待补充')
  assert.equal(otherTab.read('a'), '')
  drafts.set('a', '')
  assert.equal(drafts.hasDrafts(), true)
  assert.equal(drafts.read('b'), '另一个主题')
  drafts.set('b', '')
  assert.equal(drafts.hasDrafts(), false)
})

test('新对话创建时只通知一次，迁移过程中不会短暂丢失草稿或触发多余更新', () => {
  const drafts = createDraftStore()
  drafts.set('compose', '📆 计划')
  const observed = []
  const unsubscribe = drafts.subscribe(() =>
    observed.push([drafts.read('compose'), drafts.read('thread'), drafts.hasDrafts()]),
  )
  drafts.move('compose', 'thread')
  drafts.move('compose', 'thread')
  drafts.move('thread', 'thread')
  drafts.set('thread', (text) => text)
  unsubscribe()
  drafts.set('thread', '')
  assert.deepEqual(observed, [['', '📆 计划', true]])
})

test('迟到的成功回执和失败重试都保留刚输入的下一条消息', () => {
  const drafts = createDraftStore()
  const sent = '已发送'
  const clear = (text) => (text === sent ? '' : text)
  const retry = (text) => text || sent
  drafts.set('a', sent)
  drafts.set('a', clear)
  assert.equal(drafts.hasDrafts(), false)
  drafts.set('a', retry)
  assert.equal(drafts.read('a'), sent)
  drafts.set('a', '新内容')
  drafts.set('a', clear)
  drafts.set('a', retry)
  assert.equal(drafts.read('a'), '新内容')
})

test('保存草稿时防止重复提交，允许跨日期操作和继续输入', async () => {
  const drafts = createDraftStore()
  const pending = Promise.withResolvers()
  const submitted = []
  const save = (text) => {
    submitted.push(text)
    return pending.promise
  }
  drafts.set('今天', '买菜')
  const first = drafts.save('今天', save)
  assert.equal(drafts.isSaving('今天'), true)
  await drafts.save('今天', save)
  drafts.set('明天', '散步')
  await drafts.save('明天', (text) => submitted.push(text))
  assert.equal(drafts.read('明天'), '')
  drafts.set('今天', '洗衣')
  pending.resolve()
  await first
  assert.deepEqual(submitted, ['买菜', '散步'])
  assert.equal(drafts.read('今天'), '洗衣')
  assert.equal(drafts.isSaving('今天'), false)
})

test('请求失败保留原稿并解锁，退到其他页面后仍能正确收尾', async () => {
  const drafts = createDraftStore()
  drafts.set('速记', '保留原文')
  await assert.rejects(
    drafts.save('速记', async () => {
      throw new Error('断网')
    }),
    /断网/,
  )
  assert.equal(drafts.isSaving('速记'), false)
  assert.equal(drafts.read('速记'), '保留原文')
  await drafts.save('速记', async () => {})
  assert.equal(drafts.hasDrafts(), false)
})

test('待办、速记和新对话只清除提交的版本，清空后重写的同文草稿要保留', async () => {
  const drafts = createDraftStore()
  drafts.set('compose', '确认灯光')
  const sent = drafts.snapshot('compose')
  drafts.set('compose', '')
  drafts.set('compose', sent.text)
  drafts.clearSubmitted('compose', sent)
  assert.equal(drafts.read('compose'), sent.text)
  assert.notEqual(drafts.snapshot('compose'), sent)
  const completion = Promise.withResolvers()
  const saving = drafts.save('compose', () => completion.promise)
  drafts.set('compose', '')
  assert.ok(drafts.isSaving('compose'))
  drafts.set('compose', sent.text)
  completion.resolve()
  await saving
  assert.deepEqual(drafts.snapshot('compose'), { text: sent.text, saving: false })
  drafts.clearSubmitted('compose', drafts.snapshot('compose'))
  assert.equal(drafts.hasDrafts(), false)
})

test('更新只唤醒当前输入框，迁移草稿不会把保存锁带到新位置', async () => {
  const drafts = createDraftStore()
  const changed = []
  const stop = drafts.subscribe(() => changed.push('今天'), '今天')
  drafts.subscribe(() => changed.push('明天'), '明天')
  drafts.set('今天', '核对合同')
  const pending = Promise.withResolvers()
  const save = drafts.save('今天', () => pending.promise)
  assert.deepEqual(changed, ['今天', '今天'])
  drafts.move('今天', '明天')
  assert.deepEqual(changed.slice(2), ['今天', '明天'])
  assert.ok(drafts.isSaving('今天'))
  assert.equal(drafts.isSaving('明天'), false)
  stop()
  pending.resolve()
  await save
  assert.equal(changed.length, 4)
  assert.equal(drafts.read('明天'), '核对合同')
  assert.equal(drafts.isSaving('今天'), false)
})

test('未确认的消息自动回填空输入框，同一对话中已有的新草稿与历史原文彼此独立', async () => {
  const drafts = createDraftStore()
  drafts.recover('a', '第一次')
  assert.deepEqual(drafts.snapshot('a'), { text: '第一次', saving: false })
  drafts.set('a', '新内容')
  drafts.recover('a', '第一次')
  drafts.recover('a', '第二次')
  drafts.recover('a', '第一次')
  drafts.recover('a', '新内容')
  drafts.recover('a', '')
  assert.equal(drafts.read('a'), '新内容')
  assert.deepEqual(drafts.snapshot('a').unconfirmed, ['第二次', '第一次'])
  assert.equal(drafts.snapshot('b').unconfirmed, undefined)
  assert.equal(drafts.restore('a', '第一次'), false)
  await drafts.save('a', async () => {})
  assert.equal(drafts.read('a'), '')
  assert.equal(drafts.hasDrafts(), true)
  assert.equal(drafts.restore('a', '第一次'), true)
  assert.equal(drafts.read('a'), '第一次')
  drafts.clearSubmitted('a', drafts.snapshot('a'))
  assert.deepEqual(drafts.snapshot('a').unconfirmed, ['第二次'])
  assert.equal(drafts.restore('a', '第一次'), false)
  drafts.dismiss('a', '第二次')
  assert.equal(drafts.hasDrafts(), false)
})

test('待核对文字不跟随其他草稿迁移，删除对话时连同当前草稿一起移除', () => {
  const drafts = createDraftStore()
  drafts.set('a', '下一条')
  drafts.recover('a', '未确认')
  drafts.move('a', 'b')
  assert.deepEqual(drafts.snapshot('b'), { text: '下一条', saving: false })
  assert.deepEqual(drafts.snapshot('a').unconfirmed, ['未确认'])
  drafts.set('a', '又写了一条')
  drafts.forget('a')
  assert.equal(drafts.read('a'), '')
  assert.equal(drafts.snapshot('a').unconfirmed, undefined)
  assert.equal(drafts.read('b'), '下一条')
  drafts.set('b', '')
  assert.equal(drafts.hasDrafts(), false)
})
