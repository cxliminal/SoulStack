import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './fixture.mjs'
import { tx, one } from '../server/db.mjs'
import { manageNotes } from '../server/notes.mjs'
import { mutate } from '../server/store.mjs'
import { changeNoteRelation, relatedNotes, relationsForNote } from '../server/note-relationships.mjs'

const ref = ({ id, epoch, version }) => ({ id, epoch, version })
test('转待办原子写入，随笔记改名插行定位；重复操作、重复引用不误建不误绑', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const run = (body) => tx(pool, (db) => changeNoteRelation(db, body))
  const { note } = await tx(pool, (db) =>
    manageNotes(db, {
      op: 'create',
      id: randomUUID(),
      path: '会议/周报',
      markdown: '- [ ] 核对排期 ^schedule\n- [ ] 交付',
    }),
  )
  const input = { op: 'bind', ...ref(note) }
  await assert.rejects(run({ ...input, items: [{ line: 1 }, { line: 88 }] }), /清单已变化/)
  assert.equal((await one(pool, 'SELECT count(*)::int n FROM tasks')).n, 0)
  const { note: saved, taskIds } = await run({ ...input, items: [{ line: 1 }, { line: 2 }] })
  const route = 'task/' + taskIds[0]
  assert.ok(saved.markdown.includes(route + ') ^schedule'))
  await assert.rejects(run({ ...input, items: [{ line: 1 }] }), /笔记已变化/)
  assert.equal((await one(pool, 'SELECT count(*)::int n FROM tasks')).n, 2)
  assert.equal((await relationsForNote(pool, note.id)).items.length, 2)
  const { note: moved } = await tx(pool, (db) =>
    manageNotes(db, {
      op: 'update',
      ...ref(saved),
      path: '项目/排期',
      markdown: '\n'.repeat(20) + saved.markdown,
    }),
  )
  const [row] = await relatedNotes(pool, route)
  assert.equal(row.line, 21)
  assert.equal(row.path, moved.path)
  const { note: unlinked } = await run({ op: 'detach', ...ref(moved), route })
  assert.ok(!unlinked.markdown.includes(route))
  assert.equal((await relatedNotes(pool, route)).length, 0)
  assert.equal((await one(pool, 'SELECT count(*)::int n FROM tasks')).n, 2)
})
test('项目摘录可新建、分节追加、撤销、只关联，授权笔记必须先确认，置顶不改正文', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const run = (body) => tx(pool, (db) => changeNoteRelation(db, body))
  const { record } = await tx(pool, (db) =>
    mutate(db, { kind: 'project', op: 'create', changes: { title: '春季项目' } }),
  )
  const route = 'project/' + record.id
  const input = { op: 'clip', route, id: randomUUID(), path: '项目/纪要', fragment: '## 第一节\n\n## 第二节' }
  const { note } = await run(input)
  assert.equal(note.agentAllowed, false)
  assert.equal((await run(input)).note.id, note.id)
  const { note: n } = await tx(pool, (db) =>
    manageNotes(db, { op: 'update', ...ref(note), agentAllowed: true }),
  )
  const append = { op: 'append', ...ref(n), route, fragment: '追加', heading: 1, share: false }
  await assert.rejects(run(append), /确认后再追加/)
  const { note: s, added } = await run({ ...append, share: true })
  assert.equal(s.markdown, '## 第一节\n\n追加\n\n## 第二节')
  assert.equal(added, false)
  const { note: undo } = await run({ op: 'undoAppend', ...ref(s), previous: n.version, route, added })
  assert.equal(undo.markdown, n.markdown)
  assert.equal(undo.agentAllowed, true)
  assert.equal((await run({ op: 'attach', ...ref(undo), route })).added, false)
  await run({ op: 'pin', ...ref(undo), route, pinned: true })
  assert.equal((await relatedNotes(pool, route))[0].pinned, true)
})

import { diaryEntries, writeReview } from '../server/note-diary.mjs'
test('日记预览不生成记录，按上海日期列活动，写入快照并限制重复及陈旧请求', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const date = '2026-10-02'
  await pool.query(
    "INSERT INTO meetings(title,\"startedAt\") VALUES('跨午夜演示','2026-10-01T16:05:00Z'),('前一天','2026-10-01T15:55:00Z')",
  )
  const { rows: [focus] } = await pool.query(
    "INSERT INTO focus_sessions(mode,status,\"elapsedSeconds\",\"endedAt\") VALUES('stopwatch','completed',120,'2026-10-01T17:05:00Z') RETURNING id",
  )
  await pool.query(
    `INSERT INTO focus_reviews("sessionId", title, reflection) VALUES ($1, '整理演示', '私人复盘')`,
    [focus.id],
  )
  const start = await diaryEntries(pool, date)
  assert.equal(start.entries.length, 2)
  assert.ok(!start.note)
  const review = { date, share: false, ids: start.entries.map((x) => x.id), target: null }
  if (start.agentAllowed)
    await assert.rejects(
      tx(pool, (db) => writeReview(db, review)),
      /授权 Agent/,
    )
  review.share = true
  const { note } = await tx(pool, (db) => writeReview(db, review))
  assert.equal(note.dailyDate, date)
  assert.match(note.markdown, /00:05 · 会议/)
  assert.ok(note.markdown.includes('[整理演示 · 2.0 分钟](#focus-settle/' + focus.id + ')'))
  assert.doesNotMatch(note.markdown, /前一天|私人复盘/)
  await assert.rejects(
    tx(pool, (db) => writeReview(db, review)),
    /日记已变化/,
  )
  await assert.rejects(
    tx(pool, (db) => writeReview(db, { ...review, target: { id: note.id, version: note.version } })),
    /已经写入/,
  )
})

