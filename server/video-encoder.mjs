import { randomUUID } from 'node:crypto'
import { videoFile } from '../shared/video-encoder.mjs'
import { homedir } from 'node:os'
import { basename, dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { lstat, mkdir, opendir, realpath } from 'node:fs/promises'
import { z } from 'zod'
import { check, one, tx } from './db.mjs'
import { outputRoot } from './media/tools.mjs'
import { inspectEncoder, runEncoder, pickEncodingPath, openEncodingOutput } from './encoder-process.mjs'

const base = '/api/video-encoder'
const defaultOutput = () => join(outputRoot(), '视频编码')
const optionsSchema = z.strictObject({
  preset: z.enum(['clean', 'light_dedup']).default('clean'),
  codec: z.enum(['force_h264', 'force_hevc', 'auto_switch']).default('force_h264'),
  hwaccel: z.enum(['none', 'videotoolbox', 'nvenc']).default('none'),
  workers: z.number().int().min(1).max(8).default(1),
  fps: z.number().min(1).max(120).optional(),
  seed: z.number().int().nonnegative().optional(),
  dry_run: z.boolean().default(false),
})
const outputName = /^SoulStack-\d{14}-[0-9a-f]{12}$/
const finished = (job) => !['queued', 'running'].includes(job.status)
const jobById = (db, id) => one(db, 'SELECT * FROM video_encodings WHERE id=$1', [id])
function absolute(value) {
  check(
    typeof value === 'string' && value && value.length < 4096 && !value.includes('\0'),
    '请填写本机文件或目录的完整路径。',
  )
  if (value.startsWith('~/')) value = join(homedir(), value.slice(2))
  check(isAbsolute(value), '请使用本机绝对路径。')
  return resolve(value)
}
async function source(value) {
  const path = absolute(value)
  const info = await lstat(path).catch(() => null)
  check(
    info?.isDirectory() || (info?.isFile() && videoFile.test(path)),
    '请选择存在的本地视频或视频目录，不支持符号链接。',
  )
  const input = await realpath(path)
  check(
    !['/', '/Users', homedir(), '/System', '/private', '/Volumes'].includes(input),
    '请选择具体的素材文件夹。',
  )
  return { input, folder: info.isDirectory() }
}
async function plan(job, signal) {
  const { input, folder } = await source(job.input)
  check(input === job.input, '源路径已更改，请重新选择。')
  const files = []
  const stack = folder ? [''] : []
  if (!folder) files.push(basename(input))
  while (stack.length) {
    signal.throwIfAborted()
    const rel = stack.pop()
    const path = join(input, rel)
    check((await realpath(path)) === path, '目录位置已变化，请重新选择。')
    for await (const entry of await opendir(path)) {
      signal.throwIfAborted()
      if (entry.name.startsWith('.')) continue
      const name = join(rel, entry.name)
      if (entry.isDirectory() && !outputName.test(entry.name)) stack.push(name)
      else if (entry.isFile() && videoFile.test(name)) files.push(name)
    }
  }
  check(files.length, '文件夹中没有找到可处理的视频。')
  const order = new Intl.Collator('zh-CN', { numeric: true })
  files.sort((a, b) => order.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0))
  const used = new Set()
  return files.map((name, index) => {
    const stem = name.slice(0, -extname(name).length)
    let target = stem + '.mp4',
      suffix = 1
    while (used.has(target.normalize('NFC').toLowerCase())) target = stem + ' (' + ++suffix + ').mp4'
    used.add(target.normalize('NFC').toLowerCase())
    return { index, input: folder ? join(input, name) : input, output: join(job.output, target) }
  })
}

