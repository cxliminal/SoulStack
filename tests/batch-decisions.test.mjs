import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './fixture.mjs'
import { chat, decide, decideBatch } from '../server/chat.mjs'
import { list, get, mutate } from '../server/store.mjs'
import { one, tx } from '../server/db.mjs'

const create = (kind, title, dependsOn = null) => ({ kind, op: 'create', changes: { title }, dependsOn })
const task = (title, dependsOn = null) => create('task', title, dependsOn)
const update = (record, changes) => ({ kind: record.kind, op: 'update', targetId: record.id, changes })
const link = (fromId, toId, title) => ({ kind: 'relation', op: 'create', changes: { fromId, toId, title } })
const status = (proposal, status) => ({ id: proposal.id, status })
const executed = (p) => status(p, 'executed')
const rejected = (p) => status(p, 'rejected')
const failed = (p) => status(p, 'failed')
function skipped(result, p, why, state = 'pending') {
  assert.equal(result.id, p.id)
  assert.equal(result.status, state)
  assert.equal(result.skipped, true)
  assert.match(result.error, why)
  assert.deepEqual(Object.keys(result).sort(), ['error', 'id', 'skipped', 'status'])
}

async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const manual = async (action) => (await tx(pool, (db) => mutate(db, action))).record
  const propose = async (text, ...actions) => {
    const turn = await chat(pool, { text }, async () => ({
      summary: '请核对提案。',
      actions: actions.map((a) => ({ targetId: null, dependsOn: null, changes: {}, evidence: text, ...a })),
    }))
    assert.equal(turn.status, 'ready', turn.error)
    const { rows } = await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1 ORDER BY ordinal', [
      turn.id,
    ])
    assert.equal(rows.length, actions.length)
    return rows
  }
  const batch = (decision, items) => decideBatch(pool, { decision, ids: items.map((p) => p.id) })
  const approve = (...items) => batch('approve', items)
  const reject = (...items) => batch('reject', items)
  const read = (p) => one(pool, 'SELECT * FROM proposals WHERE id=$1', [p.id])
  const approvals = async () =>
    (await pool.query('SELECT "proposalId" FROM approvals ORDER BY "proposalId"')).rows.map(
      (a) => a.proposalId,
    )
  const receipts = async () =>
    (await pool.query(`SELECT "proposalId" FROM receipts WHERE actor='ai' ORDER BY "proposalId"`)).rows.map(
      (r) => r.proposalId,
    )
  const audit = async (approved, done = approved) => {
    assert.deepEqual(await approvals(), approved.map((p) => p.id).sort())
    assert.deepEqual(await receipts(), done.map((p) => p.id).sort())
  }
  return { pool, manual, propose, approve, reject, read, audit }
}

test('输入校验、只处理明确勾选的提案、按原顺序回报，缺失编号不影响其他项', async (t) => {
  const { pool, propose, approve, reject, audit, read } = await setup(t)
  const [a, b, c] = await propose('记录三件事', task('整理画具'), task('预订场地'), task('打印海报'))
  const missing = { id: randomUUID() }
  for (const body of [
    null,
    {},
    { ids: [a.id], decision: 'pair' },
    { ids: [a.id], decision: 'approve', choice: 'another' },
    ...[[], ['bad'], [a.id, a.id], [a.id, a.id.toUpperCase()]].map((ids) => ({ ids, decision: 'approve' })),
  ]) {
    await assert.rejects(decideBatch(pool, body), { status: 400 })
  }
  await audit([])
  const { results, affected } = await approve(c, missing, a)
  assert.deepEqual(results[0], executed(c))
  skipped(results[1], missing, /未找到/, 'missing')
  assert.deepEqual(results[2], executed(a))
  assert.deepEqual(affected, [])
  assert.equal((await read(b)).status, 'pending')
  const retry = await reject(c, b)
  skipped(retry.results[0], c, /已处理/, 'executed')
  assert.deepEqual(retry.results[1], rejected(b))
  await audit([a, b, c], [a, c])
})

