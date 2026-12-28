import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { access, mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DateTime } from 'luxon'
import { fixture } from './fixture.mjs'
import { tx } from '../server/db.mjs'
import { mutate, records } from '../server/store.mjs'
import { decideBatch } from '../server/chat.mjs'
import { appFor } from '../server/app.mjs'
import {
  formatTimestampMs,
  parseTimestampToMs,
  parseTranscriptText,
  speakerLabelFor,
} from '../shared/meetings.mjs'
import { audioPathFor } from '../server/meeting-audio.mjs'
import {
  enqueueMeetingProposals,
  generateMeetingSummary,
  manageMeeting,
  manageMeetingSegment,
  manageMeetingSpeaker,
  meetingDetail,
  meetingsList,
  createMeetingSummaryConversation,
  syncMeetingActions,
} from '../server/meetings.mjs'
import { backfillHistoricalMeetings } from '../server/meeting-backfill.mjs'

function makeMinimalWav(durationMs = 500) {
  const sampleRate = 8000
  const numSamples = Math.floor((sampleRate * durationMs) / 1000)
  const dataSize = numSamples * 2
  const buf = Buffer.alloc(44 + dataSize)
  buf.write('RIFF', 0)
  buf.writeUInt32LE(36 + dataSize, 4)
  buf.write('WAVE', 8)
  buf.write('fmt ', 12)
  buf.writeUInt32LE(16, 16)
  buf.writeUInt16LE(1, 20) // PCM
  buf.writeUInt16LE(1, 22) // mono
  buf.writeUInt32LE(sampleRate, 24)
  buf.writeUInt32LE(sampleRate * 2, 28)
  buf.writeUInt16LE(2, 32)
  buf.writeUInt16LE(16, 34)
  buf.write('data', 36)
  buf.writeUInt32LE(dataSize, 40)
  return buf
}

test('会议共享工具：说话人中性编号、时间戳格式化与中英逐字稿/SRT 解析', () => {
  assert.equal(speakerLabelFor(0), '说话人 A')
  assert.equal(speakerLabelFor(1), '说话人 B')
  assert.equal(speakerLabelFor(25), '说话人 Z')
  assert.equal(speakerLabelFor(26), '说话人 27')

  assert.equal(formatTimestampMs(0), '00:00')
  assert.equal(formatTimestampMs(75_000), '01:15')
  assert.equal(formatTimestampMs(3_661_000), '01:01:01')

  assert.equal(parseTimestampToMs('01:15'), 75_000)
  assert.equal(parseTimestampToMs('01:01:01'), 3_661_000)
  assert.equal(parseTimestampToMs('bad'), null)
  assert.equal(parseTimestampToMs('00:78:32'), null)
  assert.equal(parseTimestampToMs('02:65'), null)
  assert.deepEqual(parseTranscriptText('WEBVTT\n\n1\n00:00:02.000 --> 00:00:07.500 align:start\n<v 老李>第一行\n第二行</v>\n\n2\n00:00:10.000 --> 00:00:15.000\n98').map(s=>[s.speaker,s.text,s.endMs]),
    [['老李','第一行\n第二行',7500],['说话人 A','98',15000]])
  assert.equal(parseTranscriptText('https://example.org/doc')[0].text, 'https://example.org/doc')

  const parsed = parseTranscriptText(
    '[00:05] 说话人 A: Today we align on the v0.2 roadmap.\n[00:18] 说话人 B: 同意，周五前先交接口文档。',
  )
  assert.equal(parsed.length, 2)
  assert.equal(parsed[0].startMs, 5000)
  assert.equal(parsed[0].speaker, '说话人 A')
  assert.match(parsed[0].text, /v0\.2 roadmap/)
  assert.equal(parsed[1].startMs, 18000)
  assert.equal(parsed[1].speaker, '说话人 B')

  const srt = parseTranscriptText(
    '1\n00:00:02,000 --> 00:00:07,500\n说话人 A: First point.\n\n2\n00:00:10,000 --> 00:00:15,000\n说话人 B: 第二点补充。',
  )
  assert.equal(srt.length, 2)
  assert.equal(srt[0].startMs, 2000)
  assert.equal(srt[0].endMs, 7500)
  assert.equal(srt[1].startMs, 10000)
  assert.equal(srt[1].speaker, '说话人 B')
})

