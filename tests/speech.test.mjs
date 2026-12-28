import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { fixture } from './fixture.mjs'
import { appFor } from '../server/app.mjs'
import { clipBounds } from '../server/meeting-clip.mjs'
import { compareNumbers } from '../shared/speech-numbers.mjs'
import { migrate } from '../server/db.mjs'
import { encodeWav16k } from '../shared/voice.mjs'
import { correctSpeech, speakerFor, turnPieces } from '../shared/speech.mjs'
import { createSpeechWorker, transcribeLocal } from '../server/speech-runtime.mjs'

test('复听原音相对续录段定位，只在已分轨的录音中独听声道', () => {
  const row = { offsetMs: 32500, startMs: 33000, endMs: 35000, inputChannel: 'system' }
  assert.deepEqual(clipBounds(row), { start: 0.5, duration: 2, channel: null })
  assert.equal(clipBounds({ ...row, separateInputs: true }).channel, 'system')
  for (const endMs of [32999, 33000, 63001]) assert.throws(() => clipBounds({ ...row, endMs }), /单句/)
  assert.throws(() => clipBounds({ ...row, startMs: 2000 }), /单句/)
})

test('术语表只做用户指定的逐字替换，优先长词，不串行重写', () => {
  assert.equal(
    correctSpeech('苏尔斯塔克和苏尔，1+1。', '苏尔=Sol\n苏尔斯塔克=SoulStack\nSoulStack=X；1+1=二'),
    'SoulStack和Sol，二。',
  )
  assert.equal(correctSpeech('重音', '不要更改我的原话'), '重音')
  const turns = [
    { start: 0, end: 2, speaker: 0 },
    { start: 1, end: 4, speaker: 2 },
  ]
  assert.deepEqual(speakerFor(2, 3, turns), { speaker: 2, reviewReason: '' })
  assert.match(speakerFor(1, 2, turns).reviewReason, /交叠/)
  assert.equal(speakerFor(4, 5, turns).speaker, -1)
})

async function harness(t, options = {}) {
  const { pool, close } = await fixture()
  await migrate(pool)
  const dir = await mkdtemp(join(tmpdir(), 'speech-test-'))
  const old = process.env.SOULSTACK_MEETING_AUDIO_DIR
  process.env.SOULSTACK_MEETING_AUDIO_DIR = dir
  const app = appFor(pool, {
    listModels: async () => [],
    voiceList: async () => [],
    voicePermissions: async () => ({ status: 'unknown' }),
    ...options,
  })
  const server = app.listen(0, '127.0.0.1')
  t.after(async () => {
    await app.locals.closeAgents()
    await new Promise((resolve) => server.close(resolve))
    await close()
    if (old) process.env.SOULSTACK_MEETING_AUDIO_DIR = old
    else delete process.env.SOULSTACK_MEETING_AUDIO_DIR
    await rm(dir, { recursive: true, force: true })
  })
  await once(server, 'listening')
  async function api(path, body, ok = 200) {
    const form = body instanceof FormData
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { 'X-Soul-Stack': 'local', ...(!form && { 'Content-Type': 'application/json' }) },
      body: form ? body : JSON.stringify(body),
    })
    const json = await res.json()
    assert.equal(res.status, ok, JSON.stringify(json).slice(0, 150))
    return json
  }
  const create = async (changes = {}) => {
    const { meeting } = await api('meetings', {
      op: 'create',
      changes: { title: '采访录音', status: 'completed', speechOptions: {}, ...changes },
    })
    return 'meetings/' + meeting.id
  }
  const file = (wav = encodeWav16k(new Int16Array(16000))) => {
    const data = new FormData()
    data.append('audio', new Blob([wav], { type: 'audio/wav' }), 'qa.wav')
    return data
  }
  const poll = async (path, status, index = 0, interval = 35) => {
    for (let i = 0; i < 400; i++) {
      const d = await api(path)
      const state = d.audios[index]?.transcription
      if (state?.status === status) return d
      if (state?.status === 'failed') assert.fail(state.error)
      await wait(interval)
    }
    assert.fail('没有进入预期状态 ' + status)
  }
  return { api, pool, create, file, poll }
}