test('并发批量双击及单条重试不会重复执行，也不改变原审批', async (t) => {
  const { pool, propose, approve, audit, read } = await setup(t)
  const [a, b] = await propose('记录两件事', task('清洁工具'), task('归还钥匙'))
  const attempts = await Promise.all([approve(b, a), approve(a, b), approve(a)])
  for (const p of [a, b]) {
    const items = attempts.flatMap((a) => a.results).filter((r) => r.id === p.id)
    assert.equal(items.filter((r) => !r.skipped).length, 1)
    assert.ok(items.every((r) => r.status === 'executed'))
    const stored = await read(p)
    assert.deepEqual((await decide(pool, { id: p.id, decision: 'reject' })).receipt, stored.receipt)
  }
  await audit([a, b])
  assert.equal((await list(pool, 'task')).length, 2)
})

test('提案前与批准前出现的重复、过时目标和失效提醒都能单独跳过，仍允许批量拒绝', async (t) => {
  const { pool, manual, propose, approve, reject, audit } = await setup(t)
  const old = await manual(create('project', '风铃展'))
  await manual(task('参观展厅'))
  const [duplicate, later, expired, good] = await propose(
    '添加展览事项',
    task('去参观展厅'),
    task('去买展板'),
    task('开幕'),
    task('整理花篮'),
  )
  const [stale] = await propose('修改风铃展的目标', update(old, { goal: '重新布展' }))
  await manual(task('买展板'))
  await manual({ ...old, op: 'update', changes: { goal: '展后回访' } })
  await pool.query(
    `UPDATE proposals SET changes=changes||'{"remindAt":"2001-01-01T08:30"}'::jsonb WHERE id=$1`,
    [expired.id],
  )
  const { results } = await approve(duplicate, later, stale, expired, good)
  skipped(results[0], duplicate, /复用|另建/)
  skipped(results[1], later, /同名同时间/)
  skipped(results[2], stale, /变化/)
  skipped(results[3], expired, /过去/)
  assert.deepEqual(results[4], executed(good))
  await audit([good])
  const untouched = [duplicate, later, stale, expired]
  assert.deepEqual((await reject(...untouched)).results, untouched.map(rejected))
  await audit([...untouched, good], [good])
  assert.equal((await get(pool, 'project', old.id)).goal, '展后回访')
})

test('同一批中先前执行的结果也参与版本和重复检查', async (t) => {
  const { manual, propose, approve, audit } = await setup(t)
  const project = await manual(create('project', '月湾展'))
  const [a, b, c, d] = await propose(
    '修改月湾展并记录借投影仪',
    update(project, { goal: '筹备' }),
    update(project, { goal: '开展' }),
    task('借投影仪'),
    task('去借投影仪'),
  )
  const { results } = await approve(d, b, c, a)
  assert.deepEqual(results.slice(0, 2), [executed(d), executed(b)])
  skipped(results[2], c, /同名同时间/)
  skipped(results[3], a, /变化/)
  await audit([d, b])
})

test('项目子项先落为等待，同批父项随后执行，逐条回执并保留未选中的待批子项', async (t) => {
  const { pool, manual, propose, approve, read, audit } = await setup(t)
  const old = await manual(create('project', '旧画展'))
  const [root, cancel, child, milestone, other] = await propose(
    '取消旧画展，新建纸鸢展项目，添加取材料、布展和收尾',
    create('project', '纸鸢展'),
    { kind: 'project', op: 'cancel', targetId: old.id },
    task('取材料', 0),
    create('milestone', '布展', 0),
    task('收尾', 0),
  )
  const selected = [root, milestone, cancel, child]
  assert.deepEqual(await approve(...selected), { results: selected.map(executed), affected: [] })
  assert.equal((await read(other)).status, 'pending')
  const created = (await read(root)).receipt.targetId
  assert.equal((await get(pool, 'project', old.id)).status, 'cancelled')
  for (const p of [milestone, child])
    assert.equal((await get(pool, p.kind, (await read(p)).receipt.targetId)).projectId, created)
  await audit(selected)
  assert.equal((await pool.query("SELECT DISTINCT xmin::text FROM receipts WHERE actor='ai'")).rowCount, 1)
})

