import assert from 'node:assert/strict'
import test from 'node:test'
import { conversationList } from '../server/attachments.mjs'
import { one, tx } from '../server/db.mjs'
import {
  archivedThreadList,
  createThread,
  getThread,
  manageThread,
  recordThreadTurn,
  threadList,
} from '../server/threads.mjs'
import { fixture } from './fixture.mjs'

async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const change = (id, op, params) => tx(pool, (db) => manageThread(db, id, { op, ...params }))
  return { pool, change }
}

test('显式归档保留空对话，旧删除记录既不展示也不允许恢复', async (t) => {
  const { pool, change } = await setup(t)
  const empty = await createThread(pool)
  const deleted = await createThread(pool, { title: '已删除' })
  await pool.query(`INSERT INTO conversations ("threadId",text,status) VALUES ($1,'旧记录','ready')`, [
    deleted.id,
  ])
  await change(deleted.id, 'delete')
  await change(empty.id, 'archive')
  assert.deepEqual(await threadList(pool), [])
  const [item, ...others] = await archivedThreadList(pool)
  assert.equal(item.id, empty.id)
  assert.equal(item.turnCount, 0)
  assert.equal(item.lastActivityAt, empty.createdAt)
  assert.deepEqual(others, [])
  await assert.rejects(change(deleted.id, 'restore'), { status: 404 })
  await assert.rejects(change(empty.id, 'rename', { title: '已失效' }), { status: 404 })
  await change(empty.id, 'restore')
  await assert.rejects(change(empty.id, 'restore'), { status: 404 })
  assert.deepEqual(await archivedThreadList(pool), [])
  const [active] = await threadList(pool)
  assert.equal(active.id, empty.id)
  assert.equal(active.running, false)
  assert.equal(active.lastStatus, null)
})

test('重命名不影响消息时间，归档与恢复保留项目、分区、会话、置顶、权限和附件', async (t) => {
  const { pool, change } = await setup(t)
  const project = await one(pool, `INSERT INTO projects (title) VALUES ('课程') RETURNING id`)
  const section = await one(pool, `INSERT INTO chat_sections (title) VALUES ('备课') RETURNING id`)
  const thread = await createThread(pool, {
    title: '课程备课',
    projectId: project.id,
    sectionId: section.id,
    agentMode: 'work',
    workspaceDirIds: [],
  })
  await pool.query('UPDATE chat_threads SET "pinnedAt"=now(), "sidebarRank"=3 WHERE id=$1', [thread.id])
  const turn = await one(
    pool,
    `INSERT INTO conversations ("threadId",text,summary,status)
     VALUES ($1,'课程资料','摘要','ready') RETURNING id,"createdAt"`,
    [thread.id],
  )
  await pool.query(
    `WITH file AS (INSERT INTO attachments (path,content) VALUES ('课件.txt','2026') RETURNING id)
     INSERT INTO conversation_attachments ("conversationId","attachmentId",ordinal) SELECT $1,id,0 FROM file`,
    [turn.id],
  )
  await recordThreadTurn(pool, thread.id, { provider: 'codex', sessionId: 'private-session' })
  const prior = await change(thread.id, 'rename', { title: '新课备课' })
  const [active] = await threadList(pool)
  assert.equal(active.lastActivityAt, turn.createdAt)
  assert.equal(active.lastTurnId, turn.id)
  assert.equal(active.lastText, '课程资料')
  assert.equal(active.lastSummary, '摘要')
  assert.equal(active.lastStatus, 'ready')
  assert.equal(active.scheduled, false)
  const turns = await conversationList(pool)
  assert.equal(turns[0].attachments.length, 1)
  await change(thread.id, 'archive')
  assert.equal(await getThread(pool, thread.id), undefined)
  assert.deepEqual(await conversationList(pool), [])
  const [archived] = await archivedThreadList(pool)
  assert.equal(archived.turnCount, 1)
  assert.equal(archived.projectId, project.id)
  assert.equal(archived.sectionId, section.id)
  assert.equal(archived.pinnedAt, prior.pinnedAt)
  assert.equal(archived.lastActivityAt, turn.createdAt)
  for (const field of [
    'lastText',
    'lastSummary',
    'cliSessionId',
    'cliSessions',
    'workspaceDirIds',
    'agentEpoch',
  ])
    assert.ok(!(field in archived))
  assert.deepEqual(await change(thread.id, 'restore'), prior)
  assert.deepEqual(await conversationList(pool), turns)
})

