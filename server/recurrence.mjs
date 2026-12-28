import { DateTime } from 'luxon'
import { check, local, one, zone } from './db.mjs'
import {
  intervalHours,
  lastHourlyStart,
  nextDate,
  nextHourly,
  reminderOffsetMinutes,
} from '../shared/recurrence.mjs'
import { autoReminderPlan } from '../shared/auto-reminders.mjs'
import { DEFAULT_HOLIDAY_CONFIG, isChineseWorkday } from '../shared/holidays.mjs'

const day = (date) => DateTime.fromISO(date, { zone })
const minute = "yyyy-MM-dd'T'HH:mm"
const slot = (date, clock) => (date && clock ? date + 'T' + clock : date)
const original = (task) => slot(task.occurrenceDate, task.occurrenceTime)
const occurrence = (plan) => ({ occurrenceDate: plan.slice(0, 10), occurrenceTime: plan.slice(11) || null })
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
  'repeatUntil',
]

export function validateRecurrence(before, changes, holidayCfg = null) {
  const { repeatScope, seriesVersion, repeatRule } = changes
  const settingRule = repeatRule !== undefined || 'repeatUntil' in changes
  const active = before?.seriesActive && before.status === 'active'
  if (active) {
    if (changes.status === 'completed' && Object.keys(changes).length === 1) return
    check(repeatScope, '请选择仅修改这次还是整个系列。')
    check(seriesVersion === before.seriesVersion, '重复系列已更新，请重新打开核对。', 409)
    check(!settingRule || repeatScope === 'series', '更改重复规则需要选择整个系列。')
    check(changes.status !== 'completed' || repeatScope === 'once', '一次只能完成当前待办。')
    check(changes.planDate !== null || repeatRule === null, '重复待办需要计划日期。')
  } else {
    check(!repeatScope && !seriesVersion, '这条待办已不在进行中的系列内，请重新打开。', 409)
    check(!before?.seriesId || !settingRule, '历史记录不能重新设定系列规则。')
  }
  if (repeatRule)
    check((changes.status || before?.status || 'active') === 'active', '已完成或已取消的待办无法设置重复。')
  const rule = repeatRule === undefined ? before?.repeatRule : repeatRule
  if (intervalHours(rule) && (active || repeatRule)) {
    const item = { ...before, ...changes }
    if (!item.planTime && item.remindAt && item.remindAt.slice(0, 10) === item.planDate)
      changes.planTime = item.planTime = item.remindAt.slice(11)
    check(item.planDate && item.planTime, '按小时重复需要首次计划日期和时间。')
    if (item.repeatUntil) {
      check(slot(item.planDate, item.planTime) <= item.repeatUntil, '重复结束时间不能早于计划时间。')
      // On a series move a pending alarm may shift with the plan. Its
      // template offset is available only once the series is locked.
      const movingAlarm =
        repeatScope === 'series' &&
        before?.occurrenceTime &&
        before.reminder?.status === 'pending' &&
        !('remindAt' in changes) &&
        (changes.planDate || changes.planTime)
      check(movingAlarm || !item.remindAt || item.remindAt <= item.repeatUntil, '提醒不能晚于重复结束时间。')
      if (changes.repeatUntil) check(item.repeatUntil >= local().toFormat(minute), '重复结束时间已过。')
    }
  } else {
    check(!changes.repeatUntil, '仅按小时重复的待办可以设置重复结束时间。')
    if (repeatRule !== undefined && before?.repeatUntil) changes.repeatUntil = null
  }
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
function templateFor(previous, data, plan, hourly) {
  const template = { ...previous }
  for (const key of copied) if (key in data) template[key] = data[key]
  if ('dueDate' in data) template.dueOffset = offset(data.dueDate, plan)
  if ('remindAt' in data) {
    if (hourly) {
      template.reminderMinutes = reminderOffsetMinutes(slot(plan, template.planTime), data.remindAt)
      delete template.reminderOffset
      delete template.clock
    } else {
      template.reminderOffset = offset(data.remindAt, plan)
      template.clock = data.remindAt?.slice(11) || null
      delete template.reminderMinutes
    }
  }
  return template
}
function datesFor(t, plan) {
  const [planDate, planTime] = plan.split('T')
  const remindAt = planTime
    ? t.reminderMinutes == null
      ? null
      : day(plan).plus({ minutes: t.reminderMinutes }).toFormat(minute)
    : t.clock
      ? shift(plan, t.reminderOffset) + 'T' + t.clock
      : null
  return {
    planDate,
    planTime: planTime || t.planTime || null,
    dueDate: t.dueOffset == null ? null : shift(planDate, t.dueOffset),
    remindAt,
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
// A calendar rule wakes on a day. An interval wakes when the preceding
// occurrence starts, so only one upcoming task needs to be queued.
function schedule(series, current, now = null, holidayCfg = null) {
  if (!series.active || series.rule.startsWith('after:')) return [null, null, null, null]
  const hours = intervalHours(series.rule)
  if (hours) {
    const until = series.template.repeatUntil
    const lower = now && now.toFormat(minute) > current ? now.toFormat(minute) : current
    const next = nextHourly(
      series.rule,
      current,
      lower,
      lastHourlyStart(until, series.template.reminderMinutes),
    )
    if (!next) {
      check(until, '重复日期超出可用范围。')
      // Keep the last task editable as part of the series until the end minute passes.
      const expiry = day(until).plus({ minutes: 1 })
      return [null, expiry.toISODate(), null, expiry.toFormat('HH:mm')]
    }
    const lead = Math.min(0, series.template.reminderMinutes || 0)
    const wake = day(next).minus({ hours }).plus({ minutes: lead })
    return [next.slice(0, 10), wake.toISODate(), next.slice(11), wake.toFormat('HH:mm')]
  }
  const floor = now?.minus({ days: 1 }).toISODate()
  const date = nextDate(series.rule, series.anchor, floor && floor > current ? floor : current, holidayCfg)
  check(date && date.length === 10, '重复日期超出可用范围。')
  return [date, generationDay(series, date), null, null]
}

async function begin(db, before, data, now, holidayCfg = null) {
  const item = { ...before, ...data }
  if (!data.remindAt && (before?.reminder?.status !== 'pending' || day(before.remindAt) <= local()))
    item.remindAt = null
  const hourly = intervalHours(item.repeatRule)
  const plan = slot(item.planDate, hourly && item.planTime)
  const template = templateFor({}, item, item.planDate, hourly)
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
    `INSERT INTO task_series(rule,anchor,template,"projectId","learningPlanId","learningStageId",
      "nextDate","generateOn","nextTime","generateTime")
    VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
    [
      series.rule,
      series.anchor,
      template,
      item.projectId || null,
      item.learningPlanId || null,
      item.learningStageId || null,
      ...schedule(series, plan, now, holidayCfg),
    ],
  )
  Object.assign(data, { seriesId: row.id, seriesIndex: 1, ...occurrence(plan) })
}

// The head is the last generated ordinal. Reopening or restoring an older task
// cannot advance it a second time. All callers hold the same transaction lock.
async function advance(db, series, plan, save, holidayCfg = null) {
  const t = series.template
  const next = schedule(series, plan, null, holidayCfg)
  const updated = await one(
    db,
    `UPDATE task_series SET "headIndex"="headIndex"+1,
    "nextDate"=$2,"generateOn"=$3,"nextTime"=$4,"generateTime"=$5,version=version+1
    WHERE id=$1 AND "headIndex"=$6 AND active RETURNING "headIndex"`,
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
      projectId: series.projectId,
      learningPlanId: series.learningPlanId || null,
      learningStageId: series.learningStageId || null,
      seriesId: series.id,
      seriesIndex: updated.headIndex,
      repeatRule: series.rule,
      repeatUntil: t.repeatUntil ?? null,
      ...occurrence(plan),
      ...datesFor(t, plan),
    },
    null,
    effectiveAt,
  )
}

async function editSeries(db, s, before, data, save, now, holidayCfg = null) {
  const cancel = data.status === 'cancelled'
  const stop = cancel || data.repeatRule === null
  const rule = data.repeatRule || s.rule
  const hourly = intervalHours(rule)
  const wasHourly = intervalHours(s.rule)
  const reanchor = !stop && (data.planDate || rule !== s.rule || (hourly && data.planTime))
  const newPlan = slot(
    data.planDate || before.occurrenceDate,
    hourly && (data.planTime || before.occurrenceTime || before.planTime),
  )
  const oldTemplate = s.template
  const changedAlarm = 'remindAt' in data
  if (!stop) {
    if (reanchor) {
      s.anchor = newPlan.slice(0, 10)
      Object.assign(data, occurrence(newPlan))
      if (
        hourly &&
        wasHourly &&
        newPlan !== original(before) &&
        !changedAlarm &&
        before.reminder?.status === 'pending' &&
        before.remindAt === datesFor(oldTemplate, original(before)).remindAt
      ) {
        const shifted = datesFor(oldTemplate, newPlan).remindAt
        check(day(shifted) > now, '调整后的提醒时间已过。')
        data.remindAt = shifted
      }
    }
    s.rule = rule
    const templateData =
      !!hourly !== !!wasHourly
        ? { planTime: before.planTime, remindAt: before.remindAt, ...data }
        : { ...data }
    if (hourly) templateData.planTime = newPlan.slice(11)
    s.template = templateFor(s.template, templateData, data.planDate || before.planDate, hourly)
    const alarm = 'remindAt' in data ? data.remindAt : before.remindAt
    check(!alarm || !s.template.repeatUntil || alarm <= s.template.repeatUntil, '提醒不能晚于重复结束时间。')
    if (reanchor || 'remindAt' in data) s.template.effectiveAt = Date.now()
    if ('projectId' in data) s.projectId = data.projectId
    if ('learningPlanId' in data) s.learningPlanId = data.learningPlanId
    if ('learningStageId' in data) s.learningStageId = data.learningStageId
  } else s.active = false

  // Apply only explicitly edited fields to open later occurrences. Preserve
  // completed/cancelled history, even if a past occurrence was reopened.
  const later = await db.query(
    `SELECT t.id,"seriesIndex",t.status,"deletedAt","occurrenceDate","occurrenceTime","planDate","planTime","dueDate",
      to_char(r."scheduledAt" AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD"T"HH24:MI') AS "remindAt"
    FROM tasks t LEFT JOIN reminders r ON r."taskId"=t.id AND r.status!='void'
    WHERE "seriesId"=$1 AND "seriesIndex">$2 ORDER BY "seriesIndex"`,
    [s.id, before.seriesIndex],
  )
  let plan = newPlan
  let index = before.seriesIndex
  const through = lastHourlyStart(s.template.repeatUntil, s.template.reminderMinutes)
  for (const task of later.rows) {
    if (reanchor) {
      while (index < task.seriesIndex) {
        plan = hourly ? nextHourly(s.rule, plan) : nextDate(s.rule, s.anchor, plan, holidayCfg)
        check(plan, '重复日期超出可用范围。')
        index++
      }
    } else plan = original(task)
    if (task.deletedAt || task.status !== 'active') continue
    const update = {}
    if (cancel || (!stop && through && plan > through)) update.status = 'cancelled'
    else {
      for (const k of [...copied, 'projectId', 'learningPlanId', 'learningStageId', 'repeatRule'])
        if (k in data) update[k] = data[k]
      if (!stop) {
        const oldDates = datesFor(oldTemplate, original(task))
        const exception =
          task.planDate !== task.occurrenceDate ||
          (task.occurrenceTime && task.planTime !== task.occurrenceTime)
        const dates = datesFor(s.template, exception ? slot(task.planDate, hourly && task.planTime) : plan)
        if (reanchor) {
          Object.assign(update, occurrence(plan))
          if (!exception) {
            update.planDate = dates.planDate
            if (hourly || wasHourly) update.planTime = dates.planTime
          } else if (hourly) delete update.planTime
        }
        for (const k of ['dueDate', 'remindAt']) {
          const explicit = k === 'remindAt' ? changedAlarm : k in data
          if (explicit || (reanchor && !exception && task[k] === oldDates[k])) update[k] = dates[k]
        }
        const until = s.template.repeatUntil
        if (
          until &&
          (slot(update.planDate || task.planDate, update.planTime || task.planTime) > until ||
            ('remindAt' in update ? update.remindAt : task.remindAt) > until)
        )
          update.status = 'cancelled'
      }
    }
    if (Object.keys(update).length) await save(db, update, task.id, Date.now())
  }
  const next =
    stop || reanchor || 'remindAt' in data || 'repeatUntil' in data
      ? schedule(s, plan, now, holidayCfg)
      : [
          s.nextDate,
          hourly ? s.generateOn : s.nextDate && generationDay(s, s.nextDate),
          s.nextTime,
          s.generateTime,
        ]
  await db.query(
    `UPDATE task_series SET active=$2, rule=$3, anchor=$4,template=$5,"projectId"=$6,
    "learningPlanId"=$7,"learningStageId"=$8,"nextDate"=$9,"generateOn"=$10,
    "nextTime"=$11,"generateTime"=$12,version=version+1 WHERE id=$1`,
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
    if (data.repeatRule) await begin(db, before, data, local(), holidayCfg)
    return
  }
  if (!before.seriesActive) return
  const series = await one(db, 'SELECT * FROM task_series WHERE id=$1 FOR UPDATE', [before.seriesId])
  const now = local()
  if (scope === 'series') return editSeries(db, series, before, data, save, now, holidayCfg)
  const finished = data.deletedAt || ['completed', 'cancelled'].includes(data.status)
  if (
    before.status === 'active' &&
    !before.deletedAt &&
    finished &&
    before.seriesIndex === series.headIndex &&
    (series.nextDate || series.rule.startsWith('after:')) &&
    (!series.template.repeatUntil || now.toFormat(minute) <= series.template.repeatUntil)
  ) {
    const base = data.completedAt
      ? DateTime.fromJSDate(data.completedAt, { zone }).toISODate()
      : [before.occurrenceDate, now.toISODate()].sort().at(-1)
    await advance(
      db,
      series,
      slot(series.nextDate, series.nextTime) || nextDate(series.rule, series.anchor, base, holidayCfg),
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
  const at = DateTime.fromJSDate(now, { zone })
  const today = at.toISODate()
  const failed = []
  for (let i = 0; i < 16; i++) {
    const series = await one(
      db,
      `SELECT * FROM task_series WHERE active AND "generateOn" <= $1 AND id <> ALL($2::uuid[])
      AND ("generateOn" < $1 OR "generateTime" IS NULL OR "generateTime" <= $3)
      ORDER BY "generateOn","generateTime" NULLS FIRST,id LIMIT 1 FOR UPDATE`,
      [today, failed, at.toFormat('HH:mm')],
    )
    if (!series) break
    await db.query('SAVEPOINT generate_one')
    try {
      const hours = intervalHours(series.rule)
      const until = series.template.repeatUntil
      if (until && at.toFormat(minute) > until) {
        await db.query(
          `UPDATE task_series SET active=false,"nextDate"=NULL,"generateOn"=NULL,
          "nextTime"=NULL,"generateTime"=NULL,version=version+1 WHERE id=$1`,
          [series.id],
        )
      } else {
        let plan = slot(series.nextDate, series.nextTime)
        // Resume at the latest relevant interval after sleep, without creating
        // a backlog of hourly tasks or shifting the original cadence.
        if (hours) {
          const offset = series.template.reminderMinutes
          const through = lastHourlyStart(until, offset)
          const reference = at.minus({ minutes: Math.min(0, offset || 0) })
          const latest = through && day(through) < reference ? day(through) : reference
          if (plan < latest.toFormat(minute))
            plan = nextHourly(series.rule, plan, latest.minus({ hours }).toFormat(minute), through)
        }
        await advance(db, series, plan, save, holidayCfg)
      }
    } catch (error) {
      await db.query('ROLLBACK TO SAVEPOINT generate_one')
      failed.push(series.id)
      console.error('重复待办生成失败', series.id, error.code || error.name)
    }
    await db.query('RELEASE SAVEPOINT generate_one')
  }
}