test('子项单独批准后等待，重试跳过。选父项后只联动已经批准的等待项', async (t) => {
  const { pool, manual, propose, approve, reject, read, audit } = await setup(t)
  const existing = await manual(task('借雨伞'))
  const [root, child, other] = await propose(
    '创建雨季项目，把借雨伞和还雨伞关联过去，借雨伞备注为下班前',
    create('project', '雨季'),
    { ...update(existing, { description: '下班前' }), dependsOn: 0 },
    task('还雨伞', 0),
  )
  assert.deepEqual((await approve(child)).results, [status(child, 'waiting')])
  skipped((await reject(child)).results[0], child, /等待/, 'waiting')
  assert.equal((await read(root)).status, 'pending')
  await audit([child], [])
  assert.deepEqual(await approve(root), { results: [executed(root)], affected: [executed(child)] })
  assert.equal((await read(other)).status, 'pending')
  assert.equal((await get(pool, 'task', existing.id)).projectId, (await read(root)).receipt.targetId)
  await audit([root, child])
  assert.deepEqual((await approve(root)).affected, [])
})

test('拒绝子项先于父项，未勾选的等待项和其他依赖失效但不会自行审批', async (t) => {
  const { propose, approve, reject, audit } = await setup(t)
  const [root, child, waiting, unselected] = await propose(
    '布展',
    create('project', '画展'),
    task('找灯', 0),
    task('借画架', 0),
    task('布线', 0),
  )
  await approve(waiting)
  assert.deepEqual(await reject(root, child), {
    results: [rejected(root), rejected(child)],
    affected: [failed(waiting), failed(unselected)],
  })
  await audit([waiting, root, child], [])
})

test('已过时或需核对的子项会阻止同组选中的项目与所有关联项半执行，独立项照常执行', async (t) => {
  const { pool, manual, propose, approve, read, audit } = await setup(t)
  const old = await manual(create('project', '旧书展'))
  const [root, child, cancel, extra] = await propose(
    '取消旧书展，新建水彩展并添加清点画材',
    create('project', '水彩展'),
    task('清点画材', 0),
    { kind: 'project', op: 'cancel', targetId: old.id },
    task('参观书店'),
  )
  await manual({ ...old, op: 'update', changes: { goal: '新安排' } })
  const { results } = await approve(root, extra, child, cancel)
  for (const [i, p] of [
    [0, root],
    [2, child],
    [3, cancel],
  ])
    skipped(results[i], p, /变化/)
  assert.deepEqual(results[1], executed(extra))
  assert.equal((await read(child)).status, 'pending')
  assert.equal((await list(pool, 'project')).length, 1)
  const [plan, copy] = await propose('筹备旅行', create('project', '去旅行'), task('买地图', 0))
  await manual(task('买地图'))
  const blocked = await approve(copy, plan)
  skipped(blocked.results[0], copy, /同名同时间/)
  skipped(blocked.results[1], plan, /一起跳过/)
  await audit([extra])
})

test('子项执行出错会撤回整组业务数据和回执，保留失败的审批，其他组能继续写入', async (t) => {
  const { pool, propose, approve, audit } = await setup(t)
  const [root, child, bad, other, valid] = await propose(
    '布展',
    create('project', '光影展'),
    task('调灯', 0),
    create('milestone', '开幕', 0),
    task('撤场', 0),
    task('打印门票'),
  )
  await pool.query(`
    CREATE FUNCTION reject_milestone() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'private database detail'; END $$;
    CREATE TRIGGER bad_milestone BEFORE INSERT ON milestones FOR EACH ROW EXECUTE FUNCTION reject_milestone()
  `)
  const result = await approve(root, child, bad, valid)
  assert.deepEqual(
    result.results.map((r) => r.status),
    ['failed', 'failed', 'failed', 'executed'],
  )
  assert.ok(!JSON.stringify(result).includes('private database detail'))
  assert.deepEqual(result.affected, [failed(other)])
  await audit([root, child, bad, valid], [valid])
  assert.deepEqual(await list(pool, 'project'), [])
  assert.deepEqual(
    (await list(pool, 'task')).map((r) => r.title),
    ['打印门票'],
  )
})

