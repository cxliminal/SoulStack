import test from 'node:test'
import assert from 'node:assert/strict'
import { DateTime } from 'luxon'
import { fixture } from './fixture.mjs'
import { tx, one } from '../server/db.mjs'
import { mutate, records } from '../server/store.mjs'
import { chat, decideBatch } from '../server/chat.mjs'
import {
  reviewCard,
  updateReviewConfig,
  convertBlockerToCard,
  reviewState,
  syncReviewAlert,
} from '../server/learning-review.mjs'
import { tick } from '../server/worker.mjs'
import {
  computeNextReview,
  previewIntervals,
  computeLearningAnalytics,
} from '../shared/spaced-repetition.mjs'

test('SM-2 自适应与艾宾浩斯固定曲线调度算法计算准确', () => {
  const today = '2026-12-18'
  const sm2Card = { scheduleMode: 'sm2', easeFactor: 2.5, intervalDays: 0, repetitions: 0, lapses: 0 }
  const r1 = computeNextReview(sm2Card, 'good', today)
  assert.equal(r1.intervalDays, 1)
  assert.equal(r1.nextReviewDate, '2026-12-19')
  assert.equal(r1.repetitions, 1)

  const r2 = computeNextReview({ ...sm2Card, ...r1, lastReviewedAt: today }, 'good', '2026-12-19')
  assert.equal(r2.intervalDays, 6)
  assert.equal(r2.nextReviewDate, '2026-12-25')

  const r3 = computeNextReview({ ...sm2Card, ...r2, lastReviewedAt: '2026-12-19' }, 'again', '2026-12-25')
  assert.equal(r3.intervalDays, 1)
  assert.equal(r3.repetitions, 0)
  assert.equal(r3.lapses, 1)
  assert.equal(r3.easeFactor, 2.3)

  // Ebbinghaus custom steps [1, 3, 10]
  const ebbCard = {
    scheduleMode: 'ebbinghaus',
    ebbinghausSteps: [1, 3, 10],
    ebbinghausIndex: 0,
    repetitions: 0,
    lapses: 0,
    lastReviewedAt: null,
  }
  const e1 = computeNextReview(ebbCard, 'good', today)
  assert.equal(e1.intervalDays, 1)
  const e2 = computeNextReview({ ...ebbCard, ...e1, lastReviewedAt: today }, 'good', '2026-12-19')
  assert.equal(e2.intervalDays, 3)
  assert.equal(e2.ebbinghausIndex, 1)
  const e3 = computeNextReview({ ...ebbCard, ...e2, lastReviewedAt: '2026-12-19' }, 'easy', '2026-12-22')
  assert.equal(e3.intervalDays, 10)
  assert.equal(e3.ebbinghausIndex, 2)
  const preview = previewIntervals(sm2Card, today)
  assert.deepEqual(preview, { again: 1, hard: 1, good: 1, easy: 4 })
})

