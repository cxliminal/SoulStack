import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { check, tx } from './db.mjs'
import { approvalSettings } from './approval-settings.mjs'

const identity = z.strictObject({ threadId: z.uuid(), agentEpoch: z.uuid() })
const cancellation = identity.extend({ turnId: z.uuid() })
const decision = cancellation.extend({ requestId: z.uuid(), decision: z.enum(['approve', 'reject']) })

// Keep prompts, command arguments and file previews in memory only. The browser
// can settle an existing request once. It cannot supply an operation to run.
export function workApprovals(pool) {
  const jobs = new Map()

  function find(schema, body) {
    check(schema.safeParse(body).success, '工作助手请求参数无效。')
    const job = jobs.get(body.threadId)
    if (!job && schema === identity) return null
    check(
      job && job.epoch === body.agentEpoch && (!body.turnId || job.turnId === body.turnId),
      '工作助手已结束或权限已变化。',
      409,
    )
    return job
  }

  function start(thread, turn, approvalPolicy) {
    const abort = new AbortController()
    const job = {
      epoch: thread.agentEpoch,
      turnId: turn.id,
      steps: [],
      pending: null,
      signal: abort.signal,
      cancel() {
        abort.abort()
        job.pending?.resolve('cancelled')
      },
      check() {
        check(!abort.signal.aborted, '本轮工作已停止。已执行的操作不会自动撤销。', 409)
      },
      async save(db = pool) {
        const updated = await db.query(
          `UPDATE conversations SET "agentSteps"=$2 WHERE id=$1 AND status='generating'
            AND EXISTS (SELECT 1 FROM chat_threads WHERE id=$3 AND "agentMode"=$5 AND "agentEpoch"=$4)`,
          [turn.id, JSON.stringify(job.steps), thread.id, job.epoch, thread.agentMode],
        )
        check(updated.rowCount, '当前工作权限已失效。', 409)
      },
      async tryAutoApprove(step) {
        const action = 'work.' + step.tool
        if (!approvalPolicy?.revision || !approvalPolicy.enabled.includes(action)) return false
        // Serialize the grant with settings changes. Never hold the lock during tool execution.
        return tx(pool, async (db) => {
          const current = await approvalSettings(db)
          if (current.revision !== approvalPolicy.revision || !current.enabled.includes(action)) return false
          job.check()
          step.approved = true
          step.automatic = true
          await job.save(db)
          return true
        })
      },
      async ask(preview) {
        job.check()
        const { promise, resolve } = Promise.withResolvers()
        const expires = Date.now() + 5 * 60_000
        const timer = setTimeout(() => resolve('expired'), expires - Date.now())
        job.pending = { preview: { ...preview, id: randomUUID(), expires }, resolve }
        try {
          return await promise
        } finally {
          clearTimeout(timer)
          job.pending = null
        }
      },
      close() {
        jobs.delete(thread.id)
      },
    }
    check(!jobs.has(thread.id), '该对话正在处理另一个任务。', 409)
    jobs.set(thread.id, job)
    return job
  }

  return {
    start,
    status(body) {
      const job = find(identity, body)
      return job
        ? { turnId: job.turnId, steps: job.steps, pending: job.pending?.preview || null }
        : { turnId: null }
    },
    decide(body) {
      const job = find(decision, body)
      const pending = job.pending
      check(
        pending && pending.preview.id === body.requestId && pending.preview.expires > Date.now(),
        '这次操作已经处理或过期。',
        409,
      )
      job.pending = null
      pending.resolve(body.decision === 'approve' ? 'approved' : 'rejected')
      return { ok: true }
    },
    cancel(body) {
      find(cancellation, body).cancel()
      return { ok: true }
    },
    close() {
      for (const job of jobs.values()) job.cancel()
    },
  }
}
