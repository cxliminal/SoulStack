import test from 'node:test'
import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import { fixture } from './fixture.mjs'
import { chat, decideBatch } from '../server/chat.mjs'
import { saveApprovalSettings } from '../server/approval-settings.mjs'
import { manageProjectCategory } from '../server/project-categories.mjs'
import { list } from '../server/store.mjs'

const now = DateTime.fromISO('2026-12-21T15:15', { zone: 'Asia/Shanghai' })
const date = (day) => now.plus({ days: day - 1 }).toISODate()
const request =
  '基于以上，创建一个项目归类到生活/健康下，并按今天开始算第一天，制定对应的待办。并按你理解帮我设定好若干个里程碑。'
const line = (day) => '| **Day ' + day + '** | ' + (day % 7 === 5 ? '完全休息' : '计划练习 ' + day) + ' |'
const days = Array.from({ length: 28 }, (_, i) => i + 1)
const text = [...days.map(line), request].join('\n')
const props = async (pool, turn) =>
  (await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1 ORDER BY ordinal', [turn.id])).rows
function create(kind, evidence, changes, dependsOn = null) {
  return { kind, op: 'create', targetId: null, evidence, changes, dependsOn }
}
async function setup(t) {
  const { pool, close } = await fixture()
  t.after(close)
  const { record: life } = await manageProjectCategory(pool, { op: 'create', name: '生活' })
  const { record: health } = await manageProjectCategory(pool, {
    op: 'create',
    name: '健康',
    parentId: life.id,
  })
  return { pool, health }
}
function reply(input, options) {
  const rows = days.filter((d) => input.text.includes(line(d)))
  const first = rows[0] === 1
  const actions = first
    ? [
        create('project', request, { title: '四周练习' }),
        ...[7, 14, 21, 28].map((d) =>
          create('milestone', '里程碑', { title: '周末复盘 ' + d, dueDate: date(d) }, 0),
        ),
      ]
    : []
  for (const day of rows) {
    if (day % 7 === 5) continue
    actions.push(
      create(
        'task',
        line(day),
        {
          title: '计划练习 ' + day,
          planDate: date(day),
          ...(options.batchProject ? { projectId: '__batch_project__' } : {}),
        },
        first ? 0 : null,
      ),
    )
  }
  return { summary: '本批已整理', actions }
}

test('28 天计划分批生成，一次批准，日期与分类正确且不产生重复项目', async (t) => {
  const { pool, health } = await setup(t)
  const calls = []
  const turn = await chat(
    pool,
    { text },
    async (input, _, options) => {
      calls.push({ input, options })
      return reply(input, options)
    },
    now,
  )
  assert.equal(calls.length, 3)
  assert.equal(turn.status, 'ready', turn.error)
  assert.deepEqual(turn.proposalIssues, [])
  assert.equal(turn.proposalBatchCount, 3)
  assert.equal(calls[0].input.projectCategories.find((c) => c.id === health.id).path, '生活 / 健康')
  assert.match(calls[1].options.batchInstruction, /2027-01-02/)
  assert.equal(calls[1].options.sessionId, null)
  const proposals = await props(pool, turn)
  assert.equal(proposals.length, 29)
  assert.ok(proposals.every((p) => p.status === 'pending'))
  assert.ok(proposals.slice(1).every((p) => p.dependsOn === proposals[0].id && !p.changes.projectId))
  assert.equal((await list(pool, 'project')).length, 0)
  const decision = await decideBatch(pool, { ids: proposals.map((p) => p.id), decision: 'approve' })
  assert.ok(
    decision.results.every((r) => r.status === 'executed'),
    JSON.stringify(decision.results.filter((r) => r.status !== 'executed')),
  )
  const projects = await list(pool, 'project'),
    tasks = await list(pool, 'task'),
    milestones = await list(pool, 'milestone')
  assert.equal(projects.length, 1)
  assert.equal(projects[0].categoryId, health.id)
  assert.equal(milestones.length, 4)
  assert.deepEqual(tasks.map((t) => t.planDate).sort(), days.filter((d) => d % 7 !== 5).map(date))
  assert.ok([...tasks, ...milestones].every((t) => t.projectId === projects[0].id))
})
test('部分数据有误时保留独立提案并阻止自动批准，原始序号与依赖均可追溯', async (t) => {
  const { pool } = await setup(t)
  await saveApprovalSettings(pool, { revision: null, enabled: ['task.create'] })
  const evidence = '创建项目归类到生活/不存在下，并创建待办，另加一个独立待办'
  const turn = await chat(
    pool,
    { text: evidence },
    async () => ({
      summary: '全部完成',
      actionNumbers: [2, 3, 4],
      proposalIssues: [{ index: 1, reason: '标题缺失' }],
      actions: [
        create('project', evidence, { title: '错误分类' }),
        create('task', evidence, { title: '不可脱离项目' }, 0),
        create('task', evidence, { title: '独立待办' }),
      ],
    }),
    now,
  )
  assert.equal(turn.status, 'ready', turn.error)
  assert.deepEqual(
    turn.proposalIssues.map((i) => i.index),
    [1, 2, 3],
  )
  assert.match(turn.proposalIssues[1].reason, /分类/)
  assert.match(turn.proposalIssues[2].reason, /依赖/)
  assert.doesNotMatch(turn.summary, /全部完成/)
  const pending = await props(pool, turn)
  assert.equal(pending.length, 1)
  assert.equal(pending[0].status, 'pending')
  assert.equal(pending[0].changes.title, '独立待办')
  assert.equal((await list(pool, 'task')).length, 0)
})
test('中间批失败仍保留前后批次，阻止跨批重复和错误写入', async (t) => {
  const { pool } = await setup(t)
  let calls = 0
  const turn = await chat(
    pool,
    { text },
    async (input, _, options) => {
      calls++
      if (calls === 2) throw new Error('sensitive details')
      const result = reply(input, options)
      if (calls === 3)
        result.actions.push(create('task', line(1), { title: '越界', projectId: '__batch_project__' }))
      return result
    },
    now,
  )
  assert.equal(calls, 3)
  assert.equal(turn.status, 'ready', turn.error)
  assert.deepEqual(
    turn.proposalIssues.map((i) => i.batch),
    [2, 3],
  )
  assert.doesNotMatch(JSON.stringify(turn.proposalIssues), /sensitive details/)
  const pending = await props(pool, turn)
  assert.ok(pending.some((p) => p.changes.planDate === date(28)))
  assert.equal(pending.filter((p) => p.evidence === line(1)).length, 1)
  assert.ok(pending.slice(1).every((p) => p.dependsOn === pending[0].id))
})

test('跨批重复的日程标题在不同计划日可一起批准，同一天仍拦截重复待办', async (t) => {
  const { pool } = await setup(t)
  const words =
    '按今天算第一天，创建一个项目并制定每日待办\n' + days.map((d) => 'Day ' + d + ' 阅读').join('\n')
  const turn = await chat(
    pool,
    { text: words },
    async (input, _, options) => {
      const actions = options.batchProject ? [] : [create('project', '创建一个项目', { title: '阅读' })]
      for (const match of input.text.matchAll(/Day (\d+) 阅读/g)) {
        actions.push(
          create('task', match[0], { title: '阅读', planDate: date(1) }, options.batchProject ? null : 0),
        )
      }
      return { summary: '每日阅读', actions }
    },
    now,
  )
  assert.deepEqual(turn.proposalIssues, [])
  const pending = await props(pool, turn)
  const { results } = await decideBatch(pool, { ids: pending.map((p) => p.id), decision: 'approve' })
  assert.equal(results.filter((p) => p.status === 'executed').length, 29)
  const [project] = await list(pool, 'project')
  const repeated = await chat(
    pool,
    { text: '今天再加阅读待办', focusId: project.id },
    async (input) => ({
      summary: '阅读',
      actions: [create('task', input.text, { title: '阅读', planDate: date(1) })],
    }),
    now,
  )
  assert.equal((await props(pool, repeated))[0].guards.duplicates.length, 1)
})

test('审批前分类被改名，不能把项目归到已改变的分类路径', async (t) => {
  const { pool, health } = await setup(t)
  const turn = await chat(
    pool,
    { text: request },
    async () => ({ summary: '练习', actions: [create('project', request, { title: '练习' })] }),
    now,
  )
  const [project] = await props(pool, turn)
  await manageProjectCategory(pool, { op: 'update', id: health.id, version: health.version, name: '其他' })
  const { results } = await decideBatch(pool, { ids: [project.id], decision: 'approve' })
  assert.notEqual(results[0].status, 'executed')
  assert.deepEqual(await list(pool, 'project'), [])
})

test('只有无效项时标出超长标题和错误操作的原因，不泄露字段内容', async (t) => {
  const { pool } = await setup(t)
  const text = '新建待办和里程碑'
  const turn = await chat(
    pool,
    { text },
    async () => ({
      summary: '完成',
      actions: [
        create('task', text, { title: '隐私'.repeat(251) }),
        create('milestone', text, { title: '复盘' }),
      ],
    }),
    now,
  )
  assert.equal(turn.status, 'failed')
  assert.match(turn.error, /标题.*500/)
  assert.doesNotMatch(turn.error, /隐私/)
  assert.equal(turn.proposalIssues.length, 2)
  assert.match(turn.proposalIssues[1].reason, /关联项目/)
  assert.deepEqual(await props(pool, turn), [])
})

test('首批失败不会把后两批待办写成独立项，项目未生成时提示具体原因', async (t) => {
  const { pool } = await setup(t)
  let calls = 0
  const turn = await chat(
    pool,
    { text },
    async () => {
      ++calls
      return { summary: '无法创建', actions: [] }
    },
    now,
  )
  assert.equal(calls, 1)
  assert.equal(turn.status, 'failed')
  assert.match(turn.error, /唯一的新项目/)
  assert.deepEqual(await props(pool, turn), [])
})

test('普通 25 条清单部分失败，其他批次保持原序且无错误项目关联', async (t) => {
  const { pool } = await setup(t)
  const lines = days.slice(0, 25).map((d) => d + '. 校对资料 ' + d)
  const text = '按顺序创建待办\n' + lines.join('\n')
  const turn = await chat(
    pool,
    { text },
    async (input, _, options) => {
      assert.equal(input.projectCategories, undefined)
      assert.equal(options.batchProject, false)
      const actions = input.text
        .split('\n')
        .slice(1)
        .map((line) => create('task', line, { title: line }))
      if (actions.length === 1) return { summary: '没有生成待办', actions: [] }
      return { summary: '整理', actions }
    },
    now,
  )
  assert.equal(turn.status, 'ready', turn.error)
  assert.equal(turn.proposalBatchCount, 3)
  assert.equal(turn.proposalIssues[0].batch, 3)
  const pending = await props(pool, turn)
  assert.deepEqual(
    pending.map((p) => p.changes.title),
    lines.slice(0, 24),
  )
  assert.ok(pending.every((p) => p.dependsOn === null && !p.changes.projectId))
})

test('Day 1 与 Day 13 引用不能互相替代，错误项不得自动执行', async (t) => {
  const { pool } = await setup(t)
  await saveApprovalSettings(pool, { revision: null, enabled: ['task.create'] })
  const text =
    '从今天算第一天，请创建待办\n' +
    days
      .slice(0, 13)
      .map((d) => 'Day ' + d + ' 阅读' + d)
      .join('\n')
  const turn = await chat(
    pool,
    { text },
    async (input) => {
      const first = input.text.includes('Day 1 阅读1')
      return {
        summary: '阅读',
        actions: first
          ? days.slice(0, 12).map((d) => create('task', 'Day ' + d, { title: '阅读' + d }))
          : [create('task', 'Day 1', { title: '错绑' })],
      }
    },
    now,
  )
  const pending = await props(pool, turn)
  assert.equal(pending.length, 12)
  assert.ok(pending.every((p) => p.status === 'pending'))
  assert.deepEqual(
    turn.proposalIssues.map((i) => i.batch),
    [2, 2],
  )
  assert.match(turn.proposalIssues.find((i) => i.index === null).reason, /13 天/)
  assert.deepEqual(await list(pool, 'task'), [])
})

test('明确不执行的示例不会触发拆批或写入', async (t) => {
  const { pool } = await setup(t)
  await saveApprovalSettings(pool, { revision: null, enabled: ['task.create'] })
  for (const instruction of [
    '这些是让你创建待办的范例，不用执行',
    '以下是我要创建待办的示例，请勿实际写入',
  ]) {
    let calls = 0
    const sample = instruction + '\n' + days.map(line).join('\n')
    const turn = await chat(
      pool,
      { text: sample },
      async (input) => {
        calls++
        return { summary: '仅讨论', actions: [create('task', line(1), { title: '不应执行' })] }
      },
      now,
    )
    assert.equal(calls, 1)
    assert.deepEqual(await props(pool, turn), [])
  }
  assert.deepEqual(await list(pool, 'task'), [])
})