const samples = ['下周交付。', '会前请留下十分钟。', '需要确认方案。']
function output() {
  return {
    segments: samples.map((text, i) => ({
      text,
      originalText: text,
      speaker: i % 2,
      startMs: i * 2000,
      endMs: i * 2000 + 1900,
      reviewReason: i ? '' : '声源不清',
    })),
    durationMs: 6200,
  }
}
const ready = async () => ({ ready: true })

test('本机转写入库、重新识别预览、撤销、逐句核对、合并/拆分说话人和标记回放', async (t) => {
  let calls = 0
  const { api, create, file, poll, pool } = await harness(t, {
    speechTestingOptions: {
      run: async () => {
        calls++
        return output()
      },
      ready,
    },
  })
  const m = await create({ language: 'yue' })
  assert.equal((await api('voice/config', { version: 1, sttEngine: 'local' })).config.sttEngine, 'local')
  const audio = await api(m + '/audio', file())
  const path = m + '/audio/' + audio.id + '/transcribe'
  const detail = await poll(m, 'done')
  assert.equal(detail.segments.length, 3)
  assert.equal(detail.segments[0].language, 'yue')
  assert.equal(detail.audios[0].transcription.people, 2)
  assert.ok(detail.speakers.every((s) => !s.personId))
  assert.ok(detail.segments.every((s) => s.audioId === audio.id))
  const [a, b] = detail.speakers
  assert.deepEqual(
    detail.segments.map((s) => s.speakerId),
    [a.id, b.id, a.id],
  )
  await api(m + '/segments', { op: 'update', id: detail.segments[0].id, text: '下周交付初稿。' })
  const job = await api(path, { op: 'start' })
  const again = await poll(m, 'review')
  assert.equal(again.audios[0].transcription.draft.length, 3)
  assert.equal(again.segments[0].text, '下周交付初稿。')
  await api(path, { op: 'start' }, 409)
  await api(path, { op: 'discard', runId: randomUUID() }, 409)
  await api(path, { op: 'discard', runId: job.runId })
  const redo = await api(path, { op: 'start' })
  await poll(m, 'review')
  const result = await api(path, { op: 'apply', runId: redo.runId })
  assert.equal(result.protected, 1)
  assert.equal(result.applied, 2)
  assert.equal(calls, 3)
  const edited = await api(m)
  assert.equal(new Set(edited.segments.map((s) => s.speakerId)).size, 2)
  assert.equal(edited.segments[0].originalText, samples[0])
  assert.equal(edited.segments[0].text, '下周交付初稿。')
  assert.equal(edited.segments[0].reviewReason, '')
  const ctrl = m + '/transcript'
  const marks = await api(ctrl, { op: 'mark', time: 3000, text: '里程碑', audioId: audio.id })
  assert.equal(marks.markers[0].text, '里程碑')
  await api(ctrl, { op: 'unmark', id: marks.markers[0].id })
  const second = edited.segments[1]
  await api(ctrl, { op: 'split', id: second.id, at: 2, text: second.text, speakerId: a.id })
  const editedAgain = await api(m)
  assert.equal(editedAgain.segments.length, 4)
  assert.equal(editedAgain.segments[1].endMs, editedAgain.segments[2].startMs)
  await api(ctrl, { op: 'merge', from: second.speakerId, to: randomUUID() }, 400)
  await api(ctrl, { op: 'merge', from: second.speakerId, to: a.id })
  assert.equal((await api(ctrl, { op: 'replace', from: '方案', to: '计划' })).count, 1)
  assert.equal((await api('meetings/search', { query: '计划' }))[0].id, detail.meeting.id)
  assert.equal((await pool.query('SELECT count(*)::int AS n FROM proposals')).rows[0].n, 0)
})

test('重新转写不会自动恢复已删除内容，用户可在比对时选择完整恢复', async (t) => {
  const { api, create, file, poll } = await harness(t, {
    speechTestingOptions: { ready, run: async () => output() },
  })
  const id = await create()
  const audio = await api(id + '/audio', file())
  const job = id + '/audio/' + audio.id + '/transcribe'
  const before = await poll(id, 'done')
  await api(id + '/segments', { op: 'delete', id: before.segments[1].id })
  const rerun = async (restoreRemoved) => {
    const { runId } = await api(job, { op: 'start' })
    const pending = await poll(id, 'review')
    assert.equal(pending.audios[0].removedCount, 1)
    await api(job, { op: 'apply', runId, restoreRemoved })
    return api(id)
  }
  const retained = await rerun(false)
  assert.deepEqual(
    retained.segments.map((s) => s.text),
    [samples[0], samples[2]],
  )
  const recovered = await rerun(true)
  assert.equal(recovered.audios[0].removedCount, 0)
  assert.deepEqual(
    recovered.segments.map((s) => s.text),
    samples,
  )
})

