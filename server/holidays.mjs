import { DateTime } from 'luxon'
import { z } from 'zod'
import { check, local, one, zone } from './db.mjs'
import { BUILTIN_HOLIDAYS, HOLIDAY_RELEASE, PREVIEW_YEARS, VERIFIED_YEARS, calendarForLookup, listYearHolidays } from '../shared/holidays.mjs'
import { nextDate } from '../shared/recurrence.mjs'
import { nextOccurrence } from '../shared/automations.mjs'

const isoDate = z.iso.date()
const overrideKind = z.enum(['holiday', 'makeup', 'normal'])

const manageSchema = z.strictObject({
  op: z.enum(['toggle', 'upsert', 'remove', 'import']),
  version: z.number().int().positive().optional(),
  enabled: z.boolean().optional(),
  date: isoDate.optional(),
  kind: overrideKind.optional(),
  name: z.string().trim().max(40).optional(),
  entries: z
    .array(
      z.strictObject({
        date: isoDate,
        kind: overrideKind,
        name: z.string().trim().max(40).default(''),
      }),
    )
    .min(1)
    .max(400)
    .optional(),
})

export async function holidayConfig(db) {
  const cfg =
    (await one(db, 'SELECT enabled, version, "updatedAt" FROM holiday_config WHERE singleton=true')) || {
      enabled: true,
      version: 1,
      updatedAt: null,
    }
  const { rows: overrides } = await db.query(
    'SELECT date, kind, name, "updatedAt" FROM holiday_overrides ORDER BY date ASC',
  )
  return {
    enabled: cfg.enabled,
    version: cfg.version,
    updatedAt: cfg.updatedAt,
    overrides,
    verifiedYears: VERIFIED_YEARS,
    previewYears: PREVIEW_YEARS,
    builtinCount: Object.keys(BUILTIN_HOLIDAYS).length,
  }
}

async function recalcHolidaySchedules(db, cfg, now) {
  const nowDt = now instanceof Date ? DateTime.fromJSDate(now, { zone }) : now.setZone(zone)
  const nowDate = nowDt.toJSDate()
  const calendar = calendarForLookup(cfg)
  const floor = nowDt.minus({ days: 1 }).toISODate()

  // 1) Recalculate active cn_workdays recurring task series
  const { rows: seriesRows } = await db.query(
    `SELECT s.*,
       (SELECT MAX(t."occurrenceDate") FROM tasks t WHERE t."seriesId"=s.id) AS "lastOccurrence"
     FROM task_series s
     WHERE s.active AND s.rule='cn_workdays'
     FOR UPDATE`,
  )
  let updatedSeries = 0
  for (const s of seriesRows) {
    // Preserve the backlog for the catch-up worker. Only ungenerated future
    // slots should move; an already created task may have manual edits.
    if (s.nextDate && s.nextDate < nowDt.toISODate()) continue
    const current = s.lastOccurrence || s.anchor
    const base = floor > current ? floor : current
    const next = nextDate('cn_workdays', s.anchor, base, calendar)
    check(next, '请检查覆盖规则，未来一年没有可用的法定工作日。')
    const offsetDays = Math.min(s.template?.reminderOffset || 0, 0)
    const generateOn = DateTime.fromISO(next, { zone }).plus({ days: offsetDays }).toISODate()
    if (next !== s.nextDate || generateOn !== s.generateOn) {
      await db.query(
        'UPDATE task_series SET "nextDate"=$2, "generateOn"=$3, version=version+1 WHERE id=$1',
        [s.id, next, generateOn],
      )
      updatedSeries++
    }
  }

  // 2) Recalculate active automations with respectHolidays = true
  const { rows: autoRows } = await db.query(
    `SELECT id, rrule, "nextRunAt" FROM automations
     WHERE status='active' AND "deletedAt" IS NULL AND "respectHolidays"=true
     FOR UPDATE`,
  )
  let updatedAutomations = 0
  for (const a of autoRows) {
    const oldMs = a.nextRunAt ? Date.parse(a.nextRunAt) : null
    if (oldMs != null && oldMs <= +nowDate) continue
    const nextRunAt = nextOccurrence(a.rrule, nowDate, zone, {
      anchor: a.nextRunAt, recalculate: true, respectHolidays: true, holidayConfig: calendar,
    })
    if (!nextRunAt) continue
    const newMs = nextRunAt ? nextRunAt.getTime() : null
    if (oldMs !== newMs) {
      await db.query('UPDATE automations SET "nextRunAt"=$2, "updatedAt"=now() WHERE id=$1', [a.id, nextRunAt])
      updatedAutomations++
    }
  }

  return { updatedSeries, updatedAutomations }
}