test('会议知情确认、中性说话人默认创建、手动改名与关联联系人、以及人工校对保留原转写', async () => {
  const { pool, close } = await fixture()
  try {
    // Recording without consent is rejected
    await assert.rejects(
      tx(pool, (db) =>
        manageMeeting(db, {
          op: 'create',
          changes: { title: '未勾选知情确认的录音', status: 'recording', consentConfirmed: false },
        }),
      ),
      /有权录制/,
    )

    // Recording with consent succeeds and seeds neutral speakers A & B
    const { meeting } = await tx(pool, (db) =>
      manageMeeting(db, {
        op: 'create',
        changes: { title: '架构评审会', status: 'recording', language: 'zh-en', consentConfirmed: true },
      }),
    )
    const detail = await tx(pool, (db) => meetingDetail(db, meeting.id), false)
    assert.equal(detail.speakers.length, 2)
    assert.deepEqual(
      detail.speakers.map((s) => [s.label, s.displayName, s.personId]),
      [
        ['说话人 A', '说话人 A', null],
        ['说话人 B', '说话人 B', null],
      ],
    )

    // Create a real contact and manually link speaker A
    const person = (
      await tx(pool, (db) =>
        mutate(db, { kind: 'person', op: 'create', changes: { title: '张明', organization: '架构组' } }),
      )
    ).record
    const updatedSpeaker = await tx(pool, (db) =>
      manageMeetingSpeaker(db, meeting.id, {
        op: 'update',
        id: detail.speakers[0].id,
        displayName: '张明（架构）',
        personId: person.id,
      }),
    )
    assert.equal(updatedSpeaker.displayName, '张明（架构）')
    assert.equal(updatedSpeaker.personId, person.id)
    assert.equal(updatedSpeaker.label, '说话人 A') // neutral label preserved

    // Append segment and manually correct it -> edited=true, originalText preserved
    const seg = await tx(pool, (db) =>
      manageMeetingSegment(db, meeting.id, {
        op: 'append',
        speakerId: detail.speakers[0].id,
        startMs: 12000,
        endMs: 18000,
        text: '下周三发布接口文挡。',
      }),
    )
    assert.equal(seg.edited, false)
    assert.equal(seg.originalText, '下周三发布接口文挡。')

    const corrected = await tx(pool, (db) =>
      manageMeetingSegment(db, meeting.id, {
        op: 'update',
        id: seg.id,
        text: '下周三发布接口文档。',
      }),
    )
    assert.equal(corrected.edited, true)
    assert.equal(corrected.text, '下周三发布接口文档。')
    assert.equal(corrected.originalText, '下周三发布接口文挡。')
  } finally {
    await close()
  }
})

test('会议原音频受控落盘、SHA-256 校验、HTTP Range 播放、软删除保留与永久删除清理磁盘文件', async () => {
  const { pool, close } = await fixture()
  const audioTempDir = await mkdtemp(join(tmpdir(), 'ss-meeting-audio-'))
  const prevAudioDir = process.env.SOULSTACK_MEETING_AUDIO_DIR
  process.env.SOULSTACK_MEETING_AUDIO_DIR = audioTempDir
  let app
  let server
  try {
    app = appFor(pool, { permissions: async () => ({ status: 'granted' }) })
    server = app.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const base = 'http://127.0.0.1:' + server.address().port

    // Create import-mode meeting
    const createRes = await fetch(base + '/api/meetings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Soul-Stack': 'local' },
      body: JSON.stringify({
        op: 'create',
        changes: {
          title: '录音存储测试会',
          status: 'completed',
          language: 'zh',
          // Exercise storage independently of any speech models installed on the host.
          speechOptions: { autoTranscribe: false },
        },
      }),
    })
    assert.equal(createRes.status, 200)
    const { meeting } = await createRes.json()

    // Upload WAV audio via multipart
    const wav = makeMinimalWav(400)
    const expectedSha = createHash('sha256').update(wav).digest('hex')
    const form = new FormData()
    form.append('audio', new Blob([wav], { type: 'audio/wav' }), 'demo-meeting.wav')
    const upRes = await fetch(base + `/api/meetings/${meeting.id}/audio`, {
      method: 'POST',
      headers: { 'X-Soul-Stack': 'local' },
      body: form,
    })
    assert.equal(upRes.status, 200)
    const savedAudio = await upRes.json()
    assert.ok(!savedAudio.transcription && !savedAudio.transcriptionError)
    assert.equal(savedAudio.sha256, expectedSha)
    assert.equal(Number(savedAudio.sizeBytes), wav.length)

    // Verify file exists on disk in controlled directory
    const diskPath = audioPathFor(savedAudio.storageKey)
    await access(diskPath)

    // HTTP Range 206 streaming
    const rangeRes = await fetch(base + `/api/meetings/${meeting.id}/audio/${savedAudio.id}`, {
      headers: { Range: 'bytes=0-15' },
    })
    assert.equal(rangeRes.status, 206)
    assert.equal(rangeRes.headers.get('content-range'), `bytes 0-15/${wav.length}`)
    const sliceBuf = Buffer.from(await rangeRes.arrayBuffer())
    assert.deepEqual(sliceBuf, wav.subarray(0, 16))

    const suffix = await fetch(base + `/api/meetings/${meeting.id}/audio/${savedAudio.id}`, {
      headers: { Range: 'bytes=-12' },
    })
    assert.equal(suffix.status, 206)
    assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), wav.subarray(-12))
    const failedForm = new FormData()
    failedForm.append('audio', new Blob([wav], { type: 'audio/wav' }), 'not-saved.wav')
    const failed = await fetch(base + '/api/meetings/00000000-0000-4000-8000-000000000001/audio', {
      method: 'POST',
      headers: { 'X-Soul-Stack': 'local' },
      body: failedForm,
    })
    assert.equal(failed.status, 404)
    assert.deepEqual(await readdir(audioTempDir), [savedAudio.storageKey])

    // Download header
    const dlRes = await fetch(base + `/api/meetings/${meeting.id}/audio/${savedAudio.id}?download=1`)
    assert.equal(dlRes.status, 200)
    assert.match(dlRes.headers.get('content-disposition') || '', /attachment/)

    // Soft-delete preserves audio file on disk
    const latest1 = (await tx(pool, (db) => meetingDetail(db, meeting.id), false)).meeting
    const delRes = await tx(pool, (db) =>
      manageMeeting(db, { op: 'delete', id: meeting.id, version: latest1.version }),
    )
    assert.ok(delRes.meeting.deletedAt)
    await access(diskPath)

    // Permanent purge requires confirm === id and removes audio file from disk
    await assert.rejects(
      tx(pool, (db) => manageMeeting(db, { op: 'purge', id: meeting.id, version: delRes.meeting.version })),
      /单独确认/,
    )
    await assert.rejects(
      tx(pool, async (db) => {
        await manageMeeting(db, {
          op: 'purge',
          id: meeting.id,
          version: delRes.meeting.version,
          confirm: meeting.id,
        })
        throw new Error('模拟事务回滚')
      }),
      /模拟事务回滚/,
    )
    await access(diskPath)
    await tx(pool, (db) =>
      manageMeeting(db, {
        op: 'purge',
        id: meeting.id,
        version: delRes.meeting.version,
        confirm: meeting.id,
      }),
    )
    await assert.rejects(access(diskPath))

    const remaining = await tx(pool, (db) => meetingsList(db), false)
    assert.equal(remaining.length, 0)
  } finally {
    if (server) await server[Symbol.asyncDispose]()
    await app?.locals.closeAgents()
    if (prevAudioDir === undefined) delete process.env.SOULSTACK_MEETING_AUDIO_DIR
    else process.env.SOULSTACK_MEETING_AUDIO_DIR = prevAudioDir
    await rm(audioTempDir, { recursive: true, force: true })
    await close()
  }
})

