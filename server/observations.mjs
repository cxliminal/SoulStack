import { createHash } from 'node:crypto'
import { DateTime } from 'luxon'
import { z } from 'zod'
import { check, one, tx, zone } from './db.mjs'
import { list, mutate } from './store.mjs'
import { findPatterns, relatedPreferences, observationSource } from './patterns.mjs'
import { holidayConfig } from './holidays.mjs'
import { isChineseWorkday } from '../shared/holidays.mjs'

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const decisionInput = z.strictObject({
  key: z.string().regex(/^[0-9a-f]{64}$/),
  revision: z.string().regex(/^[0-9a-f]{64}$/),
  decision: z.enum(['confirm', 'ignore', 'restore']),
})

// Keep titles and clock times separate from other private fields in the audit snapshots.
// Pick the most recent reminder edit first, so clearing a time invalidates older evidence.
async function recentChanges(db, now) {
  const { rows } = await db.query(
    `
    WITH latest AS (
      SELECT DISTINCT ON ("targetId") id, "targetId", "createdAt", actor,
        after->>'title' AS title, before->>'remindAt' AS old_time, after->>'remindAt' AS new_time
      FROM receipts
      WHERE kind='task' AND op='update' AND "revertedBy" IS NULL
        AND (before->>'remindAt') IS DISTINCT FROM (after->>'remindAt')
        AND "createdAt" BETWEEN $1 AND $2
      ORDER BY "targetId", (after->>'version')::int DESC, "createdAt" DESC, id
    )
    SELECT l.id, l."targetId", l."createdAt",
      json_build_object('title',l.title,'remindAt',l.old_time) AS before,
      json_build_object('title',l.title,'remindAt',l.new_time) AS after
    FROM latest l JOIN tasks t ON t.id=l."targetId"
    WHERE t."deletedAt" IS NULL AND t.status!='cancelled' AND t.title=l.title
      AND l.actor <> 'system'
      AND right(l.old_time,5) <> right(l.new_time,5)
    ORDER BY l."createdAt" DESC, l.id`,
    [now.minus({ days: 60 }).toJSDate(), now.toJSDate()],
  )
  return rows
}

async function focusWindowPatterns(db, now) {
  const cutoff = now.minus({ days: 60 }).toJSDate()
  const { rows } = await db.query(
    `SELECT id, label, "startedAt", "elapsedSeconds"
     FROM focus_sessions
     WHERE status = 'completed' AND "elapsedSeconds" >= 900 AND "startedAt" BETWEEN $1 AND $2
     ORDER BY "startedAt" DESC,id`,
    [cutoff, now.toJSDate()],
  )
  if (rows.length < 4) return []
  const buckets = [
    { id: 'early', label: '清晨（06:00-09:00）', short: '清晨', test: (h) => h >= 6 && h < 9 },
    { id: 'morning', label: '上午（09:00-12:00）', short: '上午', test: (h) => h >= 9 && h < 12 },
    { id: 'afternoon', label: '下午（14:00-18:00）', short: '下午', test: (h) => h >= 14 && h < 18 },
    { id: 'evening', label: '晚间（19:00-23:00）', short: '晚间', test: (h) => h >= 19 && h < 23 },
  ]
  const grouped = new Map(buckets.map((b) => [b.id, { bucket: b, items: [] }]))
  for (const r of rows) {
    const dt = DateTime.fromJSDate(new Date(r.startedAt), { zone })
    const b = buckets.find((x) => x.test(dt.hour))
    if (b) grouped.get(b.id).items.push({ ...r, dt })
  }
  const best = [...grouped.values()].sort((a, b) => b.items.length - a.items.length)[0]
  if (!best || best.items.length < 4 || best.items.length / rows.length < 0.5) return []
  const avgMin = Math.round(best.items.reduce((s, x) => s + Number(x.elapsedSeconds || 0), 0) / best.items.length / 60)
  return [
    {
      dimension: 'focus-window',
      keyParts: ['focus-window', best.bucket.id],
      topic: '深度专注',
      category: 'habit',
      scope: '',
      tags: ['专注', '效率', best.bucket.short],
      title: `我的高效深度专注黄金时段通常在${best.bucket.label}，单次平均约 ${avgMin} 分钟，复杂任务可优先安排在此时段。`,
      summary: `近 60 天内 ${best.items.length}/${rows.length} 次深度专注落在${best.bucket.short}时段`,
      evidence: best.items.slice(0, 6).map((x) => ({
        id: x.id,
        title: `${x.label || '深度专注'}（${Math.round(Number(x.elapsedSeconds) / 60)} 分钟）`,
        createdAt: x.dt.toISO(),
      })),
    },
  ]
}

