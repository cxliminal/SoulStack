import { DateTime } from 'luxon'
import { z } from 'zod'
import { check, local, one, zone } from './db.mjs'
import {
  computeNextReview,
  REVIEW_RATINGS,
  CARD_TYPES,
  SCHEDULE_MODES,
  normalizeEbbinghausSteps,
} from '../shared/spaced-repetition.mjs'

const uuid = z.uuid()
const clockTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, '请输入 HH:mm 格式的北京时间')

const reviewCardSchema = z.strictObject({
  cardId: uuid,
  version: z.number().int().positive(),
  rating: z.enum(REVIEW_RATINGS),
})

const reviewConfigSchema = z.strictObject({
  version: z.number().int().positive(),
  enabled: z.boolean(),
  time: clockTime,
})

const blockerToCardSchema = z.strictObject({
  blockerId: uuid,
  resolve: z
    .strictObject({ version: z.number().int().positive(), resolution: z.string().trim().min(1).max(8000) })
    .optional(),
  cardType: z.enum(CARD_TYPES).default('mistake'),
  scheduleMode: z.enum(SCHEDULE_MODES).default('sm2'),
  ebbinghausSteps: z.array(z.number().int().min(1).max(3650)).optional(),
  title: z.string().trim().min(1).max(500).optional(),
  front: z.string().trim().min(1).max(4000).optional(),
  back: z.string().trim().min(1).max(8000).optional(),
})

function dtFor(now) {
  return now instanceof Date ? DateTime.fromJSDate(now, { zone }) : now.setZone(zone)
}

export async function reviewState(db, now = local()) {
  const config = await one(
    db,
    'SELECT id, enabled, time, version FROM learning_review_config WHERE singleton=true',
  )
  const history = `FROM learning_card_reviews r JOIN learning_plans p ON p.id=r."planId"
    WHERE p."deletedAt" IS NULL AND r."reviewedOn" <= $1 ORDER BY r."reviewedAt" DESC, r.id DESC`
  const through = dtFor(now).toISODate()
  const { rows: recentLogs } = await db.query(
    `SELECT r.id, "cardId", "planId", rating, "reviewedOn", "intervalBefore", "intervalAfter", "reviewedAt"
     ${history} LIMIT 2000`,
    [through],
  )
  // Preserve recent per-card detail while counting older days without sending every historical review.
  const olderLogs =
    recentLogs.length < 2000
      ? []
      : (
          await db.query(
            `SELECT "planId","reviewedOn",rating,COUNT(*)::int AS count
     FROM (SELECT "planId","reviewedOn",rating ${history} OFFSET 2000) earlier
     GROUP BY "planId","reviewedOn",rating`,
            [through],
          )
        ).rows
  return {
    config: config || { enabled: true, time: '20:00', version: 1 },
    recentLogs,
    olderLogs,
  }
}

export async function syncReviewAlert(db, now = local()) {
  const dt = dtFor(now)
  const today = dt.toISODate()
  const config = await one(db, 'SELECT * FROM learning_review_config WHERE singleton=true FOR UPDATE')
  if (!config) return

  if (!config.enabled) {
    await db.query(`UPDATE learning_review_alerts SET status='void' WHERE status='pending'`)
    return
  }

  const [hour, minute] = config.time.split(':').map(Number)
  const todaySlot = dt.set({ hour, minute, second: 0, millisecond: 0 })
  const targetDate = todaySlot >= dt.startOf('minute') ? today : dt.plus({ days: 1 }).toISODate()
  const targetSlot =
    targetDate === today ? todaySlot : dt.plus({ days: 1 }).set({ hour, minute, second: 0, millisecond: 0 })

  const due = await one(
    db,
    `SELECT count(*)::int AS n FROM learning_cards c JOIN learning_plans p ON p.id=c."planId"
     WHERE p."deletedAt" IS NULL AND c."deletedAt" IS NULL AND NOT c.suspended AND c."nextReviewDate" <= $1`,
    [targetDate],
  )
  // Only void future pending alerts that no longer match; never void already-due alerts waiting for delivery.
  await db.query(
    `UPDATE learning_review_alerts SET status='void'
     WHERE status='pending' AND "scheduledAt" > $3 AND ("reviewDate" <> $1 OR $2 = 0)`,
    [targetDate, due.n, dt.toUTC().toISO()],
  )
  if (due.n > 0) {
    await db.query(
      `INSERT INTO learning_review_alerts("reviewDate", "scheduledAt", status)
       VALUES ($1, $2, 'pending')
       ON CONFLICT ("reviewDate") DO UPDATE
       SET "scheduledAt"=EXCLUDED."scheduledAt",
           status='pending'
       WHERE learning_review_alerts.status IN ('pending','void')
         AND (learning_review_alerts.status='void' OR learning_review_alerts."scheduledAt" IS DISTINCT FROM EXCLUDED."scheduledAt")`,
      [targetDate, targetSlot.toUTC().toISO()],
    )
  }
  await db.query(
    'UPDATE learning_review_config SET "plannedOn"=$1 WHERE singleton=true AND "plannedOn" IS DISTINCT FROM $1',
    [today],
  )
}

