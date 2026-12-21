import test from 'node:test'
import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import { chat, decide } from '../server/chat.mjs'
import { resolveTime } from '../server/context.mjs'
import { one, tx, local, zone } from '../server/db.mjs'
import { list, get, mutate } from '../server/store.mjs'
import { tick } from '../server/worker.mjs'
import { fixture } from './fixture.mjs'

// Tomorrow's noon keeps the fixture's "tonight" in the future even during evening runs.
const now = local().plus({ days: 1 }).startOf('day').plus({ hours: 12 })
const at = (hour) => now.toISODate() + 'T' + hour + ':00'
const model =
  (actions) =>
  async ({ text }) => ({
    summary: '请确认操作',
    actions: actions.map((action) => ({
      evidence: text,
      dependsOn: null,
      targetId: null,
      changes: {},
      ...action,
    })),
  })

async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const manual = async (target, op, changes = {}, confirm) =>
    (await tx(pool, (db) => mutate(db, { ...target, op, changes, confirm }))).record
  const project = (title, goal = '') => manual({ kind: 'project' }, 'create', { title, goal })
  const propose = async (text, actions, focusId) => {
    const turn = await chat(pool, { text, focusId }, model(actions), now)
    assert.equal(turn.status, 'ready', turn.error)
    const { rows } = await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1 ORDER BY ordinal', [
      turn.id,
    ])
    assert.equal(rows.length, actions.length)
    return rows
  }
  const approve = ({ id }, choice) => decide(pool, { id, choice, decision: 'approve' })
  const reject = ({ id }) => decide(pool, { id, decision: 'reject' })
  const read = ({ id }) => one(pool, 'SELECT * FROM proposals WHERE id=$1', [id])
  return { pool, manual, project, propose, approve, reject, read }
}

const meal = { kind: 'task', op: 'create', changes: { title: '去吃麦当劳', remindAt: at(19) } }
test('只按原话确定时间，审批前不写入，并发双击和重试返回同一回执，改期作废旧计划', async (t) => {
  const { pool, propose, approve } = await setup(t)
  const [p] = await propose('今晚八点提醒我去吃麦当劳', [meal])
  assert.equal(p.status, 'pending')
  assert.equal(p.changes.remindAt, at(20))
  assert.equal((await list(pool, 'task')).length, 0)
  assert.equal((await pool.query('SELECT * FROM reminders')).rowCount, 0)
  const [first, second] = await Promise.all([approve(p), approve(p)])
  assert.equal(first.status, 'executed', first.error)
  assert.deepEqual(first.receipt, second.receipt)
  assert.deepEqual(first.receipt, (await approve(p)).receipt)
  for (const table of ['tasks', 'reminders', 'approvals', 'receipts'])
    assert.equal((await pool.query('SELECT * FROM ' + table)).rowCount, 1, table)
  const task = await get(pool, 'task', first.receipt.targetId)
  assert.equal(task.reminder.zone, zone)
  assert.equal(task.remindAt, at(20))
  assert.equal(task.planDate, null)
  assert.equal(task.dueDate, null)
  const [later] = await propose('吃麦当劳的提醒改到今晚九点', [
    { kind: 'task', op: 'update', targetId: task.id, changes: { remindAt: at(21) } },
  ])
  assert.equal((await approve(later)).status, 'executed')
  assert.equal(
    (await one(pool, 'SELECT status FROM reminders WHERE id=$1', [task.reminder.id])).status,
    'void',
  )
  const sent = []
  for (const hour of [20, 21]) {
    await tick(pool, async (m) => sent.push(m), now.set({ hour }).toJSDate())
    assert.equal(sent.length, hour - 20)
  }
  assert.match(sent[0].body, /21:00/)
})

test('同名同时间按服务端解析结果提示复用，另建须明确选择，其他时间独立审批', async (t) => {
  const { pool, manual, propose, approve, reject } = await setup(t)
  const original = await manual({ kind: 'task' }, 'create', { title: '吃麦当劳', remindAt: at(20) })
  const duplicate = async () => (await propose('今晚八点提醒我去吃麦当劳', [meal]))[0]
  const copy = await duplicate()
  assert.deepEqual(
    copy.guards.duplicates.map((d) => d.id),
    [original.id],
  )
  await assert.rejects(approve(copy), /另建/)
  await reject(copy)
  assert.equal((await list(pool, 'task')).length, 1)
  const [different] = await propose('今晚九点提醒我去吃麦当劳', [meal])
  assert.deepEqual(different.guards.duplicates, [])
  assert.equal((await approve(different)).status, 'executed')
  const next = await duplicate()
  assert.equal((await approve(next, 'another')).status, 'executed')
  assert.equal((await list(pool, 'task')).length, 3)
})

