import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { local, migrate, one, tx } from '../server/db.mjs'
import { get, list, mutate, validate } from '../server/store.mjs'
import { undoReceipt } from '../server/undo.mjs'
import { chat, decide } from '../server/chat.mjs'
import { saveApprovalSettings } from '../server/approval-settings.mjs'
import { exportReadable } from '../server/readable-export.mjs'
import { manageModule } from '../server/modules.mjs'
import { handleMcpRequest } from '../server/mcp-core.mjs'
import { taskStatus, delayDays } from '../shared/task-status.mjs'

async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const write = (op, changes, record) =>
    tx(pool, (db) => mutate(db, { kind: 'task', op, changes, id: record?.id, version: record?.version }))
  return { pool, write }
}

test('旧待办只在迁移时推断实际进度，按完成回执恢复延误天数，旧回执可撤回', async (t) => {
  const { pool, write } = await setup(t)
  const { record: task } = await write('create', { title: '已完成的旧待办', dueDate: '2024-02-28' })
  const done = await write('complete', {}, task)
  const changed = await write('update', { dueDate: null }, done.record)
  await pool.query(
    `UPDATE receipts SET before=before-'inProgress'-'delayAtCompletion', after=after-'inProgress'-'delayAtCompletion'`,
  )
  await pool.query(`
    ALTER TABLE tasks DROP COLUMN "inProgress", DROP COLUMN "delayAtCompletion";
    INSERT INTO tasks(title,"planDate") VALUES ('有子步骤','2024-01-01'),('专注','2024-01-01'),('只有计划','2024-01-01');
    INSERT INTO task_subtasks("taskId", title, done) SELECT id,'第一步',true FROM tasks WHERE title='有子步骤';
    INSERT INTO focus_sessions(mode,status,"taskId","elapsedSeconds") SELECT 'stopwatch','completed',id,20 FROM tasks WHERE title='专注';
  `)
  await migrate(pool)
  const tasks = await list(pool, 'task')
  assert.deepEqual(
    tasks
      .filter((x) => x.inProgress)
      .map((x) => x.title)
      .sort(),
    ['专注', '有子步骤'],
  )
  const completed = tasks.find((x) => x.id === task.id)
  assert.equal(completed.delayAtCompletion, done.record.delayAtCompletion)
  assert.ok(completed.delayAtCompletion > 0)
  const undone = await tx(pool, (db) => undoReceipt(db, changed.receipt.id))
  assert.equal(undone.record.delayAtCompletion, done.record.delayAtCompletion)
  const nowIdle = await write(
    'update',
    { inProgress: false },
    tasks.find((x) => x.title === '专注'),
  )
  await migrate(pool)
  assert.equal((await get(pool, 'task', nowIdle.record.id)).inProgress, false)
})

test('待办保留原进度，计划与截止变化即时生效，完成时的延误天数不受后续编辑影响，可取消、恢复和撤回', async (t) => {
  const { pool, write } = await setup(t)
  const today = local().toISODate()
  const late = local().minus({ days: 3 }).toISODate()
  const { record: task } = await write('create', { title: '写报告', planDate: late })
  assert.equal(task.inProgress, false)
  assert.equal(taskStatus(task, today), 'delayed')
  assert.equal(taskStatus(task), 'notStarted')
  assert.throws(() => validate('task', { inProgress: 'true' }, task))
  assert.throws(() => validate('task', { status: 'delayed' }, task))
  assert.throws(() => validate('task', { delayAtCompletion: 1 }, task))
  const started = await write('update', { inProgress: true }, task)
  assert.equal(taskStatus(started.record, today), 'delayed')
  assert.equal(taskStatus(started.record), 'inProgress')
  const reset = await tx(pool, (db) => undoReceipt(db, started.receipt.id))
  assert.equal(reset.record.inProgress, false)
  const behind = await write('update', { inProgress: true, dueDate: late }, reset.record)
  assert.equal(taskStatus(behind.record, today), 'delayed')
  const movedDeadline = await write('update', { dueDate: today }, behind.record)
  assert.equal(taskStatus(movedDeadline.record, today), 'delayed')
  const onTime = await write('update', { planDate: today }, movedDeadline.record)
  assert.equal(taskStatus(onTime.record, today), 'inProgress')
  const done = await write('update', { status: 'completed', dueDate: late }, onTime.record)
  assert.equal(done.record.delayAtCompletion, 3)
  const moved = await write('update', { dueDate: null }, done.record)
  assert.equal(delayDays(moved.record, '2099-01-01'), 3)
  assert.match((await exportReadable(pool, 'markdown')).body, /已完成 · 延误 3 天/)
  assert.match((await exportReadable(pool, 'tasks-csv')).body, /已完成/)
  const cancelled = await write('cancel', {}, moved.record)
  assert.equal(cancelled.record.delayAtCompletion, null)
  assert.equal(cancelled.record.completedAt, null)
  const restored = await tx(pool, (db) => undoReceipt(db, cancelled.receipt.id))
  assert.equal(restored.record.delayAtCompletion, 3)
  const open = await write('update', { status: 'active' }, restored.record)
  assert.equal(taskStatus(open.record, today), 'inProgress')
  assert.equal(open.record.delayAtCompletion, null)
  const second = await write('complete', {}, open.record)
  assert.equal(second.record.delayAtCompletion, 0)
})