export async function updateReviewConfig(db, body, now = local()) {
  const parsed = reviewConfigSchema.safeParse(body)
  check(parsed.success, '请检查复习提醒开关和时间格式（HH:mm）。')
  const { version, enabled, time } = parsed.data
  const before = await one(
    db,
    'SELECT id, enabled, time, version FROM learning_review_config WHERE singleton=true FOR UPDATE',
  )
  check(before, '复习提醒设置未初始化。', 500)
  check(before.version === version, '复习提醒设置已变化，请刷新后重试。', 409)

  const after = await one(
    db,
    `UPDATE learning_review_config SET enabled=$1, time=$2, version=version+1 WHERE singleton=true
     RETURNING id, enabled, time, version`,
    [enabled, time],
  )
  await db.query(`UPDATE learning_review_alerts SET status='void' WHERE status='pending'`)
  await syncReviewAlert(db, now)

  const receipt = await one(
    db,
    `INSERT INTO receipts(actor,kind,op,"targetId",title,before,after)
     VALUES ('manual','learningReviewSettings','update',$1,'每日复习提醒',$2,$3)
     RETURNING id,actor,kind,op,"targetId",title,"proposalId","createdAt"`,
    [after.id, before, after],
  )
  return { config: after, receipt }
}

export async function reviewCard(db, body, now = local()) {
  const parsed = reviewCardSchema.safeParse(body)
  check(parsed.success, '请检查复习提交内容。')
  const { cardId, version, rating } = parsed.data
  const dt = dtFor(now)
  const today = dt.toISODate()
  const nowDate = dt.toJSDate()

  const card = await one(
    db,
    `SELECT c.* FROM learning_cards c JOIN learning_plans p ON p.id=c."planId"
    WHERE c.id=$1 AND p."deletedAt" IS NULL FOR UPDATE OF c`,
    [cardId],
  )
  check(card && !card.deletedAt, '复习卡片不存在或已在回收站。', 404)
  check(!card.suspended, '这张卡片已暂停复习，请先恢复后再复习。', 409)
  check(card.version === version, '卡片已被修改，请刷新后重试。', 409)

  const next = computeNextReview(card, rating, today)
  const updated = await one(
    db,
    `UPDATE learning_cards
     SET "easeFactor"=$2, "intervalDays"=$3, repetitions=$4, lapses=$5,
         "ebbinghausIndex"=$6, "nextReviewDate"=$7, "lastReviewedAt"=$8,
         version=version+1, "updatedAt"=now()
     WHERE id=$1 RETURNING *`,
    [
      card.id,
      next.easeFactor,
      next.intervalDays,
      next.repetitions,
      next.lapses,
      next.ebbinghausIndex,
      next.nextReviewDate,
      nowDate,
    ],
  )
  updated.kind = 'learningCard'

  const review = await one(
    db,
    `INSERT INTO learning_card_reviews("cardId","planId",rating,"reviewedOn","intervalBefore","intervalAfter","reviewedAt")
     VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
    [card.id, card.planId, rating, today, card.intervalDays, next.intervalDays, nowDate],
  )
  await syncReviewAlert(db, now)
  return { card: updated, review }
}

export async function convertBlockerToCard(db, body, mutate, now = local()) {
  const parsed = blockerToCardSchema.safeParse(body)
  check(parsed.success, '请检查转成复习卡片的内容。')
  const { blockerId, cardType, scheduleMode, ebbinghausSteps, title, front, back } = parsed.data
  const dt = dtFor(now)
  const today = dt.toISODate()

  let blocker = await one(
    db,
    `SELECT b.* FROM learning_blockers b JOIN learning_plans p ON p.id=b."planId"
     WHERE b.id=$1 AND p."deletedAt" IS NULL FOR UPDATE OF b`,
    [blockerId],
  )
  check(blocker && !blocker.deletedAt, '卡点记录不存在或已在回收站。', 404)

  const { resolve } = parsed.data
  const existing = await one(
    db,
    `SELECT * FROM learning_cards WHERE "sourceBlockerId"=$1 AND "planId"=$2 AND "deletedAt" IS NULL
      ORDER BY (id=$3) DESC, "createdAt", id LIMIT 1`,
    [blockerId, blocker.planId, blocker.convertedCardId],
  )
  if (resolve && !(existing && blocker.status === 'resolved' && blocker.resolution === resolve.resolution)) {
    blocker = (
      await mutate(db, {
        kind: 'learningBlocker',
        op: 'update',
        id: blocker.id,
        version: resolve.version,
        changes: { status: 'resolved', resolution: resolve.resolution },
      })
    ).record
  }
  if (existing) return { record: { ...existing, kind: 'learningCard' }, reused: true }

  const cardFront =
    front ||
    (blocker.detail && blocker.title.length + blocker.detail.length + 2 <= 4000
      ? `${blocker.title}\n\n${blocker.detail}`
      : blocker.title)
  const cardBack = back || blocker.resolution?.trim() || '（待补充解答）'

  const created = await mutate(db, {
    kind: 'learningCard',
    op: 'create',
    changes: {
      planId: blocker.planId,
      stageId: blocker.stageId || null,
      sourceBlockerId: blocker.id,
      title: title || blocker.title,
      cardType,
      front: cardFront,
      back: cardBack,
      scheduleMode,
      ebbinghausSteps: normalizeEbbinghausSteps(ebbinghausSteps),
      nextReviewDate: today,
    },
  })

  await syncReviewAlert(db, now)
  return created
}

export async function claimReviewAlert(db, now = new Date()) {
  const minute = 60_000
  const day = 24 * 60 * minute
  await db.query(
    `UPDATE learning_review_alerts SET status='unknown', error='投递中断，无法核实送达。请查看通知中心，不会自动重发。'
     WHERE status='sending' AND ("claimedAt" IS NULL OR "claimedAt" < $1)`,
    [new Date(+now - minute)],
  )
  const due = await one(
    db,
    `SELECT a.id, a."reviewDate", a."scheduledAt", c.enabled
     FROM learning_review_alerts a, learning_review_config c
     WHERE c.singleton=true AND a.status='pending' AND a."scheduledAt" <= $1
     ORDER BY a."scheduledAt", a.id LIMIT 1 FOR UPDATE OF a`,
    [now],
  )
  if (!due) return null

  if (!due.enabled) {
    return one(db, `UPDATE learning_review_alerts SET status='void' WHERE id=$1 RETURNING *`, [due.id])
  }

  const countRow = await one(
    db,
    `SELECT count(*)::int AS n FROM learning_cards c JOIN learning_plans p ON p.id=c."planId"
     WHERE p."deletedAt" IS NULL AND c."deletedAt" IS NULL AND NOT c.suspended AND c."nextReviewDate" <= $1`,
    [due.reviewDate],
  )
  if (countRow.n === 0) {
    return one(db, `UPDATE learning_review_alerts SET status='void' WHERE id=$1 RETURNING *`, [due.id])
  }

  const late = +now - Date.parse(due.scheduledAt)
  if (late > day) {
    return one(
      db,
      `UPDATE learning_review_alerts SET status='missed', error='超过 24 小时，未补发。' WHERE id=$1 RETURNING *`,
      [due.id],
    )
  }
  const row = await one(
    db,
    `UPDATE learning_review_alerts SET status='sending', "claimedAt"=$2, delayed=$3 WHERE id=$1 RETURNING *`,
    [due.id, now, late > minute],
  )
  return {
    ...row,
    table: 'learning_review_alerts',
    kind: 'learningReview',
    title: `今日有 ${countRow.n} 张待复习卡片`,
    dueCount: countRow.n,
  }
}