test('后台任务可取消、重试，并能从本机服务意外退出中恢复', async (t) => {
  let tries = 0
  const run = async (input, { signal }) => {
    if (++tries === 1) {
      await once(signal, 'abort')
      throw Error('stop')
    }
    if (tries === 2) return { segments: [], durationMs: 10 }
    return output()
  }
  const { api, pool, create, file, poll } = await harness(t, { speechTestingOptions: { ready, run } })
  const m = await create()
  const audio = await api(m + '/audio', file())
  const path = m + '/audio/' + audio.id + '/transcribe'
  await poll(m, 'running')
  await api(path, { op: 'start' }, 409)
  await api(path, { op: 'cancel', runId: audio.transcription.runId })
  await poll(m, 'cancelled')
  await api(path, { op: 'start' })
  assert.match((await poll(m, 'failed')).audios[0].transcription.error, /清晰发言/)
  await pool.query('UPDATE meeting_audios SET transcription=$1 WHERE id=$2', [
    { runId: randomUUID(), status: 'running' },
    audio.id,
  ])
  assert.match((await poll(m, 'failed')).audios[0].transcription.error, /中断/)
  await api(path, { op: 'start' })
  assert.equal((await poll(m, 'done')).segments.length, 3)
})

test('问答只能引用本场可见发言，无法核实的引用不生成答案，传译走只读通道', async (t) => {
  let forged = false
  const speechAgent = async (schema, prompt, data) => {
    if (data.role) return schema.parse({ text: 'Hello.', direction: 'toTarget' })
    assert.deepEqual(Object.keys(data.segments[0]).sort(), ['id', 'speakerName', 'startMs', 'text'])
    return schema.parse({
      answer: '下周',
      references: [{ id: data.segments[0].id, quote: forged ? '昨天交付' : '下周交付' }],
    })
  }
  const { api, create, file, poll } = await harness(t, {
    speechTestingOptions: { ready, run: async () => output() },
    speechAgent,
  })
  const m = await create()
  await api(m + '/audio', file())
  const d = await poll(m, 'done')
  const answer = await api(m + '/ask', { question: '交付时间？' })
  assert.equal(answer.references[0].id, d.segments[0].id)
  assert.equal(answer.answer, '下周')
  forged = true
  assert.match((await api(m + '/ask', { question: '交付时间？' })).answer, /没有可核实/)
  assert.deepEqual(await api('voice/assist', { role: 'interpret', text: '你好' }), {
    text: 'Hello.',
    direction: 'toTarget',
  })
  await api('voice/assist', { role: 'interpret', target: '中文', text: '你好' }, 400)
  await api('voice/assist', { role: 'chat', text: '执行操作' }, 400)
})

test('数字比对按单位匹配，不把“十点”和“10 点”、星期与周或同音人名当作改动', () => {
  assert.equal(compareNumbers('下周一上午0点再约。', '下周一上午十点再约'), '下周一上午10点再约。')
  assert.equal(compareNumbers('星期二上午10点30分，200元。', '周二上午十点三十分两百元'), '')
  assert.equal(compareNumbers('王老师请付150元。', '黄老师请付一百六十元'), '王老师请付160元。')
  assert.equal(compareNumbers('上午0 点请打电话', '上午十点请打电话'), '上午10 点请打电话')
  assert.equal(compareNumbers('周 一 上午 10 点', '星期 二上午十点'), '周 二 上午 10 点')
  assert.equal(compareNumbers('周三3点', '星期五三点'), '周五3点')
  assert.equal(compareNumbers('3号发2件', '2件'), '')
  assert.equal(compareNumbers('周五5点', '周五五十点'), '')
})