test('升级一次性补上已结算的专注进度，跳过已关闭、已删除、手动重置与无有效时长的待办', async (t) => {
  const { pool, write } = await setup(t)
  const planDate = local().minus({ days: 1 }).toISODate()
  const records = {}
  for (const title of ['学习', '手动重置', '已完成', '已取消', '回收站', '放弃', '无时长']) {
    const { record } = await write('create', { title, planDate })
    records[title] = record
    await pool.query(
      `INSERT INTO focus_sessions(mode,status,"taskId","elapsedSeconds","startedAt","endedAt")
       VALUES ('pomodoro',$1,$2,$3,now()-interval '25 minutes',now())`,
      [title === '放弃' ? 'abandoned' : 'completed', record.id, title === '无时长' ? 0 : 1500],
    )
  }
  const started = await write('update', { inProgress: true }, records.手动重置)
  await write('update', { inProgress: false }, started.record)
  await write('cancel', {}, records.已取消)
  await write('complete', {}, records.已完成)
  await write('delete', {}, records.回收站)
  await pool.query('DELETE FROM task_progress_migrations')
  await migrate(pool)
  const { rows } = await pool.query('SELECT * FROM tasks WHERE "inProgress"')
  assert.deepEqual(rows.map((r) => r.title), ['学习'])
  assert.equal(rows[0].version, records.学习.version + 1)
  assert.equal(taskStatus(rows[0], local().toISODate()), 'delayed')
  assert.equal(delayDays(rows[0], local().toISODate()), 1)
  await write('update', { inProgress: false }, rows[0])
  await migrate(pool)
  assert.equal((await get(pool, 'task', rows[0].id)).inProgress, false)
})

test('仅设计划日也保留完成时延误，后补截止日、撤回和旧库恢复都不重算已存天数', async (t) => {
  const { pool, write } = await setup(t)
  const planDate = local().minus({ days: 2 }).toISODate()
  const { record } = await write('create', { title: '阅读', planDate })
  const done = await write('complete', {}, record)
  assert.equal(done.record.delayAtCompletion, 2)
  const edited = await write('update', { planDate: null, dueDate: local().toISODate() }, done.record)
  assert.equal(edited.record.delayAtCompletion, 2)
  await pool.query('UPDATE tasks SET "delayAtCompletion"=NULL WHERE id=$1', [record.id])
  await migrate(pool)
  assert.equal((await get(pool, 'task', record.id)).delayAtCompletion, 2)
  const undone = await tx(pool, (db) => undoReceipt(db, edited.receipt.id))
  assert.equal(undone.record.delayAtCompletion, 2)
})

