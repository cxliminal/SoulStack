import { realpath } from 'node:fs/promises'
import { z } from 'zod'
import { afterCommit, check, one, tx } from '../db.mjs'
import { attachmentContext, createTurn } from '../attachments.mjs'
import { selectionSchema } from '../codex.mjs'
import { assertThreadIdle, recordThreadTurn } from '../threads.mjs'
import { ensureDefaultWorkspaceDirs } from '../workspaces.mjs'
import { boundTurn, located, parse, previousSession, verify, workspace } from './workspace.mjs'
import { runEngine } from './engines.mjs'
import { pendingQuestions } from './questions.mjs'
import { timeline } from './timeline.mjs'
import { stopped } from './transport.mjs'

const review = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('uncommittedChanges') }),
  z.strictObject({ type: z.literal('baseBranch'), branch: z.string().regex(/^[\w][\w./-]{0,180}$/) }),
  z.strictObject({ type: z.literal('commit'), sha: z.string().regex(/^[a-f0-9]{7,64}$/i), title: z.null() }),
  z.strictObject({ type: z.literal('custom'), instructions: z.string().trim().min(1).max(16000) }),
])
const prompt = z.string().trim().max(128_000).refine(t => !t.includes('\0') && t.isWellFormed())
const sendSchema = located.extend({
  acknowledge: z.literal(true),
  text: prompt,
  selection: selectionSchema,
  access: z.enum(['configured','read','workspace','strict']).default('workspace'),
  operation: z.enum(['message','compact','review','shell']).default('message'),
  plan: z.boolean().default(false),
  fast: z.boolean().default(false),
  goal: z.string().trim().min(1).max(4000).optional(),
  review: review.optional(),
  reuseFrom: z.uuid().optional(),
  queueAfter: z.uuid().optional(),
  mentions: z.array(z.strictObject({ kind: z.enum(['skills','apps']), name: z.string().min(1).max(300),
    path: z.string().min(1).max(2500) })).max(16).optional(),
})
const statusSchema = boundTurn.extend({ version: z.int().nonnegative().optional() })
const decisionSchema = boundTurn.extend({
  requestId: z.uuid(), choice: z.string().max(80),
  values: z.record(z.string(),z.union([z.string().max(32000),z.array(z.string().max(2000)).max(100)])).optional(),
})
const editSchema = boundTurn.extend({ queuedId: z.uuid(), action: z.enum(['remove','edit','first','steer']), text: prompt.optional() })

function newJob(entry) {
  const controller = new AbortController()
  let tick = 1
  const readers = new Set()
  const changed = () => {
    tick++
    for (const done of readers) done()
  }
  const log = timeline(changed)
  const questions = pendingQuestions(log, changed)
  const job = {
    ...entry, log, questions, changed, signal: controller.signal, phase: 'preparing',
    created: Date.now(),
    stop() {
      if (controller.signal.aborted) return
      try { job.interrupt?.() } catch {}
      controller.abort()
      questions.clear()
      changed()
    },
    async status(version, res) {
      if (version === tick && !controller.signal.aborted) {
        check(readers.size < 16, '此对话打开了太多窗口。', 409)
        await new Promise(resolve => {
          function done() {
            clearTimeout(timer)
            readers.delete(done)
            res?.off('close', done)
            resolve()
          }
          const timer = setTimeout(done, 8000)
          readers.add(done)
          res?.once('close', done)
        })
      }
      if (version === tick) return { unchanged: true, version }
      return { turnId: job.id, version: tick, phase: job.phase, created: job.created, actual: job.actual,
        canSteer: !!job.steer && !!job.remoteTurn, pending: questions.list(), content: log.limit() }
    },
  }
  return job
}