async function taskCadencePatterns(db, now) {
  const cutoff = now.minus({ days: 60 }).toJSDate()
  const { rows } = await db.query(
    `SELECT id, title, tags, "completedAt", "updatedAt"
     FROM tasks
     WHERE "deletedAt" IS NULL AND status = 'completed' AND array_length(tags, 1) > 0
       AND COALESCE("completedAt", "updatedAt") BETWEEN $1 AND $2
     ORDER BY COALESCE("completedAt", "updatedAt") DESC,id`,
    [cutoff, now.toJSDate()],
  )
  if (rows.length < 4) return []
  const byTag = new Map()
  for (const r of rows) {
    const seen = new Set()
    for (const value of r.tags) {
      const tag = String(value || '').trim()
      const key = tag.normalize('NFKC').toLowerCase()
      if (!tag || seen.has(key)) continue
      seen.add(key)
      if (!byTag.has(key)) byTag.set(key, { tag, items: [] })
      byTag.get(key).items.push(r)
    }
  }
  const results = []
  for (const {tag, items} of [...byTag.values()].sort((a,b)=>b.items.length-a.items.length)) {
    if (items.length < 4) continue
    results.push({
      dimension: 'task-cadence',
      keyParts: ['task-cadence', tag.toLowerCase()],
      topic: tag,
      category: 'context',
      scope: '',
      tags: [tag, '工作重心'],
      title: `近期「${tag}」是我的高频核心事项，规划日程与精力分配时可优先关注。`,
      summary: `近 60 天内已完成 ${items.length} 条带「${tag}」标签的待办`,
      evidence: items.slice(0, 6).map((x) => ({
        id: x.id,
        targetId: x.id,
        title: x.title,
        createdAt: new Date(x.completedAt || x.updatedAt).toISOString(),
      })),
    })
  }
  return results
}

async function learningRhythmPatterns(db, now, holidays) {
  const cutoff = now.minus({ days: 59 }).toISODate()
  const { rows } = await db.query(
    `SELECT e.id, e.title, e."studiedOn", e."durationMinutes"
     FROM learning_entries e JOIN learning_plans p ON p.id=e."planId" AND p."deletedAt" IS NULL
     WHERE e."deletedAt" IS NULL AND e."studiedOn" >= $1 AND e."studiedOn" <= $2
     ORDER BY e."studiedOn" DESC, e."createdAt" DESC, e.id`,
    [cutoff, now.toISODate()],
  )
  const uniqueDays = new Map()
  for (const r of rows) {
    const day = String(r.studiedOn || '').slice(0, 10)
    if (day && !uniqueDays.has(day)) uniqueDays.set(day, r)
  }
  if (uniqueDays.size < 4) return []
  let workdays = 0
  let weekends = 0
  let includesWeekdayOff = false
  for (const day of uniqueDays.keys()) {
    const isWd = holidays ? isChineseWorkday(day, holidays) : DateTime.fromISO(day, { zone }).weekday <= 5
    if (isWd) workdays += 1
    else {
      weekends += 1
      if (DateTime.fromISO(day,{zone}).weekday <= 5) includesWeekdayOff = true
    }
  }
  const totalDays = workdays + weekends
  const dominant = workdays / totalDays >= 0.75 ? '工作日' : weekends / totalDays >= 0.75 ? (includesWeekdayOff ? '休息日' : '周末') : null
  if (!dominant) return []
  const timed = rows.filter((r) => Number(r.durationMinutes) > 0)
  const avgMin = timed.length
    ? Math.round(timed.reduce((s, r) => s + Number(r.durationMinutes), 0) / timed.length)
    : null
  return [
    {
      dimension: 'learning-rhythm',
      keyParts: ['learning-rhythm', dominant],
      topic: '学习节奏',
      category: 'habit',
      scope: dominant,
      tags: ['学习', '节奏'],
      title: avgMin
        ? `我习惯在${dominant}集中进行深度学习，单次投入约 ${avgMin} 分钟。`
        : `我习惯在${dominant}集中推进学习计划。`,
      summary: `近 60 天内 ${dominant === '工作日' ? workdays : weekends}/${totalDays} 个学习日集中在${dominant}`,
      evidence: [...uniqueDays.values()].slice(0, 6).map((x) => ({
        id: x.id,
        title: `${x.title}${x.durationMinutes ? `（${x.durationMinutes} 分钟）` : ''}`,
        createdAt: String(x.studiedOn || '').slice(0, 10),
      })),
    },
  ]
}

