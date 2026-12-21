import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { undoReceipt } from '../server/undo.mjs'
import { chat } from '../server/chat.mjs'
import { local, migrate, tx } from '../server/db.mjs'
import { get, list, mutate } from '../server/store.mjs'
import { decideObservation, observationState } from '../server/observations.mjs'

const clock = () => local().plus({ seconds: 1 })
const choice = ({ key, revision }, decision = 'confirm') => ({ key, revision, decision })

async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const read = (now = clock()) => tx(pool, (db) => observationState(db, now), false)
  const decide = (p, decision) => decideObservation(pool, choice(p, decision), clock())
  const change = async (row, op, changes = {}) =>
    (await tx(pool, (db) => mutate(db, { ...row, op, changes, confirm: row.id }))).record
  const dates = local().startOf('week').plus({ weeks: 2 })
  const add = async (i, title = '学英语 第' + i + '课') => {
    const date = dates.plus({ days: i - 1 }).toISODate()
    const task = await change({ kind: 'task' }, 'create', { title, remindAt: date + 'T09:00' })
    return change(task, 'update', { remindAt: date + 'T20:00' })
  }
  const ask = async (text, now = dates) => {
    let prompt
    const turn = await chat(
      pool,
      { text },
      async (input) => {
        prompt = input
        return { summary: '查询', actions: [] }
      },
      now,
    )
    assert.equal(turn.status, 'ready', turn.error)
    return prompt
  }
  const tasks = []
  for (let i = 1; i <= 3; i++) tasks.push(await add(i))
  const { pending } = await read()
  assert.equal(pending.length, 1)
  return { pool, read, decide, add, ask, tasks, change, first: pending[0], dates }
}

test('未确认不出现在记忆上下文，确认重试只写一次，工作日偏好按主题和日期取用', async (t) => {
  const { pool, first, read, ask, decide, dates } = await setup(t)
  const before = await list(pool, 'task')
  assert.deepEqual(await list(pool, 'memory'), [])
  const question = '工作日几点学英语比较好？'
  const input = await ask(question)
  assert.deepEqual(input.memories, [])
  assert.deepEqual(input.tags, [])
  assert.ok(!JSON.stringify(input).includes(first.title))
  const [a, b] = await Promise.all([decide(first), decide(first)])
  assert.deepEqual(a, b)
  const memory = await get(pool, 'memory', a.memoryId)
  assert.ok(memory.confirmedAt)
  assert.equal(memory.title, first.title)
  assert.equal(memory.scope, '工作日')
  assert.equal((await list(pool, 'memory')).length, 1)
  assert.equal((await pool.query("SELECT id FROM receipts WHERE kind='memory'")).rowCount, 1)
  assert.deepEqual(await list(pool, 'task'), before)
  assert.deepEqual((await read()).pending, [])
  assert.deepEqual((await ask(question)).memories, [memory])
  assert.deepEqual((await ask('明晚练英文，几点合适？')).memories, [memory])
  assert.deepEqual((await ask('周末几点练习英语？')).memories, [])
  assert.deepEqual((await ask('明晚学英语怎么安排？', dates.plus({ days: 4 }))).memories, [])
  assert.deepEqual((await ask('建议工作日几点学习数学？')).memories, [])
  assert.deepEqual((await ask('工作日晚上八点怎么安排运动？')).tags, [])
})

test('忽略后重启和新增同类行为都不再提示，手动恢复才允许确认', async (t) => {
  const { pool, read, decide, first, add } = await setup(t)
  await decide(first, 'ignore')
  await migrate(pool)
  await add(4)
  const { pending, ignored } = await read()
  assert.deepEqual(pending, [])
  assert.equal(ignored.length, 1)
  assert.equal(ignored[0].evidence.length, 4)
  await assert.rejects(decide(ignored[0]), { status: 409 })
  await assert.rejects(decide(first), { status: 409 })
  await decide(ignored[0], 'restore')
  const [restored] = (await read()).pending
  assert.notEqual(restored.revision, first.revision)
  assert.deepEqual(await list(pool, 'memory'), [])
  await decide(restored)
  await add(5)
  assert.deepEqual((await read()).pending, [])
})

