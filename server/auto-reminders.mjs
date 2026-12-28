import { DateTime } from 'luxon'
import { zone, check, one } from './db.mjs'
import { autoReminderPlan } from '../shared/auto-reminders.mjs'
import { generationDay } from './recurrence.mjs'

const keys = { task: 'taskId', project: 'projectId', milestone: 'milestoneId', block: 'blockId' }
const at = (time) => DateTime.fromISO(time, { zone }).toUTC().toISO()
const localMinute = (column) => `to_char(a."${column}" AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD"T"HH24:MI')`

export function autoProjection(kind) {
  if (!Object.hasOwn(keys, kind)) return ''
  const source = kind === 'block' ? 'b' : 't'
  return `, COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'id',a.id,'time',${localMinute('scheduledAt')},'eventAt',${localMinute('eventAt')},
    'label',a.label,'minutes',a.minutes,'status',a.status,'scheduledAt',a."scheduledAt",
    'error',a.error,'sentAt',a."sentAt",'delayed',a.delayed) ORDER BY a."scheduledAt")
    FROM auto_reminders a WHERE a."${keys[kind]}"=${source}.id AND a.visible),'[]'::jsonb) AS "autoReminders"`
}

const sources = {
  task: `SELECT t.*, to_char(b.start,'HH24:MI') AS start,
    to_char(r."scheduledAt" AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD"T"HH24:MI') AS "remindAt"
    FROM tasks t LEFT JOIN reminders r ON r."taskId"=t.id AND r.status!='void'
    LEFT JOIN calendar_blocks b ON b."taskId"=t.id WHERE t.id=$1`,
  milestone: `SELECT m.* FROM milestones m JOIN projects p ON m."projectId"=p.id
    WHERE m.id=$1 AND p.status='active' AND p."deletedAt" IS NULL`,
  project: 'SELECT * FROM projects WHERE id=$1',
  block: `SELECT id,date,to_char(start,'HH24:MI') AS start,"autoRemind" FROM calendar_blocks
    WHERE id=$1 AND "taskId" IS NULL`,
}

// Called within the mutation's transaction, also for calendar moves and undo.
// Preserve job IDs and claimed/sent receipts across unrelated edits. A change
// of anchor can withdraw a pending delivery, never resurrect a sent one.
export async function syncAutoReminders(db, kind, id, now = Date.now()) {
  if (!Object.hasOwn(keys, kind)) return
  const key = keys[kind]
  const source = await one(db, sources[kind], [id])
  const record = { ...source, kind }
  const options = { now, block: kind === 'task' && source?.start ? { start: source.start } : null }
  const { rows } = await db.query(
    `SELECT id,"scheduledAt","eventAt",minutes,status FROM auto_reminders
    WHERE "${key}"=$1 AND visible`,
    [id],
  )
  const desired = source ? autoReminderPlan(record, { ...options, includePast: true }) : []
  const previous = rows.find((row) => desired.some((d) => at(d.eventAt) === row.eventAt))
  const plan = !source ? [] : previous ? desired : autoReminderPlan(record, options)
  // If a fallback was queued just before the start, retain it across edits.
  if (
    previous?.minutes === 0 &&
    source.remindAt !== desired[0].eventAt &&
    !plan.some((r) => Date.parse(at(r.time)) > +now)
  )
    plan.push({ eventAt: desired[0].eventAt, time: desired[0].eventAt, minutes: 0, label: '到点提醒' })
  const wanted = new Map(plan.map((r) => [at(r.time), r]))
  for (const row of rows) {
    const match = wanted.get(row.scheduledAt)
    if (match && at(match.eventAt) === row.eventAt) {
      wanted.delete(row.scheduledAt)
      continue
    }
    check(row.status !== 'sending', '自动提醒正在投递，请稍后重试。', 409)
    if (row.status === 'pending') await db.query('DELETE FROM auto_reminders WHERE id=$1', [row.id])
    else await db.query('UPDATE auto_reminders SET visible=false WHERE id=$1', [row.id])
  }
  for (const [scheduledAt, r] of wanted) {
    if (Date.parse(scheduledAt) <= +now) continue
    await db.query(
      `INSERT INTO auto_reminders ("${key}","scheduledAt","eventAt",minutes,label)
      VALUES ($1,$2,$3,$4,$5)
      ON CONFLICT ("taskId","projectId","milestoneId","blockId","scheduledAt")
      DO UPDATE SET visible=true WHERE auto_reminders."eventAt"=excluded."eventAt"`,
      [id, scheduledAt, at(r.eventAt), r.minutes, r.label],
    )
  }
}

// Hidden milestones inherit the parent lifecycle, but ordinary tasks linked
// to a project remain independent, just as they do in the task list.
export async function syncProjectMilestones(db, projectId) {
  const { rows } = await db.query('SELECT id FROM milestones WHERE "projectId"=$1 AND "deletedAt" IS NULL', [
    projectId,
  ])
  for (const { id } of rows) await syncAutoReminders(db, 'milestone', id)
}

