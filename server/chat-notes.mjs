import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { noteKey, notePath, titleOf } from '../shared/note-links.mjs'
import { localOnly } from '../shared/attachments.mjs'
import { check, one } from './db.mjs'
import { containsCredential } from './attachment-privacy.mjs'
import { readOnlyQuestion } from './chat-intent.mjs'
import { agentNote } from './note-retrieval.mjs'
import { getNote, libraryConfig, manageNotes, noteLimit, unusedNotePath } from './notes.mjs'
import { validNoteCopyPath } from './note-copy-path.mjs'
import { listNoteCopyPaths, readNoteCopySource } from './note-copy-source.mjs'
import { directoryIntent, directoryFiles } from './note-directory.mjs'

const writeVerb =
  /复制|拷贝|导入|保存|存入|存为|存到|存进|存成|写入|写进|写到|写成|记到|记入|记进|记录到|整理成|整理为|追加|补充到|补充进|添加到|放到|放入|收录/
const localFile = /本地|本机|工作区|资料库|资料目录|挂载|\.(?:md|markdown|txt)\b/i
const named = /(?:\[\[|[`《「“"])(.+?)(?:\]\]|[`》」”"])/u
const literal = /(?:\[\[|[`《「“"])(?:.+?)(?:\]\]|[`》」”"])/gu
const fileExtension = /\.(?:md|txt|markdown)$/i
const withoutExtension = (value) => value.replace(fileExtension, '')
const compact = (value) => noteKey(value).replace(/\s/g, '')

// Keep offsets in the original message. Quoted filenames and note titles
// can themselves contain verbs (e.g. 《如何保存文件》).
const instruction = (text) => text.replace(literal, (match) => ' '.repeat(match.length))

export function noteWriteIntent(text, hasFiles = false) {
  if (!text || text.startsWith('/') || readOnlyQuestion({ text })) return null
  const request = instruction(text)
  const command = request.replace(/\s/g, '')
  if (
    /不要|别把|先别|请勿|禁止|不用|无需|暂不|不需要|不想|别(?:再)?(?:复制|创建|保存|新建|追加|写|存|记)|^(?:请问|告诉我|介绍|搜索|查询|查看|查找|提醒我|创建待办|添加待办|新建待办)|如何|怎么|是否|能否|能不能|支持.{0,8}笔记|[?？]$/.test(
      command,
    )
  )
    return null
  const action = writeVerb.exec(request)
  const destination = action && request.slice(action.index + action[0].length)
  const append = /追加|补充到|补充进/.test(command)
  const create =
    /(?:新建|创建|新增|生成)(?:一?[篇条份个张则本])?(?:新)?笔记|^(?:请|你|帮我|给我|为我|麻烦)*(?:写|记|做)(?:一?[篇条份个张则本])?(?:新)?笔记/.test(
      command,
    )
  const inLibrary =
    /(?:在|到|往)(?:我们|我)?的?笔记(?:库|里|中|内)(?:里|中)?(?:新建|创建|写入|添加|保存|写|记|导入|追加)/.test(
      command,
    )
  if (!create && !inLibrary && !destination?.includes('笔记') && !(append && /笔记|\[\[/.test(text)))
    return null
  // Exact copies never use a model or the shortened attachment preview.
  const transform =
    /(?:提炼|改写|翻译|概括|梳理|整理成|整理为|提取|总结一下|总结成|摘要(?!\.)|^(?:请|帮我|先)*总结)/.test(
      command,
    )
  if (!hasFiles && !append && !transform) {
    const directory = directoryIntent(text, request)
    if (directory) return { op: 'create', copy: true, directory }
  }
  const copy =
    !!action &&
    !transform &&
    (localFile.test(text) || (hasFiles && /附件|文件|复制|拷贝|导入|原文/.test(command)))
  return { op: append ? 'append' : 'create', copy }
}

function copyAction(text, intent, source, target) {
  if (intent.op === 'append' && !target)
    return { summary: '请用 [[笔记路径]] 指明要追加到哪篇笔记。', actions: [] }
  return {
    source,
    actions: [
      {
        kind: 'note',
        op: intent.op,
        evidence: text,
        changes: {
          path: target || withoutExtension(source.path),
          sourcePath: source.path,
        },
      },
    ],
  }
}

export async function attachmentNoteCopy(pool, turnId, files, text, intent) {
  const [file] = files
  check(files.length === 1 && validNoteCopyPath(file.path), '逐字复制请一次只附上一份 Markdown 或 TXT 文件。')
  check(file.size <= noteLimit, '单篇笔记最多 1 MiB，请先拆分文件。')
  const { content } = await one(
    pool,
    `SELECT a.content FROM attachments a JOIN conversation_attachments ca ON ca."attachmentId"=a.id WHERE ca."conversationId"=$1 AND a.id=$2`,
    [turnId, file.id],
  )
  let markdown
  try {
    markdown = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(content)
  } catch {
    check(false, '请使用 UTF-8 编码的文本文件。')
  }
  await pool.query(
    `UPDATE conversation_attachments SET mode='file',note='仅在本机读取原文，未发送给模型。' WHERE "conversationId"=$1`,
    [turnId],
  )
  const action = writeVerb.exec(instruction(text))
  const target = text.slice(action.index + action[0].length).match(named)?.[1]
  return copyAction(text, intent, { path: file.path, markdown }, target)
}

// Resolve the user's filename locally. A CLI response is never trusted as
// file content, or as authorization to read a different workspace file.
export async function localNoteCopy(dirs, text, intent) {
  if (!dirs.length) return { summary: '请先在当前对话挂载本地资料目录，再告诉我要复制的文件。', actions: [] }
  const { 0: verb, index } = writeVerb.exec(instruction(text))
  const tail = text.slice(index + verb.length)
  const first = text.slice(0, index)
  const leadingVerb = /^(?:请|帮我|麻烦|把|将|给我|\s)*$/.test(first)
  const from = leadingVerb
    ? tail.split(/(?:到|至|进|为)(?:我们|我|我的|我们的|Soul\s*Stack)?的?笔记/i)[0]
    : first
  const raw =
    from.match(named)?.[1] ??
    from
      .replace(/^(?:请|帮我|麻烦|你|将|把|给我|一下|\s)+/, '')
      .replace(
        /^(?:(?:本地|本机|挂载|工作区|资料库|资料目录|文件夹|目录|里|中|的|内|一下|文件|\s)+)[:：]?\s*/,
        '',
      )
      .replace(/(?:的?原文|原样|全部|完整地?|的内容|这份文件|直接|\s)+$/, '')
  const query = raw.trim()
  if (!query || /^(?:这|那|上面|刚才)(?:个|份|篇)?(?:文件|教程|资料)?$/.test(query))
    return {
      summary: '请告诉我要复制的文件名或相对路径，例如「把本地的 学习/教程.md 复制到笔记」。',
      actions: [],
    }
  let path = query
  if (!(query.includes('/') && withoutExtension(query) !== query)) {
    const paths = await listNoteCopyPaths(dirs)
    const key = compact(withoutExtension(query))
    const filename = (p) => compact(withoutExtension(query.includes('/') ? p : titleOf(p)))
    let matches = paths.filter(
      (p) =>
        filename(p) === key &&
        (!fileExtension.test(query) || p.toLowerCase().endsWith(query.match(fileExtension)[0].toLowerCase())),
    )
    if (!matches.length && !query.includes('/') && key.length >= 2 && query === withoutExtension(query))
      matches = paths.filter((p) => filename(p).includes(key))
    if (!matches.length)
      return { summary: '没有找到对应的 Markdown 或 TXT 文件，请核对挂载目录和文件相对路径。', actions: [] }
    if (matches.length > 1)
      return {
        summary:
          '找到多份匹配的文件，请指定相对路径。路径相同时，请只挂载目标目录。\n' +
          matches.slice(0, 5).join('\n'),
        actions: [],
      }
    path = matches[0]
  }
  const target = (leadingVerb ? tail.slice(from.length) : tail).match(named)?.[1]
  return copyAction(text, intent, await readNoteCopySource(dirs, path), target)
}

const draft = z.strictObject({ path: z.string().max(1024), markdown: z.string().max(noteLimit) })
function checkedDraft(value) {
  check(draft.safeParse(value).success, '请核对笔记路径和正文，正文最多 1 MiB。')
  const { markdown } = value
  const path = notePath(value.path)
  check(path, '笔记路径无效，请使用「文件夹/标题」。')
  check(
    markdown.trim() &&
      markdown.isWellFormed() &&
      !markdown.includes('\0') &&
      Buffer.byteLength(markdown) <= noteLimit,
    '请提供有效笔记正文，最多 1 MiB。',
  )
  check(
    !localOnly(path) && !containsCredential(path) && !containsCredential(markdown),
    '笔记可能包含凭据，请移除敏感内容后再试。',
  )
  return { path, markdown }
}

async function appendTarget(db, text, targetId, path) {
  check(targetId ? z.uuid().safeParse(targetId).success && !path : notePath(path), '请指定唯一的目标笔记。')
  const target = targetId && (await agentNote(db, targetId))
  const candidate = targetId ? target?.path : path
  const message = '请在消息中指明目标笔记，并确认已允许 Agent 查阅。'
  check(candidate && compact(text).includes(compact(titleOf(candidate))), message)

  // A model must not resolve an ambiguous title by guessing a directory or ID.
  // An explicit wiki link after the verb takes precedence over its suggestion.
  const namedTarget = text.match(/(?:追加|补充)[^\n]*?\[\[([^\]\n]+)\]\]/)?.[1]
  const requested =
    namedTarget || (compact(text).includes(compact(candidate)) ? candidate : titleOf(candidate))
  const root = requested.startsWith('/')
  const key = noteKey(root ? requested.slice(1) : requested)
  const { rows } = await db.query(
    `SELECT id FROM note_pages WHERE "deletedAt" IS NULL AND "agentAllowed" AND NOT sensitive
       AND (SELECT "agentEnabled" FROM note_library WHERE singleton)
       AND ("pathKey"=$1 OR ($2 AND regexp_replace("pathKey",'^.*/','')=$1)) LIMIT 2`,
    [key, !root && !key.includes('/')],
  )
  check(rows.length < 2, '有多篇同名笔记，请用 [[文件夹/笔记名]] 指明完整路径。')
  const note = rows.length && (await agentNote(db, rows[0].id))
  check(
    note &&
      (!targetId || targetId === note.id) &&
      (!path?.includes('/') || noteKey(path) === noteKey(note.path)),
    message,
  )
  return { id: note.id, path: note.path, version: note.version }
}

// Keep the full snapshots in a transaction-local table. Nothing is visible
// until the entire turn is ready, including when a mount goes away mid-read.
export async function stageDirectoryProposals(db, directory) {
  await db.query(
    'CREATE TEMP TABLE directory_drafts (i int PRIMARY KEY, markdown text NOT NULL) ON COMMIT DROP',
  )
  const drafts = (directory.drafts = [])
  let bodies = [],
    bytes = 0
  async function flush() {
    if (!bodies.length) return
    await db.query(
      'INSERT INTO directory_drafts SELECT $1::int + n::int, body FROM unnest($2::text[]) WITH ORDINALITY AS t(body,n)',
      [drafts.length - bodies.length, bodies],
    )
    bodies = []
    bytes = 0
  }
  for await (const file of directoryFiles(directory)) {
    let draft
    try {
      draft = checkedDraft({ path: file.target, markdown: file.markdown })
    } catch (error) {
      if (error.status !== 400) throw error
      directory.invalid++
      continue
    }
    drafts.push({ source: file.path, target: draft.path, i: drafts.length + 1 })
    bodies.push(draft.markdown)
    bytes += Buffer.byteLength(draft.markdown)
    // Flush the buffer, never truncate the list or turn it into another chat.
    if (bytes >= 512 * 1024 || bodies.length >= 512) await flush()
  }
  await flush()
}

export async function publishDirectoryProposals(db, turn, directory, thread) {
  const cfg = await libraryConfig(db)
  const current = await one(db, 'SELECT "agentEpoch" FROM chat_threads WHERE id=$1', [thread.id])
  check(current?.agentEpoch === thread.agentEpoch, '资料目录或助手权限已变化，请重新生成。', 409)
  if (directory.prior) {
    const consumed = await db.query(
      `UPDATE conversations SET "noteBatch"=NULL WHERE id=$1 AND "threadId"=$2
       AND "noteBatch"->>'fingerprint'=$3 AND "noteBatch"->>'noteEpoch'=$4`,
      [directory.prior, thread.id, directory.fingerprint, cfg.epoch],
    )
    check(consumed.rowCount === 1, '上一批已处理或笔记库已变化，请刷新。', 409)
  }
  if (!directory.drafts.length) return 0
  // Resolve names once, without transferring existing note bodies. Only
  // collisions require a comparison against the staged snapshot.
  const occupied = new Map()
  const pending = await db.query(`SELECT id,changes->>'path' AS path FROM proposals
    WHERE status='pending' AND kind='note' AND op='create'`)
  for (const { id, path } of pending.rows) if (path) occupied.set(noteKey(path), { proposal: id })
  const existing = await db.query(`SELECT "pathKey",id FROM note_pages WHERE "deletedAt" IS NULL
    UNION ALL SELECT "pathKey", NULL::uuid FROM note_assets`)
  for (const row of existing.rows) occupied.set(row.pathKey, { note: row.id })
  const indexes = [],
    paths = [],
    sources = []
  for (const { i, target, source } of directory.drafts) {
    let path = target
    let n = 1
    while (path && occupied.has(noteKey(path))) {
      const other = occupied.get(noteKey(path))
      const match = other.note
        ? await one(
            db,
            'SELECT 1 FROM note_pages n, directory_drafts d WHERE n.id=$1 AND d.i=$2 AND n.markdown=d.markdown',
            [other.note, i],
          )
        : other.proposal &&
          (await one(
            db,
            `SELECT 1 FROM proposals p JOIN conversations c ON p."conversationId"=c.id, directory_drafts d
           WHERE p.id=$1 AND d.i=$2 AND c."threadId"=$3 AND p.guards->'noteSource'->>'path'=$4
           AND p.guards->>'agentEpoch'=$5 AND p.guards->>'noteEpoch'=$6 AND p.changes->>'markdown'=d.markdown`,
            [other.proposal, i, thread.id, source, thread.agentEpoch, cfg.epoch],
          ))
      if (match) {
        directory.duplicate++
        path = null
        break
      }
      path = notePath(target + ' (' + ++n + ')')
      if (!path) directory.invalid++
    }
    if (!path) continue
    occupied.set(noteKey(path), {})
    indexes.push(i)
    paths.push(path)
    sources.push(source)
  }
  const result = await db.query(
    `INSERT INTO proposals(id,"conversationId",kind,op,changes,evidence,guards,ordinal)
     SELECT gen_random_uuid(), $1, 'note', 'create', jsonb_build_object('path',f.path,'markdown',d.markdown),
       $2, jsonb_build_object('duplicates','[]'::jsonb,'noteEpoch',$3::text,'agentEpoch',$4::text,
           'noteSource',jsonb_build_object('path',f.source,'directory',true)), f.n-1
     FROM unnest($5::int[], $6::text[], $7::text[]) WITH ORDINALITY AS f(i,path,source,n)
     JOIN directory_drafts d USING(i) ORDER BY f.n`,
    [turn.id, turn.text, cfg.epoch, thread.agentEpoch, indexes, paths, sources],
  )
  return result.rowCount
}

export async function noteProposalBody(db, id) {
  check(z.uuid().safeParse(id).success, '请指定待审批的笔记。')
  const body = await one(
    db,
    `SELECT changes->>'markdown' AS markdown FROM proposals
      WHERE id=$1 AND kind='note' AND status='pending' AND guards->'noteSource'->>'directory'='true'`,
    [id],
  )
  check(body?.markdown, '提案已处理或不可用，请刷新。', 404)
  return body
}

export async function prepareNoteProposal(db, input, result, thread, source) {
  const {
    text,
    noteWrite: { op, copy },
  } = input
  const [action] = result.actions
  if (!action) return []
  check(
    result.actions.length === 1 &&
      action.kind === 'note' &&
      action.op === op &&
      action.dependsOn == null &&
      !action.attachmentIndexes?.length,
    '每次只能提出一项明确的笔记写入操作。',
  )
  check(
    typeof action.evidence === 'string' && action.evidence.trim() && text.includes(action.evidence),
    '无法核对笔记操作依据。',
  )
  const changes = action.changes
  check(
    changes &&
      Object.keys(changes).every((key) => key === 'path' || key === (copy ? 'sourcePath' : 'markdown')),
    '笔记写入参数无效。',
  )
  check(!copy || (source && source.path === changes.sourcePath), '无法核对本地文件，请提供相对路径。')
  const cfg = await libraryConfig(db)
  check(op === 'append' || action.targetId == null, '新建笔记不能指定已有编号。')
  const before = op === 'append' ? await appendTarget(db, text, action.targetId, changes.path) : null
  const content = checkedDraft({
    path: before?.path || changes.path,
    markdown: copy ? source.markdown : changes.markdown,
  })
  if (!before) content.path = await unusedNotePath(db, content.path)
  const guards = { duplicates: [], noteEpoch: cfg.epoch }
  if (copy) {
    guards.noteSource = { path: source.path }
    guards.agentEpoch = thread.agentEpoch
  }
  return [
    {
      id: randomUUID(),
      kind: 'note',
      op,
      changes: content,
      evidence: action.evidence,
      guards,
      before,
      targetId: before?.id ?? null,
      dependsOn: null,
    },
  ]
}

export async function editNoteProposal(db, id, value) {
  const p = await one(db, 'SELECT * FROM proposals WHERE id=$1', [id])
  check(p?.kind === 'note' && p.status === 'pending', '该提案不可编辑，请刷新。', 409)
  const content = checkedDraft(value)
  if (p.op === 'append') check(content.path === p.before.path, '不能更改追加目标，请重新生成提案。')
  else
    check((await unusedNotePath(db, content.path)) === content.path, '已有同名笔记或附件，请更换路径。', 409)
  await db.query('UPDATE proposals SET changes=$2 WHERE id=$1', [id, content])
}

export async function runNoteProposal(db, p) {
  const cfg = await libraryConfig(db)
  check(cfg.epoch === p.guards.noteEpoch, '笔记库已变化，请重新生成。', 409)
  if (p.guards.noteSource) {
    const current = await one(
      db,
      `SELECT t."agentEpoch" FROM chat_threads t JOIN conversations c ON c."threadId"=t.id WHERE c.id=$1`,
      [p.conversationId],
    )
    check(
      current && current.agentEpoch === p.guards.agentEpoch,
      '资料目录或助手权限已变化，请重新生成。',
      409,
    )
  }
  const { path, markdown } = checkedDraft(p.changes)
  let result
  if (p.op === 'create') {
    result = await manageNotes(db, { op: 'create', path, markdown, agentAllowed: false })
  } else {
    const target = await agentNote(db, p.targetId)
    check(
      p.op === 'append' && target && target.version === p.before.version && target.path === path,
      '目标笔记或查阅权限已变化，请核对后重新生成。',
      409,
    )
    // agentNote masks front matter and comments. Append to the stored original.
    const old = await getNote(db, target.id)
    const separator =
      !old.markdown || old.markdown.endsWith('\n\n') ? '' : old.markdown.endsWith('\n') ? '\n' : '\n\n'
    const combined = old.markdown + separator + markdown
    check(Buffer.byteLength(combined) <= noteLimit, '追加后笔记会超过 1 MiB，请另存为新笔记。')
    result = await manageNotes(db, {
      op: 'update',
      id: target.id,
      version: target.version,
      epoch: cfg.epoch,
      markdown: combined,
    })
  }
  const { id, version, agentAllowed } = result.note
  const receipt = await one(
    db,
    `INSERT INTO receipts(actor,kind,op,"targetId",title,"proposalId",before,after)
    VALUES('ai','note',$1,$2,$3,$4,$5,$6) RETURNING *`,
    [p.op, id, path, p.id, p.before, { id, path, version, agentAllowed }],
  )
  return one(
    db,
    `UPDATE proposals SET status='executed',changes=changes-'markdown',"targetId"=$2,receipt=$3 WHERE id=$1 RETURNING *`,
    [p.id, id, receipt],
  )
}
