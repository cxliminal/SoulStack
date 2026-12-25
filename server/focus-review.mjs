import { z } from 'zod'
import { focusDay } from '../shared/learning.mjs'
import { changeRecordFiles, cleanupOrphanAttachments } from './attachments.mjs'
import { one, check } from './db.mjs'
import { markFocusTask, resolveFocusLinks } from './focus.mjs'
import { learningEntryFields } from './learning.mjs'
import { mutate } from './store.mjs'

const id = z.uuid().toLowerCase()
const source = id.nullish()
const fields = learningEntryFields.shape
const input = z.strictObject({
  id,
  version: z.number().int().nonnegative(),
  taskId: source,
  projectId: source,
  planId: source,
  stageId: source,
  title: fields.title,
  evidenceText: fields.evidenceText.default(''),
  evidenceUrl: fields.evidenceUrl.default(''),
  reflection: fields.reflection.default(''),
  nextStep: z.string().trim().max(2000).default(''),
  syncLearning: z.boolean().default(false),
  removeAttachmentIds: z
    .array(id)
    .refine((ids) => new Set(ids).size === ids.length)
    .default([]),
})

async function completed(db, sessionId, lock = false) {
  check(id.safeParse(sessionId).success, '专注编号无效。')
  const session = await one(db, 'SELECT * FROM focus_sessions WHERE id=$1' + (lock ? ' FOR UPDATE' : ''), [
    sessionId,
  ])
  check(session, '该专注不存在。', 404)
  check(session.status === 'completed', '只能复盘已结束的专注。', 409)
  return session
}

async function readReview(db, sessionId) {
  return (
    (await one(
      db,
      `SELECT r.*,COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id',a.id,'path',a.path,'size',a.size) ORDER BY u."linkedAt",u.ordinal)
      FROM focus_review_uploads u JOIN attachments a ON a.id=u."attachmentId"
      WHERE u."sessionId"=r."sessionId"
    ),'[]') AS attachments FROM focus_reviews r WHERE r."sessionId"=$1`,
      [sessionId],
    )) ?? null
  )
}

export async function getFocusReview(db, sessionId) {
  const session = await completed(db, sessionId)
  return { review: await readReview(db, sessionId), entryId: session.loggedEntryId }
}

// Files are immutable. The learning entry gets its own list of links to the
// same original bytes. Editing either record never alters the other's files.
async function copyLearningEntry(db, session, review) {
  check(!session.loggedEntryId, '这次专注已有学习记录，请在学习计划中查看。', 409)
  check(session.planId, '请先选择学习计划，或只保存专注记录。', 409)
  const minutes = Math.round(session.elapsedSeconds / 60)
  check(minutes <= 1440, '本次专注超过学习记录的 24 小时上限，请只保存专注记录。', 409)
  const task =
    session.taskId &&
    (await one(db, 'SELECT id FROM tasks WHERE id=$1 AND "deletedAt" IS NULL', [session.taskId]))
  const stage =
    session.stageId &&
    (await one(db, 'SELECT id FROM learning_stages WHERE id=$1 AND "deletedAt" IS NULL AND "planId"=$2', [
      session.stageId,
      session.planId,
    ]))
  const { record, receipt } = await mutate(db, {
    kind: 'learningEntry',
    op: 'create',
    changes: {
      planId: session.planId,
      taskId: task?.id ?? null,
      stageId: stage?.id ?? null,
      focusSessionId: session.id,
      studiedOn: focusDay(session),
      durationMinutes: session.elapsedSeconds >= 60 ? minutes : null,
      entryType: 'both',
      title: review.title,
      evidenceText: review.evidenceText,
      evidenceUrl: review.evidenceUrl,
      reflection: review.reflection,
    },
  })
  if (review.attachments.length) {
    await db.query(
      `INSERT INTO learning_entry_uploads("entryId","attachmentId",ordinal)
      SELECT $1,"attachmentId",row_number() OVER (ORDER BY "linkedAt",ordinal)-1
      FROM focus_review_uploads WHERE "sessionId"=$2`,
      [record.id, session.id],
    )
    // Keep history and undo's attachment-change check consistent with the
    // manual upload path without loading the originals back into memory.
    await db.query(`UPDATE receipts SET after=jsonb_set(after,'{attachments}',$2::jsonb) WHERE id=$1`, [
      receipt.id,
      JSON.stringify(review.attachments.map((file) => ({ ...file, proposalId: null }))),
    ])
  }
  return record.id
}

export async function saveFocusReview(db, raw, files = []) {
  const result = input.safeParse(raw)
  check(
    result.success,
    result.error?.issues[0].path[0] === 'evidenceUrl'
      ? '参考链接需以 http:// 或 https:// 开头。'
      : '请检查专注复盘的标题、内容和关联。',
  )
  const data = result.data
  const session = await completed(db, data.id, true)
  const old = await readReview(db, session.id)
  check((old?.version ?? 0) === data.version, '复盘已在其他窗口保存，请重新打开后再编辑。', 409)
  const links = await resolveFocusLinks(db, data, session)
  if (Object.keys(links).some((key) => links[key] !== session[key])) {
    await db.query(
      `UPDATE focus_sessions SET "taskId"=$2,"projectId"=$3,"planId"=$4,"stageId"=$5,
      version=version+1,"updatedAt"=now() WHERE id=$1`,
      [session.id, links.taskId, links.projectId, links.planId, links.stageId],
    )
    if (links.taskId && !session.taskId) await markFocusTask(db, { ...session, ...links })
  }
  await db.query(
    `INSERT INTO focus_reviews ("sessionId",title,"evidenceText","evidenceUrl",reflection,"nextStep")
    VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT ("sessionId") DO UPDATE SET
      title=EXCLUDED.title,"evidenceText"=EXCLUDED."evidenceText","evidenceUrl"=EXCLUDED."evidenceUrl",
      reflection=EXCLUDED.reflection,"nextStep"=EXCLUDED."nextStep",version=focus_reviews.version+1,"updatedAt"=now()`,
    [session.id, data.title, data.evidenceText, data.evidenceUrl, data.reflection, data.nextStep],
  )
  const removed = data.removeAttachmentIds
  if (removed.length) {
    const deleted = await db.query(
      'DELETE FROM focus_review_uploads WHERE "sessionId"=$1 AND "attachmentId"=ANY($2::uuid[])',
      [session.id, removed],
    )
    check(deleted.rowCount === removed.length, '附件已变化，请重新打开专注记录。', 409)
    await cleanupOrphanAttachments(db, removed)
  }
  if (files.length) await changeRecordFiles(db, 'focusReview', session, files, [])
  const review = await readReview(db, session.id)
  const entryId = data.syncLearning
    ? await copyLearningEntry(db, { ...session, ...links }, review)
    : session.loggedEntryId
  return { review, entryId }
}