export async function backfillAutoReminders(db) {
  if (
    !(await one(
      db,
      'INSERT INTO auto_reminder_migrations VALUES (1) ON CONFLICT DO NOTHING RETURNING version',
    ))
  )
    return
  // Calendar-generated birthday wishes are already covered by the person's
  // schedule. Respect the person's custom timing or explicit opt-out.
  await db.query(`UPDATE tasks t SET "autoRemind"=false
    WHERE t.tags @> ARRAY['生日祝福']::text[] AND EXISTS (
      SELECT 1 FROM people p JOIN person_field_values v ON v."personId"=p.id
      JOIN person_fields f ON f.id=v."fieldId"
      WHERE t.title='祝'||p.title||'生日快乐' AND p."deletedAt" IS NULL
        AND f.type='birthday' AND NOT f.archived)`)
  const { rows } =
    await db.query(`SELECT 'task' kind,t.id FROM tasks t WHERE t.status='active' AND t."deletedAt" IS NULL AND
    (t."planDate" IS NOT NULL OR t."dueDate" IS NOT NULL OR EXISTS
     (SELECT 1 FROM reminders r WHERE r."taskId"=t.id AND r.status='pending'))
    UNION ALL SELECT 'project',id FROM projects WHERE "deletedAt" IS NULL AND status='active' AND "dueDate" IS NOT NULL
    UNION ALL SELECT 'milestone',id FROM milestones WHERE "deletedAt" IS NULL AND status='active' AND "dueDate" IS NOT NULL
    UNION ALL SELECT 'block',id FROM calendar_blocks WHERE "taskId" IS NULL`)
  for (const { id, kind } of rows) await syncAutoReminders(db, kind, id)
  const series = await db.query('SELECT * FROM task_series WHERE active AND "nextDate" IS NOT NULL')
  for (const row of series.rows) {
    if (row.nextTime) continue
    const day = generationDay(row, row.nextDate)
    if (day < row.generateOn)
      await db.query('UPDATE task_series SET "generateOn"=$1 WHERE id=$2', [day, row.id])
  }
}

// Claim under the same transaction lock as task edits. After a long sleep,
// only the most recent still-useful lead for an event should ring.
export async function claimAutoReminder(db, now) {
  await db.query(
    `UPDATE auto_reminders SET status='unknown',
    error='投递中断，无法核实送达。请查看通知中心，不会自动重发。'
    WHERE status='sending' AND ("claimedAt" IS NULL OR "claimedAt"<$1::timestamptz-interval '1 minute')`,
    [now],
  )
  await db.query(
    `UPDATE auto_reminders a SET status='missed',
      error='提醒时机已过，未补发。'
    WHERE a.status='pending' AND a."scheduledAt"<=$1 AND (
      a."scheduledAt"<$1::timestamptz-interval '24 hours' OR
      (a.minutes>=1440 AND a."scheduledAt"<$1::timestamptz-interval '6 hours') OR
      (a.minutes>0 AND (a."eventAt" <= $1 OR
        (a."eventAt" <= $1::timestamptz+interval '1 minute' AND EXISTS (
          SELECT 1 FROM reminders r WHERE r."taskId"=a."taskId" AND r.status='pending'
            AND r."scheduledAt"=a."eventAt")))) OR
      (a.minutes=0 AND a."eventAt" < $1::timestamptz-interval '5 minutes') OR
      (a.minutes=0 AND EXISTS (
        SELECT 1 FROM tasks t WHERE t.id=a."taskId"
        AND t."repeatUntil" < to_char($1::timestamptz AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD"T"HH24:MI'))) OR
      EXISTS (SELECT 1 FROM auto_reminders b WHERE b.visible AND b."eventAt"=a."eventAt"
        AND b."scheduledAt" BETWEEN a."scheduledAt"+interval '1 second' AND $1
        AND coalesce(a."taskId",a."projectId",a."milestoneId",a."blockId")=
            coalesce(b."taskId",b."projectId",b."milestoneId",b."blockId")))`,
    [now],
  )
  const due = await one(
    db,
    `SELECT a.id, coalesce(t.title,p.title,m.title,b.title) title,
      t."notifyChannelIds",m."projectId" AS "parentId"
    FROM auto_reminders a
    LEFT JOIN tasks t ON t.id=a."taskId"
    LEFT JOIN projects p ON p.id=a."projectId"
    LEFT JOIN milestones m ON m.id=a."milestoneId"
    LEFT JOIN projects parent ON parent.id=m."projectId"
    LEFT JOIN calendar_blocks b ON b.id=a."blockId"
    WHERE a.visible AND a.status='pending' AND a."scheduledAt" <= $1 AND (
      (t."autoRemind" AND t.status='active' AND t."deletedAt" IS NULL) OR
      (p."autoRemind" AND p.status='active' AND p."deletedAt" IS NULL) OR
      (m."autoRemind" AND m.status='active' AND m."deletedAt" IS NULL AND parent.status='active' AND parent."deletedAt" IS NULL) OR
      (b."autoRemind" AND b."taskId" IS NULL))
    ORDER BY a."scheduledAt",a.id LIMIT 1 FOR UPDATE OF a`,
    [now],
  )
  if (!due) return null
  const job = await one(
    db,
    `UPDATE auto_reminders SET status='sending',"claimedAt"=$2,
    delayed="scheduledAt"<$2::timestamptz-interval '1 minute' WHERE id=$1 RETURNING *`,
    [due.id, now],
  )
  return { ...job, ...due, table: 'auto_reminders' }
}