test('两轮不同请求在审批后才出现重复时，后一次须重新核对', async (t) => {
  const { pool, propose, approve } = await setup(t)
  const [a] = await propose('今晚八点提醒我去吃麦当劳', [meal])
  const [b] = await propose('提醒我今晚八点去吃麦当劳', [meal])
  const decisions = await Promise.all([approve(a), approve(b)])
  assert.deepEqual(decisions.map((d) => d.status).sort(), ['executed', 'failed'])
  assert.match(decisions.find((d) => d.status === 'failed').error, /同名同时间/)
  assert.equal((await list(pool, 'task')).length, 1)
})

test('跨年按上海时区解析，过时、缺日期、上午下午不明、午夜歧义均先追问', () => {
  const eve = DateTime.fromISO('2030-12-31T23:30', { zone })
  assert.equal(resolveTime('明天凌晨零点一刻提醒我', eve), '2031-01-01T00:15')
  assert.equal(resolveTime('后天晚上八点半提醒我', eve), '2031-01-02T20:30')
  assert.equal(resolveTime('2031年1月2日 17:35 提醒我', eve), '2031-01-02T17:35')
  for (const text of ['今晚八点', '八点', '明天八点', '今晚十二点', '明天凌晨十二点', '明天25:30'])
    assert.throws(() => resolveTime(text + '提醒我', eve), { status: 400 }, text)
})

test('无明确提醒时拒绝模型自行安排，有空做的事可单独存成无计划待办', async (t) => {
  const { pool, propose, approve } = await setup(t)
  const text = '有空去吃麦当劳'
  const failed = await chat(pool, { text }, model([meal]), now)
  assert.equal(failed.status, 'failed')
  assert.match(failed.error, /提醒/)
  assert.equal(failed.text, text)
  assert.equal((await pool.query('SELECT * FROM proposals')).rowCount, 0)
  const [ok] = await propose(text, [{ kind: 'task', op: 'create', changes: { title: '去吃麦当劳' } }])
  const task = await get(pool, 'task', (await approve(ok)).receipt.targetId)
  assert.deepEqual([task.reminder, task.dueDate, task.planDate], [null, null, null])
})

test('讨论不执行，同名项目先列候选，明确选择后只取消所选项目，关联待办保留', async (t) => {
  const { pool, project, manual, propose, approve } = await setup(t)
  const a = await project('风筝节', '招募志愿者')
  const b = await project('风筝节', '布置场地')
  const task = await manual({ kind: 'task' }, 'create', { title: '制作路标', projectId: b.id })
  const cancel = { kind: 'project', op: 'cancel', targetId: b.id }
  for (const text of ['要不我们关掉这个项目？', '取消旧项目', '取消风筝节']) {
    const turn = await chat(pool, { text }, model([cancel]), now)
    assert.equal(turn.status, 'ready')
    if (text.startsWith('取消')) assert.deepEqual(new Set(turn.candidates), new Set([a.id, b.id]))
  }
  assert.equal((await pool.query('SELECT * FROM proposals')).rowCount, 0)
  const [p] = await propose('取消旧项目', [cancel], b.id)
  assert.equal(p.before.goal, b.goal)
  assert.equal((await approve(p)).status, 'executed')
  assert.equal((await get(pool, 'project', a.id)).status, 'active')
  const selected = await get(pool, 'project', b.id)
  assert.equal(selected.status, 'cancelled')
  assert.equal(selected.deletedAt, null)
  assert.deepEqual(await get(pool, 'task', task.id), task)
})

async function switching(t) {
  const app = await setup(t)
  const old = await app.project('星湖夜游')
  const [create, cancel] = await app.propose('取消星湖夜游项目并创建新项目风车展', [
    { kind: 'project', op: 'create', changes: { title: '风车展' } },
    { kind: 'project', op: 'cancel', targetId: old.id },
  ])
  assert.equal(cancel.dependsOn, create.id)
  const original = () => get(app.pool, 'project', old.id)
  return { ...app, old, create, cancel, original }
}

