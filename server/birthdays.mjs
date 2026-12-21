import { DateTime } from 'luxon'
import { z } from 'zod'
import { local, zone, check, one } from './db.mjs'
import { parseContactDate, birthdayInYear, nextBirthday } from '../shared/contact-dates.mjs'

export const alertRules = z
  .array(
    z.strictObject({
      days: z.number().int().min(0).max(365),
      time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
    }),
  )
  .max(32)
  .refine((rows) => new Set(rows.map((r) => r.days + '/' + r.time)).size === rows.length)

const activeBirthdays = `FROM person_field_values v JOIN person_fields f ON f.id=v."fieldId"
  JOIN people p ON p.id=v."personId" CROSS JOIN birthday_config c
  WHERE f.type='birthday' AND NOT f.archived AND p."deletedAt" IS NULL`

const asLocal = (now) => DateTime.fromMillis(+now, { zone })
const sqlTime = (time) => DateTime.fromISO(time, { zone }).toFormat("yyyy-MM-dd'T'HH:mm")

// A lunar year may straddle two Gregorian years. Include the previous lunar
// year and enough future years for reminders as early as 365 days ahead.
export function birthdayPlan(value, alerts, now) {
  const date = parseContactDate(value)
  if (!date || !alerts.length) return []
  const start = asLocal(now).startOf('minute')
  const result = []
  for (let year = start.year - 1; year <= start.year + 3; year++) {
    if (date.year && year < date.year) continue
    const birthday = birthdayInYear(date, year)
    if (!birthday || birthday < start.toISODate()) continue
    for (const { days, time } of alerts) {
      const scheduled = DateTime.fromISO(birthday + 'T' + time, { zone }).minus({ days })
      if (scheduled >= start) result.push({ birthday, days, scheduledAt: scheduled.toUTC().toISO() })
    }
  }
  return result.sort((a, b) => a.scheduledAt.localeCompare(b.scheduledAt))
}

export async function guardBirthdayDelivery(db, personId = null, fieldId = null, defaultsOnly = false) {
  const sending = await one(
    db,
    `SELECT 1 FROM birthday_reminders r JOIN person_field_values v USING ("personId","fieldId")
    WHERE status='sending' AND ($1::uuid IS NULL OR r."personId"=$1) AND ($2::uuid IS NULL OR r."fieldId"=$2)
    AND (NOT $3 OR v.alerts IS NULL) LIMIT 1`,
    [personId, fieldId, defaultsOnly],
  )
  check(!sending, '生日提醒正在投递，请稍后再试。', 409)
}

// Writers reschedule only the affected series. The daily top-up only inserts
// missing events, preserving pending deliveries after sleep or restart.
export async function scheduleBirthdays(
  db,
  { personId = null, fieldId = null, defaultsOnly = false, append = false, now = local() } = {},
) {
  const params = [personId, fieldId, defaultsOnly]
  const scope = ` AND ($1::uuid IS NULL OR v."personId"=$1) AND ($2::uuid IS NULL OR v."fieldId"=$2)
      AND (NOT $3 OR v.alerts IS NULL)`
  if (!append) {
    await guardBirthdayDelivery(db, personId, fieldId, defaultsOnly)
    await db.query(
      `DELETE FROM birthday_reminders r USING person_field_values v
      WHERE r."personId"=v."personId" AND r."fieldId"=v."fieldId" AND r.status='pending'` + scope,
      params,
    )
  }
  const { rows } = await db.query(
    `SELECT v."personId",v."fieldId",v.value,coalesce(v.alerts,c.alerts) AS alerts ${activeBirthdays}` +
      scope,
    params,
  )
  const entries = rows.flatMap(({ personId, fieldId, value, alerts }) =>
    birthdayPlan(value, alerts, now).map((item) => ({ personId, fieldId, ...item })),
  )
  if (entries.length)
    await db.query(
      `INSERT INTO birthday_reminders ("personId","fieldId",birthday,days,"scheduledAt")
    SELECT * FROM jsonb_to_recordset($1) AS r("personId" uuid,"fieldId" uuid,birthday date,days integer,"scheduledAt" timestamptz)
    ON CONFLICT DO NOTHING`,
      [JSON.stringify(entries)],
    )
}