test('复习卡片刷卡流、复习提醒本机通知（无到期卡自动静默不打扰）与设置回执', async () => {
  const { pool, close } = await fixture()
  try {
    const plan = (
      await tx(pool, (db) =>
        mutate(db, { kind: 'learningPlan', op: 'create', changes: { title: 'Rust 内存模型' } }),
      )
    ).record
    const card = (
      await tx(pool, (db) =>
        mutate(db, {
          kind: 'learningCard',
          op: 'create',
          changes: {
            planId: plan.id,
            title: 'Send 与 Sync 的区别',
            cardType: 'feynman',
            front: '请用一句话解释 Send 和 Sync trait 的区别',
            back: 'Send 表示所有权可跨线程转移，Sync 表示不可变引用可跨线程共享',
            scheduleMode: 'ebbinghaus',
            ebbinghausSteps: [1, 2, 4, 7, 15],
            nextReviewDate: '2026-12-18',
          },
          files: [{ path: 'diagram.txt', bytes: Buffer.from('Send vs Sync'), size: 12 }],
        }),
      )
    ).record
    assert.equal(card.attachments.length, 1)

    // Configure daily review alert to 20:00 Beijing time
    const beforeCfg = (await tx(pool, (db) => reviewState(db), false)).config
    const morning = DateTime.fromISO('2026-12-18T10:00:00', { zone: 'Asia/Shanghai' })
    const savedCfg = await tx(pool, (db) =>
      updateReviewConfig(db, { version: beforeCfg.version, enabled: true, time: '20:00' }, morning),
    )
    assert.equal(savedCfg.receipt.kind, 'learningReviewSettings')

    // At 20:01 Beijing time (= 12:01Z), worker sends daily review notification
    const delivered = []
    await tick(pool, async (m) => delivered.push(m), new Date('2026-12-18T12:01:00Z'))
    assert.equal(delivered.length, 1)
    assert.match(delivered[0].title, /今日有 1 张待复习卡片/)

    // Now review the card on 2026-12-18 -> moves to 2026-12-19
    const reviewed = await tx(pool, (db) =>
      reviewCard(db, { cardId: card.id, version: card.version, rating: 'good' }, morning),
    )
    assert.equal(reviewed.card.nextReviewDate, '2026-12-19')
    assert.equal(reviewed.card.repetitions, 1)

    // Schedule alert for 2026-12-19, then review card early -> alert must void without sending!
    const nextMorning = DateTime.fromISO('2026-12-19T09:00:00', { zone: 'Asia/Shanghai' })
    await tx(pool, (db) => syncReviewAlert(db, nextMorning))
    await tx(pool, (db) =>
      reviewCard(db, { cardId: card.id, version: reviewed.card.version, rating: 'good' }, nextMorning),
    )
    await tick(pool, async (m) => delivered.push(m), new Date('2026-12-19T12:01:00Z'))
    assert.equal(delivered.length, 1)
  } finally {
    await close()
  }
})

test('学习资料进度校验、疑问卡点关联人脉与一键转复习卡片、以及永久删除保护', async () => {
  const { pool, close } = await fixture()
  try {
    const mentor = (
      await tx(pool, (db) => mutate(db, { kind: 'person', op: 'create', changes: { title: '林舟' } }))
    ).record
    const plan = (
      await tx(pool, (db) =>
        mutate(db, { kind: 'learningPlan', op: 'create', changes: { title: '分布式系统入门' } }),
      )
    ).record

    // Reject progressCurrent > progressTotal
    await assert.rejects(
      tx(pool, (db) =>
        mutate(db, {
          kind: 'learningResource',
          op: 'create',
          changes: {
            planId: plan.id,
            title: 'DDIA',
            progressCurrent: 600,
            progressTotal: 500,
          },
        }),
      ),
      /不能大于总进度/,
    )

    const resource = (
      await tx(pool, (db) =>
        mutate(db, {
          kind: 'learningResource',
          op: 'create',
          changes: {
            planId: plan.id,
            recommenderId: mentor.id,
            title: '数据密集型应用系统设计',
            resourceType: 'book',
            unit: '页',
            progressCurrent: 50,
            progressTotal: 550,
          },
        }),
      )
    ).record
    assert.equal(resource.status, 'in_progress')
    assert.equal(resource.recommenderId, mentor.id)

    const blocker = (
      await tx(pool, (db) =>
        mutate(db, {
          kind: 'learningBlocker',
          op: 'create',
          changes: {
            planId: plan.id,
            mentorId: mentor.id,
            title: 'Raft 选主脑裂如何避免？',
            detail: '分区的旧 leader 会不会继续提交？',
          },
        }),
      )
    ).record
    const resolved = (
      await tx(pool, (db) =>
        mutate(db, {
          kind: 'learningBlocker',
          op: 'update',
          id: blocker.id,
          version: blocker.version,
          changes: { status: 'resolved', resolution: '需要多数派投票确认日志提交，少数派无法提交。' },
        }),
      )
    ).record
    assert.ok(resolved.resolvedAt)

    // Convert resolved blocker to a review card
    const converted = await tx(pool, (db) =>
      convertBlockerToCard(
        db,
        { blockerId: blocker.id, cardType: 'mistake' },
        mutate,
        DateTime.fromISO('2026-12-18T10:00:00', { zone: 'Asia/Shanghai' }),
      ),
    )
    assert.equal(converted.record.sourceBlockerId, blocker.id)
    const freshBlocker = await one(pool, 'SELECT "convertedCardId" FROM learning_blockers WHERE id=$1', [
      blocker.id,
    ])
    assert.equal(freshBlocker.convertedCardId, converted.record.id)

    // Plan cannot be purged while card/resource/blocker exist
    const delPlan = (
      await tx(pool, (db) =>
        mutate(db, { kind: 'learningPlan', op: 'delete', id: plan.id, version: plan.version }),
      )
    ).record
    await assert.rejects(
      tx(pool, (db) =>
        mutate(db, {
          kind: 'learningPlan',
          op: 'purge',
          id: plan.id,
          version: delPlan.version,
          confirm: plan.id,
        }),
      ),
      /复习卡片/,
    )
  } finally {
    await close()
  }
})

