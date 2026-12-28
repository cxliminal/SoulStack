import { DateTime } from 'luxon'
import { z } from 'zod'
import { check, local, one, tx, zone } from './db.mjs'
import { get, mutate } from './store.mjs'
import { autoProjection, syncAutoReminders } from './auto-reminders.mjs'
import { holidayConfig } from './holidays.mjs'
import { suggestSchedule, PlanningModelError } from './planning-model.mjs'
import { analyzeDay, analyzeDays, clock as formatClock, DEFAULT_HOURS, scheduleTasks } from '../shared/planning.mjs'
import { clockMinute } from '../shared/clock-minute.mjs'

const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/)
const date = z.iso.date().refine((s) => s >= '0001-01-01')
const version = z.int().positive()
const windowFields = { start: time, end: time }
const hoursSchema = z
  .strictObject({
    ...windowFields,
    breakStart: time.or(z.literal('')),
    breakEnd: time.or(z.literal('')),
    workdaysOnly: z.boolean(),
    defaultMinutes: z.int().min(1).max(720),
  })
  .refine(
    (h) =>
      h.start < h.end &&
      ((!h.breakStart && !h.breakEnd) ||
        (h.start < h.breakStart && h.breakStart < h.breakEnd && h.breakEnd < h.end)),
  )
const blockSchema = z
  .strictObject({
    id: z.uuid(),
    version: version.optional(),
    date,
    ...windowFields,
    title: z.string().trim().min(1).max(500).optional(),
    taskId: z.uuid().optional(),
    taskVersion: version.optional(),
    autoRemind: z.boolean().optional(),
    // A dragged block may carry the read-only projection returned by timeBlocks.
    // saveBlock always recalculates the queue from the saved start time.
    autoReminders: z.array(z.unknown()).optional(),
    confirmed: z.array(z.uuid()).max(100).default([]),
  })
  .refine((b) => b.start < b.end && (b.taskId ? !!b.taskVersion : !!b.title))
const previewSchema = z.strictObject({
  from: date,
  days: z.int().min(1).max(14),
  tasks: z
    .array(z.strictObject({ id: z.uuid(), version }))
    .min(1)
    .max(30),
  useAI: z.boolean(),
  instruction: z.string().trim().max(500).default(''),
})
const applySchema = z.strictObject({
  from: date,
  days: z.int().min(1).max(14),
  preferencesVersion: version,
  slots: z
    .array(z.strictObject({ taskId: z.uuid(), taskVersion: version, date, ...windowFields }))
    .min(1)
    .max(30),
})
const undoSchema = z.strictObject({
  blocks: z
    .array(z.strictObject({ id: z.uuid(), version, taskId: z.uuid(), taskVersion: version }))
    .min(1)
    .max(30),
})

function parse(schema, value, message = '请检查日期、时间和待办信息。') {
  const result = schema.safeParse(value)
  check(result.success, message)
  return result.data
}
const clockString = (dt) => dt.setZone(zone).toFormat("yyyy-MM-dd'T'HH:mm")
// Give the user time to review a suggestion before it becomes stale.
export const earliestScheduleTime = (now) => clockString(now.plus({ minutes: 5 }))
export async function timeBlocks(db, day = null) {
  return (
    await db.query(`SELECT b.id,b.version,b."taskId", t.version AS "taskVersion",
    coalesce(t.title,b.title) title, coalesce(t."planDate",b.date) date,
    to_char(b."start",'HH24:MI') "start",to_char(b."end",'HH24:MI') "end",
    coalesce(t."autoRemind", b."autoRemind") AS "autoRemind" ${autoProjection('block')}
    FROM calendar_blocks b LEFT JOIN tasks t ON t.id=b."taskId"
    WHERE (b."taskId" IS NULL OR (t."deletedAt" IS NULL AND t.status<>'cancelled' AND t."planDate" IS NOT NULL))
      AND ($1::date IS NULL OR coalesce(t."planDate",b.date) = $1::date)
    ORDER BY date,"start",b.id`, [day])
  ).rows
}

