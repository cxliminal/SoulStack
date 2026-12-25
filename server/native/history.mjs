import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { check, one, tx } from '../db.mjs'
import { assertThreadIdle, createThread } from '../threads.mjs'
import { connectEngine } from './transport.mjs'
import { codexCatalog, codexOptions } from './engines.mjs'
import { located, parse, workspace } from './workspace.mjs'
import { clean, detail, timeline } from './timeline.mjs'

const codexId = z.string().regex(/^[\w.:-]{1,200}$/)
const source = located.extend({ sourceId: codexId, acknowledge: z.literal(true) })
const branch = located.extend({ turnId: z.uuid(), before: z.boolean() })

async function withCodex(db, body, fn, create = false) {
  const { thread, cwd } = await workspace(db, body, { create })
  check(cwd, '请先选择工作目录，或发送消息建立临时目录。', 409)
  const rpc = await connectEngine({ provider: 'codex', cwd, signal: AbortSignal.timeout(90_000) })
  try { return await fn(rpc, cwd, thread) }
  finally { await rpc.close() }
}

export async function catalog(db, data) {
  const body = parse(located.extend({ kind: z.enum(['skills','apps','tools','limits']) }), data)
  return withCodex(db, body, (rpc, cwd) => codexCatalog(rpc, cwd, body.kind), true)
}

// Only list local CLI chats in this exact working directory, after an
// explicit user gesture. Never attach to, steer or modify the source thread.
export async function history(db, data) {
  const body = parse(located.extend({ query: z.string().max(200).optional(), cursor: z.string().max(2048).nullish() }), data)
  return withCodex(db, body, async (rpc, cwd) => {
    const page = await rpc.request('thread/list', {
      cwd, sourceKinds: ['cli'], currentAccountOnly: true, archived: false, limit: 40,
      ...(body.query?.trim() ? { searchTerm: body.query.trim() } : {}),
      ...(body.cursor ? { cursor: body.cursor } : {}),
    })
    return { next: page.nextCursor, chats: page.data.filter(t => t.cwd === cwd && t.source === 'cli').map(t => ({
      id: t.id, title: detail(t.name || t.preview, 160) || '未命名对话', updatedAt: t.updatedAt, model: t.model,
    })) }
  })
}
async function copyTurn(db, target, row, sessionId, cwd, stamp) {
  const id = randomUUID()
  const content = row.content
  const assets = []
  for (const asset of row.assets || []) {
    const copy = { ...asset, id: randomUUID() }
    for (const item of content.items || []) if (item.asset === asset.id) item.asset = copy.id
    assets.push(copy)
  }
  await db.query('INSERT INTO conversations(id,text,summary,"threadId","agentMode","agentEpoch","nativeInfo",selection,status,"createdAt") ' +
    'VALUES ($1,$2,$3,$4,\'native\',$5,$6,$7,\'ready\',$8)',
    [id,row.text,row.summary,target.id,target.agentEpoch,row.nativeInfo,row.selection,stamp])
  await db.query('INSERT INTO native_chat("conversationId","sessionId","remoteTurn",cwd,content) VALUES ($1,$2,$3,$4,$5)',
    [id,sessionId,row.remoteTurn,cwd,content])
  if (row.id) {
    await db.query('INSERT INTO conversation_attachments("conversationId","attachmentId",ordinal,mode,note) ' +
      'SELECT $1,"attachmentId",ordinal,mode,note FROM conversation_attachments WHERE "conversationId"=$2', [id,row.id])
  }
  for (const asset of assets) {
    await db.query('INSERT INTO native_chat_assets(id,"conversationId",mime,content) VALUES ($1,$2,$3,$4)',
      [asset.id,id,asset.mime,asset.bytes || asset.content])
  }
}

async function commitBranch(pool, body, cwd, title, remote, rows) {
  return tx(pool, async db => {
    const { thread, cwd: current } = await workspace(db, body)
    check(cwd === current, '工作目录已更改。', 409)
    await assertThreadIdle(db, thread.id)
    const target = await createThread(db, { title: title.slice(0,80).toWellFormed(), provider: 'codex',
      agentMode: 'native', workspaceDirIds: thread.workspaceDirIds, projectId: thread.projectId, sectionId: thread.sectionId })
    const now = Date.now()
    for (const [index, row] of rows.entries()) {
      if (row.id) row.assets = (await db.query('SELECT id,mime,content FROM native_chat_assets WHERE "conversationId"=$1', [row.id])).rows
      await copyTurn(db, target, row, remote, cwd, new Date(now - rows.length + index))
    }
    return target
  })
}