test('原生会话、任何一轮生成中、待批和等待中的提案都会阻止归档', async (t) => {
  const { pool, change } = await setup(t)
  const thread = await createThread(pool)
  const blocked = (message) => assert.rejects(change(thread.id, 'archive'), { status: 409, message })
  await pool.query('UPDATE chat_threads SET "nativeActive"=true WHERE id=$1', [thread.id])
  assert.equal((await threadList(pool))[0].running, true)
  await blocked(/原生/)
  await pool.query('UPDATE chat_threads SET "nativeActive"=false WHERE id=$1', [thread.id])
  const first = await one(
    pool,
    `INSERT INTO conversations ("threadId",text,"createdAt") VALUES ($1,'仍在处理',now()-interval '1 second') RETURNING id`,
    [thread.id],
  )
  await pool.query(`INSERT INTO conversations ("threadId",text,status) VALUES ($1,'新消息','failed')`, [
    thread.id,
  ])
  const [active] = await threadList(pool)
  assert.equal(active.running, true)
  assert.equal(active.lastStatus, 'failed')
  await blocked(/生成/)
  await pool.query(`UPDATE conversations SET status='ready' WHERE id=$1`, [first.id])
  await pool.query(
    `INSERT INTO proposals (id,"conversationId",kind,op,changes,evidence,guards,ordinal)
    VALUES (gen_random_uuid(),$1,'task','create','{}','仍在处理','{}',0)`,
    [first.id],
  )
  await blocked(/待审批/)
  await pool.query(`UPDATE proposals SET status='waiting' WHERE "conversationId"=$1`, [first.id])
  assert.equal((await threadList(pool))[0].pendingCount, 1)
  await blocked(/待审批/)
  await pool.query(`UPDATE proposals SET status='rejected' WHERE "conversationId"=$1`, [first.id])
  await change(thread.id, 'archive')
})

test('定时任务绑定在暂停期间仍受保护，历史运行可筛选且不重复列出对话', async (t) => {
  const { pool, change } = await setup(t)
  const thread = await createThread(pool)
  const rule = await one(
    pool,
    `INSERT INTO automations (name,prompt,kind,rrule,"targetThreadId")
     VALUES ('巡检','巡检运行','heartbeat','RRULE:FREQ=DAILY',$1) RETURNING id`,
    [thread.id],
  )
  assert.equal((await threadList(pool))[0].scheduled, true)
  await assert.rejects(change(thread.id, 'archive'), { status: 409, message: /巡检/ })
  await pool.query(`UPDATE automations SET status='paused' WHERE id=$1`, [rule.id])
  await assert.rejects(change(thread.id, 'archive'), { status: 409, message: /巡检/ })
  await pool.query(
    `INSERT INTO automation_runs ("automationId","threadId",status)
     VALUES ($1,$2,'completed'),($1,$2,'completed')`,
    [rule.id, thread.id],
  )
  assert.equal((await threadList(pool)).length, 1)
  await pool.query('UPDATE automations SET "targetThreadId"=NULL WHERE id=$1', [rule.id])
  assert.equal((await threadList(pool))[0].scheduled, true)
  await pool.query('UPDATE automations SET "deletedAt"=now() WHERE id=$1', [rule.id])
  assert.equal((await threadList(pool))[0].scheduled, false)
  await change(thread.id, 'archive')
})
