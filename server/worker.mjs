import { DateTime } from 'luxon'
import { one, tx, zone } from './db.mjs'
import { intervalHours } from '../shared/recurrence.mjs'
import { appUrl, notify } from './notify.mjs'
import { createNotificationDispatcher } from './notification-channels.mjs'
import { generateRecurringTasks } from './store.mjs'
import { extendBirthdays } from './birthdays.mjs'
import { claimAutoReminder } from './auto-reminders.mjs'
import { claimFocusAlert } from './focus.mjs'
import { syncReviewAlert, claimReviewAlert } from './learning-review.mjs'
import { executeAutomation } from './automations.mjs'
import { tickBackup } from './backup.mjs'
import { musicDevices } from './music.mjs'
import { runAutomation, listModels as codexModels } from './codex.mjs'
import { modelSettings } from './models.mjs'

const minute = 60_000
const day = 24 * 60 * minute

// Commit the claim before contacting macOS. A restart can never put an
// unacknowledged delivery back into the queue.
async function claim(db, now, birthday = false) {
  const table = birthday ? 'birthday_reminders' : 'reminders'
  await db.query(
    `UPDATE ${table} SET status='unknown', error='投递中断，无法核实送达。请查看通知中心，不会自动重发。'
    WHERE status='sending' AND ("claimedAt" IS NULL OR "claimedAt" < $1)`,
    [new Date(+now - minute)],
  )
  const due = await one(
    db,
    birthday
      ? `SELECT r.id,r."scheduledAt",p.title, r.birthday, r.days
      FROM birthday_reminders r JOIN people p ON p.id=r."personId" JOIN person_fields f ON f.id=r."fieldId"
      WHERE r.status='pending' AND r."scheduledAt" <= $1 AND p."deletedAt" IS NULL
        AND NOT f.archived AND f.type='birthday'
      ORDER BY r."scheduledAt",r.id LIMIT 1 FOR UPDATE OF r`
      : `SELECT r.id, r."scheduledAt", t.title, t."notifyChannelIds", t."repeatRule", t."repeatUntil"
    FROM reminders r JOIN tasks t ON t.id=r."taskId"
    WHERE r.status='pending' AND r."scheduledAt" <= $1
      AND t.status='active' AND t."deletedAt" IS NULL
    ORDER BY r."scheduledAt", r.id LIMIT 1 FOR UPDATE OF r`,
    [now],
  )
  if (!due) return null

  const late = +now - Date.parse(due.scheduledAt)
  const hours = intervalHours(due.repeatRule)
  const expired =
    due.repeatUntil && DateTime.fromJSDate(now, { zone }).toFormat("yyyy-MM-dd'T'HH:mm") > due.repeatUntil
  const superseded = hours && late >= hours * 60 * minute
  if (late > day || expired || superseded) {
    return one(
      db,
      `UPDATE ${table} SET status='missed', error=$2
      WHERE id=$1 RETURNING *`,
      [
        due.id,
        expired
          ? '重复时间已结束，未补发。'
          : superseded
            ? '已进入下一次提醒间隔，未补发。'
            : '超过 24 小时，未补发。',
      ],
    )
  }
  const row = await one(
    db,
    `UPDATE ${table} SET status='sending', "claimedAt"=$2, delayed=$3
    WHERE id=$1 RETURNING *`,
    [due.id, now, late > minute],
  )
  return { ...row, title: due.title, notifyChannelIds: due.notifyChannelIds || null, table }
}

