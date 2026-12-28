import { syncBuiltinHolidays } from './holidays.mjs'
import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import {
  access,
  chmod,
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { promisify } from 'node:util'
import { DateTime } from 'luxon'
import { z } from 'zod'
import { check, connect, local, migrate, one, tx, zone } from './db.mjs'
import { audioDir } from './meeting-audio.mjs'
import { resetDbStudioRuntime } from './dbstudio.mjs'
import { DEFAULT_PROJECT_SORT } from '../shared/project-order.mjs'

const execFileAsync = promisify(execFile)

const PG_BIN_DIRS = [
  process.env.SOULSTACK_PG_BIN,
  '/Applications/Postgres.app/Contents/Versions/latest/bin',
  '/opt/homebrew/opt/postgresql@17/bin',
  '/usr/local/opt/postgresql@17/bin',
]

const MAX_ARCHIVE_UNCOMPRESSED_BYTES = 2 * 1024 * 1024 * 1024 // 2 GB zip-bomb guard
const ALLOWED_AUDIO_ENTRY = /^meetings\/[0-9a-f-]{36}\.[a-z0-9]{2,6}$/i

const configSchema = z.strictObject({
  enabled: z.boolean().optional(),
  schedule: z.enum(['daily', 'weekly']).optional(),
  hour: z.number().int().min(0).max(23).optional(),
  weekday: z.number().int().min(0).max(6).optional(),
  keepCount: z.number().int().min(1).max(90).optional(),
  directory: z.string().trim().max(500).optional(),
  includeAudio: z.boolean().optional(),
})

function pgEnv() {
  const path = [...PG_BIN_DIRS, process.env.PATH || ''].filter(Boolean).join(':')
  return { ...process.env, PATH: path }
}

function pgConnArgs(pool, overrideDb = null) {
  const opts = pool?.options || {}
  const host = opts.host || process.env.PGHOST || join(homedir(), '.local', 'share', 'soulstack')
  const port = String(opts.port || process.env.PGPORT || 54836)
  const user = opts.user || process.env.PGUSER || 'soulstack'
  const database = overrideDb || opts.database || process.env.PGDATABASE || 'soul_stack'
  return { host, port, user, database }
}

export function defaultBackupDir() {
  return (
    process.env.SOULSTACK_BACKUP_DIR ||
    join(process.env.SOUL_HOME || join(homedir(), '.local', 'share', 'soulstack'), 'backups')
  )
}

async function resolveSafeDirectory(rawDir) {
  const target = rawDir && rawDir.trim() ? rawDir.trim() : defaultBackupDir()
  check(isAbsolute(target), '备份目录必须是绝对路径。')
  check(!target.split('/').includes('..'), '备份目录不能包含上级路径引用。')

  // Allow $HOME or tmpdir (when running isolated tests via SOULSTACK_BACKUP_DIR).
  const allowedRoots = [await realpath(homedir())]
  if (process.env.SOUL_HOME) allowedRoots.push(await realpath(process.env.SOUL_HOME))
  if (process.env.SOULSTACK_BACKUP_DIR) {
    try {
      allowedRoots.push(await realpath(tmpdir()))
    } catch {}
  }

  // Walk up to the nearest existing ancestor and check for symlinks along the way.
  let probe = resolve(target)
  const missingParts = []
  while (true) {
    try {
      const st = await lstat(probe)
      check(!st.isSymbolicLink(), '备份目录及其父目录不能是符号链接。')
      const realAncestor = await realpath(probe)
      const finalPath = missingParts.length ? join(realAncestor, ...missingParts.reverse()) : realAncestor
      const inside = allowedRoots.some((root) => {
        const rel = relative(root, finalPath)
        return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
      })
      check(inside, '备份目录必须位于当前用户主目录内。')
      return finalPath
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
      const parent = dirname(probe)
      if (parent === probe) check(false, '无法校验备份目录路径。')
      missingParts.push(basename(probe))
      probe = parent
    }
  }
}

async function sha256File(filePath) {
  return new Promise((resolvePromise, rejectPromise) => {
    const hash = createHash('sha256')
    const stream = createReadStream(filePath)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', rejectPromise)
    stream.on('end', () => resolvePromise(hash.digest('hex')))
  })
}

async function dirSizeBytes(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    let total = 0
    for (const e of entries) {
      if (e.isSymbolicLink()) continue
      const p = join(dir, e.name)
      if (e.isFile()) {
        const s = await stat(p)
        total += s.size
      } else if (e.isDirectory()) {
        total += await dirSizeBytes(p)
      }
    }
    return total
  } catch {
    return 0
  }
}

