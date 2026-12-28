import { containsCredential } from './attachment-privacy.mjs'
import busboy from 'busboy'
import { z } from 'zod'
import { check, one } from './db.mjs'
import { extract } from './extract.mjs'
import { limits, localOnly, validPath } from '../shared/attachments.mjs'

const uploadLimit = limits.total + 3 * 1024 * 1024
const invalidUpload = '附件上传不完整，请重新选择文件。'
const tooLarge = '单个文件最多 64 MB，单次合计最多 128 MB。'
const tooMany = '单次最多添加 500 个文件，请分批发送。'

export async function multipart(req, single = false) {
  const maxRequest = single ? limits.single + 3 * 1024 * 1024 : uploadLimit
  check(!(Number(req.headers['content-length']) > maxRequest), tooLarge, 413)
  let reader
  try {
    reader = busboy({
      headers: req.headers,
      limits: {
        files: single ? 1 : limits.count,
        fields: 1,
        fieldSize: 2 * 1024 * 1024,
        fileSize: limits.single + 1,
      },
    })
  } catch {
    check(false, invalidUpload)
  }
  return new Promise((resolve, reject) => {
    const files = []
    let payload,
      received = 0,
      total = 0,
      failed = false
    function fail(message = invalidUpload, status = 400) {
      if (failed) return
      failed = true
      req.unpipe(reader)
      req.resume()
      reject(Object.assign(new Error(message), { status }))
    }
    reader.on('filesLimit', () => (single ? fail('一次只能预览一个文件。') : fail(tooMany, 413)))
    reader.on('fieldsLimit', () => fail())
    reader.on('field', (name, value, info) => {
      if (name !== 'payload' || info.valueTruncated || payload !== undefined) return fail()
      try {
        payload = JSON.parse(value)
      } catch {
        fail()
      }
    })
    reader.on('file', (name, stream) => {
      stream.on('error', () => fail())
      if (failed || name !== 'files') {
        stream.resume()
        return fail()
      }
      const index = files.length
      files.push(null)
      const chunks = []
      let size = 0
      stream.on('limit', () => fail(tooLarge, 413))
      stream.on('data', (chunk) => {
        if (failed) return
        size += chunk.length
        total += chunk.length
        if (size > limits.single || total > limits.total) return fail(tooLarge, 413)
        chunks.push(chunk)
      })
      stream.on('end', () => {
        if (!failed) files[index] = Buffer.concat(chunks, size)
      })
    })
    reader.on('error', () => fail())
    reader.on('close', () => {
      if (failed) return
      if (
        !files.length ||
        files.some((b) => !b) ||
        !Array.isArray(payload?.paths) ||
        payload.paths.length !== files.length ||
        payload.reuseFrom !== undefined
      )
        return fail()
      const paths = payload.paths
      if (!paths.every(validPath) || new Set(paths).size !== paths.length)
        return fail('附件路径无效或重复，请检查文件名和目录。')
      resolve({ payload, files: files.map((bytes, i) => ({ path: paths[i], bytes, size: bytes.length })) })
    })
    req.on('error', () => fail())
    req.on('aborted', () => fail())
    req.on('data', (chunk) => {
      received += chunk.length
      if (received > maxRequest) fail(tooLarge, 413)
    })
    req.pipe(reader)
  })
}

export async function readRecord(req) {
  const { payload, files } = req.is('multipart/form-data')
    ? await multipart(req)
    : { payload: req.body, files: [] }
  check(payload && typeof payload === 'object' && !Array.isArray(payload), '操作参数无效。')
  check(!('files' in payload || 'attachments' in payload || 'reuseFrom' in payload), invalidUpload)
  if ('paths' in payload && !files.length)
    check(Array.isArray(payload.paths) && !payload.paths.length, invalidUpload)
  const { kind, op, id, version, changes, confirm, removeAttachmentIds } = payload
  return { kind, op, id, version, changes, confirm, removeAttachmentIds, files, requestId: payload.requestId }
}