test('会后四段式结构化总结与一键加入待审批、审批执行落库并保留原发言回跳证据', async () => {
  const { pool, close } = await fixture()
  try {
    const now = DateTime.fromISO('2026-12-18T16:00:00', { zone: 'Asia/Shanghai' })
    const { meeting } = await tx(pool, (db) =>
      manageMeeting(
        db,
        {
          op: 'create',
          changes: { title: 'Q1 产品对齐会', status: 'completed', language: 'zh-en' },
        },
        now,
      ),
    )

    const imported = await tx(pool, (db) =>
      manageMeetingSegment(db, meeting.id, {
        op: 'import',
        rawText: [
          '[00:10] 说话人 A: 以后也许可以考虑做一个桌面悬浮小组件，今天先不立项。',
          '[00:45] 说话人 B: 拍板一下，会议助手模块今天完成并上线本地版。',
          '[01:20] 说话人 A: 好，我来写一份会议助手验收脚本，明天（2026-12-19）前完成。',
          '[02:05] 说话人 B: 另外我们新开一个项目「Soul Stack 语音底座」，用于二期离线转写。',
          '[02:40] 说话人 A: 离线模型选型还需要再确认下内存占用上限。',
        ].join('\n'),
      }),
    )
    const segs = imported.segments
    assert.equal(segs.length, 5)

    const mockModel = async (input) => {
      assert.equal(input.segments.length, 5)
      return {
        overview:
          '本次会议拍板会议助手今天交付本地版，并明确验收脚本待办与二期语音底座项目；悬浮小组件仅作讨论未立项。',
        discussions: [
          {
            topic: '桌面悬浮小组件构想（仅讨论，未立项）',
            points: ['说话人 A 提到以后也许可以考虑，但明确今天不立项。'],
            segmentIds: [segs[0].id],
          },
        ],
        decisions: [
          {
            title: '会议助手模块今日完成本地版上线',
            detail: '双方确认以本地版为今日交付边界。',
            quote: '拍板一下，会议助手模块今天完成并上线本地版。',
            segmentIds: [segs[1].id],
          },
        ],
        actionItems: [
          {
            kind: 'task',
            title: '编写会议助手验收脚本',
            detail: '覆盖录音、逐字稿校对与转待审批流程',
            ownerSpeaker: '说话人 A',
            planDate: '2026-12-19',
            dueDate: '2026-12-19',
            quote: '我来写一份会议助手验收脚本，明天（2026-12-19）前完成。',
            segmentIds: [segs[2].id],
          },
          {
            kind: 'project',
            title: 'Soul Stack 语音底座',
            detail: '二期离线转写能力建设',
            ownerSpeaker: '说话人 B',
            planDate: null,
            dueDate: null,
            quote: '另外我们新开一个项目「Soul Stack 语音底座」，用于二期离线转写。',
            segmentIds: [segs[3].id],
          },
        ],
        openQuestions: [
          {
            question: '离线转写模型的内存占用上限是多少？',
            context: '需在语音底座立项评审前明确设备边界。',
            segmentIds: [segs[4].id],
          },
        ],
        provider: 'mock',
      }
    }

    const updated = await generateMeetingSummary(pool, meeting.id, { model: mockModel, now })
    assert.equal(updated.summary.discussions.length, 1)
    assert.equal(updated.summary.decisions.length, 1)
    assert.equal(updated.summary.actionItems.length, 2)
    assert.equal(updated.summary.openQuestions.length, 1)
    // Tentative "桌面悬浮小组件" stays in discussions, NOT decisions or actionItems
    assert.ok(!updated.summary.decisions.some((d) => d.title.includes('悬浮')))
    assert.ok(!updated.summary.actionItems.some((a) => a.title.includes('悬浮')))

    // Before approval, zero tasks/projects exist (strict approval gate!)
    const beforeRecords = await tx(pool, (db) => records(db), false)
    assert.equal(beforeRecords.length, 0)

    // Enqueue both action items into standard Soul Stack proposals
    const itemIds = updated.summary.actionItems.map((a) => a.id)
    const enqueued = await tx(pool, (db) => enqueueMeetingProposals(db, meeting.id, { itemIds }))
    assert.equal(enqueued.proposals.length, 2)
    assert.equal(enqueued.proposals[0].guards.meeting.meetingId, meeting.id)
    assert.equal(enqueued.proposals[0].guards.meeting.segmentId, segs[2].id)
    assert.equal(enqueued.proposals[0].guards.meeting.startMs, 80000)

    // Re-enqueueing same items is rejected cleanly (no duplicates)
    await assert.rejects(
      tx(pool, (db) => enqueueMeetingProposals(db, meeting.id, { itemIds })),
      /已加入待审批/,
    )

    // Approve both proposals via standard decideBatch
    const decided = await decideBatch(pool, {
      ids: enqueued.proposals.map((p) => p.id),
      decision: 'approve',
    })
    assert.equal(decided.results.filter((r) => r.status === 'executed').length, 2)

    const afterRecords = await tx(pool, (db) => records(db), false)
    assert.ok(
      afterRecords.some(
        (r) => r.kind === 'task' && r.title === '编写会议助手验收脚本' && r.dueDate === '2026-12-19',
      ),
    )
    assert.ok(afterRecords.some((r) => r.kind === 'project' && r.title === 'Soul Stack 语音底座'))
  } finally {
    await close()
  }
})