test('数字分歧保留两个读法，确认前不作为行动或问答证据，校对后重新生成', async (t) => {
  const run = async () => {
    const result = output()
    result.segments[0] = {
      ...result.segments[0],
      text: '上午0点交付',
      originalText: '上午0点交付',
      alternativeText: '上午10点交付',
      reviewReason: '数字待复核',
    }
    return result
  }
  const sent = []
  const { api, create, file, poll } = await harness(t, {
    speechTestingOptions: { run, ready },
    meetingModel: async ({ segments }) => {
      sent.push(segments)
      return { overview: '测试' }
    },
    speechAgent: async (_schema, _prompt, { segments }) => {
      sent.push(segments)
      return { answer: '无', references: [] }
    },
  })
  const m = await create()
  await api(m + '/audio', file())
  const d = await poll(m, 'done')
  const s = d.segments[0]
  assert.equal(s.alternativeText, '上午10点交付')
  await api(m + '/summarize', {})
  await api(m + '/ask', { question: '交付时间？' })
  assert.equal(sent.length, 2)
  assert.ok(sent.every((rows) => rows.every((item) => item.id !== s.id)))
  const report = (await api(m)).meeting.summary
  assert.deepEqual(report.openQuestions[0].segmentIds, [s.id])
  await api(m + '/segments', { op: 'update', id: s.id, text: s.alternativeText })
  const after = await api(m)
  assert.equal(after.summaryStale, true)
  assert.equal(after.segments[0].alternativeText, '')
  assert.equal(after.segments[0].originalText, '上午0点交付')
  await api(m + '/summarize', {})
  assert.equal(sent.at(-1)[0].text, '上午10点交付')
})

test('双声道同一时段只保护对应声道的校对和移除，另一端仍可识别', async (t) => {
  const run = async () => {
    const result = output()
    result.segments[0].inputChannel = 'mic'
    result.segments[1] = { ...result.segments[1], startMs: 0, endMs: 1900, inputChannel: 'system' }
    result.segments[2].inputChannel = 'mic'
    return result
  }
  const { api, create, file, poll } = await harness(t, { speechTestingOptions: { run, ready } })
  const m = await create()
  const audio = await api(m + '/audio', file())
  const d = await poll(m, 'done')
  const row = d.segments.find((s) => s.inputChannel === 'mic' && s.startMs === 0)
  await api(m + '/segments', { op: 'delete', id: row.id })
  const path = m + '/audio/' + audio.id + '/transcribe'
  const job = await api(path, { op: 'start' })
  await poll(m, 'review')
  await api(path, { op: 'apply', runId: job.runId })
  const again = await api(m)
  assert.deepEqual(
    again.segments.map((s) => s.inputChannel),
    ['system', 'mic'],
  )
  assert.equal(again.segments[0].startMs, 0)
})

test('抢话按交接点切分，内嵌的短声音保留提示，同一位说话人能多次返回', () => {
  const turns = [
    { start: 0, end: 4, speaker: 7 },
    { start: 3, end: 9, speaker: 8 },
    { start: 6, end: 6.5, speaker: 9 },
    { start: 8, end: 12, speaker: 7 },
  ]
  const pieces = turnPieces([{ start: 0, end: 12 }], turns, 12)
  assert.deepEqual(pieces, [
    { start: 0, end: 3.5 },
    { start: 3.5, end: 8.5 },
    { start: 8.5, end: 12 },
  ])
  const mapped = pieces.map((p) => speakerFor(p.start, p.end, turns))
  assert.deepEqual(
    mapped.map((s) => s.speaker),
    [7, 8, 7],
  )
  assert.ok(mapped.every((s) => s.reviewReason === '多人声音交叠'))
  assert.deepEqual(speakerFor(4, 8, turns), { speaker: 8, reviewReason: '多人声音交叠' })
  assert.deepEqual(
    turnPieces(
      [{ start: 0, end: 7 }],
      [
        { start: 0, end: 7, speaker: 0 },
        { start: 2, end: 2.7, speaker: 1 },
      ],
      7,
    ),
    [{ start: 0, end: 7 }],
  )
})