test('选中关系时需要先批准双方，不能自动批准未选联系人。反向勾选顺序也能执行', async (t) => {
  const { pool, propose, approve, read, audit } = await setup(t)
  const [a, b, edge] = await propose(
    '记录林舟和闻冬是合作伙伴',
    create('person', '林舟'),
    create('person', '闻冬'),
    link('@0', '@1', '合作伙伴'),
  )
  const first = await approve(edge, a)
  skipped(first.results[0], edge, /联系人/)
  assert.deepEqual(first.results[1], executed(a))
  assert.equal((await read(b)).status, 'pending')
  await audit([a])
  const second = await approve(edge, b)
  assert.deepEqual(second.results, [executed(edge), executed(b)])
  const [pair] = await list(pool, 'relation')
  assert.deepEqual(
    [pair.fromId, pair.toId],
    [(await read(a)).receipt.targetId, (await read(b)).receipt.targetId],
  )
  await audit([a, b, edge])
})

test('拒绝关联时保留关系自己的审批记录，未选关系只报告失效', async (t) => {
  const { propose, reject, audit } = await setup(t)
  const [a, b, edge] = await propose(
    '记录林舟和闻冬是合作伙伴',
    create('person', '林舟'),
    create('person', '闻冬'),
    link('@0', '@1', '合作伙伴'),
  )
  const [c, other] = await propose('记录周予是我的同学', create('person', '周予'), link(null, '@0', '同学'))
  assert.deepEqual(await reject(a, b, edge, c), {
    results: [rejected(a), rejected(b), rejected(edge), rejected(c)],
    affected: [failed(other)],
  })
  await audit([a, b, c, edge], [])
})

test('已批准的等待项在执行前发生冲突时，两项均失败且已选的等待项不会重签', async (t) => {
  const { pool, manual, propose, approve, audit, read } = await setup(t)
  const old = await manual(create('project', '湖畔展'))
  const [project, cancel] = await propose('取消湖畔展项目并新建月湾展', create('project', '月湾展'), {
    kind: 'project',
    op: 'cancel',
    targetId: old.id,
  })
  await approve(cancel)
  const prior = await one(pool, 'SELECT * FROM approvals WHERE "proposalId"=$1', [cancel.id])
  const edited = await manual({ ...old, op: 'update', changes: { goal: '活动延长' } })
  const { results, affected } = await approve(project, cancel)
  assert.equal(results[0].status, 'failed')
  skipped(results[1], cancel, /已处理/, 'failed')
  assert.deepEqual(affected, [])
  assert.equal((await read(cancel)).status, 'failed')
  assert.deepEqual(await one(pool, 'SELECT * FROM approvals WHERE "proposalId"=$1', [cancel.id]), prior)
  await audit([project, cancel], [])
  assert.deepEqual(await list(pool, 'project'), [edited])
})

test('关联方已变化时不能审批旧关系，其他项正常，返回不包含资料和原始对话', async (t) => {
  const { pool, manual, propose, approve, audit } = await setup(t)
  const a = await manual(create('person', '苏浅'))
  const b = await manual(create('person', '唐雨'))
  const [edge, valid] = await propose('记录苏浅和唐雨是同事', link(a.id, b.id, '同事'), task('查材料'))
  await manual({ ...a, op: 'update', changes: { description: '不应出现在结果中的资料' } })
  const result = await approve(edge, valid)
  skipped(result.results[0], edge, /变化/)
  assert.deepEqual(result.results[1], executed(valid))
  assert.doesNotMatch(JSON.stringify(result), /苏浅|唐雨|资料|查材料|changes|evidence/)
  assert.deepEqual(await list(pool, 'relation'), [])
  await audit([valid])
})

test('审批行写入失败回滚该组，不影响同一批中其他组，重试仅补齐未处理项', async (t) => {
  const { pool, propose, approve, audit } = await setup(t)
  const [a, b, c] = await propose('整理事项', task('借书'), task('还书'), task('交稿'))
  await pool.query(`
    CREATE FUNCTION reject_one_approval() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'internal error'; END $$;
    CREATE TRIGGER bad_approval BEFORE INSERT ON approvals FOR EACH ROW
    WHEN (NEW."proposalId"='${b.id}') EXECUTE FUNCTION reject_one_approval()
  `)
  const { results } = await approve(a, b, c)
  assert.deepEqual(results[0], executed(a))
  skipped(results[1], b, /稍后/)
  assert.deepEqual(results[2], executed(c))
  await audit([a, c])
  await pool.query('DROP TRIGGER bad_approval ON approvals')
  assert.deepEqual((await approve(a, b, c)).results[1], executed(b))
  await audit([a, b, c])
})