test('长会议分段覆盖最后一条和超长独白，真实模型 text 格式可读，未核对的引文不能转成提案', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const { meeting } = await tx(pool, (db) =>
    manageMeeting(db, { op: 'create', changes: { title: '复盘', status: 'completed' } }),
  )
  const mono = '重点'.repeat(2500) + '独白结尾'
  const lines = [mono, ...Array.from({ length: 201 }, (_, i) => '第' + i + '条发言'), '确定明天补齐签收单。']
  const { segments } = await tx(pool, (db) =>
    manageMeetingSegment(db, meeting.id, { op: 'import', rawText: lines.join('\n') }),
  )
  assert.equal(segments.map((s) => s.text).join(''), lines.join(''))
  let calls = 0
  const inputIds = []
  const summary = (
    await generateMeetingSummary(pool, meeting.id, {
      model: async ({ segments }) => {
        calls++
        inputIds.push(...segments.map((s) => s.id))
        const last = segments.at(-1)
        return {
          overview: '复盘' + calls,
          decisions: [{ text: '会议决定', segmentIds: [last.id] }],
          discussions: [{ text: '讨论交付', segmentIds: [last.id] }],
          openQuestions: [{ text: '是否已签收？', segmentIds: [last.id] }],
          actionItems: [
            { title: '确认签收单', kind: 'task', quote: '确定明天补齐签收单。', segmentIds: [last.id] },
          ],
        }
      },
    })
  ).summary
  assert.ok(calls > 1)
  assert.deepEqual(
    inputIds,
    segments.map((s) => s.id),
  )
  assert.equal(summary.decisions[0].title, '会议决定')
  assert.equal(summary.discussions[0].topic, '讨论交付')
  assert.equal(summary.openQuestions[0].question, '是否已签收？')
  assert.equal(summary.actionItems.length, 1)
  assert.equal(summary.actionItems[0].segmentIds[0], segments.at(-1).id)
})