test('取消、改名、删除和清除提醒使旧依据失效，失效或伪造的建议不能保存', async (t) => {
  const { pool, first, read, decide, tasks, change } = await setup(t)
  await assert.rejects(decideObservation(pool, { ...choice(first), title: '自填正文' }, clock()), {
    status: 400,
  })
  assert.deepEqual((await read(clock().plus({ days: 61 }))).pending, [])
  const cancelled = await change(tasks[0], 'cancel')
  assert.deepEqual((await read()).pending, [])
  await assert.rejects(decide(first), { status: 409 })
  const reopened = await change(cancelled, 'update', { status: 'active', remindAt: tasks[0].remindAt })
  assert.deepEqual((await read()).pending, [])
  const later = await change(reopened, 'update', { remindAt: tasks[0].remindAt.replace('20:00', '19:00') })
  const revised = await change(later, 'update', { remindAt: tasks[0].remindAt })
  const [newer] = (await read()).pending
  assert.equal(newer.key, first.key)
  await assert.rejects(decide(first), { status: 409 })
  const renamed = await change(revised, 'update', { title: '准备展会物料' })
  assert.deepEqual((await read()).pending, [])
  const back = await change(renamed, 'update', { title: tasks[0].title })
  const deleted = await change(back, 'delete')
  assert.deepEqual((await read()).pending, [])
  const restored = await change(deleted, 'restore')
  assert.equal((await read()).pending.length, 1)
  await change(restored, 'update', { remindAt: null })
  assert.deepEqual((await read()).pending, [])
  await assert.rejects(decide(newer), { status: 409 })
  assert.deepEqual(await list(pool, 'memory'), [])
})

test('相关偏好新增或修改后必须重新核对，不覆盖旧记忆，已有同文不重复建议', async (t) => {
  const { pool, first, read, decide, change } = await setup(t)
  const old = await change({ kind: 'memory' }, 'create', { title: '英语早上学', scope: '工作日' })
  const [related] = (await read()).pending
  assert.equal(related.related[0].id, old.id)
  await assert.rejects(decide(first), { status: 409 })
  const same = await change(old, 'update', { title: first.title })
  assert.deepEqual((await read()).pending, [])
  const updated = await change(same, 'update', { title: '早上七点练习英语' })
  await assert.rejects(decide(related), { status: 409 })
  await decide((await read()).pending[0])
  assert.deepEqual(await get(pool, 'memory', old.id), updated)
  assert.equal((await list(pool, 'memory')).length, 2)
})

test('确认依据保持原样，改写记忆后用新正文检索，删除及永久删除后不再取用', async (t) => {
  const { pool, read, decide, first, tasks, ask, change } = await setup(t)
  const { memoryId } = await decide(first)
  const original = await get(pool, 'memory', memoryId)
  const edited = await change(original, 'update', { title: '水彩写生要带画板', tags: ['水彩'], scope: '' })
  await change(tasks[0], 'update', { title: '改过的标题', remindAt: null })
  const { sources } = await read(clock().plus({ days: 80 }))
  assert.deepEqual(
    sources[memoryId].map(({ memoryId, ...e }) => e),
    first.evidence,
  )
  assert.deepEqual((await ask('英语学习安排')).memories, [])
  assert.deepEqual((await ask('水彩写生带什么？')).memories, [edited])
  const deleted = await change(edited, 'delete')
  assert.deepEqual((await ask('水彩写生带什么？')).memories, [])
  assert.equal((await read()).sources[memoryId], undefined)
  await change(deleted, 'purge')
  assert.deepEqual(await list(pool, 'memory'), [])
})

test('习惯统计覆盖两百条以外的记录、按学习日去重并排除回收站计划，标签大小写不重复计数',async t=>{
  const {pool,close}=await fixture()
  t.after(close)
  const now=local().startOf('week').plus({days:4,hours:12})
  await pool.query(`INSERT INTO tasks (title,status,tags,"completedAt")
    SELECT '测试'||n,'completed',ARRAY[CASE WHEN n%2=0 THEN 'SDK' ELSE 'sdk' END],$1::timestamptz - n*interval '1 min'
    FROM generate_series(1,221) n`,[now.toISO()])
  const plan=(await pool.query("INSERT INTO learning_plans(title) VALUES ('阅读') RETURNING id")).rows[0]
  await pool.query(`INSERT INTO learning_entries("planId",title,"studiedOn","durationMinutes")
    SELECT $1::uuid,'同日记录'||n,$2::date,10 FROM generate_series(1,130) n
    UNION ALL SELECT $1::uuid,'其他日期'||n,$2::date-n,20 FROM generate_series(1,3) n`,[plan.id,now.toISODate()])
  const read=async()=> (await observationState(pool,now)).pending
  const patterns=await read()
  const tasks=patterns.filter(p=>p.dimension==='task-cadence')
  assert.equal(tasks.length,1)
  assert.match(tasks[0].summary,/221 条/)
  const learn=patterns.find(p=>p.dimension==='learning-rhythm')
  assert.match(learn.summary,/4\/4/)
  assert.equal(new Set(learn.evidence.map(e=>e.createdAt)).size,4)
  await pool.query('UPDATE learning_plans SET "deletedAt"=now() WHERE id=$1',[plan.id])
  assert.equal((await read()).some(p=>p.dimension==='learning-rhythm'),false)
})

test('已撤回的改时不能继续成为行为建议依据',async t=>{
  const {pool,first,read}=await setup(t)
  const change=first.evidence[0]
  await tx(pool,db=>undoReceipt(db,change.id,{}))
  assert.equal((await read()).pending.some(x=>x.key===first.key),false)
})