export async function readChat(req) {
  const { payload, files } = req.is('multipart/form-data')
    ? await multipart(req)
    : { payload: req.body, files: [] }
  check(payload && typeof payload === 'object' && !Array.isArray(payload), '对话参数无效。')
  const { text = '', focusId = null, selection, reuseFrom, threadId = null, channel = 'text' } = payload
  // Never accept client-supplied buffers, attachment ids, modes, or local filesystem paths in JSON.
  check(!('attachments' in payload) && (!('paths' in payload) || files.length), invalidUpload)
  check(channel === 'text' || channel === 'voice', '对话渠道参数无效。')
  if (reuseFrom !== undefined) check(z.uuid().safeParse(reuseFrom).success, '原对话编号无效。')
  const { noteBatchFrom } = payload
  if (noteBatchFrom !== undefined)
    check(
      z.uuid().safeParse(noteBatchFrom).success &&
        threadId &&
        channel === 'text' &&
        !files.length &&
        !focusId &&
        !payload.noteId &&
        !reuseFrom,
      '请在原对话中单独继续导入目录。',
    )
  if (threadId !== null && threadId !== undefined)
    check(z.uuid().safeParse(threadId).success, '对话分组编号无效。')
  const { agentMode = 'readonly', agentEpoch } = payload
  check(['readonly', 'work'].includes(agentMode), '请选择有效的对话方式。')
  if (agentMode === 'work') {
    check(
      channel === 'text' && threadId && !focusId && z.uuid().safeParse(agentEpoch).success,
      '工作助手需要在已授权的文字对话中使用。',
    )
  }
  const { noteId, noteVersion, noteRange } = payload
  if (noteRange !== undefined)
    check(
      noteId &&
        z.strictObject({ from: z.int().nonnegative(), to: z.int().positive() }).safeParse(noteRange)
          .success &&
        noteRange.from < noteRange.to &&
        noteRange.to - noteRange.from <= 32000,
      '请缩短或重新选择正文。',
    )
  if (noteId !== undefined || noteVersion !== undefined)
    check(
      z.uuid().safeParse(noteId).success &&
        z.int().positive().safeParse(noteVersion).success &&
        !focusId &&
        !files.length &&
        !reuseFrom &&
        channel === 'text',
      '请单独选择一篇已保存的笔记。',
    )
  return {
    text,
    focusId,
    selection,
    reuseFrom,
    threadId: threadId || null,
    channel,
    files,
    agentMode,
    agentEpoch,
    ...(payload.approvalRevision !== undefined ? { approvalRevision: payload.approvalRevision } : {}),
    ...(noteBatchFrom ? { noteBatchFrom } : {}),
    ...(noteId ? { noteId, noteVersion, noteRange } : {}),
  }
}

export async function createTurn(db, { text, focusId, files, reuseFrom, threadId = null, channel = 'text' }) {
  const turn = await one(
    db,
    'INSERT INTO conversations(text,"focusId","threadId",channel) VALUES ($1,$2,$3,$4) RETURNING id,"threadId",channel',
    [text, focusId, threadId, channel === 'voice' ? 'voice' : 'text'],
  )
  if (reuseFrom) {
    const prior = (
      await db.query(
        'SELECT a.id,a.path,a.size FROM conversation_attachments c JOIN attachments a ON a.id=c."attachmentId" WHERE c."conversationId"=$1 ORDER BY c.ordinal',
        [reuseFrom],
      )
    ).rows
    check(prior.length, '原对话没有可用附件。')
    files.push(...prior)
  }
  for (const [i, file] of files.entries()) {
    if (!file.id) {
      const saved = await one(db, 'INSERT INTO attachments(path,content) VALUES ($1,$2) RETURNING id', [
        file.path,
        file.bytes,
      ])
      file.id = saved.id
    }
    await db.query(
      'INSERT INTO conversation_attachments("conversationId","attachmentId",ordinal) VALUES ($1,$2,$3)',
      [turn.id, file.id, i],
    )
  }
  return turn
}

export async function conversationList(db) {
  const { rows } = await db.query(`SELECT c.*,n.content AS "nativeContent",COALESCE(
    (SELECT json_agg(json_build_object('id',a.id,'path',a.path,'size',a.size,'mode',link.mode,'note',link.note) ORDER BY link.ordinal)
      FROM conversation_attachments link JOIN attachments a ON a.id=link."attachmentId"
      WHERE link."conversationId"=c.id),'[]') AS attachments
    FROM conversations c
    LEFT JOIN native_chat n ON n."conversationId"=c.id
    WHERE NOT EXISTS(SELECT 1 FROM chat_threads t WHERE t.id=c."threadId" AND t."archivedAt" IS NOT NULL)
    ORDER BY c."createdAt", c.id`)
  return rows.map((row) => {
    if (!row.dayPlan) delete row.dayPlan
    if (row.nativeContent) {
      row.nativeInfo = { ...(row.nativeInfo || {}), content: row.nativeContent }
      delete row.nativeContent
    }
    return row
  })
}