test('先批取消只记录等待，新项目获批才在同一事务执行切换，重试读取原结果', async (t) => {
  const { pool, old, original, create, cancel, approve } = await switching(t)
  assert.equal((await approve(cancel)).status, 'waiting')
  assert.deepEqual(await original(), old)
  const created = await approve(create)
  assert.equal(created.status, 'executed', created.error)
  assert.equal((await get(pool, 'project', created.receipt.targetId)).title, '风车展')
  assert.equal((await original()).status, 'cancelled')
  assert.equal((await approve(cancel)).receipt.targetId, old.id)
  const { rows } = await pool.query("SELECT xmin::text AS tx, op FROM receipts WHERE actor='ai'")
  assert.deepEqual(rows.map((r) => r.op).sort(), ['cancel', 'create'])
  assert.equal(rows[0].tx, rows[1].tx)
})

test('只批创建再拒绝取消，旧项目继续进行', async (t) => {
  const { old, original, create, cancel, approve, reject } = await switching(t)
  assert.equal((await approve(create)).status, 'executed')
  assert.deepEqual(await original(), old)
  assert.equal((await reject(cancel)).status, 'rejected')
  assert.equal((await approve(cancel)).status, 'rejected')
  assert.deepEqual(await original(), old)
})

test('拒绝新项目，已批准等待的取消动作失效', async (t) => {
  const { pool, old, create, cancel, approve, reject, read } = await switching(t)
  await approve(cancel)
  assert.equal((await reject(create)).status, 'rejected')
  assert.equal((await read(cancel)).status, 'failed')
  assert.deepEqual(await list(pool, 'project'), [old])
})

test('测试库触发器模拟创建失败，旧项目不变，两项失败均可回读且重试不再执行', async (t) => {
  const { pool, old, create, cancel, approve, read } = await switching(t)
  await approve(cancel)
  await pool.query(`
    CREATE FUNCTION fail_new_project() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture write failure'; END $$;
    CREATE TRIGGER project_fault BEFORE INSERT ON projects
    FOR EACH ROW EXECUTE FUNCTION fail_new_project()
  `)
  const result = await approve(create)
  assert.equal(result.status, 'failed')
  assert.match(result.error, /风车展.*未成功/)
  assert.equal((await read(cancel)).status, 'failed')
  await pool.query('DROP TRIGGER project_fault ON projects')
  assert.deepEqual(await approve(create), result)
  assert.deepEqual(await list(pool, 'project'), [old])
  assert.equal((await pool.query("SELECT * FROM receipts WHERE actor='ai'")).rowCount, 0)
})

test('等待期间旧项目被编辑，取消冲突回滚刚创建的项目和对应回执', async (t) => {
  const { pool, old, create, cancel, approve, manual, read } = await switching(t)
  await approve(cancel)
  const edited = await manual(old, 'update', { goal: '改为夜间观星' })
  assert.equal((await approve(create)).status, 'failed')
  assert.match((await read(cancel)).error, /变化/)
  assert.deepEqual(await list(pool, 'project'), [edited])
  assert.equal((await pool.query("SELECT * FROM receipts WHERE actor='ai'")).rowCount, 0)
})

test('手动与提案使用同一校验，冲突保留旧快照，重新提案后可核对改前改后和操作者', async (t) => {
  const { pool, manual, project, propose, approve } = await setup(t)
  const old = await project('海棠集市', '收集作品')
  const action = { kind: 'project', op: 'update', targetId: old.id, changes: { goal: '展示作品' } }
  const text = '把海棠集市的目标改为展示作品'
  const bad = { dueDate: '2030-02-30' }
  await assert.rejects(manual(old, 'update', bad), /日期/)
  const failed = await chat(pool, { text }, model([{ ...action, changes: bad }]), now)
  assert.equal(failed.status, 'failed')
  assert.match(failed.error, /日期/)
  const [pending] = await propose(text, [action])
  const edited = await manual(old, 'update', { goal: '整理摊位' })
  const conflict = await approve(pending)
  assert.equal(conflict.status, 'failed')
  assert.match(conflict.error, /变化/)
  assert.equal(conflict.before.goal, old.goal)
  assert.deepEqual(await get(pool, 'project', old.id), edited)
  const [fresh] = await propose(text, [action])
  assert.equal((await approve(fresh)).status, 'executed')
  const { rows } = await pool.query("SELECT * FROM receipts WHERE op='update' ORDER BY after->>'version'")
  assert.deepEqual(
    rows.map((r) => r.actor),
    ['manual', 'ai'],
  )
  assert.equal(rows[1].proposalId, fresh.id)
  assert.equal(rows[1].before.goal, edited.goal)
  assert.equal(rows[1].after.goal, action.changes.goal)
})