test('生成会议总结后创建带说话人逐字稿的可继续追问对话', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const { meeting } = await tx(pool, (db) =>
    manageMeeting(db, { op: 'create', changes: { title: '会议对话回顾', status: 'completed' } }),
  )
  const detail = await tx(pool, (db) => meetingDetail(db, meeting.id), false)
  await tx(pool, (db) =>
    manageMeetingSegment(db, meeting.id, {
      op: 'append',
      speakerId: detail.speakers[0].id,
      startMs: 1000,
      endMs: 4000,
      text: '周五前完成方案。',
    }),
  )
  await generateMeetingSummary(pool, meeting.id, {
    model: async ({ segments }) => ({
      overview: '已确认周五交付。',
      information: [{ text: '当前项目进入开发阶段。', segmentIds: [segments[0].id] }],
      decisions: [],
      discussions: [],
      actionItems: [],
      openQuestions: [],
    }),
  })
  const afterSummary = await tx(pool, (db) => meetingDetail(db, meeting.id), false)
  assert.ok(afterSummary.meeting.summary.noteId)
  const syncedNote = (
    await pool.query('SELECT markdown FROM note_pages WHERE id=$1', [afterSummary.meeting.summary.noteId])
  ).rows[0]
  assert.match(syncedNote.markdown, /已确认周五交付/)
  assert.match(syncedNote.markdown, /周五前完成方案/)
  const created = await createMeetingSummaryConversation(pool, meeting.id)
  const turn = (
    await pool.query('SELECT text,summary,status,"threadId" FROM conversations WHERE id=$1', [created.conversationId])
  ).rows[0]
  assert.equal(turn.status, 'ready')
  assert.equal(turn.threadId, created.threadId)
  assert.match(turn.text, /\[00:01\].*说话人 A：周五前完成方案/)
  assert.match(turn.summary, /信息同步/)
})

test('会议行动项可按用户选择写入原待办子步骤或进展，并校验原话证据', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const project = (await tx(pool, (db) => mutate(db, { kind: 'project', op: 'create', changes: { title: '语音底座' } }))).record
  const task = (
    await tx(pool, (db) =>
      mutate(db, { kind: 'task', op: 'create', changes: { title: '会议原待办', projectId: project.id } }),
    )
  ).record
  const { meeting } = await tx(pool, (db) =>
    manageMeeting(db, {
      op: 'create',
      changes: { title: '原待办跟进会', status: 'completed', taskId: task.id },
    }),
  )
  const detail = await tx(pool, (db) => meetingDetail(db, meeting.id), false)
  const segment = await tx(pool, (db) =>
    manageMeetingSegment(db, meeting.id, {
      op: 'append',
      speakerId: detail.speakers[0].id,
      startMs: 1000,
      endMs: 3000,
      text: '今天补上接口验收。',
    }),
  )
  await generateMeetingSummary(pool, meeting.id, {
    model: async () => ({
      overview: '跟进原待办',
      actionItems: [{ kind: 'task', title: '补上接口验收', quote: segment.text, segmentIds: [segment.id] }],
    }),
  })
  const actionId = (await meetingDetail(pool, meeting.id)).meeting.summary.actionItems[0].id
  const synced = await tx(pool, (db) =>
    syncMeetingActions(db, meeting.id, { itemIds: [actionId], mode: 'subtask', taskId: task.id }),
  )
  assert.equal(synced.created.length, 1)
  assert.equal(synced.created[0].mode, 'subtask')
  const subtask = (await pool.query('SELECT title FROM task_subtasks WHERE "taskId"=$1', [task.id])).rows[0]
  assert.equal(subtask.title, '补上接口验收')
  assert.equal(synced.summary.actionItems[0].linkedRecord.mode, 'subtask')
})

test('会议可直接关联项目，项目目的地提案保留项目归属', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const project = (await tx(pool, (db) => mutate(db, { kind: 'project', op: 'create', changes: { title: '项目直连' } }))).record
  const { meeting } = await tx(pool, (db) =>
    manageMeeting(db, {
      op: 'create',
      changes: { title: '项目发起会议', status: 'completed', projectId: project.id },
    }),
  )
  const initial = await tx(pool, (db) => meetingDetail(db, meeting.id), false)
  assert.equal(initial.meeting.projectId, project.id)
  assert.equal(initial.linkedProject.title, '项目直连')
  const segment = await tx(pool, (db) =>
    manageMeetingSegment(db, meeting.id, { op: 'append', speakerId: initial.speakers[0].id, text: '把接口验收纳入项目。' }),
  )
  await generateMeetingSummary(pool, meeting.id, {
    model: async () => ({
      overview: '项目行动',
      actionItems: [{ kind: 'task', title: '接口验收', quote: segment.text, segmentIds: [segment.id] }],
    }),
  })
  const item = (await meetingDetail(pool, meeting.id)).meeting.summary.actionItems[0]
  const result = await tx(pool, (db) =>
    enqueueMeetingProposals(db, meeting.id, { itemIds: [item.id], destination: 'project' }),
  )
  assert.equal(result.proposals[0].changes.projectId, project.id)
})