// Supply UI and manual receipt metadata separately from the records used by the model.
export async function withRecordAttachments(db, records) {
  const byKind = {
    task: new Map(records.filter((r) => r.kind === 'task').map((r) => [r.id, r])),
    project: new Map(records.filter((r) => r.kind === 'project').map((r) => [r.id, r])),
    learningPlan: new Map(records.filter((r) => r.kind === 'learningPlan').map((r) => [r.id, r])),
    learningEntry: new Map(records.filter((r) => r.kind === 'learningEntry').map((r) => [r.id, r])),
    learningCard: new Map(records.filter((r) => r.kind === 'learningCard').map((r) => [r.id, r])),
  }
  if (!Object.values(byKind).some((m) => m.size)) return records
  const { rows } = await db.query(
    `WITH links AS (
       SELECT 'task' AS kind, "taskId" AS owner, "attachmentId", "proposalId", "linkedAt", ordinal
       FROM task_attachments WHERE "taskId"=ANY($1::uuid[])
       UNION ALL
       SELECT 'project', "projectId", "attachmentId", "proposalId", "linkedAt", ordinal
       FROM project_attachments WHERE "projectId"=ANY($2::uuid[])
       UNION ALL
       SELECT 'learningPlan', "planId", "attachmentId", "proposalId", "linkedAt", ordinal
       FROM learning_plan_attachments WHERE "planId"=ANY($3::uuid[])
       UNION ALL
       SELECT 'learningEntry', "entryId", "attachmentId", "proposalId", "linkedAt", ordinal
       FROM learning_entry_attachments WHERE "entryId"=ANY($4::uuid[])
       UNION ALL
       SELECT 'learningCard', "cardId", "attachmentId", "proposalId", "linkedAt", ordinal
       FROM learning_card_attachments WHERE "cardId"=ANY($5::uuid[])
     )
     SELECT l.kind, l.owner, a.id, a.path, a.size, l."proposalId"
     FROM links l JOIN attachments a ON a.id=l."attachmentId"
     ORDER BY l."linkedAt", l."proposalId", l.ordinal`,
    [
      [...byKind.task.keys()],
      [...byKind.project.keys()],
      [...byKind.learningPlan.keys()],
      [...byKind.learningEntry.keys()],
      [...byKind.learningCard.keys()],
    ],
  )
  for (const { kind, owner, ...file } of rows) {
    const record = byKind[kind]?.get(owner)
    if (record && (!file.proposalId || !localOnly(file.path))) (record.attachments ??= []).push(file)
  }
  return records
}

// Only these server-owned table and column names enter SQL.
const uploads = {
  focusReview: { table: 'focus_review_uploads', owner: '"sessionId"' },
  task: { table: 'task_uploads', owner: '"taskId"', removals: 'task_file_removals' },
  project: { table: 'project_uploads', owner: '"projectId"', removals: 'project_file_removals' },
  learningPlan: {
    table: 'learning_plan_uploads',
    owner: '"planId"',
    removals: 'learning_plan_file_removals',
  },
  learningEntry: {
    table: 'learning_entry_uploads',
    owner: '"entryId"',
    removals: 'learning_entry_file_removals',
  },
  learningCard: {
    table: 'learning_card_uploads',
    owner: '"cardId"',
    removals: 'learning_card_file_removals',
  },
}

export async function changeRecordFiles(db, kind, record, files, removed) {
  const { table, owner, removals } = uploads[kind]
  if (removed.length) {
    await db.query(
      `INSERT INTO ${removals} (${owner},"attachmentId","throughVersion")
       SELECT $1, id, $2 FROM unnest($3::uuid[]) AS id
       ON CONFLICT (${owner},"attachmentId") DO UPDATE SET "throughVersion"=EXCLUDED."throughVersion"`,
      [record.id, record.version, removed],
    )
  }
  for (const [i, file] of files.entries()) {
    await db.query(
      `WITH added AS (INSERT INTO attachments(path,content) VALUES ($1,$2) RETURNING id)
       INSERT INTO ${table} (${owner},"attachmentId",ordinal) SELECT $3,id,$4 FROM added`,
      [file.path, file.bytes, record.id, i],
    )
  }
}

// Only called from a confirmed purge. Never delete chat originals or files
// owned by a different record, including files no longer shown in its active list.
export async function purgeRecordUploads(db, kind, id) {
  const { table, owner } = uploads[kind]
  const { rows } = await db.query(`DELETE FROM ${table} WHERE ${owner}=$1 RETURNING "attachmentId"`, [id])
  if (kind === 'task') {
    const notes = await db.query(
      `DELETE FROM task_note_attachments a USING task_notes n
      WHERE a."noteId"=n.id AND n."taskId"=$1 RETURNING a."attachmentId"`,
      [id],
    )
    rows.push(...notes.rows)
  }
  await cleanupOrphanAttachments(
    db,
    rows.map((r) => r.attachmentId),
  )
}