export async function syncBuiltinHolidays(db, now = local()) {
  const current = await one(db, 'SELECT "builtinRelease" FROM holiday_config WHERE singleton FOR UPDATE')
  if (current?.builtinRelease === HOLIDAY_RELEASE) return
  const counts = await recalcHolidaySchedules(db, await holidayConfig(db), now)
  await db.query('UPDATE holiday_config SET "builtinRelease"=$1, version=version+1, "updatedAt"=now() WHERE singleton', [HOLIDAY_RELEASE])
  return counts
}

export async function manageHolidays(db, body, now = local()) {
  const parsed = manageSchema.safeParse(body)
  check(parsed.success, '请检查节假日设置参数。')
  const { op, version, enabled, date, kind, name, entries } = parsed.data
  if (version !== undefined) {
    const current = await one(db, 'SELECT version FROM holiday_config WHERE singleton FOR UPDATE')
    check(current?.version === version,'节假日设置已变化，请核对最新规则再保存。',409)
  }

  if (op === 'toggle') {
    check(typeof enabled === 'boolean', '请提供开关状态。')
    await db.query(
      `INSERT INTO holiday_config(singleton, enabled, version, "updatedAt")
       VALUES (true, $1, 1, now())
       ON CONFLICT (singleton) DO UPDATE SET enabled=$1, version=holiday_config.version+1, "updatedAt"=now()`,
      [enabled],
    )
  } else if (op === 'upsert') {
    check(date && kind, '请选择日期和类型。')
    await db.query(
      `INSERT INTO holiday_overrides(date, kind, name, "updatedAt")
       VALUES ($1, $2, $3, now())
       ON CONFLICT (date) DO UPDATE SET kind=$2, name=$3, "updatedAt"=now()`,
      [date, kind, name || ''],
    )
    await db.query('UPDATE holiday_config SET version=version+1, "updatedAt"=now() WHERE singleton=true')
  } else if (op === 'remove') {
    check(date, '请选择要移除覆盖的日期。')
    await db.query('DELETE FROM holiday_overrides WHERE date=$1', [date])
    await db.query('UPDATE holiday_config SET version=version+1, "updatedAt"=now() WHERE singleton=true')
  } else if (op === 'import') {
    check(Array.isArray(entries) && entries.length > 0, '请提供有效的节假日列表。')
    check(new Set(entries.map(item=>item.date)).size === entries.length, '列表包含重复日期，请每个日期只保留一条规则。')
    await db.query(`INSERT INTO holiday_overrides(date,kind,name,"updatedAt")
      SELECT date,kind,name,now() FROM jsonb_to_recordset($1) AS rec(date date,kind text,name text)
      ON CONFLICT (date) DO UPDATE SET kind=excluded.kind,name=excluded.name,"updatedAt"=now()`,
      [JSON.stringify(entries)])
    await db.query('UPDATE holiday_config SET version=version+1, "updatedAt"=now() WHERE singleton=true')
  }

  const cfg = await holidayConfig(db)
  const recalculated = await recalcHolidaySchedules(db, cfg, now)
  return {
    holidays: cfg,
    recalculated,
    yearPreview: listYearHolidays((now instanceof Date ? DateTime.fromJSDate(now, { zone }) : now).year, cfg),
  }
}
