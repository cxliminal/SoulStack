import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './fixture.mjs'
import { tx } from '../server/db.mjs'
import { mutate, get, records, generateRecurringTasks } from '../server/store.mjs'
import { createPlanWithTemplate, reorderStages } from '../server/learning.mjs'
import { computePlanSummary } from '../shared/learning.mjs'

test('学习计划模板创建、阶段重排、日期校验与版本冲突保护', async () => {
  const { pool, close } = await fixture()
  try {
    const created = await tx(pool, (db) =>
      createPlanWithTemplate(
        db,
        {
          templateId: 'skill',
          changes: {
            title: 'Rust 系统编程',
            goal: '独立完成一个 CLI 工具',
            startDate: '2026-12-18',
            targetDate: '2027-01-18',
            weeklyGoalMinutes: 300,
            weeklyGoalDays: 4,
          },
        },
        mutate,
      ),
    )
    assert.equal(created.record.title, 'Rust 系统编程')
    assert.equal(created.stages.length, 3)
    assert.deepEqual(
      created.stages.map((s) => s.ordinal),
      [0, 1, 2],
    )

    // Reorder stages cleanly
    const reversed = [created.stages[2].id, created.stages[0].id, created.stages[1].id]
    await tx(pool, (db) => reorderStages(db, { planId: created.record.id, stageIds: reversed }))
    const afterReorder = (await tx(pool, (db) => records(db), false)).filter((r) => r.kind === 'learningStage')
    assert.deepEqual(
      afterReorder.map((s) => s.id),
      reversed,
    )

    // Invalid date range rejected
    await assert.rejects(
      tx(pool, (db) =>
        mutate(db, {
          kind: 'learningPlan',
          op: 'update',
          id: created.record.id,
          version: created.record.version,
          changes: { startDate: '2027-02-01', targetDate: '2027-01-01' },
        }),
      ),
      /不能早于/,
    )

    // Version conflict protection
    const updated = await tx(pool, (db) =>
      mutate(db, {
        kind: 'learningPlan',
        op: 'update',
        id: created.record.id,
        version: created.record.version,
        changes: { status: 'paused' },
      }),
    )
    assert.equal(updated.record.status, 'paused')
    await assert.rejects(
      tx(pool, (db) =>
        mutate(db, {
          kind: 'learningPlan',
          op: 'update',
          id: created.record.id,
          version: created.record.version,
          changes: { status: 'active' },
        }),
      ),
      (e) => e.status === 409,
    )
  } finally {
    await close()
  }
})

