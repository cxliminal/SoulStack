import { z } from 'zod'
import { check, one } from './db.mjs'
import { multipart } from './attachments.mjs'
import { nativeJobs } from './native/jobs.mjs'
import { fileNames, readFilePreview, boundTurn, parse, verify } from './native/workspace.mjs'
import { catalog, fork, history, importHistory } from './native/history.mjs'
import * as git from './native/git.mjs'

export function mountNativeChat(app, pool, settings) {
  const jobs = nativeJobs(pool, settings)
  const route = (name, fn) => app.post('/api/agent/native/' + name, async (req, res) => {
    const value = await fn(req.body, res)
    if (!res.destroyed) res.json(value)
  })
  app.post('/api/agent/native/send', async (req,res) => {
    if (req.is('multipart/form-data')) {
      const { payload, files } = await multipart(req)
      delete payload.paths
      res.json(await jobs.submit(payload, files))
    } else res.json(await jobs.submit(req.body))
  })
  for (const name of ['status','decide','cancel','steer','queue']) route(name, jobs[name])
  route('files', body => fileNames(pool, body))
  route('catalog', body => catalog(pool, body))
  route('history', body => history(pool, body))
  route('import', body => importHistory(pool, body))
  route('fork', body => fork(pool, body))
  route('git/status', body => git.status(pool, body))
  route('git/stage', body => git.stage(pool, body))
  route('git/unstage', body => git.unstage(pool, body))
  route('git/commit', body => git.commit(pool, body))
  route('git/push', body => git.push(pool, body))
  route('git/pr', body => git.createPr(pool, body))
  route('open', body => git.open(pool, body))
  route('detail', async data => {
    const body = parse(boundTurn, data)
    await verify(pool, body)
    const value = await one(pool, 'SELECT n.content,n."sessionId",n."remoteTurn" FROM native_chat n ' +
      'JOIN conversations c ON n."conversationId"=c.id WHERE c."threadId"=$1 AND c.id=$2 AND c."agentMode"=\'native\'',
      [body.threadId,body.turnId])
    check(value, '没有找到这条消息。', 404)
    return value
  })
  app.post('/api/agent/native/asset', async (req,res) => {
    const { threadId, turnId, id, agentEpoch } = parse(boundTurn.extend({ id: z.uuid() }), req.body)
    await verify(pool,{threadId,agentEpoch})
    const file = jobs.asset(threadId,turnId,id) || await one(pool,'SELECT a.mime,a.content AS bytes FROM native_chat_assets a ' +
      'JOIN conversations c ON a."conversationId"=c.id WHERE a.id=$1 AND c.id=$2 AND c."threadId"=$3',
      [id,turnId,threadId])
    check(file, '图片不存在。', 404)
    res.set('Content-Disposition','attachment').type(file.mime).send(file.bytes)
  })
  app.post('/api/agent/native/file', async (req,res) => {
    const file = await readFilePreview(pool,req.body)
    res.set('Content-Disposition','attachment').type(file.mime).send(file.bytes)
  })
  return jobs
}