export async function fork(pool, data) {
  const body = parse(branch, data)
  return withCodex(pool, body, async (rpc, cwd, thread) => {
    await assertThreadIdle(pool, thread.id)
    const original = await one(pool, 'SELECT n.* FROM native_chat n JOIN conversations c ON n."conversationId"=c.id ' +
      'WHERE c.id=$1 AND c."threadId"=$2 AND c."agentEpoch"=$3 AND n.cwd=$4 AND c.selection->>\'provider\'=\'codex\'',
      [body.turnId, thread.id, thread.agentEpoch, cwd])
    check(original?.sessionId && original.remoteTurn, '只有当前目录和上下文中已完成的 Codex 消息才能创建分支。', 409)
    const rows = (await pool.query(
      'SELECT c.*,n.content,n."remoteTurn" FROM conversations c JOIN native_chat n ON n."conversationId"=c.id ' +
      'WHERE c."threadId"=$1 AND c."agentEpoch"=$2 AND n."sessionId"=$3 AND n.cwd=$4 ORDER BY c."createdAt",c.id',
      [thread.id,thread.agentEpoch,original.sessionId,cwd])).rows
    const end = rows.findIndex(x => x.id === body.turnId)
    check(end >= 0, '没有找到这条消息。', 404)
    const copy = rows.slice(0, end + (body.before ? 0 : 1))
    let remote
    if (copy.length) {
      const result = await rpc.request('thread/fork', {
        threadId: original.sessionId, ...codexOptions(cwd,'workspace'), excludeTurns: true,
        [body.before ? 'beforeTurnId' : 'lastTurnId']: original.remoteTurn,
      })
      remote = result.thread?.id
      check(remote && remote !== original.sessionId, '未能创建独立分支。', 502)
    }
    return commitBranch(pool, body, cwd, '分支 · ' + thread.title, remote, copy)
  })
}

export async function importHistory(pool, data) {
  const body = parse(source, data)
  return withCodex(pool, body, async (rpc,cwd,thread) => {
    await assertThreadIdle(pool,thread.id)
    const listed = await rpc.request('thread/list', { sourceKinds: ['cli'], currentAccountOnly: true, archived: false,
      includedThreadIds: [body.sourceId], cwd, limit: 1 })
    const existing = listed.data?.find(x => x.id === body.sourceId && x.cwd === cwd && x.source === 'cli')
    check(existing, '对话不属于当前目录或已不可用。', 409)
    const turns = []
    let cursor
    do {
      const page = await rpc.request('thread/turns/list', { threadId: existing.id, sortDirection: 'asc', limit: 50, cursor, itemsView: 'full' })
      turns.push(...page.data)
      cursor = page.nextCursor
      check(turns.length <= 1000, '这段历史太长，暂时不能导入。', 413)
    } while (cursor)
    const rows = []
    for (const turn of turns) {
      if (turn.status !== 'completed') continue
      const log = timeline()
      const messages = []
      for (const item of turn.items || []) {
        if (item.type === 'userMessage') {
          messages.push(...item.content.filter(x=>x.type==='text').map(x=>detail(x.text,128_000)))
        } else log.codexItem(item)
      }
      const summary = log.finish()
      if (!summary && !messages.length && !log.content.items.length) continue
      rows.push({ remoteTurn: turn.id, text: messages.join('\n') || '来自 Codex 的对话', summary, content: log.limit(),
        assets: [...log.assets.values()], nativeInfo: { dirId: body.dirId, imported: true, elapsed: turn.durationMs },
        selection: { provider: 'codex', model: existing.model || null, effort: existing.reasoningEffort || null } })
    }
    check(rows.length, '这段历史没有可导入的完整回复。', 409)
    const result = await rpc.request('thread/fork', { threadId: existing.id, lastTurnId: rows.at(-1).remoteTurn,
      ...codexOptions(cwd,'workspace'), excludeTurns: true })
    check(result.thread?.id && result.thread.id !== existing.id, '未能创建历史副本。', 502)
    return commitBranch(pool, body, cwd, clean(existing.name || rows[0].text, 78), result.thread.id, rows)
  })
}