function validate(body, files) {
  check(body.text || files.length || body.reuseFrom || body.operation !== 'message', '请输入消息或添加附件。')
  check(!body.reuseFrom || !files.length, '重试只能引用同一对话的原附件。')
  if (body.selection.provider !== 'codex')
    check(body.operation === 'message' && !body.goal && !body.fast && !body.mentions?.length,
      '当前引擎不支持此 Codex 功能。')
  if (body.operation !== 'message')
    check(!files.length && !body.reuseFrom && !body.mentions?.length && !body.plan && !body.goal, '请单独发起审查或压缩。')
  if (body.operation === 'shell')
    check(/^\s*\$\s*\S/u.test(body.text), '请输入要执行的本机命令。')
  if (body.review) check(body.operation === 'review', '请在审查模式下选择范围。')
}

async function attachments(db, id) {
  return (await db.query('SELECT a.id,a.path,a.size FROM conversation_attachments l ' +
    'JOIN attachments a ON a.id=l."attachmentId" WHERE l."conversationId"=$1 ORDER BY l.ordinal', [id])).rows
}

export function nativeJobs(pool, settings) {
  const jobs = new Map()
  let closing = false
  const running = new Set()
  function find(body) {
    const job = jobs.get(body.threadId)
    check(job && job.id === body.turnId && job.agentEpoch === body.agentEpoch && !job.signal.aborted &&
      job.phase !== 'saving', '本轮已结束或权限已变化，请刷新后核对。', 409)
    return job
  }
  async function submit(data, files = []) {
    const body = parse(sendSchema, data)
    validate(body, files)
    const selection = await settings.resolve(body.selection)
    const { text, threadId, agentEpoch, dirId, operation, plan, access, fast, goal, review, mentions } = body
    const options = { dirId, operation, plan, access, fast, goal, review, mentions }
    await ensureDefaultWorkspaceDirs(pool)
    return tx(pool, async db => {
      check(!closing && (jobs.size < 8 || body.queueAfter), '原生助手正忙，请稍后发送。', 409)
      const { cwd } = await workspace(db, body, { create: true })
      if (body.queueAfter) {
        find({ ...body, turnId: body.queueAfter })
        const count = await one(db, 'SELECT count(*)::int AS n FROM conversations WHERE "threadId"=$1 AND status=\'queued\'', [threadId])
        check(count.n < 20, '排队消息已达 20 条，请稍后再发送。', 409)
      } else {
        await assertThreadIdle(db, threadId)
        check(!jobs.has(threadId), '本轮尚未结束。', 409)
      }
      if (body.reuseFrom) {
        const original = await one(db,'SELECT id FROM conversations WHERE id=$1 AND "threadId"=$2 AND "agentMode"=\'native\'',
          [body.reuseFrom, threadId])
        check(original, '只能重用本对话中的原生附件。', 409)
      }
      const { id } = await createTurn(db, { threadId, text, files, reuseFrom: body.reuseFrom })
      const info = { ...options, ...(dirId ? {} : { scratch: cwd }) }
      const turn = await one(db,
        'UPDATE conversations SET "agentMode"=\'native\',"agentEpoch"=$2,selection=$3,"nativeInfo"=$4,status=$5 WHERE id=$1 RETURNING *',
        [id, agentEpoch, selection, info, body.queueAfter ? 'queued' : 'generating'])
      await db.query('INSERT INTO native_chat("conversationId",cwd) VALUES ($1,$2)', [id,cwd])
      if (!body.queueAfter) {
        await recordThreadTurn(db, threadId, { text, provider: selection.provider, hasFiles: !!files.length })
        await db.query('UPDATE chat_threads SET "nativeActive"=true WHERE id=$1', [threadId])
        afterCommit(db, () => launch({ id, text, threadId, agentEpoch, selection, options, cwd, files }))
      }
      return turn
    })
  }

  function launch(entry) {
    const job = newJob(entry)
    jobs.set(job.threadId, job)
    if (closing) job.stop()
    // A navigation, closed window or lost POST response must not destroy a turn.
    const task = execute(job).catch(async () => {
      job.stop()
      await tx(pool, async db => {
        await db.query('UPDATE conversations SET status=\'failed\',error=$2 WHERE "threadId"=$1 AND status IN (\'generating\',\'queued\') AND "agentEpoch"=$3',
          [job.threadId, '保存原生回复时中断，请核对已执行的操作。', job.agentEpoch])
        await db.query('UPDATE chat_threads SET "nativeActive"=false WHERE id=$1 AND "agentEpoch"=$2', [job.threadId, job.agentEpoch])
      }).catch(() => {})
    }).finally(() => {
      if (jobs.get(job.threadId) === job) jobs.delete(job.threadId)
      job.changed()
      running.delete(task)
    })
    running.add(task)
  }

  async function execute(job) {
    const { id, threadId, agentEpoch, signal, log, files, cwd } = job
    let error, answer
    try {
      if (signal.aborted) throw stopped()
      const context = files.length ? await attachmentContext(pool, id, files) : []
      check(!files.length || context.length > 0, '附件可能包含敏感信息，仅保存在本机。此消息没有发给模型。')
      job.previous = await previousSession(pool, job)
      if (signal.aborted) throw stopped()
      check(await realpath(cwd).catch(() => '') === cwd, '目录已经变化，请重新选择。', 409)
      await runEngine(job, context)
      if (signal.aborted) throw stopped()
      answer = log.finish()
      check(answer || log.content.items.some(i => ['file','image','tool','command'].includes(i.type)),
        '引擎没有返回可显示的内容，请核对操作后重试。', 502)
    } catch (err) {
      error = signal.aborted ? stopped().message : err.status ? err.message : '原生对话中断，请检查本机引擎。'
      answer = log.finish(true)
    }
    job.phase = 'saving'
    job.questions.clear()
    job.changed()
    const content = log.limit()
    const meta = {
      elapsed: Date.now() - job.created, actual: job.actual, usage: content.usage, hasDiff: !!content.diff,
      hasPlan: !!content.plan?.length || content.items.some(i => i.type === 'plan'),
      interrupted: signal.aborted, ...(content.goal ? { goal: content.goal } : {}),
    }
    await tx(pool, async db => {
      await verify(db, job)
      const saved = await one(db, 'UPDATE conversations SET summary=$2,error=$3,status=$4,"nativeInfo"="nativeInfo" || $5::jsonb ' +
        'WHERE id=$1 AND status=\'generating\' AND "agentEpoch"=$6 RETURNING id',
        [id, answer || '', error || null, error ? 'failed' : 'ready', meta, agentEpoch])
      check(saved, '本轮已经结束。', 409)
      await db.query('UPDATE native_chat SET content=$2,"sessionId"=$3,"remoteTurn"=$4 WHERE "conversationId"=$1',
        [id, content, job.remoteTurn || !error ? job.sessionId : null, job.remoteTurn])
      for (const asset of log.assets.values()) {
        await db.query('INSERT INTO native_chat_assets(id,"conversationId",mime,content) VALUES ($1,$2,$3,$4)',
          [asset.id, id, asset.mime, asset.bytes])
      }
      await db.query('UPDATE conversation_attachments SET mode=\'file\',note=\'未发送\' WHERE "conversationId"=$1 AND mode=\'pending\'', [id])
      let next
      if (error || closing) {
        const suspended = await db.query('UPDATE conversations SET status=\'failed\',error=$3 WHERE "threadId"=$1 AND "agentEpoch"=$2 AND status=\'queued\' RETURNING id',
          [threadId, agentEpoch, '上一轮已停止或中断，本条未发送。可编辑后重新发送。'])
        if (suspended.rowCount)
          await db.query('UPDATE conversation_attachments SET mode=\'file\',note=\'未发送\' WHERE "conversationId"=ANY($1::uuid[])', [suspended.rows.map(x=>x.id)])
      } else {
        next = await one(db, 'SELECT c.id,c.text,c.selection,c."nativeInfo" AS options,n.cwd FROM conversations c JOIN native_chat n ON n."conversationId"=c.id ' +
          'WHERE c."threadId"=$1 AND c."agentEpoch"=$2 AND c.status=\'queued\' ORDER BY c."createdAt", c.id LIMIT 1', [threadId, agentEpoch])
      }
      if (next) {
        await db.query('UPDATE conversations SET status=\'generating\',"createdAt"=clock_timestamp() WHERE id=$1',[next.id])
        const pendingFiles = await attachments(db, next.id)
        await recordThreadTurn(db, threadId, { text: next.text, provider: next.selection.provider, hasFiles: !!pendingFiles.length })
        afterCommit(db, () => launch({ ...next, files: pendingFiles, threadId, agentEpoch }))
      } else {
        await db.query('UPDATE chat_threads SET "nativeActive"=false,"updatedAt"=now() WHERE id=$1', [threadId])
        afterCommit(db, () => { jobs.delete(threadId) })
      }
    })
  }

  async function steer(job, text) {
    check(job.steer && text && !job.steering, '当前无法补充，请加入队列。', 409)
    job.steering = true
    try {
      await job.steer(text)
      job.log.add({ type: 'steer', text })
    } finally { job.steering = false }
    return { ok: true }
  }

  async function queue(data) {
    const body = parse(editSchema, data)
    const { queuedId, threadId, action, text } = body
    return tx(pool, async db => {
      const job = find(body)
      const row = await one(db, 'SELECT * FROM conversations WHERE id=$1 AND "threadId"=$2 AND "agentEpoch"=$3 AND status=\'queued\'', [queuedId, threadId, job.agentEpoch])
      check(row, '这条消息已发出或已移除。', 409)
      if (action === 'edit') {
        check(text, '请输入消息。')
        await db.query('UPDATE conversations SET text=$2 WHERE id=$1', [queuedId, text])
      } else if (action === 'first') {
        await db.query('UPDATE conversations SET "createdAt"=(SELECT min("createdAt")-interval \'1 millisecond\' FROM conversations WHERE "threadId"=$2 AND status=\'queued\') WHERE id=$1', [queuedId,threadId])
      } else {
        const linked = await attachments(db, queuedId)
        if (action === 'steer') {
          check(!linked.length && row.nativeInfo.operation === 'message' && !row.nativeInfo.mentions?.length &&
            row.selection.provider === job.selection.provider && row.nativeInfo.dirId === job.options.dirId,
          '仅可将同引擎、同目录的纯文字补充到本轮。')
          await steer(job, row.text)
        }
        await db.query('DELETE FROM conversation_attachments WHERE "conversationId"=$1', [queuedId])
        await db.query('DELETE FROM conversations WHERE id=$1',[queuedId])
        if (linked.length) {
          const { cleanupOrphanAttachments } = await import('../attachments.mjs')
          await cleanupOrphanAttachments(db, linked.map(x => x.id))
        }
      }
      return { ok: true }
    })
  }

  return {
    submit,
    async status(data, res) {
      const body = parse(statusSchema, data)
      const job = jobs.get(body.threadId)
      if (!job || job.agentEpoch !== body.agentEpoch || job.id !== body.turnId) return { ended: true }
      const result = await job.status(body.version, res)
      return jobs.get(body.threadId) === job ? result : { ended: true }
    },
    decide(data) {
      const body = parse(decisionSchema, data)
      find(body).questions.settle(body.requestId, body.choice, body.values)
      return { ok: true }
    },
    cancel(data) {
      find(parse(boundTurn, data)).stop()
      return { ok: true }
    },
    steer(data) {
      const body = parse(boundTurn.extend({ text: prompt }), data)
      return steer(find(body), body.text)
    },
    queue,
    asset(threadId, turnId, id) {
      const job = jobs.get(threadId)
      if (job?.id === turnId) return [...job.log.assets.values()].find(x=>x.id === id)
    },
    async close() {
      closing = true
      for (const job of jobs.values()) job.stop()
      while (running.size) await Promise.allSettled([...running])
    },
  }
}
