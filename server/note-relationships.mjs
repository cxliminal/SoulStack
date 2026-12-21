import { mountNoteDiary } from './note-diary.mjs'
import { z } from 'zod'
import { check, one, tx } from './db.mjs'
import { getNote, manageNotes } from './notes.mjs'
import { mutate } from './store.mjs'
import { parseNote } from '../shared/note-document.mjs'
import { boundId, checklistTitle, taskLines } from '../shared/note-relationships.mjs'

const uuid = z.uuid()
const version = z.int().positive()
const note = { id: uuid, epoch: uuid, version }
const route = z.string().refine((value) => {
  const [kind, id, sub, ...more] = value.split('/')
  return (
    ['project', 'task', 'people', 'learning', 'meetings', 'chat'].includes(kind) &&
    uuid.safeParse(id).success &&
    !more.length &&
    (sub === undefined
      ? kind !== 'chat'
      : ['meetings', 'chat', 'learning'].includes(kind) && uuid.safeParse(sub).success)
  )
})
const fragment = z
  .string()
  .trim()
  .min(1)
  .max(1024 * 1024)
const label = z.enum(['', '决定', '待确认', '讨论', '资料']).default('')
const operation = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('clip'), id: uuid, route, path: z.string().max(640), fragment, label }),
  z.strictObject({ op: z.literal('undoAppend'), ...note, route, previous: version, added: z.boolean() }),
  z.strictObject({
    op: z.literal('append'),
    ...note,
    route,
    fragment,
    heading: version.optional(),
    share: z.boolean(),
    label,
  }),
  z.strictObject({
    op: z.literal('attach'),
    ...note,
    route,
    label,
    insert: z.string().max(100).optional(),
    position: z.int().nonnegative().optional(),
  }),
  z.strictObject({ op: z.literal('detach'), ...note, route }),
  z.strictObject({ op: z.literal('pin'), ...note, route, pinned: z.boolean() }),
  z.strictObject({
    op: z.literal('bind'),
    ...note,
    items: z
      .array(
        z.strictObject({
          line: version,
          taskId: uuid.optional(),
          title: z.string().trim().min(1).max(500).optional(),
        }),
      )
      .min(1)
      .max(50),
    projectId: uuid.optional(),
    planDate: z.iso.date().optional(),
    dueDate: z.iso.date().optional(),
    remindAt: z.string().max(16).optional(),
  }),
])

const sourceKinds = {
  project: 'projects',
  task: 'tasks',
  people: 'people',
  learning: 'learning_plans',
  meetings: 'meetings',
}
async function target(db, link) {
  const [kind, id, sub] = link.split('/')
  if (kind === 'chat')
    return one(
      db,
      `SELECT c.text AS title,c."createdAt" AS stamp FROM conversations c JOIN chat_threads t ON t.id=c."threadId" WHERE c.id=$2 AND t.id=$1 AND t."archivedAt" IS NULL`,
      [id, sub],
    )
  if (kind === 'meetings' && sub)
    return one(
      db,
      `SELECT m.title,s."updatedAt" AS stamp FROM meeting_segments s JOIN meetings m ON m.id=s."meetingId" WHERE m.id=$1 AND s.id=$2 AND m."deletedAt" IS NULL`,
      [id, sub],
    )
  if (kind === 'learning' && sub)
    return one(
      db,
      `SELECT s.title,s."updatedAt" AS stamp FROM learning_stages s JOIN learning_plans p ON p.id=s."planId" WHERE p.id=$1 AND s.id=$2 AND s."deletedAt" IS NULL AND p."deletedAt" IS NULL`,
      [id, sub],
    )
  return one(
    db,
    `SELECT title,"updatedAt" AS stamp FROM ${sourceKinds[kind]} WHERE id=$1 AND "deletedAt" IS NULL`,
    [id],
  )
}

async function linkNote(db, id, route, label, stamp, replace = false) {
  const result = await db.query(
    `INSERT INTO note_relations ("noteId",route,label,"sourceStamp") VALUES($1,$2,$3,$4)
     ON CONFLICT ("noteId",route) DO ${replace ? 'UPDATE SET label=excluded.label,"sourceStamp"=excluded."sourceStamp"' : 'NOTHING'}`,
    [id, route, label, stamp],
  )
  return result.rowCount > 0
}

function addMarkdown(text, heading, content) {
  let offset = text.length
  if (heading) {
    const headings = parseNote(text).headings
    const chosen = headings.find((h) => h.line === heading)
    check(chosen, '原章节已变化，请重新选择。', 409)
    const next = headings.find((h) => h.line > heading && h.level <= chosen.level)
    if (next) offset = text.split('\n', next.line - 1).join('\n').length + 1
  }
  const front = text.slice(0, offset)
  const sep = !front || front.endsWith('\n\n') ? '' : front.endsWith('\n') ? '\n' : '\n\n'
  return front + sep + content + (offset === text.length ? '\n' : '\n\n') + text.slice(offset)
}