test('重复待办下一期不继承本期进度、延误记录和人脉，已删除人脉不参与来源筛选', async (t) => {
  const { pool, write } = await setup(t)
  const date = local().minus({ days: 2 }).toISODate()
  const { record: task } = await write('create', {
    title: '每日汇报',
    planDate: date,
    dueDate: date,
    repeatRule: 'after:1',
    inProgress: true,
  })
  const person = await one(pool, `INSERT INTO people(title) VALUES ('小明') RETURNING id`)
  await pool.query('INSERT INTO task_people("taskId","personId") VALUES ($1,$2)', [task.id, person.id])
  assert.equal((await get(pool, 'task', task.id)).personCount, 1)
  await pool.query('UPDATE people SET "deletedAt"=now() WHERE id=$1', [person.id])
  const done = await write('complete', {}, task)
  assert.equal(done.record.personCount, 0)
  const next = (await list(pool, 'task')).find((r) => r.seriesIndex === 2)
  assert.equal(next.inProgress, false)
  assert.equal(next.delayAtCompletion, null)
  assert.equal(next.personCount, 0)
  assert.equal(taskStatus(next, local().toISODate()), 'notStarted')
})

test('AI 仅可按用户明确意图提议更新待办进度，默认审批，批准后生效', async (t) => {
  const { pool, write } = await setup(t)
  const { record: task } = await write('create', { title: '写报告' })
  const send = (text, inProgress) =>
    chat(pool, { text }, async () => ({
      summary: '调整进度',
      actions: [
        {
          kind: 'task',
          op: 'update',
          targetId: task.id,
          evidence: text,
          changes: { inProgress },
          dependsOn: null,
        },
      ],
    }))
  for (const text of ['不要把写报告设为进行中', '把写报告标记为未开始', '把写报告的优先级调高']) {
    assert.equal((await send(text, true)).status, 'failed', text)
  }
  for (const [text, progress] of [
    ['把写报告设为进行中', true],
    ['将写报告重置为未开始', false],
  ]) {
    const turn = await send(text, progress)
    assert.equal(turn.status, 'ready', turn.error)
    const proposal = await one(pool, 'SELECT * FROM proposals WHERE "conversationId"=$1', [turn.id])
    assert.equal(proposal.status, 'pending')
    assert.equal((await get(pool, 'task', task.id)).inProgress, !progress)
    const approved = await decide(pool, { id: proposal.id, decision: 'approve' })
    assert.equal(approved.status, 'executed', approved.error)
    assert.equal((await get(pool, 'task', task.id)).inProgress, progress)
  }
  await saveApprovalSettings(pool, { revision: null, enabled: ['task.update'] })
  const auto = await send('将写报告标记为进行中', true)
  assert.equal(auto.status, 'ready', auto.error)
  const proposal = await one(pool, 'SELECT * FROM proposals WHERE "conversationId"=$1', [auto.id])
  assert.equal(proposal.status, 'executed')
  assert.equal((await get(pool, 'task', task.id)).inProgress, true)
})

test('MCP 保留 active 兼容查询，并可按五种状态筛选和提议更新进度', async (t) => {
  const { pool, write } = await setup(t)
  await manageModule(pool, { op: 'install', moduleId: 'mcp' })
  const call = async (name, args) => {
    const reply = await handleMcpRequest(
      pool,
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
      { transport: 'stdio' },
    )
    assert.equal(reply.result?.isError, false, JSON.stringify(reply.error || reply.result?.content))
    return reply.result.structuredContent
  }
  const { record: task } = await write('create', { title: '测试查询' })
  await write('create', { title: '测试超时', dueDate: '2020-01-01' })
  assert.equal((await call('soulstack_list_tasks', { status: 'active' })).count, 2)
  assert.equal((await call('soulstack_list_tasks', { status: 'notStarted' })).count, 1)
  assert.equal((await call('soulstack_list_tasks', { status: 'delayed' })).tasks[0].taskStatusLabel, '已延误')
  const proposed = await call('soulstack_update_task', { taskId: task.id, inProgress: true })
  assert.equal(proposed.mode, 'proposal')
  await decide(pool, { id: proposed.proposalId, decision: 'approve' })
  assert.equal((await call('soulstack_list_tasks', { status: 'inProgress' })).tasks[0].id, task.id)
})