export async function planningPreferences(db) {
  const { hours, version } = await one(db, 'SELECT hours,version FROM calendar_preferences WHERE singleton')
  return { hours: hours || DEFAULT_HOURS, version }
}

export async function planningSnapshot(db, day = null) {
  const { hours, version } = await planningPreferences(db)
  return {
    blocks: await timeBlocks(db, day),
    hours,
    preferencesVersion: version,
    holidays: await holidayConfig(db),
    meetings: (
      // Include overnight meetings, imports with duration only and active recordings.
      await db.query(
        `SELECT id,title,status,"startedAt","endedAt","durationSeconds" FROM meetings
         WHERE "deletedAt" IS NULL AND "startedAt" IS NOT NULL
           AND ($1::date IS NULL OR (
             "startedAt" < (($1::date + 1)::timestamp AT TIME ZONE $2)
             AND (status = 'recording' OR
                  greatest("endedAt", "startedAt" + "durationSeconds" * interval '1 second') >
                    ($1::date::timestamp AT TIME ZONE $2))
           ))`,
        [day, zone],
      )
    ).rows,
  }
}

const stale = '待办或日程已变化，请刷新后重新安排。'
async function checkedTask(db, id, version) {
  const task = await get(db, 'task', id)
  check(task && task.status === 'active' && !task.deletedAt && task.version === version, stale, 409)
  return task
}
async function moveTask(db, task, planDate) {
  if (task.planDate === planDate) return task
  const changes = { planDate }
  if (task.seriesActive) Object.assign(changes, { repeatScope: 'once', seriesVersion: task.seriesVersion })
  return (await mutate(db, { kind: 'task', op: 'update', id: task.id, version: task.version, changes }))
    .record
}
async function addBlock(
  db,
  { id, date, title, taskId, start, end, autoRemind = true },
  appliedVersion = null,
  addedPlan = false,
) {
  const saved = await one(
    db,
    `INSERT INTO calendar_blocks(id,"taskId",date,title,"start","end","appliedVersion","addedPlan","autoRemind")
    VALUES(coalesce($1,gen_random_uuid()),$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,version`,
    [
      id,
      taskId,
      taskId ? null : date,
      taskId ? null : title,
      start,
      end,
      appliedVersion,
      addedPlan,
      autoRemind,
    ],
  )
  await syncAutoReminders(db, taskId ? 'task' : 'block', taskId || saved.id)
  return saved
}

async function saveBlock(db, block, now) {
  const context = await planningSnapshot(db)
  const { id, version, taskId, taskVersion, date, start, end, title } = block
  const old = context.blocks.find((b) => b.id === id)
  if (version) check(old && old.version === version && (old.taskId || null) === (taskId || null), stale, 409)
  else check(!old && !(await one(db, 'SELECT 1 FROM calendar_blocks WHERE id=$1', [id])), stale, 409)
  const task = taskId ? await checkedTask(db, taskId, taskVersion) : null
  if (task)
    check(
      !context.blocks.some((b) => b.id !== id && b.taskId === taskId),
      '这条待办已有时间块，请调整原安排。',
      409,
    )
  const occupied = analyzeDay({ ...context, date, now }).occupied
  const conflict = occupied.find(
    (b) => b.id !== id && b.start < end && b.end > start && !block.confirmed.includes(b.id),
  )
  check(!conflict, '这个时段已有安排，请重新核对冲突。', 409)
  if (task) await moveTask(db, task, date)
  if (!old) return addBlock(db, block)
  const saved = await one(
    db,
    `UPDATE calendar_blocks SET date=$2,title=$3,"start"=$4,"end"=$5,version=version+1,
      "autoRemind"=coalesce($6,"autoRemind")
    WHERE id=$1 RETURNING id,version`,
    [id, task ? null : date, task ? null : title, start, end, block.autoRemind],
  )
  await syncAutoReminders(db, taskId ? 'task' : 'block', taskId || id)
  return saved
}

function rangeDays({ from, days }) {
  const first = DateTime.fromISO(from, { zone })
  const dates = Array.from({ length: days }, (_, i) => first.plus({ days: i }).toISODate())
  check(dates.at(-1)?.length === 10, '所选日期超过可用范围。')
  return dates
}