test('会议摘录保留时间点，识别来源校对；同一行动项等审批后绑定既有待办', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const run = (body) => tx(pool, (db) => changeNoteRelation(db, body))
  const { id: meeting } = await one(pool, `INSERT INTO meetings(title) VALUES('发布讨论') RETURNING id`)
  const { id: speaker } = await one(
    pool,
    `INSERT INTO meeting_speakers("meetingId",label,"displayName") VALUES($1,'A','同事') RETURNING id`,
    [meeting],
  )
  const { id: segment } = await one(
    pool,
    `INSERT INTO meeting_segments("meetingId","speakerId","startMs","endMs",text,"originalText") VALUES($1,$2,0,120,'发版','发版') RETURNING id`,
    [meeting, speaker],
  )
  const route = 'meetings/' + meeting + '/' + segment
  const turn = await one(pool, `INSERT INTO conversations(text) VALUES('整理会议') RETURNING id`)
  const proposal = randomUUID()
  await pool.query(
    `INSERT INTO proposals(id,"conversationId",kind,op,changes,evidence,guards,ordinal) VALUES ($1,$2,'task','create',$3,'发版',$4,0)`,
    [proposal, turn.id, { title: '发版' }, { meeting: { meetingId: meeting } }],
  )
  const { note } = await run({
    op: 'clip',
    route,
    label: '决定',
    id: randomUUID(),
    path: '会议/发布讨论',
    fragment: '- [ ] 发版 · 同事',
  })
  const pending = await relationsForNote(pool, note.id)
  assert.equal(pending.items[0].changed, false)
  assert.equal(pending.proposals[0].id, proposal)
  assert.equal((await relatedNotes(pool, 'meetings/' + meeting))[0].label, '决定')
  await assert.rejects(run({ op: 'bind', ...ref(note), items: [{ line: 1 }] }), /审批/)
  await pool.query(
    `UPDATE meeting_segments SET text='确认发版',"updatedAt"=now()+interval '1 second' WHERE id=$1`,
    [segment],
  )
  const { record } = await tx(pool, (db) =>
    mutate(db, { kind: 'task', op: 'create', changes: { title: '发版' } }),
  )
  await pool.query(`UPDATE proposals SET status='executed' WHERE id=$1`, [proposal])
  await pool.query(`UPDATE receipts SET "proposalId"=$1 WHERE "targetId"=$2`, [proposal, record.id])
  const updated = await relationsForNote(pool, note.id)
  assert.equal(updated.items[0].changed, true)
  assert.equal(updated.proposals[0].taskId, record.id)
  await assert.rejects(run({ op: 'bind', ...ref(note), items: [{ line: 1 }] }), /已有待办/)
  const bound = await run({ op: 'bind', ...ref(note), items: [{ line: 1, taskId: record.id }] })
  assert.equal(bound.taskIds[0], record.id)
  assert.equal((await one(pool, 'SELECT count(*)::int n FROM tasks')).n, 1)
})

test('旧链接仅确认后共享状态，手动复制和重复粘贴不会多绑待办', async (t) => {
  const { pool, close } = await fixture()
  t.after(close)
  const run = (body) => tx(pool, (db) => changeNoteRelation(db, body))
  const { record } = await tx(pool, (db) =>
    mutate(db, { kind: 'task', op: 'create', changes: { title: '复习' } }),
  )
  const route = 'task/' + record.id
  const markdown = '- [ ] 复习 [打开待办](#' + route + ')'
  const { note } = await tx(pool, (db) => manageNotes(db, { op: 'create', path: '材料', markdown }))
  assert.deepEqual((await relationsForNote(pool, note.id)).items, [])
  await assert.rejects(run({ op: 'bind', ...ref(note), items: [{ line: 1 }] }), /解除现有/)
  const { note: linked } = await run({ op: 'bind', ...ref(note), items: [{ line: 1, taskId: record.id }] })
  assert.equal((await relationsForNote(pool, note.id)).items[0].taskId, record.id)
  await tx(pool, (db) =>
    manageNotes(db, { op: 'update', ...ref(linked), markdown: markdown + '\n' + markdown }),
  )
  assert.equal((await relatedNotes(pool, route))[0].line, null)
  assert.equal((await one(pool, 'SELECT count(*)::int n FROM tasks')).n, 1)
})
