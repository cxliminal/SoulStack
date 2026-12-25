import { once } from 'node:events'
import { createServer } from 'node:http'
import { appFor } from './app.mjs'
import { migrate, one, tx } from './db.mjs'
import { syncBuiltinHolidays } from './holidays.mjs'
import { startWorker } from './worker.mjs'

async function recoverInterruptedWork(db) {
  await syncBuiltinHolidays(db)
  // A CLI may have advanced its own transcript even though its response was never
  // committed here. Only the interrupted threads need a new session on restart.
  await db.query(`
    UPDATE video_encodings SET status='interrupted',"finishedAt"=now(),error='任务中断，已导出的文件保留。核对后可重试。'
      WHERE status IN ('queued','running');
    UPDATE media_downloads SET status='interrupted',"finishedAt"=now(),error='本机服务曾中断，可手动续传。'
      WHERE status IN ('queued','running');
    UPDATE chat_threads SET "nativeActive"=false, "agentEpoch"=gen_random_uuid() WHERE "nativeActive";
    UPDATE chat_threads SET "cliSessionId"=NULL, "cliSessions"='{}', "agentEpoch"=gen_random_uuid()
      WHERE id IN (SELECT "threadId" FROM conversations WHERE status='generating');
    UPDATE conversation_attachments SET mode='file',note='服务曾中断，可重新发送。' WHERE mode='pending';
    UPDATE conversations SET status='failed',error=CASE
      WHEN status='queued' THEN '服务已重启，本条排队消息未发送。'
      WHEN "agentMode"='native' THEN '服务曾中断，待确认的请求已失效。请先核对已完成的操作，再决定是否重试。'
      WHEN "agentMode"='work' THEN '服务曾中断，未确认的操作已失效。请先核对已执行的操作，再决定是否重试。'
      WHEN "agentEpoch" IS NOT NULL THEN '服务曾中断，请重新查阅资料。'
      ELSE '服务曾中断，请重新生成提案。' END WHERE status IN ('generating','queued');
    UPDATE automation_runs SET status='failed',error='服务曾中断，本次自动化未完成，请手动重新运行。',
      "finishedAt"=now(),"updatedAt"=now() WHERE status='running';`)
  for (const table of [
    'reminders',
    'auto_reminders',
    'birthday_reminders',
    'focus_alerts',
    'learning_review_alerts',
  ]) {
    await db.query(`UPDATE ${table} SET status='unknown',
      error='投递中断，无法核实送达。请查看通知中心，不会自动重发。' WHERE status='sending'`)
  }
  if ((await one(db, 'SELECT pg_try_advisory_xact_lock(413722) AS acquired')).acquired) {
    await db.query(`UPDATE backup_runs SET status='failed', error='上次备份中断，请重新备份。',
                    "finishedAt"=now() WHERE status='running'`)
  }
}

export async function startService(
  pool,
  { port = 4761, host = process.env.SOULSTACK_BIND || '127.0.0.1', start = startWorker } = {},
) {
  // Claim the local port before touching live jobs. A second launcher that fails
  // to bind must never mark the first process's in-flight work as interrupted.
  let app, stop, closing
  const server = createServer((req, res) => {
    if (app) return app(req, res)
    res.writeHead(503, {
      'Content-Type': 'application/json; charset=utf-8',
      'Retry-After': '1',
      'Cache-Control': 'no-store',
    })
    res.end(JSON.stringify({ error: '服务正在恢复，请稍后重试。' }))
  })
  server.listen(port, host)
  await once(server, 'listening')
  const close = () =>
    (closing ??= Promise.all([
      new Promise((resolve) => server.close(resolve)),
      app?.locals.closeAgents(),
      stop?.(),
    ]))
  try {
    await migrate(pool)
    await tx(pool, recoverInterruptedWork)
    const workerControl = {}
    app = appFor(pool, { workerControl })
    stop = start(pool)
    workerControl.pause = stop.pause
    workerControl.resume = stop.resume
    return { server, close }
  } catch (error) {
    await close()
    throw error
  }
}