// Reserve fixed starts only for this calculation. A linked calendar block
// takes precedence and must never be counted twice.
export function reserveFixedStarts({ blocks = [], hours }, tasks) {
  const reservations = blocks.filter((b) => !b.deletedAt && !b.hidden && b.status !== 'cancelled')
  const booked = new Set(reservations.map((b) => b.taskId))
  const fallback = hours?.defaultMinutes ?? DEFAULT_HOURS.defaultMinutes
  let assumedMinutes = 0
  for (const task of tasks) {
    if (!task.planDate || !task.planTime || booked.has(task.id)) continue
    const start = clockMinute(task.planTime)
    if (!Number.isFinite(start)) continue
    const end = formatClock(Math.min(1439, start + (task.estimateMinutes ?? fallback)))
    reservations.push({
      id: 'fixed-' + task.id,
      taskId: task.id,
      date: task.planDate,
      start: task.planTime,
      end,
    })
    booked.add(task.id)
    if (!task.estimateMinutes) assumedMinutes = fallback
  }
  return { blocks: reservations, booked, assumedMinutes }
}

async function scheduleSnapshot(db, dates, selected) {
  const context = await planningSnapshot(db)
  // Recheck unselected appointments when applying a preview, including when
  // the user deselected a task after generating a multi-task preview.
  const { rows } = await db.query(
    `SELECT id,"planDate","planTime","estimateMinutes" FROM tasks
     WHERE status='active' AND "deletedAt" IS NULL AND "planTime" IS NOT NULL
       AND "planDate" BETWEEN $1 AND $2 AND id <> ALL($3::uuid[])`,
    [dates[0], dates.at(-1), selected],
  )
  const { blocks } = reserveFixedStarts(context, rows)
  return { ...context, blocks }
}

async function preview(pool, body, now, model, signal, resolveSelection) {
  const { tasks: refs, from, days, instruction, useAI } = body
  check(new Set(refs.map((t) => t.id)).size === refs.length, '请移除重复的待办。')
  const dates = rangeDays(body)
  const state = await tx(
    pool,
    async (db) => {
      const context = await scheduleSnapshot(db, dates, refs.map((task) => task.id))
      const tasks = []
      for (const ref of refs) tasks.push(await checkedTask(db, ref.id, ref.version))
      return { ...context, tasks }
    },
    false,
  )
  // Leave a small window for inference and confirmation. No write lock during inference.
  const current = now().setZone(zone)
  const earliest = earliestScheduleTime(current)
  const free = analyzeDays({ ...state, dates, now: earliest }).flatMap((d) => d.free)
  let suggestions = [],
    source = 'local',
    notice = ''
  if (useAI && free.length) {
    try {
      suggestions = await model(pool, {
        tasks: state.tasks,
        free,
        hours: state.hours,
        now: clockString(current),
        instruction,
        signal,
        resolveSelection,
      })
      check(Array.isArray(suggestions) && suggestions.length, '未获得有效建议。')
      source = 'ai'
    } catch (error) {
      if (signal.aborted) return null
      suggestions = []
      notice =
        (error instanceof PlanningModelError ? error.message : 'AI 未返回可用方案。') +
        '已改用本地规则。文字偏好未生效。'
    }
  }
  const result = scheduleTasks({
    ...state,
    today: current.toISODate(),
    now: earliest,
    from,
    days,
    suggestions,
  })
  return {
    ...result,
    from,
    days,
    source,
    notice,
    preferencesVersion: state.preferencesVersion,
    scheduled: result.scheduled.map((s) => ({
      ...s,
      taskVersion: state.tasks.find((t) => t.id === s.taskId).version,
    })),
  }
}