test('项目会议确认后直接创建行动项，并跳过项目内重复待办', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const project = (await tx(pool, (db) => mutate(db, { kind: 'project', op: 'create', changes: { title: '直接同步项目' } }))).record
  const existing = (
    await tx(pool, (db) =>
      mutate(db, { kind: 'task', op: 'create', changes: { title: '已有接口验收', projectId: project.id } }),
    )
  ).record
  const { meeting } = await tx(pool, (db) =>
    manageMeeting(db, { op: 'create', changes: { title: '项目行动确认会', status: 'completed', projectId: project.id } }),
  )
  const detail = await tx(pool, (db) => meetingDetail(db, meeting.id), false)
  const first = await tx(pool, (db) =>
    manageMeetingSegment(db, meeting.id, { op: 'append', speakerId: detail.speakers[0].id, text: '已有接口验收继续跟进。' }),
  )
  const second = await tx(pool, (db) =>
    manageMeetingSegment(db, meeting.id, { op: 'append', speakerId: detail.speakers[0].id, text: '新增回归测试。' }),
  )
  await generateMeetingSummary(pool, meeting.id, {
    model: async () => ({
      overview: '确认项目行动项',
      actionItems: [
        { kind: 'task', title: existing.title, quote: first.text, segmentIds: [first.id] },
        { kind: 'task', title: '新增回归测试', quote: second.text, segmentIds: [second.id] },
      ],
    }),
  })
  const summary = (await meetingDetail(pool, meeting.id)).meeting.summary
  const result = await tx(pool, (db) =>
    syncMeetingActions(db, meeting.id, {
      itemIds: summary.actionItems.map((item) => item.id),
      mode: 'project',
      projectId: project.id,
    }),
  )
  assert.equal(result.created.length, 1)
  assert.equal(result.duplicates.length, 1)
  assert.equal(result.summary.actionItems[0].linkedRecord.mode, 'project-duplicate')
  assert.equal(result.summary.actionItems[1].linkedRecord.mode, 'project')
  const tasks = (await pool.query('SELECT title FROM tasks WHERE "projectId"=$1 AND "deletedAt" IS NULL', [project.id])).rows
  assert.deepEqual(tasks.map((task) => task.title).sort(), ['已有接口验收', '新增回归测试'])
})

test('历史会议回填逐字稿笔记、项目关联和已有纪要会议对话', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const project = (await tx(pool, (db) => mutate(db, { kind: 'project', op: 'create', changes: { title: '历史会议项目' } }))).record
  const task = (await tx(pool, (db) => mutate(db, { kind: 'task', op: 'create', changes: { title: '历史会议待办' } }))).record
  const legacy = (
    await tx(pool, (db) =>
      manageMeeting(db, { op: 'create', changes: { title: '历史逐字稿会议', status: 'completed', taskId: task.id } }),
    )
  ).meeting
  await pool.query('UPDATE tasks SET "projectId"=$2 WHERE id=$1', [task.id, project.id])
  const legacyDetail = await tx(pool, (db) => meetingDetail(db, legacy.id), false)
  await tx(pool, (db) =>
    manageMeetingSegment(db, legacy.id, {
      op: 'append',
      speakerId: legacyDetail.speakers[0].id,
      text: '历史逐字稿需要进入会议笔记。',
    }),
  )

  const summarized = (
    await tx(pool, (db) => manageMeeting(db, { op: 'create', changes: { title: '历史纪要会议', status: 'completed' } }))
  ).meeting
  const summarizedDetail = await tx(pool, (db) => meetingDetail(db, summarized.id), false)
  const summarySegment = await tx(pool, (db) =>
    manageMeetingSegment(db, summarized.id, {
      op: 'append',
      speakerId: summarizedDetail.speakers[0].id,
      text: '历史纪要需要生成会议对话。',
    }),
  )
  await generateMeetingSummary(pool, summarized.id, {
    model: async () => ({
      overview: '历史纪要',
      decisions: [],
      information: [],
      discussions: [],
      openQuestions: [],
      actionItems: [],
      chapters: [],
      sourceDigest: undefined,
    }),
  })

  const stats = await backfillHistoricalMeetings(pool)
  assert.equal(stats.projectLinks, 1)
  assert.equal(stats.notes, 2)
  assert.equal(stats.conversations, 1)
  const migrated = await meetingDetail(pool, legacy.id)
  assert.equal(migrated.meeting.projectId, project.id)
  const note = (
    await pool.query(
      `SELECT markdown FROM note_pages WHERE "deletedAt" IS NULL AND markdown LIKE $1`,
      [`%soulstack:meeting:${legacy.id}:start%`],
    )
  ).rows[0]
  assert.match(note.markdown, /历史逐字稿需要进入会议笔记/)
  const conversationMeeting = await meetingDetail(pool, summarized.id)
  assert.ok(conversationMeeting.meeting.threadId)
  const rerun = await backfillHistoricalMeetings(pool)
  assert.equal(rerun.conversations, 0)
  assert.equal(rerun.notesCreated, 0)
  assert.ok(summarySegment.id)
})

