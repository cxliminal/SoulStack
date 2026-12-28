import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { execFile } from 'node:child_process'
import { mkdtemp, rm, stat, writeFile, readFile, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { approvalSettings, saveApprovalSettings } from '../server/approval-settings.mjs'
import { fixture } from './fixture.mjs'
import { tx, one } from '../server/db.mjs'
import { manageNotes, getNote, noteHistory } from '../server/notes.mjs'
import { attachToLibrary } from '../server/note-files.mjs'
import { mutate } from '../server/store.mjs'
import {
  backupState,
  updateBackupConfig,
  createBackup,
  restoreBackup,
  inspectAndExtractBackup,
  exportReadable,
  tickBackup,
} from '../server/backup.mjs'

const execFileAsync = promisify(execFile)

test('手动备份、SHA-256 校验、含音频影子库验证恢复与 pre_restore 保留', async (t) => {
  const { pool, close } = await fixture()
  const isolatedBackup = await mkdtemp(join(tmpdir(), 'soulstack-test-backups-'))
  const isolatedAudio = await mkdtemp(join(tmpdir(), 'soulstack-test-audio-'))
  const prevBackupEnv = process.env.SOULSTACK_BACKUP_DIR
  const prevAudioEnv = process.env.SOULSTACK_MEETING_AUDIO_DIR
  process.env.SOULSTACK_BACKUP_DIR = isolatedBackup
  process.env.SOULSTACK_MEETING_AUDIO_DIR = isolatedAudio
  t.after(async () => {
    if (prevBackupEnv === undefined) delete process.env.SOULSTACK_BACKUP_DIR
    else process.env.SOULSTACK_BACKUP_DIR = prevBackupEnv
    if (prevAudioEnv === undefined) delete process.env.SOULSTACK_MEETING_AUDIO_DIR
    else process.env.SOULSTACK_MEETING_AUDIO_DIR = prevAudioEnv
    await close()
    await rm(isolatedBackup, { recursive: true, force: true })
    await rm(isolatedAudio, { recursive: true, force: true })
  })

  // Seed data + fake meeting audio file
  const { record: originalTask } = await tx(pool, (db) =>
    mutate(db, { kind: 'task', op: 'create', changes: { title: '原始重要待办' } }),
  )
  const audioFile = '11111111-2222-3333-4444-555555555555.webm'
  await writeFile(join(isolatedAudio, audioFile), Buffer.from('fake-audio-v1'))

  // Real DB-backed recording plus an older unmanaged file.
  const registered = 'aaaaaaaa-2222-3333-4444-555555555555.webm'
  const original = Buffer.from('meeting-original')
  await writeFile(join(isolatedAudio, registered), original)
  await pool.query(
    `WITH m AS (INSERT INTO meetings(title,status) VALUES ('有录音的会议','completed') RETURNING id)
    INSERT INTO meeting_audios("meetingId","storageKey","originalName","mimeType","sizeBytes",sha256)
    SELECT id,$1,'meeting.webm','audio/webm',$2,$3 FROM m`,
    [registered, original.length, createHash('sha256').update(original).digest('hex')],
  )

  const sourceThread = await one(
    pool,
    `INSERT INTO chat_threads(title,"cliSessionId","cliSessions","agentMode")
    VALUES ('恢复后保留的历史','external','{"codex":"external"}','work') RETURNING "agentEpoch"`,
  )
  const originalNote = await tx(pool, async (db) => {
    const { assets } = await attachToLibrary(db, [{ path: '演示.pdf', bytes: Buffer.from('sample-data') }])
    const { note } = await manageNotes(db, {
      op: 'create',
      path: '研究/复盘',
      markdown: '原文',
      agentAllowed: false,
    })
    return (
      await manageNotes(db, {
        op: 'update',
        id: note.id,
        version: note.version,
        markdown: '手稿 [[' + assets[0].path + ']]',
      })
    ).note
  })

  await saveApprovalSettings(pool, { revision: null, enabled: ['task.update', 'work.command'] })
  await pool.query(`INSERT INTO music_source_logins (device_key, provider, account_cipher, remember_until)
    VALUES ('test-browser', 'qq', 'login-must-not-be-backed-up', now() + interval '1 day')`)
  // Create manual backup
  const run = await createBackup(pool, { trigger: 'manual' })
  assert.equal(run.status, 'completed')
  assert.ok(run.sizeBytes > 0)
  assert.match(run.sha256, /^[0-9a-f]{64}$/)
  assert.equal(run.summary.audioCount, 2)
  assert.equal(run.summary.notePages, 1)
  assert.equal(run.summary.noteAssets, 1)

  // File permission must be strict 0600
  const st = await stat(join(isolatedBackup, run.filename))
  assert.equal(st.mode & 0o777, 0o600)

  // Mutate DB and audio after backup
  await tx(pool, (db) =>
    manageNotes(db, {
      op: 'update',
      id: originalNote.id,
      version: originalNote.version,
      markdown: '后续修改',
    }),
  )
  await tx(pool, (db) =>
    mutate(db, {
      kind: 'task',
      id: originalTask.id,
      version: originalTask.version,
      op: 'update',
      changes: { title: '被误改后的标题' },
    }),
  )
  await writeFile(join(isolatedAudio, audioFile), Buffer.from('corrupted-audio-v2'))
  await writeFile(join(isolatedAudio, registered), 'damaged-on-disk')
  await assert.rejects(createBackup(pool), /音频校验失败/)

  const otherFile = join(isolatedAudio, '22222222-2222-3333-4444-555555555555.webm')
  await writeFile(otherFile, 'later meeting')

  // Restore requires exact filename confirmation
  await assert.rejects(restoreBackup(pool, run.id, { confirmFilename: 'wrong.tar.gz' }), /文件名/)

  // Perform full restore with maintenance hooks
  let maintenanceToggled = []
  const res = await restoreBackup(pool, run.id, {
    confirmFilename: run.filename,
    setMaintenance: (v) => maintenanceToggled.push(v),
    pauseWorker: async () => {
      await assert.rejects(createBackup(pool), (err) => err.status === 409)
    },
  })
  assert.equal(res.ok, true)
  assert.equal((await pool.query('SELECT 1 FROM music_source_logins')).rowCount, 0)
  assert.deepEqual(maintenanceToggled, [true, false])

  assert.deepEqual(await approvalSettings(pool), { revision: null, enabled: [] })
  // Verify original DB record and audio file restored!
  const restored = await one(pool, 'SELECT title FROM tasks WHERE id=$1', [originalTask.id])
  assert.equal(restored.title, '原始重要待办')
  const restoredNote = await getNote(pool, originalNote.id)
  assert.equal(restoredNote.markdown, originalNote.markdown)
  assert.equal(restoredNote.agentAllowed, false)
  assert.notEqual(originalNote.epoch, restoredNote.epoch)
  await assert.rejects(
    tx(pool, (db) =>
      manageNotes(db, {
        op: 'update',
        id: originalNote.id,
        version: originalNote.version,
        epoch: originalNote.epoch,
        markdown: '旧窗口',
      }),
    ),
    (err) => err.status === 409,
  )
  assert.equal((await noteHistory(pool, originalNote.id, 1)).markdown, '原文')
  assert.equal((await one(pool, 'SELECT content FROM note_assets')).content.toString(), 'sample-data')
  const restoredThread = await one(pool, "SELECT * FROM chat_threads WHERE title='恢复后保留的历史'")
  assert.equal(restoredThread.cliSessionId, null)
  assert.equal(restoredThread.agentMode, 'readonly')
  assert.equal(restoredThread.nativeActive, false)
  assert.notEqual(restoredThread.agentEpoch, sourceThread.agentEpoch)
  assert.deepEqual(restoredThread.cliSessions, {})
  const restoredAudio = await readFile(join(isolatedAudio, audioFile), 'utf8')
  assert.equal(restoredAudio, 'fake-audio-v1')
  assert.deepEqual(await readFile(join(isolatedAudio, registered)), original)

  // Verify backup_runs preserved manual run + pre_restore safety snapshot + restore audit run!
  const state = await backupState(pool)
  const triggers = state.runs.map((r) => r.trigger)
  assert.ok(triggers.includes('manual'))
  assert.ok(triggers.includes('pre_restore'))
  assert.ok(triggers.includes('restore'))
  assert.ok(state.storage.databaseBytes > 0)
  assert.equal(state.runs.find((r) => r.id === run.id).status, 'completed')
  assert.equal(state.runs.find((r) => r.id === run.id).sha256, run.sha256)
  assert.equal(await readFile(otherFile, 'utf8'), 'later meeting')
  // Pre-restore is a usable rollback, including the original state of overwritten files.
  const pre = state.runs.find((r) => r.trigger === 'pre_restore')
  assert.equal(pre.summary.damagedAudio, 1)
  await restoreBackup(pool, pre.id, { confirmFilename: pre.filename })
  assert.equal((await getNote(pool, originalNote.id)).markdown, '后续修改')
  assert.equal(
    (await one(pool, 'SELECT title FROM tasks WHERE id=$1', [originalTask.id])).title,
    '被误改后的标题',
  )
  assert.equal(await readFile(join(isolatedAudio, audioFile), 'utf8'), 'corrupted-audio-v2')
  assert.deepEqual(
    await readFile(join(isolatedAudio, registered)),
    original,
    '恢复前的损坏文件不能覆盖已经修复的录音',
  )
  assert.equal((await one(pool, "SELECT COUNT(*)::int n FROM backup_runs WHERE status='running'")).n, 0)
})

test('恶意 tar（符号链接与非白名单路径）在解压前被严格拦截', async (t) => {
  const work = await mkdtemp(join(tmpdir(), 'soulstack-evil-tar-'))
  const out = await mkdtemp(join(tmpdir(), 'soulstack-evil-out-'))
  t.after(async () => {
    await rm(work, { recursive: true, force: true })
    await rm(out, { recursive: true, force: true })
  })

  await writeFile(join(work, 'manifest.json'), '{}')
  await writeFile(join(work, 'db.dump'), 'abc')
  await symlink('/etc/passwd', join(work, 'evil_link'))
  const archive = join(work, 'evil.tar.gz')
  await execFileAsync('tar', ['-czf', archive, '-C', work, 'manifest.json', 'db.dump', 'evil_link'])

  await assert.rejects(inspectAndExtractBackup(archive, out), /不受支持的链接|未授权文件/)
})

test('多格式可读导出：JSON 脱敏 MCP 凭据与会话，CSV 中和公式注入含 TAB/CR，Markdown 可读', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)

  await tx(pool, (db) =>
    mutate(db, { kind: 'task', op: 'create', changes: { title: '=CMD("calc")', description: '+1+1' } }),
  )
  // Also directly insert a leading TAB description to test raw TAB neutralization in CSV
  await pool.query(`INSERT INTO tasks (title, description) VALUES ('tab-check', E'\\t=HYPERLINK("x")')`)
  await tx(pool, (db) =>
    mutate(db, { kind: 'person', op: 'create', changes: { title: '@evil', organization: '-1+2' } }),
  )

  const jsonExport = await exportReadable(pool, 'json')
  const parsed = JSON.parse(jsonExport.body)
  assert.equal(parsed.format, 'soul-stack-export-v1')
  assert.equal('mcp_config' in parsed, false)
  assert.equal('mcp_servers' in parsed, false)
  const secretToken = (await one(pool, 'SELECT token FROM mcp_config WHERE singleton=true')).token
  assert.equal(jsonExport.body.includes(secretToken), false)

  const csvExport = await exportReadable(pool, 'tasks-csv')
  assert.ok(csvExport.body.startsWith('\uFEFF'))
  assert.ok(csvExport.body.includes(`"'=CMD(""calc"")"`))
  assert.ok(csvExport.body.includes("'+1+1"))
  assert.ok(csvExport.body.includes(`"'\t=HYPERLINK(""x"")"`))

  const peopleCsv = await exportReadable(pool, 'people-csv')
  assert.ok(peopleCsv.body.includes("'@evil"))
  assert.ok(peopleCsv.body.includes("'-1+2"))

  const mdExport = await exportReadable(pool, 'markdown')
  assert.match(mdExport.body, /^---\ntitle: Soul Stack/)
  assert.ok(mdExport.body.includes('=CMD("calc")'))
})

