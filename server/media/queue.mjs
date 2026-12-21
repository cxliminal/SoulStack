import { randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { afterCommit, check, one, tx } from '../db.mjs'
import { encryptSecret, decryptSecret } from '../dbstudio-crypto.mjs'
import { MEDIA_ID, mediaLabel, xHost } from '../../shared/media-downloads.mjs'
import { archiveRoot, inspectTools, setupMedia } from './tools.mjs'
import { friendlyMediaError, revealMedia, runMediaProcess } from './process.mjs'
import { parseBatch, parseMediaSpec } from './spec.mjs'

const active = new Set()
const publicColumns = `id,ordinal,origin,label,mode,live,archive,browser,status,stats,error,
  "cursorEnc" IS NOT NULL AS "hasCursor","createdAt","startedAt","finishedAt"`

async function installed(db) {
  check(
    await one(db, 'SELECT 1 FROM installed_modules WHERE "moduleId"=$1', [MEDIA_ID]),
    '媒体下载扩展已卸载。',
    409,
  )
}

async function namespace(db) {
  await installed(db)
  await db.query('INSERT INTO media_archive DEFAULT VALUES ON CONFLICT DO NOTHING')
  return (await one(db, 'SELECT id FROM media_archive WHERE singleton')).id
}

// The installer may be called inside a chat approval transaction, without a pool.
export async function uninstallMedia(db, purge) {
  const current = await one(db, 'SELECT id FROM media_archive WHERE singleton')
  if (purge) {
    await db.query('DELETE FROM media_downloads')
    await db.query('DELETE FROM media_archive')
  } else {
    await db.query(`UPDATE media_downloads SET status='interrupted',"finishedAt"=now(),
      error='扩展已卸载，重装后可手动续传。' WHERE status IN ('queued','running')`)
  }
  if (!current) return
  afterCommit(db, async () => {
    const pending = [...active].filter((item) => item.archiveId === current.id)
    for (const item of pending) item.controller.abort('uninstall')
    await Promise.allSettled(pending.map((item) => item.done))
    if (purge) await rm(join(archiveRoot(), current.id), { recursive: true, force: true })
  })
}

function miniOrigin(o) {
  const { hostname, pathname } = new URL(o.url)
  if (xHost(hostname)) {
    const who = pathname.split('/')[1]
    if (who === 'search') return 'X 搜索'
    if (who === 'i') return pathname.endsWith('bookmarks') ? 'X 书签' : 'X'
    if (/^[A-Za-z0-9_]{1,15}$/.test(who)) return 'X · @' + who
  }
  return hostname.replace(/^www\./, '').slice(0, 120)
}

async function encodeItem(o) {
  const id = randomUUID()
  const { url, ...spec } = o
  return [
    id,
    await encryptSecret(JSON.stringify(spec), 'media-spec:' + id),
    miniOrigin(o),
    mediaLabel(o),
    o.mode,
    o.mode === 'video' && o.type === 'live',
    o.archive,
    o.browser,
  ]
}

async function readSpec(row, policy, withCursor = false) {
  const { ok, value } = await decryptSecret(row.specEnc, 'media-spec:' + row.id)
  check(ok, '本机密钥已变化，请重新输入来源和设置。', 409)
  const spec = JSON.parse(value)
  if (withCursor && row.cursorEnc) {
    const cursor = await decryptSecret(row.cursorEnc, 'media-cursor:' + row.id)
    check(cursor.ok, '无法读取游标，请从头增量同步。', 409)
    spec.cursor = cursor.value
  }
  return parseMediaSpec(spec, policy)
}

const mark = () => ({
  media: 0,
  sidecar: 0,
  bundle: 0,
  skipped: 0,
  filtered: 0,
  size: 0,
  files: [],
  logs: [],
})
function update(item, data) {
  const stats = item.stats
  if (data.event === 'file' && ['media', 'sidecar', 'bundle'].includes(data.kind)) {
    stats[data.kind]++
    stats.size += Number(data.size) || 0
    stats.files.unshift({ path: data.path, kind: data.kind, size: data.size })
    if (stats.files.length > 60) stats.files.pop()
    if (data.kind === 'media') delete stats.transfer
  } else if (data.event === 'progress') {
    stats.transfer = { bytes: data.bytes, total: data.total, speed: data.speed }
  } else if (data.event === 'cursor') {
    item.cursor = data.value
  } else if (data.event === 'log' || data.event === 'error') {
    stats.logs.push({ level: data.level || 'error', text: data.text })
    if (stats.logs.length > 32) stats.logs.shift()
  } else if (data.event === 'skip' || data.event === 'exists') stats.skipped++
  else if (data.event === 'filtered') stats.filtered++
}

function publicItem(row, item, details = false) {
  const { specEnc, cursorEnc, ...out } = row
  if (item && row.status === 'running') {
    out.stats = item.stats
    out.hasCursor = Boolean(item.cursor)
    out.stopping = item.controller.signal.aborted
  }
  if (!details) {
    const { files = [], logs = [], ...summary } = out.stats
    out.stats = {
      ...summary,
      latest: files.find((f) => f.kind === 'media')?.path || files[0]?.path || '',
      message: logs.at(-1)?.text,
    }
  }
  return out
}

async function storeStats(pool, item, status, error = '') {
  const secret = item.cursor ? await encryptSecret(item.cursor, 'media-cursor:' + item.id) : null
  if (item.controller.signal.reason === 'uninstall' && status !== 'running') {
    // The uninstall transaction already changed the status. Preserve the last page even if
    // cancellation arrived between progress checkpoints. Purged rows are never re-created.
    return tx(pool, (db) =>
      db.query(
        `UPDATE media_downloads SET stats=$2,"cursorEnc"=$3
      WHERE id=$1 AND status='interrupted'`,
        [item.id, item.stats, secret],
      ),
    )
  }
  await tx(pool, (db) =>
    db.query(
      `UPDATE media_downloads SET stats=$2,"cursorEnc"=$3, status=$4, error=$5,
      "finishedAt"=CASE WHEN $4='running' THEN NULL ELSE now() END
     WHERE id=$1 AND status='running'`,
      [item.id, item.stats, secret, status, error],
    ),
  )
}

export function createMediaQueue(
  pool,
  {
    run = runMediaProcess,
    inspect = inspectTools,
    setup = setupMedia,
    reveal = revealMedia,
    allowLocal = false,
  } = {},
) {
  const policy = { allowLocal }
  const tasks = new Map()
  let closed = false,
    pumping,
    requested = false,
    setupTask

  async function ready() {
    check(!closed, '本机服务正在停止。', 503)
    check((await inspect()).ready, '下载组件尚未就绪，请先检查运行环境。', 503)
  }

  async function checkOwner(item) {
    const owner = await one(
      pool,
      `SELECT 1 FROM media_archive WHERE id=$1
      AND EXISTS(SELECT 1 FROM installed_modules WHERE "moduleId"=$2)`,
      [item.archiveId, MEDIA_ID],
    )
    check(owner, '媒体下载扩展已卸载。', 409)
    item.controller.signal.throwIfAborted()
  }

  function start(archiveId, id, execute) {
    const item = { id, archiveId, controller: new AbortController(), stats: mark() }
    active.add(item)
    tasks.set(id, item)
    item.done = Promise.resolve()
      .then(() => execute(item))
      .finally(() => {
        tasks.delete(id)
        active.delete(item)
      })
    return item
  }

  async function perform(row, item) {
    let checkpoint,
      lastSaved = Date.now(),
      status = 'completed',
      error = ''
    const signal = item.controller.signal
    try {
      const options = await readSpec(row, policy)
      item.cursor = options.cursor
      await checkOwner(item)
      await run({
        operation: 'download',
        options,
        archiveId: item.archiveId,
        signal,
        allowLocal,
        onEvent(data) {
          update(item, data)
          if ((!checkpoint && Date.now() - lastSaved > 4000) || (data.event === 'cursor' && !checkpoint)) {
            lastSaved = Date.now()
            checkpoint = storeStats(pool, item, 'running')
              .catch(() => {})
              .finally(() => {
                checkpoint = null
              })
          }
        },
      })
    } catch (e) {
      status = 'failed'
      error = friendlyMediaError(e.message)
    }
    await checkpoint
    delete item.stats.transfer
    if (signal.aborted) {
      if (signal.reason === 'finish') {
        status = item.stats.media ? 'completed' : 'interrupted'
        error = item.stats.media ? '' : '录制已停止，尚未生成成片。可在目录中检查未完成的片段。'
      } else if (signal.reason === 'cancel') {
        status = 'cancelled'
        error = ''
      } else {
        status = 'interrupted'
        error = '任务中断，可手动续传。'
      }
    }
    if (status === 'completed') item.cursor = ''
    await storeStats(pool, item, status, error)
  }

  async function claim() {
    return tx(pool, async (db) => {
      if (closed) return null
      return one(
        db,
        `UPDATE media_downloads SET status='running',"startedAt"=now()
        WHERE id=(SELECT id FROM media_downloads WHERE status='queued' ORDER BY ordinal LIMIT 1)
          AND EXISTS(SELECT 1 FROM installed_modules WHERE "moduleId"=$1)
          AND NOT EXISTS(SELECT 1 FROM media_downloads WHERE status='running')
        RETURNING *, (SELECT id FROM media_archive WHERE singleton) AS "archiveId"`,
        [MEDIA_ID],
      )
    })
  }
  // Serialize downloads per workspace. Both engines write native archives and may share destinations.
  function kick() {
    requested = true
    if (pumping || closed) return
    pumping = (async () => {
      while (!closed) {
        requested = false
        const row = await claim()
        if (!row) break
        const next = start(row.archiveId, row.id, (item) => perform(row, item))
        if (closed) next.controller.abort('stop')
        await next.done
      }
    })()
      .catch((e) => console.error('媒体队列中断', e.code || e.name))
      .finally(() => {
        pumping = null
        if (requested && !closed) kick()
      })
  }

  async function auxiliary(operation, options, signal) {
    const archiveId = await tx(pool, namespace)
    check(!closed, '本机服务正在停止。', 503)
    check(
      [...tasks.values()].filter((t) => t.auxiliary).length < 3,
      '已有多个链接正在解析，请稍后重试。',
      429,
    )
    const task = start(archiveId, randomUUID(), async (item) => {
      await checkOwner(item)
      return run({ operation, options, allowLocal, archiveId, signal: item.controller.signal })
    })
    task.auxiliary = true
    const abort = () => task.controller.abort('cancel')
    signal?.addEventListener('abort', abort, { once: true })
    if (signal?.aborted) abort()
    try {
      const result = await task.done
      check(!task.controller.signal.aborted, '解析已取消。', 409)
      return result
    } finally {
      signal?.removeEventListener('abort', abort)
    }
  }

  async function enqueue(items) {
    await ready()
    if (items[0].mode === 'gallery' && items[0].filter) await auxiliary('validate', items[0])
    const records = await Promise.all(items.map(encodeItem))
    const ids = await tx(pool, async (db) => {
      check(!closed, '本机服务正在停止。', 503)
      await namespace(db)
      const { n } = await one(
        db,
        "SELECT count(*)::int AS n FROM media_downloads WHERE status IN ('running','queued')",
      )
      check(n + records.length <= 200, '等待中的任务过多，请等当前批次完成。', 409)
      for (const args of records) {
        await db.query(
          `INSERT INTO media_downloads(id,"specEnc",origin,label,mode,live,archive,browser)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,
          args,
        )
      }
      return records.map((r) => r[0])
    })
    kick()
    return { ids }
  }

  async function getJob(id) {
    check(z.uuid().safeParse(id).success, '任务编号无效。')
    const row = await one(
      pool,
      `SELECT ${publicColumns},"specEnc","cursorEnc" FROM media_downloads WHERE id=$1`,
      [id],
    )
    check(row, '任务不存在或记录已清除。', 404)
    return row
  }

  async function action(id, { op, path } = {}) {
    const row = await getJob(id)
    const item = tasks.get(id)
    const current = publicItem(row, item, true)
    if (op === 'details') {
      const cursor =
        item?.cursor ||
        (row.cursorEnc ? (await decryptSecret(row.cursorEnc, 'media-cursor:' + id)).value : '')
      return { job: current, cursor }
    }
    if (op === 'reuse') {
      const { url, ...options } = await readSpec(row, policy)
      return { options }
    }
    if (op === 'reveal') {
      check(
        typeof path === 'string' && current.stats.files?.some((f) => f.path === path),
        '只能定位本任务最近的文件。',
      )
      return reveal(path)
    }
    if (op === 'sync' || op === 'resume') {
      check(!['queued', 'running'].includes(row.status), '任务仍在执行。', 409)
      const spec = await readSpec(row, policy, op === 'resume')
      if (op === 'sync') spec.cursor = ''
      return enqueue([spec])
    }
    if (op === 'forget') {
      await tx(pool, async (db) => {
        await installed(db)
        const result = await db.query(
          "DELETE FROM media_downloads WHERE id=$1 AND status NOT IN ('running','queued')",
          [id],
        )
        check(result.rowCount, '任务仍在运行或记录已移除。', 409)
      })
      return { ok: true }
    }
    check(op === 'cancel' || (op === 'finish' && row.live), '不支持此任务操作。')
    if (op === 'cancel' && row.status === 'queued') {
      const result = await tx(pool, (db) =>
        db.query(
          `UPDATE media_downloads SET status='cancelled',"finishedAt"=now()
        WHERE id=$1 AND status='queued'`,
          [id],
        ),
      )
      if (result.rowCount) return { ok: true }
    }
    const running = tasks.get(id)
    check(running && !running.auxiliary, '任务状态已变化，请刷新后重试。', 409)
    running.controller.abort(op)
    await running.done
    return { ok: true }
  }

  async function list(query = {}) {
    const before = String(query.before || '')
    check(!before || /^\d{1,18}$/.test(before), '分页参数无效。')
    // Show all active tasks in queue order. Paginate only finished history, so an older
    // running job never vanishes behind a batch of newly submitted sources.
    const { rows } = await pool.query(
      `SELECT * FROM (
       (SELECT ${publicColumns} FROM media_downloads WHERE status IN ('running','queued'))
       UNION ALL
       (SELECT ${publicColumns} FROM media_downloads WHERE status NOT IN ('running','queued')
        AND ($1::bigint IS NULL OR ordinal < $1) ORDER BY ordinal DESC LIMIT 51)
       ) results ORDER BY CASE WHEN status IN ('queued','running') THEN ordinal END, ordinal DESC`,
      [before || null],
    )
    const pending = [],
      history = []
    for (const row of rows) {
      const job = publicItem(row, tasks.get(row.id))
      if (row.status === 'running' || row.status === 'queued') pending.push(job)
      else history.push(job)
    }
    const running = pending.find((job) => job.status === 'running') || null
    return {
      jobs: [...pending, ...history.slice(0, 50)],
      running,
      queued: pending.length - (running ? 1 : 0),
      next: history.length > 50 ? history[49].ordinal : null,
    }
  }

  async function close() {
    closed = true
    for (const item of tasks.values()) item.controller.abort('stop')
    await Promise.allSettled([setupTask, pumping, ...[...tasks.values()].map((item) => item.done)])
    await tx(pool, (db) =>
      db.query(`UPDATE media_downloads SET status='interrupted',"finishedAt"=now(),
      error='本机服务已停止，可手动续传。' WHERE status IN ('queued','running')`),
    )
  }

  return {
    action,
    list,
    close,
    inspect,
    async installTools(body) {
      check(body?.op === 'install-downloaders', '请在运行环境中确认安装下载器。')
      if (setupTask) return setupTask
      const current = await inspect(true)
      if (current.ready) return current
      check(current.canSetup, '请检查自定义 Python 或本机 FFmpeg 和 FFprobe。', 409)
      await installed(pool)
      check(!closed, '本机服务正在停止。', 503)
      check(!tasks.size, '请在当前任务完成后安装下载器。', 409)
      return (setupTask ??= Promise.resolve()
        .then(setup)
        .finally(() => {
          setupTask = null
        }))
    },
    revealRoot: () => reveal(),
    submit: (body) => enqueue(parseBatch(body, policy)),
    async probe(body, signal) {
      const items = parseBatch(body, policy)
      check(items.length === 1 && items[0].mode === 'video', '请单独输入一条影音链接进行解析。')
      await ready()
      return auxiliary('probe', items[0], signal)
    },
  }
}

export function mountMedia(app, pool, options) {
  const q = createMediaQueue(pool, options)
  const base = '/api/' + MEDIA_ID
  app.get(base + '/state', async (req, res) => res.json(await q.list(req.query)))
  app.get(base + '/tools', async (req, res) => res.json(await q.inspect(req.query.refresh === '1')))
  app.post(base + '/tools', async (req, res) => res.json(await q.installTools(req.body)))
  app.post(base + '/probe', async (req, res) => {
    const controller = new AbortController()
    res.on('close', () => {
      if (!res.writableEnded) controller.abort()
    })
    res.json(await q.probe(req.body, controller.signal))
  })
  app.post(base + '/jobs', async (req, res) => res.json(await q.submit(req.body)))
  app.post(base + '/jobs/:id', async (req, res) => res.json(await q.action(req.params.id, req.body)))
  app.post(base + '/reveal', async (_req, res) => res.json(await q.revealRoot()))
  return q
}