export async function backupConfig(db) {
  const row = (await one(db, 'SELECT * FROM backup_config WHERE singleton=true')) || {
    enabled: true,
    schedule: 'daily',
    hour: 3,
    weekday: 0,
    keepCount: 14,
    directory: '',
    includeAudio: true,
    lastBackupAt: null,
    lastStatus: null,
    lastError: null,
    version: 1,
  }
  return { ...row, resolvedDirectory: row.directory || defaultBackupDir() }
}

export async function backupState(pool) {
  return tx(
    pool,
    async (db) => {
      const cfg = await backupConfig(db)
      const { rows: runs } = await db.query(
        'SELECT * FROM backup_runs ORDER BY "createdAt" DESC, id DESC LIMIT 40',
      )
      const dbSizeRow = await one(db, 'SELECT pg_database_size(current_database())::bigint AS bytes')
      const attSizeRow = await one(db, 'SELECT COALESCE(SUM(size), 0)::bigint AS bytes FROM attachments')
      const audioBytes = await dirSizeBytes(audioDir())
      const backupBytes = await dirSizeBytes(cfg.resolvedDirectory)
      return {
        config: cfg,
        runs: runs.map((r) => ({ ...r, sizeBytes: Number(r.sizeBytes || 0) })),
        storage: {
          databaseBytes: Number(dbSizeRow?.bytes || 0),
          attachmentsBytes: Number(attSizeRow?.bytes || 0),
          meetingAudioBytes: audioBytes,
          backupsBytes: backupBytes,
        },
      }
    },
    false,
  )
}

export async function updateBackupConfig(db, body) {
  const parsed = configSchema.safeParse(body)
  check(parsed.success, '请检查备份设置参数。')
  const prev = await backupConfig(db)
  const next = {
    enabled: parsed.data.enabled ?? prev.enabled,
    schedule: parsed.data.schedule ?? prev.schedule,
    hour: parsed.data.hour ?? prev.hour,
    weekday: parsed.data.weekday ?? prev.weekday,
    keepCount: parsed.data.keepCount ?? prev.keepCount,
    directory: parsed.data.directory !== undefined ? parsed.data.directory : prev.directory,
    includeAudio: parsed.data.includeAudio ?? prev.includeAudio,
  }
  if (next.directory) {
    await resolveSafeDirectory(next.directory)
  }
  await db.query(
    `UPDATE backup_config
     SET enabled=$1, schedule=$2, hour=$3, weekday=$4, "keepCount"=$5, directory=$6, "includeAudio"=$7,
         version=version+1, "updatedAt"=now()
     WHERE singleton=true`,
    [next.enabled, next.schedule, next.hour, next.weekday, next.keepCount, next.directory, next.includeAudio],
  )
  return backupConfig(db)
}

async function tableSummary(db) {
  const row = await one(
    db,
    `SELECT
      (SELECT count(*)::int FROM tasks WHERE "deletedAt" IS NULL) AS tasks,
      (SELECT count(*)::int FROM projects WHERE "deletedAt" IS NULL) AS projects,
      (SELECT count(*)::int FROM learning_plans WHERE "deletedAt" IS NULL) AS "learningPlans",
      (SELECT count(*)::int FROM people WHERE "deletedAt" IS NULL) AS people,
      (SELECT count(*)::int FROM memories WHERE "deletedAt" IS NULL) AS memories,
      (SELECT count(*)::int FROM meetings WHERE "deletedAt" IS NULL) AS meetings,
      (SELECT count(*)::int FROM note_pages WHERE "deletedAt" IS NULL) AS "notePages",
      (SELECT count(*)::int FROM note_assets) AS "noteAssets",
      (SELECT count(*)::int FROM attachments) AS attachments`,
  )
  return row || {}
}

// Protect the entire file operation across HTTP requests, worker ticks and app instances.
// A process exit also releases the PostgreSQL session lock.
async function withBackupLock(pool, callback, skipBusy = false) {
  const db = await pool.connect()
  let locked = false
  let broken = false
  try {
    locked = (await one(db, 'SELECT pg_try_advisory_lock(413722) AS acquired')).acquired
    if (!locked && skipBusy) return null
    check(locked, '已有备份或恢复操作正在执行，请稍后再试。', 409)
    await db.query(`UPDATE backup_runs SET status='failed', error='上次备份中断，请重新备份。',
                    "finishedAt"=now() WHERE status='running'`)
    return await callback()
  } finally {
    if (locked) {
      try {
        await db.query('SELECT pg_advisory_unlock(413722)')
      } catch {
        broken = true
      }
    }
    db.release(broken)
  }
}