test('定时自动备份遵循 keepCount 清理旧自动包，且每周期最多执行一次', async (t) => {
  const { pool, close } = await fixture()
  const isolatedBackup = await mkdtemp(join(tmpdir(), 'soulstack-sched-backups-'))
  const prevBackupEnv = process.env.SOULSTACK_BACKUP_DIR
  process.env.SOULSTACK_BACKUP_DIR = isolatedBackup
  t.after(async () => {
    if (prevBackupEnv === undefined) delete process.env.SOULSTACK_BACKUP_DIR
    else process.env.SOULSTACK_BACKUP_DIR = prevBackupEnv
    await close()
    await rm(isolatedBackup, { recursive: true, force: true })
  })

  await tx(pool, (db) => updateBackupConfig(db, { enabled: true, schedule: 'daily', hour: 3, keepCount: 2 }))
  const run1 = await tickBackup(pool, new Date('2026-12-18T03:05:00+08:00'))
  assert.equal(run1.trigger, 'scheduled')
  // Second tick same day does NOT run again
  const run2 = await tickBackup(pool, new Date('2026-12-18T04:00:00+08:00'))
  assert.equal(run2, null)
  const tomorrow = new Date('2026-12-19T04:00:00+08:00')
  const concurrent = await Promise.all([tickBackup(pool, tomorrow), tickBackup(pool, tomorrow)])
  assert.equal(concurrent.filter(Boolean).length, 1)
  const later = await tickBackup(pool, new Date('2026-12-20T03:00:00+08:00'))
  assert.equal(later.status, 'completed')
  assert.equal((await backupState(pool)).runs.length, 2)
  await assert.rejects(stat(join(isolatedBackup, run1.filename)), { code: 'ENOENT' })
})

