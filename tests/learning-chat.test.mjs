import test from 'node:test'
import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import { fixture } from './fixture.mjs'
import { tx } from '../server/db.mjs'
import { mutate, records } from '../server/store.mjs'
import { chat, decide, decideBatch } from '../server/chat.mjs'
import { contextFor } from '../server/context.mjs'

const now = DateTime.fromISO('2026-12-18T10:00:00', { zone: 'Asia/Shanghai' })

test('对话生成三级学习计划链（计划→阶段→待办与心得）并支持批量全选审批原子执行', async () => {
  const { pool, close } = await fixture()
  try {
    const text = '帮我建一个 Go 并发学习计划，第一阶段学 Goroutine，明天完成通道练习，并记录今天读完第一章的心得'
    const turn = await chat(
      pool,
      { text },
      async () => ({
        summary: '已生成学习计划、阶段、待办与学习记录提案，请核对后批准。',
        actions: [
          {
            kind: 'learningPlan',
            op: 'create',
            targetId: null,
            evidence: '建一个 Go 并发学习计划',
            dependsOn: null,
            changes: { title: 'Go 并发学习计划', goal: '掌握 Goroutine 与 Channel' },
          },
          {
            kind: 'learningStage',
            op: 'create',
            targetId: null,
            evidence: '第一阶段学 Goroutine',
            dependsOn: 0,
            changes: { title: '第一阶段：Goroutine 基础' },
          },
          {
            kind: 'task',
            op: 'create',
            targetId: null,
            evidence: '明天完成通道练习',
            dependsOn: 1,
            changes: { title: '完成通道练习', planDate: '2026-12-19' },
          },
          {
            kind: 'learningEntry',
            op: 'create',
            targetId: null,
            evidence: '记录今天读完第一章的心得',
            dependsOn: 1,
            changes: {
              title: '第一章阅读心得',
              studiedOn: '2026-12-18',
              entryType: 'both',
              evidenceText: '读完第一章并运行示例',
              reflection: 'CSP 并发模型很直观',
            },
          },
        ],
      }),
      now,
    )
    assert.equal(turn.status, 'ready')
    const proposals = (
      await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1 ORDER BY ordinal', [turn.id])
    ).rows
    assert.equal(proposals.length, 4)

    // Batch approve all 4 at once!
    const batch = await decideBatch(pool, {
      ids: proposals.map((p) => p.id),
      decision: 'approve',
    })
    assert.ok(batch.results.every((r) => r.status === 'executed'))

    const all = await tx(pool, (db) => records(db), false)
    const plan = all.find((r) => r.kind === 'learningPlan')
    const stage = all.find((r) => r.kind === 'learningStage')
    const task = all.find((r) => r.kind === 'task')
    const entry = all.find((r) => r.kind === 'learningEntry')
    assert.ok(plan && stage && task && entry)
    assert.equal(stage.planId, plan.id)
    assert.equal(task.learningPlanId, plan.id)
    assert.equal(task.learningStageId, stage.id)
    assert.equal(entry.planId, plan.id)
    assert.equal(entry.stageId, stage.id)
  } finally {
    await close()
  }
})

test('拒绝新建学习计划会级联失效依赖的阶段与待办，绝不留下孤立数据', async () => {
  const { pool, close } = await fixture()
  try {
    const turn = await chat(
      pool,
      { text: '新建 TypeScript 进阶学习计划，第一阶段学泛型，后天做类型体操' },
      async () => ({
        summary: '请核对提案。',
        actions: [
          {
            kind: 'learningPlan',
            op: 'create',
            targetId: null,
            evidence: '新建 TypeScript 进阶学习计划',
            dependsOn: null,
            changes: { title: 'TypeScript 进阶学习计划' },
          },
          {
            kind: 'learningStage',
            op: 'create',
            targetId: null,
            evidence: '第一阶段学泛型',
            dependsOn: 0,
            changes: { title: '阶段一：泛型' },
          },
          {
            kind: 'task',
            op: 'create',
            targetId: null,
            evidence: '后天做类型体操',
            dependsOn: 1,
            changes: { title: '做类型体操', planDate: '2026-12-20' },
          },
        ],
      }),
      now,
    )
    const proposals = (
      await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1 ORDER BY ordinal', [turn.id])
    ).rows
    await decide(pool, { id: proposals[0].id, decision: 'reject' })
    const after = (
      await pool.query('SELECT status,error FROM proposals WHERE "conversationId"=$1 ORDER BY ordinal', [turn.id])
    ).rows
    assert.equal(after[0].status, 'rejected')
    assert.equal(after[1].status, 'failed')
    assert.equal(after[2].status, 'failed')
    const all = await tx(pool, (db) => records(db), false)
    assert.equal(all.length, 0)
  } finally {
    await close()
  }
})

test('防虚假完成护栏阻止将计划/意愿表述直接标为完成，真实完成陈述与暂停恢复可正常审批', async () => {
  const { pool, close } = await fixture()
  try {
    const plan = (
      await tx(pool, (db) =>
        mutate(db, { kind: 'learningPlan', op: 'create', changes: { title: '日语 N2 备考' } }),
      )
    ).record
    const stage = (
      await tx(pool, (db) =>
        mutate(db, { kind: 'learningStage', op: 'create', changes: { planId: plan.id, title: '语法梳理' } }),
      )
    ).record

    // Context injection includes plan + stage when mentioning plan title
    const rows = await tx(pool, (db) => records(db), false)
    const ctx = contextFor(rows, '查看日语 N2 备考进度和下一步建议', null, now)
    assert.ok(ctx.records.some((r) => r.id === plan.id))
    assert.ok(ctx.records.some((r) => r.id === stage.id))

    // Wish/future phrasing must fail proposal preparation when op=complete
    const badTurn = await chat(
      pool,
      { text: '我打算下周学完日语 N2 备考的语法梳理' },
      async () => ({
        summary: '准备标记完成。',
        actions: [
          {
            kind: 'learningStage',
            op: 'complete',
            targetId: stage.id,
            evidence: '我打算下周学完日语 N2 备考的语法梳理',
            dependsOn: null,
            changes: {},
          },
        ],
      }),
      now,
    )
    assert.equal(badTurn.status, 'failed')
    assert.match(badTurn.error, /不能直接标记为完成/)

    // Factual completion succeeds
    const goodTurn = await chat(
      pool,
      { text: '今天已经学完了日语 N2 备考的语法梳理，暂停日语 N2 备考计划' },
      async () => ({
        summary: '已生成完成阶段和暂停计划提案。',
        actions: [
          {
            kind: 'learningStage',
            op: 'complete',
            targetId: stage.id,
            evidence: '今天已经学完了日语 N2 备考的语法梳理',
            dependsOn: null,
            changes: {},
          },
          {
            kind: 'learningPlan',
            op: 'pause',
            targetId: plan.id,
            evidence: '暂停日语 N2 备考计划',
            dependsOn: null,
            changes: {},
          },
        ],
      }),
      now,
    )
    assert.equal(goodTurn.status, 'ready')
    const proposals = (
      await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1 ORDER BY ordinal', [goodTurn.id])
    ).rows
    const res = await decideBatch(pool, { ids: proposals.map((p) => p.id), decision: 'approve' })
    assert.ok(res.results.every((r) => r.status === 'executed'))

    const refreshed = await tx(pool, (db) => records(db), false)
    assert.equal(refreshed.find((r) => r.id === stage.id).status, 'completed')
    assert.ok(refreshed.find((r) => r.id === stage.id).completedAt)
    assert.equal(refreshed.find((r) => r.id === plan.id).status, 'paused')
  } finally {
    await close()
  }
})