test('热力图、连续学习天数与 30 天复习正确率统计准确且不重复计入已关联专注', () => {
  const analytics = computeLearningAnalytics({
    today: '2026-12-18',
    days: 14,
    entries: [
      { id: 'e1', planId: 'p1', studiedOn: '2026-12-16', durationMinutes: 30 },
      { id: 'e2', planId: 'p1', studiedOn: '2026-12-17', durationMinutes: 45, focusSessionId: 'f1' },
      { id: 'e3', planId: 'p1', studiedOn: '2026-12-18', durationMinutes: 20 },
    ],
    focusSessions: [
      { id: 'f1', planId: 'p1', status: 'completed', elapsedSeconds: 2700, endedAt: '2026-12-17T08:00:00Z' },
      { id: 'f2', planId: 'p1', status: 'completed', elapsedSeconds: 1800, endedAt: '2026-12-18T02:00:00Z' },
      { id: 'work', taskId: 'ppt', planId: null, status: 'completed', elapsedSeconds: 1500, endedAt: '2026-12-18T03:00:00Z' },
      { id: 'free', planId: null, status: 'completed', elapsedSeconds: 1500, endedAt: '2026-12-15T03:00:00Z' },
    ],
    reviewLogs: [
      { id: 'r1', planId: 'p1', reviewedOn: '2026-12-18', rating: 'good' },
      { id: 'r2', planId: 'p1', reviewedOn: '2026-12-18', rating: 'easy' },
      { id: 'r3', planId: 'p1', reviewedOn: '2026-12-18', rating: 'again' },
    ],
  })
  assert.equal(analytics.cells.length, 14)
  assert.equal(analytics.currentStreak, 3)
  assert.equal(analytics.longestStreak, 3)
  assert.equal(analytics.recallRate30, 67)
  // Dec 17 must be 45 min (f1 not double counted), Dec 18 must be 20 + 30 = 50 min
  assert.equal(analytics.byDay.get('2026-12-17').minutes, 45)
  assert.equal(analytics.byDay.get('2026-12-18').minutes, 50)
})

test('对话批量生成复习卡片、资料与卡点提案并支持批量审批与解决卡点', async () => {
  const { pool, close } = await fixture()
  const now = DateTime.fromISO('2026-12-18T10:00:00', { zone: 'Asia/Shanghai' })
  try {
    const turn = await chat(
      pool,
      { text: '建一个 SQL 优化计划，加资料《高性能 MySQL》共 600 页，出两张索引复习卡，并记录卡点回表成本' },
      async () => ({
        summary: '已生成学习计划、资料、复习卡片与卡点提案，请核对后批量批准。',
        actions: [
          {
            kind: 'learningPlan',
            op: 'create',
            targetId: null,
            evidence: '建一个 SQL 优化计划',
            dependsOn: null,
            changes: { title: 'SQL 性能优化' },
          },
          {
            kind: 'learningResource',
            op: 'create',
            targetId: null,
            evidence: '加资料《高性能 MySQL》共 600 页',
            dependsOn: 0,
            changes: { title: '高性能 MySQL', resourceType: 'book', progressTotal: 600, unit: '页' },
          },
          {
            kind: 'learningCard',
            op: 'create',
            targetId: null,
            evidence: '出两张索引复习卡',
            dependsOn: 0,
            changes: {
              title: '覆盖索引的含义',
              cardType: 'concept',
              front: '什么是覆盖索引？',
              back: '查询所需列全部包含在二级索引中，无需回表查询主键索引。',
            },
          },
          {
            kind: 'learningBlocker',
            op: 'create',
            targetId: null,
            evidence: '记录卡点回表成本',
            dependsOn: 0,
            changes: { title: '回表成本如何评估？' },
          },
        ],
      }),
      now,
    )
    const props = (
      await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1 ORDER BY ordinal', [turn.id])
    ).rows
    const res = await decideBatch(pool, { ids: props.map((p) => p.id), decision: 'approve' })
    assert.ok(res.results.every((r) => r.status === 'executed'))

    const all = await tx(pool, (db) => records(db), false)
    const plan = all.find((r) => r.kind === 'learningPlan')
    const card = all.find((r) => r.kind === 'learningCard')
    const resource = all.find((r) => r.kind === 'learningResource')
    const blocker = all.find((r) => r.kind === 'learningBlocker')
    assert.equal(card.planId, plan.id)
    assert.equal(resource.planId, plan.id)
    assert.equal(blocker.planId, plan.id)

    // Complete/resolve blocker via chat
    const resolveTurn = await chat(
      pool,
      { text: '回表成本如何评估这个卡点已经解决了' },
      async () => ({
        summary: '请确认将卡点标记为已解决。',
        actions: [
          {
            kind: 'learningBlocker',
            op: 'complete',
            targetId: blocker.id,
            evidence: '回表成本如何评估这个卡点已经解决了',
            dependsOn: null,
            changes: {},
          },
        ],
      }),
      now,
    )
    const resolveProps = (
      await pool.query('SELECT * FROM proposals WHERE "conversationId"=$1', [resolveTurn.id])
    ).rows
    await decideBatch(pool, { ids: [resolveProps[0].id], decision: 'approve' })
    const after = (await tx(pool, (db) => records(db), false)).find((r) => r.id === blocker.id)
    assert.equal(after.status, 'resolved')
    assert.ok(after.resolvedAt)
  } finally {
    await close()
  }
})