// Revalidate every accepted slot under the workspace lock. Neither a model
// response nor a client preview can bypass working hours or move an existing plan.
async function applySchedule(db, body, now) {
  const { slots, preferencesVersion } = body
  const dates = rangeDays(body)
  const context = await scheduleSnapshot(db, dates, slots.map((slot) => slot.taskId))
  check(preferencesVersion === context.preferencesVersion, '工作时间已变化，请重新生成方案。', 409)
  const tasks = []
  for (const { taskId, taskVersion, date, start, end } of slots) {
    check(dates.includes(date) && start < end, '安排超出所选日期或时间范围。')
    tasks.push(await checkedTask(db, taskId, taskVersion))
  }
  // Replay the proposed times together so collisions within the batch also
  // invalidate the preview. A fallback slot needs new approval.
  const { scheduled } = scheduleTasks({
    ...context,
    now,
    from: body.from,
    days: body.days,
    tasks,
    suggestions: slots,
  })
  check(
    slots.every(({ taskId, date, start, end }, i) => {
      const candidate = scheduled[i]
      return (
        candidate?.taskId === taskId &&
        candidate.date === date &&
        candidate.start === start &&
        candidate.end === end
      )
    }),
    '可用时间或待办已变化，请重新生成方案。',
    409,
  )
  const saved = []
  for (const [i, slot] of slots.entries()) {
    const task = tasks[i]
    const updated = await moveTask(db, task, slot.date)
    const block = await addBlock(db, slot, updated.version, !task.planDate)
    saved.push({ ...block, taskId: task.id, taskVersion: updated.version })
  }
  return { blocks: saved }
}

async function undoSchedule(db, { blocks }) {
  for (const item of blocks) {
    const task = await checkedTask(db, item.taskId, item.taskVersion)
    const removed = await one(
      db,
      `DELETE FROM calendar_blocks
      WHERE id=$1 AND version=$2 AND version=1 AND "taskId"=$3 AND "appliedVersion"=$4 RETURNING "addedPlan"`,
      [item.id, item.version, item.taskId, item.taskVersion],
    )
    check(removed, stale, 409)
    if (removed.addedPlan) await moveTask(db, task, null)
    else await syncAutoReminders(db, 'task', task.id)
  }
  return { removed: blocks.length }
}

export function mountPlanning(
  app,
  pool,
  { clock = local, planningModel = suggestSchedule, resolveSelection } = {},
) {
  const post = (name, schema, fn, message) =>
    app.post('/api/planning/' + name, async (req, res) => {
      const input = parse(schema, req.body, message)
      res.json(await tx(pool, (db) => fn(db, input, clockString(clock()))))
    })
  post(
    'preferences',
    z.strictObject({ hours: hoursSchema, version }),
    async (db, { hours, version }) => {
      const updated = await one(
        db,
        'UPDATE calendar_preferences SET hours=$1,version=version+1 WHERE singleton AND version=$2 RETURNING version',
        [hours, version],
      )
      check(updated, '工作时间已更新，请重新打开设置。', 409)
      return updated
    },
    '请检查工作时段。午休须在工作时间内，默认时长为 1 至 720 分钟。',
  )
  post('block', blockSchema, saveBlock)
  post(
    'remove',
    z.strictObject({ id: z.uuid(), version, taskVersion: version.nullish() }),
    async (db, input) => {
      const b = (await timeBlocks(db)).find((b) => b.id === input.id)
      check(
        b && b.version === input.version && (!b.taskId || b.taskVersion === input.taskVersion),
        stale,
        409,
      )
      check(!b.autoReminders.some((a) => a.status === 'sending'), '自动提醒正在投递，请稍后重试。', 409)
      await db.query('DELETE FROM calendar_blocks WHERE id=$1', [b.id])
      if (b.taskId) await syncAutoReminders(db, 'task', b.taskId)
      return { removed: b.id }
    },
  )
  app.post('/api/planning/preview', async (req, res) => {
    const abort = new AbortController()
    res.once('close', () => abort.abort())
    const result = await preview(
      pool,
      parse(previewSchema, req.body),
      clock,
      planningModel,
      abort.signal,
      resolveSelection,
    )
    if (!abort.signal.aborted) res.json(result)
  })
  post('apply', applySchema, applySchedule)
  post('undo', undoSchema, undoSchedule)
}