export async function cleanupOrphanAttachments(db, ids) {
  if (!ids.length) return
  await db.query(
    `DELETE FROM attachments a WHERE id = ANY($1::uuid[])
       AND NOT EXISTS (SELECT FROM conversation_attachments WHERE "attachmentId" = a.id)
       AND NOT EXISTS (SELECT FROM focus_review_uploads WHERE "attachmentId" = a.id)
       AND NOT EXISTS (SELECT FROM task_uploads WHERE "attachmentId" = a.id)
       AND NOT EXISTS (SELECT FROM task_note_attachments WHERE "attachmentId" = a.id)
       AND NOT EXISTS (SELECT FROM project_uploads WHERE "attachmentId" = a.id)
       AND NOT EXISTS (SELECT FROM learning_plan_uploads WHERE "attachmentId" = a.id)
       AND NOT EXISTS (SELECT FROM learning_entry_uploads WHERE "attachmentId" = a.id)
       AND NOT EXISTS (SELECT FROM learning_card_uploads WHERE "attachmentId" = a.id)`,
    [ids],
  )
}

export async function download(db, id, res) {
  check(z.uuid().safeParse(id).success, '附件编号无效。')
  const file = await one(db, 'SELECT path,content FROM attachments WHERE id=$1', [id])
  check(file, '附件不存在。', 404)
  const name = encodeURIComponent(file.path.split('/').at(-1)).replace(
    /['()*]/g,
    (c) => '%' + c.charCodeAt(0).toString(16),
  )
  res.set('Content-Disposition', 'attachment; filename="download"; filename*=UTF-8\'\'' + name)
  res.type('application/octet-stream').send(file.content)
}

const stored = (note) => ({ mode: 'file', note })
async function readOne(pool, file) {
  const bytes =
    file.bytes ?? (await one(pool, 'SELECT content FROM attachments WHERE id=$1', [file.id])).content
  if (!bytes.length) return stored('空文件。')
  try {
    return await extract({ path: file.path, bytes })
  } catch {
    return stored('提取失败，仅保留原件。')
  }
}

export async function attachmentContext(pool, turnId, files) {
  const results = []
  const start = Date.now()
  let imageCount = 0
  // Bound CPU-heavy conversions. Preserve the user's order when distributing the prompt budget.
  for (let index = 0; index < files.length; index += 3) {
    const batch = files.slice(index, index + 3)
    const batchResults = await Promise.all(
      batch.map(async (file) => {
        const data = localOnly(file.path)
          ? null
          : Date.now() - start > 45_000
            ? stored('本次读取时间已满，可拆分后重试。')
            : await readOne(pool, file)
        delete file.bytes
        // Omit the entire attachment, including its name, before dividing
        // the text budget or assigning attachment indexes for proposals.
        if (!data || (data.mode === 'text' && containsCredential(data.text)))
          return { ...stored('可能含敏感信息，仅在本机保存。'), private: true }
        return data
      }),
    )
    for (const data of batchResults) {
      results.push(
        data.mode === 'image' && ++imageCount > limits.images
          ? stored('每轮最多向模型提供 8 张图片。')
          : data,
      )
    }
  }
  let remaining = limits.text
  let textCount = results.filter((r) => r.mode === 'text').length
  const context = []
  const states = []
  for (const [i, file] of files.entries()) {
    const data = results[i]
    if (data.mode === 'text') {
      const share = Math.floor(remaining / textCount--)
      if (data.text.length > share) {
        data.text = data.text.slice(0, share).toWellFormed()
        data.note = '本轮仅提供前 ' + share + ' 个字符，原件完整保留。'
      }
      remaining -= data.text.length
    }
    states.push({ ordinal: i, mode: data.mode, note: data.note || null })
    if (!data.private) context.push({ path: file.path, size: file.size, ...data })
  }
  await pool.query(
    `UPDATE conversation_attachments a SET mode=s.mode,note=s.note
    FROM jsonb_to_recordset($2::jsonb) AS s(ordinal int,mode text,note text)
    WHERE a."conversationId"=$1 AND a.ordinal=s.ordinal`,
    [turnId, JSON.stringify(states)],
  )
  return context
}