async function candidates(db, now) {
  const output = { pending: [], ignored: [] }
  const holidays = await holidayConfig(db)
  const reminderPatterns = findPatterns(await recentChanges(db, now), now, holidays).map((p) => ({
    ...p,
    dimension: 'reminder-time',
    category: 'habit',
  }))
  const focusPats = await focusWindowPatterns(db, now)
  const taskPats = await taskCadencePatterns(db, now)
  const learnPats = await learningRhythmPatterns(db, now, holidays)
  const allPatterns = [...reminderPatterns, ...focusPats, ...taskPats, ...learnPats]
  if (!allPatterns.length) return output
  const { rows } = await db.query(
    'SELECT DISTINCT ON (key) key,id,decision FROM observation_decisions ORDER BY key,id DESC',
  )
  const prior = new Map(rows.map((r) => [r.key, r]))
  const today = now.toISODate()
  const memories = (await list(db, 'memory')).filter(
    (m) =>
      !m.deletedAt &&
      m.status === 'confirmed' &&
      (!m.validFrom || m.validFrom <= today) &&
      (!m.validUntil || today <= m.validUntil),
  )
  for (const pattern of allPatterns) {
    // New evidence of the same habit must not nag again after the user has answered.
    const key = pattern.keyParts
      ? hash(pattern.keyParts)
      : hash(['reminder-time', pattern.topic, pattern.time])
    const last = prior.get(key)
    if (last?.decision === 'confirm' || memories.some((m) => m.title === pattern.title)) continue
    if (pattern.dimension === 'task-cadence' && last?.decision !== 'ignore' &&
      output.pending.filter(p => p.dimension === 'task-cadence').length >= 2) continue
    const related = relatedPreferences(pattern, memories)
      .map(({ id, title, scope, version }) => ({ id, title, scope, version }))
      .sort((a, b) => a.id.localeCompare(b.id))
    const revision = hash([pattern, related, last?.id])
    const { keyParts, ...cleanPattern } = pattern
    output[last?.decision === 'ignore' ? 'ignored' : 'pending'].push({ ...cleanPattern, key, revision, related })
  }
  return output
}

export async function observationState(db, now) {
  const result = await candidates(db, now)
  // Preserve the exact evidence the user reviewed. It should not drift with later edits.
  const { rows } = await db.query(`SELECT d."memoryId",r.id,r."targetId",r."createdAt",
        r.after->>'title' AS title,r.before->>'remindAt' AS "from",r.after->>'remindAt' AS "to"
    FROM observation_decisions d JOIN memories m ON m.id=d."memoryId" AND m."deletedAt" IS NULL
    CROSS JOIN LATERAL unnest(d."receiptIds") WITH ORDINALITY AS src(id, ord)
    JOIN receipts r ON r.id=src.id
    WHERE d.decision='confirm' ORDER BY d.id,src.ord`)
  result.sources = Object.groupBy(rows, (row) => row.memoryId)
  const snapshots = await db.query(`SELECT s."memoryId",s.evidence FROM observation_evidence s
    JOIN memories m ON m.id=s."memoryId" WHERE m."deletedAt" IS NULL`)
  for (const row of snapshots.rows) result.sources[row.memoryId] = row.evidence
  return result
}

export async function decideObservation(pool, body, now) {
  const parsed = decisionInput.safeParse(body)
  check(parsed.success, '请核对记忆建议和操作。')
  const { key, revision, decision } = parsed.data
  return tx(pool, async (db) => {
    const previous = await one(
      db,
      'SELECT decision,"memoryId" FROM observation_decisions WHERE key=$1 AND revision=$2',
      [key, revision],
    )
    if (previous) {
      check(previous.decision === decision, '这条建议已处理，请刷新后核对。', 409)
      return previous
    }
    const options = await candidates(db, now)
    const item = (decision === 'restore' ? options.ignored : options.pending).find((p) => p.key === key)
    check(item && item.revision === revision, '依据或已有偏好发生了变化，请重新核对建议。', 409)
    let memoryId = null
    if (decision === 'confirm') {
      const { title, tags, scope, category = 'habit' } = item
      const { record } = await mutate(
        db,
        { kind: 'memory', op: 'create', changes: { title, tags, scope, category, status: 'confirmed' } },
        null,
        observationSource,
      )
      memoryId = record.id
      if (item.dimension !== 'reminder-time') {
        await db.query('INSERT INTO observation_evidence ("memoryId",evidence) VALUES ($1,$2)',[
          memoryId, JSON.stringify(item.evidence)
        ])
      }
    }
    const receiptIds =
      memoryId && item.dimension === 'reminder-time' ? item.evidence.map((e) => e.id) : []
    return one(
      db,
      `INSERT INTO observation_decisions (key,revision,decision,"memoryId","receiptIds")
      VALUES ($1,$2,$3,$4,$5) RETURNING decision,"memoryId"`,
      [key, revision, decision, memoryId, receiptIds],
    )
  })
}
