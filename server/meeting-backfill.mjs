import { tx } from './db.mjs'
import { createMeetingSummaryConversation, manageMeeting } from './meetings.mjs'
import { syncMeetingTranscriptNote } from './meeting-integrations.mjs'

/**
 * Upgrade meetings created before the meeting integrations were introduced.
 * This is intentionally idempotent and never invokes a model. Existing
 * summaries are preserved while their notes and conversations are completed.
 */
export async function backfillHistoricalMeetings(pool) {
  const stats = { meetings: 0, notes: 0, notesCreated: 0, projectLinks: 0, conversations: 0, skipped: 0 }
  const { rows } = await pool.query(
    `SELECT m.id, m.version, m."taskId", m."projectId", m.summary, m."threadId",
            EXISTS (SELECT 1 FROM meeting_segments s WHERE s."meetingId"=m.id) AS "hasTranscript",
            EXISTS (SELECT 1 FROM conversations c
                      WHERE c."threadId"=m."threadId" AND c.id::text=m.summary->>'conversationId'
                        AND c.selection->>'kind'='meeting-summary'
                        AND c.selection->>'meetingId'=m.id::text AND c.status='ready') AS "hasSummaryTurn"
       FROM meetings m
      WHERE m."deletedAt" IS NULL
      ORDER BY m."startedAt" ASC, m.id`,
  )

  for (const meeting of rows) {
    stats.meetings++
    let current = meeting
    if (!current.projectId && current.taskId) {
      const task = (
        await pool.query(
          `SELECT t."projectId" FROM tasks t JOIN projects p ON p.id=t."projectId"
           WHERE t.id=$1 AND t."deletedAt" IS NULL AND p."deletedAt" IS NULL`,
          [current.taskId],
        )
      ).rows[0]
      if (task?.projectId) {
        const result = await tx(pool, (db) =>
          manageMeeting(db, {
            op: 'update',
            id: current.id,
            version: current.version,
            changes: { projectId: task.projectId },
          }),
        )
        current = { ...current, projectId: result.meeting.projectId, version: result.meeting.version }
        stats.projectLinks++
      }
    }

    if (current.hasTranscript || current.summary) {
      try {
        const note = await syncMeetingTranscriptNote(pool, current.id)
        if (note) stats.notes++
        if (note?.created) stats.notesCreated++
      } catch (error) {
        if (![400, 409, 413].includes(error.status)) throw error
        stats.skipped++
        console.warn(`跳过会议 ${current.id} 的笔记：${error.message}`)
      }
    }

    if (current.summary && !current.hasSummaryTurn) {
      try {
        await createMeetingSummaryConversation(pool, current.id)
        stats.conversations++
      } catch (error) {
        stats.skipped++
        console.warn(`跳过会议 ${current.id} 的历史会议对话：${error.message}`)
      }
    }
  }
  return stats
}