test('AI 软删除后不再提供上下文，永久删除需要额外确认，恢复保留后续关联编辑', async (t) => {
  const { pool, manual, project, propose, approve } = await setup(t)
  const old = await project('海浪摄影展')
  const task = await manual({ kind: 'task' }, 'create', { title: '确定展板尺寸', projectId: old.id })
  const [del] = await propose('删除海浪摄影展', [{ kind: 'project', op: 'delete', targetId: old.id }])
  await approve(del)
  const removed = await get(pool, 'project', old.id)
  assert.ok(removed.deletedAt)
  const query = await chat(pool, { text: '列出项目' }, async (input) => {
    assert.deepEqual(input.records, [])
    return { summary: '没有项目', actions: [] }
  })
  assert.equal(query.status, 'ready')
  await assert.rejects(manual(removed, 'purge', {}, task.id), /单独确认/)
  const updated = await manual(task, 'update', { title: '确定木框尺寸' })
  const restored = await manual(removed, 'restore')
  assert.equal(restored.deletedAt, null)
  assert.deepEqual(await get(pool, 'task', task.id), updated)
})

test('同一版本上的两项修改并发获批，只有一项写入，另一项保留冲突回执', async (t) => {
  const { pool, project, propose, approve } = await setup(t)
  const old = await project('灯塔展', '准备器材')
  const change = async (goal) =>
    (
      await propose('把灯塔展的目标改为' + goal, [
        { kind: 'project', op: 'update', targetId: old.id, changes: { goal } },
      ])
    )[0]
  const proposals = await Promise.all(['确认人数', '收集照片'].map(change))
  const results = await Promise.all(proposals.map((p) => approve(p)))
  assert.deepEqual(results.map((r) => r.status).sort(), ['executed', 'failed'])
  const winner = results.find((r) => r.status === 'executed')
  const loser = results.find((r) => r.status === 'failed')
  assert.match(loser.error, /变化/)
  assert.equal(loser.receipt, null)
  const saved = await get(pool, 'project', old.id)
  assert.equal(saved.version, old.version + 1)
  assert.equal(saved.goal, winner.changes.goal)
  assert.deepEqual(await approve(loser), loser)
  assert.equal((await pool.query("SELECT * FROM receipts WHERE actor='ai'")).rowCount, 1)
})

test('新项目关联的待办和里程碑先获批，创建后均关联实际项目编号', async (t) => {
  const { pool, propose, approve, read } = await setup(t)
  const [project, task, milestone] = await propose('新建纸鸢展项目，里面添加取材料的待办和布展里程碑', [
    { kind: 'project', op: 'create', changes: { title: '纸鸢展' } },
    { kind: 'task', op: 'create', changes: { title: '取材料' }, dependsOn: 0 },
    { kind: 'milestone', op: 'create', changes: { title: '布展' }, dependsOn: 0 },
  ])
  for (const item of [task, milestone]) {
    assert.equal(item.dependsOn, project.id)
    assert.equal((await approve(item)).status, 'waiting')
    assert.deepEqual(await list(pool, item.kind), [])
  }
  const created = await approve(project)
  assert.equal(created.status, 'executed', created.error)
  for (const item of [task, milestone]) {
    const result = await read(item)
    assert.equal(result.status, 'executed', result.error)
    const saved = await get(pool, item.kind, result.receipt.targetId)
    assert.equal(saved.projectId, created.receipt.targetId)
  }
})

test('一次确认两项切换，依赖编号必须匹配，每项保留独立审批，重试仍用同一回执', async (t) => {
  const { pool, original, cancel, create, read } = await switching(t)
  const both = { id: cancel.id, decision: 'pair', parentId: create.id }
  await assert.rejects(decide(pool, { ...both, parentId: cancel.id }), /核对/)
  const [first, again] = await Promise.all([decide(pool, both), decide(pool, both)])
  assert.deepEqual(first.receipt, again.receipt)
  assert.equal(first.status, 'executed')
  assert.equal((await original()).status, 'cancelled')
  assert.equal((await read(create)).status, 'executed')
  assert.equal((await pool.query('SELECT * FROM approvals')).rowCount, 2)
  assert.equal((await pool.query("SELECT DISTINCT xmin::text FROM receipts WHERE actor='ai'")).rowCount, 1)
})