async function installed(db) {
  check(
    await one(db, 'SELECT 1 FROM installed_modules WHERE "moduleId"=\'video-encoder\''),
    '视频编码扩展尚未安装。',
    409,
  )
}
function message(e) {
  return e.status
    ? e.message
    : e.code === 'ENOSPC'
      ? '磁盘空间不足。'
      : e.code === 'EACCES' || e.code === 'EPERM'
        ? '无法访问文件，请检查读写权限。'
        : String(e.message || '任务执行失败。').slice(0, 500)
}
async function saveReport(pool, id, index, report) {
  await tx(pool, async (db) => {
    await db.query('INSERT INTO video_encoding_reports("jobId",ordinal,report) VALUES ($1,$2,$3)', [
      id,
      index,
      report,
    ])
    const failure = report.status === 'failed' ? 1 : 0
    await db.query(
      'UPDATE video_encodings SET processed=processed+1,succeeded=succeeded+(1-$2::int),failed=failed+$2::int WHERE id=$1',
      [id, failure],
    )
  })
}
async function processJob(pool, job, controller, run) {
  const { signal } = controller
  let failure = ''
  try {
    const files = await plan(job, signal)
    await pool.query('UPDATE video_encodings SET total=$2 WHERE id=$1', [job.id, files.length])
    const options = job.options
    signal.throwIfAborted()
    if (!options.dry_run) {
      await mkdir(job.outputRoot, { recursive: true, mode: 0o700 })
      await mkdir(job.output, { mode: 0o700 })
    }
    let next = 0
    async function worker() {
      while (!signal.aborted && next < files.length) {
        const f = files[next++]
        const started = Date.now()
        let report
        try {
          check(
            (await lstat(f.input)).isFile() && (await realpath(f.input)) === f.input,
            '源文件已移动或变为链接。',
          )
          if (!options.dry_run) await mkdir(dirname(f.output), { recursive: true, mode: 0o700 })
          signal.throwIfAborted()
          report = await run({ ...f, options, signal, folder: job.output })
          check(
            ['failed', options.dry_run ? 'dry_run' : 'ok'].includes(report?.status),
            '未收到有效的编码结果。',
          )
        } catch (e) {
          if (signal.aborted) return
          report = { status: 'failed', error: message(e), elapsed: (Date.now() - started) / 1000 }
        }
        await saveReport(pool, job.id, f.index, { ...report, input: f.input, output: f.output })
      }
    }
    const outcomes = await Promise.allSettled(
      Array.from({ length: Math.min(options.workers, files.length) }, worker),
    )
    const rejected = outcomes.find((r) => r.status === 'rejected')
    if (rejected) throw rejected.reason
  } catch (e) {
    if (!signal.aborted) failure = message(e)
  }
  const stopped = signal.aborted ? (signal.reason === 'close' ? 'interrupted' : 'cancelled') : null
  if (stopped === 'interrupted') failure = '服务已停止，已导出的文件保留。'
  await pool.query(
    `UPDATE video_encodings SET "finishedAt"=now(),
     status=CASE WHEN $2::text IS NOT NULL THEN $2 WHEN $3<>'' OR succeeded=0 THEN 'failed'
          WHEN failed>0 THEN 'partial' ELSE 'done' END,
     error=CASE WHEN $3<>'' OR $2::text IS NOT NULL THEN $3 WHEN succeeded=0 THEN '所有视频均未成功，请查看报告。'
          ELSE '' END WHERE id=$1 AND status='running'`,
    [job.id, stopped, failure],
  )
}