test('学习待办复用任务表、支持重复顺延关联、软删除计划保留待办且永久删除解绑待办', async () => {
  const { pool, close } = await fixture()
  try {
    const plan = (
      await tx(pool, (db) =>
        mutate(db, {
          kind: 'learningPlan',
          op: 'create',
          changes: { title: '英语精听计划', goal: '每天精听 30 分钟' },
        }),
      )
    ).record
    const stage = (
      await tx(pool, (db) =>
        mutate(db, {
          kind: 'learningStage',
          op: 'create',
          changes: { planId: plan.id, title: '阶段一：新闻精听' },
        }),
      )
    ).record

    // Create recurring learning task
    const task = (
      await tx(pool, (db) =>
        mutate(db, {
          kind: 'task',
          op: 'create',
          changes: {
            title: '精听 BBC 一篇',
            planDate: '2026-12-18',
            repeatRule: 'daily',
            learningPlanId: plan.id,
            learningStageId: stage.id,
          },
        }),
      )
    ).record
    assert.equal(task.learningPlanId, plan.id)
    assert.equal(task.learningStageId, stage.id)

    // Completing generates next occurrence preserving learningPlanId & learningStageId
    await tx(pool, (db) =>
      mutate(db, { kind: 'task', op: 'complete', id: task.id, version: task.version }),
    )
    await tx(pool, (db) => generateRecurringTasks(db, new Date('2026-12-19T01:00:00Z')))
    const allTasks = (await tx(pool, (db) => records(db), false)).filter((r) => r.kind === 'task')
    assert.equal(allTasks.length, 2)
    assert.ok(allTasks.every((t) => t.learningPlanId === plan.id && t.learningStageId === stage.id))

    // Add learning entry with attachment & verify URL check
    await assert.rejects(
      tx(pool, (db) =>
        mutate(db, {
          kind: 'learningEntry',
          op: 'create',
          changes: {
            planId: plan.id,
            stageId: stage.id,
            title: '非法链接',
            studiedOn: '2026-12-18',
            evidenceUrl: 'javascript:alert(1)',
          },
        }),
      ),
      /格式|http/,
    )

    const entry = (
      await tx(pool, (db) =>
        mutate(db, {
          kind: 'learningEntry',
          op: 'create',
          changes: {
            planId: plan.id,
            stageId: stage.id,
            taskId: task.id,
            title: '第 1 篇精听笔记',
            entryType: 'both',
            studiedOn: '2026-12-18',
            durationMinutes: 35,
            evidenceText: '完成逐句听写并核对原文',
            evidenceUrl: 'https://example.com/notes/1',
            reflection: '连读部分还需加强',
          },
          files: [{ path: 'notes.txt', bytes: Buffer.from('bbc notes'), size: 9 }],
        }),
      )
    ).record
    assert.equal(entry.attachments.length, 1)

    // Soft-delete plan keeps tasks intact, restore reports live links
    const deleted = (
      await tx(pool, (db) =>
        mutate(db, { kind: 'learningPlan', op: 'delete', id: plan.id, version: plan.version }),
      )
    ).record
    const restored = (
      await tx(pool, (db) =>
        mutate(db, { kind: 'learningPlan', op: 'restore', id: plan.id, version: deleted.version }),
      )
    ).record
    assert.deepEqual(restored.restoredLinks, { stages: 1, tasks: 2, entries: 1, cards: 0 })

    // Purging plan requires handling stages and entries first, then unlinks tasks without deleting them
    const deletedAgain = (
      await tx(pool, (db) =>
        mutate(db, { kind: 'learningPlan', op: 'delete', id: plan.id, version: restored.version }),
      )
    ).record
    await assert.rejects(
      tx(pool, (db) =>
        mutate(db, {
          kind: 'learningPlan',
          op: 'purge',
          id: plan.id,
          version: deletedAgain.version,
          confirm: plan.id,
        }),
      ),
      /学习阶段/,
    )

    // Soft-delete & purge stage + entry, then purge plan
    const delStage = (
      await tx(pool, (db) => mutate(db, { kind: 'learningStage', op: 'delete', id: stage.id, version: stage.version }))
    ).record
    await tx(pool, (db) =>
      mutate(db, { kind: 'learningStage', op: 'purge', id: stage.id, version: delStage.version, confirm: stage.id }),
    )
    const delEntry = (
      await tx(pool, (db) => {
        // entry version bumped when stage was purged? Let's fetch fresh version
        return get(db, 'learningEntry', entry.id).then((fresh) =>
          mutate(db, { kind: 'learningEntry', op: 'delete', id: entry.id, version: fresh.version }),
        )
      })
    ).record
    await tx(pool, (db) =>
      mutate(db, { kind: 'learningEntry', op: 'purge', id: entry.id, version: delEntry.version, confirm: entry.id }),
    )
    await tx(pool, (db) =>
      mutate(db, {
        kind: 'learningPlan',
        op: 'purge',
        id: plan.id,
        version: deletedAgain.version,
        confirm: plan.id,
      }),
    )
    const remainingTasks = (await tx(pool, (db) => records(db), false)).filter((r) => r.kind === 'task')
    assert.equal(remainingTasks.length, 2)
    assert.ok(remainingTasks.every((t) => t.learningPlanId === null && t.learningStageId === null))
  } finally {
    await close()
  }
})

test('本地进度摘要与下一步建议准确计算真实数据且不重复统计已关联的专注时长', () => {
  const plan = { id: 'p1', status: 'active' }
  const stages = [
    { id: 's1', planId: 'p1', title: '阶段一', ordinal: 0, status: 'active', createdAt: '2026-12-01' },
  ]
  const tasks = [
    { id: 't1', learningPlanId: 'p1', learningStageId: 's1', title: '逾期练习', status: 'active', planDate: '2026-12-16' },
    { id: 't2', learningPlanId: 'p1', learningStageId: 's1', title: '已完成任务', status: 'completed', planDate: '2026-12-15' },
  ]
  const entries = [
    {
      id: 'e1',
      planId: 'p1',
      stageId: 's1',
      focusSessionId: 'f1',
      entryType: 'reflection',
      studiedOn: '2026-12-14',
      durationMinutes: 25,
      reflection: '写了一些心得',
    },
  ]
  const focusSessions = [
    { id: 'f1', planId: 'p1', status: 'completed', elapsedSeconds: 1500, endedAt: '2026-12-14T10:00:00Z' },
    { id: 'f2', planId: 'p1', status: 'completed', elapsedSeconds: 1800, endedAt: '2026-12-18T02:00:00Z' },
  ]
  const summary = computePlanSummary(plan, stages, tasks, entries, focusSessions, '2026-12-18')
  assert.equal(summary.completedTasks, 1)
  assert.equal(summary.totalTasks, 2)
  assert.equal(summary.overdueCount, 1)
  assert.equal(summary.evidenceCount, 0)
  assert.equal(summary.reflectionCount, 1)
  // 25 min from entry e1 (f1 not double-counted) + 30 min from unlogged f2 = 55
  assert.equal(summary.totalMinutes, 55)
  assert.equal(summary.nextSteps[0].kind, 'overdue_task')
  assert.equal(summary.nextSteps[1].kind, 'add_evidence')
})