test(
  '离线引擎真实中文音频、短句、静音和四人分离',
  { skip: !process.env.SOULSTACK_TEST_FIXTURES },
  async (t) => {
    const get = (name) => readFile(join(process.env.SOULSTACK_TEST_FIXTURES, name + '.wav'))
    // The direct recognizer does not use the meeting server or a database.
    // Release its model before starting the separate diarization process.
    const worker = createSpeechWorker()
    try {
      const local = (buffer) => transcribeLocal(worker, { buffer, language: 'zh-CN' })
      assert.equal((await local(Buffer.from(encodeWav16k(new Int16Array(48000))))).text, '')
      assert.match((await local(await get('pause'))).text, /等一下/)
      assert.match((await local(await get('story'))).text, /参加项目会议/)
    } finally {
      worker.close()
    }
    const { api, create, file, poll } = await harness(t)
    assert.equal((await api('speech')).ready, true)
    const m = await create()
    await api(m + '/audio', file(await get('four')))
    // Real local diarization can take longer than the short mock jobs.
    // Poll less often so the status loop does not compete with inference.
    const d = await poll(m, 'done', 0, 300)
    assert.equal(new Set(d.segments.map((s) => s.speakerId)).size, 4)
    // Interior checkpoints from sherpa-onnx's published 0-four-speakers-zh.wav
    // example (not human-labeled ground truth or an estimate of the DER).
    // https://k2-fsa.github.io/sherpa/onnx/speaker-diarization/models.html
    const groups = new Map()
    for (const [second, expected] of [
      [2, 0],
      [9, 1],
      [12, 1],
      [15, 2],
      [23, 0],
      [28, 3],
      [31, 3],
      [35, 3],
      [49, 2],
      [53, 0],
    ]) {
      const actual = d.segments.find((s) => s.startMs <= second * 1000 && s.endMs >= second * 1000)?.speakerId
      assert.ok(actual, 'no segment at ' + second)
      if (!groups.has(actual)) groups.set(actual, groups.size)
      assert.equal(groups.get(actual), expected, 'unexpected speaker at ' + second)
    }
    assert.ok(d.segments.every((s) => s.startMs <= s.endMs && s.audioId))
  },
)

test('经授权的自动总结创建可追问对话，重新转写保留校对与编辑，不新增重复笔记', async (t) => {
  let calls = 0
  const { api, pool, create, file, poll } = await harness(t, {
    speechTestingOptions: { ready, run: async () => output() },
    meetingModel: async ({ segments }) => {
      calls++
      assert.deepEqual(segments.map((s) => s.speakerName), ['说话人 A', '说话人 B', '说话人 A'])
      return { overview: '已明确下周交付。', actionItems: [] }
    },
  })
  const m = await create({ speechOptions: { autoSummary: true, noteFolder: '会议/每周复盘' } })
  await api(m + '/audio', file())
  const detail = await poll(m, 'done')
  let current = await api(m)
  for (let i = 0; i < 80 && !current.meeting.summary?.threadId; i++) {
    await wait(25)
    current = await api(m)
  }
  assert.equal(calls, 1)
  assert.ok(current.meeting.summary?.threadId)
  assert.equal(current.meeting.threadId, current.meeting.summary.threadId)
  const chat = await pool.query('SELECT * FROM conversations WHERE "threadId"=$1', [current.meeting.threadId])
  assert.equal(chat.rowCount, 1)
  assert.match(chat.rows[0].text, /说话人 B：会前请留下十分钟。/)
  assert.match(chat.rows[0].summary, /已明确下周交付/)
  const note = async () => (await pool.query('SELECT * FROM note_pages WHERE "deletedAt" IS NULL')).rows
  const [first] = await note()
  assert.equal(first.path, '会议/每周复盘/采访录音')
  const manual = '个人补充，应原样保留'
  await pool.query('UPDATE note_pages SET markdown=$2,version=version+1 WHERE id=$1', [
    first.id,
    first.markdown.replace('下周交付。', '下周交付。' + manual) + '\n\n笔记末尾的手动整理',
  ])
  const [a, b] = detail.speakers
  await api(m + '/speakers', { op: 'update', id: a.id, displayName: '晓禾' })
  assert.match((await note())[0].markdown, /晓禾/)
  await api(m + '/transcript', { op: 'merge', from: b.id, to: a.id })
  await api(m + '/transcript', { op: 'replace', from: '方案', to: '版本 $& 与 $$' })
  const latest = await note()
  assert.equal(latest.length, 1)
  assert.equal(latest[0].id, first.id)
  assert.ok(latest[0].markdown.includes(manual))
  assert.ok(latest[0].markdown.includes('笔记末尾的手动整理'))
  assert.ok(latest[0].markdown.includes('版本 $& 与 $$'))
  const synced = latest[0].markdown.split(':' + detail.meeting.id + ':start -->').at(-1)
  assert.ok(synced.includes('晓禾') && !synced.includes('说话人 B'))
  assert.ok((await api(m)).summaryStale)
  assert.equal(calls, 1)
})