export function mountVideoEncoder(
  app,
  pool,
  { inspect = inspectEncoder, run = runEncoder, pick = pickEncodingPath, reveal = openEncodingOutput } = {},
) {
  let closed = false,
    pumping,
    active,
    requested = false
  async function pump() {
    while (!closed) {
      requested = false
      const job = await tx(pool, async (db) =>
        one(
          db,
          `UPDATE video_encodings SET status='running'
          WHERE id=(SELECT id FROM video_encodings WHERE status='queued' ORDER BY ordinal LIMIT 1)
          AND EXISTS (SELECT 1 FROM installed_modules WHERE "moduleId"='video-encoder')
          AND NOT EXISTS(SELECT 1 FROM video_encodings WHERE status='running') RETURNING *`,
        ),
      )
      if (!job) return
      active = { id: job.id, controller: new AbortController() }
      if (closed) active.controller.abort('close')
      try {
        await processJob(pool, job, active.controller, run)
      } finally {
        active = null
      }
    }
  }
  function kick() {
    requested = true
    if (closed || pumping) return
    pumping = pump()
      .catch((e) => console.error('视频编码队列异常', e.code || e.name))
      .finally(() => {
        pumping = null
        if (requested && !closed) kick()
      })
  }
  async function start({ input, output, options }) {
    const parsed = optionsSchema.safeParse(options ?? {})
    check(parsed.success, '请核对编码参数、帧率、种子和并发数。')
    const info = await inspect()
    check(info.ready, info.error || '编码组件不可用。', 503)
    check(info.hardware.includes(parsed.data.hwaccel), '本机不支持所选硬件编码器。')
    const src = await source(input)
    const root = absolute(output || defaultOutput())
    const exists = await lstat(root).catch((e) => {
      if (e.code !== 'ENOENT') throw e
    })
    check(!exists || exists.isDirectory(), '输出位置应为文件夹，不能是文件或符号链接。')
    const id = randomUUID()
    const target = join(
      root,
      'SoulStack-' +
        new Date().toISOString().replace(/\D/g, '').slice(0, 14) +
        '-' +
        id.replaceAll('-', '').slice(0, 12),
    )
    await tx(pool, async (db) => {
      await installed(db)
      check(!closed, '本机服务正在退出。', 503)
      await db.query(
        'INSERT INTO video_encodings(id,input,"outputRoot",output,options) VALUES($1,$2,$3,$4,$5)',
        [id, src.input, root, target, parsed.data],
      )
    })
    kick()
    return { id }
  }
  app.get(base, async (req, res) => {
    const [environment, { rows: jobs }] = await Promise.all([
      inspect(req.query.refresh === '1'),
      pool.query('SELECT * FROM video_encodings ORDER BY ordinal DESC'),
    ])
    res.set('Cache-Control', 'no-store').json({ environment, defaultOutput: defaultOutput(), jobs })
  })
  app.post(base, async (req, res) => {
    res.set('Cache-Control', 'no-store')
    const { op, id, kind } = req.body || {}
    if (op === 'pick') {
      check(['file', 'directory', 'output'].includes(kind), '请选择视频或文件夹。')
      return res.json({ path: await pick(kind) })
    }
    if (op === 'start') return res.json(await start(req.body))
    check(z.uuid().safeParse(id).success, '请提供任务编号。')
    const job = await jobById(pool, id)
    check(job, '未找到该编码任务。', 404)
    if (op === 'detail') {
      const { rows } = await pool.query(
        'SELECT report FROM video_encoding_reports WHERE "jobId"=$1 ORDER BY ordinal',
        [id],
      )
      return res.json({ job, results: rows.map((row) => row.report) })
    }
    if (op === 'open') {
      check(
        !job.options.dry_run && (await lstat(job.output).catch(() => null))?.isDirectory(),
        '任务还没有输出目录。',
        404,
      )
      await reveal(job.output)
    } else if (op === 'retry') {
      check(finished(job), '请等任务结束后再重试。', 409)
      return res.json(await start({ ...job, output: job.outputRoot }))
    } else if (op === 'remove') {
      const removed = await pool.query(
        "DELETE FROM video_encodings WHERE id=$1 AND status NOT IN ('queued','running')",
        [id],
      )
      check(removed.rowCount, '请先结束任务再移除记录。', 409)
    } else if (op === 'cancel') {
      const cancelled = await pool.query(
        `UPDATE video_encodings SET status='cancelled',"finishedAt"=now() WHERE id=$1 AND status='queued'`,
        [id],
      )
      if (!cancelled.rowCount) {
        check(active?.id === id, '任务已结束，请刷新。', 409)
        active.controller.abort('cancel')
      }
    } else check(false, '无法识别的编码操作。')
    res.json({ id })
  })
  return {
    async close() {
      closed = true
      active?.controller.abort('close')
      await pumping
      await pool.query(
        `UPDATE video_encodings SET status='interrupted',"finishedAt"=now(),error='服务已停止，请手动重试。' WHERE status='queued'`,
      )
    },
  }
}