const update = async (db, n, markdown) =>
  (await manageNotes(db, { op: 'update', id: n.id, epoch: n.epoch, version: n.version, markdown })).note

// Preserve approval boundaries when a meeting action has already entered the proposal queue.
async function proposals(db, id) {
  return (
    await db.query(
      `SELECT p.id,p.status,p.changes->>'title' AS title,r."targetId" AS "taskId" FROM proposals p
    JOIN meetings m ON m.id::text=p.guards->'meeting'->>'meetingId'
    JOIN note_relations nr ON split_part(nr.route,'/',1)='meetings' AND split_part(nr.route,'/',2)=m.id::text
    LEFT JOIN receipts r ON r."proposalId"=p.id
    WHERE nr."noteId"=$1 AND m."deletedAt" IS NULL AND p.kind='task' AND p.status IN ('pending','waiting','executed')
    GROUP BY p.id,r."targetId"`,
      [id],
    )
  ).rows
}

async function bind(db, n, body) {
  const { items } = body
  const lines = n.markdown.split('\n')
  const tasks = parseNote(n.markdown).tasks
  const linked = taskLines(tasks)
  const proposalsForNote = await proposals(db, n.id)
  const results = []
  const used = new Set()
  const usedLines = new Set()
  const usedTitles = new Set()
  for (const request of items) {
    const { line } = request
    const item = tasks.find((t) => t.line === line)
    check(item && !usedLines.has(line), '清单已变化或同一行被重复选择。', 409)
    usedLines.add(line)
    const oldId = boundId(item)
    let taskId = request.taskId
    const title = request.title || checklistTitle(item)
    if (oldId)
      check(taskId === oldId && linked.get(oldId) === line, '请先解除现有待办关联，或移除重复链接。', 409)
    check(
      item.text.match(/\]\(#task\//g)?.length === (oldId ? 1 : undefined),
      '请先检查行内已有待办链接。',
      409,
    )
    if (taskId) {
      const existing = await target(db, 'task/' + taskId)
      check(existing, '待办已移除，请重新选择。', 409)
      check(!linked.has(taskId) || linked.get(taskId) === line, '这篇笔记已包含同一待办，请勿重复关联。', 409)
    } else {
      check(!item.checked && title && title.length <= 500, '请选择未完成的清单，标题应为 1 至 500 字。')
      const proposed = proposalsForNote.find(
        (p) => p.title === title || item.text === p.title || item.text.startsWith(p.title + ' · '),
      )
      check(
        !proposed,
        proposed?.taskId
          ? '会议提案已创建待办，请选择关联已有待办。'
          : '这项会议提案仍在审批中。请先核对审批结果。',
        409,
      )
      check(!usedTitles.has(title), '请勿重复选择同名任务。', 409)
      usedTitles.add(title)
      const { record } = await mutate(db, {
        kind: 'task',
        op: 'create',
        changes: {
          title,
          description: '来自笔记《' + n.path + '》\nhttp://127.0.0.1:4761/#notes/' + n.id,
          ...Object.fromEntries(
            ['projectId', 'planDate', 'dueDate', 'remindAt'].filter((k) => body[k]).map((k) => [k, body[k]]),
          ),
        },
      })
      taskId = record.id
    }
    check(!used.has(taskId), '请选择不同的待办。')
    used.add(taskId)
    if (!oldId) {
      lines[line - 1] = lines[line - 1].replace(
        /([ \t]+\^[\w-]+)?([ \t]*\r?)$/,
        (_, block = '', tail) => ' [打开待办](#task/' + taskId + ')' + block + tail,
      )
    }
    await db.query(
      `INSERT INTO note_task_bindings ("noteId","taskId") VALUES($1,$2) ON CONFLICT DO NOTHING`,
      [n.id, taskId],
    )
    await linkNote(db, n.id, 'task/' + taskId, '', null)
    results.push(taskId)
  }
  return { note: await update(db, n, lines.join('\n')), taskIds: results }
}

export async function changeNoteRelation(db, request) {
  const parsed = operation.safeParse(request)
  check(parsed.success, '请检查笔记关联、清单选择和日期。')
  const body = parsed.data
  const { op, route, id } = body
  if (op === 'clip') {
    const record = await target(db, route)
    check(record, '原记录已不可用。', 409)
    const { note } = await manageNotes(db, { op: 'clip', path: body.path, id, markdown: body.fragment })
    await linkNote(db, id, route, body.label, record.stamp)
    return { note }
  }
  const n = await getNote(db, id)
  check(
    !n.deletedAt && n.epoch === body.epoch && n.version === body.version,
    '笔记已变化，请刷新后再试。',
    409,
  )
  if (op === 'bind') return bind(db, n, body)
  if (op === 'undoAppend') {
    check(n.version === body.previous + 1, '笔记已变化，无法安全撤销。', 409)
    const { note } = await manageNotes(db, {
      op: 'restoreVersion',
      ...{ id, version: n.version, epoch: n.epoch },
      historyVersion: body.previous,
    })
    if (body.added)
      await db.query(
        `DELETE FROM note_relations WHERE "noteId"=$1 AND route=$2 AND NOT pinned AND
      NOT EXISTS(SELECT FROM note_task_bindings b WHERE b."noteId"=$1 AND 'task/'||b."taskId"::text=$2)`,
        [id, route],
      )
    return { note }
  }
  if (op === 'pin') {
    const result = await db.query('UPDATE note_relations SET pinned=$3 WHERE "noteId"=$1 AND route=$2', [
      id,
      route,
      body.pinned,
    ])
    check(result.rowCount, '关联已不存在。', 409)
    return { note: n }
  }
  if (op === 'detach') {
    let note = n
    if (route.startsWith('task/')) {
      const taskId = route.split('/')[1]
      const removed = await db.query('DELETE FROM note_task_bindings WHERE "noteId"=$1 AND "taskId"=$2', [
        id,
        taskId,
      ])
      if (removed.rowCount) {
        const row = taskLines(parseNote(n.markdown).tasks).get(taskId)
        if (row) {
          const lines = n.markdown.split('\n')
          lines[row - 1] = lines[row - 1].replace(' [打开待办](#task/' + taskId + ')', '')
          note = await update(db, n, lines.join('\n'))
        }
      }
    }
    await db.query('DELETE FROM note_relations WHERE "noteId"=$1 AND route=$2', [id, route])
    return { note }
  }
  const record = await target(db, route)
  check(record, '原记录已不可用。', 409)
  if (op === 'append') {
    check(!n.agentAllowed || body.share, '目标笔记允许 Agent 读取，请确认后再追加。', 409)
    check(!n.markdown.includes(body.fragment), '这段摘录已经保存过了。', 409)
    const note = await update(db, n, addMarkdown(n.markdown, body.heading, body.fragment))
    const added = await linkNote(db, id, route, body.label, record.stamp)
    return { note, added }
  }
  const added = await linkNote(db, id, route, body.label, record.stamp)
  if (body.insert && body.position !== undefined) {
    check(body.position <= n.markdown.length, '插入位置已改变。', 409)
    const fragment = '[' + body.insert.replace(/[\[\]\\\r\n]/g, ' ') + '](#' + route + ')'
    return {
      note: await update(
        db,
        n,
        n.markdown.slice(0, body.position) + fragment + n.markdown.slice(body.position),
      ),
      added,
    }
  }
  return { note: n, added }
}

export async function relationsForNote(db, id) {
  check(uuid.safeParse(id).success, '笔记编号无效。')
  const result = await db.query(
    `SELECT r.route,r.label,r."sourceStamp",r.pinned,b."taskId"
    FROM note_relations r LEFT JOIN note_task_bindings b ON b."noteId"=r."noteId" AND r.route='task/'||b."taskId"::text
    WHERE r."noteId"=$1 ORDER BY r.pinned DESC, r."createdAt" DESC`,
    [id],
  )
  const rows = []
  for (const row of result.rows) {
    const record = await target(db, row.route)
    rows.push({
      ...row,
      title: record?.title.slice(0, 140),
      changed: Boolean(
        record && row.route.startsWith('meetings/') && row.sourceStamp && row.sourceStamp !== record.stamp,
      ),
    })
  }
  return {
    items: rows,
    proposals: rows.some((r) => r.route.startsWith('meetings/')) ? await proposals(db, id) : [],
  }
}

export async function relatedNotes(db, input) {
  check(route.safeParse(input).success, '关联对象无效。')
  const [kind, taskId, part] = input.split('/')
  const rows = (
    await db.query(
      `SELECT n.id,n.path,n.version,n."updatedAt",r.route,r.pinned,r.label,
    (SELECT epoch FROM note_library WHERE singleton) AS epoch,
    CASE WHEN $3 THEN n.markdown END AS markdown
    FROM note_relations r JOIN note_pages n ON n.id=r."noteId"
    WHERE n."deletedAt" IS NULL AND (r.route=$1 OR ($2 AND r.route LIKE $1||'/%'))
    ORDER BY r.pinned DESC,r."createdAt" DESC,n.id`,
      [input, !part && ['meetings', 'learning'].includes(kind), kind === 'task'],
    )
  ).rows
  return rows.map(({ markdown, ...r }) => ({
    ...r,
    line: markdown ? taskLines(parseNote(markdown).tasks).get(taskId) || null : null,
  }))
}

export function mountNoteRelationships(app, pool) {
  mountNoteDiary(app, pool)
  app.get('/api/notes/relations/list', async (req, res) =>
    res.json(
      await tx(
        pool,
        (db) => (req.query.id ? relationsForNote(db, req.query.id) : relatedNotes(db, req.query.route)),
        false,
      ),
    ),
  )
  app.post('/api/notes/relations', async (req, res) =>
    res.json(await tx(pool, (db) => changeNoteRelation(db, req.body))),
  )
}