test('可读快照保留任务明细、人脉字段、复习和会议摘要，隐藏回收站子项和会话专属附件，候选记忆不标记为已确认', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  await pool.query(`
   INSERT INTO tasks(title) VALUES ('产品上线');
   INSERT INTO task_subtasks("taskId",title) SELECT id,'准备变更清单' FROM tasks;
   INSERT INTO task_notes("taskId",content) SELECT id,'已完成预演' FROM tasks;
   INSERT INTO task_links("taskId",title,url) SELECT id,'验收链接','https://example.net/todo' FROM tasks;
   INSERT INTO reminders("taskId","scheduledAt",zone) SELECT id,now()+interval '1 day','Asia/Shanghai' FROM tasks;
   INSERT INTO people(title) VALUES ('Alice');
   INSERT INTO person_fields(name,canonical) VALUES ('合作领域','合作领域');
   INSERT INTO person_field_values("personId","fieldId",value) SELECT p.id,f.id,'产品设计' FROM people p CROSS JOIN person_fields f;
   INSERT INTO task_people("taskId","personId",role) SELECT t.id,p.id,'验收人' FROM tasks t CROSS JOIN people p;
   INSERT INTO attachments(path,content) VALUES ('chat-secret.txt','private-bytes'),('项目纪要.md','example-bytes');
   INSERT INTO task_note_attachments("noteId","attachmentId",ordinal) SELECT n.id,a.id,0 FROM task_notes n CROSS JOIN attachments a WHERE a.path='项目纪要.md';
   INSERT INTO learning_plans(title) VALUES ('数据分析'),('旧计划');
   INSERT INTO learning_cards("planId",title,front,back) SELECT id,title||'复习卡','正面','答案' FROM learning_plans;
   INSERT INTO learning_card_reviews("planId","cardId",rating,"reviewedOn") SELECT "planId",id,'good',current_date FROM learning_cards;
   UPDATE learning_plans SET "deletedAt"=now() WHERE title='旧计划';
   INSERT INTO meetings(title,status,summary) VALUES ('需求例会','completed','{"overview":"使用新流程","decisions":[{"title":"保留会员权益"}]}');
   INSERT INTO memories(title,status,source) VALUES ('暂未确认的想法','candidate','manual');
   INSERT INTO memories(title,status,source) VALUES ('只写简体中文','confirmed','manual');
   INSERT INTO projects(title,status) VALUES ('完结项目','completed');
 `)
  const raw = (await exportReadable(pool, 'json')).body
  const data = JSON.parse(raw)
  assert.equal(data.tasks[0].subtasks[0].title, '准备变更清单')
  assert.equal(data.tasks[0].notes[0].content, '已完成预演')
  assert.equal(data.tasks[0].notes[0].attachments[0].path, '项目纪要.md')
  assert.equal(data.tasks[0].links[0].title, '验收链接')
  assert.equal(data.tasks[0].people[0].role, '验收人')
  assert.equal(data.tasks[0].reminder.status, 'pending')
  assert.equal(data.people[0].customFields[0].value, '产品设计')
  assert.equal(data.learning.reviews.length, 1)
  assert.equal(data.attachmentsMeta.length, 1)
  for (const omitted of ['chat-secret', 'private-bytes', 'example-bytes', '旧计划'])
    assert.ok(!raw.includes(omitted))
  const md = (await exportReadable(pool, 'markdown')).body
  for (const term of [
    '准备变更清单',
    '验收链接',
    '已完成预演',
    '使用新流程',
    '保留会员权益',
    '产品设计',
    '数据分析复习卡',
    '完结项目',
    '只写简体中文',
    '暂未确认的想法',
  ])
    assert.ok(md.includes(term), term)
  assert.ok(!md.includes('旧计划'))
  assert.match(md, /候选记忆（1）/)
  assert.match(md, /已确认偏好与记忆（1）/)
  const csv = (await exportReadable(pool, 'tasks-csv')).body
  assert.ok(csv.includes('已完成预演'))
})
