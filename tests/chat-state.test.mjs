import assert from 'node:assert/strict'
import test from 'node:test'
import { chatTarget, mergeChatResponse } from '../client/chat-state.mjs'
import { indexProposals } from '../client/proposal-index.mjs'
import { targetChanged } from '../client/proposal-guards.mjs'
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

test('对话索引保持原顺序和跨轮依赖，待审批只含等待或待决项，刷新不残留旧卡片', () => {
  const rows = [
    { id: 'project', conversationId: 'a', status: 'pending' },
    { id: 'old', conversationId: 'b', status: 'executed', dependsOn: 'project' },
    { id: 'task', conversationId: 'b', status: 'waiting', dependsOn: 'project' },
    { id: 'late', conversationId: 'a', status: 'failed', dependsOn: 'project' },
    { id: 'other', conversationId: 'a', status: 'waiting', dependsOn: 'project' },
    { id: 'end', conversationId: 'closed', status: 'rejected' },
  ]
  const first = indexProposals(rows)
  assert.equal(first.byId.get('task'), rows[2])
  assert.deepEqual(first.byTurn.get('a'), [rows[0], rows[3], rows[4]])
  assert.deepEqual(first.pendingByTurn.get('a'), [rows[0], rows[4]])
  assert.equal(first.pendingByTurn.has('closed'), false)
  assert.deepEqual(first.waitingByParent.get('project'), [rows[2], rows[4]])
  const next = indexProposals(rows.map((item) => ({ ...item, status: 'executed' })))
  assert.equal(next.pendingByTurn.size, 0)
  assert.equal(next.waitingByParent.size, 0)
  assert.equal(first.byId.get('task').status, 'waiting')
})

test('关系预览按上游回执核对联系人版本，未执行、已改名和已删除的联系人分别处理', () => {
  const person = { id: 'person', version: 1 }
  const lookup = (id) => (id === person.id ? person : null)
  const link = {
    kind: 'relation',
    changes: { title: '合作伙伴' },
    guards: { people: [{ proposalId: 'create-person' }] },
  }
  const proposal = { id: 'create-person', conversationId: 'a', status: 'pending' }
  const pending = indexProposals([proposal])
  const saved = indexProposals([{ ...proposal, status: 'executed', receipt: { targetId: person.id } }])
  assert.ok(!targetChanged(link, lookup, {}, pending))
  assert.ok(!targetChanged(link, lookup, {}, saved))
  assert.ok(targetChanged(link, () => ({ ...person, version: 2 }), {}, saved))
  assert.ok(targetChanged(link, () => ({ ...person, deletedAt: '2026-01-05' }), {}, saved))
  assert.ok(targetChanged(link, () => null, {}, saved))
})