test('时间表达有歧义时追问，区分中午一点和凌晨一点', () => {
  assert.equal(resolveTime('明天中午一点提醒我', now), now.plus({ days: 1 }).toISODate() + 'T13:00')
  assert.throws(() => resolveTime('明天上午八点开会，九点提醒我取快递', now), /多个时间/)
})

test('相对时间与会议提前量以发出原话时为准，审批落库及提醒队列使用同一个北京时间',async t=>{
  const {pool,propose,approve}=await setup(t)
  for (const [text,expected] of [
    ['再过十五分钟提醒我去吃麦当劳',now.plus({minutes:15})],
    ['明天上午九点开会，提前半小时提醒我',now.plus({days:1}).set({hour:8,minute:30})],
  ]){
    const [item]=await propose(text,[meal])
    assert.equal(item.changes.remindAt,expected.toFormat("yyyy-MM-dd'T'HH:mm"))
    assert.equal(item.changes.dueDate,undefined)
    const done=await approve(item)
    assert.equal(done.status,'executed',done.error)
    const reminder=await one(pool,'SELECT * FROM reminders WHERE "taskId"=$1',[done.receipt.targetId])
    assert.equal(reminder.status,'pending')
    assert.equal(Date.parse(reminder.scheduledAt),expected.toMillis())
  }
})

test('模型截去否定词、擅自清除旧提醒或误把一个事项的通知要求用于另一个事项均不会生成提案',async t=>{
  const {pool,propose,approve}=await setup(t)
  const quote='今晚八点提醒我去吃麦当劳'
  for (const [text,evidence] of [
    ['不用今晚八点提醒我去吃麦当劳',quote],
    ['我不想让你今晚八点提醒我去吃麦当劳',quote],
    ['今晚八点去吃麦当劳，不需要提醒','今晚八点去吃麦当劳'],
    ['今晚八点去吃麦当劳。明天上午九点提醒我开会','今晚八点去吃麦当劳'],
  ]) {
    const turn=await chat(pool,{text},model([{...meal,evidence}]),now)
    assert.equal(turn.status,'failed',text)
  }
  const [valid]=await propose('取快递不用提醒。今晚八点提醒我去吃麦当劳',[{...meal,evidence:quote}])
  const id=(await approve(valid)).receipt.targetId
  const remove={kind:'task',op:'update',targetId:id,changes:{remindAt:null}}
  const accidental=await chat(pool,{text:'去吃麦当劳改成高优先级'},model([remove]),now)
  assert.equal(accidental.status,'failed')
  const [explicit]=await propose('取消去吃麦当劳的提醒',[remove])
  await approve(explicit)
  assert.equal((await get(pool,'task',id)).remindAt,null)
})

test('询问优先级、只读分析和明确要求不改动时仍能收到模型的建议，模型误提的写入不会进入待审批',async t=>{
  const {pool,manual}=await setup(t)
  const task=await manual({kind:'task'},'create',{title:'校对发票',planDate:now.toISODate()})
  for(const text of ['你觉得今天有哪些任务应该先做？','请只读分析，别做修改。','给我一些建议，先不要进行任何操作','今天完成了哪些待办？']) {
    let readOnly
    const result=await chat(pool,{text},async input=>{
      readOnly=input.readOnly
      return {summary:'先检查日期与开票信息。',actions:[{kind:'task',op:'complete',evidence:text,targetId:task.id,changes:{}}]}
    },now)
    assert.equal(result.status,'ready',text)
    assert.equal(readOnly,true,text)
    assert.match(result.summary,/检查日期/)
    assert.equal((await pool.query('SELECT id FROM proposals')).rowCount,0)
  }
})

test('查阅已记录的教程只读，明确同时要求建待办时仍可提案', async (t) => {
  const { pool } = await setup(t)
  const question = '介绍一下我记录的Codex开号教程'
  const task = { kind: 'task', op: 'create', changes: { title: '复习教程' } }
  for (const text of [question, question + '，并创建待办复习教程']) {
    const turn = await chat(pool, { text }, model([task]), now)
    assert.equal(turn.status, 'ready', turn.error)
    const items = await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1', [turn.id])
    assert.equal(items.rowCount, text === question ? 0 : 1)
  }
  assert.equal((await list(pool, 'task')).length, 0)
})