export async function extendBirthdays(db, now) {
  const today = asLocal(now).toISODate()
  const due = await one(
    db,
    'UPDATE birthday_config SET "plannedOn"=$1 WHERE "plannedOn" IS DISTINCT FROM $1 RETURNING id',
    [today],
  )
  if (due) await scheduleBirthdays(db, { append: true, now })
}

export async function setBirthdayDefaults(db, body) {
  const input = z.strictObject({ version: z.number().int().positive(), alerts: alertRules }).safeParse(body)
  check(input.success, '请检查提醒天数和时间，不能重复。')
  const { version, alerts } = input.data
  const before = await one(db, 'SELECT id,alerts,version FROM birthday_config')
  check(before.version === version, '默认提醒已变化，请重新打开。', 409)
  const after = await one(
    db,
    'UPDATE birthday_config SET alerts=$1,version=version+1 RETURNING id,alerts,version',
    [JSON.stringify(alerts)],
  )
  await scheduleBirthdays(db, { defaultsOnly: true })
  await db.query(`UPDATE people SET version=version+1,"updatedAt"=now() WHERE id IN
    (SELECT v."personId" FROM person_field_values v JOIN person_fields f ON f.id=v."fieldId" WHERE f.type='birthday' AND v.alerts IS NULL)`)
  const receipt = await one(
    db,
    `INSERT INTO receipts(actor,kind,op,"targetId",title,before,after)
    VALUES('manual','birthdaySettings','update',$1,'默认生日提醒',$2,$3) RETURNING id`,
    [after.id, before, after],
  )
  return { receipt, record: after }
}

// Only enrich the live page. Dynamic dates do not belong in immutable audit snapshots.
export async function birthdayState(db, records, now) {
  const config = await one(db, 'SELECT id,alerts,version FROM birthday_config')
  const { rows } = await db.query(
    `SELECT r."personId",r."fieldId",r."scheduledAt",r.status,r.error,r.birthday,r.days
    FROM birthday_reminders r WHERE status='pending' OR r."scheduledAt">=$1
    ORDER BY r."scheduledAt"`,
    [now.minus({ days: 14 }).toJSDate()],
  )
  const groups = Map.groupBy(rows, (r) => r.personId + '/' + r.fieldId)
  const birthdays = []
  for (const person of records) {
    if (person.kind !== 'person' || person.deletedAt) continue
    for (const f of person.customFields || []) {
      if (f.archived || f.type !== 'birthday') continue
      const date = parseContactDate(f.value)
      const events = groups.get(person.id + '/' + f.fieldId) || []
      const pending = events.filter((e) => e.status === 'pending')
      const last = events.findLast((e) => e.status !== 'pending')
      f.nextBirthday = date ? nextBirthday(date, now.toISODate()) : null
      f.nextAlert = pending.length ? sqlTime(pending[0].scheduledAt) : null
      birthdays.push({
        personId: person.id,
        fieldId: f.fieldId,
        nextBirthday: f.nextBirthday,
        nextAlert: f.nextAlert,
        upcoming: pending
          .filter((e) => e.birthday === f.nextBirthday)
          .map((e) => ({ days: e.days, time: sqlTime(e.scheduledAt) })),
        last: last && { status: last.status, error: last.error, time: sqlTime(last.scheduledAt) },
      })
    }
  }
  birthdays.sort((a, b) => (a.nextBirthday || 'z').localeCompare(b.nextBirthday || 'z'))
  return {
    birthdaySettings: { id: config.id, version: config.version },
    birthdayDefaults: config.alerts,
    birthdays,
  }
}