async function dumpDatabase(conn, path, snapshot) {
  await execFileAsync(
    'pg_dump',
    [
      '-h',
      conn.host,
      '-p',
      conn.port,
      '-U',
      conn.user,
      '-Fc',
      '--exclude-table-data=public.music_source_logins',
      '-f',
      path,
      ...(snapshot ? ['--snapshot', snapshot] : []),
      '--',
      conn.database,
    ],
    { env: pgEnv(), timeout: 120_000, maxBuffer: 8 * 1024 * 1024 },
  )
}

export function createBackup(pool, opts) {
  return withBackupLock(pool, () => writeBackup(pool, opts))
}

async function writeBackup(pool, { trigger = 'manual', now = local() } = {}) {
  check(['manual', 'scheduled', 'pre_restore'].includes(trigger), '备份触发类型无效。')
  const cfg = await tx(pool, (db) => backupConfig(db), false)
  const targetDir = await resolveSafeDirectory(cfg.directory)
  await mkdir(targetDir, { recursive: true, mode: 0o700 })

  const stamp = (now instanceof Date ? DateTime.fromJSDate(now, { zone }) : now.setZone(zone)).toFormat(
    'yyyyMMdd-HHmmss',
  )
  const suffix = randomUUID().slice(0, 12)
  const filename = `soul-stack-${trigger}-${stamp}-${suffix}.tar.gz`
  const archivePath = join(targetDir, filename)
  const tmpArchive = join(targetDir, `.${filename}.tmp`)

  const runRow = await one(
    pool,
    `INSERT INTO backup_runs(trigger, status, filename, directory, "createdAt")
     VALUES ($1, 'running', $2, $3, $4) RETURNING *`,
    [trigger, filename, targetDir, now instanceof Date ? now : now.toJSDate()],
  )

  let workDir
  try {
    workDir = await mkdtemp(join(tmpdir(), 'soulstack-backup-'))
    const conn = pgConnArgs(pool)
    const dumpPath = join(workDir, 'db.dump')
    // The archive summary and the audio inventory must describe exactly the same commit as pg_dump.
    const { summary, audio } = await tx(
      pool,
      async (db) => {
        const { snapshot } = await one(db, 'SELECT pg_export_snapshot() AS snapshot')
        await dumpDatabase(conn, dumpPath, snapshot)
        return {
          summary: await tableSummary(db),
          audio: (await db.query('SELECT "storageKey", sha256 FROM meeting_audios')).rows,
        }
      },
      false,
    )
    const dbDumpSha256 = await sha256File(dumpPath)
    const dbDumpStat = await stat(dumpPath)

    const audioEntries = []
    if (cfg.includeAudio) {
      const srcAudioDir = audioDir()
      const expected = new Map(audio.map((a) => [a.storageKey, a.sha256]))
      const files = await readdir(srcAudioDir, { withFileTypes: true }).catch((err) => {
        if (err.code === 'ENOENT') return []
        throw err
      })
      const validFiles = files.filter(
        (f) => f.isFile() && !f.isSymbolicLink() && /^[0-9a-f-]{36}\.[a-z0-9]{2,6}$/i.test(f.name),
      )
      if (validFiles.length) {
        const destAudioDir = join(workDir, 'meetings')
        await mkdir(destAudioDir, { mode: 0o700 })
        for (const f of validFiles) {
          const src = join(srcAudioDir, f.name)
          const dst = join(destAudioDir, f.name)
          await copyFile(src, dst)
          const st = await stat(dst)
          const sha256 = await sha256File(dst)
          if (expected.has(f.name) && expected.get(f.name) !== sha256) {
            // A safety snapshot must preserve the damaged bytes without preventing repair.
            check(trigger === 'pre_restore', '会议音频校验失败，未覆盖已有备份。')
            summary.damagedAudio = (summary.damagedAudio || 0) + 1
          }
          expected.delete(f.name)
          audioEntries.push({ path: 'meetings/' + f.name, sizeBytes: st.size, sha256 })
        }
      }
      if (expected.size) summary.missingAudio = expected.size
    }
    summary.includeAudio = cfg.includeAudio
    const manifest = {
      format: 'soul-stack-backup-v1',
      createdAt: new Date().toISOString(),
      trigger,
      database: conn.database,
      dbDump: { path: 'db.dump', sizeBytes: dbDumpStat.size, sha256: dbDumpSha256 },
      audioCount: audioEntries.length,
      audioFiles: audioEntries,
      summary,
    }
    await writeFile(join(workDir, 'manifest.json'), JSON.stringify(manifest, null, 2), { mode: 0o600 })

    const tarMembers = ['manifest.json', 'db.dump', ...(audioEntries.length ? ['meetings'] : [])]
    const manifestSize = (await stat(join(workDir, 'manifest.json'))).size
    const payloadSize = audioEntries.reduce((n, f) => n + f.sizeBytes, dbDumpStat.size + manifestSize)
    check(
      payloadSize <= MAX_ARCHIVE_UNCOMPRESSED_BYTES && audioEntries.length <= 1997,
      '备份超出可恢复范围，请先单独保存会议录音，并关闭备份包含音频选项。',
    )
    await writeFile(tmpArchive, '', { flag: 'wx', mode: 0o600 })
    await execFileAsync('tar', ['-czf', tmpArchive, '-C', workDir, '--', ...tarMembers], {
      timeout: 120_000,
      env: { ...process.env, COPYFILE_DISABLE: '1' },
    })
    await chmod(tmpArchive, 0o600)
    await rename(tmpArchive, archivePath)

    const archiveStat = await stat(archivePath)
    const archiveSha = await sha256File(archivePath)

    const done = await one(
      pool,
      `UPDATE backup_runs
       SET status='completed', "sizeBytes"=$2, sha256=$3, summary=$4, "finishedAt"=now()
       WHERE id=$1 RETURNING *`,
      [runRow.id, archiveStat.size, archiveSha, { ...summary, audioCount: audioEntries.length }],
    )

    if (trigger !== 'pre_restore') {
      await pool.query(
        `UPDATE backup_config SET "lastBackupAt"=now(), "lastStatus"='completed', "lastError"=NULL, "updatedAt"=now() WHERE singleton=true`,
      )
    }

    // Prune old scheduled backups beyond keepCount (never prune manual or pre_restore snapshots)
    if (trigger === 'scheduled') {
      const { rows: oldScheduled } = await pool.query(
        `SELECT id, filename, directory FROM backup_runs
         WHERE trigger='scheduled' AND status='completed'
         ORDER BY "createdAt" DESC, id DESC
         OFFSET $1`,
        [cfg.keepCount],
      )
      // A run with missing recordings must not rotate out the last complete copy.
      const protectedRun = summary.missingAudio
        ? await one(
            pool,
            `SELECT id FROM backup_runs WHERE trigger='scheduled' AND status='completed'
         AND summary->>'includeAudio'='true' AND NOT (summary ? 'missingAudio')
         ORDER BY "createdAt" DESC, id DESC LIMIT 1`,
          )
        : null
      for (const old of oldScheduled) {
        if (old.id === protectedRun?.id) continue
        try {
          const safeDir = await resolveSafeDirectory(old.directory)
          if (/^soul-stack-[a-z0-9._-]+\.tar\.gz$/i.test(old.filename)) {
            await rm(join(safeDir, old.filename), { force: true })
          }
          await pool.query('DELETE FROM backup_runs WHERE id=$1', [old.id])
        } catch {
          // Keep the catalog entry so the next retention pass can retry a failed deletion.
        }
      }
    }

    return { ...done, sizeBytes: Number(done.sizeBytes) }
  } catch (err) {
    const msg = err?.message || '备份失败，请检查 PostgreSQL 工具与磁盘空间。'
    await pool.query(`UPDATE backup_runs SET status='failed', error=$2, "finishedAt"=now() WHERE id=$1`, [
      runRow.id,
      msg.slice(0, 500),
    ])
    if (trigger !== 'pre_restore') {
      await pool.query(
        `UPDATE backup_config SET "lastStatus"='failed', "lastError"=$1, "updatedAt"=now() WHERE singleton=true`,
        [msg.slice(0, 500)],
      )
    }
    throw Object.assign(new Error(msg), { status: err.status || 500 })
  } finally {
    await rm(tmpArchive, { force: true }).catch(() => {})
    if (workDir) await rm(workDir, { recursive: true, force: true })
  }
}