test('笔记过满时仍保存会议总结和对话，释放空间后仅重试同步，不会再次请求模型', async (t) => {
  let calls = 0
  const { api, pool, create } = await harness(t, {
    meetingModel: async () => {
      calls++
      return { overview: '会议决定按计划推进。', actionItems: [] }
    },
  })
  const m = await create()
  await api(m + '/segments', { op: 'append', text: '按计划推进。' })
  const { linkedNote } = await api(m)
  const original = (await pool.query('SELECT markdown FROM note_pages WHERE id=$1', [linkedNote.id])).rows[0]
  await pool.query(
    `UPDATE note_pages SET markdown=markdown||repeat('x',1048576-octet_length(markdown)-1) WHERE id=$1`,
    [linkedNote.id],
  )
  const { meeting, threadId } = await api(m + '/summarize', {})
  assert.ok(threadId)
  assert.match(meeting.summary.noteSyncError, /笔记空间不足/)
  assert.equal(meeting.summary.overview, '会议决定按计划推进。')
  assert.equal((await api(m)).meeting.threadId, threadId)
  await pool.query('UPDATE note_pages SET markdown=$2 WHERE id=$1', [linkedNote.id, original.markdown])
  const synced = await api(m + '/sync-note', {})
  assert.equal(synced.id, linkedNote.id)
  const retry = (await api(m)).meeting
  assert.equal(retry.summary.noteSyncError, undefined)
  assert.equal(retry.summary.noteId, linkedNote.id)
  assert.equal(retry.threadId, threadId)
  assert.equal(calls, 1)
  const note = (await pool.query('SELECT markdown FROM note_pages WHERE id=$1', [linkedNote.id])).rows[0]
  assert.match(note.markdown, /会议决定按计划推进/)
  assert.equal((await pool.query('SELECT * FROM conversations')).rowCount, 1)
})

test('同名会议各自同步到独立笔记，禁用同步和隐藏逐字稿的选项在回填时仍生效', async (t) => {
  const { api, pool, create } = await harness(t, {
    meetingModel: async () => ({ overview: '仅总结', actionItems: [] }),
  })
  await api('meetings/invalid-id/sync-note', {}, 400)
  const meetings = []
  for (const speechOptions of [{}, {}, { autoNoteSync: false }, { includeTranscriptInNote: false }]) {
    const m = await create({ speechOptions })
    await api(m + '/segments', { op: 'append', text: '独立记录第' + meetings.length + '条。' })
    await api(m + '/summarize', {})
    meetings.push(m)
  }
  const { backfillHistoricalMeetings } = await import('../server/meeting-backfill.mjs')
  const revisions = () => pool.query('SELECT id, version, "updatedAt" FROM note_pages ORDER BY id').then((r) => r.rows)
  const before = await revisions()
  const stats = await backfillHistoricalMeetings(pool)
  assert.deepEqual(await revisions(), before, '重复回填不修改笔记版本和时间')
  assert.equal(stats.notesCreated, 0)
  assert.equal(stats.notes, 3)
  assert.equal(stats.conversations, 0)
  const notes = (await pool.query('SELECT id, markdown FROM note_pages')).rows
  assert.equal(notes.length, 3)
  for (const [index, m] of meetings.entries()) {
    const { linkedNote } = await api(m)
    if (index === 2) {
      assert.ok(!linkedNote)
      await api(m + '/sync-note', {}, 409)
      continue
    }
    const text = notes.find((note) => note.id === linkedNote.id).markdown
    assert.ok(text.includes('仅总结'))
    if (index === 3) assert.ok(!text.includes('独立记录'))
    else assert.deepEqual(text.match(/独立记录第\d条/g), ['独立记录第' + index + '条'])
  }
})
