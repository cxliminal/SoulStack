import assert from 'node:assert/strict'
import test from 'node:test'
import { chatTarget, mergeChatResponse } from '../client/chat-state.mjs'
import { deriveTitle } from '../shared/thread-title.mjs'

const previous = { id: 'a', title: '旧会话' }
const created = { id: 'b', title: '这周的读书计划' }
const data = {
  threads: [previous],
  conversations: [{ id: 'one', threadId: 'a' }],
  proposals: [{ id: 'approval', conversationId: 'one' }],
}
const outgoing = new Map([['b', { thread: created }]])

test('新会话先于全量状态返回时，路由选中真实编号，草稿和审批链接互不串线', () => {
  const chat = chatTarget(data, 'b', outgoing)
  assert.equal(chat.activeThread.id, 'b')
  assert.deepEqual(
    chat.threads.map((t) => t.id),
    ['b', 'a'],
  )
  assert.equal(chatTarget(data, 'a', outgoing).activeThread.id, 'a')
  assert.equal(chatTarget(data, 'approval', outgoing).activeThread.id, 'a')
  assert.equal(chatTarget(data, 'compose', outgoing).activeThread, null)
  assert.equal(chatTarget(data, 'pending', outgoing).activeThread, null)
  assert.equal(data.threads.length, 1)
})

test('旧版今天中转地址显示最近会话，服务器已同步的会话不重复插入', () => {
  const loaded = { ...data, threads: [{ ...created, title: '改名后的会话' }, previous] }
  const chat = chatTarget(loaded, 'new', outgoing)
  assert.equal(chat.activeThread.title, '改名后的会话')
  assert.equal(chat.threads.length, 2)
  assert.equal(chatTarget(loaded, 'b', outgoing).activeThread.title, '改名后的会话')
})

test('回复已收到但全量状态读取失败时恢复原文、回复和附件，同一轮只出现一次', () => {
  const turn = { id: 'two', threadId: 'b', text: created.title, status: 'ready', summary: '已收到' }
  const files = [{ path: '附件.txt' }]
  const merged = mergeChatResponse(data, created, turn, files)
  assert.deepEqual(merged.conversations.at(-1), { ...turn, attachments: files })
  assert.equal(merged.threads[0].turnCount, 1)
  const attachments = [{ ...files[0], id: 'server-id', mode: 'text' }]
  const generating = {
    ...merged,
    conversations: [data.conversations[0], { ...turn, status: 'generating', attachments }],
  }
  const result = mergeChatResponse(generating, created, turn, files)
  assert.equal(result.threads.length, 2)
  assert.equal(result.conversations.length, 2)
  assert.deepEqual(result.conversations.at(-1), { ...turn, attachments })
  assert.equal(data.conversations.length, 1)
  assert.equal(generating.conversations.at(-1).status, 'generating')
})

test('今天与对话页使用相同的首句标题规则，保留纯附件标题', () => {
  assert.equal(deriveTitle('  今天\n  去散步  '), '今天 去散步')
  assert.equal(deriveTitle('', true), '附件对话')
  assert.equal(deriveTitle('长'.repeat(29)), '长'.repeat(28) + '…')
})
