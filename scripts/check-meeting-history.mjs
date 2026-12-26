import assert from 'node:assert/strict'
import { once } from 'node:events'
import { chromium } from 'playwright-core'
import { appFor } from '../server/app.mjs'
import { tx } from '../server/db.mjs'
import { mutate } from '../server/store.mjs'
import {
  generateMeetingSummary,
  manageMeeting,
  manageMeetingSegment,
  meetingDetail,
} from '../server/meetings.mjs'
import { backfillHistoricalMeetings } from '../server/meeting-backfill.mjs'
import { fixture } from '../tests/fixture.mjs'

const { pool, close } = await fixture()
let browser
let server
let app
try {
  const project = (
    await tx(pool, (db) =>
      mutate(db, { kind: 'project', op: 'create', changes: { title: '历史会议项目回归' } }),
    )
  ).record
  const task = (
    await tx(pool, (db) => mutate(db, { kind: 'task', op: 'create', changes: { title: '历史会议待办' } }))
  ).record
  const legacyMeeting = (
    await tx(pool, (db) =>
      manageMeeting(db, {
        op: 'create',
        changes: { title: '历史逐字稿回归', status: 'completed', taskId: task.id },
      }),
    )
  ).meeting
  await pool.query('UPDATE tasks SET "projectId"=$2 WHERE id=$1', [task.id, project.id])
  const legacyDetail = await tx(pool, (db) => meetingDetail(db, legacyMeeting.id), false)
  await tx(pool, (db) =>
    manageMeetingSegment(db, legacyMeeting.id, {
      op: 'append',
      speakerId: legacyDetail.speakers[0].id,
      text: '历史逐字稿回填到笔记。',
    }),
  )

  const summarizedMeeting = (
    await tx(pool, (db) =>
      manageMeeting(db, { op: 'create', changes: { title: '历史纪要回归', status: 'completed' } }),
    )
  ).meeting
  const summarizedDetail = await tx(pool, (db) => meetingDetail(db, summarizedMeeting.id), false)
  const summarySegment = await tx(pool, (db) =>
    manageMeetingSegment(db, summarizedMeeting.id, {
      op: 'append',
      speakerId: summarizedDetail.speakers[0].id,
      text: '历史纪要保留会议对话。',
    }),
  )
  await generateMeetingSummary(pool, summarizedMeeting.id, {
    model: async () => ({
      overview: '历史纪要回归',
      chapters: [],
      decisions: [],
      information: [],
      discussions: [],
      actionItems: [],
      openQuestions: [],
    }),
  })
  await backfillHistoricalMeetings(pool)

  let summaryCalls = 0
  app = appFor(pool, {
    permissions: async () => ({ status: 'granted' }),
    listModels: async () => [],
    meetingModel: async () => {
      summaryCalls++
      return { overview: '更新后的历史纪要', actionItems: [] }
    },
  })
  server = app.listen(0, '127.0.0.1')
  await once(server, 'listening')
  browser = await chromium.launch({ channel: 'chrome' })
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 } })
  const errors = []
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()))
  const url = 'http://127.0.0.1:' + server.address().port

  await page.goto(url + '/#meetings/' + legacyMeeting.id)
  await page.getByRole('heading', { name: legacyMeeting.title }).waitFor()
  await page.getByRole('button', { name: /关联项目：历史会议项目回归/ }).waitFor()
  await page.getByRole('button', { name: /打开同步笔记：会议\/历史逐字稿回归/ }).waitFor()
  await page.getByRole('button', { name: 'AI 生成总结' }).waitFor()

  await page.goto(url + '/#meetings/' + summarizedMeeting.id)
  await page.getByRole('heading', { name: summarizedMeeting.title }).waitFor()
  await page.getByRole('button', { name: '打开会议对话' }).waitFor()
  assert.ok(summarySegment.id)
  // A full note must not lose a successful report. Retry the local write
  // from the UI and check that it does not make another model request.
  const { linkedNote, meeting } = await tx(pool, (db) => meetingDetail(db, summarizedMeeting.id), false)
  const note = async () =>
    (await pool.query('SELECT markdown FROM note_pages WHERE id=$1', [linkedNote.id])).rows[0].markdown
  const original = await note()
  await pool.query(
    `UPDATE note_pages SET markdown=markdown||repeat('x',1048576-octet_length(markdown)-1) WHERE id=$1`,
    [linkedNote.id],
  )
  await page.getByRole('button', { name: '重新生成总结' }).click()
  const retry = page.getByRole('button', { name: '重试笔记同步' })
  await retry.waitFor()
  await page.getByText('更新后的历史纪要', { exact: true }).waitFor()
  await pool.query('UPDATE note_pages SET markdown=$2 WHERE id=$1', [linkedNote.id, original])
  // The button changes its accessible name to “同步中…” before the write commits.
  const sync = page.waitForResponse(url + '/api/meetings/' + summarizedMeeting.id + '/sync-note')
  await retry.click()
  const saved = await sync
  assert.equal(saved.status(), 200)
  assert.equal((await saved.json()).id, linkedNote.id)
  await page.getByText(/纪要已保存，笔记同步未完成/).waitFor({ state: 'detached' })
  assert.equal(summaryCalls, 1)
  assert.match(await note(), /更新后的历史纪要/)
  const after = await tx(pool, (db) => meetingDetail(db, summarizedMeeting.id), false)
  assert.equal(after.meeting.threadId, meeting.threadId)
  assert.equal(after.linkedNote.id, linkedNote.id)
  assert.deepEqual(errors, [], '历史会议页面不应产生浏览器错误：' + errors.join('; '))
  console.log('✓ Historical meeting Chrome regression passed')
} finally {
  await browser?.close()
  if (server) {
    await app.locals.closeAgents()
    server.closeAllConnections()
    await server[Symbol.asyncDispose]()
  }
  await close()
}
