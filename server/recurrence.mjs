import { DateTime } from 'luxon'
import { check, local, one, zone } from './db.mjs'
import { nextDate } from '../shared/recurrence.mjs'
import { autoReminderPlan } from '../shared/auto-reminders.mjs'
import { DEFAULT_HOLIDAY_CONFIG, isChineseWorkday } from '../shared/holidays.mjs'

const day = (date) => DateTime.fromISO(date, { zone })
const shift = (date, days) => day(date).plus({ days }).toISODate()
const offset = (value, date) => (value ? day(value.slice(0, 10)).diff(day(date), 'days').days : null)
const copied = [
  'title',
  'description',
  'priority',
  'tags',
  'estimateMinutes',
  'notifyChannelIds',
  'autoRemind',
  'planTime',
]

export function validateRecurrence(before, changes, holidayCfg = null) {
  const { repeatScope, seriesVersion, repeatRule } = changes
  const active = before?.seriesActive && before.status === 'active'
  if (active) {
    if (changes.status === 'completed' && Object.keys(changes).length === 1) return
    check(repeatScope, '请选择仅修改这次还是整个系列。')
    check(seriesVersion === before.seriesVersion, '重复系列已更新，请重新打开核对。', 409)
    check(repeatRule === undefined || repeatScope === 'series', '更改重复规则需要选择整个系列。')
    check(changes.status !== 'completed' || repeatScope === 'once', '一次只能完成当前待办。')
    check(changes.planDate !== null || repeatRule === null, '重复待办需要计划日期。')
  } else {
    check(!repeatScope && !seriesVersion, '这条待办已不在进行中的系列内，请重新打开。', 409)
    check(!before?.seriesId || repeatRule === undefined, '历史记录不能重新设定系列规则。')
  }
  if (repeatRule)
    check((changes.status || before?.status || 'active') === 'active', '已完成或已取消的待办无法设置重复。')
  const rule = repeatRule === undefined ? before?.repeatRule : repeatRule
  if (repeatRule || (repeatScope === 'series' && changes.planDate && rule)) {
    const plan = changes.planDate || before?.planDate
    check(plan && changes.planDate !== null, '请先选择第一次的计划日期。')
    check(rule !== 'weekdays' || day(plan).weekday <= 5, '请选择周一至周五的计划日期。')
    check(
      rule !== 'cn_workdays' || isChineseWorkday(plan, holidayCfg || DEFAULT_HOLIDAY_CONFIG),
      '请选择中国法定工作日作为首次计划日期。',
    )
  }
}

// The template never includes files, execution status, per-occurrence exceptions or audit data.
function templateFor(previous, data, plan) {
  const template = { ...previous }
  for (const key of copied) if (key in data) template[key] = data[key]
  if ('dueDate' in data) template.dueOffset = offset(data.dueDate, plan)
  if ('remindAt' in data) {
    template.reminderOffset = offset(data.remindAt, plan)
    template.clock = data.remindAt?.slice(11) || null
  }
  return template
}
function datesFor(t, plan) {
  return {
    planDate: plan,
    dueDate: t.dueOffset == null ? null : shift(plan, t.dueOffset),
    remindAt: t.clock ? shift(plan, t.reminderOffset) + 'T' + t.clock : null,
  }
}

export function generationDay(series, plan) {
  const task = {
    ...series.template,
    ...datesFor(series.template, plan),
    repeatRule: series.rule,
    learningPlanId: series.learningPlanId,
  }
  const first = autoReminderPlan(task, { includePast: true })[0]?.time
  return [plan, task.remindAt?.slice(0, 10), first?.slice(0, 10)].filter(Boolean).sort()[0]
}
function schedule(series, current, floor, holidayCfg = null) {
  if (!series.active || series.rule.startsWith('after:')) return [null, null]
  const date = nextDate(series.rule, series.anchor, floor && floor > current ? floor : current, holidayCfg)
  check(date && date.length === 10, '重复日期超出可用范围。')
  return [date, generationDay(series, date)]
}

