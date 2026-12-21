import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { fixture } from './fixture.mjs'
import { one } from '../server/db.mjs'
import { startService } from '../server/service.mjs'

test('启动时先独占端口，再恢复中断的对话、自动化和投递，不影响正常对话或重复投递', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  await pool.query(`INSERT INTO chat_threads(title,"cliSessionId","cliSessions")
    VALUES ('断线','old','{"codex":"old"}'),('正常','fine','{"codex":"fine"}');
    INSERT INTO conversations(text,"threadId", status)
      SELECT title,id,CASE WHEN title='断线' THEN 'generating' ELSE 'ready' END
      FROM chat_threads WHERE title IN ('断线','正常');
    INSERT INTO attachments(path,content) VALUES ('中断.txt','abc');
    INSERT INTO conversation_attachments("conversationId","attachmentId",ordinal)
      SELECT c.id,a.id,0 FROM conversations c CROSS JOIN attachments a WHERE c.text='断线';
    INSERT INTO automations(name,prompt,rrule) VALUES ('测试规则','测试','FREQ=DAILY');
    INSERT INTO automation_runs("automationId","conversationId")
      SELECT a.id,c.id FROM automations a CROSS JOIN conversations c WHERE c.text='断线';
    INSERT INTO tasks(title) VALUES ('未接收回执'),('待发');
    INSERT INTO reminders("taskId","scheduledAt",zone,status)
      SELECT id,now(),'Asia/Shanghai',CASE WHEN title='待发' THEN 'pending' ELSE 'sending' END FROM tasks;
    INSERT INTO backup_runs(trigger,status) VALUES ('manual','running');`)
  const launched = await one(
    pool,
    `INSERT INTO chat_threads(title,"agentMode","nativeActive")
    VALUES ('原生断线','native',true) RETURNING id,"agentEpoch"`,
  )
  const work = await one(
    pool,
    `INSERT INTO chat_threads(title,"agentMode")
    VALUES ('工作断线','work') RETURNING id,"agentEpoch"`,
  )
  await pool.query(
    `INSERT INTO conversations(text,"threadId",status,"agentMode","agentEpoch","agentSteps")
    VALUES ('未授权',$1,'generating','work',$2,'[{"tool":"write","status":"pending"}]')`,
    [work.id, work.agentEpoch],
  )
  const occupying = createServer().listen(0, '127.0.0.1')
  await once(occupying, 'listening')
  const port = occupying.address().port
  let starts = 0
  function start() {
    starts++
    return async () => {}
  }
  try {
    await assert.rejects(startService(pool, { port, start }), { code: 'EADDRINUSE' })
    assert.equal((await one(pool, "SELECT status FROM conversations WHERE text='断线'")).status, 'generating')
    assert.equal(starts, 0)
  } finally {
    occupying.close()
    await once(occupying, 'close')
  }
  for (let i = 1; i <= 2; i++) {
    const service = await startService(pool, { port, start })
    try {
      assert.equal(starts, i)
      assert.equal((await fetch(`http://127.0.0.1:${port}/api/state`)).status, 200)
      assert.equal((await one(pool, "SELECT status FROM conversations WHERE text='断线'")).status, 'failed')
      assert.equal((await one(pool, "SELECT status FROM conversations WHERE text='正常'")).status, 'ready')
      const broken = await one(pool, "SELECT * FROM chat_threads WHERE title='断线'")
      assert.equal(broken.cliSessionId, null)
      const native = await one(pool, 'SELECT * FROM chat_threads WHERE id=$1', [launched.id])
      assert.equal(native.nativeActive, false)
      assert.notEqual(native.agentEpoch, launched.agentEpoch)
      assert.notEqual(
        (await one(pool, 'SELECT * FROM chat_threads WHERE id=$1', [work.id])).agentEpoch,
        work.agentEpoch,
      )
      const interrupted = await one(pool, 'SELECT * FROM conversations WHERE "threadId"=$1', [work.id])
      assert.equal(interrupted.status, 'failed')
      assert.match(interrupted.error, /未确认的操作已失效/)
      assert.deepEqual(broken.cliSessions, {})
      assert.deepEqual((await one(pool, "SELECT * FROM chat_threads WHERE title='正常'")).cliSessions, {
        codex: 'fine',
      })
      assert.equal((await one(pool, 'SELECT mode FROM conversation_attachments')).mode, 'file')
      const run = await one(pool, 'SELECT * FROM automation_runs')
      assert.equal(run.status, 'failed')
      assert.ok(run.finishedAt)
      const reminders = (await pool.query('SELECT status,"sentAt" FROM reminders ORDER BY status')).rows
      assert.deepEqual(reminders, [
        { status: 'pending', sentAt: null },
        { status: 'unknown', sentAt: null },
      ])
      assert.equal((await one(pool, 'SELECT status FROM backup_runs')).status, 'failed')
    } finally {
      await service.close()
    }
  }
})