test('待办和项目的完成、取消、删除需要动作依据，保留否定词和将来计划，不能移花接木',async t=>{
  const {pool,manual,propose,approve}=await setup(t)
  const a=await manual({kind:'task'},'create',{title:'校对发票'})
  const b=await manual({kind:'task'},'create',{title:'核查地址'})
  for (const [text,op,evidence] of [
    ['先不要删除校对发票','delete','删除校对发票'],
    ['我还没完成校对发票','complete','完成校对发票'],
    ['明天打算完成校对发票','complete'],
    ['明天完成校对发票','complete'],
    ['删除核查地址但保留校对发票','delete'],
    ['取消核查地址并不要取消校对发票','cancel'],
    ['取消校对发票的提醒','cancel'],
    ['删除校对发票上的附件','delete'],
    ['把校对发票改成高优先级','delete'],
    ['把校对发票的任务改到下周','cancel'],
    ['删除核查地址','delete'],
    ['先别取消校对发票，我再想想','cancel','取消校对发票'],
  ]) {
    const turn=await chat(pool,{text},model([{kind:'task',op,targetId:a.id,evidence:evidence||text}]),now)
    assert.equal(turn.status,'failed',text)
    assert.equal((await pool.query('SELECT id FROM proposals')).rowCount,0,text)
  }
  const [done]=await propose('我已经完成校对发票了',[{kind:'task',op:'complete',targetId:a.id}])
  assert.equal((await approve(done)).status,'executed')
  const [cancel]=await propose('核查地址这个待办不用做了',[{kind:'task',op:'cancel',targetId:b.id}])
  assert.equal((await approve(cancel)).status,'executed')
})

test('AI 按原话保存计划时分，批准后再排自动提醒，禁用或恢复需有明确指令', async (t) => {
  const { pool, propose, approve } = await setup(t)
  const day = now.plus({ days: 3 }).toISODate()
  const create = { kind: 'task', op: 'create', changes: { title: '校对合同', planDate: day, planTime: '10:30' } }
  const [scheduled] = await propose('大后天下午三点校对合同', [create])
  assert.equal(scheduled.changes.planTime, '15:00')
  assert.equal((await pool.query('SELECT id FROM auto_reminders')).rowCount, 0)
  const id = (await approve(scheduled)).receipt.targetId
  const read = () => get(pool, 'task', id)
  assert.deepEqual((await read()).autoReminders.map((a) => a.minutes), [1440, 15])
  const update = (changes) => ({ kind: 'task', targetId: id, op: 'update', changes })
  const fake = await chat(pool, { text: '校对合同的优先级改为高' }, model([update({ priority: 'high', autoRemind: false })]), now)
  assert.equal(fake.status, 'failed')
  const [cancel] = await propose('关闭校对合同的自动提醒', [update({ autoRemind: false })])
  assert.equal((await approve(cancel)).status, 'executed')
  assert.deepEqual((await read()).autoReminders, [])
  const [again] = await propose('恢复校对合同的自动提醒', [update({ autoRemind: true })])
  assert.equal((await approve(again)).status, 'executed')
  assert.equal((await read()).autoReminders.length, 2)
  const [quiet] = await propose('大后天下午四点整理车票，不用提醒', [
    { ...create, changes: { ...create.changes, title: '整理车票' } },
  ])
  assert.equal(quiet.changes.autoRemind, false)
  const saved = await get(pool, 'task', (await approve(quiet)).receipt.targetId)
  assert.deepEqual(saved.autoReminders, [])
})

test('明确保留另一种提醒时，AI 只能关闭用户点名的一种', async (t) => {
  const { pool, manual, propose, approve } = await setup(t)
  const time = now.plus({ days: 3 })
  for (const [title, command, changes, keepAuto] of [
    ['整理合同', '关闭自动提醒，保留手动提醒', { autoRemind: false, remindAt: null }, false],
    ['核对物流', '关闭手动提醒，保留自动提醒', { remindAt: null }, true],
    ['打印资料', '关闭自动提醒', { autoRemind: false }, false],
  ]) {
    const task = await manual({ kind: 'task' }, 'create', {
      title, planDate: time.toISODate(), planTime: '14:00', remindAt: time.toISODate() + 'T13:00',
    })
    const [p] = await propose('给' + title + command, [{ kind: 'task', targetId: task.id, op: 'update', changes }])
    assert.equal((await approve(p)).status, 'executed')
    const current = await get(pool, 'task', task.id)
    assert.equal(current.remindAt, keepAuto ? null : task.remindAt)
    assert.equal(current.autoRemind, keepAuto)
    assert.equal(current.autoReminders.length, keepAuto ? 2 : 0)
  }
})