test('生成中校对不能覆盖当前会议，入队重复 ID 合并，审批前原话变化禁止落库', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const { meeting } = await tx(pool, (db) =>
    manageMeeting(db, { op: 'create', changes: { title: '证据示例', status: 'completed' } }),
  )
  const seg = await tx(pool, (db) =>
    manageMeetingSegment(db, meeting.id, { op: 'append', text: '我来核对发票。' }),
  )
  const edit = (text) =>
    tx(pool, (db) => manageMeetingSegment(db, meeting.id, { op: 'update', id: seg.id, text }))
  const model = async ({ segments }) => ({
    overview: '核对',
    actionItems: [{ title: '核对发票', kind: 'task', quote: segments[0].text, segmentIds: [seg.id] }],
  })
  await assert.rejects(
    generateMeetingSummary(pool, meeting.id, {
      model: async (input) => {
        await edit('我来核对发票和签收单。')
        return model(input)
      },
    }),
    (err) => err.status === 409,
  )
  const result = await generateMeetingSummary(pool, meeting.id, { model })
  const id = result.summary.actionItems[0].id
  const { proposals } = await tx(pool, (db) => enqueueMeetingProposals(db, meeting.id, { itemIds: [id, id] }))
  assert.equal(proposals.length, 1)
  await edit('不需要核对发票，任务取消。')
  const decision = await decideBatch(pool, { ids: [proposals[0].id], decision: 'approve' })
  assert.equal(decision.results[0].status, 'pending')
  assert.equal(decision.results[0].skipped, true)
  assert.match(decision.results[0].error, /会议原话/)
  assert.equal((await pool.query('SELECT * FROM approvals')).rowCount, 0)
  assert.equal((await pool.query('SELECT * FROM tasks')).rowCount, 0)
})

test('实时会议分段保存与状态变更同事务，断线重试按录制编号去重，续录播放按时间轴选音频',async(t)=>{
  const {pool,close}=await fixture()
  const original=process.env.SOULSTACK_MEETING_AUDIO_DIR
  const root=await mkdtemp(join(tmpdir(),'soul-retry-'))
  process.env.SOULSTACK_MEETING_AUDIO_DIR=root
  const app=appFor(pool,{listModels:async()=>[]})
  const server=app.listen(0,'127.0.0.1')
  await once(server,'listening')
  t.after(async()=>{
    await server[Symbol.asyncDispose]()
    await app.locals.closeAgents()
    if(original===undefined) delete process.env.SOULSTACK_MEETING_AUDIO_DIR
    else process.env.SOULSTACK_MEETING_AUDIO_DIR=original
    await rm(root,{recursive:true,force:true})
    await close()
  })
  const base='http://127.0.0.1:'+server.address().port
  const start=async(status)=> (await tx(pool,db=>manageMeeting(db,{op:'create',changes:{title:'录制恢复',status,consentConfirmed:status==='recording',speechOptions:{autoTranscribe:false}}}))).meeting
  const meeting=await start('recording')
  const send=async(id,captureId,offsetMs,status,len=1800)=>{
    const form=new FormData()
    form.append('audio',new Blob([makeMinimalWav(len)],{type:'audio/wav'}),'本地.wav')
    form.append('durationSeconds','2')
    const params=new URLSearchParams({captureId,offsetMs,status})
    return fetch(base+'/api/meetings/'+id+'/audio?'+params,{method:'POST',headers:{'X-Soul-Stack':'local'},body:form})
  }
  const firstKey=crypto.randomUUID()
  const a=await send(meeting.id,firstKey,0,'paused')
  const first=await a.json()
  assert.equal(a.status,200)
  assert.ok(!first.transcription && !first.transcriptionError)
  assert.equal((await meetingDetail(pool,meeting.id)).meeting.status,'paused')
  const retry=await send(meeting.id,firstKey,0,'paused')
  assert.equal((await retry.json()).id,first.id)
  const conflict=await send(meeting.id,firstKey,0,'paused',1300)
  assert.equal(conflict.status,409)
  const b=await send(meeting.id,crypto.randomUUID(),2000,'completed')
  assert.equal(b.status,200)
  const last=await b.json()
  assert.ok(!last.transcription && !last.transcriptionError)
  const detail=await meetingDetail(pool,meeting.id)
  assert.equal(detail.audios.length,2)
  assert.equal(detail.meeting.durationSeconds,4)
  assert.equal(detail.meeting.status,'completed')
  assert.ok(detail.meeting.endedAt)
  assert.equal((await send((await start('completed')).id,crypto.randomUUID(),0,'paused')).status,400)
  assert.equal((await readdir(root)).length,2)
  const {meetingAudioAt}=await import('../shared/meetings.mjs')
  assert.deepEqual(meetingAudioAt(detail.audios,first.id,2300),{id:last.id,time:0.3})
  assert.deepEqual(meetingAudioAt(detail.audios,last.id,700),{id:first.id,time:0.7})
  assert.deepEqual(meetingAudioAt(detail.audios,first.id,2000),{id:last.id,time:0})
  const imports=[{id:'a',durationSeconds:3},{id:'b',durationSeconds:6}]
  assert.deepEqual(meetingAudioAt(imports,'b',3000),{id:'b',time:3})
})