export async function tick(pool, send = notify, now = new Date()) {
  const started = Date.now()
  // A bad recurrence must never block delivery of already scheduled reminders.
  try {
    await tx(pool, (db) => generateRecurringTasks(db, now))
  } catch (error) {
    console.error('生成重复待办失败', error.code || error.name)
  }
  try {
    await tx(pool, (db) => extendBirthdays(db, now))
  } catch (error) {
    console.error('生成生日提醒失败', error.code || error.name)
  }
  try {
    await tx(pool, (db) => syncReviewAlert(db, now))
  } catch (error) {
    console.error('生成复习提醒失败', error.code || error.name)
  }
  const reminder = await tx(
    pool,
    async (db) =>
      (await claimFocusAlert(db, now)) ||
      (await claim(db, now)) ||
      (await claim(db, now, true)) ||
      (await claimReviewAlert(db, now)) ||
      claimAutoReminder(db, now),
  )
  if (reminder?.status !== 'sending') return reminder

  const {
    id,
    title,
    scheduledAt,
    zone = 'Asia/Shanghai',
    delayed,
    table,
    birthday,
    days,
    kind,
    phase,
    minutes,
    dueCount,
    taskId,
    planId,
    personId,
    notifyChannelIds,
  } = reminder
  let status = 'sent',
    error = null
  try {
    let delivery
    const planned = DateTime.fromISO(scheduledAt, { zone }).toFormat('MM月dd日 HH:mm')
    const body = delayed ? '延迟补发 · 原定 ' + planned : '待办提醒 · ' + planned
    if (kind === 'focus') {
      const focusBody =
        phase === 'focus'
          ? `已完成 ${minutes} 分钟专注，可休息或记录心得` + (delayed ? ' · ' + body : '')
          : `${minutes} 分钟休息已结束，可开始下一轮专注` + (delayed ? ' · ' + body : '')
      const url = taskId
        ? appUrl('task/' + taskId)
        : planId
          ? appUrl('learning/' + planId)
          : appUrl('learning')
      delivery = await send({ id, title, body: focusBody, url, scenario: 'focus', now })
    } else if (kind === 'learningReview') {
      delivery = await send({
        id,
        title,
        body: `打开学习模块开始间隔复习（共 ${dueCount} 张到期）` + (delayed ? ' · ' + body : ''),
        url: appUrl('learning/review'),
        scenario: 'learning_review',
        now,
      })
    } else if (birthday) {
      const date = DateTime.fromISO(birthday, { zone }).toFormat('yyyy年M月d日')
      const lead = days === 0 ? '生日当天' : '提前' + days + '天'
      delivery = await send({
        id,
        title: title + '的生日',
        body: date + ' · ' + lead + (delayed ? ' · ' + body : ''),
        url: personId ? appUrl('people/' + personId) : appUrl('people'),
        scenario: 'birthday',
        now,
      })
    } else if (table === 'auto_reminders') {
      const event = DateTime.fromISO(reminder.eventAt, { zone })
      const project = reminder.projectId || reminder.parentId
      const kind = taskId
        ? '待办'
        : reminder.blockId
          ? '时间块'
          : reminder.parentId
            ? '里程碑截止'
            : '项目截止'
      const path = taskId
        ? 'task/' + taskId
        : project
          ? 'project/' + project
          : 'tasks/calendar/' + event.toISODate()
      delivery = await send({
        id,
        title,
        scenario: 'task',
        url: appUrl(path),
        now,
        body: kind + ' · ' + event.toFormat('MM月dd日 HH:mm') + ' · ' + (delayed ? body : reminder.label),
        ...(Array.isArray(notifyChannelIds) ? { channelIds: notifyChannelIds } : {}),
      })
    } else {
      delivery = await send({
        id,
        title,
        body,
        url: taskId ? appUrl('task/' + taskId) : appUrl('tasks'),
        scenario: 'task',
        ...(Array.isArray(notifyChannelIds) ? { channelIds: notifyChannelIds } : {}),
        now,
      })
    }
    if (delivery?.skipped) {
      status = 'skipped'
      error =
        {
          quiet_hours: '免打扰时段，已跳过本次提醒。',
          scenario_disabled: '该场景已静音，未发送。',
          no_enabled_channels: '没有已启用的通知通道，未发送。',
        }[delivery.reason] || '根据通知设置跳过。'
    } else if (delivery?.failedCount > 0) {
      error = `已发出，但有 ${delivery.failedCount} 个通道未确认送达，请查看投递日志。`
    }
  } catch (cause) {
    status = cause.deliveryUnknown ? 'unknown' : 'failed'
    error = cause.message || '无法发送本机通知。'
  }
  const sentAt = status === 'sent' ? new Date(+now + (Date.now() - started)) : null
  return tx(pool, (db) =>
    one(
      db,
      `UPDATE ${table} SET status=$2, "sentAt"=$3, error=$4
    WHERE id=$1 AND status='sending' RETURNING *`,
      [id, status, sentAt, error],
    ),
  )
}

export async function tickAutomations(
  pool,
  { send = notify, now = new Date(), model = runAutomation, resolveSelection = null } = {},
) {
  await pool.query(
    `WITH interrupted AS (
       UPDATE automation_runs
       SET status='failed', error='后台服务中断，未能完成本次自动化运行。', "finishedAt"=now(), "updatedAt"=now()
       WHERE status='running' AND "startedAt" < $1 RETURNING "conversationId", error
     )
     UPDATE conversations c SET status='failed', error=i.error FROM interrupted i
     WHERE c.id=i."conversationId" AND c.status='generating'`,
    [new Date(+now - 10 * minute)],
  )
  // Advance the schedule and persist the run in one transaction.
  return executeAutomation(pool, null, {
    trigger: 'scheduled',
    now,
    model,
    send,
    resolveSelection,
  })
}

export function startWorker(pool) {
  let stopped = false,
    paused = false,
    timer,
    autoTimer,
    running,
    autoRunning,
    lastBackupCheck = 0,
    lastMusicCheck = 0
  const devices = musicDevices(pool)
  const settings = modelSettings(pool, codexModels)
  const dispatch = createNotificationDispatcher(pool)
  async function loop() {
    let processed
    if (!paused) {
      try {
        processed = await tick(pool, dispatch)
      } catch (error) {
        console.error('提醒调度失败', error.code || error.name)
      }
    }
    if (!stopped && !paused) {
      timer = setTimeout(
        () => {
          running = loop()
        },
        processed ? 0 : 2000,
      )
    }
  }
  async function autoLoop() {
    let ran
    if (!paused) {
      try {
        ran = await tickAutomations(pool, {
          send: dispatch,
          resolveSelection: (sel) => settings.resolve(sel),
        })
      } catch (error) {
        console.error('自动化调度失败', error.code || error.name)
      }
      if (!stopped && !paused && Date.now() - lastMusicCheck >= 10 * minute) {
        lastMusicCheck = Date.now()
        try {
          await devices.maintain()
        } catch {
          console.error('音源登录续期暂时不可用，稍后重试。')
        }
      }
      if (!stopped && !paused && Date.now() - lastBackupCheck >= 10 * 60_000) {
        lastBackupCheck = Date.now()
        try {
          await tickBackup(pool)
        } catch (error) {
          console.error('自动备份失败', error.code || error.name)
        }
      }
    }
    if (!stopped && !paused) {
      autoTimer = setTimeout(
        () => {
          autoRunning = autoLoop()
        },
        ran ? 1000 : 5000,
      )
    }
  }
  running = loop()
  autoRunning = autoLoop()
  const stop = async () => {
    stopped = true
    clearTimeout(timer)
    clearTimeout(autoTimer)
    await Promise.allSettled([running, autoRunning])
  }
  stop.pause = async () => {
    paused = true
    clearTimeout(timer)
    clearTimeout(autoTimer)
    await Promise.allSettled([running, autoRunning])
  }
  stop.resume = () => {
    if (stopped || !paused) return
    paused = false
    running = loop()
    autoRunning = autoLoop()
  }
  return stop
}
