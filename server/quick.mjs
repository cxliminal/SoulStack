import { access } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { local, one, tx, zone } from './db.mjs'
import { dayInfo } from '../shared/holidays.mjs'
import { holidayConfig } from './holidays.mjs'
import { focusState } from './focus.mjs'
import { backupConfig } from './backup.mjs'

const execFileAsync = promisify(execFile)
const menubarAppPath = fileURLToPath(new URL('../native/build/Soul Stack Bar.app', import.meta.url))

/**
 * Lightweight summary endpoint for the macOS MenuBar app (<10ms query, no heavy attachment/history blobs).
 */
export async function quickSummary(pool, now = local()) {
  const today = now.setZone(zone).toISODate()
  return tx(
    pool,
    async (db) => {
      const holidays = await holidayConfig(db)
      const focus = await focusState(db, now, { activeOnly: true })
      const backup = await backupConfig(db)
      const { rows: todayTasks } = await db.query(
        `SELECT t.id, t.title, t.status, t.priority, t."planDate", t."dueDate", t.version,
                p.title AS "projectTitle", count(*) OVER ()::int AS total,
                to_char(r."scheduledAt" AT TIME ZONE $2,'YYYY-MM-DD"T"HH24:MI') AS "remindAt"
         FROM tasks t
         LEFT JOIN reminders r ON r."taskId"=t.id AND r.status <> 'void'
         LEFT JOIN projects p ON p.id=t."projectId" AND p."deletedAt" IS NULL
         WHERE t."deletedAt" IS NULL AND t.status='active'
           AND (t."planDate" <= $1 OR t."dueDate" <= $1 OR (r."scheduledAt" AT TIME ZONE $2)::date = $1)
         ORDER BY
           CASE WHEN t."planDate" < $1 OR t."dueDate" < $1 THEN 0 ELSE 1 END,
           CASE t.priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 WHEN 'low' THEN 2 ELSE 3 END,
           r."scheduledAt" ASC NULLS LAST, t."createdAt" ASC, t.id
         LIMIT 8`,
        [today, zone],
      )
      const counts = await one(
        db,
        `SELECT
          (SELECT count(*)::int FROM proposals WHERE status IN ('pending','waiting')) AS "pendingApprovals",
          (SELECT count(*)::int FROM learning_cards c JOIN learning_plans p ON c."planId"=p.id
            WHERE c."deletedAt" IS NULL AND p."deletedAt" IS NULL AND NOT c.suspended AND c."nextReviewDate" <= $1) AS "dueCards"`,
        [today],
      )
      return {
        today,
        dayInfo: dayInfo(today, holidays),
        todayTasks: todayTasks.map(({ total, ...task }) => task),
        todayCount: todayTasks[0]?.total || 0,
        pendingApprovals: counts?.pendingApprovals || 0,
        dueCards: counts?.dueCards || 0,
        focus: focus?.active
          ? {
              id: focus.active.id,
              mode: focus.active.mode,
              focusMode: focus.active.focusMode,
              phase: focus.active.phase,
              status: focus.active.status,
              label: focus.active.label,
              phaseEndsAt: focus.active.phaseEndsAt,
              elapsedSeconds: focus.active.liveElapsedSeconds,
              focusMinutes: focus.active.focusMinutes,
            }
          : null,
        lastBackupAt: backup?.lastBackupAt || null,
        lastBackupStatus: backup?.lastStatus || null,
      }
    },
    false,
  )
}

export async function menubarStatus() {
  if (process.platform !== 'darwin') {
    return {
      supported: false,
      built: false,
      running: false,
      detail: '菜单栏助手仅支持 macOS 13 或更新版本。',
    }
  }
  let built = false
  try {
    await access(menubarAppPath + '/Contents/MacOS/SoulStackBar')
    built = true
  } catch {}
  let running = false
  try {
    const { stdout } = await execFileAsync('/usr/bin/pgrep', ['-x', 'SoulStackBar'], { timeout: 2000 })
    running = Boolean(stdout.trim())
  } catch {}
  return {
    supported: true,
    built,
    running,
    appPath: menubarAppPath,
    defaultHotkey: '⌥⇧ Space',
    detail: !built
      ? '菜单栏助手尚未编译，请运行 bash native/build-menubar.sh。'
      : running
        ? '菜单栏助手正在运行，可在任意应用按 ⌥⇧ Space 快速录入。'
        : '菜单栏助手已就绪但未运行，可执行 npm run menubar -- install 或 start 启动。',
  }
}