test('卡点解决与制卡原子提交，重试不重复，删除计划暂停复习，恢复后重新生效，统计覆盖 2000 条以前', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const at = DateTime.fromISO('2026-12-18T20:00:00', { zone: 'Asia/Shanghai' })
  const create = async (kind, changes) =>
    (await tx(pool, (db) => mutate(db, { kind, op: 'create', changes }))).record
  const plan = await create('learningPlan', { title: '综合学习' })
  const blocker = await create('learningBlocker', { planId: plan.id, title: '怎样复习？' })
  const payload = { blockerId: blocker.id, resolve: { version: blocker.version, resolution: '先回想再核对' } }
  const convert = () => tx(pool, (db) => convertBlockerToCard(db, payload, mutate, at))
  const card = (await convert()).record
  assert.equal(card.back, '先回想再核对')
  assert.equal((await convert()).record.id, card.id)
  assert.equal((await one(pool, 'SELECT count(*)::int n FROM learning_cards')).n, 1)
  assert.equal((await one(pool, 'SELECT status FROM learning_blockers')).status, 'resolved')
  await pool.query('DELETE FROM learning_review_alerts')
  await tx(pool, (db) => syncReviewAlert(db, at))
  assert.equal(
    (await one(pool, `SELECT "reviewDate" FROM learning_review_alerts WHERE status='pending'`)).reviewDate,
    at.toISODate(),
  )
  const deleted = (
    await tx(pool, (db) =>
      mutate(db, { kind: 'learningPlan', id: plan.id, op: 'delete', version: plan.version }),
    )
  ).record
  assert.equal(
    (await tx(pool, (db) => records(db), false)).some((r) => r.id === card.id),
    false,
  )
  await assert.rejects(
    tx(pool, (db) => reviewCard(db, { cardId: card.id, version: card.version, rating: 'good' }, at)),
    /回收站/,
  )
  await tx(pool, (db) =>
    mutate(db, { kind: 'learningPlan', id: plan.id, op: 'restore', version: deleted.version }),
  )
  await pool.query(
    `INSERT INTO learning_card_reviews("cardId","planId","reviewedOn",rating)
    SELECT $1,$2,'2026-12-18',CASE WHEN i<=1005 THEN 'again' ELSE 'good' END FROM generate_series(1,2010) i`,
    [card.id, plan.id],
  )
  const { recentLogs, olderLogs } = await tx(pool, (db) => reviewState(db, at), false)
  const stats = computeLearningAnalytics({ today: at.toISODate(), reviewLogs: [...recentLogs, ...olderLogs] })
  assert.equal(stats.reviews30Count, 2010)
  assert.equal(stats.recallRate30, 50)
  assert.equal(stats.byDay.get('2026-12-18').reviewCount, 2010)
})
