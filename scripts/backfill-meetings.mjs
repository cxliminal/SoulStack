import { connect, migrate } from '../server/db.mjs'
import { backfillHistoricalMeetings } from '../server/meeting-backfill.mjs'

const pool = connect()
try {
  await migrate(pool)
  const stats = await backfillHistoricalMeetings(pool)
  console.log(
    `历史会议回填完成 · ${stats.meetings} 场会议 · 同步 ${stats.notes} 份笔记（新建 ${stats.notesCreated} 份） · ${stats.projectLinks} 个项目关联 · ${stats.conversations} 个会议对话 · ${stats.skipped} 项跳过`,
  )
} finally {
  await pool.end().catch(() => {})
}