test('重复总结保留行动项的同步记录，重试不会再次追加原待办或新建重复对话', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const task = (await tx(pool, (db) => mutate(db, {
    kind: 'task', op: 'create', changes: { title: '原待办' },
  }))).record
  const { meeting } = await tx(pool, (db) =>
    manageMeeting(db, { op: 'create', changes: { title: '回顾', status: 'completed', taskId: task.id } }),
  )
  const segment = await tx(pool, (db) =>
    manageMeetingSegment(db, meeting.id, { op: 'append', text: '准备新的演示材料。' }),
  )
  const model = async () => ({
    overview: '需要准备演示',
    actionItems: [{ kind: 'task', title: '准备演示', quote: segment.text, segmentIds: [segment.id] }],
  })
  const first = await generateMeetingSummary(pool, meeting.id, { model })
  const sync = (id) => tx(pool, (db) =>
    syncMeetingActions(db, meeting.id, { itemIds: [id], mode: 'progress', taskId: task.id }),
  )
  const synced = await sync(first.summary.actionItems[0].id)
  const again = await generateMeetingSummary(pool, meeting.id, { model })
  assert.deepEqual(again.summary.actionItems[0].linkedRecord, synced.summary.actionItems[0].linkedRecord)
  await assert.rejects(sync(again.summary.actionItems[0].id), (error) => error.status === 409)
  assert.equal((await pool.query('SELECT * FROM task_notes WHERE "taskId"=$1', [task.id])).rowCount, 1)
  const turns = await Promise.all([1, 2].map(() => createMeetingSummaryConversation(pool, meeting.id)))
  assert.equal(turns[0].conversationId, turns[1].conversationId)
  assert.equal((await pool.query('SELECT * FROM conversations')).rowCount, 1)
})

test('回填有审批对话但无纪要对话的旧会议，不重复创建、不恢复回收站', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const { meeting } = await tx(pool, (db) =>
    manageMeeting(db, { op: 'create', changes: { title: '已有行动', status: 'completed' } }),
  )
  const segment = await tx(pool, (db) =>
    manageMeetingSegment(db, meeting.id, { op: 'append', text: '发送报价单。' }),
  )
  const { summary } = await generateMeetingSummary(pool, meeting.id, {
    model: async () => ({
      overview: '发送报价',
      actionItems: [{ kind: 'task', title: '发送报价', quote: segment.text, segmentIds: [segment.id] }],
    }),
  })
  const proposal = await tx(pool, (db) =>
    enqueueMeetingProposals(db, meeting.id, { itemIds: [summary.actionItems[0].id] }),
  )
  const removed = await tx(pool, (db) =>
    manageMeeting(db, { op: 'create', changes: { title: '已删除', status: 'completed' } }),
  )
  await tx(pool, (db) => manageMeetingSegment(db, removed.meeting.id, { op: 'append', text: '跳过。' }))
  await tx(pool, (db) =>
    manageMeeting(db, { op: 'delete', id: removed.meeting.id, version: removed.meeting.version }),
  )
  const backfilled = await backfillHistoricalMeetings(pool)
  assert.equal(backfilled.meetings, 1)
  assert.equal(backfilled.conversations, 1)
  const after = (await meetingDetail(pool, meeting.id)).meeting
  assert.equal(after.summary.threadId, proposal.threadId)
  assert.notEqual(after.summary.conversationId, proposal.conversationId)
  assert.equal((await backfillHistoricalMeetings(pool)).conversations, 0)
  assert.equal((await pool.query('SELECT * FROM conversations')).rowCount, 2)
  assert.equal((await pool.query('SELECT * FROM note_pages')).rowCount, 1)
  assert.equal((await pool.query('SELECT * FROM proposals')).rowCount, 1)
})