async function begin(db, before, data, today, holidayCfg = null) {
  const item = { ...before, ...data }
  if (!data.remindAt && (before?.reminder?.status !== 'pending' || day(before.remindAt) <= local()))
    item.remindAt = null
  const template = templateFor({}, item, item.planDate)
  template.effectiveAt = Date.now()
  const series = {
    active: true,
    anchor: item.planDate,
    rule: item.repeatRule,
    template,
    learningPlanId: item.learningPlanId,
  }
  const row = await one(
    db,
    `INSERT INTO task_series(rule,anchor,template,"projectId","learningPlanId","learningStageId","nextDate","generateOn")
    VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [
      series.rule,
      series.anchor,
      template,
      item.projectId || null,
      item.learningPlanId || null,
      item.learningStageId || null,
      ...schedule(series, series.anchor, shift(today, -1), holidayCfg),
    ],
  )
  Object.assign(data, { seriesId: row.id, seriesIndex: 1, occurrenceDate: series.anchor })
}

// The head is the last generated ordinal. Reopening or restoring an older task
// cannot advance it a second time. All callers hold the same transaction lock.
async function advance(db, series, plan, save, holidayCfg = null) {
  const t = series.template
  const next = schedule(series, plan, null, holidayCfg)
  const updated = await one(
    db,
    `UPDATE task_series SET "headIndex"="headIndex"+1,
    "nextDate"=$2,"generateOn"=$3,version=version+1 WHERE id=$1 AND "headIndex"=$4 AND active RETURNING "headIndex"`,
    [series.id, ...next, series.headIndex],
  )
  check(updated, '重复系列已变化，请重新检查。', 409)
  const effectiveAt = series.rule.startsWith('after:') ? Date.now() : t.effectiveAt
  await save(
    db,
    {
      title: t.title,
      description: t.description || '',
      priority: t.priority || null,
      tags: t.tags ?? [],
      estimateMinutes: t.estimateMinutes ?? null,
      notifyChannelIds: t.notifyChannelIds ?? null,
      autoRemind: t.autoRemind !== false,
      planTime: t.planTime ?? null,
      projectId: series.projectId,
      learningPlanId: series.learningPlanId || null,
      learningStageId: series.learningStageId || null,
      seriesId: series.id,
      seriesIndex: updated.headIndex,
      repeatRule: series.rule,
      occurrenceDate: plan,
      ...datesFor(t, plan),
    },
    null,
    effectiveAt,
  )
}

async function editSeries(db, s, before, data, save, today, holidayCfg = null) {
  const cancel = data.status === 'cancelled'
  const stop = cancel || data.repeatRule === null
  const newPlan = data.planDate || before.occurrenceDate
  const reanchor = !stop && (data.planDate || (data.repeatRule && data.repeatRule !== s.rule))
  const oldTemplate = s.template
  if (!stop) {
    if (reanchor) {
      s.anchor = newPlan
      data.occurrenceDate = newPlan
    }
    s.rule = data.repeatRule || s.rule
    s.template = templateFor(s.template, data, data.planDate || before.planDate)
    if (reanchor || 'remindAt' in data) s.template.effectiveAt = Date.now()
    if ('projectId' in data) s.projectId = data.projectId
    if ('learningPlanId' in data) s.learningPlanId = data.learningPlanId
    if ('learningStageId' in data) s.learningStageId = data.learningStageId
  } else s.active = false

  // Apply only explicitly edited fields to open later occurrences. Preserve
  // completed/cancelled history, even if a past occurrence was reopened.
  const later = await db.query(
    `SELECT t.id,"seriesIndex",t.status,"deletedAt","occurrenceDate","planDate","dueDate",
      to_char(r."scheduledAt" AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD"T"HH24:MI') AS "remindAt"
    FROM tasks t LEFT JOIN reminders r ON r."taskId"=t.id AND r.status!='void'
    WHERE "seriesId"=$1 AND "seriesIndex">$2 ORDER BY "seriesIndex"`,
    [s.id, before.seriesIndex],
  )
  let plan = newPlan
  let index = before.seriesIndex
  for (const task of later.rows) {
    if (reanchor) {
      while (index < task.seriesIndex) {
        plan = nextDate(s.rule, s.anchor, plan, holidayCfg)
        index++
      }
    } else plan = task.occurrenceDate
    if (task.deletedAt || task.status !== 'active') continue
    const update = {}
    if (cancel) update.status = 'cancelled'
    else {
      for (const k of [...copied, 'projectId', 'learningPlanId', 'learningStageId', 'repeatRule'])
        if (k in data) update[k] = data[k]
      if (!stop) {
        const oldDates = datesFor(oldTemplate, task.occurrenceDate)
        const exception = task.planDate !== task.occurrenceDate
        const dates = datesFor(s.template, exception ? task.planDate : plan)
        if (reanchor) {
          update.occurrenceDate = plan
          if (!exception) update.planDate = plan
        }
        for (const k of ['dueDate', 'remindAt']) {
          if (k in data || (reanchor && !exception && task[k] === oldDates[k])) update[k] = dates[k]
        }
      }
    }
    if (Object.keys(update).length) await save(db, update, task.id, Date.now())
  }
  const next =
    stop || reanchor || 'remindAt' in data
      ? schedule(s, plan, shift(today, -1), holidayCfg)
      : [s.nextDate, s.nextDate && generationDay(s, s.nextDate)]
  await db.query(
    `UPDATE task_series SET active=$2, rule=$3, anchor=$4,template=$5,"projectId"=$6,
    "learningPlanId"=$7,"learningStageId"=$8,"nextDate"=$9,"generateOn"=$10,version=version+1 WHERE id=$1`,
    [
      s.id,
      s.active,
      s.rule,
      s.anchor,
      s.template,
      s.projectId,
      s.learningPlanId || null,
      s.learningStageId || null,
      ...next,
    ],
  )
}

export async function applyRecurrence(db, before, data, save, holidayCfg = null) {
  const scope = data.repeatScope
  delete data.repeatScope
  delete data.seriesVersion
  if (!before?.seriesId) {
    if (data.repeatRule) await begin(db, before, data, local().toISODate(), holidayCfg)
    return
  }
  if (!before.seriesActive) return
  const series = await one(db, 'SELECT * FROM task_series WHERE id=$1 FOR UPDATE', [before.seriesId])
  const today = local().toISODate()
  if (scope === 'series') return editSeries(db, series, before, data, save, today, holidayCfg)
  const finished = data.deletedAt || ['completed', 'cancelled'].includes(data.status)
  if (
    before.status === 'active' &&
    !before.deletedAt &&
    finished &&
    before.seriesIndex === series.headIndex
  ) {
    const base = data.completedAt
      ? DateTime.fromJSDate(data.completedAt, { zone }).toISODate()
      : [before.occurrenceDate, today].sort().at(-1)
    await advance(
      db,
      series,
      series.nextDate || nextDate(series.rule, series.anchor, base, holidayCfg),
      save,
      holidayCfg,
    )
  } else {
    await db.query('UPDATE task_series SET version=version+1 WHERE id=$1', [series.id])
  }
}

// Generate fixed schedules even when the previous item is still open. A reminder
// before its planned day brings the generation date forward. Catch up in batches.
export async function generateDue(db, now, save, holidayCfg = null) {
  const today = DateTime.fromJSDate(now, { zone }).toISODate()
  const failed = []
  for (let i = 0; i < 16; i++) {
    const series = await one(
      db,
      `SELECT * FROM task_series WHERE active AND "generateOn" <= $1 AND id <> ALL($2::uuid[])
      ORDER BY "generateOn",id LIMIT 1 FOR UPDATE`,
      [today, failed],
    )
    if (!series) break
    await db.query('SAVEPOINT generate_one')
    try {
      await advance(db, series, series.nextDate, save, holidayCfg)
    } catch (error) {
      await db.query('ROLLBACK TO SAVEPOINT generate_one')
      failed.push(series.id)
      console.error('重复待办生成失败', series.id, error.code || error.name)
    }
    await db.query('RELEASE SAVEPOINT generate_one')
  }
}