/**
 * Pre-inspect a tar.gz archive BEFORE extraction: enforce member type whitelist
 * (no symlinks, no hardlinks, no devices/FIFO), strict path whitelist, and uncompressed size cap.
 */
export async function inspectAndExtractBackup(archivePath, extractDir) {
  const { stdout } = await execFileAsync('tar', ['--numeric-owner', '-tvzf', archivePath], {
    timeout: 60_000,
    maxBuffer: 8 * 1024 * 1024,
  })
  const lines = stdout
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
  check(lines.length > 0 && lines.length <= 2000, '备份包结构异常或文件过多。')

  let totalBytes = 0
  const members = new Set()
  let hasManifest = false
  let hasDump = false
  for (const line of lines) {
    const typeChar = line[0]
    // Reject symlinks ('l'), hardlinks ('h'), devices ('c','b'), FIFO ('p')
    check(typeChar === '-' || typeChar === 'd', '备份包包含不受支持的链接或特殊文件，已拒绝解压。')
    // Parse bsdtar/gnutar verbose listing: perms links owner group size month day time name
    const parts = line.split(/\s+/)
    const gnu = parts[1]?.includes('/')
    const size = Number(parts[gnu ? 2 : 4])
    check(Number.isSafeInteger(size) && size >= 0, '备份包文件大小无效。')
    totalBytes += size
    check(totalBytes <= MAX_ARCHIVE_UNCOMPRESSED_BYTES, '备份包解压体积超过安全上限（2 GB）。')
    const memberName = parts
      .slice(gnu ? 5 : 8)
      .join(' ')
      .replace(/^\.\//, '')
    check(!members.has(memberName), '备份包包含重复文件。')
    members.add(memberName)
    check(
      (memberName === 'meetings' || memberName === 'meetings/') === (typeChar === 'd'),
      '备份包文件类型错误。',
    )
    check(!memberName.startsWith('/') && !memberName.split('/').includes('..'), '备份包包含非法路径。')
    if (memberName === 'manifest.json') {
      hasManifest = true
    } else if (memberName === 'db.dump') {
      hasDump = true
    } else if (memberName === 'meetings' || memberName === 'meetings/') {
      continue
    } else if (ALLOWED_AUDIO_ENTRY.test(memberName)) {
      continue
    } else {
      check(false, `备份包包含未授权文件：${memberName}`)
    }
  }
  check(hasManifest && hasDump, '备份包缺少 manifest.json 或 db.dump。')

  await execFileAsync(
    'tar',
    ['-xzf', archivePath, '-C', extractDir, '--no-same-owner', '--no-same-permissions'],
    {
      timeout: 120_000,
    },
  )

  const manifest = JSON.parse(await readFile(join(extractDir, 'manifest.json'), 'utf8'))
  check(manifest?.format === 'soul-stack-backup-v1' && manifest?.dbDump?.sha256, '备份清单格式不受支持。')
  const actualDumpSha = await sha256File(join(extractDir, 'db.dump'))
  check(actualDumpSha === manifest.dbDump.sha256, '数据库备份校验和不匹配，文件可能已损坏。')

  const audioFiles = manifest.audioFiles ?? []
  const archivedAudio = new Set([...members].filter((m) => ALLOWED_AUDIO_ENTRY.test(m)))
  check(
    Array.isArray(audioFiles) &&
      audioFiles.length === archivedAudio.size &&
      (manifest.audioCount ?? audioFiles.length) === audioFiles.length,
    '录音清单与归档不一致。',
  )
  for (const af of audioFiles) {
    check(archivedAudio.delete(af?.path), '录音清单包含未归档或重复文件。')
    check(ALLOWED_AUDIO_ENTRY.test(af.path), '备份清单包含非法音频路径。')
    const actualSha = await sha256File(join(extractDir, af.path))
    check(actualSha === af.sha256, `音频文件 ${af.path} 校验和不匹配。`)
  }
  return manifest
}

const deliveryTables = ['reminders', 'auto_reminders', 'focus_alerts', 'learning_review_alerts', 'birthday_reminders']

async function assertIdle(pool) {
  const work = await one(
    pool,
    `SELECT
      EXISTS(SELECT 1 FROM video_encodings WHERE status IN ('queued','running')) AS encoding,
      EXISTS(SELECT 1 FROM media_downloads WHERE status IN ('queued','running')) AS downloads,
      EXISTS(SELECT 1 FROM automation_runs WHERE status='running') AS automations,
      (EXISTS(SELECT 1 FROM conversations WHERE status='generating')
        OR EXISTS(SELECT 1 FROM chat_threads WHERE "nativeActive")) AS conversations,
      EXISTS(SELECT 1 FROM meetings WHERE status IN ('recording','paused') AND "deletedAt" IS NULL) AS meetings,
      (${deliveryTables.map((t) => `EXISTS(SELECT 1 FROM ${t} WHERE status='sending')`).join(' OR ')}) AS sending`,
  )
  check(!work.encoding, '仍有视频编码任务，请结束或取消后再恢复。', 409)
  check(!work.downloads, '仍有媒体下载任务，请结束或取消后再恢复。', 409)
  check(!work.automations, '当前有自动化任务正在运行，请稍候完成后再恢复。', 409)
  check(!work.conversations, '当前有对话尚未完成，请稍后再恢复。', 409)
  check(!work.meetings, '当前有会议正在录制或暂停，请先结束录制后再恢复。', 409)
  check(!work.sending, '当前有提醒正在投递，请几秒后再试。', 409)
}

// A backup records its own run while it is still running. Use the *current* catalog,
// never the older copy in the dump. Reconcile interrupted jobs before taking the final dump.
async function prepareShadow(shadow, pool, targetRun, preSnapshot, manifest) {
  const cfg = await one(pool, 'SELECT * FROM backup_config WHERE singleton')
  // Prevent an old window from overwriting the restored project order,
  // even if the backup predates the user's first ordering preference.
  const order = await one(pool, 'SELECT version FROM project_order_settings WHERE singleton')
  await shadow.query(
    `INSERT INTO project_order_settings (version,sort) VALUES ($1,$2)
     ON CONFLICT (singleton) DO UPDATE
       SET version=GREATEST(project_order_settings.version+1,excluded.version)`,
    [(order?.version ?? 0) + 1, DEFAULT_PROJECT_SORT],
  )
  // A restored review must not accept an edit opened before the restore.
  const { latest } = await one(pool, 'SELECT COALESCE(max(version),0) AS latest FROM focus_reviews')
  await shadow.query('UPDATE focus_reviews SET version=GREATEST(version,$1)+1', [latest])
  const { rows: runs } = await pool.query('SELECT * FROM backup_runs')
  await shadow.query('DELETE FROM backup_config')
  await shadow.query(
    'INSERT INTO backup_config SELECT * FROM jsonb_populate_record(NULL::backup_config,$1)',
    [{ ...cfg, version: cfg.version + 1 }],
  )
  await shadow.query('DELETE FROM backup_runs')
  await shadow.query('INSERT INTO backup_runs SELECT * FROM jsonb_populate_recordset(NULL::backup_runs,$1)', [
    JSON.stringify(runs),
  ])
  await shadow.query(
    `INSERT INTO backup_runs(trigger, status, filename, directory, "sizeBytes", sha256, summary, "finishedAt")
      VALUES ('restore', 'completed', $1, $2, $3, $4, $5, now())`,
    [
      targetRun.filename,
      targetRun.directory,
      targetRun.sizeBytes,
      targetRun.sha256,
      { ...manifest.summary, restoredFromId: targetRun.id, preRestoreId: preSnapshot.id },
    ],
  )
  // Remote CLI sessions live outside the archive and may contain future edits
  // or data from a different workspace. Keep local transcripts, reset handles.
  await shadow.query(`
    UPDATE video_encodings SET status='interrupted',"finishedAt"=now(),error='任务中断，已导出的文件保留。核对后可重试。'
      WHERE status IN ('queued','running');
    UPDATE media_downloads SET status='interrupted',"finishedAt"=now(),error='已从备份恢复，请手动续传。'
      WHERE status IN ('queued','running');
    UPDATE note_library SET epoch=gen_random_uuid(),revision=gen_random_uuid() WHERE singleton;
    DELETE FROM approval_settings;
    WITH revoked AS (
      DELETE FROM approvals a USING proposals p
      WHERE a."proposalId"=p.id AND a.automatic AND p.status='waiting' RETURNING a."proposalId"
    ) UPDATE proposals SET status='pending' WHERE id IN (SELECT "proposalId" FROM revoked);
    UPDATE chat_threads SET "cliSessionId"=NULL, "cliSessions"='{}',
        "nativeActive"=false, "agentEpoch"=gen_random_uuid(), "agentMode"='readonly';
    UPDATE conversation_attachments SET mode='file',note='已从备份恢复，可重新发送。' WHERE mode='pending';
    UPDATE conversations SET status='failed',error='备份时对话尚未完成，请重新生成。' WHERE status IN ('generating','queued');
    UPDATE meetings SET status='paused', version=version+1, "updatedAt"=now() WHERE status='recording';
    UPDATE automation_runs SET status='failed',error='备份时自动化尚未完成，请手动重新运行。',
      "finishedAt"=now(),"updatedAt"=now() WHERE status='running';
    UPDATE workspace_revision SET token=gen_random_uuid() WHERE singleton;`)
  for (const table of deliveryTables) {
    // Restoring a snapshot must never resend a reminder already delivered after the backup.
    const { rows: old } = await shadow.query(`SELECT id FROM ${table} WHERE status IN ('pending','sending')`)
    if (!old.length) continue
    const { rows: delivered } = await pool.query(
      `SELECT id,"scheduledAt",status,"sentAt",delayed,error FROM ${table}
       WHERE id=ANY($1::uuid[]) AND status IN ('sent','unknown','skipped','failed','missed')`,
      [old.map((r) => r.id)],
    )
    if (delivered.length)
      await shadow.query(
        `UPDATE ${table} t SET status=d.status, "sentAt"=d."sentAt", delayed=d.delayed, error=d.error
       FROM jsonb_populate_recordset(NULL::${table}, $1) d
       WHERE t.id=d.id AND date_trunc('milliseconds',t."scheduledAt")=d."scheduledAt"`,
        [JSON.stringify(delivered)],
      )
    await shadow.query(`UPDATE ${table} SET status='unknown', error='备份时正在投递，无法核实送达，不会自动重发。'
                        WHERE status='sending'`)
  }
}

// Check the inventory against the restored database as well as the archive manifest.
// Broken audio in a rescue snapshot is retained in the archive but never installed.
async function restorableAudio(shadow, manifest, targetRun) {
  const expected = new Map(
    (await shadow.query('SELECT "storageKey", sha256 FROM meeting_audios')).rows.map((row) => [
      row.storageKey,
      row.sha256,
    ]),
  )
  const files = []
  for (const file of manifest.audioFiles || []) {
    const name = basename(file.path)
    if (expected.has(name) && expected.get(name) !== file.sha256) {
      check(
        targetRun.trigger === 'pre_restore' && manifest.trigger === 'pre_restore',
        '备份中的录音与会议记录不匹配，未执行恢复。',
      )
      continue
    }
    expected.delete(name)
    files.push(file)
  }
  let unavailable = 0
  for (const [key, sha] of expected) {
    if (!ALLOWED_AUDIO_ENTRY.test('meetings/' + key)) {
      unavailable++
      continue
    }
    const path = join(audioDir(), key)
    const st = await lstat(path).catch(() => null)
    if (!st?.isFile() || (await sha256File(path).catch(() => null)) !== sha) unavailable++
  }
  return { files, unavailable }
}

// Stage on the destination volume. Never remove unrelated files (e.g. newer recordings
// still referenced by the pre-restore snapshot). Roll back every changed path on failure.
async function installAudio(workDir, files, restoreDatabase) {
  if (!files.length) return restoreDatabase()
  const live = audioDir()
  await mkdir(live, { recursive: true, mode: 0o700 })
  const stage = await mkdtemp(join(live, '.restore-'))
  const changed = []
  let canRemove = true
  try {
    for (const file of files) {
      const name = basename(file.path)
      const dest = join(live, name)
      const staged = join(stage, name)
      const existing = await lstat(dest).catch((err) => {
        if (err.code === 'ENOENT') return null
        throw err
      })
      check(!existing || existing.isFile(), '已有录音路径并非普通文件，已中止恢复。')
      if (existing && (await sha256File(dest)) === file.sha256) continue
      await copyFile(join(workDir, file.path), staged)
      await chmod(staged, 0o600)
      check((await sha256File(staged)) === file.sha256, '写入录音副本校验失败，已中止恢复。')
      const previous = existing ? staged + '.old' : null
      if (previous) await rename(dest, previous)
      changed.push({ dest, previous })
      await rename(staged, dest)
    }
    await restoreDatabase()
  } catch (err) {
    for (const { dest, previous } of changed.reverse()) {
      try {
        if (previous) await rename(previous, dest)
        else await rm(dest, { force: true })
      } catch {
        canRemove = false
      }
    }
    if (!canRemove)
      throw new Error(`录音回退未完成，原文件已保留在 ${stage}。请检查磁盘权限。`, { cause: err })
    throw err
  } finally {
    if (canRemove) await rm(stage, { recursive: true, force: true }).catch(() => {})
  }
}

export function restoreBackup(pool, runId, opts) {
  return withBackupLock(pool, () => restoreLocked(pool, runId, opts))
}

async function restoreLocked(
  pool,
  runId,
  { confirmFilename, setMaintenance = null, pauseWorker = null, resumeWorker = null } = {},
) {
  check(z.uuid().safeParse(runId).success, '备份编号无效。')
  const targetRun = await one(pool, 'SELECT * FROM backup_runs WHERE id=$1', [runId])
  check(
    targetRun && targetRun.status === 'completed' && targetRun.trigger !== 'restore',
    '未找到可恢复的已完成备份。',
    404,
  )
  check(confirmFilename === targetRun.filename, '请确认完整的备份文件名后再执行恢复。')
  await assertIdle(pool)
  const safeDir = await resolveSafeDirectory(targetRun.directory)
  check(/^soul-stack-[a-z0-9._-]+\.tar\.gz$/i.test(targetRun.filename), '备份文件名无效。')
  const archivePath = join(safeDir, targetRun.filename)
  try {
    await access(archivePath)
  } catch {
    check(false, '本机备份文件不存在或已被移除。', 404)
  }
  if (targetRun.sha256) {
    const fileSha = await sha256File(archivePath)
    check(fileSha === targetRun.sha256, '备份归档 SHA-256 校验失败，已中止恢复。')
  }

  const workDir = await mkdtemp(join(tmpdir(), 'soulstack-restore-'))
  const conn = pgConnArgs(pool)
  const shadowDb = `soulstack_verify_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
  let maintenanceActive = false
  let created = false
  const admin = connect('postgres')
  const shadow = connect(shadowDb)
  const restore = (dbName, path, clean = false) =>
    execFileAsync(
      'pg_restore',
      [
        '-h',
        conn.host,
        '-p',
        conn.port,
        '-U',
        conn.user,
        '-d',
        dbName,
        ...(clean ? ['--clean', '--if-exists'] : []),
        '--no-owner',
        '--no-privileges',
        '--single-transaction',
        path,
      ],
      { env: pgEnv(), timeout: 120_000, maxBuffer: 8 * 1024 * 1024 },
    )
  try {
    const manifest = await inspectAndExtractBackup(archivePath, workDir)
    await admin.query(`CREATE DATABASE "${shadowDb}"`)
    created = true
    await restore(shadowDb, join(workDir, 'db.dump'))
    await migrate(shadow)
    await tx(shadow, (db) => syncBuiltinHolidays(db))

    // Quiesce writers *before* making the last known-good recovery point.
    setMaintenance?.(true)
    maintenanceActive = true
    if (pauseWorker) await pauseWorker()
    await assertIdle(pool)
    const preSnapshot = await writeBackup(pool, { trigger: 'pre_restore' })
    await prepareShadow(shadow, pool, targetRun, preSnapshot, manifest)

    // Restore the verified, migrated copy. Old archives may lack entire tables
    // and triggers that must be replaced in the current installation as well.
    const ready = join(workDir, 'migrated.dump')
    await dumpDatabase({ ...conn, database: shadowDb }, ready)
    const { files, unavailable } = await restorableAudio(shadow, manifest, targetRun)
    await installAudio(workDir, files, () => restore(conn.database, ready, true))
    await resetDbStudioRuntime().catch(() => {})
    return {
      ok: true,
      restoredFilename: targetRun.filename,
      preRestoreFilename: preSnapshot.filename,
      unavailableAudio: unavailable,
    }
  } finally {
    if (maintenanceActive) {
      setMaintenance?.(false)
      resumeWorker?.()
    }
    await shadow.end()
    if (created) await admin.query(`DROP DATABASE IF EXISTS "${shadowDb}" WITH (FORCE)`).catch(() => {})
    await admin.end()
    await rm(workDir, { recursive: true, force: true })
  }
}

export function deleteBackupRun(pool, runId) {
  return withBackupLock(pool, () => deleteBackupLocked(pool, runId))
}

async function deleteBackupLocked(pool, runId) {
  check(z.uuid().safeParse(runId).success, '备份编号无效。')
  const row = await one(pool, 'SELECT * FROM backup_runs WHERE id=$1', [runId])
  check(row, '未找到备份记录。', 404)
  if (row.filename && row.directory && row.trigger !== 'restore') {
    const safeDir = await resolveSafeDirectory(row.directory)
    check(/^soul-stack-[a-z0-9._-]+\.tar\.gz$/i.test(row.filename), '备份文件名无效。')
    await rm(join(safeDir, row.filename), { force: true })
  }
  await pool.query('DELETE FROM backup_runs WHERE id=$1', [runId])
  return { ok: true }
}

/**
 * Scheduled backup ticker called periodically by worker.mjs.
 * Runs at most once per scheduled window (daily or weekly after configured Beijing hour).
 */
export async function tickBackup(pool, now = new Date()) {
  const dt = DateTime.fromJSDate(now, { zone })
  const cfg = await tx(pool, (db) => backupConfig(db), false)
  if (!cfg.enabled) return null
  if (cfg.schedule === 'weekly' && dt.weekday % 7 !== cfg.weekday) return null
  if (dt.hour < cfg.hour) return null

  return withBackupLock(
    pool,
    async () => {
      const start = dt.startOf('day')
      const existing = await one(
        pool,
        `SELECT id FROM backup_runs
      WHERE trigger='scheduled' AND "createdAt" >= $1 AND "createdAt" < $2
        AND (status IN ('running','completed') OR "createdAt" > $3) LIMIT 1`,
        [start.toJSDate(), start.plus({ days: 1 }).toJSDate(), dt.minus({ hours: 1 }).toJSDate()],
      )
      if (existing) return null
      return writeBackup(pool, { trigger: 'scheduled', now: dt })
    },
    true,
  )
}

export { exportReadable } from './readable-export.mjs'
